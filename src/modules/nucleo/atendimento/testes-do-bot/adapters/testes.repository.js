/**
 * @file ADAPTER: persistência dos testes do bot (migration 0141, S2-A16): os casos
 * (`bot_casos_de_teste`), as execuções (`bot_execucoes_de_teste`) e a auditoria de quem publicou
 * (`bot_publicacoes`). Toda função roda em `getTenantClient` (RLS) e ainda filtra `tenant_id`.
 * @layer repository
 */
import { getTenantClient } from '#core/db/tenantClient.js';

const MS_POR_SEGUNDO = 1000;

/**
 * @typedef {import('@prisma/client').Prisma.TransactionClient} Transacao
 * @typedef {{
 *   id: string, titulo: string, mensagens: { direcao: string, texto: string }[],
 *   esperado: import('../avaliacao.js').Esperado, ativo: boolean, versao: number,
 *   criadoEm: Date, atualizadoEm: Date, atualizadoPorNome: string | null,
 * }} LinhaDoCaso
 * @typedef {{
 *   id: string, tipo: string, situacao: string, motivoInterrompida: string | null,
 *   total: number, aprovados: number, reprovados: number, chamadasIa: number,
 *   custoCentavos: number | null, resultados: object[], iniciadaEm: Date,
 *   concluidaEm: Date | null, iniciadaPorNome: string | null,
 * }} LinhaDaExecucao
 */

/**
 * Casos e publicação passam um de cada vez por tenant (o limite de 100 é contado sem corrida).
 *
 * @template T
 * @param {string} tenantId
 * @param {(tx: Transacao) => Promise<T>} casoDeUso
 * @returns {Promise<T>}
 */
export function comTransacaoDosTestes(tenantId, casoDeUso) {
  return getTenantClient(tenantId, async (tx) => {
    await tx.$queryRaw`
      SELECT
        pg_advisory_xact_lock(hashtextextended (${`testes_do_bot:${tenantId}`}, 0))::TEXT AS travada
    `;

    return casoDeUso(tx);
  });
}

/**
 * @param {string} tenantId
 * @param {(tx: Transacao) => Promise<any>} casoDeUso
 */
export function lerDosTestes(tenantId, casoDeUso) {
  return getTenantClient(tenantId, casoDeUso);
}

/**
 * @param {Transacao} tx
 * @param {string} tenantId
 * @param {string | null} id  um caso só, ou todos com `null`
 * @param {boolean} [apenasAtivos]
 * @returns {Promise<LinhaDoCaso[]>}
 */
export function selecionarCasos(tx, tenantId, id, apenasAtivos = false) {
  return tx.$queryRaw`
    SELECT
      c.id::TEXT,
      c.titulo,
      c.mensagens,
      c.esperado,
      c.ativo,
      c.versao,
      c.created_at AS "criadoEm",
      c.updated_at AS "atualizadoEm",
      u.nome AS "atualizadoPorNome"
    FROM
      modulo_atendimento.bot_casos_de_teste c
      LEFT JOIN public.usuarios u ON u.tenant_id = c.tenant_id
      AND u.id = c.atualizado_por
    WHERE
      c.tenant_id = ${tenantId}::UUID
      AND (
        ${id}::UUID IS NULL
        OR c.id = ${id}::UUID
      )
      AND (
        NOT ${apenasAtivos}::BOOLEAN
        OR c.ativo
      )
    ORDER BY
      c.created_at,
      c.id
  `;
}

/**
 * @param {Transacao} tx
 * @param {string} tenantId
 * @returns {Promise<number>}
 */
export async function contarCasos(tx, tenantId) {
  const [linha] = await tx.$queryRaw`
    SELECT
      COUNT(*)::INT AS total
    FROM
      modulo_atendimento.bot_casos_de_teste
    WHERE
      tenant_id = ${tenantId}::UUID
  `;

  return linha.total;
}

/**
 * @param {Transacao} tx
 * @param {string} tenantId
 * @param {string} titulo
 * @param {string | null} [exceto]  id do próprio caso na edição
 */
export async function tituloEmUso(tx, tenantId, titulo, exceto = null) {
  const linhas = await tx.$queryRaw`
    SELECT
      1
    FROM
      modulo_atendimento.bot_casos_de_teste
    WHERE
      tenant_id = ${tenantId}::UUID
      AND lower(btrim(titulo)) = lower(btrim(${titulo}))
      AND (
        ${exceto}::UUID IS NULL
        OR id <> ${exceto}::UUID
      )
  `;

  return linhas.length > 0;
}

/**
 * @param {Transacao} tx
 * @param {string} tenantId
 * @param {{ titulo: string, mensagens: object[], esperado: object, ativo: boolean }} conteudo
 * @param {string} usuarioId
 * @returns {Promise<string>}
 */
export async function inserirCaso(tx, tenantId, conteudo, usuarioId) {
  const [linha] = await tx.$queryRaw`
    INSERT INTO
      modulo_atendimento.bot_casos_de_teste (tenant_id, titulo, mensagens, esperado, ativo, criado_por, atualizado_por)
    VALUES
      (
        ${tenantId}::UUID,
        ${conteudo.titulo},
        ${JSON.stringify(conteudo.mensagens)}::JSONB,
        ${JSON.stringify(conteudo.esperado)}::JSONB,
        ${conteudo.ativo},
        ${usuarioId}::UUID,
        ${usuarioId}::UUID
      )
    RETURNING
      id::TEXT
  `;

  return linha.id;
}

/**
 * Edita só com a versão que a tela viu (trava otimista). `false` = outra edição passou na frente.
 *
 * @param {Transacao} tx
 * @param {string} tenantId
 * @param {string} id
 * @param {{ titulo: string, mensagens: object[], esperado: object, ativo: boolean }} conteudo
 * @param {number} versao
 * @param {string} usuarioId
 */
export async function atualizarCaso(tx, tenantId, id, conteudo, versao, usuarioId) {
  const alteradas = await tx.$executeRaw`
    UPDATE modulo_atendimento.bot_casos_de_teste
    SET
      titulo = ${conteudo.titulo},
      mensagens = ${JSON.stringify(conteudo.mensagens)}::JSONB,
      esperado = ${JSON.stringify(conteudo.esperado)}::JSONB,
      ativo = ${conteudo.ativo},
      versao = versao + 1,
      atualizado_por = ${usuarioId}::UUID
    WHERE
      tenant_id = ${tenantId}::UUID
      AND id = ${id}::UUID
      AND versao = ${versao}
  `;

  return alteradas > 0;
}

/**
 * @param {Transacao} tx
 * @param {string} tenantId
 * @param {string} id
 * @param {boolean} ativo
 * @param {string} usuarioId
 */
export async function definirAtivoDoCaso(tx, tenantId, id, ativo, usuarioId) {
  const alteradas = await tx.$executeRaw`
    UPDATE modulo_atendimento.bot_casos_de_teste
    SET
      ativo = ${ativo},
      atualizado_por = ${usuarioId}::UUID
    WHERE
      tenant_id = ${tenantId}::UUID
      AND id = ${id}::UUID
  `;

  return alteradas > 0;
}

/**
 * @param {Transacao} tx
 * @param {string} tenantId
 * @param {string} id
 */
export async function apagarCaso(tx, tenantId, id) {
  const apagadas = await tx.$executeRaw`
    DELETE FROM modulo_atendimento.bot_casos_de_teste
    WHERE
      tenant_id = ${tenantId}::UUID
      AND id = ${id}::UUID
  `;

  return apagadas > 0;
}

/**
 * Execução `executando` há mais que `limiteMs` está morta (processo caiu): vira `interrompida`.
 *
 * @param {Transacao} tx
 * @param {string} tenantId
 * @param {number} limiteMs
 */
export function liberarExecucoesTravadas(tx, tenantId, limiteMs) {
  const segundos = limiteMs / MS_POR_SEGUNDO;

  return tx.$executeRaw`
    UPDATE modulo_atendimento.bot_execucoes_de_teste
    SET
      situacao = 'interrompida',
      motivo_interrompida = 'travada',
      concluida_em = CURRENT_TIMESTAMP
    WHERE
      tenant_id = ${tenantId}::UUID
      AND situacao = 'executando'
      AND iniciada_em < CURRENT_TIMESTAMP - make_interval(secs => ${segundos})
  `;
}

/**
 * Abre a execução. O índice único parcial garante uma por vez; `null` = já há uma rodando.
 *
 * @param {Transacao} tx
 * @param {string} tenantId
 * @param {{ tipo: string, total: number, usuarioId: string }} dados
 * @returns {Promise<{ id: string, iniciadaEm: Date } | null>}
 */
export async function abrirExecucao(tx, tenantId, { tipo, total, usuarioId }) {
  const linhas = await tx.$queryRaw`
    INSERT INTO
      modulo_atendimento.bot_execucoes_de_teste (tenant_id, tipo, total, iniciada_por)
    VALUES
      (${tenantId}::UUID, ${tipo}, ${total}, ${usuarioId}::UUID)
    ON CONFLICT DO NOTHING
    RETURNING
      id::TEXT,
      iniciada_em AS "iniciadaEm"
  `;

  return linhas[0] ?? null;
}

/**
 * Fecha a execução com o resultado. Só atualiza uma que ainda está `executando`.
 *
 * @param {string} tenantId
 * @param {string} id
 * @param {{
 *   situacao: string, motivoInterrompida: string | null, total: number, aprovados: number,
 *   reprovados: number, chamadasIa: number, resultados: object[],
 * }} dados
 */
export function fecharExecucao(tenantId, id, dados) {
  return getTenantClient(tenantId, async (tx) => {
    const [linha] = await tx.$queryRaw`
      WITH
        medido AS (
          SELECT
            COALESCE(SUM(custo_centavos), 0) AS custo
          FROM
            modulo_atendimento.uso_ia u
          WHERE
            u.tenant_id = ${tenantId}::UUID
            AND u.conversa_id IS NULL
            AND u.em >= (
              SELECT
                iniciada_em
              FROM
                modulo_atendimento.bot_execucoes_de_teste
              WHERE
                tenant_id = ${tenantId}::UUID
                AND id = ${id}::UUID
            )
        )
      UPDATE modulo_atendimento.bot_execucoes_de_teste e
      SET
        situacao = ${dados.situacao},
        motivo_interrompida = ${dados.motivoInterrompida},
        total = ${dados.total},
        aprovados = ${dados.aprovados},
        reprovados = ${dados.reprovados},
        chamadas_ia = ${dados.chamadasIa},
        resultados = ${JSON.stringify(dados.resultados)}::JSONB,
        custo_centavos = (
          SELECT
            custo
          FROM
            medido
        ),
        concluida_em = CURRENT_TIMESTAMP
      WHERE
        e.tenant_id = ${tenantId}::UUID
        AND e.id = ${id}::UUID
        AND e.situacao = 'executando'
      RETURNING
        e.id::TEXT
    `;

    return Boolean(linha);
  });
}

/**
 * @param {Transacao} tx
 * @param {string} tenantId
 * @param {string | null} id  uma execução só, ou as mais recentes com `null`
 * @param {number} limite
 * @returns {Promise<LinhaDaExecucao[]>}
 */
export function selecionarExecucoes(tx, tenantId, id, limite) {
  return tx.$queryRaw`
    SELECT
      e.id::TEXT,
      e.tipo,
      e.situacao,
      e.motivo_interrompida AS "motivoInterrompida",
      e.total,
      e.aprovados,
      e.reprovados,
      e.chamadas_ia AS "chamadasIa",
      e.custo_centavos::FLOAT AS "custoCentavos",
      e.resultados,
      e.iniciada_em AS "iniciadaEm",
      e.concluida_em AS "concluidaEm",
      u.nome AS "iniciadaPorNome"
    FROM
      modulo_atendimento.bot_execucoes_de_teste e
      LEFT JOIN public.usuarios u ON u.tenant_id = e.tenant_id
      AND u.id = e.iniciada_por
    WHERE
      e.tenant_id = ${tenantId}::UUID
      AND (
        ${id}::UUID IS NULL
        OR e.id = ${id}::UUID
      )
    ORDER BY
      e.iniciada_em DESC
    LIMIT
      ${limite}
  `;
}

/**
 * Os resultados da execução CONCLUÍDA mais recente do tenant (a trava de ligar o bot olha os casos
 * de ouro dela); `null` se nunca concluiu nenhuma.
 *
 * @param {Transacao} tx
 * @param {string} tenantId
 * @returns {Promise<{ id: string, resultados: object[] | null } | null>}
 */
export async function ultimaExecucaoConcluida(tx, tenantId) {
  const [linha] = await tx.$queryRaw`
    SELECT
      id::TEXT,
      resultados
    FROM
      modulo_atendimento.bot_execucoes_de_teste
    WHERE
      tenant_id = ${tenantId}::UUID
      AND situacao = 'concluida'
    ORDER BY
      iniciada_em DESC
    LIMIT
      1
  `;

  return linha ?? null;
}

/**
 * Média do custo por chamada de IA do tenant nos últimos 30 dias (base da estimativa); `null` sem
 * histórico.
 *
 * @param {Transacao} tx
 * @param {string} tenantId
 * @returns {Promise<number | null>}
 */
export async function custoMedioPorChamada(tx, tenantId) {
  const [linha] = await tx.$queryRaw`
    SELECT
      AVG(custo_centavos)::FLOAT AS media
    FROM
      modulo_atendimento.uso_ia
    WHERE
      tenant_id = ${tenantId}::UUID
      AND em >= CURRENT_TIMESTAMP - INTERVAL '30 days'
  `;

  return linha?.media ?? null;
}

/**
 * Quando a configuração do bot (rotinas, ferramentas, chaves `atendimento.*`) ou os casos mudaram pela última
 * vez; `null` se nunca.
 *
 * @param {Transacao} tx
 * @param {string} tenantId
 * @returns {Promise<Date | null>}
 */
export async function ultimaMudancaDaConfiguracao(tx, tenantId) {
  const [linha] = await tx.$queryRaw`
    SELECT
      GREATEST(
        (
          SELECT
            MAX(updated_at)
          FROM
            modulo_atendimento.rotinas
          WHERE
            tenant_id = ${tenantId}::UUID
        ),
        (
          SELECT
            MAX(updated_at)
          FROM
            modulo_atendimento.bot_casos_de_teste
          WHERE
            tenant_id = ${tenantId}::UUID
        ),
        (
          SELECT
            MAX(created_at)
          FROM
            modulo_atendimento.ferramentas_config_historico
          WHERE
            tenant_id = ${tenantId}::UUID
        ),
        (
          SELECT
            MAX(atualizado_em)
          FROM
            public.configuracao_tenant
          WHERE
            tenant_id = ${tenantId}::UUID
            AND chave LIKE 'atendimento.%'
        ),
        (
          SELECT
            MAX(atualizado_em)
          FROM
            modulo_atendimento.bot_casos_de_ouro_do_tenant
          WHERE
            tenant_id = ${tenantId}::UUID
        )
      ) AS quando
  `;

  return linha?.quando ?? null;
}

/**
 * @param {Transacao} tx
 * @param {string} tenantId
 * @param {{
 *   execucaoId: string, total: number, aprovados: number, reprovados: number,
 *   confirmouReprovados: boolean, observacao: string | null, usuarioId: string,
 *   conferencia: object, confirmouAvisos: boolean,
 * }} dados
 */
export async function inserirPublicacao(tx, tenantId, dados) {
  const [linha] = await tx.$queryRaw`
    INSERT INTO
      modulo_atendimento.bot_publicacoes (
        tenant_id,
        execucao_id,
        total,
        aprovados,
        reprovados,
        confirmou_reprovados,
        observacao,
        publicado_por,
        conferencia,
        confirmou_avisos
      )
    VALUES
      (
        ${tenantId}::UUID,
        ${dados.execucaoId}::UUID,
        ${dados.total},
        ${dados.aprovados},
        ${dados.reprovados},
        ${dados.confirmouReprovados},
        ${dados.observacao},
        ${dados.usuarioId}::UUID,
        ${JSON.stringify(dados.conferencia)}::JSONB,
        ${dados.confirmouAvisos}
      )
    RETURNING
      id::TEXT,
      created_at AS "publicadaEm"
  `;

  return linha;
}

/**
 * @param {Transacao} tx
 * @param {string} tenantId
 * @param {number} limite
 */
export function selecionarPublicacoes(tx, tenantId, limite) {
  return tx.$queryRaw`
    SELECT
      p.id::TEXT,
      p.execucao_id::TEXT AS "execucaoId",
      p.total,
      p.aprovados,
      p.reprovados,
      p.confirmou_reprovados AS "confirmouReprovados",
      p.observacao,
      p.conferencia,
      p.confirmou_avisos AS "confirmouAvisos",
      p.created_at AS "publicadaEm",
      u.nome AS "publicadaPorNome"
    FROM
      modulo_atendimento.bot_publicacoes p
      LEFT JOIN public.usuarios u ON u.tenant_id = p.tenant_id
      AND u.id = p.publicado_por
    WHERE
      p.tenant_id = ${tenantId}::UUID
    ORDER BY
      p.created_at DESC
    LIMIT
      ${limite}
  `;
}

/**
 * Casos de ouro que o tenant mudou (desligados ou religados). Sem linha = ligado.
 *
 * @param {Transacao} tx
 * @param {string} tenantId
 * @returns {Promise<{ casoId: string, ativo: boolean, atualizadoEm: Date, atualizadoPorNome: string | null }[]>}
 */
export function selecionarCasosDeOuroDoTenant(tx, tenantId) {
  return tx.$queryRaw`
    SELECT
      o.caso_id AS "casoId",
      o.ativo,
      o.atualizado_em AS "atualizadoEm",
      u.nome AS "atualizadoPorNome"
    FROM
      modulo_atendimento.bot_casos_de_ouro_do_tenant o
      LEFT JOIN public.usuarios u ON u.tenant_id = o.tenant_id
      AND u.id = o.atualizado_por
    WHERE
      o.tenant_id = ${tenantId}::UUID
  `;
}

/**
 * Liga ou desliga um caso de ouro para o tenant (cria a linha na primeira vez).
 *
 * @param {Transacao} tx
 * @param {string} tenantId
 * @param {string} casoId
 * @param {boolean} ativo
 * @param {string} usuarioId
 */
export async function definirCasoDeOuroDoTenant(tx, tenantId, casoId, ativo, usuarioId) {
  const [linha] = await tx.$queryRaw`
    INSERT INTO
      modulo_atendimento.bot_casos_de_ouro_do_tenant (tenant_id, caso_id, ativo, atualizado_por)
    VALUES
      (${tenantId}::UUID, ${casoId}, ${ativo}, ${usuarioId}::UUID)
    ON CONFLICT (tenant_id, caso_id) DO UPDATE
    SET
      ativo = EXCLUDED.ativo,
      atualizado_por = EXCLUDED.atualizado_por,
      atualizado_em = CURRENT_TIMESTAMP
    RETURNING
      caso_id AS "casoId",
      ativo,
      atualizado_em AS "atualizadoEm"
  `;

  return linha;
}

/**
 * @param {Transacao} tx
 * @param {string} tenantId
 * @param {{
 *   origem: string, avaliacao: string, comentario: string | null, trechoDaResposta: string,
 *   casoReferencia: string | null, execucaoId: string | null, mensagemId?: string | null,
 *   usuarioId: string,
 * }} dados
 */
export async function inserirAvaliacao(tx, tenantId, dados) {
  const [linha] = await tx.$queryRaw`
    INSERT INTO
      modulo_atendimento.bot_avaliacoes_de_resposta (
        tenant_id,
        origem,
        avaliacao,
        comentario,
        trecho_da_resposta,
        caso_referencia,
        execucao_id,
        mensagem_id,
        avaliado_por
      )
    VALUES
      (
        ${tenantId}::UUID,
        ${dados.origem},
        ${dados.avaliacao},
        ${dados.comentario},
        ${dados.trechoDaResposta},
        ${dados.casoReferencia},
        ${dados.execucaoId}::UUID,
        ${dados.mensagemId ?? null}::UUID,
        ${dados.usuarioId}::UUID
      )
    RETURNING
      id::TEXT,
      created_at AS "criadaEm"
  `;

  return linha;
}

/**
 * @param {Transacao} tx
 * @param {string} tenantId
 * @param {number} limite
 */
export function selecionarAvaliacoes(tx, tenantId, limite) {
  return tx.$queryRaw`
    SELECT
      a.id::TEXT,
      a.origem,
      a.avaliacao,
      a.comentario,
      a.trecho_da_resposta AS "trechoDaResposta",
      a.caso_referencia AS "casoReferencia",
      a.execucao_id::TEXT AS "execucaoId",
      a.created_at AS "criadaEm",
      u.nome AS "avaliadaPorNome"
    FROM
      modulo_atendimento.bot_avaliacoes_de_resposta a
      LEFT JOIN public.usuarios u ON u.tenant_id = a.tenant_id
      AND u.id = a.avaliado_por
    WHERE
      a.tenant_id = ${tenantId}::UUID
    ORDER BY
      a.created_at DESC
    LIMIT
      ${limite}
  `;
}

/**
 * Contagem de boas e ruins do tenant (o resumo de aprovação da tela).
 *
 * @param {Transacao} tx
 * @param {string} tenantId
 * @returns {Promise<{ boas: number, ruins: number }>}
 */
export async function contarAvaliacoes(tx, tenantId) {
  const [linha] = await tx.$queryRaw`
    SELECT
      COUNT(*) FILTER (
        WHERE
          avaliacao = 'boa'
      )::INT AS boas,
      COUNT(*) FILTER (
        WHERE
          avaliacao = 'ruim'
      )::INT AS ruins
    FROM
      modulo_atendimento.bot_avaliacoes_de_resposta
    WHERE
      tenant_id = ${tenantId}::UUID
  `;

  return { boas: linha.boas, ruins: linha.ruins };
}

/**
 * Quantos atendentes ativos (OPERADOR) o tenant tem além do dono: o transbordo e as etapas que
 * param o bot precisam de alguém para assumir (S2-AJ10).
 *
 * @param {Transacao} tx
 * @param {string} tenantId
 * @returns {Promise<number>}
 */
export async function contarOperadoresAtivos(tx, tenantId) {
  const [linha] = await tx.$queryRaw`
    SELECT
      COUNT(*)::INT AS total
    FROM
      public.usuarios
    WHERE
      tenant_id = ${tenantId}::UUID
      AND ativo
      AND role = 'OPERADOR'
  `;

  return linha?.total ?? 0;
}

/**
 * A mensagem é uma resposta do bot (saída da IA) deste tenant? (S2-A17: só ela se avalia.)
 *
 * @param {Transacao} tx
 * @param {string} tenantId
 * @param {string} mensagemId
 * @returns {Promise<boolean>}
 */
export async function mensagemDoBotNoTenant(tx, tenantId, mensagemId) {
  const [linha] = await tx.$queryRaw`
    SELECT
      COUNT(*)::INT AS total
    FROM
      modulo_atendimento.mensagens
    WHERE
      tenant_id = ${tenantId}::UUID
      AND id = ${mensagemId}::UUID
      AND direcao = 'saida'
      AND tipo_envio = 'ia'
  `;

  return linha.total > 0;
}
