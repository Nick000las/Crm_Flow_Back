/**
 * @file Constantes da configuração do atendimento: horário (S1-G05) e tom e nome do assistente (S1-G04).
 */
export const LIMITES_DO_HORARIO = Object.freeze({
  /** Intervalos por dia da semana (ex.: manhã e tarde). */
  INTERVALOS_POR_DIA: 6,
  NOME_DO_FERIADO: 80,
});

export const MINUTOS_DO_DIA = 1_440;
export const MINUTOS_DA_HORA = 60;
export const DIAS_NA_SEMANA = 7;

/**
 * Tom do assistente (`persona.tom`, migration 0098). Valores fechados do contrato C11: o
 * orquestrador (Dev B) lê estes mesmos nomes em `ContextoDoNegocio.persona.tom`.
 */
export const TONS_DO_ASSISTENTE = Object.freeze({
  FORMAL: 'formal',
  NEUTRO: 'neutro',
  DESCONTRAIDO: 'descontraido',
});

export const TONS_VALIDOS = Object.freeze(Object.values(TONS_DO_ASSISTENTE));

/** Padrão quando não há linha de persona: nome "Assistente", tom neutro (C11). */
export const PERSONA_DO_ASSISTENTE_PADRAO = Object.freeze({
  nomeAssistente: 'Assistente',
  tom: TONS_DO_ASSISTENTE.NEUTRO,
});

/**
 * CFG-05 (S1-G03): quantos campos o bot coleta. É o máximo que uma chamada de gravação do CRM
 * aceita (uma rodada do bot).
 */
export const LIMITES_DOS_CAMPOS = Object.freeze({ MAXIMO: 50 });

/**
 * Textos automáticos (S1-C09, 0085): tamanho de cada um e as horas de silêncio que encerram a
 * conversa (abaixo de 24, para a mensagem sair dentro da janela de serviço).
 */
export const LIMITES_DOS_TEXTOS = Object.freeze({
  TEXTO: 1_000,
  HORAS_MINIMO: 1,
  HORAS_MAXIMO: 23,
});
