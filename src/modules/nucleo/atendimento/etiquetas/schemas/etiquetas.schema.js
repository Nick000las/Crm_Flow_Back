/**
 * @file Valida a entrada das rotas de etiquetas de conversa (S2-A07): o corpo do catálogo, os ids e
 * o filtro por etiqueta da lista de conversas.
 */
import { z } from 'zod';

import { TEXT_LIMITS } from '#shared/constants/index.js';

import {
  COR_PADRAO_DA_ETIQUETA,
  LIMITES_DAS_ETIQUETAS,
  MODOS_DO_FILTRO_DE_ETIQUETAS,
  PALETA_DE_ETIQUETAS,
} from '../constants.js';

const uuid = (mensagem) => z.string({ required_error: mensagem }).uuid(mensagem);

const nome = z
  .string({ required_error: 'Informe o nome da etiqueta', invalid_type_error: 'Nome inválido' })
  .trim()
  .min(1, 'Informe o nome da etiqueta')
  .max(
    LIMITES_DAS_ETIQUETAS.NOME_MAXIMO,
    `O nome tem até ${LIMITES_DAS_ETIQUETAS.NOME_MAXIMO} caracteres`,
  );

const cor = z.enum(/** @type {[string, ...string[]]} */ ([...PALETA_DE_ETIQUETAS]), {
  errorMap: () => ({ message: `Escolha uma cor da paleta: ${PALETA_DE_ETIQUETAS.join(', ')}` }),
});

/** `:etiquetaId`. */
export const etiquetaParamSchema = z
  .object({ etiquetaId: uuid('Id de etiqueta inválido') })
  .strict();

/** `:conversaId` e `:etiquetaId`. */
export const conversaEtiquetaParamSchema = z
  .object({
    conversaId: uuid('Id de conversa inválido'),
    etiquetaId: uuid('Id de etiqueta inválido'),
  })
  .strict();

/** Corpo de `POST /atendimento/etiquetas`. */
export const criarEtiquetaBodySchema = z
  .object({ nome, cor: cor.default(COR_PADRAO_DA_ETIQUETA) })
  .strict();

/** Corpo de `PATCH /atendimento/etiquetas/:etiquetaId`: ao menos um campo. */
export const editarEtiquetaBodySchema = z
  .object({ nome: nome.optional(), cor: cor.optional(), ativa: z.boolean().optional() })
  .strict()
  .refine((corpo) => Object.keys(corpo).length > 0, { message: 'Informe o que mudar' });

/** `?incluirDesativadas=true` (a gestão vê as desativadas; o combobox, só as ativas). */
export const listarEtiquetasQuerySchema = z
  .object({
    incluirDesativadas: z
      .enum(['true', 'false'])
      .optional()
      .transform((valor) => valor === 'true'),
  })
  .strict();

/**
 * `?etiquetas=a,b&etiquetasModo=e|ou` da lista de conversas: ids separados por vírgula e como
 * combinam. Sem `etiquetasModo`, `ou`.
 */
export const filtroDeEtiquetasSchema = {
  etiquetas: z
    .string()
    .max(TEXT_LIMITS.TEXTO_EXTENSO, 'Etiquetas inválidas')
    .optional()
    .transform((texto) => {
      const lista = texto
        ?.split(',')
        .map((valor) => valor.trim())
        .filter(Boolean);

      return lista?.length ? [...new Set(lista)] : undefined;
    })
    .refine(
      (lista) =>
        !lista ||
        (lista.length <= LIMITES_DAS_ETIQUETAS.POR_TENANT &&
          lista.every((valor) => z.string().uuid().safeParse(valor).success)),
      { message: 'Etiquetas inválidas' },
    ),
  etiquetasModo: z
    .enum(/** @type {[string, ...string[]]} */ (Object.values(MODOS_DO_FILTRO_DE_ETIQUETAS)), {
      errorMap: () => ({ message: 'Modo de etiquetas inválido' }),
    })
    .optional(),
};
