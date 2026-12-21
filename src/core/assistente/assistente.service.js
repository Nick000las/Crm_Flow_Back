/**
 * @file Assistente de configuração (M8.2): o cliente descreve em português, dentro da tela que já
 * existe, e recebe a proposta no formato que o formulário dela salva. O assistente **não grava**
 * configuração: quem salva é a rota da tela, depois da confirmação e com as validações dela.
 *
 * Os alvos vêm dos módulos (`Module.alvosDoAssistente`) e a IA, do módulo que a oferece na API
 * pública: o core não nomeia nenhum. A conversa não é guardada (vai inteira a cada turno); só o
 * pedido que ninguém configura ainda vira demanda.
 */
import { z } from 'zod';

import { AppError, erroDeValidacao } from '#core/errors/app-error.js';
import { modulosRegistrados } from '#core/registry/modules.js';
import { exigirModuloDoTenant, listarModulosAtivos } from '#core/tenant/module-access.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  LIMITES_DO_ASSISTENTE,
  MENSAGENS_DO_ASSISTENTE,
  MODULO_DO_USO,
  MOTIVO_SEM_PROVEDOR,
  SITUACAO,
} from './constants.js';
import { campoNaoDito, interpretarResposta, montarPedido, textoDoCliente } from './conversa.js';
import { gravarDemanda } from './demandas.repository.js';

/**
 * @typedef {import('./conversa.js').MensagemDaConversa} MensagemDaConversa
 * @typedef {import('#core/types/module.js').AlvoDoAssistente} AlvoDoAssistente
 */

const alvosRegistrados = () =>
  modulosRegistrados().flatMap((modulo) =>
    (modulo.alvosDoAssistente ?? []).map((alvo) => ({ ...alvo, modulo: modulo.key })),
  );

/** A API pública do módulo que oferece IA. */
const provedorDeIa = () =>
  modulosRegistrados().find((modulo) => typeof modulo.apiPublica?.gerarRespostaIA === 'function')
    ?.apiPublica;

/** @param {string} motivo */
const indisponivel = (motivo) =>
  new AppError({
    statusCode: HTTP_STATUS.CONFLICT,
    code: ERROR_CODES.ASSISTENTE_INDISPONIVEL,
    message: MENSAGENS_DO_ASSISTENTE.INDISPONIVEL,
    details: { motivo },
  });

/**
 * O que o assistente configura para o tenant e se dá para usá-lo agora (a tela esconde o campo).
 *
 * @param {string} tenantId
 */
export async function listarAlvos(tenantId) {
  const [ativos, permissao] = await Promise.all([
    listarModulosAtivos(tenantId),
    provedorDeIa()?.podeUsarIA(tenantId) ?? { permitido: false, motivo: MOTIVO_SEM_PROVEDOR },
  ]);

  return {
    disponivel: permissao.permitido,
    motivo: permissao.motivo ?? null,
    alvos: alvosRegistrados()
      .filter(({ modulo }) => ativos.includes(modulo))
      .map(({ alvo, titulo, modulo }) => ({ alvo, titulo, modulo })),
  };
}

/**
 * Uma chamada ao modelo, medida e limitada pelo teto do tenant.
 *
 * @param {string} tenantId
 * @param {{ role: string, content: string }[]} mensagens
 */
async function chamarModelo(tenantId, mensagens) {
  const provedor = provedorDeIa();

  if (!provedor) {
    throw indisponivel(MOTIVO_SEM_PROVEDOR);
  }

  let resposta;

  try {
    resposta = await provedor.gerarRespostaIA({
      tenantId,
      mensagens,
      modulo: MODULO_DO_USO,
      maxTokens: LIMITES_DO_ASSISTENTE.TOKENS_DA_RESPOSTA,
    });
  } catch (erro) {
    // `transitorio` só existe no erro do provedor de IA; o resto é defeito nosso e sobe.
    if (typeof (/** @type {any} */ (erro)?.transitorio) !== 'boolean') {
      throw erro;
    }

    throw new AppError({
      statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
      code: ERROR_CODES.EXTERNAL_SERVICE_UNAVAILABLE,
      message: MENSAGENS_DO_ASSISTENTE.FORA_DO_AR,
      cause: erro,
    });
  }

  if (resposta.semIA) {
    throw indisponivel(resposta.motivo);
  }

  return resposta.texto;
}

/**
 * @param {string} tenantId
 * @param {{ role: string, content: string }[]} pedido
 */
async function perguntarAoModelo(tenantId, pedido) {
  let mensagens = pedido;

  for (let tentativa = 1; tentativa <= LIMITES_DO_ASSISTENTE.TENTATIVAS; tentativa += 1) {
    const texto = await chamarModelo(tenantId, mensagens);
    const lida = interpretarResposta(texto);

    if (lida) {
      return lida;
    }

    mensagens = [
      ...pedido,
      { role: 'assistant', content: texto },
      { role: 'user', content: MENSAGENS_DO_ASSISTENTE.FORMATO },
    ];
  }

  return null;
}

/**
 * Recusa de validação do módulo (ou do schema dele) vira resposta ao cliente; o resto sobe.
 *
 * @param {unknown} erro
 */
function impedida(erro) {
  if (erro instanceof z.ZodError) {
    const [problema] = erro.issues;

    return {
      situacao: SITUACAO.IMPEDIDA,
      texto: problema.message,
      campo: problema.path.join('.') || null,
    };
  }

  if (erro instanceof AppError && erro.statusCode < HTTP_STATUS.INTERNAL_SERVER_ERROR) {
    return {
      situacao: SITUACAO.IMPEDIDA,
      texto: erro.message,
      campo: Object.keys(erro.fields ?? {})[0] ?? null,
    };
  }

  throw erro;
}

/**
 * Um turno da conversa.
 *
 * @param {{ tenantId: string, userId: string }} ator
 * @param {{ alvo: string, mensagens: MensagemDaConversa[] }} entrada
 */
export async function propor(ator, { alvo: nome, mensagens }) {
  const { tenantId, userId } = ator;
  const alvo = alvosRegistrados().find((candidato) => candidato.alvo === nome);

  if (!alvo) {
    throw erroDeValidacao('alvo', MENSAGENS_DO_ASSISTENTE.ALVO_DESCONHECIDO);
  }

  await exigirModuloDoTenant(tenantId, alvo.modulo);

  const contexto = await alvo.contexto(tenantId);
  const resposta = await perguntarAoModelo(
    tenantId,
    montarPedido(alvo.instrucoes(contexto), mensagens),
  );

  if (!resposta) {
    return { situacao: SITUACAO.PERGUNTA, texto: MENSAGENS_DO_ASSISTENTE.NAO_ENTENDI };
  }

  if (resposta.situacao === SITUACAO.NAO_SUPORTADA) {
    await gravarDemanda({ tenantId, userId, alvo: nome, pedido: textoDoCliente(mensagens) });

    return resposta;
  }

  if (resposta.situacao === SITUACAO.PERGUNTA) {
    return resposta;
  }

  const { citacoes, ...proposta } = resposta;
  const falta = campoNaoDito(alvo.decisivos(proposta, contexto), citacoes, mensagens);

  if (falta) {
    return { situacao: SITUACAO.PERGUNTA, texto: falta.pergunta.slice(0, LIMITES_DO_ASSISTENTE.TEXTO), campo: falta.campo };
  }

  const textoOriginal = textoDoCliente(mensagens);

  try {
    const conferida = await alvo.conferir(tenantId, proposta, contexto, textoOriginal);

    return { situacao: SITUACAO.PROPOSTA, acao: proposta.acao, ...conferida, textoOriginal };
  } catch (erro) {
    return impedida(erro);
  }
}
