/**
 * @file Avisos da conta por e-mail (M6 da sprint de negócio, decisões do dono em 12/12):
 * o fim do trial (3 dias antes e no dia, a partir das 8h do fuso do tenant) e a mudança de
 * status (suspensa, cancelada com a janela de 30 dias, reativada), para todos os DONOs
 * ativos. Passam pela fila dos e-mails da plataforma, com chave por aviso e DONO: o job
 * repetido não duplica.
 */
import { getAdminClient } from '#core/db/tenantClient.js';
import { enfileirarEmails } from '#core/email/fila.js';
import { FUSO_HORARIO_PADRAO, ROLES, TENANT_STATUS } from '#shared/constants/index.js';
import { dataEHoraLocal, diaCivilNoFuso, normalizarFusoHorario } from '#shared/validators/index.js';

import { AVISOS_DA_CONTA } from './constants.js';
import { JANELA_EXPORTACAO_DIAS, STATUS_BLOQUEADOS } from './status-acesso.js';

/**
 * @typedef {import('@prisma/client').Prisma.TransactionClient} Transacao
 * @typedef {{ id: string, nome: string, fusoHorario: string }} TenantDoAviso
 */

const MS_POR_DIA = 86_400_000;

/**
 * E-mails dos DONOs ativos do tenant.
 *
 * @param {string} tenantId
 * @param {Transacao} [tx]
 * @returns {Promise<{ id: string, email: string }[]>}
 */
function donosAtivos(tenantId, tx) {
  return (tx ?? getAdminClient()).usuario.findMany({
    where: { tenantId, role: ROLES.DONO, ativo: true },
    select: { id: true, email: true },
  });
}

/**
 * Fuso do tenant, ou o padrão se o gravado não vale: um fuso ruim não pode
 * derrubar a troca de status nem o job.
 *
 * @param {string} fuso
 */
const fusoDoAviso = (fuso) => normalizarFusoHorario(fuso) ?? FUSO_HORARIO_PADRAO;

/** @param {Date} instante @param {string} fuso */
const dataCurta = (instante, fuso) =>
  new Intl.DateTimeFormat('pt-BR', { timeZone: fusoDoAviso(fuso), dateStyle: 'short' }).format(
    instante,
  );

/**
 * O aviso da troca de status, ou `null` quando a troca não avisa (só suspender,
 * cancelar e reativar avisam; `past_due` e a volta entre os liberados não).
 *
 * @param {{ tenant: TenantDoAviso, de: string, para: string, canceladoEm: Date | null }} troca
 */
function avisoDoStatus({ tenant, de, para, canceladoEm }) {
  if (para === TENANT_STATUS.SUSPENSO) {
    return {
      assunto: `Sua conta ${tenant.nome} foi suspensa`,
      texto: `A conta ${tenant.nome} na Matiz foi suspensa: o acesso está bloqueado, e nenhum dado foi apagado. Para reativar, fale com a Matiz.`,
    };
  }

  if (para === TENANT_STATUS.CANCELADO) {
    const ate = new Date(/** @type {Date} */ (canceladoEm).getTime() + JANELA_EXPORTACAO_DIAS * MS_POR_DIA);

    return {
      assunto: `Sua conta ${tenant.nome} foi cancelada`,
      texto: `A conta ${tenant.nome} na Matiz foi cancelada. Até ${dataCurta(ate, tenant.fusoHorario)}, o dono da conta pode entrar só para baixar os dados (exportação). Depois disso, ninguém entra.`,
    };
  }

  if (STATUS_BLOQUEADOS.includes(de)) {
    return {
      assunto: `Sua conta ${tenant.nome} foi reativada`,
      texto: `O acesso à conta ${tenant.nome} na Matiz foi liberado de novo.`,
    };
  }

  return null;
}

/**
 * Na transação da troca de status: o aviso entra junto com a troca (e some
 * se ela desfizer).
 *
 * @param {Transacao} tx
 * @param {{ tenant: TenantDoAviso, de: string, para: string, canceladoEm: Date | null,
 *   alteracaoId: string }} troca
 */
export async function avisarMudancaDeStatus(tx, troca) {
  const aviso = avisoDoStatus(troca);

  if (!aviso) {
    return 0;
  }

  const donos = await donosAtivos(troca.tenant.id, tx);

  return enfileirarEmails(
    donos.map((dono) => ({
      chave: `conta:${troca.tenant.id}:${troca.alteracaoId}:${dono.id}`,
      para: dono.email,
      ...aviso,
    })),
    { tx },
  );
}

/**
 * Qual aviso do trial vale hoje: `antes` (faltam 3 dias), `dia` ou nenhum.
 *
 * @param {Date} trialAte
 * @param {string} hoje  `AAAA-MM-DD` no fuso do tenant
 * @param {string} fuso
 */
function marcoDoTrial(trialAte, hoje, fuso) {
  const diaDoFim = diaCivilNoFuso(trialAte, fuso);
  const faltam = Math.round(
    (new Date(`${diaDoFim}T00:00:00Z`).getTime() - new Date(`${hoje}T00:00:00Z`).getTime()) /
      MS_POR_DIA,
  );

  if (faltam === AVISOS_DA_CONTA.DIAS_ANTES_DO_FIM_DO_TRIAL) {
    return { marco: 'antes', diaDoFim };
  }

  return faltam === 0 ? { marco: 'dia', diaDoFim } : null;
}

/**
 * Uma rodada do aviso de fim do trial. A chave leva o dia do fim: se o MASTER
 * muda a data, a data nova avisa de novo.
 *
 * @param {Date} [agora]
 * @param {{ tenantIds?: string[] }} [filtro]  só estes tenants (o resto do banco fica de fora)
 * @returns {Promise<{ tenants: number, enfileirados: number }>}
 */
export async function avisarFimDoTrial(agora = new Date(), { tenantIds } = {}) {
  const tenants = await getAdminClient().tenant.findMany({
    where: {
      status: TENANT_STATUS.TRIAL,
      canceladoEm: null,
      // Folga de um dia para cada lado: o fuso decide o dia civil.
      trialAte: {
        gte: new Date(agora.getTime() - MS_POR_DIA),
        lte: new Date(agora.getTime() + (AVISOS_DA_CONTA.DIAS_ANTES_DO_FIM_DO_TRIAL + 1) * MS_POR_DIA),
      },
      ...(tenantIds && { id: { in: tenantIds } }),
    },
    select: { id: true, nome: true, fusoHorario: true, trialAte: true },
  });
  let enfileirados = 0;

  for (const tenant of tenants) {
    try {
      enfileirados += await avisarFimDoTrialDoTenant(tenant, agora);
    } catch (erro) {
      // Um tenant com problema não deixa os outros sem aviso; a próxima rodada tenta de novo.
      console.error(`[avisos] fim do trial do tenant ${tenant.id}:`, /** @type {Error} */ (erro).message);
    }
  }

  return { tenants: tenants.length, enfileirados };
}

/**
 * @param {{ id: string, nome: string, fusoHorario: string, trialAte: Date | null }} tenant
 * @param {Date} agora
 * @returns {Promise<number>} e-mails enfileirados
 */
async function avisarFimDoTrialDoTenant(tenant, agora) {
  const fuso = fusoDoAviso(tenant.fusoHorario);
  const { data: hoje, hora } = dataEHoraLocal(agora, fuso);
  const aviso =
    hora >= AVISOS_DA_CONTA.HORA_LOCAL && marcoDoTrial(/** @type {Date} */ (tenant.trialAte), hoje, fuso);

  if (!aviso) {
    return 0;
  }

  const assunto =
    aviso.marco === 'dia'
      ? 'Seu período de teste da Matiz termina hoje'
      : `Seu período de teste da Matiz termina em ${AVISOS_DA_CONTA.DIAS_ANTES_DO_FIM_DO_TRIAL} dias`;
  const texto = `O período de teste da conta ${tenant.nome} vai até ${dataCurta(/** @type {Date} */ (tenant.trialAte), fuso)}. Para continuar usando a Matiz, fale com a gente.`;

  return enfileirarEmails(
    (await donosAtivos(tenant.id)).map((dono) => ({
      chave: `trial:${tenant.id}:${aviso.marco}:${aviso.diaDoFim}:${dono.id}`,
      para: dono.email,
      assunto,
      texto,
    })),
    { agora },
  );
}
