/**
 * @file Schemas Zod de configuração de permissões de ação do Assistente no CRM.
 */
import { z } from 'zod';

import { TEXT_LIMITS } from '#shared/constants/index.js';

import { ACOES_LIBERAVEIS_BOT, ACOES_PROIBIDAS_BOT } from '../constants.js';

// PUT /crm/configuracoes/assistente/acoes (C2): `{ acoes: { [acao]: boolean } }`,
// parcial (só as ações enviadas mudam). Só as liberáveis: proibida ou
// desconhecida → 400 com o campo `acoes.<acao>`.

const LIBERAVEIS = new Set(ACOES_LIBERAVEIS_BOT.map((item) => item.acao));
const PROIBIDAS = new Set(ACOES_PROIBIDAS_BOT.map((item) => item.acao));
const MENSAGEM_BOOLEANO = 'Informe verdadeiro ou falso';

export const salvarAcoesAssistenteBodySchema = z
  .object({
    acoes: z
      .record(
        z.string().max(TEXT_LIMITS.CHAVE, 'Ação desconhecida'),
        z.boolean({ required_error: MENSAGEM_BOOLEANO, invalid_type_error: MENSAGEM_BOOLEANO }),
        { required_error: 'Informe as ações', invalid_type_error: 'Informe as ações' },
      )
      .superRefine((acoes, ctx) => {
        for (const acao of Object.keys(acoes)) {
          if (LIBERAVEIS.has(acao)) {
            continue;
          }

          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [acao],
            message: PROIBIDAS.has(acao)
              ? 'Esta ação nunca é liberada para o Assistente'
              : 'Ação desconhecida',
          });
        }
      })
      .refine((acoes) => Object.keys(acoes).length > 0, 'Informe ao menos uma ação'),
  })
  .strict();
