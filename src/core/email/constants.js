/**
 * @file Constantes dos e-mails da plataforma (M6 da sprint de negócio).
 */

 
const MS_POR_MINUTO = 60_000;

/** Fila dos e-mails da plataforma (`public.emails_plataforma`). */
export const FILA_EMAIL = Object.freeze({
  LOTE: 20,
  // Linhas por INSERT: abaixo do limite de parâmetros do Postgres (9 por linha).
  LINHAS_POR_INSERT: 500,
  MAX_TENTATIVAS: 5,
  // Espera antes da tentativa seguinte (1ª falha → 1 min, 2ª → 5 min...).
  ESPERAS_MS: Object.freeze([1, 5, 15, 60].map((minutos) => minutos * MS_POR_MINUTO)),
  // A linha "presa" por um processador que caiu volta para a fila depois disso.
  // A reserva cobre o pior caso do lote (3 timeouts do SMTP por e-mail): a
  // garantia é "pelo menos uma vez", e só um processador morto reenvia.
  RESERVA_MS: 5 * MS_POR_MINUTO,
  TIMEOUTS_POR_ENVIO: 3,
  // Resposta 5xx do SMTP ao destinatário (caixa inexistente): não adianta tentar de novo.
  CODIGO_FALHA_PERMANENTE: 500,
  // Enfileirar milhares de avisos numa transação só.
  TRANSACAO_MS: 30_000,
  INTERVALO_DO_JOB_MS: 30_000,
  RETENCAO_DIAS: 30,
  ERRO_MAX: 500,
  // Limites das colunas (migration 0114): o texto longo é cortado, não recusado.
  CHAVE_MAX: 200,
  PARA_MAX: 255,
  ASSUNTO_MAX: 200,
  ROTULO_MAX: 60,
});

/** Estados de `emails_plataforma.estado` (CHECK da migration 0114). */
export const ESTADO_EMAIL = Object.freeze({
  PENDENTE: 'pendente',
  ENVIADO: 'enviado',
  FALHOU: 'falhou',
});

/** Propósitos dos links assinados: um token de um não vale no outro. */
export const PROPOSITO_LINK = Object.freeze({
  STATUS_CONFIRMAR: 'status-confirmar',
  STATUS_DESCADASTRO: 'status-descadastro',
  CRM_LEMBRETE_DESCADASTRO: 'crm-lembrete-descadastro',
});
