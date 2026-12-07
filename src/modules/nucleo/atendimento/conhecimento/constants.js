/**
 * @file Limites do contexto do negócio (C11) e números fixos do horário de atendimento.
 */

const BYTES_POR_KB = 1_024;

/**
 * Números propostos no contrato C11 (D-C11-1); calibrar no simulador. Quem grava FAQ, dados
 * fixos, persona, instruções ou feriados valida contra estes limites antes de gravar.
 */
export const LIMITES_DO_CONTEXTO = Object.freeze({
  FAQ_ITENS: 100,
  FAQ_PERGUNTA: 300,
  FAQ_RESPOSTA: 1_500,
  DADOS_FIXOS_ITENS: 30,
  DADOS_FIXOS_ROTULO: 60,
  DADOS_FIXOS_VALOR: 500,
  INSTRUCOES: 4_000,
  NOME_DO_ASSISTENTE: 40,
  FERIADOS_ITENS: 60,
  CONTEXTO_KB: 48,
  BYTES_POR_KB,
  CONTEXTO_BYTES: 48 * BYTES_POR_KB,
});

/** `dia` do horário: 0 = domingo, como `Date#getDay`. */
export const DIAS_DA_SEMANA = Object.freeze({
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
});

export const TEMPO = Object.freeze({
  MINUTOS_POR_HORA: 60,
  MINUTOS_POR_DIA: 1_440,
  MS_POR_MINUTO: 60_000,
  MS_POR_DIA: 86_400_000,
  /** Quanto a busca da próxima abertura olha à frente. */
  DIAS_DA_BUSCA: 366,
  /** Iterações para convergir o offset do fuso (horário de verão). */
  AJUSTES_DO_OFFSET: 2,
});

/** CFG-05: por que não há campo para o bot coletar (a tela explica ao dono). */
export const MOTIVOS_SEM_CAMPOS = Object.freeze({
  CRM_INDISPONIVEL: 'crm_indisponivel',
  ASSISTENTE_DESLIGADO: 'assistente_desligado',
});
