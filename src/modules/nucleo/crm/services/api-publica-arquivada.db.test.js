import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MODULES } from '#api/modules.js';
import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { registrarModulos } from '#core/registry/modules.js';
import { TenantManagement } from '#core/tenant/management.js';
import { buscarUsuarioBot } from '#core/tenant/usuario-bot.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { ACOES_CRM, CRM_FEATURES, MODULO_CRM } from '../constants.js';
import { salvarAcoesDoAssistente } from './acoes.service.js';
import {
  adicionarTags,
  atualizarCamposPessoa,
  garantirPessoaGravavelPeloBot,
  identificarOuCriarPessoa,
  identificarPessoa,
  lerContextoPessoa,
  registrarAtividade,
  registrarOptOut,
} from './api-publica.service.js';
import { listarConfiguracaoCampos } from './configuracoes-campos.service.js';
import { registrarNovoLead } from './leads.service.js';
import { salvarPermissoes } from './permissoes.service.js';
import { reconciliarTenant } from './reconcile.service.js';

/**
 * S1-B11 (C3 v2) contra o Postgres de verdade: pessoa arquivada, o BOT lê e não grava. A escrita
 * recusa com 409 `details.motivo: 'pessoa_arquivada'` e nada muda no banco; o opt-out passa.
 *
 * GRAVA no banco de `DATABASE_URL` (tenant SMOKE, apagado no fim): só roda com `CRM_DB_TESTS=1`.
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TAMANHO_SUFIXO = 8;
const TIMEOUT_MS = 120_000;
const RECUSA = {
  statusCode: HTTP_STATUS.CONFLICT,
  code: ERROR_CODES.RESOURCE_CONFLICT,
  details: { motivo: 'pessoa_arquivada', codigo: 'PESSOA_ARQUIVADA' },
};

rodar('API pública: pessoa arquivada (S1-B11, CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantId = randomUUID();
  const donoId = randomUUID();
  let pessoaId = '';
  /** @type {import('#core/types/module.js').Ator} */
  let ator;

  const nomeNoBanco = async () =>
    (
      await prisma.$queryRaw`
        SELECT nome, marketing_opt_out_at IS NOT NULL AS "optOut" FROM modulo_crm.leads
        WHERE tenant_id = ${tenantId}::uuid AND id = ${pessoaId}::uuid
      `
    )[0];

  beforeAll(async () => {
    registrarModulos(MODULES);

    await prisma.tenant.create({
      data: {
        id: tenantId,
        nome: 'SMOKE arquivada',
        subdomain: `smoke-arq-${tenantId.slice(0, TAMANHO_SUFIXO)}`,
      },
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

    await TenantManagement.atualizarFeaturesTenant(tenantId, [
      CRM_FEATURES.ASSISTENTE,
      CRM_FEATURES.ATIVIDADES,
    ]);

    const botId = /** @type {string} */ (await buscarUsuarioBot(tenantId));

    ator = { tenantId, usuarioId: botId, papel: ROLES.BOT, origem: 'bot' };

    // A coluna BOT nasce sem editar campo: libera nome e tags, para a recusa vir da arquivada.
    const campos = await listarConfiguracaoCampos(tenantId);
    const porId = Object.fromEntries(
      campos
        .filter((campo) => ['nome', 'tags'].includes(campo.chave))
        .map((campo) => [campo.id, 'edit']),
    );

    await salvarPermissoes(tenantId, { BOT: porId });

    await salvarAcoesDoAssistente(tenantId, {
      [ACOES_CRM.PESSOA_LER]: true,
      [ACOES_CRM.PESSOA_EDITAR]: true,
      [ACOES_CRM.TAG_ALTERAR]: true,
      [ACOES_CRM.ATIVIDADE_CRIAR]: true,
    });

    ({ id: pessoaId } = await registrarNovoLead(
      tenantId,
      { nome: 'Ana Arquivada', email: 'ana-arq@smoke.test' },
      donoId,
      { papel: ROLES.DONO },
    ));

    await prisma.$executeRaw`
      UPDATE modulo_crm.leads SET archived_at = now()
      WHERE tenant_id = ${tenantId}::uuid AND id = ${pessoaId}::uuid
    `;
  });

  afterAll(async () => {
    await prisma.$executeRaw`DELETE FROM modulo_crm.leads WHERE tenant_id = ${tenantId}::uuid`;
    await prisma.$executeRaw`DELETE FROM modulo_crm.crm_event WHERE tenant_id = ${tenantId}::uuid`;
    await prisma.tenant.deleteMany({ where: { id: tenantId } });
    await encerrarCache();
  });

  it('a guarda recusa a arquivada com o motivo estável', async () => {
    await expect(garantirPessoaGravavelPeloBot(ator, pessoaId)).rejects.toMatchObject(RECUSA);
  });

  it('campos, tags e atividade: 409 e nada é gravado', async () => {
    await expect(atualizarCamposPessoa(ator, pessoaId, { nome: 'Outro' })).rejects.toMatchObject(
      RECUSA,
    );

    await expect(adicionarTags(ator, pessoaId, ['vip'])).rejects.toMatchObject(RECUSA);

    await expect(
      registrarAtividade(ator, pessoaId, { tipoKey: 'nota', titulo: 'Resumo' }),
    ).rejects.toMatchObject(RECUSA);

    expect((await nomeNoBanco()).nome).toBe('Ana Arquivada');

    const [{ total }] = await prisma.$queryRaw`
      SELECT count(*)::int AS total FROM modulo_crm.crm_activity
      WHERE tenant_id = ${tenantId}::uuid AND lead_id = ${pessoaId}::uuid
    `;

    expect(total).toBe(0);
  });

  it('a leitura segue e devolve `situacao: arquivada`', async () => {
    const contexto = await lerContextoPessoa(ator, pessoaId);

    expect(contexto.situacao).toBe('arquivada');
  });

  it('identificar pelo telefone acha a arquivada e devolve `situacao: arquivada` (sem criar outra)', async () => {
    const { id: comTelefone } = await registrarNovoLead(
      tenantId,
      { nome: 'Bia Arquivada', telefone: '11977776666' },
      donoId,
      { papel: ROLES.DONO },
    );

    await prisma.$executeRaw`
      UPDATE modulo_crm.leads SET archived_at = now()
      WHERE tenant_id = ${tenantId}::uuid AND id = ${comTelefone}::uuid
    `;

    expect(
      await identificarOuCriarPessoa(ator, { canal: 'whatsapp', telefone: '+5511977776666' }),
    ).toEqual({ pessoaId: comTelefone, criada: false, situacao: 'arquivada' });

    expect(await identificarPessoa(ator, { telefone: '+5511977776666' })).toEqual({
      pessoaId: comTelefone,
      situacao: 'arquivada',
    });

    const [{ total }] = await prisma.$queryRaw`
      SELECT count(*)::int AS total FROM modulo_crm.leads
      WHERE tenant_id = ${tenantId}::uuid AND dedup_telefone = '1177776666'
    `;

    expect(total).toBe(1);
  });

  it('identificar a pessoa ativa devolve `situacao: ativa`; a criada também', async () => {
    const criada = await identificarOuCriarPessoa(ator, {
      canal: 'whatsapp',
      telefone: '+5511955554444',
    });

    expect(criada).toEqual({ pessoaId: expect.any(String), criada: true, situacao: 'ativa' });

    expect(
      await identificarOuCriarPessoa(ator, { canal: 'whatsapp', telefone: '+5511955554444' }),
    ).toEqual({ pessoaId: criada.pessoaId, criada: false, situacao: 'ativa' });
  });

  it('o opt-out passa: direito do titular', async () => {
    await expect(registrarOptOut(ator, pessoaId, { origem: 'whatsapp' })).resolves.toEqual({
      ok: true,
    });

    expect((await nomeNoBanco()).optOut).toBe(true);
  });
});
