/**
 * @file Monta os eventos da conversa do outbox do C1 (S2-E01): tipo, conversa, chave de
 * idempotência e payload validado pelo schema do tipo. Funções puras: nada aqui grava.
 */
import { TIPOS_DE_ENVIO } from '../constants.js';
import {
  AUTORES_DA_MENSAGEM,
  EVENTOS_DA_CONVERSA,
  ORIGENS_DO_EVENTO,
  VERSAO_DOS_EVENTOS,
} from './constants.js';
import { PAYLOAD_DO_EVENTO } from './schemas/eventos.schema.js';

/**
 * O evento pronto para o outbox (`publicarEventos`). `chave`: identidade natural da mudança;
 * `null` quando a própria mudança é condicional e só acontece uma vez.
 *
 * @typedef {{
 *   tipo: string, conversaId: string, chave: string | null, payload: Record<string, string>,
 * }} EventoDaConversa
 */

/** Saídas que não são de uma pessoa da equipe. */
const ENVIOS_DO_BOT = Object.freeze([TIPOS_DE_ENVIO.IA, TIPOS_DE_ENVIO.AUTOMACAO]);

/**
 * Tira o que veio vazio, põe a versão e valida pelo schema do tipo. Payload fora do schema é
 * erro de programação: lança e desfaz a transação de quem grava.
 *
 * @param {string} tipo
 * @param {string | null} chave
 * @param {Record<string, string | null | undefined>} campos
 * @returns {EventoDaConversa}
 */
function montar(tipo, chave, campos) {
  const preenchidos = Object.fromEntries(
    Object.entries(campos).filter(([, valor]) => valor !== null && valor !== undefined),
  );
  const payload = PAYLOAD_DO_EVENTO[tipo].parse({ versao: VERSAO_DOS_EVENTOS, ...preenchidos });

  return { tipo, conversaId: payload.conversaId, chave, payload };
}

/** @param {Date | null | undefined} data */
const emIso = (data) => (data ? new Date(data).toISOString() : null);

/**
 * @param {{ conversaId: string, canalId: string, pessoaId?: string | null }} conversa
 */
export function eventoConversaAberta({ conversaId, canalId, pessoaId }) {
  return montar(EVENTOS_DA_CONVERSA.ABERTA, `${EVENTOS_DA_CONVERSA.ABERTA}:${conversaId}`, {
    conversaId,
    canalId,
    pessoaId,
  });
}

/**
 * @param {{ conversaId: string, mensagemId: string, tipo: string }} mensagem
 */
export function eventoMensagemRecebida({ conversaId, mensagemId, tipo }) {
  const evento = EVENTOS_DA_CONVERSA.MENSAGEM_RECEBIDA;

  return montar(evento, `${evento}:${mensagemId}`, {
    conversaId,
    mensagemId,
    autor: AUTORES_DA_MENSAGEM.CLIENTE,
    tipo,
  });
}

/**
 * Quem enviou: a IA e a automação são o bot; o resto (manual, template) é o atendente.
 *
 * @param {string} tipoEnvio
 */
export function autorDaSaida(tipoEnvio) {
  return ENVIOS_DO_BOT.includes(tipoEnvio)
    ? AUTORES_DA_MENSAGEM.BOT
    : AUTORES_DA_MENSAGEM.ATENDENTE;
}

/**
 * @param {{
 *   conversaId: string, mensagemId: string, tipo: string, tipoEnvio: string,
 *   usuarioId?: string | null,
 * }} mensagem
 */
export function eventoMensagemEnviada({ conversaId, mensagemId, tipo, tipoEnvio, usuarioId }) {
  const evento = EVENTOS_DA_CONVERSA.MENSAGEM_ENVIADA;

  return montar(evento, `${evento}:${mensagemId}`, {
    conversaId,
    mensagemId,
    autor: autorDaSaida(tipoEnvio),
    tipo,
    tipoEnvio,
    usuarioId,
  });
}

/**
 * @param {{
 *   conversaId: string, historicoId: string, modo: string, responsavelId: string | null,
 *   responsavelAnteriorId?: string | null, autorId?: string | null,
 * }} troca  `historicoId`: a linha de `conversa_eventos` da troca
 */
export function eventoConversaAtribuida(troca) {
  const evento = EVENTOS_DA_CONVERSA.ATRIBUIDA;

  return montar(evento, `${evento}:${troca.historicoId}`, {
    conversaId: troca.conversaId,
    modo: troca.modo,
    responsavelId: troca.responsavelId,
    responsavelAnteriorId: troca.responsavelAnteriorId,
    autorId: troca.autorId,
  });
}

/**
 * A conversa resolvida não reabre (o cliente que volta abre outra): uma vez por conversa.
 *
 * @param {{ conversaId: string, origem: string }} resolucao
 */
export function eventoConversaResolvida({ conversaId, origem }) {
  const evento = EVENTOS_DA_CONVERSA.RESOLVIDA;

  return montar(evento, `${evento}:${conversaId}`, { conversaId, origem });
}

/**
 * Sem o termo que casou: ele revela o que o cliente escreveu.
 *
 * @param {{
 *   conversaId: string, transbordoId: string, gatilho: string, motivo: string,
 *   rodadaId?: string | null,
 * }} transbordo  `transbordoId`: a linha de `transbordos`
 */
export function eventoTransbordo({ conversaId, transbordoId, gatilho, motivo, rodadaId }) {
  const evento = EVENTOS_DA_CONVERSA.TRANSBORDO;

  return montar(evento, `${evento}:${transbordoId}`, { conversaId, gatilho, motivo, rodadaId });
}

/**
 * Pausa por uma pessoa (com prazo) ou pelo anti-loop (com motivo e a linha de `pausas_bot`).
 *
 * @param {{
 *   conversaId: string, origem: string, usuarioId?: string | null,
 *   pausadoAte?: Date | null, motivo?: string | null, pausaId?: string | null,
 * }} pausa
 */
export function eventoBotPausado({ conversaId, origem, usuarioId, pausadoAte, motivo, pausaId }) {
  const evento = EVENTOS_DA_CONVERSA.BOT_PAUSADO;
  const chave = origem === ORIGENS_DO_EVENTO.ANTI_LOOP && pausaId ? `${evento}:${pausaId}` : null;

  return montar(evento, chave, {
    conversaId,
    origem,
    usuarioId,
    pausadoAte: emIso(pausadoAte),
    motivo,
  });
}

/**
 * @param {{ conversaId: string, origem: string, usuarioId?: string | null }} devolucao
 */
export function eventoBotDevolvido({ conversaId, origem, usuarioId }) {
  return montar(EVENTOS_DA_CONVERSA.BOT_DEVOLVIDO, null, { conversaId, origem, usuarioId });
}

/**
 * A pessoa só é ligada à conversa que ainda não tem: uma vez por conversa.
 *
 * @param {{ conversaId: string, pessoaId: string, origem: string, usuarioId?: string | null }} vinculo
 */
export function eventoPessoaVinculada({ conversaId, pessoaId, origem, usuarioId }) {
  const evento = EVENTOS_DA_CONVERSA.PESSOA_VINCULADA;

  return montar(evento, `${evento}:${conversaId}`, { conversaId, pessoaId, origem, usuarioId });
}

/**
 * @param {{ conversaId: string, intencao: string }} intencao
 */
export function eventoIntencaoDefinida({ conversaId, intencao }) {
  return montar(EVENTOS_DA_CONVERSA.INTENCAO_DEFINIDA, null, { conversaId, intencao });
}

/**
 * A ferramenta do bot executou (S2-A01, C13). Uma vez por chamada.
 *
 * @param {{ conversaId: string, chamadaId: string, ferramenta: string,
 *   aprovadaPor?: string | null }} execucao
 */
export function eventoFerramentaExecutada({ conversaId, chamadaId, ferramenta, aprovadaPor }) {
  const evento = EVENTOS_DA_CONVERSA.FERRAMENTA_EXECUTADA;

  return montar(evento, `${evento}:${chamadaId}`, {
    conversaId,
    chamadaId,
    ferramenta,
    aprovadaPor,
  });
}

/**
 * Uma etiqueta do catálogo foi posta na conversa (S2-A07). Só quando o vínculo é novo: repetir
 * não publica de novo. Só o id da etiqueta, nunca o nome.
 *
 * @param {{ conversaId: string, etiquetaId: string, origem: string,
 *   usuarioId?: string | null }} etiquetagem
 */
export function eventoConversaEtiquetada({ conversaId, etiquetaId, origem, usuarioId }) {
  return montar(EVENTOS_DA_CONVERSA.ETIQUETADA, null, {
    conversaId,
    etiquetaId,
    origem,
    usuarioId,
  });
}

/**
 * Uma etiqueta foi tirada da conversa (S2-A07). Só quando o vínculo existia.
 *
 * @param {{ conversaId: string, etiquetaId: string, origem: string,
 *   usuarioId?: string | null }} remocao
 */
export function eventoEtiquetaRemovida({ conversaId, etiquetaId, origem, usuarioId }) {
  return montar(EVENTOS_DA_CONVERSA.ETIQUETA_REMOVIDA, null, {
    conversaId,
    etiquetaId,
    origem,
    usuarioId,
  });
}
