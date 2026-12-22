/**
 * @file Regras puras da qualidade do número (S3-D04): leitura tolerante do webhook
 * `phone_number_quality_update`, o nível de pausa que a qualidade e os erros pedem, a pausa efetiva
 * com a retomada manual e o que cada tipo de envio automático respeita.
 */
import {
  CAMPO_DA_QUALIDADE_DO_NUMERO,
  NIVEIS_DE_PAUSA,
  ORDEM_DOS_NIVEIS,
  QUALIDADE_DO_EVENTO_ANTIGO,
  QUALIDADES,
  TAXA_DE_ERRO,
  TIPOS_DE_ENVIO_AUTOMATICO,
} from './constants.js';

const MS_POR_SEGUNDO = 1_000;
/** Ids da Meta: só dígitos. Telefone: 8 a 20 dígitos depois de limpo. */
const SO_DIGITOS = /^\d{1,30}$/;
const TELEFONE_MIN = 8;
const TELEFONE_MAX = 20;
/** `event` e `TIER_*`: maiúsculas e sublinhado, curtos (vão para o banco e para o log). */
const CODIGO_DA_META = /^[A-Z][A-Z0-9_]{0,29}$/;

/** @param {unknown} valor */
const comoId = (valor) =>
  (typeof valor === 'string' || Number.isSafeInteger(valor)) && SO_DIGITOS.test(String(valor))
    ? String(valor)
    : null;

/** @param {unknown} valor */
const comoCodigo = (valor) =>
  typeof valor === 'string' && CODIGO_DA_META.test(valor) ? valor : null;

/**
 * Só os dígitos de um telefone; `null` fora do tamanho.
 *
 * @param {unknown} valor
 */
export function digitosDoTelefone(valor) {
  if (typeof valor !== 'string' && !Number.isSafeInteger(valor)) {
    return null;
  }

  const digitos = String(valor).replace(/\D/g, '');

  return digitos.length >= TELEFONE_MIN && digitos.length <= TELEFONE_MAX ? digitos : null;
}

/**
 * Os eventos de qualidade de uma notificação da Meta, com a WABA (`entry[].id`) e a hora
 * (`entry[].time`). Não valida nada além de ser objeto: a validação é do worker.
 *
 * @param {any} notificacao
 * @param {number} recebidoEm
 * @returns {{ wabaId: unknown, eventoEm: unknown, recebidoEm: number, value: object }[]}
 */
export function eventosDeQualidade(notificacao, recebidoEm) {
  const entradas = Array.isArray(notificacao?.entry) ? notificacao.entry : [];

  return entradas.flatMap((entrada) =>
    (Array.isArray(entrada?.changes) ? entrada.changes : [])
      .filter(
        (mudanca) =>
          mudanca?.field === CAMPO_DA_QUALIDADE_DO_NUMERO &&
          mudanca.value !== null &&
          typeof mudanca.value === 'object' &&
          !Array.isArray(mudanca.value),
      )
      .map((mudanca) => ({
        wabaId: entrada?.id,
        eventoEm: entrada?.time,
        recebidoEm,
        value: mudanca.value,
      })),
  );
}

/**
 * O job do webhook já validado; `null` se faltar a WABA, o telefone ou a hora. Campos de formato
 * inesperado viram `null` (o resto segue). O formato atual (referência da Meta):
 * `{ display_phone_number, event, current_limit?, old_limit?, max_daily_conversations_per_business? }`.
 *
 * @param {{ wabaId?: unknown, eventoEm?: unknown, recebidoEm?: unknown, value?: any }} dados
 * @returns {{ wabaId: string, telefone: string, evento: string | null, limite: string | null,
 *   qualidadeDoEvento: string | null, eventoEm: Date } | null}
 */
export function lerEventoDeQualidade(dados) {
  const wabaId = comoId(dados?.wabaId);
  const telefone = digitosDoTelefone(dados?.value?.display_phone_number);

  if (!wabaId || !telefone) {
    return null;
  }

  const segundos = Number(dados.eventoEm);
  const recebido = Number(dados.recebidoEm);
  const ms = Number.isFinite(segundos) && segundos > 0 ? segundos * MS_POR_SEGUNDO : recebido;
  const eventoEm = new Date(Number.isFinite(ms) ? ms : Number.NaN);

  if (Number.isNaN(eventoEm.getTime())) {
    return null;
  }

  const evento = comoCodigo(dados.value.event);
  const limite =
    comoCodigo(dados.value.max_daily_conversations_per_business) ??
    comoCodigo(dados.value.current_limit);

  return {
    wabaId,
    telefone,
    evento,
    limite,
    qualidadeDoEvento: evento ? (QUALIDADE_DO_EVENTO_ANTIGO[evento] ?? null) : null,
    eventoEm,
  };
}

/**
 * `quality_rating` da Graph → nossa qualidade (`NA` e o resto viram `UNKNOWN`).
 *
 * @param {unknown} valor
 */
export function qualidadeDaGraph(valor) {
  const texto = typeof valor === 'string' ? valor.toUpperCase() : '';

  return [QUALIDADES.VERDE, QUALIDADES.AMARELO, QUALIDADES.VERMELHO].includes(texto)
    ? texto
    : QUALIDADES.DESCONHECIDA;
}

/**
 * Os erros das últimas 24 h passam do aceitável?
 *
 * @param {{ envios: number, recusas: number, bloqueios: number }} contagem
 */
export function errosAltos({ envios, recusas, bloqueios }) {
  if (bloqueios >= TAXA_DE_ERRO.BLOQUEIOS_MAX) {
    return true;
  }

  return envios >= TAXA_DE_ERRO.MINIMO_DE_ENVIOS && recusas / envios >= TAXA_DE_ERRO.PROPORCAO_MAX;
}

/**
 * A pausa que os sinais pedem: vermelho → total; amarelo ou erros altos → parcial.
 *
 * @param {{ qualidade: string, errosAltos: boolean }} sinais
 */
export function nivelDosSinais({ qualidade, errosAltos: erros }) {
  if (qualidade === QUALIDADES.VERMELHO) {
    return NIVEIS_DE_PAUSA.TOTAL;
  }

  return qualidade === QUALIDADES.AMARELO || erros
    ? NIVEIS_DE_PAUSA.PARCIAL
    : NIVEIS_DE_PAUSA.NENHUMA;
}

/** @param {string | null | undefined} nivel */
const ordem = (nivel) => Math.max(0, ORDEM_DOS_NIVEIS.indexOf(nivel ?? NIVEIS_DE_PAUSA.NENHUMA));

/**
 * A pausa que vale: o nível, a não ser que o DONO tenha liberado até ele (ou acima).
 *
 * @param {{ nivel: string, liberadoAte: string | null }} estado
 */
export function pausaEfetiva({ nivel, liberadoAte }) {
  return ordem(nivel) > ordem(liberadoAte) ? nivel : NIVEIS_DE_PAUSA.NENHUMA;
}

/**
 * A liberação manual depois de um novo nível: voltar a `nenhuma` a apaga (próxima queda pausa de
 * novo); piorar acima dela a mantém, mas ela deixa de valer (a pausa efetiva volta).
 *
 * @param {string} nivel
 * @param {string | null} liberadoAte
 */
export function liberacaoDepoisDe(nivel, liberadoAte) {
  return nivel === NIVEIS_DE_PAUSA.NENHUMA ? null : liberadoAte;
}

/**
 * O envio automático deste tipo para nesta pausa?
 *
 * @param {string} pausa  a pausa efetiva
 * @param {{ tipo: string, janelaAberta?: boolean }} envio
 */
export function pausaBarra(pausa, { tipo, janelaAberta = false }) {
  if (pausa === NIVEIS_DE_PAUSA.NENHUMA) {
    return false;
  }

  if (tipo === TIPOS_DE_ENVIO_AUTOMATICO.LEMBRETE) {
    return pausa === NIVEIS_DE_PAUSA.TOTAL && !janelaAberta;
  }

  return true;
}
