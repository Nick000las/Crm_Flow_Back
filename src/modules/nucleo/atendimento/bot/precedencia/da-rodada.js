/**
 * @file A precedência entre fontes na rodada do bot (S2-AJ08): o ÚNICO ponto que, antes de chamar
 * a IA, junta os fatos de cada fonte que a rodada já leu (regra do dono, catálogo e orçamento,
 * rotina em andamento, trechos dos documentos), resolve a precedência e devolve o contexto já
 * resolvido: o conhecimento sem os trechos que divergem de fonte superior, as linhas do prompt
 * (uma por tipo com divergência), se a rodada transborda (`divergencia_de_fontes`) e a auditoria
 * (`rodadas_bot.fontes.precedencia`: fontes, vencedora, motivo e tipo; nunca texto de documento
 * nem do cliente). Sem divergência: tudo como antes (mesmo conhecimento, nenhuma linha, nenhuma
 * auditoria). Função pura.
 */
import {
  chaveDoTrecho,
  conhecimentoPorPrecedencia,
} from '#modules/nucleo/atendimento/conhecimento/busca-hibrida/busca-hibrida.publico.js';

import { estimarTokens } from '../politicas/prompt.js';
import { descricaoDoItemParaFontes } from '../vendas/catalogo.js';
import {
  ACOES_DA_PRECEDENCIA as A,
  FONTES,
  LIMITES_DA_PRECEDENCIA as L,
  ORDEM_DE_PRECEDENCIA,
  TIPOS_DE_AFIRMACAO,
} from './constants.js';
import { assuntoDoTexto, fatosDoTexto } from './fatos.js';
import { resolverPrecedencia } from './precedencia.js';
import { linhasDaPrecedencia } from './prompt.js';

/**
 * @typedef {import('./fatos.js').Fato} Fato
 * @typedef {{ fonte: string, ref: string, texto: string | null | undefined,
 *   nome?: Set<string> | null, assunto?: Set<string>, centavos?: number }} TextoDeFonte
 *   `centavos`: o preço estruturado do item do catálogo (vira fato direto, sem texto)
 * @typedef {{
 *   ordem: readonly string[], resultado: string, vencedoras: Record<string, string>,
 *   divergencias: {
 *     tipo: string, superior: { fonte: string, ref: string },
 *     inferior: { fonte: string, ref: string }, vencedora: string | null, acao: string,
 *     motivo: string, relevante: boolean, valores: { superior: string[], inferior: string },
 *   }[],
 *   trechosRetirados: string[], linhasNoPrompt: number, tokensNoPrompt: number,
 * }} AuditoriaDaPrecedencia
 * @typedef {{
 *   conhecimento: any, linhas: string[], transbordar: boolean,
 *   auditoria: AuditoriaDaPrecedencia | null,
 * }} PrecedenciaDaRodada
 */

// A porta da precedência para o orquestrador: um import só.
export { MOTIVO_DIVERGENCIA_DE_FONTES } from './constants.js';
export { comPrecedencia } from './prompt.js';

const PREFIXO_DO_DOCUMENTO = 'documento:';

/**
 * Os textos de cada fonte da rodada, na ordem de precedência. O cliente NÃO entra: ele nunca é
 * fonte de fato.
 *
 * @param {{
 *   contexto: { instrucoes?: string | null, faq?: { id?: string, pergunta: string,
 *     resposta: string }[], dadosFixos?: { id?: string, rotulo: string, valor: string }[] },
 *   catalogo: { id?: string, nome: string, descricao?: string | null,
 *     preco?: { centavos: number, aPartirDe?: boolean } | null }[],
 *   rotina?: { id: string, quandoUsar?: string, passos?: string,
 *     quandoTermina?: string | null, aoTerminar?: string } | null,
 *   trechos?: { documentoId: string, trechoId: string, texto: string }[],
 *   orcamento?: string[],
 * }} rodada
 * @returns {TextoDeFonte[]}
 */
export function textosDasFontes({
  contexto,
  catalogo,
  rotina = null,
  trechos = [],
  orcamento = [],
}) {
  const dono = [
    { fonte: FONTES.DONO, ref: 'instrucoes', texto: contexto?.instrucoes },
    ...(contexto?.faq ?? []).map((item, indice) => ({
      fonte: FONTES.DONO,
      ref: `faq:${item.id ?? indice}`,
      texto: item.resposta,
      assunto: assuntoDoTexto(item.pergunta),
    })),
    ...(contexto?.dadosFixos ?? []).map((dado, indice) => ({
      fonte: FONTES.DONO,
      ref: `dado:${dado.id ?? indice}`,
      texto: dado.valor,
      assunto: assuntoDoTexto(dado.rotulo),
    })),
  ];
  const doCatalogo = (catalogo ?? []).flatMap((item, indice) => {
    const ref = `catalogo:${item.id ?? indice}`;
    const nome = assuntoDoTexto(item.nome);
    // "A partir de" não é o preço do item: não compara (o documento pode citar uma variante).
    const preco =
      item.preco && !item.preco.aPartirDe
        ? [{ fonte: FONTES.CATALOGO, ref, texto: null, nome, centavos: item.preco.centavos }]
        : [];

    // S2-AJ02: a composição e o prazo estruturados entram como frases do catálogo.
    return [
      ...preco,
      { fonte: FONTES.CATALOGO, ref, texto: descricaoDoItemParaFontes(item), nome },
    ];
  });
  const doOrcamento = orcamento.map((texto) => ({
    fonte: FONTES.CATALOGO,
    ref: 'orcamento',
    texto,
  }));
  const daRotina = rotina
    ? [rotina.quandoUsar, rotina.passos, rotina.quandoTermina, rotina.aoTerminar].map((texto) => ({
        fonte: FONTES.ROTINA,
        ref: `rotina:${rotina.id}`,
        texto,
      }))
    : [];
  const dosDocumentos = (trechos ?? []).map((trecho) => ({
    fonte: FONTES.DOCUMENTO,
    ref: `${PREFIXO_DO_DOCUMENTO}${chaveDoTrecho(trecho)}`,
    texto: trecho.texto,
  }));

  return [...dono, ...doCatalogo, ...doOrcamento, ...daRotina, ...dosDocumentos];
}

/**
 * O preço estruturado do item (fato direto, com o nome do item como assunto obrigatório).
 *
 * @param {TextoDeFonte} texto
 * @returns {Fato}
 */
const precoDoCatalogo = (texto) => ({
  fonte: texto.fonte,
  ref: texto.ref,
  tipo: TIPOS_DE_AFIRMACAO.PRECO,
  assunto: new Set(),
  nome: texto.nome && texto.nome.size > 0 ? texto.nome : null,
  centavos: /** @type {number} */ (texto.centavos),
});

/**
 * Os fatos de todas as fontes, dentro do limite de caracteres da rodada (o que passa é ignorado:
 * só deixa de comparar, nunca autoriza nada).
 *
 * @param {TextoDeFonte[]} textos
 * @returns {Fato[]}
 */
export function fatosDasFontes(textos) {
  let sobra = L.CARACTERES_DA_RODADA;

  return textos.flatMap((texto) => {
    if (Number.isInteger(texto.centavos)) {
      return [precoDoCatalogo(texto)];
    }

    if (typeof texto.texto !== 'string' || !texto.texto.trim() || sobra <= 0) {
      return [];
    }

    const lido = texto.texto.slice(0, Math.min(L.CARACTERES_POR_TEXTO, sobra));

    sobra -= lido.length;

    return fatosDoTexto({ ...texto, texto: lido });
  });
}

/**
 * As chaves dos trechos de documento que perderam numa divergência (saem do prompt).
 *
 * @param {import('./precedencia.js').Divergencia[]} divergencias
 */
function trechosPerdedores(divergencias) {
  return new Set(
    divergencias
      .filter(
        (divergencia) =>
          divergencia.inferior === FONTES.DOCUMENTO &&
          divergencia.vencedora !== FONTES.DOCUMENTO &&
          divergencia.refs.inferior.startsWith(PREFIXO_DO_DOCUMENTO),
      )
      .map((divergencia) => divergencia.refs.inferior.slice(PREFIXO_DO_DOCUMENTO.length)),
  );
}

/**
 * A precedência da rodada, antes da IA. `textoDoCliente` só diz o assunto perguntado: nunca vira
 * fato e nunca muda a vencedora (teste de injeção).
 *
 * @param {{
 *   contexto: any, catalogo: any[], rotina?: any, orcamento?: string[],
 *   conhecimento: { bloco: string | null, fontes: any, trechos?: any[] },
 *   textoDoCliente?: string | null,
 * }} rodada
 * @returns {PrecedenciaDaRodada}
 */
export function precedenciaDaRodada({
  contexto,
  catalogo,
  rotina = null,
  orcamento = [],
  conhecimento,
  textoDoCliente = null,
}) {
  const fatos = fatosDasFontes(
    textosDasFontes({ contexto, catalogo, rotina, orcamento, trechos: conhecimento?.trechos }),
  );
  const resolucao = resolverPrecedencia({ fatos, pergunta: assuntoDoTexto(textoDoCliente) });

  if (!resolucao.acao) {
    return { conhecimento, linhas: [], transbordar: false, auditoria: null };
  }

  const retirados = trechosPerdedores(resolucao.divergencias);
  const transbordar = resolucao.acao === A.TRANSBORDAR;
  const linhas = transbordar ? [] : linhasDaPrecedencia(resolucao);

  return {
    conhecimento: conhecimentoPorPrecedencia(conhecimento, retirados),
    linhas,
    transbordar,
    auditoria: {
      ordem: ORDEM_DE_PRECEDENCIA,
      resultado: resolucao.acao,
      vencedoras: resolucao.vencedoras,
      divergencias: resolucao.divergencias.map((divergencia) => ({
        tipo: divergencia.tipo,
        superior: { fonte: divergencia.superior, ref: divergencia.refs.superior },
        inferior: { fonte: divergencia.inferior, ref: divergencia.refs.inferior },
        vencedora: divergencia.vencedora,
        acao: divergencia.acao,
        motivo: divergencia.motivo,
        relevante: divergencia.relevante,
        valores: divergencia.valores,
      })),
      trechosRetirados: [...retirados],
      linhasNoPrompt: linhas.length,
      tokensNoPrompt: linhas.length > 0 ? estimarTokens(`\n\n${linhas.join('\n')}`) : 0,
    },
  };
}
