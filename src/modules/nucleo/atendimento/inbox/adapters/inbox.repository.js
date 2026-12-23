/**
 * @file ADAPTER: leituras do inbox (S1-E01 e INB-03) pela RLS do tenant: a lista de conversas com o
 * contato, o responsável e a última mensagem (com o recorte pelo bot); o cabeçalho de uma conversa;
 * as mensagens da conversa com a mídia (só metadados do C5) e a citação; e as contagens dos filtros.
 * Só lê. Quem pode ver o quê (EQP-06) é decidido no service, que passa o recorte pronto.
 * @layer repository
 */
import { Prisma } from '@prisma/client';

import { getTenantClient } from '#core/db/tenantClient.js';
import { PERSONA_DO_ASSISTENTE_PADRAO } from '#modules/nucleo/atendimento/configuracao/constants.js';
import { MODOS_DA_IA, STATUS_DA_CONVERSA } from '#modules/nucleo/atendimento/constants.js';

import { RECORTES_DA_LISTA } from '../constants.js';
import { condicaoDaSituacao } from './situacao.sql.js';

/**
 * Recorte pelo responsável, já decidido pelo service: `todos`, ou a união de "atribuídas a
 * `usuarioId`" e "sem dono".
 *
 * @typedef {{ todos: boolean, usuarioId: string | null, semDono: boolean }} RecorteDeResponsavel
 *
 * @typedef {{ em: string, id: string, seq?: string }} Posicao  o cursor já lido (`seq` só nas
 *   mensagens, R-28)
 */

/** Quanto do texto da mensagem volta para montar o trecho da busca. */
const TAMANHO_DO_TEXTO_DA_BUSCA = 4000;

const NOME_PADRAO_DO_ASSISTENTE = PERSONA_DO_ASSISTENTE_PADRAO.nomeAssistente;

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
      v.fila_id::text AS "filaId",
      fi.nome AS "filaNome",
      v.janela_24h_expira_em AS "janelaExpiraEm",
      v.aguardando_humano_desde AS "aguardandoHumanoDesde",
      v.situacao,
      v.adiada_ate AS "adiadaAte",
      v.transbordo_gatilho AS "transbordoGatilho",
      v.transbordo_motivo AS "transbordoMotivo",
      v.transbordo_termo AS "transbordoTermo",
      (
        SELECT
          rp.id::text
        FROM
          modulo_atendimento.rascunhos_bot rp
        WHERE
          rp.tenant_id = v.tenant_id
          AND rp.conversa_id = v.id
          AND rp.estado IN ('pendente', 'vencido')
      ) AS "rascunhoPendenteId",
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
      LEFT JOIN modulo_atendimento.filas fi ON fi.tenant_id = v.tenant_id
      AND fi.id = v.fila_id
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
          m.seq DESC
        LIMIT
          1
      ) um ON TRUE
  `;
}

/** @param {RecorteDeResponsavel} recorte */
export function condicaoDoResponsavel({ todos, usuarioId, semDono }) {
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

/** S3-C01: só as conversas da fila pedida. @param {string | undefined} filaId */
const condicaoDaFila = (filaId) =>
  filaId ? Prisma.sql`v.fila_id = ${filaId}::uuid` : Prisma.sql`TRUE`;

/** @param {string[] | undefined} status */
const condicaoDoStatus = (status) =>
  status?.length ? Prisma.sql`v.status = ANY(${status}::text[])` : Prisma.sql`TRUE`;

/**
 * Filtro por etiqueta de conversa (INB-20): `ou` traz a conversa com ao menos uma das etiquetas,
 * `e`, a que tem todas. Id que não é do tenant nunca casa (a RLS e o `tenant_id` do vínculo).
 *
 * @param {string[] | undefined} etiquetas  ids, sem repetição
 * @param {string} [modo]  `e` ou `ou`
 */
function condicaoDasEtiquetas(etiquetas, modo) {
  if (!etiquetas?.length) {
    return Prisma.sql`TRUE`;
  }

  const vinculadas = Prisma.sql`
    SELECT
      COUNT(*)
    FROM
      modulo_atendimento.conversa_etiquetas ce
    WHERE
      ce.tenant_id = v.tenant_id
      AND ce.conversa_id = v.id
      AND ce.etiqueta_id = ANY (${etiquetas}::UUID[])
  `;

  return modo === 'e'
    ? Prisma.sql`(${vinculadas}) = ${etiquetas.length}`
    : Prisma.sql`(${vinculadas}) > 0`;
}

/**
 * O texto da mensagem como o índice GIN da migration 0197 o guarda (minúsculas, sem acento,
 * conteúdo + transcrição). Mesma expressão do índice: mudar aqui exige mudar lá.
 *
 * @param {string} alias  o alias da tabela de mensagens
 */
const textoDaMensagemNormalizado = (alias) =>
  Prisma.raw(`to_tsvector(
    'portuguese'::regconfig,
    translate(
      lower(coalesce(${alias}.conteudo, '') || ' ' || coalesce(${alias}.transcricao, '')),
      'áàâãäåéèêëíìîïóòôõöúùûüçñ',
      'aaaaaaeeeeiiiiooooouuuucn'
    )
  )`);

/**
 * S2-G04: a conversa `v` casa com a busca se (a) alguma mensagem casa (índice GIN, prefixo por
 * termo, todos os termos), (b) o nome do perfil tem todos os termos, (c) o telefone tem os dígitos
 * (só se o leitor vê telefone) ou (d) a pessoa vinculada está entre as que o CRM achou. O texto
 * sempre vai como parâmetro (nunca concatenado) e a consulta nunca é registrada em log.
 *
 * @typedef {{ termos: string[], tsquery: string | null, digitos: string | null, pessoaIds: string[], comTelefone: boolean }} BuscaDoInbox
 * @param {BuscaDoInbox | undefined} busca
 */
function condicaoDaBusca(busca) {
  if (!busca) {
    return Prisma.sql`TRUE`;
  }

  const partes = [];

  if (busca.tsquery) {
    partes.push(Prisma.sql`
      EXISTS (
        SELECT
          1
        FROM
          modulo_atendimento.mensagens bm
        WHERE
          bm.tenant_id = v.tenant_id
          AND bm.conversa_id = v.id
          AND ${textoDaMensagemNormalizado('bm')} @@ to_tsquery('portuguese'::regconfig, ${busca.tsquery})
      )
    `);

    const nome = Prisma.sql`translate(lower(coalesce(c.nome_perfil, '')), 'áàâãäåéèêëíìîïóòôõöúùûüçñ', 'aaaaaaeeeeiiiiooooouuuucn')`;

    partes.push(
      Prisma.sql`(${Prisma.join(
        busca.termos.map((termo) => Prisma.sql`position(${termo} in ${nome}) > 0`),
        ' AND ',
      )})`,
    );
  }

  if (busca.digitos && busca.comTelefone) {
    partes.push(Prisma.sql`position(${busca.digitos} in c.identificador_externo) > 0`);
  }

  if (busca.pessoaIds.length) {
    partes.push(Prisma.sql`v.lead_id = ANY(${busca.pessoaIds}::uuid[])`);
  }

  // Texto sem nenhum termo útil (só símbolos) não casa com nada.
  return partes.length ? Prisma.sql`(${Prisma.join(partes, ' OR ')})` : Prisma.sql`FALSE`;
}

/** Há rascunho do bot pendente na conversa `v` (S1-D01). */
const COM_RASCUNHO_PENDENTE = Prisma.sql`
  EXISTS (
    SELECT
      1
    FROM
      modulo_atendimento.rascunhos_bot rp
    WHERE
      rp.tenant_id = v.tenant_id
      AND rp.conversa_id = v.id
      AND rp.estado IN ('pendente', 'vencido')
  )
`;

/**
 * Recorte pelo bot (INB-03). `com_bot` é o autopiloto sem transbordo pendente;
 * `aguardando_humano` é a conversa transbordada (S1-D04); `aguardando_aprovacao`, a com rascunho
 * pendente (S1-D01). Todos excluem a resolvida. Sem recorte: nenhuma condição.
 *
 * @param {string | null | undefined} recorte  `RECORTES_DA_LISTA`
 */
function condicaoDoRecorteDoBot(recorte) {
  if (recorte === RECORTES_DA_LISTA.COM_BOT) {
    return Prisma.sql`(v.modo_ia = ${MODOS_DA_IA.AUTOPILOT} AND v.aguardando_humano_desde IS NULL AND v.status <> ${STATUS_DA_CONVERSA.RESOLVIDA})`;
  }

  if (recorte === RECORTES_DA_LISTA.AGUARDANDO_HUMANO) {
    return Prisma.sql`(v.aguardando_humano_desde IS NOT NULL AND v.status <> ${STATUS_DA_CONVERSA.RESOLVIDA})`;
  }

  if (recorte === RECORTES_DA_LISTA.AGUARDANDO_APROVACAO) {
    return Prisma.sql`(${COM_RASCUNHO_PENDENTE} AND v.status <> ${STATUS_DA_CONVERSA.RESOLVIDA})`;
  }

  return Prisma.sql`TRUE`;
}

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
 * @param {{ recorte: RecorteDeResponsavel, recorteDoBot?: string | null, status?: string[], etiquetas?: string[], etiquetasModo?: string, fila?: string, busca?: BuscaDoInbox, posicao: Posicao | null, quantos: number, tamanhoDoResumo: number }} consulta
 * @returns {Promise<any[]>}
 */
export function listarConversasDoInbox(tenantId, consulta) {
  const {
    recorte,
    recorteDoBot,
    status,
    situacao,
    etiquetas,
    etiquetasModo,
    fila,
    busca,
    posicao,
    quantos,
    tamanhoDoResumo,
  } = consulta;

  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      ${conversaDoInbox(tamanhoDoResumo)}
      WHERE
        v.tenant_id = ${tenantId}::uuid
        AND ${condicaoDoResponsavel(recorte)}
        AND ${condicaoDoRecorteDoBot(recorteDoBot)}
        AND ${condicaoDoStatus(status)}
        AND ${condicaoDaSituacao(situacao)}
        AND ${condicaoDasEtiquetas(etiquetas, etiquetasModo)}
        AND ${condicaoDaFila(fila)}
        AND ${condicaoDaBusca(busca)}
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
 * S2-G04: de cada conversa da página, a mensagem MAIS RECENTE que casa com a busca (para o trecho
 * destacado). Conversa sem mensagem que case (achada pelo contato ou pela pessoa) não volta.
 *
 * @param {string} tenantId
 * @param {string[]} conversaIds
 * @param {string} tsquery  só `[a-z0-9]`, `:*` e `&` (de `prepararBusca`)
 * @returns {Promise<{ conversaId: string, mensagemId: string, texto: string }[]>}
 */
export function buscarMensagensQueCasam(tenantId, conversaIds, tsquery) {
  if (conversaIds.length === 0) {
    return Promise.resolve([]);
  }

  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT DISTINCT
        ON (bm.conversa_id) bm.conversa_id::text AS "conversaId",
        bm.id::text AS "mensagemId",
        LEFT(coalesce(bm.conteudo, '') || ' ' || coalesce(bm.transcricao, ''), ${TAMANHO_DO_TEXTO_DA_BUSCA}::int) AS texto
      FROM
        modulo_atendimento.mensagens bm
      WHERE
        bm.tenant_id = ${tenantId}::uuid
        AND bm.conversa_id = ANY (${conversaIds}::UUID[])
        AND ${textoDaMensagemNormalizado('bm')} @@ to_tsquery('portuguese'::regconfig, ${tsquery})
      ORDER BY
        bm.conversa_id,
        bm.created_at DESC,
        bm.seq DESC
    `,
  );
}

/**
 * As contagens dos filtros (INB-03, S1-D03) numa consulta só: cada uma é um `FILTER` sobre o mesmo
 * conjunto de conversas, já recortado por quem vê (`recorte`, EQP-06). `minhas`, `semDono` e as
 * do bot excluem a resolvida; `encerradas` é só a resolvida. `comBot` e `aguardandoHumano` são
 * disjuntas (mesma definição de `condicaoDoRecorteDoBot`).
 *
 * @param {string} tenantId
 * @param {{ recorte: RecorteDeResponsavel, usuarioId: string }} consulta  `usuarioId` é quem pede
 * @returns {Promise<{ minhas: number, semDono: number, comBot: number, aguardandoHumano: number, aguardandoAprovacao: number, encerradas: number }>}
 */
export async function contarConversasDoInbox(tenantId, { recorte, usuarioId }) {
  const [linha] = await getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
      SELECT
        COUNT(*) FILTER (
          WHERE
            v.usuario_atribuido_id = ${usuarioId}::uuid
            AND v.status <> ${STATUS_DA_CONVERSA.RESOLVIDA}
        )::int AS minhas,
        COUNT(*) FILTER (
          WHERE
            v.usuario_atribuido_id IS NULL
            AND v.status <> ${STATUS_DA_CONVERSA.RESOLVIDA}
        )::int AS "semDono",
        COUNT(*) FILTER (
          WHERE
            v.modo_ia = ${MODOS_DA_IA.AUTOPILOT}
            AND v.aguardando_humano_desde IS NULL
            AND v.status <> ${STATUS_DA_CONVERSA.RESOLVIDA}
        )::int AS "comBot",
        COUNT(*) FILTER (
          WHERE
            v.aguardando_humano_desde IS NOT NULL
            AND v.status <> ${STATUS_DA_CONVERSA.RESOLVIDA}
        )::int AS "aguardandoHumano",
        COUNT(*) FILTER (
          WHERE
            ${COM_RASCUNHO_PENDENTE}
            AND v.status <> ${STATUS_DA_CONVERSA.RESOLVIDA}
        )::int AS "aguardandoAprovacao",
        COUNT(*) FILTER (
          WHERE
            v.status = ${STATUS_DA_CONVERSA.RESOLVIDA}
        )::int AS encerradas
      FROM
        modulo_atendimento.conversas v
      WHERE
        v.tenant_id = ${tenantId}::uuid
        AND ${condicaoDoResponsavel(recorte)}
    `,
  );

  return linha;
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

/**
 * O `seq` da posição: o do cursor ou, no cursor anterior à 0105 (sem `seq`), o da mensagem do
 * `id`. Mensagem que não existe mais: 0, que fica antes de todas no mesmo instante (a identity
 * começa em 1), e a página segue pelo instante.
 *
 * @param {string} tenantId
 * @param {Posicao} posicao
 */
const seqDaPosicao = (tenantId, posicao) =>
  posicao.seq
    ? Prisma.sql`${posicao.seq}::bigint`
    : Prisma.sql`
        COALESCE(
          (
            SELECT
              c.seq
            FROM
              modulo_atendimento.mensagens c
            WHERE
              c.tenant_id = ${tenantId}::uuid
              AND c.id = ${posicao.id}::uuid
          ),
          0
        )
      `;

/**
 * @param {string} tenantId
 * @param {Posicao | null} posicao
 */
const condicaoDoCursorDaMensagem = (tenantId, posicao) =>
  posicao
    ? Prisma.sql`(m.created_at, m.seq) < (${posicao.em}::timestamp, ${seqDaPosicao(tenantId, posicao)})`
    : Prisma.sql`TRUE`;

/**
 * Uma página das mensagens da conversa, da mais nova para a mais antiga (`created_at`, `seq`).
 * R-28: a mensagem recebida tem o instante da Meta, em segundos; no mesmo segundo quem desempata
 * é a ordem de gravação (`seq`, 0105), não o `id` (uuid aleatório).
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
        COALESCE(p.nome_assistente, ${NOME_PADRAO_DO_ASSISTENTE}) AS "nomeDoAssistente",
        m.status_entrega AS "statusEntrega",
        m.envio_estado AS "envioEstado",
        m.erro_codigo AS "erroCodigo",
        r.id::text AS "respondendoA",
        m.created_at AS "criadaEm",
        m.ofensiva_em AS "ofensivaEm",
        to_char(m.created_at, ${FORMATO_DO_CURSOR}) AS "cursorEm",
        m.seq::text AS seq,
        li.tipo AS "leituraTipo",
        li.nota AS "leituraNota",
        li.origem AS "leituraOrigem",
        ob.numero AS "orcamentoNumero",
        -- "Ver fonte" (S2-C04) só existe quando uma rodada do bot enviou a mensagem.
        EXISTS (
          SELECT
            1
          FROM
            modulo_atendimento.rodadas_bot rb
          WHERE
            rb.tenant_id = m.tenant_id
            AND rb.conversa_id = m.conversa_id
            AND rb.resposta_mensagem_id = m.id
        ) AS "temFonte"
      FROM
        modulo_atendimento.mensagens m
        LEFT JOIN public.arquivos a ON a.tenant_id = m.tenant_id
        AND a.id = m.arquivo_id
        LEFT JOIN public.usuarios u ON u.tenant_id = m.tenant_id
        AND u.id = m.usuario_id
        LEFT JOIN modulo_atendimento.persona p ON p.tenant_id = m.tenant_id
        -- Leitura da imagem (S2-D05): a nota 'lido por IA' abaixo da foto.
        LEFT JOIN modulo_atendimento.leituras_de_imagem li ON li.tenant_id = m.tenant_id
        AND li.mensagem_id = m.id
        AND li.estado = 'lida'
        -- Orçamento enviado pelo bot (S2-D04): o rótulo 'Orçamento nº X enviado' na bolha.
        LEFT JOIN modulo_atendimento.orcamentos_do_bot ob ON ob.tenant_id = m.tenant_id
        AND ob.mensagem_id = m.id
        LEFT JOIN modulo_atendimento.mensagens r ON r.tenant_id = m.tenant_id
        AND r.canal_id = m.canal_id
        AND r.external_id = m.conteudo_saida ->> 'respondendoA'
      WHERE
        m.tenant_id = ${tenantId}::uuid
        AND m.conversa_id = ${conversaId}::uuid
        AND ${condicaoDoCursorDaMensagem(tenantId, posicao)}
      ORDER BY
        m.created_at DESC,
        m.seq DESC
      LIMIT
        ${quantos}
    `,
  );
}
