/**
 * @file Constantes do e-mail do lead (M6.4 da sprint de negócio, migration 0130).
 */

const MS_POR_MINUTO = 60_000;
const MS_POR_DIA = 86_400_000;

export const DIRECAO_EMAIL = Object.freeze({ ENTRADA: 'entrada', SAIDA: 'saida' });

/** `crm_email.estado`. */
export const ESTADO_EMAIL_DO_LEAD = Object.freeze({
  RECEBIDO: 'recebido',
  ENVIANDO: 'enviando',
  ENVIADO: 'enviado',
  FALHOU: 'falhou',
});

/** `crm_email.motivo`: por que falhou ou por que está na triagem. */
export const MOTIVO_EMAIL = Object.freeze({
  ERRO_SMTP: 'erro_smtp',
  // O processo caiu no meio do envio: o e-mail pode ter saído.
  INTERROMPIDO: 'interrompido',
  REMETENTE_DESCONHECIDO: 'remetente_desconhecido',
  MAIS_DE_UM_LEAD: 'mais_de_um_lead',
  NAO_AUTENTICADO: 'nao_autenticado',
});

/** `crm_email.copia`: a cópia ao "e-mail para respostas" do DONO. */
export const ESTADO_COPIA = Object.freeze({
  PENDENTE: 'pendente',
  ENVIADA: 'enviada',
  FALHOU: 'falhou',
});

/** `crm_email_anexo.motivo`, além das `RECUSAS` do armazenamento. */
export const MOTIVO_ANEXO = Object.freeze({
  LIMITE_DE_ANEXOS: 'limite_de_anexos',
  FALHA_AO_BAIXAR: 'falha_ao_baixar',
  // O provedor não disse se havia anexos.
  FALHA_AO_LISTAR: 'falha_ao_listar',
});

export const LIMITES_EMAIL = Object.freeze({
  ENDERECO_MIN: 3,
  ENDERECO_MAX: 30,
  /** Contando os antigos, que continuam recebendo. */
  ENDERECOS_POR_TENANT: 10,
  ASSUNTO: 500,
  TEXTO: 100_000,
  HTML: 1_000_000,
  NOME: 200,
  EMAIL: 320,
  MESSAGE_ID: 998,
  /** O que a equipe escreve. */
  ASSUNTO_ESCRITO: 200,
  TEXTO_ESCRITO: 20_000,
  ANEXOS: 10,
});

export const PAGINACAO_EMAILS = Object.freeze({ TAMANHO_PADRAO: 20, TAMANHO_MAXIMO: 100 });

/** O endereço da empresa, antes do @ (o mesmo formato do CHECK da 0130). */
export const PADRAO_ENDERECO = /^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/;

/** Nomes que passariam pela plataforma ou que a norma reserva (RFC 2142). */
export const ENDERECOS_RESERVADOS = Object.freeze([
  'abuse',
  'admin',
  'administrador',
  'atendimento',
  'billing',
  'bounce',
  'cobranca',
  'contato',
  'contact',
  'dmarc',
  'financeiro',
  'help',
  'hostmaster',
  'info',
  'mailer-daemon',
  'matiz',
  'no-reply',
  'noreply',
  'postmaster',
  'privacidade',
  'root',
  'security',
  'seguranca',
  'suporte',
  'support',
  'webmaster',
]);

export const EMAILS_ENTRADA = Object.freeze({
  INTERVALO_DO_JOB_MS: 15_000,
  LOTE: 20,
  /** Cobre o pior caso de um e-mail: dez anexos no tempo limite. */
  RESERVA_MS: 15 * MS_POR_MINUTO,
  /** Espera antes de cada nova tentativa; acabou a lista, desiste. */
  ESPERAS_MS: Object.freeze([1, 5, 15, 60, 180, 720].map((minutos) => minutos * MS_POR_MINUTO)),
  RETENCAO_DO_AVISO_MS: 30 * MS_POR_DIA,
});

export const MANUTENCAO_EMAILS = Object.freeze({
  ENVIO_PRESO_MS: 5 * MS_POR_MINUTO,
  RETENCAO_DA_TRIAGEM_MS: 30 * MS_POR_DIA,
  COPIA_TENTATIVAS: 5,
  COPIA_ESPERA_MS: 5 * MS_POR_MINUTO,
  /** Poucas por vez: todas têm de sair antes da espera, senão outro processo repete. */
  COPIA_LOTE: 5,
  LOTE: 100,
});

/** Cabeçalho da cópia ao DONO: o que chega com ele é a própria cópia voltando. */
export const CABECALHO_DA_COPIA = 'X-Matiz-Copia';

export const NOTIFICACAO_EMAIL = Object.freeze({
  RECEBIDO: 'crm.email_recebido',
  TRIAGEM: 'crm.email_triagem',
  ROTA_LEAD: '/crm/leads',
  ROTA_TRIAGEM: '/crm/emails/triagem',
});
