/** @file Valida os corpos de `PUT /atendimento/expurgo` e `POST /atendimento/expurgo/simular`. */
import { z } from 'zod';

import { MENSAGENS_DO_EXPURGO as M, PRAZOS_DO_EXPURGO } from '../constants.js';

const meses = z
  .number({ required_error: M.PRAZO_INVALIDO, invalid_type_error: M.PRAZO_INVALIDO })
  .int(M.PRAZO_INVALIDO)
  .min(PRAZOS_DO_EXPURGO.MINIMO, M.PRAZO_INVALIDO)
  .max(PRAZOS_DO_EXPURGO.MAXIMO, M.PRAZO_INVALIDO);
const prazos = { mesesConversa: meses, mesesMidia: meses };

/** @param {{ mesesConversa: number, mesesMidia: number }} corpo */
const midiaCabeNaConversa = ({ mesesConversa, mesesMidia }) => mesesMidia <= mesesConversa;
const erroDaMidia = { message: M.MIDIA_MAIOR_QUE_CONVERSA, path: ['mesesMidia'] };

export const simulacaoBodySchema = z
  .object(prazos)
  .strict()
  .refine(midiaCabeNaConversa, erroDaMidia);

export const expurgoBodySchema = z
  .object({
    ligado: z.boolean({
      required_error: M.LIGADO_INVALIDO,
      invalid_type_error: M.LIGADO_INVALIDO,
    }),
    ...prazos,
  })
  .strict()
  .refine(midiaCabeNaConversa, erroDaMidia);
