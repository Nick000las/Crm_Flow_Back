/* eslint-disable no-magic-numbers -- centavos, datas, quantidades e códigos HTTP de fixture */
import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { setTimeout as esperar } from 'node:timers/promises';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { configurarArmazenamento } from '#core/armazenamento/armazenamento.js';
import { amostra,AMOSTRAS } from '#core/armazenamento/testing/amostras.js';
import { criarProvedorFalso } from '#core/armazenamento/testing/s3-falso.js';
import { signAccessToken, signImpersonationToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { MODO_IMPERSONACAO } from '#core/impersonacao/constants.js';
import {
  abrirSessao,
  responderImpersonacao,
  solicitarImpersonacao,
} from '#core/impersonacao/impersonacao.js';
import { registrarPagamentoManual } from '#core/tenant/cobranca.js';
import { invalidarFeatures } from '#core/tenant/feature-flags.js';
import { TenantManagement } from '#core/tenant/management.js';
import { reconciliarTenant as reconciliarCrm } from '#modules/nucleo/crm/services/reconcile.service.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';
import { diaCivilNoFuso } from '#shared/validators/index.js';

import { gerarOcorrencias } from '../adapters/lancamentos.repository.js';
import { MODULO_FINANCEIRO } from '../constants.js';
import { primeiroVencimentoDaRecorrencia } from '../services/calculo.js';
import { executarManutencao } from '../services/manutencao.service.js';
import { importarPagamentosDeClientes } from '../services/plataforma.service.js';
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

  /** Uma categoria comum da natureza (a categoria é obrigatória desde 20/12). */
  async function categoriaDe(ctx, natureza = 'receber') {
    return (await categoriaPorNome(ctx, natureza === 'receber' ? 'Venda de serviço' : 'Aluguel')).id;
  }

  async function criarLancamento(ctx, dados) {
    const natureza = dados.natureza ?? 'receber';

    return ok(
      await chamar(ctx, 'POST', '/financeiro/lancamentos', {
        natureza,
        descricao: 'Serviço',
        categoriaId: await categoriaDe(ctx, natureza),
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
          categoriaId: await categoriaDe(dono),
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
        categoriaId: await categoriaDe(dono),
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
        categoriaId: await categoriaDe(dono),
        valorCentavos: 100,
        vencimento: '9999-12-31',
        repeticao: { tipo: 'recorrencia', frequencia: 'mensal' },
      });

      expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    });
  });

  describe('decisões do dono de 20/12', () => {
    const hojeSp = () => diaCivilNoFuso(new Date(), 'America/Sao_Paulo');
    const diasAntes = (dia, dias) =>
      new Date(Date.parse(`${dia}T00:00:00Z`) - dias * DIA_MS).toISOString().slice(0, 10);

    it('categoria obrigatória; "Outro" exige o texto livre e não é arquivada', async () => {
      const base = { natureza: 'receber', descricao: 'Consultoria', valorCentavos: 100, vencimento: '2027-02-01' };
      const outras = await categoriaPorNome(dono, 'Outras receitas');

      expect(outras.exigeDetalhe).toBe(true);
      expect((await categoriaPorNome(dono, 'Venda de serviço')).exigeDetalhe).toBe(false);

      // Sem categoria; "Outro" sem texto; texto numa categoria comum: 400.
      for (const corpo of [
        base,
        { ...base, categoriaId: outras.id },
        { ...base, categoriaId: outras.id, categoriaDetalhe: '   ' },
        { ...base, categoriaId: await categoriaDe(dono), categoriaDetalhe: 'Não cabe' },
      ]) {
        expect((await chamar(dono, 'POST', '/financeiro/lancamentos', corpo)).statusCode).toBe(
          HTTP_STATUS.BAD_REQUEST,
        );
      }

      const [criado] = await criarLancamento(dono, {
        ...base,
        categoriaId: outras.id,
        categoriaDetalhe: 'Palestra',
      });

      expect(criado).toMatchObject({ categoria: { id: outras.id }, categoriaDetalhe: 'Palestra' });

      // Trocar para uma categoria comum limpa o texto; tirar a categoria é 400.
      const editado = await ok(
        await chamar(dono, 'PATCH', `/financeiro/lancamentos/${criado.id}`, {
          escopo: 'esta',
          categoriaId: await categoriaDe(dono),
        }),
      );

      expect(editado.lancamento.categoriaDetalhe).toBeNull();

      expect(
        (
          await chamar(dono, 'PATCH', `/financeiro/lancamentos/${criado.id}`, {
            escopo: 'esta',
            categoriaId: null,
          })
        ).statusCode,
      ).toBe(HTTP_STATUS.BAD_REQUEST);

      // Voltar para "Outro" exige o texto.
      expect(
        (
          await chamar(dono, 'PATCH', `/financeiro/lancamentos/${criado.id}`, {
            escopo: 'esta',
            categoriaId: outras.id,
          })
        ).statusCode,
      ).toBe(HTTP_STATUS.BAD_REQUEST);

      expect(
        (await chamar(dono, 'PATCH', `/financeiro/categorias/${outras.id}`, { arquivada: true }))
          .statusCode,
      ).toBe(HTTP_STATUS.CONFLICT);
    });

    it('recorrência: o primeiro vencimento vai até 1 mês antes de hoje; o parcelado não tem limite', async () => {
      const hoje = hojeSp();
      const antiga = await chamar(dono, 'POST', '/financeiro/lancamentos', {
        natureza: 'receber',
        descricao: 'Mensalidade',
        categoriaId: await categoriaDe(dono),
        valorCentavos: 100,
        vencimento: diasAntes(hoje, 70),
        repeticao: { tipo: 'recorrencia', frequencia: 'mensal' },
      });

      expect(antiga.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
      expect(antiga.json().error.fields).toHaveProperty('vencimento');

      await criarLancamento(dono, {
        valorCentavos: 100,
        vencimento: diasAntes(hoje, 20),
        repeticao: { tipo: 'recorrencia', frequencia: 'mensal' },
      });

      await criarLancamento(dono, {
        valorCentavos: 300,
        vencimento: diasAntes(hoje, 400),
        repeticao: { tipo: 'parcelamento', parcelas: 3, frequencia: 'mensal' },
      });
    });

    it('recorrência: a borda é exatamente 1 mês; reenviar o vencimento atual não é mover', async () => {
      const limite = primeiroVencimentoDaRecorrencia(hojeSp());
      const recorrencia = async (vencimento) =>
        chamar(dono, 'POST', '/financeiro/lancamentos', {
          natureza: 'receber',
          descricao: 'Borda',
          categoriaId: await categoriaDe(dono),
          valorCentavos: 100,
          vencimento,
          repeticao: { tipo: 'recorrencia', frequencia: 'mensal' },
        });

      expect((await recorrencia(diasAntes(limite, 1))).statusCode).toBe(HTTP_STATUS.BAD_REQUEST);

      const [primeira] = await ok(await recorrencia(limite), HTTP_STATUS.CREATED);
      const antigo = diasAntes(limite, 60);

      // Uma ocorrência que já venceu há muito (a série é de antes da regra).
      await prisma.$executeRaw`
        UPDATE modulo_financeiro.fin_lancamento SET vencimento = ${antigo}::date WHERE id = ${primeira.id}::uuid
      `;

      await ok(
        await chamar(dono, 'PATCH', `/financeiro/lancamentos/${primeira.id}`, {
          escopo: 'proximas',
          descricao: 'Borda editada',
          vencimento: antigo,
        }),
      );
    });

    it('"esta e as próximas": o texto livre só fica onde a categoria é "Outro"', async () => {
      const outras = await categoriaPorNome(dono, 'Outras receitas');
      const parcelas = await criarLancamento(dono, {
        valorCentavos: 300,
        vencimento: '2027-03-01',
        categoriaId: outras.id,
        categoriaDetalhe: 'A',
        repeticao: { tipo: 'parcelamento', parcelas: 3, frequencia: 'mensal' },
      });
      const editar = (id, corpo) =>
        chamar(dono, 'PATCH', `/financeiro/lancamentos/${id}`, corpo);
      const detalhes = async () =>
        Promise.all(
          parcelas.map(async ({ id }) => {
            const lido = await lerLancamento(dono, id);

            return [lido.categoria.id === outras.id, lido.categoriaDetalhe];
          }),
        );

      // A 3ª vai para uma categoria comum; a 2ª ganha um texto próprio.
      await ok(await editar(parcelas[2].id, { escopo: 'esta', categoriaId: await categoriaDe(dono) }));
      await ok(await editar(parcelas[1].id, { escopo: 'esta', categoriaDetalhe: 'C' }));

      // Reenviar a mesma categoria sem texto não sobrescreve o texto das próximas.
      await ok(await editar(parcelas[0].id, { escopo: 'proximas', categoriaId: outras.id, descricao: 'X' }));

      expect(await detalhes()).toEqual([
        [true, 'A'],
        [true, 'C'],
        [false, null],
      ]);

      // O texto novo vai só para as "Outro"; a 3ª continua sem texto.
      await ok(await editar(parcelas[0].id, { escopo: 'proximas', categoriaDetalhe: 'B' }));

      expect(await detalhes()).toEqual([
        [true, 'B'],
        [true, 'B'],
        [false, null],
      ]);
    });

    it('o reconcile adota a categoria "Outro" que o tenant criou com o mesmo nome', async () => {
      const tenant = await criarTenant('adota');
      const donoNovo = await criarUsuario(tenant, ROLES.DONO);
      const [{ id }] = await prisma.$queryRaw`
        UPDATE modulo_financeiro.fin_categoria SET chave_padrao = NULL
        WHERE tenant_id = ${tenant}::uuid AND chave_padrao = 'outras_receitas'
        RETURNING id::text
      `;

      await reconciliarTenant(tenant);

      const outras = (await categorias(donoNovo)).filter((categoria) => categoria.nome === 'Outras receitas');

      expect(outras).toEqual([expect.objectContaining({ id, exigeDetalhe: true })]);
    });

    it('fluxo: os atrasados vêm num resumo à parte, fora dos períodos', async () => {
      const tenant = await criarTenant('atrasados');
      const donoNovo = await criarUsuario(tenant, ROLES.DONO);
      const hoje = hojeSp();

      await criarLancamento(donoNovo, { valorCentavos: 500, vencimento: diasAntes(hoje, 10) });
      await criarLancamento(donoNovo, { valorCentavos: 700, vencimento: diasAntes(hoje, 40) });

      await criarLancamento(donoNovo, {
        natureza: 'pagar',
        valorCentavos: 200,
        vencimento: diasAntes(hoje, 5),
      });

      // Não está atrasado: vence hoje.
      await criarLancamento(donoNovo, { valorCentavos: 900, vencimento: hoje });

      const fluxo = await ok(await chamar(donoNovo, 'GET', '/financeiro/fluxo'));

      expect(fluxo.atrasados).toEqual({
        receber: { centavos: 1200, quantidade: 2 },
        pagar: { centavos: 200, quantidade: 1 },
      });

      const conta = await criarConta(donoNovo, 'Banco');
      const porConta = await ok(
        await chamar(donoNovo, 'GET', `/financeiro/fluxo?contaId=${conta.id}`),
      );

      expect(porConta.atrasados).toBeNull();
    });

    it('suporte: o financeiro é pedido à parte; negado, nem lê; concedido, só lê', async () => {
      const tenant = await criarTenant('suporte');
      const donoNovo = await criarUsuario(tenant, ROLES.DONO);
      const plataforma = await criarTenant('plataforma');
      const master = await criarUsuario(plataforma, ROLES.MASTER);
      const pedir = (modulosSensiveis) =>
        solicitarImpersonacao({
          tenantId: tenant,
          masterId: master.userId,
          motivo: 'Investigar um erro no financeiro',
          modo: MODO_IMPERSONACAO.ACAO,
          duracaoMinutos: 60,
          modulosSensiveis,
        });
      const sessao = async (id) => {
        const aberta = await abrirSessao({ id, masterId: master.userId });

        return { authorization: `Bearer ${signImpersonationToken(app, aberta.tenantContext, aberta.segundos)}` };
      };
      const encerrar = (id) =>
        prisma.$executeRaw`UPDATE public.impersonacoes SET estado = 'encerrada', encerrado_em = now() WHERE id = ${id}::uuid`;

      // Pedir um módulo que não é sensível é 400.
      await expect(pedir(['crm'])).rejects.toMatchObject({ statusCode: HTTP_STATUS.BAD_REQUEST });

      // Pedido sem o financeiro: a sessão não lê nada dele.
      const semPedido = await pedir([]);

      expect(semPedido.modulosSensiveisPedidos).toEqual([]);

      await expect(
        responderImpersonacao({
          tenantId: tenant,
          id: semPedido.id,
          donoId: donoNovo.userId,
          aprovar: true,
          modulosSensiveis: ['financeiro'],
        }),
      ).rejects.toMatchObject({ statusCode: HTTP_STATUS.BAD_REQUEST });

      await responderImpersonacao({ tenantId: tenant, id: semPedido.id, donoId: donoNovo.userId, aprovar: true });

      // As regras de comissão são do financeiro, mesmo servidas pela rota do core.
      const regra = await ok(
        await chamar(donoNovo, 'POST', '/regras', {
          tipo: 'financeiro.comissao',
          nome: 'Comissão',
          dados: { calculo: { tipo: 'percentual', percentual: 10 }, vencimento: { tipo: 'mesmo_dia' } },
        }),
        HTTP_STATUS.CREATED,
      );
      const lerRegras = async (headers, caminho = '') =>
        app.inject({ method: 'GET', url: `/regras${caminho}`, headers });
      const semFinanceiro = await sessao(semPedido.id);

      expect((await lerRegras(semFinanceiro)).json().data).toEqual([]);
      expect((await lerRegras(semFinanceiro, '/tipos')).json().data).toEqual([]);

      for (const caminho of ['', '/previa', '/versoes']) {
        const lida = await lerRegras(semFinanceiro, `/${regra.id}${caminho}`);

        expect(lida.json().error?.code).toBe(ERROR_CODES.IMPERSONACAO_MODULO_NEGADO);
      }

      const negado = await app.inject({
        method: 'GET',
        url: '/financeiro/categorias',
        headers: await sessao(semPedido.id),
      });

      expect(negado.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
      expect(negado.json().error.code).toBe(ERROR_CODES.IMPERSONACAO_MODULO_NEGADO);

      // O PUT do comprovante fica num escopo filho (multipart): também leva a marca.
      const comprovanteNegado = await app.inject({
        method: 'PUT',
        url: `/financeiro/baixas/${randomUUID()}/comprovante`,
        headers: await sessao(semPedido.id),
        payload: {},
      });

      expect(comprovanteNegado.json().error.code).toBe(ERROR_CODES.IMPERSONACAO_MODULO_NEGADO);
      await encerrar(semPedido.id);

      // Pedido com o financeiro, e o DONO nega só ele.
      const negadoPeloDono = await pedir(['financeiro']);
      const aprovadoSem = await responderImpersonacao({
        tenantId: tenant,
        id: negadoPeloDono.id,
        donoId: donoNovo.userId,
        aprovar: true,
        modulosSensiveis: [],
      });

      expect(aprovadoSem).toMatchObject({ modulosSensiveisPedidos: ['financeiro'], modulosSensiveis: [] });

      expect(
        (
          await app.inject({
            method: 'GET',
            url: '/financeiro/lancamentos',
            headers: await sessao(negadoPeloDono.id),
          })
        ).statusCode,
      ).toBe(HTTP_STATUS.FORBIDDEN);

      await encerrar(negadoPeloDono.id);

      // Concedido: lê, mas não escreve, mesmo no modo ação.
      const concedido = await pedir(['financeiro']);

      await responderImpersonacao({ tenantId: tenant, id: concedido.id, donoId: donoNovo.userId, aprovar: true });

      const headers = await sessao(concedido.id);

      expect((await lerRegras(headers, `/${regra.id}/previa`)).statusCode).toBe(HTTP_STATUS.OK);

      expect(
        (await app.inject({ method: 'GET', url: '/financeiro/categorias', headers })).statusCode,
      ).toBe(HTTP_STATUS.OK);

      const escrita = await app.inject({
        method: 'POST',
        url: '/financeiro/contas',
        headers,
        payload: { nome: 'Do suporte', saldoInicialCentavos: 0 },
      });

      expect(escrita.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
      expect(escrita.json().error.code).toBe(ERROR_CODES.IMPERSONACAO_SOMENTE_LEITURA);

      const comprovante = await app.inject({
        method: 'PUT',
        url: `/financeiro/baixas/${randomUUID()}/comprovante`,
        headers,
        payload: {},
      });

      expect(comprovante.json().error.code).toBe(ERROR_CODES.IMPERSONACAO_SOMENTE_LEITURA);
      await encerrar(concedido.id);
    });
  });

  describe('M7.2: conciliação do extrato', () => {
    const LINHAS = '/financeiro/extratos/linhas';

    const enviarExtrato = (ctx, contaId, conteudo, nome = 'extrato.csv') =>
      app.inject({
        method: 'POST',
        url: `/financeiro/extratos?contaId=${contaId}`,
        headers: {
          ...comToken(ctx),
          'content-type': `multipart/form-data; boundary=${FRONTEIRA}`,
        },
        payload: multipart('text/csv', Buffer.from(conteudo), nome),
      });

    const novoLancamento = async (ctx, dados) => (await criarLancamento(ctx, dados))[0];

    const csv = (...linhas) => `data;descricao;valor\n${linhas.join('\n')}\n`;

    async function importar(ctx, contaId, conteudo, nome) {
      return ok(await enviarExtrato(ctx, contaId, conteudo, nome), HTTP_STATUS.CREATED);
    }

    const listarLinhas = async (ctx, consulta = '') =>
      ok(await chamar(ctx, 'GET', `${LINHAS}?perPage=100${consulta}`));

    async function linhaDe(ctx, contaId, descricao, situacao = 'pendente') {
      const { itens } = await listarLinhas(ctx, `&contaId=${contaId}&situacao=${situacao}`);

      return itens.find((item) => item.descricao === descricao);
    }

    const conciliar = (ctx, linhaId, corpo) =>
      chamar(ctx, 'POST', `${LINHAS}/${linhaId}/conciliar`, corpo);

    const acaoDaLinha = (ctx, linhaId, acao) =>
      chamar(ctx, 'POST', `${LINHAS}/${linhaId}/${acao}`, {});

    async function baixasAtivasDe(ctx, lancamentoId) {
      const lancamento = await lerLancamento(ctx, lancamentoId);

      return lancamento.baixas.filter((baixa) => !baixa.estornadaEm);
    }

    it('importa OFX e CSV; reimportar não duplica; erros e papel', async () => {
      const conta = await criarConta(dono, 'Extrato A');
      const outra = await criarConta(dono, 'Extrato B');
      const arquivo = csv('03/12/2026;PIX JOAO;"1.500,50"', '04/12/2026;TARIFA;-89,90');

      expect(await importar(dono, conta.id, arquivo)).toMatchObject({
        formato: 'csv',
        importadas: 2,
        jaImportadas: 0,
        descartadas: 0,
      });

      // O mesmo arquivo, ou um que se sobreponha, só traz o que é novo.
      expect(await importar(dono, conta.id, arquivo)).toMatchObject({ importadas: 0, jaImportadas: 2 });

      expect(
        await importar(dono, conta.id, csv('04/12/2026;TARIFA;-89,90', '05/12/2026;NOVA;-1,00')),
      ).toMatchObject({ importadas: 1, jaImportadas: 1 });

      // A chave vale por conta: o mesmo movimento em outra conta é outra linha.
      expect(await importar(dono, outra.id, arquivo)).toMatchObject({ importadas: 2 });

      const ofx = `<OFX><STMTTRN><DTPOSTED>20261206<TRNAMT>-10.00<FITID>F1<MEMO>CAFE</STMTTRN></OFX>`;

      expect(await importar(dono, conta.id, ofx, 'banco.ofx')).toMatchObject({
        formato: 'ofx',
        importadas: 1,
      });

      const { itens, resumo } = await listarLinhas(dono, `&contaId=${conta.id}`);

      expect(itens).toHaveLength(4);
      expect(resumo).toEqual({ pendentes: 4, conciliadas: 0, ignoradas: 0 });

      expect(itens.find((item) => item.descricao === 'PIX JOAO')).toMatchObject({
        contaId: conta.id,
        data: '2026-12-03',
        valorCentavos: 150_050,
        situacao: 'pendente',
        baixaId: null,
        arquivoNome: 'extrato.csv',
      });

      expect((await enviarExtrato(dono, conta.id, 'data;x\n')).statusCode).toBe(400);
      expect((await enviarExtrato(dono, conta.id, '')).statusCode).toBe(400);
      expect((await enviarExtrato(dono, randomUUID(), arquivo)).statusCode).toBe(400);
      expect((await enviarExtrato(operador, conta.id, arquivo)).statusCode).toBe(403);
      expect((await chamar(operador, 'GET', LINHAS)).statusCode).toBe(403);

      // Conta arquivada não recebe extrato.
      const velha = await criarConta(dono, 'Extrato velha');

      await ok(await chamar(dono, 'PATCH', `/financeiro/contas/${velha.id}`, { arquivada: true }));
      expect((await enviarExtrato(dono, velha.id, arquivo)).statusCode).toBe(400);
    });

    it('sugere o par: valor exato no saldo em aberto, ±3 dias, mesma natureza, fora da lixeira', async () => {
      const conta = await criarConta(dono, 'Sugestões');

      await importar(dono, conta.id, csv('10/12/2026;ENTRADA 100;100,00', '10/12/2026;SAIDA 70;-70,00'));

      const perto = await novoLancamento(dono, { descricao: 'perto', valorCentavos: 10_000, vencimento: '2026-12-12' });
      const igual = await novoLancamento(dono, { descricao: 'mesmo dia', valorCentavos: 10_000, vencimento: '2026-12-10' });

      await novoLancamento(dono, { descricao: 'longe', valorCentavos: 10_000, vencimento: '2026-12-14' });
      await novoLancamento(dono, { descricao: 'valor', valorCentavos: 10_001, vencimento: '2026-12-10' });
      await novoLancamento(dono, { natureza: 'pagar', descricao: 'natureza', valorCentavos: 10_000, vencimento: '2026-12-10' });

      const lixeira = await novoLancamento(dono, { descricao: 'lixeira', valorCentavos: 10_000, vencimento: '2026-12-10' });

      await ok(await chamar(dono, 'DELETE', `/financeiro/lancamentos/${lixeira.id}`));

      // O saldo em aberto é que conta: 200,00 com 100,00 já baixados.
      const parcial = await novoLancamento(dono, { descricao: 'parcial', valorCentavos: 20_000, vencimento: '2026-12-11' });

      await ok(await baixar(dono, parcial.id, { contaId: conta.id, valorCentavos: 10_000, data: '2026-12-01' }), HTTP_STATUS.CREATED);

      const saida = await novoLancamento(dono, { natureza: 'pagar', descricao: 'conta de luz', valorCentavos: 7000, vencimento: '2026-12-09' });
      const sugeridos = (await linhaDe(dono, conta.id, 'ENTRADA 100')).sugestoes.lancamentos;

      // Por distância da data: 0 (mesmo dia), 1 (parcial) e 2 (perto) dias.
      expect(sugeridos.map((item) => item.id)).toEqual([igual.id, parcial.id, perto.id]);
      expect(sugeridos[1]).toMatchObject({ saldoCentavos: 10_000, natureza: 'receber', vencimento: '2026-12-11' });

      const dividida = (await linhaDe(dono, conta.id, 'SAIDA 70')).sugestoes.lancamentos;

      expect(dividida.map((item) => item.id)).toEqual([saida.id]);
    });

    it('a borda de 3 dias entra e a de 4 não', async () => {
      const conta = await criarConta(dono, 'Borda');

      await importar(dono, conta.id, csv('20/11/2026;BORDA;33,00'));

      const dentro = await novoLancamento(dono, { descricao: 'dentro', valorCentavos: 3300, vencimento: '2026-11-23' });

      await novoLancamento(dono, { descricao: 'fora', valorCentavos: 3300, vencimento: '2026-11-24' });

      const { sugestoes } = await linhaDe(dono, conta.id, 'BORDA');

      expect(sugestoes.lancamentos.map((item) => item.id)).toEqual([dentro.id]);
    });

    it('concilia com o lançamento: baixa na data e na conta da linha, e a linha sai das pendentes', async () => {
      const conta = await criarConta(dono, 'Concilia', 0);

      await importar(dono, conta.id, csv('08/12/2026;RECEBIDO ACME;250,00', '09/12/2026;PAGO LUZ;-80,00'));

      const pessoa = await ok(
        await chamar(dono, 'POST', '/financeiro/profissionais', { nome: 'Sem regra' }),
        HTTP_STATUS.CREATED,
      );
      const receber = await novoLancamento(dono, {
        valorCentavos: 25_000,
        vencimento: '2026-12-08',
        comissao: { profissionais: [{ id: pessoa.id }] },
      });
      const pagar = await novoLancamento(dono, { natureza: 'pagar', valorCentavos: 8000, vencimento: '2026-12-10' });
      const entrada = await linhaDe(dono, conta.id, 'RECEBIDO ACME');

      const feita = await ok(await conciliar(dono, entrada.id, { lancamentoId: receber.id, forma: 'pix' }));

      expect(feita.linha).toMatchObject({ id: entrada.id, situacao: 'conciliada' });
      expect(feita.baixa).toMatchObject({ comissoes: [], semRegra: [{ id: pessoa.id, nome: 'Sem regra' }] });

      const [baixa] = await baixasAtivasDe(dono, receber.id);

      expect(baixa).toMatchObject({ contaId: conta.id, valorCentavos: 25_000, data: '2026-12-08', forma: 'pix' });
      expect(feita.linha.baixaId).toBe(baixa.id);
      expect((await lerLancamento(dono, receber.id)).status).toBe('quitado');
      expect(await saldoDaConta(dono, conta.id)).toBe(25_000);

      const saida = await linhaDe(dono, conta.id, 'PAGO LUZ');

      await ok(await conciliar(dono, saida.id, { lancamentoId: pagar.id, forma: 'boleto' }));
      expect(await saldoDaConta(dono, conta.id)).toBe(17_000);

      const { resumo } = await listarLinhas(dono, `&contaId=${conta.id}`);

      expect(resumo).toEqual({ pendentes: 0, conciliadas: 2, ignoradas: 0 });
      expect((await linhaDe(dono, conta.id, 'RECEBIDO ACME', 'conciliada')).baixaId).toBe(baixa.id);
      expect(await linhaDe(dono, conta.id, 'RECEBIDO ACME', 'pendente')).toBeUndefined();

      // Já conciliada: 409, e nada é gravado de novo.
      const outro = await novoLancamento(dono, { valorCentavos: 25_000, vencimento: '2026-12-08' });

      expect((await conciliar(dono, entrada.id, { lancamentoId: outro.id, forma: 'pix' })).statusCode).toBe(409);
      expect(await baixasAtivasDe(dono, outro.id)).toHaveLength(0);
    });

    it('recusa natureza trocada, valor acima do saldo, lançamento da lixeira e pedido sem forma', async () => {
      const conta = await criarConta(dono, 'Recusas');

      await importar(dono, conta.id, csv('08/12/2026;ENTRADA R1;100,00'));

      const linha = await linhaDe(dono, conta.id, 'ENTRADA R1');
      const pagar = await novoLancamento(dono, { natureza: 'pagar', valorCentavos: 10_000, vencimento: '2026-12-08' });
      const pequeno = await novoLancamento(dono, { valorCentavos: 5000, vencimento: '2026-12-08' });
      const lixo = await novoLancamento(dono, { valorCentavos: 10_000, vencimento: '2026-12-08' });

      await ok(await chamar(dono, 'DELETE', `/financeiro/lancamentos/${lixo.id}`));

      expect((await conciliar(dono, linha.id, { lancamentoId: pagar.id, forma: 'pix' })).statusCode).toBe(400);
      expect((await conciliar(dono, linha.id, { lancamentoId: pequeno.id, forma: 'pix' })).statusCode).toBe(400);
      expect((await conciliar(dono, linha.id, { lancamentoId: lixo.id, forma: 'pix' })).statusCode).toBe(409);
      expect((await conciliar(dono, linha.id, { lancamentoId: randomUUID(), forma: 'pix' })).statusCode).toBe(404);
      expect((await conciliar(dono, linha.id, { lancamentoId: pequeno.id })).statusCode).toBe(400);
      expect((await conciliar(dono, linha.id, { lancamentoId: pequeno.id, baixaId: randomUUID(), forma: 'pix' })).statusCode).toBe(400);

      // Nenhuma tentativa deixou baixa nem mudou a linha.
      expect(await baixasAtivasDe(dono, pagar.id)).toHaveLength(0);
      expect(await baixasAtivasDe(dono, pequeno.id)).toHaveLength(0);
      expect((await linhaDe(dono, conta.id, 'ENTRADA R1')).situacao).toBe('pendente');

      // Outro tenant não enxerga a linha (404), nem a lista dela.
      expect((await acaoDaLinha(donoB, linha.id, 'ignorar')).statusCode).toBe(404);
      expect((await conciliar(donoB, linha.id, { lancamentoId: pequeno.id, forma: 'pix' })).statusCode).toBe(404);
      expect((await listarLinhas(donoB)).itens).toHaveLength(0);
    });

    it('dois pedidos juntos para a mesma linha deixam uma baixa só', async () => {
      const conta = await criarConta(dono, 'Corrida');

      await importar(dono, conta.id, csv('08/12/2026;CORRIDA;40,00'));

      const linha = await linhaDe(dono, conta.id, 'CORRIDA');
      const a = await novoLancamento(dono, { valorCentavos: 4000, vencimento: '2026-12-08' });
      const b = await novoLancamento(dono, { valorCentavos: 4000, vencimento: '2026-12-08' });

      const respostas = await Promise.all([
        conciliar(dono, linha.id, { lancamentoId: a.id, forma: 'pix' }),
        conciliar(dono, linha.id, { lancamentoId: b.id, forma: 'pix' }),
        conciliar(dono, linha.id, { lancamentoId: a.id, forma: 'pix' }),
      ]);
      const total = (await baixasAtivasDe(dono, a.id)).length + (await baixasAtivasDe(dono, b.id)).length;

      expect(respostas.filter((resposta) => resposta.statusCode === 200)).not.toHaveLength(0);
      expect(respostas.every((resposta) => [200, 409].includes(resposta.statusCode))).toBe(true);
      // Uma linha, uma baixa, e a linha aponta para ela.
      expect(total).toBe(1);
      expect((await linhaDe(dono, conta.id, 'CORRIDA', 'conciliada')).baixaId).toBeTruthy();
    });

    it('estornar a baixa devolve a linha às pendentes, e ela concilia de novo', async () => {
      const conta = await criarConta(dono, 'Estorno');

      await importar(dono, conta.id, csv('08/12/2026;VOLTA;60,00'));

      const lancamento = await novoLancamento(dono, { valorCentavos: 6000, vencimento: '2026-12-08' });
      const linha = await linhaDe(dono, conta.id, 'VOLTA');

      await ok(await conciliar(dono, linha.id, { lancamentoId: lancamento.id, forma: 'pix' }));

      const [baixa] = await baixasAtivasDe(dono, lancamento.id);

      await ok(await chamar(dono, 'POST', `/financeiro/baixas/${baixa.id}/estornar`, { motivo: 'Lançada na conta errada' }));

      expect((await linhaDe(dono, conta.id, 'VOLTA')).situacao).toBe('pendente');
      expect((await listarLinhas(dono, `&contaId=${conta.id}`)).resumo).toMatchObject({ pendentes: 1, conciliadas: 0 });

      await ok(await conciliar(dono, linha.id, { lancamentoId: lancamento.id, forma: 'pix' }));

      const ativas = await baixasAtivasDe(dono, lancamento.id);

      expect(ativas).toHaveLength(1);
      expect(ativas[0].id).not.toBe(baixa.id);
      expect((await linhaDe(dono, conta.id, 'VOLTA', 'conciliada')).baixaId).toBe(ativas[0].id);
    });

    it('concilia com uma baixa que já existe (sem criar outra) e confere conta, valor e sentido', async () => {
      const conta = await criarConta(dono, 'Baixa A');
      const outra = await criarConta(dono, 'Baixa B');

      await importar(dono, conta.id, csv('08/12/2026;JA BAIXADA;90,00', '09/12/2026;OUTRA LINHA;90,00'));

      const lancamento = await novoLancamento(dono, { valorCentavos: 9000, vencimento: '2026-12-08' });
      const baixaManual = await ok(await baixar(dono, lancamento.id, { contaId: conta.id, valorCentavos: 9000, data: '2026-12-08' }), HTTP_STATUS.CREATED);
      const linha = await linhaDe(dono, conta.id, 'JA BAIXADA');

      // A baixa aparece como sugestão: mesma conta, valor igual e ±3 dias.
      expect(linha.sugestoes.baixas.map((item) => item.id)).toEqual([baixaManual.id]);
      expect(linha.sugestoes.baixas[0]).toMatchObject({ lancamentoId: lancamento.id, valorCentavos: 9000, data: '2026-12-08' });

      // Baixa de outro valor, de outra conta ou de outro sentido não serve.
      const errado = await novoLancamento(dono, { valorCentavos: 9500, vencimento: '2026-12-08' });
      const baixaErrada = await ok(await baixar(dono, errado.id, { contaId: conta.id, valorCentavos: 9500, data: '2026-12-08' }), HTTP_STATUS.CREATED);
      const naOutra = await novoLancamento(dono, { valorCentavos: 9000, vencimento: '2026-12-08' });
      const baixaNaOutra = await ok(await baixar(dono, naOutra.id, { contaId: outra.id, valorCentavos: 9000, data: '2026-12-08' }), HTTP_STATUS.CREATED);
      const pagar = await novoLancamento(dono, { natureza: 'pagar', valorCentavos: 9000, vencimento: '2026-12-08' });
      const baixaPagar = await ok(await baixar(dono, pagar.id, { contaId: conta.id, valorCentavos: 9000, data: '2026-12-08' }), HTTP_STATUS.CREATED);

      for (const baixaId of [baixaErrada.id, baixaNaOutra.id, baixaPagar.id]) {
        expect((await conciliar(dono, linha.id, { baixaId })).statusCode).toBe(400);
      }

      expect((await conciliar(dono, linha.id, { baixaId: randomUUID() })).statusCode).toBe(404);

      const feita = await ok(await conciliar(dono, linha.id, { baixaId: baixaManual.id }));

      expect(feita.linha).toMatchObject({ situacao: 'conciliada', baixaId: baixaManual.id });
      expect(await baixasAtivasDe(dono, lancamento.id)).toHaveLength(1);

      // A mesma baixa não concilia com duas linhas, e uma já conciliada deixa de ser sugerida.
      const segunda = await linhaDe(dono, conta.id, 'OUTRA LINHA');

      expect(segunda.sugestoes.baixas).toEqual([]);
      expect((await conciliar(dono, segunda.id, { baixaId: baixaManual.id })).statusCode).toBe(409);

      await ok(await chamar(dono, 'POST', `/financeiro/baixas/${baixaErrada.id}/estornar`, { motivo: 'Teste do estorno' }));
      expect((await conciliar(dono, segunda.id, { baixaId: baixaErrada.id })).statusCode).toBe(400);
    });

    it('a baixa com juros casa pelo valor que moveu o caixa (valor + juros)', async () => {
      const conta = await criarConta(dono, 'Juros');

      await importar(dono, conta.id, csv('08/12/2026;COM JUROS;105,00'));

      const lancamento = await novoLancamento(dono, { valorCentavos: 10_000, vencimento: '2026-12-01' });
      const baixa = await ok(
        await baixar(dono, lancamento.id, { contaId: conta.id, valorCentavos: 10_000, jurosCentavos: 500, data: '2026-12-08' }),
        HTTP_STATUS.CREATED,
      );
      const linha = await linhaDe(dono, conta.id, 'COM JUROS');

      expect(linha.sugestoes.baixas).toEqual([
        expect.objectContaining({ id: baixa.id, valorCentavos: 10_500 }),
      ]);

      await ok(await conciliar(dono, linha.id, { baixaId: baixa.id }));
    });

    it('nome de arquivo muito longo não derruba a importação', async () => {
      const conta = await criarConta(dono, 'Nome longo');
      const dados = await importar(dono, conta.id, csv('08/12/2026;NOME LONGO;1,00'), `${'a'.repeat(400)}.csv`);

      expect(dados.importadas).toBe(1);
      expect((await linhaDe(dono, conta.id, 'NOME LONGO')).arquivoNome).toHaveLength(255);
    });

    it('desconciliar solta a linha sem estornar a baixa; ignorar e reabrir', async () => {
      const conta = await criarConta(dono, 'Ignora');

      await importar(dono, conta.id, csv('08/12/2026;SOLTA;20,00', '08/12/2026;TARIFA IGNORADA;-5,00'));

      const lancamento = await novoLancamento(dono, { valorCentavos: 2000, vencimento: '2026-12-08' });
      const solta = await linhaDe(dono, conta.id, 'SOLTA');

      expect((await acaoDaLinha(dono, solta.id, 'desconciliar')).statusCode).toBe(409);

      await ok(await conciliar(dono, solta.id, { lancamentoId: lancamento.id, forma: 'pix' }));

      expect((await acaoDaLinha(dono, solta.id, 'ignorar')).statusCode).toBe(409);
      await ok(await acaoDaLinha(dono, solta.id, 'desconciliar'));

      expect((await linhaDe(dono, conta.id, 'SOLTA')).situacao).toBe('pendente');
      expect(await baixasAtivasDe(dono, lancamento.id)).toHaveLength(1);

      const tarifa = await linhaDe(dono, conta.id, 'TARIFA IGNORADA');

      expect((await acaoDaLinha(dono, tarifa.id, 'reabrir')).statusCode).toBe(409);
      await ok(await acaoDaLinha(dono, tarifa.id, 'ignorar'));

      expect((await listarLinhas(dono, `&contaId=${conta.id}`)).resumo).toEqual({ pendentes: 1, conciliadas: 0, ignoradas: 1 });
      expect(await linhaDe(dono, conta.id, 'TARIFA IGNORADA')).toBeUndefined();
      expect((await linhaDe(dono, conta.id, 'TARIFA IGNORADA', 'ignorada')).situacao).toBe('ignorada');
      expect((await conciliar(dono, tarifa.id, { lancamentoId: lancamento.id, forma: 'pix' })).statusCode).toBe(409);
      expect((await acaoDaLinha(dono, tarifa.id, 'ignorar')).statusCode).toBe(409);

      await ok(await acaoDaLinha(dono, tarifa.id, 'reabrir'));
      expect((await linhaDe(dono, conta.id, 'TARIFA IGNORADA')).situacao).toBe('pendente');
    });
  });

  describe('M7.3: pagamento de cliente vira lançamento no tenant da plataforma', () => {
    const SUBDOMINIO_ANTERIOR = process.env.PLATFORM_TENANT_SUBDOMAIN;
    let plataforma;
    let donoPlataforma;
    let cliente;

    const cobrar = (dados = {}) =>
      registrarPagamentoManual(cliente, {
        valorCentavos: 29_900,
        pagoEm: '2026-12-05',
        vencimento: '2026-12-01',
        forma: 'pix',
        ignorarDuplicados: true,
        autorId: dono.userId,
        ...dados,
      });

    const lancamentosDaPlataforma = async () =>
      (await ok(await chamar(donoPlataforma, 'GET', '/financeiro/lancamentos?perPage=100'))).itens;

    async function nomeDoCliente() {
      return (await prisma.tenant.findUnique({ where: { id: cliente } })).nome;
    }

    beforeAll(async () => {
      plataforma = await criarTenant('Plataforma');
      cliente = await criarTenant('Cliente pagante');
      donoPlataforma = await criarUsuario(plataforma, ROLES.DONO);

      const { subdomain } = await prisma.tenant.findUnique({ where: { id: plataforma } });

      process.env.PLATFORM_TENANT_SUBDOMAIN = subdomain;
    });

    afterAll(() => {
      if (SUBDOMINIO_ANTERIOR === undefined) {
        delete process.env.PLATFORM_TENANT_SUBDOMAIN;
      } else {
        process.env.PLATFORM_TENANT_SUBDOMAIN = SUBDOMINIO_ANTERIOR;
      }
    });

    it('o pagamento manual vira um a receber já quitado, na conta e categoria combinadas', async () => {
      const pagamento = await cobrar({ forma: 'cartao' });
      const itens = await lancamentosDaPlataforma();

      expect(itens).toHaveLength(1);

      const [lancamento] = itens;
      const lido = await lerLancamento(donoPlataforma, lancamento.id);

      expect(lancamento).toMatchObject({
        natureza: 'receber',
        valorCentavos: 29_900,
        vencimento: '2026-12-01',
        status: 'quitado',
        contraparte: await nomeDoCliente(),
        categoria: { nome: 'Venda de serviço' },
      });

      expect(lancamento.descricao).toBe(`Assinatura — ${await nomeDoCliente()}`);
      expect(lido.baixas).toHaveLength(1);
      expect(lido.baixas[0]).toMatchObject({ valorCentavos: 29_900, data: '2026-12-05', forma: 'cartao_credito' });

      const contas = await ok(await chamar(donoPlataforma, 'GET', '/financeiro/contas'));

      expect(contas).toHaveLength(1);
      expect(contas[0]).toMatchObject({ nome: 'Recebimentos de clientes', saldoAtualCentavos: 29_900 });
      expect(pagamento.id).toBeTruthy();

      // O cliente não enxerga o financeiro da plataforma (RLS).
      expect((await chamar(dono, 'GET', `/financeiro/lancamentos/${lancamento.id}`)).statusCode).toBe(404);
    });

    it('a conta renomeada continua sendo a do pagamento; o histórico importa uma vez só', async () => {
      const [conta] = await ok(await chamar(donoPlataforma, 'GET', '/financeiro/contas'));

      await ok(await chamar(donoPlataforma, 'PATCH', `/financeiro/contas/${conta.id}`, { nome: 'Banco principal' }));
      await cobrar({ vencimento: '2027-01-01', pagoEm: '2026-12-06', valorCentavos: 10_000 });

      const contas = await ok(await chamar(donoPlataforma, 'GET', '/financeiro/contas'));

      expect(contas).toHaveLength(1);
      expect(contas[0]).toMatchObject({ nome: 'Banco principal', saldoAtualCentavos: 39_900 });

      // Um pagamento antigo, gravado sem passar pelo gancho, entra no job; repetir não duplica.
      await prisma.$executeRaw`
        INSERT INTO public.cobrancas (tenant_id, valor_centavos, status, origem, forma, vencimento, pago_em, registrado_por)
        VALUES (${cliente}::uuid, 5000, 'paga', 'manual', 'boleto', '2026-11-01', '2026-11-02', ${dono.userId}::uuid)
      `;

      const primeira = await importarPagamentosDeClientes(plataforma, { clientes: [cliente] });
      const segunda = await importarPagamentosDeClientes(plataforma, { clientes: [cliente] });

      expect(primeira).toBe(1);
      expect(segunda).toBe(0);
      expect(await lancamentosDaPlataforma()).toHaveLength(3);
      expect((await ok(await chamar(donoPlataforma, 'GET', '/financeiro/contas')))[0].saldoAtualCentavos).toBe(44_900);
    });

    it('o job da manutenção importa o que faltou e informa a quantidade', async () => {
      await prisma.$executeRaw`
        INSERT INTO public.cobrancas (tenant_id, valor_centavos, status, origem, forma, vencimento, pago_em, registrado_por)
        VALUES (${cliente}::uuid, 7000, 'paga', 'manual', 'pix', '2026-10-01', '2026-10-02', ${dono.userId}::uuid)
      `;

      const relatorio = await executarManutencao(new Date(), { tenantIds: [plataforma], clientes: [cliente] });

      expect(relatorio).toMatchObject({ pagamentos: 1, falhas: [] });
      expect(await lancamentosDaPlataforma()).toHaveLength(4);
    });

    it('uma conta com o mesmo nome criada à mão é adotada, sem duplicar nem falhar', async () => {
      const outraPlataforma = await criarTenant('Plataforma com conta');
      const donoOutra = await criarUsuario(outraPlataforma, ROLES.DONO);

      await criarConta(donoOutra, 'Recebimentos de clientes', 1000);

      const subdominioDe = async (id) => (await prisma.tenant.findUnique({ where: { id } })).subdomain;
      const anterior = process.env.PLATFORM_TENANT_SUBDOMAIN;
      let total;
      let contas;

      try {
        process.env.PLATFORM_TENANT_SUBDOMAIN = await subdominioDe(outraPlataforma);
        total = await importarPagamentosDeClientes(outraPlataforma, { clientes: [cliente] });
        contas = await ok(await chamar(donoOutra, 'GET', '/financeiro/contas'));
      } finally {
        process.env.PLATFORM_TENANT_SUBDOMAIN = anterior;
      }

      expect(total).toBe(4);
      expect(contas).toHaveLength(1);
      expect(contas[0].saldoAtualCentavos).toBe(1000 + 29_900 + 10_000 + 5000 + 7000);
    });

    it('o lançamento excluído da plataforma não volta com a purga; conta arquivada não recebe', async () => {
      const [alvo] = await lancamentosDaPlataforma();
      const lido = await lerLancamento(donoPlataforma, alvo.id);

      await ok(await chamar(donoPlataforma, 'POST', `/financeiro/baixas/${lido.baixas[0].id}/estornar`, { motivo: 'Lançado em duplicidade' }));
      await ok(await chamar(donoPlataforma, 'DELETE', `/financeiro/lancamentos/${alvo.id}`));

      const daqui40Dias = new Date(Date.now() + 40 * DIA_MS);
      const relatorio = await executarManutencao(daqui40Dias, { tenantIds: [plataforma], clientes: [cliente] });
      const naLixeira = await ok(await chamar(donoPlataforma, 'GET', '/financeiro/lancamentos?lixeira=true&perPage=100'));

      expect(relatorio).toMatchObject({ pagamentos: 0, apagados: 0 });
      expect(naLixeira.itens.map((item) => item.id)).toContain(alvo.id);

      const [conta] = await ok(await chamar(donoPlataforma, 'GET', '/financeiro/contas'));

      await ok(await chamar(donoPlataforma, 'PATCH', `/financeiro/contas/${conta.id}`, { arquivada: true }));

      await prisma.$executeRaw`
        INSERT INTO public.cobrancas (tenant_id, valor_centavos, status, origem, forma, vencimento, pago_em, registrado_por)
        VALUES (${cliente}::uuid, 3000, 'paga', 'manual', 'pix', '2026-09-01', '2026-09-02', ${dono.userId}::uuid)
      `;

      const falhas = await executarManutencao(new Date(), { tenantIds: [plataforma], clientes: [cliente] });

      expect(falhas.falhas).toHaveLength(1);
      expect(falhas.falhas[0].erro).toMatch(/arquivada/);
      await ok(await chamar(donoPlataforma, 'PATCH', `/financeiro/contas/${conta.id}`, { arquivada: false }));
      expect(await importarPagamentosDeClientes(plataforma, { clientes: [cliente] })).toBe(1);
    });

    it('sem o financeiro na plataforma, o pagamento é registrado e nada é lançado; falha no gancho não desfaz o pagamento', async () => {
      const semModulo = randomUUID();

      tenantsCriados.push(semModulo);

      await prisma.tenant.create({
        data: { id: semModulo, nome: 'SMOKE m73 sem financeiro', subdomain: `smoke-m73-${semModulo.slice(0, TAMANHO_SUFIXO)}` },
      });

      process.env.PLATFORM_TENANT_SUBDOMAIN = (await prisma.tenant.findUnique({ where: { id: semModulo } })).subdomain;

      const antes = await lancamentosDaPlataforma();

      await expect(cobrar({ valorCentavos: 1234, vencimento: '2027-02-01' })).resolves.toMatchObject({ valorCentavos: 1234 });
      expect(await lancamentosDaPlataforma()).toEqual(antes);

      // Plataforma com o módulo, mas sem as categorias padrão (reconcile não rodou): falha no gancho.
      const semSemente = randomUUID();

      tenantsCriados.push(semSemente);

      await prisma.tenant.create({
        data: { id: semSemente, nome: 'SMOKE m73 sem semente', subdomain: `smoke-m73-${semSemente.slice(0, TAMANHO_SUFIXO)}` },
      });

      await prisma.tenantModule.createMany({
        data: ['crm', MODULO_FINANCEIRO].map((moduleKey) => ({ tenantId: semSemente, moduleKey })),
      });

      await invalidarFeatures(semSemente);
      process.env.PLATFORM_TENANT_SUBDOMAIN = (await prisma.tenant.findUnique({ where: { id: semSemente } })).subdomain;

      const aviso = vi.spyOn(console, 'error').mockImplementation(() => {});

      await expect(cobrar({ valorCentavos: 4321, vencimento: '2027-03-01' })).resolves.toMatchObject({ valorCentavos: 4321 });
      expect(aviso).toHaveBeenCalled();

      aviso.mockRestore();
    });
  });
});

/** Término que deixa 3 ocorrências semanais a partir de `hoje`. */
function criadasAte(hoje) {
  return new Date(Date.parse(`${hoje}T00:00:00Z`) + 14 * DIA_MS).toISOString().slice(0, 10);
}
