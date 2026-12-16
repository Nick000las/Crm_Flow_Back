/**
 * @file Fragmento SQL do filtro da lista por situação (S2-G05, INB-15). Fica num arquivo próprio
 * para o repositório do inbox só ganhar uma linha. `v` é a alias de `conversas` na lista.
 */
import { Prisma } from '@prisma/client';

import { STATUS_DA_CONVERSA } from '#modules/nucleo/atendimento/constants.js';

import { SITUACOES_DA_CONVERSA, SITUACOES_DO_FILTRO } from '../situacao.constants.js';

/**
 * `?situacao=`: `resolvida` é o status; as demais valem só para quem não está resolvida (a
 * situação pode sobrar numa conversa que a inatividade encerrou depois). Sem filtro: nenhuma
 * condição.
 *
 * @param {string | undefined} situacao  um de `SITUACOES_DO_FILTRO`
 */
export function condicaoDaSituacao(situacao) {
  if (situacao === SITUACOES_DO_FILTRO.RESOLVIDA) {
    return Prisma.sql`v.status = ${STATUS_DA_CONVERSA.RESOLVIDA}`;
  }

  if (situacao === SITUACOES_DO_FILTRO.ABERTA) {
    return Prisma.sql`(v.status <> ${STATUS_DA_CONVERSA.RESOLVIDA} AND v.situacao = ${SITUACOES_DA_CONVERSA.NENHUMA})`;
  }

  if (situacao === SITUACOES_DO_FILTRO.PENDENTE) {
    return Prisma.sql`(v.status <> ${STATUS_DA_CONVERSA.RESOLVIDA} AND v.situacao = ${SITUACOES_DA_CONVERSA.PENDENTE})`;
  }

  if (situacao === SITUACOES_DO_FILTRO.ADIADA) {
    return Prisma.sql`(v.status <> ${STATUS_DA_CONVERSA.RESOLVIDA} AND v.situacao = ${SITUACOES_DA_CONVERSA.ADIADA})`;
  }

  return Prisma.sql`TRUE`;
}
