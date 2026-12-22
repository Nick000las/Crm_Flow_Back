/* eslint-disable no-magic-numbers -- centavos, percentuais, datas e códigos HTTP de fixture */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { invalidarFeatures } from '#core/tenant/feature-flags.js';
import { invalidarAcessoModulo } from '#core/tenant/module-access.js';
import { ATENDIMENTO_FEATURES, MODULO_ATENDIMENTO } from '#modules/nucleo/atendimento/constants.js';
import { reconciliarTenant as reconciliarCrm } from '#modules/nucleo/crm/services/reconcile.service.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { purgarLixeira } from '../adapters/lancamentos.repository.js';
import { lancarPagamentos } from '../adapters/plataforma.repository.js';
import { COMISSAO, MODULO_FINANCEIRO } from '../constants.js';
import { executarManutencao } from '../services/manutencao.service.js';
import { reconciliarTenant } from '../services/reconcile.service.js';

/**
 * M7.4 contra o Postgres (decisões do dono, 21/12): a comissão nasce da baixa da conta a receber,
 * pela regra versionada do tenant (`/regras`, tipo `financeiro.comissao`).
 *
 * GRAVA no banco de `DATABASE_URL`: tenants SMOKE, apagados no fim. Só roda com `CRM_DB_TESTS=1`.
 * Exige as migrations 0128 e 0129.
 */

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const { CREATED, OK, BAD_REQUEST, CONFLICT, FORBIDDEN, NOT_FOUND } = HTTP_STATUS;

rodar('M7.4: comissão no banco', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantsCriados = [];
  let app;

  async function criarUsuario(tenantId, role) {
    const usuario = await prisma.usuario.create({
      data: {
        tenantId,
        nome: `Usuário ${role}`,
        email: `${role.toLowerCase()}-${randomUUID()}@smoke.invalid`,
        role,
      },
    });

    return { tenantId, userId: usuario.id, role };
  }

  const chamar = (usuario, method, url, payload) =>
    app.inject({
      method,
      url,
      headers: { authorization: `Bearer ${signAccessToken(app, usuario)}` },
      ...(payload && { payload }),
    });

  async function pedir(usuario, method, url, payload, status = method === 'POST' ? CREATED : OK) {
    const resposta = await chamar(usuario, method, url, payload);

    expect(resposta.statusCode, resposta.body).toBe(status);

    return resposta.json().data;
  }

  /** Um tenant novo por teste: as regras ativas de um não valem no outro. */
  async function cenario() {
    const id = randomUUID();

    tenantsCriados.push(id);

    await prisma.tenant.create({
      data: {
        id,
        nome: 'SMOKE m74',
        subdomain: `smoke-m74-${id.slice(0, 8)}`,
        fusoHorario: 'America/Sao_Paulo',
        modulosAtivos: { create: ['crm', MODULO_FINANCEIRO].map((moduleKey) => ({ moduleKey })) },
      },
    });

    await invalidarAcessoModulo(id);
    await reconciliarCrm(id);
    await reconciliarTenant(id);

    const dono = await criarUsuario(id, ROLES.DONO);
    const categorias = await pedir(dono, 'GET', '/financeiro/categorias');
    const conta = await pedir(dono, 'POST', '/financeiro/contas', { nome: 'Banco' });
    const nomeDaCategoria = (nome) => categorias.find((item) => item.nome === nome).id;
    const t = {
      id,
      dono,
      conta: conta.id,
      servico: nomeDaCategoria('Venda de serviço'),
      produto: nomeDaCategoria('Venda de produto'),
      aluguel: nomeDaCategoria('Aluguel'),
    };

    t.ana = (await pedir(dono, 'POST', '/financeiro/profissionais', { nome: 'Ana' })).id;

    return t;
  }

  async function criarRegra(t, dados, nome = `Regra ${randomUUID().slice(0, 8)}`) {
    return pedir(t.dono, 'POST', '/regras', {
      tipo: COMISSAO.TIPO_DE_REGRA,
      nome,
      dados: { limites: {}, vencimento: { tipo: 'mesmo_dia' }, ...dados },
    });
  }

  async function ativar(t, regra) {
    const { previaHash } = await pedir(t.dono, 'GET', `/regras/${regra.id}/previa`);

    return chamar(t.dono, 'POST', `/regras/${regra.id}/ativar`, { previaHash });
  }

  async function regraAtiva(t, dados) {
    const regra = await criarRegra(t, dados);
    const ativada = await ativar(t, regra);

    expect(ativada.statusCode, ativada.body).toBe(OK);

    return regra;
  }

  const percentual = (valor, extra) => ({ calculo: { tipo: 'percentual', percentual: valor, ...extra } });

  const lancar = async (t, extra) =>
    pedir(t.dono, 'POST', '/financeiro/lancamentos', {
      natureza: 'receber',
      descricao: 'Consulta',
      categoriaId: t.servico,
      valorCentavos: 100_000,
      vencimento: '2026-12-01',
      comissao: { profissionais: [{ id: t.ana }] },
      ...extra,
    });

  const corpoDaBaixa = (t, extra) => ({
    chave: randomUUID(),
    contaId: t.conta,
    forma: 'pix',
    valorCentavos: 100_000,
    data: '2026-12-10',
    ...extra,
  });

  const baixar = (t, id, extra) =>
    pedir(t.dono, 'POST', `/financeiro/lancamentos/${id}/baixas`, corpoDaBaixa(t, extra));

  const estornar = (t, baixaId) =>
    pedir(t.dono, 'POST', `/financeiro/baixas/${baixaId}/estornar`, { motivo: 'Engano' }, OK);

  const comissoes = async (t, query = '') =>
    (await pedir(t.dono, 'GET', `/financeiro/comissoes${query}`)).itens;

  const aPagar = async (t) =>
    (await pedir(t.dono, 'GET', '/financeiro/lancamentos?natureza=pagar&perPage=100')).itens;

  const valores = (lista) => lista.map((item) => item.valorCentavos).sort((a, b) => a - b);

  beforeAll(async () => {
    app = await buildApp({ config: loadEnv(), logger: false });
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    await prisma.tenant.deleteMany({ where: { id: { in: tenantsCriados } } });
    await encerrarCache();
  });

  describe('cadastros', () => {
    it('profissional sem login ou ligado a um usuário (uma vez só), com especialidade', async () => {
      const t = await cenario();
      const especialidade = await pedir(t.dono, 'POST', '/financeiro/classificacoes', {
        tipo: 'especialidade',
        nome: 'Ortodontia',
      });
      const vendedor = await criarUsuario(t.id, ROLES.OPERADOR);
      const corpo = { nome: 'Vendedor', usuarioId: vendedor.userId, especialidadeId: especialidade.id };
      const criado = await pedir(t.dono, 'POST', '/financeiro/profissionais', corpo);

      expect(criado).toMatchObject({
        nome: 'Vendedor',
        usuarioId: vendedor.userId,
        especialidade: { id: especialidade.id, nome: 'Ortodontia' },
        arquivado: false,
      });

      const repetido = await chamar(t.dono, 'POST', '/financeiro/profissionais', { ...corpo, nome: 'Outro' });

      expect(repetido.statusCode).toBe(CONFLICT);

      const editado = await pedir(t.dono, 'PATCH', `/financeiro/profissionais/${criado.id}`, {
        nome: 'Vendedora',
        especialidadeId: null,
        arquivado: true,
      });

      expect(editado).toMatchObject({ nome: 'Vendedora', especialidade: null, arquivado: true });
      expect((await pedir(t.dono, 'GET', '/financeiro/profissionais')).map((item) => item.nome)).toEqual(['Ana']);
      expect(await pedir(t.dono, 'GET', '/financeiro/profissionais?incluirArquivados=true')).toHaveLength(2);
    });

    it('nome repetido é 409; convênio no lugar de especialidade e usuário de outra empresa são 400', async () => {
      const [t, outro] = await Promise.all([cenario(), cenario()]);
      const convenio = await pedir(t.dono, 'POST', '/financeiro/classificacoes', {
        tipo: 'convenio',
        nome: 'Saúde X',
      });
      const criar = async (corpo) =>
        (await chamar(t.dono, 'POST', '/financeiro/profissionais', corpo)).statusCode;

      expect(await criar({ nome: ' ana ' })).toBe(CONFLICT);
      expect(await criar({ nome: 'Bia', especialidadeId: convenio.id })).toBe(BAD_REQUEST);
      expect(await criar({ nome: 'Bia', usuarioId: outro.dono.userId })).toBe(BAD_REQUEST);

      expect(
        (await chamar(t.dono, 'POST', '/financeiro/classificacoes', { tipo: 'convenio', nome: 'saúde x' }))
          .statusCode,
      ).toBe(CONFLICT);
    });

    it('OPERADOR recebe 403 e outra empresa não vê nem usa o profissional', async () => {
      const [t, outro] = await Promise.all([cenario(), cenario()]);
      const operador = await criarUsuario(t.id, ROLES.OPERADOR);

      for (const url of ['profissionais', 'classificacoes', 'comissoes']) {
        expect((await chamar(operador, 'GET', `/financeiro/${url}`)).statusCode).toBe(FORBIDDEN);
      }

      expect(
        (await chamar(outro.dono, 'PATCH', `/financeiro/profissionais/${t.ana}`, { nome: 'X' })).statusCode,
      ).toBe(NOT_FOUND);

      const roubo = await chamar(outro.dono, 'POST', '/financeiro/lancamentos', {
        natureza: 'receber',
        descricao: 'Consulta',
        categoriaId: outro.servico,
        valorCentavos: 100,
        vencimento: '2026-12-01',
        comissao: { profissionais: [{ id: t.ana }] },
      });

      expect(roubo.statusCode).toBe(BAD_REQUEST);
    });
  });

  describe('vínculo na conta', () => {
    it('partes têm de somar 100%, sem pessoa repetida, e só em conta a receber', async () => {
      const t = await cenario();
      const bia = (await pedir(t.dono, 'POST', '/financeiro/profissionais', { nome: 'Bia' })).id;
      const status = async (comissao, extra) =>
        (
          await chamar(t.dono, 'POST', '/financeiro/lancamentos', {
            natureza: 'receber',
            descricao: 'Consulta',
            categoriaId: t.servico,
            valorCentavos: 100,
            vencimento: '2026-12-01',
            comissao,
            ...extra,
          })
        ).statusCode;

      expect(await status({ profissionais: [{ id: t.ana, parte: 60 }, { id: bia, parte: 30 }] })).toBe(BAD_REQUEST);
      expect(await status({ profissionais: [{ id: t.ana }, { id: bia }] })).toBe(BAD_REQUEST);
      expect(await status({ profissionais: [{ id: t.ana, parte: 50 }, { id: t.ana, parte: 50 }] })).toBe(BAD_REQUEST);

      expect(
        await status({ profissionais: [{ id: t.ana }] }, { natureza: 'pagar', categoriaId: t.aluguel }),
      ).toBe(BAD_REQUEST);

      const convenio = await pedir(t.dono, 'POST', '/financeiro/classificacoes', { tipo: 'convenio', nome: 'X' });

      expect(
        await status({
          profissionais: [{ id: t.ana, parte: 50 }, { id: convenio.id, parte: 50 }],
          convenioId: convenio.id,
        }),
      ).toBe(BAD_REQUEST);

      expect(await status({ profissionais: [{ id: t.ana, parte: 33.34 }, { id: bia, parte: 66.66 }] })).toBe(CREATED);
    });

    it('com baixa ativa, a comissão da conta não muda; sem baixa, muda e pode ser retirada', async () => {
      const t = await cenario();
      const [conta] = await lancar(t);

      expect(conta.comissao).toMatchObject({
        profissionais: [{ id: t.ana, nome: 'Ana', parte: 100 }],
        custoCentavos: 0,
        convenio: null,
      });

      const { lancamento } = await pedir(t.dono, 'PATCH', `/financeiro/lancamentos/${conta.id}`, {
        comissao: { profissionais: [{ id: t.ana }], custoCentavos: 500 },
      });

      expect(lancamento.comissao.custoCentavos).toBe(500);

      const paga = await baixar(t, conta.id);
      const editar = (comissao) =>
        chamar(t.dono, 'PATCH', `/financeiro/lancamentos/${conta.id}`, { comissao });

      expect((await editar(null)).statusCode).toBe(CONFLICT);
      await estornar(t, paga.id);
      expect((await editar(null)).json().data.lancamento.comissao).toBeNull();
    });
  });

  describe('regra', () => {
    it('a prévia mostra os nomes e um exemplo, e a baixa real dá o mesmo valor do exemplo', async () => {
      const t = await cenario();
      const regra = await criarRegra(t, {
        limites: { profissionalId: t.ana, categoriaId: t.servico },
        ...percentual(40, { abaterCusto: true, taxaCartao: { credito: 3, debito: 1 } }),
      });
      const previa = await pedir(t.dono, 'GET', `/regras/${regra.id}/previa`);

      expect(previa.sensivel).toBe(true);
      expect(previa.texto).toContain('Ana');
      expect(previa.texto).toContain('Venda de serviço');
      expect((await ativar(t, regra)).statusCode).toBe(OK);

      const { exemplo } = previa;
      const [conta] = await lancar(t, {
        valorCentavos: exemplo.valorCentavos,
        comissao: { profissionais: [{ id: t.ana }], custoCentavos: exemplo.custoCentavos },
      });

      const baixa = await baixar(t, conta.id, {
        valorCentavos: exemplo.valorCentavos,
        forma: exemplo.forma,
      });

      expect(exemplo.comissaoCentavos).toBe(30_800);
      expect(valores(baixa.comissoes)).toEqual([exemplo.comissaoCentavos]);
    });

    it('referência que não existe na empresa é 400; rascunho não gera comissão', async () => {
      const [t, outro] = await Promise.all([cenario(), cenario()]);
      const recusada = await chamar(t.dono, 'POST', '/regras', {
        tipo: COMISSAO.TIPO_DE_REGRA,
        nome: 'De outra empresa',
        dados: {
          limites: { profissionalId: outro.ana },
          vencimento: { tipo: 'mesmo_dia' },
          ...percentual(10),
        },
      });

      expect(recusada.statusCode).toBe(BAD_REQUEST);

      await criarRegra(t, percentual(10));

      const [conta] = await lancar(t);
      const baixa = await baixar(t, conta.id);

      expect(baixa.comissoes).toEqual([]);
      expect(baixa.semRegra).toEqual([{ id: t.ana, nome: 'Ana' }]);
    });

    it('duas com os mesmos limites não ficam ativas juntas, nem ativando ao mesmo tempo', async () => {
      const t = await cenario();
      const limites = { profissionalId: t.ana };
      const [a, b] = [
        await criarRegra(t, { limites, ...percentual(10) }),
        await criarRegra(t, { limites, ...percentual(20) }),
      ];
      const respostas = await Promise.all([ativar(t, a), ativar(t, b)]);

      expect(respostas.map((item) => item.statusCode).sort()).toEqual([OK, CONFLICT]);

      expect(respostas.find((item) => item.statusCode === CONFLICT).json().error.code).toBe(
        ERROR_CODES.REGRA_CONFLITO,
      );

      // Outros limites convivem.
      await regraAtiva(t, { limites: { categoriaId: t.servico }, ...percentual(30) });
    });

    it('pessoa vence categoria; mudar a regra vale só dali em diante', async () => {
      const t = await cenario();

      await regraAtiva(t, { limites: { categoriaId: t.servico }, ...percentual(40) });

      const daAna = await regraAtiva(t, { limites: { profissionalId: t.ana }, ...percentual(15) });
      const [conta] = await lancar(t);

      expect(valores((await baixar(t, conta.id, { valorCentavos: 50_000 })).comissoes)).toEqual([7500]);

      await pedir(t.dono, 'PUT', `/regras/${daAna.id}/rascunho`, {
        dados: {
          limites: { profissionalId: t.ana },
          vencimento: { tipo: 'mesmo_dia' },
          ...percentual(20),
        },
      });

      await ativar(t, daAna);

      expect(valores((await baixar(t, conta.id, { valorCentavos: 50_000 })).comissoes)).toEqual([10_000]);
      expect(valores(await comissoes(t))).toEqual([7500, 10_000]);
    });

    it('restaurar a versão anterior vira rascunho e, confirmada, volta a calcular como antes', async () => {
      const t = await cenario();
      const regra = await regraAtiva(t, percentual(40));

      await pedir(t.dono, 'PUT', `/regras/${regra.id}/rascunho`, {
        dados: { limites: {}, vencimento: { tipo: 'mesmo_dia' }, ...percentual(10) },
      });

      await ativar(t, regra);
      await pedir(t.dono, 'POST', `/regras/${regra.id}/restaurar`, { versao: 1 }, OK);

      const [conta] = await lancar(t);

      expect(valores((await baixar(t, conta.id, { valorCentavos: 50_000 })).comissoes)).toEqual([5000]);
      await ativar(t, regra);
      expect(valores((await baixar(t, conta.id, { valorCentavos: 50_000 })).comissoes)).toEqual([20_000]);
    });

    it('especialidade e convênio limitam a regra', async () => {
      const t = await cenario();
      const criar = async (tipo, nome) =>
        (await pedir(t.dono, 'POST', '/financeiro/classificacoes', { tipo, nome })).id;
      const [orto, saude] = [await criar('especialidade', 'Ortodontia'), await criar('convenio', 'Saúde X')];

      await regraAtiva(t, { limites: { especialidadeId: orto }, ...percentual(50) });
      await regraAtiva(t, { limites: { convenioId: saude }, ...percentual(30) });

      const comConvenio = { comissao: { profissionais: [{ id: t.ana }], convenioId: saude } };
      const [primeira] = await lancar(t, comConvenio);

      expect(valores((await baixar(t, primeira.id)).comissoes)).toEqual([30_000]);

      await pedir(t.dono, 'PATCH', `/financeiro/profissionais/${t.ana}`, { especialidadeId: orto });

      const [segunda] = await lancar(t, comConvenio);

      expect(valores((await baixar(t, segunda.id)).comissoes)).toEqual([50_000]);
    });
  });

  describe('geração', () => {
    it('vira conta a pagar em Comissões, com o vencimento da regra, dividida entre as pessoas', async () => {
      const t = await cenario();
      const bia = (await pedir(t.dono, 'POST', '/financeiro/profissionais', { nome: 'Bia' })).id;

      await regraAtiva(t, { ...percentual(40), vencimento: { tipo: 'dia_do_mes_seguinte', dia: 5 } });

      const [conta] = await lancar(t, {
        comissao: { profissionais: [{ id: t.ana, parte: 60 }, { id: bia, parte: 40 }] },
      });

      await baixar(t, conta.id);

      const contas = await aPagar(t);

      expect(valores(contas)).toEqual([16_000, 24_000]);

      for (const item of contas) {
        expect(item).toMatchObject({
          categoria: { nome: 'Comissões' },
          vencimento: '2027-01-05',
          status: 'aberto',
        });
      }

      expect(contas.map((item) => item.contraparte).sort()).toEqual(['Ana', 'Bia']);
    });

    it('a mesma chave repetida, até ao mesmo tempo, gera a comissão uma vez só', async () => {
      const t = await cenario();

      await regraAtiva(t, percentual(10));

      const [conta] = await lancar(t);
      const corpo = corpoDaBaixa(t);
      const enviar = () => chamar(t.dono, 'POST', `/financeiro/lancamentos/${conta.id}/baixas`, corpo);

      await Promise.all([enviar(), enviar()]);
      expect((await enviar()).statusCode).toBe(OK);
      expect(valores(await comissoes(t))).toEqual([10_000]);
      expect(await aPagar(t)).toHaveLength(1);
    });

    it('duas baixas parciais ao mesmo tempo somam a comissão do pagamento único', async () => {
      const t = await cenario();

      await regraAtiva(t, percentual(33.33));

      const [conta] = await lancar(t, { valorCentavos: 100 });

      await Promise.all([
        baixar(t, conta.id, { valorCentavos: 50 }),
        baixar(t, conta.id, { valorCentavos: 50 }),
      ]);

      // 100 x 33,33% = 33,33; sem enxergar uma à outra, dariam 17 + 17 = 34.
      expect(valores(await comissoes(t)).reduce((a, b) => a + b, 0)).toBe(33);
    });

    it('juros não entram; comissão zero não gera conta nem derruba a baixa', async () => {
      const t = await cenario();

      await regraAtiva(t, percentual(40, { abaterCusto: true }));

      const [comJuros] = await lancar(t);

      expect(valores((await baixar(t, comJuros.id, { jurosCentavos: 2000 })).comissoes)).toEqual([40_000]);

      const [semLucro] = await lancar(t, {
        comissao: { profissionais: [{ id: t.ana }], custoCentavos: 200_000 },
      });

      expect((await baixar(t, semLucro.id)).comissoes).toEqual([]);
    });

    it('parcelado: fixo e custo são da venda inteira; as pessoas vão em todas as parcelas', async () => {
      const t = await cenario();

      await regraAtiva(t, {
        limites: { categoriaId: t.servico },
        calculo: { tipo: 'fixo', valorCentavos: 5000 },
      });

      await regraAtiva(t, { limites: { categoriaId: t.produto }, ...percentual(50, { abaterCusto: true }) });

      const parcelado = {
        repeticao: { tipo: 'parcelamento', parcelas: 10, frequencia: 'mensal' },
        comissao: { profissionais: [{ id: t.ana }], custoCentavos: 20_000 },
      };
      const doFixo = await lancar(t, parcelado);
      const doPercentual = await lancar(t, { ...parcelado, categoriaId: t.produto });

      expect(doFixo).toHaveLength(10);
      expect(valores((await baixar(t, doFixo[3].id, { valorCentavos: 10_000 })).comissoes)).toEqual([500]);
      expect(doPercentual[3].comissao.custoCentavos).toBe(2000);
      // (100 - 20) x 50%
      expect(valores((await baixar(t, doPercentual[3].id, { valorCentavos: 10_000 })).comissoes)).toEqual([4000]);
    });

    it('recorrência: cada ocorrência leva a comissão, até a que o job cria depois', async () => {
      const t = await cenario();

      await regraAtiva(t, { calculo: { tipo: 'fixo', valorCentavos: 5000 } });

      const hoje = new Date().toISOString().slice(0, 10);
      const ocorrencias = await lancar(t, {
        vencimento: hoje,
        repeticao: { tipo: 'recorrencia', frequencia: 'mensal' },
      });
      const daquiAUmAno = new Date();

      daquiAUmAno.setUTCFullYear(daquiAUmAno.getUTCFullYear() + 1);
      await executarManutencao(daquiAUmAno, { tenantIds: [t.id], clientes: [] });

      const { itens } = await pedir(t.dono, 'GET', '/financeiro/lancamentos?natureza=receber&perPage=100');

      expect(itens.length).toBeGreaterThan(ocorrencias.length);
      expect(itens.every((item) => item.comissao?.profissionais[0].id === t.ana)).toBe(true);
      expect(valores((await baixar(t, itens.at(-1).id)).comissoes)).toEqual([5000]);
    });

    it('categoria Comissões arquivada não derruba a baixa; conta a pagar e plataforma não geram', async () => {
      const t = await cenario();
      const categorias = await pedir(t.dono, 'GET', '/financeiro/categorias');

      await regraAtiva(t, percentual(10));

      await pedir(
        t.dono,
        'PATCH',
        `/financeiro/categorias/${categorias.find((item) => item.nome === 'Comissões').id}`,
        { arquivada: true },
      );

      const [conta] = await lancar(t);

      expect(valores((await baixar(t, conta.id)).comissoes)).toEqual([10_000]);

      const [pagar] = await aPagar(t);

      expect((await baixar(t, pagar.id, { valorCentavos: 10_000 })).comissoes).toEqual([]);

      await lancarPagamentos(
        t.id,
        [
          {
            id: randomUUID(),
            tenantId: t.id,
            tenantNome: 'Cliente',
            valorCentavos: 5000,
            forma: 'pix',
            pagoEm: '2026-12-10',
            vencimento: '2026-12-10',
          },
        ],
        { categoriaChave: 'venda_servico', formas: { pix: 'pix' } },
      );

      expect(await comissoes(t)).toHaveLength(1);
    });
  });

  describe('assistente', () => {
    /** Liga a IA do atendimento no tenant (o assistente usa o teto dele), com um modelo falso. */
    async function comIa(t) {
      await prisma.tenantModule.create({ data: { tenantId: t.id, moduleKey: MODULO_ATENDIMENTO } });

      await prisma.tenantModuleFeature.create({
        data: { tenantId: t.id, moduleKey: MODULO_ATENDIMENTO, featureKey: ATENDIMENTO_FEATURES.IA },
      });

      await prisma.$executeRaw`
        INSERT INTO modulo_atendimento.config_ia (tenant_id, teto_mensal_centavos)
        VALUES (${t.id}::uuid, 10000)
      `;

      await invalidarFeatures(t.id);
      await invalidarAcessoModulo(t.id);
    }

    async function conversar(t, resposta, ...falas) {
      vi.stubGlobal(
        'fetch',
        vi.fn(
          async () =>
            new globalThis.Response(
              JSON.stringify({
                choices: [{ message: { content: JSON.stringify(resposta) } }],
                usage: { prompt_tokens: 10, completion_tokens: 10 },
              }),
              { status: 200, headers: { 'content-type': 'application/json' } },
            ),
        ),
      );

      try {
        return await pedir(
          t.dono,
          'POST',
          '/assistente/propostas',
          {
            alvo: COMISSAO.TIPO_DE_REGRA,
            mensagens: falas.map((texto, i) => ({ autor: i % 2 ? 'assistente' : 'cliente', texto })),
          },
          OK,
        );
      } finally {
        vi.unstubAllGlobals();
      }
    }

    it('descreve em português, pergunta o que falta, confirma, e a baixa real dá o valor do exemplo', async () => {
      vi.stubEnv('IA_BASE_URL', 'https://ia.smoke.invalid/v1');
      vi.stubEnv('IA_API_KEY', 'chave-de-teste');
      vi.stubEnv('IA_MODELO', 'gpt-4o-mini');

      const t = await cenario();

      await comIa(t);

      const pedido = 'A Ana recebe 40% depois do custo do laboratório';
      const resposta = {
        situacao: 'proposta',
        acao: 'criar',
        dados: {
          profissionalId: t.ana,
          percentual: 40,
          abaterCusto: true,
          vencimento: { tipo: 'dia_do_mes_seguinte', dia: 5 },
        },
        citacoes: {
          profissionalId: 'Ana',
          percentual: '40%',
          abaterCusto: 'custo do laboratório',
          vencimento: 'dia 5',
        },
      };

      expect(await conversar(t, resposta, pedido)).toMatchObject({
        situacao: 'pergunta',
        campo: 'vencimento',
      });

      const proposta = await conversar(t, resposta, pedido, 'Quando vence?', 'todo dia 5');

      expect(proposta).toMatchObject({ situacao: 'proposta', salvar: { caminho: '/regras' } });

      // A tela grava, mostra a prévia do rascunho e o DONO confirma.
      const regra = await pedir(t.dono, proposta.salvar.metodo, proposta.salvar.caminho, {
        ...proposta.dados,
        textoOriginal: proposta.textoOriginal,
      });

      expect(regra).toMatchObject({ origem: 'assistente', versaoAtiva: null });
      expect((await ativar(t, regra)).statusCode).toBe(OK);

      const { exemplo } = proposta.previa;
      const [conta] = await lancar(t, {
        valorCentavos: exemplo.valorCentavos,
        comissao: { profissionais: [{ id: t.ana }], custoCentavos: exemplo.custoCentavos },
      });
      const baixa = await baixar(t, conta.id, {
        valorCentavos: exemplo.valorCentavos,
        forma: exemplo.forma,
      });

      expect(valores(baixa.comissoes)).toEqual([exemplo.comissaoCentavos]);

      const mudanca = await conversar(
        t,
        {
          situacao: 'proposta',
          acao: 'alterar',
          id: regra.id,
          dados: { percentual: 50 },
          citacoes: { id: 'comissão da Ana', percentual: '50%' },
        },
        'Muda a comissão da Ana de 40% para 50%',
      );
      const mudada = await pedir(t.dono, mudanca.salvar.metodo, mudanca.salvar.caminho, {
        ...mudanca.dados,
        textoOriginal: mudanca.textoOriginal,
      });

      // Até confirmar, vale a versão anterior.
      expect(mudada).toMatchObject({ versaoAtiva: 1, rascunho: { calculo: { percentual: 50 } } });
      vi.unstubAllEnvs();
    });
  });

  describe('excedente: o desconto que quita deixa a comissão anterior maior que a devida', () => {
    const DESCONTO = { valorCentavos: 10_000, descontoCentavos: 40_000 };

    /** R$ 1.000 com custo de R$ 400, regra de 40%: R$ 500 pagos geram R$ 120. */
    async function comCusto(partes = [50_000]) {
      const t = await cenario();

      await regraAtiva(t, percentual(40, { abaterCusto: true }));

      const [conta] = await lancar(t, {
        comissao: { profissionais: [{ id: t.ana }], custoCentavos: 40_000 },
      });
      const baixas = [];

      for (const valorCentavos of partes) {
        baixas.push(await baixar(t, conta.id, { valorCentavos }));
      }

      return { t, conta, baixas };
    }

    it.each([
      ['paga', 12_000],
      ['paga em parte', 5000],
      ['não paga', 0],
    ])('comissão %s: vira pendência só da diferença e a conta a pagar não muda', async (_nome, pago) => {
      const { t, conta } = await comCusto();
      const [pagar] = await aPagar(t);

      if (pago > 0) {
        await baixar(t, pagar.id, { valorCentavos: pago });
      }

      const quitacao = await baixar(t, conta.id, DESCONTO);

      expect(quitacao.comissoes).toMatchObject([
        { estado: 'pendente', excedente: true, valorCentavos: 4000, lancamentoId: null, vencimento: null },
      ]);

      expect(valores(await aPagar(t))).toEqual([12_000]);

      const [pendente, ...outras] = await comissoes(t, '?estado=pendente');

      expect(outras).toEqual([]);
      expect(pendente.origem).toMatchObject({ lancamentoId: conta.id });
      expect(await comissoes(t, '?estado=gerada')).toMatchObject([{ excedente: false, valorCentavos: 12_000 }]);

      const resolvida = await pedir(t.dono, 'POST', `/financeiro/comissoes/${pendente.id}/resolver`, {}, OK);

      expect(resolvida).toMatchObject({ estado: 'resolvida', excedente: true });
      expect(valores(await aPagar(t))).toEqual([12_000]);
    });

    it('cada pessoa tem o seu excedente', async () => {
      const t = await cenario();
      const bia = (await pedir(t.dono, 'POST', '/financeiro/profissionais', { nome: 'Bia' })).id;

      await regraAtiva(t, percentual(40, { abaterCusto: true }));

      const [conta] = await lancar(t, {
        comissao: {
          profissionais: [{ id: t.ana, parte: 60 }, { id: bia, parte: 40 }],
          custoCentavos: 40_000,
        },
      });

      await baixar(t, conta.id, { valorCentavos: 50_000 });

      const { comissoes: geradas } = await baixar(t, conta.id, DESCONTO);

      expect(valores(geradas)).toEqual([1600, 2400]);
      expect(geradas.every((item) => item.excedente && item.estado === 'pendente')).toBe(true);
    });

    it('sem comissão anterior não há o que devolver: nenhuma pendência', async () => {
      const t = await cenario();
      const [conta] = await lancar(t, {
        comissao: { profissionais: [{ id: t.ana }], custoCentavos: 40_000 },
      });

      await baixar(t, conta.id, { valorCentavos: 50_000 });
      await regraAtiva(t, percentual(40, { abaterCusto: true }));
      await baixar(t, conta.id, DESCONTO);

      expect(await comissoes(t)).toEqual([]);
    });

    it('estornar a baixa com desconto cancela o excedente; pagar o resto inteiro soma o certo', async () => {
      const { t, conta } = await comCusto();
      const quitacao = await baixar(t, conta.id, DESCONTO);

      await estornar(t, quitacao.id);
      expect(await comissoes(t, '?estado=pendente')).toEqual([]);
      expect(await comissoes(t, '?estado=cancelada')).toMatchObject([{ excedente: true }]);

      await baixar(t, conta.id, { valorCentavos: 50_000 });
      expect(valores(await aPagar(t))).toEqual([12_000, 12_000]);
    });

    it('estornar a origem de uma comissão já paga deixa uma pendência só, a do estorno', async () => {
      const { t, conta, baixas } = await comCusto();
      const [pagar] = await aPagar(t);

      await baixar(t, pagar.id, { valorCentavos: 12_000 });
      await baixar(t, conta.id, DESCONTO);
      await estornar(t, baixas[0].id);

      expect(await comissoes(t, '?estado=pendente')).toMatchObject([
        { excedente: false, valorCentavos: 12_000 },
      ]);
    });

    it('estornar uma das baixas anteriores refaz o valor do excedente', async () => {
      const { t, conta, baixas } = await comCusto([10_000, 40_000]);

      await baixar(t, conta.id, DESCONTO);
      expect(valores(await comissoes(t, '?estado=pendente'))).toEqual([4000]);

      // Sobra a de R$ 100, que gerou R$ 24; com o desconto, nada é devido.
      await estornar(t, baixas[1].id);
      expect(valores(await comissoes(t, '?estado=pendente'))).toEqual([2400]);
    });
  });

  describe('estorno', () => {
    async function comComissao() {
      const t = await cenario();

      await regraAtiva(t, percentual(10));

      const [conta] = await lancar(t);
      const baixa = await baixar(t, conta.id);
      const [pagar] = await aPagar(t);

      return { t, conta, baixa, pagar };
    }

    it('comissão não paga é cancelada e não volta pela lixeira; nova baixa gera outra', async () => {
      const { t, conta, baixa, pagar } = await comComissao();

      await estornar(t, baixa.id);

      expect(await aPagar(t)).toEqual([]);
      expect(await comissoes(t)).toMatchObject([{ estado: 'cancelada', valorCentavos: 10_000 }]);

      expect(
        (await chamar(t.dono, 'POST', `/financeiro/lancamentos/${pagar.id}/restaurar`)).statusCode,
      ).toBe(CONFLICT);

      await baixar(t, conta.id);
      expect(valores(await aPagar(t))).toEqual([10_000]);
    });

    it.each([
      ['paga', 10_000],
      ['paga em parte', 4000],
    ])('comissão %s: o caixa não muda e fica pendente até o DONO resolver', async (_nome, valorCentavos) => {
      const { t, baixa, pagar } = await comComissao();

      await baixar(t, pagar.id, { valorCentavos });
      await estornar(t, baixa.id);

      const [pendente] = await comissoes(t, '?estado=pendente');

      expect(pendente).toMatchObject({ profissional: { id: t.ana, nome: 'Ana' }, valorCentavos: 10_000 });
      expect(await aPagar(t)).toHaveLength(1);

      const url = `/financeiro/comissoes/${pendente.id}/resolver`;

      expect(await pedir(t.dono, 'POST', url, { observacao: 'Desconta em janeiro' }, OK)).toMatchObject({
        estado: 'resolvida',
        observacao: 'Desconta em janeiro',
      });

      expect((await chamar(t.dono, 'POST', url, {})).statusCode).toBe(CONFLICT);
      expect(await comissoes(t, '?estado=pendente')).toEqual([]);
    });

    it('estornar depois o pagamento da própria comissão pendente a cancela', async () => {
      const { t, baixa, pagar } = await comComissao();
      const paga = await baixar(t, pagar.id, { valorCentavos: 10_000 });

      await estornar(t, baixa.id);
      await estornar(t, paga.id);

      expect(await comissoes(t)).toMatchObject([{ estado: 'cancelada' }]);
      expect(await aPagar(t)).toEqual([]);
    });

    it('resolvida: estornar depois o pagamento da comissão ainda a cancela', async () => {
      const { t, baixa, pagar } = await comComissao();
      const paga = await baixar(t, pagar.id, { valorCentavos: 4000 });

      await estornar(t, baixa.id);

      const [pendente] = await comissoes(t, '?estado=pendente');

      await pedir(t.dono, 'POST', `/financeiro/comissoes/${pendente.id}/resolver`, {}, OK);
      await estornar(t, paga.id);
      expect(await aPagar(t)).toEqual([]);
    });

    it('a purga da lixeira não apaga a pendência', async () => {
      const { t, conta, baixa, pagar } = await comComissao();

      await baixar(t, pagar.id, { valorCentavos: 10_000 });
      await estornar(t, baixa.id);
      await pedir(t.dono, 'DELETE', `/financeiro/lancamentos/${conta.id}`);
      await purgarLixeira(t.id, new Date(Date.now() + 60_000));

      expect(await comissoes(t, '?estado=pendente')).toHaveLength(1);
    });

    it('pagar a comissão e estornar a origem ao mesmo tempo nunca deixa comissão paga e cancelada', async () => {
      const { t, baixa, pagar } = await comComissao();
      const [pagamento] = await Promise.all([
        chamar(
          t.dono,
          'POST',
          `/financeiro/lancamentos/${pagar.id}/baixas`,
          corpoDaBaixa(t, { valorCentavos: 10_000 }),
        ),
        estornar(t, baixa.id),
      ]);
      const [comissao] = await comissoes(t);

      expect(comissao.estado).toBe(pagamento.statusCode === CREATED ? 'pendente' : 'cancelada');
    });
  });
});
