/**
 * @file Aceite do S3-F08 (edição da nota interna) no Postgres: só o autor edita, a concorrência dá
 * 409, as versões ficam para a equipe, só menção nova notifica, nada vira mensagem e excluir a
 * conversa leva a nota e as versões.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com `CRM_DB_TESTS=1`.
 */
import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import {
  criarNotaNaConversa,
  editarNotaDaConversa,
  listarNotasDaConversa,
  listarVersoesDaNota,
} from './services/notas-internas.service.js';

vi.mock('#modules/nucleo/atendimento/services/avisar-conversa.service.js', () => ({
  avisarSemFalhar: vi.fn(),
}));

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 60_000;
const SUFIXO = 8;
const LIMITE = 1_000_000_000;

rodar('Edição de nota interna (S3-F08) no banco', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const [dono, ana, beto, donoB] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const quem = (userId, role = 'OPERADOR', tenantId = tenantA) => ({ tenantId, userId, role });
  let conversaId;

  const avisos = (usuarioId) =>
    prisma.$queryRaw`
      SELECT count(*)::int AS total FROM notificacoes
      WHERE usuario_id = ${usuarioId}::uuid AND tipo = 'mencao_na_nota'
    `.then((linhas) => linhas[0].total);

  const contar = async (tabela) =>
    (
      await getTenantClient(tenantA, (tx) =>
        tx.$queryRawUnsafe(`SELECT count(*)::int AS total FROM modulo_atendimento.${tabela}`),
      )
    )[0].total;

  beforeAll(async () => {
    for (const id of [tenantA, tenantB]) {
      await prisma.tenant.create({
        data: { id, nome: 'SMOKE edicao', subdomain: `smoke-ed-${id.slice(0, SUFIXO)}` },
      });
    }

    for (const [id, tenantId, role] of [
      [dono, tenantA, 'DONO'],
      [ana, tenantA, 'OPERADOR'],
      [beto, tenantA, 'OPERADOR'],
      [donoB, tenantB, 'DONO'],
    ]) {
      await prisma.usuario.create({
        data: {
          id,
          tenantId,
          nome: `U ${id.slice(0, SUFIXO)}`,
          email: `${id}@smoke.test`,
          senhaHash: 'test',
          role,
        },
      });
    }

    const [canal] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
      VALUES (${tenantA}::uuid, 'whatsapp', 'Canal SMOKE', ${`96${randomInt(LIMITE)}`}, 'ativo')
      RETURNING id::text
    `;
    const [contato] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo, nome_perfil)
      VALUES (${tenantA}::uuid, ${canal.id}::uuid, ${`55119${randomInt(LIMITE)}`}, 'Contato SMOKE')
      RETURNING id::text
    `;
    const [conversa] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.conversas (tenant_id, canal_id, contato_id)
      VALUES (${tenantA}::uuid, ${canal.id}::uuid, ${contato.id}::uuid)
      RETURNING id::text
    `;

    conversaId = conversa.id;
  }, TIMEOUT_MS);

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
    await encerrarCache();
  }, TIMEOUT_MS);

  it('edita, guarda a versão, notifica só quem é novo e recusa quem não pode', async () => {
    const nota = await criarNotaNaConversa(quem(ana), conversaId, {
      texto: 'primeira',
      mencoes: [beto],
    });
    const pedido = (extra) => ({
      conversaId,
      notaId: nota.id,
      texto: 'segunda',
      mencoes: [beto, dono],
      editadaEm: null,
      ...extra,
    });

    await expect(editarNotaDaConversa(quem(dono, 'DONO'), pedido())).rejects.toMatchObject({
      statusCode: HTTP_STATUS.FORBIDDEN,
    });

    await expect(
      editarNotaDaConversa(quem(donoB, 'DONO', tenantB), pedido()),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });

    // Duas edições simultâneas a partir da mesma leitura: só uma vale.
    const corrida = await Promise.allSettled([
      editarNotaDaConversa(quem(ana), pedido()),
      editarNotaDaConversa(quem(ana), pedido({ texto: 'outra' })),
    ]);

    expect(corrida.map((item) => item.status).sort()).toEqual(['fulfilled', 'rejected']);

    expect(corrida.find((item) => item.status === 'rejected').reason.statusCode).toBe(
      HTTP_STATUS.CONFLICT,
    );

    const [atual] = (await listarNotasDaConversa(quem(beto), conversaId)).itens;

    expect(atual.editadaEm).not.toBeNull();
    expect([await avisos(beto), await avisos(dono)]).toEqual([1, 1]);

    // O `editadaEm` que o navegador devolve é aceito na edição seguinte.
    await editarNotaDaConversa(
      quem(ana),
      pedido({ texto: 'terceira', editadaEm: atual.editadaEm }),
    );

    const versoes = await listarVersoesDaNota(quem(beto), conversaId, nota.id);

    expect(versoes.itens.map((versao) => versao.texto)).toEqual(['primeira', atual.texto]);
    expect(await contar('mensagens')).toBe(0);

    await expect(
      listarVersoesDaNota(quem(donoB, 'DONO', tenantB), conversaId, nota.id),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });
  });

  it('excluir a conversa leva as notas e as versões (CASCADE)', async () => {
    await prisma.$executeRaw`
      DELETE FROM modulo_atendimento.conversas WHERE id = ${conversaId}::uuid
    `;

    expect(await contar('notas_internas')).toBe(0);
    expect(await contar('notas_internas_versoes')).toBe(0);
  });
});
