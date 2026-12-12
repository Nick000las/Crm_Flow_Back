/**
 * @file Valida a entrada das rotas de leitura da tela da agenda (S2-B03): as reservas por período
 * e recurso e o quadro de dias. As datas vêm como dia local do tenant (`AAAA-MM-DD`) ou ISO com
 * fuso; a janela tem no máximo 31 dias.
 */
import { z } from 'zod';

import { LIMITES_DO_QUADRO } from '../constants.js';
import { uuid } from './comum.schema.js';

const DIA_OU_INSTANTE =
  /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})?)?$/u;

const dataOuInstante = (mensagem) =>
  z
    .string({ required_error: mensagem, invalid_type_error: mensagem })
    .trim()
    .regex(DIA_OU_INSTANTE, mensagem);

const recursoId = uuid('Id de recurso inválido').optional();

/** `GET /agenda/reservas?de=&ate=&recursoId=`: `ate` é exclusivo. */
export const reservasDoPeriodoQuerySchema = z.object({
  de: dataOuInstante('Informe "de" como AAAA-MM-DD ou ISO 8601'),
  ate: dataOuInstante('Informe "ate" como AAAA-MM-DD ou ISO 8601'),
  recursoId,
});

/** `GET /agenda/quadro?data=&dias=&recursoId=`: `dias` a partir de `data`. */
export const quadroQuerySchema = z.object({
  data: z
    .string({ required_error: 'Informe a data', invalid_type_error: 'Informe a data' })
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/u, 'Informe a data como AAAA-MM-DD'),
  dias: z.coerce
    .number({ invalid_type_error: 'Informe os dias como número' })
    .int('Informe os dias como número inteiro')
    .min(1, 'O mínimo é 1 dia')
    .max(LIMITES_DO_QUADRO.DIAS_MAXIMO, `O máximo é ${LIMITES_DO_QUADRO.DIAS_MAXIMO} dias`)
    .default(1),
  recursoId,
});
