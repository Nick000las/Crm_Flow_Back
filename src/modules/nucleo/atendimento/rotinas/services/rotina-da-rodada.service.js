/**
 * @file Rotinas na rodada do bot (S2-A02, RESP-05, com a entrada do S2-A03 e a saída do AJ07): lê
 * as rotinas ativas e a rotina em andamento na conversa, conduz a consulta à IA (lista curta em
 * toda rodada; o detalhe só da rotina carregada, recarregado uma vez quando o modelo entra numa
 * rotina nova), decide a situação e a saída da rotina e grava a auditoria de uso (C6). Sem
 * rotina ativa, nada muda na rodada.
 * @layer service
 */
import { DECISOES_DO_BOT } from '#modules/nucleo/atendimento/bot/constants.js';

import {
  lerUsoRecente,
  listarRotinasAtivas,
  registrarUsoDaRotina,
} from '../adapters/rotinas.repository.js';
import {
  LIMITES_DAS_ROTINAS,
  MOTIVO_ROTINA_CONCLUIDA,
  PREFIXO_DO_LOG,
  SITUACOES_DA_ROTINA,
  SITUACOES_DO_MODELO,
  SITUACOES_EM_ANDAMENTO,
} from '../constants.js';
import { comCodigos, lerEscolhaDaRotina, rotinaDaEscolha, situacaoDaRotina } from '../prompt.js';

/**
 * Regras:
 *
 * - Toda rodada com rotina ativa leva a lista curta (código, título e quando usar). O detalhe
 *   (passo a passo, quando termina, ferramentas) vai só da rotina em andamento na conversa.
 * - O modelo indica a rotina na decisão (`"rotina": { codigo, situacao }`). Se entrou numa rotina
 *   que não estava carregada, a rodada pede de novo à IA uma vez, já com o detalhe dela: no
 *   máximo duas chamadas por rodada, as duas medidas no C6; o custo da rodada é a soma.
 * - Com rotina carregada, o modelo só vê as ferramentas dela (interseção com as liberadas) e o
 *   motor recusa pedido fora dela; a autonomia é a menor entre rotina, tenant e modo (C13).
 * - Saída (AJ07): `concluida`, `saiu` (mudou de assunto), transbordo, ou mais rodadas seguidas
 *   do que `TURNOS_SEM_SAIR`. Rotina desativada ou apagada sai sozinha (não está entre as
 *   ativas). Terminar com "passar para a equipe" vira transbordo (`rotina_concluida`).
 * - Ler rotinas nunca derruba a rodada: erro = sem rotina, o bot segue como antes.
 *
 * @typedef {import('../prompt.js').RotinaComCodigo} RotinaComCodigo
 * @typedef {import('../prompt.js').EscolhaDoModelo} EscolhaDoModelo
 * @typedef {{
 *   rotinas: RotinaComCodigo[], atual: RotinaComCodigo | null,
 *   encerrada: RotinaComCodigo | null,
 * }} RotinasDaRodada
 * @typedef {{
 *   carregada: RotinaComCodigo | null, escolha: EscolhaDoModelo | null, entrou: boolean,
 *   chamadas: number, encerrada: RotinaComCodigo | null,
 * }} ConsultaComRotina
 * @typedef {{
 *   id: string, versao: number, titulo: string, situacao: string, chamadas: number,
 * }} RotinaNaRodada
 */

/** Sem rotina: o bot como antes do S2-A02. */
export const SEM_ROTINAS = Object.freeze({ rotinas: [], atual: null, encerrada: null });

/** @param {unknown} valor */
function ferramentasLidas(valor) {
  return Array.isArray(valor)
    ? valor
        .filter((item) => item && typeof item.nome === 'string')
        .map((item) => ({ nome: item.nome, autonomia: item.autonomia }))
    : [];
}

/**
 * Quantas rodadas seguidas (da mais recente para trás) ficaram na mesma rotina em andamento.
 *
 * @param {{ rotinaId: string | null, situacao: string }[]} uso
 * @param {string} rotinaId
 */
export function rodadasSeguidas(uso, rotinaId) {
  let total = 0;

  for (const linha of uso) {
    if (linha.rotinaId !== rotinaId || !SITUACOES_EM_ANDAMENTO.includes(linha.situacao)) {
      break;
    }

    total += 1;
  }

  return total;
}

/**
 * As rotinas da rodada: as ativas (com código) e a em andamento na conversa (a última linha de
 * uso dela, se ainda ativa). Passou do limite de rodadas seguidas: encerrada, sem detalhe.
 * `conversaId` nulo (simulador): nenhuma em andamento. Nunca lança.
 *
 * @param {string} tenantId
 * @param {string | null} conversaId
 * @returns {Promise<RotinasDaRodada>}
 */
export async function rotinasDaRodada(tenantId, conversaId) {
  try {
    const ativas = await listarRotinasAtivas(tenantId, LIMITES_DAS_ROTINAS.ATIVAS);

    if (ativas.length === 0) {
      return SEM_ROTINAS;
    }

    const rotinas = comCodigos(
      ativas.map((rotina) => ({ ...rotina, ferramentas: ferramentasLidas(rotina.ferramentas) })),
    );

    if (!conversaId) {
      return { rotinas, atual: null, encerrada: null };
    }

    const uso = await lerUsoRecente(tenantId, conversaId, LIMITES_DAS_ROTINAS.TURNOS_SEM_SAIR + 1);
    const ultima = uso[0];
    const emAndamento =
      ultima && SITUACOES_EM_ANDAMENTO.includes(ultima.situacao)
        ? (rotinas.find((rotina) => rotina.id === ultima.rotinaId) ?? null)
        : null;

    if (
      emAndamento &&
      rodadasSeguidas(uso, emAndamento.id) >= LIMITES_DAS_ROTINAS.TURNOS_SEM_SAIR
    ) {
      return { rotinas, atual: null, encerrada: emAndamento };
    }

    return { rotinas, atual: emAndamento, encerrada: null };
  } catch (erro) {
    console.warn(
      `${PREFIXO_DO_LOG} rodada sem rotinas (tenant ${tenantId}): ${/** @type {any} */ (erro)?.code ?? 'erro'}`,
    );

    return SEM_ROTINAS;
  }
}

/**
 * Conduz a consulta à IA com as rotinas: pede com a rotina em andamento (ou nenhuma); se o modelo
 * entrou numa rotina que não estava carregada, pede de novo uma vez com o detalhe dela.
 *
 * @template {{ semIA?: boolean, texto?: string, custoCentavos?: number | null }} R
 * @param {{
 *   preparo: RotinasDaRodada,
 *   pedir: (carregada: RotinaComCodigo | null) => Promise<R>,
 * }} entrada  `pedir` monta as mensagens com a rotina dada e chama a IA (C6)
 * @returns {Promise<{ resposta: R, rotina: ConsultaComRotina }>}
 */
export async function consultarComRotinas({ preparo, pedir }) {
  const inicial = preparo.atual;
  const primeira = await pedir(inicial);
  const base = { carregada: inicial, entrou: false, chamadas: 1, encerrada: preparo.encerrada };

  if (primeira.semIA || preparo.rotinas.length === 0) {
    return { resposta: primeira, rotina: { ...base, escolha: null } };
  }

  const escolha = lerEscolhaDaRotina(primeira.texto);
  const escolhida = rotinaDaEscolha(preparo.rotinas, escolha);

  if (!escolhida || escolhida.id === inicial?.id) {
    return { resposta: primeira, rotina: { ...base, escolha } };
  }

  // Entrou numa rotina nova: o detalhe dela chega agora, numa segunda (e última) chamada.
  const segunda = await pedir(escolhida);
  const custo =
    segunda.semIA || primeira.custoCentavos === null || segunda.custoCentavos === null
      ? (segunda.custoCentavos ?? null)
      : Number(primeira.custoCentavos ?? 0) + Number(segunda.custoCentavos ?? 0);

  return {
    resposta: segunda.semIA ? segunda : { ...segunda, custoCentavos: custo },
    rotina: {
      carregada: segunda.semIA ? null : escolhida,
      escolha: segunda.semIA ? null : lerEscolhaDaRotina(segunda.texto),
      entrou: !segunda.semIA,
      chamadas: LIMITES_DAS_ROTINAS.CHAMADAS_POR_RODADA,
      encerrada: preparo.encerrada,
    },
  };
}

/**
 * A rotina da rodada para a auditoria: a carregada com a situação final, ou a encerrada pelo
 * limite de rodadas. Sem nenhuma das duas: `null`.
 *
 * @param {ConsultaComRotina | null | undefined} consulta
 * @param {string} decisao  a decisão do modelo (depois das regras de saída)
 * @returns {RotinaNaRodada | null}
 */
export function rotinaNaRodada(consulta, decisao) {
  if (!consulta) {
    return null;
  }

  const { carregada, encerrada, chamadas } = consulta;

  if (carregada) {
    return {
      id: carregada.id,
      versao: carregada.versao,
      titulo: carregada.titulo,
      situacao: situacaoDaRotina({
        carregada,
        escolha: consulta.escolha,
        decisao,
        entrou: consulta.entrou,
      }),
      chamadas,
    };
  }

  return encerrada
    ? {
        id: encerrada.id,
        versao: encerrada.versao,
        titulo: encerrada.titulo,
        situacao: SITUACOES_DA_ROTINA.LIMITE_DE_TURNOS,
        chamadas,
      }
    : null;
}

/**
 * Saída da rotina na decisão (AJ07): a rotina que terminou com "passar para a equipe" vira
 * transbordo com o motivo `rotina_concluida`; a resposta do modelo sai como aviso ao cliente
 * (no `autopilot`; no modo sombra o transbordo não envia nada). O resto passa como veio.
 *
 * @template {{ decisao: string, resposta: string | null, motivo?: string, avisarCliente?: boolean }} D
 * @param {D} decidida
 * @param {{ carregada: RotinaComCodigo | null, escolha: EscolhaDoModelo | null } | null} consulta
 * @param {RotinaNaRodada | null} rotina
 * @returns {D}
 */
export function aplicarSaidaDaRotina(decidida, consulta, rotina) {
  const terminouPassando =
    rotina?.situacao === SITUACOES_DA_ROTINA.TRANSBORDOU &&
    decidida.decisao !== DECISOES_DO_BOT.TRANSBORDAR &&
    consulta?.escolha?.situacao === SITUACOES_DO_MODELO.CONCLUIDA;

  if (!terminouPassando) {
    return decidida;
  }

  return {
    ...decidida,
    decisao: DECISOES_DO_BOT.TRANSBORDAR,
    motivo: MOTIVO_ROTINA_CONCLUIDA,
    avisarCliente: Boolean(decidida.resposta),
  };
}

/**
 * Grava a rotina usada na rodada (`rotinas_uso`), com as chamadas e o custo da rodada (C6).
 * Nunca lança: a auditoria não derruba a entrega.
 *
 * @param {{
 *   tenantId: string, conversaId: string, rodadaId: string, rotina: RotinaNaRodada | null,
 *   custoCentavos: number | null | undefined,
 * }} registro
 */
export async function registrarRotinaDaRodada({
  tenantId,
  conversaId,
  rodadaId,
  rotina,
  custoCentavos,
}) {
  if (!rotina) {
    return;
  }

  try {
    await registrarUsoDaRotina(tenantId, {
      conversaId,
      rodadaId,
      rotinaId: rotina.id,
      rotinaVersao: rotina.versao,
      rotinaTitulo: rotina.titulo,
      situacao: rotina.situacao,
      chamadasIa: rotina.chamadas,
      custoCentavos: Number.isFinite(custoCentavos) ? Number(custoCentavos) : null,
    });

    console.info(
      `${PREFIXO_DO_LOG} rotina ${rotina.id} na rodada ${rodadaId} (tenant ${tenantId}): ${rotina.situacao}`,
    );
  } catch (erro) {
    console.warn(
      `${PREFIXO_DO_LOG} uso da rotina não gravado: rodada ${rodadaId} (tenant ${tenantId}): ${/** @type {any} */ (erro)?.code ?? 'erro'}`,
    );
  }
}
