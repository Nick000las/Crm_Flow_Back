/**
 * @file Schemas das rotas dos documentos da base de conhecimento (parâmetro `:id`).
 */
import { z } from 'zod';

import { uuidSchema } from '#shared/validators/index.js';

export const documentoParamSchema = z.object({ id: uuidSchema });
