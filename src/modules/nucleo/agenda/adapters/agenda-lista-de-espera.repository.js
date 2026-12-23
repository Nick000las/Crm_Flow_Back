/**
 * @file ADAPTER: a lista de espera da agenda (S3-B02, AG-05; migration 0209). Toda query passa por
 * `getTenantClient` (RLS) e ainda filtra `tenant_id`. Só ids, datas e códigos: nenhum dado pessoal.
 */
import { setTimeout as esperar } from 'node:timers/promises';

import { Prisma } from '@prisma/client';

import { getTenantClient } from '#core/db/tenantClient.js';

import { ESTADOS_DA_ESPERA } from '../constants/lista-de-espera.js';

const PRIMEIRA = 0;
const primeiro = (linhas) => linhas[PRIMEIRA];

/**
 * @typedef {object} EntradaRow
 * @property {string} id
 * @property {string} pessoa_id
 * @property {string | null} conversa_id
 * @property {string | null} servico_id
 * @property {string | null} recurso_id
 * @property {string | null} unidade_id
 * @property {string} data_de  `AAAA-MM-DD`
 * @property {string} data_ate  `AAAA-MM-DD`
 * @property {string} periodo
 * @property {string} estado
 * @property {string} origem
 * @property {Date} expira_em
 * @property {number} avisos
 * @property {Date | null} ultimo_aviso_em
 * @property {Date | null} encerrada_em
 * @property {string | null} reserva_id
 * @property {Date} created_at
 * @property {string | null} [servico_nome]
 * @property {string | null} [recurso_nome]
 * @property {string | null} [unidade_nome]
 */

const COLUNAS = Prisma.sql`
  e.id::text, e.pessoa_id::text, e.conversa_id::text, e.servico_id::text, e.recurso_id::text,
  e.unidade_id::text, to_char(e.data_de, 'YYYY-MM-DD') AS data_de,
  to_char(e.data_ate, 'YYYY-MM-DD') AS data_ate, e.periodo, e.estado, e.origem, e.expira_em,
  e.avisos, e.ultimo_aviso_em, e.encerrada_em, e.reserva_id::text, e.created_at,
  srv.nome AS servico_nome, rec.nome AS recurso_nome, uni.nome AS unidade_nome
`;

const FONTE = Prisma.sql`
  modulo_agenda.lista_de_espera e
  LEFT JOIN modulo_agenda.servico srv ON srv.tenant_id = e.tenant_id AND srv.id = e.servico_id
  LEFT JOIN modulo_agenda.recurso rec ON rec.tenant_id = e.tenant_id AND rec.id = e.recurso_id
  LEFT JOIN modulo_agenda.recurso uni ON uni.tenant_id = e.tenant_id AND uni.id = e.unidade_id
`;

/**
 * A entrada pela chave de idempotência.
 *
 * @param {string} tenantId
 * @param {string} chave
 * @returns {Promise<EntradaRow | undefined>}
 */
export function buscarEntradaPorChave(tenantId, chave) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      SELECT
        ${COLUNAS}
      FROM
        ${FONTE}
      WHERE
        e.tenant_id = ${tenantId}::uuid
        AND e.chave_idempotencia = ${chave}
    `.then(primeiro),
  );
}

/**
 * A entrada pelo id.
 *
 * @param {string} tenantId
 * @param {string} entradaId
 * @returns {Promise<EntradaRow | undefined>}
 */
export function buscarEntrada(tenantId, entradaId) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      SELECT
        ${COLUNAS}
      FROM
        ${FONTE}
      WHERE
        e.tenant_id = ${tenantId}::uuid
        AND e.id = ${entradaId}::uuid
    `.then(primeiro),
  );
}

/**
 * Quantas entradas ativas a pessoa tem.
 *
 * @param {string} tenantId
 * @param {string} pessoaId
 * @returns {Promise<number>}
 */
export async function contarAtivasDaPessoa(tenantId, pessoaId) {
  const [{ total }] = await getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        count(*)::int AS total
      FROM
        modulo_agenda.lista_de_espera
      WHERE
        tenant_id = ${tenantId}::uuid
        AND pessoa_id = ${pessoaId}::uuid
        AND estado = ${ESTADOS_DA_ESPERA.AGUARDANDO}
    `,
  );

  return total;
}

/**
 * Insere a entrada. Pedido ativo igual da mesma pessoa ou chave repetida: nada é inserido e volta
 * `undefined` (quem chama lê a existente).
 *
 * @param {string} tenantId
 * @param {{
 *   pessoaId: string, conversaId: string | null, servicoId: string | null,
 *   recursoId: string | null, unidadeId: string | null, dataDe: string, dataAte: string,
 *   periodo: string, origem: string, expiraEm: Date, chave: string, criadoPorId: string | null,
 * }} dados
 * @returns {Promise<{ id: string } | undefined>}
 */
export function inserirEntrada(tenantId, dados) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      INSERT INTO
        modulo_agenda.lista_de_espera (
          tenant_id,
          pessoa_id,
          conversa_id,
          servico_id,
          recurso_id,
          unidade_id,
          data_de,
          data_ate,
          periodo,
          origem,
          expira_em,
          chave_idempotencia,
          criado_por_id
        )
      VALUES
        (
          ${tenantId}::uuid,
          ${dados.pessoaId}::uuid,
          ${dados.conversaId}::uuid,
          ${dados.servicoId}::uuid,
          ${dados.recursoId}::uuid,
          ${dados.unidadeId}::uuid,
          ${dados.dataDe}::date,
          ${dados.dataAte}::date,
          ${dados.periodo},
          ${dados.origem},
          ${dados.expiraEm}::timestamptz,
          ${dados.chave},
          ${dados.criadoPorId}::uuid
        )
      ON CONFLICT DO NOTHING
      RETURNING
        id::text
    `.then(primeiro),
  );
}

/**
 * A entrada ativa com o mesmo pedido da pessoa.
 *
 * @param {string} tenantId
 * @param {{ pessoaId: string, servicoId: string | null, recursoId: string | null,
 *   unidadeId: string | null, dataDe: string, dataAte: string, periodo: string }} pedido
 * @returns {Promise<EntradaRow | undefined>}
 */
export function buscarAtivaIgual(tenantId, pedido) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      SELECT
        ${COLUNAS}
      FROM
        ${FONTE}
      WHERE
        e.tenant_id = ${tenantId}::uuid
        AND e.pessoa_id = ${pedido.pessoaId}::uuid
        AND e.estado = ${ESTADOS_DA_ESPERA.AGUARDANDO}
        AND e.servico_id IS NOT DISTINCT FROM ${pedido.servicoId}::uuid
        AND e.recurso_id IS NOT DISTINCT FROM ${pedido.recursoId}::uuid
        AND e.unidade_id IS NOT DISTINCT FROM ${pedido.unidadeId}::uuid
        AND e.data_de = ${pedido.dataDe}::date
        AND e.data_ate = ${pedido.dataAte}::date
        AND e.periodo = ${pedido.periodo}
    `.then(primeiro),
  );
}

/**
 * As pessoas com entrada no estado pedido (ou em qualquer um), para conferir quem o papel enxerga.
 *
 * @param {string} tenantId
 * @param {string | null} estado
 * @returns {Promise<string[]>}
 */
export async function listarPessoasDasEntradas(tenantId, estado) {
  const linhas = await getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT DISTINCT
        pessoa_id::text
      FROM
        modulo_agenda.lista_de_espera
      WHERE
        tenant_id = ${tenantId}::uuid
        AND (
          ${estado}::text IS NULL
          OR estado = ${estado}
        )
    `,
  );

  return linhas.map((linha) => linha.pessoa_id);
}

/**
 * A tela da equipe: uma página das entradas das pessoas dadas, as mais novas primeiro, com o total.
 *
 * @param {string} tenantId
 * @param {{ estado: string | null, pessoaIds: string[], limite: number, deslocamento: number }} filtro
 * @returns {Promise<{ itens: EntradaRow[], total: number }>}
 */
export function listarEntradas(tenantId, { estado, pessoaIds, limite, deslocamento }) {
  return getTenantClient(tenantId, async (tx) => {
    const itens = await tx.$queryRaw`
      SELECT
        ${COLUNAS}
      FROM
        ${FONTE}
      WHERE
        e.tenant_id = ${tenantId}::uuid
        AND e.pessoa_id = ANY (${pessoaIds}::UUID[])
        AND (
          ${estado}::text IS NULL
          OR e.estado = ${estado}
        )
      ORDER BY
        e.created_at DESC,
        e.id
      LIMIT
        ${limite}
      OFFSET
        ${deslocamento}
    `;
    const [{ total }] = await tx.$queryRaw`
      SELECT
        count(*)::int AS total
      FROM
        modulo_agenda.lista_de_espera
      WHERE
        tenant_id = ${tenantId}::uuid
        AND pessoa_id = ANY (${pessoaIds}::UUID[])
        AND (
          ${estado}::text IS NULL
          OR estado = ${estado}
        )
    `;

    return { itens, total };
  });
}

/**
 * Encerra a entrada ativa (removida, atendida ou expirada). Só muda quem ainda aguarda: devolve a
 * linha mudada, ou `undefined` se já estava encerrada.
 *
 * @param {string} tenantId
 * @param {string} entradaId
 * @param {{ estado: string, em: Date, porId?: string | null, reservaId?: string | null }} mudanca
 * @returns {Promise<{ id: string } | undefined>}
 */
export function encerrarEntrada(
  tenantId,
  entradaId,
  { estado, em, porId = null, reservaId = null },
) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      UPDATE modulo_agenda.lista_de_espera
      SET
        estado = ${estado},
        encerrada_em = ${em}::timestamptz,
        encerrada_por_id = ${porId}::uuid,
        reserva_id = ${reservaId}::uuid,
        updated_at = now()
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${entradaId}::uuid
        AND estado = ${ESTADOS_DA_ESPERA.AGUARDANDO}
      RETURNING
        id::text
    `.then(primeiro),
  );
}

/**
 * Expira as entradas vencidas do tenant.
 *
 * @param {string} tenantId
 * @param {Date} agora
 * @returns {Promise<number>}  quantas expiraram
 */
export function expirarVencidas(tenantId, agora) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      UPDATE modulo_agenda.lista_de_espera
      SET
        estado = ${ESTADOS_DA_ESPERA.EXPIRADA},
        encerrada_em = ${agora}::timestamptz,
        updated_at = now()
      WHERE
        tenant_id = ${tenantId}::uuid
        AND estado = ${ESTADOS_DA_ESPERA.AGUARDANDO}
        AND expira_em <= ${agora}::timestamptz
    `,
  );
}

/**
 * As entradas ativas que aceitam a vaga, na ordem de entrada: o dia dentro do período pedido, a
 * parte do dia, o profissional (ou qualquer), a unidade (ou qualquer) e o serviço (o da vaga, um
 * que o recurso da vaga atende ou qualquer). A conferência de que o serviço cabe no horário é do
 * service.
 *
 * @param {string} tenantId
 * @param {{
 *   recursoId: string, unidadeId: string | null, servicoId: string | null, dia: string,
 *   periodo: string, excluirPessoaId: string | null, agora: Date, limite: number,
 * }} vaga
 * @returns {Promise<EntradaRow[]>}
 */
export function listarCompativeis(tenantId, vaga) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        ${COLUNAS}
      FROM
        ${FONTE}
      WHERE
        e.tenant_id = ${tenantId}::uuid
        AND e.estado = ${ESTADOS_DA_ESPERA.AGUARDANDO}
        AND e.expira_em > ${vaga.agora}::timestamptz
        AND e.data_de <= ${vaga.dia}::date
        AND e.data_ate >= ${vaga.dia}::date
        AND e.periodo IN ('qualquer', ${vaga.periodo})
        AND (
          e.recurso_id IS NULL
          OR e.recurso_id = ${vaga.recursoId}::uuid
        )
        AND (
          e.unidade_id IS NULL
          OR e.unidade_id = ${vaga.unidadeId}::uuid
          OR e.unidade_id = ${vaga.recursoId}::uuid
        )
        AND (
          ${vaga.excluirPessoaId}::uuid IS NULL
          OR e.pessoa_id <> ${vaga.excluirPessoaId}::uuid
        )
        AND (
          e.servico_id IS NULL
          OR e.servico_id = ${vaga.servicoId}::uuid
          OR EXISTS (
            SELECT
              1
            FROM
              modulo_agenda.servico_recurso sr
            WHERE
              sr.tenant_id = e.tenant_id
              AND sr.servico_id = e.servico_id
              AND sr.recurso_id = ${vaga.recursoId}::uuid
          )
        )
        AND (
          srv.id IS NULL
          OR srv.ativo
        )
      ORDER BY
        e.created_at,
        e.id
      LIMIT
        ${vaga.limite}
    `,
  );
}

/**
 * As entradas ativas da pessoa que a reserva atende (serviço, profissional e unidade compatíveis e
 * o dia dentro do período pedido).
 *
 * @param {string} tenantId
 * @param {{ pessoaId: string, recursoId: string, unidadeId: string | null,
 *   servicoId: string | null, dia: string }} reserva
 * @returns {Promise<{ id: string }[]>}
 */
export function listarAtendidasPelaReserva(tenantId, reserva) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        e.id::text
      FROM
        modulo_agenda.lista_de_espera e
      WHERE
        e.tenant_id = ${tenantId}::uuid
        AND e.pessoa_id = ${reserva.pessoaId}::uuid
        AND e.estado = ${ESTADOS_DA_ESPERA.AGUARDANDO}
        AND e.data_de <= ${reserva.dia}::date
        AND e.data_ate >= ${reserva.dia}::date
        AND (
          e.recurso_id IS NULL
          OR e.recurso_id = ${reserva.recursoId}::uuid
        )
        AND (
          e.unidade_id IS NULL
          OR e.unidade_id = ${reserva.unidadeId}::uuid
          OR e.unidade_id = ${reserva.recursoId}::uuid
        )
        AND (
          e.servico_id IS NULL
          OR e.servico_id = ${reserva.servicoId}::uuid
        )
    `,
  );
}

/**
 * Conta um aviso enviado à entrada (a tela mostra quantos e quando foi o último).
 *
 * @param {string} tenantId
 * @param {string} entradaId
 * @param {Date} em
 * @returns {Promise<number>}
 */
export function contarAviso(tenantId, entradaId, em) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      UPDATE modulo_agenda.lista_de_espera
      SET
        avisos = avisos + 1,
        ultimo_aviso_em = ${em}::timestamptz,
        updated_at = now()
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${entradaId}::uuid
    `,
  );
}

/**
 * Entradas ativas e ainda não vencidas da pessoa que vieram da página pública (o limite por
 * telefone da página, S3-B01 com S3-B02).
 *
 * @param {string} tenantId
 * @param {string} pessoaId
 * @param {string} origem
 * @param {Date} agora
 * @returns {Promise<number>}
 */
export async function contarAtivasDaPessoaPelaOrigem(tenantId, pessoaId, origem, agora) {
  const [{ total }] = await getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        count(*)::int AS total
      FROM
        modulo_agenda.lista_de_espera
      WHERE
        tenant_id = ${tenantId}::uuid
        AND pessoa_id = ${pessoaId}::uuid
        AND origem = ${origem}
        AND estado = ${ESTADOS_DA_ESPERA.AGUARDANDO}
        AND expira_em > ${agora}
    `,
  );

  return total;
}

/**
 * Roda `executar` com a trava da pessoa na lista de espera da página: dois pedidos da mesma
 * pessoa ao mesmo tempo passam um de cada vez (o limite por telefone não é furado pela corrida).
 * Tenta pegar a trava sem bloquear a conexão; sem conseguir em `tentativas`, `{ travado: false }`.
 *
 * @template T
 * @param {string} tenantId
 * @param {string} pessoaId
 * @param {{ duracaoMs: number, intervaloMs: number, tentativas: number }} tempos
 * @param {() => Promise<T>} executar
 * @returns {Promise<{ travado: true, valor: T } | { travado: false }>}
 */
export async function comTravaDaPessoaNaEspera(tenantId, pessoaId, tempos, executar) {
  const nome = `agenda.espera.pessoa:${tenantId}:${pessoaId}`;

  for (let tentativa = 0; tentativa < tempos.tentativas; tentativa += 1) {
    const resultado = await getTenantClient(
      tenantId,
      async (tx) => {
        const [{ travou }] = await tx.$queryRaw`
          SELECT
            pg_try_advisory_xact_lock(hashtextextended (${nome}, 0)) AS travou
        `;

        if (!travou) {
          return { travado: false };
        }

        return { travado: true, valor: await executar() };
      },
      { timeout: tempos.duracaoMs },
    );

    if (resultado.travado) {
      return /** @type {{ travado: true, valor: T }} */ (resultado);
    }

    await esperar(tempos.intervaloMs);
  }

  return { travado: false };
}
