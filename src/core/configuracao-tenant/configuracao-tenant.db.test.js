import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MODULES } from '#api/modules.js';
import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { registrarModulos } from '#core/registry/modules.js';
import { invalidarAcessoModulo } from '#core/tenant/module-access.js';
import { assertModule } from '#core/types/module.js';
import { MODELOS_FUNIL_PADRAO, PIPELINES } from '#modules/nucleo/crm/constants.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import {
  lerConfiguracao,
  listarHistorico,
  obterConfiguracao,
  restaurarVersao,
  salvarConfiguracao,
} from './configuracao-tenant.service.js';

/**
 * Configuração por tenant (S2-A18) contra o Postgres: versionamento,
 * restauração, isolamento entre tenants pela RLS (um tenant nunca lê nem
 * grava a configuração do outro), histórico só de acréscimo para o
 * `app_tenant` e a FK do autor no mesmo tenant.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants apagados no fim): só roda com
 * `CRM_DB_TESTS=1`. Exige a migration 0106.
 */

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const LIMITE = 'crm.funis.limite';
const MODELOS = 'crm.funis.modelos';
const LIMITE_A = 7;
const LIMITE_A_DEPOIS = 9;
const LIMITE_B = 3;
const GRAVACOES_SIMULTANEAS = 5;
const DUAS = 2;
const TRES = 3;
const QUATRO = 4;

const admin = getAdminClient();
const tenantA = randomUUID();
const tenantB = randomUUID();
const donoA = randomUUID();
const donoB = randomUUID();

/** @param {string} tenantId @param {string} usuarioId */
const ator = (tenantId, usuarioId) => ({
  tenantId,
  usuarioId,
  papel: 'DONO',
  origem: 'usuario',
});

/** @param {string} id @param {string} nome */
async function criarTenant(id, nome) {
  await admin.tenant.create({
    data: { id, nome, subdomain: `cfg-${nome.toLowerCase()}-${id.slice(0, TAMANHO_SUFIXO)}` },
  });

  await admin.tenantModule.create({ data: { tenantId: id, moduleKey: 'crm' } });
}

/** @param {string} tenantId @param {string} id @param {string} nome */
function criarDono(tenantId, id, nome) {
  return getTenantClient(tenantId, (tx) =>
    tx.usuario.create({
      data: { id, tenantId, nome, email: `${id}@cfg.teste`, role: 'DONO', senhaHash: 'x' },
    }),
  );
}

rodar('configuração por tenant no banco (S2-A18)', () => {
  beforeAll(async () => {
    registrarModulos(MODULES.map(assertModule));
    await criarTenant(tenantA, 'A');
    await criarTenant(tenantB, 'B');
    await criarDono(tenantA, donoA, 'Dona A');
    await criarDono(tenantB, donoB, 'Dono B');
    await invalidarAcessoModulo(tenantA);
    await invalidarAcessoModulo(tenantB);
  }, TIMEOUT_MS);

  afterAll(async () => {
    await admin.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
    await encerrarCache();
  }, TIMEOUT_MS);

  it('sem gravação, cada tenant lê o padrão genérico', async () => {
    await expect(lerConfiguracao(tenantA, LIMITE)).resolves.toBe(PIPELINES.LIMITE_POR_TENANT);

    await expect(lerConfiguracao(tenantA, MODELOS)).resolves.toEqual(
      JSON.parse(JSON.stringify(MODELOS_FUNIL_PADRAO)),
    );
  });

  it('gravar cria a versão 1 com o autor; a próxima é a 2', async () => {
    const primeira = await salvarConfiguracao(tenantA, LIMITE, LIMITE_A, ator(tenantA, donoA));

    expect(primeira).toMatchObject({ versao: 1, valor: LIMITE_A, atualizadoPor: donoA });

    const segunda = await salvarConfiguracao(
      tenantA,
      LIMITE,
      LIMITE_A_DEPOIS,
      ator(tenantA, donoA),
      { versaoAtual: 1 },
    );

    expect(segunda.versao).toBe(DUAS);
    await expect(lerConfiguracao(tenantA, LIMITE)).resolves.toBe(LIMITE_A_DEPOIS);
  });

  it('versão desatualizada → 409, nada muda', async () => {
    await expect(
      salvarConfiguracao(tenantA, LIMITE, 1, ator(tenantA, donoA), { versaoAtual: 1 }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.CONFLICT });

    await expect(obterConfiguracao(tenantA, LIMITE)).resolves.toMatchObject({
      versao: DUAS,
      valor: LIMITE_A_DEPOIS,
    });
  });

  it('restaurar cria a versão 3 com o conteúdo da 1 e mantém o histórico', async () => {
    const restaurada = await restaurarVersao(tenantA, LIMITE, 1, ator(tenantA, donoA));

    expect(restaurada).toMatchObject({ versao: TRES, valor: LIMITE_A });

    const historico = await listarHistorico(tenantA, LIMITE);

    expect(historico.map((versao) => [versao.versao, versao.valor, versao.origem])).toEqual([
      [TRES, LIMITE_A, 'restauracao'],
      [DUAS, LIMITE_A_DEPOIS, 'edicao'],
      [1, LIMITE_A, 'edicao'],
    ]);

    expect(historico[0]).toMatchObject({ restauradaDe: 1, autor: { id: donoA, nome: 'Dona A' } });
  });

  it('o tenant B não vê nada do A: lê o padrão e tem histórico vazio', async () => {
    await expect(lerConfiguracao(tenantB, LIMITE)).resolves.toBe(PIPELINES.LIMITE_POR_TENANT);
    await expect(listarHistorico(tenantB, LIMITE)).resolves.toEqual([]);
  });

  it('o tenant B não restaura versão do A (404) e grava a própria sem tocar no A', async () => {
    await expect(restaurarVersao(tenantB, LIMITE, 1, ator(tenantB, donoB))).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });

    const daB = await salvarConfiguracao(tenantB, LIMITE, LIMITE_B, ator(tenantB, donoB));

    expect(daB.versao).toBe(1);
    await expect(lerConfiguracao(tenantA, LIMITE)).resolves.toBe(LIMITE_A);
  });

  it('RLS: no contexto do B, consultas sem filtro não veem linhas do A', async () => {
    const [atuais, versoes] = await getTenantClient(tenantB, async (tx) => [
      await tx.$queryRaw`SELECT tenant_id::TEXT AS t FROM public.configuracao_tenant`,
      await tx.$queryRaw`SELECT tenant_id::TEXT AS t FROM public.configuracao_tenant_versao`,
    ]);

    expect(atuais.every((linha) => linha.t === tenantB)).toBe(true);
    expect(versoes.every((linha) => linha.t === tenantB)).toBe(true);
    expect(atuais.length).toBeGreaterThan(0);
  });

  it('RLS: o B não grava linha com o tenant do A', async () => {
    await expect(
      getTenantClient(
        tenantB,
        (tx) => tx.$executeRaw`
          INSERT INTO public.configuracao_tenant (tenant_id, chave, versao, versao_esquema, valor)
          VALUES (${tenantA}::uuid, 'crm.funis.limite', 99, 1, '1'::jsonb)
        `,
      ),
    ).rejects.toThrow(/row-level security/);

    await expect(
      getTenantClient(
        tenantB,
        (tx) => tx.$executeRaw`
          UPDATE public.configuracao_tenant SET valor = '1'::jsonb WHERE tenant_id = ${tenantA}::uuid
        `,
      ),
    ).resolves.toBe(0);
  });

  it('o app_tenant não altera nem apaga o histórico', async () => {
    await expect(
      getTenantClient(
        tenantA,
        (tx) => tx.$executeRaw`UPDATE public.configuracao_tenant_versao SET valor = '1'::jsonb`,
      ),
    ).rejects.toThrow(/permission denied/);

    await expect(
      getTenantClient(
        tenantA,
        (tx) => tx.$executeRaw`DELETE FROM public.configuracao_tenant_versao`,
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it('o autor precisa ser usuário do mesmo tenant (FK composta)', async () => {
    await expect(
      salvarConfiguracao(tenantA, LIMITE, 1, { ...ator(tenantA, donoB) }),
    ).rejects.toThrow();

    await expect(obterConfiguracao(tenantA, LIMITE)).resolves.toMatchObject({ versao: TRES });
  });

  it('gravações simultâneas viram versões seguidas, sem repetir número', async () => {
    await Promise.all(
      Array.from({ length: GRAVACOES_SIMULTANEAS }, (_, indice) =>
        salvarConfiguracao(
          tenantB,
          MODELOS,
          MODELOS_FUNIL_PADRAO.slice(indice),
          ator(tenantB, donoB),
        ),
      ),
    );

    const historico = await listarHistorico(tenantB, MODELOS);

    expect(historico.map((versao) => versao.versao)).toEqual([
      GRAVACOES_SIMULTANEAS,
      QUATRO,
      TRES,
      DUAS,
      1,
    ]);

    await expect(obterConfiguracao(tenantB, MODELOS)).resolves.toMatchObject({
      versao: GRAVACOES_SIMULTANEAS,
    });
  });

  it('excluir o autor mantém o histórico, sem autor', async () => {
    await admin.usuario.delete({ where: { id: donoB } });

    const historico = await listarHistorico(tenantB, LIMITE);

    expect(historico).toHaveLength(1);
    expect(historico[0].autor).toBeNull();
  });
});
