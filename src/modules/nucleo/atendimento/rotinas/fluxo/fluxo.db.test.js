import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MODULES } from '#api/modules.js';
import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { registrarModulos } from '#core/registry/modules.js';
import { ROLES } from '#shared/constants/index.js';

import { MODELOS_DE_ROTINA } from '../modelos.js';
import { criarRotina } from '../services/rotinas.service.js';
import { obterCatalogoDoFluxo } from './catalogo-do-fluxo.service.js';
import { converterRotinaEmGrafo } from './conversao.service.js';
import { validarGrafo } from './validador.js';

/**
 * S3-E01 e S3-E02 contra o Postgres (migration 0215): grafo e rascunhos com os CHECKs, um rascunho
 * por rotina, cascata e RLS; o catálogo do tenant com os módulos reais.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com
 * `CRM_DB_TESTS=1`. Exige as migrations até a 0215.
 */

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 180_000;
const TAMANHO_SUFIXO = 8;

rodar('Fluxo da rotina no banco (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const dona = randomUUID();
  const grafo = readFileSync(
    new URL('../../__fixtures__/fluxo-exemplo.json', import.meta.url),
    'utf8',
  );
  let rotinaId;

  const inserirRascunho = (tenantId, valor = grafo) =>
    getTenantClient(
      tenantId,
      (tx) => tx.$executeRaw`
        INSERT INTO
          modulo_atendimento.rotinas_rascunhos (
            tenant_id,
            rotina_id,
            conteudo,
            grafo,
            versao_base,
            atualizado_por
          )
        VALUES
          (
            ${tenantId}::uuid,
            ${rotinaId}::uuid,
            '{}'::jsonb,
            ${valor}::jsonb,
            1,
            ${tenantId === tenantA ? dona : null}::uuid
          )
      `,
    );

  const contarRascunhos = async (tenantId) => {
    const [linha] = await getTenantClient(
      tenantId,
      (tx) => tx.$queryRaw`
        SELECT
          count(*)::int AS total
        FROM
          modulo_atendimento.rotinas_rascunhos
      `,
    );

    return linha.total;
  };

  beforeAll(async () => {
    registrarModulos(MODULES);

    for (const tenantId of [tenantA, tenantB]) {
      await prisma.tenant.create({
        data: {
          id: tenantId,
          nome: 'SMOKE fluxo',
          subdomain: `smoke-flx-${tenantId.slice(0, TAMANHO_SUFIXO)}`,
        },
      });
    }

    await prisma.usuario.create({
      data: {
        id: dona,
        tenantId: tenantA,
        nome: 'Dona',
        email: `${dona}@smoke.test`,
        senhaHash: 't',
        role: ROLES.DONO,
      },
    });

    await prisma.tenantModule.createMany({
      data: ['atendimento', 'crm'].map((moduleKey) => ({ tenantId: tenantA, moduleKey })),
    });

    const [modelo] = MODELOS_DE_ROTINA;
    const { titulo, quandoUsar, passos, quandoTermina, aoTerminar, ferramentas } = modelo;
    const conteudo = { titulo, quandoUsar, passos, quandoTermina, aoTerminar, ferramentas };

    ({ id: rotinaId } = await criarRotina(tenantA, { conteudo, usuarioId: dona }));
  }, TIMEOUT_MS);

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
    await encerrarCache();
    await prisma.$disconnect();
  }, TIMEOUT_MS);

  it('a rotina e a versão guardam o grafo; o CHECK recusa o que não é objeto', async () => {
    const gravar = (valor) =>
      getTenantClient(
        tenantA,
        (tx) => tx.$executeRaw`
          UPDATE modulo_atendimento.rotinas
          SET
            grafo = ${valor}::jsonb
          WHERE
            tenant_id = ${tenantA}::uuid
            AND id = ${rotinaId}::uuid
        `,
      );

    await expect(gravar(grafo)).resolves.toBe(1);
    await expect(gravar('[]')).rejects.toThrow(/chk_atendimento_rotinas_grafo/u);

    await expect(
      getTenantClient(
        tenantA,
        (tx) => tx.$executeRaw`
          INSERT INTO
            modulo_atendimento.rotinas_versoes (
              tenant_id,
              rotina_id,
              versao,
              acao,
              titulo,
              quando_usar,
              passos,
              ao_terminar,
              ferramentas,
              ativa,
              grafo
            )
          SELECT
            tenant_id,
            id,
            versao + 1,
            'publicada',
            titulo,
            quando_usar,
            passos,
            ao_terminar,
            ferramentas,
            ativa,
            grafo
          FROM
            modulo_atendimento.rotinas
          WHERE
            tenant_id = ${tenantA}::uuid
            AND id = ${rotinaId}::uuid
        `,
      ),
    ).resolves.toBe(1);
  });

  it('um rascunho por rotina, isolado por tenant e apagado com a rotina', async () => {
    await inserirRascunho(tenantA);

    await expect(inserirRascunho(tenantA)).rejects.toThrow(/23505|rotinas_rascunhos_rotina/u);
    await expect(inserirRascunho(tenantB)).rejects.toThrow(/23503|rotinas_rascunhos_rotina/u);
    expect(await contarRascunhos(tenantA)).toBe(1);
    expect(await contarRascunhos(tenantB)).toBe(0);
  });

  it('o rascunho dos gatilhos é um por tenant e só aceita lista', async () => {
    const gravar = (etapas) =>
      getTenantClient(
        tenantA,
        (tx) => tx.$executeRaw`
          INSERT INTO
            modulo_atendimento.gatilhos_rascunhos (tenant_id, etapas, atualizado_por)
          VALUES
            (${tenantA}::uuid, ${etapas}::jsonb, ${dona}::uuid)
        `,
      );

    await expect(gravar('{}')).rejects.toThrow(/chk_atendimento_gatilhos_rascunhos_etapas/u);
    await expect(gravar('[]')).resolves.toBe(1);
    await expect(gravar('[]')).rejects.toThrow(/23505/u);
  });

  it('o catálogo real não traz a agenda sem contrato e valida todos os modelos', async () => {
    const catalogo = await obterCatalogoDoFluxo(tenantA);

    expect(catalogo.servicos).toEqual([]);
    expect(catalogo.ferramentas.some((item) => item.tipoDeNo === 'schedule_action')).toBe(false);
    expect(catalogo.ferramentas.map((item) => item.nome)).toContain('etiquetar');

    for (const rotina of MODELOS_DE_ROTINA) {
      const { grafo: convertido } = await converterRotinaEmGrafo(
        { tenantId: tenantA, usuarioId: dona },
        { rotina, modo: 'simples', catalogo },
      );

      expect(validarGrafo(convertido, catalogo)).toMatchObject({ publicavel: true, erros: [] });
    }
  });

  it('com a agenda contratada, lista só os serviços ativos do tenant', async () => {
    await prisma.tenantModule.create({ data: { tenantId: tenantA, moduleKey: 'agenda' } });

    await getTenantClient(
      tenantA,
      (tx) => tx.$executeRaw`
        INSERT INTO
          modulo_agenda.servico (tenant_id, nome, duracao_minutos, ativo)
        VALUES
          (${tenantA}::uuid, 'Consulta', 30, TRUE),
          (${tenantA}::uuid, 'Antigo', 30, FALSE)
      `,
    );

    const agenda = MODULES.find((modulo) => modulo.key === 'agenda').apiPublica;

    await expect(agenda.listarServicosParaRotina(tenantA)).resolves.toEqual([
      { id: expect.any(String), nome: 'Consulta' },
    ]);

    await expect(agenda.listarServicosParaRotina(tenantB)).resolves.toEqual([]);
  });

  it('apagar a rotina leva o rascunho', async () => {
    await getTenantClient(
      tenantA,
      (tx) => tx.$executeRaw`
        DELETE FROM modulo_atendimento.rotinas
        WHERE
          tenant_id = ${tenantA}::uuid
          AND id = ${rotinaId}::uuid
      `,
    );

    expect(await contarRascunhos(tenantA)).toBe(0);
  });
});
