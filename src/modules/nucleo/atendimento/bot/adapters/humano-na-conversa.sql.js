/**
 * @file Fragmentos SQL do bot na conversa (S1-D07, migration 0083), comuns à rodada do bot e à
 * rota do estado: humano na conversa depois da última devolução, transbordo pendente e o modo
 * em vigor (pausa vencida volta ao modo de antes). Supõem a conversa com o apelido `v`.
 */
import { Prisma } from '@prisma/client';

/**
 * Uma pessoa respondeu depois da última devolução ao bot: saída manual, ou template enviado por
 * uma pessoa (`usuario_id` preenchido). A saída da IA (aprovação de rascunho incluída) e a
 * automática não contam.
 */
export const SAIDA_HUMANA_DEPOIS_DA_DEVOLUCAO = Prisma.sql`
  EXISTS (
    SELECT
      1
    FROM
      modulo_atendimento.mensagens s
    WHERE
      s.tenant_id = v.tenant_id
      AND s.conversa_id = v.id
      AND s.direcao = 'saida'
      AND (
        s.tipo_envio = 'manual'
        OR (
          s.tipo_envio = 'template_hsm'
          AND s.usuario_id IS NOT NULL
        )
      )
      AND (
        v.bot_devolvido_em IS NULL
        OR s.created_at > v.bot_devolvido_em
      )
  )
`;

/**
 * A conversa aguarda humano (S1-D04), ou a última rodada decidida depois da devolução
 * transbordou (se o gancho do transbordo falhou, o bot continua calado).
 */
export const TRANSBORDO_PENDENTE = Prisma.sql`
  (
    v.aguardando_humano_desde IS NOT NULL
    OR COALESCE(
      (
        SELECT
          r.decisao = 'transbordar'
        FROM
          modulo_atendimento.rodadas_bot r
        WHERE
          r.tenant_id = v.tenant_id
          AND r.conversa_id = v.id
          AND r.decisao IS NOT NULL
          -- Modo observação (S2-A08): o transbordo que o bot faria não aconteceu.
          AND r.entrega IS DISTINCT FROM 'observacao'
          AND (
            v.bot_devolvido_em IS NULL
            OR r.created_at > v.bot_devolvido_em
          )
        ORDER BY
          r.created_at DESC,
          r.id DESC
        LIMIT
          1
      ),
      FALSE
    )
  )
`;

/** O modo em vigor: a pausa com prazo vencido já vale como o modo de antes. */
export const MODO_IA_EM_VIGOR = Prisma.sql`
  CASE
    WHEN v.bot_pausado_ate IS NOT NULL
    AND v.bot_pausado_ate <= CURRENT_TIMESTAMP THEN v.modo_ia_antes_da_pausa
    ELSE v.modo_ia
  END
`;
