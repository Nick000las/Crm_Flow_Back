/**
 * @file Decide se a rodada do bot deixou uma pergunta sem resposta por falta de conteúdo
 * (S2-C06). Função pura. Conta só quando TODAS valem: a busca na base rodou e não achou trecho,
 * a pergunta não é trivial (saudação, "ok", agradecimento) e o bot sinalizou a falta: transbordo
 * com `motivo: sem_informacao` ou `"sem_conteudo": true` no JSON da decisão. O texto do cliente é
 * DADO: só vira texto mascarado, nunca instrução.
 */
import { MODOS_DA_BUSCA } from '../busca-hibrida/constants.js';
import { normalizarPergunta, perguntaTrivial } from '../busca-hibrida/consulta.js';
import { termosDoAssunto } from './agrupamento.js';
import { MOTIVOS_DE_NAO_REGISTRAR as NAO, SINAIS_DA_LACUNA as SINAIS } from './constants.js';
import { mascararPergunta } from './mascaramento.js';

const DECISAO_TRANSBORDAR = 'transbordar';

/**
 * `"sem_conteudo": true` no JSON do modelo. Só o booleano `true` vale (nada de texto livre);
 * ausente, ilegível ou outro valor: `false`.
 *
 * @param {unknown} texto  o JSON do modelo, com ou sem cerca de código
 * @returns {boolean}
 */
export function lerSemConteudo(texto) {
  if (typeof texto !== 'string') {
    return false;
  }

  try {
    const lido = JSON.parse(texto.trim().replace(/^```(?:json)?|```$/giu, ''));

    return lido?.sem_conteudo === true;
  } catch {
    return false;
  }
}

/**
 * @typedef {{ registrar: false, motivo: string }
 *   | { registrar: true, sinal: string, pergunta: string, termos: string[] }} DecisaoDaLacuna
 */

/**
 * @param {{ texto: unknown, decisao?: string | null, motivo?: string | null,
 *   fontes?: { conhecimento?: { modo?: string, trechos?: unknown[] } | null } | null,
 *   semConteudo?: boolean }} rodada
 * @returns {DecisaoDaLacuna}
 */
export function decidirLacuna({ texto, decisao, motivo, fontes, semConteudo }) {
  const busca = fontes?.conhecimento;

  if (!busca || busca.modo === MODOS_DA_BUSCA.PULADA) {
    return { registrar: false, motivo: NAO.SEM_BUSCA };
  }

  if (Array.isArray(busca.trechos) && busca.trechos.length > 0) {
    return { registrar: false, motivo: NAO.ACHOU_TRECHO };
  }

  if (perguntaTrivial(normalizarPergunta(texto))) {
    return { registrar: false, motivo: NAO.PERGUNTA_TRIVIAL };
  }

  const sinal =
    decisao === DECISAO_TRANSBORDAR && motivo === SINAIS.SEM_INFORMACAO
      ? SINAIS.SEM_INFORMACAO
      : semConteudo === true
        ? SINAIS.SEM_CONTEUDO
        : null;

  if (!sinal) {
    return { registrar: false, motivo: NAO.SEM_SINAL };
  }

  const pergunta = mascararPergunta(texto);
  const termos = termosDoAssunto(pergunta);

  // O mascaramento pode ter esvaziado a pergunta (só dado pessoal): nada a sugerir.
  if (!pergunta || termos.length === 0) {
    return { registrar: false, motivo: NAO.PERGUNTA_TRIVIAL };
  }

  return { registrar: true, sinal, pergunta, termos };
}
