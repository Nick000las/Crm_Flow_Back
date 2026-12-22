/**
 * @file Constantes do módulo agenda (S2-B01): chave, flag, papéis, tipos fechados, limites que
 * espelham as migrations 0116 a 0118 e a regra padrão de agendamento (AG-06); e, do S2-B02 (C14),
 * os estados, origens e motivos da reserva, os limites e os eventos da agenda (0143 e 0144).
 */
import { PAGINATION, ROLES } from '#shared/constants/index.js';

/** `Module.key` da agenda (`tenant_modules.module_key`). */
export const MODULO_AGENDA = 'agenda';

/** Flags de rollout da agenda (prefixadas pela chave do módulo). */
export const AGENDA_FEATURES = Object.freeze({
  /** Cadastro da agenda: recursos, serviços, expediente, bloqueios e regras (S2-B01). */
  BASE: 'agenda.base',
});

/** Quem configura a agenda; leitura é de qualquer papel do tenant. */
export const PAPEIS_GESTAO_AGENDA = Object.freeze([ROLES.DONO, ROLES.MASTER]);

export const TIPOS_RECURSO = Object.freeze({
  PROFISSIONAL: 'profissional',
  SALA: 'sala',
  UNIDADE: 'unidade',
});

export const TIPOS_BLOQUEIO = Object.freeze({
  FERIAS: 'ferias',
  FERIADO: 'feriado',
  PONTUAL: 'pontual',
});

/** Limites que seguem os CHECKs das migrations 0116 a 0118. */
export const LIMITES_AGENDA = Object.freeze({
  NOME_MAXIMO: 120,
  DESCRICAO_MAXIMA: 2000,
  /** Endereço e link do mapa da unidade e preparo do serviço (migration 0207). */
  ENDERECO_MAXIMO: 300,
  LINK_DO_MAPA_MAXIMO: 500,
  INSTRUCOES_DE_PREPARO_MAXIMAS: 1000,
  MOTIVO_MAXIMO: 200,
  DURACAO_MINIMA_MINUTOS: 5,
  DURACAO_MAXIMA_MINUTOS: 1440,
  INTERVALO_MAXIMO_MINUTOS: 480,
  ANTECEDENCIA_MINIMA_MAXIMA_MINUTOS: 525_600,
  ANTECEDENCIA_MAXIMA_DIAS_TETO: 730,
  LIMITE_POR_DIA_TETO: 1000,
  /** Intervalos de expediente aceitos por recurso (7 dias, vários turnos por dia). */
  EXPEDIENTE_INTERVALOS_MAXIMO: 70,
  /** Recursos vinculados a um serviço numa chamada. */
  RECURSOS_POR_SERVICO_MAXIMO: 200,
  BUSCA_MAXIMA: 120,
  POR_PAGINA_PADRAO: PAGINATION.DEFAULT_ITEMS_PER_PAGE,
  POR_PAGINA_MAXIMO: PAGINATION.MAX_ITEMS_PER_PAGE,
  /** Janela máxima da consulta de horários livres. */
  JANELA_MAXIMA_DIAS: 62,
});

/** Constantes de tempo, para o cálculo de horários não carregar número solto. */
export const TEMPO = Object.freeze({
  MS_POR_SEGUNDO: 1000,
  MS_POR_MINUTO: 60_000,
  MS_POR_DIA: 86_400_000,
  MINUTOS_POR_HORA: 60,
  MINUTOS_POR_DIA: 1440,
  DIAS_POR_SEMANA: 7,
  /** Casas de um mês, dia, hora ou minuto numa chave de texto (`2026-03-08`). */
  CASAS_DATA: 2,
});

/**
 * Estados da reserva (S2-B02, C14; CHECK da migration 0143). Só `pendente_confirmacao` e
 * `confirmada` ocupam o horário (a restrição de exclusão vale só entre elas).
 */
export const ESTADOS_DA_RESERVA = Object.freeze({
  PENDENTE: 'pendente_confirmacao',
  CONFIRMADA: 'confirmada',
  CANCELADA: 'cancelada',
});

/** Quem pediu a reserva (CHECK da 0143). */
export const ORIGENS_DA_RESERVA = Object.freeze({
  BOT: 'bot',
  EQUIPE: 'equipe',
  AUTOMACAO: 'automacao',
  /** S3-B01: o cliente reservou pela página pública do link de autoagendamento (0208). */
  LINK: 'link',
});

/** Por que a reserva foi cancelada (CHECK da 0143). `expirada`: pendente que venceu. */
export const MOTIVOS_DE_CANCELAMENTO = Object.freeze({
  CLIENTE: 'cliente',
  EQUIPE: 'equipe',
  EXPIRADA: 'expirada',
});

/**
 * Por que um horário não pode ser reservado (`details.motivo` do 409 do C14), na ordem em que
 * são conferidos. Lista fechada: quem consome (o bot) traduz para a linguagem do cliente.
 */
export const MOTIVOS_DE_INDISPONIBILIDADE = Object.freeze({
  PASSADO: 'passado',
  ANTECEDENCIA_MINIMA: 'antecedencia_minima',
  ANTECEDENCIA_MAXIMA: 'antecedencia_maxima',
  FORA_DO_EXPEDIENTE: 'fora_do_expediente',
  BLOQUEADO: 'bloqueado',
  OCUPADO: 'ocupado',
  LIMITE_DO_DIA: 'limite_do_dia',
});

/** Limites da reserva e da consulta de disponibilidade (C14). */
export const LIMITES_DA_RESERVA = Object.freeze({
  CHAVE_MAXIMA: 200,
  /** Quanto uma reserva pendente segura o horário, se quem pede não disser. */
  EXPIRACAO_PADRAO_MINUTOS: 30,
  EXPIRACAO_MINIMA_MINUTOS: 1,
  EXPIRACAO_MAXIMA_MINUTOS: 10_080,
  /** Horários devolvidos por uma consulta (somando os recursos). */
  HORARIOS_POR_CONSULTA_PADRAO: 50,
  HORARIOS_POR_CONSULTA_MAXIMO: 500,
  /** Recursos percorridos numa consulta só por serviço. */
  RECURSOS_POR_CONSULTA_MAXIMO: 50,
  /**
   * Folga, em dias, ao ler as reservas em volta de um horário: cobre o dia local inteiro em
   * qualquer fuso (para o limite por dia) e a reserva longa que começou antes.
   */
  FOLGA_DE_LEITURA_DIAS: 2,
  /** Espera máxima da transação que segura a trava do recurso (ms). */
  TEMPO_DA_TRANSACAO_MS: 20_000,
});

/** Limites da leitura da tela da agenda (S2-B03). */
export const LIMITES_DO_QUADRO = Object.freeze({
  /** Dias por consulta de reservas ou de quadro. */
  DIAS_MAXIMO: 31,
  /** Reservas devolvidas por consulta; passou disso, `truncado: true`. */
  RESERVAS_MAXIMO: 2000,
  /** Pessoas resolvidas por chamada ao CRM (o máximo da busca por ids). */
  PESSOAS_POR_CHAMADA: 20,
});

/** Eventos da agenda no outbox do C1 (fonte `agenda`, migration 0144). */
export const EVENTOS_DA_AGENDA = Object.freeze({
  RESERVA_CRIADA: 'agenda.reserva_criada',
  RESERVA_CONFIRMADA: 'agenda.reserva_confirmada',
  RESERVA_REMARCADA: 'agenda.reserva_remarcada',
  RESERVA_CANCELADA: 'agenda.reserva_cancelada',
  // S2-B06: o cliente confirmou a presença pelo botão do lembrete (só um carimbo, o estado não muda).
  RESERVA_CONFIRMADA_PELO_CLIENTE: 'agenda.reserva_confirmada_pelo_cliente',
});

/** `entidade.tipo` dos eventos da agenda. */
export const ENTIDADE_DO_EVENTO_DA_AGENDA = 'reserva';

/** Versão do payload dos eventos da agenda (sobe só quando uma chave sai ou muda de sentido). */
export const VERSAO_DOS_EVENTOS_DA_AGENDA = '1';

/** SQLSTATE do Postgres que o service traduz. */
export const SQLSTATE = Object.freeze({
  UNICIDADE: '23505',
  FK: '23503',
  EXCLUSAO: '23P01',
});

/** Grade de horários oferecida quando a chamada não pede outra (minutos). */
export const PASSO_MINIMO_MINUTOS = 5;

/**
 * Regra de agendamento (AG-06) quando o tenant ainda não configurou nenhuma: sem antecedência
 * mínima, 90 dias à frente e sem limite por dia. `null` = sem limite.
 */
export const REGRA_PADRAO = Object.freeze({
  antecedenciaMinimaMinutos: 0,
  antecedenciaMaximaDias: 90,
  limitePorDia: null,
});
