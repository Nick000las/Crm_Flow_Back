/**
 * @file Constantes do inbox: tempo real da conversa (C12: tipos de aviso, códigos, eventos do socket,
 * salas, canal Redis, limites da entrega) e leitura da lista e das mensagens (S1-E01).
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
 * Quem age na conversa pelo inbox (grava algo: vínculo, envio, leitura, upload). O MASTER vê
 * tudo, mas só lê (S1-E05, EQP-06): é a equipe da plataforma, não fala pela empresa.
 */
export const PAPEIS_QUE_AGEM_NO_INBOX = Object.freeze([ROLES.DONO, ROLES.OPERADOR]);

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

/*
 * Leitura do inbox (S1-E01, INB-01 e INB-02): lista de conversas e mensagens.
 */

/** Recorte da lista pelo responsável. A visibilidade (EQP-06) vale por cima dele. */
export const ESCOPOS_DA_LISTA = Object.freeze({
  /** Tudo o que o leitor vê: a gestão, todas; o OPERADOR, as suas e as sem dono. */
  TODAS: 'todas',
  MINHAS: 'minhas',
  SEM_DONO: 'sem_dono',
});

/**
 * Recorte da lista pelo bot (INB-03), somado ao escopo e ao status. Todos excluem a resolvida.
 *  - `com_bot`: `modo_ia = autopilot` e sem transbordo pendente (o bot responde sozinho);
 *  - `aguardando_humano`: a conversa transbordou (`aguardando_humano_desde`, S1-D04, 0082);
 *  - `aguardando_aprovacao`: há rascunho do bot pendente (S1-D01, 0080; filtro do S1-D03).
 */
export const RECORTES_DA_LISTA = Object.freeze({
  COM_BOT: 'com_bot',
  AGUARDANDO_HUMANO: 'aguardando_humano',
  AGUARDANDO_APROVACAO: 'aguardando_aprovacao',
});

/**
 * Chaves de `GET /atendimento/conversas/contagens` (INB-03). Cada contagem segue o recorte de quem
 * vê a conversa (EQP-06) e, exceto `encerradas`, só conta as não resolvidas.
 */
export const CHAVES_DAS_CONTAGENS = Object.freeze({
  MINHAS: 'minhas',
  SEM_DONO: 'semDono',
  COM_BOT: 'comBot',
  AGUARDANDO_HUMANO: 'aguardandoHumano',
  AGUARDANDO_APROVACAO: 'aguardandoAprovacao',
  ENCERRADAS: 'encerradas',
});

/** Tamanho do texto da busca nas conversas (S2-G04). */
export const BUSCA_DO_INBOX = Object.freeze({ MINIMO: 2, MAXIMO: 80 });

/** Pessoas do CRM que a busca por nome traz (máximo da API pública do CRM). */
export const PESSOAS_DA_BUSCA = 20;

export const LIMITES_DA_BUSCA = Object.freeze({
  /** Termos que entram na consulta (o resto é ignorado). */
  TERMOS_MAXIMOS: 6,
  /** Dígitos mínimos para casar telefone. */
  DIGITOS_MINIMOS: 3,
  /** Largura do trecho mostrado, em caracteres. */
  TRECHO: 140,
  /** Quanto do texto antes do primeiro acerto cabe no trecho. */
  ANTES_DO_ACERTO: 40,
  /** Menor pedaço de termo que ainda vale destacar (o radical do português). */
  RADICAL_MINIMO: 3,
});

export const ORIGENS_DA_BUSCA = Object.freeze({
  MENSAGEM: 'mensagem',
  CONTATO: 'contato',
  TELEFONE: 'telefone',
  PESSOA: 'pessoa',
});

/** Paginação por cursor da lista de conversas e das mensagens da conversa. */
export const PAGINACAO_DO_INBOX = Object.freeze({
  CONVERSAS_PADRAO: 20,
  CONVERSAS_MAXIMO: 50,
  MENSAGENS_PADRAO: 30,
  MENSAGENS_MAXIMO: 100,
  /**
   * Marca do cursor: um cursor da lista de conversas não vale nas mensagens.
   * Os valores entram no cursor opaco que o front devolve.
   */
  ORDEM_DAS_CONVERSAS: 'conversas',
  ORDEM_DAS_MENSAGENS: 'mensagens',
});

/** Tamanho do resumo da última mensagem na lista (caracteres). */
export const RESUMO_DA_ULTIMA_MENSAGEM = 120;

/**
 * Quantos ids de pessoa cabem numa chamada a `buscarPessoasParaVinculo` (C3 v2,
 * `BUSCA_PARA_VINCULO.IDS_MAXIMO` do CRM). A página maior vai em lotes.
 */
export const PESSOAS_POR_CONSULTA_AO_CRM = 20;

/** Quem escreveu a mensagem, como o inbox mostra. */
export const AUTORES_DA_MENSAGEM = Object.freeze({
  /** Mensagem de entrada. */
  CLIENTE: 'cliente',
  /** Saída feita por uma pessoa da equipe (`usuario_id`). */
  ATENDENTE: 'atendente',
  /** Saída da IA (`tipo_envio = 'ia'`). */
  BOT: 'bot',
  /** Saída sem pessoa nem IA (automação, template disparado pelo sistema). */
  SISTEMA: 'sistema',
});
