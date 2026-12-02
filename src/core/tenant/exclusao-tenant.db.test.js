import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { MODULES } from '#api/modules.js';
import {
  configurarArmazenamento,
  excluirArquivo,
  guardarArquivo,
} from '#core/armazenamento/armazenamento.js';
import { amostra } from '#core/armazenamento/testing/amostras.js';
import { criarProvedorFalso } from '#core/armazenamento/testing/s3-falso.js';
import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { registrarModulos } from '#core/registry/modules.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { TenantManagement } from './management.js';

/**
 * Exclusão de empresa sem arquivo órfão (B8) contra o Postgres, com o S3
 * falso do B5: antes do delete, todo objeto da empresa sai do provedor; se um
 * não sair, a empresa fica (503). Sem provedor e sem arquivo, segue.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda
 * com `CRM_DB_TESTS=1`. Exige a migration 0054.
 */

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const NENHUM = 0;

rodar('Exclusão de empresa com arquivos (B8) no banco', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const criados = [];

  async function criarTenant(rotulo) {
    const id = randomUUID();

    criados.push(id);

    await prisma.tenant.create({
      data: {
        id,
        nome: `SMOKE exclusao ${rotulo}`,
        subdomain: `smoke-exc-${id.slice(0, TAMANHO_SUFIXO)}`,
      },
    });

    return id;
  }

  /** @param {string} tenantId @param {string} [modulo] */
  const guardar = async (tenantId, modulo = 'atendimento') =>
    (await guardarArquivo({ tenantId, modulo, mime: 'image/png', buffer: amostra('image/png') }))
      .arquivoId;

  const existe = async (tenantId) => (await prisma.tenant.count({ where: { id: tenantId } })) > 0;

  beforeAll(() => {
    registrarModulos(MODULES);
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await prisma.tenant.deleteMany({ where: { id: { in: criados } } });

    const restantes = await prisma.tenant.count({ where: { id: { in: criados } } });

    await encerrarCache();
    expect(restantes).toBe(NENHUM);
  });

  it('sucesso: os objetos de todos os módulos saem do provedor e a empresa é excluída', async () => {
    const provedor = criarProvedorFalso();

    configurarArmazenamento({ config: {}, provedor });

    const tenantId = await criarTenant('sucesso');
    const outro = await criarTenant('vizinho');

    await guardar(tenantId, 'atendimento');
    await guardar(tenantId, 'crm');

    // Exclusão que o provedor recusou antes: o objeto ainda está lá e sai agora.
    const pendente = await guardar(tenantId);

    provedor.falharCom(new Error('fora'));
    await excluirArquivo({ tenantId, arquivoId: pendente });
    provedor.falharCom(null);

    const doVizinho = await guardar(outro);

    await TenantManagement.deleteTenant(tenantId);

    expect(await existe(tenantId)).toBe(false);

    const chaves = [...provedor.objetos.keys()];

    expect(chaves.filter((chave) => chave.startsWith(`${tenantId}/`))).toEqual([]);
    expect(chaves).toContain(`${outro}/atendimento/${doVizinho}`);
  });

  it('falha no provedor: 503 com a mensagem aprovada e a empresa fica', async () => {
    const provedor = criarProvedorFalso();

    configurarArmazenamento({ config: {}, provedor });

    const tenantId = await criarTenant('falha');
    const arquivoId = await guardar(tenantId);

    provedor.falharCom(new Error('fora'));

    await expect(TenantManagement.deleteTenant(tenantId)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
      code: ERROR_CODES.EXTERNAL_SERVICE_UNAVAILABLE,
      message: 'Não foi possível apagar os arquivos da empresa. Tente de novo.',
    });

    expect(await existe(tenantId)).toBe(true);
    expect(provedor.objetos.has(`${tenantId}/atendimento/${arquivoId}`)).toBe(true);

    // O provedor volta: a nova tentativa apaga o que ficou e exclui a empresa.
    provedor.falharCom(null);
    await TenantManagement.deleteTenant(tenantId);
    expect(await existe(tenantId)).toBe(false);
    expect(provedor.objetos.size).toBe(NENHUM);
  });

  it('sem provedor: sem arquivo segue; com arquivo guardado, 503 e nada muda', async () => {
    const provedor = criarProvedorFalso();

    configurarArmazenamento({ config: {}, provedor });

    const comArquivo = await criarTenant('sem-provedor-com-arquivo');
    const arquivoId = await guardar(comArquivo);
    const semArquivo = await criarTenant('sem-provedor-vazio');

    configurarArmazenamento({ config: {}, provedor: null });

    await TenantManagement.deleteTenant(semArquivo);
    expect(await existe(semArquivo)).toBe(false);

    await expect(TenantManagement.deleteTenant(comArquivo)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
    });

    expect(await existe(comArquivo)).toBe(true);

    const [arquivo] = await prisma.$queryRaw`
      SELECT estado FROM public.arquivos WHERE id = ${arquivoId}::uuid
    `;

    expect(arquivo.estado).toBe('disponivel');

    configurarArmazenamento({ config: {}, provedor });
    await TenantManagement.deleteTenant(comArquivo);
    expect(await existe(comArquivo)).toBe(false);
  });
});
