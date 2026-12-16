/**
 * @file Aceite da situação da conversa (S2-G05, INB-15) contra o Postgres: a conversa adiada volta
 * na data e avisa o responsável, duas varreduras devolvem uma vez só, a mensagem do cliente devolve
 * a adiada antes da data, resolver à mão publica o mesmo `conversa.resolvida` da inatividade, a
 * lista filtra por situação e um tenant não toca nem lê a conversa do outro.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com
 * `CRM_DB_TESTS=1`. Exige as migrations até a 0198.
 */
import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient } from '#core/db/tenantClient.js';

import { gravarMensagemDeEntrada } from '../adapters/entrada.repository.js';
import { listarConversasDoInbox } from './adapters/inbox.repository.js';
import {
  devolverAdiadasVencidasDoTenant,
  gravarSituacao,
  resolverConversaManual,
} from './adapters/situacao.repository.js';
import { alterarSituacaoDaConversa, devolverAdiadasVencidas } from './services/situacao.service.js';

vi.mock('#modules/nucleo/atendimento/services/avisar-conversa.service.js', () => ({
  avisarSemFalhar: vi.fn(),
}));

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const SUFIXO = 8;
const LIMITE_ALEATORIO = 1_000_000_000;
const UM_MINUTO_MS = 60_000;
const DOIS_DIAS_MS = 172_800_000;

const LOTE = 50;
const NAO_ENCONTRADO = 404;
const QUANTOS = 100;
const RESUMO = 120;

rodar('Situação da conversa (S2-G05) no banco (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const ana = randomUUID();
  const donoA = randomUUID();
  const donoB = randomUUID();

  let canalA = '';
  let canalB = '';

  /** Conversa com contato próprio; devolve os ids para o caso montar a mensagem de entrada. */
  async function novaConversa(tenantId, canalId, responsavelId = null) {
    const waId = `55119${randomInt(LIMITE_ALEATORIO)}`;
    const [contato] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo, nome_perfil)
      VALUES (${tenantId}::uuid, ${canalId}::uuid, ${waId}, 'Contato SMOKE')
      RETURNING id::text`;
    const [conversa] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.conversas (tenant_id, canal_id, contato_id, usuario_atribuido_id)
      VALUES (${tenantId}::uuid, ${canalId}::uuid, ${contato.id}::uuid, ${responsavelId}::uuid)
      RETURNING id::text`;

    return { conversaId: conversa.id, waId };
  }

  const adiarNoBanco = (tenantId, conversaId, quando) =>
    gravarSituacao(tenantId, conversaId, { situacao: 'adiada', adiadaAte: quando });

  const situacaoDe = async (conversaId) =>
    (
      await prisma.$queryRaw`
        SELECT situacao, adiada_ate::text AS "adiadaAte", status
        FROM modulo_atendimento.conversas WHERE id = ${conversaId}::uuid`
    )[0];

  const notificacoesDo = (usuarioId) =>
    prisma.$queryRaw`
      SELECT count(*)::int AS n FROM notificacoes
      WHERE usuario_id = ${usuarioId}::uuid AND tipo = 'conversa_adiada_voltou'`;

  const eventosResolvida = (conversaId) =>
    prisma.$queryRaw`
      SELECT count(*)::int AS n FROM modulo_atendimento.atendimento_event
      WHERE tipo = 'conversa.resolvida' AND entidade_id = ${conversaId}::uuid`;

  beforeAll(async () => {
    for (const [id, nome] of [
      [tenantA, 'A'],
      [tenantB, 'B'],
    ]) {
      await prisma.tenant.create({
        data: { id, nome: `SMOKE situacao ${nome}`, subdomain: `smoke-st-${id.slice(0, SUFIXO)}` },
      });
    }

    // A varredura só olha os tenants com o módulo de atendimento ligado.
    for (const tenantId of [tenantA, tenantB]) {
      await prisma.tenantModule.create({ data: { tenantId, moduleKey: 'atendimento' } });
    }

    for (const [id, tenantId, role] of [
      [ana, tenantA, 'OPERADOR'],
      [donoA, tenantA, 'DONO'],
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
          ativo: true,
        },
      });
    }

    const canal = async (tenantId) =>
      (
        await prisma.$queryRaw`
          INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
          VALUES (${tenantId}::uuid, 'whatsapp', 'Canal SMOKE', ${`97${randomInt(LIMITE_ALEATORIO)}`}, 'ativo')
          RETURNING id::text`
      )[0].id;

    canalA = await canal(tenantA);
    canalB = await canal(tenantB);
  });

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });

    await encerrarCache();
  });

  it('a conversa adiada volta na data, sai como nenhuma e avisa o responsável pelo sino', async () => {
    const { conversaId } = await novaConversa(tenantA, canalA, ana);

    await adiarNoBanco(tenantA, conversaId, new Date(Date.now() - UM_MINUTO_MS));

    const total = await devolverAdiadasVencidas();

    expect(total.falhas).toBe(0);
    expect(await situacaoDe(conversaId)).toMatchObject({ situacao: 'nenhuma', adiadaAte: null });
    expect((await notificacoesDo(ana))[0].n).toBe(1);
  });

  it('duas varreduras devolvem uma vez só: a segunda não acha nada e não avisa de novo', async () => {
    const { conversaId } = await novaConversa(tenantA, canalA, ana);

    await adiarNoBanco(tenantA, conversaId, new Date(Date.now() - UM_MINUTO_MS));

    await devolverAdiadasVencidas();

    const segunda = await devolverAdiadasVencidasDoTenant(tenantA, LOTE);

    expect(segunda.filter((linha) => linha.conversaId === conversaId)).toEqual([]);

    const notificadas = await prisma.$queryRaw`
      SELECT count(*)::int AS n FROM notificacoes
      WHERE usuario_id = ${ana}::uuid AND dados->>'conversaId' = ${conversaId}`;

    expect(notificadas[0].n).toBe(1);
  });

  it('a varredura de um tenant não toca a conversa adiada vencida do outro', async () => {
    const daB = await novaConversa(tenantB, canalB, donoB);

    await adiarNoBanco(tenantB, daB.conversaId, new Date(Date.now() - UM_MINUTO_MS));

    await devolverAdiadasVencidasDoTenant(tenantA, LOTE);

    expect(await situacaoDe(daB.conversaId)).toMatchObject({ situacao: 'adiada' });
  });

  it('o tenant B não age na conversa do tenant A (404), e a conversa segue como estava', async () => {
    const daA = await novaConversa(tenantA, canalA, ana);

    await expect(
      alterarSituacaoDaConversa(
        { tenantId: tenantB, userId: donoB, role: 'DONO' },
        daA.conversaId,
        { acao: 'pendente' },
      ),
    ).rejects.toMatchObject({ statusCode: NAO_ENCONTRADO });

    expect(await situacaoDe(daA.conversaId)).toMatchObject({ situacao: 'nenhuma' });
  });

  it('mensagem do cliente devolve a conversa adiada antes da data', async () => {
    const { conversaId, waId } = await novaConversa(tenantA, canalA, ana);

    await adiarNoBanco(tenantA, conversaId, new Date(Date.now() + DOIS_DIAS_MS));

    await gravarMensagemDeEntrada(tenantA, {
      canalId: canalA,
      waId,
      nomePerfil: 'Contato SMOKE',
      externalId: `wamid.${randomUUID()}`,
      tipo: 'texto',
      tipoExterno: 'text',
      conteudo: 'oi, voltei',
      recebidaEm: new Date(),
      janelaAte: new Date(Date.now() + DOIS_DIAS_MS),
    });

    expect(await situacaoDe(conversaId)).toMatchObject({ situacao: 'nenhuma', adiadaAte: null });
  });

  it('resolver à mão publica conversa.resolvida (origem pessoa) uma vez, como a inatividade', async () => {
    const { conversaId } = await novaConversa(tenantA, canalA, donoA);

    const primeira = await resolverConversaManual(tenantA, conversaId);
    const segunda = await resolverConversaManual(tenantA, conversaId);

    expect(primeira).toMatchObject({ alterou: true, status: 'resolvida' });
    expect(segunda).toMatchObject({ alterou: false, status: 'resolvida' });
    expect((await eventosResolvida(conversaId))[0].n).toBe(1);

    const [evento] = await prisma.$queryRaw`
      SELECT payload->>'origem' AS origem FROM modulo_atendimento.atendimento_event
      WHERE tipo = 'conversa.resolvida' AND entidade_id = ${conversaId}::uuid`;

    expect(evento.origem).toBe('pessoa');
  });

  it('a lista filtra por situação: adiada traz só as adiadas, sem misturar as outras', async () => {
    const adiada = await novaConversa(tenantA, canalA, donoA);
    const comum = await novaConversa(tenantA, canalA, donoA);

    await adiarNoBanco(tenantA, adiada.conversaId, new Date(Date.now() + DOIS_DIAS_MS));

    const linhas = await listarConversasDoInbox(tenantA, {
      recorte: { todos: true, usuarioId: null, semDono: false },
      situacao: 'adiada',
      posicao: null,
      quantos: QUANTOS,
      tamanhoDoResumo: RESUMO,
    });
    const ids = linhas.map((linha) => linha.id);

    expect(ids).toContain(adiada.conversaId);
    expect(ids).not.toContain(comum.conversaId);
  });
});
