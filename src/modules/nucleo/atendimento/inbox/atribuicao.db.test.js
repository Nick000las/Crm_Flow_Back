/**
 * @file Aceite de atribuir e transferir (S1-E03) contra o Postgres: a corrida (duas pessoas pegam
 * a mesma conversa e só uma ganha), o histórico, o destino inválido e a RLS entre tenants.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com
 * `CRM_DB_TESTS=1`. Exige as migrations 0070 a 0074 e a 0095.
 */
import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import {
  atribuirConversa,
  historicoDaConversa,
  transferirConversa,
} from './services/atribuicao.service.js';

vi.mock('#modules/nucleo/atendimento/services/avisar-conversa.service.js', () => ({
  avisarSemFalhar: vi.fn(),
}));

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const SUFIXO = 8;
const LIMITE_ALEATORIO = 1_000_000_000;
const CONCORRENTES = 5;

rodar('Atribuir e transferir (S1-E03) no banco (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const dono = randomUUID();
  const operadores = Array.from({ length: CONCORRENTES }, () => randomUUID());
  const inativo = randomUUID();
  const master = randomUUID();
  const donoB = randomUUID();

  const quem = (userId, role, tenantId = tenantA) => ({ tenantId, userId, role });

  async function novaConversa(tenantId, canalId, donoId = null) {
    const [contato] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo, nome_perfil)
      VALUES (${tenantId}::uuid, ${canalId}::uuid, ${`55119${randomInt(LIMITE_ALEATORIO)}`}, 'Contato SMOKE')
      RETURNING id::text
    `;

    const [conversa] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.conversas (tenant_id, canal_id, contato_id, usuario_atribuido_id)
      VALUES (${tenantId}::uuid, ${canalId}::uuid, ${contato.id}::uuid, ${donoId}::uuid)
      RETURNING id::text
    `;

    return conversa.id;
  }

  let canalA = '';

  beforeAll(async () => {
    for (const [id, nome] of [
      [tenantA, 'A'],
      [tenantB, 'B'],
    ]) {
      await prisma.tenant.create({
        data: { id, nome: `SMOKE atrib ${nome}`, subdomain: `smoke-atr-${id.slice(0, SUFIXO)}` },
      });
    }

    const usuarios = [
      [dono, tenantA, 'DONO', true],
      ...operadores.map((id) => [id, tenantA, 'OPERADOR', true]),
      [inativo, tenantA, 'OPERADOR', false],
      [master, tenantA, 'MASTER', true],
      [donoB, tenantB, 'DONO', true],
    ];

    for (const [id, tenantId, role, ativo] of usuarios) {
      await prisma.usuario.create({
        data: {
          id,
          tenantId,
          nome: `U ${id.slice(0, SUFIXO)}`,
          email: `${id}@smoke.test`,
          senhaHash: 'test',
          role,
          ativo,
        },
      });
    }

    const canal = async (tenantId) =>
      (
        await prisma.$queryRaw`
          INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
          VALUES (${tenantId}::uuid, 'whatsapp', 'Canal SMOKE', ${`97${randomInt(LIMITE_ALEATORIO)}`}, 'ativo')
          RETURNING id::text
        `
      )[0].id;

    canalA = await canal(tenantA);
    await canal(tenantB);
  });

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });

    await encerrarCache();
  });

  it('corrida: vários OPERADORes pegam a mesma conversa e só um ganha', async () => {
    const conversaId = await novaConversa(tenantA, canalA);

    const resultados = await Promise.allSettled(
      operadores.map((id) => atribuirConversa(quem(id, 'OPERADOR'), conversaId, {})),
    );

    const ganhou = resultados.filter((r) => r.status === 'fulfilled' && r.value.alterou);
    const perderam = resultados.filter(
      (r) => r.status === 'rejected' && r.reason.statusCode === HTTP_STATUS.CONFLICT,
    );

    expect(ganhou).toHaveLength(1);
    expect(perderam.length).toBeGreaterThanOrEqual(1);

    const [{ n }] = await prisma.$queryRaw`
      SELECT count(*)::int AS n FROM modulo_atendimento.conversa_eventos
      WHERE conversa_id = ${conversaId}::uuid`;

    expect(n).toBe(1);
  });

  it('transferência com nota grava o evento e o histórico mostra os nomes', async () => {
    const conversaId = await novaConversa(tenantA, canalA, operadores[0]);

    await transferirConversa(quem(operadores[0], 'OPERADOR'), conversaId, {
      paraUsuarioId: operadores[1],
      nota: 'Cliente quer proposta',
    });

    const { itens } = await historicoDaConversa(quem(master, 'MASTER'), conversaId);

    expect(itens).toHaveLength(1);

    expect(itens[0]).toMatchObject({
      tipo: 'transferencia',
      nota: 'Cliente quer proposta',
      de: { id: operadores[0] },
      para: { id: operadores[1] },
    });
  });

  it('destino inativo, MASTER e de outro tenant são recusados', async () => {
    const conversaId = await novaConversa(tenantA, canalA, operadores[0]);

    for (const destino of [inativo, master, donoB]) {
      await expect(
        transferirConversa(quem(dono, 'DONO'), conversaId, { paraUsuarioId: destino }),
      ).rejects.toMatchObject({ statusCode: HTTP_STATUS.BAD_REQUEST });
    }
  });

  it('RLS: o tenant B não vê nem atribui a conversa do tenant A', async () => {
    const conversaId = await novaConversa(tenantA, canalA);

    await expect(
      atribuirConversa(quem(donoB, 'DONO', tenantB), conversaId, {}),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });

    const linhas = await prisma.$queryRaw`
      SELECT 1 FROM modulo_atendimento.conversa_eventos WHERE conversa_id = ${conversaId}::uuid`;

    expect(linhas).toHaveLength(0);
  });
});
