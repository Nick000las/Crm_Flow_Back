/**
 * @file Constantes da pesquisa de satisfação após o atendimento (S2-F04): a chave de configuração
 * por tenant (S2-A18), as situações (espelham o CHECK da migration 0192), os prazos, o consumidor
 * do C1 e os papéis de quem lê e grava.
 */
import { ROLES } from '#shared/constants/index.js';

/** Id estável da chave (S2-A18; prefixo `atendimento.`). */
export const CHAVE_DA_PESQUISA = 'atendimento.pesquisa_de_satisfacao';

/** `pesquisas_de_satisfacao.situacao` (CHECK da 0192). */
export const SITUACOES_DA_PESQUISA = Object.freeze({
  /** Reservada pelo consumidor; a pergunta ainda não saiu. */
  PENDENTE: 'pendente',
  /** A pergunta saiu; espera a nota por até 24 h. */
  ABERTA: 'aberta',
  RESPONDIDA: 'respondida',
  /** O cliente escreveu outra coisa (ou outra conversa dele foi resolvida antes da resposta). */
  SEM_RESPOSTA: 'sem_resposta',
  /** A conversa foi resolvida com a janela de 24 h vencida: nada sai (sem template). */
  JANELA_FECHADA: 'janela_fechada',
  /** A pessoa pediu para não receber mensagens (C7): nada sai. */
  OPT_OUT: 'opt_out',
  /** O envio foi recusado ou não entrou na fila. Não tenta de novo. */
  FALHOU: 'falhou',
});

/** Situação só de leitura: a aberta cujo prazo de resposta já passou. */
export const SITUACAO_EXPIRADA = 'expirada';

/** Limites do texto da pergunta e da nota. */
export const LIMITES_DA_PESQUISA = Object.freeze({
  TEXTO_MINIMO: 10,
  TEXTO_MAXIMO: 300,
  NOTA_MINIMA: 1,
  NOTA_MAXIMA: 5,
});

const MS_POR_MINUTO = 60 * 1_000;
const MS_POR_HORA = 60 * MS_POR_MINUTO;

/** Prazos da resposta. */
export const PRAZOS_DA_PESQUISA = Object.freeze({
  /** Até quando, depois do envio, a nota vale. */
  RESPOSTA_MS: 24 * MS_POR_HORA,
  /**
   * Nota que chega logo depois de outra já gravada (o cliente mandou "4" e "5" juntos, ou a
   * Meta entregou as duas ao mesmo tempo): é descartada, sem abrir conversa nem acionar o bot.
   */
  NOTA_EM_DOBRO_MS: 10 * MS_POR_MINUTO,
});

/** Períodos aceitos no resumo (dias). */
export const PERIODOS_DO_RESUMO = Object.freeze([7, 30, 90]);
export const PERIODO_PADRAO = 30;
export const MS_POR_DIA = 24 * MS_POR_HORA;

/** Texto padrão da pergunta: curto e com a escala explicada. */
export const TEXTO_PADRAO_DA_PESQUISA =
  'De 1 a 5, como foi o seu atendimento? Responda só com o número (1 = muito ruim, 5 = excelente).';

/** O consumidor do C1 que manda a pergunta quando a conversa é resolvida. */
export const CONSUMIDOR_DA_PESQUISA = Object.freeze({
  NOME: 'atendimento_pesquisa_de_satisfacao',
  FONTE: 'atendimento',
  TIPOS: Object.freeze(['conversa.resolvida']),
  /** A cada 15 s no worker do atendimento. */
  INTERVALO_MS: 15_000,
});

/** Origem do `conversa.resolvida` que não recebe pesquisa: a pessoa foi anonimizada (C4). */
export const ORIGEM_SEM_PESQUISA = 'anonimizacao';

/** Quem lê e grava a configuração e o resumo; quem vê a nota no painel da conversa. */
export const PAPEIS_DA_PESQUISA = Object.freeze({
  CONFIGURAR: Object.freeze([ROLES.DONO]),
  VER_NOTA: Object.freeze([ROLES.DONO, ROLES.OPERADOR]),
});

/** O que a entrada fez com a mensagem do cliente. */
export const RESULTADOS_DA_RESPOSTA = Object.freeze({
  /** Gravou a nota agora: a mensagem não segue para o bot. */
  NOTA: 'nota',
  /** Entrega repetida da nota ou nota em dobro: nada a fazer, não segue. */
  REPETIDA: 'repetida',
});

export const MENSAGENS_DA_PESQUISA = Object.freeze({
  TEXTO_CURTO: `Escreva a pergunta com ao menos ${LIMITES_DA_PESQUISA.TEXTO_MINIMO} caracteres`,
  TEXTO_LONGO: `Use no máximo ${LIMITES_DA_PESQUISA.TEXTO_MAXIMO} caracteres`,
  CONVERSA_NAO_ENCONTRADA: 'Conversa não encontrada',
});

export const PREFIXO_DO_LOG = '[atendimento:pesquisa]';
