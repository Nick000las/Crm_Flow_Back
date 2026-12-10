import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { invalidarFeatures } from '#core/tenant/feature-flags.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { CRM_FEATURES, EVENTOS_OPORTUNIDADE, MODULO_CRM, MOVER_NEGOCIOS } from '../constants.js';
import {
  atualizarConfiguracaoCampo,
  listarConfiguracaoCampos,
} from '../services/configuracoes-campos.service.js';
import { mudarStatusDaOportunidade } from '../services/oportunidades.service.js';
import { reconciliarTenant } from '../services/reconcile.service.js';
import { criarRegra, removerRegra } from '../services/regras.service.js';

// O service único passa direto; um teste o embrulha para simular outra pessoa movendo no meio.
vi.mock('../services/oportunidades.service.js', async (importOriginal) => {
  const real = await importOriginal();

  return { ...real, mudarStatusDaOportunidade: vi.fn(real.mudarStatusDaOportunidade) };
});

/**
 * "Mover negócios para…" (S2-009, T7) pela rota, como o editor de funil a usa. GRAVA no banco
 * de `DATABASE_URL` (tenant SMOKE, apagado no fim): só roda com `CRM_DB_TESTS=1`, num banco de
 * dev.
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 180_000;
const TAMANHO_SUFIXO = 8;
const VALOR = 900;
const SOBRA_DO_LOTE = 30;
const ACIMA_DO_LOTE = MOVER_NEGOCIOS.LOTE + SOBRA_DO_LOTE;
const DOIS = 2;
const TRES = 3;

rodar('mover negócios de uma etapa (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantId = randomUUID();
  const donoId = randomUUID();
  const operadorId = randomUUID();
  let app;
  let vendas;
  let posVenda;
  let leadId;

  async function chamar(method, url, payload, { papel = 'DONO', userId = donoId } = {}) {
    const token = app.jwt.access.sign({ tenantId, userId, role: papel });
    const resposta = await app.inject({
      method,
      url,
      payload,
      headers: { authorization: `Bearer ${token}` },
    });
    const corpo = resposta.body ? JSON.parse(resposta.body) : null;

    return { status: resposta.statusCode, corpo, dados: corpo?.data };
  }

  const ok = async (promessa, status = HTTP_STATUS.OK) => {
    const resposta = await promessa;

    expect(resposta.status, JSON.stringify(resposta.corpo)).toBe(status);

    return resposta.dados;
  };

  const pipelines = () => ok(chamar('GET', '/crm/configuracoes/pipelines'));
  const etapaDe = async (pipelineId, key) =>
    (await pipelines())
      .find((pipeline) => pipeline.id === pipelineId)
      .status.find((etapa) => etapa.key === key);

  /** Etapa aberta nova no funil de Vendas: cada teste esvazia a sua. */
  const novaEtapa = (label) =>
    ok(
      chamar('POST', `/crm/configuracoes/pipelines/${vendas.id}/status`, {
        label,
        category: 'aberto',
      }),
      HTTP_STATUS.CREATED,
    );

  /**
   * Oportunidades direto no banco, todas da mesma pessoa: o lote grande não precisa de uma
   * pessoa por negócio.
   */
  const criarNegocios = async (etapa, quantidade, { valor = null } = {}) => {
    const linhas = await prisma.$queryRaw`
      INSERT INTO modulo_crm.crm_deal (tenant_id, lead_id, pipeline_id, status, status_category, amount)
      SELECT ${tenantId}::uuid, ${leadId}::uuid, ${vendas.id}::uuid, ${etapa.key}, 'aberto',
             ${valor}::numeric
      FROM generate_series(1, ${quantidade}::int)
      RETURNING id::text
    `;

    return linhas.map((linha) => linha.id);
  };

  const statusDe = async (ids) => {
    const linhas = await prisma.$queryRaw`
      SELECT id::text, status, lost_reason FROM modulo_crm.crm_deal
      WHERE id = ANY(${ids}::uuid[])
    `;

    return Object.fromEntries(linhas.map((linha) => [linha.id, linha]));
  };

  const mover = (etapa, corpo, opcoes) =>
    chamar(
      'POST',
      `/crm/configuracoes/pipelines/${vendas.id}/status/${etapa.id}/mover-negocios`,
      corpo,
      opcoes,
    );

  beforeAll(async () => {
    await prisma.tenant.create({
      data: {
        id: tenantId,
        nome: 'SMOKE mover negócios',
        subdomain: `smoke-mover-${tenantId.slice(0, TAMANHO_SUFIXO)}`,
      },
    });

    await prisma.usuario.createMany({
      data: [
        { id: donoId, role: 'DONO' },
        { id: operadorId, role: 'OPERADOR' },
      ].map(({ id, role }) => ({
        id,
        tenantId,
        nome: 'Usuário',
        email: `${id}@smoke.test`,
        senhaHash: 'test',
        role,
      })),
    });

    await prisma.tenantModule.create({ data: { tenantId, moduleKey: MODULO_CRM } });

    await prisma.tenantModuleFeature.createMany({
      data: [CRM_FEATURES.LISTAS, CRM_FEATURES.REGRAS].map((featureKey) => ({
        tenantId,
        moduleKey: MODULO_CRM,
        featureKey,
      })),
    });

    await invalidarFeatures(tenantId);
    await reconciliarTenant(tenantId);

    const campos = await listarConfiguracaoCampos(tenantId);

    for (const chave of ['motivoPerda', 'valor']) {
      await atualizarConfiguracaoCampo(tenantId, campos.find((c) => c.chave === chave).id, {
        visibilidade: { create_form: true, detail: true, table: true, filter: true },
      });
    }

    app = await buildApp({
      config: {
        APP_NAME: 'crm-mover-negocios',
        NODE_ENV: 'test',
        CORS_ORIGIN: '*',
        JWT_SECRET: 'local-test-secret-access-only',
        JWT_REFRESH_SECRET: 'local-test-secret-refresh-only',
      },
    });

    [vendas, posVenda] = await pipelines();

    leadId = (
      await ok(
        chamar('POST', '/crm/leads', { nome: 'Pessoa', email: `${randomUUID()}@smoke.test` }),
        HTTP_STATUS.CREATED,
      )
    ).id;
  });

  afterAll(async () => {
    await prisma.$executeRaw`DELETE FROM modulo_crm.leads WHERE tenant_id = ${tenantId}::uuid`;
    await prisma.$executeRaw`DELETE FROM modulo_crm.crm_event WHERE tenant_id = ${tenantId}::uuid`;
    await prisma.tenant.deleteMany({ where: { id: tenantId } });
    await app?.close();
    await encerrarCache();
  });

  it('move só as ativas; arquivada e lixeira ficam, sem evento; histórico e outbox por negócio', async () => {
    const origem = await novaEtapa('Triagem');
    const destino = await etapaDe(vendas.id, 'novo');
    const [ativa, arquivada, excluida] = await criarNegocios(origem, TRES);

    await ok(chamar('POST', `/crm/oportunidades/${arquivada}/arquivar`));
    await ok(chamar('POST', `/crm/oportunidades/${excluida}/excluir`));

    // `usos` conta só as ativas; as outras vêm à parte e ainda impedem excluir a etapa.
    expect(await etapaDe(vendas.id, origem.key)).toMatchObject({ usos: 1, usosForaDoQuadro: DOIS });

    const resultado = await ok(mover(origem, { destinoOpcaoId: destino.id }));

    expect(resultado).toEqual({ movidos: 1, ignorados: DOIS, falhas: [] });

    const depois = await statusDe([ativa, arquivada, excluida]);

    expect(depois[ativa].status).toBe('novo');
    expect(depois[arquivada].status).toBe(origem.key);
    expect(depois[excluida].status).toBe(origem.key);

    const eventos = await prisma.$queryRaw`
      SELECT entidade_id::text AS id, tipo, payload FROM modulo_crm.crm_event
      WHERE tenant_id = ${tenantId}::uuid AND tipo = ${EVENTOS_OPORTUNIDADE.STATUS_MUDOU}
        AND entidade_id = ANY(${[ativa, arquivada, excluida]}::uuid[])
    `;

    expect(eventos).toEqual([
      expect.objectContaining({
        id: ativa,
        payload: expect.objectContaining({ status: 'novo', statusAnterior: origem.key }),
      }),
    ]);

    const historico = await prisma.$queryRaw`
      SELECT diff FROM modulo_crm.crm_lead_event
      WHERE tenant_id = ${tenantId}::uuid AND detalhes->>'oportunidadeId' = ${ativa}
    `;

    expect(historico).toEqual([
      {
        diff: expect.arrayContaining([{ campo: 'status', antes: origem.key, depois: 'novo' }]),
      },
    ]);

    // Idempotente: rodar de novo não acha mais nada para mover.
    expect(await ok(mover(origem, { destinoOpcaoId: destino.id }))).toEqual({
      movidos: 0,
      ignorados: DOIS,
      falhas: [],
    });
  });

  it('destino perdido exige o motivo, que vai para todos os movidos', async () => {
    const origem = await novaEtapa('Proposta enviada');
    const perdido = await etapaDe(vendas.id, 'perdido');
    const ids = await criarNegocios(origem, DOIS);

    const semMotivo = await mover(origem, { destinoOpcaoId: perdido.id });

    expect(semMotivo.status).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(semMotivo.corpo.error.fields).toHaveProperty(['campos.motivoPerda']);

    const resultado = await ok(
      mover(origem, { destinoOpcaoId: perdido.id, campos: { motivoPerda: 'preco' } }),
    );

    expect(resultado).toEqual({ movidos: DOIS, ignorados: 0, falhas: [] });

    const depois = await statusDe(ids);

    expect(ids.map((id) => [depois[id].status, depois[id].lost_reason])).toEqual([
      ['perdido', 'preco'],
      ['perdido', 'preco'],
    ]);
  });

  it('campo obrigatório no destino é falha por item, não 500, e não para os outros', async () => {
    const campos = await listarConfiguracaoCampos(tenantId);
    const regra = await criarRegra(tenantId, {
      kind: 'required_from_status',
      campoId: campos.find((campo) => campo.chave === 'valor').id,
      condicao: { categorias: ['ganho'] },
    });
    const origem = await novaEtapa('Negociação');
    const ganho = await etapaDe(vendas.id, 'ganho');
    const [comValor] = await criarNegocios(origem, 1, { valor: VALOR });
    const [semValor] = await criarNegocios(origem, 1);

    try {
      const resultado = await ok(mover(origem, { destinoOpcaoId: ganho.id }));

      expect(resultado.movidos).toBe(1);

      expect(resultado.falhas).toEqual([
        expect.objectContaining({
          oportunidadeId: semValor,
          codigo: ERROR_CODES.CAMPOS_OBRIGATORIOS,
          campos: expect.objectContaining({ valor: expect.any(Array) }),
        }),
      ]);

      const depois = await statusDe([comValor, semValor]);

      expect(depois[comValor].status).toBe('ganho');
      expect(depois[semValor].status).toBe(origem.key);
    } finally {
      await removerRegra(tenantId, regra.id);
    }

    // Corrigido o motivo da falha, rodar de novo move só o que sobrou.
    expect(await ok(mover(origem, { destinoOpcaoId: ganho.id }))).toEqual({
      movidos: 1,
      ignorados: 0,
      falhas: [],
    });
  });

  it('lote maior que o pedaço de 100 é movido inteiro numa chamada', async () => {
    const origem = await novaEtapa('Importados');
    const destino = await etapaDe(vendas.id, 'novo');

    await criarNegocios(origem, ACIMA_DO_LOTE);

    expect(await ok(mover(origem, { destinoOpcaoId: destino.id }))).toEqual({
      movidos: ACIMA_DO_LOTE,
      ignorados: 0,
      falhas: [],
    });

    expect(await etapaDe(vendas.id, origem.key)).toMatchObject({ usos: 0 });
  });

  it('negócio movido por outra pessoa no meio é falha por item (conflito)', async () => {
    const origem = await novaEtapa('Qualificação');
    const destino = await etapaDe(vendas.id, 'novo');
    const ids = await criarNegocios(origem, TRES);
    const real = mudarStatusDaOportunidade.getMockImplementation();
    let disputado;

    mudarStatusDaOportunidade.mockImplementationOnce(async (tenant, id, ...resto) => {
      disputado = id;

      await prisma.$executeRaw`
        UPDATE modulo_crm.crm_deal SET status = 'ganho', status_category = 'ganho', won_at = now()
        WHERE id = ${id}::uuid
      `;

      return real(tenant, id, ...resto);
    });

    const resultado = await ok(mover(origem, { destinoOpcaoId: destino.id }));

    expect(resultado.movidos).toBe(DOIS);

    expect(resultado.falhas).toEqual([
      expect.objectContaining({ oportunidadeId: disputado, codigo: ERROR_CODES.RESOURCE_CONFLICT }),
    ]);

    expect((await statusDe(ids))[disputado].status).toBe('ganho');
  });

  it('só a gestão move: OPERADOR recebe 403', async () => {
    const origem = await novaEtapa('Operador');
    const destino = await etapaDe(vendas.id, 'novo');

    const resposta = await mover(
      origem,
      { destinoOpcaoId: destino.id },
      { papel: 'OPERADOR', userId: operadorId },
    );

    expect(resposta.status).toBe(HTTP_STATUS.FORBIDDEN);
  });

  it('destino de outro funil, desativado ou igual à origem é 400; etapa inexistente é 404', async () => {
    const origem = await novaEtapa('Validação');
    const [ativa] = await criarNegocios(origem, 1);
    const desativada = await novaEtapa('Desativada');
    const doOutroFunil = posVenda.status[0];

    await ok(
      chamar('PUT', `/crm/configuracoes/pipelines/${vendas.id}/status/${desativada.id}`, {
        ativo: false,
      }),
    );

    for (const destinoOpcaoId of [doOutroFunil.id, desativada.id, origem.id]) {
      const resposta = await mover(origem, { destinoOpcaoId });

      expect(resposta.status, destinoOpcaoId).toBe(HTTP_STATUS.BAD_REQUEST);
      expect(resposta.corpo.error.fields).toHaveProperty('destinoOpcaoId');
    }

    const inexistente = await mover({ id: randomUUID() }, { destinoOpcaoId: origem.id });

    expect(inexistente.status).toBe(HTTP_STATUS.NOT_FOUND);
    expect((await statusDe([ativa]))[ativa].status).toBe(origem.key);
  });
});
