/* eslint-disable no-magic-numbers -- fixture: centavos, percentuais e números de versão literais */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MODULES } from '#api/modules.js';
import { encerrarCache } from '#core/cache/cache.js';
import { salvarConfiguracao } from '#core/configuracao-tenant/configuracao-tenant.service.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { obterApiPublica, registrarModulos } from '#core/registry/modules.js';
import { TenantManagement } from '#core/tenant/management.js';
import { buscarUsuarioBot } from '#core/tenant/usuario-bot.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import { buscarPipelines } from './adapters/crm-pipelines.repository.js';
import {
  ACOES_CRM,
  CHAVE_DO_TETO_DE_DESCONTO,
  CRM_FEATURES,
  EVENTOS_ORCAMENTO,
  MODULO_CRM,
  MOTIVOS_ORCAMENTO,
} from './constants.js';
import { salvarAcoesDoAssistente } from './services/acoes.service.js';
import { criarItem } from './services/catalogo.service.js';
import { registrarNovoLead } from './services/leads.service.js';
import { anonimizarLeadDoTitular } from './services/lgpd.service.js';
import { definirArquivamentoDaOportunidade } from './services/oportunidades.service.js';
import { somarDias } from './services/orcamento-calculo.service.js';
import {
  criarNovaVersao,
  criarOrcamento,
  editarOrcamento,
  excluirOrcamento,
  hojeDoTenant,
  listarHistorico,
  listarOrcamentos,
  mudarSituacaoDoOrcamento,
  obterOrcamento,
} from './services/orcamentos.service.js';
import { reconciliarTenant } from './services/reconcile.service.js';

/**
 * S2-D02 no banco (CRM_DB_TESTS=1): orçamento do negócio com total calculado no back,
 * arredondamento, teto de desconto (do produto e geral, sem teto, exceção só do DONO com
 * auditoria), validade e expiração na consulta, transições, versão e concorrência, numeração sob
 * a trava, histórico append-only, evento C1 sem dado pessoal, isolamento entre tenants (RLS e FK
 * composta), API pública (C3 v3) com o BOT e anonimização (C4).
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim).
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const EM_PARALELO = 5;

rodar('Orçamentos do negócio (S2-D02) no banco', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantId = randomUUID();
  const outroTenantId = randomUUID();
  const donoId = randomUUID();
  const operadorId = randomUUID();
  const donoDeOutroId = randomUUID();
  const dono = { usuarioId: donoId, papel: ROLES.DONO };
  const operador = { usuarioId: operadorId, papel: ROLES.OPERADOR };
  /** @type {Record<string, (...args: any[]) => Promise<any>>} */
  let api;
  /** @type {import('#core/types/module.js').Ator} */
  let bot;
  let hoje = '';
  let validade = '';
  /** @type {{ id: string }} */
  let consulta;
  /** @type {{ id: string }} */
  let vip;
  /** @type {{ id: string }} */
  let sobConsulta;
  /** @type {{ id: string }} */
  let doOutroTenant;

  const tenantSmoke = (id, nome) =>
    prisma.tenant.create({
      data: { id, nome, subdomain: `smoke-orc-${id.slice(0, TAMANHO_SUFIXO)}` },
    });
  const usuario = (id, tenant, role) =>
    prisma.usuario.create({
      data: { id, tenantId: tenant, nome: `U ${role}`, email: `${id}@smoke.test`, role },
    });
  /** Pessoa nova com o negócio aberto no funil padrão; devolve o id do negócio. */
  const negocio = async (tenant = tenantId, autor = donoId, nome = 'Pessoa Orçamento') => {
    const pessoa = await registrarNovoLead(
      tenant,
      { nome, email: `${randomUUID()}@smoke.test` },
      autor,
      { papel: ROLES.DONO },
    );
    const [deal] = await prisma.$queryRaw`
      SELECT id::text, lead_id::text FROM modulo_crm.crm_deal
      WHERE tenant_id = ${tenant}::uuid AND lead_id = ${pessoa.id}::uuid`;

    return { dealId: deal.id, pessoaId: deal.lead_id };
  };
  const avulso = (mudanca = {}) => ({
    catalogoItemId: null,
    nome: 'Serviço avulso',
    quantidade: 1,
    precoUnitarioCentavos: 10_000,
    descontoPercentual: 0,
    ...mudanca,
  });
  const conteudo = (itens, mudanca = {}) => ({
    itens,
    descontoGeralPercentual: 0,
    validade,
    observacoes: null,
    excederTeto: false,
    ...mudanca,
  });
  const rejeita = (promessa, status, motivo) =>
    expect(promessa).rejects.toMatchObject({
      statusCode: status,
      ...(motivo ? { details: expect.objectContaining({ motivo }) } : {}),
    });
  const eventosDo = (orcamentoId) =>
    prisma.$queryRaw`
      SELECT tipo, entidade, payload FROM modulo_crm.crm_event
      WHERE entidade_id = ${orcamentoId}::uuid ORDER BY txid, seq`;

  beforeAll(async () => {
    registrarModulos(MODULES);
    api = /** @type {any} */ (obterApiPublica(MODULO_CRM));
    await tenantSmoke(tenantId, 'SMOKE orçamentos');
    await tenantSmoke(outroTenantId, 'SMOKE orçamentos (outro)');
    await usuario(donoId, tenantId, ROLES.DONO);
    await usuario(operadorId, tenantId, ROLES.OPERADOR);
    await usuario(donoDeOutroId, outroTenantId, ROLES.DONO);

    for (const id of [tenantId, outroTenantId]) {
      await prisma.tenantModule.create({ data: { tenantId: id, moduleKey: MODULO_CRM } });
      await reconciliarTenant(id);
    }

    await TenantManagement.atualizarFeaturesTenant(tenantId, [
      CRM_FEATURES.ORCAMENTOS,
      CRM_FEATURES.CATALOGO,
      CRM_FEATURES.ASSISTENTE,
    ]);

    // O outro tenant fica sem a flag de orçamentos e sem teto.
    await TenantManagement.atualizarFeaturesTenant(outroTenantId, [
      CRM_FEATURES.CATALOGO,
      CRM_FEATURES.ASSISTENTE,
    ]);

    bot = {
      tenantId,
      usuarioId: /** @type {string} */ (await buscarUsuarioBot(tenantId)),
      papel: ROLES.BOT,
      origem: 'bot',
    };

    hoje = await hojeDoTenant(tenantId);
    validade = somarDias(hoje, 10);

    consulta = await criarItem(tenantId, {
      nome: 'Consulta',
      descricao: null,
      preco: { centavos: 15_000, aPartirDe: false },
      ativo: true,
    });

    vip = await criarItem(tenantId, {
      nome: 'Pacote VIP',
      descricao: null,
      preco: { centavos: 100_000, aPartirDe: true },
      ativo: true,
    });

    sobConsulta = await criarItem(tenantId, {
      nome: 'Projeto sob medida',
      descricao: null,
      preco: null,
      ativo: true,
    });

    doOutroTenant = await criarItem(outroTenantId, {
      nome: 'Consulta B',
      descricao: null,
      preco: { centavos: 1_000, aPartirDe: false },
      ativo: true,
    });

    await salvarConfiguracao(
      tenantId,
      CHAVE_DO_TETO_DE_DESCONTO,
      { percentualMaximo: 10, porProduto: [{ produtoId: vip.id, percentualMaximo: 30 }] },
      { tenantId, usuarioId: donoId, papel: ROLES.DONO, origem: 'usuario' },
    );
  }, TIMEOUT_MS);

  afterAll(async () => {
    for (const id of [tenantId, outroTenantId]) {
      await prisma.$executeRaw`DELETE FROM modulo_crm.crm_deal WHERE tenant_id = ${id}::uuid`;
      await prisma.$executeRaw`DELETE FROM modulo_crm.leads WHERE tenant_id = ${id}::uuid`;
      await prisma.$executeRaw`DELETE FROM modulo_crm.crm_event WHERE tenant_id = ${id}::uuid`;
    }

    await prisma.tenant.deleteMany({ where: { id: { in: [tenantId, outroTenantId] } } });
    await encerrarCache();
  }, TIMEOUT_MS);

  it('total calculado no back, com preço do catálogo, arredondamento e evento sem dado pessoal', async () => {
    const { dealId } = await negocio();
    const criado = await criarOrcamento(
      tenantId,
      dealId,
      conteudo(
        [
          { catalogoItemId: consulta.id, quantidade: 2, descontoPercentual: 4 },
          avulso({ nome: 'Taxa', quantidade: 3, precoUnitarioCentavos: 33, descontoPercentual: 5 }),
        ],
        { descontoGeralPercentual: 2.5, observacoes: '  Cliente pediu à tarde\u0000  ' },
      ),
      dono,
    );

    // Consulta: 2 × 15.000 = 30.000; 4 % = 1.200 → 28.800. Taxa: 99; 5 % = 4,95 → 4 → 95.
    // Soma 28.895; 2,5 % = 722,375 → 722. Total 28.173 (o desconto é truncado no centavo).
    expect(criado).toMatchObject({
      numero: 1,
      situacao: 'rascunho',
      expirado: false,
      validade,
      moeda: 'BRL',
      observacoes: 'Cliente pediu à tarde',
      subtotalCentavos: 30_099,
      descontoItensCentavos: 1_204,
      descontoGeralCentavos: 722,
      descontoCentavos: 1_926,
      totalCentavos: 28_173,
      versao: 1,
      excecaoDeTeto: null,
      criadoPor: { id: donoId },
    });

    expect(
      criado.itens.map((item) => [item.nome, item.precoUnitarioCentavos, item.totalCentavos]),
    ).toEqual([
      ['Consulta', 15_000, 28_800],
      ['Taxa', 33, 95],
    ]);

    const eventos = await eventosDo(criado.id);

    expect(eventos).toEqual([
      {
        tipo: EVENTOS_ORCAMENTO.SALVO,
        entidade: 'quote',
        payload: {
          versao: '1',
          orcamentoId: criado.id,
          oportunidadeId: dealId,
          numero: '1',
          situacao: 'rascunho',
          totalCentavos: '28173',
          moeda: 'BRL',
          autorId: donoId,
        },
      },
    ]);
  });

  it('item do catálogo: preço abaixo do catálogo, inativo ou de outro tenant é recusado; sob consulta exige preço', async () => {
    const { dealId } = await negocio();

    await rejeita(
      criarOrcamento(
        tenantId,
        dealId,
        conteudo([{ catalogoItemId: consulta.id, quantidade: 1, precoUnitarioCentavos: 14_999 }]),
        operador,
      ),
      HTTP_STATUS.BAD_REQUEST,
      MOTIVOS_ORCAMENTO.PRECO_ABAIXO_DO_CATALOGO,
    );

    await rejeita(
      criarOrcamento(
        tenantId,
        dealId,
        conteudo([{ catalogoItemId: doOutroTenant.id, quantidade: 1 }]),
        operador,
      ),
      HTTP_STATUS.BAD_REQUEST,
      MOTIVOS_ORCAMENTO.ITEM_DO_CATALOGO_INDISPONIVEL,
    );

    await expect(
      criarOrcamento(
        tenantId,
        dealId,
        conteudo([{ catalogoItemId: sobConsulta.id, quantidade: 1 }]),
        operador,
      ),
    ).rejects.toMatchObject({ fields: { 'itens.0.precoUnitarioCentavos': expect.any(Array) } });

    const acima = await criarOrcamento(
      tenantId,
      dealId,
      conteudo([
        { catalogoItemId: vip.id, quantidade: 1, precoUnitarioCentavos: 120_000 },
        { catalogoItemId: sobConsulta.id, quantidade: 1, precoUnitarioCentavos: 5_000 },
      ]),
      operador,
    );

    expect(acima.totalCentavos).toBe(125_000);
  });

  it('teto: acima do teto é recusado com o motivo; o do produto vale; só o DONO passa, com auditoria', async () => {
    const { dealId } = await negocio();

    await expect(
      criarOrcamento(tenantId, dealId, conteudo([avulso({ descontoPercentual: 10.01 })]), operador),
    ).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      message: 'O desconto passa do teto de 10% definido pelo dono.',
      fields: { 'itens.0.descontoPercentual': expect.any(Array) },
      details: expect.objectContaining({
        motivo: MOTIVOS_ORCAMENTO.DESCONTO_ACIMA_DO_TETO,
        semTeto: false,
        tetoPercentual: 10,
        podeExceder: false,
      }),
    });

    // 10 % no item + 1 % geral = 10,9 % efetivo: estoura o geral.
    await rejeita(
      criarOrcamento(
        tenantId,
        dealId,
        conteudo([avulso({ descontoPercentual: 10 })], { descontoGeralPercentual: 1 }),
        operador,
      ),
      HTTP_STATUS.BAD_REQUEST,
      MOTIVOS_ORCAMENTO.DESCONTO_ACIMA_DO_TETO,
    );

    const doProduto = await criarOrcamento(
      tenantId,
      dealId,
      conteudo([{ catalogoItemId: vip.id, quantidade: 1, descontoPercentual: 30 }]),
      operador,
    );

    expect(doProduto.totalCentavos).toBe(70_000);

    await rejeita(
      criarOrcamento(
        tenantId,
        dealId,
        conteudo([avulso({ descontoPercentual: 20 })], { excederTeto: true }),
        operador,
      ),
      HTTP_STATUS.FORBIDDEN,
    );

    await expect(
      criarOrcamento(tenantId, dealId, conteudo([avulso({ descontoPercentual: 20 })]), dono),
    ).rejects.toMatchObject({ details: expect.objectContaining({ podeExceder: true }) });

    const excecao = await criarOrcamento(
      tenantId,
      dealId,
      conteudo([avulso({ descontoPercentual: 20 })], { excederTeto: true }),
      dono,
    );

    expect(excecao.totalCentavos).toBe(8_000);
    expect(excecao.excecaoDeTeto).toMatchObject({ por: { id: donoId } });

    const historico = await listarHistorico(
      tenantId,
      { dealId, orcamentoId: excecao.id },
      { limite: 10 },
    );

    expect(historico.itens.map((linha) => linha.acao).sort()).toEqual(['criado', 'excecao_teto']);

    expect(historico.itens.find((linha) => linha.acao === 'excecao_teto')).toMatchObject({
      por: { id: donoId },
      depois: {
        tetoPercentual: 10,
        itens: [expect.objectContaining({ indice: 0, tetoPercentual: 10 })],
      },
    });

    // Editar de volta para dentro do teto apaga a exceção.
    const dentro = await editarOrcamento(
      tenantId,
      { dealId, orcamentoId: excecao.id },
      { ...conteudo([avulso({ descontoPercentual: 5 })]), versao: 1 },
      operador,
    );

    expect(dentro).toMatchObject({ excecaoDeTeto: null, versao: 2, totalCentavos: 9_500 });
  });

  it('sem teto definido, nenhum desconto passa (A10); sem desconto, salva', async () => {
    const { dealId } = await negocio(outroTenantId, donoDeOutroId);
    const donoB = { usuarioId: donoDeOutroId, papel: ROLES.OPERADOR };

    await expect(
      criarOrcamento(
        outroTenantId,
        dealId,
        conteudo([avulso({ descontoPercentual: 0.01 })]),
        donoB,
      ),
    ).rejects.toMatchObject({
      message: 'Não há teto de desconto definido: nenhum desconto é aceito.',
      details: expect.objectContaining({ semTeto: true, tetoPercentual: null }),
    });

    expect(
      (await criarOrcamento(outroTenantId, dealId, conteudo([avulso()]), donoB)).totalCentavos,
    ).toBe(10_000);
  });

  it('validade: não aceita passado nem mais de um ano; vencido aparece expirado e não é enviado', async () => {
    const { dealId } = await negocio();

    await rejeita(
      criarOrcamento(
        tenantId,
        dealId,
        conteudo([avulso()], { validade: somarDias(hoje, -1) }),
        operador,
      ),
      HTTP_STATUS.BAD_REQUEST,
    );

    await rejeita(
      criarOrcamento(
        tenantId,
        dealId,
        conteudo([avulso()], { validade: somarDias(hoje, 366) }),
        operador,
      ),
      HTTP_STATUS.BAD_REQUEST,
    );

    const hojeMesmo = await criarOrcamento(
      tenantId,
      dealId,
      conteudo([avulso()], { validade: hoje }),
      operador,
    );

    expect(hojeMesmo.situacao).toBe('rascunho');

    await prisma.$executeRaw`
      UPDATE modulo_crm.crm_orcamento SET validade = ${somarDias(hoje, -1)}::date
      WHERE id = ${hojeMesmo.id}::uuid`;

    const vencido = await obterOrcamento(tenantId, { dealId, orcamentoId: hojeMesmo.id });

    expect(vencido).toMatchObject({
      situacao: 'expirado',
      situacaoGravada: 'rascunho',
      expirado: true,
    });

    await rejeita(
      mudarSituacaoDoOrcamento(
        tenantId,
        { dealId, orcamentoId: vencido.id },
        { situacao: 'enviado', versao: 1 },
        operador,
      ),
      HTTP_STATUS.CONFLICT,
      MOTIVOS_ORCAMENTO.EXPIRADO,
    );

    // Rascunho vencido volta a valer com uma validade nova.
    const renovado = await editarOrcamento(
      tenantId,
      { dealId, orcamentoId: vencido.id },
      { ...conteudo([avulso()]), versao: 1 },
      operador,
    );

    expect(renovado).toMatchObject({ situacao: 'rascunho', expirado: false, validade });
  });

  it('transições, versão desatualizada e enviado congelado; nova versão copia', async () => {
    const { dealId } = await negocio();
    const alvo = {
      dealId,
      orcamentoId: (await criarOrcamento(tenantId, dealId, conteudo([avulso()]), operador)).id,
    };
    const enviado = await mudarSituacaoDoOrcamento(
      tenantId,
      alvo,
      { situacao: 'enviado', versao: 1 },
      operador,
    );

    expect(enviado).toMatchObject({ situacao: 'enviado', versao: 2 });
    expect(enviado.enviadoEm).not.toBeNull();

    await rejeita(
      editarOrcamento(tenantId, alvo, { ...conteudo([avulso()]), versao: 2 }, operador),
      HTTP_STATUS.CONFLICT,
      MOTIVOS_ORCAMENTO.NAO_EDITAVEL,
    );

    await expect(
      mudarSituacaoDoOrcamento(tenantId, alvo, { situacao: 'aceito', versao: 1 }, operador),
    ).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
      details: expect.objectContaining({
        motivo: MOTIVOS_ORCAMENTO.VERSAO_DESATUALIZADA,
        atual: expect.objectContaining({ versao: 2, situacao: 'enviado' }),
      }),
    });

    const aceito = await mudarSituacaoDoOrcamento(
      tenantId,
      alvo,
      { situacao: 'aceito', versao: 2 },
      operador,
    );

    expect(aceito).toMatchObject({ situacao: 'aceito', versao: 3 });
    expect(aceito.decididoEm).not.toBeNull();

    await rejeita(
      mudarSituacaoDoOrcamento(tenantId, alvo, { situacao: 'recusado', versao: 3 }, operador),
      HTTP_STATUS.CONFLICT,
      MOTIVOS_ORCAMENTO.TRANSICAO_INVALIDA,
    );

    const copia = await criarNovaVersao(tenantId, alvo, operador);

    expect(copia).toMatchObject({
      numero: 2,
      situacao: 'rascunho',
      totalCentavos: 10_000,
      versao: 1,
    });

    const tiposDosEventos = (await eventosDo(alvo.orcamentoId)).map((evento) => evento.tipo);

    expect(tiposDosEventos).toEqual([
      EVENTOS_ORCAMENTO.SALVO,
      EVENTOS_ORCAMENTO.ENVIADO,
      EVENTOS_ORCAMENTO.ACEITO,
    ]);

    const lista = await listarOrcamentos(tenantId, dealId, { papel: ROLES.OPERADOR });

    expect(lista.itens.map((item) => item.numero)).toEqual([2, 1]);

    expect(lista).toMatchObject({
      teto: { definido: true, percentualMaximo: 10 },
      podeExcederTeto: false,
      hoje,
    });
  });

  it('concorrência: duas edições com a mesma versão, só uma grava; criações em paralelo numeram sem repetir', async () => {
    const { dealId } = await negocio();
    const alvo = {
      dealId,
      orcamentoId: (await criarOrcamento(tenantId, dealId, conteudo([avulso()]), operador)).id,
    };
    const resultados = await Promise.allSettled(
      [1, 2].map((quantidade) =>
        editarOrcamento(
          tenantId,
          alvo,
          { ...conteudo([avulso({ quantidade })]), versao: 1 },
          operador,
        ),
      ),
    );

    expect(resultados.filter((r) => r.status === 'fulfilled')).toHaveLength(1);

    expect(resultados.find((r) => r.status === 'rejected')).toMatchObject({
      reason: { statusCode: HTTP_STATUS.CONFLICT },
    });

    await Promise.all(
      Array.from({ length: EM_PARALELO }, () =>
        criarOrcamento(tenantId, dealId, conteudo([avulso()]), operador),
      ),
    );

    const numeros = (await listarOrcamentos(tenantId, dealId)).itens.map((item) => item.numero);

    expect(numeros).toEqual([6, 5, 4, 3, 2, 1]);
  });

  it('excluir rascunho deixa o histórico; o histórico é append-only para o app_tenant', async () => {
    const { dealId } = await negocio();
    const criado = await criarOrcamento(tenantId, dealId, conteudo([avulso()]), operador);
    const alvo = { dealId, orcamentoId: criado.id };

    expect(await excluirOrcamento(tenantId, alvo, operador)).toEqual({ removido: true });
    await rejeita(obterOrcamento(tenantId, alvo), HTTP_STATUS.NOT_FOUND);

    const historico = await prisma.$queryRaw`
      SELECT acao, orcamento_id FROM modulo_crm.crm_orcamento_historico
      WHERE deal_id = ${dealId}::uuid ORDER BY created_at, acao`;

    expect(historico).toEqual([
      { acao: 'criado', orcamento_id: null },
      { acao: 'excluido', orcamento_id: null },
    ]);

    await expect(
      getTenantClient(
        tenantId,
        (tx) => tx.$executeRaw`
          UPDATE modulo_crm.crm_orcamento_historico SET acao = 'editado'
          WHERE deal_id = ${dealId}::uuid`,
      ),
    ).rejects.toThrow();

    await expect(
      getTenantClient(
        tenantId,
        (tx) => tx.$executeRaw`
          DELETE FROM modulo_crm.crm_orcamento_historico WHERE deal_id = ${dealId}::uuid`,
      ),
    ).rejects.toThrow();

    // Mesmo o dono da tabela não muda o conteúdo (o gatilho só deixa apagar as referências).
    await expect(
      prisma.$executeRaw`
        UPDATE modulo_crm.crm_orcamento_historico SET acao = 'editado'
        WHERE deal_id = ${dealId}::uuid`,
    ).rejects.toThrow();
  });

  it('isolamento: outro tenant não lê nem grava; FK composta recusa catálogo e negócio de outro tenant', async () => {
    const { dealId } = await negocio();
    const criado = await criarOrcamento(tenantId, dealId, conteudo([avulso()]), operador);
    const { dealId: dealDoOutro } = await negocio(outroTenantId, donoDeOutroId);

    await rejeita(obterOrcamento(outroTenantId, { orcamentoId: criado.id }), HTTP_STATUS.NOT_FOUND);

    await rejeita(
      criarOrcamento(outroTenantId, dealId, conteudo([avulso()]), {
        usuarioId: donoDeOutroId,
        papel: ROLES.DONO,
      }),
      HTTP_STATUS.NOT_FOUND,
    );

    for (const tabela of ['crm_orcamento', 'crm_orcamento_item', 'crm_orcamento_historico']) {
      const visiveis = await getTenantClient(outroTenantId, (tx) =>
        tx.$queryRawUnsafe(
          `SELECT count(*)::int AS n FROM modulo_crm.${tabela} WHERE tenant_id = $1::uuid`,
          tenantId,
        ),
      );

      expect(visiveis[0].n).toBe(0);
    }

    // Linha com o tenant de outro: a policy recusa.
    await expect(
      getTenantClient(
        outroTenantId,
        (tx) => tx.$executeRaw`
          INSERT INTO modulo_crm.crm_orcamento (tenant_id, deal_id, numero, validade)
          VALUES (${tenantId}::uuid, ${dealId}::uuid, 99, ${validade}::date)`,
      ),
    ).rejects.toThrow();

    // Negócio de outro tenant com o próprio tenant_id: a FK composta recusa.
    await expect(
      getTenantClient(
        tenantId,
        (tx) => tx.$executeRaw`
          INSERT INTO modulo_crm.crm_orcamento (tenant_id, deal_id, numero, validade)
          VALUES (${tenantId}::uuid, ${dealDoOutro}::uuid, 99, ${validade}::date)`,
      ),
    ).rejects.toThrow();

    await expect(
      getTenantClient(
        tenantId,
        (tx) => tx.$executeRaw`
          INSERT INTO modulo_crm.crm_orcamento_item (tenant_id, orcamento_id, posicao, catalogo_item_id,
            nome, quantidade, preco_unitario_centavos, bruto_centavos, desconto_centavos, total_centavos)
          VALUES (${tenantId}::uuid, ${criado.id}::uuid, 9, ${doOutroTenant.id}::uuid,
            'X', 1, 100, 100, 0, 100)`,
      ),
    ).rejects.toThrow();

    // Total incoerente: o CHECK recusa (o banco confere a conta do back).
    await expect(
      getTenantClient(
        tenantId,
        (tx) => tx.$executeRaw`
          UPDATE modulo_crm.crm_orcamento SET total_centavos = 1 WHERE id = ${criado.id}::uuid`,
      ),
    ).rejects.toThrow();
  });

  it('negócio arquivado não recebe orçamento', async () => {
    const { dealId } = await negocio();

    await definirArquivamentoDaOportunidade(tenantId, dealId, true, donoId, { papel: ROLES.DONO });

    await rejeita(
      criarOrcamento(tenantId, dealId, conteudo([avulso()]), operador),
      HTTP_STATUS.CONFLICT,
    );
  });

  it('API pública (C3 v3): o BOT precisa da ação, nunca passa do teto e não vê funil oculto', async () => {
    const { dealId } = await negocio();

    await rejeita(
      api.criarOrcamentoRascunho(bot, dealId, { itens: [avulso()] }),
      HTTP_STATUS.FORBIDDEN,
    );

    await salvarAcoesDoAssistente(tenantId, {
      [ACOES_CRM.ORCAMENTO_CRIAR]: true,
      [ACOES_CRM.PESSOA_LER]: true,
    });

    const rascunho = await api.criarOrcamentoRascunho(bot, dealId, {
      itens: [{ catalogoItemId: consulta.id, quantidade: 1, descontoPercentual: 10 }],
    });

    expect(rascunho).toMatchObject({
      situacao: 'rascunho',
      validade: somarDias(hoje, 15),
      totalCentavos: 13_500,
      criadoPor: { id: bot.usuarioId },
    });

    await rejeita(
      api.criarOrcamentoRascunho(bot, dealId, { itens: [avulso({ descontoPercentual: 11 })] }),
      HTTP_STATUS.BAD_REQUEST,
      MOTIVOS_ORCAMENTO.DESCONTO_ACIMA_DO_TETO,
    );

    await rejeita(
      api.criarOrcamentoRascunho(bot, dealId, { itens: [avulso()], excederTeto: true }),
      HTTP_STATUS.BAD_REQUEST,
    );

    expect((await api.obterOrcamento(bot, rascunho.id)).id).toBe(rascunho.id);

    const outroBot = {
      tenantId: outroTenantId,
      usuarioId: /** @type {string} */ (await buscarUsuarioBot(outroTenantId)),
      papel: ROLES.BOT,
      origem: 'bot',
    };

    await rejeita(api.obterOrcamento(outroBot, rascunho.id), HTTP_STATUS.FORBIDDEN);

    const padrao = /** @type {{ id: string }} */ (
      (await buscarPipelines(tenantId)).find((pipeline) => pipeline.padrao)
    );

    await prisma.$executeRaw`
      UPDATE modulo_crm.crm_pipeline SET operator_visible = false WHERE id = ${padrao.id}::uuid`;

    try {
      await rejeita(api.obterOrcamento(bot, rascunho.id), HTTP_STATUS.NOT_FOUND);

      await rejeita(
        api.criarOrcamentoRascunho(bot, dealId, { itens: [avulso()] }),
        HTTP_STATUS.NOT_FOUND,
      );

      const humano = { tenantId, usuarioId: donoId, papel: ROLES.DONO, origem: 'usuario' };

      expect((await api.obterOrcamento(humano, rascunho.id)).id).toBe(rascunho.id);
    } finally {
      await prisma.$executeRaw`
        UPDATE modulo_crm.crm_pipeline SET operator_visible = true WHERE id = ${padrao.id}::uuid`;
    }
  });

  it('anonimização do titular (C4) apaga as observações dos orçamentos', async () => {
    const { dealId, pessoaId } = await negocio();
    const criado = await criarOrcamento(
      tenantId,
      dealId,
      conteudo([avulso()], { observacoes: 'Ligar para a Maria no 11 99999-0000' }),
      operador,
    );

    await anonimizarLeadDoTitular(tenantId, pessoaId, donoId);

    const depois = await obterOrcamento(tenantId, { dealId, orcamentoId: criado.id });

    expect(depois.observacoes).toBeNull();
    expect(depois.totalCentavos).toBe(10_000);

    const historico = await listarHistorico(
      tenantId,
      { dealId, orcamentoId: criado.id },
      { limite: 5 },
    );

    expect(JSON.stringify(historico)).not.toContain('Maria');
  });
});
