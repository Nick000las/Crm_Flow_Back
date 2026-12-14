/**
 * @file Repositório da fila dos e-mails da plataforma (M6): `public.emails_plataforma`,
 * global, só pelo admin.
 */
import { Prisma } from '@prisma/client';

import { getAdminClient } from '#core/db/tenantClient.js';

import { ESTADO_EMAIL } from './constants.js';

/**
 * @typedef {{
 *   chave: string, para: string, assunto: string, texto: string,
 *   botao?: { url: string, rotulo: string } | null, rodape?: string | null,
 *   descadastroUrl?: string | null,
 * }} EmailNaFila
 *
 * @typedef {{
 *   id: string, chave: string, para: string, assunto: string, texto: string,
 *   botao_url: string | null, botao_rotulo: string | null, rodape: string | null,
 *   descadastro_url: string | null, tentativas: number,
 * }} LinhaEmail
 */

/**
 * Insere os que ainda não estão na fila (a chave é a dedup).
 *
 * @param {EmailNaFila[]} emails
 * @param {Date} agora
 * @param {Prisma.TransactionClient} [tx]  a transação de quem enfileira, se houver
 * @returns {Promise<number>} quantos entraram
 */
export function inserirEmails(emails, agora, tx) {
  const valores = emails.map(
    (email) => Prisma.sql`(
      ${email.chave}, ${email.para}, ${email.assunto}, ${email.texto},
      ${email.botao?.url ?? null}, ${email.botao?.rotulo ?? null}, ${email.rodape ?? null},
      ${email.descadastroUrl ?? null}, ${agora}
    )`,
  );

  return (tx ?? getAdminClient()).$executeRaw`
    INSERT INTO
      public.emails_plataforma (
        chave,
        para,
        assunto,
        texto,
        botao_url,
        botao_rotulo,
        rodape,
        descadastro_url,
        proxima_tentativa_em
      )
    VALUES
      ${Prisma.join(valores)}
    ON CONFLICT (chave) DO NOTHING
  `;
}

/**
 * Reserva um lote de pendentes vencidos: a reserva empurra a próxima tentativa
 * para `reservaAte`, e o `SKIP LOCKED` faz dois processadores pegarem lotes
 * diferentes. Se o processador cair, a linha volta sozinha depois da reserva.
 *
 * @param {{ agora: Date, reservaAte: Date, lote: number, prefixoDaChave?: string }} pedido
 * @returns {Promise<LinhaEmail[]>}
 */
export function reservarPendentes({ agora, reservaAte, lote, prefixoDaChave = '' }) {
  return getAdminClient().$queryRaw`
    UPDATE public.emails_plataforma e
    SET
      proxima_tentativa_em = ${reservaAte}
    WHERE
      e.id IN (
        SELECT
          id
        FROM
          public.emails_plataforma
        WHERE
          estado = ${ESTADO_EMAIL.PENDENTE}
          AND proxima_tentativa_em <= ${agora}
          AND starts_with(chave, ${prefixoDaChave})
        ORDER BY
          proxima_tentativa_em
        LIMIT
          ${lote}
        FOR UPDATE
          SKIP LOCKED
      )
    RETURNING
      e.id::text,
      e.chave,
      e.para,
      e.assunto,
      e.texto,
      e.botao_url,
      e.botao_rotulo,
      e.rodape,
      e.descadastro_url,
      e.tentativas
  `;
}

/**
 * @param {string} id
 * @param {Date} agora
 */
export function marcarEnviado(id, agora) {
  return getAdminClient().$executeRaw`
    UPDATE public.emails_plataforma
    SET
      estado = ${ESTADO_EMAIL.ENVIADO},
      tentativas = tentativas + 1,
      enviado_em = ${agora},
      erro = NULL
    WHERE
      id = ${id}::uuid
  `;
}

/**
 * Falhou: volta para a fila em `proximaEm`, ou desiste (`falhou`) sem ela.
 *
 * @param {string} id
 * @param {{ erro: string, proximaEm: Date | null }} falha
 */
export function marcarFalha(id, { erro, proximaEm }) {
  return getAdminClient().$executeRaw`
    UPDATE public.emails_plataforma
    SET
      tentativas = tentativas + 1,
      erro = ${erro},
      estado = ${proximaEm ? ESTADO_EMAIL.PENDENTE : ESTADO_EMAIL.FALHOU},
      proxima_tentativa_em = COALESCE(${proximaEm}::timestamptz, proxima_tentativa_em)
    WHERE
      id = ${id}::uuid
  `;
}

/**
 * Quantos e-mails com a chave começando assim entraram na fila desde `desde`
 * (todos, se omitido), em qualquer estado.
 *
 * @param {{ prefixoDaChave: string, desde?: Date }} filtro
 * @returns {Promise<number>}
 */
export async function contarEmails({ prefixoDaChave, desde = new Date(0) }) {
  const [{ total }] = await getAdminClient().$queryRaw`
    SELECT
      count(*)::int AS total
    FROM
      public.emails_plataforma
    WHERE
      starts_with(chave, ${prefixoDaChave})
      AND criado_em >= ${desde}
  `;

  return total;
}

/**
 * Apaga enviados e falhos mais velhos que `limite` (têm e-mail de pessoa).
 *
 * @param {Date} limite
 * @returns {Promise<number>}
 */
export function apagarEmailsAntigos(limite) {
  return getAdminClient().$executeRaw`
    DELETE FROM public.emails_plataforma
    WHERE
      estado <> ${ESTADO_EMAIL.PENDENTE}
      AND COALESCE(enviado_em, criado_em) < ${limite}
  `;
}
