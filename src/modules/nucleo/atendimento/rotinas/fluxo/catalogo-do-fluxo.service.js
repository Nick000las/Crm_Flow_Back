/**
 * @file O que o dono pode escolher no fluxo da rotina (S3-E01, CFG-08): ferramentas, funis e
 * etapas, campos que o bot preenche, etiquetas, filas e serviços do tenant, e os limites do
 * formato. É a referência do validador. Módulo não contratado: lista vazia. Só a flag desligada:
 * a ferramenta continua na lista, como `desligado` (o fluxo pronto não quebra, o bot não a usa).
 * Falha de infraestrutura sobe (uma lista vazia por engano viraria erro no fluxo do dono).
 * @layer service
 */
import { obterApiPublica } from '#core/registry/modules.js';
import { featureAtiva } from '#core/tenant/feature-flags.js';
import { moduloAtivo } from '#core/tenant/module-access.js';
import { lerCamposLiberadosAoBot } from '#modules/nucleo/atendimento/conhecimento/campos-do-crm.js';
import { DEPENDENCIAS_DO_CRM, MODULO_ATENDIMENTO } from '#modules/nucleo/atendimento/constants.js';
import { listarEtiquetas } from '#modules/nucleo/atendimento/etiquetas/adapters/etiquetas.repository.js';
import { lerAutonomiasDoTenant } from '#modules/nucleo/atendimento/ferramentas/adapters/ferramentas.repository.js';
import { DEPENDENCIAS_DA_AGENDA } from '#modules/nucleo/atendimento/ferramentas/agenda/constants.js';
import { listarFerramentas } from '#modules/nucleo/atendimento/ferramentas/catalogo.js';
import { AUTONOMIAS } from '#modules/nucleo/atendimento/ferramentas/constants.js';
import { menorAutonomia } from '#modules/nucleo/atendimento/ferramentas/definicao.js';
import { textosDaAcao } from '#modules/nucleo/atendimento/ferramentas/textos-do-dono.js';
import { listarFilasParaFiltro } from '#modules/nucleo/atendimento/roteamento/roteamento.publico.js';

import { LIMITES_DAS_ROTINAS } from '../constants.js';
import { LIMITES_DAS_INTERATIVAS } from '../interativas.js';
import { LIMITES_DO_FLUXO, TIPOS_DE_NO } from './constants.js';

/**
 * @typedef {{ nome: string, titulo: string, tipoDeNo: string, autonomiaMaxima: string,
 *   autonomiaDoTenant: string, parametros: string[] }} FerramentaDoCatalogo
 * @typedef {{
 *   ferramentas: FerramentaDoCatalogo[],
 *   funis: { id: string, nome: string, etapas: { chave: string, nome: string }[] }[],
 *   campos: { chave: string, rotulo: string, tipo: string }[],
 *   etiquetas: { id: string, nome: string }[],
 *   filas: { id: string, nome: string }[],
 *   servicos: { id: string, nome: string }[],
 *   limites: typeof LIMITES_DO_CATALOGO,
 * }} CatalogoDoFluxo
 */

/** Os limites que a tela mostra e o validador cobra. */
export const LIMITES_DO_CATALOGO = Object.freeze({
  nos: LIMITES_DO_FLUXO.NOS,
  arestas: LIMITES_DO_FLUXO.ARESTAS,
  ramos: LIMITES_DO_FLUXO.RAMOS,
  quandoUsar: LIMITES_DAS_ROTINAS.QUANDO_USAR,
  quandoUsarMinimo: LIMITES_DAS_ROTINAS.QUANDO_USAR_MINIMO,
  quandoTermina: LIMITES_DAS_ROTINAS.QUANDO_TERMINA,
  textoDaPergunta: LIMITES_DO_FLUXO.TEXTO_DA_PERGUNTA,
  textoDaCondicao: LIMITES_DO_FLUXO.TEXTO_DA_CONDICAO,
  quandoDoRamo: LIMITES_DO_FLUXO.QUANDO_DO_RAMO,
  instrucao: LIMITES_DO_FLUXO.INSTRUCAO,
  objetivo: LIMITES_DO_FLUXO.OBJETIVO,
  /** O texto da rotina que o fluxo gera. */
  passos: LIMITES_DAS_ROTINAS.PASSOS,
  ferramentas: LIMITES_DAS_ROTINAS.FERRAMENTAS,
  interativas: LIMITES_DAS_INTERATIVAS.POR_ROTINA,
  botoes: LIMITES_DAS_INTERATIVAS.BOTOES,
  tituloDoBotao: LIMITES_DAS_INTERATIVAS.TITULO_DO_BOTAO,
  itens: LIMITES_DAS_INTERATIVAS.ITENS,
  tituloDoItem: LIMITES_DAS_INTERATIVAS.TITULO_DO_ITEM,
  descricaoDoItem: LIMITES_DAS_INTERATIVAS.DESCRICAO_DO_ITEM,
  rotuloDaLista: LIMITES_DAS_INTERATIVAS.ROTULO_DA_LISTA,
});

const TIPO_DE_NO_DO_MODULO = Object.freeze({
  [MODULO_ATENDIMENTO]: TIPOS_DE_NO.ACAO_DO_CRM,
  [DEPENDENCIAS_DO_CRM.MODULO]: TIPOS_DE_NO.ACAO_DO_CRM,
  [DEPENDENCIAS_DA_AGENDA.MODULO]: TIPOS_DE_NO.ACAO_DA_AGENDA,
});

/** O que o dono escolhe no bloco para cada campo da entrada da ferramenta. */
const PARAMETROS_DA_ENTRADA = Object.freeze({
  etapa: ['pipelineId', 'etapa'],
  etapaDestino: ['pipelineId', 'etapa'],
  funil: ['pipelineId'],
  etiqueta: ['etiquetaId'],
  servico: ['servicoId'],
});

/**
 * Os `dados.parametros` que a ferramenta aproveita, lidos da entrada real dela.
 *
 * @param {{ entrada: import('zod').ZodObject<any> }} ferramenta
 * @returns {string[]}
 */
const parametrosDaFerramenta = ({ entrada }) => [
  ...new Set(Object.keys(entrada.shape).flatMap((campo) => PARAMETROS_DA_ENTRADA[campo] ?? [])),
];

/** @param {string} tenantId @returns {Promise<FerramentaDoCatalogo[]>} */
async function ferramentasDoTenant(tenantId) {
  const autonomias = await lerAutonomiasDoTenant(tenantId);
  const situacoes = await Promise.all(
    listarFerramentas()
      .filter((item) => TIPO_DE_NO_DO_MODULO[item.modulo])
      .map(async (item) => ({
        item,
        contratada: await moduloAtivo(tenantId, item.modulo),
        ligada: !item.feature || (await featureAtiva(tenantId, item.feature)),
      })),
  );

  return situacoes
    .filter(({ contratada }) => contratada)
    .map(({ item, ligada }) => ({
      nome: item.nome,
      titulo: textosDaAcao(item).titulo,
      tipoDeNo: TIPO_DE_NO_DO_MODULO[item.modulo],
      autonomiaMaxima: item.autonomiaMaxima,
      autonomiaDoTenant: ligada
        ? menorAutonomia(autonomias.get(item.nome) ?? AUTONOMIAS.DESLIGADO, item.autonomiaMaxima)
        : AUTONOMIAS.DESLIGADO,
      parametros: parametrosDaFerramenta(item),
    }));
}

/** Os funis ativos; a API do CRM já devolve vazio sem o módulo. @param {string} tenantId */
async function funisDoTenant(tenantId) {
  if (!(await moduloAtivo(tenantId, DEPENDENCIAS_DO_CRM.MODULO))) {
    return [];
  }

  const api = /** @type {any} */ (obterApiPublica(DEPENDENCIAS_DO_CRM.MODULO));
  const { funis } = await api.listarEtapasDosFunis(tenantId);

  return funis.map(({ id, nome, etapas }) => ({
    id,
    nome,
    etapas: etapas.map((etapa) => ({ chave: etapa.chave, nome: etapa.nome })),
  }));
}

/** @param {string} tenantId */
async function servicosDoTenant(tenantId) {
  const { MODULO } = DEPENDENCIAS_DA_AGENDA;

  if (!(await moduloAtivo(tenantId, MODULO))) {
    return [];
  }

  return /** @type {any} */ (obterApiPublica(MODULO)).listarServicosParaRotina(tenantId);
}

/**
 * O catálogo do tenant para o canvas e para `validarGrafo`.
 *
 * @param {string} tenantId
 * @returns {Promise<CatalogoDoFluxo>}
 */
export async function obterCatalogoDoFluxo(tenantId) {
  const [ferramentas, funis, { campos }, etiquetas, filas, servicos] = await Promise.all([
    ferramentasDoTenant(tenantId),
    funisDoTenant(tenantId),
    lerCamposLiberadosAoBot(tenantId),
    listarEtiquetas(tenantId, { incluirDesativadas: false }),
    listarFilasParaFiltro(tenantId),
    servicosDoTenant(tenantId),
  ]);

  return {
    ferramentas,
    funis,
    campos: campos.map(({ chave, rotulo, tipo }) => ({ chave, rotulo, tipo })),
    etiquetas: etiquetas.map(({ id, nome }) => ({ id, nome })),
    filas: filas.map(({ id, nome }) => ({ id, nome })),
    servicos,
    limites: LIMITES_DO_CATALOGO,
  };
}
