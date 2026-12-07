import { Buffer } from 'node:buffer';
import { randomInt, randomUUID } from 'node:crypto';

import { DelayedError } from 'bullmq';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { invalidarFeatures } from '#core/tenant/feature-flags.js';
import { invalidarAcessoModulo } from '#core/tenant/module-access.js';
import { ROLES } from '#shared/constants/index.js';

import { ATENDIMENTO_FEATURES, MODULO_ATENDIMENTO, TIPOS_DE_ENVIO } from './constants.js';
import { ESTADOS_DO_ENVIO, FILA_DE_ENVIO, PRAZO_DO_INCERTO_MS } from './envio/constants.js';
import { registrarMensagemDeSaida } from './envio/services/envio.service.js';
import { criarProcessadorDoEnvio } from './envio/services/fila-de-envio.service.js';
import { cifrarTokenDoCanal } from './services/canal-token.service.js';

/**
 * Ordem das mensagens de saída por conversa (S1-A04, OPS-08) contra o Postgres: duas respostas
 * seguidas da mesma conversa chegam à Meta na ordem, mesmo com o job da segunda rodando primeiro;
 * anterior `falhou` libera a seguinte; anterior presa em `enviando` segura até o prazo do incerto;
 * outra conversa não espera.
 *
 * O processador é o do worker, com um job do BullMQ falso e o limite por número liberado. O
 * adaptador é falso (registrado com o tipo `whatsapp`): a Meta não é chamada.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com `CRM_DB_TESTS=1`.
 * Exige as migrations 0070 a 0074.
 */

const adaptador = vi.hoisted(() => ({ enviar: null }));

vi.mock('./canais/adaptadores.js', async () => {
  const { CAPACIDADES_DO_WHATSAPP, LIMITES_DO_WHATSAPP } = await import('./canais/constants.js');
  const { validarMensagem } = await import('./canais/mensagem-de-saida.js');
  const canal = { capacidades: CAPACIDADES_DO_WHATSAPP, limites: LIMITES_DO_WHATSAPP };

  return {
    obterAdaptador: () => ({
      tipo: 'whatsapp',
      ...canal,
      validar: (mensagem) => validarMensagem(mensagem, canal),
      enviar: (pedido) => adaptador.enviar(pedido),
      marcarComoLida: async () => {},
      indicarDigitando: async () => {},
    }),
  };
});

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const LIMITE_ALEATORIO = 1_000_000_000;
const TAMANHO_DA_CHAVE = 32;
const BYTE_DA_CHAVE = 7;
const CHAVE_DE_TESTE = Buffer.alloc(TAMANHO_DA_CHAVE, BYTE_DA_CHAVE).toString('base64');
const WA_ID = '5511911114444';
const MS_POR_SEGUNDO = 1_000;
const FOLGA_DO_PRAZO_S = 60;

/** Limite por número sempre liberado: aqui só a posse no banco importa. */
const LIMITE_LIBERADO = Object.freeze({ reservar: async () => 0, pausar: async () => {} });

rodar(
  'Ordem do envio por conversa (S1-A04) no banco (CRM_DB_TESTS=1)',
  { timeout: TIMEOUT_MS },
  () => {
    const prisma = getAdminClient();
    const processar = criarProcessadorDoEnvio({ limite: LIMITE_LIBERADO });
    const tenantA = randomUUID();
    const donoA = randomUUID();
    const numeroA = `95${randomInt(LIMITE_ALEATORIO)}1`;
    let canalA = '';
    let sequencia = 0;

    const jobDe = (mensagemId) => ({
      data: { tenantId: tenantA, mensagemId },
      attemptsMade: 0,
      opts: { attempts: FILA_DE_ENVIO.TENTATIVAS },
      moveToDelayed: vi.fn(async () => {}),
    });

    async function executar(job) {
      try {
        return { relatorio: await processar(job, 'token') };
      } catch (erro) {
        return { erro };
      }
    }

    /** Uma conversa nova por teste: as mensagens abertas de um teste não seguram o outro. */
    const novaConversa = async (identificador) => {
      const contato = (
        await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo)
        VALUES (${tenantA}::uuid, ${canalA}::uuid, ${identificador})
        RETURNING id::text
      `
      )[0].id;

      return (
        await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.conversas
          (tenant_id, canal_id, contato_id, janela_24h_expira_em)
        VALUES (${tenantA}::uuid, ${canalA}::uuid, ${contato}::uuid, now() + interval '24 hours')
        RETURNING id::text
      `
      )[0].id;
    };

    const gravar = async (conversaId, texto) =>
      (
        await registrarMensagemDeSaida({
          tenantId: tenantA,
          conversaId,
          mensagem: { tipo: 'texto', texto },
          tipoEnvio: TIPOS_DE_ENVIO.MANUAL,
          usuarioId: donoA,
        })
      ).mensagemId;

    const estado = async (mensagemId) =>
      (
        await getTenantClient(
          tenantA,
          (tx) => tx.$queryRaw`
          SELECT envio_estado FROM modulo_atendimento.mensagens WHERE id = ${mensagemId}::uuid
        `,
        )
      )[0].envio_estado;

    const textosEnviados = () =>
      adaptador.enviar.mock.calls.map(([pedido]) => pedido.mensagem.texto);

    beforeAll(async () => {
      vi.stubEnv('CANAL_TOKEN_KEY', CHAVE_DE_TESTE);

      await prisma.tenant.create({
        data: {
          id: tenantA,
          nome: 'SMOKE ordem',
          subdomain: `smoke-ordem-${tenantA.slice(0, TAMANHO_SUFIXO)}`,
        },
      });

      await prisma.tenantModule.create({
        data: { tenantId: tenantA, moduleKey: MODULO_ATENDIMENTO },
      });

      await prisma.tenantModuleFeature.create({
        data: {
          tenantId: tenantA,
          moduleKey: MODULO_ATENDIMENTO,
          featureKey: ATENDIMENTO_FEATURES.CANAL_WHATSAPP,
        },
      });

      await invalidarFeatures(tenantA);
      await invalidarAcessoModulo(tenantA);

      await prisma.usuario.create({
        data: {
          id: donoA,
          tenantId: tenantA,
          nome: 'Dono',
          email: `${donoA}@smoke.test`,
          senhaHash: 'test',
          role: ROLES.DONO,
        },
      });

      canalA = (
        await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.canais
          (tenant_id, tipo, nome, phone_number_id, estado, token_cifrado)
        VALUES (${tenantA}::uuid, 'whatsapp', 'Canal da ordem', ${numeroA}, 'ativo',
                ${cifrarTokenDoCanal('EAAG-token-de-teste-da-ordem-001')})
        RETURNING id::text
      `
      )[0].id;
    });

    beforeEach(() => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});

      adaptador.enviar = vi.fn(async () => ({
        externalId: `wamid.SMOKE.ORDEM.${(sequencia += 1)}.${randomInt(LIMITE_ALEATORIO)}`,
      }));
    });

    afterAll(async () => {
      await prisma.tenant.deleteMany({ where: { id: tenantA } });

      const restantes = await prisma.tenant.count({ where: { id: tenantA } });

      vi.unstubAllEnvs();
      vi.restoreAllMocks();
      await encerrarCache();
      expect(restantes).toBe(0);
    });

    it('duas respostas seguidas chegam na ordem, mesmo com o job da segunda rodando primeiro', async () => {
      const conversa = await novaConversa(`${WA_ID}1`);
      const primeira = await gravar(conversa, 'um');
      const segunda = await gravar(conversa, 'dois');

      const adiado = await executar(jobDe(segunda));

      expect(adiado.erro).toBeInstanceOf(DelayedError);
      expect(adaptador.enviar).not.toHaveBeenCalled();
      expect(await estado(segunda)).toBe(ESTADOS_DO_ENVIO.PENDENTE);

      expect((await executar(jobDe(primeira))).relatorio).toEqual({ resultado: 'enviado' });
      expect((await executar(jobDe(segunda))).relatorio).toEqual({ resultado: 'enviado' });
      expect(textosEnviados()).toEqual(['um', 'dois']);
    });

    it('os dois jobs em paralelo: a ordem se mantém e cada um sai uma vez', async () => {
      const conversa = await novaConversa(`${WA_ID}2`);
      const primeira = await gravar(conversa, 'um');
      const segunda = await gravar(conversa, 'dois');

      await Promise.all([executar(jobDe(segunda)), executar(jobDe(primeira))]);
      await executar(jobDe(segunda));

      expect(textosEnviados()).toEqual(['um', 'dois']);
    });

    it('a anterior ficou falhou: a seguinte segue', async () => {
      const conversa = await novaConversa(`${WA_ID}3`);
      const primeira = await gravar(conversa, 'um');
      const segunda = await gravar(conversa, 'dois');

      await prisma.$executeRaw`
      UPDATE modulo_atendimento.mensagens SET envio_estado = 'falhou'
      WHERE tenant_id = ${tenantA}::uuid AND id = ${primeira}::uuid
    `;

      expect((await executar(jobDe(segunda))).relatorio).toEqual({ resultado: 'enviado' });
      expect(textosEnviados()).toEqual(['dois']);
    });

    it('a anterior presa em enviando segura a seguinte até o prazo do incerto', async () => {
      const conversa = await novaConversa(`${WA_ID}4`);
      const primeira = await gravar(conversa, 'um');
      const segunda = await gravar(conversa, 'dois');

      await prisma.$executeRaw`
      UPDATE modulo_atendimento.mensagens
      SET envio_estado = 'enviando', envio_iniciado_em = CURRENT_TIMESTAMP
      WHERE tenant_id = ${tenantA}::uuid AND id = ${primeira}::uuid
    `;

      expect((await executar(jobDe(segunda))).erro).toBeInstanceOf(DelayedError);

      await prisma.$executeRaw`
      UPDATE modulo_atendimento.mensagens
      SET envio_iniciado_em = CURRENT_TIMESTAMP
        - make_interval(secs => ${PRAZO_DO_INCERTO_MS / MS_POR_SEGUNDO + FOLGA_DO_PRAZO_S})
      WHERE tenant_id = ${tenantA}::uuid AND id = ${primeira}::uuid
    `;

      // Vencido o prazo, a seguinte não espera mais (o job da anterior a marca resultado_incerto).
      expect((await executar(jobDe(segunda))).relatorio).toEqual({ resultado: 'enviado' });
      expect(textosEnviados()).toEqual(['dois']);
    });

    it('outra conversa não espera', async () => {
      const conversa = await novaConversa(`${WA_ID}5`);
      const outra = await novaConversa(`${WA_ID}6`);

      await gravar(conversa, 'um');

      const daOutra = await gravar(outra, 'outra');

      expect((await executar(jobDe(daOutra))).relatorio).toEqual({ resultado: 'enviado' });
    });
  },
);
