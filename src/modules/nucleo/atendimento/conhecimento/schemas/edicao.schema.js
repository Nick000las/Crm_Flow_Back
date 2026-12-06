/**
 * @file Schemas Zod das rotas de edição da FAQ e dos dados fixos. Os limites de tamanho e de
 * quantidade são do `limites.validacao.js` (400 com o campo), aqui só o formato.
 */
import { z } from 'zod';

const texto = (campo) =>
  z.string({
    required_error: `Informe ${campo}.`,
    invalid_type_error: `${campo} deve ser um texto.`,
  });

export const faqBodySchema = z
  .object({
    pergunta: texto('pergunta'),
    resposta: texto('resposta'),
    ativo: z.boolean().default(true),
  })
  .strict();

export const dadoFixoBodySchema = z
  .object({
    rotulo: texto('rotulo'),
    valor: texto('valor'),
  })
  .strict();

export const itemParamSchema = z.object({ id: z.string().uuid('Identificador inválido') }).strict();
