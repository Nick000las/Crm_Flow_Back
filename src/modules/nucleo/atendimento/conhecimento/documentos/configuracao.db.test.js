import { randomBytes, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { editarConfiguracaoDoDocumento, obterDocumento } from './services/documentos.service.js';

vi.mock('#modules/nucleo/atendimento/conhecimento/busca-hibrida/busca-hibrida.publico.js', () => ({
  invalidarConhecimentoDoTenant: vi.fn(async () => {}),
}));

const { invalidarConhecimentoDoTenant } =
  await import('#modules/nucleo/atendimento/conhecimento/busca-hibrida/busca-hibrida.publico.js');

/**
 * Testes de banco do S2-C05 (validade, arquivamento e categoria dos documentos): a mudança grava,
 * audita cada campo que mudou, não duplica quando nada muda, respeita o RLS (outro tenant não vê
 * nem a linha nem a auditoria) e invalida o cache de conhecimento do tenant.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com `CRM_DB_TESTS=1`.
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 60_000;
const SUFIXO = 8;
const BYTES_DO_HASH = 32;

rodar('Configuração de documentos da base de conhecimento (S2-C05) no banco', () => {
  const prisma = getAdminClient();
  const tenants = { a: randomUUID(), b: randomUUID() };
  let documentoId;

  /** @param {string} tenantId @param {string} sql @param {...unknown} params */
  const consultar = (tenantId, sql, ...params) =>
    getTenantClient(tenantId, (tx) => tx.$queryRawUnsafe(sql, ...params));

  beforeAll(async () => {
    for (const [chave, tenantId] of Object.entries(tenants)) {
      await prisma.tenant.create({
        data: {
          id: tenantId,
          nome: `SMOKE configuracao kb ${chave}`,
          subdomain: `smoke-kbc-${tenantId.slice(0, SUFIXO)}`,
        },
      });
    }
  }, TIMEOUT_MS);

  beforeEach(async () => {
    vi.clearAllMocks();
    documentoId = randomUUID();

    const hash = randomBytes(BYTES_DO_HASH).toString('hex');

    await getTenantClient(tenants.a, (tx) =>
      tx.$executeRawUnsafe(
        `INSERT INTO modulo_atendimento.documentos_conhecimento
           (id, tenant_id, nome, tipo, tamanho_bytes, hash_sha256, estado)
         VALUES ($1::uuid, $2::uuid, 'Tabela de prazos.txt', 'txt', 120, $3, 'pronto')`,
        documentoId,
        tenants.a,
        hash,
      ),
    );
  });

  afterAll(async () => {
    await prisma.$executeRawUnsafe(
      `DELETE FROM modulo_atendimento.documentos_conhecimento_auditoria WHERE tenant_id = ANY($1::uuid[])`,
      Object.values(tenants),
    );

    await prisma.$executeRawUnsafe(
      `DELETE FROM modulo_atendimento.documentos_conhecimento WHERE tenant_id = ANY($1::uuid[])`,
      Object.values(tenants),
    );

    await prisma.tenant.deleteMany({ where: { id: { in: Object.values(tenants) } } });
  }, TIMEOUT_MS);

  it('grava validade, arquivamento e categoria, audita cada campo e invalida o cache', async () => {
    const atualizado = await editarConfiguracaoDoDocumento(tenants.a, null, documentoId, {
      validoAte: '2026-12-31',
      arquivado: true,
      categoria: 'faq',
    });

    expect(atualizado).toMatchObject({
      id: documentoId,
      validoAte: '2026-12-31',
      categoria: 'faq',
    });

    expect(atualizado.arquivadoEm).not.toBeNull();
    expect(invalidarConhecimentoDoTenant).toHaveBeenCalledWith(tenants.a);

    const linhas = await consultar(
      tenants.a,
      `SELECT campo, antes, depois FROM modulo_atendimento.documentos_conhecimento_auditoria
       WHERE documento_id = $1::uuid ORDER BY campo`,
      documentoId,
    );

    expect(linhas).toEqual([
      { campo: 'arquivamento', antes: 'ativo', depois: 'arquivado' },
      { campo: 'categoria', antes: 'geral', depois: 'faq' },
      { campo: 'validade', antes: null, depois: '2026-12-31' },
    ]);
  });

  it('sem mudança, não grava auditoria nem invalida o cache', async () => {
    const igual = await editarConfiguracaoDoDocumento(tenants.a, null, documentoId, {
      validoAte: null,
      arquivado: false,
      categoria: 'geral',
    });

    expect(igual.categoria).toBe('geral');
    expect(invalidarConhecimentoDoTenant).not.toHaveBeenCalled();

    const [{ total }] = await consultar(
      tenants.a,
      `SELECT count(*)::int AS total FROM modulo_atendimento.documentos_conhecimento_auditoria
       WHERE documento_id = $1::uuid`,
      documentoId,
    );

    expect(total).toBe(0);
  });

  it('reativar limpa o arquivamento e a validade volta a vazia', async () => {
    await editarConfiguracaoDoDocumento(tenants.a, null, documentoId, {
      validoAte: '2020-01-01',
      arquivado: true,
      categoria: 'politica',
    });

    const reativado = await editarConfiguracaoDoDocumento(tenants.a, null, documentoId, {
      validoAte: null,
      arquivado: false,
      categoria: 'politica',
    });

    expect(reativado.arquivadoEm).toBeNull();
    expect(reativado.validoAte).toBeNull();
    expect(reativado.situacao).toBe('vigente');
  });

  it('documento vencido aparece como vencido na leitura', async () => {
    await editarConfiguracaoDoDocumento(tenants.a, null, documentoId, {
      validoAte: '2020-01-01',
      arquivado: false,
      categoria: 'geral',
    });

    expect((await obterDocumento(tenants.a, documentoId)).situacao).toBe('vencido');
  });

  it('isolamento: outro tenant não altera o documento nem vê a auditoria', async () => {
    await expect(
      editarConfiguracaoDoDocumento(tenants.b, null, documentoId, {
        validoAte: null,
        arquivado: true,
        categoria: 'faq',
      }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });

    const visiveis = await consultar(
      tenants.b,
      `SELECT count(*)::int AS total FROM modulo_atendimento.documentos_conhecimento_auditoria`,
    );

    expect(visiveis[0].total).toBe(0);
  });

  it('documento inexistente: 404 e nada é invalidado', async () => {
    await expect(
      editarConfiguracaoDoDocumento(tenants.a, null, randomUUID(), {
        validoAte: null,
        arquivado: false,
        categoria: 'geral',
      }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });

    expect(invalidarConhecimentoDoTenant).not.toHaveBeenCalled();
  });
});
