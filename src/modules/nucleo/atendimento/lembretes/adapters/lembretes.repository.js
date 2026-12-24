/**
 * @file ADAPTER: as tabelas dos lembretes da agenda (migration 0171, S2-B06 e S2-B07): a
 * configuração do tenant, a anamnese por serviço e o registro de cada lembrete (que é também a
 * trava de idempotência). Toda query passa por `getTenantClient` (RLS) e ainda filtra `tenant_id`;
 * só a varredura do worker (lista tenants) usa o cliente administrativo. Só ids, códigos e
 * instantes: nunca texto de mensagem, resposta de formulário nem dado pessoal.
 */
import { Prisma } from '@prisma/client';

import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { STATUS_DA_CONVERSA } from '#modules/nucleo/atendimento/constants.js';

import {
  ESTADOS_DO_LEMBRETE as E,
  MOTIVOS_COM_NOVA_TENTATIVA,
  RESPOSTAS_DO_LEMBRETE,
} from '../constants.js';

const PRIMEIRA = 0;
const primeiro = (linhas) => linhas[PRIMEIRA];

/**
 * @typedef {object} LinhaDoLembrete
 * @property {string} id
 * @property {string} reserva_id
 * @property {string} tipo
 * @property {Date} inicio_da_reserva
 * @property {string} estado
 * @property {string | null} motivo
 * @property {string | null} forma
 * @property {string | null} conversa_id
 * @property {string | null} mensagem_id
 * @property {string | null} formulario_id
 * @property {string | null} link_id
 * @property {number} tentativas
 * @property {Date} proxima_tentativa_em
 * @property {Date | null} enviado_em
 * @property {string | null} resposta
 * @property {Date | null} respondido_em
 */

/** Colunas de `LinhaDoLembrete`. Texto fixo deste arquivo: único motivo pra `Prisma.raw`. */
const COLUNAS_DA_LINHA = Prisma.raw(`
  id::text, reserva_id::text, tipo, inicio_da_reserva, estado, motivo, forma, conversa_id::text,
  mensagem_id::text, formulario_id::text, link_id::text, tentativas, proxima_tentativa_em,
  enviado_em, resposta, respondido_em
`);

// ---------------------------------------------------------------------------
// Configuração
// ---------------------------------------------------------------------------

/**
 * @param {string} tenantId
 * @returns {Promise<{ lembrete_antecedencia: string, confirmacao_ativa: boolean, templates: any,
 *   anamnese_formulario_id: string | null, anamnese_antecedencia_horas: number | null,
 *   configurado_por_id: string | null, updated_at: Date } | undefined>}
 */
export function lerConfiguracao(tenantId) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      SELECT
        lembrete_antecedencia,
        confirmacao_ativa,
        templates,
        anamnese_formulario_id::text,
        anamnese_antecedencia_horas,
        configurado_por_id::text,
        updated_at
      FROM
        modulo_atendimento.lembretes_config
      WHERE
        tenant_id = ${tenantId}::uuid
    `.then(primeiro),
  );
}

/**
 * O padrão da confirmação de quem nunca salvou a configuração: ligada só no tenant criado depois da
 * migration 0207. `public.tenants` fica fora do RLS: cliente administrativo com o id explícito.
 *
 * @param {string} tenantId
 * @returns {Promise<boolean>}
 */
export async function lerConfirmacaoPadraoDoTenant(tenantId) {
  const tenant = await getAdminClient().tenant.findUnique({
    where: { id: tenantId },
    select: { confirmacaoAgendaPadrao: true },
  });

  return tenant?.confirmacaoAgendaPadrao === true;
}

/**
 * @param {string} tenantId
 * @returns {Promise<{ servicoId: string, formularioId: string, antecedenciaHoras: number, ativo: boolean }[]>}
 */
export function listarAnamnesePorServico(tenantId) {
  return getTenantClient(
    tenantId,
    (tx) =>
      tx.$queryRaw`
        SELECT
          servico_id::text AS "servicoId",
          formulario_id::text AS "formularioId",
          antecedencia_horas AS "antecedenciaHoras",
          ativo
        FROM
          modulo_atendimento.lembretes_anamnese_servico
        WHERE
          tenant_id = ${tenantId}::uuid
        ORDER BY
          servico_id
      `,
  );
}

/**
 * Grava a configuração e troca a lista de anamnese por serviço, numa transação.
 *
 * @param {string} tenantId
 * @param {{
 *   lembrete: string, confirmacaoAtiva: boolean, templates: object,
 *   anamnesePadrao: { formularioId: string, antecedenciaHoras: number } | null,
 *   servicos: { servicoId: string, formularioId: string, antecedenciaHoras: number, ativo: boolean }[],
 *   usuarioId: string,
 * }} dados
 */
export function gravarConfiguracao(tenantId, dados) {
  const { anamnesePadrao } = dados;

  return getTenantClient(tenantId, async (tx) => {
    await tx.$executeRaw`
      INSERT INTO
        modulo_atendimento.lembretes_config (
          tenant_id,
          lembrete_antecedencia,
          confirmacao_ativa,
          templates,
          anamnese_formulario_id,
          anamnese_antecedencia_horas,
          configurado_por_id
        )
      VALUES
        (
          ${tenantId}::uuid,
          ${dados.lembrete},
          ${dados.confirmacaoAtiva},
          ${JSON.stringify(dados.templates)}::jsonb,
          ${anamnesePadrao?.formularioId ?? null}::uuid,
          ${anamnesePadrao?.antecedenciaHoras ?? null}::int,
          ${dados.usuarioId}::uuid
        )
      ON CONFLICT (tenant_id) DO UPDATE
      SET
        lembrete_antecedencia = EXCLUDED.lembrete_antecedencia,
        confirmacao_ativa = EXCLUDED.confirmacao_ativa,
        templates = EXCLUDED.templates,
        anamnese_formulario_id = EXCLUDED.anamnese_formulario_id,
        anamnese_antecedencia_horas = EXCLUDED.anamnese_antecedencia_horas,
        configurado_por_id = EXCLUDED.configurado_por_id,
        updated_at = CURRENT_TIMESTAMP
    `;

    await tx.$executeRaw`
      DELETE FROM modulo_atendimento.lembretes_anamnese_servico
      WHERE
        tenant_id = ${tenantId}::uuid
    `;

    const { servicos } = dados;

    if (servicos.length === 0) {
      return;
    }

    await tx.$executeRaw`
      INSERT INTO
        modulo_atendimento.lembretes_anamnese_servico (tenant_id, servico_id, formulario_id, antecedencia_horas, ativo)
      SELECT
        ${tenantId}::uuid,
        t.servico_id,
        t.formulario_id,
        t.antecedencia_horas,
        t.ativo
      FROM
        unnest(${servicos.map((item) => item.servicoId)}::UUID[], ${servicos.map((item) => item.formularioId)}::UUID[], ${servicos.map((item) => item.antecedenciaHoras)}::INT[], ${servicos.map((item) => item.ativo)}::BOOLEAN[]) AS t (servico_id, formulario_id, antecedencia_horas, ativo)
    `;
  });
}

/**
 * O usuário do tenant (papel incluso): o ator do CRM para gerar o link da anamnese.
 *
 * @param {string} tenantId
 * @param {string} usuarioId
 * @returns {Promise<{ id: string, papel: string } | undefined>}
 */
export function buscarUsuarioDoTenant(tenantId, usuarioId) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      SELECT
        id::text,
        role AS papel
      FROM
        usuarios
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${usuarioId}::uuid
    `.then(primeiro),
  );
}

// ---------------------------------------------------------------------------
// Varredura (todos os tenants, cliente administrativo, só ids)
// ---------------------------------------------------------------------------

/** Tenants com anamnese configurada (padrão ou por serviço). @returns {Promise<string[]>} */
export async function tenantsComAnamneseConfigurada() {
  const linhas = await getAdminClient().$queryRaw`
    SELECT
      tenant_id::text
    FROM
      modulo_atendimento.lembretes_config
    WHERE
      anamnese_formulario_id IS NOT NULL
    UNION
    SELECT
      tenant_id::text
    FROM
      modulo_atendimento.lembretes_anamnese_servico
    WHERE
      ativo
  `;

  return linhas.map((linha) => linha.tenant_id);
}

/**
 * Tenants com lembrete para tentar de novo agora (posse vencida ou janela fechada a rever).
 *
 * @param {Date} agora
 * @returns {Promise<string[]>}
 */
export async function tenantsComLembretePendente(agora) {
  const linhas = await getAdminClient().$queryRaw`
    SELECT DISTINCT
      tenant_id::text
    FROM
      modulo_atendimento.lembretes_enviados
    WHERE
      proxima_tentativa_em <= ${agora}::timestamptz
      AND inicio_da_reserva > ${agora}::timestamptz
      AND (
        estado = ${E.TENTANDO}
        OR (
          estado = ${E.NAO_ENVIADO}
          AND motivo = ANY (${MOTIVOS_COM_NOVA_TENTATIVA}::TEXT[])
        )
      )
  `;

  return linhas.map((linha) => linha.tenant_id);
}

// ---------------------------------------------------------------------------
// Registro dos lembretes
// ---------------------------------------------------------------------------

/**
 * Pega o lembrete da reserva para trabalhar (posse atômica). Cria a linha se não existe; se
 * existe, só a pega se for `tentando` com a posse vencida ou `nao_enviado` por motivo que tenta de
 * novo e com a espera vencida. Já enviado, cancelado, falhou ou com motivo final: `undefined`.
 *
 * @param {string} tenantId
 * @param {{ reservaId: string, tipo: string, inicioDaReserva: Date, agora: Date, posseAte: Date }} dados
 * @returns {Promise<LinhaDoLembrete | undefined>}
 */
export function pegarLembrete(tenantId, { reservaId, tipo, inicioDaReserva, agora, posseAte }) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      INSERT INTO
        modulo_atendimento.lembretes_enviados (tenant_id, reserva_id, tipo, inicio_da_reserva, estado, proxima_tentativa_em)
      VALUES
        (
          ${tenantId}::uuid,
          ${reservaId}::uuid,
          ${tipo},
          ${inicioDaReserva}::timestamptz,
          ${E.TENTANDO},
          ${posseAte}::timestamptz
        )
      ON CONFLICT (tenant_id, reserva_id, tipo, inicio_da_reserva) DO UPDATE
      SET
        estado = ${E.TENTANDO},
        proxima_tentativa_em = EXCLUDED.proxima_tentativa_em,
        updated_at = CURRENT_TIMESTAMP
      WHERE
        modulo_atendimento.lembretes_enviados.proxima_tentativa_em <= ${agora}::timestamptz
        AND (
          modulo_atendimento.lembretes_enviados.estado = ${E.TENTANDO}
          OR (
            modulo_atendimento.lembretes_enviados.estado = ${E.NAO_ENVIADO}
            AND modulo_atendimento.lembretes_enviados.motivo = ANY (${MOTIVOS_COM_NOVA_TENTATIVA}::TEXT[])
          )
        )
      RETURNING
        ${COLUNAS_DA_LINHA}
    `.then(primeiro),
  );
}

/**
 * As linhas das reservas (todos os tipos), para decidir o que falta enviar.
 *
 * @param {string} tenantId
 * @param {string[]} reservaIds
 * @returns {Promise<LinhaDoLembrete[]>}
 */
export function listarLembretesDasReservas(tenantId, reservaIds) {
  if (reservaIds.length === 0) {
    return Promise.resolve([]);
  }

  return getTenantClient(
    tenantId,
    (tx) =>
      tx.$queryRaw`
        SELECT
          ${COLUNAS_DA_LINHA}
        FROM
          modulo_atendimento.lembretes_enviados
        WHERE
          tenant_id = ${tenantId}::uuid
          AND reserva_id = ANY (${reservaIds}::UUID[])
        ORDER BY
          created_at,
          id
      `,
  );
}

/**
 * Lembretes para tentar de novo agora (a reserva ainda não começou).
 *
 * @param {string} tenantId
 * @param {{ agora: Date, limite: number }} filtro
 * @returns {Promise<LinhaDoLembrete[]>}
 */
export function listarLembretesRetomaveis(tenantId, { agora, limite }) {
  return getTenantClient(
    tenantId,
    (tx) =>
      tx.$queryRaw`
        SELECT
          ${COLUNAS_DA_LINHA}
        FROM
          modulo_atendimento.lembretes_enviados
        WHERE
          tenant_id = ${tenantId}::uuid
          AND proxima_tentativa_em <= ${agora}::timestamptz
          AND inicio_da_reserva > ${agora}::timestamptz
          AND (
            estado = ${E.TENTANDO}
            OR (
              estado = ${E.NAO_ENVIADO}
              AND motivo = ANY (${MOTIVOS_COM_NOVA_TENTATIVA}::TEXT[])
            )
          )
        ORDER BY
          proxima_tentativa_em,
          id
        LIMIT
          ${limite}::int
      `,
  );
}

/**
 * Fecha (ou reagenda) a tentativa.
 *
 * @param {string} tenantId
 * @param {string} id
 * @param {{
 *   estado: string, motivo?: string | null, forma?: string | null, conversaId?: string | null,
 *   mensagemId?: string | null, formularioId?: string | null, linkId?: string | null,
 *   tentativas?: number, proximaTentativaEm?: Date | null, enviadoEm?: Date | null,
 * }} dados
 */
export function registrarResultado(tenantId, id, dados) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      UPDATE modulo_atendimento.lembretes_enviados
      SET
        estado = ${dados.estado},
        motivo = ${dados.motivo ?? null},
        forma = COALESCE(${dados.forma ?? null}, forma),
        conversa_id = COALESCE(${dados.conversaId ?? null}::uuid, conversa_id),
        mensagem_id = COALESCE(${dados.mensagemId ?? null}::uuid, mensagem_id),
        formulario_id = COALESCE(${dados.formularioId ?? null}::uuid, formulario_id),
        link_id = COALESCE(${dados.linkId ?? null}::uuid, link_id),
        tentativas = COALESCE(${dados.tentativas ?? null}::int, tentativas),
        proxima_tentativa_em = COALESCE(${dados.proximaTentativaEm ?? null}::timestamptz, proxima_tentativa_em),
        enviado_em = COALESCE(${dados.enviadoEm ?? null}::timestamptz, enviado_em),
        updated_at = CURRENT_TIMESTAMP
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${id}::uuid
    `,
  );
}

/**
 * A reserva foi cancelada ou remarcada: o que ainda não saiu deixa de sair. O que já foi enviado
 * fica como está (é histórico). `inicioDaReserva` limita ao horário antigo (remarcação).
 *
 * @param {string} tenantId
 * @param {string} reservaId
 * @param {{ motivo: string, inicioDaReserva?: Date | null }} dados
 * @returns {Promise<number>}
 */
export function cancelarLembretesDaReserva(tenantId, reservaId, { motivo, inicioDaReserva }) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      UPDATE modulo_atendimento.lembretes_enviados
      SET
        estado = ${E.CANCELADO},
        motivo = ${motivo},
        updated_at = CURRENT_TIMESTAMP
      WHERE
        tenant_id = ${tenantId}::uuid
        AND reserva_id = ${reservaId}::uuid
        AND estado IN (${E.TENTANDO}, ${E.NAO_ENVIADO})
        AND (
          ${inicioDaReserva ?? null}::timestamptz IS NULL
          OR inicio_da_reserva = ${inicioDaReserva ?? null}::timestamptz
        )
    `,
  );
}

/**
 * @param {string} tenantId
 * @param {string} id
 * @returns {Promise<LinhaDoLembrete | undefined>}
 */
export function buscarLembrete(tenantId, id) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      SELECT
        ${COLUNAS_DA_LINHA}
      FROM
        modulo_atendimento.lembretes_enviados
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${id}::uuid
    `.then(primeiro),
  );
}

/**
 * Guarda a resposta do botão (a última vale).
 *
 * @param {string} tenantId
 * @param {string} id
 * @param {string} resposta
 * @param {Date} agora
 */
export function registrarResposta(tenantId, id, resposta, agora) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      UPDATE modulo_atendimento.lembretes_enviados
      SET
        resposta = ${resposta},
        respondido_em = ${agora}::timestamptz,
        updated_at = CURRENT_TIMESTAMP
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${id}::uuid
    `,
  );
}

/**
 * Reservas que o cliente da conversa pediu para remarcar (pelo botão do lembrete) depois de `desde`.
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, desde: Date }} filtro
 * @returns {Promise<string[]>}
 */
export function listarRemarcacoesPedidas(tenantId, { conversaId, desde }) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      SELECT DISTINCT
        reserva_id::text
      FROM
        modulo_atendimento.lembretes_enviados
      WHERE
        tenant_id = ${tenantId}::uuid
        AND conversa_id = ${conversaId}::uuid
        AND resposta = ${RESPOSTAS_DO_LEMBRETE.QUER_REMARCAR}
        AND respondido_em >= ${desde}::timestamptz
    `;

    return linhas.map((linha) => linha.reserva_id);
  });
}

// ---------------------------------------------------------------------------
// Conversa da pessoa
// ---------------------------------------------------------------------------

/**
 * A conversa por onde o lembrete sai: a mais recente da pessoa em canal WhatsApp ativo, de
 * preferência a que não está resolvida.
 *
 * @param {string} tenantId
 * @param {string} pessoaId
 * @returns {Promise<{ id: string, janelaExpiraEm: Date | null } | undefined>}
 */
export function buscarConversaDaPessoa(tenantId, pessoaId) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      SELECT
        v.id::text,
        v.janela_24h_expira_em AS "janelaExpiraEm"
      FROM
        modulo_atendimento.conversas v
        JOIN modulo_atendimento.canais k ON k.tenant_id = v.tenant_id
        AND k.id = v.canal_id
      WHERE
        v.tenant_id = ${tenantId}::uuid
        AND v.lead_id = ${pessoaId}::uuid
        AND k.tipo = 'whatsapp'
        AND k.estado = 'ativo'
      ORDER BY
        (v.status = ${STATUS_DA_CONVERSA.RESOLVIDA}),
        v.ultima_mensagem_em DESC NULLS LAST,
        v.id
      LIMIT
        1
    `.then(primeiro),
  );
}

/**
 * Estado dos lembretes por reserva (tela): a linha mais nova de cada tipo.
 *
 * @param {string} tenantId
 * @param {string[]} reservaIds
 * @returns {Promise<LinhaDoLembrete[]>}
 */
export function listarEstadoPorReservas(tenantId, reservaIds) {
  return getTenantClient(
    tenantId,
    (tx) =>
      tx.$queryRaw`
        SELECT DISTINCT
          ON (reserva_id, tipo) ${COLUNAS_DA_LINHA}
        FROM
          modulo_atendimento.lembretes_enviados
        WHERE
          tenant_id = ${tenantId}::uuid
          AND reserva_id = ANY (${reservaIds}::UUID[])
        ORDER BY
          reserva_id,
          tipo,
          inicio_da_reserva DESC,
          created_at DESC
      `,
  );
}
