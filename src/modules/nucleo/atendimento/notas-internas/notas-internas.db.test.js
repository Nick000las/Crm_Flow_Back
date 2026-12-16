/**
 * @file Aceite das notas internas e da menção (S2-G03) contra o Postgres: a nota não vira
 * mensagem, a menção notifica só colega do mesmo tenant que vê a conversa, e um tenant não lê
 * nem escreve na conversa do outro (RLS).
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com
 * `CRM_DB_TESTS=1`. Exige as migrations 0070 a 0074, 0095 e 0196.
 */
import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { listarNotas } from './adapters/notas-internas.repository.js';
import {
  colegasParaMencao,
  criarNotaNaConversa,
  listarNotasDaConversa,
} from './services/notas-internas.service.js';

vi.mock('#modules/nucleo/atendimento/services/avisar-conversa.service.js', () => ({
  avisarSemFalhar: vi.fn(),
}));

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const SUFIXO = 8;
const LIMITE_ALEATORIO = 1_000_000_000;

rodar('Notas internas e menção (S2-G03) no banco (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const dono = randomUUID();
  const ana = randomUUID();
  const beto = randomUUID();
  const inativo = randomUUID();
  const master = randomUUID();
  const donoB = randomUUID();
  const operadorB = randomUUID();

  const quem = (userId, role, tenantId = tenantA) => ({ tenantId, userId, role });

  let canalA = '';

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

  const notificacoesDe = (usuarioId) =>
    prisma.$queryRaw`
      SELECT tenant_id::text AS "tenantId", tipo, titulo, corpo, dados
      FROM notificacoes
      WHERE usuario_id = ${usuarioId}::uuid AND tipo = 'mencao_na_nota'`;

  beforeAll(async () => {
    for (const [id, nome] of [
      [tenantA, 'A'],
      [tenantB, 'B'],
    ]) {
      await prisma.tenant.create({
        data: { id, nome: `SMOKE notas ${nome}`, subdomain: `smoke-nt-${id.slice(0, SUFIXO)}` },
      });
    }

    const usuarios = [
      [dono, tenantA, 'DONO', true],
      [ana, tenantA, 'OPERADOR', true],
      [beto, tenantA, 'OPERADOR', true],
      [inativo, tenantA, 'OPERADOR', false],
      [master, tenantA, 'MASTER', true],
      [donoB, tenantB, 'DONO', true],
      [operadorB, tenantB, 'OPERADOR', true],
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

  it('a nota fica na tabela própria: nenhuma mensagem nasce, nada sai pelo canal', async () => {
    const conversaId = await novaConversa(tenantA, canalA, ana);

    const nota = await criarNotaNaConversa(quem(ana, 'OPERADOR'), conversaId, {
      texto: 'Cliente já pagou, não cobrar',
      mencoes: [],
    });

    expect(nota).toMatchObject({ texto: 'Cliente já pagou, não cobrar', mencoes: [] });
    expect(nota.autor.id).toBe(ana);

    const mensagens = await prisma.$queryRaw`
      SELECT count(*)::int AS n FROM modulo_atendimento.mensagens WHERE conversa_id = ${conversaId}::uuid`;
    const fila = await prisma.$queryRaw`
      SELECT count(*)::int AS n FROM modulo_atendimento.mensagens
      WHERE tenant_id = ${tenantA}::uuid AND conteudo LIKE '%já pagou%'`;

    expect(mensagens[0].n).toBe(0);
    expect(fila[0].n).toBe(0);

    const lidas = await listarNotasDaConversa(quem(dono, 'DONO'), conversaId);

    expect(lidas.itens.map((n) => n.texto)).toEqual(['Cliente já pagou, não cobrar']);
  });

  it('a menção notifica só o mencionado (e uma vez), do mesmo tenant', async () => {
    const conversaId = await novaConversa(tenantA, canalA);

    await criarNotaNaConversa(quem(ana, 'OPERADOR'), conversaId, {
      texto: 'Beto, confere o orçamento deste cliente',
      mencoes: [beto, dono],
    });

    const doBeto = await notificacoesDe(beto);

    expect(doBeto).toHaveLength(1);
    expect(doBeto[0]).toMatchObject({ tenantId: tenantA, tipo: 'mencao_na_nota' });
    expect(doBeto[0].dados.conversaId).toBe(conversaId);
    expect(doBeto[0].corpo).toContain('Beto, confere o orçamento');
    expect(await notificacoesDe(dono)).toHaveLength(1);

    const lidas = await listarNotasDaConversa(quem(dono, 'DONO'), conversaId);

    expect(lidas.itens[0].mencoes.sort()).toEqual([beto, dono].sort());
    expect(lidas.itens[0].mencionados.map((m) => m.id).sort()).toEqual([beto, dono].sort());
    expect(lidas.itens[0].mencionados[0].nome).toMatch(/^U /);
    expect(await notificacoesDe(ana)).toHaveLength(0);
    expect(await notificacoesDe(donoB)).toHaveLength(0);
  });

  it('menção de colega de outro tenant, inativo, MASTER ou que não vê a conversa é recusada', async () => {
    // Conversa da Ana: o Beto (operador) não a vê.
    const conversaId = await novaConversa(tenantA, canalA, ana);

    for (const mencionado of [donoB, operadorB, inativo, master, beto, randomUUID()]) {
      await expect(
        criarNotaNaConversa(quem(ana, 'OPERADOR'), conversaId, {
          texto: 'Oi',
          mencoes: [mencionado],
        }),
      ).rejects.toMatchObject({ statusCode: HTTP_STATUS.BAD_REQUEST });
    }

    const [{ n }] = await prisma.$queryRaw`
      SELECT count(*)::int AS n FROM modulo_atendimento.notas_internas WHERE conversa_id = ${conversaId}::uuid`;

    expect(n).toBe(0);
    expect(await notificacoesDe(donoB)).toHaveLength(0);
    expect(await notificacoesDe(operadorB)).toHaveLength(0);
    expect(await notificacoesDe(beto)).toHaveLength(1); // só a da menção válida do teste anterior
  });

  it('a lista de colegas é só de quem vê a conversa, no mesmo tenant', async () => {
    const dela = await novaConversa(tenantA, canalA, ana);
    const semDono = await novaConversa(tenantA, canalA);

    const daAna = await colegasParaMencao(quem(ana, 'OPERADOR'), dela);
    const daFila = await colegasParaMencao(quem(ana, 'OPERADOR'), semDono);

    expect(daAna.itens.map((c) => c.id)).toEqual([dono]);
    expect(daFila.itens.map((c) => c.id).sort()).toEqual([beto, dono].sort());
  });

  it('operador que não vê a conversa não lê nem escreve nota (404)', async () => {
    const conversaId = await novaConversa(tenantA, canalA, ana);

    await expect(listarNotasDaConversa(quem(beto, 'OPERADOR'), conversaId)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });

    await expect(
      criarNotaNaConversa(quem(beto, 'OPERADOR'), conversaId, { texto: 'Oi', mencoes: [] }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });
  });

  it('RLS: o tenant B não lê nem escreve na conversa do tenant A', async () => {
    const conversaId = await novaConversa(tenantA, canalA);

    await criarNotaNaConversa(quem(dono, 'DONO'), conversaId, {
      texto: 'Segredo do A',
      mencoes: [],
    });

    await expect(
      listarNotasDaConversa(quem(donoB, 'DONO', tenantB), conversaId),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });

    await expect(
      criarNotaNaConversa(quem(donoB, 'DONO', tenantB), conversaId, {
        texto: 'Invasão',
        mencoes: [],
      }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });

    // Mesmo pulando o service: a RLS esconde a linha do tenant A.
    expect(await listarNotas(tenantB, conversaId)).toEqual([]);

    const [{ n }] = await prisma.$queryRaw`
      SELECT count(*)::int AS n FROM modulo_atendimento.notas_internas
      WHERE conversa_id = ${conversaId}::uuid AND tenant_id = ${tenantB}::uuid`;

    expect(n).toBe(0);
  });

  it('o CHECK recusa nota vazia direto no banco', async () => {
    const conversaId = await novaConversa(tenantA, canalA);

    await expect(
      prisma.$executeRaw`
        INSERT INTO modulo_atendimento.notas_internas (tenant_id, conversa_id, texto)
        VALUES (${tenantA}::uuid, ${conversaId}::uuid, '   ')`,
    ).rejects.toThrow();
  });
});
