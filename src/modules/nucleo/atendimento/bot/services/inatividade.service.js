/**
 * @file Encerramento da conversa por inatividade (S1-C09, RESP-14): o job do worker manda o
 * texto do dono e resolve a conversa que espera o cliente há mais que as horas configuradas.
 * @layer service
 */
import { obterApiPublica } from '#core/registry/modules.js';
import { featureAtiva } from '#core/tenant/feature-flags.js';
import { listarTenantsAtivosDoModulo } from '#core/tenant/module-access.js';
import { lerTextosAutomaticos } from '#modules/nucleo/atendimento/configuracao/adapters/textos-automaticos.repository.js';
import { botEstaLigado } from '#modules/nucleo/atendimento/configuracao/services/bot.service.js';
import { obterContextoDoNegocio } from '#modules/nucleo/atendimento/conhecimento/contexto.publico.js';
import {
  ATENDIMENTO_FEATURES,
  DEPENDENCIAS_DO_CRM,
  MODULO_ATENDIMENTO,
  TIPOS_DE_ENVIO,
} from '#modules/nucleo/atendimento/constants.js';
import { enviarMensagem } from '#modules/nucleo/atendimento/envio/services/envio.service.js';
import { TIPOS_DE_AVISO } from '#modules/nucleo/atendimento/inbox/tempo-real.publico.js';
import { resumirConversa } from '#modules/nucleo/atendimento/resumo-da-conversa/services/resumo-da-conversa.service.js';
import { avisarSemFalhar } from '#modules/nucleo/atendimento/services/avisar-conversa.service.js';

import {
  encerrarConversaInativa,
  listarConversasInativas,
  reservarEncerramento,
  soltarEncerramento,
} from '../adapters/avisos-automaticos.repository.js';
import { documentosDaBase, mascararResposta } from '../protecao/prompt.js';
import { INATIVIDADE } from '../textos/constants.js';

/**
 * Regras:
 *
 * - Só com a flag `atendimento.ia`, o bot ligado (geral e canal) e texto e horas configurados.
 * - Só conversa em `autopilot` (no `shadow` nada sai sem aprovação), sem humano, transbordo ou
 *   pausa, com a janela de 24 h aberta e a última mensagem sendo do bot. Cliente sem resposta
 *   nunca é encerrado.
 * - Uma vez por silêncio (marca no banco, antes do envio). Envio recusado solta a marca e a
 *   conversa fica aberta. A marca só é gravada se a conversa ainda está como a listagem viu
 *   (mesma última mensagem, bot sozinho): o cliente que respondeu nesse meio não é encerrado.
 * - Quem saiu do marketing (ou foi anonimizado) é encerrado sem mensagem; CRM fora, também.
 * - O cliente que escrever depois abre uma conversa nova.
 * - Encerrada, a conversa é resumida na ficha da pessoa (S1-B10). O resumo nunca lança: falha
 *   ou IA barrada não desfaz o encerramento.
 */

const PREFIXO_DO_LOG = '[atendimento]';
const SEM_MENSAGEM = Object.freeze(['opt_out', 'anonimizada']);

/**
 * Pode mandar a mensagem de encerramento a esta pessoa? Sem pessoa ligada, sim (é resposta a
 * quem escreveu primeiro, C7).
 *
 * @param {string} tenantId
 * @param {string | null} pessoaId
 */
async function podeAvisar(tenantId, pessoaId) {
  if (!pessoaId) {
    return true;
  }

  try {
    const { permitido, motivo } = await obterApiPublica(
      DEPENDENCIAS_DO_CRM.MODULO,
    ).podeReceberMarketing(tenantId, pessoaId);

    return permitido || !SEM_MENSAGEM.includes(motivo);
  } catch {
    return false;
  }
}

/**
 * @param {string} tenantId
 * @param {Awaited<ReturnType<typeof listarConversasInativas>>[number]} conversa
 * @param {string} texto
 * @returns {Promise<boolean>} se encerrou
 */
async function encerrar(tenantId, conversa, texto) {
  const { conversaId, canalId, pessoaId, janela, ultimaMensagemId: chave } = conversa;

  if (!(await botEstaLigado(tenantId, canalId))) {
    return false;
  }

  // O CRM antes da reserva: a reserva confere de novo a conversa (o cliente pode ter escrito
  // depois da listagem) e o envio sai logo depois dela.
  const avisar = await podeAvisar(tenantId, pessoaId);

  if (!(await reservarEncerramento(tenantId, { conversaId, chave }))) {
    return false;
  }

  if (avisar) {
    try {
      await enviarMensagem({
        tenantId,
        conversaId,
        mensagem: { tipo: 'texto', texto },
        tipoEnvio: TIPOS_DE_ENVIO.AUTOMACAO,
        usuarioId: null,
      });
    } catch (erro) {
      await soltarEncerramento(tenantId, { conversaId, chave });

      throw erro;
    }
  }

  const encerrou = await encerrarConversaInativa(tenantId, { conversaId, janela });

  if (encerrou) {
    await avisarSemFalhar(tenantId, conversaId, TIPOS_DE_AVISO.CONVERSA);
    await resumirConversa(tenantId, conversaId);
  }

  return encerrou;
}

/**
 * @param {string} tenantId
 * @param {Date} agora
 */
async function encerrarDoTenant(tenantId, agora) {
  const total = { encerradas: 0, falhas: 0 };

  if (!(await featureAtiva(tenantId, ATENDIMENTO_FEATURES.IA))) {
    return total;
  }

  const textos = await lerTextosAutomaticos(tenantId);

  if (!textos?.inatividade || !textos.inatividadeHoras) {
    return total;
  }

  const conversas = await listarConversasInativas(tenantId, {
    horas: textos.inatividadeHoras,
    agora,
    limite: INATIVIDADE.LOTE,
  });

  if (conversas.length === 0) {
    return total;
  }

  const permitidos = documentosDaBase(await obterContextoDoNegocio(tenantId));
  const texto = /** @type {string} */ (mascararResposta(textos.inatividade, permitidos));

  for (const conversa of conversas) {
    try {
      if (await encerrar(tenantId, conversa, texto)) {
        total.encerradas += 1;
      }
    } catch {
      total.falhas += 1;

      console.warn(
        `${PREFIXO_DO_LOG} inatividade: conversa ${conversa.conversaId} (tenant ${tenantId}) falhou`,
      );
    }
  }

  return total;
}

/**
 * Uma rodada em todos os tenants com o módulo ativo. Um tenant que falha não para os outros.
 *
 * @param {{ agora?: Date }} [opcoes]
 */
export async function encerrarPorInatividade({ agora = new Date() } = {}) {
  const total = { encerradas: 0, falhas: 0 };

  for (const { tenantId } of await listarTenantsAtivosDoModulo(MODULO_ATENDIMENTO)) {
    try {
      const doTenant = await encerrarDoTenant(tenantId, agora);

      total.encerradas += doTenant.encerradas;
      total.falhas += doTenant.falhas;
    } catch {
      total.falhas += 1;
      console.warn(`${PREFIXO_DO_LOG} inatividade: tenant ${tenantId} falhou`);
    }
  }

  return total;
}
