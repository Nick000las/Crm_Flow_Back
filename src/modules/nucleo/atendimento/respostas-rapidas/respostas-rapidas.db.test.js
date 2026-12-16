/**
 * @file Aceite das respostas rápidas (S2-G03) contra o Postgres: atalho único por tenant (o mesmo
 * atalho vale em outro tenant), teto do catálogo, editar e apagar e a RLS entre tenants.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com
 * `CRM_DB_TESTS=1`. Exige a migration 0196.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { criarResposta } from './adapters/respostas-rapidas.repository.js';
import {
  apagarRespostaRapida,
  criarRespostaRapida,
  editarRespostaRapida,
  listarRespostasRapidas,
} from './services/respostas-rapidas.service.js';

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const SUFIXO = 8;
const CONCORRENTES = 6;

rodar('Respostas rápidas (S2-G03) no banco (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const donoA = randomUUID();
  const donoB = randomUUID();

  const quem = (userId, tenantId) => ({ tenantId, userId, role: 'DONO' });
  const dados = (atalho) => ({ atalho, titulo: `Título ${atalho}`, texto: `Texto de ${atalho}` });

  beforeAll(async () => {
    for (const [id, nome, dono] of [
      [tenantA, 'A', donoA],
      [tenantB, 'B', donoB],
    ]) {
      await prisma.tenant.create({
        data: { id, nome: `SMOKE rr ${nome}`, subdomain: `smoke-rr-${id.slice(0, SUFIXO)}` },
      });

      await prisma.usuario.create({
        data: {
          id: dono,
          tenantId: id,
          nome: `Dono ${nome}`,
          email: `${dono}@smoke.test`,
          senhaHash: 'test',
          role: 'DONO',
          ativo: true,
        },
      });
    }
  });

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });

    await encerrarCache();
  });

  it('cria, lista por atalho e guarda quem criou', async () => {
    await criarRespostaRapida(quem(donoA, tenantA), dados('preco'));
    await criarRespostaRapida(quem(donoA, tenantA), dados('ola'));

    const { itens } = await listarRespostasRapidas(quem(donoA, tenantA), {
      incluirDesativadas: false,
    });

    expect(itens.map((r) => r.atalho)).toEqual(['ola', 'preco']);

    const [{ criada }] = await prisma.$queryRaw`
      SELECT criada_por::text AS criada FROM modulo_atendimento.respostas_rapidas
      WHERE tenant_id = ${tenantA}::uuid AND atalho = 'ola'`;

    expect(criada).toBe(donoA);
  });

  it('atalho repetido no tenant é 409, mesmo com dois pedidos ao mesmo tempo', async () => {
    await expect(criarRespostaRapida(quem(donoA, tenantA), dados('ola'))).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
    });

    const resultados = await Promise.allSettled(
      Array.from({ length: CONCORRENTES }, () =>
        criarRespostaRapida(quem(donoA, tenantA), dados('corrida')),
      ),
    );

    expect(resultados.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  });

  it('o mesmo atalho vale em outro tenant', async () => {
    await expect(criarRespostaRapida(quem(donoB, tenantB), dados('ola'))).resolves.toMatchObject({
      atalho: 'ola',
    });
  });

  it('o teto do catálogo recusa a resposta a mais', async () => {
    const recusa = await criarResposta(tenantB, { ...dados('extra'), autorId: donoB, limite: 1 });

    expect(recusa).toEqual({ recusa: 'limite' });
  });

  it('edita (atalho, texto, desativar) e a lista só traz as ativas', async () => {
    const { id } = await criarRespostaRapida(quem(donoA, tenantA), dados('temp'));

    const editada = await editarRespostaRapida(quem(donoA, tenantA), id, {
      atalho: 'temporario',
      texto: 'Novo texto',
      ativa: false,
    });

    expect(editada).toMatchObject({ atalho: 'temporario', texto: 'Novo texto', ativa: false });

    const ativas = await listarRespostasRapidas(quem(donoA, tenantA), {
      incluirDesativadas: false,
    });
    const todas = await listarRespostasRapidas(quem(donoA, tenantA), { incluirDesativadas: true });

    expect(ativas.itens.some((r) => r.id === id)).toBe(false);
    expect(todas.itens.some((r) => r.id === id)).toBe(true);

    await expect(
      editarRespostaRapida(quem(donoA, tenantA), id, { atalho: 'ola' }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.CONFLICT });
  });

  it('RLS: o tenant B não vê, edita nem apaga a resposta do tenant A', async () => {
    const { id } = await criarRespostaRapida(quem(donoA, tenantA), dados('so-do-a'));

    const doB = await listarRespostasRapidas(quem(donoB, tenantB), { incluirDesativadas: true });

    expect(doB.itens.some((r) => r.id === id)).toBe(false);

    await expect(
      editarRespostaRapida(quem(donoB, tenantB), id, { texto: 'Invasão' }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });

    await expect(apagarRespostaRapida(quem(donoB, tenantB), id)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });

    const [{ texto }] = await prisma.$queryRaw`
      SELECT texto FROM modulo_atendimento.respostas_rapidas WHERE id = ${id}::uuid`;

    expect(texto).toBe('Texto de so-do-a');
  });

  it('apaga a resposta do próprio tenant', async () => {
    const { id } = await criarRespostaRapida(quem(donoA, tenantA), dados('apagar'));

    await expect(apagarRespostaRapida(quem(donoA, tenantA), id)).resolves.toEqual({
      id,
      apagada: true,
    });
  });

  it('o CHECK recusa atalho com maiúscula ou espaço direto no banco', async () => {
    for (const atalho of ['Ola', 'a b', '']) {
      await expect(
        prisma.$executeRaw`
          INSERT INTO modulo_atendimento.respostas_rapidas (tenant_id, atalho, titulo, texto)
          VALUES (${tenantA}::uuid, ${atalho}, 't', 'x')`,
      ).rejects.toThrow();
    }
  });
});
