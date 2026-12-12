/**
 * @file Por que o bot respondeu isso, na rodada simulada (S2-AJ06): o mesmo resumo de fontes que o
 * atendente vê no "Ver fonte" (S2-C04), montado a partir da auditoria da rodada de teste, que NÃO é
 * gravada. Acrescenta a precedência entre fontes (S2-AJ08) e a trava comercial (S2-AJ09) quando
 * houve. Só títulos, ids, códigos e trechos curtos mascarados (C11, 200 caracteres). Função pura.
 * @layer service
 */
import { LIMITES_DA_AUDITORIA } from '../auditoria/constants.js';
import { montarFonteDaResposta, trechoParaExibir } from '../auditoria/fonte-da-resposta.js';

/** @param {unknown} texto */
const titulo = (texto) => String(texto ?? '').slice(0, LIMITES_DA_AUDITORIA.TITULO_DA_FONTE);

/** @param {any} lado */
const ladoDaFonte = (lado) => ({ fonte: lado?.fonte ?? null, ref: titulo(lado?.ref) });

/**
 * Só o que ajuda o dono a entender: resultado, quem venceu e o motivo de cada divergência. Os
 * valores canônicos (R$, prazos) vêm da base do dono, não do cliente.
 *
 * @param {Record<string, any> | null | undefined} precedencia
 */
function resumoDaPrecedencia(precedencia) {
  if (!precedencia) {
    return null;
  }

  return {
    resultado: precedencia.resultado ?? null,
    divergencias: (precedencia.divergencias ?? []).map((divergencia) => ({
      tipo: divergencia.tipo ?? null,
      superior: ladoDaFonte(divergencia.superior),
      inferior: ladoDaFonte(divergencia.inferior),
      vencedora: divergencia.vencedora ?? null,
      acao: divergencia.acao ?? null,
      motivo: divergencia.motivo ?? null,
      relevante: Boolean(divergencia.relevante),
    })),
  };
}

/** @param {{ tipo?: string, trecho?: string, regra?: string }[] | undefined} violacoes */
const violacoesParaExibir = (violacoes) =>
  (violacoes ?? []).map((violacao) => ({
    tipo: violacao.tipo ?? null,
    regra: violacao.regra ?? null,
    trecho: trechoParaExibir(violacao.trecho ?? ''),
  }));

/** @param {Record<string, any> | null | undefined} trava */
function resumoDaTrava(trava) {
  if (!trava) {
    return null;
  }

  return {
    resultado: trava.resultado ?? null,
    regeneracoes: trava.regeneracoes ?? 0,
    violacoes: violacoesParaExibir(trava.violacoes),
  };
}

/**
 * @param {Record<string, any> | null | undefined} fontes  `fontes` da rodada simulada
 * @param {import('../auditoria/fonte-da-resposta.js').TrechoLido[]} [trechosLidos]
 */
export function montarFonteDaSimulacao(fontes, trechosLidos = []) {
  const base = montarFonteDaResposta(
    { rodadaId: '', mensagemId: '', criadaEm: new Date(0), fontes: fontes ?? {} },
    trechosLidos,
  );
  const { documentos, rotina, selecaoDeRotina, regrasDoDono, faq, dadosFixos, catalogo } = base;

  return {
    documentos,
    rotina,
    selecaoDeRotina,
    regrasDoDono,
    faq,
    dadosFixos,
    catalogo,
    precedencia: resumoDaPrecedencia(fontes?.precedencia),
    travaComercial: resumoDaTrava(fontes?.travaComercial),
  };
}
