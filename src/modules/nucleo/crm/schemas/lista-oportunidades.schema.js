/**
 * @file Valida a query de `GET /crm/oportunidades` (S2-012), a lista paginada de oportunidades.
 */
import { z } from 'zod';

import { PAGINATION } from '#shared/constants/index.js';

import {
  DIRECOES_DE_ORDEM,
  LIMITES_DA_LISTA,
  LISTA_CATEGORIAS_STATUS,
  LISTA_SITUACOES_DA_LISTA,
  ORDEM_PADRAO_DA_LISTA,
  ORDENS_DA_LISTA,
  SITUACOES_DA_LISTA,
} from '../constants.js';

/** `?busca=` em branco é o mesmo que sem busca: a URL do front pode deixar o parâmetro vazio. */
const vazioVira = (valor) => (typeof valor === 'string' && valor.trim() === '' ? undefined : valor);

const opcional = (schema) => z.preprocess(vazioVira, schema.optional());

/**
 * GET /crm/oportunidades — paginada por página (como `/crm/leads`), com os filtros da tela
 * Negócios › Lista. `etapa` é a chave do status; `categoria` é aberto, ganho ou perdido.
 */
export const listarOportunidadesDaListaQuerySchema = z.object({
  pipelineId: opcional(z.string().uuid('Id de funil inválido')),
  etapa: opcional(z.string().trim().max(LIMITES_DA_LISTA.ETAPA, 'Etapa inválida')),
  categoria: opcional(
    z.enum(/** @type {[string, ...string[]]} */ (LISTA_CATEGORIAS_STATUS), {
      errorMap: () => ({ message: 'Status inválido' }),
    }),
  ),
  // S2-E06: a chave da faixa da pontuação da conversa (Frio, Morno, Quente...; é do tenant).
  faixaPontuacao: opcional(
    z.string().trim().max(LIMITES_DA_LISTA.FAIXA_PONTUACAO, 'Faixa de pontuação inválida'),
  ),
  responsavelId: opcional(z.string().uuid('Informe um responsável válido')),
  busca: opcional(z.string().trim().max(LIMITES_DA_LISTA.BUSCA, 'Busca muito longa')),
  situacao: z.preprocess(
    vazioVira,
    z
      .enum(/** @type {[string, ...string[]]} */ (LISTA_SITUACOES_DA_LISTA), {
        errorMap: () => ({ message: 'Situação inválida' }),
      })
      .default(SITUACOES_DA_LISTA.ATIVAS),
  ),
  ordem: z.preprocess(
    vazioVira,
    z
      .enum(/** @type {[string, ...string[]]} */ (Object.keys(ORDENS_DA_LISTA)), {
        errorMap: () => ({ message: 'Escolha uma ordenação válida' }),
      })
      .default(ORDEM_PADRAO_DA_LISTA.campo),
  ),
  direcao: z.preprocess(
    vazioVira,
    z
      .enum(/** @type {[string, ...string[]]} */ (Object.values(DIRECOES_DE_ORDEM)), {
        errorMap: () => ({ message: 'Direção deve ser asc ou desc' }),
      })
      .default(ORDEM_PADRAO_DA_LISTA.direcao),
  ),
  pagina: z.coerce.number().int().min(PAGINATION.MIN_PAGE).default(PAGINATION.DEFAULT_PAGE),
  tamanho: z.coerce
    .number()
    .int()
    .min(PAGINATION.MIN_ITEMS_PER_PAGE)
    .max(LIMITES_DA_LISTA.TAMANHO_MAXIMO)
    .default(LIMITES_DA_LISTA.TAMANHO_PADRAO),
});
