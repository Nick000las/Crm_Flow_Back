/**
 * @file Constantes do tempo real da conversa (C12): tipos de aviso, códigos, eventos do socket,
 * salas, canal Redis e limites da entrega.
 */
import { ROLES } from '#shared/constants/index.js';

import { ATENDIMENTO_FEATURES, MODULO_ATENDIMENTO } from '../constants.js';

/** Módulo e flag que o socket `/atendimento` exige na conexão (D-C12-5). */
export const ACESSO_AO_INBOX = Object.freeze({
  MODULO: MODULO_ATENDIMENTO,
  FLAG: ATENDIMENTO_FEATURES.INBOX,
});

/**
 * Tipos de aviso aceitos por `avisarConversa` (lista fechada do C12). Tipo
 * novo entra por PR no contrato.
 */
export const TIPOS_DE_AVISO = Object.freeze({
  MENSAGEM: 'mensagem',
  STATUS: 'status',
  RASCUNHO: 'rascunho',
  TRANSBORDO: 'transbordo',
  ATRIBUICAO: 'atribuicao',
  CONVERSA: 'conversa',
  AVISO: 'aviso',
});

/** Códigos do tipo `aviso` na Sprint 1. Código novo entra por PR no contrato. */
export const CODIGOS_DE_AVISO = Object.freeze({
  PESSOA_ARQUIVADA: 'pessoa_arquivada',
  ESCRITA_NEGADA: 'escrita_negada',
  CANAL_COM_ERRO: 'canal_com_erro',
});

/**
 * Os `extras` que cada tipo leva. O que não está aqui é descartado antes de
 * publicar. `responsavelAnteriorId` só decide quem perde o acesso: nunca vai
 * no payload do socket.
 */
export const EXTRAS_DO_TIPO = Object.freeze({
  [TIPOS_DE_AVISO.MENSAGEM]: Object.freeze(['mensagemId']),
  [TIPOS_DE_AVISO.STATUS]: Object.freeze(['mensagemId']),
  [TIPOS_DE_AVISO.RASCUNHO]: Object.freeze(['rascunhoId']),
  [TIPOS_DE_AVISO.TRANSBORDO]: Object.freeze([]),
  [TIPOS_DE_AVISO.ATRIBUICAO]: Object.freeze(['responsavelAnteriorId']),
  [TIPOS_DE_AVISO.CONVERSA]: Object.freeze([]),
  [TIPOS_DE_AVISO.AVISO]: Object.freeze(['codigo']),
});

/** Campos do payload de `atendimento:conversa`: só ids, códigos e a hora. */
export const CAMPOS_DO_AVISO = Object.freeze([
  'id',
  'tipo',
  'conversaId',
  'mensagemId',
  'rascunhoId',
  'codigo',
  'em',
]);

/** Namespace e eventos do socket (servidor → cliente; sem evento do cliente na Sprint 1). */
export const SOCKET_DO_ATENDIMENTO = Object.freeze({
  NAMESPACE: '/atendimento',
  EVENTO_CONVERSA: 'atendimento:conversa',
  EVENTO_ACESSO_REVOGADO: 'atendimento:acesso-revogado',
  EVENTO_SESSAO_EXPIRADA: 'atendimento:session-expired',
});

/** Códigos do `connect_error`, os mesmos do Kanban. */
export const ERROS_DO_SOCKET = Object.freeze({
  TOKEN_INVALIDO: 'AUTH_TOKEN_INVALID',
  PROIBIDO: 'FORBIDDEN',
  INDISPONIVEL: 'REALTIME_UNAVAILABLE',
});

/** Gestão (vê todas as conversas): DONO e MASTER (D-C12-3). */
export const PAPEIS_DE_GESTAO = Object.freeze([ROLES.DONO, ROLES.MASTER]);

/** Quem conecta no namespace: pessoas. O BOT não tem login e nunca conecta. */
export const PAPEIS_DO_INBOX = Object.freeze([ROLES.MASTER, ROLES.DONO, ROLES.OPERADOR]);

/**
 * Entrega entre processos: pub/sub do Redis, no máximo uma vez (D-C12-1). O
 * canal é `<SOCKET_REDIS_PREFIX>:atendimento:avisos`; o prefixo padrão é o
 * mesmo de `#core/config/env.js`.
 */
export const ENTREGA_DE_AVISOS = Object.freeze({
  PREFIXO_PADRAO: 'flow-crm:socket.io',
  SUFIXO_DO_CANAL: ':atendimento:avisos',
  /** Quanto `avisarConversa` espera o Redis aceitar a publicação. */
  TIMEOUT_PUBLICACAO_MS: 1_000,
  CONNECT_TIMEOUT_MS: 5_000,
  /** Avisos `status` da mesma conversa em sequência viram um só nesta janela. */
  JANELA_DE_STATUS_MS: 300,
  /** Versão do envelope publicado no Redis. */
  VERSAO_DO_ENVELOPE: 1,
});

/** Por que um aviso não foi entregue (log, só código). */
export const FALHAS_DO_AVISO = Object.freeze({
  TIPO_DESCONHECIDO: 'tipo_desconhecido',
  ENTRADA_INVALIDA: 'entrada_invalida',
  CONVERSA_INEXISTENTE: 'conversa_inexistente',
  LEITURA_FALHOU: 'leitura_falhou',
  PUBLICACAO_FALHOU: 'publicacao_falhou',
});
