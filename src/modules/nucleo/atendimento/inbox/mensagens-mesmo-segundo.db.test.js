/**
 * @file R-28 contra o Postgres (migration 0105): mensagens recebidas no mesmo segundo da Meta
 * saem na ordem em que chegaram (o `seq` desempata, não o uuid), e a paginação por cursor das
 * mensagens percorre tudo sem pular nem repetir, com o cursor novo (com `seq`) e com o cursor
 * antigo (sem `seq`, anterior à 0105).
 *
 * As três mensagens entram pelo caminho real do webhook (`processarEntrada`), em sequência, com
 * o mesmo `timestamp` da Meta. As filas são dubladas (sem Redis) e o bot não é pedido.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com
 * `CRM_DB_TESTS=1`. Exige as migrations até 0105.
 */
import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { invalidarFeatures } from '#core/tenant/feature-flags.js';
import { invalidarAcessoModulo } from '#core/tenant/module-access.js';
import { ROLES } from '#shared/constants/index.js';

import { PHONE_NUMBER_ID, valueDaFixture } from '../__fixtures__/index.js';
import { ATENDIMENTO_FEATURES, MODULO_ATENDIMENTO } from '../constants.js';
import { processarEntrada } from '../services/entrada.service.js';
import { PAGINACAO_DO_INBOX } from './constants.js';
import { escreverCursor } from './cursor.js';
import { listarMensagens } from './services/inbox.service.js';

vi.mock('../adapters/filas.repository.js', () => ({
  enfileirarEntradas: vi.fn(async () => {}),
  enfileirarMidia: vi.fn(async () => {}),
  enfileirarEnvio: vi.fn(async () => {}),
  enfileirarTranscricao: vi.fn(async () => {}),
  enfileirarRodadaDoBot: vi.fn(async () => {}),
  encerrarFilas: vi.fn(async () => {}),
}));

vi.mock('../bot/services/pedido.service.js', () => ({
  pedirRespostaDoBot: vi.fn(async () => {}),
}));

vi.mock('#core/registry/modules.js', () => ({
  obterApiPublica: () => ({ buscarPessoasParaVinculo: async () => ({ itens: [] }) }),
}));

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const LIMITE_ALEATORIO = 1_000_000_000;
const TUDO = 100;
const UMA = 1;
const DUAS = 2;
/** O mesmo segundo da Meta para as três (`timestamp` em segundos, como a Meta manda). */
const SEGUNDO_DA_META = '1764000000';
const TEXTOS = Object.freeze(['primeira', 'segunda', 'terceira']);

rodar(
  'R-28: ordem no mesmo segundo e cursor das mensagens (CRM_DB_TESTS=1)',
  { timeout: TIMEOUT_MS },
  () => {
    const prisma = getAdminClient();
    const tenantId = randomUUID();
    const dona = randomUUID();
    const numero = `97${randomInt(LIMITE_ALEATORIO)}1`;
    const leitor = { tenantId, userId: dona, role: ROLES.DONO };
    /** Ids internos, na ordem de chegada. */
    const chegada = [];
    let conversaId = '';

    /** O `value` do webhook com uma mensagem de texto no segundo dado. */
    const value = (texto, indice, timestamp = SEGUNDO_DA_META) => {
      const base = JSON.parse(
        JSON.stringify(valueDaFixture('texto')).replaceAll(PHONE_NUMBER_ID, numero),
      );

      base.messages[0] = {
        ...base.messages[0],
        id: `wamid.SMOKE.R28.${indice}.${randomInt(LIMITE_ALEATORIO)}`,
        timestamp,
        text: { body: texto },
      };

      return base;
    };

    /** Lê a mensagem gravada pelo id da Meta. */
    const gravada = async (externalId) =>
      (
        await prisma.$queryRaw`
        SELECT id::text, conversa_id::text AS "conversaId", seq::text AS seq, created_at
        FROM modulo_atendimento.mensagens
        WHERE tenant_id = ${tenantId}::uuid AND external_id = ${externalId}
      `
      )[0];

    /** Todas as páginas, seguindo o cursor devolvido. */
    async function percorrer(limite, primeiroCursor) {
      const ids = [];
      let cursor = primeiroCursor;
      let paginas = 0;

      do {
        const pagina = await listarMensagens(leitor, conversaId, { limite, cursor });

        ids.push(...pagina.itens.map((item) => item.id));
        cursor = pagina.proximoCursor ?? undefined;
        paginas += UMA;
      } while (cursor && paginas < TUDO);

      return ids;
    }

    beforeAll(async () => {
      await prisma.tenant.create({
        data: {
          id: tenantId,
          nome: 'SMOKE R-28',
          subdomain: `smoke-r28-${tenantId.slice(0, TAMANHO_SUFIXO)}`,
        },
      });

      await prisma.tenantModule.create({ data: { tenantId, moduleKey: MODULO_ATENDIMENTO } });

      await prisma.tenantModuleFeature.create({
        data: {
          tenantId,
          moduleKey: MODULO_ATENDIMENTO,
          featureKey: ATENDIMENTO_FEATURES.CANAL_WHATSAPP,
        },
      });

      await invalidarFeatures(tenantId);
      await invalidarAcessoModulo(tenantId);

      await prisma.usuario.create({
        data: {
          id: dona,
          tenantId,
          nome: 'Dona',
          email: `${dona}@smoke.test`,
          senhaHash: 'test',
          role: ROLES.DONO,
        },
      });

      await prisma.$executeRaw`
      INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
      VALUES (${tenantId}::uuid, 'whatsapp', 'Canal R-28', ${numero}, 'ativo')
    `;

      // Uma mensagem num segundo anterior, para a paginação cruzar a borda do segundo.
      const anterior = value('antes', 0, String(Number(SEGUNDO_DA_META) - UMA));

      await processarEntrada(anterior);
      chegada.push((await gravada(anterior.messages[0].id)).id);

      // As três do mesmo segundo, chegando em sequência.
      for (const [indice, texto] of TEXTOS.entries()) {
        const entrada = value(texto, indice + UMA);

        await processarEntrada(entrada);

        const linha = await gravada(entrada.messages[0].id);

        chegada.push(linha.id);
        conversaId = linha.conversaId;
      }
    });

    afterAll(async () => {
      await prisma.tenant.deleteMany({ where: { id: tenantId } });

      const restantes = await prisma.tenant.count({ where: { id: tenantId } });

      await encerrarCache();
      expect(restantes).toBe(0);
    });

    it('três no mesmo segundo: mesmo created_at, seq crescente na ordem de chegada', async () => {
      const linhas = await prisma.$queryRaw`
      SELECT id::text, seq, created_at
      FROM modulo_atendimento.mensagens
      WHERE tenant_id = ${tenantId}::uuid AND conversa_id = ${conversaId}::uuid
      ORDER BY seq
    `;

      expect(linhas.map((linha) => linha.id)).toEqual(chegada);

      const doMesmoSegundo = linhas.slice(UMA);
      const instantes = new Set(
        doMesmoSegundo.map((linha) => new Date(linha.created_at).getTime()),
      );

      expect(instantes.size).toBe(UMA);
    });

    it('a lista sai da mais nova para a mais antiga na ordem de chegada, não na do uuid', async () => {
      const { itens } = await listarMensagens(leitor, conversaId, { limite: TUDO });

      expect(itens.map((item) => item.id)).toEqual([...chegada].reverse());
      expect(itens.map((item) => item.conteudo)).toEqual([...TEXTOS].reverse().concat('antes'));

      const seqs = itens.map((item) => BigInt(item.seq));

      expect(seqs.every((seq, i) => i === 0 || seq < seqs[i - UMA])).toBe(true);
    });

    it.each([UMA, DUAS])('cursor com página de %i: sem pular nem repetir', async (limite) => {
      const ids = await percorrer(limite);

      expect(ids).toEqual([...chegada].reverse());
      expect(new Set(ids).size).toBe(ids.length);
    });

    it('cursor antigo (sem seq) continua valendo: acha o seq pelo id', async () => {
      const primeira = await listarMensagens(leitor, conversaId, { limite: UMA });
      const [ultima] = primeira.itens;
      const [{ cursorEm }] = await prisma.$queryRaw`
      SELECT to_char(created_at, 'YYYY-MM-DD"T"HH24:MI:SS.US') AS "cursorEm"
      FROM modulo_atendimento.mensagens
      WHERE id = ${ultima.id}::uuid
    `;
      const antigo = escreverCursor(PAGINACAO_DO_INBOX.ORDEM_DAS_MENSAGENS, {
        em: cursorEm,
        id: ultima.id,
      });

      const resto = await percorrer(UMA, antigo);

      expect([ultima.id, ...resto]).toEqual([...chegada].reverse());
    });
  },
);
