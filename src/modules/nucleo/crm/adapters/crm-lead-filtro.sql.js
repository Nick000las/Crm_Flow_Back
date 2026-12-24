/**
 * @file Subconsultas do filtro de pessoas, sobre `l` (a leitura do lead).
 */
import { Prisma } from '@prisma/client';

/**
 * Sem responsável: ninguém, ou um usuário desativado.
 *
 * @param {Prisma.Sql} colunaResponsavel  texto fixo do código
 */
export const semResponsavelSql = (colunaResponsavel) =>
  Prisma.sql`NOT EXISTS (SELECT 1 FROM usuarios u WHERE u.tenant_id = l.tenant_id AND u.id = ${colunaResponsavel} AND u.ativo)`;
