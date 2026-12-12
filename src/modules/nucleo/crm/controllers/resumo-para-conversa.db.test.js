/* eslint-disable no-magic-numbers -- fixture: valores em reais e centavos literais */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '#api/app.js';
import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { invalidarFeatures } from '#core/tenant/feature-flags.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { CRM_FEATURES, MODULO_CRM } from '../constants.js';
import { reconciliarTenant } from '../services/reconcile.service.js';

/**
 * S2-E03: `GET /crm/leads/:id/resumo-para-conversa`, o resumo do painel da conversa. Cobre o
 * formato (abertas com funil, etapa, valor e orçamento mais recente), o orçamento só com a flag,
 * funil oculto ao operador, valor oculto, negócio ganho fora, outro tenant e id inválido.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com `CRM_DB_TESTS=1`.
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const VALOR = 2500;

rodar('resumo da pessoa para a conversa (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantId = randomUUID();
  const outroTenantId = randomUUID();
  const donoId = randomUUID();
  const operadorId = randomUUID();
  const outroDonoId = randomUUID();
  let app;
  let recompra;
  let leadId;
  let semNegocioId;
  let dealVendasId;
  let dealRecompraId;

  async function chamar(
    method,
    url,
    payload,
    { papel = 'DONO', userId = donoId, tenant = tenantId } = {},
  ) {
    const token = app.jwt.access.sign({ tenantId: tenant, userId, role: papel });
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

  const resumo = (id, opcoes) =>
    chamar('GET', `/crm/leads/${id}/resumo-para-conversa`, undefined, opcoes);
  const operador = { papel: 'OPERADOR', userId: operadorId };

  async function criarTenant(id, dono, features) {
    await prisma.tenant.create({
      data: { id, nome: 'SMOKE resumo', subdomain: `smoke-resumo-${id.slice(0, TAMANHO_SUFIXO)}` },
    });

    await prisma.usuario.create({
      data: {
        id: dono,
        tenantId: id,
        nome: 'Dono',
        email: `${dono}@smoke.test`,
        senhaHash: 'test',
        role: 'DONO',
      },
    });

    await prisma.tenantModule.create({ data: { tenantId: id, moduleKey: MODULO_CRM } });

    for (const featureKey of features) {
      await prisma.tenantModuleFeature.create({
        data: { tenantId: id, moduleKey: MODULO_CRM, featureKey },
      });
    }

    await invalidarFeatures(id);
    await reconciliarTenant(id);
  }

  beforeAll(async () => {
    await criarTenant(tenantId, donoId, [CRM_FEATURES.ORCAMENTOS]);
    await criarTenant(outroTenantId, outroDonoId, []);

    await prisma.usuario.create({
      data: {
        id: operadorId,
        tenantId,
        nome: 'Operador',
        email: `${operadorId}@smoke.test`,
        senhaHash: 'test',
        role: 'OPERADOR',
      },
    });

    app = await buildApp({
      config: {
        APP_NAME: 'crm-resumo',
        NODE_ENV: 'test',
        CORS_ORIGIN: '*',
        JWT_SECRET: 'local-test-secret-access-only',
        JWT_REFRESH_SECRET: 'local-test-secret-refresh-only',
      },
    });

    recompra = await ok(
      chamar('POST', '/crm/configuracoes/pipelines', { nome: 'Recompra', tipo: 'sales' }),
      HTTP_STATUS.CREATED,
    );

    leadId = (
      await ok(
        chamar('POST', '/crm/leads', {
          nome: 'Maria Resumo',
          email: `${randomUUID()}@smoke.test`,
          telefone: '11988887777',
        }),
        HTTP_STATUS.CREATED,
      )
    ).id;

    semNegocioId = (
      await ok(
        chamar('POST', '/crm/leads', { nome: 'Sem Negócio', email: `${randomUUID()}@smoke.test` }),
        HTTP_STATUS.CREATED,
      )
    ).id;

    const [deal] = await ok(chamar('GET', `/crm/leads/${leadId}/oportunidades`));

    dealVendasId = deal.id;

    dealRecompraId = (
      await ok(
        chamar('POST', `/crm/leads/${leadId}/oportunidades`, {
          pipelineId: recompra.id,
          titulo: 'Renovação',
          valor: VALOR,
        }),
        HTTP_STATUS.CREATED,
      )
    ).id;
  });

  afterAll(async () => {
    for (const id of [tenantId, outroTenantId]) {
      await prisma.$executeRaw`DELETE FROM modulo_crm.crm_deal WHERE tenant_id = ${id}::uuid`;
      await prisma.$executeRaw`DELETE FROM modulo_crm.leads WHERE tenant_id = ${id}::uuid`;
      await prisma.$executeRaw`DELETE FROM modulo_crm.crm_event WHERE tenant_id = ${id}::uuid`;
      await prisma.tenant.deleteMany({ where: { id } });
    }

    await app?.close();
    await encerrarCache();
  });

  it('devolve as abertas com funil, etapa e valor; sem orçamento, `orcamento` é null', async () => {
    const dados = await ok(resumo(leadId));

    expect(dados).toMatchObject({ pessoaId: leadId, total: 2, comOrcamentos: true });
    expect(dados.oportunidades).toHaveLength(2);

    const renovacao = dados.oportunidades.find((item) => item.id === dealRecompraId);

    expect(renovacao).toMatchObject({
      funilId: recompra.id,
      funilNome: 'Recompra',
      valor: VALOR,
      moeda: 'BRL',
      orcamento: null,
    });

    expect(renovacao.etapaId).toBeTruthy();
    expect(renovacao.etapaNome).toBeTruthy();
  });

  it('traz o orçamento de maior número, com a situação efetiva', async () => {
    const corpo = {
      itens: [{ nome: 'Consulta', quantidade: 2, precoUnitarioCentavos: 10_000 }],
      validade: new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10),
    };

    await ok(
      chamar('POST', `/crm/oportunidades/${dealRecompraId}/orcamentos`, corpo),
      HTTP_STATUS.CREATED,
    );

    const segundo = await ok(
      chamar('POST', `/crm/oportunidades/${dealRecompraId}/orcamentos`, {
        ...corpo,
        itens: [{ nome: 'Consulta', quantidade: 1, precoUnitarioCentavos: 5000 }],
      }),
      HTTP_STATUS.CREATED,
    );
    const dados = await ok(resumo(leadId));
    const renovacao = dados.oportunidades.find((item) => item.id === dealRecompraId);
    const vendas = dados.oportunidades.find((item) => item.id === dealVendasId);

    expect(renovacao.orcamento).toMatchObject({
      id: segundo.id,
      numero: 2,
      situacao: 'rascunho',
      totalCentavos: 5000,
      moeda: 'BRL',
    });

    expect(vendas.orcamento).toBeNull();
  });

  it('arquivado fica de fora; o resumo da pessoa só tem as abertas dela', async () => {
    const outra = await ok(resumo(semNegocioId));

    expect(outra.pessoaId).toBe(semNegocioId);
    expect(outra.oportunidades.every((item) => item.id !== dealVendasId)).toBe(true);

    await ok(chamar('POST', `/crm/oportunidades/${dealRecompraId}/arquivar`));

    const dados = await ok(resumo(leadId));

    expect(dados.oportunidades.map((item) => item.id)).toEqual([dealVendasId]);

    await ok(chamar('POST', `/crm/oportunidades/${dealRecompraId}/desarquivar`));
  });

  it('funil oculto ao operador: some para ele, o dono segue vendo', async () => {
    await ok(
      chamar('PUT', `/crm/configuracoes/pipelines/${recompra.id}`, { visivelOperador: false }),
    );

    try {
      const doOperador = await ok(resumo(leadId, operador));

      expect(doOperador.oportunidades.map((item) => item.id)).toEqual([dealVendasId]);
      expect(doOperador.total).toBe(1);
      expect((await ok(resumo(leadId))).oportunidades).toHaveLength(2);
    } finally {
      await ok(
        chamar('PUT', `/crm/configuracoes/pipelines/${recompra.id}`, { visivelOperador: true }),
      );
    }
  });

  it('sem a flag crm.orcamentos: sem orçamento e `comOrcamentos: false`', async () => {
    const lead = await ok(
      chamar(
        'POST',
        '/crm/leads',
        { nome: 'Outro Tenant', email: `${randomUUID()}@smoke.test` },
        { userId: outroDonoId, tenant: outroTenantId },
      ),
      HTTP_STATUS.CREATED,
    );
    const dados = await ok(resumo(lead.id, { userId: outroDonoId, tenant: outroTenantId }));

    expect(dados.comOrcamentos).toBe(false);
    expect(dados.oportunidades.every((item) => item.orcamento === null)).toBe(true);
  });

  it('outro tenant, id inexistente e id inválido', async () => {
    const fora = { userId: outroDonoId, tenant: outroTenantId };

    expect((await resumo(leadId, fora)).status).toBe(HTTP_STATUS.NOT_FOUND);
    expect((await resumo(randomUUID())).status).toBe(HTTP_STATUS.NOT_FOUND);
    expect((await resumo('abc')).status).toBe(HTTP_STATUS.BAD_REQUEST);
  });
});
