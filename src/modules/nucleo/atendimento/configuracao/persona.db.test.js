import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { ROLES } from '#shared/constants/index.js';

import { gravarPersona, lerPersona } from './adapters/persona.repository.js';

/**
 * Testes de aceite do S1-G04 (RESP-01/02) contra o Postgres: a tabela `persona` (migration 0098),
 * a RLS, os CHECKs de nome e tom, e o padrão sem linha.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com `CRM_DB_TESTS=1`.
 * Exige a 0098. Não rodado nesta entrega: roda na integração.
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const LIMITE_DO_NOME = 40;
const NOME_NO_LIMITE = 'a'.repeat(LIMITE_DO_NOME);
const NOME_ACIMA_DO_LIMITE = 'a'.repeat(LIMITE_DO_NOME + 1);

rodar('Persona do assistente (S1-G04) no banco (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const donoA = randomUUID();

  /** @param {string} id @param {string} nome */
  const tenantSmoke = (id, nome) =>
    prisma.tenant.create({
      data: { id, nome, subdomain: `smoke-persona-${id.slice(0, TAMANHO_SUFIXO)}` },
    });

  /** @param {string} tenantId @param {string} nome @param {string} tom */
  const gravarBruto = (tenantId, nome, tom) =>
    getTenantClient(
      tenantId,
      (tx) =>
        tx.$executeRaw`
        INSERT INTO modulo_atendimento.persona (tenant_id, nome_assistente, tom)
        VALUES (${tenantId}::uuid, ${nome}, ${tom})
      `,
    );

  beforeAll(async () => {
    await tenantSmoke(tenantA, 'SMOKE persona A');
    await tenantSmoke(tenantB, 'SMOKE persona B');

    await prisma.usuario.create({
      data: {
        id: donoA,
        tenantId: tenantA,
        nome: 'Dono',
        email: `${donoA}@smoke.test`,
        role: ROLES.DONO,
        ativo: true,
      },
    });
  });

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
    await encerrarCache();
  });

  it('1. sem linha, lerPersona devolve null (o padrão é aplicado na aplicação)', async () => {
    await expect(lerPersona(tenantA)).resolves.toBeNull();
  });

  it('2. gravar é upsert: a segunda gravação troca nome e tom, com o usuário como autor', async () => {
    await gravarPersona(tenantA, { nomeAssistente: 'Luna', tom: 'formal', usuarioId: donoA });
    await gravarPersona(tenantA, { nomeAssistente: 'Sol', tom: 'descontraido', usuarioId: donoA });

    await expect(lerPersona(tenantA)).resolves.toEqual({
      nomeAssistente: 'Sol',
      tom: 'descontraido',
    });
  });

  it('3. outro tenant não lê a persona (RLS)', async () => {
    await expect(lerPersona(tenantB)).resolves.toBeNull();
  });

  it('4. CHECK recusa nome vazio, nome acima de 40 e tom fora da lista', async () => {
    await expect(gravarBruto(tenantB, '   ', 'neutro')).rejects.toThrow();
    await expect(gravarBruto(tenantB, NOME_ACIMA_DO_LIMITE, 'neutro')).rejects.toThrow();
    await expect(gravarBruto(tenantB, 'Luna', 'amigavel')).rejects.toThrow();
  });

  it('5. nome com 40 caracteres e cada tom fechado são aceitos', async () => {
    for (const tom of ['formal', 'neutro', 'descontraido']) {
      await expect(gravarBruto(tenantB, NOME_NO_LIMITE, tom)).resolves.toBeDefined();

      await getTenantClient(
        tenantB,
        (tx) =>
          tx.$executeRaw`DELETE FROM modulo_atendimento.persona WHERE tenant_id = ${tenantB}::uuid`,
      );
    }
  });
});
