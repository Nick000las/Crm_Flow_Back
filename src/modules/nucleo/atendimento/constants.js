/**
 * Constantes do módulo Atendimento. Os valores fechados espelham os CHECKs da
 * migration 0070: mudar um é mudar o outro.
 */

export const MODULO_ATENDIMENTO = 'atendimento';

/**
 * Catálogo das feature flags do Atendimento. Todas nascem desligadas: o MASTER
 * liga o módulo (`tenant_modules`) e cada flag por tenant.
 */
export const ATENDIMENTO_FEATURES = Object.freeze({
  CANAL_WHATSAPP: 'atendimento.canal_whatsapp',
  MIDIA: 'atendimento.midia',
  IA: 'atendimento.ia',
});

/** Tipos de canal (`canais.tipo`). */
export const TIPOS_DE_CANAL = Object.freeze({
  WHATSAPP: 'whatsapp',
});

/** `canais.estado`. */
export const ESTADOS_DO_CANAL = Object.freeze({
  ATIVO: 'ativo',
  INATIVO: 'inativo',
  ERRO: 'erro',
});

/** `conversas.status`. */
export const STATUS_DA_CONVERSA = Object.freeze({
  ABERTA: 'aberta',
  PAUSADA: 'pausada',
  RESOLVIDA: 'resolvida',
});

/** `conversas.modo_ia`; o padrão do banco é `shadow`. */
export const MODOS_DA_IA = Object.freeze({
  SHADOW: 'shadow',
  AUTOPILOT: 'autopilot',
  DESATIVADO: 'desativado',
});

/** `mensagens.direcao`. */
export const DIRECOES_DA_MENSAGEM = Object.freeze({
  ENTRADA: 'entrada',
  SAIDA: 'saida',
});

/** `mensagens.tipo`. */
export const TIPOS_DA_MENSAGEM = Object.freeze({
  TEXTO: 'texto',
  IMAGEM: 'imagem',
  AUDIO: 'audio',
  DOCUMENTO: 'documento',
  TEMPLATE: 'template',
});

/** `mensagens.tipo_envio`: quem mandou a mensagem de saída. */
export const TIPOS_DE_ENVIO = Object.freeze({
  MANUAL: 'manual',
  IA: 'ia',
  AUTOMACAO: 'automacao',
  TEMPLATE_HSM: 'template_hsm',
});

/** `mensagens.status_entrega`. */
export const STATUS_DE_ENTREGA = Object.freeze({
  ENVIADO: 'enviado',
  ENTREGUE: 'entregue',
  LIDO: 'lido',
  FALHOU: 'falhou',
});

/**
 * O que o Atendimento espera do CRM para o Assistente funcionar. As chaves
 * são as do contrato do CRM (`crm`, `crm.assistente`); ficam aqui porque o
 * Atendimento não importa nada do CRM.
 */
export const DEPENDENCIAS_DO_CRM = Object.freeze({
  MODULO: 'crm',
  FEATURE_ASSISTENTE: 'crm.assistente',
});

/** Pendências que o `reconciliar` relata (códigos, nunca dado pessoal). */
export const PENDENCIAS_DO_ATENDIMENTO = Object.freeze({
  CRM_INATIVO: 'crm_modulo_inativo',
  ASSISTENTE_DESLIGADO: 'crm_assistente_desligado',
  BOT_AUSENTE: 'usuario_bot_ausente',
});
