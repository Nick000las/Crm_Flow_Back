/**
 * @file Trava de afirmações comerciais (S2-AJ09), o passo da rodada: confere o texto que sairia
 * ao cliente (só o que já passou pelas regras de hoje: preço do C10, teto do S2-A10 e promessa
 * proibida do SEG-04, que seguem como estão) e, com violação, pede UMA regeneração ao modelo com
 * uma instrução fixa e a lista canônica do que violou (nunca o texto do cliente). Se a
 * regeneração também violar, a rodada transborda com `afirmacao_sem_fonte`. Sem violação, nada
 * muda: nenhuma chamada a mais. No modo observação (S2-A08) só registra. Não grava nada: a
 * auditoria vai em `fontes.travaComercial` da rodada, por quem chama.
 */
import { mensagensDoLaco } from '#modules/nucleo/atendimento/ferramentas/laco-de-leitura.js';

import { DECISOES_DO_BOT, PAPEIS_DA_IA } from '../constants.js';
import { interpretarDecisao } from '../decisao.js';
import { aplicarRegrasDeSaida } from '../regras/regras-de-resposta.js';
import { conferirVendas } from '../vendas/pedido.js';
import { conferirAfirmacoes, montarFontesDaTrava, temAfirmacaoComercial } from './afirmacoes.js';
import {
  INSTRUCAO_DA_REGENERACAO,
  INSTRUCAO_DA_REGENERACAO_FIM,
  LIMITES_DA_TRAVA,
  MOTIVO_AFIRMACAO_SEM_FONTE,
  RESULTADOS_DA_TRAVA,
  ROTULOS_DAS_REGRAS,
} from './constants.js';

/**
 * @typedef {import('./afirmacoes.js').Violacao} Violacao
 * @typedef {{ role: string, content: string }} MensagemDaIA
 * @typedef {{ semIA?: boolean, texto?: string, modelo?: string | null,
 *   custoCentavos?: number | null, tokens?: unknown }} RespostaDaIA
 * @typedef {{
 *   resultado: string, regeneracoes: number, violacoes: Violacao[],
 *   violacoesDaRegeneracao?: Violacao[], chamadasExtras: number,
 * }} AuditoriaDaTrava
 * @typedef {{ resposta: RespostaDaIA, transbordar: boolean, auditoria: AuditoriaDaTrava | null }}
 *   ResultadoDaTrava
 *
 * O que a rodada já leu: as entradas das regras de hoje e as fontes da trava.
 * @typedef {{
 *   contexto: any, catalogo: any[], historico: any[], campos: any[], pessoa: any, tags?: any[],
 *   tetoDeDesconto?: import('../vendas/preco.js').TetoDoTexto | null,
 *   primeiraResposta: boolean,
 *   documentos?: string[], orcamento?: string[], agendaDoCliente?: string | null,
 *   leituras?: import('#modules/nucleo/atendimento/ferramentas/laco-de-leitura.js').ResultadoDaLeitura[],
 *   textoDaPrimeira?: string,
 * }} RodadaDaTrava  `leituras`: o que o laço de leitura (S2-B05) devolveu ao modelo, com a
 *   primeira resposta (`textoDaPrimeira`); `documentos`: trechos ativos que foram ao modelo
 */

/**
 * As saídas das ferramentas que voltaram ao modelo nesta rodada (laço de leitura) e a agenda do
 * cliente: fontes de valor, prazo e data.
 *
 * @param {RodadaDaTrava} rodada
 * @returns {string[]}
 */
function saidasDeFerramentas(rodada) {
  const saidas = (rodada.leituras ?? []).flatMap((leitura) =>
    leitura?.situacao === 'executada' && leitura.saida !== undefined
      ? [JSON.stringify(leitura.saida) ?? '']
      : [],
  );

  return rodada.agendaDoCliente ? [...saidas, rodada.agendaDoCliente] : saidas;
}

/**
 * O pedido que gerou a resposta: com leitura no laço, as mensagens da segunda chamada.
 *
 * @param {MensagemDaIA[]} mensagens
 * @param {RodadaDaTrava} rodada
 */
function pedidoQueGerou(mensagens, rodada) {
  return rodada.leituras?.length
    ? mensagensDoLaco(mensagens, rodada.textoDaPrimeira ?? '', rodada.leituras)
    : mensagens;
}

/**
 * O texto do modelo que sairia ao cliente pelas regras de hoje; `null` se ele já não sai
 * (JSON inválido, transbordo, preço fora do catálogo, teto, promessa proibida): esses caminhos
 * seguem como estão e a trava não chama nada a mais.
 *
 * @param {string | undefined} textoDoModelo
 * @param {RodadaDaTrava} rodada
 * @returns {string | null}
 */
export function textoQueSairia(textoDoModelo, rodada) {
  const validada = interpretarDecisao(textoDoModelo);

  if (!validada || validada.decisao === DECISOES_DO_BOT.TRANSBORDAR || !validada.resposta) {
    return null;
  }

  const conferida = conferirVendas(validada, {
    texto: /** @type {string} */ (textoDoModelo),
    contexto: rodada.contexto,
    catalogo: rodada.catalogo,
    historico: rodada.historico,
    campos: rodada.campos,
    pessoa: rodada.pessoa,
    tags: rodada.tags,
    tetoDeDesconto: rodada.tetoDeDesconto,
  });

  if (conferida.decisao === DECISOES_DO_BOT.TRANSBORDAR) {
    return null;
  }

  const comRegras = aplicarRegrasDeSaida(validada, {
    contexto: rodada.contexto,
    catalogo: rodada.catalogo,
    primeiraResposta: rodada.primeiraResposta,
  });

  return comRegras.decisao === DECISOES_DO_BOT.TRANSBORDAR ? null : validada.resposta;
}

/**
 * A instrução fixa da regeneração, com a lista canônica do que violou.
 *
 * @param {Violacao[]} violacoes
 * @returns {MensagemDaIA}
 */
export function instrucaoDaRegeneracao(violacoes) {
  const itens = violacoes
    .slice(0, LIMITES_DA_TRAVA.VIOLACOES_LISTADAS)
    .map(
      (violacao) =>
        `- ${violacao.tipo}: ${violacao.trecho} (${ROTULOS_DAS_REGRAS[/** @type {keyof typeof ROTULOS_DAS_REGRAS} */ (violacao.regra)] ?? violacao.regra})`,
    );

  return {
    role: PAPEIS_DA_IA.SISTEMA,
    content: [INSTRUCAO_DA_REGENERACAO, ...itens, INSTRUCAO_DA_REGENERACAO_FIM].join('\n'),
  };
}

/** Soma o custo das duas chamadas (cada uma já medida no C6 por quem pede). */
function somarCusto(primeira, segunda) {
  if (primeira.custoCentavos === null || primeira.custoCentavos === undefined) {
    return segunda.custoCentavos ?? null;
  }

  return Number(primeira.custoCentavos) + Number(segunda.custoCentavos ?? 0);
}

/**
 * A trava na rodada. `pedir` é a mesma chamada à IA da rodada (medida no C6); `mensagens`, o
 * pedido da rodada (o laço de leitura, se houve, é refeito com `rodada.leituras`).
 *
 * @param {{
 *   resposta: RespostaDaIA, rodada: RodadaDaTrava, mensagens: MensagemDaIA[],
 *   pedir: (mensagens: MensagemDaIA[]) => Promise<RespostaDaIA>, observando?: boolean,
 * }} pedido
 * @returns {Promise<ResultadoDaTrava>}
 */
export async function travarAfirmacoes({ resposta, rodada, mensagens, pedir, observando = false }) {
  const livre = { resposta, transbordar: false, auditoria: null };
  const texto = resposta && !resposta.semIA ? textoQueSairia(resposta.texto, rodada) : null;

  if (!texto || !temAfirmacaoComercial(texto)) {
    return livre;
  }

  const fontes = montarFontesDaTrava({ ...rodada, ferramentas: saidasDeFerramentas(rodada) });
  const violacoes = conferirAfirmacoes(texto, fontes);

  if (violacoes.length === 0) {
    return livre;
  }

  if (observando) {
    return {
      resposta,
      transbordar: false,
      auditoria: {
        resultado: RESULTADOS_DA_TRAVA.OBSERVADA,
        regeneracoes: 0,
        violacoes,
        chamadasExtras: 0,
      },
    };
  }

  const regenerada = await pedir([
    ...pedidoQueGerou(mensagens, rodada),
    instrucaoDaRegeneracao(violacoes),
  ]);

  // A IA barrada pelo teto na regeneração: o texto com violação não sai; transborda.
  if (!regenerada || regenerada.semIA) {
    return {
      resposta,
      transbordar: true,
      auditoria: {
        resultado: RESULTADOS_DA_TRAVA.TRANSBORDO,
        regeneracoes: LIMITES_DA_TRAVA.REGENERACOES,
        violacoes,
        chamadasExtras: 0,
      },
    };
  }

  const final = { ...regenerada, custoCentavos: somarCusto(resposta, regenerada) };
  const textoNovo = textoQueSairia(regenerada.texto, rodada);
  const daRegeneracao = textoNovo ? conferirAfirmacoes(textoNovo, fontes) : [];
  const base = {
    regeneracoes: LIMITES_DA_TRAVA.REGENERACOES,
    violacoes,
    chamadasExtras: LIMITES_DA_TRAVA.REGENERACOES,
  };

  if (daRegeneracao.length > 0) {
    return {
      resposta: final,
      transbordar: true,
      auditoria: {
        ...base,
        resultado: RESULTADOS_DA_TRAVA.TRANSBORDO,
        violacoesDaRegeneracao: daRegeneracao,
      },
    };
  }

  return {
    resposta: final,
    transbordar: false,
    auditoria: { ...base, resultado: RESULTADOS_DA_TRAVA.REGENERADA },
  };
}

/**
 * A decisão da rodada depois da trava: com `transbordar`, transbordo silencioso (como o preço
 * fora do catálogo: o texto não sai e o cliente não recebe aviso); senão, a decisão de sempre.
 *
 * @template {{ decisao: string, resposta: string | null, motivo?: string }} D
 * @param {Pick<ResultadoDaTrava, 'transbordar'>} travada
 * @param {D} decidida
 * @returns {D | { decisao: string, resposta: null, motivo: string, avisarCliente: false }}
 */
export function comTravaComercial(travada, decidida) {
  return travada.transbordar
    ? {
        decisao: DECISOES_DO_BOT.TRANSBORDAR,
        resposta: null,
        motivo: MOTIVO_AFIRMACAO_SEM_FONTE,
        avisarCliente: false,
      }
    : decidida;
}
