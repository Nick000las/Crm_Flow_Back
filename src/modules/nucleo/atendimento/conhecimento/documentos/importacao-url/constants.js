/**
 * @file Constantes da importação de página por URL (S2-C02, BC-02): limites por tenant, limites
 * da busca na rede, motivos de recusa (lista fechada, a tela traduz) e mensagens públicas.
 * Os valores fechados espelham os CHECKs da migration 0162.
 */

const BYTES_POR_MB = 1_024 * 1_024;
const MS_POR_SEGUNDO = 1_000;
const MS_POR_MINUTO = 60 * MS_POR_SEGUNDO;
const MS_POR_HORA = 60 * MS_POR_MINUTO;

/** `documentos_conhecimento.origem`. */
export const ORIGENS_DO_DOCUMENTO = Object.freeze({ ARQUIVO: 'arquivo', URL: 'url' });

/** `importacoes_url_conhecimento.resultado`. */
export const RESULTADOS_DA_IMPORTACAO = Object.freeze({
  EM_ANDAMENTO: 'em_andamento',
  OK: 'ok',
  /** Recusada por segurança ou por regra da URL (privada, robots, tipo errado...). */
  RECUSADA: 'recusada',
  /** A página não pôde ser lida (rede, tempo, erro do site). */
  FALHA: 'falha',
});

/** Limites por tenant. */
export const LIMITES_DA_IMPORTACAO = Object.freeze({
  PAGINAS_POR_TENANT: 50,
  IMPORTACOES_POR_HORA: 10,
  JANELA_MS: MS_POR_HORA,
  /** Uma importação em andamento mais velha que isto é tida como perdida (não trava o tenant). */
  EM_ANDAMENTO_VALIDO_MS: 2 * MS_POR_MINUTO,
  URL_MAXIMA: 2_048,
  /** Texto da página guardado (acima disso corta e avisa). */
  CARACTERES_MAXIMOS: 100_000,
  /** Menos que isto de texto principal: "sem texto" (página só de imagem, vazia ou com JS). */
  CARACTERES_MINIMOS: 40,
  /** `main`/`article` só vale como texto principal com pelo menos isto. */
  PRINCIPAL_MINIMO: 200,
  TITULO_MAXIMO: 200,
});

/** A busca na rede. */
export const BUSCA_DA_PAGINA = Object.freeze({
  TIMEOUT_MS: 10 * MS_POR_SEGUNDO,
  /** Tempo total de uma importação (todas as etapas, redirecionamentos e robots.txt). */
  TIMEOUT_TOTAL_MS: 20 * MS_POR_SEGUNDO,
  CORPO_MAXIMO_BYTES: BYTES_POR_MB,
  ROBOTS_MAXIMO_BYTES: 128 * 1_024,
  REDIRECIONAMENTOS_MAXIMOS: 3,
  PORTAS: Object.freeze({ http: 80, https: 443 }),
  USER_AGENT: 'FlowCRM-Importador/1.0 (leitor da base de conhecimento do cliente)',
  TOKEN_DO_ROBOTS: 'flowcrm-importador',
  TIPOS_ACEITOS: Object.freeze(['text/html', 'text/plain']),
  STATUS_REDIRECIONAMENTO: Object.freeze([301, 302, 303, 307, 308]),
});

/** `importacoes_url_conhecimento.motivo` e `details.motivo` das respostas. */
export const MOTIVOS_DA_IMPORTACAO = Object.freeze({
  URL_INVALIDA: 'url_invalida',
  PROTOCOLO_NAO_ACEITO: 'protocolo_nao_aceito',
  CREDENCIAIS_NA_URL: 'credenciais_na_url',
  PORTA_NAO_ACEITA: 'porta_nao_aceita',
  ENDERECO_PRIVADO: 'endereco_privado',
  DNS_FALHOU: 'dns_falhou',
  REDIRECIONAMENTOS_DEMAIS: 'redirecionamentos_demais',
  REDIRECIONAMENTO_INVALIDO: 'redirecionamento_invalido',
  TIPO_NAO_ACEITO: 'tipo_nao_aceito',
  PAGINA_GRANDE: 'pagina_grande',
  PAGINA_INACESSIVEL: 'pagina_inacessivel',
  TEMPO_ESGOTADO: 'tempo_esgotado',
  BLOQUEADA_PELO_ROBOTS: 'bloqueada_pelo_robots',
  SEM_TEXTO: 'sem_texto',
  LIMITE_DE_PAGINAS: 'limite_de_paginas',
  LIMITE_POR_HORA: 'limite_por_hora',
  IMPORTACAO_EM_ANDAMENTO: 'importacao_em_andamento',
  CONTEUDO_DUPLICADO: 'conteudo_duplicado',
  LIMITE_DE_DOCUMENTOS: 'limite_de_documentos',
  ARMAZENAMENTO_INDISPONIVEL: 'armazenamento_indisponivel',
  FALHA_INTERNA: 'falha_interna',
});

/** Mensagens públicas (português claro, dizem o que fazer). */
export const MENSAGENS_DA_IMPORTACAO = Object.freeze({
  [MOTIVOS_DA_IMPORTACAO.URL_INVALIDA]:
    'Esse endereço não parece uma URL válida. Cole o endereço completo, como https://seusite.com.br/servicos.',
  [MOTIVOS_DA_IMPORTACAO.PROTOCOLO_NAO_ACEITO]:
    'Só aceitamos endereços que começam com http:// ou https://.',
  [MOTIVOS_DA_IMPORTACAO.CREDENCIAIS_NA_URL]:
    'Tire o usuário e a senha do endereço: só importamos páginas públicas.',
  [MOTIVOS_DA_IMPORTACAO.PORTA_NAO_ACEITA]:
    'Só aceitamos endereços nas portas padrão do site (sem ":porta" no endereço).',
  [MOTIVOS_DA_IMPORTACAO.ENDERECO_PRIVADO]:
    'Esse endereço aponta para uma rede interna ou privada. Só importamos páginas públicas da internet.',
  [MOTIVOS_DA_IMPORTACAO.DNS_FALHOU]:
    'Não encontramos esse site. Confira se o endereço está certo.',
  [MOTIVOS_DA_IMPORTACAO.REDIRECIONAMENTOS_DEMAIS]:
    'A página redireciona demais (mais de 3 vezes). Use o endereço final da página.',
  [MOTIVOS_DA_IMPORTACAO.REDIRECIONAMENTO_INVALIDO]:
    'A página redireciona para um endereço que não podemos importar. Use o endereço final da página.',
  [MOTIVOS_DA_IMPORTACAO.TIPO_NAO_ACEITO]:
    'Esse endereço não é uma página de texto (HTML). Para PDF, DOCX ou TXT, envie o arquivo.',
  [MOTIVOS_DA_IMPORTACAO.PAGINA_GRANDE]:
    'A página passa de 1 MB. Importe uma página menor ou envie o conteúdo como documento.',
  [MOTIVOS_DA_IMPORTACAO.PAGINA_INACESSIVEL]:
    'Não conseguimos abrir essa página (o site respondeu com erro ou não respondeu). Tente de novo mais tarde.',
  [MOTIVOS_DA_IMPORTACAO.TEMPO_ESGOTADO]:
    'O site demorou demais para responder (mais de 10 segundos). Tente de novo mais tarde.',
  [MOTIVOS_DA_IMPORTACAO.BLOQUEADA_PELO_ROBOTS]:
    'O site pede, no robots.txt, que robôs não leiam essa página. Copie o texto e envie como documento TXT.',
  [MOTIVOS_DA_IMPORTACAO.SEM_TEXTO]:
    'Não encontramos texto nessa página. Páginas que montam o conteúdo com JavaScript não funcionam: copie o texto e envie como documento TXT.',
  [MOTIVOS_DA_IMPORTACAO.LIMITE_DE_PAGINAS]:
    'A base já tem 50 páginas importadas. Exclua uma página para importar outra.',
  [MOTIVOS_DA_IMPORTACAO.LIMITE_POR_HORA]:
    'Você já fez 10 importações na última hora. Espere um pouco e tente de novo.',
  [MOTIVOS_DA_IMPORTACAO.IMPORTACAO_EM_ANDAMENTO]:
    'Já existe uma importação em andamento. Espere ela terminar para importar outra página.',
  [MOTIVOS_DA_IMPORTACAO.CONTEUDO_DUPLICADO]:
    'Esse conteúdo já está na base de conhecimento (em outro documento).',
  [MOTIVOS_DA_IMPORTACAO.LIMITE_DE_DOCUMENTOS]:
    'A base de conhecimento chegou ao limite de 100 documentos. Exclua algum para continuar.',
  [MOTIVOS_DA_IMPORTACAO.ARMAZENAMENTO_INDISPONIVEL]:
    'Não foi possível guardar a página agora. Tente novamente.',
  [MOTIVOS_DA_IMPORTACAO.FALHA_INTERNA]: 'Não foi possível importar a página. Tente novamente.',
  NAO_ENCONTRADO: 'Documento não encontrado',
  NAO_E_DE_URL: 'Só páginas importadas por URL podem ser reimportadas',
});

/** Motivos que são recusa por segurança ou regra (`recusada`); os demais são `falha`. */
export const MOTIVOS_DE_RECUSA = Object.freeze(
  new Set([
    MOTIVOS_DA_IMPORTACAO.URL_INVALIDA,
    MOTIVOS_DA_IMPORTACAO.PROTOCOLO_NAO_ACEITO,
    MOTIVOS_DA_IMPORTACAO.CREDENCIAIS_NA_URL,
    MOTIVOS_DA_IMPORTACAO.PORTA_NAO_ACEITA,
    MOTIVOS_DA_IMPORTACAO.ENDERECO_PRIVADO,
    MOTIVOS_DA_IMPORTACAO.REDIRECIONAMENTOS_DEMAIS,
    MOTIVOS_DA_IMPORTACAO.REDIRECIONAMENTO_INVALIDO,
    MOTIVOS_DA_IMPORTACAO.TIPO_NAO_ACEITO,
    MOTIVOS_DA_IMPORTACAO.PAGINA_GRANDE,
    MOTIVOS_DA_IMPORTACAO.BLOQUEADA_PELO_ROBOTS,
    MOTIVOS_DA_IMPORTACAO.SEM_TEXTO,
    MOTIVOS_DA_IMPORTACAO.CONTEUDO_DUPLICADO,
  ]),
);
