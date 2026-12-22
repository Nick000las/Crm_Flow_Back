/**
 * @file Regras puras dos gatilhos de etapa (S2-F01, C15 v1): a leitura de um evento do CRM como
 * "entrou na etapa", os gatilhos que ele dispara, a troca dos gatilhos de um funil na lista do
 * tenant, a conferência contra o que existe (funil, etapa, template, responsável) e o motivo de um
 * erro de outro módulo. Sem banco e sem rede.
 */
import { HTTP_STATUS } from '#shared/constants/index.js';

import {
  AUTONOMIAS,
  DIRECOES_DA_DATA,
  EVENTO_DE_CRIACAO,
  LIMITES,
  MENSAGENS,
  MOTIVOS,
  QUANDO,
  TEMPO,
  TIPOS_DE_ACAO,
} from '../constants.js';
import { configuracaoSchema, esperaEmHoras } from '../schemas/gatilhos.schema.js';

/**
 * @typedef {import('zod').infer<typeof configuracaoSchema>} Configuracao
 * @typedef {Configuracao['gatilhos'][number]} Gatilho
 * @typedef {Gatilho['acoes'][number]} Acao
 * @typedef {{ oportunidadeId: string, pessoaId: string, pipelineId: string, etapa: string,
 *   autorId: string | null }} Entrada
 */

/** @param {unknown} valor */
const texto = (valor) => (typeof valor === 'string' && valor.length > 0 ? valor : null);

/**
 * A configuração válida de um valor lido (gravado pela rota, pela rota genérica do S2-A18 ou
 * restaurado). Fora do esquema: nenhum gatilho e o limite padrão.
 *
 * @param {unknown} valor
 * @returns {Configuracao}
 */
export function configuracaoDoValor(valor) {
  const lido = configuracaoSchema.safeParse(valor ?? {});

  return lido.success ? lido.data : configuracaoSchema.parse({});
}

/**
 * Um evento do CRM (C1) é a entrada de um negócio numa etapa? Criado (nasce na etapa), mudou de
 * etapa ou trocou de funil. Qualquer autor (pessoa, bot com aprovação ou sistema): o que segura o
 * laço são as travas, não o autor.
 *
 * @param {{ tipo?: string, entidade?: { tipo?: string, id?: string }, chaves?: Record<string, unknown> } | null | undefined} evento
 * @returns {Entrada | null}
 */
export function entradaNaEtapa(evento) {
  const chaves = evento?.chaves ?? {};
  const pessoaId = texto(chaves.leadId);
  const pipelineId = texto(chaves.pipelineId);
  const etapa = texto(chaves.status);
  const oportunidadeId = texto(evento?.entidade?.id);

  if (evento?.entidade?.tipo !== 'deal' || !oportunidadeId || !pessoaId || !pipelineId || !etapa) {
    return null;
  }

  const trocouDeFunil =
    texto(chaves.pipelineAnteriorId) !== null && chaves.pipelineAnteriorId !== pipelineId;
  const mudouDeEtapa = texto(chaves.statusAnterior) !== null && chaves.statusAnterior !== etapa;

  if (evento?.tipo !== EVENTO_DE_CRIACAO && !trocouDeFunil && !mudouDeEtapa) {
    return null;
  }

  return { oportunidadeId, pessoaId, pipelineId, etapa, autorId: texto(chaves.autorId) };
}

/**
 * Os gatilhos ativos da etapa em que o negócio entrou, cada um com as ações que rodam (as
 * "Nunca faz" saem, com o índice original preservado para a trava de idempotência).
 *
 * @param {Gatilho[]} gatilhos
 * @param {Entrada} entrada
 * @returns {{ gatilho: Gatilho, acoes: { indice: number, acao: Acao }[] }[]}
 */
export function gatilhosDaEntrada(gatilhos, entrada) {
  return gatilhos
    .filter(
      (gatilho) =>
        gatilho.ativo &&
        gatilho.quando === QUANDO.ENTROU_NA_ETAPA &&
        gatilho.pipelineId === entrada.pipelineId &&
        gatilho.etapa === entrada.etapa,
    )
    .map((gatilho) => ({
      gatilho,
      acoes: gatilho.acoes
        .map((acao, indice) => ({ indice, acao }))
        .filter(({ acao }) => acao.autonomia !== AUTONOMIAS.DESLIGADO),
    }))
    .filter(({ acoes }) => acoes.length > 0);
}

/** O evento do CRM que marca o ganho do negócio. */
const EVENTO_DE_GANHO = 'deal.won';
const EVENTO_DE_REABERTURA = 'deal.reopened';

/** @param {{ tipo?: string } | null | undefined} evento */
export const ehGanho = (evento) => evento?.tipo === EVENTO_DE_GANHO;

/** @param {{ tipo?: string } | null | undefined} evento */
export const ehReabertura = (evento) => evento?.tipo === EVENTO_DE_REABERTURA;

/**
 * Os gatilhos "ganho" ativos do funil e da etapa de ganho em que o negócio entrou, com as ações
 * que rodam (as "Nunca faz" saem; o índice original fica para a trava de idempotência).
 *
 * @param {Gatilho[]} gatilhos
 * @param {Entrada} entrada
 */
export function gatilhosDeGanho(gatilhos, entrada) {
  return gatilhosDoTipo(gatilhos, QUANDO.GANHO).filter(
    ({ gatilho }) => gatilho.pipelineId === entrada.pipelineId && gatilho.etapa === entrada.etapa,
  );
}

/**
 * Os gatilhos ativos de um tipo com as ações ligadas.
 *
 * @param {Gatilho[]} gatilhos
 * @param {string} quando
 * @returns {{ gatilho: Gatilho, acoes: { indice: number, acao: Acao }[] }[]}
 */
export function gatilhosDoTipo(gatilhos, quando) {
  return gatilhos
    .filter((gatilho) => gatilho.ativo && gatilho.quando === quando)
    .map((gatilho) => ({
      gatilho,
      acoes: gatilho.acoes
        .map((acao, indice) => ({ indice, acao }))
        .filter(({ acao }) => acao.autonomia !== AUTONOMIAS.DESLIGADO),
    }))
    .filter(({ acoes }) => acoes.length > 0);
}

/**
 * A espera do gatilho em milissegundos (0 sem espera).
 *
 * @param {Gatilho} gatilho
 */
export function esperaEmMs(gatilho) {
  return gatilho.espera ? esperaEmHoras(gatilho.espera) * TEMPO.MS_POR_HORA : 0;
}

/**
 * Quando a ação de um gatilho de ganho deve rodar: o instante do ganho mais a espera.
 *
 * @param {Gatilho} gatilho
 * @param {Date} ganhoEm
 */
export function instanteDaAcaoDoGanho(gatilho, ganhoEm) {
  return new Date(ganhoEm.getTime() + esperaEmMs(gatilho));
}

/**
 * O `evento_id` da rodada de follow-up: uma por mensagem sem resposta (a mesma mensagem nunca
 * gera duas rodadas; a próxima nasce quando houver outra mensagem nossa).
 *
 * @param {string} ultimaMensagemId
 */
export const eventoDoFollowUp = (ultimaMensagemId) => `sr:${ultimaMensagemId}`;

/**
 * A data (`AAAA-MM-DD`) e a hora de parede do instante no fuso IANA.
 *
 * @param {Date} instante
 * @param {string} fuso
 * @returns {{ data: string, hora: number }}
 */
export function dataEHoraNoFuso(instante, fuso) {
  const partes = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: fuso,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
    })
      .formatToParts(instante)
      .map(({ type, value }) => [type, value]),
  );

  return { data: `${partes.year}-${partes.month}-${partes.day}`, hora: Number(partes.hour) };
}

/**
 * A data que o campo precisa ter para o gatilho disparar hoje: "3 dias antes" olha quem tem a
 * data daqui a 3 dias; "3 dias depois", quem a teve há 3 dias. Conta de calendário (29/02 vale).
 *
 * @param {string} hoje  `AAAA-MM-DD` no fuso da empresa
 * @param {number} dias
 * @param {string} direcao
 */
export function dataAlvoDoCampo(hoje, dias, direcao) {
  const delta = direcao === DIRECOES_DA_DATA.ANTES ? dias : -dias;

  return new Date(Date.parse(`${hoje}T00:00:00Z`) + delta * TEMPO.MS_POR_DIA)
    .toISOString()
    .slice(0, 'AAAA-MM-DD'.length);
}

/**
 * O `evento_id` do gatilho por data: uma vez por pessoa, campo e data (cabe em VARCHAR(80)).
 *
 * @param {string} pessoaId
 * @param {string} campo
 * @param {string} data
 */
export function eventoDaData(pessoaId, campo, data) {
  const curto = (valor) => valor.replaceAll('-', '');

  return `dt:${curto(pessoaId)}:${curto(campo)}:${curto(data)}`;
}

/** O `evento_id` da reativação: uma por silêncio (a última mensagem da pessoa). @param {string} id */
export const eventoDaReativacao = (id) => `re:${id}`;

/**
 * A janela de conversas que o gatilho olha: o silêncio completou a espera há no máximo
 * `capturaMs` (nem antes da espera, nem muito depois).
 *
 * @param {Gatilho} gatilho
 * @param {Date} agora
 * @param {number} capturaMs
 * @returns {{ desde: Date, ate: Date }}
 */
export function janelaDoSilencio(gatilho, agora, capturaMs) {
  const ate = new Date(agora.getTime() - esperaEmMs(gatilho));

  return { desde: new Date(ate.getTime() - capturaMs), ate };
}

/**
 * A situação da conversa vira o motivo de não mandar o follow-up (`null` = segue sem resposta).
 *
 * @param {string} situacao  `sem_resposta`, `cliente_respondeu`, `conversa_andou` ou outra
 * @returns {string | null}
 */
export function motivoDaSituacao(situacao) {
  if (situacao === 'sem_resposta') {
    return null;
  }

  return situacao === 'cliente_respondeu' ? MOTIVOS.CLIENTE_RESPONDEU : MOTIVOS.CONVERSA_ANDOU;
}

/**
 * Troca os gatilhos de UM funil na lista do tenant (os dos outros funis ficam como estão).
 *
 * @param {Gatilho[]} todos
 * @param {string} pipelineId
 * @param {Gatilho[]} doFunil
 * @returns {Gatilho[]}
 */
export function trocarGatilhosDoFunil(todos, pipelineId, doFunil) {
  return [...todos.filter((gatilho) => gatilho.pipelineId !== pipelineId), ...doFunil];
}

/**
 * Os erros de campo do PUT de um funil (`gatilhos.<i>.etapa`, `gatilhos.<i>.acoes.<j>.templateId`
 * ...): etapa que não existe no funil, template fora dos aprovados, responsável fora da equipe.
 * Vazio = pode gravar.
 *
 * @param {Gatilho[]} gatilhos
 * @param {{
 *   pipelineId: string,
 *   etapas: string[] | null,
 *   etapasDeGanho?: string[],
 *   templates: Set<string>,
 *   responsaveis: Set<string>,
 *   camposDeData?: Set<string>,
 * }} existentes  `etapas: null` = o funil não existe (ou está desativado)
 * @returns {Record<string, string[]>}
 */
export function errosDosGatilhos(
  gatilhos,
  { pipelineId, etapas, etapasDeGanho, templates, responsaveis, camposDeData },
) {
  /** @type {Record<string, string[]>} */
  const erros = {};

  if (etapas === null) {
    return { pipelineId: [MENSAGENS.FUNIL_INEXISTENTE] };
  }

  gatilhos.forEach((gatilho, i) => {
    if (gatilho.pipelineId !== pipelineId) {
      erros[`gatilhos.${i}.pipelineId`] = [MENSAGENS.OUTRO_FUNIL];
    } else if (gatilho.etapa && !etapas.includes(gatilho.etapa)) {
      erros[`gatilhos.${i}.etapa`] = [MENSAGENS.ETAPA_INEXISTENTE];
    } else if (
      gatilho.quando === QUANDO.GANHO &&
      etapasDeGanho &&
      !etapasDeGanho.includes(gatilho.etapa)
    ) {
      erros[`gatilhos.${i}.etapa`] = [MENSAGENS.ETAPA_DO_GANHO];
    }

    if (gatilho.quando === QUANDO.DATA_DO_CAMPO && !camposDeData?.has(gatilho.campo)) {
      erros[`gatilhos.${i}.campo`] = [MENSAGENS.CAMPO_DE_DATA];
    }

    gatilho.acoes.forEach((acao, j) => {
      if (acao.tipo === TIPOS_DE_ACAO.ENVIAR_TEMPLATE && !templates.has(acao.templateId)) {
        erros[`gatilhos.${i}.acoes.${j}.templateId`] = [MENSAGENS.TEMPLATE_INVALIDO];
      }

      if (
        acao.tipo === TIPOS_DE_ACAO.CRIAR_TAREFA &&
        acao.responsavelId &&
        !responsaveis.has(acao.responsavelId)
      ) {
        erros[`gatilhos.${i}.acoes.${j}.responsavelId`] = [MENSAGENS.RESPONSAVEL_INVALIDO];
      }
    });
  });

  return erros;
}

/**
 * O prazo da tarefa: agora + N dias.
 *
 * @param {Date} agora
 * @param {number} dias
 */
export function prazoDaTarefa(agora, dias) {
  return new Date(agora.getTime() + dias * TEMPO.MS_POR_DIA);
}

/** A chave de idempotência da tarefa no CRM (`criarTarefa`): uma por execução. @param {string} id */
export function chaveDaTarefa(id) {
  return `automacao:${id}`;
}

const MOTIVOS_DO_CRM = new Set([MOTIVOS.OPT_OUT, MOTIVOS.ANONIMIZADA, MOTIVOS.ARQUIVADA]);

/**
 * O motivo gravado quando a pessoa não pode receber mensagem (`podeReceberMarketing` do CRM).
 *
 * @param {string | null | undefined} motivo
 */
export function motivoDeNaoReceber(motivo) {
  return motivo && MOTIVOS_DO_CRM.has(motivo) ? motivo : MOTIVOS.OPT_OUT;
}

/**
 * Como gravar um erro de outro módulo: recusa de regra (4xx) vira `pulada` com o motivo dele
 * (`details.motivo`, senão o código), permissão e módulo viram os motivos próprios; o resto é
 * `falhou` com o código do erro (nunca a mensagem, que pode ter dado de cliente).
 *
 * @param {unknown} erro
 * @returns {{ pulada: boolean, motivo: string, codigo: string }}
 */
export function classificarErro(erro) {
  const { statusCode, code, name, details } = /** @type {any} */ (erro ?? {});
  const codigo = String(code ?? name ?? 'erro').slice(0, LIMITES.MOTIVO);

  if (code === 'MODULE_NOT_ENABLED' || code === 'FEATURE_NOT_ENABLED') {
    return { pulada: true, motivo: MOTIVOS.MODULO_DESLIGADO, codigo };
  }

  if (statusCode === HTTP_STATUS.FORBIDDEN) {
    return { pulada: true, motivo: MOTIVOS.SEM_PERMISSAO, codigo };
  }

  if (
    Number.isInteger(statusCode) &&
    statusCode >= HTTP_STATUS.BAD_REQUEST &&
    statusCode < HTTP_STATUS.INTERNAL_SERVER_ERROR
  ) {
    const motivo = typeof details?.motivo === 'string' ? details.motivo : codigo;

    return { pulada: true, motivo: String(motivo).slice(0, LIMITES.MOTIVO), codigo };
  }

  return { pulada: false, motivo: MOTIVOS.ERRO, codigo };
}
