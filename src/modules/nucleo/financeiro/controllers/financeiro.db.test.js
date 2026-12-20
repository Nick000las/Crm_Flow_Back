/* eslint-disable no-magic-numbers -- centavos, datas, quantidades e códigos HTTP de fixture */
import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { setTimeout as esperar } from 'node:timers/promises';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '#api/app.js';
import { configurarArmazenamento } from '#core/armazenamento/armazenamento.js';
import { amostra,AMOSTRAS } from '#core/armazenamento/testing/amostras.js';
import { criarProvedorFalso } from '#core/armazenamento/testing/s3-falso.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { invalidarFeatures } from '#core/tenant/feature-flags.js';
import { TenantManagement } from '#core/tenant/management.js';
import { reconciliarTenant as reconciliarCrm } from '#modules/nucleo/crm/services/reconcile.service.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { diaCivilNoFuso } from '#shared/validators/index.js';

import { gerarOcorrencias } from '../adapters/lancamentos.repository.js';
import { MODULO_FINANCEIRO } from '../constants.js';
import { executarManutencao } from '../services/manutencao.service.js';
import { reconciliarTenant } from '../services/reconcile.service.js';

/**
 * M7.1 da sprint de negócio contra o Postgres: o núcleo do financeiro.
 * Categorias padrão, contas, lançamentos em centavos, parcelamento,
 * recorrência (12 à frente, job idempotente), baixa (parcial, juros,
 * desconto, idempotente, estorno), edição e exclusão de série, lixeira,
 * transferência, fluxo de caixa no fuso do tenant, comprovante, pessoa do CRM,
 * papel DONO, isolamento e a dependência do CRM.
 *
 * GRAVA no banco de `DATABASE_URL`: tenants SMOKE, apagados no fim. Só roda
 * com `CRM_DB_TESTS=1`. Exige a migration 0120.
 */

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const DIA_MS = 86_400_000;
const FRONTEIRA = 'fronteira-fin';

rodar('M7.1: financeiro no banco', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantsCriados = [];
  let app;
  let dono;
  let operador;
  let outroDono;
  let tenantB;
  let donoB;

  async function criarTenant(rotulo, fusoHorario = 'America/Sao_Paulo') {
    const id = randomUUID();

    tenantsCriados.push(id);

    await prisma.tenant.create({
      data: {
        id,
        nome: `SMOKE m71 ${rotulo}`,
        subdomain: `smoke-m71-${id.slice(0, TAMANHO_SUFIXO)}`,
        fusoHorario,
      },
    });

    await prisma.tenantModule.createMany({
      data: ['crm', MODULO_FINANCEIRO].map((moduleKey) => ({ tenantId: id, moduleKey })),
    });

    // A mesclagem de pessoas (teste do job) exige a flag de duplicidade do CRM.
    await prisma.tenantModuleFeature.create({
      data: { tenantId: id, moduleKey: 'crm', featureKey: 'crm.duplicidade' },
    });

    await invalidarFeatures(id);
    await reconciliarCrm(id);
    await reconciliarTenant(id);

    return id;
  }

  async function criarUsuario(tenant, role) {
    const usuario = await prisma.usuario.create({
      data: {
        tenantId: tenant,
        nome: `Usuário ${role}`,
        email: `${role.toLowerCase()}-${randomUUID()}@smoke.invalid`,
        role,
        senhaHash: 'x',
        ativo: true,
      },
    });

    return { tenantId: tenant, userId: usuario.id, role };
  }

  const comToken = (ctx) => ({ authorization: `Bearer ${signAccessToken(app, ctx)}` });

  const chamar = (ctx, method, url, payload) =>
    app.inject({ method, url, headers: comToken(ctx), payload });

  async function ok(resposta, status = HTTP_STATUS.OK) {
    expect(resposta.statusCode, resposta.body).toBe(status);

    return resposta.json().data;
  }

  const categorias = async (ctx) => ok(await chamar(ctx, 'GET', '/financeiro/categorias'));

  async function categoriaPorNome(ctx, nome) {
    return (await categorias(ctx)).find((categoria) => categoria.nome === nome);
  }

  async function criarConta(ctx, nome, saldoInicialCentavos = 0) {
    return ok(
      await chamar(ctx, 'POST', '/financeiro/contas', { nome, saldoInicialCentavos }),
      HTTP_STATUS.CREATED,
    );
  }

  async function criarLancamento(ctx, dados) {
    return ok(
      await chamar(ctx, 'POST', '/financeiro/lancamentos', {
        natureza: 'receber',
        descricao: 'Serviço',
        ...dados,
      }),
      HTTP_STATUS.CREATED,
    );
  }

  const lerLancamento = async (ctx, id) =>
    ok(await chamar(ctx, 'GET', `/financeiro/lancamentos/${id}`));

  const baixar = (ctx, lancamentoId, dados) =>
    chamar(ctx, 'POST', `/financeiro/lancamentos/${lancamentoId}/baixas`, {
      chave: randomUUID(),
      forma: 'pix',
      ...dados,
    });

  async function saldoDaConta(ctx, contaId) {
    const contas = await ok(await chamar(ctx, 'GET', '/financeiro/contas'));

    return contas.find((conta) => conta.id === contaId).saldoAtualCentavos;
  }

  function multipart(mime, conteudo, nome) {
    const cabecalho = Buffer.from(
      `--${FRONTEIRA}\r\nContent-Disposition: form-data; name="arquivo"; filename="${nome}"\r\nContent-Type: ${mime}\r\n\r\n`,
    );

    return Buffer.concat([cabecalho, conteudo, Buffer.from(`\r\n--${FRONTEIRA}--\r\n`)]);
  }

  /**
   * Trava o lançamento numa transação à parte, dispara `pedido` (que fica esperando a trava),
   * grava uma baixa enquanto ele espera e solta. Prova a checagem feita depois da trava.
   */
  async function comBaixaDuranteATrava(lancamentoId, contaId, pedido) {
    let resposta;

    await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`
          SELECT id FROM modulo_financeiro.fin_lancamento WHERE id = ${lancamentoId}::uuid FOR UPDATE
        `;

        resposta = pedido();

        await esperar(500);

        await tx.$executeRaw`
          INSERT INTO modulo_financeiro.fin_baixa
            (tenant_id, lancamento_id, conta_id, chave, forma, valor_centavos, data, criado_por)
          VALUES
            (${dono.tenantId}::uuid, ${lancamentoId}::uuid, ${contaId}::uuid, ${randomUUID()}::uuid,
             'pix', 100, '2026-12-01', ${dono.userId}::uuid)
        `;
      },
      { timeout: 30_000 },
    );

    return resposta;
  }

  const enviarComprovante = (ctx, baixaId, mime = 'application/pdf') =>
    app.inject({
      method: 'PUT',
      url: `/financeiro/baixas/${baixaId}/comprovante`,
      headers: {
        ...comToken(ctx),
        'content-type': `multipart/form-data; boundary=${FRONTEIRA}`,
      },
      payload: multipart(mime, mime in AMOSTRAS ? amostra(mime) : Buffer.from('texto'), `comprovante.${mime.split('/')[1]}`),
    });

  beforeAll(async () => {
    app = await buildApp({ config: loadEnv(), logger: false });
    await app.ready();
    // Depois do buildApp, que configura o armazenamento pelo ambiente.
    configurarArmazenamento({ provedor: criarProvedorFalso() });

    const tenantA = await criarTenant('A');

    tenantB = await criarTenant('B');
    dono = await criarUsuario(tenantA, ROLES.DONO);
    operador = await criarUsuario(tenantA, ROLES.OPERADOR);
    outroDono = await criarUsuario(tenantB, ROLES.DONO);
    donoB = outroDono;
  });

  afterAll(async () => {
    await app?.close();

    if (tenantsCriados.length > 0) {
      await prisma.$executeRaw`DELETE FROM modulo_crm.leads WHERE tenant_id = ANY(${tenantsCriados}::uuid[])`;
      await prisma.tenant.deleteMany({ where: { id: { in: tenantsCriados } } });
    }

    await encerrarCache();
  });

  describe('módulo e papel', () => {
    it('contratar o financeiro sem o CRM dá 400; desligar o CRM com o financeiro dá 409', async () => {
      await expect(
        TenantManagement.atualizarModulosTenant(tenantB, [MODULO_FINANCEIRO]),
      ).rejects.toMatchObject({ statusCode: HTTP_STATUS.BAD_REQUEST });

      await expect(TenantManagement.desligarModuleTenant(tenantB, 'crm')).rejects.toMatchObject({
        statusCode: HTTP_STATUS.CONFLICT,
      });

      const ativos = await prisma.tenantModule.findMany({
        where: { tenantId: tenantB, disabledAt: null },
        select: { moduleKey: true },
      });

      expect(ativos.map((linha) => linha.moduleKey).sort()).toEqual(['crm', MODULO_FINANCEIRO]);
    });

    it('o OPERADOR não vê o financeiro (403)', async () => {
      for (const url of [
        '/financeiro/lancamentos',
        '/financeiro/categorias',
        '/financeiro/contas',
        '/financeiro/fluxo',
      ]) {
        expect((await chamar(operador, 'GET', url)).statusCode).toBe(HTTP_STATUS.FORBIDDEN);
      }
    });

    it('outro tenant não lê o lançamento (404) e não o vê na lista', async () => {
      const [lancamento] = await criarLancamento(dono, {
        valorCentavos: 1000,
        vencimento: '2027-01-10',
      });

      expect((await chamar(outroDono, 'GET', `/financeiro/lancamentos/${lancamento.id}`)).statusCode).toBe(
        HTTP_STATUS.NOT_FOUND,
      );

      const lista = await ok(await chamar(outroDono, 'GET', '/financeiro/lancamentos'));

      expect(lista.itens.some((item) => item.id === lancamento.id)).toBe(false);
    });
  });

  describe('categorias', () => {
    it('o tenant nasce com a lista padrão, e o reconcile de novo não duplica', async () => {
      await reconciliarTenant(dono.tenantId);

      const lista = await categorias(dono);
      const nomes = (tipo) =>
        lista
          .filter((categoria) => categoria.tipo === tipo)
          .map((categoria) => categoria.nome)
          .sort();

      expect(nomes('receita')).toEqual(['Outras receitas', 'Venda de produto', 'Venda de serviço']);

      expect(nomes('despesa')).toEqual(
        [
          'Aluguel',
          'Comissões',
          'Fornecedores',
          'Impostos',
          'Marketing',
          'Outras despesas',
          'Salários',
          'Software e sistemas',
          'Tarifas bancárias',
        ].sort(),
      );
    });

    it('cria, recusa nome repetido, renomeia e arquiva', async () => {
      const criada = await ok(
        await chamar(dono, 'POST', '/financeiro/categorias', { tipo: 'despesa', nome: 'Viagens' }),
        HTTP_STATUS.CREATED,
      );

      expect(
        (await chamar(dono, 'POST', '/financeiro/categorias', { tipo: 'despesa', nome: ' viagens ' }))
          .statusCode,
      ).toBe(HTTP_STATUS.CONFLICT);

      const renomeada = await ok(
        await chamar(dono, 'PATCH', `/financeiro/categorias/${criada.id}`, { nome: 'Viagens e hotel' }),
      );

      expect(renomeada.nome).toBe('Viagens e hotel');

      await ok(await chamar(dono, 'PATCH', `/financeiro/categorias/${criada.id}`, { arquivada: true }));

      expect((await categorias(dono)).some((categoria) => categoria.id === criada.id)).toBe(false);

      const comArquivadas = await ok(
        await chamar(dono, 'GET', '/financeiro/categorias?incluirArquivadas=true'),
      );

      expect(comArquivadas.find((categoria) => categoria.id === criada.id).arquivada).toBe(true);

      // Arquivada não entra em lançamento novo.
      const recusado = await chamar(dono, 'POST', '/financeiro/lancamentos', {
        natureza: 'pagar',
        descricao: 'Hotel',
        valorCentavos: 100,
        vencimento: '2027-01-10',
        categoriaId: criada.id,
      });

      expect(recusado.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    });

    it('a categoria tem de casar com a natureza (receita ↔ a receber)', async () => {
      const aluguel = await categoriaPorNome(dono, 'Aluguel');
      const resposta = await chamar(dono, 'POST', '/financeiro/lancamentos', {
        natureza: 'receber',
        descricao: 'Errado',
        valorCentavos: 100,
        vencimento: '2027-01-10',
        categoriaId: aluguel.id,
      });

      expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    });
  });

  describe('lançamentos e séries', () => {
    it('valor só em centavos inteiros e positivos', async () => {
      for (const valorCentavos of [10.5, -1, 0, '100']) {
        const resposta = await chamar(dono, 'POST', '/financeiro/lancamentos', {
          natureza: 'receber',
          descricao: 'X',
          valorCentavos,
          vencimento: '2027-01-10',
        });

        expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
      }
    });

    it('parcelamento: sobra na primeira, frequência escolhida, mês curto no último dia', async () => {
      const parcelas = await criarLancamento(dono, {
        valorCentavos: 10_000,
        vencimento: '2027-01-31',
        repeticao: { tipo: 'parcelamento', parcelas: 3, frequencia: 'mensal' },
      });

      expect(parcelas.map((item) => item.valorCentavos)).toEqual([3334, 3333, 3333]);

      expect(parcelas.map((item) => item.vencimento)).toEqual([
        '2027-01-31',
        '2027-02-28',
        '2027-03-31',
      ]);

      expect(parcelas.map((item) => item.serie.ordem)).toEqual([1, 2, 3]);
      expect(parcelas[0].serie).toMatchObject({ tipo: 'parcelamento', totalParcelas: 3 });

      const semanal = await criarLancamento(dono, {
        valorCentavos: 300,
        vencimento: '2027-01-01',
        repeticao: { tipo: 'parcelamento', parcelas: 3, frequencia: 'semanal' },
      });

      expect(semanal.map((item) => item.vencimento)).toEqual([
        '2027-01-01',
        '2027-01-08',
        '2027-01-15',
      ]);
    });

    it('recorrência: cria 12, o job mantém 12 à frente e é idempotente; termina na data', async () => {
      const hoje = diaCivilNoFuso(new Date(), 'America/Sao_Paulo');
      const criadas = await criarLancamento(dono, {
        natureza: 'pagar',
        descricao: 'Aluguel recorrente',
        valorCentavos: 150_000,
        vencimento: hoje,
        repeticao: { tipo: 'recorrencia', frequencia: 'mensal' },
      });

      expect(criadas).toHaveLength(12);

      const serieId = criadas[0].serie.id;
      const contar = async () =>
        Number(
          (
            await prisma.$queryRaw`SELECT count(*)::int AS n FROM modulo_financeiro.fin_lancamento WHERE serie_id = ${serieId}::uuid`
          )[0].n,
        );

      // Dois meses depois: o job completa as 12 à frente.
      const depois = new Date(Date.now() + 62 * DIA_MS);

      await executarManutencao(depois, { tenantIds: tenantsCriados });

      const total = await contar();

      expect(total).toBeGreaterThanOrEqual(14);

      await executarManutencao(depois, { tenantIds: tenantsCriados });
      expect(await contar()).toBe(total);

      const comFim = await criarLancamento(dono, {
        valorCentavos: 100,
        vencimento: '2027-01-10',
        repeticao: { tipo: 'recorrencia', frequencia: 'mensal', termino: '2027-03-10' },
      });

      expect(comFim.map((item) => item.vencimento)).toEqual([
        '2027-01-10',
        '2027-02-10',
        '2027-03-10',
      ]);
    });

    it('pessoa do CRM: devolve o título; id que não existe dá 400', async () => {
      const pessoa = await ok(
        await chamar(dono, 'POST', '/crm/leads', {
          nome: 'Cliente Financeiro',
          email: `${randomUUID()}@smoke.invalid`,
        }),
        HTTP_STATUS.CREATED,
      );

      const [lancamento] = await criarLancamento(dono, {
        valorCentavos: 500,
        vencimento: '2027-01-10',
        pessoaId: pessoa.id,
      });

      expect(lancamento.pessoa).toMatchObject({ id: pessoa.id, titulo: 'Cliente Financeiro' });

      const filtrada = await ok(
        await chamar(dono, 'GET', `/financeiro/lancamentos?pessoaId=${pessoa.id}`),
      );

      expect(filtrada.itens.map((item) => item.id)).toEqual([lancamento.id]);

      const recusado = await chamar(dono, 'POST', '/financeiro/lancamentos', {
        natureza: 'receber',
        descricao: 'X',
        valorCentavos: 100,
        vencimento: '2027-01-10',
        pessoaId: randomUUID(),
      });

      expect(recusado.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    });
  });

  describe('baixa e estorno', () => {
    it('parcial, idempotente, acima do saldo, desconto, juros, data futura e estorno', async () => {
      const conta = await criarConta(dono, `Banco ${randomUUID().slice(0, 6)}`, 1000);
      const [lancamento] = await criarLancamento(dono, {
        valorCentavos: 10_000,
        vencimento: '2026-12-01',
      });

      const chave = randomUUID();
      const primeira = await ok(
        await baixar(dono, lancamento.id, { chave, contaId: conta.id, valorCentavos: 4000 }),
        HTTP_STATUS.CREATED,
      );

      // O mesmo pedido repetido devolve a mesma baixa.
      const repetida = await ok(
        await baixar(dono, lancamento.id, { chave, contaId: conta.id, valorCentavos: 4000 }),
      );

      expect(repetida.id).toBe(primeira.id);

      let lido = await lerLancamento(dono, lancamento.id);

      expect(lido).toMatchObject({ status: 'parcial', saldoCentavos: 6000 });
      expect(lido.baixas).toHaveLength(1);

      // Acima do saldo sem juros, e desconto que não quita: 400.
      expect(
        (await baixar(dono, lancamento.id, { contaId: conta.id, valorCentavos: 7000 })).statusCode,
      ).toBe(HTTP_STATUS.BAD_REQUEST);

      expect(
        (
          await baixar(dono, lancamento.id, {
            contaId: conta.id,
            valorCentavos: 4000,
            descontoCentavos: 1000,
          })
        ).statusCode,
      ).toBe(HTTP_STATUS.BAD_REQUEST);

      // Data futura: 400.
      expect(
        (
          await baixar(dono, lancamento.id, {
            contaId: conta.id,
            valorCentavos: 100,
            data: '2999-01-01',
          })
        ).statusCode,
      ).toBe(HTTP_STATUS.BAD_REQUEST);

      // Quita com desconto e juros.
      await ok(
        await baixar(dono, lancamento.id, {
          contaId: conta.id,
          valorCentavos: 5000,
          descontoCentavos: 1000,
          jurosCentavos: 200,
          data: '2026-12-02',
        }),
        HTTP_STATUS.CREATED,
      );

      lido = await lerLancamento(dono, lancamento.id);
      expect(lido).toMatchObject({ status: 'quitado', saldoCentavos: 0, atrasado: false });

      // Saldo da conta: inicial + valor + juros (desconto não move dinheiro).
      expect(await saldoDaConta(dono, conta.id)).toBe(1000 + 4000 + 5000 + 200);

      // Estorno com motivo reabre o saldo; estornar de novo dá 409.
      expect(
        (await chamar(dono, 'POST', `/financeiro/baixas/${primeira.id}/estornar`, {})).statusCode,
      ).toBe(HTTP_STATUS.BAD_REQUEST);

      await ok(
        await chamar(dono, 'POST', `/financeiro/baixas/${primeira.id}/estornar`, {
          motivo: 'Pix devolvido',
        }),
      );

      lido = await lerLancamento(dono, lancamento.id);
      expect(lido).toMatchObject({ status: 'parcial', saldoCentavos: 4000 });

      const estornada = lido.baixas.find((baixa) => baixa.id === primeira.id);

      expect(estornada).toMatchObject({ motivoEstorno: 'Pix devolvido', estornadaPor: dono.userId });
      expect(await saldoDaConta(dono, conta.id)).toBe(1000 + 5000 + 200);

      expect(
        (
          await chamar(dono, 'POST', `/financeiro/baixas/${primeira.id}/estornar`, {
            motivo: 'De novo',
          })
        ).statusCode,
      ).toBe(HTTP_STATUS.CONFLICT);
    });

    it('sem data, a baixa cai no dia de hoje no fuso do tenant', async () => {
      const fuso = 'Pacific/Kiritimati';
      const tenantFuso = await criarTenant('fuso', fuso);
      const donoFuso = await criarUsuario(tenantFuso, ROLES.DONO);
      const conta = await criarConta(donoFuso, 'Caixa');
      const [lancamento] = await criarLancamento(donoFuso, {
        valorCentavos: 100,
        vencimento: '2027-01-10',
      });

      const baixa = await ok(
        await baixar(donoFuso, lancamento.id, { contaId: conta.id, valorCentavos: 100 }),
        HTTP_STATUS.CREATED,
      );

      expect(baixa.data).toBe(diaCivilNoFuso(new Date(), fuso));
    });

    it('comprovante: um por baixa, troca o anterior, URL só para o DONO', async () => {
      const conta = await criarConta(dono, `Comprovantes ${randomUUID().slice(0, 6)}`);
      const [lancamento] = await criarLancamento(dono, {
        valorCentavos: 100,
        vencimento: '2026-12-01',
      });

      const baixa = await ok(
        await baixar(dono, lancamento.id, { contaId: conta.id, valorCentavos: 100 }),
        HTTP_STATUS.CREATED,
      );

      const primeiro = await ok(await enviarComprovante(dono, baixa.id));
      const segundo = await ok(await enviarComprovante(dono, baixa.id, 'image/png'));

      expect(segundo.arquivoId).not.toBe(primeiro.arquivoId);

      const url = await ok(await chamar(dono, 'GET', `/financeiro/baixas/${baixa.id}/comprovante`));

      expect(url.url).toEqual(expect.any(String));

      expect(
        (await chamar(operador, 'GET', `/financeiro/baixas/${baixa.id}/comprovante`)).statusCode,
      ).toBe(HTTP_STATUS.FORBIDDEN);

      expect(
        (await chamar(outroDono, 'GET', `/financeiro/baixas/${baixa.id}/comprovante`)).statusCode,
      ).toBe(HTTP_STATUS.NOT_FOUND);

      expect((await enviarComprovante(dono, baixa.id, 'text/plain')).statusCode).toBe(
        HTTP_STATUS.BAD_REQUEST,
      );
    });
  });

  describe('edição e exclusão', () => {
    it('com baixa, só os dados descritivos mudam', async () => {
      const conta = await criarConta(dono, `Edição ${randomUUID().slice(0, 6)}`);
      const [lancamento] = await criarLancamento(dono, {
        valorCentavos: 1000,
        vencimento: '2026-12-01',
      });

      await ok(
        await baixar(dono, lancamento.id, { contaId: conta.id, valorCentavos: 100 }),
        HTTP_STATUS.CREATED,
      );

      expect(
        (await chamar(dono, 'PATCH', `/financeiro/lancamentos/${lancamento.id}`, { valorCentavos: 2000 }))
          .statusCode,
      ).toBe(HTTP_STATUS.CONFLICT);

      expect(
        (await chamar(dono, 'PATCH', `/financeiro/lancamentos/${lancamento.id}`, { vencimento: '2027-01-01' }))
          .statusCode,
      ).toBe(HTTP_STATUS.CONFLICT);

      const editado = await ok(
        await chamar(dono, 'PATCH', `/financeiro/lancamentos/${lancamento.id}`, {
          descricao: 'Nova descrição',
          observacao: 'Ok',
        }),
      );

      expect(editado.lancamento).toMatchObject({ descricao: 'Nova descrição', observacao: 'Ok' });

      // Com baixa, não exclui.
      expect(
        (await chamar(dono, 'DELETE', `/financeiro/lancamentos/${lancamento.id}`)).statusCode,
      ).toBe(HTTP_STATUS.CONFLICT);
    });

    it('série: "esta e as próximas" pula a baixada e não mexe nas anteriores', async () => {
      const conta = await criarConta(dono, `Série ${randomUUID().slice(0, 6)}`);
      const parcelas = await criarLancamento(dono, {
        valorCentavos: 4000,
        vencimento: '2027-01-10',
        repeticao: { tipo: 'parcelamento', parcelas: 4, frequencia: 'mensal' },
      });

      await ok(
        await baixar(dono, parcelas[2].id, { contaId: conta.id, valorCentavos: 1000 }),
        HTTP_STATUS.CREATED,
      );

      const resultado = await ok(
        await chamar(dono, 'PATCH', `/financeiro/lancamentos/${parcelas[1].id}`, {
          escopo: 'proximas',
          valorCentavos: 5000,
          vencimento: '2027-02-15',
        }),
      );

      expect(resultado.atualizados).toBe(2);

      const lidas = await Promise.all(parcelas.map((item) => lerLancamento(dono, item.id)));

      expect(lidas.map((item) => item.valorCentavos)).toEqual([1000, 5000, 1000, 5000]);

      expect(lidas.map((item) => item.vencimento)).toEqual([
        '2027-01-10',
        '2027-02-15',
        '2027-03-10',
        '2027-04-15',
      ]);
    });

    it('lixeira: some da lista, restaura, e a purga apaga depois de 30 dias', async () => {
      const [lancamento] = await criarLancamento(dono, {
        valorCentavos: 100,
        vencimento: '2027-01-10',
        descricao: `Lixeira ${randomUUID()}`,
      });

      await ok(await chamar(dono, 'DELETE', `/financeiro/lancamentos/${lancamento.id}`));

      const busca = `busca=${encodeURIComponent(lancamento.descricao)}`;
      const ativos = await ok(await chamar(dono, 'GET', `/financeiro/lancamentos?${busca}`));

      expect(ativos.total).toBe(0);

      const lixeira = await ok(
        await chamar(dono, 'GET', `/financeiro/lancamentos?${busca}&lixeira=true`),
      );

      expect(lixeira.itens.map((item) => item.id)).toEqual([lancamento.id]);

      await ok(await chamar(dono, 'POST', `/financeiro/lancamentos/${lancamento.id}/restaurar`));
      expect((await lerLancamento(dono, lancamento.id)).excluidoEm).toBeNull();

      await ok(await chamar(dono, 'DELETE', `/financeiro/lancamentos/${lancamento.id}`));

      // 29 dias depois ainda está; 31 dias depois, a purga apaga.
      await executarManutencao(new Date(Date.now() + 29 * DIA_MS), { tenantIds: tenantsCriados });

      expect((await chamar(dono, 'GET', `/financeiro/lancamentos/${lancamento.id}`)).statusCode).toBe(
        HTTP_STATUS.OK,
      );

      await executarManutencao(new Date(Date.now() + 31 * DIA_MS), { tenantIds: tenantsCriados });

      expect((await chamar(dono, 'GET', `/financeiro/lancamentos/${lancamento.id}`)).statusCode).toBe(
        HTTP_STATUS.NOT_FOUND,
      );
    });

    it('excluir "esta e as próximas" da recorrência encerra a série', async () => {
      const criadas = await criarLancamento(dono, {
        valorCentavos: 100,
        vencimento: diaCivilNoFuso(new Date(), 'America/Sao_Paulo'),
        repeticao: { tipo: 'recorrencia', frequencia: 'semanal' },
      });

      const resultado = await ok(
        await chamar(dono, 'DELETE', `/financeiro/lancamentos/${criadas[4].id}?escopo=proximas`),
      );

      expect(resultado.excluidos).toBe(8);

      await executarManutencao(new Date(Date.now() + 120 * DIA_MS), { tenantIds: tenantsCriados });

      const ativas = await prisma.$queryRaw`
        SELECT count(*)::int AS n FROM modulo_financeiro.fin_lancamento
        WHERE serie_id = ${criadas[0].serie.id}::uuid AND excluido_em IS NULL
      `;

      expect(ativas[0].n).toBe(4);
    });
  });

  describe('transferência e fluxo de caixa', () => {
    it('transferência move entre contas, não é receita nem despesa, e estorna', async () => {
      const origem = await criarConta(donoB, 'Banco B', 10_000);
      const destino = await criarConta(donoB, 'Caixa B', 0);

      const transferencia = await ok(
        await chamar(donoB, 'POST', '/financeiro/transferencias', {
          chave: randomUUID(),
          contaOrigemId: origem.id,
          contaDestinoId: destino.id,
          valorCentavos: 2500,
          data: '2026-11-15',
        }),
        HTTP_STATUS.CREATED,
      );

      expect(await saldoDaConta(donoB, origem.id)).toBe(7500);
      expect(await saldoDaConta(donoB, destino.id)).toBe(2500);

      const fluxo = await ok(
        await chamar(donoB, 'GET', '/financeiro/fluxo?de=2026-11-01&ate=2026-11-30&agrupar=mes'),
      );

      expect(fluxo.periodos[0].realizado).toMatchObject({ entradasCentavos: 0, saidasCentavos: 0 });

      const porConta = await ok(
        await chamar(
          donoB,
          'GET',
          `/financeiro/fluxo?de=2026-11-01&ate=2026-11-30&agrupar=mes&contaId=${destino.id}`,
        ),
      );

      expect(porConta.periodos[0].realizado.transferenciasEntradaCentavos).toBe(2500);
      expect(porConta.periodos[0].previsto).toBeNull();

      await ok(
        await chamar(donoB, 'POST', `/financeiro/transferencias/${transferencia.id}/estornar`, {
          motivo: 'Lançada errada',
        }),
      );

      expect(await saldoDaConta(donoB, origem.id)).toBe(10_000);
    });

    it('fluxo: realizado + previsto por mês e por dia, com saldo acumulado', async () => {
      const conta = await criarConta(donoB, 'Fluxo B', 0);
      const [recebido] = await criarLancamento(donoB, {
        valorCentavos: 5000,
        vencimento: '2026-11-03',
      });

      await ok(
        await baixar(donoB, recebido.id, {
          contaId: conta.id,
          valorCentavos: 5000,
          data: '2026-11-04',
        }),
        HTTP_STATUS.CREATED,
      );

      await criarLancamento(donoB, {
        natureza: 'pagar',
        descricao: 'Fornecedor',
        valorCentavos: 2000,
        vencimento: '2026-11-10',
      });

      await criarLancamento(donoB, { valorCentavos: 3000, vencimento: '2027-01-05' });

      // Saldo inicial do tenant B: 10.000 (Banco B) + 0 + 0 — a transferência
      // estornada não conta.
      const mensal = await ok(
        await chamar(donoB, 'GET', '/financeiro/fluxo?de=2026-11-01&ate=2027-01-31&agrupar=mes'),
      );

      expect(mensal.saldoInicialCentavos).toBe(10_000);

      expect(mensal.periodos.map((periodo) => periodo.inicio)).toEqual([
        '2026-11-01',
        '2026-12-01',
        '2027-01-01',
      ]);

      expect(mensal.periodos[0]).toMatchObject({
        realizado: { entradasCentavos: 5000, saidasCentavos: 0 },
        previsto: { entradasCentavos: 0, saidasCentavos: 2000 },
        saldoRealizadoCentavos: 15_000,
        saldoProjetadoCentavos: 13_000,
      });

      expect(mensal.periodos[2]).toMatchObject({
        previsto: { entradasCentavos: 3000, saidasCentavos: 0 },
        saldoRealizadoCentavos: 15_000,
        saldoProjetadoCentavos: 16_000,
      });

      const diario = await ok(
        await chamar(donoB, 'GET', '/financeiro/fluxo?de=2026-11-04&ate=2026-11-05&agrupar=dia'),
      );

      expect(diario.periodos.map((periodo) => periodo.realizado.entradasCentavos)).toEqual([
        5000, 0,
      ]);

      expect(
        (await chamar(donoB, 'GET', '/financeiro/fluxo?de=2026-12-01&ate=2026-11-01')).statusCode,
      ).toBe(HTTP_STATUS.BAD_REQUEST);
    });
  });

  describe('corridas e job (revisão)', () => {
    it('duas baixas simultâneas com chaves diferentes nunca passam do saldo', async () => {
      const conta = await criarConta(dono, `Corrida ${randomUUID().slice(0, 6)}`);
      const [lancamento] = await criarLancamento(dono, {
        valorCentavos: 10_000,
        vencimento: '2026-12-01',
      });

      const respostas = await Promise.all(
        [1, 2, 3].map(() =>
          baixar(dono, lancamento.id, { contaId: conta.id, valorCentavos: 6000 }),
        ),
      );

      expect(respostas.map((resposta) => resposta.statusCode).sort()).toEqual([201, 400, 400]);

      expect(await lerLancamento(dono, lancamento.id)).toMatchObject({
        status: 'parcial',
        abatidoCentavos: 6000,
        saldoCentavos: 4000,
      });
    });

    it('exclusão correndo com baixa: só um dos dois vence, e nunca fica baixa na lixeira', async () => {
      const conta = await criarConta(dono, `Corrida exclusão ${randomUUID().slice(0, 6)}`);

      for (let rodada = 0; rodada < 3; rodada += 1) {
        const [lancamento] = await criarLancamento(dono, {
          valorCentavos: 1000,
          vencimento: '2026-12-01',
        });

        const [baixa, exclusao] = await Promise.all([
          baixar(dono, lancamento.id, { contaId: conta.id, valorCentavos: 500 }),
          chamar(dono, 'DELETE', `/financeiro/lancamentos/${lancamento.id}`),
        ]);

        expect([
          [201, 409],
          [409, 200],
        ]).toContainEqual([baixa.statusCode, exclusao.statusCode]);

        const lido = await lerLancamento(dono, lancamento.id);

        expect(lido.excluidoEm === null).toBe(baixa.statusCode === 201);
      }
    });

    it('a baixa gravada enquanto a exclusão espera a trava barra a exclusão (409)', async () => {
      const conta = await criarConta(dono, `Trava exclusão ${randomUUID().slice(0, 6)}`);
      const [lancamento] = await criarLancamento(dono, {
        valorCentavos: 1000,
        vencimento: '2026-12-01',
      });

      const resposta = await comBaixaDuranteATrava(lancamento.id, conta.id, () =>
        chamar(dono, 'DELETE', `/financeiro/lancamentos/${lancamento.id}`),
      );

      expect((await resposta).statusCode).toBe(HTTP_STATUS.CONFLICT);
      expect((await lerLancamento(dono, lancamento.id)).excluidoEm).toBeNull();
    });

    it('a baixa gravada enquanto a edição do valor espera a trava barra a edição (409)', async () => {
      const conta = await criarConta(dono, `Trava edição ${randomUUID().slice(0, 6)}`);
      const [lancamento] = await criarLancamento(dono, {
        valorCentavos: 1000,
        vencimento: '2026-12-01',
      });

      const resposta = await comBaixaDuranteATrava(lancamento.id, conta.id, () =>
        chamar(dono, 'PATCH', `/financeiro/lancamentos/${lancamento.id}`, {
          escopo: 'esta',
          valorCentavos: 50,
        }),
      );

      expect((await resposta).statusCode).toBe(HTTP_STATUS.CONFLICT);
      expect((await lerLancamento(dono, lancamento.id)).valorCentavos).toBe(1000);
    });

    it('o job não cria com a âncora velha nem depois do encerramento da série', async () => {
      const criadas = await criarLancamento(dono, {
        valorCentavos: 100,
        vencimento: '2027-01-05',
        repeticao: { tipo: 'recorrencia', frequencia: 'mensal' },
      });
      const serieId = criadas[0].serie.id;
      const proxima = [{ ordem: 13, vencimento: '2028-01-05' }];

      // A âncora mudou depois que o job leu a série: nada é criado.
      expect(
        await gerarOcorrencias(dono.tenantId, serieId, { ancora: '2027-01-06', ancoraOrdem: 1 }, proxima),
      ).toBe(0);

      // Encerrada depois da 12ª: a 13ª não nasce, nem com a âncora certa.
      await prisma.$executeRaw`
        UPDATE modulo_financeiro.fin_serie SET encerrada_apos_ordem = 12 WHERE id = ${serieId}::uuid
      `;

      expect(
        await gerarOcorrencias(dono.tenantId, serieId, { ancora: '2027-01-05', ancoraOrdem: 1 }, proxima),
      ).toBe(0);

      const [{ total }] = await prisma.$queryRaw`
        SELECT count(*)::int AS total FROM modulo_financeiro.fin_lancamento WHERE serie_id = ${serieId}::uuid
      `;

      expect(total).toBe(12);
    });

    it('transferência: a mesma chave com outro valor é 409; sem data, o reenvio é o mesmo pedido', async () => {
      const origem = await criarConta(dono, `Chave origem ${randomUUID().slice(0, 6)}`, 10_000);
      const destino = await criarConta(dono, `Chave destino ${randomUUID().slice(0, 6)}`);
      const pedido = {
        chave: randomUUID(),
        contaOrigemId: origem.id,
        contaDestinoId: destino.id,
        valorCentavos: 300,
      };

      await ok(await chamar(dono, 'POST', '/financeiro/transferencias', pedido), HTTP_STATUS.CREATED);
      await ok(await chamar(dono, 'POST', '/financeiro/transferencias', pedido));

      expect(
        (
          await chamar(dono, 'POST', '/financeiro/transferencias', {
            ...pedido,
            valorCentavos: 400,
          })
        ).statusCode,
      ).toBe(HTTP_STATUS.CONFLICT);

      expect(await saldoDaConta(dono, destino.id)).toBe(300);
    });

    it('a mesma chave com outro valor é 409, não a baixa antiga', async () => {
      const conta = await criarConta(dono, `Chave ${randomUUID().slice(0, 6)}`);
      const [lancamento] = await criarLancamento(dono, {
        valorCentavos: 1000,
        vencimento: '2026-12-01',
      });
      const chave = randomUUID();

      await ok(
        await baixar(dono, lancamento.id, { chave, contaId: conta.id, valorCentavos: 100 }),
        HTTP_STATUS.CREATED,
      );

      expect(
        (await baixar(dono, lancamento.id, { chave, contaId: conta.id, valorCentavos: 200 }))
          .statusCode,
      ).toBe(HTTP_STATUS.CONFLICT);
    });

    it('o job troca a pessoa mesclada no CRM pela principal', async () => {
      const novaPessoa = async (nome) =>
        (
          await ok(
            await chamar(dono, 'POST', '/crm/leads', {
              nome,
              email: `${randomUUID()}@smoke.invalid`,
            }),
            HTTP_STATUS.CREATED,
          )
        ).id;
      const principalId = await novaPessoa('Principal Financeiro');
      const secundarioId = await novaPessoa('Secundário Financeiro');
      const [lancamento] = await criarLancamento(dono, {
        valorCentavos: 100,
        vencimento: '2027-01-10',
        pessoaId: secundarioId,
      });

      await ok(
        await chamar(dono, 'POST', '/crm/leads/merge', { principalId, secundarioId }),
      );

      await executarManutencao(new Date(), { tenantIds: tenantsCriados });

      const [linha] = await prisma.$queryRaw`
        SELECT pessoa_id FROM modulo_financeiro.fin_lancamento WHERE id = ${lancamento.id}::uuid
      `;

      expect(linha.pessoa_id).toBe(principalId);
      expect((await lerLancamento(dono, lancamento.id)).pessoa.id).toBe(principalId);
    });

    it('a ocorrência excluída da recorrência não volta depois da purga', async () => {
      const hoje = diaCivilNoFuso(new Date(), 'America/Sao_Paulo');
      const criadas = await criarLancamento(dono, {
        valorCentavos: 100,
        vencimento: hoje,
        repeticao: { tipo: 'recorrencia', frequencia: 'semanal', termino: criadasAte(hoje) },
      });

      expect(criadas).toHaveLength(3);

      await ok(await chamar(dono, 'DELETE', `/financeiro/lancamentos/${criadas[2].id}`));
      await executarManutencao(new Date(Date.now() + 31 * DIA_MS), { tenantIds: tenantsCriados });
      await executarManutencao(new Date(), { tenantIds: tenantsCriados });

      const linhas = await prisma.$queryRaw`
        SELECT ordem FROM modulo_financeiro.fin_lancamento
        WHERE serie_id = ${criadas[0].serie.id}::uuid ORDER BY ordem
      `;

      expect(linhas.map((linha) => linha.ordem)).toEqual([1, 2]);
    });

    it('data fora de 2000–2100 é 400, não 500', async () => {
      const resposta = await chamar(dono, 'POST', '/financeiro/lancamentos', {
        natureza: 'receber',
        descricao: 'X',
        valorCentavos: 100,
        vencimento: '9999-12-31',
        repeticao: { tipo: 'recorrencia', frequencia: 'mensal' },
      });

      expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    });
  });
});

/** Término que deixa 3 ocorrências semanais a partir de `hoje`. */
function criadasAte(hoje) {
  return new Date(Date.parse(`${hoje}T00:00:00Z`) + 14 * DIA_MS).toISOString().slice(0, 10);
}
