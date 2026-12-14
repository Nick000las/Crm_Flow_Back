/* eslint-disable no-magic-numbers -- datas de fixture */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '#api/app.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { HTTP_STATUS, ROLES, TENANT_STATUS } from '#shared/constants/index.js';

import { avisarFimDoTrial } from './avisos-da-conta.js';

/**
 * M6.1 da sprint de negócio contra o Postgres (decisões do dono em 12/12):
 * o trial tem fim (`trial_ate`, criação + 14 dias; o MASTER muda a data com
 * motivo e histórico); o e-mail vai a todos os DONOs ativos 3 dias antes e no
 * dia, a partir das 8h do fuso do tenant, uma vez só; a conta suspensa,
 * cancelada (com a janela de 30 dias) ou reativada avisa os DONOs.
 *
 * GRAVA no banco de `DATABASE_URL`: tenants SMOKE e os e-mails deles,
 * apagados no fim. Só roda com `CRM_DB_TESTS=1`. Exige a migration 0114.
 */

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const MS_POR_DIA = 86_400_000;
const DIAS_DE_TRIAL = 14;
const MOTIVO = 'Ajuste pedido pelo comercial';

rodar('M6.1: avisos da conta por e-mail', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantsCriados = [];
  let app;
  let master;

  /** Tenant com 2 DONOs ativos, 1 DONO inativo e 1 OPERADOR. */
  async function novoTenant(dados = {}) {
    const id = randomUUID();

    tenantsCriados.push(id);

    await prisma.tenant.create({
      data: {
        id,
        nome: `SMOKE m6 conta ${id.slice(0, 4)}`,
        subdomain: `smoke-m6c-${id.slice(0, 8)}`,
        fusoHorario: 'America/Sao_Paulo',
        ...dados,
      },
    });

    const usuario = (role, ativo = true) =>
      prisma.usuario.create({
        data: { tenantId: id, nome: role, email: `${role}-${randomUUID()}@smoke-m6.invalid`, role, ativo },
      });
    const [dono1, dono2, inativo, operador] = await Promise.all([
      usuario(ROLES.DONO),
      usuario(ROLES.DONO),
      usuario(ROLES.DONO, false),
      usuario(ROLES.OPERADOR),
    ]);

    return { id, donos: [dono1.email, dono2.email].sort(), outros: [inativo.email, operador.email] };
  }

  const emailsDo = async (tenant, prefixo) =>
    (
      await prisma.$queryRaw`
        SELECT para, assunto, texto, chave FROM public.emails_plataforma
        WHERE chave LIKE ${`${prefixo}:${tenant.id}:%`} ORDER BY para
      `
    ).map((linha) => ({ ...linha }));
  const chamar = (metodo, url, payload) =>
    app.inject({
      method: metodo,
      url,
      payload,
      headers: { authorization: `Bearer ${signAccessToken(app, master)}` },
    });

  beforeAll(async () => {
    app = await buildApp({ config: loadEnv() });

    const plataforma = randomUUID();

    tenantsCriados.push(plataforma);

    await prisma.tenant.create({
      data: { id: plataforma, nome: 'SMOKE m6 plataforma', subdomain: `smoke-m6p-${plataforma.slice(0, 8)}` },
    });

    const usuario = await prisma.usuario.create({
      data: { tenantId: plataforma, nome: 'M', email: `m-${randomUUID()}@smoke.invalid`, role: ROLES.MASTER },
    });

    master = { tenantId: plataforma, userId: usuario.id, role: ROLES.MASTER };
  });

  afterAll(async () => {
    for (const id of tenantsCriados) {
      await prisma.$executeRaw`DELETE FROM public.emails_plataforma WHERE chave LIKE ${`%:${id}:%`}`;
    }

    await prisma.tenant.deleteMany({ where: { id: { in: tenantsCriados } } });
    await app?.close();
    await encerrarCache();
  });

  it('tenant novo nasce com trial de 14 dias; nenhum trial ficou sem data', async () => {
    const antes = Date.now();
    const tenant = await novoTenant();
    const { trialAte } = await prisma.tenant.findUniqueOrThrow({ where: { id: tenant.id } });
    const dias = (trialAte.getTime() - antes) / MS_POR_DIA;

    expect(dias).toBeGreaterThan(DIAS_DE_TRIAL - 0.01);
    expect(dias).toBeLessThan(DIAS_DE_TRIAL + 0.01);

    const [{ n }] = await prisma.$queryRaw`
      SELECT count(*)::int AS n FROM tenants WHERE status = 'trial' AND trial_ate IS NULL
    `;

    expect(n).toBe(0);
  });

  it('avisa os DONOs ativos 3 dias antes e no dia, a partir das 8h locais, uma vez só', async () => {
    // Fim do trial: 13/01/2030, 12h em São Paulo (15h UTC).
    const tenant = await novoTenant({ trialAte: new Date('2030-01-13T15:00:00Z') });
    const ativo = await novoTenant({
      status: TENANT_STATUS.ACTIVE,
      trialAte: new Date('2030-01-13T15:00:00Z'),
    });
    const rodar = (iso) => avisarFimDoTrial(new Date(iso), { tenantIds: [tenant.id, ativo.id] });

    // 10/01, 7h locais: ainda não.
    await rodar('2030-01-10T10:00:00Z');

    expect(await emailsDo(tenant, 'trial')).toEqual([]);

    // 10/01, 9h locais: 3 dias antes. Rodar de novo não duplica.
    await rodar('2030-01-10T12:00:00Z');
    await rodar('2030-01-10T20:00:00Z');

    const antes = await emailsDo(tenant, 'trial');

    expect(antes.map((email) => email.para)).toEqual(tenant.donos);
    expect(antes[0].assunto).toContain('3 dias');

    // 11/01 e 12/01: nada novo.
    await rodar('2030-01-11T12:00:00Z');
    await rodar('2030-01-12T12:00:00Z');

    expect(await emailsDo(tenant, 'trial')).toHaveLength(2);

    // 13/01: o aviso do dia.
    await rodar('2030-01-13T12:00:00Z');

    const todos = await emailsDo(tenant, 'trial');

    expect(todos).toHaveLength(4);
    expect(todos.filter((email) => email.assunto.includes('hoje'))).toHaveLength(2);

    // Tenant que já não está em trial não recebe.
    expect(await emailsDo(ativo, 'trial')).toEqual([]);
  });

  it('o MASTER muda a data do trial, com motivo e histórico; a data nova avisa de novo', async () => {
    const tenant = await novoTenant({ trialAte: new Date('2030-01-13T15:00:00Z') });

    await avisarFimDoTrial(new Date('2030-01-10T12:00:00Z'), { tenantIds: [tenant.id] });

    const semMotivo = await chamar('PUT', `/admin/tenants/${tenant.id}/trial`, {
      trialAte: '2030-01-20',
      motivo: 'curto',
    });

    expect(semMotivo.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);

    const mudou = await chamar('PUT', `/admin/tenants/${tenant.id}/trial`, {
      trialAte: '2030-01-20',
      motivo: MOTIVO,
    });

    expect(mudou.statusCode, mudou.body).toBe(HTTP_STATUS.OK);
    // Fim do dia 20/01 em São Paulo.
    expect(mudou.json().data.trialAte).toBe('2030-01-21T02:59:59.999Z');

    const historico = (await chamar('GET', `/admin/tenants/${tenant.id}/alteracoes`)).json().data;

    const detalhe = (await chamar('GET', `/admin/tenants/${tenant.id}`)).json().data;
    const lista = (await chamar('GET', '/admin/tenants')).json().data;

    expect(detalhe.trialAte).toBe('2030-01-21T02:59:59.999Z');
    expect(lista.find((item) => item.id === tenant.id).trialAte).toBe('2030-01-21T02:59:59.999Z');

    expect(historico[0]).toMatchObject({ campo: 'trial_ate', para: '2030-01-21T02:59:59.999Z', motivo: MOTIVO });

    await avisarFimDoTrial(new Date('2030-01-17T12:00:00Z'), { tenantIds: [tenant.id] });

    expect(await emailsDo(tenant, 'trial')).toHaveLength(4);

    const dono = await prisma.usuario.findFirstOrThrow({
      where: { tenantId: tenant.id, role: ROLES.DONO, ativo: true },
    });
    const proibido = await app.inject({
      method: 'PUT',
      url: `/admin/tenants/${tenant.id}/trial`,
      payload: { trialAte: '2030-02-01', motivo: MOTIVO },
      headers: {
        authorization: `Bearer ${signAccessToken(app, { tenantId: tenant.id, userId: dono.id, role: ROLES.DONO })}`,
      },
    });

    expect(proibido.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
  });

  it('suspensa, cancelada (com a janela) e reativada avisam os DONOs; past_due não', async () => {
    const tenant = await novoTenant({ status: TENANT_STATUS.ACTIVE });
    const trocar = (status) =>
      chamar('PUT', `/admin/tenants/${tenant.id}/status`, { status, motivo: MOTIVO });

    expect((await trocar(TENANT_STATUS.PAST_DUE)).statusCode).toBe(HTTP_STATUS.OK);
    expect(await emailsDo(tenant, 'conta')).toEqual([]);

    await trocar(TENANT_STATUS.SUSPENSO);

    let emails = await emailsDo(tenant, 'conta');

    expect(emails.map((email) => email.para)).toEqual(tenant.donos);
    expect(emails[0].assunto).toContain('suspensa');
    // O motivo é interno do MASTER: não vai para o cliente.
    expect(emails[0].texto).not.toContain(MOTIVO);

    await trocar(TENANT_STATUS.CANCELADO);

    emails = await emailsDo(tenant, 'conta');

    const cancelada = emails.filter((email) => email.assunto.includes('cancelada'));

    expect(cancelada).toHaveLength(2);

    const { canceladoEm } = await prisma.tenant.findUniqueOrThrow({ where: { id: tenant.id } });
    const fimDaJanela = new Intl.DateTimeFormat('pt-BR', {
      timeZone: 'America/Sao_Paulo',
      dateStyle: 'short',
    }).format(new Date(canceladoEm.getTime() + 30 * MS_POR_DIA));

    expect(cancelada[0].texto).toContain(fimDaJanela);

    await trocar(TENANT_STATUS.ACTIVE);

    emails = await emailsDo(tenant, 'conta');

    expect(emails.filter((email) => email.assunto.includes('reativada'))).toHaveLength(2);
    expect(emails).toHaveLength(6);

    for (const email of emails) {
      expect(tenant.outros).not.toContain(email.para);
    }
  });
});
