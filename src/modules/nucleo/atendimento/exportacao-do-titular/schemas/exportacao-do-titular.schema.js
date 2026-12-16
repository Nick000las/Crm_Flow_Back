/**
 * @file Schemas das rotas da exportação do titular (S2-G11): o id da pessoa e o id do pedido.
 */
import { z } from 'zod';

export const pessoaDaExportacaoParamSchema = z
  .object({ pessoaId: z.string().uuid('Id de pessoa inválido') })
  .strict();

export const pedidoDaExportacaoParamSchema = z
  .object({
    pessoaId: z.string().uuid('Id de pessoa inválido'),
    exportacaoId: z.string().uuid('Id de exportação inválido'),
  })
  .strict();
