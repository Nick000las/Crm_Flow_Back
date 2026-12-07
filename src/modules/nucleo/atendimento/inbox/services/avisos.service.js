/**
 * @file Avisos da conversa (C12): `avisarConversa` monta o aviso só com ids, lê o responsável e
 * publica no Redis; do outro lado, cada instância HTTP lê o envelope e escolhe as salas pela
 * regra de visibilidade. Nunca lança para quem avisa: falha vira log só com ids.
 * @layer service
 */
import { randomUUID } from 'node:crypto';
import { clearTimeout, setTimeout } from 'node:timers';

import { assinarCanal, encerrarPublicador, publicarNoCanal } from '../adapters/avisos.adapter.js';
import { buscarResponsavelDaConversa } from '../adapters/tempo-real.repository.js';
import {
  ENTREGA_DE_AVISOS,
  EXTRAS_DO_TIPO,
  FALHAS_DO_AVISO,
  PAPEIS_DE_GESTAO,
  TIPOS_DE_AVISO,
} from '../constants.js';
import { entradaDoAvisoSchema, envelopeDoAvisoSchema } from '../schemas/tempo-real.schema.js';
import { operadoresPerderamAcesso, publicoDaConversa, quemPerdeuAcesso } from '../visibilidade.js';

/**
 * @typedef {import('zod').infer<typeof import('../schemas/tempo-real.schema.js').avisoSchema>} Aviso
 * @typedef {import('zod').infer<typeof envelopeDoAvisoSchema>} EnvelopeDoAviso
 *
 * @typedef {object} ExtrasDoAviso
 * @property {string} [mensagemId]
 * @property {string} [rascunhoId]
 * @property {string} [codigo]
 * @property {string | null} [responsavelAnteriorId]
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** Só um uuid vai para o log; qualquer outra coisa pode ser dado de quem chamou. */
const idParaLog = (valor) => (typeof valor === 'string' && UUID.test(valor) ? valor : 'invalido');

/** @param {unknown} tenantId @param {unknown} conversaId @param {string} codigo */
function registrarFalha(tenantId, conversaId, codigo) {
  console.error(
    `[atendimento] aviso não entregue: conversa ${idParaLog(conversaId)} (tenant ${idParaLog(tenantId)}): ${codigo}`,
  );
}

/** @param {unknown} tipo */
const tipoConhecido = (tipo) =>
  typeof tipo === 'string' && Object.values(TIPOS_DE_AVISO).includes(tipo);

export const salaDoUsuario = (tenantId, usuarioId) => `tenant:${tenantId}:user:${usuarioId}`;
export const salaDaGestao = (tenantId) => `tenant:${tenantId}:atendimento:gestao`;
export const salaDosOperadores = (tenantId) => `tenant:${tenantId}:atendimento:operadores`;

/**
 * Salas em que o socket entra ao conectar: a do usuário e a do papel.
 *
 * @param {{ tenantId: string, userId: string, role: string }} contexto
 * @returns {string[]}
 */
export function salasDaConexao({ tenantId, userId, role }) {
  const salaDoPapel = PAPEIS_DE_GESTAO.includes(role)
    ? salaDaGestao(tenantId)
    : salaDosOperadores(tenantId);

  return [salaDoUsuario(tenantId, userId), salaDoPapel];
}

/**
 * Monta o aviso do socket: só os extras do tipo, sem `responsavelAnteriorId`
 * (que só decide quem perde o acesso).
 *
 * @param {{ tipo: string, conversaId: string, extras: ExtrasDoAviso, agora: Date }} entrada
 * @returns {Aviso}
 */
export function montarAviso({ tipo, conversaId, extras, agora }) {
  /** @type {Record<string, string>} */
  const campos = {};

  for (const chave of EXTRAS_DO_TIPO[tipo]) {
    const valor = extras[chave];

    if (chave !== 'responsavelAnteriorId' && typeof valor === 'string') {
      campos[chave] = valor;
    }
  }

  return {
    id: randomUUID(),
    tipo,
    conversaId,
    ...campos,
    em: agora.toISOString(),
  };
}

/**
 * Valida a chamada. Tipo fora da lista fechada não é publicado e vira log, em
 * qualquer ambiente: quem chama confere nos próprios testes que o log não
 * aparece (use `TIPOS_DE_AVISO`, nunca texto solto).
 *
 * @returns {{ ok: true, extras: ExtrasDoAviso } | { ok: false, codigo: string }}
 */
function validarChamada({ tenantId, conversaId, tipo, extras }) {
  if (!tipoConhecido(tipo)) {
    return { ok: false, codigo: FALHAS_DO_AVISO.TIPO_DESCONHECIDO };
  }

  const entrada = entradaDoAvisoSchema.safeParse({ tenantId, conversaId, tipo, extras });

  if (!entrada.success) {
    return { ok: false, codigo: FALHAS_DO_AVISO.ENTRADA_INVALIDA };
  }

  if (tipo === TIPOS_DE_AVISO.AVISO && !entrada.data.extras.codigo) {
    return { ok: false, codigo: FALHAS_DO_AVISO.ENTRADA_INVALIDA };
  }

  return { ok: true, extras: entrada.data.extras };
}

/**
 * C12: avisa as telas que a conversa mudou. Chamar DEPOIS do commit. Funciona
 * no HTTP e no worker (não usa o servidor de socket: publica no Redis). Nunca
 * lança (salvo tipo desconhecido em teste) e nunca desfaz a gravação de quem
 * chamou: tenant ou conversa inexistente, Redis fora ou entrada inválida viram
 * log só com ids.
 *
 * @param {string} tenantId
 * @param {string} conversaId
 * @param {string} tipo  um de `TIPOS_DE_AVISO`
 * @param {ExtrasDoAviso} [extras]  só ids e códigos fixos
 * @returns {Promise<void>}
 */
export async function avisarConversa(tenantId, conversaId, tipo, extras = {}) {
  const agora = new Date();
  const chamada = validarChamada({ tenantId, conversaId, tipo, extras: extras ?? {} });

  if (!chamada.ok) {
    registrarFalha(tenantId, conversaId, chamada.codigo);

    return;
  }

  let conversa;

  try {
    conversa = await buscarResponsavelDaConversa(tenantId, conversaId);
  } catch {
    registrarFalha(tenantId, conversaId, FALHAS_DO_AVISO.LEITURA_FALHOU);

    return;
  }

  if (!conversa) {
    registrarFalha(tenantId, conversaId, FALHAS_DO_AVISO.CONVERSA_INEXISTENTE);

    return;
  }

  const anterior = chamada.extras.responsavelAnteriorId;
  /** @type {EnvelopeDoAviso} */
  const envelope = {
    v: ENTREGA_DE_AVISOS.VERSAO_DO_ENVELOPE,
    tenantId,
    responsavelId: conversa.responsavelId,
    ...(tipo === TIPOS_DE_AVISO.ATRIBUICAO && anterior && { responsavelAnteriorId: anterior }),
    aviso: montarAviso({ tipo, conversaId, extras: chamada.extras, agora }),
  };

  try {
    await publicarNoCanal(JSON.stringify(envelope));
  } catch {
    registrarFalha(tenantId, conversaId, FALHAS_DO_AVISO.PUBLICACAO_FALHOU);
  }
}

/**
 * Lê o que chegou pelo canal. Qualquer coisa fora do formato é descartada:
 * nada que não esteja na lista do contrato chega ao socket.
 *
 * @param {string} mensagem
 * @returns {EnvelopeDoAviso | null}
 */
export function lerEnvelope(mensagem) {
  let bruto;

  try {
    bruto = JSON.parse(mensagem);
  } catch {
    return null;
  }

  const envelope = envelopeDoAvisoSchema.safeParse(bruto);

  return envelope.success ? envelope.data : null;
}

/**
 * Para onde vai o envelope: salas que recebem o aviso e, na atribuição, as salas de quem perdeu
 * o acesso (`atendimento:acesso-revogado`), sempre menos a gestão, que continua vendo:
 *
 * - de A para B: a sala de A;
 * - da fila (sem dono) para B: a sala dos operadores, menos a de B.
 *
 * @param {EnvelopeDoAviso} envelope
 * @returns {{ salas: string[], revogar: { sala: string, exceto: string[] } | null }}
 */
export function planejarEntrega(envelope) {
  const { tenantId } = envelope;
  const publico = publicoDaConversa({ responsavelId: envelope.responsavelId });
  const salas = [salaDaGestao(tenantId)];

  if (publico.usuarioId) {
    salas.push(salaDoUsuario(tenantId, publico.usuarioId));
  }

  if (publico.operadores) {
    salas.push(salaDosOperadores(tenantId));
  }

  return { salas, revogar: planejarRevogacao(envelope) };
}

/**
 * @param {EnvelopeDoAviso} envelope
 * @returns {{ sala: string, exceto: string[] } | null}
 */
function planejarRevogacao(envelope) {
  if (envelope.aviso.tipo !== TIPOS_DE_AVISO.ATRIBUICAO) {
    return null;
  }

  const { tenantId, responsavelId } = envelope;
  const mudanca = { responsavelAnteriorId: envelope.responsavelAnteriorId, responsavelId };
  const perdeu = quemPerdeuAcesso(mudanca);

  if (perdeu) {
    return { sala: salaDoUsuario(tenantId, perdeu), exceto: [salaDaGestao(tenantId)] };
  }

  if (operadoresPerderamAcesso(mudanca)) {
    return {
      sala: salaDosOperadores(tenantId),
      exceto: [
        salaDaGestao(tenantId),
        salaDoUsuario(tenantId, /** @type {string} */ (responsavelId)),
      ],
    };
  }

  return null;
}

/**
 * Assina os avisos (uma vez por instância HTTP). Envelope inválido é
 * descartado em silêncio: o canal é interno.
 *
 * @param {(envelope: EnvelopeDoAviso) => void} aoReceber
 * @param {{ redisUrl?: string, prefixo?: string, aoFalhar?: (erro: unknown) => void }} [opcoes]
 */
export function assinarAvisos(aoReceber, opcoes) {
  return assinarCanal((mensagem) => {
    const envelope = lerEnvelope(mensagem);

    if (envelope) {
      aoReceber(envelope);
    }
  }, opcoes);
}

/**
 * Junta avisos `status` da mesma conversa que chegam dentro da janela (um por
 * conversa): o último vale, e o `mensagemId` só fica se todos eram da mesma
 * mensagem. Os outros tipos passam na hora.
 *
 * @param {{ janelaMs?: number, entregar: (envelope: EnvelopeDoAviso) => void }} opcoes
 */
export function criarAgrupadorDeStatus({
  janelaMs = ENTREGA_DE_AVISOS.JANELA_DE_STATUS_MS,
  entregar,
}) {
  /** @type {Map<string, { envelope: EnvelopeDoAviso, misturado: boolean, timer: NodeJS.Timeout }>} */
  const pendentes = new Map();

  const liberar = (chave) => {
    const pendente = pendentes.get(chave);

    pendentes.delete(chave);

    if (!pendente) {
      return;
    }

    const { mensagemId, ...aviso } = pendente.envelope.aviso;

    entregar({
      ...pendente.envelope,
      aviso: pendente.misturado || !mensagemId ? aviso : { ...aviso, mensagemId },
    });
  };

  return {
    /** @param {EnvelopeDoAviso} envelope */
    receber(envelope) {
      if (envelope.aviso.tipo !== TIPOS_DE_AVISO.STATUS || janelaMs <= 0) {
        entregar(envelope);

        return;
      }

      const chave = `${envelope.tenantId}:${envelope.aviso.conversaId}`;
      const atual = pendentes.get(chave);

      if (atual) {
        atual.misturado ||= atual.envelope.aviso.mensagemId !== envelope.aviso.mensagemId;
        atual.envelope = envelope;

        return;
      }

      const timer = setTimeout(() => liberar(chave), janelaMs);

      timer.unref();
      pendentes.set(chave, { envelope, misturado: false, timer });
    },
    encerrar() {
      for (const { timer } of pendentes.values()) {
        clearTimeout(timer);
      }

      pendentes.clear();
    },
  };
}

/** Fecha a conexão de publicação deste processo (HTTP e worker). */
export const encerrarAvisos = encerrarPublicador;
