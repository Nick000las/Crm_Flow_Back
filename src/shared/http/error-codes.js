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
  // M1 (sprint de negócio): o tenant do usuário está suspenso ou cancelado; 403 no login,
  // no MFA, na ativação de senha e no refresh. O front mostra a tela de bloqueio pelo código.
  TENANT_SUSPENSO: 'TENANT_SUSPENSO',
  TENANT_CANCELADO: 'TENANT_CANCELADO',
  // M2 (sprint de negócio): há documento legal vigente sem aceite; 403 em toda rota
  // autenticada, menos /me, /auth/me, /auth/logout e /legal/*. `details` diz o que falta
  // e se o usuário espera o DONO (`aguardandoDono`). O front mostra só a tela de aceite.
  ACEITE_LEGAL_PENDENTE: 'ACEITE_LEGAL_PENDENTE',
  // M3: 409 ao dispensar o guia com item obrigatório pendente; `details.pendentes` traz as chaves.
  ONBOARDING_OBRIGATORIOS_PENDENTES: 'ONBOARDING_OBRIGATORIOS_PENDENTES',
  // M4 (impersonação): 403 no modo leitura ao escrever; 403 nas ações que o suporte nunca faz
  // (senha, MFA, aceite legal, LGPD, exportação...); 401 com a sessão revogada, encerrada ou
  // expirada; 409 ao pedir com outra pendente ou ativa, ou ao abrir sessão sem aprovação.
  IMPERSONACAO_SOMENTE_LEITURA: 'IMPERSONACAO_SOMENTE_LEITURA',
  IMPERSONACAO_ACAO_BLOQUEADA: 'IMPERSONACAO_ACAO_BLOQUEADA',
  IMPERSONACAO_MODULO_NEGADO: 'IMPERSONACAO_MODULO_NEGADO',
  IMPERSONACAO_ENCERRADA: 'IMPERSONACAO_ENCERRADA',
  IMPERSONACAO_EM_ANDAMENTO: 'IMPERSONACAO_EM_ANDAMENTO',
  IMPERSONACAO_NAO_APROVADA: 'IMPERSONACAO_NAO_APROVADA',
  EXPORTACAO_NAO_PERMITIDA: 'EXPORTACAO_NAO_PERMITIDA',
  FEATURE_NOT_ENABLED: 'FEATURE_NOT_ENABLED',
  EMAIL_UNAVAILABLE: 'EMAIL_UNAVAILABLE',
  // M6.4: 429 com o limite diário de e-mails escritos pela empresa esgotado.
  EMAIL_LIMITE_DIARIO: 'EMAIL_LIMITE_DIARIO',
  QUEUE_UNAVAILABLE: 'QUEUE_UNAVAILABLE',
  // FM2: sem FORMS_TOKEN_KEY no ambiente, link de formulário não é gerado.
  FORMS_UNAVAILABLE: 'FORMS_UNAVAILABLE',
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
  // CRM (M7): lead parecido já existe. WARNING = pode salvar confirmando
  // (`ignorarDuplicados: true`); BLOCKED = não pode.
  DUPLICATE_WARNING: 'DUPLICATE_WARNING',
  DUPLICATE_BLOCKED: 'DUPLICATE_BLOCKED',
  // M8.1 (regras do tenant): 400 ao ativar regra de dinheiro sem confirmar a prévia; 409 com a
  // prévia velha, sem rascunho, nome repetido ou limite de regras/versões.
  ASSISTENTE_INDISPONIVEL: 'ASSISTENTE_INDISPONIVEL',
  REGRA_CONFIRMACAO_OBRIGATORIA: 'REGRA_CONFIRMACAO_OBRIGATORIA',
  REGRA_PREVIA_DESATUALIZADA: 'REGRA_PREVIA_DESATUALIZADA',
  REGRA_SEM_RASCUNHO: 'REGRA_SEM_RASCUNHO',
  REGRA_NOME_DUPLICADO: 'REGRA_NOME_DUPLICADO',
  REGRA_LIMITE: 'REGRA_LIMITE',
  REGRA_CONFLITO: 'REGRA_CONFLITO',
  REGRA_RASCUNHO_PENDENTE: 'REGRA_RASCUNHO_PENDENTE',
  RESOURCE_NOT_FOUND: 'RESOURCE_NOT_FOUND',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
});
