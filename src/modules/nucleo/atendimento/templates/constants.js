/**
 * @file Constantes dos templates do WhatsApp (C10, S1-F01): estados, categorias, botões e os
 * limites da Meta. Espelham os CHECKs da migration 0096: mudar um é mudar o outro.
 */
import { ROLES } from '#shared/constants/index.js';

/** `templates_canal.estado`. O webhook de status (S1-F02) leva o estado adiante. */
export const ESTADOS_DO_TEMPLATE = Object.freeze({
  RASCUNHO: 'rascunho',
  EM_APROVACAO: 'em_aprovacao',
  APROVADO: 'aprovado',
  REJEITADO: 'rejeitado',
  PAUSADO: 'pausado',
  DESATIVADO: 'desativado',
});

/** Estados em que o template ainda pode ser editado e (re)enviado à Meta. */
export const ESTADOS_EDITAVEIS = Object.freeze([
  ESTADOS_DO_TEMPLATE.RASCUNHO,
  ESTADOS_DO_TEMPLATE.REJEITADO,
]);

/** `templates_canal.categoria` (as três da Meta; a tabela aceita todas). */
export const CATEGORIAS_DO_TEMPLATE = Object.freeze({
  MARKETING: 'marketing',
  UTILITY: 'utility',
  AUTHENTICATION: 'authentication',
});

/** O que a Sprint 1 cadastra: `authentication` (OTP) fica de fora (C10, "Fica de fora"). */
export const CATEGORIAS_ACEITAS = Object.freeze([
  CATEGORIAS_DO_TEMPLATE.MARKETING,
  CATEGORIAS_DO_TEMPLATE.UTILITY,
]);

/** Nosso `categoria` → `category` da Meta, e de volta. */
export const CATEGORIA_NA_META = Object.freeze({
  [CATEGORIAS_DO_TEMPLATE.MARKETING]: 'MARKETING',
  [CATEGORIAS_DO_TEMPLATE.UTILITY]: 'UTILITY',
  [CATEGORIAS_DO_TEMPLATE.AUTHENTICATION]: 'AUTHENTICATION',
});

/** `status` devolvido pela Meta ao criar → nosso estado (o resto fica `em_aprovacao`). */
export const ESTADO_DO_STATUS_NA_CRIACAO = Object.freeze({
  APPROVED: ESTADOS_DO_TEMPLATE.APROVADO,
  REJECTED: ESTADOS_DO_TEMPLATE.REJEITADO,
});

/** `botoes[].tipo`. */
export const TIPOS_DE_BOTAO = Object.freeze({
  RESPOSTA_RAPIDA: 'resposta_rapida',
  URL: 'url',
  TELEFONE: 'telefone',
});

/**
 * Nosso tipo de botão → tipo do componente na criação (`type`) e `sub_type` no envio (C9,
 * decisão aplicada "Botão de template"). Quem envia (Dev B) escolhe o `sub_type` por aqui, e
 * não mais fixo em `url`. Botão de telefone não leva parâmetro no envio.
 */
export const BOTAO_NA_META = Object.freeze({
  [TIPOS_DE_BOTAO.RESPOSTA_RAPIDA]: Object.freeze({ type: 'QUICK_REPLY', subType: 'quick_reply' }),
  [TIPOS_DE_BOTAO.URL]: Object.freeze({ type: 'URL', subType: 'url' }),
  [TIPOS_DE_BOTAO.TELEFONE]: Object.freeze({ type: 'PHONE_NUMBER', subType: 'phone_number' }),
});

/** Limites da Meta para templates (conferidos na documentação em 06/12/2026). */
export const LIMITES_DO_TEMPLATE = Object.freeze({
  NOME_MAX: 512,
  IDIOMA_MAX: 10,
  CORPO_MAX: 1_024,
  CABECALHO_MAX: 60,
  RODAPE_MAX: 60,
  BOTOES_MAX: 10,
  BOTOES_URL_MAX: 2,
  BOTOES_TELEFONE_MAX: 1,
  BOTAO_TEXTO_MAX: 25,
  URL_MAX: 2_000,
  /** Nosso, não da Meta: o exemplo é só para a revisão, curto e sem dado de cliente. */
  EXEMPLO_MAX: 128,
  CAMPO_MAX: 100,
  /** O rascunho aceita até este múltiplo do limite da Meta; o envio é que recusa (validação). */
  FOLGA_DO_SCHEMA: 2,
});

/** Idioma padrão do cadastro (C10). */
export const IDIOMA_PADRAO = 'pt_BR';

/** `nome` da Meta: minúsculas, números e `_`. `idioma`: `pt_BR`, `en_US`, `es`. */
export const PADRAO_DO_NOME = /^[a-z0-9_]+$/;
export const PADRAO_DO_IDIOMA = /^[a-z]{2,3}(_[A-Z]{2})?$/;
/** Telefone de botão: E.164 com `+`. */
export const PADRAO_DO_TELEFONE = /^\+\d{8,15}$/;

/** Quem gerencia os templates: DONO, e MASTER como no cadastro de canais. */
export const PAPEIS_DOS_TEMPLATES = Object.freeze([ROLES.DONO, ROLES.MASTER]);

/** Há quanto tempo um envio `em_aprovacao` sem id da Meta é considerado travado (ms). */
export const ENVIO_TRAVADO_APOS_MS = 120_000;

// ---- Status pelo webhook (S1-F02) -------------------------------------------

/** `entry[].changes[].field` do status de template (mesmo endpoint do C8). */
export const CAMPO_DO_STATUS_DE_TEMPLATE = 'message_template_status_update';

/** Nome do job próprio na fila de entrada (`atendimento-entrada`). */
export const JOB_DO_STATUS_DE_TEMPLATE = 'whatsapp-template-status';

/** `value.event` da Meta → nosso estado (C10). Evento fora da lista não muda nada. */
export const ESTADO_DO_EVENTO_DA_META = Object.freeze({
  APPROVED: ESTADOS_DO_TEMPLATE.APROVADO,
  REJECTED: ESTADOS_DO_TEMPLATE.REJEITADO,
  PENDING: ESTADOS_DO_TEMPLATE.EM_APROVACAO,
  PAUSED: ESTADOS_DO_TEMPLATE.PAUSADO,
  DISABLED: ESTADOS_DO_TEMPLATE.DESATIVADO,
  REINSTATED: ESTADOS_DO_TEMPLATE.APROVADO,
});

/** `value.reason` (código da Meta) → motivo em português. */
export const MOTIVO_DA_META = Object.freeze({
  ABUSIVE_CONTENT: 'A Meta considerou o conteúdo abusivo.',
  INCORRECT_CATEGORY: 'A categoria não combina com o texto. Revise a categoria e envie de novo.',
  INVALID_FORMAT:
    'O formato foi recusado. Revise o texto, as variáveis, os exemplos e os botões e envie de novo.',
  SCAM: 'A Meta considerou o conteúdo uma possível fraude.',
  TAG_CONTENT_MISMATCH: 'A categoria ou o idioma não combinam com o texto.',
  PROMOTIONAL: 'O texto tem conteúdo promocional e não pode ser de utilidade.',
});

/** Motivo quando a Meta não dá um conhecido, por estado. */
export const MOTIVO_PADRAO_DO_ESTADO = Object.freeze({
  [ESTADOS_DO_TEMPLATE.REJEITADO]: 'A Meta recusou o template na análise.',
  [ESTADOS_DO_TEMPLATE.PAUSADO]:
    'A Meta pausou o template, em geral pela avaliação ruim de quem recebeu.',
  [ESTADOS_DO_TEMPLATE.DESATIVADO]: 'A Meta desativou o template.',
});

/** Estados que viram aviso no sino da gestão (C10). */
export const NOTIFICACAO_DO_TEMPLATE = Object.freeze({
  TIPO: 'template_status',
  TITULOS: Object.freeze({
    [ESTADOS_DO_TEMPLATE.REJEITADO]: 'Template rejeitado pela Meta',
    [ESTADOS_DO_TEMPLATE.PAUSADO]: 'Template pausado pela Meta',
    [ESTADOS_DO_TEMPLATE.DESATIVADO]: 'Template desativado pela Meta',
  }),
});

/** Evento anterior ao último envio, com esta folga de relógio, é do envio antigo: ignorado. */
export const FOLGA_DE_RELOGIO_MS = 60_000;

// ---- Variáveis do CRM (S1-F03) ----------------------------------------------

/** Tipos de campo do CRM que viram texto em uma variável. Endereço, usuário e intervalo ficam fora. */
export const TIPOS_DE_CAMPO_DA_VARIAVEL = Object.freeze([
  'texto',
  'texto_longo',
  'numero',
  'monetario',
  'data',
  'booleano',
  'selecao',
  'selecao_multipla',
  'telefone',
  'email',
  'url',
  'cpf',
  'cnpj',
  'cep',
  'hora',
]);

/** Nosso limite do texto de uma variável no envio: o valor é cortado aqui. */
export const VALOR_DA_VARIAVEL_MAX = 200;

/** `details.motivo` do 409 de `prepararEnvioDeTemplate`. */
export const MOTIVOS_DO_PREPARO = Object.freeze({
  NAO_APROVADO: 'template_nao_aprovado',
  CATEGORIA_NAO_SUPORTADA: 'categoria_nao_suportada',
  CANAL_DIFERENTE: 'canal_diferente',
  PESSOA_DIFERENTE: 'pessoa_diferente',
  SEM_VALOR: 'variavel_sem_valor',
  BOTAO_SEM_VALOR: 'botao_sem_valor',
});
