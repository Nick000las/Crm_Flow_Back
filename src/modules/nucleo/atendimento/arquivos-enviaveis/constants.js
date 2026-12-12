/**
 * @file Constantes da biblioteca de arquivos enviáveis (S2-D01, RESP-12): tipos, limites do projeto,
 * estados, ações da auditoria e mensagens. Os valores fechados espelham os CHECKs das migrations
 * 0164 e 0165: mudar um é mudar o outro.
 */

const BYTES_POR_MB = 1_024 * 1_024;

/** `arquivos_enviaveis.tipo` (o `midia` do envio do C9). */
export const TIPOS_DE_ARQUIVO_ENVIAVEL = Object.freeze({
  DOCUMENTO: 'documento',
  IMAGEM: 'imagem',
  AUDIO: 'audio',
});

/** `arquivos_enviaveis.estado`. */
export const ESTADOS_DO_ARQUIVO_ENVIAVEL = Object.freeze({
  ATIVO: 'ativo',
  ARQUIVADO: 'arquivado',
});

/** `arquivos_enviaveis_auditoria.acao`. */
export const ACOES_DA_BIBLIOTECA = Object.freeze({
  ENVIADO: 'enviado',
  EDITADO: 'editado',
  ARQUIVADO: 'arquivado',
  REATIVADO: 'reativado',
  REMOVIDO: 'removido',
});

/**
 * Tipos aceitos: o que a Cloud API envia (documento PDF, imagem JPEG ou PNG, áudio) dentro do que
 * o armazenamento (C5) guarda. WebP, vídeo, DOCX e TXT ficam de fora: o WhatsApp não os envia
 * como imagem/documento comum nesta entrega.
 */
export const MIMES_DA_BIBLIOTECA = Object.freeze([
  'application/pdf',
  'image/jpeg',
  'image/png',
  'audio/ogg',
  'audio/mpeg',
  'audio/mp4',
  'audio/aac',
  'audio/amr',
]);

/**
 * Limites do PROJETO, menores que os do WhatsApp (documento até 100 MB, imagem até 5 MB, áudio
 * até 16 MB) e que o teto do C5 (16 MB): arquivo grande demora a baixar no celular do cliente.
 */
export const LIMITES_DOS_ARQUIVOS_ENVIAVEIS = Object.freeze({
  ARQUIVOS_POR_TENANT: 50,
  ESPACO_POR_TENANT_BYTES: 200 * BYTES_POR_MB,
  TAMANHO_POR_TIPO_BYTES: Object.freeze({
    [TIPOS_DE_ARQUIVO_ENVIAVEL.DOCUMENTO]: 10 * BYTES_POR_MB,
    [TIPOS_DE_ARQUIVO_ENVIAVEL.IMAGEM]: 5 * BYTES_POR_MB,
    [TIPOS_DE_ARQUIVO_ENVIAVEL.AUDIO]: 10 * BYTES_POR_MB,
  }),
  TAMANHO_MAXIMO_DO_UPLOAD_BYTES: 10 * BYTES_POR_MB,
  NOME_MAXIMO: 120,
  QUANDO_MINIMO: 3,
  QUANDO_MAXIMO: 300,
  TAGS_MAXIMAS: 10,
  TAG_MAXIMA: 30,
});

/**
 * O que entra no prompt do modelo (só com a ferramenta `enviar_arquivo` liberada). A lista é
 * curta de propósito: custa tokens em toda rodada.
 */
export const LIMITES_NO_PROMPT = Object.freeze({
  ITENS: 20,
  NOME: 60,
  QUANDO: 120,
  /** Estimativa conservadora para português (a mesma da divisão de trechos da base). */
  CARACTERES_POR_TOKEN: 4,
  /** Teto de tokens estimados do bloco inteiro (medido em teste). */
  TOKENS_MAXIMOS: 1_500,
});

export const PREFIXO_DO_LOG = '[atendimento:arquivos-enviaveis]';

/** `details.motivo` dos 409/400 que a tela traduz. */
export const MOTIVOS_DA_BIBLIOTECA = Object.freeze({
  LIMITE_DE_ARQUIVOS: 'limite_de_arquivos',
  LIMITE_DE_ESPACO: 'limite_de_espaco',
  DUPLICADO: 'duplicado',
  EXECUTAVEL: 'executavel_recusado',
  TIPO_NAO_ACEITO: 'tipo_nao_aceito',
  EXTENSAO_NAO_BATE: 'extensao_nao_bate',
  ACIMA_DO_LIMITE: 'acima_do_limite',
  SEM_CONTEUDO: 'sem_conteudo',
});

export const MENSAGENS_DA_BIBLIOTECA = Object.freeze({
  NAO_MULTIPART: 'Envie o arquivo como multipart/form-data (campo "arquivo")',
  SEM_ARQUIVO: 'Envie o arquivo no campo "arquivo"',
  VAZIO: 'O arquivo está vazio',
  TIPO_NAO_ACEITO: 'Envie um PDF, uma imagem (JPG ou PNG) ou um áudio (MP3, OGG, M4A, AAC ou AMR)',
  EXECUTAVEL: 'Arquivos executáveis ou programas não podem ser enviados aos clientes',
  EXTENSAO_NAO_BATE: 'A extensão do arquivo não corresponde ao conteúdo',
  ACIMA_DO_LIMITE: 'O arquivo passa do tamanho máximo para este tipo',
  QUANDO_OBRIGATORIO: 'Diga em uma frase quando este arquivo deve ser enviado',
  DUPLICADO: 'Este arquivo já está na biblioteca',
  LIMITE_DE_ARQUIVOS: 'A biblioteca chegou ao limite de 50 arquivos',
  LIMITE_DE_ESPACO: 'A biblioteca chegou ao limite de 200 MB',
  NAO_ENCONTRADO: 'Arquivo não encontrado',
  ARQUIVADO: 'Este arquivo está arquivado. Reative-o para enviar',
  ARMAZENAMENTO_INDISPONIVEL: 'Não foi possível guardar o arquivo agora. Tente novamente',
  NAO_SAIU: 'O arquivo não pôde ser enviado agora',
});

/**
 * Assinaturas de executável e script, recusadas com motivo próprio (a lista de tipos aceitos já
 * os deixaria de fora; aqui a mensagem explica). MZ (Windows), ELF (Linux), Mach-O (macOS, 32 e 64
 * bits, nas duas ordens), CAFEBABE (Java e Mach-O universal) e `#!` (script).
 */
export const ASSINATURAS_DE_EXECUTAVEL = Object.freeze([
  [0x4d, 0x5a],
  [0x7f, 0x45, 0x4c, 0x46],
  [0xfe, 0xed, 0xfa, 0xce],
  [0xfe, 0xed, 0xfa, 0xcf],
  [0xce, 0xfa, 0xed, 0xfe],
  [0xcf, 0xfa, 0xed, 0xfe],
  [0xca, 0xfe, 0xba, 0xbe],
  [0x23, 0x21],
]);

/** Intervalos de code points tirados de nome e de texto: controle, formatação invisível e inversão de direção. */
export const CODE_POINTS_PROIBIDOS = Object.freeze({
  ATE_CONTROLE_C0: 0x1f,
  DE_C1: 0x7f,
  ATE_C1: 0x9f,
  INVISIVEIS: [0x200b, 0x200f],
  DIRECAO: [0x202a, 0x202e],
  ISOLAMENTO: [0x2066, 0x2069],
  BOM: 0xfeff,
});

/** Tempo máximo do envio do arquivo pela ferramenta do bot (o envio só entra na fila). */
export const TEMPO_DO_ENVIO_DO_BOT_MS = 15_000;

/** Folga dos schemas Zod antes do saneamento (o service corta e valida de novo). */
export const FOLGA_DO_SCHEMA = 2;
