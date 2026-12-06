/**
 * @file Schemas Zod da rota de envio (S1-A02): id da conversa e o envelope da mensagem; o formato
 * fino de cada tipo é do `validar` do adaptador do canal (C9).
 */
import { z } from 'zod';

import { TIPOS_DA_ROTA_DE_ENVIO } from '../constants.js';

export const conversaDoEnvioParamSchema = z
  .object({
    conversaId: z.string().uuid('Conversa inválida'),
  })
  .strict();

/**
 * Só o envelope: `tipo` da lista da rota (template fica no fluxo do C10). Os
 * demais campos seguem para o `validar` do canal, e o serviço guarda só os
 * do contrato.
 */
export const mensagemDoEnvioBodySchema = z
  .object({
    tipo: z.enum(/** @type {[string, ...string[]]} */ ([...TIPOS_DA_ROTA_DE_ENVIO]), {
      errorMap: () => ({ message: 'Tipo de mensagem não aceito' }),
    }),
  })
  .passthrough();
