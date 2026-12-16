/** @file Valida a entrada das rotas da moderação da conversa (S2-G08). */
import { z } from 'zod';

/** Corpo de `PUT /atendimento/conversas/:conversaId/contato/bloqueio`. */
export const bloqueioBodySchema = z
  .object({
    bloqueado: z.boolean({
      required_error: 'Informe se o contato fica bloqueado',
      invalid_type_error: 'Informe verdadeiro ou falso',
    }),
  })
  .strict();

/** Corpo de `PUT /atendimento/mensagens/:mensagemId/ofensiva`. */
export const ofensivaBodySchema = z
  .object({
    ofensiva: z.boolean({
      required_error: 'Informe se a mensagem é ofensiva',
      invalid_type_error: 'Informe verdadeiro ou falso',
    }),
  })
  .strict();

/** Parâmetro `:mensagemId`. */
export const mensagemParamSchema = z.object({
  mensagemId: z.string().uuid('Mensagem inválida'),
});
