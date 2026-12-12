/**
 * @file Rotinas na rodada do bot (S2-A02, RESP-05, com a seleção do S2-A03 e a saída do AJ07): lê
 * as rotinas ativas (lista curta com limite e ordem determinística) e a rotina em andamento na
 * conversa, conduz a consulta à IA (lista curta em toda rodada; o detalhe só da rotina
 * carregada, recarregado uma vez quando o modelo entra numa rotina nova), valida em código a
 * rotina indicada pelo modelo (no máximo uma por conversa), decide a situação e a saída da
 * rotina e grava a auditoria de uso (C6). Sem rotina ativa, nada muda na rodada.
 * @layer service
 */
import { DECISOES_DO_BOT } from '#modules/nucleo/atendimento/bot/constants.js';

import {
  lerUltimoUsoDasRotinas,
  lerUsoRecente,
  listarRotinasAtivas,
  registrarUsoDaRotina,
} from '../adapters/rotinas.repository.js';
import {
  ENCERRAMENTOS_DA_ROTINA,
  LIMITES_DAS_ROTINAS,
  MOTIVO_ROTINA_CONCLUIDA,
  PREFIXO_DO_LOG,
  SITUACOES_DA_ROTINA,
  SITUACOES_DO_MODELO,
  SITUACOES_EM_ANDAMENTO,
} from '../constants.js';
import { comCodigos, escolherRotina, lerIndicacoesDaRotina, situacaoDaRotina } from '../prompt.js';

/**
 * Regras:
 *
 * - Toda rodada com rotina ativa leva a lista curta (código, título e quando usar), com no máximo
 *   `LISTA_CURTA` rotinas: acima disso, entram as de uso mais recente no tenant (empate: a ordem
 *   pelo título) e sempre a em andamento; a ordem mostrada (e os códigos) segue o título. O
 *   detalhe (passo a passo, quando termina, ferramentas) vai só da rotina em andamento.
 * - Só o JSON do modelo indica rotina (`"rotina": { codigo, situacao }`); o texto do cliente
 *   nunca é lido aqui. O código valida (`escolherRotina`): código fora da lista curta é
 *   descartado; duas indicações desempatam pela em andamento, senão pelo menor código; com rotina
 *   em andamento, indicar outra faz a em andamento sair e a outra só entra na rodada seguinte.
 *   No máximo uma rotina por conversa e por rodada.
 * - Se o modelo entrou numa rotina que não estava carregada, a rodada pede de novo à IA uma vez,
 *   já com o detalhe dela: no máximo duas chamadas, as duas medidas no C6; o custo é a soma.
 * - Com rotina carregada, o modelo só vê as ferramentas dela (interseção com as liberadas) e o
 *   motor recusa pedido fora dela; a autonomia é a menor entre rotina, tenant e modo (C13).
 * - Saída (AJ07): `concluida`, `saiu` (mudou de assunto ou trocou de rotina), transbordo, ou
 *   mais rodadas seguidas do que `TURNOS_SEM_SAIR`. Rotina desativada (mesmo se reativada depois)
 *   ou apagada no meio da conversa sai com registro (`saiu`, motivo na seleção). Terminar com
 *   "passar para a equipe" vira transbordo (`rotina_concluida`).
 * - A seleção da rodada (oferecidas, em andamento, indicadas, descartadas, escolhida e o porquê)
 *   vai para `rodadas_bot.fontes.selecaoDeRotina`; a rotina usada, para `rotinas_uso`.
 * - Ler rotinas nunca derruba a rodada: erro = sem rotina, o bot segue como antes.
 *
 * @typedef {import('../prompt.js').RotinaComCodigo} RotinaComCodigo
 * @typedef {import('../prompt.js').EscolhaDoModelo} EscolhaDoModelo
 * @typedef {import('../prompt.js').IndicacaoDescartada} IndicacaoDescartada
 * @typedef {{
 *   id: string | null, titulo: string, versao: number, motivo: string,
 * }} RotinaEncerrada  a em andamento que terminou antes da consulta (limite, desativada, apagada)
 * @typedef {{
 *   rotinas: RotinaComCodigo[], atual: RotinaComCodigo | null,
 *   encerrada: RotinaEncerrada | null, versaoAnterior?: number | null,
 * }} RotinasDaRodada
 * @typedef {{ codigo: string, id: string, versao: number }} RotinaOferecida
 * @typedef {{
 *   oferecidas: RotinaOferecida[],
 *   emAndamento: (RotinaOferecida & { versaoAnterior: number | null }) | null,
 *   encerrada: { id: string | null, versao: number, motivo: string } | null,
 *   indicadas: EscolhaDoModelo[], descartadas: IndicacaoDescartada[], motivo: string,
 *   escolhida: RotinaOferecida | null, chamadas: number,
 * }} SelecaoDaRodada
 * @typedef {{
 *   carregada: RotinaComCodigo | null, escolha: EscolhaDoModelo | null, entrou: boolean,
 *   chamadas: number, encerrada: RotinaEncerrada | null, selecao: SelecaoDaRodada | null,
 * }} ConsultaComRotina
 * @typedef {{
 *   id: string | null, versao: number, titulo: string, situacao: string, chamadas: number,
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
 * A lista curta (S2-A03): até `LISTA_CURTA` rotinas. Com mais ativas do que isso, ficam as de uso
 * mais recente no tenant (nunca usada por último; empate pela posição recebida, que é a ordem
 * pelo título) e sempre a `obrigatoria` (em andamento). A ordem devolvida é a recebida: os
 * códigos `R1`... continuam pelo título. Função pura e determinística.
 *
 * @template {{ id: string }} T
 * @param {T[]} ativas  na ordem do título
 * @param {Map<string, Date | null>} usoRecente  id → último uso no tenant
 * @param {string | null} [obrigatoria]
 * @returns {T[]}
 */
export function selecionarListaCurta(ativas, usoRecente, obrigatoria = null) {
  const limite = LIMITES_DAS_ROTINAS.LISTA_CURTA;

  if (ativas.length <= limite) {
    return ativas;
  }

  const quando = (id) => usoRecente.get(id)?.getTime() ?? Number.NEGATIVE_INFINITY;
  const porUso = ativas
    .map((rotina, posicao) => ({ rotina, posicao }))
    .sort((a, b) => quando(b.rotina.id) - quando(a.rotina.id) || a.posicao - b.posicao);
  const escolhidas = new Set(porUso.slice(0, limite).map((item) => item.rotina.id));

  if (obrigatoria && !escolhidas.has(obrigatoria) && ativas.some((r) => r.id === obrigatoria)) {
    escolhidas.delete(porUso[limite - 1].rotina.id);
    escolhidas.add(obrigatoria);
  }

  return ativas.filter((rotina) => escolhidas.has(rotina.id));
}

/**
 * As ativas que vão para a lista curta, lendo o uso recente só quando passam do limite.
 *
 * @template {{ id: string }} T
 * @param {string} tenantId
 * @param {T[]} ativas
 * @param {string | null} obrigatoria
 */
async function listaCurtaDoTenant(tenantId, ativas, obrigatoria) {
  if (ativas.length <= LIMITES_DAS_ROTINAS.LISTA_CURTA) {
    return ativas;
  }

  const uso = await lerUltimoUsoDasRotinas(
    tenantId,
    ativas.map((rotina) => rotina.id),
  );

  return selecionarListaCurta(
    ativas,
    new Map(uso.map((linha) => [linha.rotinaId, linha.usadaEm ? new Date(linha.usadaEm) : null])),
    obrigatoria,
  );
}

/**
 * A rotina em andamento pela última linha de uso da conversa: segue (com a versão anterior, se
 * foi editada no meio) ou terminou antes da consulta (apagada, desativada, reativada depois de
 * desativada, ou no limite de rodadas seguidas).
 *
 * @param {{ rotinaId: string | null, situacao: string, versao: number, titulo: string,
 *   desativadaDepois: boolean }[]} uso
 * @param {{ id: string, versao: number, titulo: string }[]} ativas
 */
function andamentoDaConversa(uso, ativas) {
  const ultima = uso[0];
  const nada = { atualId: null, encerrada: null, versaoAnterior: null };

  if (!ultima || !SITUACOES_EM_ANDAMENTO.includes(ultima.situacao)) {
    return nada;
  }

  const registrada = { titulo: ultima.titulo, versao: ultima.versao };

  if (!ultima.rotinaId) {
    return {
      ...nada,
      encerrada: { ...registrada, id: null, motivo: ENCERRAMENTOS_DA_ROTINA.APAGADA },
    };
  }

  const ativa = ativas.find((rotina) => rotina.id === ultima.rotinaId);

  if (!ativa || ultima.desativadaDepois) {
    return {
      ...nada,
      encerrada: { ...registrada, id: ultima.rotinaId, motivo: ENCERRAMENTOS_DA_ROTINA.DESATIVADA },
    };
  }

  if (rodadasSeguidas(uso, ativa.id) >= LIMITES_DAS_ROTINAS.TURNOS_SEM_SAIR) {
    return {
      ...nada,
      encerrada: {
        id: ativa.id,
        titulo: ativa.titulo,
        versao: ativa.versao,
        motivo: ENCERRAMENTOS_DA_ROTINA.LIMITE_DE_TURNOS,
      },
    };
  }

  return {
    atualId: ativa.id,
    encerrada: null,
    versaoAnterior:
      Number.isInteger(ultima.versao) && ultima.versao !== ativa.versao ? ultima.versao : null,
  };
}

/**
 * As rotinas da rodada: a lista curta (com código) e a em andamento na conversa (a última linha
 * de uso dela, se ainda ativa e não desativada no meio). Terminou antes da consulta: `encerrada`,
 * sem detalhe. `conversaId` nulo (simulador): nenhuma em andamento. Nunca lança.
 *
 * @param {string} tenantId
 * @param {string | null} conversaId
 * @returns {Promise<RotinasDaRodada>}
 */
export async function rotinasDaRodada(tenantId, conversaId) {
  try {
    // Todas as ativas (o banco limita a `ROTINAS`); a lista curta corta depois.
    const ativas = await listarRotinasAtivas(tenantId, LIMITES_DAS_ROTINAS.ROTINAS);

    if (ativas.length === 0) {
      return SEM_ROTINAS;
    }

    const lidas = ativas.map((rotina) => ({
      ...rotina,
      ferramentas: ferramentasLidas(rotina.ferramentas),
    }));

    if (!conversaId) {
      const rotinas = comCodigos(await listaCurtaDoTenant(tenantId, lidas, null));

      return { rotinas, atual: null, encerrada: null };
    }

    const uso = await lerUsoRecente(tenantId, conversaId, LIMITES_DAS_ROTINAS.TURNOS_SEM_SAIR + 1);
    const andamento = andamentoDaConversa(uso, lidas);
    const rotinas = comCodigos(await listaCurtaDoTenant(tenantId, lidas, andamento.atualId));
    const atual = rotinas.find((rotina) => rotina.id === andamento.atualId) ?? null;

    return {
      rotinas,
      atual,
      encerrada: andamento.encerrada,
      versaoAnterior: atual ? andamento.versaoAnterior : null,
    };
  } catch (erro) {
    console.warn(
      `${PREFIXO_DO_LOG} rodada sem rotinas (tenant ${tenantId}): ${/** @type {any} */ (erro)?.code ?? 'erro'}`,
    );

    return SEM_ROTINAS;
  }
}

/** @param {RotinaComCodigo} rotina @returns {RotinaOferecida} */
const oferecida = (rotina) => ({ codigo: rotina.codigo, id: rotina.id, versao: rotina.versao });

/**
 * O retrato da seleção para a auditoria: só códigos, ids, versões e motivos (nunca texto do
 * cliente nem do dono).
 *
 * @param {{
 *   preparo: RotinasDaRodada, indicadas: EscolhaDoModelo[],
 *   escolhida: import('../prompt.js').RotinaEscolhida, carregada: RotinaComCodigo | null,
 *   chamadas: number,
 * }} rodada
 * @returns {SelecaoDaRodada}
 */
function retratoDaSelecao({ preparo, indicadas, escolhida, carregada, chamadas }) {
  const { atual, encerrada } = preparo;

  return {
    oferecidas: preparo.rotinas.map(oferecida),
    emAndamento: atual
      ? { ...oferecida(atual), versaoAnterior: preparo.versaoAnterior ?? null }
      : null,
    encerrada: encerrada
      ? { id: encerrada.id, versao: encerrada.versao, motivo: encerrada.motivo }
      : null,
    indicadas,
    descartadas: escolhida.descartadas,
    motivo: escolhida.motivo,
    escolhida: carregada ? oferecida(carregada) : null,
    chamadas,
  };
}

/**
 * Conduz a consulta à IA com as rotinas: pede com a rotina em andamento (ou nenhuma) e valida a
 * indicação do modelo (`escolherRotina`). Só sem rotina em andamento, se o modelo entrou numa
 * rotina válida, pede de novo uma vez com o detalhe dela.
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
    return { resposta: primeira, rotina: { ...base, escolha: null, selecao: null } };
  }

  const bloqueada = preparo.encerrada?.id ? { id: preparo.encerrada.id } : null;
  const indicadas = lerIndicacoesDaRotina(primeira.texto);
  const escolhida = escolherRotina({
    rotinas: preparo.rotinas,
    atual: inicial,
    indicacoes: indicadas,
    bloqueada,
  });

  if (!escolhida.rotina || escolhida.rotina.id === inicial?.id) {
    const selecao = retratoDaSelecao({
      preparo,
      indicadas,
      escolhida,
      carregada: inicial,
      chamadas: 1,
    });

    return { resposta: primeira, rotina: { ...base, escolha: escolhida.escolha, selecao } };
  }

  // Entrou numa rotina nova (só sem rotina em andamento): o detalhe dela chega agora, numa
  // segunda (e última) chamada.
  const segunda = await pedir(escolhida.rotina);
  const chamadas = LIMITES_DAS_ROTINAS.CHAMADAS_POR_RODADA;
  const custo =
    segunda.semIA || primeira.custoCentavos === null || segunda.custoCentavos === null
      ? (segunda.custoCentavos ?? null)
      : Number(primeira.custoCentavos ?? 0) + Number(segunda.custoCentavos ?? 0);
  const carregada = segunda.semIA ? null : escolhida.rotina;
  // Na segunda chamada, a rotina carregada é a "em andamento": outra indicação a faz sair.
  const confirmada = segunda.semIA
    ? null
    : escolherRotina({
        rotinas: preparo.rotinas,
        atual: escolhida.rotina,
        indicacoes: lerIndicacoesDaRotina(segunda.texto),
        bloqueada,
      });

  return {
    resposta: segunda.semIA ? segunda : { ...segunda, custoCentavos: custo },
    rotina: {
      carregada,
      escolha: confirmada?.escolha ?? null,
      entrou: !segunda.semIA,
      chamadas,
      encerrada: preparo.encerrada,
      selecao: retratoDaSelecao({ preparo, indicadas, escolhida, carregada, chamadas }),
    },
  };
}

/**
 * A rotina da rodada para a auditoria: a carregada com a situação final, ou a que terminou antes
 * da consulta (limite de rodadas: `limite_de_turnos`; desativada ou apagada: `saiu`). Sem
 * nenhuma das duas: `null`.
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
        situacao:
          encerrada.motivo === ENCERRAMENTOS_DA_ROTINA.LIMITE_DE_TURNOS
            ? SITUACOES_DA_ROTINA.LIMITE_DE_TURNOS
            : SITUACOES_DA_ROTINA.SAIU,
        chamadas,
      }
    : null;
}

/**
 * As fontes da auditoria (S1-D09) com a rotina da rodada (`rotina`: id, título, versão e
 * situação) e a seleção (`selecaoDeRotina`, S2-A03). Sem rotina ativa, as fontes como vieram.
 *
 * @template {object} F
 * @param {F} fontes
 * @param {ConsultaComRotina | null | undefined} consulta
 * @param {RotinaNaRodada | null} rotina
 */
export function fontesDaRotina(fontes, consulta, rotina) {
  const selecao = consulta?.selecao;

  return {
    ...fontes,
    ...(rotina
      ? {
          rotina: {
            id: rotina.id,
            titulo: rotina.titulo,
            versao: rotina.versao,
            situacao: rotina.situacao,
          },
        }
      : {}),
    ...(selecao
      ? {
          selecaoDeRotina: {
            ...selecao,
            escolhida:
              selecao.escolhida && rotina
                ? { ...selecao.escolhida, situacao: rotina.situacao }
                : null,
          },
        }
      : {}),
  };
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
 * Rotina apagada no meio da conversa grava sem o id (só título e versão). Nunca lança: a
 * auditoria não derruba a entrega.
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
      `${PREFIXO_DO_LOG} rotina ${rotina.id ?? 'apagada'} na rodada ${rodadaId} (tenant ${tenantId}): ${rotina.situacao}`,
    );
  } catch (erro) {
    console.warn(
      `${PREFIXO_DO_LOG} uso da rotina não gravado: rodada ${rodadaId} (tenant ${tenantId}): ${/** @type {any} */ (erro)?.code ?? 'erro'}`,
    );
  }
}
