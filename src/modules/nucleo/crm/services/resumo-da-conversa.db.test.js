import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '#api/app.js';
import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { invalidarFeatures } from '#core/tenant/feature-flags.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import { buscarLeadPorId } from '../adapters/leads.repository.js';
import { CRM_FEATURES, MODULO_CRM } from '../constants.js';
import { apiPublicaDoCrm } from '../public-api.js';
import { reconciliarTenant } from './reconcile.service.js';

/**
 * S1-B10: o resumo da conversa como atividade concluída. GRAVA no banco de
 * `DATABASE_URL` (tenant SMOKE, apagado no fim): só roda com `CRM_DB_TESTS=1`.
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const DOIS_PERIODOS = 2;
const DIAS_PARADO = 30;
const DIAS_PARA_ESFRIAR = 7;
const STATUS_QUE_ESFRIA = 'em_contato';

rodar('resumo da conversa (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantId = randomUUID();
  const donoId = randomUUID();
  const botId = randomUUID();
  const ator = { tenantId, usuarioId: botId, papel: ROLES.BOT, origem: 'bot' };
  let app;

  const novoLead = async () => {
    const resposta = await app.inject({
      method: 'POST',
      url: '/crm/leads',
      payload: { nome: 'Pessoa', status: STATUS_QUE_ESFRIA, email: `${randomUUID()}@smoke.test` },
      headers: {
        authorization: `Bearer ${app.jwt.access.sign({ tenantId, userId: donoId, role: 'DONO' })}`,
      },
    });

    expect(resposta.statusCode, resposta.body).toBe(HTTP_STATUS.CREATED);

    return JSON.parse(resposta.body).data.id;
  };

  const parar = (leadId) =>
    prisma.$executeRaw`
      UPDATE modulo_crm.leads
      SET ultima_interacao_em = now() - make_interval(days => ${DIAS_PARADO}::int)
      WHERE id = ${leadId}::uuid
    `;

  const esfriandoDesde = async (leadId) =>
    (await buscarLeadPorId(tenantId, leadId, { inatividade: new Date() })).esfriando_desde;

  const atividades = (leadId) =>
    prisma.$queryRaw`
      SELECT tipo, titulo, notas, concluida_em, autor_id
      FROM modulo_crm.crm_activity
      WHERE lead_id = ${leadId}::uuid
    `;

  const entrada = () => ({ conversaId: randomUUID(), resumo: 'Quer orçamento do plano anual.' });

  beforeAll(async () => {
    await prisma.tenant.create({
      data: {
        id: tenantId,
        nome: 'SMOKE resumo',
        subdomain: `smoke-resumo-${tenantId.slice(0, TAMANHO_SUFIXO)}`,
      },
    });

    await prisma.usuario.createMany({
      data: [
        { id: donoId, role: 'DONO' },
        { id: botId, role: 'BOT' },
      ].map(({ id, role }) => ({
        id,
        tenantId,
        nome: role,
        email: `${id}@smoke.test`,
        senhaHash: 'test',
        role,
      })),
    });

    await prisma.tenantModule.create({ data: { tenantId, moduleKey: MODULO_CRM } });

    await prisma.tenantModuleFeature.createMany({
      data: [CRM_FEATURES.ATIVIDADES, CRM_FEATURES.INATIVIDADE, CRM_FEATURES.ASSISTENTE].map(
        (featureKey) => ({ tenantId, moduleKey: MODULO_CRM, featureKey }),
      ),
    });

    await invalidarFeatures(tenantId);
    await reconciliarTenant(tenantId);

    await prisma.$executeRaw`
      UPDATE modulo_crm.crm_option
      SET stale_days = ${DIAS_PARA_ESFRIAR}
      WHERE tenant_id = ${tenantId}::uuid AND kind = 'status' AND key = ${STATUS_QUE_ESFRIA}
    `;

    // O BOT só age com a ação liberada pelo dono (C2, default-deny).
    await prisma.$executeRaw`
      INSERT INTO modulo_crm.crm_acao_permissao (tenant_id, papel, acao, permitido)
      VALUES (${tenantId}::uuid, 'BOT', 'atividade.criar', true)
    `;

    app = await buildApp({
      config: {
        APP_NAME: 'crm-resumo',
        NODE_ENV: 'test',
        CORS_ORIGIN: '*',
        JWT_SECRET: 'local-test-secret-access-only',
        JWT_REFRESH_SECRET: 'local-test-secret-refresh-only',
      },
    });
  });

  afterAll(async () => {
    await prisma.$executeRaw`DELETE FROM modulo_crm.leads WHERE tenant_id = ${tenantId}::uuid`;
    await prisma.$executeRaw`DELETE FROM modulo_crm.crm_event WHERE tenant_id = ${tenantId}::uuid`;
    await prisma.tenant.deleteMany({ where: { id: tenantId } });
    await app?.close();
    await encerrarCache();
  });

  it('grava a atividade concluída do tipo WhatsApp e zera o esfriando', async () => {
    const leadId = await novoLead();

    await parar(leadId);
    expect(await esfriandoDesde(leadId)).not.toBeNull();

    const resultado = await apiPublicaDoCrm.registrarResumoDaConversa(ator, leadId, entrada());

    expect(resultado).toMatchObject({ registrada: true, criada: true });

    const [atividade, ...resto] = await atividades(leadId);

    expect(resto).toHaveLength(0);

    expect(atividade).toMatchObject({
      tipo: 'whatsapp',
      titulo: 'Resumo da conversa no WhatsApp',
      autor_id: botId,
    });

    expect(atividade.concluida_em).not.toBeNull();
    expect(atividade.notas).toContain('Quer orçamento do plano anual.');

    expect(await esfriandoDesde(leadId)).toBeNull();
  });

  it('idempotente: o mesmo resumo (e o mesmo período) não duplica, nem em paralelo', async () => {
    const leadId = await novoLead();
    const dados = entrada();

    const [a, b, c] = await Promise.all([
      apiPublicaDoCrm.registrarResumoDaConversa(ator, leadId, dados),
      apiPublicaDoCrm.registrarResumoDaConversa(ator, leadId, dados),
      apiPublicaDoCrm.registrarResumoDaConversa(ator, leadId, dados),
    ]);

    expect([a, b, c].filter((r) => r.criada)).toHaveLength(1);
    expect(await atividades(leadId)).toHaveLength(1);

    // Outro período da mesma conversa é outro resumo.
    await apiPublicaDoCrm.registrarResumoDaConversa(ator, leadId, { ...dados, periodo: '2026-12' });
    await apiPublicaDoCrm.registrarResumoDaConversa(ator, leadId, { ...dados, periodo: '2026-12' });

    expect(await atividades(leadId)).toHaveLength(DOIS_PERIODOS);
  });

  it('repetir não mexe na última interação', async () => {
    const leadId = await novoLead();
    const dados = entrada();

    await apiPublicaDoCrm.registrarResumoDaConversa(ator, leadId, dados);
    await parar(leadId);
    await apiPublicaDoCrm.registrarResumoDaConversa(ator, leadId, dados);

    expect(await esfriandoDesde(leadId)).not.toBeNull();
  });

  it('pessoa arquivada ou anonimizada: não grava', async () => {
    const arquivada = await novoLead();
    const anonimizada = await novoLead();

    await prisma.$executeRaw`UPDATE modulo_crm.leads SET archived_at = now() WHERE id = ${arquivada}::uuid`;
    await prisma.$executeRaw`UPDATE modulo_crm.leads SET anonimizado_em = now() WHERE id = ${anonimizada}::uuid`;

    expect(await apiPublicaDoCrm.registrarResumoDaConversa(ator, arquivada, entrada())).toEqual({
      registrada: false,
      motivo: 'arquivada',
    });

    expect(await apiPublicaDoCrm.registrarResumoDaConversa(ator, anonimizada, entrada())).toEqual({
      registrada: false,
      motivo: 'anonimizada',
    });

    expect(await atividades(arquivada)).toHaveLength(0);
    expect(await atividades(anonimizada)).toHaveLength(0);
  });
});
