/**
 * @file Consulta rápida à base de conhecimento pelo atendente (S3-D06, COP-04): pergunta livre,
 * resposta curta com a fonte citada. Nada é enviado nem gravado na conversa. Sem trecho vigente
 * que responda, não há resposta.
 *
 * Quem pede: DONO e OPERADOR que veem a conversa. A busca é a do bot (`buscarConhecimento`: só o
 * tenant e só documento e trecho dentro da validade). Custo e teto do mês pelo C6 (`uso_ia`), e um
 * limite próprio de pedidos. Log só com ids e códigos.
 * @layer service
 */
import { incrementarContador } from '#core/cache/contador-janela.js';
import { AppError, erroNaoEncontrado } from '#core/errors/app-error.js';
import { trechoParaExibir } from '#modules/nucleo/atendimento/bot/auditoria/fonte-da-resposta.js';
import { mascararResposta } from '#modules/nucleo/atendimento/bot/protecao/prompt.js';
import {
  blocoDoConhecimento,
  buscarConhecimento,
  comConhecimento,
} from '#modules/nucleo/atendimento/conhecimento/busca-hibrida/busca-hibrida.publico.js';
import { podeVerConversa } from '#modules/nucleo/atendimento/inbox/visibilidade.js';
import { gerarRespostaIA } from '#modules/nucleo/atendimento/services/ia.service.js';
import { HTTP_STATUS, TIME_UNITS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { lerConversaDoCopiloto } from '../adapters/copiloto.repository.js';
import {
  CONSULTA_A_BASE,
  MOTIVOS_DO_COPILOTO as MOTIVOS,
  TAXAS_DA_CONSULTA,
} from '../constants.js';
import { lerConsulta, pedidoDaConsulta, temDadoSensivel } from '../copiloto.js';

/**
 * @typedef {{ tenantId: string, userId: string, role: string }} Leitor
 */

/** @param {string} motivo */
const indisponivel = (motivo) => ({ disponivel: false, motivo });

/**
 * Conta o pedido nas janelas do atendente e da empresa; estourou, 429 com `Retry-After`.
 *
 * @param {Leitor} leitor
 */
async function exigirTaxaLivre({ tenantId, userId }) {
  for (const { nome, porUsuario, maximo, janelaMs } of TAXAS_DA_CONSULTA) {
    const chave = `${CONSULTA_A_BASE.PREFIXO_DA_TAXA}${nome}:${tenantId}${porUsuario ? `:${userId}` : ''}`;
    const { total, restanteMs } = await incrementarContador(chave, janelaMs);

    if (total > maximo) {
      const segundos = Math.max(1, Math.ceil(restanteMs / TIME_UNITS.MILLISECONDS_PER_SECOND));

      throw new AppError({
        statusCode: HTTP_STATUS.TOO_MANY_REQUESTS,
        code: ERROR_CODES.RATE_LIMITED,
        message: 'Muitas consultas à base. Aguarde um pouco e tente de novo.',
        headers: { 'Retry-After': String(segundos) },
      });
    }
  }
}

/** Os documentos citados, no formato da "Fonte da resposta" (S2-C04). */
function documentosCitados(citados) {
  const porDocumento = new Map();

  for (const trecho of citados) {
    const atual = porDocumento.get(trecho.documentoId) ?? {
      documentoId: trecho.documentoId,
      titulo: trecho.titulo,
      disponivel: true,
      paginas: [],
      trecho: { trechoId: trecho.trechoId, texto: trechoParaExibir(trecho.texto) },
    };

    if (trecho.pagina !== null && !atual.paginas.includes(trecho.pagina)) {
      atual.paginas.push(trecho.pagina);
      atual.paginas.sort((a, b) => a - b);
    }

    porDocumento.set(trecho.documentoId, atual);
  }

  return [...porDocumento.values()];
}

/**
 * @param {Leitor} leitor
 * @param {string} conversaId
 * @param {string} pergunta
 * @returns {Promise<{ disponivel: false, motivo: string } | { disponivel: true, resposta: string,
 *   fonte: { documentos: object[] }, modelo: string, custoCentavos: number | null }>}
 */
export async function consultarBase(leitor, conversaId, pergunta) {
  const { tenantId, userId, role } = leitor;
  const conversa = await lerConversaDoCopiloto(tenantId, conversaId);

  if (!conversa || !podeVerConversa({ usuarioId: userId, papel: role }, conversa)) {
    throw erroNaoEncontrado('Conversa não encontrada');
  }

  if (temDadoSensivel(pergunta)) {
    return indisponivel(MOTIVOS.DADOS_SENSIVEIS);
  }

  await exigirTaxaLivre(leitor);

  let resposta;
  let trechos;

  try {
    ({ trechos } = await buscarConhecimento(tenantId, pergunta));

    if (trechos.length === 0) {
      return indisponivel(MOTIVOS.BASE_NAO_COBRE);
    }

    resposta = await gerarRespostaIA({
      tenantId,
      conversaId,
      mensagens: comConhecimento(pedidoDaConsulta(pergunta), blocoDoConhecimento(trechos)),
      maxTokens: CONSULTA_A_BASE.MAX_TOKENS,
      modulo: CONSULTA_A_BASE.MODULO_DO_USO,
    });
  } catch (erro) {
    const { codigo, code, name } = /** @type {Record<string, string>} */ (erro ?? {});

    console.warn(
      `[atendimento] consulta à base falhou (tenant ${tenantId}, conversa ${conversaId}): ${codigo ?? code ?? name ?? 'erro'}`,
    );

    return indisponivel(MOTIVOS.FALHOU);
  }

  if (resposta.semIA) {
    return indisponivel(MOTIVOS.SEM_IA);
  }

  const lida = lerConsulta(resposta.texto, trechos);

  if (!lida) {
    return indisponivel(MOTIVOS.BASE_NAO_COBRE);
  }

  return {
    disponivel: true,
    resposta: String(mascararResposta(lida.resposta, new Set())),
    fonte: { documentos: documentosCitados(lida.citados) },
    modelo: resposta.modelo,
    custoCentavos: resposta.custoCentavos ?? null,
  };
}
