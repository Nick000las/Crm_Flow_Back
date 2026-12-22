import { describe, expect, it } from 'vitest';

import { getAdminClient } from '#core/db/tenantClient.js';

/** BLOQUEADOR DE MERGE (Bloco 2.1). Varre TODAS as tabelas do banco (qualquer schema). */

const prisma = getAdminClient();
const describeWithDatabase = process.env.DATABASE_URL ? describe : describe.skip;

/**
 * @typedef {object} TabelaSemRLS
 * @property {string} schema
 * @property {string} tabela
 */

describeWithDatabase('Cobertura de RLS multi-tenant', () => {
  it('nenhuma tabela com tenant_id deve estar sem RLS habilitado', async () => {
    /** @type {TabelaSemRLS[]} */
    const tabelasSemRLS = await prisma.$queryRaw`
      SELECT c.table_schema AS schema, c.table_name AS tabela
      FROM information_schema.columns c
      JOIN pg_tables t ON t.schemaname = c.table_schema AND t.tablename = c.table_name
      LEFT JOIN pg_class pc ON pc.relname = c.table_name
      LEFT JOIN pg_namespace pn ON pn.oid = pc.relnamespace AND pn.nspname = c.table_schema
      WHERE c.column_name = 'tenant_id'
        AND c.table_schema NOT IN ('pg_catalog', 'information_schema')
        AND pc.relrowsecurity IS DISTINCT FROM true
    `;

    if (tabelasSemRLS.length > 0) {
      const lista = tabelasSemRLS.map((t) => `  - ${t.schema}.${t.tabela}`).join('\n');

      throw new Error(
        `Tabelas com tenant_id SEM RLS:\n${lista}\n\nVer MODULE_CONTRACT.md, seção 5.`,
      );
    }

    expect(tabelasSemRLS).toHaveLength(0);
  });

  // Exceções documentadas: tabelas globais de dado público, sem `tenant_id`
  // nem RLS de propósito (passam no teste acima por não ter `tenant_id`).
  // Este teste trava a exceção: se alguém puser dado de tenant nelas, falha.
  const TABELAS_GLOBAIS = [
    // M11b: cache da Receita por CNPJ, compartilhado entre tenants (migration 0025).
    { schema: 'modulo_crm', tabela: 'crm_cnpj_cache' },
    // B1: consumidores de eventos, configuração da plataforma (migration
    // 0050). Só o admin escreve; o `app_tenant` não recebe GRANT.
    { schema: 'public', tabela: 'evento_consumidor' },
    // B5: controle do alerta de cota do armazenamento, da plataforma
    // (migration 0054). Só o admin escreve; o `app_tenant` não recebe GRANT.
    { schema: 'public', tabela: 'armazenamento_alerta' },
    // M1 da sprint de negócio: histórico de status e de origem da cobrança
    // (migration 0105). Só o MASTER lê, e sobrevive à exclusão do tenant:
    // por isso `alvo_tenant_id` sem FK e o `app_tenant` sem GRANT.
    { schema: 'public', tabela: 'tenant_alteracoes' },
    { schema: 'public', tabela: 'cobrancas_arquivadas' },
    // M2: versões dos documentos legais e os aceites (migration 0107). Só o
    // core lê e escreve, pelo admin; o aceite sobrevive à exclusão do tenant
    // (prova), por isso `alvo_tenant_id` sem FK e o `app_tenant` sem GRANT.
    { schema: 'public', tabela: 'documentos_legais' },
    { schema: 'public', tabela: 'aceites_legais' },
    // M6.4: avisos do provedor de e-mail por processar (migration 0130): só o
    // id de lá, sem dado pessoal; o `app_tenant` não recebe GRANT.
    { schema: 'public', tabela: 'emails_entrada' },
    // M4: log de acessos (migration 0111), retido 6 meses e lido só pelo
    // MASTER; e a página de status da plataforma (migration 0112), pública
    // pela API e escrita pelo admin. Nenhuma recebe GRANT do `app_tenant`.
    { schema: 'public', tabela: 'log_acessos' },
    { schema: 'public', tabela: 'status_checagens' },
    { schema: 'public', tabela: 'status_incidentes' },
    { schema: 'public', tabela: 'status_atualizacoes' },
    { schema: 'public', tabela: 'status_inscricoes' },
    // M6: fila dos e-mails da plataforma (migration 0114), escrita e lida só
    // pelo core, pelo admin. Sem GRANT do `app_tenant`.
    { schema: 'public', tabela: 'emails_plataforma' },
  ];

  it.each(TABELAS_GLOBAIS)(
    'tabela global $schema.$tabela continua sem tenant_id',
    async ({ schema, tabela }) => {
      const colunas = await prisma.$queryRaw`
      SELECT column_name FROM information_schema.columns
      WHERE table_schema = ${schema} AND table_name = ${tabela} AND column_name = 'tenant_id'
    `;

      expect(colunas).toHaveLength(0);
    },
  );
});
