/**
 * @file Status do template pelo webhook da Meta (S1-F02, PRO-02, C10):
 * `message_template_status_update`, chamado pelo worker da fila de entrada.
 */
import { criarNotificacoes, donosAtivosDoTenant } from '#core/notificacoes/notificacoes.js';
import { featureAtiva } from '#core/tenant/feature-flags.js';
import { moduloAtivo } from '#core/tenant/module-access.js';
import { listarMasterAtivos } from '#modules/nucleo/atendimento/adapters/canal-com-erro.repository.js';
import {
  ATENDIMENTO_FEATURES,
  MODULO_ATENDIMENTO,
  MS_POR_SEGUNDO,
} from '#modules/nucleo/atendimento/constants.js';

import {
  aplicarStatusDaMeta,
  localizarTemplate,
  tenantsDaWaba,
} from '../adapters/status.repository.js';
import {
  ESTADO_DO_EVENTO_DA_META,
  FOLGA_DE_RELOGIO_MS,
  MOTIVO_DA_META,
  MOTIVO_PADRAO_DO_ESTADO,
  NOTIFICACAO_DO_TEMPLATE,
} from '../constants.js';

/**
 * - O tenant sai do `canais.waba_id`, nunca só do payload: o template tem de ser desse tenant, pelo
 *   id da Meta, em um canal dessa WABA.
 * - Idempotente e sem regressão (regra no repositório). Só quando mudou há aviso no sino.
 * - Log só com ids e códigos.
 */

const PREFIXO_DO_LOG = '[atendimento] status de template';
const CODIGO_DA_META = /^[A-Z_]{1,60}$/;
/** `reason` da Meta quando não há motivo. */
const SEM_MOTIVO = 'NONE';

/** @param {unknown} valor */
const comoId = (valor) =>
  (typeof valor === 'string' || Number.isSafeInteger(valor)) && /^\d+$/.test(String(valor))
    ? String(valor)
    : null;

/**
 * @param {string} motivo
 * @param {Record<string, string | undefined>} ids
 */
function descartar(motivo, ids) {
  const partes = Object.entries(ids)
    .filter(([, valor]) => valor)
    .map(([chave, valor]) => `${chave}=${valor}`);

  console.warn(`${PREFIXO_DO_LOG} descartado (${motivo}) ${partes.join(' ')}`.trim());

  return { descartado: motivo };
}

/**
 * O evento da Meta → estado e motivo; `null` se não muda status.
 *
 * @param {{ event?: unknown, reason?: unknown } | null | undefined} value
 */
export function interpretarStatus(value) {
  const evento = String(value?.event ?? '');

  if (!Object.hasOwn(ESTADO_DO_EVENTO_DA_META, evento)) {
    return null;
  }

  const estado = ESTADO_DO_EVENTO_DA_META[evento];
  const razao = typeof value?.reason === 'string' ? value.reason : '';
  const codigo = CODIGO_DA_META.test(razao) && razao !== SEM_MOTIVO ? razao : null;
  const padrao = MOTIVO_PADRAO_DO_ESTADO[estado] ?? null;
  const motivo = padrao && (MOTIVO_DA_META[codigo] ?? padrao);

  return { estado, motivo, erroExterno: codigo };
}

/**
 * Sino da gestão (DONO do tenant e MASTER, que lê no tenant dele). Falha não derruba o job: o
 * status já foi gravado.
 *
 * @param {string} tenantId
 * @param {{ id: string, nome: string, estado: string }} template
 * @param {Date} eventoEm
 */
async function avisarGestao(tenantId, template, eventoEm) {
  const titulo = NOTIFICACAO_DO_TEMPLATE.TITULOS[template.estado];

  if (!titulo) {
    return;
  }

  try {
    const base = {
      modulo: MODULO_ATENDIMENTO,
      tipo: NOTIFICACAO_DO_TEMPLATE.TIPO,
      titulo,
      corpo: `Veja o motivo do template "${template.nome}" em Atendimento > Templates.`,
      dados: { templateId: template.id, estado: template.estado },
      chaveDedup: `${NOTIFICACAO_DO_TEMPLATE.TIPO}:${template.id}:${template.estado}:${eventoEm.getTime()}`,
    };
    const [donos, masters] = await Promise.all([
      donosAtivosDoTenant(tenantId),
      listarMasterAtivos(),
    ]);

    await criarNotificacoes(
      tenantId,
      donos.map((usuarioId) => ({ ...base, usuarioId })),
    );

    for (const [tenantDoMaster, lista] of Map.groupBy(masters, (master) => master.tenantId)) {
      await criarNotificacoes(
        tenantDoMaster,
        lista.map((master) => ({ ...base, usuarioId: master.id })),
      );
    }
  } catch {
    console.error(`${PREFIXO_DO_LOG}: aviso falhou (tenant ${tenantId}, template ${template.id})`);
  }
}

/**
 * Um `changes[].value` de status de template, com a WABA (`entry[].id`) e a hora do evento
 * (`entry[].time`, em segundos).
 *
 * Lança quando o webhook chegou antes de o envio gravar o id da Meta (o BullMQ refaz o job).
 *
 * @param {{ wabaId: unknown, value: any, eventoEm?: unknown, recebidoEm?: unknown }} entrada
 * @returns {Promise<{ descartado?: string, atualizado?: boolean }>}
 */
export async function tratarStatusDeTemplate({ wabaId, value, eventoEm, recebidoEm }) {
  const waba = comoId(wabaId);
  const metaTemplateId = comoId(value?.message_template_id);

  if (!waba || !metaTemplateId) {
    return descartar('sem_ids', { waba: waba ?? undefined });
  }

  const ids = { waba, template: metaTemplateId };
  const status = interpretarStatus(value);

  if (!status) {
    return descartar('evento_sem_mudanca', ids);
  }

  const segundos = Number(eventoEm);
  const quando = new Date(segundos > 0 ? segundos * MS_POR_SEGUNDO : Number(recebidoEm));

  if (Number.isNaN(quando.getTime())) {
    return descartar('sem_hora', ids);
  }

  const tenants = await tenantsDaWaba(waba);

  if (tenants.length === 0) {
    return descartar('waba_desconhecida', ids);
  }

  let envioEmAberto = false;

  for (const tenantId of tenants) {
    const ligado =
      (await moduloAtivo(tenantId, MODULO_ATENDIMENTO)) &&
      (await featureAtiva(tenantId, ATENDIMENTO_FEATURES.CANAL_WHATSAPP));

    if (!ligado) {
      continue;
    }

    const achado = await localizarTemplate(tenantId, {
      wabaId: waba,
      metaTemplateId,
      nome: String(value.message_template_name ?? ''),
      idioma: String(value.message_template_language ?? ''),
    });

    envioEmAberto ||= achado.envioEmAberto;

    if (!achado.templateId) {
      continue;
    }

    const mudou = await aplicarStatusDaMeta(tenantId, achado.templateId, {
      ...status,
      eventoEm: quando,
      folgaMs: FOLGA_DE_RELOGIO_MS,
    });

    if (mudou) {
      await avisarGestao(tenantId, mudou, quando);
    }

    return { atualizado: Boolean(mudou) };
  }

  if (envioEmAberto) {
    throw new Error(`${PREFIXO_DO_LOG}: envio ainda sem id da Meta`);
  }

  return descartar('template_desconhecido', ids);
}
