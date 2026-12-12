import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MODULES } from '#api/modules.js';
import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { obterApiPublica, registrarModulos } from '#core/registry/modules.js';
import { TenantManagement } from '#core/tenant/management.js';
import { buscarUsuarioBot } from '#core/tenant/usuario-bot.js';
import { ACOES_CRM, CRM_FEATURES, MODULO_CRM } from '#modules/nucleo/crm/constants.js';
import { salvarAcoesDoAssistente } from '#modules/nucleo/crm/services/acoes.service.js';
import {
  atualizarConfiguracaoCampo,
  listarConfiguracaoCampos,
} from '#modules/nucleo/crm/services/configuracoes-campos.service.js';
import { registrarNovoLead } from '#modules/nucleo/crm/services/leads.service.js';
import { anonimizarLeadDoTitular } from '#modules/nucleo/crm/services/lgpd.service.js';
import { salvarPermissoes } from '#modules/nucleo/crm/services/permissoes.service.js';
import { reconciliarTenant } from '#modules/nucleo/crm/services/reconcile.service.js';
import { ROLES } from '#shared/constants/index.js';

import { LIMITES_DA_RODADA } from '../constants.js';
import { mascararPessoa } from '../protecao/prompt.js';
import { montarEstadoDoLead } from './estado.js';

/**
 * S2-AJ01 contra o Postgres e o CRM de verdade (C3 `lerContextoPessoa` com o ator BOT): o
 * estado do lead só enxerga o que o dono liberou ao BOT, a pessoa anonimizada vira bloco mínimo
 * e o BOT de outro tenant não lê a pessoa (sem pessoa, sem bloco).
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com
 * `CRM_DB_TESTS=1`.
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const CPF = '52998224725';
const DONO = { papel: ROLES.DONO };

rodar('Estado do lead (S2-AJ01) no banco (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const donoA = randomUUID();
  const donoB = randomUUID();
  /** @type {Record<string, (...args: any[]) => Promise<any>>} */
  let api;
  let atorA;
  let atorB;

  const idDoCampo = async (tenantId, chave) =>
    /** @type {{ id: string }} */ (
      (await listarConfiguracaoCampos(tenantId)).find((item) => item.chave === chave)
    ).id;
  const pessoaDoDono = async (nome, extra = {}) =>
    (
      await registrarNovoLead(
        tenantA,
        { nome, email: `${randomUUID()}@smoke.test`, ...extra },
        donoA,
        DONO,
      )
    ).id;
  const estadoDe = async (ator, pessoaId, campos = []) => {
    const lida = await api.lerContextoPessoa(ator, pessoaId);

    return montarEstadoDoLead({
      pessoa: mascararPessoa({ campos: lida.campos, situacao: lida.situacao }),
      campos,
      historico: [],
      janelaPadrao: LIMITES_DA_RODADA.HISTORICO,
    });
  };

  beforeAll(async () => {
    registrarModulos(MODULES);
    api = /** @type {any} */ (obterApiPublica(MODULO_CRM));

    for (const [tenantId, donoId, nome] of [
      [tenantA, donoA, 'SMOKE estado A'],
      [tenantB, donoB, 'SMOKE estado B'],
    ]) {
      await prisma.tenant.create({
        data: { id: tenantId, nome, subdomain: `smoke-est-${tenantId.slice(0, TAMANHO_SUFIXO)}` },
      });

      await prisma.usuario.create({
        data: {
          id: donoId,
          tenantId,
          nome: 'Dono',
          email: `${donoId}@smoke.test`,
          role: ROLES.DONO,
          ativo: true,
        },
      });

      await prisma.tenantModule.create({ data: { tenantId, moduleKey: MODULO_CRM } });
      await reconciliarTenant(tenantId);
      await TenantManagement.atualizarFeaturesTenant(tenantId, [CRM_FEATURES.ASSISTENTE]);
    }

    atorA = {
      tenantId: tenantA,
      usuarioId: await buscarUsuarioBot(tenantA),
      papel: ROLES.BOT,
      origem: 'bot',
    };

    atorB = {
      tenantId: tenantB,
      usuarioId: await buscarUsuarioBot(tenantB),
      papel: ROLES.BOT,
      origem: 'bot',
    };

    // Empresa e CPF nascem desligados: ligados para entrarem no schema.
    for (const chave of ['empresa', 'cpf']) {
      await atualizarConfiguracaoCampo(tenantA, await idDoCampo(tenantA, chave), {
        visibilidade: { create_form: true, detail: true, table: true, filter: true },
      });
    }

    // O BOT vê o nome e a empresa; o CPF fica oculto para ele.
    const porId = {};

    for (const chave of ['nome', 'empresa']) {
      porId[await idDoCampo(tenantA, chave)] = 'view';
    }

    await salvarPermissoes(tenantA, { BOT: porId });
    await salvarAcoesDoAssistente(tenantA, { [ACOES_CRM.PESSOA_LER]: true });
    await salvarAcoesDoAssistente(tenantB, { [ACOES_CRM.PESSOA_LER]: true });
  });

  afterAll(async () => {
    for (const tenantId of [tenantA, tenantB]) {
      await prisma.$executeRaw`DELETE FROM modulo_crm.crm_deal WHERE tenant_id = ${tenantId}::uuid`;
      await prisma.$executeRaw`DELETE FROM modulo_crm.leads WHERE tenant_id = ${tenantId}::uuid`;
      await prisma.$executeRaw`DELETE FROM modulo_crm.crm_event WHERE tenant_id = ${tenantId}::uuid`;
      await prisma.tenant.deleteMany({ where: { id: tenantId } });
    }

    await encerrarCache();
  });

  it('campo oculto ao BOT (CPF) não entra no bloco; o visível sim, e o perfil vem dele', async () => {
    const pessoa = await pessoaDoDono('Ana Lima', { empresa: 'ACME', cpf: CPF });
    const { bloco } = await estadoDe(atorA, pessoa);

    expect(bloco).toContain('Nome: Ana Lima');
    expect(bloco).toContain('Perfil: empresa');
    expect(bloco).not.toContain(CPF);
    expect(bloco).not.toContain('cpf');
  });

  it('só com o CPF oculto, o perfil fica pendente (nada é deduzido do que o BOT não vê)', async () => {
    const pessoa = await pessoaDoDono('Bia Souza', { cpf: CPF });
    const { bloco } = await estadoDe(atorA, pessoa);

    expect(bloco).toContain('Perfil: não informado');
    expect(bloco).toContain('perfil (pessoa física ou empresa)');
    expect(bloco).not.toContain(CPF);
  });

  it('pessoa anonimizada: bloco mínimo, sem o nome que existia', async () => {
    const pessoa = await pessoaDoDono('Carla Anonimizada', { empresa: 'Segredo SA' });

    await anonimizarLeadDoTitular(tenantA, pessoa, donoA);

    const { bloco } = await estadoDe(atorA, pessoa);

    expect(bloco).toContain('cadastro anonimizado');
    expect(bloco).not.toContain('Carla');
    expect(bloco).not.toContain('Segredo');
  });

  it('isolamento: o BOT de outro tenant não lê a pessoa, então não há bloco', async () => {
    const pessoa = await pessoaDoDono('Dani Isolada', { empresa: 'ACME' });

    await expect(api.lerContextoPessoa(atorB, pessoa)).rejects.toBeDefined();

    // Como o orquestrador faz: erro na leitura vira pessoa nula e o prompt segue como antes.
    expect(
      montarEstadoDoLead({
        pessoa: null,
        campos: [],
        historico: [],
        janelaPadrao: LIMITES_DA_RODADA.HISTORICO,
      }).bloco,
    ).toBeNull();
  });
});
