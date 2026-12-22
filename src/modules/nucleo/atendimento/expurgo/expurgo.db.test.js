/* eslint-disable no-magic-numbers -- prazos, tetos e contagens dos casos de teste */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';

import { MODULO_ATENDIMENTO } from '../constants.js';
import { listarExecucoes, registrarExecucao } from './adapters/expurgo.repository.js';
import { definirExpurgo, obterExpurgo, simular } from './services/expurgo.service.js';

/**
 * Configuração do expurgo (S3-F03) contra o Postgres: simulação obrigatória, auditoria, RLS e a carga
 * da migration. GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com
 * `CRM_DB_TESTS=1`.
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const MIGRATION = new URL(
  '../../../../../prisma/migrations/0216_atendimento_expurgo/migration.sql',
  import.meta.url,
);

rodar('Configuração do expurgo no banco (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const A = randomUUID();
  const B = randomUUID();
  const comModulo = randomUUID();
  const comModuloSemPrazo = randomUUID();
  const todos = [A, B, comModulo, comModuloSemPrazo];
  let usuarioId = '';

  beforeAll(async () => {
    for (const id of todos) {
      await prisma.tenant.create({
        data: {
          id,
          nome: 'SMOKE expurgo',
          subdomain: `smoke-exp-${id.slice(0, TAMANHO_SUFIXO)}`,
          retencaoConversaMeses: id === comModulo ? 7 : null,
        },
      });
    }

    for (const tenantId of [comModulo, comModuloSemPrazo]) {
      await prisma.tenantModule.create({ data: { tenantId, moduleKey: MODULO_ATENDIMENTO } });
    }

    const [usuario] = await prisma.$queryRaw`
      INSERT INTO public.usuarios (tenant_id, nome, email, senha_hash, role)
      VALUES (${A}::uuid, 'Dono SMOKE', ${`${randomUUID()}@smoke.test`}, 'x', 'DONO')
      RETURNING id::text
    `;

    usuarioId = usuario.id;
  });

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: { in: todos } } });
    await encerrarCache();
  });

  it('nasce desligado; ligar exige simular os mesmos prazos; encurtar também; tudo auditado', async () => {
    const prazos = { mesesConversa: 12, mesesMidia: 6 };

    expect(await obterExpurgo(A)).toMatchObject({ ligado: false, mesesConversa: 18 });

    await expect(definirExpurgo(A, { ligado: true, ...prazos, usuarioId })).rejects.toMatchObject({
      statusCode: 409,
    });

    await simular(A, prazos);
    expect(await obterExpurgo(A)).toMatchObject({ ligado: false, simulacao: prazos });

    expect(await definirExpurgo(A, { ligado: true, ...prazos, usuarioId })).toMatchObject({
      ligado: true,
      ...prazos,
    });

    await expect(
      definirExpurgo(A, { ligado: true, mesesConversa: 12, mesesMidia: 5, usuarioId }),
    ).rejects.toMatchObject({ statusCode: 409 });

    // A recusa não mudou nada; alongar e desligar passam sem simular.
    expect(await obterExpurgo(A)).toMatchObject({ ligado: true, ...prazos });

    await definirExpurgo(A, { ligado: true, mesesConversa: 24, mesesMidia: 6, usuarioId });
    await definirExpurgo(A, { ligado: false, mesesConversa: 24, mesesMidia: 6, usuarioId });

    const auditoria = await prisma.$queryRaw`
      SELECT detalhes FROM audit_log
      WHERE tenant_id = ${A}::uuid AND acao = 'expurgo_configurado' ORDER BY created_at
    `;

    expect(auditoria.map(({ detalhes }) => detalhes.ligado)).toEqual([true, true, false]);
  });

  it('RLS: um tenant não vê nem grava a configuração e as rodadas do outro', async () => {
    await registrarExecucao(A, {
      mesesConversa: 12,
      mesesMidia: 6,
      conversas: 1,
      mensagens: 2,
      midias: 3,
      contatos: 1,
      erroCodigo: null,
      iniciadaEm: new Date(),
    });

    expect(await listarExecucoes(A)).toHaveLength(1);
    expect(await listarExecucoes(B)).toEqual([]);

    const vistas = await getTenantClient(
      B,
      (tx) => tx.$queryRaw`
        SELECT (SELECT count(*) FROM modulo_atendimento.config_expurgo)::int AS configs,
          (SELECT count(*) FROM modulo_atendimento.expurgo_execucoes)::int AS rodadas
      `,
    );

    expect(vistas).toEqual([{ configs: 0, rodadas: 0 }]);

    await expect(
      getTenantClient(
        B,
        (tx) => tx.$executeRaw`
          INSERT INTO modulo_atendimento.config_expurgo (tenant_id) VALUES (${A}::uuid)
        `,
      ),
    ).rejects.toThrow();

    // O histórico é só de inclusão.
    await expect(
      getTenantClient(A, (tx) => tx.$executeRaw`DELETE FROM modulo_atendimento.expurgo_execucoes`),
    ).rejects.toThrow();
  });

  it('a carga da migration liga só quem já tem o módulo, com o prazo que valia', async () => {
    const sql = readFileSync(MIGRATION, 'utf8');
    const carga = sql.slice(sql.indexOf('INSERT INTO modulo_atendimento.config_expurgo'));

    // Só os tenants deste teste: a carga inteira mexeria no resto do banco.
    await prisma.$executeRawUnsafe(
      carga.replace(
        /\) prazo;\s*$/u,
        `) prazo WHERE prazo.tenant_id IN ('${todos.slice(1).join("','")}')`,
      ),
    );

    expect(await obterExpurgo(comModulo)).toMatchObject({
      ligado: true,
      mesesConversa: 7,
      mesesMidia: 7,
    });

    expect(await obterExpurgo(comModuloSemPrazo)).toMatchObject({
      ligado: true,
      mesesConversa: 18,
    });

    expect((await obterExpurgo(B)).ligado).toBe(false);
  });
});
