/**
 * @file Documentos brasileiros. CNPJ inclui o alfanumérico (IN RFB 2.229/2024): 12 posições
 * [0-9A-Z] + 2 dígitos verificadores, cada caractere valendo o código ASCII − 48 no cálculo
 * (0–9 = 0–9, A = 17 … Z = 42).
 */
/**
 * Papéis de `usuarios.role`. `BOT` é o usuário técnico do Assistente (C2,
 * `#core/tenant/usuario-bot.js`): sem senha e sem login, nunca vem num JWT
 * (`ROLES_VALIDOS` em `#core/types/module.js` não o aceita).
 */
export const ROLES = Object.freeze({
  MASTER: 'MASTER',
  DONO: 'DONO',
  OPERADOR: 'OPERADOR',
  BOT: 'BOT',
});

export const TENANT_STATUS = Object.freeze({
  TRIAL: 'trial',
  ACTIVE: 'active',
  PAST_DUE: 'past_due',
  SUSPENSO: 'suspenso',
  CANCELADO: 'cancelado',
});

export const HTTP_STATUS = Object.freeze({
  OK: 200,
  CREATED: 201,
  BAD_REQUEST: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  GONE: 410,
  UNPROCESSABLE_ENTITY: 422,
  TOO_MANY_REQUESTS: 429,
  INTERNAL_SERVER_ERROR: 500,
  SERVICE_UNAVAILABLE: 503,
});

export const HTTP_ERROR_STATUS_RANGE = Object.freeze({
  MIN: 400,
  MAX: 599,
});

export const TIME_UNITS = Object.freeze({
  MILLISECONDS_PER_SECOND: 1_000,
});

/** Fuso padrão de tenant novo (espelha o DEFAULT de `tenants.fuso_horario`). */
export const FUSO_HORARIO_PADRAO = 'America/Sao_Paulo';

/**
 * Tetos de tamanho das entradas. São folgados de propósito: barram abuso sem recusar o que já
 * está gravado. Coluna VARCHAR ou tela com limite menor mandam no limite do próprio campo.
 */
export const TEXT_LIMITS = Object.freeze({
  NON_EMPTY_MIN_LENGTH: 1,
  /** Chave, identificador de campo, slug, status e tipo. */
  CHAVE: 100,
  TELEFONE: 40,
  /** Data ou instante em texto. */
  DATA: 40,
  NOME: 200,
  BUSCA: 200,
  EMAIL: 320,
  TEXTO_CURTO: 500,
  SENHA: 1_000,
  CURSOR: 1_000,
  URL: 2_048,
  TEXTO_LONGO: 5_000,
  TOKEN: 8_192,
  TEXTO_EXTENSO: 20_000,
});

/** Tetos de quantidade de itens em lista de entrada. */
export const LIST_LIMITS = Object.freeze({
  PEQUENA: 50,
  MEDIA: 200,
  GRANDE: 1_000,
});

export const PAGINATION = Object.freeze({
  MIN_PAGE: 1,
  DEFAULT_PAGE: 1,
  MIN_ITEMS_PER_PAGE: 1,
  DEFAULT_ITEMS_PER_PAGE: 20,
  MAX_ITEMS_PER_PAGE: 100,
});

/** Telefone internacional E.164: dígitos depois do `+` (DDI incluído). */
export const E164_PHONE = Object.freeze({
  MIN_DIGITS: 8,
  MAX_DIGITS: 15,
});

export const BRAZIL_PHONE = Object.freeze({
  AREA_CODE_LENGTH: 2,
  LANDLINE_LENGTH: 10,
  MOBILE_LENGTH: 11,
  LANDLINE_PREFIX_END: 6,
  MOBILE_PREFIX_END: 7,
});

/**
 * Documentos brasileiros. CNPJ inclui o alfanumérico (IN RFB 2.229/2024):
 * 12 posições [0-9A-Z] + 2 dígitos verificadores, cada caractere valendo
 * o código ASCII − 48 no cálculo (0–9 = 0–9, A = 17 … Z = 42).
 */
export const BRAZIL_DOCUMENTS = Object.freeze({
  CPF_LENGTH: 11,
  CNPJ_LENGTH: 14,
  CEP_LENGTH: 8,
  CHECK_DIGITS: 2,
  MODULO: 11,
  /** Resto abaixo disso → dígito 0. */
  MIN_REMAINDER: 2,
  CPF_FIRST_WEIGHT: 10,
  CNPJ_MAX_WEIGHT: 9,
  CNPJ_MIN_WEIGHT: 2,
  CHAR_OFFSET: 48,
  CPF_MASK: /^(\d{3})(\d{3})(\d{3})(\d{2})$/,
  CNPJ_MASK: /^([0-9A-Z]{2})([0-9A-Z]{3})([0-9A-Z]{3})([0-9A-Z]{4})(\d{2})$/,
  CEP_MASK: /^(\d{5})(\d{3})$/,
});

export const CURRENCY = Object.freeze({
  CENTS_PER_UNIT: 100,
});

/** @typedef {typeof TENANT_STATUS[keyof typeof TENANT_STATUS]} TenantStatus */
