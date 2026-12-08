/**
 * @file Resumo da conversa na ficha da pessoa (S1-B10, CRM-06, CRM-11): ao encerrar a conversa
 * (inatividade) e no fim de cada ciclo (conversa resolvida ou janela de 24 h vencida), gera o
 * resumo do trecho novo com a IA e o grava pelo `registrarResumoDaConversa` do CRM, com o ator
 * BOT. Nunca lança: o encerramento não depende do resumo.
 * @layer service
 */
import { AppError } from '#core/errors/app-error.js';
import { obterApiPublica } from '#core/registry/modules.js';
import { featureAtiva } from '#core/tenant/feature-flags.js';
import { listarTenantsAtivosDoModulo } from '#core/tenant/module-access.js';
import { buscarUsuarioBot } from '#core/tenant/usuario-bot.js';
import {
  ATENDIMENTO_FEATURES,
  DEPENDENCIAS_DO_CRM,
  MODULO_ATENDIMENTO,
} from '#modules/nucleo/atendimento/constants.js';
import { gerarRespostaIA } from '#modules/nucleo/atendimento/services/ia.service.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import {
  lerMensagensDoTrecho,
  listarConversasDeFimDeCiclo,
  reservarTrecho,
  soltarTrecho,
} from '../adapters/resumo-da-conversa.repository.js';
import {
  FIM_DE_CICLO,
  LIMITES_DO_RESUMO_DA_CONVERSA as LIMITES,
  RESULTADOS_DO_RESUMO as RESULTADOS,
} from '../constants.js';
import {
  pedidoDoResumoDaConversa,
  resumoDaIA,
  temFalaDoCliente,
  textoParaAFicha,
} from '../resumo.js';

/**
 * Regras:
 *
 * - Só com as flags `atendimento.ia` e `crm.atividades`, o usuário BOT e pessoa ligada.
 * - Idempotente: a marca `resumo_ate` (0104) é reservada antes da IA, e o `periodo` gravado é
 *   ela, então o mesmo trecho nunca vira duas atividades (nem com duas execuções).
 * - IA pelo `gerarRespostaIA` (teto e uso do C6); conversa mascarada na ida e na volta (C11).
 *   IA barrada ou com falha: grava a alternativa sem IA (as últimas falas do cliente).
 * - Trecho sem fala do cliente: marca e não grava. Pessoa arquivada ou anonimizada
 *   (`{ registrada: false }`) ou recusa do CRM (4xx): marca e não grava. CRM fora ou erro
 *   inesperado: solta a marca, e o próximo ciclo tenta de novo.
 * - Log só com ids e códigos.
 */

const PREFIXO_DO_LOG = '[atendimento]';

/** Só o código do erro, para log. @param {unknown} erro */
function codigoDoErro(erro) {
  const { code, name } = /** @type {{ code?: unknown, name?: unknown }} */ (erro ?? {});

  if (typeof code === 'string' && code) {
    return code;
  }

  return typeof name === 'string' && name ? name : 'erro';
}

/** Recusa do CRM (permissão, pessoa fora, conflito): tentar de novo não muda nada. @param {unknown} erro */
const recusaDoCrm = (erro) =>
  erro instanceof AppError &&
  erro.statusCode >= HTTP_STATUS.BAD_REQUEST &&
  erro.statusCode < HTTP_STATUS.INTERNAL_SERVER_ERROR;

/**
 * As flags do resumo. Sem elas nada é reservado: ligar depois resume o que veio na janela.
 *
 * @param {string} tenantId
 */
async function resumoLigado(tenantId) {
  const [ia, atividades] = await Promise.all([
    featureAtiva(tenantId, ATENDIMENTO_FEATURES.IA),
    featureAtiva(tenantId, DEPENDENCIAS_DO_CRM.FEATURE_ATIVIDADES),
  ]);

  return ia && atividades;
}

/**
 * O texto do modelo; `null` se a IA foi barrada (teto, flag) ou falhou.
 *
 * @param {string} tenantId
 * @param {string} conversaId
 * @param {import('../resumo.js').MensagemDoTrecho[]} mensagens
 */
async function pedirAoModelo(tenantId, conversaId, mensagens) {
  try {
    const resposta = await gerarRespostaIA({
      tenantId,
      conversaId,
      mensagens: pedidoDoResumoDaConversa(mensagens),
      maxTokens: LIMITES.MAX_TOKENS,
    });

    return resposta.semIA ? null : resumoDaIA(resposta.texto);
  } catch (erro) {
    console.warn(
      `${PREFIXO_DO_LOG} resumo da conversa sem IA: conversa ${conversaId} (tenant ${tenantId}): ${codigoDoErro(erro)}`,
    );

    return null;
  }
}

/**
 * Grava o resumo do trecho reservado. Devolve o resultado; nunca lança.
 *
 * @param {string} tenantId
 * @param {string} conversaId
 * @param {import('../adapters/resumo-da-conversa.repository.js').TrechoReservado} trecho
 * @param {string} usuarioId  o usuário BOT
 */
async function resumirTrecho(tenantId, conversaId, trecho, usuarioId) {
  const mensagens = await lerMensagensDoTrecho(tenantId, conversaId, {
    de: trecho.de,
    ate: trecho.ate,
    quantas: LIMITES.MENSAGENS,
  });

  if (!temFalaDoCliente(mensagens)) {
    return RESULTADOS.SEM_FALA_DO_CLIENTE;
  }

  const { resumo } = textoParaAFicha(
    mensagens,
    await pedirAoModelo(tenantId, conversaId, mensagens),
  );
  const ator = { tenantId, usuarioId, papel: /** @type {'BOT'} */ (ROLES.BOT), origem: 'bot' };
  const { registrada } = await obterApiPublica(
    DEPENDENCIAS_DO_CRM.MODULO,
  ).registrarResumoDaConversa(ator, trecho.pessoaId, {
    conversaId,
    resumo,
    periodo: trecho.ate,
  });

  return registrada ? RESULTADOS.REGISTRADO : RESULTADOS.RECUSADO;
}

/**
 * Resume o que a conversa teve desde o último resumo e grava na ficha. Chamado ao encerrar a
 * conversa e pelo job de fim de ciclo. Nunca lança.
 *
 * @param {string} tenantId
 * @param {string} conversaId
 * @param {{ conferido?: boolean }} [opcoes]  `conferido`: as flags já foram vistas (lote)
 * @returns {Promise<string>}  um de `RESULTADOS_DO_RESUMO`
 */
export async function resumirConversa(tenantId, conversaId, { conferido = false } = {}) {
  let trecho = null;

  try {
    if (!conferido && !(await resumoLigado(tenantId))) {
      return RESULTADOS.NADA_A_RESUMIR;
    }

    const usuarioId = await buscarUsuarioBot(tenantId);

    if (!usuarioId) {
      return RESULTADOS.SEM_BOT;
    }

    trecho = await reservarTrecho(tenantId, conversaId);

    if (!trecho) {
      return RESULTADOS.NADA_A_RESUMIR;
    }

    return await resumirTrecho(tenantId, conversaId, trecho, usuarioId);
  } catch (erro) {
    if (trecho && recusaDoCrm(erro)) {
      console.warn(
        `${PREFIXO_DO_LOG} resumo da conversa recusado pelo CRM: conversa ${conversaId} (tenant ${tenantId}): ${codigoDoErro(erro)}`,
      );

      return RESULTADOS.RECUSADO;
    }

    if (trecho) {
      try {
        await soltarTrecho(tenantId, conversaId, trecho);
      } catch {
        // a marca fica; o trecho seguinte cobre as mensagens novas
      }
    }

    console.warn(
      `${PREFIXO_DO_LOG} resumo da conversa falhou: conversa ${conversaId} (tenant ${tenantId}): ${codigoDoErro(erro)}`,
    );

    return RESULTADOS.FALHOU;
  }
}

/**
 * @param {string} tenantId
 * @param {Date} agora
 */
async function resumirDoTenant(tenantId, agora) {
  const total = { registrados: 0, falhas: 0 };

  if (!(await resumoLigado(tenantId))) {
    return total;
  }

  const conversas = await listarConversasDeFimDeCiclo(tenantId, {
    agora,
    janelaHoras: FIM_DE_CICLO.JANELA_HORAS,
    limite: FIM_DE_CICLO.LOTE,
  });

  for (const { conversaId } of conversas) {
    const resultado = await resumirConversa(tenantId, conversaId, { conferido: true });

    if (resultado === RESULTADOS.REGISTRADO) {
      total.registrados += 1;
    } else if (resultado === RESULTADOS.FALHOU) {
      total.falhas += 1;
    }
  }

  return total;
}

/**
 * Job de fim de ciclo (worker): uma rodada em todos os tenants com o módulo ativo. Um tenant que
 * falha não para os outros.
 *
 * @param {{ agora?: Date }} [opcoes]
 */
export async function resumirFimDeCiclo({ agora = new Date() } = {}) {
  const total = { registrados: 0, falhas: 0 };

  for (const { tenantId } of await listarTenantsAtivosDoModulo(MODULO_ATENDIMENTO)) {
    try {
      const doTenant = await resumirDoTenant(tenantId, agora);

      total.registrados += doTenant.registrados;
      total.falhas += doTenant.falhas;
    } catch {
      total.falhas += 1;
      console.warn(`${PREFIXO_DO_LOG} resumo de fim de ciclo: tenant ${tenantId} falhou`);
    }
  }

  return total;
}
