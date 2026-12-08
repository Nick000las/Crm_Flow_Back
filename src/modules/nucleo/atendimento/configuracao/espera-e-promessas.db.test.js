/**
 * @file Testes de banco da espera para agrupar e das promessas proibidas (0103, S1-C02 e S1-C07):
 * padrão, CHECKs, substituição da lista e isolamento por tenant (RLS). Só com CRM_DB_TESTS=1.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';

import { gravarEsperaParaAgrupar, lerEsperaParaAgrupar } from './adapters/espera.repository.js';
import {
  lerPromessasProibidas,
  substituirPromessasProibidas,
} from './adapters/promessas.repository.js';

/**
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim). Exige 0092, 0102 e 0103
 * aplicadas. Escrito para a integração: não é rodado nesta entrega.
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const PADRAO = 8;
const QUINZE = 15;
const ABAIXO = 1;
const ACIMA = 31;
const ITENS_DEMAIS = 31;

rodar(
  'Espera e promessas proibidas no banco (0103, CRM_DB_TESTS=1)',
  { timeout: TIMEOUT_MS },
  () => {
    const prisma = getAdminClient();
    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const donoA = randomUUID();

    /** @param {string} id */
    const criarTenant = (id) =>
      prisma.tenant.create({
        data: { id, nome: 'SMOKE 0103', subdomain: `smoke-0103-${id.slice(0, TAMANHO_SUFIXO)}` },
      });

    beforeAll(async () => {
      await criarTenant(tenantA);
      await criarTenant(tenantB);

      await prisma.usuario.create({
        data: {
          id: donoA,
          tenantId: tenantA,
          nome: 'Dono',
          email: `${donoA}@smoke.test`,
          senhaHash: 'test',
          role: 'DONO',
        },
      });
    });

    afterAll(async () => {
      await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
    });

    it('espera: sem linha, null; gravar cria a linha com 8 s de padrão trocado e sem ligar o bot', async () => {
      expect(await lerEsperaParaAgrupar(tenantA)).toBeNull();

      await gravarEsperaParaAgrupar(tenantA, { segundos: QUINZE, usuarioId: donoA });

      expect(await lerEsperaParaAgrupar(tenantA)).toBe(QUINZE);

      const [linha] = await getTenantClient(
        tenantA,
        (tx) =>
          tx.$queryRaw`SELECT ligado FROM modulo_atendimento.config_bot WHERE tenant_id = ${tenantA}::uuid`,
      );

      expect(linha.ligado).toBe(false);
    });

    it('espera: linha criada por outra tela (instruções) fica com o padrão de 8 s', async () => {
      await getTenantClient(
        tenantB,
        (tx) =>
          tx.$executeRaw`INSERT INTO modulo_atendimento.config_bot (tenant_id, instrucoes) VALUES (${tenantB}::uuid, 'x')`,
      );

      expect(await lerEsperaParaAgrupar(tenantB)).toBe(PADRAO);
    });

    it.each([ABAIXO, ACIMA])('espera: CHECK recusa %i s', async (segundos) => {
      await expect(
        gravarEsperaParaAgrupar(tenantA, { segundos, usuarioId: donoA }),
      ).rejects.toThrow();
    });

    it('promessas: substitui a lista inteira, na ordem, e o tenant B não vê', async () => {
      await substituirPromessasProibidas(tenantA, {
        promessas: ['frete grátis', 'brinde'],
        usuarioId: donoA,
      });

      await substituirPromessasProibidas(tenantA, {
        promessas: ['parcelamento', 'brinde'],
        usuarioId: donoA,
      });

      expect(await lerPromessasProibidas(tenantA)).toEqual(['parcelamento', 'brinde']);
      expect(await lerPromessasProibidas(tenantB)).toEqual([]);
    });

    it('promessas: lista vazia apaga; CHECKs de tamanho e de quantidade', async () => {
      await substituirPromessasProibidas(tenantA, { promessas: [], usuarioId: donoA });
      expect(await lerPromessasProibidas(tenantA)).toEqual([]);

      await expect(
        substituirPromessasProibidas(tenantA, { promessas: ['ab'], usuarioId: donoA }),
      ).rejects.toThrow();

      await expect(
        substituirPromessasProibidas(tenantA, {
          promessas: Array.from({ length: ITENS_DEMAIS }, (_, i) => `termo ${i}`),
          usuarioId: donoA,
        }),
      ).rejects.toThrow();

      // A transação inteira volta: nada da lista recusada fica.
      expect(await lerPromessasProibidas(tenantA)).toEqual([]);
    });

    it('promessas: RLS impede gravar linha de outro tenant', async () => {
      await expect(
        getTenantClient(
          tenantB,
          (tx) =>
            tx.$executeRaw`
            INSERT INTO modulo_atendimento.promessas_proibidas (tenant_id, ordem, texto)
            VALUES (${tenantA}::uuid, 0, 'intrusa')
          `,
        ),
      ).rejects.toThrow();
    });
  },
);
