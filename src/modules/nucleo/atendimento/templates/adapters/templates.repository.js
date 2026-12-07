/**
 * @file ADAPTER: templates do WhatsApp por canal (`modulo_atendimento.templates_canal`, migration 0096).
 */
import { Prisma } from '@prisma/client';

import { getTenantClient } from '#core/db/tenantClient.js';

/**
 * ADAPTER: tudo dentro do tenant (RLS) e filtrando `tenant_id`. Nomes de coluna vêm de mapas
 * fixos, nunca da requisição.
 *
 * @typedef {{
 *   id: string, canalId: string, nome: string, idioma: string, categoria: string,
 *   cabecalho: string | null, corpo: string, rodape: string | null,
 *   variaveis: import('../validacao.js').VariavelDoTemplate[],
 *   botoes: import('../validacao.js').BotaoDoTemplate[], estado: string,
 *   motivoRejeicao: string | null, erroCodigo: string | null, metaTemplateId: string | null,
 *   enviadoEm: Date | null, criadoEm: Date, atualizadoEm: Date,
 * }} TemplateDoCanal
 */

const COLUNAS = Prisma.sql`
  id::text,
  canal_id::text AS "canalId",
  nome,
  idioma,
  categoria,
  cabecalho,
  corpo,
  rodape,
  variaveis,
  botoes,
  estado,
  motivo_rejeicao AS "motivoRejeicao",
  erro_codigo AS "erroCodigo",
  meta_template_id AS "metaTemplateId",
  enviado_em AS "enviadoEm",
  created_at AS "criadoEm",
  updated_at AS "atualizadoEm"
`;

/** Campo → fragmento SQL, só do que o service pode mudar. */
const ATRIBUICOES = Object.freeze({
  nome: (v) => Prisma.sql`nome = ${v}`,
  idioma: (v) => Prisma.sql`idioma = ${v}`,
  categoria: (v) => Prisma.sql`categoria = ${v}`,
  cabecalho: (v) => Prisma.sql`cabecalho = ${v}`,
  corpo: (v) => Prisma.sql`corpo = ${v}`,
  rodape: (v) => Prisma.sql`rodape = ${v}`,
  variaveis: (v) => Prisma.sql`variaveis = ${JSON.stringify(v)}::jsonb`,
  botoes: (v) => Prisma.sql`botoes = ${JSON.stringify(v)}::jsonb`,
  estado: (v) => Prisma.sql`estado = ${v}`,
  motivoRejeicao: (v) => Prisma.sql`motivo_rejeicao = ${v}`,
  erroCodigo: (v) => Prisma.sql`erro_codigo = ${v}`,
  erroExterno: (v) => Prisma.sql`erro_externo = ${v}`,
  metaTemplateId: (v) => Prisma.sql`meta_template_id = ${v}`,
});

/**
 * @param {string} tenantId
 * @param {string} usuarioId
 * @param {Omit<import('../validacao.js').DadosDoTemplate, never> & { canalId: string }} dados
 * @returns {Promise<TemplateDoCanal>}
 */
export function inserirTemplate(tenantId, usuarioId, dados) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {TemplateDoCanal[]} */ (
      await tx.$queryRaw`
        INSERT INTO
          modulo_atendimento.templates_canal (
            tenant_id,
            canal_id,
            nome,
            idioma,
            categoria,
            cabecalho,
            corpo,
            rodape,
            variaveis,
            botoes,
            criado_por
          )
        VALUES
          (
            ${tenantId}::uuid,
            ${dados.canalId}::uuid,
            ${dados.nome},
            ${dados.idioma},
            ${dados.categoria},
            ${dados.cabecalho ?? null},
            ${dados.corpo},
            ${dados.rodape ?? null},
            ${JSON.stringify(dados.variaveis)}::jsonb,
            ${JSON.stringify(dados.botoes)}::jsonb,
            ${usuarioId}::uuid
          )
        RETURNING
          ${COLUNAS}
      `
    );

    return linhas[0];
  });
}

/**
 * @param {string} tenantId
 * @param {{ canalId?: string, estado?: string }} [filtros]
 * @returns {Promise<TemplateDoCanal[]>}
 */
export function listarTemplates(tenantId, { canalId, estado } = {}) {
  const filtros = [
    Prisma.sql`tenant_id = ${tenantId}::uuid`,
    ...(canalId ? [Prisma.sql`canal_id = ${canalId}::uuid`] : []),
    ...(estado ? [Prisma.sql`estado = ${estado}`] : []),
  ];

  return getTenantClient(
    tenantId,
    async (tx) =>
      /** @type {TemplateDoCanal[]} */ (
        await tx.$queryRaw`
          SELECT
            ${COLUNAS}
          FROM
            modulo_atendimento.templates_canal
          WHERE
            ${Prisma.join(filtros, ' AND ')}
          ORDER BY
            created_at DESC,
            id
        `
      ),
  );
}

/**
 * @param {string} tenantId
 * @param {string} templateId
 * @returns {Promise<TemplateDoCanal | null>}
 */
export function buscarTemplate(tenantId, templateId) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {TemplateDoCanal[]} */ (
      await tx.$queryRaw`
        SELECT
          ${COLUNAS}
        FROM
          modulo_atendimento.templates_canal
        WHERE
          tenant_id = ${tenantId}::uuid
          AND id = ${templateId}::uuid
      `
    );

    return linhas[0] ?? null;
  });
}

/**
 * Atualiza só as chaves presentes em `mudancas`. `quando` limita a linha pelo estado atual
 * (o service só edita rascunho e rejeitado); sem linha casando, devolve `null`.
 *
 * @param {string} tenantId
 * @param {string} templateId
 * @param {Record<string, unknown>} mudancas
 * @param {readonly string[]} [quando]  estados em que a mudança vale
 * @returns {Promise<TemplateDoCanal | null>}
 */
export function atualizarTemplate(tenantId, templateId, mudancas, quando) {
  const sets = [
    ...Object.keys(mudancas)
      .filter((chave) => chave in ATRIBUICOES)
      .map((chave) =>
        ATRIBUICOES[/** @type {keyof typeof ATRIBUICOES} */ (chave)](mudancas[chave]),
      ),
    Prisma.sql`updated_at = CURRENT_TIMESTAMP`,
  ];
  const filtroDeEstado = quando
    ? Prisma.sql`AND estado = ANY(${[...quando]}::text[])`
    : Prisma.empty;

  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {TemplateDoCanal[]} */ (
      await tx.$queryRaw`
        UPDATE modulo_atendimento.templates_canal
        SET
          ${Prisma.join(sets, ', ')}
        WHERE
          tenant_id = ${tenantId}::uuid
          AND id = ${templateId}::uuid ${filtroDeEstado}
        RETURNING
          ${COLUNAS}
      `
    );

    return linhas[0] ?? null;
  });
}

/**
 * Reserva o envio à Meta: só uma chamada ganha. Passa para `em_aprovacao` se estiver em rascunho
 * ou rejeitado, ou se um envio anterior travou (sem id da Meta há mais de `travadoApos` ms).
 * Sem linha casando, `null`.
 *
 * @param {string} tenantId
 * @param {string} templateId
 * @param {number} travadoApos
 * @returns {Promise<TemplateDoCanal | null>}
 */
export function reservarEnvio(tenantId, templateId, travadoApos) {
  return getTenantClient(tenantId, async (tx) => {
    const linhas = /** @type {TemplateDoCanal[]} */ (
      await tx.$queryRaw`
        UPDATE modulo_atendimento.templates_canal
        SET
          estado = 'em_aprovacao',
          enviado_em = CURRENT_TIMESTAMP,
          updated_at = CURRENT_TIMESTAMP
        WHERE
          tenant_id = ${tenantId}::uuid
          AND id = ${templateId}::uuid
          AND (
            estado IN ('rascunho', 'rejeitado')
            OR (
              estado = 'em_aprovacao'
              AND meta_template_id IS NULL
              AND enviado_em < CURRENT_TIMESTAMP - (${travadoApos} * INTERVAL '1 millisecond')
            )
          )
        RETURNING
          ${COLUNAS}
      `
    );

    return linhas[0] ?? null;
  });
}

/**
 * Exclui só rascunho que nunca foi para a Meta.
 *
 * @param {string} tenantId
 * @param {string} templateId
 * @returns {Promise<boolean>}
 */
export function excluirRascunho(tenantId, templateId) {
  return getTenantClient(tenantId, async (tx) => {
    const apagadas = await tx.$executeRaw`
      DELETE FROM modulo_atendimento.templates_canal
      WHERE
        tenant_id = ${tenantId}::uuid
        AND id = ${templateId}::uuid
        AND estado = 'rascunho'
        AND meta_template_id IS NULL
    `;

    return apagadas > 0;
  });
}
