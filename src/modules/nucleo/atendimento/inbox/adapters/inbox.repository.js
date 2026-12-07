/**
 * @file ADAPTER: leituras do inbox (S1-E01) pela RLS do tenant: a lista de conversas com o
 * contato, o responsável e a última mensagem; o cabeçalho de uma conversa; e as mensagens da
 * conversa com a mídia (só metadados do C5) e a citação. Só lê. Quem pode ver o quê (EQP-06) é
 * decidido no service, que passa o recorte pronto.
 * @layer repository
 */
import { Prisma } from '@prisma/client';

import { getTenantClient } from '#core/db/tenantClient.js';

/**
 * Recorte pelo responsável, já decidido pelo service: `todos`, ou a união de "atribuídas a
 * `usuarioId`" e "sem dono".
 *
 * @typedef {{ todos: boolean, usuarioId: string | null, semDono: boolean }} RecorteDeResponsavel
 *
 * @typedef {{ em: string, id: string }} Posicao  o cursor já lido
 */

/** Instante com microssegundos, sem fuso: o valor do cursor. */
const FORMATO_DO_CURSOR = 'YYYY-MM-DD"T"HH24:MI:SS.US';

/**
 * As colunas da conversa no inbox: conversa, canal, contato, responsável e a última mensagem
 * (pelo índice `(tenant_id, conversa_id, created_at)` das mensagens).
 *
 * @param {number} tamanhoDoResumo
 */
function conversaDoInbox(tamanhoDoResumo) {
  return Prisma.sql`
    SELECT
      v.id::text AS id,
      v.status,
      v.modo_ia AS "modoIa",
      v.canal_id::text AS "canalId",
      ca.nome AS "canalNome",
      ca.tipo AS "canalTipo",
      v.contato_id::text AS "contatoId",
      c.nome_perfil AS "nomePerfil",
      c.identificador_externo AS "identificadorExterno",
      v.lead_id::text AS "pessoaId",
      v.usuario_atribuido_id::text AS "responsavelId",
      u.nome AS "responsavelNome",
      v.janela_24h_expira_em AS "janelaExpiraEm",
      v.created_at AS "criadaEm",
      COALESCE(v.ultima_mensagem_em, v.created_at) AS "atividadeEm",
      to_char(COALESCE(v.ultima_mensagem_em, v.created_at), ${FORMATO_DO_CURSOR}) AS "cursorEm",
      um.id::text AS "ultimaId",
      um.direcao AS "ultimaDirecao",
      um.tipo AS "ultimaTipo",
      LEFT(um.conteudo, ${tamanhoDoResumo}::int) AS "ultimaResumo",
      um.status_entrega AS "ultimaStatusEntrega",
      um.envio_estado AS "ultimaEnvioEstado",
      um.created_at AS "ultimaEm"
    FROM
      modulo_atendimento.conversas v
      JOIN modulo_atendimento.canais ca ON ca.tenant_id = v.tenant_id
      AND ca.id = v.canal_id
      JOIN modulo_atendimento.contatos_canal c ON c.tenant_id = v.tenant_id
      AND c.id = v.contato_id
      LEFT JOIN public.usuarios u ON u.tenant_id = v.tenant_id
      AND u.id = v.usuario_atribuido_id
      LEFT JOIN LATERAL (
        SELECT
          m.id,
          m.direcao,
          m.tipo,
          m.conteudo,
          m.status_entrega,
          m.envio_estado,
          m.created_at
        FROM
          modulo_atendimento.mensagens m
        WHERE
          m.tenant_id = v.tenant_id
          AND m.conversa_id = v.id
        ORDER BY
          m.created_at DESC,
          m.id DESC
        LIMIT
          1
      ) um ON TRUE
  `;
}

/** @param {RecorteDeResponsavel} recorte */
function condicaoDoResponsavel({ todos, usuarioId, semDono }) {
  if (todos) {
    return Prisma.sql`TRUE`;
  }

  const partes = [];

  if (usuarioId) {
    partes.push(Prisma.sql`v.usuario_atribuido_id = ${usuarioId}::uuid`);
  }

  if (semDono) {
    partes.push(Prisma.sql`v.usuario_atribuido_id IS NULL`);
  }

  if (partes.length === 0) {
    return Prisma.sql`FALSE`;
  }

  return Prisma.sql`(${Prisma.join(partes, ' OR ')})`;
}

/** @param {string[] | undefined} status */
const condicaoDoStatus = (status) =>
  status?.length ? Prisma.sql`v.status = ANY(${status}::text[])` : Prisma.sql`TRUE`;

/** @param {Posicao | null} posicao */
const condicaoDoCursorDaConversa = (posicao) =>
  posicao
    ? Prisma.sql`(COALESCE(v.ultima_mensagem_em, v.created_at), v.id) < (${posicao.em}::timestamp, ${posicao.id}::uuid)`
    : Prisma.sql`TRUE`;

/**
 * Uma página da lista: da atividade mais recente para a mais antiga (última mensagem, ou a
 * criação da conversa sem mensagem), com o id como desempate. Devolve até `quantos` linhas;
 * quem chama pede uma a mais para saber se há próxima página.
 *
 * @param {string} tenantId
 * @param {{ recorte: RecorteDeResponsavel, status?: string[], posicao: Posicao | null, quantos: number, tamanhoDoResumo: number }} consulta
 * @returns {Promise<any[]>}
 */
export function listarConversasDoInbox(tenantId, consulta) {
  const { recorte, status, posicao, quantos, tamanhoDoResumo } = consulta;

  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      ${conversaDoInbox(tamanhoDoResumo)}
      WHERE
        v.tenant_id = ${tenantId}::uuid
        AND ${condicaoDoResponsavel(recorte)}
        AND ${condicaoDoStatus(status)}
        AND ${condicaoDoCursorDaConversa(posicao)}
      ORDER BY
        COALESCE(v.ultima_mensagem_em, v.created_at) DESC,
        v.id DESC
      LIMIT
        ${quantos}
    `,
  );
}

/**
 * Uma conversa do tenant no formato da lista, ou `null`.
 *
 * @param {string} tenantId
 * @param {string} conversaId
 * @param {number} tamanhoDoResumo
 * @returns {Promise<any | null>}
 */
export function buscarConversaDoInbox(tenantId, conversaId, tamanhoDoResumo) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      ${conversaDoInbox(tamanhoDoResumo)}
      WHERE
        v.tenant_id = ${tenantId}::uuid
        AND v.id = ${conversaId}::uuid
    `;

    return linhas[0] ?? null;
  });
}

/** @param {Posicao | null} posicao */
const condicaoDoCursorDaMensagem = (posicao) =>
  posicao
    ? Prisma.sql`(m.created_at, m.id) < (${posicao.em}::timestamp, ${posicao.id}::uuid)`
    : Prisma.sql`TRUE`;

/**
 * Uma página das mensagens da conversa, da mais nova para a mais antiga (`created_at`, id).
 * A mídia traz só o que o arquivo do C5 tem (MIME e estado; o nome, só o que o envio guardou).
 * `respondendoA` é o id interno da mensagem citada (o envio guarda o id da Meta).
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, posicao: Posicao | null, quantos: number }} consulta
 * @returns {Promise<any[]>}
 */
export function listarMensagensDaConversa(tenantId, { conversaId, posicao, quantos }) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        m.id::text AS id,
        m.direcao,
        m.tipo,
        m.tipo_externo AS "tipoExterno",
        m.tipo_envio AS "tipoEnvio",
        m.conteudo,
        m.transcricao,
        m.arquivo_id::text AS "arquivoId",
        a.mime AS "arquivoMime",
        a.estado AS "arquivoEstado",
        m.conteudo_saida ->> 'nomeDoArquivo' AS "nomeDoArquivo",
        m.conteudo_saida ->> 'nome' AS "nomeDoTemplate",
        m.usuario_id::text AS "usuarioId",
        u.nome AS "usuarioNome",
        m.status_entrega AS "statusEntrega",
        m.envio_estado AS "envioEstado",
        m.erro_codigo AS "erroCodigo",
        r.id::text AS "respondendoA",
        m.created_at AS "criadaEm",
        to_char(m.created_at, ${FORMATO_DO_CURSOR}) AS "cursorEm"
      FROM
        modulo_atendimento.mensagens m
        LEFT JOIN public.arquivos a ON a.tenant_id = m.tenant_id
        AND a.id = m.arquivo_id
        LEFT JOIN public.usuarios u ON u.tenant_id = m.tenant_id
        AND u.id = m.usuario_id
        LEFT JOIN modulo_atendimento.mensagens r ON r.tenant_id = m.tenant_id
        AND r.canal_id = m.canal_id
        AND r.external_id = m.conteudo_saida ->> 'respondendoA'
      WHERE
        m.tenant_id = ${tenantId}::uuid
        AND m.conversa_id = ${conversaId}::uuid
        AND ${condicaoDoCursorDaMensagem(posicao)}
      ORDER BY
        m.created_at DESC,
        m.id DESC
      LIMIT
        ${quantos}
    `,
  );
}
