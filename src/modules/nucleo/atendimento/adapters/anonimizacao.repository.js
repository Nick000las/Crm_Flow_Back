/**
 * @file Repositório de anonimização de conversas e mensagens no módulo de atendimento.
 */
import { Prisma } from '@prisma/client';

import { getTenantClient } from '#core/db/tenantClient.js';
import { limparNotificacoesDasConversas } from '#core/notificacoes/notificacoes.js';

import {
  ANONIMIZACAO_DO_CONTATO,
  DIRECOES_DA_MENSAGEM,
  ERROS_DA_MENSAGEM,
  MODULO_ATENDIMENTO,
  STATUS_DA_CONVERSA,
  TIPOS_COM_MIDIA,
} from '../constants.js';
import { publicarEventos } from '../eventos/adapters/eventos.repository.js';
import { ORIGENS_DO_EVENTO } from '../eventos/constants.js';
import { eventoConversaResolvida } from '../eventos/payloads.js';

/**
 * ADAPTER: anonimização do titular no atendimento (C4, B8). Só ids e
 * contagens sobem para o service: nenhum conteúdo, nome ou telefone.
 *
 * O alcance é o da pessoa (`pessoaId`, o lead do CRM): os contatos ligados a
 * ela (mais o contato sem pessoa de uma conversa ligada a ela) e as conversas
 * ligadas a ela ou a um desses contatos (conversa antiga do mesmo número, de
 * antes da ligação, também é dela). Contato ligado a OUTRA pessoa nunca entra.
 */

/** O que fica no lugar do trecho avaliado (`bot_avaliacoes_de_resposta`: a coluna é obrigatória). */
const TRECHO_REMOVIDO = '[removido]';

/**
 * As conversas do alcance, como CTE (`alvo_contatos`, `alvo_conversas`).
 *
 * @param {string} tenantId
 * @param {string} pessoaId
 */
function alcance(tenantId, pessoaId) {
  return Prisma.sql`
    alvo_contatos AS (
      SELECT c.id FROM modulo_atendimento.contatos_canal c
      WHERE c.tenant_id = ${tenantId}::uuid
        AND (
          c.lead_id = ${pessoaId}::uuid
          OR (c.lead_id IS NULL AND c.id IN (
            SELECT contato_id FROM modulo_atendimento.conversas
            WHERE tenant_id = ${tenantId}::uuid AND lead_id = ${pessoaId}::uuid
          ))
        )
    ),
    alvo_conversas AS (
      SELECT v.id FROM modulo_atendimento.conversas v
      WHERE v.tenant_id = ${tenantId}::uuid
        AND (v.lead_id = ${pessoaId}::uuid OR v.contato_id IN (SELECT id FROM alvo_contatos))
    )
  `;
}

/**
 * O arquivo da mensagem `m` é do catálogo de arquivos enviáveis? O bot manda o próprio arquivo do
 * catálogo: apagar a conversa não pode apagar o arquivo da empresa.
 */
export function ehArquivoDoCatalogo() {
  return Prisma.sql`EXISTS (
    SELECT 1 FROM modulo_atendimento.arquivos_enviaveis ae
    WHERE ae.tenant_id = m.tenant_id AND ae.arquivo_id = m.arquivo_id
  )`;
}

/**
 * Os arquivos (mídia) das mensagens do alcance que ainda apontam para um (menos os do catálogo).
 *
 * @param {string} tenantId
 * @param {string} pessoaId
 * @returns {Promise<string[]>}
 */
export function listarArquivosDoTitular(tenantId, pessoaId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {{ id: string }[]} */ (
      await tx.$queryRaw`
        WITH
          ${alcance(tenantId, pessoaId)}
        SELECT DISTINCT
          m.arquivo_id::text AS id
        FROM
          modulo_atendimento.mensagens m
        WHERE
          m.tenant_id = ${tenantId}::uuid
          AND m.conversa_id IN (
            SELECT
              id
            FROM
              alvo_conversas
          )
          AND m.arquivo_id IS NOT NULL
          AND NOT ${ehArquivoDoCatalogo()}
      `
    );

    return linhas.map((linha) => linha.id);
  });
}

/**
 * Na transação de quem chama, apaga o dado pessoal das conversas:
 *
 * - mensagens: sem `conteudo`, sem `conteudo_saida` (a mensagem de saída
 *   guardada para o envio, 0074), sem `transcricao`, sem `arquivo_id` e sem
 *   `external_id` (o id da Meta traz o telefone codificado; o mesmo id sai da
 *   pesquisa de satisfação). A de entrada com mídia ainda sem `erro_codigo` fica `midia_indisponivel`, para
 *   o job de mídia (ou um webhook repetido) não baixar de novo;
 * - conversas `aberta` ou `pausada` viram `resolvida` (decisão do dono, B8):
 *   não ficam na fila do atendimento com um contato que não existe mais. Cada uma
 *   publica `conversa.resolvida` do C1 (S2-E01, origem `anonimizacao`) na mesma
 *   transação;
 * - rodadas do bot (S1-C01): sem `resposta` (o texto redigido); a decisão e o
 *   motivo ficam. Rascunhos (S1-D01): sem `texto_editado`; o estado e quem
 *   decidiu ficam. Ferramentas do bot (S2-A01): sem `entrada`, `saida` e
 *   `motivo_texto`; o pedido e os passos ficam;
 * - leituras de imagem e de documento e notas internas saem; a nota da
 *   transferência e o texto da avaliação da resposta também;
 * - notificações do sino sobre a conversa: sem o texto (a menção copia um trecho
 *   da nota; o aviso de dados a revisar copia o que o cliente informou);
 * - `anonimizada_em` marca a conversa (0216), na primeira vez ou de novo se
 *   chegou mensagem depois da marca.
 *
 * Ficam conversas, tipos, direção, datas (a não ser o `updated_at` da
 * conversa), canal, quem atendeu, status de entrega e o uso de IA.
 * Idempotente: a segunda vez não acha o que mudar. Usam: a anonimização do
 * titular (C4) e o expurgo por prazo (S3-F03).
 *
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {string[]} conversaIds
 * @param {{ em?: Date }} [opcoes]  `em`: o instante da marca (padrão: agora)
 * @returns {Promise<{
 *   conversas: number, conversasResolvidas: number, mensagens: number, midias: number,
 * }>}
 */
export async function limparConversas(tx, tenantId, conversaIds, { em = new Date() } = {}) {
  const [mensagens] = /** @type {{ mensagens: number, conversas: number, midias: number }[]} */ (
    await tx.$queryRaw`
      WITH
        alvo AS (
          SELECT
            m.id,
            (m.arquivo_id IS NOT NULL) AS tinha_midia
          FROM
            modulo_atendimento.mensagens m
          WHERE
            m.tenant_id = ${tenantId}::uuid
            AND m.conversa_id = ANY (${conversaIds}::UUID[])
            AND (
              m.conteudo IS NOT NULL
              OR m.conteudo_saida IS NOT NULL
              OR m.transcricao IS NOT NULL
              OR m.arquivo_id IS NOT NULL
              OR m.external_id IS NOT NULL
              OR (
                m.direcao = ${DIRECOES_DA_MENSAGEM.ENTRADA}
                AND m.tipo = ANY (${[...TIPOS_COM_MIDIA]}::VARCHAR[])
                AND m.erro_codigo IS NULL
              )
            )
          FOR UPDATE OF
            m
        ),
        limpas AS (
          UPDATE modulo_atendimento.mensagens m
          SET
            conteudo = NULL,
            conteudo_saida = NULL,
            transcricao = NULL,
            arquivo_id = NULL,
            external_id = NULL,
            erro_codigo = CASE
              WHEN m.direcao = ${DIRECOES_DA_MENSAGEM.ENTRADA}
              AND m.tipo = ANY (${[...TIPOS_COM_MIDIA]}::VARCHAR[])
              AND m.erro_codigo IS NULL THEN ${ERROS_DA_MENSAGEM.MIDIA_INDISPONIVEL}
              ELSE m.erro_codigo
            END
          FROM
            alvo
          WHERE
            m.tenant_id = ${tenantId}::uuid
            AND m.id = alvo.id
          RETURNING
            m.conversa_id,
            alvo.tinha_midia
        )
      SELECT
        count(*)::int AS mensagens,
        count(DISTINCT conversa_id)::int AS conversas,
        count(*) FILTER (
          WHERE
            tinha_midia
        )::int AS midias
      FROM
        limpas
    `
  );

  const resolvidas = /** @type {{ id: string }[]} */ (
    await tx.$queryRaw`
      UPDATE modulo_atendimento.conversas v
      SET
        status = ${STATUS_DA_CONVERSA.RESOLVIDA}
      WHERE
        v.tenant_id = ${tenantId}::uuid
        AND v.id = ANY (${conversaIds}::UUID[])
        AND v.status <> ${STATUS_DA_CONVERSA.RESOLVIDA}
      RETURNING
        v.id::text
    `
  );
  const conversasResolvidas = resolvidas.length;

  await publicarEventos(
    tx,
    tenantId,
    resolvidas.map(({ id }) =>
      eventoConversaResolvida({ conversaId: id, origem: ORIGENS_DO_EVENTO.ANONIMIZACAO }),
    ),
  );

  // O que o bot leu nas imagens (S2-D05, 0167): a foto some e a descrição também.
  await tx.$executeRaw`
    DELETE FROM modulo_atendimento.leituras_de_imagem li
    WHERE
      li.tenant_id = ${tenantId}::uuid
      AND li.conversa_id = ANY (${conversaIds}::UUID[])
  `;

  // Notas internas da equipe (S2-G03, 0196): falam do cliente; saem junto com as mensagens.
  await tx.$executeRaw`
    DELETE FROM modulo_atendimento.notas_internas n
    WHERE
      n.tenant_id = ${tenantId}::uuid
      AND n.conversa_id = ANY (${conversaIds}::UUID[])
  `;

  // O sino (menção na nota, dados a revisar) guarda cópia desses textos.
  await limparNotificacoesDasConversas(tx, tenantId, { modulo: MODULO_ATENDIMENTO, conversaIds });

  // Id da Meta da resposta à pesquisa (0192): traz o telefone, como o da mensagem.
  await tx.$executeRaw`
    UPDATE modulo_atendimento.pesquisas_de_satisfacao p
    SET
      resposta_external_id = NULL
    WHERE
      p.tenant_id = ${tenantId}::uuid
      AND p.conversa_id = ANY (${conversaIds}::UUID[])
      AND p.resposta_external_id IS NOT NULL
  `;

  // Texto que o bot redigiu (S1-C01, 0077): sai junto com as mensagens; a rodada fica.
  await tx.$executeRaw`
    UPDATE modulo_atendimento.rodadas_bot r
    SET
      resposta = NULL
    WHERE
      r.tenant_id = ${tenantId}::uuid
      AND r.conversa_id = ANY (${conversaIds}::UUID[])
      AND r.resposta IS NOT NULL
  `;

  // Texto editado do rascunho do modo sombra (S1-D01, 0080): sai junto; o rascunho fica.
  await tx.$executeRaw`
    UPDATE modulo_atendimento.rascunhos_bot r
    SET
      texto_editado = NULL
    WHERE
      r.tenant_id = ${tenantId}::uuid
      AND r.conversa_id = ANY (${conversaIds}::UUID[])
      AND r.texto_editado IS NOT NULL
  `;

  // Ferramentas do bot (S2-A01, C13, 0113): entrada, saída e o motivo escrito na rejeição podem
  // citar o cliente. Saem; o pedido, os passos, quem decidiu e os códigos ficam (a auditoria é
  // append-only fora disso).
  await tx.$executeRaw`
    UPDATE modulo_atendimento.ferramentas_chamadas f
    SET
      entrada = NULL
    WHERE
      f.tenant_id = ${tenantId}::uuid
      AND f.conversa_id = ANY (${conversaIds}::UUID[])
      AND f.entrada IS NOT NULL
  `;

  await tx.$executeRaw`
    UPDATE modulo_atendimento.ferramentas_auditoria a
    SET
      saida = NULL,
      motivo_texto = NULL
    FROM
      modulo_atendimento.ferramentas_chamadas f
    WHERE
      a.tenant_id = ${tenantId}::uuid
      AND f.tenant_id = a.tenant_id
      AND f.id = a.chamada_id
      AND f.conversa_id = ANY (${conversaIds}::UUID[])
      AND (
        a.saida IS NOT NULL
        OR a.motivo_texto IS NOT NULL
      )
  `;

  // Termo do transbordo (S1-D04, 0082): é o termo do dono, mas casou com o que o cliente
  // escreveu e revela o assunto. Sai da conversa e do histórico; gatilho e motivo ficam.
  await tx.$executeRaw`
    UPDATE modulo_atendimento.conversas v
    SET
      transbordo_termo = NULL
    WHERE
      v.tenant_id = ${tenantId}::uuid
      AND v.id = ANY (${conversaIds}::UUID[])
      AND v.transbordo_termo IS NOT NULL
  `;

  await tx.$executeRaw`
    UPDATE modulo_atendimento.transbordos t
    SET
      termo = NULL
    WHERE
      t.tenant_id = ${tenantId}::uuid
      AND t.conversa_id = ANY (${conversaIds}::UUID[])
      AND t.termo IS NOT NULL
  `;

  // Nota da transferência (0095) e avaliação da resposta (0157): texto livre sobre o cliente.
  await tx.$executeRaw`
    UPDATE modulo_atendimento.conversa_eventos e
    SET
      nota = NULL
    WHERE
      e.tenant_id = ${tenantId}::uuid
      AND e.conversa_id = ANY (${conversaIds}::UUID[])
      AND e.nota IS NOT NULL
  `;

  await tx.$executeRaw`
    UPDATE modulo_atendimento.bot_avaliacoes_de_resposta b
    SET
      comentario = NULL,
      trecho_da_resposta = ${TRECHO_REMOVIDO}
    FROM
      modulo_atendimento.mensagens m
    WHERE
      b.tenant_id = ${tenantId}::uuid
      AND m.tenant_id = b.tenant_id
      AND m.id = b.mensagem_id
      AND m.conversa_id = ANY (${conversaIds}::UUID[])
      AND (
        b.comentario IS NOT NULL
        OR b.trecho_da_resposta <> ${TRECHO_REMOVIDO}
      )
  `;

  await tx.$executeRaw`
    UPDATE modulo_atendimento.conversas v
    SET
      anonimizada_em = ${em.toISOString()}::timestamptz
    WHERE
      v.tenant_id = ${tenantId}::uuid
      AND v.id = ANY (${conversaIds}::UUID[])
      AND (
        v.anonimizada_em IS NULL
        OR v.ultima_mensagem_em > v.anonimizada_em AT TIME ZONE 'UTC'
      )
  `;

  return { ...mensagens, conversasResolvidas };
}

/**
 * Na transação de quem chama, tira a identificação dos contatos: sem `nome_perfil` e sem
 * `chave_telefone`, e o `identificador_externo` (o `wa_id`) vira o marcador neutro
 * `anonimizado:<contatoId>`: o mesmo número escrevendo de novo cria contato novo.
 *
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {string[]} contatoIds
 * @returns {Promise<number>} contatos mudados agora
 */
export function limparContatos(tx, tenantId, contatoIds) {
  const { PREFIXO } = ANONIMIZACAO_DO_CONTATO;

  return tx.$executeRaw`
    UPDATE modulo_atendimento.contatos_canal c
    SET
      nome_perfil = NULL,
      chave_telefone = NULL,
      identificador_externo = ${PREFIXO}::text || c.id::text
    WHERE
      c.tenant_id = ${tenantId}::uuid
      AND c.id = ANY (${contatoIds}::UUID[])
      AND c.identificador_externo <> ${PREFIXO}::text || c.id::text
  `;
}

/**
 * Anonimiza tudo do alcance da pessoa numa transação: os contatos (travados primeiro, como a
 * entrada faz, para nenhuma mensagem nova escapar) e as conversas deles.
 *
 * @param {string} tenantId
 * @param {string} pessoaId
 * @returns {Promise<{
 *   conversas: number, conversasResolvidas: number, mensagens: number, midias: number,
 *   contatos: number,
 * }>}
 */
export function anonimizarDadosDoTitular(tenantId, pessoaId) {
  return getTenantClient(tenantId, async (tx) => {
    const contatos = /** @type {{ id: string }[]} */ (
      await tx.$queryRaw`
        WITH
          ${alcance(tenantId, pessoaId)}
        SELECT
          c.id::text AS id
        FROM
          modulo_atendimento.contatos_canal c
        WHERE
          c.tenant_id = ${tenantId}::uuid
          AND c.id IN (
            SELECT
              id
            FROM
              alvo_contatos
          )
        ORDER BY
          c.id
        FOR UPDATE OF
          c
      `
    );

    const conversas = /** @type {{ id: string }[]} */ (
      await tx.$queryRaw`
        WITH
          ${alcance(tenantId, pessoaId)}
        SELECT
          id::text AS id
        FROM
          alvo_conversas
      `
    );

    const limpas = await limparConversas(
      tx,
      tenantId,
      conversas.map(({ id }) => id),
    );

    return {
      ...limpas,
      contatos: await limparContatos(
        tx,
        tenantId,
        contatos.map(({ id }) => id),
      ),
    };
  });
}
