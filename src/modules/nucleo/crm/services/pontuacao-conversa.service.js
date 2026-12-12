/**
 * @file SERVICE: a pontuação do lead pela conversa (S2-E06, VEN-02, C3 v3). O atendimento calcula
 * (sem IA) e grava aqui; o CRM guarda, entrega a nota com a faixa do tenant, a explicação e a
 * tendência. É só informação para a equipe priorizar: nada aqui move etapa, atribui ou silencia o
 * bot, e a nota nunca vai ao cliente. LGPD: finalidade = priorizar o atendimento; transparência =
 * a equipe vê o porquê (a explicação); nenhum dado sensível entra; a nota some na anonimização.
 * @layer service
 */
import { lerConfiguracao } from '#core/configuracao-tenant/configuracao-tenant.service.js';
import { AppError, erroNaoEncontrado } from '#core/errors/app-error.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  buscarPessoaDaOportunidade,
  gravarPontuacaoDoLead,
  lerPontuacaoDoLead,
  lerPontuacoesDosLeads,
  listarSinaisParaRecalculo as listarSinaisNoBanco,
} from '../adapters/crm-pontuacao-conversa.repository.js';
import {
  ACOES_CRM,
  CHAVE_DA_PONTUACAO_DA_CONVERSA,
  FAIXAS_DE_FABRICA_DA_PONTUACAO,
  MENSAGENS_DA_PONTUACAO_DA_CONVERSA as MENSAGENS,
  ORIGENS_ATOR,
  PONTUACAO_DA_CONVERSA as LIMITES,
  POSICAO_DA_NOTA_ANTERIOR,
} from '../constants.js';
import { idDaPessoaSchema } from '../schemas/api-publica.schema.js';
import {
  gravarScoreSchema,
  idsDasPessoasSchema,
  lerScoreSchema,
  paginaDoRecalculoSchema,
} from '../schemas/pontuacao-conversa.schema.js';
import { exigir } from './acoes.service.js';
import { garantirPessoaGravavelPeloBot, validar, validarAtor } from './api-publica.service.js';
import { garantirPessoaVisivel, pessoasVisiveis } from './visibilidade-pipeline.service.js';

/**
 * @typedef {import('#core/types/module.js').Ator} Ator
 * @typedef {{ chave: string, rotulo: string, minimo: number, cor: string }} Faixa
 * @typedef {{
 *   leadId: string, score: number,
 *   faixa: { chave: string, rotulo: string, cor: string } | null,
 * }} NotaDaPessoa
 * @typedef {NotaDaPessoa & {
 *   explicacao: { sinal: string, rotulo: string, pontos: number }[],
 *   tendencia: 'subiu' | 'caiu' | 'estavel' | null,
 *   historico: { score: number, em: string }[], calculadoEm: string,
 * }} PontuacaoDoLead
 */

/** @param {unknown} faixa */
const faixaValida = (faixa) => {
  const item = /** @type {Record<string, unknown>} */ (faixa ?? {});

  return (
    typeof item.chave === 'string' &&
    typeof item.rotulo === 'string' &&
    Number.isInteger(item.minimo) &&
    typeof item.cor === 'string'
  );
};

/**
 * Liga/desliga e faixas do tenant, lidas da configuração do atendimento (S2-A18). Chave não
 * registrada, valor fora do formato ou erro de leitura: as faixas de fábrica e ligado (a nota
 * nunca derruba a leitura da pessoa).
 *
 * @param {string} tenantId
 * @returns {Promise<{ ativo: boolean, faixas: Faixa[] }>}
 */
export async function configuracaoDaPontuacao(tenantId) {
  try {
    const valor = /** @type {{ ativo?: unknown, faixas?: unknown } | null} */ (
      await lerConfiguracao(tenantId, CHAVE_DA_PONTUACAO_DA_CONVERSA)
    );
    const faixas = Array.isArray(valor?.faixas) ? valor.faixas.filter(faixaValida) : [];

    return {
      ativo: valor?.ativo !== false,
      faixas: /** @type {Faixa[]} */ (faixas.length > 0 ? faixas : FAIXAS_DE_FABRICA_DA_PONTUACAO),
    };
  } catch {
    return { ativo: true, faixas: /** @type {Faixa[]} */ ([...FAIXAS_DE_FABRICA_DA_PONTUACAO]) };
  }
}

/**
 * A última faixa cujo `minimo` a nota alcançou.
 *
 * @param {number} score
 * @param {Faixa[]} faixas  crescentes por `minimo`
 */
export function faixaDaNota(score, faixas) {
  const faixa = faixas.reduce(
    (escolhida, item) => (score >= item.minimo ? item : escolhida),
    faixas[0],
  );

  return faixa ? { chave: faixa.chave, rotulo: faixa.rotulo, cor: faixa.cor } : null;
}

/**
 * Para onde a nota foi em relação à anterior (o histórico termina na nota atual).
 *
 * @param {{ score: number }[]} historico
 * @returns {'subiu' | 'caiu' | 'estavel' | null}
 */
export function tendenciaDaNota(historico) {
  const atual = historico.at(-1);
  const anterior = historico.at(POSICAO_DA_NOTA_ANTERIOR);

  if (!atual || !anterior) {
    return null;
  }

  const diferenca = atual.score - anterior.score;

  if (diferenca >= LIMITES.TENDENCIA_MINIMA) {
    return 'subiu';
  }

  return diferenca <= -LIMITES.TENDENCIA_MINIMA ? 'caiu' : 'estavel';
}

/**
 * @param {import('../adapters/crm-pontuacao-conversa.repository.js').PontuacaoGuardada} linha
 * @param {Faixa[]} faixas
 * @returns {PontuacaoDoLead}
 */
function paraAPi(linha, faixas) {
  return {
    leadId: linha.leadId,
    score: linha.score,
    faixa: faixaDaNota(linha.score, faixas),
    explicacao: linha.explicacao,
    tendencia: tendenciaDaNota(linha.historico),
    historico: linha.historico,
    calculadoEm: new Date(linha.calculadoEm).toISOString(),
  };
}

/**
 * C3 v3: a pontuação de uma pessoa (ou da pessoa da oportunidade). Exige `pessoa.ler` e que o papel
 * enxergue a pessoa (404 se oculta). `null`: ainda sem conversa pontuada, recurso desligado ou
 * pessoa anonimizada.
 *
 * @param {Ator} ator
 * @param {{ pessoaId?: string, oportunidadeId?: string }} pedido  exatamente um
 * @returns {Promise<PontuacaoDoLead | null>}
 */
export async function lerScoreDoLead(ator, pedido) {
  const { tenantId, papel } = await validarAtor(ator);
  const { pessoaId, oportunidadeId } = validar(lerScoreSchema, pedido);

  await exigir(ator, ACOES_CRM.PESSOA_LER);

  const leadId =
    pessoaId ??
    (await buscarPessoaDaOportunidade(tenantId, /** @type {string} */ (oportunidadeId)));

  if (!leadId) {
    throw erroNaoEncontrado('Oportunidade não encontrada');
  }

  await garantirPessoaVisivel(tenantId, leadId, papel);

  const configuracao = await configuracaoDaPontuacao(tenantId);

  if (!configuracao.ativo) {
    return null;
  }

  const linha = await lerPontuacaoDoLead(tenantId, leadId);

  return linha ? paraAPi(linha, configuracao.faixas) : null;
}

/**
 * C3 v3: nota e faixa de várias pessoas (coluna da lista), até `CONSULTA_EM_LOTE`. Só as que o
 * papel enxerga e que têm nota; sem explicação (a lista não precisa).
 *
 * @param {Ator} ator
 * @param {string[]} pessoaIds
 * @returns {Promise<Record<string, { score: number, faixa: NotaDaPessoa['faixa'] }>>}
 */
export async function lerScoresDosLeads(ator, pessoaIds) {
  const { tenantId, papel } = await validarAtor(ator);
  const ids = validar(idsDasPessoasSchema, pessoaIds);

  await exigir(ator, ACOES_CRM.PESSOA_LER);

  if (ids.length === 0) {
    return {};
  }

  const configuracao = await configuracaoDaPontuacao(tenantId);

  if (!configuracao.ativo) {
    return {};
  }

  return notasDasPessoas(tenantId, ids, papel, configuracao.faixas);
}

/**
 * @param {string} tenantId
 * @param {string[]} ids
 * @param {string | undefined} papel
 * @param {Faixa[]} faixas
 * @returns {Promise<Record<string, { score: number, faixa: NotaDaPessoa['faixa'] }>>}
 */
export async function notasDasPessoas(tenantId, ids, papel, faixas) {
  const [linhas, visiveis] = await Promise.all([
    lerPontuacoesDosLeads(tenantId, ids),
    pessoasVisiveis(tenantId, ids, papel),
  ]);

  return Object.fromEntries(
    linhas
      .filter((linha) => visiveis.has(linha.leadId))
      .map((linha) => [
        linha.leadId,
        { score: linha.score, faixa: faixaDaNota(linha.score, faixas) },
      ]),
  );
}

/** @param {Ator} ator */
function garantirAtorBot(ator) {
  if (ator.papel === ROLES.BOT && ator.origem === ORIGENS_ATOR.BOT) {
    return;
  }

  throw new AppError({
    statusCode: HTTP_STATUS.FORBIDDEN,
    code: ERROR_CODES.FORBIDDEN,
    message: MENSAGENS.SOMENTE_BOT,
  });
}

/**
 * C3 v3: o atendimento grava a nota calculada. Só o ator BOT (é o sistema calculando, não uma
 * edição de cadastro: não passa por `pessoa.editar`). A guarda das escritas do BOT vale: pessoa na
 * lixeira ou oculta é 404; anonimizada e arquivada, 409 (`details.motivo`). Idempotente.
 *
 * @param {Ator} ator  papel BOT, origem `bot`
 * @param {string} pessoaId
 * @param {{ score: number, sinais: Record<string, unknown>, explicacao: object[] }} entrada
 * @returns {Promise<{ gravada: boolean }>}
 */
export async function gravarScoreDoLead(ator, pessoaId, entrada) {
  const valido = await validarAtor(ator);

  garantirAtorBot(valido);

  const id = validar(idDaPessoaSchema, pessoaId);
  const dados = validar(gravarScoreSchema, entrada);

  await garantirPessoaGravavelPeloBot(valido, id);

  const gravada = await gravarPontuacaoDoLead(valido.tenantId, id, dados, LIMITES.HISTORICO);

  return { gravada };
}

/**
 * C3 v3: uma página do retrato de sinais de quem já tem nota (para recalcular com pesos novos ou
 * com o tempo, sem reler a conversa). Só o ator BOT; chave da página = id da pessoa.
 *
 * @param {Ator} ator
 * @param {{ depoisDe?: string | null, limite?: number }} [pagina]
 * @returns {Promise<{ itens: { pessoaId: string, score: number, sinais: Record<string, unknown> }[], proximo: string | null }>}
 */
export async function listarSinaisParaRecalculo(ator, pagina = {}) {
  const valido = await validarAtor(ator);

  garantirAtorBot(valido);

  const { depoisDe = null, limite = LIMITES.PAGINA_DO_RECALCULO } = validar(
    paginaDoRecalculoSchema,
    pagina,
  );
  const linhas = await listarSinaisNoBanco(valido.tenantId, { depoisDe, limite });

  return {
    itens: linhas.map((linha) => ({
      pessoaId: linha.leadId,
      score: linha.score,
      sinais: linha.sinais,
    })),
    proximo: linhas.length === limite ? linhas[linhas.length - 1].leadId : null,
  };
}
