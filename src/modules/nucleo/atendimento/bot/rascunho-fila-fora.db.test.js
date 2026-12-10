/**
 * @file R-25 contra o Postgres: com a fila de envio fora, aprovar o rascunho (ou o prazo de
 * aprovação com a ação `enviar`) não o deixa aprovado sem nada enviado. A mensagem gravada fica
 * `falhou` (rede, `fila_indisponivel`), o rascunho volta a `pendente` e a pessoa recebe 503
 * `QUEUE_UNAVAILABLE`; o prazo devolve `adiado` e tenta de novo no ciclo seguinte. Com a fila de
 * volta, o rascunho sai UMA vez: o job da mensagem que falhou não envia, e o job da nova, rodado
 * duas vezes, chama o adaptador uma vez só (T2).
 *
 * A fila é dublada (falha injetada em `enfileirarEnvio`), o processador é o do worker com um job
 * falso e o adaptador do canal é falso: a Meta não é chamada. O CRM, o bot ligado e a pausa por
 * loop são dublados (a conversa pode falar com o cliente).
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com
 * `CRM_DB_TESTS=1`. Exige as migrations até 0105.
 */
import { Buffer } from 'node:buffer';
import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { invalidarFeatures } from '#core/tenant/feature-flags.js';
import { invalidarAcessoModulo } from '#core/tenant/module-access.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import { ATENDIMENTO_FEATURES, MODULO_ATENDIMENTO } from '../constants.js';
import { CODIGOS_DA_FILA, ESTADOS_DO_ENVIO, FILA_DE_ENVIO } from '../envio/constants.js';
import { criarProcessadorDoEnvio } from '../envio/services/fila-de-envio.service.js';
import { cifrarTokenDoCanal } from '../services/canal-token.service.js';
import { criarRascunho } from './adapters/rascunhos.repository.js';
import { gravarConfigDoPrazo } from './prazo/adapters/prazo.repository.js';
import { tratarPrazosDoTenant } from './prazo/services/prazo.service.js';
import { aprovarRascunho } from './services/rascunhos.service.js';

const fila = vi.hoisted(() => ({ enfileirarEnvio: null }));
const adaptador = vi.hoisted(() => ({ enviar: null }));

vi.mock('../adapters/filas.repository.js', () => ({
  enfileirarEntradas: async () => {},
  enfileirarMidia: async () => {},
  enfileirarTranscricao: async () => {},
  enfileirarRodadaDoBot: async () => {},
  encerrarFilas: async () => {},
  enfileirarEnvio: (dados) => fila.enfileirarEnvio(dados),
}));

vi.mock('../canais/adaptadores.js', async () => {
  const { CAPACIDADES_DO_WHATSAPP, LIMITES_DO_WHATSAPP } = await import('../canais/constants.js');
  const { validarMensagem } = await import('../canais/mensagem-de-saida.js');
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

vi.mock('#core/registry/modules.js', () => ({
  obterApiPublica: () => ({
    buscarPessoasParaVinculo: async () => ({ itens: [] }),
    podeReceberMarketing: async () => ({ permitido: true }),
  }),
}));

vi.mock('../configuracao/services/bot.service.js', async (original) => ({
  ...(await original()),
  botEstaLigado: async () => true,
}));

vi.mock('./services/anti-loop.service.js', async (original) => ({
  ...(await original()),
  botPausadoNaConversa: async () => false,
}));

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const LIMITE_ALEATORIO = 1_000_000_000;
const TAMANHO_DA_CHAVE = 32;
const BYTE_DA_CHAVE = 7;
const CHAVE_DE_TESTE = Buffer.alloc(TAMANHO_DA_CHAVE, BYTE_DA_CHAVE).toString('base64');
const UMA = 1;
const PRAZO_MINUTOS = 30;
/** Idade do rascunho: o dobro do prazo, já vencido. */
const IDADE_VENCIDA_MINUTOS = 60;
const DUAS = 2;
const MENSAGEM_DA_FILA_FORA =
  'O envio não saiu: a fila de mensagens está fora. O rascunho continua pendente, tente de novo';

/** Limite por número sempre liberado: aqui só a posse no banco importa. */
const LIMITE_LIBERADO = Object.freeze({ reservar: async () => 0, pausar: async () => {} });

rodar(
  'R-25: fila de envio fora não aprova o rascunho (CRM_DB_TESTS=1)',
  { timeout: TIMEOUT_MS },
  () => {
    const prisma = getAdminClient();
    const processar = criarProcessadorDoEnvio({ limite: LIMITE_LIBERADO });
    const tenantId = randomUUID();
    const dona = randomUUID();
    const leitor = { tenantId, userId: dona, role: ROLES.DONO };
    let canal = '';
    let conversa = '';
    let sequencia = 0;

    const filaFora = () => {
      fila.enfileirarEnvio = vi.fn(async () => {
        throw new Error('Tempo esgotado ao enfileirar');
      });
    };

    const filaDeVolta = () => {
      fila.enfileirarEnvio = vi.fn(async () => {});
    };

    /** Um job do BullMQ falso, com o que o processador usa. */
    const jobDe = (mensagemId) => ({
      data: { tenantId, mensagemId },
      attemptsMade: 0,
      opts: { attempts: FILA_DE_ENVIO.TENTATIVAS },
      moveToDelayed: vi.fn(async () => {}),
    });

    const rascunho = async (id) =>
      (
        await prisma.$queryRaw`
        SELECT r.estado, r.motivo, r.mensagem_id::text AS "mensagemId",
               r.decidido_por::text AS "decididoPor", r.prazo_vencido_em AS "prazoVencidoEm",
               rb.resposta_mensagem_id::text AS "respostaMensagemId"
        FROM modulo_atendimento.rascunhos_bot r
        JOIN modulo_atendimento.rodadas_bot rb ON rb.id = r.rodada_id
        WHERE r.id = ${id}::uuid
      `
      )[0];

    const mensagem = async (id) =>
      (
        await prisma.$queryRaw`
        SELECT envio_estado AS "envioEstado", erro_codigo AS "erroCodigo",
               erro_externo AS "erroExterno", external_id AS "externalId"
        FROM modulo_atendimento.mensagens
        WHERE id = ${id}::uuid
      `
      )[0];

    /** As saídas do bot gravadas depois de `desde`, da mais antiga para a mais nova. */
    const saidasDoBot = (desde) =>
      prisma.$queryRaw`
      SELECT id::text, envio_estado AS "envioEstado"
      FROM modulo_atendimento.mensagens
      WHERE tenant_id = ${tenantId}::uuid AND direcao = 'saida' AND tipo_envio = 'ia'
        AND seq > ${desde}::bigint
      ORDER BY seq
    `;

    const ultimoSeq = async () =>
      (
        await prisma.$queryRaw`
        SELECT COALESCE(max(seq), 0)::text AS seq
        FROM modulo_atendimento.mensagens
        WHERE tenant_id = ${tenantId}::uuid
      `
      )[0].seq;

    /** Uma mensagem do cliente, a rodada em sombra e o rascunho pendente dela. */
    async function novoRascunho({ idadeMinutos = 0 } = {}) {
      sequencia += UMA;

      const [entrada] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.mensagens
        (tenant_id, conversa_id, canal_id, direcao, tipo, conteudo, external_id, created_at)
      VALUES (${tenantId}::uuid, ${conversa}::uuid, ${canal}::uuid, 'entrada', 'texto', 'Oi',
              ${`wamid.SMOKE.R25.${sequencia}.${randomInt(LIMITE_ALEATORIO)}`},
              now() - make_interval(mins => ${idadeMinutos}::int))
      RETURNING id::text
    `;
      const [rodada] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.rodadas_bot
        (tenant_id, conversa_id, mensagem_id, estado, modo_ia, decisao, motivo, entrega, resposta)
      VALUES (${tenantId}::uuid, ${conversa}::uuid, ${entrada.id}::uuid, 'concluida', 'shadow',
              'responder', 'decisao_do_modelo', 'rascunho', ${`Resposta ${sequencia}`})
      RETURNING id::text
    `;
      const criado = await criarRascunho(tenantId, { conversaId: conversa, rodadaId: rodada.id });

      await prisma.$executeRaw`
      UPDATE modulo_atendimento.rascunhos_bot
      SET created_at = now() - make_interval(mins => ${idadeMinutos}::int)
      WHERE id = ${criado.id}::uuid
    `;

      return criado.id;
    }

    beforeAll(async () => {
      vi.stubEnv('CANAL_TOKEN_KEY', CHAVE_DE_TESTE);

      await prisma.tenant.create({
        data: {
          id: tenantId,
          nome: 'SMOKE R-25',
          subdomain: `smoke-r25-${tenantId.slice(0, TAMANHO_SUFIXO)}`,
        },
      });

      await prisma.tenantModule.create({ data: { tenantId, moduleKey: MODULO_ATENDIMENTO } });

      for (const featureKey of [ATENDIMENTO_FEATURES.CANAL_WHATSAPP, ATENDIMENTO_FEATURES.IA]) {
        await prisma.tenantModuleFeature.create({
          data: { tenantId, moduleKey: MODULO_ATENDIMENTO, featureKey },
        });
      }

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

      [{ id: canal }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.canais
        (tenant_id, tipo, nome, phone_number_id, estado, token_cifrado)
      VALUES (${tenantId}::uuid, 'whatsapp', 'Canal R-25', ${`95${randomInt(LIMITE_ALEATORIO)}1`},
              'ativo', ${cifrarTokenDoCanal('EAAG-token-de-teste-r25-0001')})
      RETURNING id::text
    `;

      const [lead] = await prisma.$queryRaw`
      INSERT INTO modulo_crm.leads (tenant_id, nome, telefone)
      VALUES (${tenantId}::uuid, 'Cliente R-25', '+5511911115555')
      RETURNING id::text
    `;
      const [contato] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.contatos_canal
        (tenant_id, canal_id, identificador_externo, lead_id)
      VALUES (${tenantId}::uuid, ${canal}::uuid, '5511911115555', ${lead.id}::uuid)
      RETURNING id::text
    `;

      [{ id: conversa }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.conversas
        (tenant_id, canal_id, contato_id, lead_id, modo_ia, usuario_atribuido_id,
         janela_24h_expira_em, ultima_mensagem_em)
      VALUES (${tenantId}::uuid, ${canal}::uuid, ${contato.id}::uuid, ${lead.id}::uuid, 'shadow',
              ${dona}::uuid, now() + interval '1 day', now())
      RETURNING id::text
    `;
    });

    beforeEach(() => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      vi.spyOn(console, 'info').mockImplementation(() => {});

      adaptador.enviar = vi.fn(async () => ({
        externalId: `wamid.SMOKE.R25.SAIDA.${randomInt(LIMITE_ALEATORIO)}`,
      }));
    });

    afterAll(async () => {
      await prisma.tenant.deleteMany({ where: { id: tenantId } });

      const restantes = await prisma.tenant.count({ where: { id: tenantId } });

      vi.unstubAllEnvs();
      vi.restoreAllMocks();
      await encerrarCache();
      expect(restantes).toBe(0);
    });

    it('aprovar com a fila fora: 503, rascunho pendente, nada enviado; depois sai uma vez', async () => {
      const rascunhoId = await novoRascunho();
      const desde = await ultimoSeq();

      filaFora();

      await expect(aprovarRascunho(leitor, conversa, rascunhoId)).rejects.toMatchObject({
        statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
        code: 'QUEUE_UNAVAILABLE',
        message: MENSAGEM_DA_FILA_FORA,
        details: { codigo: 'fila_indisponivel', estado: 'pendente' },
      });

      expect(await rascunho(rascunhoId)).toMatchObject({
        estado: 'pendente',
        mensagemId: null,
        decididoPor: null,
        respostaMensagemId: null,
      });

      const [falhou] = await saidasDoBot(desde);

      expect(await mensagem(falhou.id)).toMatchObject({
        envioEstado: ESTADOS_DO_ENVIO.FALHOU,
        erroCodigo: CODIGOS_DA_FILA.REDE,
        erroExterno: CODIGOS_DA_FILA.FILA_INDISPONIVEL,
        externalId: null,
      });

      // Se o job tivesse entrado mesmo assim, encontra `falhou` e não envia.
      expect(await processar(jobDe(falhou.id), 'token')).toEqual({ resultado: 'falhou' });
      expect(adaptador.enviar).not.toHaveBeenCalled();

      // A fila voltou: aprovar de novo grava outra mensagem e conclui o rascunho.
      filaDeVolta();

      const resposta = await aprovarRascunho(leitor, conversa, rascunhoId);
      const [, nova] = await saidasDoBot(desde);

      expect(resposta.rascunho).toMatchObject({ estado: 'aprovado', mensagemId: nova.id });
      expect(fila.enfileirarEnvio).toHaveBeenCalledWith({ tenantId, mensagemId: nova.id });
      expect((await rascunho(rascunhoId)).respostaMensagemId).toBe(nova.id);

      // O mesmo job duas vezes e o job da que falhou: o cliente recebe uma mensagem (T2).
      expect(await processar(jobDe(nova.id), 'token')).toEqual({ resultado: 'enviado' });
      expect(await processar(jobDe(nova.id), 'token')).toEqual({ resultado: 'enviado' });
      expect(await processar(jobDe(falhou.id), 'token')).toEqual({ resultado: 'falhou' });
      expect(adaptador.enviar).toHaveBeenCalledTimes(UMA);

      // Aprovar de novo o já aprovado não envia nada.
      await expect(aprovarRascunho(leitor, conversa, rascunhoId)).rejects.toMatchObject({
        statusCode: HTTP_STATUS.CONFLICT,
      });

      expect(await saidasDoBot(desde)).toHaveLength(DUAS);
    });

    it('prazo `enviar` com a fila fora: adiado, pendente; o próximo ciclo envia uma vez', async () => {
      await gravarConfigDoPrazo(tenantId, {
        prazoMinutos: PRAZO_MINUTOS,
        acao: 'enviar',
        usuarioId: dona,
      });

      await prisma.$executeRaw`
      UPDATE modulo_atendimento.config_prazo_aprovacao
      SET atualizado_em = now() - interval '2 days'
      WHERE tenant_id = ${tenantId}::uuid
    `;

      const rascunhoId = await novoRascunho({ idadeMinutos: IDADE_VENCIDA_MINUTOS });
      const desde = await ultimoSeq();

      filaFora();

      await expect(tratarPrazosDoTenant(tenantId)).resolves.toEqual(['adiado']);

      expect(await rascunho(rascunhoId)).toMatchObject({
        estado: 'pendente',
        motivo: null,
        mensagemId: null,
        prazoVencidoEm: null,
      });

      const [falhou] = await saidasDoBot(desde);

      expect((await mensagem(falhou.id)).envioEstado).toBe(ESTADOS_DO_ENVIO.FALHOU);

      // Fila ainda fora no ciclo seguinte: adia de novo, sem nada sair.
      await expect(tratarPrazosDoTenant(tenantId)).resolves.toEqual(['adiado']);

      filaDeVolta();

      await expect(tratarPrazosDoTenant(tenantId)).resolves.toEqual(['enviado']);
      // Nada mais a tratar: não duplica.
      await expect(tratarPrazosDoTenant(tenantId)).resolves.toEqual([]);

      const saidas = await saidasDoBot(desde);
      const enviada = saidas.at(-1);

      expect(saidas.map((saida) => saida.envioEstado)).toEqual([
        ESTADOS_DO_ENVIO.FALHOU,
        ESTADOS_DO_ENVIO.FALHOU,
        ESTADOS_DO_ENVIO.PENDENTE,
      ]);

      expect(await rascunho(rascunhoId)).toMatchObject({
        estado: 'aprovado',
        motivo: 'prazo',
        mensagemId: enviada.id,
      });

      for (const saida of saidas) {
        await processar(jobDe(saida.id), 'token');
      }

      await processar(jobDe(enviada.id), 'token');

      expect(adaptador.enviar).toHaveBeenCalledTimes(UMA);
      expect((await mensagem(enviada.id)).envioEstado).toBe(ESTADOS_DO_ENVIO.ENVIADO);
    });
  },
);
