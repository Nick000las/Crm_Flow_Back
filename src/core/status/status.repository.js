/**
 * @file REPOSITORY da página de status (M4, migration 0112): checagens por minuto,
 * incidentes com a linha do tempo, histórico agregado e inscrições. Tabelas globais: tudo
 * pelo admin.
 */
import { Prisma } from '@prisma/client';

import { getAdminClient } from '#core/db/tenantClient.js';

import {
  DETALHE_FALHA,
  ESTADO_INCIDENTE,
  ESTADO_MANUTENCAO,
  GRAVIDADE,
  TIPO_INCIDENTE,
} from './constants.js';

/**
 * @typedef {{ componente: string, minuto: Date, estado: string, latenciaMs: number | null, detalhe: string | null }} Checagem
 *
 * @typedef {{
 *   id: string, tipo: string, titulo: string, impacto: string, estado: string,
 *   componentes: string[], inicio_previsto: Date | null, fim_previsto: Date | null,
 *   criado_em: Date, resolvido_em: Date | null,
 * }} LinhaIncidente
 *
 * @typedef {{ id: string, incidente_id: string, estado: string, mensagem: string, criado_em: Date }} LinhaAtualizacao
 */

const COLUNAS_INCIDENTE = Prisma.raw(`
  id::text, tipo, titulo, impacto, estado, componentes, inicio_previsto, fim_previsto,
  criado_em, resolvido_em
`);

const ESTADOS_FINAIS = [ESTADO_INCIDENTE.RESOLVIDO, ESTADO_MANUTENCAO.CONCLUIDA];

const prisma = () => getAdminClient();

/**
 * Grava as checagens do minuto. Duas instâncias do job no mesmo minuto: a
 * segunda cai no `ON CONFLICT` e não grava nada.
 *
 * @param {Checagem[]} linhas
 * @returns {Promise<number>} quantas entraram
 */
export function inserirChecagens(linhas) {
  if (linhas.length === 0) {
    return Promise.resolve(0);
  }

  const valores = linhas.map(
    (linha) =>
      Prisma.sql`(${linha.componente}, ${linha.minuto}, ${linha.estado}, ${linha.latenciaMs}::int, ${linha.detalhe})`,
  );

  return prisma().$executeRaw`
    INSERT INTO
      public.status_checagens (componente, minuto, estado, latencia_ms, detalhe)
    VALUES
      ${Prisma.join(valores)}
    ON CONFLICT (componente, minuto) DO NOTHING
  `;
}

/**
 * Falhas seguidas imediatamente antes de `minuto`, por componente, olhando
 * só os `janela` minutos anteriores (um buraco no job zera a sequência).
 *
 * @param {Date} minuto
 * @param {number} janela
 * @returns {Promise<Record<string, number>>}
 */
export async function falhasAnteriores(minuto, janela) {
  const linhas = await prisma().$queryRaw`
    SELECT
      componente,
      detalhe,
      minuto
    FROM
      public.status_checagens
    WHERE
      minuto < ${minuto}
      AND minuto >= ${minuto}::timestamptz - make_interval(mins => ${janela}::int)
    ORDER BY
      componente,
      minuto DESC
  `;
  /** @type {Record<string, number>} */
  const falhas = {};
  /** @type {Set<string>} */
  const interrompidos = new Set();

  for (const { componente, detalhe } of linhas) {
    falhas[componente] ??= 0;

    if (interrompidos.has(componente)) {
      continue;
    }

    if (detalhe?.startsWith(DETALHE_FALHA)) {
      falhas[componente] += 1;
    } else {
      interrompidos.add(componente);
    }
  }

  return falhas;
}

/**
 * A checagem mais recente de cada componente.
 *
 * @returns {Promise<Checagem[]>}
 */
export function ultimasChecagens() {
  return prisma().$queryRaw`
    SELECT DISTINCT
      ON (componente) componente,
      minuto,
      estado,
      latencia_ms AS "latenciaMs",
      detalhe
    FROM
      public.status_checagens
    ORDER BY
      componente,
      minuto DESC
  `;
}

/**
 * Incidente (ou manutenção) com a primeira linha do tempo, numa transação.
 *
 * @param {{
 *   tipo: string, titulo: string, impacto: string, estado: string, componentes: string[],
 *   inicioPrevisto: Date | null, fimPrevisto: Date | null, mensagem: string, autorId: string,
 * }} dados
 * @returns {Promise<string>} o id
 */
export function inserirIncidente(dados) {
  return prisma().$transaction(async (tx) => {
    const [{ id }] = await tx.$queryRaw`
      INSERT INTO
        public.status_incidentes (
          tipo,
          titulo,
          impacto,
          estado,
          componentes,
          inicio_previsto,
          fim_previsto,
          criado_por
        )
      VALUES
        (
          ${dados.tipo},
          ${dados.titulo},
          ${dados.impacto},
          ${dados.estado},
          ${dados.componentes}::TEXT[],
          ${dados.inicioPrevisto},
          ${dados.fimPrevisto},
          ${dados.autorId}::uuid
        )
      RETURNING
        id::text
    `;

    await tx.$executeRaw`
      INSERT INTO
        public.status_atualizacoes (incidente_id, estado, mensagem, criado_por)
      VALUES
        (${id}::uuid, ${dados.estado}, ${dados.mensagem}, ${dados.autorId}::uuid)
    `;

    return id;
  });
}

/**
 * Novo estado com a mensagem na linha do tempo. Estado final (resolvido,
 * concluída) grava `resolvido_em`; voltar a um estado aberto o limpa.
 *
 * @param {string} id
 * @param {{ estado: string, mensagem: string, impacto?: string, autorId: string }} mudanca
 */
export function atualizarIncidenteNoBanco(id, { estado, mensagem, impacto, autorId }) {
  return prisma().$transaction(async (tx) => {
    await tx.$executeRaw`
      UPDATE public.status_incidentes
      SET
        estado = ${estado},
        impacto = COALESCE(${impacto ?? null}, impacto),
        resolvido_em = CASE
          WHEN ${estado} = ANY (${ESTADOS_FINAIS}::TEXT[]) THEN COALESCE(resolvido_em, now())
          ELSE NULL
        END
      WHERE
        id = ${id}::uuid
    `;

    await tx.$executeRaw`
      INSERT INTO
        public.status_atualizacoes (incidente_id, estado, mensagem, criado_por)
      VALUES
        (${id}::uuid, ${estado}, ${mensagem}, ${autorId}::uuid)
    `;
  });
}

/**
 * @param {Prisma.Sql} onde
 * @param {number} limite
 * @returns {Promise<LinhaIncidente[]>}
 */
function listarIncidentes(onde, limite) {
  return prisma().$queryRaw`
    SELECT
      ${COLUNAS_INCIDENTE}
    FROM
      public.status_incidentes
    WHERE
      ${onde}
    ORDER BY
      criado_em DESC
    LIMIT
      ${limite}
  `;
}

/**
 * Abertos: incidentes não resolvidos e manutenções não concluídas.
 *
 * @param {number} limite
 * @param {Date} agora
 */
export function listarIncidentesAbertos(limite, agora) {
  // A manutenção que passou do fim previsto já está concluída (sem gravar):
  // fica de fora, para não ocupar o limite no lugar de um incidente aberto.
  return listarIncidentes(
    Prisma.sql`resolvido_em IS NULL AND (fim_previsto IS NULL OR fim_previsto > ${agora})`,
    limite,
  );
}

/**
 * Criados nos últimos `dias` (abertos ou não).
 *
 * @param {number} dias
 * @param {number} limite
 */
export function listarIncidentesRecentes(dias, limite) {
  return listarIncidentes(
    Prisma.sql`criado_em >= now() - make_interval(days => ${dias}::int)`,
    limite,
  );
}

/**
 * @param {string} id
 * @returns {Promise<LinhaIncidente | null>}
 */
export async function buscarIncidente(id) {
  const [linha] = await listarIncidentes(Prisma.sql`id = ${id}::uuid`, 1);

  return linha ?? null;
}

/**
 * Linha do tempo de cada incidente, da mais antiga para a mais recente.
 *
 * @param {string[]} ids
 * @returns {Promise<LinhaAtualizacao[]>}
 */
export function listarAtualizacoes(ids) {
  if (ids.length === 0) {
    return Promise.resolve([]);
  }

  return prisma().$queryRaw`
    SELECT
      id::text,
      incidente_id::text,
      estado,
      mensagem,
      criado_em
    FROM
      public.status_atualizacoes
    WHERE
      incidente_id = ANY (${ids}::UUID[])
    ORDER BY
      criado_em,
      id
  `;
}

/**
 * Minutos por componente e dia civil (no fuso da plataforma) desde `desde`:
 * medidos, operacionais, em manutenção e o pior estado.
 *
 * @param {Date} desde
 * @param {string} fuso
 * @returns {Promise<{ componente: string, dia: string, medidos: number, operacionais: number, manutencao: number, pior: string }[]>}
 */
export function agregarHistorico(desde, fuso) {
  return prisma().$queryRaw`
    SELECT
      componente,
      to_char((minuto AT TIME ZONE ${fuso})::date, 'YYYY-MM-DD') AS dia,
      count(*)::int AS medidos,
      count(*) FILTER (
        WHERE
          estado = 'operacional'
      )::int AS operacionais,
      count(*) FILTER (
        WHERE
          estado = 'manutencao'
      )::int AS manutencao,
      (${GRAVIDADE}::TEXT[]) [max(array_position(${GRAVIDADE}::TEXT[], estado))] AS pior
    FROM
      public.status_checagens
    WHERE
      minuto >= ${desde}
    GROUP BY
      1,
      2
  `;
}

/**
 * Inscrição ativa do e-mail (nova ou a que já existia), com a confirmação.
 *
 * @param {string} email  já em minúsculas
 * @returns {Promise<{ id: string, confirmado_em: Date | null }>}
 */
export async function inserirInscricao(email) {
  // Um passo só: o `DO UPDATE` sem efeito devolve a linha que já existia (com
  // `DO NOTHING` + SELECT, um cancelamento no meio deixava o SELECT vazio).
  const [linha] = await prisma().$queryRaw`
    INSERT INTO
      public.status_inscricoes (email)
    VALUES
      (${email})
    ON CONFLICT (email)
    WHERE
      cancelado_em IS NULL DO UPDATE
    SET
      email = excluded.email
    RETURNING
      id::text,
      confirmado_em
  `;

  return linha;
}

/**
 * Confirma (a data da primeira confirmação fica).
 *
 * @param {string} id
 * @returns {Promise<number>} 1 se a inscrição está ativa e confirmada
 */
export function confirmarInscricaoNoBanco(id) {
  return prisma().$executeRaw`
    UPDATE public.status_inscricoes
    SET
      confirmado_em = COALESCE(confirmado_em, now())
    WHERE
      id = ${id}::uuid
      AND cancelado_em IS NULL
  `;
}

/**
 * @param {string} id
 * @returns {Promise<number>} 1 se cancelou
 */
export function cancelarInscricaoNoBanco(id) {
  return prisma().$executeRaw`
    UPDATE public.status_inscricoes
    SET
      cancelado_em = now()
    WHERE
      id = ${id}::uuid
      AND cancelado_em IS NULL
  `;
}

/**
 * Quem recebe aviso: confirmou e não cancelou.
 *
 * @returns {Promise<{ id: string, email: string }[]>}
 */
export function listarInscritosConfirmados() {
  return prisma().$queryRaw`
    SELECT
      id::text,
      email
    FROM
      public.status_inscricoes
    WHERE
      confirmado_em IS NOT NULL
      AND cancelado_em IS NULL
  `;
}

/**
 * Manutenções agendadas que já entraram na janela (o estado gravado ainda é
 * `agendada`: a página anda pelo relógio).
 *
 * @param {Date} agora
 * @param {number} limite
 * @param {string[]} [ids]  só estas (o resto do banco fica de fora)
 */
export function listarManutencoesIniciadas(agora, limite, ids) {
  const soEstes = ids ? Prisma.sql`AND id = ANY (${ids}::uuid[])` : Prisma.empty;

  return listarIncidentes(
    Prisma.sql`tipo = ${TIPO_INCIDENTE.MANUTENCAO} AND estado = ${ESTADO_MANUTENCAO.AGENDADA}
      AND inicio_previsto <= ${agora} AND fim_previsto > ${agora} ${soEstes}`,
    limite,
  );
}

/**
 * Apaga checagens mais velhas que `dias`.
 *
 * @param {number} dias
 */
export function purgarChecagensAntigas(dias) {
  return prisma().$executeRaw`
    DELETE FROM public.status_checagens
    WHERE
      minuto < now() - make_interval(days => ${dias}::int)
  `;
}
