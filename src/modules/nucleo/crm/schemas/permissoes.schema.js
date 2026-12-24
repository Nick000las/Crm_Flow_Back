/**
 * @file Valida a estrutura de entrada de permissoes, na área de CRM, antes da execução dos
 * casos de uso.
 */
import { z } from 'zod';

import { LIST_LIMITS } from '#shared/constants/index.js';

import { LISTA_ACESSOS_CAMPO, PAPEIS_DA_MATRIZ } from '../constants.js';

// PUT /crm/configuracoes/permissoes (M13): por papel configurável, o mapa
// inteiro `{ [campoId]: 'edit' | 'view' | 'hidden' }` (campo ausente = o padrão
// do papel: edit para o OPERADOR, hidden para o BOT). Se o campo existe, se pode
// ser restringido e se a flag do papel está ligada é regra por tenant (service).

const acessosDoPapel = z
  .record(
    z.string().uuid('Campo inválido'),
    z.enum(/** @type {[string, ...string[]]} */ ([...LISTA_ACESSOS_CAMPO]), {
      errorMap: () => ({ message: 'Acesso deve ser "edit", "view" ou "hidden"' }),
    }),
  )
  .refine((mapa) => Object.keys(mapa).length <= LIST_LIMITS.GRANDE, 'Campos demais');

export const salvarPermissoesBodySchema = z
  .object(Object.fromEntries(PAPEIS_DA_MATRIZ.map((papel) => [papel, acessosDoPapel.optional()])))
  .strict()
  .refine(
    (body) => Object.values(body).some((acessos) => acessos !== undefined),
    'Informe as permissões de ao menos um papel',
  );
