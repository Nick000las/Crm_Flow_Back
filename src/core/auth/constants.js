/**
 * @file Sessões de tenant e admin persistidas em cookies httpOnly distintos. O cookie vive o
 * mesmo tanto que o refresh token que carrega.
 */
const MILLISECONDS_PER_MINUTE = 60_000;
const SECONDS_PER_MINUTE = 60;
const ACTIVATION_CODE_EXPIRATION_MINUTES = 10;
const ACTIVATION_TOKEN_EXPIRATION_MINUTES = 10;
const LOGIN_MFA_EXPIRATION_MINUTES = 5;
const REFRESH_TOKEN_EXPIRATION_DAYS = 7;
const SECONDS_PER_DAY = 24 * 60 * 60;

export const JWT_EXPIRATION = Object.freeze({
  ACCESS_TOKEN: '15m',
  REFRESH_TOKEN: `${REFRESH_TOKEN_EXPIRATION_DAYS}d`,
  PASSWORD_ACTIVATION_TOKEN: `${ACTIVATION_TOKEN_EXPIRATION_MINUTES}m`,
  LOGIN_MFA_TOKEN: `${LOGIN_MFA_EXPIRATION_MINUTES}m`,
});

export const PASSWORD_ACTIVATION = Object.freeze({
  CODE_LENGTH: 6,
  CODE_MIN_VALUE: 100_000,
  CODE_MAX_VALUE_EXCLUSIVE: 1_000_000,
  CODE_HASH_ROUNDS: 10,
  MAX_ATTEMPTS: 5,
  ATTEMPT_INCREMENT: 1,
  EXPECTED_UPDATE_COUNT: 1,
  RESEND_COOLDOWN_MS: MILLISECONDS_PER_MINUTE,
  RESEND_COOLDOWN_SECONDS: MILLISECONDS_PER_MINUTE / 1_000,
  EXPIRATION_MINUTES: ACTIVATION_CODE_EXPIRATION_MINUTES,
  EXPIRATION_MS: ACTIVATION_CODE_EXPIRATION_MINUTES * MILLISECONDS_PER_MINUTE,
  TOKEN_EXPIRATION_SECONDS: ACTIVATION_TOKEN_EXPIRATION_MINUTES * SECONDS_PER_MINUTE,
});

export const LOGIN_MFA = Object.freeze({
  CODE_LENGTH: 6,
  CODE_MIN_VALUE: 100_000,
  CODE_MAX_VALUE_EXCLUSIVE: 1_000_000,
  CODE_HASH_ROUNDS: 10,
  MAX_ATTEMPTS: 5,
  ATTEMPT_INCREMENT: 1,
  EXPECTED_UPDATE_COUNT: 1,
  RESEND_COOLDOWN_MS: MILLISECONDS_PER_MINUTE,
  // mais curto que ativação de senha (10min) — bloqueia um login ativo, não um cadastro
  EXPIRATION_MINUTES: LOGIN_MFA_EXPIRATION_MINUTES,
  EXPIRATION_MS: LOGIN_MFA_EXPIRATION_MINUTES * MILLISECONDS_PER_MINUTE,
  TOKEN_EXPIRATION_SECONDS: LOGIN_MFA_EXPIRATION_MINUTES * SECONDS_PER_MINUTE,
});

/**
 * Sessões de tenant e admin persistidas em cookies httpOnly distintos. O cookie
 * vive o mesmo tanto que o refresh token que carrega.
 */
export const REFRESH_SESSION = Object.freeze({
  COOKIE_NAME: 'refresh_token',
  ADMIN_COOKIE_NAME: 'admin_refresh_token',
  COOKIE_PATH: '/',
  LEGACY_COOKIE_PATH: '/auth',
  TOKEN_EXPIRATION_SECONDS: REFRESH_TOKEN_EXPIRATION_DAYS * SECONDS_PER_DAY,
});

const LOGIN_LIMIT_WINDOW_MINUTES = 15;

/**
 * Limite de tentativas no login (S0-01). Janela fixa: começa na primeira
 * falha e, quando passa, a contagem volta a zero.
 */
export const LOGIN_RATE_LIMIT = Object.freeze({
  WINDOW_MS: LOGIN_LIMIT_WINDOW_MINUTES * MILLISECONDS_PER_MINUTE,
  // senha errada para o mesmo e-mail + IP
  MAX_PASSWORD_FAILURES_PER_EMAIL_IP: 5,
  // senha errada vinda do mesmo IP, qualquer e-mail
  MAX_PASSWORD_FAILURES_PER_IP: 30,
  // "e-mail não encontrado" na identificação, por IP
  MAX_UNKNOWN_EMAILS_PER_IP: 20,
  KEY_PREFIX: 'auth:falhas:',
  MESSAGE: 'Muitas tentativas. Tente de novo em alguns minutos.',
});

export const PASSWORD_POLICY = Object.freeze({
  MIN_LENGTH: 8,
  HASH_ROUNDS: 12,
});

export const PASSWORD_RECOVERY = Object.freeze({
  ...PASSWORD_ACTIVATION,
  PURPOSE: 'recuperacao_senha',
});

export const JWT_SECRET_MIN_LENGTH = 32;

/**
 * Preferências de interface do usuário (S2-019 e S2-020). `PADRAO` é o que a
 * API devolve para quem nunca salvou e completa o que faltar no que foi salvo.
 */
export const PREFERENCIAS_INTERFACE = Object.freeze({
  MAX_GRUPOS_ABERTOS: 30,
  MAX_TAMANHO_GRUPO: 40,
  PADRAO: Object.freeze({
    menu: Object.freeze({ recolhido: false, gruposAbertos: Object.freeze([]) }),
  }),
});
