import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MODULES } from '#api/modules.js';
import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { obterApiPublica, registrarModulos } from '#core/registry/modules.js';
import { TenantManagement } from '#core/tenant/management.js';
import { buscarUsuarioBot } from '#core/tenant/usuario-bot.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import { buscarStatusDoPipeline } from '../adapters/crm-options.repository.js';
import { buscarPipelines } from '../adapters/crm-pipelines.repository.js';
import {
  ACOES_CRM,
  CATEGORIAS_STATUS,
  CRM_FEATURES,
  MODULO_CRM,
  TIPOS_PIPELINE,
} from '../constants.js';
import { salvarAcoesDoAssistente } from './acoes.service.js';
import { listarConfiguracaoCampos } from './configuracoes-campos.service.js';
import {
  removerDestinoDaOportunidade,
  salvarDestinoDaOportunidade,
} from './destino-oportunidade.service.js';
import { registrarNovoLead } from './leads.service.js';
import { salvarPermissoes } from './permissoes.service.js';
import {
  atualizarPipeline,
  criarPipeline,
  criarStatus,
  excluirPipeline,
} from './pipelines.service.js';
import { reconciliarTenant } from './reconcile.service.js';

/**
 * S1-B07 (CRM-03, C3 v2) contra o Postgres: a tabela da 0094 (RLS e FKs compostas), a regra
 * de segunda venda pela API pública com o ator do Assistente e a corrida (duas rodadas do bot
 * ao mesmo tempo criam uma oportunidade só).
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com
 * `CRM_DB_TESTS=1`. Exige a 0094.
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const DONO = { papel: ROLES.DONO };
const CHAMADAS_EM_PARALELO = 5;
const VALOR = 1500;
const ACAO = 'lead_qualificado';
const FLAGS = [CRM_FEATURES.ASSISTENTE];

rodar('segunda venda (S1-B07) no banco (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantId = randomUUID();
  const outroTenantId = randomUUID();
  const donoId = randomUUID();
  /** @type {import('#core/types/module.js').Ator} */
  let ator;
  /** @type {Record<string, (...args: any[]) => Promise<any>>} */
  let api;
  let recompraId = '';
  let vendasDoOutroTenant = '';
  /** @type {string[]} etapas abertas e ativas de Recompra, na ordem */
  let etapas = [];

  /** @param {string} id @param {string} nome */
  const tenantSmoke = (id, nome) =>
    prisma.tenant.create({
      data: { id, nome, subdomain: `smoke-sv-${id.slice(0, TAMANHO_SUFIXO)}` },
    });
  /** @param {string} nome */
  const pessoaDoDono = async (nome) =>
    (await registrarNovoLead(tenantId, { nome, email: `${randomUUID()}@smoke.test` }, donoId, DONO))
      .id;
  /** @param {string} leadId @param {string} pipelineId */
  const oportunidadesDe = (leadId, pipelineId) =>
    prisma.$queryRaw`
      SELECT id::text, status, title, amount FROM modulo_crm.crm_deal
      WHERE tenant_id = ${tenantId}::uuid AND lead_id = ${leadId}::uuid
        AND pipeline_id = ${pipelineId}::uuid AND deleted_at IS NULL`;
  /** @param {string} statusKey */
  const configurar = (statusKey) =>
    salvarDestinoDaOportunidade(tenantId, ACAO, { pipelineId: recompraId, statusKey }, donoId);

  beforeAll(async () => {
    registrarModulos(MODULES);
    api = /** @type {any} */ (obterApiPublica(MODULO_CRM));
    await tenantSmoke(tenantId, 'SMOKE segunda venda');
    await tenantSmoke(outroTenantId, 'SMOKE segunda venda (outro)');

    await prisma.usuario.create({
      data: {
        id: donoId,
        tenantId,
        nome: 'Dono',
        email: `${donoId}@smoke.test`,
        role: ROLES.DONO,
        ativo: true,
      },
    });

    for (const id of [tenantId, outroTenantId]) {
      await prisma.tenantModule.create({ data: { tenantId: id, moduleKey: MODULO_CRM } });
      await reconciliarTenant(id);
      await TenantManagement.atualizarFeaturesTenant(id, FLAGS);
    }

    const botId = /** @type {string} */ (await buscarUsuarioBot(tenantId));

    ator = { tenantId, usuarioId: botId, papel: ROLES.BOT, origem: 'bot' };

    await salvarAcoesDoAssistente(tenantId, {
      [ACOES_CRM.OPORTUNIDADE_CRIAR]: true,
      [ACOES_CRM.OPORTUNIDADE_MOVER]: true,
    });

    const campos = await listarConfiguracaoCampos(tenantId);
    const porId = {};

    for (const chave of ['nome', 'status', 'valor']) {
      const campo = campos.find((item) => item.chave === chave);

      if (campo) {
        porId[campo.id] = 'edit';
      }
    }

    await salvarPermissoes(tenantId, { BOT: porId });

    recompraId = (await criarPipeline(tenantId, { nome: 'Recompra', tipo: TIPOS_PIPELINE.VENDAS }))
      .id;

    // Pipeline novo nasce com uma etapa aberta só (Novo); a regra de "só para frente" pede duas.
    await criarStatus(tenantId, recompraId, {
      label: 'Proposta',
      category: CATEGORIAS_STATUS.ABERTO,
    });

    etapas = (await buscarStatusDoPipeline(tenantId, recompraId))
      .filter((opcao) => opcao.ativo && opcao.category === CATEGORIAS_STATUS.ABERTO)
      .map((opcao) => opcao.key);

    vendasDoOutroTenant = /** @type {{ id: string }} */ (
      (await buscarPipelines(outroTenantId)).find((pipeline) => pipeline.padrao)
    ).id;
  });

  afterAll(async () => {
    for (const id of [tenantId, outroTenantId]) {
      await prisma.$executeRaw`DELETE FROM modulo_crm.crm_deal WHERE tenant_id = ${id}::uuid`;
      await prisma.$executeRaw`DELETE FROM modulo_crm.leads WHERE tenant_id = ${id}::uuid`;
      await prisma.$executeRaw`DELETE FROM modulo_crm.crm_event WHERE tenant_id = ${id}::uuid`;
    }

    await prisma.tenant.deleteMany({ where: { id: { in: [tenantId, outroTenantId] } } });
    await encerrarCache();
  });

  it('sem destino: obter dá null e registrar dá 409 `destino_nao_configurado`', async () => {
    const pessoa = await pessoaDoDono('Sem destino');

    expect(await api.obterDestinoOportunidade(ator, { acao: ACAO })).toBeNull();

    await expect(
      api.registrarOportunidadeDaAcao(ator, pessoa, { acao: ACAO }),
    ).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
      details: { motivo: 'destino_nao_configurado', causa: 'sem_configuracao' },
    });
  });

  it('0094: RLS isola o tenant e as FKs compostas recusam pipeline de outro tenant e etapa de outro pipeline', async () => {
    await configurar(etapas[0]);

    const doOutro = await getTenantClient(
      outroTenantId,
      (tx) => tx.$queryRaw`SELECT acao FROM modulo_crm.crm_destino_oportunidade`,
    );

    expect(doOutro).toEqual([]);

    await expect(
      getTenantClient(
        tenantId,
        (tx) => tx.$executeRaw`
          INSERT INTO modulo_crm.crm_destino_oportunidade (tenant_id, acao, pipeline_id, status_key)
          VALUES (${tenantId}::uuid, 'pedido_de_orcamento', ${vendasDoOutroTenant}::uuid, ${etapas[0]})`,
      ),
    ).rejects.toThrow();

    await expect(
      getTenantClient(
        tenantId,
        (tx) => tx.$executeRaw`
          INSERT INTO modulo_crm.crm_destino_oportunidade (tenant_id, acao, pipeline_id, status_key)
          VALUES (${tenantId}::uuid, 'pedido_de_orcamento', ${recompraId}::uuid, 'nao-existe')`,
      ),
    ).rejects.toThrow();

    await expect(
      getTenantClient(
        outroTenantId,
        (tx) => tx.$executeRaw`
          INSERT INTO modulo_crm.crm_destino_oportunidade (tenant_id, acao, pipeline_id, status_key)
          VALUES (${tenantId}::uuid, 'pedido_de_orcamento', ${recompraId}::uuid, ${etapas[0]})`,
      ),
    ).rejects.toThrow();
  });

  it('(6) duas vezes para a mesma pessoa e ação: uma oportunidade só; a aberta em Vendas não conta', async () => {
    await configurar(etapas[0]);

    const pessoa = await pessoaDoDono('Segunda venda');
    const primeira = await api.registrarOportunidadeDaAcao(ator, pessoa, {
      acao: ACAO,
      titulo: 'Recompra',
    });

    expect(primeira).toMatchObject({ criada: true, conflito: false });
    expect(primeira.oportunidade).toMatchObject({ pipelineId: recompraId, statusKey: etapas[0] });

    const segunda = await api.registrarOportunidadeDaAcao(ator, pessoa, {
      acao: ACAO,
      titulo: 'Outro título',
      valor: VALOR,
    });

    expect(segunda).toMatchObject({
      criada: false,
      oportunidade: { id: primeira.oportunidade.id },
    });

    const [linha, ...resto] = await oportunidadesDe(pessoa, recompraId);

    expect(resto).toEqual([]);
    expect(linha.title).toBe('Recompra');
    expect(Number(linha.amount)).toBe(VALOR);
  });

  it('D-C3-3: move só para frente na ordem do pipeline; nunca para trás', async () => {
    const pessoa = await pessoaDoDono('Para frente');

    await configurar(etapas[0]);
    await api.registrarOportunidadeDaAcao(ator, pessoa, { acao: ACAO });

    await configurar(etapas[1]);

    const movida = await api.registrarOportunidadeDaAcao(ator, pessoa, { acao: ACAO });

    expect(movida.oportunidade.statusKey).toBe(etapas[1]);

    await configurar(etapas[0]);

    const parada = await api.registrarOportunidadeDaAcao(ator, pessoa, { acao: ACAO });

    expect(parada.oportunidade.statusKey).toBe(etapas[1]);
    expect(await oportunidadesDe(pessoa, recompraId)).toHaveLength(1);
  });

  it('corrida: 5 rodadas em paralelo para a mesma pessoa criam uma oportunidade só', async () => {
    await configurar(etapas[0]);

    const pessoa = await pessoaDoDono('Corrida');
    const resultados = await Promise.all(
      Array.from({ length: CHAMADAS_EM_PARALELO }, () =>
        api.registrarOportunidadeDaAcao(ator, pessoa, { acao: ACAO }),
      ),
    );

    expect(resultados.filter((resultado) => resultado.criada)).toHaveLength(1);
    expect(new Set(resultados.map((resultado) => resultado.oportunidade.id)).size).toBe(1);
    expect(await oportunidadesDe(pessoa, recompraId)).toHaveLength(1);
  });

  it('pipeline inativo não cria e devolve a causa; reativado, volta a valer', async () => {
    await configurar(etapas[0]);
    await atualizarPipeline(tenantId, recompraId, { ativo: false });

    const pessoa = await pessoaDoDono('Inativo');

    expect(await api.obterDestinoOportunidade(ator, { acao: ACAO })).toBeNull();

    await expect(
      api.registrarOportunidadeDaAcao(ator, pessoa, { acao: ACAO }),
    ).rejects.toMatchObject({
      details: { motivo: 'destino_nao_configurado', causa: 'pipeline_inativo' },
    });

    expect(await oportunidadesDe(pessoa, recompraId)).toEqual([]);

    await atualizarPipeline(tenantId, recompraId, { ativo: true });

    expect(await api.obterDestinoOportunidade(ator, { acao: ACAO })).toEqual({
      acao: ACAO,
      pipelineId: recompraId,
      statusKey: etapas[0],
    });
  });

  it('pipeline apagado leva o destino junto (FK em cascata)', async () => {
    const temporario = await criarPipeline(tenantId, {
      nome: 'Temporário',
      tipo: TIPOS_PIPELINE.VENDAS,
    });
    const [etapa] = (await buscarStatusDoPipeline(tenantId, temporario.id)).filter(
      (opcao) => opcao.category === CATEGORIAS_STATUS.ABERTO,
    );

    await salvarDestinoDaOportunidade(
      tenantId,
      'pedido_de_orcamento',
      { pipelineId: temporario.id, statusKey: etapa.key },
      donoId,
    );

    expect(
      await api.obterDestinoOportunidade(ator, { acao: 'pedido_de_orcamento' }),
    ).not.toBeNull();

    await excluirPipeline(tenantId, temporario.id);

    expect(await api.obterDestinoOportunidade(ator, { acao: 'pedido_de_orcamento' })).toBeNull();

    await removerDestinoDaOportunidade(tenantId, 'pedido_de_orcamento');
  });
});
