/**
 * @file Envio de template pelo inbox (S1-F04, INB-12): templates aprovados do canal da conversa,
 * prévia das variáveis e o envio, sempre pelo preparo do C10 e pelo serviço de envio do C9.
 */
import { createHash } from 'node:crypto';

import { incrementarContador, zerarContador } from '#core/cache/contador-janela.js';
import { AppError, erroNaoEncontrado } from '#core/errors/app-error.js';
import { TIPOS_DE_ENVIO } from '#modules/nucleo/atendimento/constants.js';
import { podeVerConversa } from '#modules/nucleo/atendimento/inbox/visibilidade.js';
import {
  CATEGORIAS_ACEITAS,
  MOTIVOS_DO_PREPARO,
  TIPOS_DE_BOTAO,
} from '#modules/nucleo/atendimento/templates/constants.js';
import {
  listarTemplatesAprovados,
  prepararEnvioDeTemplate,
} from '#modules/nucleo/atendimento/templates/templates.publico.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { buscarConversaParaEnvio } from '../adapters/envio.repository.js';
import {
  ENVIO_REPETIDO,
  ESTADOS_DO_ENVIO,
  MENSAGENS_DO_ENVIO,
  VALOR_DE_PREVIA,
} from '../constants.js';
import { enviarMensagem } from './envio.service.js';

/**
 * @typedef {{ tenantId: string, usuarioId: string, papel: string }} Ator  a pessoa logada
 */

/**
 * Templates que dá para enviar nesta conversa: aprovados, do canal dela e de categoria aceita.
 * Conversa invisível, de outro tenant ou inexistente: 404.
 *
 * @param {Ator} ator
 * @param {string} conversaId
 */
export async function listarTemplatesDaConversa(ator, conversaId) {
  const conversa = await buscarConversaParaEnvio(ator.tenantId, conversaId);

  if (!conversa || !podeVerConversa(ator, conversa)) {
    throw erroNaoEncontrado(MENSAGENS_DO_ENVIO.CONVERSA_NAO_ENCONTRADA);
  }

  const templates = await listarTemplatesAprovados(ator.tenantId, { canalId: conversa.canalId });

  return templates.filter((template) => CATEGORIAS_ACEITAS.includes(template.categoria));
}

/**
 * O que o CRM preenche e o que a pessoa tem de digitar, antes de enviar. Não envia nem grava.
 * As recusas do envio (marketing, template não aprovado...) já aparecem aqui.
 *
 * @param {Ator} ator
 * @param {{ conversaId: string, templateId: string }} pedido
 * @returns {Promise<{ categoria: string, valores: Record<string, string>, pendentes: number[] }>}
 *   `valores`: posição → texto vindo do CRM; `pendentes`: posições sem valor.
 */
export async function previaDoTemplate(ator, { conversaId, templateId }) {
  const templates = await listarTemplatesDaConversa(ator, conversaId);
  const template = templates.find(({ id }) => id === templateId);
  // O link dinâmico não entra no texto: um valor qualquer só deixa o preparo terminar.
  const valoresDosBotoes = Object.fromEntries(
    (template?.botoes ?? [])
      .filter((botao) => botao.tipo === TIPOS_DE_BOTAO.URL)
      .map((botao) => [botao.indice, VALOR_DE_PREVIA]),
  );
  const pedido = { templateId, conversaId, valoresDosBotoes };
  let pendentes = [];
  let preparado;

  try {
    preparado = await prepararEnvioDeTemplate(ator, pedido);
  } catch (erro) {
    if (!(erro instanceof AppError) || erro.details?.motivo !== MOTIVOS_DO_PREPARO.SEM_VALOR) {
      throw erro;
    }

    pendentes = /** @type {number[]} */ (erro.details.posicoes);

    preparado = await prepararEnvioDeTemplate(ator, {
      ...pedido,
      valoresManuais: Object.fromEntries(pendentes.map((posicao) => [posicao, VALOR_DE_PREVIA])),
    });
  }

  const posicoes = [...new Set((template?.variaveis ?? []).map(({ posicao }) => posicao))].toSorted(
    (a, b) => a - b,
  );
  const corpo = preparado.mensagem.componentes.corpo ?? [];

  return {
    categoria: preparado.categoria,
    valores: Object.fromEntries(
      posicoes
        .map((posicao, indice) => [posicao, corpo[indice]])
        .filter(([posicao, texto]) => texto !== undefined && !pendentes.includes(posicao)),
    ),
    pendentes,
  };
}

/** @param {string} tenantId @param {string} conversaId @param {unknown} conteudo */
function chaveDoEnvio(tenantId, conversaId, conteudo) {
  // Só o hash: a chave nunca leva dado de cliente.
  const resumo = createHash('sha256').update(JSON.stringify(conteudo)).digest('hex');

  return `${ENVIO_REPETIDO.CHAVE}${tenantId}:${conversaId}:${resumo}`;
}

/**
 * Prepara (aprovação, visibilidade, canal, variáveis, T4), trava a repetição e envia. A mensagem
 * sai como `manual` (quem respondeu foi uma pessoa: o bot e o rascunho enxergam assim) e com o
 * texto renderizado no conteúdo, para aparecer na conversa. Recusa antes de gravar ou fila fora
 * liberam a trava; erro inesperado a mantém, porque não se sabe se a mensagem saiu.
 *
 * @param {Ator} ator
 * @param {{ conversaId: string, templateId: string,
 *   valoresManuais?: Record<string, string>, valoresDosBotoes?: Record<string, string> }} pedido
 */
export async function enviarTemplatePeloInbox(ator, pedido) {
  const { tenantId, usuarioId, papel } = ator;
  const { conversaId, templateId } = pedido;
  const { mensagem, textoRenderizado } = await prepararEnvioDeTemplate(ator, pedido);
  const chave = chaveDoEnvio(tenantId, conversaId, [
    templateId,
    textoRenderizado,
    mensagem.componentes.botoes ?? [],
  ]);
  const { total } = await incrementarContador(chave, ENVIO_REPETIDO.JANELA_MS);

  if (total > 1) {
    throw new AppError({
      statusCode: HTTP_STATUS.CONFLICT,
      code: ERROR_CODES.RESOURCE_CONFLICT,
      message: ENVIO_REPETIDO.MENSAGEM,
      details: { motivo: ENVIO_REPETIDO.MOTIVO },
    });
  }

  try {
    const resultado = await enviarMensagem({
      tenantId,
      conversaId,
      mensagem,
      textoRenderizado,
      tipoEnvio: TIPOS_DE_ENVIO.MANUAL,
      usuarioId,
      leitor: { usuarioId, papel },
    });

    if (resultado.envioEstado === ESTADOS_DO_ENVIO.FALHOU) {
      await zerarContador(chave);
    }

    return resultado;
  } catch (erro) {
    if (erro instanceof AppError) {
      await zerarContador(chave);
    }

    throw erro;
  }
}
