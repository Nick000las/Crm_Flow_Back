import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { registrarModulos } from '#core/registry/modules.js';
import {
  listarPagamentosAdmin,
  listarPagamentosDoTenant,
  registrarPagamentoManual,
} from '#core/tenant/cobranca.js';
import { TenantManagement } from '#core/tenant/management.js';
import { listarTenantsAtivosDoModulo, listarTenantsDoModulo } from '#core/tenant/module-access.js';
import { tenantLiberado } from '#core/tenant/status-acesso.js';
import { HTTP_STATUS, TENANT_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

/**
 * M1 da sprint de negócio contra o Postgres (decisões do dono em 10/12):
 * histórico de status e de origem da cobrança com autor e motivo, que
 * sobrevive à exclusão do tenant; `cancelado_em` acompanha o status;
 * pagamento manual que o tenant lê (sem a observação) e não escreve; jobs
 * que não passam por tenant suspenso; suspender não apaga nada.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda
 * com `CRM_DB_TESTS=1`. Exige a migration 0105.
 */

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const MOTIVO = 'Inadimplência confirmada com o cliente';
const MODULO = 'crm';
const VALOR_CENTAVOS = 19_900;

rodar('M1: status, histórico e pagamento manual no banco', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const criados = [];
  let autor;

  /** @param {string} rotulo @param {string} [status] */
  async function criarTenant(rotulo, status = TENANT_STATUS.ACTIVE) {
    const id = randomUUID();

    criados.push(id);

    await prisma.tenant.create({
      data: {
        id,
        nome: `SMOKE m1 ${rotulo}`,
        subdomain: `smoke-m1-${id.slice(0, TAMANHO_SUFIXO)}`,
        status,
        modulosAtivos: { create: [{ moduleKey: MODULO }] },
      },
    });

    return id;
  }

  beforeAll(async () => {
    // O pagamento manual avisa os módulos (M7.3); aqui não há nenhum.
    registrarModulos([]);

    // O MASTER que assina as mudanças mora num tenant à parte (como o
    // `plataforma-interna`), que o teste também apaga.
    const plataforma = await criarTenant('plataforma');

    autor = await prisma.usuario.create({
      data: {
        tenantId: plataforma,
        nome: 'Master de teste',
        email: `master-${randomUUID()}@smoke.invalid`,
        role: 'MASTER',
      },
    });
  });

  afterAll(async () => {
    // O histórico é append-only de propósito (sobrevive à exclusão): as linhas
    // destes tenants SMOKE ficam, apontando para ids que não existem mais.
    await prisma.tenant.deleteMany({ where: { id: { in: criados } } });
    await encerrarCache();
  });

  describe('troca de status', () => {
    it('grava campo, de, para, motivo, autor e data no histórico', async () => {
      const tenantId = await criarTenant('historico');

      await TenantManagement.atualizarStatusTenant(tenantId, {
        status: TENANT_STATUS.SUSPENSO,
        motivo: MOTIVO,
        autorId: autor.id,
      });

      const [alteracao] = await TenantManagement.listarAlteracoes(tenantId);

      expect(alteracao).toMatchObject({
        campo: 'status',
        de: TENANT_STATUS.ACTIVE,
        para: TENANT_STATUS.SUSPENSO,
        motivo: MOTIVO,
        autorId: autor.id,
        autorEmail: autor.email,
      });

      expect(alteracao.criadoEm).toBeInstanceOf(Date);

      const tenant = await prisma.tenant.findUnique({ where: { id: tenantId } });

      expect(tenant.status).toBe(TENANT_STATUS.SUSPENSO);
    });

    it('o histórico continua depois da exclusão do tenant', async () => {
      const tenantId = await criarTenant('exclusao');

      await TenantManagement.atualizarStatusTenant(tenantId, {
        status: TENANT_STATUS.CANCELADO,
        motivo: MOTIVO,
        autorId: autor.id,
      });

      await TenantManagement.deleteTenant(tenantId);

      expect(await prisma.tenant.count({ where: { id: tenantId } })).toBe(0);

      const historico = await TenantManagement.listarAlteracoes(tenantId);

      expect(historico).toHaveLength(1);

      expect(historico[0]).toMatchObject({
        para: TENANT_STATUS.CANCELADO,
        autorEmail: autor.email,
      });
    });

    it('o histórico é append-only: UPDATE e DELETE falham no banco', async () => {
      const tenantId = await criarTenant('append-only');

      await TenantManagement.atualizarStatusTenant(tenantId, {
        status: TENANT_STATUS.PAST_DUE,
        motivo: MOTIVO,
        autorId: autor.id,
      });

      await expect(
        prisma.$executeRaw`UPDATE public.tenant_alteracoes SET motivo = 'x' WHERE alvo_tenant_id = ${tenantId}::uuid`,
      ).rejects.toThrow();

      await expect(
        prisma.$executeRaw`DELETE FROM public.tenant_alteracoes WHERE alvo_tenant_id = ${tenantId}::uuid`,
      ).rejects.toThrow();
    });

    it('cancelado preenche cancelado_em; sair de cancelado limpa', async () => {
      const tenantId = await criarTenant('cancelado-em');

      await TenantManagement.atualizarStatusTenant(tenantId, {
        status: TENANT_STATUS.CANCELADO,
        motivo: MOTIVO,
        autorId: autor.id,
      });

      const cancelado = await prisma.tenant.findUnique({ where: { id: tenantId } });

      expect(cancelado.canceladoEm).toBeInstanceOf(Date);

      await TenantManagement.atualizarStatusTenant(tenantId, {
        status: TENANT_STATUS.ACTIVE,
        motivo: MOTIVO,
        autorId: autor.id,
      });

      const reativado = await prisma.tenant.findUnique({ where: { id: tenantId } });

      expect(reativado.canceladoEm).toBeNull();
    });

    it('a troca vale na hora para o webhook e o bot (cache invalidado)', async () => {
      const tenantId = await criarTenant('cache');

      await expect(tenantLiberado(tenantId)).resolves.toBe(true);

      await TenantManagement.atualizarStatusTenant(tenantId, {
        status: TENANT_STATUS.SUSPENSO,
        motivo: MOTIVO,
        autorId: autor.id,
      });

      await expect(tenantLiberado(tenantId)).resolves.toBe(false);
    });

    it('suspender e reativar não apaga nenhum dado', async () => {
      const tenantId = await criarTenant('dados');

      await prisma.$executeRaw`
        INSERT INTO modulo_crm.leads (tenant_id, nome, telefone)
        VALUES (${tenantId}::uuid, 'Pessoa de teste', '11999990000')
      `;

      await prisma.usuario.create({
        data: { tenantId, nome: 'Dono', email: `dono-${randomUUID()}@smoke.invalid`, role: 'DONO' },
      });

      const contar = async () => ({
        leads: Number(
          (
            await prisma.$queryRaw`SELECT count(*)::int AS n FROM modulo_crm.leads WHERE tenant_id = ${tenantId}::uuid`
          )[0].n,
        ),
        usuarios: await prisma.usuario.count({ where: { tenantId } }),
        modulos: await prisma.tenantModule.count({ where: { tenantId } }),
      });

      const antes = await contar();

      await TenantManagement.atualizarStatusTenant(tenantId, {
        status: TENANT_STATUS.SUSPENSO,
        motivo: MOTIVO,
        autorId: autor.id,
      });

      expect(await contar()).toEqual(antes);

      await TenantManagement.atualizarStatusTenant(tenantId, {
        status: TENANT_STATUS.ACTIVE,
        motivo: MOTIVO,
        autorId: autor.id,
      });

      expect(await contar()).toEqual(antes);
      expect(antes).toEqual({ leads: 1, usuarios: 1, modulos: 1 });
    });
  });

  it('troca de origem da cobrança grava no histórico', async () => {
    const tenantId = await criarTenant('origem');

    await TenantManagement.atualizarOrigemCobranca(tenantId, {
      origemCobranca: 'asaas',
      motivo: MOTIVO,
      autorId: autor.id,
    });

    const tenant = await prisma.tenant.findUnique({ where: { id: tenantId } });
    const [alteracao] = await TenantManagement.listarAlteracoes(tenantId);

    expect(tenant.origemCobranca).toBe('asaas');

    expect(alteracao).toMatchObject({
      campo: 'origem_cobranca',
      de: 'manual',
      para: 'asaas',
      motivo: MOTIVO,
    });
  });

  describe('jobs (decisão: suspenso congela o tenant inteiro)', () => {
    it('listas de tenants dos jobs pulam suspenso; cancelado segue a regra de antes', async () => {
      const ativo = await criarTenant('job-ativo');
      const suspenso = await criarTenant('job-suspenso', TENANT_STATUS.SUSPENSO);
      const pastDue = await criarTenant('job-past-due', TENANT_STATUS.PAST_DUE);
      const cancelado = await criarTenant('job-cancelado');

      await TenantManagement.atualizarStatusTenant(cancelado, {
        status: TENANT_STATUS.CANCELADO,
        motivo: MOTIVO,
        autorId: autor.id,
      });

      const ativos = (await listarTenantsAtivosDoModulo(MODULO)).map((t) => t.tenantId);
      const todos = await listarTenantsDoModulo(MODULO);

      expect(ativos).toContain(ativo);
      expect(ativos).toContain(pastDue);
      expect(ativos).not.toContain(suspenso);
      expect(ativos).not.toContain(cancelado);

      // Purga e retenção (prazos de retenção) seguem para o cancelado, como antes do M1.
      expect(todos).toContain(ativo);
      expect(todos).toContain(cancelado);
      expect(todos).not.toContain(suspenso);
    });
  });

  describe('ajustes do M1', () => {
    it('duas trocas iguais ao mesmo tempo: uma grava, a outra recebe 409', async () => {
      const tenantId = await criarTenant('status-concorrente');
      const troca = { status: TENANT_STATUS.SUSPENSO, motivo: MOTIVO, autorId: autor.id };
      const resultados = await Promise.allSettled([
        TenantManagement.atualizarStatusTenant(tenantId, troca),
        TenantManagement.atualizarStatusTenant(tenantId, troca),
      ]);

      expect(resultados.filter((r) => r.status === 'fulfilled')).toHaveLength(1);

      expect(resultados.find((r) => r.status === 'rejected').reason.code).toBe(
        ERROR_CODES.RESOURCE_CONFLICT,
      );

      expect(await TenantManagement.listarAlteracoes(tenantId)).toHaveLength(1);
    });

    // Tabelas de plataforma: o papel do tenant não lê nada nelas (não têm RLS
    // nem tenant_id), nem por GRANT nem por privilégio padrão do banco.
    it.each(['tenant_alteracoes', 'cobrancas_arquivadas'])(
      'o app_tenant não tem privilégio em public.%s',
      async (tabela) => {
        const [linha] = await prisma.$queryRaw`
          SELECT
            has_table_privilege(
              'app_tenant',
              format('public.%I', ${tabela}::text),
              'SELECT, INSERT, UPDATE, DELETE'
            ) AS tem
        `;

        expect(linha.tem).toBe(false);
      },
    );
  });

  describe('pagamento manual', () => {
    const PAGAMENTO = {
      valorCentavos: VALOR_CENTAVOS,
      pagoEm: '2026-12-05',
      vencimento: '2026-12-10',
      forma: 'pix',
      observacao: 'Nota interna da Matiz',
    };

    it('o MASTER lança; o admin vê tudo, inclusive a observação e o autor', async () => {
      const tenantId = await criarTenant('pagamento');

      await registrarPagamentoManual(tenantId, { ...PAGAMENTO, autorId: autor.id });

      const [pagamento] = await listarPagamentosAdmin(tenantId);

      expect(pagamento).toMatchObject({
        valorCentavos: VALOR_CENTAVOS,
        status: 'paga',
        origem: 'manual',
        forma: 'pix',
        pagoEm: '2026-12-05',
        vencimento: '2026-12-10',
        observacao: PAGAMENTO.observacao,
        registradoPor: autor.id,
      });
    });

    it('o tenant lê os próprios pagamentos, sem a observação nem o autor', async () => {
      const tenantId = await criarTenant('pagamento-leitura');

      await registrarPagamentoManual(tenantId, { ...PAGAMENTO, autorId: autor.id });

      const [pagamento] = await listarPagamentosDoTenant(tenantId);

      expect(pagamento).toMatchObject({
        valorCentavos: VALOR_CENTAVOS,
        forma: 'pix',
        status: 'paga',
      });

      expect(pagamento).not.toHaveProperty('observacao');
      expect(pagamento).not.toHaveProperty('registradoPor');
    });

    it('pelo papel do tenant, a observação nem é legível no banco (GRANT por coluna)', async () => {
      const tenantId = await criarTenant('pagamento-coluna');

      await registrarPagamentoManual(tenantId, { ...PAGAMENTO, autorId: autor.id });

      await expect(
        getTenantClient(tenantId, (tx) => tx.$queryRaw`SELECT observacao FROM public.cobrancas`),
      ).rejects.toThrow(/permission denied/i);
    });

    it('o tenant não escreve em cobrancas nem em assinaturas', async () => {
      const tenantId = await criarTenant('pagamento-escrita');

      await expect(
        getTenantClient(
          tenantId,
          (tx) => tx.$executeRaw`
            INSERT INTO public.cobrancas (tenant_id, valor_centavos, vencimento)
            VALUES (${tenantId}::uuid, 1, CURRENT_DATE)
          `,
        ),
      ).rejects.toThrow(/permission denied/i);

      await expect(
        getTenantClient(
          tenantId,
          (tx) => tx.$executeRaw`UPDATE public.cobrancas SET valor_centavos = 1`,
        ),
      ).rejects.toThrow(/permission denied/i);

      await expect(
        getTenantClient(
          tenantId,
          (tx) => tx.$executeRaw`
            INSERT INTO public.assinaturas (tenant_id, gateway, valor_mensal_centavos)
            VALUES (${tenantId}::uuid, 'asaas', 1)
          `,
        ),
      ).rejects.toThrow(/permission denied/i);
    });

    it('outro tenant não vê o pagamento', async () => {
      const dono = await criarTenant('pagamento-dono');
      const vizinho = await criarTenant('pagamento-vizinho');

      await registrarPagamentoManual(dono, { ...PAGAMENTO, autorId: autor.id });

      expect(await listarPagamentosDoTenant(vizinho)).toEqual([]);
      expect(await listarPagamentosDoTenant(dono)).toHaveLength(1);
    });

    // Ajuste do M1 (dono, 10/12): mesmo tenant, vencimento e valor já pago é
    // um possível duplicado (clique duplo): 409 DUPLICATE_WARNING com o
    // existente; com `ignorarDuplicados` (o MASTER confirmou), grava.
    it('pagamento igual (vencimento e valor) → 409 DUPLICATE_WARNING; confirmado, grava', async () => {
      const tenantId = await criarTenant('pagamento-duplicado');
      const primeiro = await registrarPagamentoManual(tenantId, {
        ...PAGAMENTO,
        autorId: autor.id,
      });

      await expect(
        registrarPagamentoManual(tenantId, { ...PAGAMENTO, forma: 'boleto', autorId: autor.id }),
      ).rejects.toMatchObject({
        statusCode: HTTP_STATUS.CONFLICT,
        code: ERROR_CODES.DUPLICATE_WARNING,
        details: { duplicados: [expect.objectContaining({ id: primeiro.id })] },
      });

      await registrarPagamentoManual(tenantId, {
        ...PAGAMENTO,
        ignorarDuplicados: true,
        autorId: autor.id,
      });

      const COM_O_CONFIRMADO = 2;

      expect(await listarPagamentosAdmin(tenantId)).toHaveLength(COM_O_CONFIRMADO);
    });

    it('outro valor ou outro vencimento não é duplicado', async () => {
      const tenantId = await criarTenant('pagamento-nao-duplicado');

      await registrarPagamentoManual(tenantId, { ...PAGAMENTO, autorId: autor.id });

      await registrarPagamentoManual(tenantId, {
        ...PAGAMENTO,
        valorCentavos: VALOR_CENTAVOS + 1,
        autorId: autor.id,
      });

      await registrarPagamentoManual(tenantId, {
        ...PAGAMENTO,
        vencimento: '2027-01-10',
        autorId: autor.id,
      });

      const TRES_PAGAMENTOS = 3;

      expect(await listarPagamentosAdmin(tenantId)).toHaveLength(TRES_PAGAMENTOS);
    });

    it('clique duplo ao mesmo tempo: um grava, o outro recebe o aviso', async () => {
      const tenantId = await criarTenant('pagamento-concorrente');
      const resultados = await Promise.allSettled([
        registrarPagamentoManual(tenantId, { ...PAGAMENTO, autorId: autor.id }),
        registrarPagamentoManual(tenantId, { ...PAGAMENTO, autorId: autor.id }),
      ]);

      expect(resultados.filter((r) => r.status === 'fulfilled')).toHaveLength(1);

      expect(resultados.find((r) => r.status === 'rejected').reason.code).toBe(
        ERROR_CODES.DUPLICATE_WARNING,
      );

      expect(await listarPagamentosAdmin(tenantId)).toHaveLength(1);
    });

    // Ajuste do M1 (dono, 10/12): os pagamentos ficam depois da exclusão do
    // tenant, para análise futura; vão para um arquivo de plataforma
    // (append-only), com o nome do tenant no momento.
    it('excluir o tenant arquiva os pagamentos, que ficam append-only', async () => {
      const tenantId = await criarTenant('pagamento-arquivo');

      await registrarPagamentoManual(tenantId, { ...PAGAMENTO, autorId: autor.id });
      await TenantManagement.deleteTenant(tenantId);

      const arquivados = await prisma.$queryRaw`
        SELECT
          tenant_nome AS "tenantNome",
          valor_centavos AS "valorCentavos",
          forma,
          observacao,
          to_char(vencimento, 'YYYY-MM-DD') AS vencimento
        FROM
          public.cobrancas_arquivadas
        WHERE
          alvo_tenant_id = ${tenantId}::uuid
      `;

      expect(arquivados).toEqual([
        {
          tenantNome: 'SMOKE m1 pagamento-arquivo',
          valorCentavos: VALOR_CENTAVOS,
          forma: 'pix',
          observacao: PAGAMENTO.observacao,
          vencimento: PAGAMENTO.vencimento,
        },
      ]);

      await expect(
        prisma.$executeRaw`DELETE FROM public.cobrancas_arquivadas WHERE alvo_tenant_id = ${tenantId}::uuid`,
      ).rejects.toThrow(/append-only/);
    });

    it('forma fora da lista é barrada também pelo banco', async () => {
      const tenantId = await criarTenant('pagamento-check');

      await expect(
        prisma.$executeRaw`
          INSERT INTO public.cobrancas (tenant_id, valor_centavos, vencimento, status, origem, forma)
          VALUES (${tenantId}::uuid, 100, CURRENT_DATE, 'paga', 'manual', 'dinheiro')
        `,
      ).rejects.toThrow();
    });
  });
});
