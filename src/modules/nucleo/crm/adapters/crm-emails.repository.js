/**
 * @file ADAPTER: e-mails do lead (M6.4, migration 0130): o endereço da empresa, os e-mails
 * recebidos e enviados, a triagem e os anexos. Tudo pelo RLS do tenant.
 */
import { Prisma } from '@prisma/client';

import { getTenantClient } from '#core/db/tenantClient.js';
import { ROLES } from '#shared/constants/index.js';

import {
  DIRECAO_EMAIL,
  ESTADO_COPIA,
  ESTADO_EMAIL_DO_LEAD,
  LIMITES_EMAIL,
  MANUTENCAO_EMAILS,
  MOTIVO_ANEXO,
  MOTIVO_EMAIL,
  TIPOS_EVENTO_LEAD,
} from '../constants.js';
import { registrarInteracao } from './crm-activities.repository.js';
import { reabrirEntrada } from './crm-emails-entrada.repository.js';
import { inserirEvento } from './crm-lead-events.repository.js';

const FIRST_RESULT_INDEX = 0;
const UM_SO = 1;
const MAIS_DE_UM = 2;

/** Lead em que ainda se escreve. */
const LEAD_ATIVO = Prisma.sql`l.deleted_at IS NULL AND l.anonimizado_em IS NULL`;

/**
 * @typedef {{
 *   id: string, nome: string | null, mime: string | null, tamanho: number | null,
 *   disponivel: boolean, motivo: string | null,
 * }} AnexoLinha
 * @typedef {{
 *   id: string, lead_id: string | null, direcao: string, estado: string, motivo: string | null,
 *   remetente: string | null, remetente_nome: string | null, destinatario: string | null,
 *   assunto: string | null, texto: string | null, automatica: boolean, outro_remetente: boolean,
 *   em_resposta_a: string | null, autor_id: string | null, autor_nome: string | null,
 *   created_at: Date, anexos: AnexoLinha[],
 * }} EmailLinha
 */

const LEITURA = Prisma.sql`
  SELECT
    e.id::text,
    e.lead_id::text,
    e.direcao,
    e.estado,
    e.motivo,
    e.remetente,
    e.remetente_nome,
    e.destinatario,
    e.assunto,
    e.texto,
    e.automatica,
    COALESCE(
      e.direcao = ${DIRECAO_EMAIL.ENTRADA}
      AND lower(btrim(e.remetente)) IS DISTINCT FROM l.dedup_email
      AND e.remetente IS NOT NULL
      AND e.lead_id IS NOT NULL,
      FALSE
    ) AS outro_remetente,
    e.em_resposta_a::text,
    e.autor_id::text,
    u.nome AS autor_nome,
    e.created_at,
    COALESCE(
      (
        SELECT
          jsonb_agg(
            jsonb_build_object(
              'id',
              a.id,
              'nome',
              a.nome,
              'mime',
              a.mime,
              'tamanho',
              a.tamanho_bytes,
              'disponivel',
              a.arquivo_id IS NOT NULL,
              'motivo',
              a.motivo
            )
            ORDER BY
              a.created_at,
              a.id
          )
        FROM
          modulo_crm.crm_email_anexo a
        WHERE
          a.tenant_id = e.tenant_id
          AND a.email_id = e.id
      ),
      '[]'::jsonb
    ) AS anexos
  FROM
    modulo_crm.crm_email e
    LEFT JOIN modulo_crm.leads l ON l.id = e.lead_id
    LEFT JOIN usuarios u ON u.id = e.autor_id
`;

/**
 * @param {Prisma.TransactionClient} tx
 * @param {Prisma.Sql} where
 * @param {{ limite: number, offset: number }} pagina
 * @returns {Promise<{ itens: EmailLinha[], total: number }>}
 */
async function listar(tx, where, { limite, offset }) {
  const [{ total }] = await tx.$queryRaw`
    SELECT
      count(*)::int AS total
    FROM
      modulo_crm.crm_email e
    WHERE
      ${where}
  `;
  const itens = await tx.$queryRaw`
    ${LEITURA}
    WHERE
      ${where}
    ORDER BY
      e.created_at DESC,
      e.id DESC
    LIMIT
      ${limite}
    OFFSET
      ${offset}
  `;

  return { itens, total };
}

/**
 * @param {string} tenantId
 * @param {string} leadId
 * @param {{ limite: number, offset: number }} pagina
 * @returns {Promise<{ lead: { email: string | null, email_opt_out_at: Date | null },
 *   itens: EmailLinha[], total: number } | null>}  `null`: o lead não existe ou está na lixeira
 */
export function listarEmailsDoLead(tenantId, leadId, pagina) {
  return getTenantClient(tenantId, async (tx) => {
    const [lead] = await tx.$queryRaw`
      SELECT
        email,
        email_opt_out_at
      FROM
        modulo_crm.leads
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${leadId}::uuid
        AND deleted_at IS NULL
    `;

    return lead
      ? {
          lead,
          ...(await listar(
            tx,
            Prisma.sql`e.tenant_id = ${tenantId}::uuid AND e.lead_id = ${leadId}::uuid`,
            pagina,
          )),
        }
      : null;
  });
}

/** @param {string} tenantId @param {{ limite: number, offset: number }} pagina */
export function listarTriagem(tenantId, pagina) {
  return getTenantClient(tenantId, (tx) =>
    listar(
      tx,
      Prisma.sql`e.tenant_id = ${tenantId}::uuid AND e.lead_id IS NULL AND e.apagado_em IS NULL`,
      pagina,
    ),
  );
}

/** @param {string} tenantId @param {string} id @returns {Promise<EmailLinha>} */
export function buscarEmail(tenantId, id) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      ${LEITURA}
      WHERE
        e.tenant_id = ${tenantId}::uuid
        AND e.id = ${id}::uuid
    `.then((linhas) => linhas[FIRST_RESULT_INDEX]),
  );
}

// ---------------------------------------------------------------------------
// Endereço da empresa
// ---------------------------------------------------------------------------

/** @param {string} tenantId @returns {Promise<string | null>} */
export function buscarEnderecoPrincipal(tenantId) {
  return getTenantClient(tenantId, async (tx) => {
    const [linha] = await tx.$queryRaw`
      SELECT
        endereco
      FROM
        modulo_crm.crm_email_endereco
      WHERE
        tenant_id = ${tenantId}::uuid
        AND principal
    `;

    return linha?.endereco ?? null;
  });
}

/**
 * O endereço novo como principal; já existindo um principal, ou o endereço sendo de outra
 * empresa, não entra.
 *
 * @param {Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {string} endereco
 * @returns {Promise<number>}
 */
function inserirEndereco(tx, tenantId, endereco) {
  return tx.$executeRaw`
    INSERT INTO
      modulo_crm.crm_email_endereco (endereco, tenant_id)
    VALUES
      (${endereco}, ${tenantId}::uuid)
    ON CONFLICT DO NOTHING
  `;
}

/** @param {string} tenantId @param {string} endereco */
export function criarEndereco(tenantId, endereco) {
  return getTenantClient(tenantId, (tx) => inserirEndereco(tx, tenantId, endereco));
}

class TrocaRecusada extends Error {}

/**
 * Troca o principal: volta a um antigo desta empresa ou cria um novo. O anterior fica.
 *
 * @param {string} tenantId
 * @param {string} endereco
 * @returns {Promise<'trocado' | 'ocupado' | 'limite'>}
 */
export async function trocarEndereco(tenantId, endereco) {
  try {
    return await getTenantClient(tenantId, async (tx) => {
      const atuais = await tx.$queryRaw`
        SELECT
          endereco
        FROM
          modulo_crm.crm_email_endereco
        WHERE
          tenant_id = ${tenantId}::uuid
        FOR UPDATE
      `;
      const jaEhDaEmpresa = atuais.some((linha) => linha.endereco === endereco);

      if (!jaEhDaEmpresa && atuais.length >= LIMITES_EMAIL.ENDERECOS_POR_TENANT) {
        return 'limite';
      }

      await tx.$executeRaw`
        UPDATE modulo_crm.crm_email_endereco
        SET
          principal = FALSE
        WHERE
          tenant_id = ${tenantId}::uuid
          AND principal
      `;

      if (jaEhDaEmpresa) {
        await tx.$executeRaw`
          UPDATE modulo_crm.crm_email_endereco
          SET
            principal = TRUE
          WHERE
            tenant_id = ${tenantId}::uuid
            AND endereco = ${endereco}
        `;
      } else if ((await inserirEndereco(tx, tenantId, endereco)) === 0) {
        // Desfaz a troca do principal.
        throw new TrocaRecusada();
      }

      return 'trocado';
    });
  } catch (erro) {
    if (erro instanceof TrocaRecusada) {
      return 'ocupado';
    }

    throw erro;
  }
}

// ---------------------------------------------------------------------------
// Recebimento
// ---------------------------------------------------------------------------

/**
 * @typedef {{
 *   leadId: string | null, direcao: string, motivo: string | null,
 *   autorId?: string | null, destinatario?: string, emRespostaA?: string | null,
 * }} Destino
 * @typedef {{
 *   provedorId: string, remetente: string, remetenteNome: string | null,
 *   destinatario: string, responderPara: string | null, assunto: string | null,
 *   texto: string | null, messageId: string | null, automatica: boolean,
 *   dmarcPassou: boolean, dmarcReprovou: boolean,
 *   codigo: string | null, respondeA: string[], outrosDestinatarios: string[],
 *   comCopia: boolean, agora: Date,
 * }} RecebidoNovo
 */

/**
 * Os leads ativos com algum destes e-mails, até dois: mais de um já não decide. A trava faz a
 * mesclagem em curso terminar antes, e é a mesma do UPDATE da última interação: dois e-mails do
 * mesmo lead ao mesmo tempo fazem fila em vez de travar um ao outro.
 *
 * @param {Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {string[]} emails
 * @returns {Promise<{ id: string, email: string }[]>}
 */
function leadsDosEmails(tx, tenantId, emails) {
  return tx.$queryRaw`
    SELECT
      l.id::text,
      l.email
    FROM
      modulo_crm.leads l
    WHERE
      l.tenant_id = ${tenantId}::uuid
      AND l.dedup_email = ANY (${emails.map((email) => email.trim().toLowerCase())}::TEXT[])
      AND ${LEAD_ATIVO}
    LIMIT
      ${MAIS_DE_UM}
    FOR NO KEY UPDATE
  `;
}

/**
 * A equipe escreveu direto ao cliente com o endereço da empresa em cópia: o e-mail é uma saída.
 * O remetente tem de ser da equipe e autenticado (qualquer um escreve qualquer remetente), e os
 * outros destinatários, um lead só.
 *
 * @param {Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {RecebidoNovo} email
 * @returns {Promise<Destino | null>}
 */
async function destinoDaEquipe(tx, tenantId, email) {
  if (!email.dmarcPassou || email.outrosDestinatarios.length === 0) {
    return null;
  }

  const remetente = email.remetente.toLowerCase();
  const [equipe] = await tx.$queryRaw`
    SELECT
      (
        SELECT
          id::text
        FROM
          usuarios
        WHERE
          tenant_id = ${tenantId}::uuid
          AND lower(email) = ${remetente}
          AND ativo
          AND role <> ${ROLES.BOT}
        LIMIT
          1
      ) AS usuario_id,
      EXISTS (
        SELECT
          1
        FROM
          modulo_crm.crm_lembrete_config
        WHERE
          tenant_id = ${tenantId}::uuid
          AND lower(email_resposta) = ${remetente}
      ) AS email_resposta
  `;

  if (!equipe.usuario_id && !equipe.email_resposta) {
    return null;
  }

  const leads = await leadsDosEmails(tx, tenantId, email.outrosDestinatarios);

  return leads.length === UM_SO
    ? {
        leadId: leads[FIRST_RESULT_INDEX].id,
        direcao: DIRECAO_EMAIL.SAIDA,
        motivo: null,
        autorId: equipe.usuario_id,
        destinatario: leads[FIRST_RESULT_INDEX].email,
      }
    : null;
}

/**
 * O e-mail a que este responde: pelo código do endereço (o id do e-mail ou do lembrete) ou, sem
 * ele, pelo Message-ID citado. `ativo: false`: o lead dele está na lixeira ou foi anonimizado.
 *
 * @param {Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {Pick<RecebidoNovo, 'codigo' | 'respondeA'>} email
 * @returns {Promise<{ lead_id: string, email_id: string | null, ativo: boolean } | undefined>}
 */
function mensagemRespondida(tx, tenantId, { codigo, respondeA }) {
  return tx.$queryRaw`
    SELECT
      l.id::text AS lead_id,
      r.email_id::text,
      ${LEAD_ATIVO} AS ativo
    FROM
      (
        SELECT
          e.lead_id,
          e.id AS email_id,
          e.id = ${codigo}::uuid AS pelo_codigo
        FROM
          modulo_crm.crm_email e
        WHERE
          e.tenant_id = ${tenantId}::uuid
          AND (
            e.id = ${codigo}::uuid
            OR e.message_id = ANY (${respondeA}::TEXT[])
          )
        UNION ALL
        SELECT
          v.lead_id,
          NULL,
          TRUE
        FROM
          modulo_crm.crm_lembrete_envio v
        WHERE
          v.tenant_id = ${tenantId}::uuid
          AND v.id = ${codigo}::uuid
      ) r
      JOIN modulo_crm.leads l ON l.id = r.lead_id
    ORDER BY
      r.pelo_codigo DESC NULLS LAST,
      ativo DESC
    LIMIT
      1
    FOR NO KEY UPDATE OF
      l
  `.then((linhas) => linhas[FIRST_RESULT_INDEX]);
}

/**
 * De quem é o e-mail recebido. Na dúvida, a triagem: nunca cria lead.
 *
 * @param {Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {RecebidoNovo} email
 * @returns {Promise<Destino>}
 */
async function destinoDoRecebido(tx, tenantId, email) {
  const daEquipe = await destinoDaEquipe(tx, tenantId, email);

  if (daEquipe) {
    return daEquipe;
  }

  const entrada = { direcao: DIRECAO_EMAIL.ENTRADA, leadId: null, motivo: null };

  if (email.dmarcReprovou) {
    return { ...entrada, motivo: MOTIVO_EMAIL.NAO_AUTENTICADO };
  }

  const respondida = await mensagemRespondida(tx, tenantId, email);

  // Lead na lixeira: não procura outro pelo remetente, que pode ser um homônimo.
  if (respondida && !respondida.ativo) {
    return { ...entrada, motivo: MOTIVO_EMAIL.REMETENTE_DESCONHECIDO };
  }

  if (respondida) {
    return { ...entrada, leadId: respondida.lead_id, emRespostaA: respondida.email_id };
  }

  const leads = await leadsDosEmails(tx, tenantId, [email.remetente]);

  if (leads.length === UM_SO) {
    return { ...entrada, leadId: leads[FIRST_RESULT_INDEX].id };
  }

  return {
    ...entrada,
    motivo: leads.length === 0 ? MOTIVO_EMAIL.REMETENTE_DESCONHECIDO : MOTIVO_EMAIL.MAIS_DE_UM_LEAD,
  };
}

/**
 * O histórico e a última interação do lead: a resposta automática só entra no histórico.
 *
 * @param {Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {{ id: string, leadId: string, direcao: string, automatica?: boolean, autorId?: string | null, em: Date }} email
 */
async function registrarNoLead(tx, tenantId, { id, leadId, direcao, automatica, autorId, em }) {
  await inserirEvento(tx, tenantId, leadId, {
    tipo:
      direcao === DIRECAO_EMAIL.ENTRADA
        ? TIPOS_EVENTO_LEAD.EMAIL_RECEBIDO
        : TIPOS_EVENTO_LEAD.EMAIL_ENVIADO,
    autorId,
    detalhes: { emailId: id },
  });

  if (!automatica) {
    await registrarInteracao(tx, tenantId, leadId, em);
  }
}

/**
 * Grava o recebido uma vez (`provedor_id`), já no lead certo ou na triagem.
 *
 * @param {string} tenantId
 * @param {RecebidoNovo} email
 * @returns {Promise<{ id: string, novo: boolean } | null>}  `null`: já foi
 *   descartado ou anonimizado, e não volta
 */
export function gravarRecebido(tenantId, email) {
  return getTenantClient(tenantId, async (tx) => {
    const jaGravado = () => tx.$queryRaw`
      SELECT
        id::text,
        apagado_em
      FROM
        modulo_crm.crm_email
      WHERE
        tenant_id = ${tenantId}::uuid
        AND provedor_id = ${email.provedorId}
    `;
    /** @param {{ id: string, apagado_em: Date | null }[]} linhas */
    const resumo = ([linha]) => (linha.apagado_em ? null : { id: linha.id, novo: false });
    const existente = await jaGravado();

    if (existente.length > 0) {
      return resumo(existente);
    }

    const destino = await destinoDoRecebido(tx, tenantId, email);
    const doCliente = destino.direcao === DIRECAO_EMAIL.ENTRADA;
    const copiar = Boolean(email.comCopia && destino.leadId && doCliente && !email.automatica);
    const [novo] = await tx.$queryRaw`
      INSERT INTO
        modulo_crm.crm_email (
          tenant_id,
          lead_id,
          direcao,
          estado,
          motivo,
          provedor_id,
          remetente,
          remetente_nome,
          destinatario,
          responder_para,
          assunto,
          texto,
          message_id,
          em_resposta_a,
          automatica,
          autor_id,
          copia
        )
      VALUES
        (
          ${tenantId}::uuid,
          ${destino.leadId}::uuid,
          ${destino.direcao},
          ${doCliente ? ESTADO_EMAIL_DO_LEAD.RECEBIDO : ESTADO_EMAIL_DO_LEAD.ENVIADO},
          ${destino.motivo},
          ${email.provedorId},
          ${email.remetente},
          ${email.remetenteNome},
          ${destino.destinatario ?? email.destinatario},
          ${email.responderPara},
          ${email.assunto},
          ${email.texto},
          ${email.messageId},
          ${destino.emRespostaA ?? null}::uuid,
          ${email.automatica},
          ${destino.autorId ?? null}::uuid,
          CASE
            WHEN ${copiar}
            AND EXISTS (
              SELECT
                1
              FROM
                modulo_crm.crm_lembrete_config
              WHERE
                tenant_id = ${tenantId}::uuid
                AND lower(email_resposta) <> ${email.remetente.toLowerCase()}
            ) THEN ${ESTADO_COPIA.PENDENTE}
          END
        )
      ON CONFLICT (tenant_id, provedor_id) DO NOTHING
      RETURNING
        id::text
    `;

    if (!novo) {
      return resumo(await jaGravado());
    }

    if (destino.leadId) {
      await registrarNoLead(tx, tenantId, {
        id: novo.id,
        leadId: destino.leadId,
        direcao: destino.direcao,
        automatica: email.automatica,
        autorId: destino.autorId,
        em: email.agora,
      });
    }

    return { id: novo.id, novo: true };
  });
}

/**
 * O que o aviso no sino precisa: o lead e quem avisar (o responsável e quem escreveu a mensagem
 * respondida, se ativos).
 *
 * @param {string} tenantId
 * @param {string} emailId
 * @returns {Promise<{ lead_id: string | null, lead_nome: string | null, direcao: string,
 *   automatica: boolean, usuarios: { id: string, papel: string }[] } | undefined>}
 */
export function buscarParaAvisar(tenantId, emailId) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      SELECT
        e.lead_id::text,
        l.nome AS lead_nome,
        e.direcao,
        e.automatica,
        ARRAY(
          SELECT
            jsonb_build_object('id', u.id, 'papel', u.role)
          FROM
            usuarios u
          WHERE
            u.tenant_id = e.tenant_id
            AND u.id IN (l.usuario_responsavel_id, r.autor_id)
            AND u.ativo
            AND u.role <> ${ROLES.BOT}
        ) AS usuarios
      FROM
        modulo_crm.crm_email e
        LEFT JOIN modulo_crm.leads l ON l.id = e.lead_id
        LEFT JOIN modulo_crm.crm_email r ON r.id = e.em_resposta_a
      WHERE
        e.tenant_id = ${tenantId}::uuid
        AND e.id = ${emailId}::uuid
    `.then((linhas) => linhas[FIRST_RESULT_INDEX]),
  );
}

// ---------------------------------------------------------------------------
// Triagem
// ---------------------------------------------------------------------------

/**
 * Liga o e-mail ao lead e devolve o aviso à fila, que baixa os anexos. Reabrir antes do commit
 * não deixa um sem o outro: o worker que se adiantar espera a trava em `registrarAnexos`.
 *
 * @param {string} tenantId
 * @param {string} emailId
 * @param {string} leadId
 * @returns {Promise<boolean>} `false`: o e-mail não está na triagem ou o lead não está ativo
 */
export function vincularDaTriagem(tenantId, emailId, leadId) {
  return getTenantClient(tenantId, async (tx) => {
    // A trava espera a anonimização ou a mesclagem em curso, e o `ativo` vale depois dela.
    const [lead] = await tx.$queryRaw`
      SELECT
        l.id
      FROM
        modulo_crm.leads l
      WHERE
        l.tenant_id = ${tenantId}::uuid
        AND l.id = ${leadId}::uuid
        AND ${LEAD_ATIVO}
      FOR NO KEY UPDATE
    `;
    const [email] = lead
      ? await tx.$queryRaw`
        UPDATE modulo_crm.crm_email e
        SET
          lead_id = ${leadId}::uuid,
          motivo = NULL,
          updated_at = now()
        WHERE
          e.tenant_id = ${tenantId}::uuid
          AND e.id = ${emailId}::uuid
          AND e.lead_id IS NULL
          AND e.apagado_em IS NULL
        RETURNING
          e.id::text,
          e.direcao,
          e.automatica,
          e.created_at,
          e.provedor_id
      `
      : [];

    if (!email) {
      return false;
    }

    await registrarNoLead(tx, tenantId, { ...email, leadId, em: email.created_at });
    await reabrirEntrada(email.provedor_id, new Date());

    return true;
  });
}

/**
 * Apaga o conteúdo dos e-mails do `alvo`, deixa a linha como marca e solta os anexos: a manutenção
 * apaga os arquivos. O e-mail antes do anexo, a ordem de quem registra anexos.
 *
 * @param {Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {Prisma.Sql} alvo  sobre `e` = crm_email
 * @returns {Promise<number>}
 */
async function apagarConteudo(tx, tenantId, alvo) {
  const apagados = await tx.$queryRaw`
    UPDATE modulo_crm.crm_email e
    SET
      remetente = NULL,
      remetente_nome = NULL,
      destinatario = NULL,
      responder_para = NULL,
      assunto = NULL,
      texto = NULL,
      message_id = NULL,
      copia = NULL,
      updated_at = now(),
      apagado_em = now()
    WHERE
      e.tenant_id = ${tenantId}::uuid
      AND e.apagado_em IS NULL
      AND ${alvo}
    RETURNING
      e.id::text
  `;

  await tx.$executeRaw`
    UPDATE modulo_crm.crm_email_anexo
    SET
      email_id = NULL,
      nome = NULL
    WHERE
      tenant_id = ${tenantId}::uuid
      AND email_id = ANY (${apagados.map(({ id }) => id)}::UUID[])
  `;

  return apagados.length;
}

/** @param {string} tenantId @param {string} emailId */
export function descartarDaTriagem(tenantId, emailId) {
  return getTenantClient(tenantId, (tx) =>
    apagarConteudo(tx, tenantId, Prisma.sql`e.id = ${emailId}::uuid AND e.lead_id IS NULL`),
  );
}

// ---------------------------------------------------------------------------
// Envio
// ---------------------------------------------------------------------------

/** Os escritos à mão pela plataforma desde `desde`; o que falhou não conta. */
const contarEnviados = (tx, tenantId, desde) => tx.$queryRaw`
  SELECT
    count(*)::int AS total
  FROM
    modulo_crm.crm_email
  WHERE
    tenant_id = ${tenantId}::uuid
    AND chave IS NOT NULL
    AND estado <> ${ESTADO_EMAIL_DO_LEAD.FALHOU}
    AND created_at >= ${desde}
`;

/** @param {string} tenantId @param {Date} desde @returns {Promise<number>} */
export function contarEnviadosDesde(tenantId, desde) {
  return getTenantClient(
    tenantId,
    async (tx) => (await contarEnviados(tx, tenantId, desde))[FIRST_RESULT_INDEX].total,
  );
}

/**
 * Reserva o envio (`enviando`) sob uma trava por tenant: nem o limite do dia nem a chave do
 * navegador passam com dois cliques juntos.
 *
 * @param {string} tenantId
 * @param {{
 *   id: string, leadId: string, chave: string, autorId: string, remetente: string,
 *   assunto: string, texto: string, messageId: string, emRespostaA?: string,
 *   limite: number, desde: Date,
 * }} dados
 * @returns {Promise<
 *   | { recusa: 'chave' | 'lead' | 'sem_email' | 'resposta' | 'limite' }
 *   | { existente: string }
 *   | { destinatario: string, respondeA: string | null }
 * >}
 */
export function reservarEnvio(tenantId, dados) {
  return getTenantClient(tenantId, async (tx) => {
    await tx.$executeRaw`
      SELECT
        pg_advisory_xact_lock(hashtextextended (${`crm_email:${tenantId}`}, 0))
    `;

    const [mesma] = await tx.$queryRaw`
      SELECT
        id::text,
        lead_id::text
      FROM
        modulo_crm.crm_email
      WHERE
        tenant_id = ${tenantId}::uuid
        AND chave = ${dados.chave}::uuid
    `;

    if (mesma) {
      return mesma.lead_id === dados.leadId ? { existente: mesma.id } : { recusa: 'chave' };
    }

    const [lead] = await tx.$queryRaw`
      SELECT
        l.email
      FROM
        modulo_crm.leads l
      WHERE
        l.tenant_id = ${tenantId}::uuid
        AND l.id = ${dados.leadId}::uuid
        AND ${LEAD_ATIVO}
      FOR SHARE
    `;

    if (!lead) {
      return { recusa: 'lead' };
    }

    if (!lead.email) {
      return { recusa: 'sem_email' };
    }

    const [respondido] = dados.emRespostaA
      ? await tx.$queryRaw`
        SELECT
          message_id
        FROM
          modulo_crm.crm_email
        WHERE
          tenant_id = ${tenantId}::uuid
          AND id = ${dados.emRespostaA}::uuid
          AND lead_id = ${dados.leadId}::uuid
      `
      : [{ message_id: null }];

    if (!respondido) {
      return { recusa: 'resposta' };
    }

    const [{ total }] = await contarEnviados(tx, tenantId, dados.desde);

    if (total >= dados.limite) {
      return { recusa: 'limite' };
    }

    await tx.$executeRaw`
      INSERT INTO
        modulo_crm.crm_email (
          id,
          tenant_id,
          lead_id,
          direcao,
          estado,
          chave,
          remetente,
          destinatario,
          assunto,
          texto,
          message_id,
          em_resposta_a,
          autor_id
        )
      VALUES
        (
          ${dados.id}::uuid,
          ${tenantId}::uuid,
          ${dados.leadId}::uuid,
          ${DIRECAO_EMAIL.SAIDA},
          ${ESTADO_EMAIL_DO_LEAD.ENVIANDO},
          ${dados.chave}::uuid,
          ${dados.remetente},
          ${lead.email},
          ${dados.assunto},
          ${dados.texto},
          ${dados.messageId},
          ${dados.emRespostaA ?? null}::uuid,
          ${dados.autorId}::uuid
        )
    `;

    return { destinatario: lead.email, respondeA: respondido.message_id };
  });
}

/**
 * @param {string} tenantId
 * @param {string} id
 * @param {{ motivo: string | null, agora: Date }} resultado  `motivo`: falhou
 */
export function concluirEnvio(tenantId, id, { motivo, agora }) {
  return getTenantClient(tenantId, async (tx) => {
    const [email] = await tx.$queryRaw`
      UPDATE modulo_crm.crm_email
      SET
        estado = ${motivo ? ESTADO_EMAIL_DO_LEAD.FALHOU : ESTADO_EMAIL_DO_LEAD.ENVIADO},
        motivo = ${motivo},
        updated_at = now()
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${id}::uuid
        AND estado = ${ESTADO_EMAIL_DO_LEAD.ENVIANDO}
      RETURNING
        lead_id::text,
        autor_id::text
    `;

    if (email && !motivo) {
      await registrarNoLead(tx, tenantId, {
        id,
        leadId: email.lead_id,
        direcao: DIRECAO_EMAIL.SAIDA,
        autorId: email.autor_id,
        em: agora,
      });
    }
  });
}

// ---------------------------------------------------------------------------
// Anexos
// ---------------------------------------------------------------------------

/** Marca, no lugar do id do provedor, de que a lista de anexos não veio. */
const SEM_LISTA = 'sem-lista';

/**
 * Registra os anexos de um e-mail; com o conteúdo já apagado, nenhum entra. A trava no e-mail faz
 * o descarte e a anonimização virem antes ou depois, nunca no meio.
 *
 * @param {string} tenantId
 * @param {string} emailId
 * @param {{ provedorId: string, nome: string | null, mime: string | null, tamanho: number | null,
 *   motivo: string | null }[] | null} anexos  `null`: o provedor não devolveu a lista
 * @returns {Promise<string | null>} o lead do e-mail agora; `null`: na triagem ou já apagado
 */
export function registrarAnexos(tenantId, emailId, anexos) {
  return getTenantClient(tenantId, async (tx) => {
    const [email] = await tx.$queryRaw`
      SELECT
        lead_id::text
      FROM
        modulo_crm.crm_email
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${emailId}::uuid
        AND apagado_em IS NULL
      FOR SHARE
    `;

    if (!email) {
      return null;
    }

    if (anexos) {
      await tx.$executeRaw`
        DELETE FROM modulo_crm.crm_email_anexo
        WHERE
          tenant_id = ${tenantId}::uuid
          AND email_id = ${emailId}::uuid
          AND provedor_id = ${SEM_LISTA}
      `;
    }

    const linhas = anexos ?? [
      {
        provedorId: SEM_LISTA,
        nome: null,
        mime: null,
        tamanho: null,
        motivo: MOTIVO_ANEXO.FALHA_AO_LISTAR,
      },
    ];

    if (linhas.length === 0) {
      return email.lead_id;
    }

    const valores = linhas.map(
      (anexo) => Prisma.sql`(
        ${tenantId}::uuid, ${emailId}::uuid, ${anexo.provedorId}, ${anexo.nome}, ${anexo.mime},
        ${anexo.tamanho}::bigint, ${anexo.motivo}, clock_timestamp()
      )`,
    );

    await tx.$executeRaw`
      INSERT INTO
        modulo_crm.crm_email_anexo (tenant_id, email_id, provedor_id, nome, mime, tamanho_bytes, motivo, created_at)
      VALUES
        ${Prisma.join(valores)}
      ON CONFLICT (email_id, provedor_id) DO NOTHING
    `;

    return email.lead_id;
  });
}

/** Os que ainda faltam baixar. @param {string} tenantId @param {string} emailId */
export function buscarAnexosPendentes(tenantId, emailId) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        id::text,
        provedor_id
      FROM
        modulo_crm.crm_email_anexo
      WHERE
        tenant_id = ${tenantId}::uuid
        AND email_id = ${emailId}::uuid
        AND arquivo_id IS NULL
        AND motivo IS NULL
      ORDER BY
        created_at
    `,
  );
}

/**
 * @param {string} tenantId
 * @param {string} anexoId
 * @param {{ arquivoId?: string, tamanho?: number, motivo?: string }} resultado
 * @returns {Promise<number>} 0: o e-mail foi apagado ou anonimizado enquanto o anexo baixava
 */
export function concluirAnexo(tenantId, anexoId, { arquivoId, tamanho, motivo }) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      UPDATE modulo_crm.crm_email_anexo
      SET
        arquivo_id = ${arquivoId ?? null}::uuid,
        tamanho_bytes = COALESCE(${tamanho ?? null}::bigint, tamanho_bytes),
        motivo = ${motivo ?? null}
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${anexoId}::uuid
        AND email_id IS NOT NULL
        AND arquivo_id IS NULL
    `,
  );
}

/**
 * O anexo guardado, pelo id dele ou do arquivo. Lead na lixeira não abre.
 *
 * @param {string} tenantId
 * @param {{ anexoId?: string, arquivoId?: string }} alvo
 * @returns {Promise<{ arquivo_id: string, lead_id: string | null } | undefined>}
 */
export function buscarAnexo(tenantId, { anexoId, arquivoId }) {
  return getTenantClient(tenantId, (tx) =>
    tx.$queryRaw`
      SELECT
        a.arquivo_id::text,
        e.lead_id::text
      FROM
        modulo_crm.crm_email_anexo a
        JOIN modulo_crm.crm_email e ON e.id = a.email_id
        LEFT JOIN modulo_crm.leads l ON l.id = e.lead_id
      WHERE
        a.tenant_id = ${tenantId}::uuid
        AND a.arquivo_id IS NOT NULL
        AND l.deleted_at IS NULL
        AND (
          a.id = ${anexoId ?? null}::uuid
          OR a.arquivo_id = ${arquivoId ?? null}::uuid
        )
    `.then((linhas) => linhas[FIRST_RESULT_INDEX]),
  );
}

// ---------------------------------------------------------------------------
// Anonimização, mesclagem e manutenção
// ---------------------------------------------------------------------------

/**
 * O lead descartado passa os e-mails ao que fica: as respostas seguem o mesmo caminho.
 *
 * @param {Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {{ principalId: string, secundarioId: string }} ids
 */
export function moverEmailsNaMesclagem(tx, tenantId, { principalId, secundarioId }) {
  return tx.$executeRaw`
    UPDATE modulo_crm.crm_email
    SET
      lead_id = ${principalId}::uuid
    WHERE
      tenant_id = ${tenantId}::uuid
      AND lead_id = ${secundarioId}::uuid
  `;
}

/**
 * LGPD: apaga conteúdo e endereços, solta os anexos (a manutenção apaga os arquivos) e tira da
 * triagem o que veio dos e-mails da pessoa. Antes de o lead perder o e-mail.
 *
 * @param {Prisma.TransactionClient} tx
 * @param {string} tenantId
 * @param {string[]} leadIds
 */
export function anonimizarEmailsDasPessoas(tx, tenantId, leadIds) {
  return apagarConteudo(
    tx,
    tenantId,
    Prisma.sql`(
      e.lead_id = ANY (${leadIds}::UUID[])
      OR (
        e.lead_id IS NULL
        AND lower(btrim(e.remetente)) IN (
          SELECT
            dedup_email
          FROM
            modulo_crm.leads
          WHERE
            tenant_id = ${tenantId}::uuid
            AND id = ANY (${leadIds}::UUID[])
        )
      )
    )`,
  );
}

/** O envio que o processo não terminou vira falha, sem reenviar. @param {string} tenantId @param {Date} antesDe */
export function falharEnviosPresos(tenantId, antesDe) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      UPDATE modulo_crm.crm_email
      SET
        estado = ${ESTADO_EMAIL_DO_LEAD.FALHOU},
        motivo = ${MOTIVO_EMAIL.INTERROMPIDO},
        updated_at = now()
      WHERE
        tenant_id = ${tenantId}::uuid
        AND estado = ${ESTADO_EMAIL_DO_LEAD.ENVIANDO}
        AND updated_at < ${antesDe}
    `,
  );
}

/** @param {string} tenantId @param {Date} antesDe */
export function apagarTriagemAntiga(tenantId, antesDe) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      DELETE FROM modulo_crm.crm_email
      WHERE
        tenant_id = ${tenantId}::uuid
        AND lead_id IS NULL
        AND created_at < ${antesDe}
    `,
  );
}

/** @param {string} tenantId @returns {Promise<{ id: string, arquivo_id: string | null }[]>} */
export function buscarAnexosSoltos(tenantId) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        id::text,
        arquivo_id::text
      FROM
        modulo_crm.crm_email_anexo
      WHERE
        tenant_id = ${tenantId}::uuid
        AND email_id IS NULL
      LIMIT
        ${MANUTENCAO_EMAILS.LOTE}
    `,
  );
}

/** @param {string} tenantId @param {string[]} ids */
export function apagarAnexos(tenantId, ids) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      DELETE FROM modulo_crm.crm_email_anexo
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ANY (${ids}::UUID[])
    `,
  );
}

/**
 * Reserva as cópias por mandar: a tentativa conta antes do envio, e a próxima espera.
 *
 * @param {string} tenantId
 * @param {{ agora: Date, tentadaAntesDe: Date }} prazo
 * @returns {Promise<{
 *   id: string, lead_id: string, lead_nome: string, remetente: string, remetente_nome: string | null,
 *   responder_para: string | null, assunto: string | null, texto: string | null,
 *   anexos: number, copia_tentativas: number, email_resposta: string | null,
 * }[]>}
 */
export function reservarCopias(tenantId, { agora, tentadaAntesDe }) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      UPDATE modulo_crm.crm_email e
      SET
        copia_tentativas = e.copia_tentativas + 1,
        updated_at = ${agora}
      FROM
        modulo_crm.leads l
      WHERE
        e.id IN (
          SELECT
            id
          FROM
            modulo_crm.crm_email
          WHERE
            tenant_id = ${tenantId}::uuid
            AND copia = ${ESTADO_COPIA.PENDENTE}
            AND (
              copia_tentativas = 0
              OR updated_at <= ${tentadaAntesDe}
            )
          ORDER BY
            created_at
          LIMIT
            ${MANUTENCAO_EMAILS.COPIA_LOTE}
          FOR UPDATE
            SKIP LOCKED
        )
        AND l.id = e.lead_id
      RETURNING
        e.id::text,
        e.lead_id::text,
        l.nome AS lead_nome,
        e.remetente,
        e.remetente_nome,
        e.responder_para,
        e.assunto,
        e.texto,
        e.copia_tentativas,
        (
          SELECT
            count(*)::int
          FROM
            modulo_crm.crm_email_anexo a
          WHERE
            a.email_id = e.id
            AND a.provedor_id <> ${SEM_LISTA}
        ) AS anexos,
        (
          SELECT
            c.email_resposta
          FROM
            modulo_crm.crm_lembrete_config c
          WHERE
            c.tenant_id = e.tenant_id
        ) AS email_resposta
    `,
  );
}

/** @param {string} tenantId @param {string} emailId @param {string} copia */
export function concluirCopia(tenantId, emailId, copia) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$executeRaw`
      UPDATE modulo_crm.crm_email
      SET
        copia = ${copia}
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${emailId}::uuid
        AND copia IS NOT NULL
    `,
  );
}
