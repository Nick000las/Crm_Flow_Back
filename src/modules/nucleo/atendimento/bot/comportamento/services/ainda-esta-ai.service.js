/**
 * @file "Ainda está aí?" (S2-G09, RESP-15): o job do worker manda UMA mensagem de reengajamento,
 * dentro da janela de 24 h, ao cliente que parou no meio de uma rotina. Idempotente e conservador.
 * @layer service
 */
import { obterApiPublica } from '#core/registry/modules.js';
import { featureAtiva } from '#core/tenant/feature-flags.js';
import { listarTenantsAtivosDoModulo } from '#core/tenant/module-access.js';
import {
  documentosDaBase,
  mascararResposta,
} from '#modules/nucleo/atendimento/bot/protecao/prompt.js';
import { botEstaLigado } from '#modules/nucleo/atendimento/configuracao/services/bot.service.js';
import { obterContextoDoNegocio } from '#modules/nucleo/atendimento/conhecimento/contexto.publico.js';
import {
  ATENDIMENTO_FEATURES,
  DEPENDENCIAS_DO_CRM,
  MODULO_ATENDIMENTO,
  TIPOS_DE_ENVIO,
} from '#modules/nucleo/atendimento/constants.js';
import { enviarMensagem } from '#modules/nucleo/atendimento/envio/services/envio.service.js';
import { modoObservacaoLigado } from '#modules/nucleo/atendimento/ferramentas/services/configuracao.service.js';

import {
  listarConversasParadasNaRotina,
  reservarAindaEstaAi,
  soltarAindaEstaAi,
} from '../adapters/comportamento.repository.js';
import { textoDoAindaEstaAi } from '../configuracao.js';
import { AINDA_ESTA_AI } from '../constants.js';
import { lerComportamentoDoBot } from './comportamento.service.js';

/**
 * Regras:
 *
 * - Só com a flag `atendimento.ia`, o "ainda está aí?" ligado pelo dono (desligado por padrão),
 *   fora do modo observação e com o bot ligado (geral e canal).
 * - Só conversa em `autopilot` com o bot sozinho (sem humano, transbordo, pausa ou responsável),
 *   contato não bloqueado, janela de 24 h aberta, rotina em andamento e a última mensagem sendo
 *   do bot há os minutos configurados.
 * - Uma vez por conversa no período (marca no banco ANTES do envio, sob a trava da conversa): duas
 *   execuções do job nunca mandam duas, e a mensagem não se repete se o cliente não responder.
 * - O cliente que voltou (a última mensagem não é mais a da listagem) não recebe nada.
 * - Pessoa em opt-out ou anonimizada não recebe; CRM fora, também não (lado seguro).
 * - Envio recusado solta a marca. A mensagem sai como do bot (`tipo_envio = 'ia'`): o anti-loop a
 *   conta e o encerramento por inatividade passa a contar o silêncio a partir dela.
 */

const PREFIXO_DO_LOG = '[atendimento]';

/**
 * Pode mandar o reengajamento a esta pessoa? Sem pessoa ligada, sim (a conversa é com quem
 * escreveu primeiro, C7). Opt-out, anonimizada ou CRM fora: não.
 *
 * @param {string} tenantId
 * @param {string | null} pessoaId
 */
async function podeReengajar(tenantId, pessoaId) {
  if (!pessoaId) {
    return true;
  }

  try {
    const { permitido, motivo } = await obterApiPublica(
      DEPENDENCIAS_DO_CRM.MODULO,
    ).podeReceberMarketing(tenantId, pessoaId);

    return permitido || !['opt_out', 'anonimizada'].includes(motivo);
  } catch {
    return false;
  }
}

/**
 * @param {string} tenantId
 * @param {Awaited<ReturnType<typeof listarConversasParadasNaRotina>>[number]} conversa
 * @param {string} texto
 * @returns {Promise<boolean>} se mandou
 */
async function reengajar(tenantId, conversa, texto) {
  const { conversaId, canalId, pessoaId, ultimaMensagemId: chave, rodadaId } = conversa;

  if (!(await botEstaLigado(tenantId, canalId)) || !(await podeReengajar(tenantId, pessoaId))) {
    return false;
  }

  if (!(await reservarAindaEstaAi(tenantId, { conversaId, chave, rodadaId }))) {
    return false;
  }

  try {
    await enviarMensagem({
      tenantId,
      conversaId,
      mensagem: { tipo: 'texto', texto },
      tipoEnvio: TIPOS_DE_ENVIO.IA,
      usuarioId: null,
    });
  } catch (erro) {
    await soltarAindaEstaAi(tenantId, { conversaId, chave, rodadaId });

    throw erro;
  }

  return true;
}

/**
 * @param {string} tenantId
 * @param {Date} agora
 */
export async function reengajarDoTenant(tenantId, agora) {
  const total = { enviadas: 0, falhas: 0 };

  if (!(await featureAtiva(tenantId, ATENDIMENTO_FEATURES.IA))) {
    return total;
  }

  const comportamento = await lerComportamentoDoBot(tenantId);

  // Modo observação (ou sem saber dele): nada sai.
  const observando = await modoObservacaoLigado(tenantId).catch(() => true);

  if (!comportamento.aindaEstaAi.ligado || observando) {
    return total;
  }

  const conversas = await listarConversasParadasNaRotina(tenantId, {
    minutos: comportamento.aindaEstaAi.minutos,
    agora,
    limite: AINDA_ESTA_AI.LOTE,
  });

  if (conversas.length === 0) {
    return total;
  }

  const permitidos = documentosDaBase(await obterContextoDoNegocio(tenantId));
  const texto = /** @type {string} */ (
    mascararResposta(textoDoAindaEstaAi(comportamento), permitidos)
  );

  for (const conversa of conversas) {
    try {
      if (await reengajar(tenantId, conversa, texto)) {
        total.enviadas += 1;
      }
    } catch {
      total.falhas += 1;

      console.warn(
        `${PREFIXO_DO_LOG} ainda está aí: conversa ${conversa.conversaId} (tenant ${tenantId}) falhou`,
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
export async function reengajarConversasParadas({ agora = new Date() } = {}) {
  const total = { enviadas: 0, falhas: 0 };

  for (const { tenantId } of await listarTenantsAtivosDoModulo(MODULO_ATENDIMENTO)) {
    try {
      const doTenant = await reengajarDoTenant(tenantId, agora);

      total.enviadas += doTenant.enviadas;
      total.falhas += doTenant.falhas;
    } catch {
      total.falhas += 1;
      console.warn(`${PREFIXO_DO_LOG} ainda está aí: tenant ${tenantId} falhou`);
    }
  }

  return total;
}
