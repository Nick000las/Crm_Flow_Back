/**
 * @file Anonimização do titular em todos os módulos (C4, docs/bot/contratos.md; migration 0055). Os prazos são decisão do dono (B8).
 */
import { ROLES } from '#shared/constants/index.js';

/**
 * Anonimização do titular em todos os módulos (C4, docs/bot/contratos.md;
 * migration 0055). Os prazos são decisão do dono (B8).
 */

const SEGUNDOS_POR_MINUTO = 60;
const MINUTOS_POR_HORA = 60;
const HORAS_ENTRE_TENTATIVAS_DEPOIS_DO_AVISO = 6;
const MINUTOS_DE_RESERVA = 15;

export const ANONIMIZACAO_PENDENTE = Object.freeze({
  /**
   * Espera depois da n-ésima falha seguida, em minutos (a 1ª espera 1 min, a
   * 5ª espera 240). Da 6ª falha em diante, `ESPERA_DEPOIS_DO_AVISO_SEGUNDOS`.
   */
  ESPERAS_MINUTOS: Object.freeze([1, 5, 15, 60, 240]),
  /** Na 5ª falha seguida, a gestão do tenant é avisada (uma vez só). */
  FALHAS_ATE_O_AVISO: 5,
  /** Depois do aviso, uma tentativa a cada 6 h, até dar certo. */
  ESPERA_DEPOIS_DO_AVISO_SEGUNDOS:
    HORAS_ENTRE_TENTATIVAS_DEPOIS_DO_AVISO * MINUTOS_POR_HORA * SEGUNDOS_POR_MINUTO,
  SEGUNDOS_POR_MINUTO,
  /** Pendências por rodada do job. */
  LOTE_PADRAO: 50,
  /**
   * A vez de uma instância do job numa pendência. Se o processo cair no meio,
   * outra instância pega a pendência depois disso, sem contar como falha.
   */
  RESERVA_SEGUNDOS: MINUTOS_DE_RESERVA * SEGUNDOS_POR_MINUTO,
  /** `ultimo_erro` é `varchar(100)`. */
  MAX_CODIGO_ERRO: 100,
  /** Intervalo do job no worker do CRM (`src/workers/crm.worker.js`): 1 min. */
  INTERVALO_DO_JOB_MS: 60_000,
});

/** Código gravado quando o módulo da pendência não está registrado ou perdeu o gancho. */
export const ERRO_MODULO_SEM_GANCHO = 'MODULO_SEM_GANCHO';

/** Código gravado quando o gancho devolve algo fora do contrato (`{ afetados }`). */
export const ERRO_RESPOSTA_INVALIDA = 'RESPOSTA_INVALIDA';

/** Linha do `audit_log` de cada módulo concluído: só contagens. */
export const AUDITORIA_DA_ANONIMIZACAO = Object.freeze({
  ACAO: 'anonimizacao_modulo',
});

/** Aviso aos DONOs na 5ª falha (texto aprovado pelo dono no B8). */
export const AVISO_DE_ANONIMIZACAO_PENDENTE = Object.freeze({
  MODULO: 'core',
  TIPO: 'anonimizacao_pendente',
  TITULO: 'Anonimização pendente',
  CORPO:
    'Os dados de uma pessoa anonimizada ainda não foram apagados de todos os módulos. O sistema segue tentando automaticamente; se o aviso persistir, fale com o suporte.',
});

/** Quem vê as pendências do tenant (`GET /anonimizacoes/pendentes`). */
export const PAPEIS_DAS_PENDENCIAS = Object.freeze([ROLES.DONO, ROLES.MASTER]);
