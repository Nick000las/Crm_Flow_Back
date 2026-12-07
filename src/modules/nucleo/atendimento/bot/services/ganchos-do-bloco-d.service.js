/**
 * @file Pontos de chamada do orquestrador (S1-C01) para o Bloco D: transbordo (S1-D04) e
 * rascunho do modo sombra (S1-D01). Quem chama não muda; o corpo delega às pastas do Bloco D.
 * @layer service
 */
import { DIRECOES_DA_MENSAGEM } from '#modules/nucleo/atendimento/constants.js';
import {
  detectarTransbordo,
  registrarTransbordo,
} from '#modules/nucleo/atendimento/transbordo/services/transbordo.service.js';

import { DECISOES_DO_BOT } from '../constants.js';
import { guardarRascunhoDaRodada, obsoletarRascunhosSuperados } from './rascunhos.service.js';

/**
 * A rodada decidiu transbordar (gatilho antes da IA, decisão do modelo, resposta inválida ou IA
 * indisponível). A decisão já está gravada em `rodadas_bot`; aqui a conversa passa a aguardar
 * humano com o motivo, o histórico ganha o evento e o inbox recebe o aviso `transbordo`. O resumo
 * (S1-D05) e a mensagem ao cliente (S1-D06) entram depois. Nunca lança.
 *
 * @param {{ tenantId: string, conversaId: string, rodadaId: string, motivo: string,
 *   termo?: string | null }} pedido
 * @returns {Promise<void>}
 */
export async function pedirTransbordo({ tenantId, conversaId, rodadaId, motivo, termo = null }) {
  await registrarTransbordo({ tenantId, conversaId, rodadaId, motivo, termo });
}

/**
 * Modo `shadow`: a resposta do bot ficou gravada na rodada e não saiu; vira rascunho pendente
 * (aprovar, editar, assumir) e o inbox recebe o aviso `rascunho` com o id. Nunca lança.
 *
 * @param {{ tenantId: string, conversaId: string, rodadaId: string }} pedido
 * @returns {Promise<void>}
 */
export async function guardarRascunho({ tenantId, conversaId, rodadaId }) {
  await guardarRascunhoDaRodada({ tenantId, conversaId, rodadaId });
}

/**
 * Mensagem recebida: o rascunho pendente que ela superou fica obsoleto. Nunca lança.
 *
 * @param {string} tenantId
 * @param {{ mensagem: { direcao: string }, conversa: { id: string } }} situacao
 * @returns {Promise<void>}
 */
export async function obsoletarRascunhos(tenantId, situacao) {
  if (situacao.mensagem.direcao !== DIRECOES_DA_MENSAGEM.ENTRADA) {
    return;
  }

  await obsoletarRascunhosSuperados(tenantId, situacao.conversa.id);
}

/**
 * Gatilhos de transbordo que não precisam da IA (S1-D04): palavra de risco, pedido de humano e
 * assunto do dono. Com gatilho, a decisão da rodada já é `transbordar` com o motivo; sem, `null`
 * (a rodada consulta a IA). Erro de leitura relança, como a IA (a rodada repete).
 *
 * @param {string} tenantId
 * @param {string | null} texto
 */
export async function transbordoAntesDaIA(tenantId, texto) {
  const gatilho = await detectarTransbordo(tenantId, texto);

  if (!gatilho) {
    return null;
  }

  return {
    decisao: DECISOES_DO_BOT.TRANSBORDAR,
    motivo: gatilho.motivo,
    termo: gatilho.termo,
    resposta: null,
    contextoVersao: null,
    modelo: null,
    custoCentavos: null,
  };
}
