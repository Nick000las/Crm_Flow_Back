/**
 * @file Constantes do log de acessos (M4 da sprint de negócio): eventos, escopos, retenção e
 * tamanhos das colunas (migration 0111).
 */

export const EVENTO_ACESSO = Object.freeze({
  LOGIN_SUCESSO: 'login_sucesso',
  LOGIN_FALHA: 'login_falha',
  LOGIN_BLOQUEADO: 'login_bloqueado',
  MFA_ENVIADO: 'mfa_enviado',
  MFA_FALHA: 'mfa_falha',
  REFRESH: 'refresh',
  REFRESH_FALHA: 'refresh_falha',
  LOGOUT: 'logout',
  IMPERSONACAO_INICIO: 'impersonacao_inicio',
});

export const ESCOPO_ACESSO = Object.freeze({ TENANT: 'tenant', ADMIN: 'admin' });

/** Decisão do dono (11/12): 6 meses. */
export const LIMITES_ACESSO = Object.freeze({
  RETENCAO_MESES: 6,
  POR_PAGINA_MAX: 100,
  DISPOSITIVO_MAX: 300,
  IP_MAX: 64,
  MOTIVO_MAX: 60,
});
