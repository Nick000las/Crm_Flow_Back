/**
 * @file Testes de banco de `campos_coletados` (0100): RLS por tenant e uma linha por campo. Só com CRM_DB_TESTS=1.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';

/**
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim). Exige a 0100 aplicada.
 * Escrito para a integração: não é rodado nesta entrega.
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;

rodar('Campos que o bot coleta no banco (0100, CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();

  /** @param {string} id @param {string} nome */
  const criarTenant = (id, nome) =>
    prisma.tenant.create({
      data: { id, nome, subdomain: `smoke-campos-${id.slice(0, TAMANHO_SUFIXO)}` },
    });

  /** @param {string} tenantId @param {string} chave */
  const gravar = (tenantId, chave) =>
    getTenantClient(
      tenantId,
      (tx) =>
        tx.$executeRaw`
          INSERT INTO modulo_atendimento.campos_coletados (tenant_id, chave, obrigatorio)
          VALUES (${tenantId}::uuid, ${chave}, TRUE)
        `,
    );

  /** @param {string} tenantId */
  const ler = (tenantId) =>
    getTenantClient(
      tenantId,
      (tx) => tx.$queryRaw`SELECT chave FROM modulo_atendimento.campos_coletados`,
    );

  beforeAll(async () => {
    await criarTenant(tenantA, 'SMOKE campos A');
    await criarTenant(tenantB, 'SMOKE campos B');
    await gravar(tenantA, 'empresa');
  });

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
  });

  it('tenant B não lê os campos do tenant A', async () => {
    expect(await ler(tenantA)).toEqual([{ chave: 'empresa' }]);
    expect(await ler(tenantB)).toEqual([]);
  });

  it('tenant B não grava linha em nome do tenant A (RLS)', async () => {
    await expect(
      getTenantClient(
        tenantB,
        (tx) =>
          tx.$executeRaw`
            INSERT INTO modulo_atendimento.campos_coletados (tenant_id, chave)
            VALUES (${tenantA}::uuid, 'nome')
          `,
      ),
    ).rejects.toThrow();
  });

  it('uma linha por campo e chave nunca vazia', async () => {
    await expect(gravar(tenantA, 'empresa')).rejects.toThrow();
    await expect(gravar(tenantA, '')).rejects.toThrow();
  });
});
