/**
 * @file Números dos testes da pesquisa de satisfação (S2-F04): notas, horas e contagens esperadas.
 */

export const NOTA = Object.freeze({ DOIS: 2, TRES: 3, QUATRO: 4, CINCO: 5 });

export const TESTE = Object.freeze({
  UM_SEGUNDO_MS: 1_000,
  UMA_HORA_MS: 3_600_000,
  HORAS_DE_JANELA_RESTANTE: 23,
  HORAS_DEPOIS_DO_PRAZO: 25,
  DIAS_DO_RESUMO: 7,
  /** Resumo de exemplo: 4 enviadas, notas 5, 5 e 4. */
  ENVIADAS: 4,
  RESPONDIDAS: 3,
  MEDIA: 4.7,
  TAXA: 75,
  /** No banco: pesquisas abertas ao longo do arquivo e as respondidas com nota. */
  ENVIADAS_NO_BANCO: 5,
  RESPONDIDAS_NO_BANCO: 2,
});
