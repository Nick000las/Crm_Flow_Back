/**
 * @file A pontuação do lead pela conversa (S2-E06, VEN-02): recalcula a nota de uma pessoa a cada
 * evento da conversa, recalcula as notas já guardadas quando os pesos mudam ou o tempo passa
 * (sem reler a conversa) e mostra o efeito de uma mudança de pesos antes de salvar. A nota é
 * DETERMINÍSTICA (`calculo.js`), sem IA e sem custo; só informação para a equipe: NUNCA muda
 * etapa, atribuição nem silencia o bot, e nunca é enviada ao cliente. Quem guarda é o CRM (C3 v3).
 * Nada de texto do cliente é gravado ou logado.
 * @layer service
 */
import {
  lerConfiguracao,
  obterConfiguracao,
  salvarConfiguracao,
  segmentoDoTenant,
} from '#core/configuracao-tenant/configuracao-tenant.service.js';
import { AppError } from '#core/errors/app-error.js';
import { obterApiPublica } from '#core/registry/modules.js';
import { listarTenantsAtivosDoModulo } from '#core/tenant/module-access.js';
import { buscarUsuarioBot } from '#core/tenant/usuario-bot.js';
import { DEPENDENCIAS_DO_CRM, MODULO_ATENDIMENTO } from '#modules/nucleo/atendimento/constants.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { lerFatosDaPessoa, lerPessoaDaConversa } from '../adapters/sinais.repository.js';
import { calcularPontuacao, faixaDoScore, SINAIS_VAZIOS } from '../calculo.js';
import {
  CONFIGURACAO_DA_PONTUACAO,
  configuracaoDoValor,
  pontuacaoSchema,
} from '../configuracao.js';
import {
  ARREDONDAR_MEDIA,
  CATALOGO_DOS_SINAIS,
  CHAVE_DA_PONTUACAO,
  LIMITES_DA_PONTUACAO as LIMITES,
  MENSAGENS_DA_PONTUACAO as MENSAGENS,
  MOTIVOS_SEM_PONTUACAO as MOTIVOS,
  PREFIXO_DO_LOG,
  VERSAO_DOS_SINAIS,
} from '../constants.js';
import { preenchimentoDosCampos, sinaisDasMensagens } from '../sinais.js';

/**
 * @typedef {import('../configuracao.js').ConfiguracaoDaPontuacao} ConfiguracaoDaPontuacao
 * @typedef {import('../calculo.js').SinaisDoLead} SinaisDoLead
 * @typedef {{ tenantId: string, usuarioId: string, papel: string, origem: 'usuario' }} AtorDoDono
 * @typedef {{ resultado: 'gravada' | 'sem_mudanca' | 'ignorada', motivo?: string }} ResultadoDoCalculo
 */

/** @param {unknown} erro */
const codigoDoErro = (erro) => /** @type {any} */ (erro)?.code ?? /** @type {any} */ (erro)?.name;

/** A API pública do CRM (C3), se o módulo está registrado. */
function apiDoCrm() {
  try {
    return /** @type {any} */ (obterApiPublica(DEPENDENCIAS_DO_CRM.MODULO));
  } catch {
    return null;
  }
}

/** @param {string} tenantId */
async function atorDoBot(tenantId) {
  const usuarioId = await buscarUsuarioBot(tenantId);

  return usuarioId
    ? { tenantId, usuarioId, papel: /** @type {'BOT'} */ (ROLES.BOT), origem: 'bot' }
    : null;
}

/**
 * A configuração que vale: a gravada (migrada) ou o padrão do segmento.
 *
 * @param {string} tenantId
 * @returns {Promise<ConfiguracaoDaPontuacao>}
 */
export async function configuracaoDoTenant(tenantId) {
  return configuracaoDoValor(await lerConfiguracao(tenantId, CHAVE_DA_PONTUACAO));
}

/**
 * Recalcula a nota de uma pessoa lendo a conversa (mensagens, intenção, origem, o que o bot já
 * fez) e o cadastro (campos que o bot coleta, só os liberados ao BOT e não sensíveis). Grava no
 * CRM; nota, retrato e explicação iguais não tocam o banco. Erro de leitura sobe (o C1 repete).
 *
 * @param {string} tenantId
 * @param {string} pessoaId
 * @param {{ agora?: Date }} [opcoes]
 * @returns {Promise<ResultadoDoCalculo>}
 */
export async function recalcularDaPessoa(tenantId, pessoaId, { agora = new Date() } = {}) {
  const configuracao = await configuracaoDoTenant(tenantId);

  if (!configuracao.ativo) {
    return { resultado: 'ignorada', motivo: MOTIVOS.DESLIGADA };
  }

  const api = apiDoCrm();

  if (typeof api?.gravarScoreDoLead !== 'function') {
    return { resultado: 'ignorada', motivo: MOTIVOS.SEM_CRM };
  }

  const ator = await atorDoBot(tenantId);

  if (!ator) {
    return { resultado: 'ignorada', motivo: MOTIVOS.SEM_BOT };
  }

  const [contexto, coletaveis] = await Promise.all([
    api.lerContextoPessoa(ator, pessoaId),
    api.listarCamposColetaveis(ator),
  ]);

  if (contexto.situacao === 'anonimizada') {
    return { resultado: 'ignorada', motivo: MOTIVOS.PESSOA_ANONIMIZADA };
  }

  if (contexto.situacao === 'arquivada') {
    return { resultado: 'ignorada', motivo: MOTIVOS.PESSOA_ARQUIVADA };
  }

  const fatos = await lerFatosDaPessoa(tenantId, pessoaId, LIMITES.MENSAGENS_LIDAS);
  const dasMensagens = sinaisDasMensagens(fatos.mensagens);

  if (dasMensagens.mensagensDoCliente === 0) {
    return { resultado: 'ignorada', motivo: MOTIVOS.SEM_PESSOA };
  }

  /** @type {SinaisDoLead & { versao: number }} */
  const sinais = {
    versao: VERSAO_DOS_SINAIS,
    ...SINAIS_VAZIOS,
    ...dasMensagens,
    pediuOrcamento: dasMensagens.pediuOrcamento || fatos.orcamentoDoBot,
    pediuAgendamento: dasMensagens.pediuAgendamento || fatos.agendamentoDoBot,
    intencao: fatos.intencao,
    origem: fatos.origem,
    campos: preenchimentoDosCampos(coletaveis?.campos ?? [], contexto.campos ?? {}),
  };

  return gravarNota(api, ator, pessoaId, sinais, configuracao, agora);
}

/**
 * Calcula e grava no CRM.
 *
 * @param {any} api
 * @param {object} ator
 * @param {string} pessoaId
 * @param {SinaisDoLead & { versao?: number }} sinais
 * @param {ConfiguracaoDaPontuacao} configuracao
 * @param {Date} agora
 * @returns {Promise<ResultadoDoCalculo>}
 */
async function gravarNota(api, ator, pessoaId, sinais, configuracao, agora) {
  const { score, explicacao } = calcularPontuacao(sinais, configuracao, agora);
  const { gravada } = await api.gravarScoreDoLead(ator, pessoaId, { score, sinais, explicacao });

  return { resultado: gravada ? 'gravada' : 'sem_mudanca' };
}

/**
 * Handler do consumidor do C1 (eventos da conversa): recalcula a nota da pessoa da conversa.
 * Conversa sem pessoa: nada. Pessoa arquivada, na lixeira ou anonimizada (409 ou 404 do CRM), ou
 * assistente sem permissão de ler a pessoa (403): nada. Idempotente. Outro erro sobe para o C1 tentar de novo.
 *
 * @param {import('#core/types/module.js').EventoCRM} evento
 * @param {{ tenantId: string }} ctx
 * @returns {Promise<void>}
 */
export async function tratarEventoDaConversa(evento, { tenantId }) {
  const pessoaId = await lerPessoaDaConversa(tenantId, evento.entidade.id);

  if (!pessoaId) {
    return;
  }

  try {
    await recalcularDaPessoa(tenantId, pessoaId);
  } catch (erro) {
    if (ehRecusaDoCrm(erro)) {
      return;
    }

    throw erro;
  }
}

/**
 * O CRM recusou por a pessoa não aceitar escrita (409 arquivada ou anonimizada), não existir ou
 * estar oculta (404), ou por o dono não ter liberado a ação ao assistente (403, o padrão de empresa
 * nova): não é falha a repetir.
 *
 * @param {unknown} erro
 */
function ehRecusaDoCrm(erro) {
  const status = /** @type {any} */ (erro)?.statusCode;

  return [HTTP_STATUS.FORBIDDEN, HTTP_STATUS.NOT_FOUND, HTTP_STATUS.CONFLICT].includes(status);
}

/**
 * Passa por todas as notas já guardadas e recalcula com a configuração de hoje e o relógio de
 * agora, só pelo retrato de sinais (sem reler conversa). Serve para a mudança de pesos e para a
 * passagem do tempo ("sem resposta há N dias"). Nota que não muda não grava.
 *
 * @param {string} tenantId
 * @param {{ agora?: Date, configuracao?: ConfiguracaoDaPontuacao }} [opcoes]
 * @returns {Promise<{ lidas: number, gravadas: number, falhas: number }>}
 */
export async function recalcularNotasGuardadas(
  tenantId,
  { agora = new Date(), configuracao } = {},
) {
  const api = apiDoCrm();
  const ator = await atorDoBot(tenantId);
  const resumo = { lidas: 0, gravadas: 0, falhas: 0 };

  if (typeof api?.listarSinaisParaRecalculo !== 'function' || !ator) {
    return resumo;
  }

  const valendo = configuracao ?? (await configuracaoDoTenant(tenantId));

  if (!valendo.ativo) {
    return resumo;
  }

  let depoisDe = null;

  do {
    const pagina = await api.listarSinaisParaRecalculo(ator, {
      depoisDe,
      limite: LIMITES.LOTE_DO_RECALCULO,
    });

    for (const item of pagina.itens) {
      resumo.lidas += 1;

      try {
        const { resultado } = await gravarNota(
          api,
          ator,
          item.pessoaId,
          item.sinais,
          valendo,
          agora,
        );

        resumo.gravadas += resultado === 'gravada' ? 1 : 0;
      } catch (erro) {
        resumo.falhas += 1;

        if (!ehRecusaDoCrm(erro)) {
          console.warn(
            `${PREFIXO_DO_LOG} recálculo falhou (tenant ${tenantId}): ${codigoDoErro(erro)}`,
          );
        }
      }
    }

    depoisDe = pagina.proximo;
  } while (depoisDe);

  return resumo;
}

/**
 * A varredura da hora (worker): a passagem do tempo muda a nota de quem parou de responder. Um
 * tenant com erro não segura os outros.
 *
 * @param {{ agora?: Date }} [opcoes]
 * @returns {Promise<{ tenants: number, gravadas: number, falhas: number }>}
 */
export async function varrerPontuacaoPeloTempo({ agora = new Date() } = {}) {
  const resumo = { tenants: 0, gravadas: 0, falhas: 0 };

  for (const { tenantId } of await listarTenantsAtivosDoModulo(MODULO_ATENDIMENTO)) {
    try {
      const { gravadas, falhas } = await recalcularNotasGuardadas(tenantId, { agora });

      resumo.tenants += 1;
      resumo.gravadas += gravadas;
      resumo.falhas += falhas;
    } catch (erro) {
      resumo.falhas += 1;

      console.warn(
        `${PREFIXO_DO_LOG} varredura falhou (tenant ${tenantId}): ${codigoDoErro(erro)}`,
      );
    }
  }

  return resumo;
}

// ---------------------------------------------------------------------------
// A tela "O que mais conta"
// ---------------------------------------------------------------------------

/** @param {Record<string, string[]>} fields */
function erroDosCampos(fields) {
  return new AppError({
    statusCode: HTTP_STATUS.BAD_REQUEST,
    code: ERROR_CODES.VALIDATION_ERROR,
    message: MENSAGENS.REVISE,
    fields,
  });
}

/**
 * Confere o corpo contra o esquema; erro vira 400 com a mensagem por campo (caminho com ponto).
 *
 * @param {unknown} corpo
 * @returns {ConfiguracaoDaPontuacao}
 */
function validarCorpo(corpo) {
  const lido = pontuacaoSchema.safeParse(corpo);

  if (lido.success) {
    return /** @type {ConfiguracaoDaPontuacao} */ (lido.data);
  }

  /** @type {Record<string, string[]>} */
  const campos = {};

  for (const issue of lido.error.issues) {
    (campos[issue.path.join('.') || 'pontuacao'] ??= []).push(issue.message);
  }

  throw erroDosCampos(campos);
}

/**
 * A configuração para a tela: o que vale hoje, de onde veio, a versão, o catálogo dos sinais em
 * português e o padrão do segmento (para "Restaurar padrão").
 *
 * @param {string} tenantId
 */
export async function obterConfiguracaoDaPontuacao(tenantId) {
  const [atual, segmento] = await Promise.all([
    obterConfiguracao(tenantId, CHAVE_DA_PONTUACAO),
    segmentoDoTenant(tenantId),
  ]);
  const valendo = configuracaoDoValor(atual.valor);
  const padroes = /** @type {Record<string, ConfiguracaoDaPontuacao>} */ (
    CONFIGURACAO_DA_PONTUACAO.padroes
  );

  return {
    ativo: valendo.ativo,
    pesos: valendo.pesos,
    faixas: valendo.faixas,
    fonte: atual.fonte,
    versao: atual.versao,
    sinais: CATALOGO_DOS_SINAIS,
    padrao: padroes[segmento] ?? padroes.generico,
  };
}

/**
 * PUT: grava uma versão nova (S2-A18: autor, data, histórico) e recalcula em segundo plano as
 * notas que já existem com os pesos novos. Só o DONO (conferido pela rota e pela camada A18).
 *
 * @param {AtorDoDono} ator
 * @param {{ ativo?: boolean, pesos: unknown, faixas: unknown, versaoAtual?: number }} corpo
 */
export async function salvarConfiguracaoDaPontuacao(ator, { versaoAtual, ...valor }) {
  const validado = validarCorpo(valor);

  await salvarConfiguracao(
    ator.tenantId,
    CHAVE_DA_PONTUACAO,
    validado,
    ator,
    versaoAtual === undefined ? {} : { versaoAtual },
  );

  void recalcularNotasGuardadas(ator.tenantId).catch((erro) =>
    console.warn(`${PREFIXO_DO_LOG} recálculo após salvar falhou: ${codigoDoErro(erro)}`),
  );

  return obterConfiguracaoDaPontuacao(ator.tenantId);
}

/** @param {import('../configuracao.js').Faixa[]} faixas */
const contagemVazia = (faixas) => new Map(faixas.map((faixa) => [faixa.chave, 0]));

/**
 * A prévia (não grava): quantas pessoas ficam em cada faixa hoje e com a configuração proposta,
 * recalculando só pelo retrato de sinais. Lê até `PREVIA_MAXIMA` pessoas.
 *
 * @param {string} tenantId
 * @param {unknown} corpo  `{ ativo?, pesos, faixas }`
 * @param {{ agora?: Date }} [opcoes]
 */
export async function preverConfiguracaoDaPontuacao(tenantId, corpo, { agora = new Date() } = {}) {
  const proposta = validarCorpo(corpo);
  const atual = await configuracaoDoTenant(tenantId);
  const api = apiDoCrm();
  const ator = await atorDoBot(tenantId);
  const contagemAtual = contagemVazia(atual.faixas);
  const contagemNova = contagemVazia(proposta.faixas);
  const total = { pessoas: 0, mudaram: 0, somaAtual: 0, somaNova: 0 };

  if (typeof api?.listarSinaisParaRecalculo === 'function' && ator) {
    let depoisDe = null;

    do {
      const pagina = await api.listarSinaisParaRecalculo(ator, {
        depoisDe,
        limite: LIMITES.LOTE_DO_RECALCULO,
      });

      for (const item of pagina.itens) {
        const antes = calcularPontuacao(item.sinais, atual, agora).score;
        const depois = calcularPontuacao(item.sinais, proposta, agora).score;
        const faixaAntes = faixaDoScore(antes, atual.faixas);
        const faixaDepois = faixaDoScore(depois, proposta.faixas);

        total.pessoas += 1;
        total.somaAtual += antes;
        total.somaNova += depois;
        total.mudaram += antes === depois ? 0 : 1;

        contagemAtual.set(
          faixaAntes?.chave ?? '',
          (contagemAtual.get(faixaAntes?.chave ?? '') ?? 0) + 1,
        );

        contagemNova.set(
          faixaDepois?.chave ?? '',
          (contagemNova.get(faixaDepois?.chave ?? '') ?? 0) + 1,
        );
      }

      depoisDe = total.pessoas >= LIMITES.PREVIA_MAXIMA ? null : pagina.proximo;
    } while (depoisDe);
  }

  const media = (/** @type {number} */ soma) =>
    total.pessoas === 0
      ? null
      : Math.round((soma / total.pessoas) * ARREDONDAR_MEDIA) / ARREDONDAR_MEDIA;

  return {
    total: total.pessoas,
    mudaram: total.mudaram,
    media: { atual: media(total.somaAtual), previa: media(total.somaNova) },
    porFaixa: proposta.faixas.map((faixa) => ({
      chave: faixa.chave,
      rotulo: faixa.rotulo,
      cor: faixa.cor,
      atual: contagemAtual.get(faixa.chave) ?? 0,
      previa: contagemNova.get(faixa.chave) ?? 0,
    })),
  };
}
