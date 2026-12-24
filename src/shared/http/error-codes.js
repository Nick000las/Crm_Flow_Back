/**
 * @file Códigos públicos e estáveis do contrato HTTP. Mensagens podem evoluir; integrações e
 * interfaces devem tomar decisões apenas com base nestes códigos e no status HTTP.
 */
/**
 * Códigos públicos e estáveis do contrato HTTP.
 *
 * Mensagens podem evoluir; integrações e interfaces devem tomar decisões
 * apenas com base nestes códigos e no status HTTP.
 */
export const ERROR_CODES = Object.freeze({
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  // Regra de domínio exige campos para concluir a ação (ex.: mover um card).
  CAMPOS_OBRIGATORIOS: 'CAMPOS_OBRIGATORIOS',
  INVALID_JSON: 'INVALID_JSON',
  ROUTE_NOT_FOUND: 'ROUTE_NOT_FOUND',
  REQUEST_ERROR: 'REQUEST_ERROR',
  AUTH_INVITE_NOT_FOUND: 'AUTH_INVITE_NOT_FOUND',
  AUTH_CODE_RATE_LIMITED: 'AUTH_CODE_RATE_LIMITED',
  AUTH_INVALID_CREDENTIALS: 'AUTH_INVALID_CREDENTIALS',
  AUTH_INVALID_RECOVERY_CODE: 'AUTH_INVALID_RECOVERY_CODE',
  AUTH_INVALID_ACTIVATION_CODE: 'AUTH_INVALID_ACTIVATION_CODE',
  AUTH_INVALID_ACTIVATION_TOKEN: 'AUTH_INVALID_ACTIVATION_TOKEN',
  AUTH_INVALID_MFA_CODE: 'AUTH_INVALID_MFA_CODE',
  AUTH_INVALID_MFA_TOKEN: 'AUTH_INVALID_MFA_TOKEN',
  AUTH_PASSWORD_ALREADY_SET: 'AUTH_PASSWORD_ALREADY_SET',
  AUTH_USER_INACTIVE: 'AUTH_USER_INACTIVE',
  AUTH_INVALID_REFRESH_TOKEN: 'AUTH_INVALID_REFRESH_TOKEN',
  AUTH_TOKEN_INVALID: 'AUTH_TOKEN_INVALID',
  FORBIDDEN: 'FORBIDDEN',
  MODULE_NOT_ENABLED: 'MODULE_NOT_ENABLED',
  FEATURE_NOT_ENABLED: 'FEATURE_NOT_ENABLED',
  EMAIL_UNAVAILABLE: 'EMAIL_UNAVAILABLE',
  QUEUE_UNAVAILABLE: 'QUEUE_UNAVAILABLE',
  // FM2: sem FORMS_TOKEN_KEY no ambiente, link de formulário não é gerado.
  FORMS_UNAVAILABLE: 'FORMS_UNAVAILABLE',
  // S3-B01: sem AGENDA_LINK_TOKEN_KEY (nem FORMS_TOKEN_KEY), o link de autoagendamento não sai.
  AGENDA_LINK_UNAVAILABLE: 'AGENDA_LINK_UNAVAILABLE',
  // Rota pública (FM3): pedidos demais do mesmo IP ou para o mesmo link.
  RATE_LIMITED: 'RATE_LIMITED',
  // Webhook (C8): a assinatura do corpo (`X-Hub-Signature-256`) falta ou não confere.
  WEBHOOK_SIGNATURE_INVALID: 'WEBHOOK_SIGNATURE_INVALID',
  // Serviço de terceiro (ex. consulta de CNPJ, M11b) fora do ar ou lento.
  EXTERNAL_SERVICE_UNAVAILABLE: 'EXTERNAL_SERVICE_UNAVAILABLE',
  RESOURCE_CONFLICT: 'RESOURCE_CONFLICT',
  // Atendimento (S1-A08): texto livre fora da janela de 24 h da Meta; só template.
  JANELA_FECHADA: 'JANELA_FECHADA',
  // Atendimento (S1-B05, T4): template de marketing para quem está em opt-out (ou sem pessoa).
  MARKETING_RECUSADO: 'MARKETING_RECUSADO',
  // Atendimento (S1-E05): a mídia da mensagem já saiu pela retenção (ou foi excluída); 410.
  MIDIA_EXPIRADA: 'MIDIA_EXPIRADA',
  // Atendimento (R-30): a Meta não confirmou que o token enxerga o número ou que o número é do
  // WABA informado; 400 com `fields.token` ou `fields.wabaId`.
  CANAL_POSSE_NAO_CONFIRMADA: 'CANAL_POSSE_NAO_CONFIRMADA',
  // CRM (M7): lead parecido já existe. WARNING = pode salvar confirmando
  // (`ignorarDuplicados: true`); BLOCKED = não pode.
  DUPLICATE_WARNING: 'DUPLICATE_WARNING',
  DUPLICATE_BLOCKED: 'DUPLICATE_BLOCKED',
  RESOURCE_NOT_FOUND: 'RESOURCE_NOT_FOUND',
  // Kanban: tempo real (Socket.IO) sem como atender agora.
  REALTIME_UNAVAILABLE: 'REALTIME_UNAVAILABLE',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
});
