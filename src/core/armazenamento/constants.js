/**
 * @file Constantes do armazenamento privado de arquivos (C5, docs/bot/contratos.md). Os valores fechados espelham os CHECKs da migration 0054:…
 */
/**
 * Constantes do armazenamento privado de arquivos (C5, docs/bot/contratos.md).
 * Os valores fechados espelham os CHECKs da migration 0054: mudar um é mudar o
 * outro.
 */

const BYTES_POR_KB = 1024;
const BYTES_POR_GB_DECIMAL = 1_000_000_000;
const TETO_MB = 16;
const COTA_PADRAO_GB = 10;
const TTL_MAXIMO = 300;

/** Grupos de tipo: definem a `disposicao` da URL de leitura. */
export const GRUPOS_DE_TIPO = Object.freeze({
  IMAGEM: 'imagem',
  AUDIO: 'audio',
  VIDEO: 'video',
  DOCUMENTO: 'documento',
});

/**
 * Assinaturas (números mágicos) conferidas nos bytes iniciais. Cada uma é uma
 * lista de alternativas; uma alternativa é uma lista de `{ posicao, bytes }`,
 * e `mascara` (opcional) é aplicada byte a byte antes de comparar.
 */
export const ASSINATURAS = Object.freeze({
  JPEG: [[{ posicao: 0, bytes: [0xff, 0xd8, 0xff] }]],
  PNG: [[{ posicao: 0, bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] }]],
  // RIFF....WEBP
  WEBP: [
    [
      { posicao: 0, bytes: [0x52, 0x49, 0x46, 0x46] },
      { posicao: 8, bytes: [0x57, 0x45, 0x42, 0x50] },
    ],
  ],
  // OggS
  OGG: [[{ posicao: 0, bytes: [0x4f, 0x67, 0x67, 0x53] }]],
  // %PDF
  PDF: [[{ posicao: 0, bytes: [0x25, 0x50, 0x44, 0x46] }]],
  // `ftyp` no byte 4: MP4, M4A e 3GP.
  FTYP: [[{ posicao: 4, bytes: [0x66, 0x74, 0x79, 0x70] }]],
  // ID3, ou o sync de quadro 0xFFE (11 bits).
  MP3: [
    [{ posicao: 0, bytes: [0x49, 0x44, 0x33] }],
    [{ posicao: 0, bytes: [0xff, 0xe0], mascara: [0xff, 0xe0] }],
  ],
  // ADTS (sync 0xFFF, 12 bits) ou ADIF. Fora da lista do dono: ver docs.
  AAC: [
    [{ posicao: 0, bytes: [0xff, 0xf0], mascara: [0xff, 0xf6] }],
    [{ posicao: 0, bytes: [0x41, 0x44, 0x49, 0x46] }],
  ],
  // #!AMR
  AMR: [[{ posicao: 0, bytes: [0x23, 0x21, 0x41, 0x4d, 0x52] }]],
  // PK\x03\x04: ZIP (o DOCX é um ZIP).
  ZIP: [[{ posicao: 0, bytes: [0x50, 0x4b, 0x03, 0x04] }]],
});

/**
 * Tipo sem número mágico (texto puro): no lugar da assinatura, o conteúdo não pode ter byte
 * nulo, que denuncia binário.
 */
export const ASSINATURA_DE_TEXTO = 'TEXTO';

/** Quantos bytes iniciais bastam para conferir qualquer assinatura acima. */
export const BYTES_DA_ASSINATURA = 12;

/**
 * Tipos aceitos (decisão do dono, 29/11/2026): MIME → grupo, extensões
 * esperadas e assinatura dos bytes.
 *
 * @type {Readonly<Record<string, { grupo: string, extensoes: readonly string[], assinatura: keyof typeof ASSINATURAS }>>}
 */
export const TIPOS_ACEITOS = Object.freeze({
  'image/jpeg': { grupo: GRUPOS_DE_TIPO.IMAGEM, extensoes: ['jpg', 'jpeg'], assinatura: 'JPEG' },
  'image/png': { grupo: GRUPOS_DE_TIPO.IMAGEM, extensoes: ['png'], assinatura: 'PNG' },
  'image/webp': { grupo: GRUPOS_DE_TIPO.IMAGEM, extensoes: ['webp'], assinatura: 'WEBP' },
  'audio/ogg': { grupo: GRUPOS_DE_TIPO.AUDIO, extensoes: ['ogg', 'opus'], assinatura: 'OGG' },
  'audio/mpeg': { grupo: GRUPOS_DE_TIPO.AUDIO, extensoes: ['mp3'], assinatura: 'MP3' },
  'audio/mp4': { grupo: GRUPOS_DE_TIPO.AUDIO, extensoes: ['m4a', 'mp4'], assinatura: 'FTYP' },
  'audio/aac': { grupo: GRUPOS_DE_TIPO.AUDIO, extensoes: ['aac'], assinatura: 'AAC' },
  'audio/amr': { grupo: GRUPOS_DE_TIPO.AUDIO, extensoes: ['amr'], assinatura: 'AMR' },
  'video/mp4': { grupo: GRUPOS_DE_TIPO.VIDEO, extensoes: ['mp4'], assinatura: 'FTYP' },
  'video/3gpp': { grupo: GRUPOS_DE_TIPO.VIDEO, extensoes: ['3gp'], assinatura: 'FTYP' },
  'application/pdf': {
    grupo: GRUPOS_DE_TIPO.DOCUMENTO,
    extensoes: ['pdf'],
    assinatura: 'PDF',
  },
});

/**
 * Tipos aceitos só quando o módulo pede (`guardarArquivo({ tiposSobPedido })`): a base de
 * conhecimento do atendimento (S2-C01) guarda DOCX e TXT, que a mídia da conversa continua
 * recusando. Mesma forma de `TIPOS_ACEITOS`; `assinatura` pode ser `ASSINATURA_DE_TEXTO`.
 *
 * @type {Readonly<Record<string, { grupo: string, extensoes: readonly string[], assinatura: string }>>}
 */
export const TIPOS_SOB_PEDIDO = Object.freeze({
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': {
    grupo: GRUPOS_DE_TIPO.DOCUMENTO,
    extensoes: ['docx'],
    assinatura: 'ZIP',
  },
  'text/plain': {
    grupo: GRUPOS_DE_TIPO.DOCUMENTO,
    extensoes: ['txt'],
    assinatura: ASSINATURA_DE_TEXTO,
  },
  // Exportação das conversas de um titular (S2-G11, LGPD): JSON de texto, sem byte nulo.
  'application/json': {
    grupo: GRUPOS_DE_TIPO.DOCUMENTO,
    extensoes: ['json'],
    assinatura: ASSINATURA_DE_TEXTO,
  },
});

/** Teto por arquivo: 16 MB (16 × 1024 × 1024 bytes). */
export const TETO_POR_ARQUIVO_BYTES = TETO_MB * BYTES_POR_KB * BYTES_POR_KB;

/** GB decimal (10⁹ bytes), a unidade da cota do provedor e do alerta. */
export const BYTES_POR_GB = BYTES_POR_GB_DECIMAL;

/** Cota total da plataforma sem `STORAGE_COTA_BYTES`: 10 GB. */
export const COTA_PADRAO_BYTES = COTA_PADRAO_GB * BYTES_POR_GB;

/** URL de leitura: padrão e máximo de 300 s. */
export const TTL_URL = Object.freeze({ PADRAO_SEGUNDOS: TTL_MAXIMO, MAXIMO_SEGUNDOS: TTL_MAXIMO });

/** `arquivos.estado`. */
export const ESTADOS_DO_ARQUIVO = Object.freeze({
  DISPONIVEL: 'disponivel',
  INDISPONIVEL: 'indisponivel',
  EXCLUIDO: 'excluido',
});

/** `arquivos.motivo`: por que o arquivo ficou indisponível. */
export const MOTIVOS_DE_INDISPONIVEL = Object.freeze({
  SEM_PROVEDOR: 'sem_provedor',
  COTA_ESTOURADA: 'cota_estourada',
  FALHA_PROVEDOR: 'falha_provedor',
});

/** `Content-Disposition` da URL de leitura. */
export const DISPOSICOES = Object.freeze({ INLINE: 'inline', ANEXO: 'attachment' });

/** `details.motivo` do 400 de arquivo recusado (o código HTTP é `VALIDATION_ERROR`). */
export const RECUSAS = Object.freeze({
  TIPO_NAO_ACEITO: 'tipo_nao_aceito',
  EXTENSAO_NAO_BATE: 'extensao_nao_bate',
  ACIMA_DO_TETO: 'acima_do_teto',
  ASSINATURA_NAO_BATE: 'assinatura_nao_bate',
  SEM_CONTEUDO: 'sem_conteudo',
});

/**
 * Alerta de cota aos MASTER (decisão do dono, 29/11/2026). `nivel` é a
 * porcentagem; cada nível manda no máximo um e-mail por dia, contado no fuso
 * da plataforma.
 */
export const ALERTA_DE_COTA = Object.freeze({
  NIVEIS: Object.freeze({ AVISO: 80, ESGOTADA: 100 }),
  FUSO_DO_DIA: 'America/Sao_Paulo',
  CASAS_DO_GB: 2,
  CASAS_DO_PERCENTUAL: 2,
  /** @param {number} nivel */
  assunto: (nivel) => `CRMFlow: armazenamento em ${nivel}% da cota`,
  /** @param {{ percentual: string, usadoGb: string, cotaGb: string }} valores */
  corpo: ({ percentual, usadoGb, cotaGb }) =>
    `O armazenamento de arquivos está em ${percentual}% da cota (${usadoGb} GB de ${cotaGb} GB). Ao chegar a 100%, arquivos novos ficam indisponíveis e as conversas seguem só em texto.`,
});

/** Porcentagem: base do cálculo. */
export const CEM_POR_CENTO = 100;

/** Base do arredondamento em casas decimais. */
export const BASE_DECIMAL = 10;

/** Tempo limite das chamadas ao provedor S3 e quantas tentativas o SDK faz. */
export const PROVEDOR_S3 = Object.freeze({
  TEMPO_LIMITE_MS: 15_000,
  CONEXAO_LIMITE_MS: 5_000,
  TENTATIVAS: 3,
});

/** Reprocessamento das exclusões pendentes (worker do atendimento). */
export const EXCLUSAO_PENDENTE = Object.freeze({
  /** 15 minutos. */
  INTERVALO_MS: 900_000,
  LOTE: 100,
});

/** Lote de `excluirArquivosDoTenant`. */
export const LOTE_DE_EXCLUSAO = 200;
