/**
 * @file Aceite do S2-G08 contra o Postgres: bloqueio do contato com auditoria (quem e quando,
 * desbloquear reverte, a auditoria é append-only para o app), o envio recusa o que não é da equipe
 * quando o contato está bloqueado, a assinatura do atendente (padrão do tenant e preferência
 * por usuário) só assina envio manual, e a marca de ofensiva não apaga nada e avisa o responsável.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com `CRM_DB_TESTS=1`.
 * Exige as migrations 0070 a 0074, 0196 e 0200. Use um Postgres descartável.
 */
import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { ROLES } from '#shared/constants/index.js';

import {
  definirPadraoDaAssinatura,
  definirPreferenciaDaAssinatura,
  obterAssinatura,
} from '../assinatura/services/assinatura.service.js';
import { lerBotDaConversa } from '../bot/adapters/bot-na-conversa.repository.js';
import { registrarMensagemDeSaida } from '../envio/services/envio.service.js';
import { cifrarTokenDoCanal } from '../services/canal-token.service.js';
import {
  definirBloqueioDaConversa,
  lerBloqueioDaConversa,
  marcarMensagemOfensiva,
} from './services/moderacao.service.js';

vi.mock('#modules/nucleo/atendimento/services/avisar-conversa.service.js', () => ({
  avisarSemFalhar: vi.fn(),
}));

vi.mock('../adapters/filas.repository.js', async (original) => ({
  ...(await original()),
  enfileirarEnvio: vi.fn(),
}));

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const SUFIXO = 8;
const LIMITE_ALEATORIO = 1_000_000_000;
const WA_ID = '5511922224444';
const CONFLITO = 409;
const NAO_ENCONTRADO = 404;
const INVALIDO = 400;
const DOIS = 2;

rodar(
  'Moderação e assinatura do atendente (S2-G08) no banco (CRM_DB_TESTS=1)',
  { timeout: TIMEOUT_MS },
  () => {
    const prisma = getAdminClient();
    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const dono = randomUUID();
    const ana = randomUUID();
    const donoB = randomUUID();
    const numero = `97${randomInt(LIMITE_ALEATORIO)}2`;

    const quem = (userId, role = ROLES.OPERADOR, tenantId = tenantA) => ({
      tenantId,
      userId,
      role,
    });

    let canalA = '';
    let conversaA = '';
    let contatoA = '';
    let entradaA = '';
    let saidaA = '';

    /** Linha da mensagem de saída enviada pelo envio, lida como a aplicação a vê. */
    const conteudoDe = async (mensagemId) =>
      (
        await getTenantClient(
          tenantA,
          (tx) => tx.$queryRaw`
          SELECT conteudo FROM modulo_atendimento.mensagens WHERE id = ${mensagemId}::uuid
        `,
        )
      )[0]?.conteudo;

    const contagemDeSaidasAutomaticas = async () =>
      (
        await prisma.$queryRaw`
        SELECT count(*)::int AS n FROM modulo_atendimento.mensagens
        WHERE tenant_id = ${tenantA}::uuid AND conversa_id = ${conversaA}::uuid
          AND direcao = 'saida' AND tipo_envio = 'automacao'
      `
      )[0].n;

    const notificacoesOfensivas = (usuarioId) =>
      prisma.$queryRaw`
      SELECT tipo, dados FROM notificacoes
      WHERE usuario_id = ${usuarioId}::uuid AND tipo = 'mensagem_ofensiva'
    `;

    beforeAll(async () => {
      for (const [id, nome] of [
        [tenantA, 'A'],
        [tenantB, 'B'],
      ]) {
        await prisma.tenant.create({
          data: {
            id,
            nome: `SMOKE moderacao ${nome}`,
            subdomain: `smoke-mo-${id.slice(0, SUFIXO)}`,
          },
        });
      }

      await prisma.usuario.createMany({
        data: [
          {
            id: dono,
            tenantId: tenantA,
            nome: 'Dona Bia',
            email: `dono-${dono}@smoke.test`,
            senhaHash: 'test',
            role: ROLES.DONO,
          },
          {
            id: ana,
            tenantId: tenantA,
            nome: 'Ana Souza',
            email: `ana-${ana}@smoke.test`,
            senhaHash: 'test',
            role: ROLES.OPERADOR,
          },
          {
            id: donoB,
            tenantId: tenantB,
            nome: 'Dono B',
            email: `donob-${donoB}@smoke.test`,
            senhaHash: 'test',
            role: ROLES.DONO,
          },
        ],
      });

      canalA = (
        await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado, token_cifrado)
        VALUES (${tenantA}::uuid, 'whatsapp', 'Canal SMOKE moderação', ${numero}, 'ativo',
                ${cifrarTokenDoCanal('EAAG-token-de-teste-da-moderacao-01')})
        RETURNING id::text
      `
      )[0].id;

      contatoA = (
        await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo)
        VALUES (${tenantA}::uuid, ${canalA}::uuid, ${WA_ID})
        RETURNING id::text
      `
      )[0].id;

      conversaA = (
        await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.conversas
          (tenant_id, canal_id, contato_id, usuario_atribuido_id, janela_24h_expira_em)
        VALUES (${tenantA}::uuid, ${canalA}::uuid, ${contatoA}::uuid, ${ana}::uuid, now() + interval '24 hours')
        RETURNING id::text
      `
      )[0].id;

      entradaA = (
        await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.mensagens
          (tenant_id, conversa_id, canal_id, direcao, tipo, conteudo)
        VALUES (${tenantA}::uuid, ${conversaA}::uuid, ${canalA}::uuid, 'entrada', 'texto', 'mensagem do cliente')
        RETURNING id::text
      `
      )[0].id;

      saidaA = (
        await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.mensagens
          (tenant_id, conversa_id, canal_id, direcao, tipo, tipo_envio, conteudo)
        VALUES (${tenantA}::uuid, ${conversaA}::uuid, ${canalA}::uuid, 'saida', 'texto', 'manual', 'resposta da equipe')
        RETURNING id::text
      `
      )[0].id;
    });

    beforeEach(() => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      vi.spyOn(console, 'info').mockImplementation(() => {});
      vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterAll(async () => {
      await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
      vi.restoreAllMocks();
      await encerrarCache();
    });

    describe('bloqueio do contato', () => {
      it('começa desbloqueado, sem auditoria', async () => {
        const bloqueio = await lerBloqueioDaConversa(quem(ana), conversaA);

        expect(bloqueio).toMatchObject({ bloqueado: false, bloqueadoPor: null, auditoria: [] });
      });

      it('bloqueia com quem fez e grava a auditoria; repetir o bloqueio não gera evento', async () => {
        const primeiro = await definirBloqueioDaConversa(quem(ana), conversaA, { bloqueado: true });

        expect(primeiro).toMatchObject({
          bloqueado: true,
          bloqueadoPor: { id: ana, nome: 'Ana Souza' },
          auditoria: [{ acao: 'bloqueio', usuario: { id: ana, nome: 'Ana Souza' } }],
        });

        const repetido = await definirBloqueioDaConversa(quem(ana), conversaA, { bloqueado: true });

        expect(repetido.auditoria).toHaveLength(1);

        expect(await lerBloqueioDaConversa(quem(ana), conversaA)).toMatchObject({
          bloqueado: true,
        });
      });

      it('a rodada do bot e a conversa enxergam o bloqueio', async () => {
        const linha = await lerBotDaConversa(tenantA, conversaA);

        expect(linha.contatoBloqueado).toBe(true);
      });

      it('o envio automático é recusado com 409; a equipe à mão segue; nada é gravado', async () => {
        await expect(
          registrarMensagemDeSaida({
            tenantId: tenantA,
            conversaId: conversaA,
            tipoEnvio: 'automacao',
            usuarioId: null,
            mensagem: { tipo: 'texto', texto: 'promoção' },
          }),
        ).rejects.toMatchObject({ statusCode: CONFLITO, details: { codigo: 'contato_bloqueado' } });

        await expect(
          registrarMensagemDeSaida({
            tenantId: tenantA,
            conversaId: conversaA,
            tipoEnvio: 'ia',
            usuarioId: null,
            mensagem: { tipo: 'texto', texto: 'resposta do bot' },
          }),
        ).rejects.toMatchObject({ statusCode: CONFLITO });

        expect(await contagemDeSaidasAutomaticas()).toBe(0);

        await expect(
          registrarMensagemDeSaida({
            tenantId: tenantA,
            conversaId: conversaA,
            tipoEnvio: 'manual',
            usuarioId: ana,
            mensagem: { tipo: 'texto', texto: 'Oi, aqui é a equipe' },
          }),
        ).resolves.toHaveProperty('mensagemId');
      });

      it('a mensagem recebida continua registrada enquanto o contato está bloqueado', async () => {
        const [{ n }] = await prisma.$queryRaw`
        SELECT count(*)::int AS n FROM modulo_atendimento.mensagens
        WHERE id = ${entradaA}::uuid`;

        expect(n).toBe(1);
      });

      it('desbloquear reverte: o envio automático volta a passar e a auditoria guarda quem desbloqueou', async () => {
        const desbloqueado = await definirBloqueioDaConversa(quem(dono, ROLES.DONO), conversaA, {
          bloqueado: false,
        });

        expect(desbloqueado.bloqueado).toBe(false);

        expect(desbloqueado.auditoria[0]).toMatchObject({
          acao: 'desbloqueio',
          usuario: { id: dono, nome: 'Dona Bia' },
        });

        expect(desbloqueado.auditoria).toHaveLength(DOIS);

        const { mensagemId } = await registrarMensagemDeSaida({
          tenantId: tenantA,
          conversaId: conversaA,
          tipoEnvio: 'automacao',
          usuarioId: null,
          mensagem: { tipo: 'texto', texto: 'lembrete liberado' },
        });

        expect(await conteudoDe(mensagemId)).toBe('lembrete liberado');
      });

      it('a auditoria é append-only para o app: o role do tenant não altera nem apaga', async () => {
        await expect(
          getTenantClient(
            tenantA,
            (tx) => tx.$executeRaw`
          UPDATE modulo_atendimento.contatos_bloqueio_auditoria SET acao = 'bloqueio'
        `,
          ),
        ).rejects.toThrow();

        await expect(
          getTenantClient(
            tenantA,
            (tx) => tx.$executeRaw`
          DELETE FROM modulo_atendimento.contatos_bloqueio_auditoria
        `,
          ),
        ).rejects.toThrow();
      });

      it('outro tenant não vê nem muda a conversa (404, como inexistente)', async () => {
        await expect(
          definirBloqueioDaConversa(quem(donoB, ROLES.DONO, tenantB), conversaA, {
            bloqueado: true,
          }),
        ).rejects.toMatchObject({ statusCode: NAO_ENCONTRADO });
      });
    });

    describe('conteúdo ofensivo', () => {
      it('marca a mensagem recebida sem apagar; repetir não muda quem marcou', async () => {
        const marcada = await marcarMensagemOfensiva(quem(dono, ROLES.DONO), entradaA, {
          ofensiva: true,
        });

        expect(marcada).toMatchObject({ id: entradaA, ofensiva: true, marcadaPor: dono });

        const repetida = await marcarMensagemOfensiva(quem(ana), entradaA, { ofensiva: true });

        expect(repetida.marcadaPor).toBe(dono);
        expect(repetida.ofensivaEm).toEqual(marcada.ofensivaEm);
      });

      it('avisa o atendente responsável pelo sino (quem marcou não se notifica)', async () => {
        const notas = await notificacoesOfensivas(ana);

        expect(notas).toHaveLength(1);
        expect(notas[0].dados).toMatchObject({ conversaId: conversaA, mensagemId: entradaA });
      });

      it('desmarcar limpa a marca e mantém a mensagem', async () => {
        const desmarcada = await marcarMensagemOfensiva(quem(ana), entradaA, { ofensiva: false });

        expect(desmarcada).toMatchObject({ ofensiva: false, ofensivaEm: null, marcadaPor: null });

        const [{ n }] = await prisma.$queryRaw`
        SELECT count(*)::int AS n FROM modulo_atendimento.mensagens WHERE id = ${entradaA}::uuid`;

        expect(n).toBe(1);
      });

      it('só a mensagem recebida pode ser marcada', async () => {
        await expect(
          marcarMensagemOfensiva(quem(ana), saidaA, { ofensiva: true }),
        ).rejects.toMatchObject({ statusCode: INVALIDO });
      });

      it('outro tenant não marca mensagem alheia (404)', async () => {
        await expect(
          marcarMensagemOfensiva(quem(donoB, ROLES.DONO, tenantB), entradaA, { ofensiva: true }),
        ).rejects.toMatchObject({ statusCode: NAO_ENCONTRADO });
      });
    });

    describe('assinatura do atendente', () => {
      it('começa desligada: a mensagem manual sai sem nome', async () => {
        expect(await obterAssinatura(quem(ana))).toMatchObject({
          padraoDoTenant: false,
          preferenciaDoUsuario: null,
          ativaParaVoce: false,
        });

        const { mensagemId } = await registrarMensagemDeSaida({
          tenantId: tenantA,
          conversaId: conversaA,
          tipoEnvio: 'manual',
          usuarioId: ana,
          mensagem: { tipo: 'texto', texto: 'Oi' },
        });

        expect(await conteudoDe(mensagemId)).toBe('Oi');
      });

      it('o padrão do tenant liga para quem não tem preferência; a mensagem manual sai assinada', async () => {
        await definirPadraoDaAssinatura(quem(dono, ROLES.DONO), { ativa: true });

        expect(await obterAssinatura(quem(ana))).toMatchObject({
          padraoDoTenant: true,
          ativaParaVoce: true,
          nomeNaAssinatura: 'Ana Souza',
        });

        const { mensagemId } = await registrarMensagemDeSaida({
          tenantId: tenantA,
          conversaId: conversaA,
          tipoEnvio: 'manual',
          usuarioId: ana,
          mensagem: { tipo: 'texto', texto: 'Bom dia, posso ajudar?' },
        });

        expect(await conteudoDe(mensagemId)).toBe('*Ana Souza:* Bom dia, posso ajudar?');
      });

      it('a preferência do usuário ganha do padrão (desliga para ele) e null volta a seguir o padrão', async () => {
        await definirPreferenciaDaAssinatura(quem(ana), { ativa: false });

        const { mensagemId: semNome } = await registrarMensagemDeSaida({
          tenantId: tenantA,
          conversaId: conversaA,
          tipoEnvio: 'manual',
          usuarioId: ana,
          mensagem: { tipo: 'texto', texto: 'Sem assinatura' },
        });

        expect(await conteudoDe(semNome)).toBe('Sem assinatura');

        await definirPreferenciaDaAssinatura(quem(ana), { ativa: null });

        expect(await obterAssinatura(quem(ana))).toMatchObject({
          preferenciaDoUsuario: null,
          ativaParaVoce: true,
        });
      });

      it('bot e automação nunca assinam, mesmo com a assinatura ligada', async () => {
        await definirPadraoDaAssinatura(quem(dono, ROLES.DONO), { ativa: true });

        const { mensagemId } = await registrarMensagemDeSaida({
          tenantId: tenantA,
          conversaId: conversaA,
          tipoEnvio: 'automacao',
          usuarioId: null,
          mensagem: { tipo: 'texto', texto: 'Seu pedido saiu' },
        });

        expect(await conteudoDe(mensagemId)).toBe('Seu pedido saiu');
      });
    });
  },
);
