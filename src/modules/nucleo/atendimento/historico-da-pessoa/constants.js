/**
 * @file Constantes da linha do tempo da pessoa (E04): os tipos de evento, o limite de página e o
 * rótulo curto de cada situação. Os tipos são os que a tela filtra; a ordem é a de exibição.
 */

/** Tipos de evento do histórico (`tipo` de cada item e o filtro da consulta). */
export const TIPOS_DO_HISTORICO = Object.freeze({
  CONVERSA: 'conversa',
  TRANSBORDO: 'transbordo',
  ATIVIDADE: 'atividade',
  AGENDAMENTO: 'agendamento',
  ORCAMENTO: 'orcamento',
  FORMULARIO: 'formulario',
});

/** Valores aceitos em `?tipo=`. */
export const TIPOS_ACEITOS = Object.freeze(Object.values(TIPOS_DO_HISTORICO));

/** Página: 20 por padrão, no máximo 50. */
export const LIMITES_DO_HISTORICO = Object.freeze({
  PADRAO: 20,
  MAXIMO: 50,
});

/** Texto máximo de um título (atividade e nome de formulário vêm do usuário). */
export const TAMANHO_DO_TITULO = 120;

/** Rótulos curtos das situações (agenda e orçamento), só para o título. */
export const ROTULO_DO_ESTADO_DA_RESERVA = Object.freeze({
  pendente_confirmacao: 'aguardando confirmação',
  confirmada: 'confirmado',
  cancelada: 'cancelado',
});

export const ROTULO_DA_SITUACAO_DO_ORCAMENTO = Object.freeze({
  rascunho: 'rascunho',
  enviado: 'enviado',
  aceito: 'aceito',
  recusado: 'recusado',
});

/** Nome legível do canal (`canais.tipo`). */
export const ROTULO_DO_CANAL = Object.freeze({
  whatsapp: 'WhatsApp',
  instagram: 'Instagram',
});
