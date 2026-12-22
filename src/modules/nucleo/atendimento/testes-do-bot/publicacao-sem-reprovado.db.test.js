import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { disconnectDatabase, getAdminClient, getTenantClient } from '#core/db/tenantClient.js';

/**
 * S3-H02: a migration 0203 trava no banco "caso reprovado nunca publica". Grava tenants SMOKE e os
 * apaga no fim: só roda com `CRM_DB_TESTS=1`.
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TAMANHO_SUFIXO = 8;
const TIMEOUT_MS = 60_000;
const NENHUM = 0;
const UM = 1;
const DOIS = 2;
const TRES = 3;

rodar('Trava de caso reprovado em bot_publicacoes (0203, CRM_DB_TESTS=1)', () => {
  const prisma = getAdminClient();
  const tenantId = randomUUID();
  const execucaoId = randomUUID();

  const inserir = (cliente, { total, aprovados, reprovados, confirmou }) =>
    cliente.$executeRaw`
      INSERT INTO modulo_atendimento.bot_publicacoes
        (tenant_id, execucao_id, total, aprovados, reprovados, confirmou_reprovados)
      VALUES (${tenantId}::uuid, ${execucaoId}::uuid, ${total}, ${aprovados}, ${reprovados}, ${confirmou})`;

  beforeAll(async () => {
    await prisma.tenant.create({
      data: {
        id: tenantId,
        nome: 'SMOKE reprovado',
        subdomain: `smoke-repr-${tenantId.slice(0, TAMANHO_SUFIXO)}`,
      },
    });

    await prisma.$executeRaw`
      INSERT INTO modulo_atendimento.bot_execucoes_de_teste
        (id, tenant_id, tipo, situacao, total, aprovados, reprovados)
      VALUES (${execucaoId}::uuid, ${tenantId}::uuid, 'publicacao', 'concluida', 3, 2, 1)`;
  }, TIMEOUT_MS);

  afterAll(async () => {
    await prisma.$executeRaw`DELETE FROM tenants WHERE id = ${tenantId}::uuid`;
    await disconnectDatabase();
  }, TIMEOUT_MS);

  it('a constraint existe e é NOT VALID (não revalida as linhas antigas)', async () => {
    const [linha] = await prisma.$queryRaw`
      SELECT convalidated FROM pg_constraint
      WHERE conname = 'chk_atendimento_bot_publicacoes_sem_reprovado'`;

    expect(linha.convalidated).toBe(false);
  });

  it('insert novo com reprovados > 0 falha, mesmo com confirmou_reprovados', async () => {
    for (const confirmou of [true, false]) {
      await expect(
        getTenantClient(tenantId, (tx) =>
          inserir(tx, { total: TRES, aprovados: DOIS, reprovados: UM, confirmou }),
        ),
      ).rejects.toThrow(/sem_reprovado|check constraint|confirmacao/i);
    }

    await expect(
      inserir(prisma, { total: TRES, aprovados: DOIS, reprovados: UM, confirmou: true }),
    ).rejects.toThrow(/chk_atendimento_bot_publicacoes_sem_reprovado/);
  });

  it('insert com reprovados = 0 passa e é legível pelo tenant', async () => {
    await getTenantClient(tenantId, (tx) =>
      inserir(tx, { total: TRES, aprovados: TRES, reprovados: NENHUM, confirmou: false }),
    );

    const linhas = await getTenantClient(
      tenantId,
      (tx) =>
        tx.$queryRaw`SELECT reprovados FROM modulo_atendimento.bot_publicacoes
                   WHERE tenant_id = ${tenantId}::uuid`,
    );

    expect(linhas).toHaveLength(UM);
    expect(linhas[NENHUM].reprovados).toBe(NENHUM);
  });

  it('linha antiga (reprovado confirmado) segue legível; recriar a trava NOT VALID não a rejeita', async () => {
    // DDL transacional: tira a trava, grava a linha "antiga", recoloca como a 0203 fez e desfaz tudo.
    const desfazer = new Error('desfazer');

    await expect(
      prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(
          'ALTER TABLE modulo_atendimento.bot_publicacoes DROP CONSTRAINT chk_atendimento_bot_publicacoes_sem_reprovado',
        );

        await inserir(tx, { total: TRES, aprovados: DOIS, reprovados: UM, confirmou: true });

        await tx.$executeRawUnsafe(
          'ALTER TABLE modulo_atendimento.bot_publicacoes ADD CONSTRAINT chk_atendimento_bot_publicacoes_sem_reprovado CHECK (reprovados = 0) NOT VALID',
        );

        const antigas = await tx.$queryRaw`
          SELECT reprovados, confirmou_reprovados FROM modulo_atendimento.bot_publicacoes
          WHERE tenant_id = ${tenantId}::uuid AND reprovados > 0`;

        expect(antigas).toEqual([{ reprovados: UM, confirmou_reprovados: true }]);

        // Linha nova continua barrada com a trava recolocada.
        await expect(
          inserir(tx, { total: TRES, aprovados: DOIS, reprovados: UM, confirmou: true }),
        ).rejects.toThrow();

        throw desfazer;
      }),
    ).rejects.toBe(desfazer);
  });

  it('RLS e GRANTs seguem: app_tenant só SELECT e INSERT', async () => {
    const linhas = await prisma.$queryRaw`
      SELECT privilege_type FROM information_schema.role_table_grants
      WHERE grantee = 'app_tenant' AND table_schema = 'modulo_atendimento'
        AND table_name = 'bot_publicacoes' ORDER BY privilege_type`;
    const [rls] = await prisma.$queryRaw`
      SELECT relrowsecurity FROM pg_class WHERE oid = 'modulo_atendimento.bot_publicacoes'::regclass`;

    expect(linhas.map((l) => l.privilege_type)).toEqual(['INSERT', 'SELECT']);
    expect(rls.relrowsecurity).toBe(true);
  });
});
