/**
 * @file Prazo de aprovação do rascunho (S1-D02, SOM-07): a configuração do dono e a varredura do
 * worker, que trata o rascunho que ninguém aprovou (segurar, enviar ou avisar o cliente).
 * @layer service
 */
import { AppError } from '#core/errors/app-error.js';
import { obterApiPublica } from '#core/registry/modules.js';
import { featureAtiva } from '#core/tenant/feature-flags.js';
import { listarTenantsAtivosDoModulo } from '#core/tenant/module-access.js';
import {
  concluirEnvioDoRascunho,
  marcarObsoleto,
} from '#modules/nucleo/atendimento/bot/adapters/rascunhos.repository.js';
import { ESTADOS_DO_RASCUNHO } from '#modules/nucleo/atendimento/bot/rascunhos.constants.js';
import { botPausadoNaConversa } from '#modules/nucleo/atendimento/bot/services/anti-loop.service.js';
import { botEstaLigado } from '#modules/nucleo/atendimento/configuracao/services/bot.service.js';
import {
  ATENDIMENTO_FEATURES,
  DEPENDENCIAS_DO_CRM,
  MODOS_DA_IA,
  MODULO_ATENDIMENTO,
  STATUS_DA_CONVERSA,
  TIPOS_DE_ENVIO,
} from '#modules/nucleo/atendimento/constants.js';
import { enviarMensagem } from '#modules/nucleo/atendimento/envio/services/envio.service.js';
import { TIPOS_DE_AVISO } from '#modules/nucleo/atendimento/inbox/tempo-real.publico.js';
import { avisarSemFalhar } from '#modules/nucleo/atendimento/services/avisar-conversa.service.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import {
  desfazerAvisoDoPrazo,
  devolverAoPrazo,
  gravarConfigDoPrazo,
  lerConfigDoPrazo,
  listarRascunhosVencidos,
  marcarVencido,
  segurarEnvioRecusado,
  tomarParaEnvioPeloPrazo,
} from '../adapters/prazo.repository.js';
import {
  ACOES_DO_PRAZO,
  AVISO_DO_PRAZO,
  CONFIG_PADRAO_DO_PRAZO,
  LIMITES_DO_PRAZO,
} from '../constants.js';

/**
 * Regras:
 *
 * - Sem prazo configurado nada acontece. O padrão é segurar.
 * - Nada sai ao cliente (texto do bot ou aviso) sem TODOS: flag `atendimento.ia`, bot ligado
 *   (geral e canal), bot não pausado por loop, conversa em `shadow`, não resolvida, sem
 *   transbordo pendente, janela de 24 h aberta e a pessoa do CRM sem opt-out. Sem pessoa ligada
 *   ou com o CRM fora, não sai. Faltou algo: o rascunho só fica `vencido`.
 * - Rascunho superado (cliente escreveu, equipe respondeu) vira `obsoleto` e nunca sai.
 * - Enviar usa a mesma troca condicional da aprovação: nunca duas vezes. Recusa antes de gravar
 *   segura (`vencido`); falha inesperada deixa `enviando` (nunca reenvia às cegas).
 * - Fila de envio fora (R-25): a mensagem gravada fica `falhou` (nada saiu) e o rascunho volta a
 *   `pendente` (`adiado`): a próxima varredura toma a posse de novo e grava outra mensagem. A
 *   posse condicional e o `falhou` da anterior garantem que o cliente recebe uma vez só.
 * - O texto é o gravado na rodada, já mascarado (S1-C11).
 * - Log só com ids e códigos.
 *
 * @typedef {import('../adapters/prazo.repository.js').RascunhoVencido} RascunhoVencido
 * @typedef {'obsoleto' | 'segurado' | 'enviado' | 'avisado' | 'adiado' | 'ignorado'} DesfechoDoPrazo
 */

const PREFIXO_DO_LOG = '[atendimento:prazo]';

/** Nome e código do erro, nunca a mensagem. @param {unknown} erro */
function codigoDoErro(erro) {
  const { name, code } = /** @type {{ name?: unknown, code?: unknown }} */ (erro ?? {});

  return [name, code].filter((parte) => typeof parte === 'string' && parte).join('/') || 'erro';
}

/**
 * A configuração para a tela.
 *
 * @param {string} tenantId
 */
export async function obterConfigDoPrazo(tenantId) {
  const config = await lerConfigDoPrazo(tenantId);

  return {
    prazoMinutos: config ? config.prazoMinutos : CONFIG_PADRAO_DO_PRAZO.prazoMinutos,
    acao: config ? config.acao : CONFIG_PADRAO_DO_PRAZO.acao,
    limites: {
      minutosMinimo: LIMITES_DO_PRAZO.MINUTOS_MINIMO,
      minutosMaximo: LIMITES_DO_PRAZO.MINUTOS_MAXIMO,
    },
    atualizadoEm: config?.atualizadoEm ? new Date(config.atualizadoEm).toISOString() : null,
  };
}

/**
 * @param {string} tenantId
 * @param {{ prazoMinutos: number | null, acao: string, usuarioId: string }} entrada
 */
export async function definirConfigDoPrazo(tenantId, entrada) {
  await gravarConfigDoPrazo(tenantId, entrada);

  return obterConfigDoPrazo(tenantId);
}

/**
 * A pessoa da conversa aceita mensagem automática? Na dúvida, não.
 *
 * @param {string} tenantId
 * @param {string | null} leadId
 */
async function semOptOut(tenantId, leadId) {
  if (!leadId) {
    return false;
  }

  try {
    const api = obterApiPublica(DEPENDENCIAS_DO_CRM.MODULO);
    const { permitido } = await api.podeReceberMarketing(tenantId, leadId);

    return permitido === true;
  } catch {
    return false;
  }
}

/**
 * Pode sair algo automático nesta conversa?
 *
 * @param {string} tenantId
 * @param {RascunhoVencido} rascunho
 * @param {Date} agora
 */
async function podeFalarComOCliente(tenantId, rascunho, agora) {
  const janela = rascunho.janelaExpiraEm ? new Date(rascunho.janelaExpiraEm) : null;

  if (
    rascunho.modoIa !== MODOS_DA_IA.SHADOW ||
    rascunho.status === STATUS_DA_CONVERSA.RESOLVIDA ||
    rascunho.aguardandoHumano ||
    !janela ||
    janela.getTime() <= agora.getTime()
  ) {
    return false;
  }

  return (
    (await botEstaLigado(tenantId, rascunho.canalId)) &&
    !(await botPausadoNaConversa(tenantId, rascunho.conversaId)) &&
    (await semOptOut(tenantId, rascunho.leadId))
  );
}

/**
 * @param {string} tenantId
 * @param {RascunhoVencido} rascunho
 */
const avisarInbox = (tenantId, rascunho) =>
  avisarSemFalhar(tenantId, rascunho.conversaId, TIPOS_DE_AVISO.RASCUNHO, {
    rascunhoId: rascunho.id,
  });

/**
 * Ação `enviar`: `null` se a posse não veio (outra pessoa decidiu, ou a condição mudou).
 *
 * @param {string} tenantId
 * @param {RascunhoVencido} rascunho
 * @returns {Promise<DesfechoDoPrazo | null>}
 */
async function enviarPeloPrazo(tenantId, rascunho) {
  const posse = await tomarParaEnvioPeloPrazo(tenantId, {
    rascunhoId: rascunho.id,
    acao: ACOES_DO_PRAZO.ENVIAR,
  });

  if (!posse) {
    return null;
  }

  let envio;

  try {
    envio = await enviarMensagem({
      tenantId,
      conversaId: rascunho.conversaId,
      mensagem: { tipo: 'texto', texto: posse.texto },
      tipoEnvio: TIPOS_DE_ENVIO.IA,
      usuarioId: null,
    });
  } catch (erro) {
    if (!(erro instanceof AppError) || erro.statusCode >= HTTP_STATUS.INTERNAL_SERVER_ERROR) {
      console.error(
        `${PREFIXO_DO_LOG} rascunho ${rascunho.id} preso em envio (tenant ${tenantId}): ${codigoDoErro(erro)}`,
      );

      return 'ignorado';
    }

    await segurarEnvioRecusado(tenantId, rascunho.id);
    await avisarInbox(tenantId, rascunho);

    return 'segurado';
  }

  if (envio.foraDaFila) {
    // R-25: a mensagem ficou `falhou` e nada saiu. Volta a `pendente`; a próxima varredura tenta.
    console.warn(
      `${PREFIXO_DO_LOG} rascunho ${rascunho.id} adiado: mensagem ${envio.mensagemId} fora da fila (tenant ${tenantId})`,
    );

    await devolverAoPrazo(tenantId, rascunho.id);
    await avisarInbox(tenantId, rascunho);

    return 'adiado';
  }

  await concluirEnvioDoRascunho(tenantId, {
    rascunhoId: rascunho.id,
    estado: ESTADOS_DO_RASCUNHO.APROVADO,
    mensagemId: envio.mensagemId,
  });

  await avisarInbox(tenantId, rascunho);

  return 'enviado';
}

/**
 * Marca `vencido` e, se pedido e reservado, manda o aviso fixo ao cliente.
 *
 * @param {string} tenantId
 * @param {RascunhoVencido} rascunho
 * @param {boolean} avisar
 * @returns {Promise<DesfechoDoPrazo>}
 */
async function segurar(tenantId, rascunho, avisar) {
  const marcado = await marcarVencido(tenantId, {
    rascunhoId: rascunho.id,
    avisar,
    periodoSegundos: LIMITES_DO_PRAZO.PERIODO_DO_AVISO_SEGUNDOS,
  });

  if (!marcado) {
    return 'ignorado';
  }

  await avisarInbox(tenantId, rascunho);

  if (!marcado.avisar) {
    return 'segurado';
  }

  try {
    const aviso = await enviarMensagem({
      tenantId,
      conversaId: rascunho.conversaId,
      mensagem: { tipo: 'texto', texto: AVISO_DO_PRAZO },
      tipoEnvio: TIPOS_DE_ENVIO.AUTOMACAO,
      usuarioId: null,
    });

    if (aviso?.foraDaFila) {
      // R-25: o aviso não saiu; solta a reserva (o rascunho segue `vencido`).
      await desfazerAvisoDoPrazo(tenantId, rascunho.id);

      return 'segurado';
    }

    return 'avisado';
  } catch (erro) {
    console.warn(
      `${PREFIXO_DO_LOG} aviso não enviado: rascunho ${rascunho.id} (tenant ${tenantId}): ${codigoDoErro(erro)}`,
    );

    await desfazerAvisoDoPrazo(tenantId, rascunho.id);

    return 'segurado';
  }
}

/**
 * @param {string} tenantId
 * @param {RascunhoVencido} rascunho
 * @param {{ acao: string, agora: Date }} contexto
 * @returns {Promise<DesfechoDoPrazo>}
 */
async function tratarRascunho(tenantId, rascunho, { acao, agora }) {
  if (rascunho.motivoSuperado) {
    const mudou = await marcarObsoleto(tenantId, {
      rascunhoId: rascunho.id,
      motivo: rascunho.motivoSuperado,
    });

    if (mudou) {
      await avisarInbox(tenantId, rascunho);
    }

    return 'obsoleto';
  }

  const fala =
    acao !== ACOES_DO_PRAZO.SEGURAR && (await podeFalarComOCliente(tenantId, rascunho, agora));

  if (fala && acao === ACOES_DO_PRAZO.ENVIAR) {
    // Sem posse: `marcarVencido` só muda o que continua `pendente`.
    return (await enviarPeloPrazo(tenantId, rascunho)) ?? segurar(tenantId, rascunho, false);
  }

  return segurar(tenantId, rascunho, fala && acao === ACOES_DO_PRAZO.AVISAR);
}

/**
 * Trata os rascunhos vencidos de um tenant.
 *
 * @param {string} tenantId
 * @param {Date} agora
 * @returns {Promise<DesfechoDoPrazo[]>}
 */
export async function tratarPrazosDoTenant(tenantId, agora = new Date()) {
  const config = await lerConfigDoPrazo(tenantId);

  if (!config?.prazoMinutos || !(await featureAtiva(tenantId, ATENDIMENTO_FEATURES.IA))) {
    return [];
  }

  const vencidos = await listarRascunhosVencidos(tenantId, LIMITES_DO_PRAZO.LOTE);
  const desfechos = [];

  for (const rascunho of vencidos) {
    try {
      desfechos.push(await tratarRascunho(tenantId, rascunho, { acao: config.acao, agora }));
    } catch (erro) {
      console.error(
        `${PREFIXO_DO_LOG} rascunho ${rascunho.id} não tratado (tenant ${tenantId}): ${codigoDoErro(erro)}`,
      );
    }
  }

  return desfechos;
}

/**
 * A varredura do worker: todos os tenants com o módulo ativo. Um tenant que falha não para os
 * outros.
 *
 * @param {{ agora?: Date }} [opcoes]
 * @returns {Promise<Record<DesfechoDoPrazo | 'falhas', number>>}
 */
export async function aplicarPrazosDeAprovacao({ agora = new Date() } = {}) {
  const total = {
    obsoleto: 0,
    segurado: 0,
    enviado: 0,
    avisado: 0,
    adiado: 0,
    ignorado: 0,
    falhas: 0,
  };

  for (const { tenantId } of await listarTenantsAtivosDoModulo(MODULO_ATENDIMENTO)) {
    try {
      for (const desfecho of await tratarPrazosDoTenant(tenantId, agora)) {
        total[desfecho] += 1;
      }
    } catch (erro) {
      total.falhas += 1;
      console.error(`${PREFIXO_DO_LOG} tenant ${tenantId}: ${codigoDoErro(erro)}`);
    }
  }

  return total;
}
