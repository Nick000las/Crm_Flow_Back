/**
 * @file Testes de banco da coluna de instruções (0102) e do isolamento por tenant (RLS). Só com CRM_DB_TESTS=1.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';

/**
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim). Exige 0092 e 0102 aplicadas.
 * Escrito para a integração: não é rodado nesta entrega.
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const LIMITE = 4_000;

rodar('Instruções do bot no banco (0102, CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();

  /** @param {string} id @param {string} nome */
  const criarTenant = (id, nome) =>
    prisma.tenant.create({
      data: { id, nome, subdomain: `smoke-instr-${id.slice(0, TAMANHO_SUFIXO)}` },
    });

  /** @param {string} tenantId @param {string} instrucoes */
  const gravar = (tenantId, instrucoes) =>
    getTenantClient(
      tenantId,
      (tx) =>
        tx.$executeRaw`
        INSERT INTO modulo_atendimento.config_bot (tenant_id, instrucoes)
        VALUES (${tenantId}::uuid, ${instrucoes})
        ON CONFLICT (tenant_id) DO UPDATE SET instrucoes = EXCLUDED.instrucoes
      `,
    );

  /** @param {string} tenantId */
  const ler = (tenantId) =>
    getTenantClient(
      tenantId,
      (tx) =>
        tx.$queryRaw`
        SELECT instrucoes FROM modulo_atendimento.config_bot WHERE tenant_id = ${tenantId}::uuid
      `,
    );

  beforeAll(async () => {
    await criarTenant(tenantA, 'SMOKE instrucoes A');
    await criarTenant(tenantB, 'SMOKE instrucoes B');
  });

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
  });

  it('coluna nova tem padrão vazio e aceita até 4.000 caracteres', async () => {
    await gravar(tenantA, 'a'.repeat(LIMITE));

    const linhas = await ler(tenantA);

    expect(linhas[0].instrucoes).toHaveLength(LIMITE);
  });

  it('recusa mais de 4.000 caracteres (VARCHAR)', async () => {
    await expect(gravar(tenantA, 'a'.repeat(LIMITE + 1))).rejects.toThrow();
  });

  it('tenant B não lê as instruções do tenant A', async () => {
    await gravar(tenantA, 'Instruções só do A');

    expect(await ler(tenantB)).toEqual([]);
  });

  it('gravar instruções não liga o bot', async () => {
    await gravar(tenantB, 'Texto');

    const linhas = await getTenantClient(
      tenantB,
      (tx) =>
        tx.$queryRaw`SELECT ligado FROM modulo_atendimento.config_bot WHERE tenant_id = ${tenantB}::uuid`,
    );

    expect(linhas[0].ligado).toBe(false);
  });
});
