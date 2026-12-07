/* eslint-disable no-magic-numbers -- datas e horas de fixture */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { buildApp } from '#api/app.js';
import { MODULES } from '#api/modules.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { registrarModulos } from '#core/registry/modules.js';
import { invalidarFeatures } from '#core/tenant/feature-flags.js';
import { invalidarAcessoModulo } from '#core/tenant/module-access.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import { haHumanoDisponivel, obterContextoDoNegocio } from './conhecimento/contexto.publico.js';
import { ATENDIMENTO_FEATURES, MODULO_ATENDIMENTO } from './constants.js';

/**
 * Testes de aceite do S1-G05 contra o Postgres: RLS das tabelas `horario_atendimento` e
 * `feriados` (0099), CHECKs, rotas de gravação e leitura pelo contexto (C11).
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com
 * `CRM_DB_TESTS=1`. Exige a migration 0099.
 */

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const NENHUMA = 0;
const UMA = 1;
const URL = '/atendimento/configuracao/horario';

rodar('Horário e feriados (S1-G05) no banco (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenants = { a: randomUUID(), b: randomUUID() };
  const donoA = randomUUID();
  const operadorA = randomUUID();
  const todosOsTenants = Object.values(tenants);
  let app;
  let tokenDono;
  let tokenOperador;

  /** @param {string} tenantId @param {string} sql @param {...unknown} params */
  const consultar = (tenantId, sql, ...params) =>
    getTenantClient(tenantId, (tx) => tx.$queryRawUnsafe(sql, ...params));

  /** @param {string} tenantId */
  const contar = async (tenantId, tabela) =>
    Number(
      (
        await consultar(tenantId, `SELECT count(*)::int AS total FROM modulo_atendimento.${tabela}`)
      )[0].total,
    );

  beforeAll(async () => {
    registrarModulos(MODULES);

    for (const [chave, tenantId] of Object.entries(tenants)) {
      await prisma.tenant.create({
        data: {
          id: tenantId,
          nome: `SMOKE horario ${chave}`,
          subdomain: `smoke-hr-${tenantId.slice(0, TAMANHO_SUFIXO)}`,
          fusoHorario: chave === 'a' ? 'America/Manaus' : 'America/Sao_Paulo',
        },
      });

      await prisma.tenantModule.create({ data: { tenantId, moduleKey: MODULO_ATENDIMENTO } });
      await invalidarAcessoModulo(tenantId);

      await prisma.tenantModuleFeature.create({
        data: { tenantId, moduleKey: MODULO_ATENDIMENTO, featureKey: ATENDIMENTO_FEATURES.IA },
      });

      await invalidarFeatures(tenantId);
    }

    for (const [id, role] of [
      [donoA, ROLES.DONO],
      [operadorA, ROLES.OPERADOR],
    ]) {
      await prisma.usuario.create({
        data: { id, tenantId: tenants.a, nome: role, email: `${id}@smoke.test`, role },
      });
    }

    app = await buildApp({
      config: loadEnv({
        NODE_ENV: 'test',
        JWT_SECRET: 'access-secret-with-at-least-32-characters',
        JWT_REFRESH_SECRET: 'refresh-secret-with-at-least-32-characters',
      }),
      logger: false,
    });

    tokenDono = signAccessToken(app, { tenantId: tenants.a, userId: donoA, role: 'DONO' });

    tokenOperador = signAccessToken(app, {
      tenantId: tenants.a,
      userId: operadorA,
      role: 'OPERADOR',
    });
  });

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: { in: todosOsTenants } } });

    const restantes = await prisma.tenant.count({ where: { id: { in: todosOsTenants } } });

    await app?.close();
    await encerrarCache();
    expect(restantes).toBe(NENHUMA);
  });

  beforeEach(async () => {
    for (const tenantId of todosOsTenants) {
      await prisma.$executeRaw`DELETE FROM modulo_atendimento.horario_atendimento WHERE tenant_id = ${tenantId}::uuid`;
      await prisma.$executeRaw`DELETE FROM modulo_atendimento.feriados WHERE tenant_id = ${tenantId}::uuid`;
    }
  });

  /** @param {string} token @param {string} url @param {unknown} payload */
  const gravar = (token, url, payload) =>
    app.inject({
      method: 'PUT',
      url,
      headers: { authorization: `Bearer ${token}` },
      payload,
    });

  const SEMANA = [
    {
      dia: 1,
      intervalos: [
        { inicio: '08:00', fim: '12:00' },
        { inicio: '14:00', fim: '18:00' },
      ],
    },
    { dia: 5, intervalos: [{ inicio: '22:00', fim: '02:00' }] },
  ];

  describe('RLS e constraints', () => {
    it('tenant B não enxerga o horário nem os feriados do tenant A', async () => {
      await prisma.$executeRaw`
        INSERT INTO modulo_atendimento.horario_atendimento (tenant_id, dia, inicio, fim)
        VALUES (${tenants.a}::uuid, 1, '08:00', '12:00')`;

      await prisma.$executeRaw`
        INSERT INTO modulo_atendimento.feriados (tenant_id, data, nome)
        VALUES (${tenants.a}::uuid, '2026-12-25', 'Natal')`;

      expect(await contar(tenants.a, 'horario_atendimento')).toBe(UMA);
      expect(await contar(tenants.b, 'horario_atendimento')).toBe(NENHUMA);
      expect(await contar(tenants.b, 'feriados')).toBe(NENHUMA);
    });

    it('tenant B não grava linha com o tenant_id do A (WITH CHECK)', async () => {
      await expect(
        consultar(
          tenants.b,
          `INSERT INTO modulo_atendimento.feriados (tenant_id, data, nome) VALUES ($1::uuid, '2026-12-25', 'X')`,
          tenants.a,
        ),
      ).rejects.toThrow();
    });

    it.each([
      [
        'dia 7',
        `INSERT INTO modulo_atendimento.horario_atendimento (tenant_id, dia, inicio, fim) VALUES ($1::uuid, 7, '08:00', '12:00')`,
      ],
      [
        'fim igual ao início',
        `INSERT INTO modulo_atendimento.horario_atendimento (tenant_id, dia, inicio, fim) VALUES ($1::uuid, 1, '08:00', '08:00')`,
      ],
      [
        'nome em branco',
        `INSERT INTO modulo_atendimento.feriados (tenant_id, data, nome) VALUES ($1::uuid, '2026-12-25', '  ')`,
      ],
    ])('CHECK recusa %s', async (_nome, sql) => {
      await expect(consultar(tenants.a, sql, tenants.a)).rejects.toThrow();
    });

    it('recusa mesma data de feriado e mesmo início no mesmo dia', async () => {
      await consultar(
        tenants.a,
        `INSERT INTO modulo_atendimento.feriados (tenant_id, data, nome) VALUES ($1::uuid, '2026-12-25', 'Natal')`,
        tenants.a,
      );

      await expect(
        consultar(
          tenants.a,
          `INSERT INTO modulo_atendimento.feriados (tenant_id, data, nome) VALUES ($1::uuid, '2026-12-25', 'Outro')`,
          tenants.a,
        ),
      ).rejects.toThrow();
    });
  });

  describe('rotas e contexto', () => {
    it('operador recebe 403', async () => {
      const res = await app.inject({
        method: 'GET',
        url: URL,
        headers: { authorization: `Bearer ${tokenOperador}` },
      });

      expect(res.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    });

    it('sem horário: GET vazio com o fuso da empresa, contexto null e humano sempre disponível', async () => {
      const res = await app.inject({
        method: 'GET',
        url: URL,
        headers: { authorization: `Bearer ${tokenDono}` },
      });

      expect(res.statusCode).toBe(HTTP_STATUS.OK);
      expect(res.json().data).toMatchObject({ fuso: 'America/Manaus', semana: [], feriados: [] });
      expect((await obterContextoDoNegocio(tenants.a)).horario).toBeNull();

      await expect(haHumanoDisponivel({ tenantId: tenants.a })).resolves.toEqual({
        disponivel: true,
        proximaAbertura: null,
      });
    });

    it('gravar horário e feriados vale na próxima leitura (cache invalidado) e usa o fuso de Manaus', async () => {
      await obterContextoDoNegocio(tenants.a); // aquece o cache com horario null

      expect((await gravar(tokenDono, URL, { semana: SEMANA })).statusCode).toBe(HTTP_STATUS.OK);

      expect(
        (
          await gravar(tokenDono, `${URL}/feriados`, {
            feriados: [{ data: '2020-09-07', nome: 'Independência', repetir: true }],
          })
        ).statusCode,
      ).toBe(HTTP_STATUS.OK);

      const { horario } = await obterContextoDoNegocio(tenants.a);

      expect(horario.fuso).toBe('America/Manaus');
      expect(horario.semana).toHaveLength(2);
      expect(horario.feriados.every(({ data }) => data.endsWith('-09-07'))).toBe(true);

      // segunda 2026-12-07 08:00 em Manaus (-4) = 12:00Z
      expect(
        (await haHumanoDisponivel({ tenantId: tenants.a, agora: new Date('2026-12-07T11:59:00Z') }))
          .disponivel,
      ).toBe(false);

      expect(
        (await haHumanoDisponivel({ tenantId: tenants.a, agora: new Date('2026-12-07T12:00:00Z') }))
          .disponivel,
      ).toBe(true);
    });

    it('semana inválida: 400 e nada gravado', async () => {
      const res = await gravar(tokenDono, URL, {
        semana: [
          {
            dia: 1,
            intervalos: [
              { inicio: '08:00', fim: '12:00' },
              { inicio: '11:00', fim: '13:00' },
            ],
          },
        ],
      });

      expect(res.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
      expect(await contar(tenants.a, 'horario_atendimento')).toBe(NENHUMA);
    });

    it('trocar a semana substitui o que havia; o tenant B continua intocado', async () => {
      await gravar(tokenDono, URL, { semana: SEMANA });
      await gravar(tokenDono, URL, { semana: [SEMANA[0]] });

      expect(await contar(tenants.a, 'horario_atendimento')).toBe(2);
      expect(await contar(tenants.b, 'horario_atendimento')).toBe(NENHUMA);
    });
  });
});
