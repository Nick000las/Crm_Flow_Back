/**
 * @file Valida a query de `GET /crm/oportunidades` (S2-012), a lista paginada de oportunidades.
 */
import { z } from 'zod';

import { LIST_LIMITS, PAGINATION } from '#shared/constants/index.js';

import {
  DIRECOES_DE_ORDEM,
  LIMITES_DA_LISTA,
  LISTA_CATEGORIAS_STATUS,
  LISTA_SITUACOES_DA_LISTA,
  ORDEM_PADRAO_DA_LISTA,
  ORDENS_DA_LISTA,
  SITUACOES_DA_LISTA,
} from '../constants.js';
import { mapaDeValores } from './limites.schema.js';

/** `?busca=` em branco é o mesmo que sem busca: a URL do front pode deixar o parâmetro vazio. */
const vazioVira = (valor) => (typeof valor === 'string' && valor.trim() === '' ? undefined : valor);

const opcional = (schema) => z.preprocess(vazioVira, schema.optional());

/** `filtros` chega como JSON na query; o que não é objeto é recusado pelo schema. */
const deJson = (valor) => {
  if (typeof valor !== 'string' || valor.trim() === '') {
    return vazioVira(valor);
  }

  try {
    return JSON.parse(valor);
  } catch {
    return valor;
  }
};

/**
 * GET /crm/oportunidades — paginada por página (como `/crm/leads`), com os filtros da tela
 * Negócios › Lista. `etapa` é a chave do status; `categoria` é aberto, ganho ou perdido.
 * `filtros` é o JSON do filtro do quadro comercial.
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
    z.string().trim().max(LIMITES_DA_LISTA.FAIXA_PONTUACAO, 'Faixa de interesse inválida'),
  ),
  responsavelId: opcional(z.string().uuid('Informe um responsável válido')),
  // O mesmo filtro do quadro (inclusive `categoriaDaEtapa`); o conteúdo é validado no service.
  filtros: z.preprocess(
    deJson,
    mapaDeValores({ invalid_type_error: 'Filtro inválido' }, LIST_LIMITS.PEQUENA).optional(),
  ),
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
