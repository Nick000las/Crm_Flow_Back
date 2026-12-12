/**
 * @file Constantes da integração da agenda com o Google Calendar (S2-B04, D-S2-4): variáveis de
 * ambiente, escopos mínimos, endereços do Google, estados da conexão e da sincronização, prazos
 * do cache de ocupado e da espera crescente, códigos de auditoria e motivos devolvidos ao front.
 */

/** Variáveis de ambiente: sem as três primeiras (e a chave), a integração fica DESLIGADA. */
export const VARIAVEIS_DO_GOOGLE = Object.freeze({
  CLIENT_ID: 'GOOGLE_CLIENT_ID',
  CLIENT_SECRET: 'GOOGLE_CLIENT_SECRET',
  REDIRECT_URI: 'GOOGLE_REDIRECT_URI',
  /** Chave AES-256 (32 bytes em base64) dos tokens guardados e da assinatura do `state`. */
  CHAVE: 'GOOGLE_TOKEN_KEY',
  /** Versão da chave atual (inteiro, padrão 1): gravada em cada linha para a rotação. */
  VERSAO_DA_CHAVE: 'GOOGLE_TOKEN_KEY_VERSAO',
  /** A chave da versão anterior, só durante a rotação (para ler o que ainda não foi recifrado). */
  CHAVE_ANTERIOR: 'GOOGLE_TOKEN_KEY_ANTERIOR',
});

/** Versão da chave quando `GOOGLE_TOKEN_KEY_VERSAO` não está definida. */
export const VERSAO_PADRAO_DA_CHAVE = 1;

/**
 * Escopos mínimos: ler a lista de calendários (para escolher um) e ler/escrever eventos. Nada
 * de contatos, e-mail ou perfil. A leitura de ocupado pede só `id`, `status`, `transparency`,
 * `start` e `end` de cada evento (campo `fields`), nunca título, descrição ou convidados.
 */
export const ESCOPOS_DO_GOOGLE = Object.freeze([
  'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
  'https://www.googleapis.com/auth/calendar.events',
]);

/** Endereços do Google (OAuth 2.0 e Calendar API v3). */
export const ENDERECOS_DO_GOOGLE = Object.freeze({
  AUTORIZACAO: 'https://accounts.google.com/o/oauth2/v2/auth',
  TOKEN: 'https://oauth2.googleapis.com/token',
  REVOGACAO: 'https://oauth2.googleapis.com/revoke',
  CALENDAR: 'https://www.googleapis.com/calendar/v3',
});

/** Estado da conexão de um usuário (CHECK da migration 0150). */
export const ESTADOS_DA_CONEXAO = Object.freeze({
  CONECTADA: 'conectada',
  /** O Google recusou o token (senha trocada, acesso revogado): o usuário precisa reconectar. */
  REAUTORIZAR: 'reautorizar',
});

/** Estado da sincronização de uma reserva com o Google (CHECK da migration 0151). */
export const ESTADOS_DA_SINCRONIZACAO = Object.freeze({
  PENDENTE: 'pendente',
  SINCRONIZADA: 'sincronizada',
  FALHOU: 'falhou',
});

/** Estado da última leitura de ocupado de um vínculo (CHECK da migration 0151). */
export const ESTADOS_DA_LEITURA = Object.freeze({
  OK: 'ok',
  GOOGLE_INDISPONIVEL: 'google_indisponivel',
});

/** Aviso que a consulta de disponibilidade devolve quando usou cache velho (ou nenhum). */
export const AVISO_GOOGLE_INDISPONIVEL = 'google_indisponivel';

/** Tempos da integração. */
export const TEMPOS_DO_GOOGLE = Object.freeze({
  /** Validade do `state` do OAuth (anti-CSRF). */
  ESTADO_VALIDO_MS: 10 * 60_000,
  /** O cache de ocupado vale por este tempo; depois, lê de novo (e, se falhar, usa o velho). */
  CACHE_DE_OCUPADO_MS: 2 * 60_000,
  /** Folga ao ler ocupado em volta da janela pedida (um dia de cada lado). */
  FOLGA_DE_LEITURA_MS: 86_400_000,
  /** Renova o access token um pouco antes de vencer. */
  MARGEM_DO_TOKEN_MS: 60_000,
  /** Tempo máximo de uma chamada ao Google. */
  TEMPO_DA_CHAMADA_MS: 10_000,
});

/** Espera crescente da sincronização de escrita: `BASE * 2^(tentativa-1)`, até `TETO`. */
export const ESPERA_DA_SINCRONIZACAO = Object.freeze({
  BASE_MS: 30_000,
  TETO_MS: 6 * 60 * 60_000,
  /** Na `MAXIMO_DE_TENTATIVAS`ª falha, a reserva fica `falhou` até alguém reprocessar. */
  MAXIMO_DE_TENTATIVAS: 8,
  /** Reservas processadas numa rodada do worker. */
  LOTE: 50,
  /** Intervalo da rodada do worker. */
  INTERVALO_MS: 15_000,
});

/** O consumidor do C1 que marca as reservas para sincronizar (fonte `agenda`). */
export const CONSUMIDOR_DO_GOOGLE = Object.freeze({
  NOME: 'agenda_google',
  FONTE: 'agenda',
  TIPOS: Object.freeze(['agenda.reserva_*']),
  INTERVALO_MS: 5_000,
});

/**
 * Prefixo do id dos eventos que a Matiz cria no Google: `reserva` + o id da reserva sem hífens
 * (só caracteres de base32hex, como o Google exige). Torna a criação idempotente e permite
 * ignorar os próprios eventos na leitura de ocupado.
 */
export const PREFIXO_DO_EVENTO = 'reserva';

/** Título fixo do evento no Google: nada do cliente vai para lá. */
export const TITULO_DO_EVENTO = 'Reserva na Matiz';

/** Descrição fixa do evento no Google. */
export const DESCRICAO_DO_EVENTO =
  'Horário reservado pela Matiz. Para remarcar ou cancelar, use a Matiz: ela é a fonte da verdade.';

/** Motivo do retorno do OAuth para o front (`/configuracoes?google=erro&motivo=`). */
export const MOTIVOS_DO_RETORNO = Object.freeze({
  NEGADO: 'negado',
  ESTADO_INVALIDO: 'estado_invalido',
  ESTADO_EXPIRADO: 'estado_expirado',
  FALHA_GOOGLE: 'falha_google',
  NAO_CONFIGURADO: 'nao_configurado',
});

/** `details.motivo` dos erros HTTP da integração. */
export const MOTIVOS_DE_ERRO = Object.freeze({
  NAO_CONFIGURADO: 'nao_configurado',
  REAUTORIZAR: 'reautorizar',
  SEM_CONEXAO: 'sem_conexao',
});

/** Mensagem pedida pelo produto quando faltam as credenciais. */
export const MENSAGEM_NAO_CONFIGURADO = 'Integração não configurada neste ambiente';

/** Caminho do front para onde o callback devolve o navegador. */
export const CAMINHO_DE_RETORNO_NO_FRONT = '/configuracoes';

/** `audit_log.acao` (core, append-only): só o fato, nunca o token nem a conta. */
export const AUDITORIA_DO_GOOGLE = Object.freeze({
  ENTIDADE: 'google_conexao',
  CONECTADO: 'agenda.google_conectado',
  DESCONECTADO: 'agenda.google_desconectado',
  REAUTORIZAR: 'agenda.google_reautorizar',
});

/** Limites que seguem os CHECKs das migrations 0150 e 0151. */
export const LIMITES_DO_GOOGLE = Object.freeze({
  CALENDARIO_ID_MAXIMO: 1024,
  NOME_DO_CALENDARIO_MAXIMO: 255,
  CONTA_MAXIMA: 320,
  CODIGO_DE_ERRO_MAXIMO: 60,
  /** Ocupados guardados por vínculo numa leitura (o resto é descartado: proteção de memória). */
  OCUPADOS_POR_LEITURA: 2500,
  /** Páginas lidas do Google numa listagem. */
  PAGINAS_MAXIMAS: 10,
  CALENDARIOS_MAXIMOS: 250,
});

/** Tipos de erro do provedor do Google (o service decide o que cada um significa). */
export const TIPOS_DE_ERRO_DO_GOOGLE = Object.freeze({
  /** `invalid_grant`, 401 sem conserto: o usuário precisa reconectar. */
  TOKEN_INVALIDO: 'token_invalido',
  /** 404 ou 410: o evento ou o calendário não existe mais. */
  NAO_ENCONTRADO: 'nao_encontrado',
  /** 409: já existe um evento com esse id. */
  JA_EXISTE: 'ja_existe',
  /** 403 sem cota/permissão, 400 de pedido: não adianta repetir igual. */
  RECUSADO: 'recusado',
  /** Rede, tempo esgotado, 429 ou 5xx: repetir depois. */
  TRANSITORIO: 'transitorio',
});
