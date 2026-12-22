/**
 * @file Schemas das rotas dos documentos da base de conhecimento (parâmetro `:id` e, no S2-C05,
 * a configuração de validade, arquivamento e categoria).
 */
import { z } from 'zod';

import { uuidSchema } from '#shared/validators/index.js';

import { dataDeCalendarioValida } from '../configuracao.js';
import { CATEGORIAS_DO_DOCUMENTO, MENSAGENS_DOS_DOCUMENTOS } from '../constants.js';

const TAMANHO_MAXIMO_DO_CURSOR = 200;

export const documentoParamSchema = z.object({ id: uuidSchema });

const dataOuNula = z
  .string()
  .refine(dataDeCalendarioValida, MENSAGENS_DOS_DOCUMENTOS.VALIDADE_INVALIDA)
  .nullable();

/** S3-F07: `validoAte` opcional no envio (campo do multipart; vazio = sem validade). */
export const validadeDoEnvioSchema = z.object({
  validoAte: z.preprocess((valor) => (valor === '' ? null : (valor ?? null)), dataOuNula),
});

export const trechoParamSchema = z.object({ id: uuidSchema, trechoId: uuidSchema });

export const validadeDoTrechoBodySchema = z.object({ validoAte: dataOuNula }).strict();

export const auditoriaQuerySchema = z.object({
  cursor: z.string().max(TAMANHO_MAXIMO_DO_CURSOR).optional(),
});

/**
 * Corpo do PUT da configuração (S2-C05). `validoAte` é AAAA-MM-DD ou `null` (sem validade); a data
 * passada pode ser de ontem, porque é assim que o documento vence e aparece como vencido.
 */
export const configuracaoDocumentoBodySchema = z
  .object({
    validoAte: z
      .string()
      .refine(dataDeCalendarioValida, MENSAGENS_DOS_DOCUMENTOS.VALIDADE_INVALIDA)
      .nullable(),
    arquivado: z.boolean(),
    categoria: z.enum(
      [
        CATEGORIAS_DO_DOCUMENTO.FAQ,
        CATEGORIAS_DO_DOCUMENTO.POLITICA,
        CATEGORIAS_DO_DOCUMENTO.GERAL,
      ],
      { errorMap: () => ({ message: MENSAGENS_DOS_DOCUMENTOS.CATEGORIA_INVALIDA }) },
    ),
  })
  .strict();
