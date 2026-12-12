/**
 * @file Constantes dos gatilhos de etapa (S2-A09, C15 v0): a chave da configuração por tenant, os
 * limites, o consumidor do C1, os eventos do CRM que contam como "entrou na etapa", o motivo do
 * transbordo e as mensagens que ensinam o dono.
 */
import { ROLES } from '#shared/constants/index.js';

/**
 * Id estável da chave (S2-A18; prefixo `atendimento.`). O CRM lê `pararBot` por este mesmo id
 * (`CHAVE_DOS_GATILHOS_DE_ETAPA` do CRM), sem importar este arquivo.
 */
export const CHAVE_DOS_GATILHOS_DE_ETAPA = 'atendimento.funil.gatilhos_de_etapa';

export const LIMITES_DOS_GATILHOS = Object.freeze({
  /** Etapas configuradas por tenant (todas as etapas de todos os funis cabem com folga). */
  ETAPAS: 200,
  /** `crm_option.key` (chave da etapa no funil). */
  CHAVE_DA_ETAPA: 120,
  /** `transbordos.termo VARCHAR(60)`: o nome da etapa no momento. */
  TERMO: 60,
  /** Conversas abertas da pessoa que um evento pode parar de uma vez. */
  CONVERSAS_POR_EVENTO: 20,
});

/** O consumidor do outbox do CRM (C1): um por processo, cursor por tenant. */
export const CONSUMIDOR_DAS_ETAPAS = Object.freeze({
  NOME: 'atendimento_etapas',
  FONTE: 'crm',
  /** Os tipos em que um negócio pode entrar numa etapa. */
  TIPOS: Object.freeze([
    'deal.created',
    'deal.status_changed',
    'deal.won',
    'deal.lost',
    'deal.reopened',
    'deal.pipeline_changed',
  ]),
  /** A cada 5 s no worker do atendimento. */
  INTERVALO_MS: 5_000,
});

/** O evento novo (`deal.created`) entra na etapa em que nasceu. */
export const EVENTO_DE_CRIACAO = 'deal.created';

/** `transbordos.motivo` (código fixo, com o gatilho `etapa` da 0135). */
export const MOTIVO_ETAPA_PARAR_BOT = 'etapa_parar_bot';

/** Quem lê e quem grava a configuração (como a autonomia, S2-A08): o dono grava; o MASTER lê. */
export const PAPEIS_DOS_GATILHOS = Object.freeze({
  LER: Object.freeze([ROLES.DONO, ROLES.MASTER]),
  GRAVAR: Object.freeze([ROLES.DONO]),
});

export const PREFIXO_DO_LOG = '[atendimento:etapas]';

export const MENSAGENS_DOS_GATILHOS = Object.freeze({
  ETAPA_INEXISTENTE: 'Esta etapa não existe mais neste funil. Recarregue a lista de etapas.',
  FUNIL_INEXISTENTE: 'Este funil não existe ou está desativado. Recarregue a lista de etapas.',
  ROTINA_INVALIDA:
    'Escolha uma rotina ativa desta conta. Ative a rotina em Rotinas ou escolha outra.',
  REPETIDA: 'Cada etapa aparece uma vez só.',
  MUITAS: `Configure no máximo ${LIMITES_DOS_GATILHOS.ETAPAS} etapas.`,
});
