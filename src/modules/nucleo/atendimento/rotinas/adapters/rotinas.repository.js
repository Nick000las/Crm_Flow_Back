/**
 * @file ADAPTER: persistência das rotinas do bot (migration 0119, S2-A02): a rotina
 * (`rotinas`), o histórico append-only (`rotinas_versoes`) e a auditoria de uso por rodada
 * (`rotinas_uso`). Abre a transação com a trava do tenant para o service contar e gravar sem
 * corrida.
 * @layer repository
 */
import { getTenantClient } from '#core/db/tenantClient.js';

/**
 * Toda função roda em `getTenantClient` (RLS pelo `app.current_tenant`) e ainda filtra
 * `tenant_id`: um id de outro tenant não casa e devolve vazio.
 *
 * @typedef {import('@prisma/client').Prisma.TransactionClient} Transacao
 * @typedef {{
 *   id: string, titulo: string, quandoUsar: string, passos: string,
 *   quandoTermina: string | null, aoTerminar: string,
 *   ferramentas: { nome: string, autonomia: string }[], interativas?: unknown, grafo?: object | null,
 *   ativa: boolean,
 *   versao: number, criadaEm: Date, atualizadaEm: Date, atualizadoPorId: string | null,
 *   atualizadoPorNome: string | null,
 * }} LinhaDaRotina
 * @typedef {{
 *   titulo: string, quandoUsar: string, passos: string, quandoTermina: string | null,
 *   aoTerminar: string, ferramentas: { nome: string, autonomia: string }[],
 *   interativas?: object[] | null, grafo?: object | null,
 * }} ConteudoDaRotina
 */

/**
 * Abre a transação do caso de uso com a trava das rotinas do tenant: criar, editar, ativar e
 * apagar passam uma de cada vez (o limite por tenant e o título único são contados sem corrida).
 *
 * @template T
 * @param {string} tenantId
 * @param {(tx: Transacao) => Promise<T>} casoDeUso
 * @returns {Promise<T>}
 */
export function comTransacaoDasRotinas(tenantId, casoDeUso) {
  return getTenantClient(tenantId, async (tx) => {
    await tx.$queryRaw`
      SELECT
        pg_advisory_xact_lock(hashtextextended (${`rotinas:${tenantId}`}, 0))::TEXT AS travada
    `;

    return casoDeUso(tx);
  });
}

/**
 * @param {Transacao} tx
 * @param {string} tenantId
 * @param {string | null} id  uma rotina só, ou todas com `null`
 * @returns {Promise<LinhaDaRotina[]>}
 */
function selecionarRotinas(tx, tenantId, id) {
  return tx.$queryRaw`
    SELECT
      r.id::TEXT,
      r.titulo,
      r.quando_usar AS "quandoUsar",
      r.passos,
      r.quando_termina AS "quandoTermina",
      r.ao_terminar AS "aoTerminar",
      r.ferramentas,
      r.interativas,
      r.grafo,
      r.ativa,
      r.versao,
      r.created_at AS "criadaEm",
      r.updated_at AS "atualizadaEm",
      r.atualizado_por::TEXT AS "atualizadoPorId",
      u.nome AS "atualizadoPorNome"
    FROM
      modulo_atendimento.rotinas r
      LEFT JOIN public.usuarios u ON u.tenant_id = r.tenant_id
      AND u.id = r.atualizado_por
    WHERE
      r.tenant_id = ${tenantId}::UUID
      AND (
        ${id}::UUID IS NULL
        OR r.id = ${id}::UUID
      )
    ORDER BY
      r.ativa DESC,
      lower(r.titulo),
      r.created_at
  `;
}

/**
 * Todas as rotinas do tenant (ativas primeiro, depois pelo título).
 *
 * @param {string} tenantId
 * @returns {Promise<LinhaDaRotina[]>}
 */
export function listarRotinas(tenantId) {
  return getTenantClient(tenantId, (tx) => selecionarRotinas(tx, tenantId, null));
}

/**
 * Uma rotina do tenant, ou `null`.
 *
 * @param {string} tenantId
 * @param {string} id
 * @returns {Promise<LinhaDaRotina | null>}
 */
export function buscarRotina(tenantId, id) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = await selecionarRotinas(tx, tenantId, id);

    return linhas[0] ?? null;
  });
}

/**
 * A rotina dentro da transação do caso de uso, ou `null`.
 *
 * @param {Transacao} tx
 * @param {string} tenantId
 * @param {string} id
 * @returns {Promise<LinhaDaRotina | null>}
 */
export async function buscarRotinaNaTransacao(tx, tenantId, id) {
  const linhas = await selecionarRotinas(tx, tenantId, id);

  return linhas[0] ?? null;
}

/**
 * As rotinas ativas do tenant para o bot, pelo título, até `limite`.
 *
 * @param {string} tenantId
 * @param {number} limite
 * @returns {Promise<LinhaDaRotina[]>}
 */
export function listarRotinasAtivas(tenantId, limite) {
  return getTenantClient(tenantId, (tx) => {
    return tx.$queryRaw`
      SELECT
        id::TEXT,
        titulo,
        quando_usar AS "quandoUsar",
        passos,
        quando_termina AS "quandoTermina",
        ao_terminar AS "aoTerminar",
        ferramentas,
        interativas,
        versao
      FROM
        modulo_atendimento.rotinas
      WHERE
        tenant_id = ${tenantId}::UUID
        AND ativa
      ORDER BY
        lower(titulo),
        created_at
      LIMIT
        ${limite}
    `;
  });
}

/**
 * Quantas rotinas o tenant tem e quantas estão ativas.
 *
 * @param {Transacao} tx
 * @param {string} tenantId
 * @returns {Promise<{ total: number, ativas: number }>}
 */
export async function contarRotinas(tx, tenantId) {
  const [linha] = /** @type {{ total: number, ativas: number }[]} */ (
    await tx.$queryRaw`
      SELECT
        count(*)::INT AS total,
        (
          count(*) FILTER (
            WHERE
              ativa
          )
        )::INT AS ativas
      FROM
        modulo_atendimento.rotinas
      WHERE
        tenant_id = ${tenantId}::UUID
    `
  );

  return linha ?? { total: 0, ativas: 0 };
}

/**
 * Se outra rotina do tenant já usa o título (sem diferenciar maiúsculas).
 *
 * @param {Transacao} tx
 * @param {string} tenantId
 * @param {{ titulo: string, excetoId?: string | null }} filtro
 */
export async function tituloEmUso(tx, tenantId, { titulo, excetoId = null }) {
  const linhas = await tx.$queryRaw`
    SELECT
      1
    FROM
      modulo_atendimento.rotinas
    WHERE
      tenant_id = ${tenantId}::UUID
      AND lower(btrim(titulo)) = lower(btrim(${titulo}))
      AND (
        ${excetoId}::UUID IS NULL
        OR id <> ${excetoId}::UUID
      )
    LIMIT
      1
  `;

  return /** @type {unknown[]} */ (linhas).length > 0;
}

/**
 * Cria a rotina (desativada, versão 1) e devolve o id.
 *
 * @param {Transacao} tx
 * @param {string} tenantId
 * @param {ConteudoDaRotina & { usuarioId: string | null }} dados
 * @returns {Promise<string>}
 */
export async function inserirRotina(tx, tenantId, dados) {
  const [{ id }] = /** @type {{ id: string }[]} */ (
    await tx.$queryRaw`
      INSERT INTO
        modulo_atendimento.rotinas (
          tenant_id,
          titulo,
          quando_usar,
          passos,
          quando_termina,
          ao_terminar,
          ferramentas,
          interativas,
          criado_por,
          atualizado_por
        )
      VALUES
        (
          ${tenantId}::UUID,
          ${dados.titulo},
          ${dados.quandoUsar},
          ${dados.passos},
          ${dados.quandoTermina},
          ${dados.aoTerminar},
          ${JSON.stringify(dados.ferramentas)}::JSONB,
          ${JSON.stringify(dados.interativas ?? [])}::JSONB,
          ${dados.usuarioId}::UUID,
          ${dados.usuarioId}::UUID
        )
      RETURNING
        id::TEXT
    `
  );

  return id;
}

/**
 * Troca o conteúdo se a versão ainda é a esperada (trava otimista) e sobe a versão. `false`:
 * a rotina não existe no tenant ou alguém salvou antes. Sem `grafo`, o fluxo guardado é apagado:
 * o texto passou a ser a fonte (S3-E04).
 *
 * @param {Transacao} tx
 * @param {string} tenantId
 * @param {string} id
 * @param {ConteudoDaRotina & { usuarioId: string | null, versao: number }} dados
 */
export async function atualizarRotina(tx, tenantId, id, dados) {
  const alteradas = await tx.$executeRaw`
    UPDATE modulo_atendimento.rotinas
    SET
      titulo = ${dados.titulo},
      quando_usar = ${dados.quandoUsar},
      passos = ${dados.passos},
      quando_termina = ${dados.quandoTermina},
      ao_terminar = ${dados.aoTerminar},
      ferramentas = ${JSON.stringify(dados.ferramentas)}::JSONB,
      interativas = COALESCE(${dados.interativas ? JSON.stringify(dados.interativas) : null}::JSONB, interativas),
      grafo = ${dados.grafo ? JSON.stringify(dados.grafo) : null}::JSONB,
      atualizado_por = ${dados.usuarioId}::UUID,
      versao = versao + 1
    WHERE
      tenant_id = ${tenantId}::UUID
      AND id = ${id}::UUID
      AND versao = ${dados.versao}
  `;

  return alteradas > 0;
}

/**
 * Liga ou desliga a rotina (a versão não muda). `false`: não existe no tenant.
 *
 * @param {Transacao} tx
 * @param {string} tenantId
 * @param {string} id
 * @param {{ ativa: boolean, usuarioId: string | null }} dados
 */
export async function definirRotinaAtiva(tx, tenantId, id, { ativa, usuarioId }) {
  const alteradas = await tx.$executeRaw`
    UPDATE modulo_atendimento.rotinas
    SET
      ativa = ${ativa},
      atualizado_por = ${usuarioId}::UUID
    WHERE
      tenant_id = ${tenantId}::UUID
      AND id = ${id}::UUID
  `;

  return alteradas > 0;
}

/**
 * Apaga a rotina (o histórico vai junto; o uso guarda o título e perde só o `rotina_id`).
 *
 * @param {Transacao} tx
 * @param {string} tenantId
 * @param {string} id
 */
export async function apagarRotina(tx, tenantId, id) {
  const apagadas = await tx.$executeRaw`
    DELETE FROM modulo_atendimento.rotinas
    WHERE
      tenant_id = ${tenantId}::UUID
      AND id = ${id}::UUID
  `;

  return apagadas > 0;
}

/**
 * Grava no histórico o retrato da rotina como está agora na transação.
 *
 * @param {Transacao} tx
 * @param {string} tenantId
 * @param {{ rotinaId: string, acao: string, usuarioId: string | null }} registro
 */
export function registrarVersao(tx, tenantId, { rotinaId, acao, usuarioId }) {
  return tx.$executeRaw`
    INSERT INTO
      modulo_atendimento.rotinas_versoes (
        tenant_id,
        rotina_id,
        versao,
        acao,
        titulo,
        quando_usar,
        passos,
        quando_termina,
        ao_terminar,
        ferramentas,
        interativas,
        grafo,
        ativa,
        usuario_id
      )
    SELECT
      tenant_id,
      id,
      versao,
      ${acao},
      titulo,
      quando_usar,
      passos,
      quando_termina,
      ao_terminar,
      ferramentas,
      interativas,
      grafo,
      ativa,
      ${usuarioId}::UUID
    FROM
      modulo_atendimento.rotinas
    WHERE
      tenant_id = ${tenantId}::UUID
      AND id = ${rotinaId}::UUID
  `;
}

/**
 * O histórico da rotina, mais recente primeiro.
 *
 * @param {string} tenantId
 * @param {string} rotinaId
 * @param {number} limite
 * @returns {Promise<{ versao: number, acao: string, titulo: string, ativa: boolean,
 *   usuarioId: string | null, usuarioNome: string | null, em: Date }[]>}
 */
export function listarVersoes(tenantId, rotinaId, limite) {
  return getTenantClient(tenantId, (tx) => {
    return tx.$queryRaw`
      SELECT
        v.versao,
        v.acao,
        v.titulo,
        v.ativa,
        v.usuario_id::TEXT AS "usuarioId",
        u.nome AS "usuarioNome",
        v.created_at AS em
      FROM
        modulo_atendimento.rotinas_versoes v
        LEFT JOIN public.usuarios u ON u.tenant_id = v.tenant_id
        AND u.id = v.usuario_id
      WHERE
        v.tenant_id = ${tenantId}::UUID
        AND v.rotina_id = ${rotinaId}::UUID
      ORDER BY
        v.created_at DESC,
        v.versao DESC
      LIMIT
        ${limite}
    `;
  });
}

/**
 * As últimas linhas de uso de rotina da conversa, mais recente primeiro (o service decide se há
 * rotina em andamento e há quantas rodadas), com a versão e o título gravados e se a rotina foi
 * desativada depois da linha (S2-A03: reativada no meio da conversa não retoma sozinha), e se a
 * rodada teve progresso na rotina (AJ07: `rodadas_bot.fontes.rotina.progresso` da mesma rodada;
 * ausente ou de outro tipo: `null`, linha anterior ao AJ07).
 *
 * @param {string} tenantId
 * @param {string} conversaId
 * @param {number} limite
 * @returns {Promise<{ rotinaId: string | null, situacao: string, versao: number, titulo: string,
 *   desativadaDepois: boolean, progresso: boolean | null }[]>}
 */
export function lerUsoRecente(tenantId, conversaId, limite) {
  return getTenantClient(tenantId, (tx) => {
    return tx.$queryRaw`
      SELECT
        u.rotina_id::TEXT AS "rotinaId",
        u.situacao,
        u.rotina_versao AS versao,
        u.rotina_titulo AS titulo,
        EXISTS (
          SELECT
            1
          FROM
            modulo_atendimento.rotinas_versoes v
          WHERE
            v.tenant_id = u.tenant_id
            AND v.rotina_id = u.rotina_id
            AND v.acao = 'desativada'
            AND v.created_at > u.created_at
        ) AS "desativadaDepois",
        CASE r.fontes -> 'rotina' -> 'progresso'
          WHEN 'true'::JSONB THEN TRUE
          WHEN 'false'::JSONB THEN FALSE
        END AS progresso
      FROM
        modulo_atendimento.rotinas_uso u
        LEFT JOIN modulo_atendimento.rodadas_bot r ON r.tenant_id = u.tenant_id
        AND r.id = u.rodada_id
      WHERE
        u.tenant_id = ${tenantId}::UUID
        AND u.conversa_id = ${conversaId}::UUID
      ORDER BY
        u.created_at DESC
      LIMIT
        ${limite}
    `;
  });
}

/**
 * O último uso de cada rotina dada no tenant (S2-A03: ordem da lista curta quando há mais ativas
 * do que o limite). Rotina nunca usada: `usadaEm` nulo.
 *
 * @param {string} tenantId
 * @param {string[]} ids
 * @returns {Promise<{ rotinaId: string, usadaEm: Date | null }[]>}
 */
export function lerUltimoUsoDasRotinas(tenantId, ids) {
  return getTenantClient(tenantId, (tx) => {
    return tx.$queryRaw`
      SELECT
        r.id::TEXT AS "rotinaId",
        ultimo.em AS "usadaEm"
      FROM
        unnest(${ids}::UUID[]) AS r (id)
        LEFT JOIN LATERAL (
          SELECT
            u.created_at AS em
          FROM
            modulo_atendimento.rotinas_uso u
          WHERE
            u.tenant_id = ${tenantId}::UUID
            AND u.rotina_id = r.id
          ORDER BY
            u.created_at DESC
          LIMIT
            1
        ) ultimo ON TRUE
    `;
  });
}

/**
 * Registra a rotina usada na rodada. A mesma rodada (job repetido) não grava duas vezes.
 *
 * @param {string} tenantId
 * @param {{
 *   conversaId: string, rodadaId: string, rotinaId: string | null, rotinaVersao: number,
 *   rotinaTitulo: string, situacao: string, chamadasIa: number, custoCentavos: number | null,
 * }} uso
 */
export function registrarUsoDaRotina(tenantId, uso) {
  return getTenantClient(tenantId, (tx) => {
    return tx.$executeRaw`
      INSERT INTO
        modulo_atendimento.rotinas_uso (
          tenant_id,
          conversa_id,
          rodada_id,
          rotina_id,
          rotina_versao,
          rotina_titulo,
          situacao,
          chamadas_ia,
          custo_centavos
        )
      VALUES
        (
          ${tenantId}::UUID,
          ${uso.conversaId}::UUID,
          ${uso.rodadaId}::UUID,
          ${uso.rotinaId}::UUID,
          ${uso.rotinaVersao},
          ${uso.rotinaTitulo},
          ${uso.situacao},
          ${uso.chamadasIa},
          ${uso.custoCentavos}
        )
      ON CONFLICT (tenant_id, rodada_id) DO NOTHING
    `;
  });
}
