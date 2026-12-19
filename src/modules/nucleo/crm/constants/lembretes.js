/**
 * @file Constantes dos lembretes de tarefas do CRM (M6.2 da sprint de negócio).
 */

const MINUTOS_15 = 15;
const MINUTOS_1H = 60;
const MINUTOS_2H = 120;
const MINUTOS_1D = 1440;
const MINUTOS_2D = 2880;
const MS_POR_MINUTO = 60_000;

/** Canais de lembrete (M6.2 entrega `email`; M6.3 acrescenta `whatsapp`). */
export const CANAIS_LEMBRETE = Object.freeze({
  EMAIL: 'email',
});

export const OPCOES_CANAL_LEMBRETE = Object.freeze([
  Object.freeze({ key: CANAIS_LEMBRETE.EMAIL, label: 'E-mail' }),
]);

/** Antecedências fixas decididas pelo dono (em minutos). */
export const ANTECEDENCIAS_LEMBRETE_MINUTOS = Object.freeze([
  MINUTOS_15,
  MINUTOS_1H,
  MINUTOS_2H,
  MINUTOS_1D,
  MINUTOS_2D,
]);

export const OPCOES_ANTECEDENCIA_LEMBRETE = Object.freeze([
  Object.freeze({ minutos: MINUTOS_15, label: '15 minutos' }),
  Object.freeze({ minutos: MINUTOS_1H, label: '1 hora' }),
  Object.freeze({ minutos: MINUTOS_2H, label: '2 horas' }),
  Object.freeze({ minutos: MINUTOS_1D, label: '1 dia' }),
  Object.freeze({ minutos: MINUTOS_2D, label: '2 dias' }),
]);

/** Variáveis substituídas no assunto e no texto do lembrete por e-mail. */
export const VARIAVEIS_LEMBRETE = Object.freeze(['{nome}', '{data}', '{hora}', '{empresa_tenant}']);

/** Limites e tempos do domínio de lembretes (M6.2). */
export const LEMBRETES = Object.freeze({
  MAX_REGRAS_POR_TIPO: 3,
  ASSUNTO_MAX: 200,
  TEXTO_MAX: 5000,
  EMAIL_MAX: 255,
  ERRO_MAX: 500,
  TOKEN_MAX: 1000,
  LOTE_POR_TENANT: 100,
  INTERVALO_DO_JOB_MS: MS_POR_MINUTO,
  // Reserva em `enviando` além disso indica crash do worker: marca falha e avisa.
  RESERVA_PRESO_MS: 5 * MS_POR_MINUTO,
  CAMINHO_DESCADASTRO_FRONT: '/lembretes/descadastro',
});

/** Estados de `modulo_crm.crm_lembrete_envio.estado` (migration 0115). */
export const ESTADO_ENVIO_LEMBRETE = Object.freeze({
  ENVIANDO: 'enviando',
  ENVIADO: 'enviado',
  FALHOU: 'falhou',
  IGNORADO: 'ignorado',
});

/** Motivos padronizados para o histórico de envios da tarefa. */
export const MOTIVO_LEMBRETE = Object.freeze({
  SEM_EMAIL: 'sem_email',
  OPT_OUT_EMAIL: 'opt_out_email',
  SEM_EMAIL_RESPOSTA: 'sem_email_resposta',
  ERRO_SMTP: 'erro_smtp',
  // Decisão do dono (19/12): na mesma tarefa, a regra de menor antecedência com a janela
  // aberta envia; as outras abertas ao mesmo tempo ficam como superadas.
  SUPERADA: 'superada',
});

/** Notificação no sino quando o envio de um lembrete falha. */
export const NOTIFICACAO_LEMBRETE = Object.freeze({
  MODULO: 'crm',
  TIPO: 'crm.lembrete_falhou',
  ROTA: '/crm/leads',
});
