/**
 * @file Schemas Zod das rotas do horário e dos feriados (S1-G05). Só o formato: as regras
 * (`HH:MM`, sobreposição, limites, data real) são do `horario.validacao.js` (400 com o campo).
 */
import { z } from 'zod';

const intervaloSchema = z
  .object({
    inicio: z.string({ required_error: 'Informe o início', invalid_type_error: 'Início inválido' }),
    fim: z.string({ required_error: 'Informe o fim', invalid_type_error: 'Fim inválido' }),
  })
  .strict();

const diaSchema = z
  .object({
    dia: z.number({ required_error: 'Informe o dia', invalid_type_error: 'Dia inválido' }),
    intervalos: z.array(intervaloSchema, {
      required_error: 'Informe os intervalos',
      invalid_type_error: 'Intervalos inválidos',
    }),
  })
  .strict();

export const horarioBodySchema = z
  .object({
    semana: z.array(diaSchema, {
      required_error: 'Informe a semana',
      invalid_type_error: 'Semana inválida',
    }),
  })
  .strict();

const feriadoSchema = z
  .object({
    data: z.string({ required_error: 'Informe a data', invalid_type_error: 'Data inválida' }),
    nome: z.string({ required_error: 'Informe o nome', invalid_type_error: 'Nome inválido' }),
    repetir: z.boolean().default(false),
  })
  .strict();

export const feriadosBodySchema = z
  .object({
    feriados: z.array(feriadoSchema, {
      required_error: 'Informe os feriados',
      invalid_type_error: 'Feriados inválidos',
    }),
  })
  .strict();
