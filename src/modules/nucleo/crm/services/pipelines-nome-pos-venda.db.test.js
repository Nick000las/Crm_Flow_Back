import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient } from '#core/db/tenantClient.js';

import { buscarPipelines } from '../adapters/crm-pipelines.repository.js';
import { PIPELINES, TIPOS_PIPELINE } from '../constants.js';
import { reconciliarTenant } from './reconcile.service.js';

/**
 * Migration 0107 (S2-008): o funil de fábrica "Atendimento" vira "Pós-venda" contra o Postgres.
 * Executa o próprio SQL da migration sobre tenants SMOKE (apagados no fim).
 *
 * GRAVA no banco de `DATABASE_URL`: só roda com `CRM_DB_TESTS=1`, num banco descartável. A
 * migration vale para todos os tenants do banco; por isso o banco de teste não é o real.
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 60_000;
const TAMANHO_SUFIXO = 8;
const SQL_MIGRATION = readFileSync(
  new URL(
    '../../../../../prisma/migrations/0107_pipeline_nome_pos_venda/migration.sql',
    import.meta.url,
  ),
  'utf8',
);
const COMANDOS = SQL_MIGRATION.split('\n')
  .filter((linha) => !linha.startsWith('--'))
  .join('\n')
  .split(';')
  .map((comando) => comando.trim())
  .filter(Boolean);
const ANTIGO = 'Atendimento';
const NOVO = 'Pós-venda';

rodar('migration 0107: nome do funil Pós-venda (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const comAtendimento = randomUUID();
  const renomeado = randomUUID();
  const jaTemPosVenda = randomUUID();
  const novo = randomUUID();
  const todos = [comAtendimento, renomeado, jaTemPosVenda, novo];

  const nomes = async (tenantId) =>
    (await buscarPipelines(tenantId)).map((pipeline) => [pipeline.nome, pipeline.tipo]);

  const renomear = (tenantId, nome) =>
    prisma.$executeRaw`
      UPDATE modulo_crm.crm_pipeline SET name = ${nome}
      WHERE tenant_id = ${tenantId}::uuid AND type = 'service'
    `;

  // O protocolo estendido não aceita vários comandos por chamada: um `$executeRawUnsafe` por comando.
  const aplicarMigration = async () => {
    for (const comando of COMANDOS) {
      await prisma.$executeRawUnsafe(comando);
    }
  };

  beforeAll(async () => {
    for (const id of todos) {
      await prisma.tenant.create({
        data: {
          id,
          nome: 'SMOKE nome pos-venda',
          subdomain: `smoke-posvenda-${id.slice(0, TAMANHO_SUFIXO)}`,
        },
      });

      await reconciliarTenant(id);
    }

    // O reconcile já nasce com o nome novo; recria o estado antigo dos tenants existentes.
    await renomear(comAtendimento, ANTIGO);
    await renomear(renomeado, 'Suporte');
    await renomear(jaTemPosVenda, ANTIGO);

    await prisma.$executeRaw`
      INSERT INTO modulo_crm.crm_pipeline (tenant_id, name, type, position)
      VALUES (${jaTemPosVenda}::uuid, ${NOVO}, 'sales', 9)
    `;
  });

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: { in: todos } } });
    await encerrarCache();
  });

  it('tenant novo provisionado já nasce com Pós-venda', async () => {
    expect(PIPELINES.NOME_ATENDIMENTO).toBe(NOVO);
    expect(await nomes(novo)).toContainEqual([NOVO, TIPOS_PIPELINE.ATENDIMENTO]);
  });

  it('renomeia "Atendimento", poupa "Suporte" e tenant que já tem Pós-venda; 2ª execução não muda nada', async () => {
    const [{ antes }] = await prisma.$queryRaw`
      SELECT updated_at AS antes FROM modulo_crm.crm_pipeline
      WHERE tenant_id = ${comAtendimento}::uuid AND type = 'service'
    `;

    await aplicarMigration();

    expect(await nomes(comAtendimento)).toContainEqual([NOVO, TIPOS_PIPELINE.ATENDIMENTO]);
    expect(await nomes(renomeado)).toContainEqual(['Suporte', TIPOS_PIPELINE.ATENDIMENTO]);
    expect(await nomes(jaTemPosVenda)).toContainEqual([ANTIGO, TIPOS_PIPELINE.ATENDIMENTO]);

    const [{ depois }] = await prisma.$queryRaw`
      SELECT updated_at AS depois FROM modulo_crm.crm_pipeline
      WHERE tenant_id = ${comAtendimento}::uuid AND type = 'service'
    `;

    expect(depois).toEqual(antes);

    const fotos = await Promise.all(todos.map(nomes));

    await aplicarMigration();
    expect(await Promise.all(todos.map(nomes))).toEqual(fotos);
  });
});
