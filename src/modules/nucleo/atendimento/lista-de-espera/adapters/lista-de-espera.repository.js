/**
 * @file ADAPTER: as tabelas dos avisos da lista de espera (migration 0209, S3-B02): a configuração
 * do dono, as vagas liberadas e os avisos (que são também a trava de "nunca avisar duas vezes").
 * Toda query passa por `getTenantClient` (RLS) e ainda filtra `tenant_id`; só a varredura do worker
 * (lista tenants) usa o cliente administrativo. Só ids, códigos e instantes.
 */
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { STATUS_DA_CONVERSA } from '#modules/nucleo/atendimento/constants.js';

import { ESTADOS_DA_VAGA, ESTADOS_DO_AVISO } from '../constants.js';

const PRIMEIRA = 0;
const primeiro = (linhas) => linhas[PRIMEIRA];

/**
 * @typedef {object} VagaRow
 * @property {string} id
 * @property {string} reserva_id
 * @property {string} recurso_id
 * @property {string | null} servico_id
 * @property {string | null} pessoa_id
 * @property {Date} inicio
 * @property {Date} fim
 * @property {string} estado
 * @property {string | null} motivo
 * @property {number} rodadas
 * @property {Date} proxima_rodada_em
 */

/**
 * @param {string} tenantId
 * @returns {Promise<any>}
 */
export function lerConfiguracao(tenantId) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      SELECT
        avisos_ativos,
        lote,
        janela_resposta_minutos,
        validade_dias,
        template,
        configurado_por_id::text
      FROM
        modulo_atendimento.lista_de_espera_config
      WHERE
        tenant_id = ${tenantId}::uuid
    `.then(primeiro),
  );
}

/**
 * Grava a configuração inteira (upsert).
 *
 * @param {string} tenantId
 * @param {{ avisosAtivos: boolean, lote: number, janelaRespostaMinutos: number,
 *   validadeDias: number, template: object | null, usuarioId: string }} dados
 */
export function gravarConfiguracao(tenantId, dados) {
  const template = dados.template ? JSON.stringify(dados.template) : null;

  return getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      INSERT INTO
        modulo_atendimento.lista_de_espera_config (
          tenant_id,
          avisos_ativos,
          lote,
          janela_resposta_minutos,
          validade_dias,
          template,
          configurado_por_id
        )
      VALUES
        (
          ${tenantId}::uuid,
          ${dados.avisosAtivos},
          ${dados.lote},
          ${dados.janelaRespostaMinutos},
          ${dados.validadeDias},
          ${template}::jsonb,
          ${dados.usuarioId}::uuid
        )
      ON CONFLICT (tenant_id) DO UPDATE
      SET
        avisos_ativos = excluded.avisos_ativos,
        lote = excluded.lote,
        janela_resposta_minutos = excluded.janela_resposta_minutos,
        validade_dias = excluded.validade_dias,
        template = excluded.template,
        configurado_por_id = excluded.configurado_por_id,
        updated_at = now()
    `,
  );
}

/**
 * Registra o horário liberado. O mesmo evento duas vezes (mesma reserva e horário) não cria outra
 * vaga: volta `undefined`.
 *
 * @param {string} tenantId
 * @param {{ reservaId: string, recursoId: string, servicoId: string | null,
 *   pessoaId: string | null, inicio: Date, fim: Date, agora: Date }} vaga
 * @returns {Promise<{ id: string } | undefined>}
 */
export function inserirVaga(tenantId, vaga) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      INSERT INTO
        modulo_atendimento.lista_de_espera_vagas (
          tenant_id,
          reserva_id,
          recurso_id,
          servico_id,
          pessoa_id,
          inicio,
          fim,
          proxima_rodada_em
        )
      VALUES
        (
          ${tenantId}::uuid,
          ${vaga.reservaId}::uuid,
          ${vaga.recursoId}::uuid,
          ${vaga.servicoId}::uuid,
          ${vaga.pessoaId}::uuid,
          ${vaga.inicio}::timestamptz,
          ${vaga.fim}::timestamptz,
          ${vaga.agora}::timestamptz
        )
      ON CONFLICT DO NOTHING
      RETURNING
        id::text
    `.then(primeiro),
  );
}

/**
 * Tenants (todos, cliente administrativo: é job) com vaga aberta na hora da rodada. Só ids.
 *
 * @param {Date} agora
 * @returns {Promise<string[]>}
 */
export async function tenantsComVagaNaHora(agora) {
  const linhas = await getAdminClient().$queryRaw`
    SELECT DISTINCT
      tenant_id::text
    FROM
      modulo_atendimento.lista_de_espera_vagas
    WHERE
      estado = ${ESTADOS_DA_VAGA.ABERTA}
      AND proxima_rodada_em <= ${agora}::timestamptz
  `;

  return linhas.map((linha) => linha.tenant_id);
}

/**
 * As vagas abertas do tenant na hora da rodada, as que começam antes primeiro.
 *
 * @param {string} tenantId
 * @param {{ agora: Date, limite: number }} filtro
 * @returns {Promise<{ id: string }[]>}
 */
export function listarVagasNaHora(tenantId, { agora, limite }) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        id::text
      FROM
        modulo_atendimento.lista_de_espera_vagas
      WHERE
        tenant_id = ${tenantId}::uuid
        AND estado = ${ESTADOS_DA_VAGA.ABERTA}
        AND proxima_rodada_em <= ${agora}::timestamptz
        AND (
          posse_ate IS NULL
          OR posse_ate <= ${agora}::timestamptz
        )
      ORDER BY
        inicio,
        id
      LIMIT
        ${limite}
    `,
  );
}

/**
 * Pega a vaga para a rodada (posse atômica): só a aberta, na hora e sem posse viva. Quem não
 * consegue recebe `undefined` e não faz nada.
 *
 * @param {string} tenantId
 * @param {string} vagaId
 * @param {{ agora: Date, posseAte: Date }} posse
 * @returns {Promise<VagaRow | undefined>}
 */
export function pegarVaga(tenantId, vagaId, { agora, posseAte }) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      UPDATE modulo_atendimento.lista_de_espera_vagas
      SET
        posse_ate = ${posseAte}::timestamptz,
        updated_at = now()
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${vagaId}::uuid
        AND estado = ${ESTADOS_DA_VAGA.ABERTA}
        AND proxima_rodada_em <= ${agora}::timestamptz
        AND (
          posse_ate IS NULL
          OR posse_ate <= ${agora}::timestamptz
        )
      RETURNING
        id::text,
        reserva_id::text,
        recurso_id::text,
        servico_id::text,
        pessoa_id::text,
        inicio,
        fim,
        estado,
        motivo,
        rodadas,
        proxima_rodada_em
    `.then(primeiro),
  );
}

/**
 * Solta a vaga para a próxima rodada.
 *
 * @param {string} tenantId
 * @param {string} vagaId
 * @param {{ proximaRodadaEm: Date, rodadas?: number | null }} mudanca
 */
export function soltarVaga(tenantId, vagaId, { proximaRodadaEm, rodadas = null }) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      UPDATE modulo_atendimento.lista_de_espera_vagas
      SET
        posse_ate = NULL,
        proxima_rodada_em = ${proximaRodadaEm}::timestamptz,
        rodadas = COALESCE(${rodadas}::int, rodadas),
        updated_at = now()
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${vagaId}::uuid
    `,
  );
}

/**
 * Encerra a vaga e libera as pessoas que esperavam resposta dela.
 *
 * @param {string} tenantId
 * @param {string} vagaId
 * @param {{ motivo: string, em: Date }} mudanca
 */
export function encerrarVaga(tenantId, vagaId, { motivo, em }) {
  return getTenantClient(tenantId, async (tx) => {
    await tx.$executeRaw`
      UPDATE modulo_atendimento.lista_de_espera_vagas
      SET
        estado = ${ESTADOS_DA_VAGA.ENCERRADA},
        motivo = ${motivo},
        encerrada_em = ${em}::timestamptz,
        posse_ate = NULL,
        updated_at = now()
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${vagaId}::uuid
        AND estado = ${ESTADOS_DA_VAGA.ABERTA}
    `;

    await tx.$executeRaw`
      UPDATE modulo_atendimento.lista_de_espera_avisos
      SET
        pendente = FALSE,
        updated_at = now()
      WHERE
        tenant_id = ${tenantId}::uuid
        AND vaga_id = ${vagaId}::uuid
        AND pendente
    `;
  });
}

/**
 * Libera as pessoas cuja janela de resposta acabou (e o aviso que ficou preso em `tentando`).
 *
 * @param {string} tenantId
 * @param {{ agora: Date, tentandoAntesDe: Date }} filtro
 */
export function liberarPendentesVencidos(tenantId, { agora, tentandoAntesDe }) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      UPDATE modulo_atendimento.lista_de_espera_avisos
      SET
        pendente = FALSE,
        updated_at = now()
      WHERE
        tenant_id = ${tenantId}::uuid
        AND pendente
        AND (
          (
            estado = ${ESTADOS_DO_AVISO.ENVIADO}
            AND responder_ate <= ${agora}::timestamptz
          )
          OR (
            estado = ${ESTADOS_DO_AVISO.TENTANDO}
            AND updated_at <= ${tentandoAntesDe}::timestamptz
          )
          OR estado IN (${ESTADOS_DO_AVISO.NAO_ENVIADO}, ${ESTADOS_DO_AVISO.FALHOU})
        )
    `,
  );
}

/**
 * A trava do aviso: uma linha por vaga e entrada, por vaga e pessoa, e uma pendente por pessoa.
 * Qualquer uma delas já existindo: nada é inserido e volta `undefined`.
 *
 * @param {string} tenantId
 * @param {{ vagaId: string, entradaId: string, pessoaId: string, rodada: number }} aviso
 * @returns {Promise<{ id: string } | undefined>}
 */
export function inserirAviso(tenantId, aviso) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      INSERT INTO
        modulo_atendimento.lista_de_espera_avisos (tenant_id, vaga_id, entrada_id, pessoa_id, rodada)
      VALUES
        (${tenantId}::uuid, ${aviso.vagaId}::uuid, ${aviso.entradaId}::uuid, ${aviso.pessoaId}::uuid, ${aviso.rodada})
      ON CONFLICT DO NOTHING
      RETURNING
        id::text
    `.then(primeiro),
  );
}

/**
 * A pessoa já foi avisada desta vaga (por qualquer entrada)?
 *
 * @param {string} tenantId
 * @param {{ vagaId: string, pessoaId: string }} filtro
 */
export async function pessoaJaAvisadaDaVaga(tenantId, { vagaId, pessoaId }) {
  const linha = await getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      SELECT
        1 AS existe
      FROM
        modulo_atendimento.lista_de_espera_avisos
      WHERE
        tenant_id = ${tenantId}::uuid
        AND vaga_id = ${vagaId}::uuid
        AND pessoa_id = ${pessoaId}::uuid
    `.then(primeiro),
  );

  return Boolean(linha);
}

/**
 * Grava o desfecho do aviso. Só o enviado segue pendente (até `responder_ate`).
 *
 * @param {string} tenantId
 * @param {string} avisoId
 * @param {{ estado: string, motivo?: string | null, forma?: string | null,
 *   conversaId?: string | null, mensagemId?: string | null, responderAte?: Date | null,
 *   enviadoEm?: Date | null }} resultado
 */
export function registrarResultadoDoAviso(tenantId, avisoId, resultado) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      UPDATE modulo_atendimento.lista_de_espera_avisos
      SET
        estado = ${resultado.estado},
        motivo = ${resultado.motivo ?? null},
        forma = ${resultado.forma ?? null},
        conversa_id = ${resultado.conversaId ?? null}::uuid,
        mensagem_id = ${resultado.mensagemId ?? null}::uuid,
        responder_ate = ${resultado.responderAte ?? null}::timestamptz,
        enviado_em = ${resultado.enviadoEm ?? null}::timestamptz,
        pendente = ${resultado.estado === ESTADOS_DO_AVISO.ENVIADO},
        updated_at = now()
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${avisoId}::uuid
    `,
  );
}

/**
 * A conversa de WhatsApp ativa da pessoa (a aberta antes da resolvida, a mais recente primeiro).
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
 * O tenant tem um canal de WhatsApp ativo? Sem ele, nenhum aviso da lista de espera sai.
 *
 * @param {string} tenantId
 * @returns {Promise<boolean>}
 */
export function haCanalWhatsappAtivo(tenantId) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      SELECT
        EXISTS (
          SELECT
            1
          FROM
            modulo_atendimento.canais
          WHERE
            tenant_id = ${tenantId}::uuid
            AND tipo = 'whatsapp'
            AND estado = 'ativo'
        ) AS existe
    `.then((linhas) => Boolean(primeiro(linhas)?.existe)),
  );
}
