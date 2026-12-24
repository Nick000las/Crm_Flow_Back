/**
 * @file Fragmento SQL da pontuação de leads (M14): a soma das regras, sobre `l` (leads).
 */
import { Prisma } from '@prisma/client';

/**
 * @param {{ condicoes: Prisma.Sql[], pontos: number }[]} parcelas  sem condição, a regra vale
 *   para todo lead
 * @returns {Prisma.Sql}
 */
export function somaDasRegrasSql(parcelas) {
  const somas = parcelas.map(({ condicoes, pontos }) => {
    const casa = condicoes.length > 0 ? Prisma.join(condicoes, ' AND ') : Prisma.sql`TRUE`;

    return Prisma.sql`CASE WHEN ${casa} THEN ${pontos}::int ELSE 0 END`;
  });

  return somas.length > 0 ? Prisma.join(somas, ' + ') : Prisma.sql`0`;
}
