/**
 * @file Simulador de conversa (S1-G06, TST-01): aplica o limite de taxa da empresa e roda o
 * orquestrador em modo teste. Não envia, não grava no CRM e não grava rodada.
 * @layer service
 */
import { incrementarContador } from '#core/cache/contador-janela.js';
import { AppError } from '#core/errors/app-error.js';
import { podeUsarIA } from '#modules/nucleo/atendimento/services/uso-ia.service.js';
import { HTTP_STATUS, TIME_UNITS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { buscarTrechosDaFonte } from '../auditoria/adapters/fonte-da-resposta.repository.js';
import { trechoIdsDaFonte } from '../auditoria/fonte-da-resposta.js';
import { MOTIVOS_DA_RODADA } from '../constants.js';
import { PREFIXO_DA_TAXA_DO_SIMULADOR, TAXAS_DO_SIMULADOR } from '../simulador/constants.js';
import { montarFonteDaSimulacao } from '../simulador/fonte-da-simulacao.js';
import { responderMensagem } from './orquestrador.service.js';

/**
 * Conta o pedido nas janelas da empresa; estourou, 429 `RATE_LIMITED` com `Retry-After`.
 *
 * @param {string} tenantId
 */
async function exigirTaxaLivre(tenantId) {
  for (const { nome, maximo, janelaMs } of TAXAS_DO_SIMULADOR) {
    const chave = `${PREFIXO_DA_TAXA_DO_SIMULADOR}${nome}:${tenantId}`;
    const { total, restanteMs } = await incrementarContador(chave, janelaMs);

    if (total > maximo) {
      const segundos = Math.max(1, Math.ceil(restanteMs / TIME_UNITS.MILLISECONDS_PER_SECOND));

      throw new AppError({
        statusCode: HTTP_STATUS.TOO_MANY_REQUESTS,
        code: ERROR_CODES.RATE_LIMITED,
        message: 'Muitos testes seguidos no simulador. Aguarde um pouco e tente de novo.',
        headers: { 'Retry-After': String(segundos) },
      });
    }
  }
}

/**
 * O resumo de fontes da rodada simulada. Só leitura: títulos e um trecho curto (200 caracteres,
 * mascarado) dos documentos usados; sem a base, o resumo sai sem o trecho.
 *
 * @param {string} tenantId
 * @param {Record<string, any>} fontes
 */
async function resumirFonte(tenantId, fontes) {
  const trechos = await buscarTrechosDaFonte(tenantId, trechoIdsDaFonte(fontes)).catch(() => []);

  return montarFonteDaSimulacao(fontes, trechos);
}

/**
 * Uma rodada de teste. `tentativaFinal`: não há fila para repetir, então falha da IA vira o
 * transbordo `ia_falhou`, como na última tentativa real. Os ids da rodada de teste não saem; o
 * resto que o orquestrador devolver, sai.
 *
 * @param {string} tenantId
 * @param {import('./orquestrador.service.js').SimulacaoDoBot} simulacao
 * @param {{ contarTaxa?: boolean, comFonte?: boolean }} [opcoes]  `contarTaxa: false` é só de quem
 *   tem limite próprio (os casos de teste do bot, S2-A16, que rodam em série e têm o seu);
 *   `comFonte` devolve `fonte` ("por que o bot respondeu isso", S2-AJ06), só a tela do simulador
 */
export async function simularConversa(
  tenantId,
  simulacao,
  { contarTaxa = true, comFonte = false } = {},
) {
  if (contarTaxa) {
    await exigirTaxaLivre(tenantId);
  }

  const rodada = await responderMensagem({ tenantId }, { tentativaFinal: true, teste: simulacao });
  const resultado = {
    motivo: null,
    decisao: null,
    entrega: null,
    resposta: null,
    envioSimulado: null,
    motivoSemIA: null,
    ...rodada,
  };

  delete resultado.rodadaId;
  delete resultado.respostaMensagemId;

  // A auditoria crua da rodada de teste (ids de trecho, pontuação) nunca sai: só o resumo.
  const { fontes } = resultado;

  delete resultado.fontes;

  if (comFonte && fontes) {
    resultado.fonte = await resumirFonte(tenantId, fontes);
  }

  // O orquestrador só diz `sem_ia`; o porquê (teto, flag) é o do C6.
  if (resultado.motivo === MOTIVOS_DA_RODADA.SEM_IA) {
    const permissao = await podeUsarIA(tenantId, { avisar: false });

    resultado.motivoSemIA = permissao.motivo ?? null;
  }

  return resultado;
}
