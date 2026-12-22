/**
 * @file Repositório de persistência de conversas e mensagens de entrada do atendimento.
 */
import { getTenantClient } from '#core/db/tenantClient.js';

import {
  DIRECOES_DA_MENSAGEM,
  STATUS_DA_CONVERSA,
  TAMANHO_MAXIMO_DE_TEXTO_DE_SAIDA,
  TIPOS_DA_MENSAGEM,
} from '../constants.js';
import { ESTADOS_DO_ENVIO } from '../envio/constants.js';
import { publicarEventos } from '../eventos/adapters/eventos.repository.js';
import { ORIGENS_DO_EVENTO } from '../eventos/constants.js';
import {
  eventoConversaAberta,
  eventoMensagemRecebida,
  eventoPessoaVinculada,
} from '../eventos/payloads.js';

/**
 * ADAPTER: o que o webhook grava (contato, conversa, mensagem e status de
 * entrega). Tudo pela RLS do tenant do canal.
 *
 * @typedef {object} MensagemDeEntrada
 * @property {string} canalId
 * @property {string} waId  `identificador_externo` do contato
 * @property {string | null} nomePerfil
 * @property {string} externalId  id da mensagem na Meta
 * @property {string} tipo  valor de `TIPOS_DA_MENSAGEM`
 * @property {string} tipoExterno  o `type` da Meta
 * @property {string | null} conteudo
 * @property {Date} recebidaEm
 * @property {Date} janelaAte  fim da janela de serviço de 24 h
 */

/** Sinal interno: a mensagem já existia; desfaz a transação. */
class MensagemRepetida extends Error {}

/**
 * A mensagem gravada, com o contato e a conversa dela: o que os efeitos
 * (pessoa, opt-out, mídia) precisam, numa mensagem nova ou repetida.
 *
 * @typedef {object} MensagemGravada
 * @property {boolean} inserida  `false`: já existia e nada foi gravado agora
 * @property {string} mensagemId
 * @property {string} tipo
 * @property {string | null} conteudo
 * @property {string | null} arquivoId
 * @property {string | null} erroCodigo
 * @property {{ id: string, leadId: string | null }} contato
 * @property {{ id: string, leadId: string | null, criada?: boolean }} conversa  `criada`: a conversa
 *   nasceu com esta mensagem (S3-C02, o roteamento da conversa nova)
 */

/**
 * A mensagem já gravada pelo id da Meta no canal, com contato e conversa.
 *
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {string} canalId
 * @param {string} externalId
 * @returns {Promise<MensagemGravada | null>}
 */
async function lerGravada(tx, tenantId, canalId, externalId) {
  const linhas = /** @type {any[]} */ (
    await tx.$queryRaw`
      SELECT
        m.id::text AS "mensagemId",
        m.tipo,
        m.conteudo,
        m.arquivo_id::text AS "arquivoId",
        m.erro_codigo AS "erroCodigo",
        c.id::text AS "contatoId",
        c.lead_id::text AS "contatoLeadId",
        v.id::text AS "conversaId",
        v.lead_id::text AS "conversaLeadId"
      FROM
        modulo_atendimento.mensagens m
        JOIN modulo_atendimento.conversas v ON v.tenant_id = m.tenant_id
        AND v.id = m.conversa_id
        JOIN modulo_atendimento.contatos_canal c ON c.tenant_id = v.tenant_id
        AND c.id = v.contato_id
      WHERE
        m.tenant_id = ${tenantId}::uuid
        AND m.canal_id = ${canalId}::uuid
        AND m.external_id = ${externalId}
    `
  );
  const linha = linhas[0];

  if (!linha) {
    return null;
  }

  return {
    inserida: false,
    mensagemId: linha.mensagemId,
    tipo: linha.tipo,
    conteudo: linha.conteudo,
    arquivoId: linha.arquivoId,
    erroCodigo: linha.erroCodigo,
    contato: { id: linha.contatoId, leadId: linha.contatoLeadId },
    conversa: { id: linha.conversaId, leadId: linha.conversaLeadId },
  };
}

/**
 * Grava uma mensagem recebida, numa transação: contato (upsert pelo `wa_id`),
 * a conversa não resolvida do contato (cria `aberta` se não houver, pelo
 * índice único parcial da 0072) e a mensagem (única por `external_id` no
 * canal). Mensagem que já existe não muda nada: nem contato, nem conversa
 * (a transação é desfeita), e volta como estava gravada (`inserida: false`).
 * Os horários da conversa só avançam. Na mesma transação, os eventos do C1
 * (S2-E01): `conversa.aberta` (se a conversa nasceu agora) e `mensagem.recebida`.
 *
 * @param {string} tenantId
 * @param {MensagemDeEntrada} dados
 * @returns {Promise<MensagemGravada>}
 */
export async function gravarMensagemDeEntrada(tenantId, dados) {
  const { canalId, waId, nomePerfil, externalId, tipo, tipoExterno, conteudo } = dados;
  const { recebidaEm, janelaAte } = dados;

  try {
    return await getTenantClient(tenantId, async (tx) => {
      const existente = await lerGravada(tx, tenantId, canalId, externalId);

      if (existente) {
        return existente;
      }

      const [contato] = /** @type {{ id: string, leadId: string | null }[]} */ (
        await tx.$queryRaw`
          INSERT INTO
            modulo_atendimento.contatos_canal AS c (tenant_id, canal_id, identificador_externo, nome_perfil)
          VALUES
            (${tenantId}::uuid, ${canalId}::uuid, ${waId}, ${nomePerfil})
          ON CONFLICT (tenant_id, canal_id, identificador_externo) DO UPDATE
          SET
            nome_perfil = COALESCE(EXCLUDED.nome_perfil, c.nome_perfil)
          RETURNING
            c.id::text,
            c.lead_id::text AS "leadId"
        `
      );

      const [conversa] = /** @type {{ id: string, leadId: string | null, criada: boolean }[]} */ (
        await tx.$queryRaw`
          INSERT INTO
            modulo_atendimento.conversas AS v (
              tenant_id,
              canal_id,
              contato_id,
              lead_id,
              status,
              ultima_mensagem_em,
              janela_24h_expira_em
            )
          VALUES
            (
              ${tenantId}::uuid,
              ${canalId}::uuid,
              ${contato.id}::uuid,
              ${contato.leadId}::uuid,
              ${STATUS_DA_CONVERSA.ABERTA},
              ${recebidaEm}::timestamptz,
              ${janelaAte}::timestamptz
            )
          ON CONFLICT (tenant_id, contato_id)
          WHERE
            status <> 'resolvida' DO UPDATE
          SET
            ultima_mensagem_em = GREATEST(v.ultima_mensagem_em, EXCLUDED.ultima_mensagem_em),
            janela_24h_expira_em = GREATEST(v.janela_24h_expira_em, EXCLUDED.janela_24h_expira_em),
            lead_id = COALESCE(v.lead_id, EXCLUDED.lead_id),
            -- S2-G05: a mensagem do cliente devolve a conversa adiada antes da data.
            situacao = CASE
              WHEN v.situacao = 'adiada' THEN 'nenhuma'
              ELSE v.situacao
            END,
            adiada_ate = NULL
          RETURNING
            v.id::text,
            v.lead_id::text AS "leadId",
            (v.xmax = 0) AS criada
        `
      );

      const [mensagem] = /** @type {{ id: string }[]} */ (
        await tx.$queryRaw`
          INSERT INTO
            modulo_atendimento.mensagens (
              tenant_id,
              conversa_id,
              canal_id,
              direcao,
              tipo,
              tipo_externo,
              conteudo,
              external_id,
              created_at
            )
          VALUES
            (
              ${tenantId}::uuid,
              ${conversa.id}::uuid,
              ${canalId}::uuid,
              ${DIRECOES_DA_MENSAGEM.ENTRADA},
              ${tipo},
              ${tipoExterno},
              ${conteudo},
              ${externalId},
              ${recebidaEm}::timestamptz
            )
          ON CONFLICT (tenant_id, canal_id, external_id) DO NOTHING
          RETURNING
            id::text
        `
      );

      // Outra execução gravou a mesma mensagem entre a leitura e aqui.
      if (!mensagem) {
        throw new MensagemRepetida();
      }

      const abertura = conversa.criada
        ? [eventoConversaAberta({ conversaId: conversa.id, canalId, pessoaId: conversa.leadId })]
        : [];

      await publicarEventos(tx, tenantId, [
        ...abertura,
        eventoMensagemRecebida({ conversaId: conversa.id, mensagemId: mensagem.id, tipo }),
      ]);

      return {
        inserida: true,
        mensagemId: mensagem.id,
        tipo,
        conteudo,
        arquivoId: null,
        erroCodigo: null,
        contato,
        conversa: { id: conversa.id, leadId: conversa.leadId, criada: conversa.criada === true },
      };
    });
  } catch (erro) {
    if (!(erro instanceof MensagemRepetida)) {
      throw erro;
    }

    // A outra execução já confirmou: lê o que ela gravou.
    const gravada = await getTenantClient(tenantId, (tx) =>
      lerGravada(tx, tenantId, canalId, externalId),
    );

    if (!gravada) {
      throw new Error(`Mensagem ${externalId} repetida mas não encontrada`);
    }

    return gravada;
  }
}

/**
 * Textos curtos recebidos do contato, de todas as conversas dele, ainda sem a marca de
 * opt-out aplicado. O serviço decide quais são palavras de saída (S1-B04): é a forma de
 * aplicar um "PARAR" gravado antes de o contato ter pessoa.
 *
 * A marca é `optOutAplicadoEm` em `mensagens.conteudo_saida`, coluna que a mensagem
 * recebida não usa para mais nada (sem migration). A anonimização a limpa junto com o
 * texto.
 *
 * @param {string} tenantId
 * @param {string} contatoId
 * @returns {Promise<{ id: string, conteudo: string }[]>}
 */
export function lerSaidasDoContato(tenantId, contatoId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {{ id: string, conteudo: string }[]} */ (
      await tx.$queryRaw`
        SELECT
          m.id::text,
          m.conteudo
        FROM
          modulo_atendimento.mensagens m
          JOIN modulo_atendimento.conversas v ON v.tenant_id = m.tenant_id
          AND v.id = m.conversa_id
        WHERE
          m.tenant_id = ${tenantId}::uuid
          AND v.contato_id = ${contatoId}::uuid
          AND m.direcao = ${DIRECOES_DA_MENSAGEM.ENTRADA}
          AND m.tipo = ${TIPOS_DA_MENSAGEM.TEXTO}
          AND m.conteudo IS NOT NULL
          AND length(m.conteudo) <= ${TAMANHO_MAXIMO_DE_TEXTO_DE_SAIDA}
          AND (m.conteudo_saida ->> 'optOutAplicadoEm') IS NULL
      `
    );

    return linhas;
  });
}

/**
 * Marca as palavras de saída já aplicadas no CRM, para nunca valerem de novo.
 *
 * @param {string} tenantId
 * @param {string[]} mensagemIds
 */
export function marcarSaidasAplicadas(tenantId, mensagemIds) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      UPDATE modulo_atendimento.mensagens
      SET
        conteudo_saida = jsonb_build_object('optOutAplicadoEm', CURRENT_TIMESTAMP)
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ANY (${mensagemIds}::UUID[])
        AND direcao = ${DIRECOES_DA_MENSAGEM.ENTRADA}
        AND conteudo IS NOT NULL
    `,
  );
}

/**
 * Liga a pessoa do CRM ao contato e à conversa, só onde ainda não há pessoa. Ligou na
 * conversa: `conversa.pessoa_vinculada` (C1, S2-E01) na mesma transação.
 *
 * @param {string} tenantId
 * @param {{ contatoId: string, conversaId: string, pessoaId: string }} ligacao
 */
export function ligarPessoaAoContato(tenantId, { contatoId, conversaId, pessoaId }) {
  return getTenantClient(tenantId, async (tx) => {
    await tx.$executeRaw`
      UPDATE modulo_atendimento.contatos_canal
      SET
        lead_id = ${pessoaId}::uuid
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${contatoId}::uuid
        AND lead_id IS NULL
    `;

    const ligadas = await tx.$executeRaw`
      UPDATE modulo_atendimento.conversas
      SET
        lead_id = ${pessoaId}::uuid
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${conversaId}::uuid
        AND lead_id IS NULL
    `;

    if (ligadas > 0) {
      await publicarEventos(tx, tenantId, [
        eventoPessoaVinculada({ conversaId, pessoaId, origem: ORIGENS_DO_EVENTO.CANAL }),
      ]);
    }
  });
}

/**
 * A mensagem de saída do status: pelo id da Meta no canal; se ainda não tem
 * `external_id` (o webhook chegou antes da resposta do envio, ou o envio
 * ficou incerto), pela `referencia` que o envio ecoou à Meta (C9, regra 5),
 * só entre as que ainda estão `pendente` ou `enviando`.
 *
 * @param {any} tx
 * @param {string} tenantId
 * @param {{ canalId: string, externalId: string, referencia: string | null }} chaves
 * @returns {Promise<{ id: string, conversaId: string, statusEntrega: string, semExternalId: boolean } | null>}
 */
async function lerSaidaDoStatus(tx, tenantId, { canalId, externalId, referencia }) {
  const [peloId] = /** @type {{ id: string, conversaId: string, statusEntrega: string }[]} */ (
    await tx.$queryRaw`
      SELECT
        id::text,
        conversa_id::text AS "conversaId",
        status_entrega AS "statusEntrega"
      FROM
        modulo_atendimento.mensagens
      WHERE
        tenant_id = ${tenantId}::uuid
        AND canal_id = ${canalId}::uuid
        AND external_id = ${externalId}
        AND direcao = ${DIRECOES_DA_MENSAGEM.SAIDA}
      FOR UPDATE
    `
  );

  if (peloId) {
    return { ...peloId, semExternalId: false };
  }

  if (!referencia) {
    return null;
  }

  const [pelaReferencia] =
    /** @type {{ id: string, conversaId: string, statusEntrega: string }[]} */ (
      await tx.$queryRaw`
        SELECT
          id::text,
          conversa_id::text AS "conversaId",
          status_entrega AS "statusEntrega"
        FROM
          modulo_atendimento.mensagens
        WHERE
          tenant_id = ${tenantId}::uuid
          AND canal_id = ${canalId}::uuid
          AND id = ${referencia}::uuid
          AND direcao = ${DIRECOES_DA_MENSAGEM.SAIDA}
          AND external_id IS NULL
          AND envio_estado IN (${ESTADOS_DO_ENVIO.PENDENTE}, ${ESTADOS_DO_ENVIO.ENVIANDO})
        FOR UPDATE
      `
    );

  return pelaReferencia ? { ...pelaReferencia, semExternalId: true } : null;
}

/**
 * Status de entrega de uma mensagem de saída. Só muda se o status atual
 * estiver em `anteriores` (nunca regride); `erroCodigo` (código do C9) e
 * `erroExterno` (código cru da Meta) só são gravados quando vêm. Achada pela
 * `referencia`, a mensagem ganha o `external_id` e fica `enviado`, mesmo que
 * o status em si não mude nada.
 *
 * @param {string} tenantId
 * @param {{
 *   canalId: string, externalId: string, status: string, anteriores: readonly string[],
 *   erroCodigo: string | null, erroExterno?: string | null, referencia?: string | null,
 * }} mudanca
 * @returns {Promise<{ mensagemId: string | null, conversaId: string | null, mudou: boolean }>}
 */
export function atualizarStatusDeEntrega(tenantId, mudanca) {
  const { canalId, externalId, status, anteriores, erroCodigo } = mudanca;
  const erroExterno = mudanca.erroExterno ?? null;
  const referencia = mudanca.referencia ?? null;

  return getTenantClient(tenantId, async (tx) => {
    const alvo = await lerSaidaDoStatus(tx, tenantId, { canalId, externalId, referencia });

    if (!alvo) {
      return { mensagemId: null, conversaId: null, mudou: false };
    }

    if (alvo.semExternalId) {
      await tx.$executeRaw`
        UPDATE modulo_atendimento.mensagens
        SET
          external_id = ${externalId},
          envio_estado = ${ESTADOS_DO_ENVIO.ENVIADO}
        WHERE
          tenant_id = ${tenantId}::uuid
          AND id = ${alvo.id}::uuid
      `;
    }

    if (!anteriores.includes(alvo.statusEntrega)) {
      return { mensagemId: alvo.id, conversaId: alvo.conversaId, mudou: alvo.semExternalId };
    }

    await tx.$executeRaw`
      UPDATE modulo_atendimento.mensagens
      SET
        status_entrega = ${status},
        erro_codigo = COALESCE(${erroCodigo}, erro_codigo),
        erro_externo = COALESCE(${erroExterno}, erro_externo)
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${alvo.id}::uuid
    `;

    return { mensagemId: alvo.id, conversaId: alvo.conversaId, mudou: true };
  });
}
