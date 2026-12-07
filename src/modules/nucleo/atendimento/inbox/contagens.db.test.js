/**
 * @file Aceite das contagens dos filtros do inbox (INB-03) contra o Postgres: as cinco contagens
 * por papel (gestão vê tudo; OPERADOR vê as suas e as sem dono), o recorte do bot na lista, a
 * coerência entre cada contagem e o tamanho da lista do mesmo filtro, e a RLS entre tenants.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com
 * `CRM_DB_TESTS=1`. Exige as migrations 0070 a 0074, 0080 e 0082. A API do CRM é dublada.
 */
import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { ROLES } from '#shared/constants/index.js';

import { contarConversasDoInbox } from './adapters/inbox.repository.js';
import { contarConversas, listarConversas } from './services/inbox.service.js';

vi.mock('#core/registry/modules.js', () => ({
  obterApiPublica: () => ({ buscarPessoasParaVinculo: async () => ({ itens: [] }) }),
}));

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const LIMITE_ALEATORIO = 1_000_000_000;
const TUDO = 100;
const ATIVAS = ['aberta', 'pausada'];
const AUTOPILOTO = 'autopilot';
const SOMBRA = 'shadow';
const DESATIVADO = 'desativado';

/*
 * Esperado por leitor. Conversas do tenant A: c1 (op1, autopiloto, aberta), c2 (op1, sombra, aberta),
 * c3 (sem dono, sombra, pausada), c4 (sem dono, autopiloto, aberta), c5 (op2, sombra, resolvida),
 * c6 (sem dono, desativado, resolvida), c7 (op2, desativado, aberta). Tenant B: uma sem dono, autopiloto, aberta.
 * Aguardam humano (S1-D04, `aguardando_humano_desde`): c2, c3, c5 (resolvida, não conta) e c7.
 * Nenhuma tem rascunho pendente (`aguardandoAprovacao` = 0; o recorte é provado em `rascunhos.db.test.js`).
 */
const ESPERADO_DA_DONA_MINHAS = 0;
const ESPERADO_DA_DONA_SEM_DONO = 2;
const ESPERADO_DA_DONA_COM_BOT = 2;
const ESPERADO_DA_DONA_AGUARDANDO_HUMANO = 3;
const ESPERADO_DA_DONA_ENCERRADAS = 2;
const ESPERADO_DA_DONA = Object.freeze({
  minhas: ESPERADO_DA_DONA_MINHAS,
  semDono: ESPERADO_DA_DONA_SEM_DONO,
  comBot: ESPERADO_DA_DONA_COM_BOT,
  aguardandoHumano: ESPERADO_DA_DONA_AGUARDANDO_HUMANO,
  aguardandoAprovacao: 0,
  encerradas: ESPERADO_DA_DONA_ENCERRADAS,
});

const ESPERADO_DO_OPERADOR_1_MINHAS = 2;
const ESPERADO_DO_OPERADOR_1_SEM_DONO = 2;
const ESPERADO_DO_OPERADOR_1_COM_BOT = 2;
const ESPERADO_DO_OPERADOR_1_AGUARDANDO_HUMANO = 2;
const ESPERADO_DO_OPERADOR_1_ENCERRADAS = 1;
const ESPERADO_DO_OPERADOR_1 = Object.freeze({
  minhas: ESPERADO_DO_OPERADOR_1_MINHAS,
  semDono: ESPERADO_DO_OPERADOR_1_SEM_DONO,
  comBot: ESPERADO_DO_OPERADOR_1_COM_BOT,
  aguardandoHumano: ESPERADO_DO_OPERADOR_1_AGUARDANDO_HUMANO,
  aguardandoAprovacao: 0,
  encerradas: ESPERADO_DO_OPERADOR_1_ENCERRADAS,
});

const ESPERADO_DO_OPERADOR_2_MINHAS = 1;
const ESPERADO_DO_OPERADOR_2_SEM_DONO = 2;
const ESPERADO_DO_OPERADOR_2_COM_BOT = 1;
const ESPERADO_DO_OPERADOR_2_AGUARDANDO_HUMANO = 2;
const ESPERADO_DO_OPERADOR_2_ENCERRADAS = 2;
const ESPERADO_DO_OPERADOR_2 = Object.freeze({
  minhas: ESPERADO_DO_OPERADOR_2_MINHAS,
  semDono: ESPERADO_DO_OPERADOR_2_SEM_DONO,
  comBot: ESPERADO_DO_OPERADOR_2_COM_BOT,
  aguardandoHumano: ESPERADO_DO_OPERADOR_2_AGUARDANDO_HUMANO,
  aguardandoAprovacao: 0,
  encerradas: ESPERADO_DO_OPERADOR_2_ENCERRADAS,
});

const ESPERADO_DO_TENANT_B_MINHAS = 0;
const ESPERADO_DO_TENANT_B_SEM_DONO = 1;
const ESPERADO_DO_TENANT_B_COM_BOT = 1;
const ESPERADO_DO_TENANT_B_AGUARDANDO_HUMANO = 0;
const ESPERADO_DO_TENANT_B_ENCERRADAS = 0;
const ESPERADO_DO_TENANT_B = Object.freeze({
  minhas: ESPERADO_DO_TENANT_B_MINHAS,
  semDono: ESPERADO_DO_TENANT_B_SEM_DONO,
  comBot: ESPERADO_DO_TENANT_B_COM_BOT,
  aguardandoHumano: ESPERADO_DO_TENANT_B_AGUARDANDO_HUMANO,
  aguardandoAprovacao: 0,
  encerradas: ESPERADO_DO_TENANT_B_ENCERRADAS,
});

rodar(
  'Contagens dos filtros do inbox (INB-03) no banco (CRM_DB_TESTS=1)',
  { timeout: TIMEOUT_MS },
  () => {
    const prisma = getAdminClient();
    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const dona = randomUUID();
    const operador1 = randomUUID();
    const operador2 = randomUUID();
    const donoB = randomUUID();
    /** @type {Record<string, string>} */
    const conversas = {};

    const leitor = (tenantId, userId, role) => ({ tenantId, userId, role });

    /**
     * @param {string} tenantId
     * @param {string} canalId
     * @param {{ chave: string, responsavel?: string | null, status?: string, modo?: string, aguardando?: boolean }} dados
     */
    async function criarConversa(
      tenantId,
      canalId,
      { chave, responsavel = null, status, modo, aguardando = false },
    ) {
      const [contato] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo, nome_perfil)
      VALUES (${tenantId}::uuid, ${canalId}::uuid, ${`55119${randomInt(LIMITE_ALEATORIO)}`}, ${chave})
      RETURNING id::text
    `;
      const [conversa] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.conversas
        (tenant_id, canal_id, contato_id, usuario_atribuido_id, status, modo_ia, ultima_mensagem_em)
      VALUES (${tenantId}::uuid, ${canalId}::uuid, ${contato.id}::uuid, ${responsavel}::uuid,
              ${status ?? 'aberta'}, ${modo ?? SOMBRA}, now())
      RETURNING id::text
    `;

      if (aguardando) {
        await prisma.$executeRaw`
        UPDATE modulo_atendimento.conversas
        SET aguardando_humano_desde = now(), transbordo_gatilho = 'regra',
            transbordo_motivo = 'decisao_do_modelo'
        WHERE tenant_id = ${tenantId}::uuid AND id = ${conversa.id}::uuid
      `;
      }

      return conversa.id;
    }

    /** Contagens de um leitor pelo service (a rota só repassa). */
    const contagensDe = (quem) => contarConversas(quem);

    /** Ids de todas as páginas de uma lista, com o filtro dado. */
    async function idsDaLista(quem, filtro) {
      const pagina = await listarConversas(quem, { limite: TUDO, ...filtro });

      return pagina.itens.map((item) => item.id).sort();
    }

    beforeAll(async () => {
      for (const [tenantId, nome] of [
        [tenantA, 'SMOKE contagens A'],
        [tenantB, 'SMOKE contagens B'],
      ]) {
        await prisma.tenant.create({
          data: { id: tenantId, nome, subdomain: `smoke-cnt-${tenantId.slice(0, TAMANHO_SUFIXO)}` },
        });
      }

      for (const [id, tenantId, nome, role] of [
        [dona, tenantA, 'Dona A', ROLES.DONO],
        [operador1, tenantA, 'Op Um', ROLES.OPERADOR],
        [operador2, tenantA, 'Op Dois', ROLES.OPERADOR],
        [donoB, tenantB, 'Dono B', ROLES.DONO],
      ]) {
        await prisma.usuario.create({
          data: { id, tenantId, nome, email: `${id}@smoke.test`, senhaHash: 'test', role },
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

      const canalA = await canal(tenantA);
      const canalB = await canal(tenantB);

      // Tenant A: quatro combinações de bot, responsável e status.
      conversas.c1 = await criarConversa(tenantA, canalA, {
        chave: 'c1',
        responsavel: operador1,
        modo: AUTOPILOTO,
      });

      conversas.c2 = await criarConversa(tenantA, canalA, {
        chave: 'c2',
        responsavel: operador1,
        modo: SOMBRA,
        aguardando: true,
      });

      conversas.c3 = await criarConversa(tenantA, canalA, {
        chave: 'c3',
        status: 'pausada',
        modo: SOMBRA,
        aguardando: true,
      });

      conversas.c4 = await criarConversa(tenantA, canalA, { chave: 'c4', modo: AUTOPILOTO });

      conversas.c5 = await criarConversa(tenantA, canalA, {
        chave: 'c5',
        responsavel: operador2,
        status: 'resolvida',
        modo: SOMBRA,
        aguardando: true,
      });

      conversas.c6 = await criarConversa(tenantA, canalA, {
        chave: 'c6',
        status: 'resolvida',
        modo: DESATIVADO,
      });

      conversas.c7 = await criarConversa(tenantA, canalA, {
        chave: 'c7',
        responsavel: operador2,
        modo: DESATIVADO,
        aguardando: true,
      });

      await criarConversa(tenantB, canalB, { chave: 'b', modo: AUTOPILOTO });
    });

    afterAll(async () => {
      await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });

      const restantes = await prisma.tenant.count({ where: { id: { in: [tenantA, tenantB] } } });

      await encerrarCache();
      expect(restantes).toBe(0);
    });

    it('1. gestão (DONO): sem dono, com bot, aguardando humano e encerradas no tenant todo', async () => {
      await expect(contagensDe(leitor(tenantA, dona, ROLES.DONO))).resolves.toEqual(
        ESPERADO_DA_DONA,
      );
    });

    it('2. OPERADOR: as contagens saem no seu recorte (as suas e as sem dono)', async () => {
      await expect(contagensDe(leitor(tenantA, operador1, ROLES.OPERADOR))).resolves.toEqual(
        ESPERADO_DO_OPERADOR_1,
      );

      await expect(contagensDe(leitor(tenantA, operador2, ROLES.OPERADOR))).resolves.toEqual(
        ESPERADO_DO_OPERADOR_2,
      );
    });

    it('3. RLS: o tenant B conta só as suas conversas', async () => {
      await expect(contagensDe(leitor(tenantB, donoB, ROLES.DONO))).resolves.toEqual(
        ESPERADO_DO_TENANT_B,
      );

      const direto = await contarConversasDoInbox(tenantB, {
        recorte: { todos: true, usuarioId: null, semDono: false },
        usuarioId: donoB,
      });

      expect(direto.comBot).toBe(1);
    });

    it('4. cada contagem bate com o tamanho da lista do mesmo filtro (DONO e OPERADOR)', async () => {
      const dono = leitor(tenantA, dona, ROLES.DONO);
      const op1 = leitor(tenantA, operador1, ROLES.OPERADOR);

      const contagens = await contagensDe(dono);

      expect(await idsDaLista(dono, { escopo: 'sem_dono', status: ATIVAS })).toHaveLength(
        contagens.semDono,
      );

      expect(await idsDaLista(dono, { recorte: 'com_bot', status: ATIVAS })).toEqual(
        [conversas.c1, conversas.c4].sort(),
      );

      expect(await idsDaLista(dono, { recorte: 'aguardando_humano', status: ATIVAS })).toHaveLength(
        contagens.aguardandoHumano,
      );

      expect(await idsDaLista(dono, { status: ['resolvida'] })).toHaveLength(contagens.encerradas);

      const doOperador = await contagensDe(op1);

      expect(await idsDaLista(op1, { escopo: 'minhas', status: ATIVAS })).toHaveLength(
        doOperador.minhas,
      );

      expect(await idsDaLista(op1, { recorte: 'com_bot', status: ATIVAS })).toHaveLength(
        doOperador.comBot,
      );
    });
  },
);
