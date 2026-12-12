/**
 * @file Constantes do estado atual do lead (S2-AJ01): janela de mensagens enxuta, limites e
 * prioridade do bloco fixo do prompt, e o que conta como pessoa sem dados disponíveis.
 */

/** Limites do bloco e da janela (tudo em caracteres ou mensagens; nada é configurável). */
export const LIMITES_DO_ESTADO = Object.freeze({
  /** Mensagens recentes que vão ao modelo quando o bloco existe (antes eram 20). */
  JANELA: 12,
  /** Mensagens lidas do banco para o resumo do que ficou fora da janela. */
  MEMORIA_LIDA: 100,
  /** Tamanho máximo do bloco inteiro; passou disso, corta pela prioridade. */
  BLOCO_MAX: 1_800,
  /** Valor de um campo ou nome. */
  VALOR_MAX: 160,
  /** Pergunta do bot ou fala do cliente no resumo da conversa. */
  TROCA_MAX: 120,
  /** Campos pendentes listados (os obrigatórios primeiro). */
  PENDENCIAS_MAX: 12,
  /** Parte do orçamento do resumo que fica com as primeiras trocas (o nome dado cedo). */
  FRACAO_DO_COMECO: 0.4,
});

/** Quem fala em cada troca do resumo da conversa. */
export const AUTORES_DA_TROCA = Object.freeze({
  CLIENTE: 'Cliente',
  EMPRESA: 'Empresa',
});

/** Situações da pessoa (C3 `lerContextoPessoa`) em que o bloco é mínimo: nenhum dado pessoal. */
export const SITUACOES_SEM_DADOS = Object.freeze(['anonimizada']);

/** Prioridade dos campos no truncamento: o primeiro da lista é o último a ser cortado. */
export const PRIORIDADE_DO_BLOCO = Object.freeze([
  'nome',
  'perfil',
  'campos_preenchidos',
  'pendencias',
  'trocas',
]);

/** Chaves nativas do CRM que dizem se a pessoa é empresa ou pessoa física (só a presença). */
export const CHAVES_DO_PERFIL = Object.freeze({
  EMPRESA: ['cnpj', 'empresa'],
  PESSOA_FISICA: ['cpf'],
});

export const PERFIS = Object.freeze({
  EMPRESA: 'empresa',
  PESSOA_FISICA: 'pessoa física',
  NAO_INFORMADO: 'não informado',
});

/** Troca do resumo cortada no meio do texto. */
export const RETICENCIAS = '…';
