/**
 * @file Schemas Zod das rotas de formulário da conversa (S2-E02): id da conversa e do formulário.
 */
import { z } from 'zod';

export const conversaDoFormularioParamSchema = z
  .object({
    conversaId: z.string().uuid('Conversa inválida'),
  })
  .strict();

export const enviarFormularioBodySchema = z
  .object({
    formularioId: z.string().uuid('Formulário inválido'),
  })
  .strict();
