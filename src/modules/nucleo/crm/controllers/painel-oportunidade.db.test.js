import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '#api/app.js';
import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { invalidarFeatures } from '#core/tenant/feature-flags.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { CRM_FEATURES, MODULO_CRM } from '../constants.js';
import {
  atualizarConfiguracaoCampo,
  listarConfiguracaoCampos,
} from '../services/configuracoes-campos.service.js';
import { reconciliarTenant } from '../services/reconcile.service.js';

/**
 * S2-013: `GET /crm/oportunidades/:id`, o painel do negócio. Cobre o formato, o papel, funil
 * oculto, outro tenant, arquivada, lixeira e o histórico ligado ou da pessoa. GRAVA no banco de
 * `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com `CRM_DB_TESTS=1`.
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const VALOR = 2500;
const UM_DIA_MS = 86_400_000;

rodar('painel do negócio (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantId = randomUUID();
  const outroTenantId = randomUUID();
  const donoId = randomUUID();
  const operadorId = randomUUID();
  const outroDonoId = randomUUID();
  let app;
  let recompra;
  let leadId;
  let dealId;
  let dealRecompraId;

  const operador = { papel: 'OPERADOR', userId: operadorId };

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

  const painel = (id, opcoes) => chamar('GET', `/crm/oportunidades/${id}`, undefined, opcoes);

  async function criarTenant(id, dono) {
    await prisma.tenant.create({
      data: { id, nome: 'SMOKE painel', subdomain: `smoke-painel-${id.slice(0, TAMANHO_SUFIXO)}` },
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

    for (const featureKey of [CRM_FEATURES.ARQUIVO, CRM_FEATURES.ATIVIDADES]) {
      await prisma.tenantModuleFeature.create({
        data: { tenantId: id, moduleKey: MODULO_CRM, featureKey },
      });
    }

    await invalidarFeatures(id);
    await reconciliarTenant(id);
  }

  beforeAll(async () => {
    await criarTenant(tenantId, donoId);
    await criarTenant(outroTenantId, outroDonoId);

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
        APP_NAME: 'crm-painel',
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
          nome: 'Maria Painel',
          email: `${randomUUID()}@smoke.test`,
          telefone: '11988887777',
        }),
        HTTP_STATUS.CREATED,
      )
    ).id;

    const [deal] = await ok(chamar('GET', `/crm/leads/${leadId}/oportunidades`));

    dealId = deal.id;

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
      await prisma.$executeRaw`DELETE FROM modulo_crm.leads WHERE tenant_id = ${id}::uuid`;
      await prisma.$executeRaw`DELETE FROM modulo_crm.crm_event WHERE tenant_id = ${id}::uuid`;
      await prisma.tenant.deleteMany({ where: { id } });
    }

    await app?.close();
    await encerrarCache();
  });

  it('devolve a oportunidade, a pessoa, a próxima tarefa e o histórico', async () => {
    const proxima = new Date(Date.now() + UM_DIA_MS).toISOString();

    await ok(
      chamar('POST', `/crm/leads/${leadId}/atividades`, {
        tipo: 'ligacao',
        titulo: 'Ligar para fechar',
        agendadaPara: proxima,
      }),
      HTTP_STATUS.CREATED,
    );

    const dados = await ok(painel(dealRecompraId));

    expect(dados.oportunidade).toMatchObject({
      id: dealRecompraId,
      leadId,
      pessoaNome: 'Maria Painel',
      funilNome: 'Recompra',
      titulo: 'Renovação',
      valor: VALOR,
      categoria: 'aberto',
    });

    expect(dados.oportunidade.etapaNome).toBeTruthy();
    expect(dados.pessoa).toMatchObject({ id: leadId, nome: 'Maria Painel' });
    expect(dados.proximaTarefa).toMatchObject({ titulo: 'Ligar para fechar' });
    expect(dados.historico.itens.length).toBeGreaterThan(0);
    expect(dados.historico).toHaveProperty('vinculado');
  });

  it('o histórico vem ligado à oportunidade quando há eventos dela', async () => {
    await ok(chamar('PATCH', `/crm/oportunidades/${dealId}/status`, { status: 'proposta' }));

    const ligada = await ok(painel(dealId));

    expect(ligada.historico.vinculado).toBe(true);
  });

  it('o operador vê a oportunidade; campo oculto não sai (valor)', async () => {
    expect((await ok(painel(dealRecompraId, operador))).oportunidade.valor).toBe(VALOR);

    const campos = await listarConfiguracaoCampos(tenantId);
    const valor = campos.find((campo) => campo.chave === 'valor');

    await atualizarConfiguracaoCampo(tenantId, valor.id, {
      visibilidade: { create_form: false, detail: false, table: false, filter: false },
    });

    try {
      const dados = await ok(painel(dealRecompraId));

      expect(dados.oportunidade).not.toHaveProperty('valor');
      expect(dados.pessoa).not.toHaveProperty('valor');
    } finally {
      await atualizarConfiguracaoCampo(tenantId, valor.id, {
        visibilidade: { create_form: true, detail: true, table: true, filter: true },
      });
    }
  });

  it('funil oculto: 404 para o operador, o dono segue vendo', async () => {
    await ok(
      chamar('PUT', `/crm/configuracoes/pipelines/${recompra.id}`, { visivelOperador: false }),
    );

    try {
      expect((await painel(dealRecompraId, operador)).status).toBe(HTTP_STATUS.NOT_FOUND);
      expect((await painel(dealRecompraId)).status).toBe(HTTP_STATUS.OK);

      // A oportunidade de Vendas continua visível, e o histórico não traz o funil oculto.
      const visivel = await ok(painel(dealId, operador));

      for (const evento of visivel.historico.itens) {
        expect(evento.detalhes?.pipelineId).not.toBe(recompra.id);
      }
    } finally {
      await ok(
        chamar('PUT', `/crm/configuracoes/pipelines/${recompra.id}`, { visivelOperador: true }),
      );
    }
  });

  it('outro tenant, id inexistente e id inválido', async () => {
    const fora = { userId: outroDonoId, tenant: outroTenantId };

    expect((await painel(dealId, fora)).status).toBe(HTTP_STATUS.NOT_FOUND);
    expect((await painel(randomUUID())).status).toBe(HTTP_STATUS.NOT_FOUND);
    expect((await painel('abc')).status).toBe(HTTP_STATUS.BAD_REQUEST);
  });

  it('arquivada ainda abre, com arquivadaEm; na lixeira é 404', async () => {
    await ok(chamar('POST', `/crm/oportunidades/${dealRecompraId}/arquivar`));

    expect((await ok(painel(dealRecompraId))).oportunidade.arquivadaEm).toBeTruthy();

    await ok(chamar('POST', `/crm/oportunidades/${dealRecompraId}/desarquivar`));
    await ok(chamar('POST', `/crm/oportunidades/${dealRecompraId}/excluir`));

    expect((await painel(dealRecompraId)).status).toBe(HTTP_STATUS.NOT_FOUND);

    await ok(chamar('POST', `/crm/oportunidades/${dealRecompraId}/restaurar`));

    expect((await painel(dealRecompraId)).status).toBe(HTTP_STATUS.OK);
  });

  it('sem a flag crm.atividades, tarefa e histórico vêm vazios', async () => {
    await prisma.tenantModuleFeature.deleteMany({
      where: { tenantId, featureKey: CRM_FEATURES.ATIVIDADES },
    });

    await invalidarFeatures(tenantId);

    const dados = await ok(painel(dealId));

    expect(dados.proximaTarefa).toBeNull();
    expect(dados.historico).toEqual({ vinculado: false, itens: [] });
    expect(dados.oportunidade.id).toBe(dealId);
  });
});
