/**
 * @file Execução dos casos de teste do bot no simulador e publicação (S2-A16, TST-02, TST-03).
 *
 * - Rodar: cada caso ativo vai ao simulador (sem gravar em conversa, pessoa ou CRM, sem enviar),
 *   um de cada vez, e o resultado de cada caso diz aprovado ou reprovado com o esperado e o obtido.
 *   UMA execução por vez por tenant (índice único parcial) e no máximo 10 por dia. Gasta IA: o
 *   dono confirma a estimativa antes (`confirmaCusto`) e o custo real fica medido no C6.
 * - Publicar: registra, em cima de uma execução recente, completa e sem caso reprovado, quem
 *   publicou e o resultado (reprovado barra de vez, S2-AJ11). Hoje a publicação é o MARCO
 *   auditado do conjunto que o dono testou (rotinas, ferramentas, autonomia, políticas); o bot de produção continua
 *   lendo a configuração salva (ver docs/bot/contratos.md, S2-A16).
 * @layer service
 */
import { incrementarContador } from '#core/cache/contador-janela.js';
import { AppError, erroNaoEncontrado } from '#core/errors/app-error.js';
import { simularConversa } from '#modules/nucleo/atendimento/bot/services/simulador.service.js';
import { HTTP_STATUS, TIME_UNITS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  abrirExecucao,
  comTransacaoDosTestes,
  contarCasos,
  custoMedioPorChamada,
  fecharExecucao,
  inserirPublicacao,
  lerDosTestes,
  liberarExecucoesTravadas,
  selecionarCasos,
  selecionarCasosDeOuroDoTenant,
  selecionarExecucoes,
  selecionarPublicacoes,
  ultimaMudancaDaConfiguracao,
} from '../adapters/testes.repository.js';
import { avaliarCaso, listarCasosReprovados, resumirResultados } from '../avaliacao.js';
import { CASOS_DE_OURO } from '../casos-de-ouro.js';
import {
  CODIGOS_DOS_TESTES,
  CRITERIOS,
  LIMITES_DOS_TESTES as L,
  MOTIVOS_DA_INTERRUPCAO,
  PREFIXO_DA_TAXA_DOS_TESTES,
  PREFIXO_DO_LOG,
  SITUACOES_DA_EXECUCAO,
} from '../constants.js';
import { conferirTenant, exigirConferenciaLimpa } from './conferencia.service.js';

const DIA_MS = 86_400_000;
const MOTIVOS_QUE_NAO_RODARAM = new Set(['ia_falhou']);

/**
 * O que roda cada caso: o simulador real (sem a taxa por minuto, que aqui tem limite próprio).
 * Nos testes, um falso (nenhuma rede).
 *
 * @typedef {(tenantId: string, simulacao: { historico: object[] }) => Promise<any>} Simular
 */
/** @type {Simular} */
const simularPadrao = (tenantId, simulacao) =>
  simularConversa(tenantId, /** @type {any} */ (simulacao), { contarTaxa: false });

/** @param {unknown} erro */
function codigoDoErro(erro) {
  return erro instanceof AppError ? erro.code : /** @type {any} */ (erro?.name ?? 'erro');
}

function conflito(mensagem, codigo, extra = {}) {
  return new AppError({
    statusCode: HTTP_STATUS.CONFLICT,
    code: ERROR_CODES.RESOURCE_CONFLICT,
    message: mensagem,
    details: { codigo, ...extra },
  });
}

/** @param {import('../adapters/testes.repository.js').LinhaDaExecucao} linha */
export function formatarExecucao(linha) {
  return {
    id: linha.id,
    tipo: linha.tipo,
    situacao: linha.situacao,
    motivoInterrompida: linha.motivoInterrompida,
    total: linha.total,
    aprovados: linha.aprovados,
    reprovados: linha.reprovados,
    chamadasIa: linha.chamadasIa,
    custoCentavos: linha.custoCentavos,
    resultados: linha.resultados,
    iniciadaEm: linha.iniciadaEm,
    concluidaEm: linha.concluidaEm,
    iniciadaPorNome: linha.iniciadaPorNome ?? null,
  };
}

/** @param {number} valor */
const arredondar = (valor) =>
  Math.round(valor * L.CENTAVOS_DE_ARREDONDAMENTO) / L.CENTAVOS_DE_ARREDONDAMENTO;

/**
 * Os casos que uma execução roda, na ordem: os ativos do dono e os casos de ouro que o tenant
 * não desligou. Os de ouro são do código: `ouro: true` e sem o limite de 100 do tenant.
 *
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} tenantId
 */
export async function casosParaRodar(tx, tenantId) {
  const doDono = await selecionarCasos(tx, tenantId, null, true);
  const desligados = new Set(
    (await selecionarCasosDeOuroDoTenant(tx, tenantId))
      .filter((linha) => !linha.ativo)
      .map((linha) => linha.casoId),
  );
  const deOuro = CASOS_DE_OURO.filter((caso) => !desligados.has(caso.id)).map((caso) => ({
    id: caso.id,
    titulo: caso.titulo,
    mensagens: caso.mensagens,
    esperado: caso.esperado,
    ativo: true,
    ouro: true,
  }));

  return [...doDono.map((caso) => ({ ...caso, ouro: false })), ...deOuro];
}

/**
 * O aviso de custo antes de rodar: quantos casos, quantas chamadas à IA (1 por caso, até 2 quando
 * o caso entra numa rotina) e o custo estimado pela média das chamadas dos últimos 30 dias.
 *
 * @param {string} tenantId
 */
export async function estimarExecucao(tenantId) {
  return lerDosTestes(tenantId, async (tx) => {
    const casos = await casosParaRodar(tx, tenantId);
    const ativos = casos.length;
    const media = await custoMedioPorChamada(tx, tenantId);

    return {
      casosAtivos: ativos,
      casosDeOuro: casos.filter((caso) => caso.ouro).length,
      chamadasMinimas: ativos,
      chamadasMaximas: ativos * L.CHAMADAS_MAXIMAS_POR_CASO,
      custoMedioPorChamadaCentavos: media,
      custoEstimadoCentavos:
        media === null
          ? null
          : {
              minimo: arredondar(media * ativos),
              maximo: arredondar(media * ativos * L.CHAMADAS_MAXIMAS_POR_CASO),
            },
      execucoesPorDia: L.EXECUCOES_POR_DIA,
    };
  });
}

/** Limite diário de execuções completas por empresa (cada uma gasta IA). @param {string} tenantId */
async function exigirExecucaoDoDia(tenantId) {
  const { total, restanteMs } = await incrementarContador(
    `${PREFIXO_DA_TAXA_DOS_TESTES}dia:${tenantId}`,
    DIA_MS,
  );

  if (total > L.EXECUCOES_POR_DIA) {
    const segundos = Math.max(1, Math.ceil(restanteMs / TIME_UNITS.MILLISECONDS_PER_SECOND));

    throw new AppError({
      statusCode: HTTP_STATUS.TOO_MANY_REQUESTS,
      code: ERROR_CODES.RATE_LIMITED,
      message: `Você já rodou os casos ${L.EXECUCOES_POR_DIA} vezes hoje. Tente de novo amanhã.`,
      headers: { 'Retry-After': String(segundos) },
    });
  }
}

/**
 * Roda um caso e devolve o resultado dele. Falha do simulador não derruba a execução: vira caso
 * reprovado com o motivo. `sem_ia` (teto ou flag) interrompe tudo, porque nenhum caso rodaria.
 *
 * @param {string} tenantId
 * @param {import('../adapters/testes.repository.js').LinhaDoCaso} caso
 * @param {Simular} simular
 * @returns {Promise<{ resultado: object, interromper: string | null, chamadas: number }>}
 */
async function rodarCaso(tenantId, caso, simular) {
  const base = { casoId: caso.id, titulo: caso.titulo, ouro: caso.ouro === true };
  const naoRodou = (motivo) => ({
    resultado: {
      ...base,
      aprovado: false,
      decisao: null,
      trecho: null,
      ferramentas: [],
      falhas: [{ criterio: CRITERIOS.NAO_RODOU, esperado: 'rodar o caso', obtido: motivo, motivo }],
    },
    interromper: null,
    chamadas: 0,
  });

  let simulado;

  try {
    // O texto do caso vai como conversa do cliente (dado), nunca como instrução.
    simulado = await simular(tenantId, { historico: caso.mensagens });
  } catch (erro) {
    console.warn(`${PREFIXO_DO_LOG} caso não rodou: codigo=${codigoDoErro(erro)}`);

    return {
      ...naoRodou('O simulador não respondeu para este caso. Rode de novo.'),
      interromper: MOTIVOS_DA_INTERRUPCAO.ERRO,
    };
  }

  if (simulado?.motivo === 'sem_ia') {
    return {
      ...naoRodou('A IA está indisponível (desligada ou no teto do mês).'),
      interromper: MOTIVOS_DA_INTERRUPCAO.SEM_IA,
    };
  }

  if (MOTIVOS_QUE_NAO_RODARAM.has(simulado?.motivo)) {
    return { ...naoRodou('A IA falhou ao responder este caso. Rode de novo.'), chamadas: 1 };
  }

  const avaliacao = avaliarCaso(simulado, caso.esperado);

  return { resultado: { ...base, ...avaliacao }, interromper: null, chamadas: 1 };
}

/**
 * Abre a execução e começa a rodar os casos ativos em segundo plano (podem levar minutos): devolve
 * já a execução `executando` e a promessa `pronta`, que termina quando o resultado foi guardado
 * (nunca rejeita). A tela acompanha por `GET .../execucoes/:id`.
 *
 * @param {string} tenantId
 * @param {{ usuarioId: string, tipo: 'manual' | 'publicacao' }} ator
 * @param {{ simular?: Simular }} [opcoes]  `simular` injeta o simulador (fake nos testes)
 * @returns {Promise<{ execucao: ReturnType<typeof formatarExecucao>, pronta: Promise<void> }>}
 */
export async function iniciarExecucao(
  tenantId,
  { usuarioId, tipo },
  { simular = simularPadrao } = {},
) {
  await exigirExecucaoDoDia(tenantId);

  const aberta = await comTransacaoDosTestes(tenantId, async (tx) => {
    await liberarExecucoesTravadas(tx, tenantId, L.EXECUCAO_TRAVADA_MS);

    const casos = await casosParaRodar(tx, tenantId);
    const execucao = await abrirExecucao(tx, tenantId, { tipo, total: casos.length, usuarioId });

    return execucao ? { id: execucao.id, casos } : null;
  });

  if (!aberta) {
    throw conflito(
      'Já há uma execução dos casos em andamento. Espere terminar para rodar de novo.',
      CODIGOS_DOS_TESTES.EXECUCAO_EM_ANDAMENTO,
    );
  }

  const pronta = rodarExecucao(tenantId, aberta, simular).catch((erro) => {
    console.error(`${PREFIXO_DO_LOG} execução não fechou: codigo=${codigoDoErro(erro)}`);
  });

  return { execucao: await obterExecucao(tenantId, aberta.id), pronta };
}

/**
 * Roda os casos um de cada vez e fecha a execução com o resultado.
 *
 * @param {string} tenantId
 * @param {{ id: string, casos: import('../adapters/testes.repository.js').LinhaDoCaso[] }} aberta
 * @param {Simular} simular
 */
async function rodarExecucao(tenantId, aberta, simular) {
  const resultados = [];
  let chamadasIa = 0;
  let interrompida = null;

  try {
    for (const caso of aberta.casos) {
      const rodado = await rodarCaso(tenantId, caso, simular);

      resultados.push(rodado.resultado);
      chamadasIa += rodado.chamadas;

      if (rodado.interromper) {
        interrompida = rodado.interromper;
        break;
      }
    }
  } catch (erro) {
    console.warn(`${PREFIXO_DO_LOG} execução interrompida: codigo=${codigoDoErro(erro)}`);
    interrompida = MOTIVOS_DA_INTERRUPCAO.ERRO;
  }

  const resumo = resumirResultados(resultados);

  await fecharExecucao(tenantId, aberta.id, {
    situacao: interrompida ? SITUACOES_DA_EXECUCAO.INTERROMPIDA : SITUACOES_DA_EXECUCAO.CONCLUIDA,
    motivoInterrompida: interrompida,
    total: aberta.casos.length,
    aprovados: resumo.aprovados,
    reprovados: resumo.reprovados,
    chamadasIa,
    resultados,
  });
}

/**
 * Quantos casos de ouro reprovaram (regressão): a publicação mostra o porquê.
 *
 * @param {{ ouro?: boolean, aprovado?: boolean }[] | null | undefined} resultados
 */
export function contarReprovadosDeOuro(resultados) {
  return (resultados ?? []).filter((item) => item.ouro === true && item.aprovado !== true).length;
}

/**
 * @param {string} tenantId
 * @param {string} id
 */
export async function obterExecucao(tenantId, id) {
  const [linha] = await lerDosTestes(tenantId, (tx) => selecionarExecucoes(tx, tenantId, id, 1));

  if (!linha) {
    throw erroNaoEncontrado('Execução não encontrada.');
  }

  return formatarExecucao(linha);
}

/**
 * O que a tela mostra: a execução mais recente (com o resultado por caso), o histórico curto, as
 * publicações e se há execução em andamento.
 *
 * @param {string} tenantId
 */
export async function lerSituacaoDosTestes(tenantId) {
  return lerDosTestes(tenantId, async (tx) => {
    const execucoes = await selecionarExecucoes(tx, tenantId, null, L.HISTORICO);
    const publicacoes = await selecionarPublicacoes(tx, tenantId, L.HISTORICO);
    const casos = await contarCasos(tx, tenantId);
    const [ultima] = execucoes;

    return {
      ultimaExecucao: ultima ? formatarExecucao(ultima) : null,
      execucoes: execucoes.map((linha) => {
        return { ...formatarExecucao(linha), resultados: undefined };
      }),
      publicacoes,
      totalDeCasos: casos,
      emAndamento: execucoes.some((item) => item.situacao === SITUACOES_DA_EXECUCAO.EXECUTANDO),
    };
  });
}

/**
 * Publica em cima de uma execução recente, completa e que ainda vale (nada mudou depois dela).
 * Caso reprovado (de ouro ou do dono) barra de vez (S2-AJ11): 409 `CASOS_REPROVADOS` com a lista e o
 * motivo de cada um; não há confirmação que publique. Só grava a auditoria.
 *
 * @param {string} tenantId
 * @param {{ usuarioId: string }} ator
 * @param {{ execucaoId: string, confirmarAvisos: boolean, observacao: string | null }} dados
 * @param {{ agora?: Date }} [opcoes]
 */
export function publicar(tenantId, { usuarioId }, dados, { agora = new Date() } = {}) {
  return comTransacaoDosTestes(tenantId, async (tx) => {
    const [execucao] = await selecionarExecucoes(tx, tenantId, dados.execucaoId, 1);

    if (!execucao) {
      throw erroNaoEncontrado('Execução não encontrada. Rode os casos antes de publicar.');
    }

    if (execucao.situacao !== SITUACOES_DA_EXECUCAO.CONCLUIDA) {
      throw conflito(
        'Esta execução não terminou. Rode os casos de novo antes de publicar.',
        CODIGOS_DOS_TESTES.EXECUCAO_INCOMPLETA,
      );
    }

    const idade = agora.getTime() - new Date(execucao.concluidaEm ?? execucao.iniciadaEm).getTime();
    const mudou = await ultimaMudancaDaConfiguracao(tx, tenantId);

    if (
      idade > L.VALIDADE_DA_EXECUCAO_MS ||
      (mudou && new Date(mudou) > new Date(execucao.iniciadaEm))
    ) {
      throw conflito(
        'A configuração mudou depois desta execução. Rode os casos de novo antes de publicar.',
        CODIGOS_DOS_TESTES.EXECUCAO_DESATUALIZADA,
      );
    }

    const reprovadosDeOuro = contarReprovadosDeOuro(execucao.resultados);

    // S2-AJ11: caso reprovado barra de vez (não há confirmação que publique). Vem antes da
    // conferência para o dono não confirmar avisos de algo que não vai publicar.
    if (execucao.reprovados > 0) {
      throw conflito(
        `${execucao.reprovados} caso(s) reprovaram. Corrija a configuração e rode os casos de novo para publicar.`,
        CODIGOS_DOS_TESTES.CASOS_REPROVADOS,
        {
          total: execucao.total,
          aprovados: execucao.aprovados,
          reprovados: execucao.reprovados,
          reprovadosDeOuro,
          casosReprovados: listarCasosReprovados(execucao.resultados),
        },
      );
    }

    // S2-AJ10: a conferência da configuração vale NA HORA de publicar (bloqueio nunca passa).
    const conferencia = exigirConferenciaLimpa(await conferirTenant(tenantId), {
      confirmarAvisos: dados.confirmarAvisos,
    });

    const publicacao = await inserirPublicacao(tx, tenantId, {
      execucaoId: execucao.id,
      total: execucao.total,
      aprovados: execucao.aprovados,
      reprovados: execucao.reprovados,
      // A coluna fica para o histórico das publicações antigas; desde o S2-AJ11 é sempre `false`.
      confirmouReprovados: false,
      observacao: dados.observacao,
      usuarioId,
      conferencia,
      confirmouAvisos: conferencia.confirmouAvisos,
    });

    console.info(
      `${PREFIXO_DO_LOG} publicado: tenant=${tenantId} execucao=${execucao.id} reprovados=${execucao.reprovados}`,
    );

    return {
      id: publicacao.id,
      execucaoId: execucao.id,
      total: execucao.total,
      aprovados: execucao.aprovados,
      reprovados: execucao.reprovados,
      confirmouReprovados: false,
      reprovadosDeOuro,
      conferencia,
      publicadaEm: publicacao.publicadaEm,
    };
  });
}
