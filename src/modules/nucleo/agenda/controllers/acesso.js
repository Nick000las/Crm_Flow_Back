/**
 * @file Hooks de acesso das rotas da agenda: leitura para qualquer papel do tenant e escrita só
 * para DONO e MASTER, com o papel conferido antes da flag `agenda.base`.
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';

import { AGENDA_FEATURES, PAPEIS_GESTAO_AGENDA } from '../constants.js';

const comFlag = exigirFeature(AGENDA_FEATURES.BASE);

/** Opções de rota de leitura. */
export const SO_LEITURA = Object.freeze({ preHandler: [comFlag] });

/** Opções de rota de escrita. */
export const GESTAO = Object.freeze({ preHandler: [requireRole(PAPEIS_GESTAO_AGENDA), comFlag] });
