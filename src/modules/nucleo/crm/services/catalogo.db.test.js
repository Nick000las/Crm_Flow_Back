import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';

import { criarItem, editarItem, excluirItem, listarItens, obterItem } from './catalogo.service.js';

/**
 * Catálogo (CAT-01, migration 0090) contra o Postgres de verdade: RLS entre tenants, nome único
 * sem diferenciar maiúscula, "a partir de" só com preço e listagem de ativos.
 *
 * GRAVA no banco de `DATABASE_URL` (dois tenants "SMOKE catalogo", apagados no fim) — só roda
 * com `CRM_DB_TESTS=1`, num banco de dev.
 */

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TAMANHO_SUFIXO_SUBDOMINIO = 8;
const TIMEOUT_MS = 60_000;
const PRECO = 15_000;
const CONFLITO = 409;
const NAO_ENCONTRADO = 404;

rodar('catálogo no banco (CRM_DB_TESTS=1)', () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();

  beforeAll(async () => {
    await prisma.tenant.createMany({
      data: [tenantA, tenantB].map((id) => ({
        id,
        nome: 'SMOKE catalogo',
        subdomain: `smoke-cat-${id.slice(0, TAMANHO_SUFIXO_SUBDOMINIO)}`,
      })),
    });
  }, TIMEOUT_MS);

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
  }, TIMEOUT_MS);

  it(
    'cria, lê, edita, desativa e exclui',
    async () => {
      const criado = await criarItem(tenantA, {
        nome: 'Consultoria',
        descricao: 'Hora técnica',
        preco: { centavos: PRECO, aPartirDe: true },
        ativo: true,
      });

      expect(criado.preco).toEqual({ centavos: PRECO, aPartirDe: true });

      const semPreco = await editarItem(tenantA, criado.id, { preco: null, ativo: false });

      expect(semPreco).toMatchObject({ preco: null, ativo: false });
      expect((await obterItem(tenantA, criado.id)).nome).toBe('Consultoria');
      expect((await listarItens(tenantA, { ativo: true })).itens).toHaveLength(0);
      expect((await listarItens(tenantA, { ativo: false })).itens).toHaveLength(1);
      expect(await excluirItem(tenantA, criado.id)).toEqual({ removido: true });
    },
    TIMEOUT_MS,
  );

  it(
    'nome repetido (maiúscula/minúscula) → 409 no service e índice único no banco',
    async () => {
      await criarItem(tenantA, { nome: 'Plano Ouro', descricao: null, preco: null, ativo: true });

      await expect(
        criarItem(tenantA, { nome: 'plano ouro', descricao: null, preco: null, ativo: true }),
      ).rejects.toMatchObject({ statusCode: CONFLITO });

      await expect(
        getTenantClient(
          tenantA,
          (tx) => tx.$executeRaw`
          INSERT INTO modulo_crm.catalogo_item (tenant_id, nome)
          VALUES (${tenantA}::uuid, 'PLANO OURO')
        `,
        ),
      ).rejects.toThrow();
    },
    TIMEOUT_MS,
  );

  it(
    'o mesmo nome em outro tenant é permitido, e um tenant não vê o item do outro',
    async () => {
      const doB = await criarItem(tenantB, {
        nome: 'Plano Ouro',
        descricao: null,
        preco: null,
        ativo: true,
      });

      expect((await listarItens(tenantA, { busca: 'ouro' })).itens.map((i) => i.id)).not.toContain(
        doB.id,
      );

      await expect(obterItem(tenantA, doB.id)).rejects.toMatchObject({
        statusCode: NAO_ENCONTRADO,
      });

      await expect(excluirItem(tenantA, doB.id)).rejects.toMatchObject({
        statusCode: NAO_ENCONTRADO,
      });
    },
    TIMEOUT_MS,
  );

  it(
    'o banco recusa "a partir de" sem preço, preço negativo e linha de outro tenant',
    async () => {
      await expect(
        getTenantClient(
          tenantA,
          (tx) => tx.$executeRaw`
          INSERT INTO modulo_crm.catalogo_item (tenant_id, nome, a_partir_de)
          VALUES (${tenantA}::uuid, 'Sem preço', true)
        `,
        ),
      ).rejects.toThrow();

      await expect(
        getTenantClient(
          tenantA,
          (tx) => tx.$executeRaw`
          INSERT INTO modulo_crm.catalogo_item (tenant_id, nome, preco_centavos)
          VALUES (${tenantA}::uuid, 'Negativo', -1)
        `,
        ),
      ).rejects.toThrow();

      await expect(
        getTenantClient(
          tenantA,
          (tx) => tx.$executeRaw`
          INSERT INTO modulo_crm.catalogo_item (tenant_id, nome)
          VALUES (${tenantB}::uuid, 'Vazamento')
        `,
        ),
      ).rejects.toThrow();
    },
    TIMEOUT_MS,
  );
});
