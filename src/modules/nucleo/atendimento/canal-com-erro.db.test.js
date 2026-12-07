import { Buffer } from 'node:buffer';
import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { ROLES } from '#shared/constants/index.js';

import { marcarCanalComErro } from './canais/canal-com-erro.js';
import { NOTIFICACAO_CANAL_COM_ERRO } from './canais/constants.js';
import { ESTADOS_DO_CANAL, MODULO_ATENDIMENTO } from './constants.js';
import { cifrarTokenDoCanal } from './services/canal-token.service.js';

/**
 * Canal desconectado (S1-A07, OPS-06) contra o Postgres: o `UPDATE`
 * condicional faz duas chamadas (em sequência ou em paralelo) mudarem o
 * estado e avisarem uma vez só, e o aviso do MASTER é gravado no tenant dele,
 * não no da empresa.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda
 * com `CRM_DB_TESTS=1`. Exige a 0070 (canais) e a 0023 (notificações).
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const TAMANHO_DA_CHAVE = 32;
const BYTE_DA_CHAVE = 7;
const CHAVE_DE_TESTE = Buffer.alloc(TAMANHO_DA_CHAVE, BYTE_DA_CHAVE).toString('base64');
const LIMITE_ALEATORIO = 1_000_000_000;
const CHAMADAS_PARALELAS = 6;
const UMA = 1;
const DUAS = 2;
const NENHUMA = 0;
const CODIGO = 'token_invalido';

rodar('Canal com erro (S1-A07) no banco (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantEmpresa = randomUUID();
  const tenantDoMaster = randomUUID();
  const dono = randomUUID();
  const master = randomUUID();
  let canal = '';

  /** @param {string} tenantId @param {string} usuarioId */
  const avisosDe = async (tenantId, usuarioId) =>
    getTenantClient(
      tenantId,
      (tx) => tx.$queryRaw`
        SELECT tenant_id::text AS "tenantId", chave_dedup AS "chaveDedup"
        FROM notificacoes
        WHERE usuario_id = ${usuarioId}::uuid
          AND tipo = ${NOTIFICACAO_CANAL_COM_ERRO.TIPO}
          AND dados ->> 'canalId' = ${canal}
      `,
    );

  const estadoDoCanal = async () =>
    (
      await getTenantClient(
        tenantEmpresa,
        (tx) => tx.$queryRaw`
          SELECT estado FROM modulo_atendimento.canais WHERE id = ${canal}::uuid
        `,
      )
    )[0].estado;

  const marcar = () =>
    marcarCanalComErro({ tenantId: tenantEmpresa, canalId: canal, codigo: CODIGO });

  beforeAll(async () => {
    vi.stubEnv('CANAL_TOKEN_KEY', CHAVE_DE_TESTE);

    for (const [tenantId, nome] of [
      [tenantEmpresa, 'SMOKE canal com erro'],
      [tenantDoMaster, 'SMOKE plataforma do master'],
    ]) {
      await prisma.tenant.create({
        data: { id: tenantId, nome, subdomain: `smoke-cerr-${tenantId.slice(0, TAMANHO_SUFIXO)}` },
      });
    }

    await prisma.tenantModule.create({
      data: { tenantId: tenantEmpresa, moduleKey: MODULO_ATENDIMENTO },
    });

    await prisma.usuario.createMany({
      data: [
        { id: dono, tenantId: tenantEmpresa, role: ROLES.DONO },
        { id: master, tenantId: tenantDoMaster, role: ROLES.MASTER },
      ].map(({ id, tenantId, role }) => ({
        id,
        tenantId,
        nome: 'Usuário',
        email: `${id}@smoke.test`,
        senhaHash: 'test',
        role,
      })),
    });

    canal = (
      await getTenantClient(
        tenantEmpresa,
        (tx) => tx.$queryRaw`
          INSERT INTO modulo_atendimento.canais
            (tenant_id, tipo, nome, phone_number_id, estado, token_cifrado)
          VALUES (${tenantEmpresa}::uuid, 'whatsapp', 'Canal SMOKE',
                  ${`98${Date.now()}${randomInt(LIMITE_ALEATORIO)}`}, ${ESTADOS_DO_CANAL.ATIVO},
                  ${cifrarTokenDoCanal('EAAG-token-de-teste-canal-com-erro')})
          RETURNING id::text
        `,
      )
    )[0].id;
  });

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantEmpresa, tenantDoMaster] } } });

    const restantes = await prisma.tenant.count({
      where: { id: { in: [tenantEmpresa, tenantDoMaster] } },
    });

    vi.unstubAllEnvs();
    await encerrarCache();
    expect(restantes).toBe(NENHUMA);
  });

  it('chamadas em paralelo: o canal vai para erro e o aviso sai uma vez só', async () => {
    const resultados = await Promise.all(Array.from({ length: CHAMADAS_PARALELAS }, marcar));

    expect(resultados.filter((r) => r.mudou)).toHaveLength(UMA);
    expect(await estadoDoCanal()).toBe(ESTADOS_DO_CANAL.ERRO);
    expect(await avisosDe(tenantEmpresa, dono)).toHaveLength(UMA);
    expect(await avisosDe(tenantDoMaster, master)).toHaveLength(UMA);
  });

  it('chamada repetida com o canal já em erro não muda nem avisa de novo', async () => {
    await expect(marcar()).resolves.toEqual({ mudou: false });
    await expect(marcar()).resolves.toEqual({ mudou: false });

    expect(await avisosDe(tenantEmpresa, dono)).toHaveLength(UMA);
    expect(await avisosDe(tenantDoMaster, master)).toHaveLength(UMA);
  });

  it('o aviso do MASTER fica no tenant dele, não no da empresa', async () => {
    const [doMaster] = await avisosDe(tenantDoMaster, master);

    expect(doMaster.tenantId).toBe(tenantDoMaster);
    expect(await avisosDe(tenantEmpresa, master)).toHaveLength(NENHUMA);

    const total = await prisma.$queryRaw`
      SELECT tenant_id::text AS "tenantId" FROM notificacoes
      WHERE usuario_id = ${master}::uuid AND dados ->> 'canalId' = ${canal}
    `;

    expect(total.map((linha) => linha.tenantId)).toEqual([tenantDoMaster]);
  });

  it('reativado o canal, um novo erro abre outro ciclo e avisa de novo (uma vez)', async () => {
    await getTenantClient(
      tenantEmpresa,
      (tx) => tx.$executeRaw`
        UPDATE modulo_atendimento.canais SET estado = ${ESTADOS_DO_CANAL.ATIVO}
        WHERE id = ${canal}::uuid
      `,
    );

    const resultados = await Promise.all([marcar(), marcar()]);

    expect(resultados.filter((r) => r.mudou)).toHaveLength(UMA);
    expect(await avisosDe(tenantEmpresa, dono)).toHaveLength(DUAS);
    expect(await avisosDe(tenantDoMaster, master)).toHaveLength(DUAS);
  });
});
