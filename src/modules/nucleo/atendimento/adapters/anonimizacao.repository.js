/**
 * @file Repositório de anonimização de conversas e mensagens no módulo de atendimento.
 */
import { Prisma } from '@prisma/client';

import { getTenantClient } from '#core/db/tenantClient.js';

import {
  ANONIMIZACAO_DO_CONTATO,
  DIRECOES_DA_MENSAGEM,
  ERROS_DA_MENSAGEM,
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
 * Os arquivos (mídia) das mensagens do alcance que ainda apontam para um.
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
      `
    );

    return linhas.map((linha) => linha.id);
  });
}

/**
 * Numa transação, apaga o dado pessoal do alcance:
 *
 * - mensagens: sem `conteudo`, sem `conteudo_saida` (a mensagem de saída
 *   guardada para o envio, 0074), sem `transcricao` e sem `arquivo_id`. A de
 *   entrada com mídia ainda sem `erro_codigo` fica `midia_indisponivel`, para
 *   o job de mídia (ou um webhook repetido) não baixar de novo;
 * - contatos: sem `nome_perfil` e sem `chave_telefone`, e o
 *   `identificador_externo` (o `wa_id`) vira o marcador neutro
 *   `anonimizado:<contatoId>`: o mesmo número escrevendo de novo cria contato
 *   (e pessoa) novos;
 * - conversas `aberta` ou `pausada` viram `resolvida` (decisão do dono, B8):
 *   não ficam na fila do atendimento com um contato que não existe mais. Cada uma
 *   publica `conversa.resolvida` do C1 (S2-E01, origem `anonimizacao`) na mesma
 *   transação;
 * - rodadas do bot (S1-C01): sem `resposta` (o texto redigido); a decisão e o
 *   motivo ficam. Rascunhos (S1-D01): sem `texto_editado`; o estado e quem
 *   decidiu ficam. Ferramentas do bot (S2-A01): sem `entrada` e `saida`; o pedido
 *   e os passos ficam.
 *
 * Ficam conversas, tipos, direção, datas (a não ser o `updated_at` da
 * conversa resolvida agora), canal, quem atendeu, status de entrega e o uso
 * de IA. Idempotente: a segunda vez não acha o que mudar.
 *
 * @param {string} tenantId
 * @param {string} pessoaId
 * @returns {Promise<{
 *   conversas: number, conversasResolvidas: number, mensagens: number, midias: number,
 *   contatos: number,
 * }>}
 */
export function anonimizarDadosDoTitular(tenantId, pessoaId) {
  const { PREFIXO } = ANONIMIZACAO_DO_CONTATO;

  return getTenantClient(tenantId, async (tx) => {
    const [mensagens] = /** @type {{ mensagens: number, conversas: number, midias: number }[]} */ (
      await tx.$queryRaw`
        WITH
          ${alcance(tenantId, pessoaId)},
          alvo AS (
            SELECT
              m.id,
              (m.arquivo_id IS NOT NULL) AS tinha_midia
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
              AND (
                m.conteudo IS NOT NULL
                OR m.conteudo_saida IS NOT NULL
                OR m.transcricao IS NOT NULL
                OR m.arquivo_id IS NOT NULL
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
        WITH
          ${alcance(tenantId, pessoaId)}
        UPDATE modulo_atendimento.conversas v
        SET
          status = ${STATUS_DA_CONVERSA.RESOLVIDA}
        WHERE
          v.tenant_id = ${tenantId}::uuid
          AND v.id IN (
            SELECT
              id
            FROM
              alvo_conversas
          )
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
      WITH
        ${alcance(tenantId, pessoaId)}
      DELETE FROM modulo_atendimento.leituras_de_imagem li
      WHERE
        li.tenant_id = ${tenantId}::uuid
        AND li.conversa_id IN (
          SELECT
            id
          FROM
            alvo_conversas
        )
    `;

    // Notas internas da equipe (S2-G03, 0196): falam do cliente; saem junto com as mensagens.
    await tx.$executeRaw`
      WITH
        ${alcance(tenantId, pessoaId)}
      DELETE FROM modulo_atendimento.notas_internas n
      WHERE
        n.tenant_id = ${tenantId}::uuid
        AND n.conversa_id IN (
          SELECT
            id
          FROM
            alvo_conversas
        )
    `;

    // Texto que o bot redigiu (S1-C01, 0077): sai junto com as mensagens; a rodada fica.
    await tx.$executeRaw`
      WITH
        ${alcance(tenantId, pessoaId)}
      UPDATE modulo_atendimento.rodadas_bot r
      SET
        resposta = NULL
      WHERE
        r.tenant_id = ${tenantId}::uuid
        AND r.conversa_id IN (
          SELECT
            id
          FROM
            alvo_conversas
        )
        AND r.resposta IS NOT NULL
    `;

    // Texto editado do rascunho do modo sombra (S1-D01, 0080): sai junto; o rascunho fica.
    await tx.$executeRaw`
      WITH
        ${alcance(tenantId, pessoaId)}
      UPDATE modulo_atendimento.rascunhos_bot r
      SET
        texto_editado = NULL
      WHERE
        r.tenant_id = ${tenantId}::uuid
        AND r.conversa_id IN (
          SELECT
            id
          FROM
            alvo_conversas
        )
        AND r.texto_editado IS NOT NULL
    `;

    // Ferramentas do bot (S2-A01, C13, 0113): entrada e saída podem citar o cliente. Saem; o
    // pedido, os passos, quem decidiu e os códigos ficam (a auditoria é append-only fora disso).
    await tx.$executeRaw`
      WITH
        ${alcance(tenantId, pessoaId)}
      UPDATE modulo_atendimento.ferramentas_chamadas f
      SET
        entrada = NULL
      WHERE
        f.tenant_id = ${tenantId}::uuid
        AND f.conversa_id IN (
          SELECT
            id
          FROM
            alvo_conversas
        )
        AND f.entrada IS NOT NULL
    `;

    await tx.$executeRaw`
      WITH
        ${alcance(tenantId, pessoaId)}
      UPDATE modulo_atendimento.ferramentas_auditoria a
      SET
        saida = NULL
      FROM
        modulo_atendimento.ferramentas_chamadas f
      WHERE
        a.tenant_id = ${tenantId}::uuid
        AND f.tenant_id = a.tenant_id
        AND f.id = a.chamada_id
        AND f.conversa_id IN (
          SELECT
            id
          FROM
            alvo_conversas
        )
        AND a.saida IS NOT NULL
    `;

    // Termo do transbordo (S1-D04, 0082): é o termo do dono, mas casou com o que o cliente
    // escreveu e revela o assunto. Sai da conversa e do histórico; gatilho e motivo ficam.
    await tx.$executeRaw`
      WITH
        ${alcance(tenantId, pessoaId)}
      UPDATE modulo_atendimento.conversas v
      SET
        transbordo_termo = NULL
      WHERE
        v.tenant_id = ${tenantId}::uuid
        AND v.id IN (
          SELECT
            id
          FROM
            alvo_conversas
        )
        AND v.transbordo_termo IS NOT NULL
    `;

    await tx.$executeRaw`
      WITH
        ${alcance(tenantId, pessoaId)}
      UPDATE modulo_atendimento.transbordos t
      SET
        termo = NULL
      WHERE
        t.tenant_id = ${tenantId}::uuid
        AND t.conversa_id IN (
          SELECT
            id
          FROM
            alvo_conversas
        )
        AND t.termo IS NOT NULL
    `;

    const contatos = await tx.$executeRaw`
      WITH
        ${alcance(tenantId, pessoaId)}
      UPDATE modulo_atendimento.contatos_canal c
      SET
        nome_perfil = NULL,
        chave_telefone = NULL,
        identificador_externo = ${PREFIXO}::text || c.id::text
      WHERE
        c.tenant_id = ${tenantId}::uuid
        AND c.id IN (
          SELECT
            id
          FROM
            alvo_contatos
        )
        AND c.identificador_externo <> ${PREFIXO}::text || c.id::text
    `;

    return { ...mensagens, conversasResolvidas, contatos };
  });
}
