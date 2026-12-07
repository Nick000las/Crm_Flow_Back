/**
 * @file ADAPTER: leituras da mídia das conversas para a regra de quem vê (S1-E05, EQP-06): as
 * conversas que usam um arquivo do C5 (com o responsável de cada uma) e a mídia de uma mensagem
 * da conversa (metadados do arquivo). Só lê, pela RLS do tenant; quem decide é o service.
 * @layer repository
 */
import { getTenantClient } from '#core/db/tenantClient.js';

/**
 * As conversas do tenant com alguma mensagem que aponta para o arquivo, e o responsável de cada
 * uma (`usuario_atribuido_id`). Lista vazia: o arquivo não está em mensagem nenhuma (upload
 * ainda não enviado) ou não existe no tenant.
 *
 * @param {string} tenantId
 * @param {string} arquivoId
 * @returns {Promise<{ conversaId: string, responsavelId: string | null }[]>}
 */
export function listarConversasDoArquivo(tenantId, arquivoId) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT DISTINCT
        v.id::text AS "conversaId",
        v.usuario_atribuido_id::text AS "responsavelId"
      FROM
        modulo_atendimento.mensagens m
        JOIN modulo_atendimento.conversas v ON v.tenant_id = m.tenant_id
        AND v.id = m.conversa_id
      WHERE
        m.tenant_id = ${tenantId}::uuid
        AND m.arquivo_id = ${arquivoId}::uuid
    `,
  );
}

/**
 * A mídia de uma mensagem da conversa: o arquivo do C5 (MIME, tamanho, estado e retenção) e o
 * nome, quando o envio o guardou. `null`: a mensagem não existe nessa conversa do tenant. Com
 * `arquivoId` nulo, a mensagem existe mas não tem mídia.
 *
 * @param {string} tenantId
 * @param {{ conversaId: string, mensagemId: string }} alvo
 * @returns {Promise<{
 *   arquivoId: string | null,
 *   mime: string | null,
 *   tamanho: number | null,
 *   estado: string | null,
 *   retencaoAte: Date | null,
 *   nome: string | null,
 * } | null>}
 */
export function buscarMidiaDaMensagem(tenantId, { conversaId, mensagemId }) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await tx.$queryRaw`
      SELECT
        m.arquivo_id::text AS "arquivoId",
        a.mime,
        a.tamanho_bytes::float8 AS tamanho,
        a.estado,
        a.retencao_ate AS "retencaoAte",
        m.conteudo_saida ->> 'nomeDoArquivo' AS nome
      FROM
        modulo_atendimento.mensagens m
        LEFT JOIN public.arquivos a ON a.tenant_id = m.tenant_id
        AND a.id = m.arquivo_id
      WHERE
        m.tenant_id = ${tenantId}::uuid
        AND m.conversa_id = ${conversaId}::uuid
        AND m.id = ${mensagemId}::uuid
    `;

    return linhas[0] ?? null;
  });
}
