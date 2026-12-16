/**
 * @file A fonte de uma resposta do bot para o atendente (S2-C04): a partir de
 * `rodadas_bot.fontes`, monta de onde veio a resposta (documentos com título e página, rotina,
 * regras do dono, FAQ, dados fixos e catálogo), só com títulos, ids e códigos. Único texto de
 * documento: um trecho curto (200 caracteres), mascarado pelo C11. Função pura, sem banco.
 * @layer service
 */
import { mascararDadosSensiveis } from '../protecao/mascarar.js';
import { LIMITES_DA_AUDITORIA } from './constants.js';

/**
 * @typedef {{ trechoId: string, documentoId: string, pontuacao: number }} TrechoUsado
 * @typedef {{ trechoId: string, documentoId: string, documento: string | null,
 *   pagina: number | null, texto: string | null }} TrechoLido
 */

/** @param {unknown} texto */
const titulo = (texto) => String(texto ?? '').slice(0, LIMITES_DA_AUDITORIA.TITULO_DA_FONTE);

/**
 * O trecho de exibição: 200 caracteres do texto, com dados sensíveis mascarados. Nunca o texto
 * inteiro, mesmo que o trecho seja curto (o restante continua na base).
 *
 * @param {string | null} texto
 * @returns {string | null}
 */
export function trechoParaExibir(texto) {
  if (typeof texto !== 'string' || texto.length === 0) {
    return null;
  }

  return mascararDadosSensiveis(texto.slice(0, LIMITES_DA_AUDITORIA.TRECHO_DA_FONTE));
}

/**
 * Os trechos que a rodada usou (ids e pontuação), tirados de `fontes.conhecimento`.
 *
 * @param {{ conhecimento?: { trechos?: TrechoUsado[] } } | null | undefined} fontes
 * @returns {string[]} ids dos trechos, sem repetir
 */
export function trechoIdsDaFonte(fontes) {
  const trechos = fontes?.conhecimento?.trechos ?? [];

  return [...new Set(trechos.map((trecho) => trecho.trechoId))];
}

/**
 * Agrupa os trechos usados por documento: título, páginas, a melhor pontuação e um trecho curto
 * (o de maior pontuação). Trecho que não existe mais na base (documento reprocessado ou apagado)
 * sai com `disponivel: false`, sem título.
 *
 * @param {TrechoUsado[]} usados
 * @param {Map<string, TrechoLido>} lidos  por `trechoId`
 */
function documentosDaFonte(usados, lidos) {
  const porDocumento = new Map();

  for (const usado of usados) {
    const lido = lidos.get(usado.trechoId) ?? null;
    const documentoId = lido?.documentoId ?? usado.documentoId;
    const atual = porDocumento.get(documentoId) ?? {
      documentoId,
      titulo: lido?.documento ? titulo(lido.documento) : null,
      disponivel: false,
      paginas: [],
      pontuacao: -Infinity,
      trecho: null,
    };

    if (lido) {
      atual.disponivel = true;
      atual.titulo = titulo(lido.documento);

      if (lido.pagina !== null && !atual.paginas.includes(lido.pagina)) {
        atual.paginas.push(lido.pagina);
      }
    }

    if (usado.pontuacao > atual.pontuacao) {
      atual.pontuacao = usado.pontuacao;

      atual.trecho = lido
        ? { trechoId: usado.trechoId, pagina: lido.pagina, texto: trechoParaExibir(lido.texto) }
        : null;
    }

    porDocumento.set(documentoId, atual);
  }

  return [...porDocumento.values()]
    .map((documento) => ({
      ...documento,
      paginas: [...documento.paginas].sort((a, b) => a - b),
      pontuacao: Number.isFinite(documento.pontuacao) ? documento.pontuacao : null,
    }))
    .sort((a, b) => (b.pontuacao ?? -1) - (a.pontuacao ?? -1));
}

/**
 * A trava comercial da rodada (S2-AJ09) para o atendente: como terminou e o que a primeira
 * versão citava sem fonte, só em forma canônica (valor, prazo, termo), nunca o texto do cliente.
 * Cada trecho passa pelo corte e pela máscara do C11.
 *
 * @param {Record<string, any> | null | undefined} trava  `fontes.travaComercial`
 */
export function resumoDaTrava(trava) {
  if (!trava) {
    return null;
  }

  return {
    resultado: trava.resultado ?? null,
    regeneracoes: trava.regeneracoes ?? 0,
    violacoes: (trava.violacoes ?? []).map((violacao) => ({
      tipo: violacao.tipo ?? null,
      regra: violacao.regra ?? null,
      trecho: trechoParaExibir(violacao.trecho ?? ''),
    })),
  };
}

/**
 * A visão da fonte da mensagem do bot.
 *
 * @param {{ rodadaId: string, criadaEm: Date | string, mensagemId: string,
 *   fontes: Record<string, any> | null }} rodada
 * @param {TrechoLido[]} trechosLidos  o que a base ainda tem dos trechos usados
 */
export function montarFonteDaResposta(rodada, trechosLidos) {
  const fontes = rodada.fontes ?? {};
  const usados = fontes.conhecimento?.trechos ?? [];
  const lidos = new Map(trechosLidos.map((trecho) => [trecho.trechoId, trecho]));
  const rotina = fontes.rotina ?? null;

  return {
    mensagemId: rodada.mensagemId,
    rodadaId: rodada.rodadaId,
    criadaEm: new Date(rodada.criadaEm).toISOString(),
    documentos: documentosDaFonte(usados, lidos),
    rotina: rotina
      ? {
          id: rotina.id ?? null,
          titulo: titulo(rotina.titulo),
          versao: rotina.versao ?? null,
          situacao: rotina.situacao ?? null,
          motivoDaSaida: rotina.motivoDaSaida ?? null,
        }
      : null,
    selecaoDeRotina: fontes.selecaoDeRotina
      ? { motivo: fontes.selecaoDeRotina.motivo ?? null }
      : null,
    regrasDoDono: { instrucoes: Boolean(fontes.instrucoes) },
    faq: (fontes.faq ?? []).map((item) => ({ id: item.id ?? null, titulo: titulo(item.titulo) })),
    dadosFixos: (fontes.dadosFixos ?? []).map((item) => ({
      id: item.id ?? null,
      titulo: titulo(item.titulo),
    })),
    catalogo: (fontes.catalogo ?? []).map((item) => ({
      id: item.id ?? null,
      titulo: titulo(item.titulo),
    })),
    // S2-AJ09: a mensagem saiu depois de refeita (ou no modo observação): o que a trava barrou.
    travaComercial: resumoDaTrava(fontes.travaComercial),
  };
}
