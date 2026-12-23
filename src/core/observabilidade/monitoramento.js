/**
 * @file Monitoramento de erros (Sentry ou compatível), só com `SENTRY_DSN`. O evento é montado
 * aqui, já redigido: sem corpo, cabeçalho, IP, usuário nem nome da máquina.
 */
import { redigirErro, redigirTexto } from './redacao.js';

const INTERVALO_DO_MESMO_ERRO_MS = 60_000;
const MAX_ERROS_LEMBRADOS = 500;
const ESPERA_DO_ENVIO_MS = 2_000;

/** @type {{ client: any, lerPilha: (pilha: string) => object[], servico: string } | null} */
let ativo = null;

/** @type {Map<string, number>} */
const enviados = new Map();

/** Só estes campos do evento saem, aconteça o que acontecer dentro do SDK. */
const CAMPOS_DO_EVENTO = [
  'event_id',
  'timestamp',
  'platform',
  'level',
  'environment',
  'message',
  'exception',
  'tags',
  'fingerprint',
  'sdk',
];

/**
 * Liga o envio. Sem DSN não faz nada, nem carrega o SDK.
 *
 * @param {{ dsn?: string, ambiente?: string, servico: string }} opcoes
 * @returns {Promise<boolean>} se ligou
 */
export async function iniciarMonitoramento({ dsn, ambiente, servico }) {
  if (!dsn) {
    return false;
  }

  const { createStackParser, createTransport } = await import('@sentry/core');
  const { nodeStackLineParser, ServerRuntimeClient } = await import('@sentry/core/server');
  const lerPilha = createStackParser(nodeStackLineParser());

  const client = new ServerRuntimeClient({
    dsn,
    environment: ambiente,
    platform: 'node',
    integrations: [],
    stackParser: lerPilha,
    sendClientReports: false,
    dataCollection: { userInfo: false },
    beforeSend: (evento) =>
      /** @type {any} */ (
        Object.fromEntries(
          Object.entries(evento).filter(([campo]) => CAMPOS_DO_EVENTO.includes(campo)),
        )
      ),
    transport: (opcoes) =>
      createTransport(opcoes, async ({ body }) => {
        const resposta = await globalThis.fetch(opcoes.url, {
          method: 'POST',
          body: /** @type {any} */ (body),
          headers: opcoes.headers,
          signal: globalThis.AbortSignal.timeout(ESPERA_DO_ENVIO_MS),
        });

        await resposta.arrayBuffer();

        return {
          statusCode: resposta.status,
          headers: {
            'x-sentry-rate-limits': resposta.headers.get('x-sentry-rate-limits'),
            'retry-after': resposta.headers.get('retry-after'),
          },
        };
      }),
  });

  client.init();
  ativo = { client, lerPilha, servico };

  return true;
}

/** Ids e números mudam a cada falha; sem eles, a mesma falha vira um problema só. */
function assinatura(texto) {
  return texto.replace(/[0-9a-f]{8}-[0-9a-f-]{27}|\d+/gi, '#');
}

/** Falha em laço (ex.: Redis fora do ar) manda um evento por minuto. @param {string} chave */
function repetido(chave) {
  const agora = Date.now();

  if (agora - (enviados.get(chave) ?? -Infinity) < INTERVALO_DO_MESMO_ERRO_MS) {
    return true;
  }

  if (enviados.size >= MAX_ERROS_LEMBRADOS) {
    enviados.clear();
  }

  enviados.set(chave, agora);

  return false;
}

/**
 * Manda uma falha já redigida. Nunca lança: monitorar não pode derrubar quem trabalha.
 *
 * @param {unknown} erro  o `Error`; sem um, só o texto é enviado
 * @param {{ texto?: string, requestId?: string }} [contexto]
 */
export function capturarErro(erro, { texto, requestId } = {}) {
  if (!ativo) {
    return;
  }

  try {
    const { client, lerPilha, servico } = ativo;
    const message = texto === undefined ? undefined : redigirTexto(texto);
    const lista = [];

    const juntar = (item) => {
      item.causas?.forEach(juntar);

      lista.push({
        type: item.type,
        value: item.code ? `${item.message} (${item.code})` : item.message,
        stacktrace: { frames: lerPilha(item.stack) },
      });
    };

    if (erro instanceof Error) {
      juntar(redigirErro(erro));
    }

    const principal = lista.at(-1);
    const chave = assinatura(
      [message, principal?.type, principal?.value].filter(Boolean).join(' | '),
    );

    if (repetido(chave)) {
      return;
    }

    client.captureEvent({
      level: 'error',
      ...(message !== undefined && { message }),
      ...(principal ? { exception: { values: lista } } : { fingerprint: [chave] }),
      tags: { servico, ...(requestId && { requestId }) },
    });
  } catch {
    // Sem saída: um erro aqui viraria outro aviso, em laço.
  }
}

/** Espera o que falta enviar, com teto de tempo. */
export async function esvaziarMonitoramento() {
  await ativo?.client.flush(ESPERA_DO_ENVIO_MS);
}

/** Desliga e esquece o estado (testes). */
export async function encerrarMonitoramento() {
  await ativo?.client.close(ESPERA_DO_ENVIO_MS);
  ativo = null;
  enviados.clear();
}
