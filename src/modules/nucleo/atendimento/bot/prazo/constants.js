/**
 * @file Constantes do prazo de aprovação do rascunho (S1-D02, SOM-07): ações (espelham os CHECKs
 * da migration 0081), limites do prazo, aviso fixo ao cliente e ritmo da varredura.
 */
import { ROLES } from '#shared/constants/index.js';

/** `config_prazo_aprovacao.acao`: o que fazer se ninguém aprovar no prazo. */
export const ACOES_DO_PRAZO = Object.freeze({
  /** Padrão: nada sai; o rascunho fica `vencido` esperando uma pessoa. */
  SEGURAR: 'segurar',
  /** Envia o texto do bot sem aprovação. */
  ENVIAR: 'enviar',
  /** Manda ao cliente o aviso fixo; o rascunho segue esperando. */
  AVISAR: 'avisar',
});

export const CONFIG_PADRAO_DO_PRAZO = Object.freeze({
  prazoMinutos: null,
  acao: ACOES_DO_PRAZO.SEGURAR,
});

export const LIMITES_DO_PRAZO = Object.freeze({
  MINUTOS_MINIMO: 5,
  /** A janela de 24 h da Meta: prazo maior não teria como enviar. */
  MINUTOS_MAXIMO: 1_440,
  /** Rascunhos vencidos tratados por tenant a cada varredura. */
  LOTE: 50,
  /** Um aviso por conversa neste período. */
  PERIODO_DO_AVISO_SEGUNDOS: 24 * 60 * 60,
});

export const INTERVALO_DO_PRAZO_MS = 60_000;

/** Sem promessa de prazo: o horário da equipe pode estar fechado. */
export const AVISO_DO_PRAZO =
  'Recebemos a sua mensagem. Uma pessoa da nossa equipe vai responder assim que possível.';

/** `rascunhos_bot.motivo` do rascunho enviado sem aprovação, pelo prazo. */
export const MOTIVO_ENVIADO_PELO_PRAZO = 'prazo';

/** Quem escolhe a ação do prazo. */
export const PAPEIS_DA_CONFIG_DO_PRAZO = Object.freeze([ROLES.DONO]);
