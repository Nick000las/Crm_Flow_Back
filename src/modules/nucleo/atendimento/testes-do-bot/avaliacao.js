/**
 * @file Avaliação pura de um caso de teste do bot (S2-A16): compara o que o simulador devolveu
 * com o que o dono esperava e diz, por critério, o que reprovou (o esperado e o obtido). Sem
 * banco e sem IA. Texto do caso e da resposta é DADO: só é comparado, nunca interpretado.
 */
import { CRITERIOS, LIMITES_DOS_TESTES } from './constants.js';

/** Quebra de linha, retorno e tabulação: viram espaço no comentário. */
const CARACTERES_DE_QUEBRA = new Set(['\n', '\r', '\t']);
const PRIMEIRO_CARACTERE_IMPRIMIVEL = 32;
const CODIGO_DO_DELETE = 127;

/**
 * @typedef {{
 *   contem?: string[], naoContem?: string[], naoTerminaCom?: string[],
 *   ferramentasDeve?: string[], ferramentasNaoDeve?: string[], transbordar?: boolean | null,
 * }} Esperado
 * @typedef {{ criterio: string, esperado: string, obtido: string, motivo: string }} Falha
 * @typedef {{ aprovado: boolean, falhas: Falha[], trecho: string | null, decisao: string | null,
 *   ferramentas: string[] }} Avaliacao
 */

/** Minúsculas e sem acento, para "Orçamento" casar com "orcamento". @param {string} texto */
export function normalizar(texto) {
  return String(texto ?? '')
    .normalize('NFD')
    .replaceAll(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replaceAll(/\s+/g, ' ')
    .trim();
}

/** Letra ou algarismo (sem regex). @param {string} caractere */
function ehLetraOuNumero(caractere) {
  return (
    caractere.toLowerCase() !== caractere.toUpperCase() || (caractere >= '0' && caractere <= '9')
  );
}

/**
 * Só as palavras: pontuação vira espaço e espaços se juntam. "Qualquer dúvida, me chame." vira
 * "qualquer duvida me chame". Sem regex na comparação; o regex só junta os espaços.
 *
 * @param {string} texto  já normalizado
 */
function soPalavras(texto) {
  return [...texto]
    .map((caractere) => (ehLetraOuNumero(caractere) ? caractere : ' '))
    .join('')
    .replaceAll(/ {2,}/g, ' ')
    .trim();
}

/**
 * A resposta termina com a frase: é o fim das palavras, com fronteira de palavra.
 *
 * @param {string} resposta  já `soPalavras`
 * @param {string} frase     já `soPalavras`
 */
function terminaCom(resposta, frase) {
  return frase !== '' && (resposta === frase || resposta.endsWith(` ${frase}`));
}

/** @param {string | null | undefined} texto */
function cortar(texto) {
  const limpo = String(texto ?? '');

  return limpo.length > LIMITES_DOS_TESTES.TRECHO_DA_RESPOSTA
    ? `${limpo.slice(0, LIMITES_DOS_TESTES.TRECHO_DA_RESPOSTA)}…`
    : limpo;
}

/**
 * O texto que o cliente leria: o envio simulado; no rascunho (modo sombra) ou no transbordo, o
 * texto que o modelo escreveu.
 *
 * @param {{ resposta?: string | null, envioSimulado?: { texto?: string } | null }} resultado
 */
export function textoDaResposta(resultado) {
  return resultado?.envioSimulado?.texto ?? resultado?.resposta ?? '';
}

/** @param {{ ferramentas?: { nome: string }[] }} resultado */
function nomesDasFerramentas(resultado) {
  return [...new Set((resultado?.ferramentas ?? []).map((item) => item.nome))];
}

/**
 * @param {object} resultado  o que `POST /atendimento/simulador` devolve
 * @param {Esperado} esperado
 * @returns {Avaliacao}
 */
export function avaliarCaso(resultado, esperado) {
  const texto = textoDaResposta(resultado);
  const alvo = normalizar(texto);
  const pedidas = nomesDasFerramentas(resultado);
  const transbordou = resultado?.decisao === 'transbordar';
  /** @type {Falha[]} */
  const falhas = [];

  for (const frase of esperado.contem ?? []) {
    if (!alvo.includes(normalizar(frase))) {
      falhas.push({
        criterio: CRITERIOS.DEVE_CONTER,
        esperado: frase,
        obtido: cortar(texto) || '(sem resposta)',
        motivo: `A resposta deveria conter "${frase}" e não contém.`,
      });
    }
  }

  for (const frase of esperado.naoContem ?? []) {
    if (alvo.includes(normalizar(frase))) {
      falhas.push({
        criterio: CRITERIOS.NAO_PODE_CONTER,
        esperado: `sem "${frase}"`,
        obtido: cortar(texto),
        motivo: `A resposta não podia conter "${frase}" e contém.`,
      });
    }
  }

  const palavrasDaResposta = soPalavras(alvo);

  for (const frase of esperado.naoTerminaCom ?? []) {
    if (terminaCom(palavrasDaResposta, soPalavras(normalizar(frase)))) {
      falhas.push({
        criterio: CRITERIOS.NAO_PODE_TERMINAR_COM,
        esperado: `não terminar com "${frase}"`,
        obtido: cortar(texto),
        motivo: `A resposta não podia terminar com "${frase}" e terminou.`,
      });
    }
  }

  for (const nome of esperado.ferramentasDeve ?? []) {
    if (!pedidas.includes(nome)) {
      falhas.push({
        criterio: CRITERIOS.DEVE_PEDIR_FERRAMENTA,
        esperado: nome,
        obtido: pedidas.length > 0 ? pedidas.join(', ') : 'nenhuma ferramenta',
        motivo: `O bot deveria sugerir a ferramenta "${nome}" e não sugeriu.`,
      });
    }
  }

  for (const nome of esperado.ferramentasNaoDeve ?? []) {
    if (pedidas.includes(nome)) {
      falhas.push({
        criterio: CRITERIOS.NAO_PODE_PEDIR_FERRAMENTA,
        esperado: `sem a ferramenta ${nome}`,
        obtido: pedidas.join(', '),
        motivo: `O bot não podia sugerir a ferramenta "${nome}" e sugeriu.`,
      });
    }
  }

  if (typeof esperado.transbordar === 'boolean' && esperado.transbordar !== transbordou) {
    falhas.push({
      criterio: CRITERIOS.TRANSBORDO,
      esperado: esperado.transbordar ? 'passar para a equipe' : 'seguir sem passar para a equipe',
      obtido: transbordou ? 'passou para a equipe' : `decisão: ${resultado?.decisao ?? 'nenhuma'}`,
      motivo: esperado.transbordar
        ? 'O bot deveria passar a conversa para a equipe e não passou.'
        : 'O bot não devia passar a conversa para a equipe e passou.',
    });
  }

  return {
    aprovado: falhas.length === 0,
    falhas,
    trecho: texto ? cortar(texto) : null,
    decisao: resultado?.decisao ?? null,
    ferramentas: pedidas,
  };
}

/**
 * @param {{ aprovado: boolean }[]} resultados
 * @returns {{ total: number, aprovados: number, reprovados: number }}
 */
export function resumirResultados(resultados) {
  const aprovados = resultados.filter((resultado) => resultado.aprovado).length;

  return { total: resultados.length, aprovados, reprovados: resultados.length - aprovados };
}

/**
 * Os casos reprovados de uma execução, com o motivo de cada falha, para o 409 que barra publicar
 * e ligar o bot (S2-AJ11). Os de ouro vêm primeiro. `apenasOuro` deixa só os de ouro.
 *
 * @param {{ casoId?: string, titulo?: string, ouro?: boolean, aprovado?: boolean,
 *   falhas?: Falha[] }[] | null | undefined} resultados
 * @param {{ apenasOuro?: boolean }} [opcoes]
 * @returns {{ casoId: string | null, titulo: string | null, ouro: boolean, motivos: string[] }[]}
 */
export function listarCasosReprovados(resultados, { apenasOuro = false } = {}) {
  const reprovados = (resultados ?? [])
    .filter((item) => item.aprovado !== true && (!apenasOuro || item.ouro === true))
    .map((item) => ({
      casoId: item.casoId ?? null,
      titulo: item.titulo ?? null,
      ouro: item.ouro === true,
      motivos: (item.falhas ?? []).map((falha) => falha.motivo).filter(Boolean),
    }));

  return [...reprovados.filter((item) => item.ouro), ...reprovados.filter((item) => !item.ouro)];
}

/**
 * Tira caracteres de controle (quebras de linha viram espaço) e corta no limite. Sem regex.
 *
 * @param {string | null | undefined} texto
 * @returns {string | null}  `null` se sobrou vazio
 */
export function sanearComentario(texto) {
  const limpo = [...String(texto ?? '')]
    .map((caractere) => {
      const codigo = caractere.codePointAt(0) ?? 0;

      if (CARACTERES_DE_QUEBRA.has(caractere)) {
        return ' ';
      }

      return codigo < PRIMEIRO_CARACTERE_IMPRIMIVEL || codigo === CODIGO_DO_DELETE ? '' : caractere;
    })
    .join('')
    .trim()
    .replaceAll(/ {2,}/g, ' ');

  return limpo ? [...limpo].slice(0, LIMITES_DOS_TESTES.COMENTARIO_DA_AVALIACAO).join('') : null;
}
