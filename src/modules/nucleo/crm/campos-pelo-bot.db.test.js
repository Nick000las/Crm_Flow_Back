import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MODULES } from '#api/modules.js';
import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { obterApiPublica, registrarModulos } from '#core/registry/modules.js';
import { TenantManagement } from '#core/tenant/management.js';
import { buscarUsuarioBot } from '#core/tenant/usuario-bot.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { buscarLeadPorId } from './adapters/leads.repository.js';
import { ACOES_CRM, CRM_FEATURES, MODULO_CRM } from './constants.js';
import { salvarAcoesDoAssistente } from './services/acoes.service.js';
import {
  atualizarConfiguracaoCampo,
  listarConfiguracaoCampos,
} from './services/configuracoes-campos.service.js';
import { criarNovaDefinicao } from './services/field-definitions.service.js';
import { listarHistorico } from './services/historico.service.js';
import { registrarNovoLead } from './services/leads.service.js';
import { anonimizarLeadDoTitular } from './services/lgpd.service.js';
import { salvarPermissoes } from './services/permissoes.service.js';
import { reconciliarTenant } from './services/reconcile.service.js';

/**
 * T3 do S1-B06 (CRM-02) contra o Postgres: `gravarCamposPeloBot` chamado como em
 * produção, por `obterApiPublica('crm')`, com o ator do Assistente. O BOT só
 * grava o que o dono liberou na coluna BOT; o resto vira pendência e não toca
 * a linha.
 *
 * GRAVA no banco de `DATABASE_URL` (tenant SMOKE, apagado no fim): só roda com
 * `CRM_DB_TESTS=1`.
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const DONO = { papel: ROLES.DONO };
const TAMANHO_PAGINA = 50;
const PAGINA = { pagina: 1, tamanho: TAMANHO_PAGINA };
const ORDEM_DO_CAMPO = 90;
const ORCAMENTO = 1500;

rodar(
  'T3: campos extraídos pelo BOT (S1-B06) no banco (CRM_DB_TESTS=1)',
  { timeout: TIMEOUT_MS },
  () => {
    const prisma = getAdminClient();
    const tenantId = randomUUID();
    const donoId = randomUUID();
    /** @type {import('#core/types/module.js').Ator} */
    let ator;
    /** @type {Record<string, (...args: any[]) => Promise<any>>} */
    let api;
    let orcamento = '';
    // `custom_fields` guarda o valor pelo id da definição; a API fala pela chave.
    let orcamentoId = '';
    let segmento = '';

    /** @param {string} chave */
    const idDoCampo = async (chave) =>
      /** @type {{ id: string }} */ (
        (await listarConfiguracaoCampos(tenantId)).find((item) => item.chave === chave)
      ).id;
    /** @param {string} nome */
    const pessoaDoDono = async (nome) =>
      (
        await registrarNovoLead(
          tenantId,
          { nome, email: `${randomUUID()}@smoke.test`, empresa: 'Antiga' },
          donoId,
          DONO,
        )
      ).id;

    beforeAll(async () => {
      registrarModulos(MODULES);
      api = /** @type {any} */ (obterApiPublica(MODULO_CRM));

      await prisma.tenant.create({
        data: {
          id: tenantId,
          nome: 'SMOKE campos do bot',
          subdomain: `smoke-bot-${tenantId.slice(0, TAMANHO_SUFIXO)}`,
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
      await TenantManagement.atualizarFeaturesTenant(tenantId, [CRM_FEATURES.ASSISTENTE]);

      ator = {
        tenantId,
        usuarioId: /** @type {string} */ (await buscarUsuarioBot(tenantId)),
        papel: ROLES.BOT,
        origem: 'bot',
      };

      // Empresa e CPF (Camada 2) nascem desligados: ligados para entrarem no schema.
      for (const chave of ['empresa', 'cpf']) {
        await atualizarConfiguracaoCampo(tenantId, await idDoCampo(chave), {
          visibilidade: { create_form: true, detail: true, table: true, filter: true },
        });
      }

      ({ chave: orcamento, id: orcamentoId } = await criarNovaDefinicao(tenantId, {
        label: 'Orcamento',
        tipo: 'numero',
        ordem: ORDEM_DO_CAMPO,
      }));

      segmento = (
        await criarNovaDefinicao(tenantId, {
          label: 'Segmento',
          tipo: 'texto',
          ordem: ORDEM_DO_CAMPO,
        })
      ).chave;

      // Liberados para editar: nome, empresa e orçamento. Telefone só ver. O resto, oculto.
      const acessos = { nome: 'edit', empresa: 'edit', [orcamento]: 'edit', telefone: 'view' };
      const porId = {};

      for (const [chave, acesso] of Object.entries(acessos)) {
        porId[await idDoCampo(chave)] = acesso;
      }

      await salvarPermissoes(tenantId, { BOT: porId });
      await salvarAcoesDoAssistente(tenantId, { [ACOES_CRM.PESSOA_EDITAR]: true });
    });

    afterAll(async () => {
      await prisma.$executeRaw`DELETE FROM modulo_crm.crm_deal WHERE tenant_id = ${tenantId}::uuid`;
      await prisma.$executeRaw`DELETE FROM modulo_crm.leads WHERE tenant_id = ${tenantId}::uuid`;
      await prisma.$executeRaw`DELETE FROM modulo_crm.crm_event WHERE tenant_id = ${tenantId}::uuid`;
      await prisma.tenant.deleteMany({ where: { id: tenantId } });
      await encerrarCache();
    });

    it('T3 campo liberado: grava com autoria do Assistente e a origem da extração', async () => {
      const pessoa = await pessoaDoDono('Ana');
      const conversaId = randomUUID();

      const resultado = await api.gravarCamposPeloBot(
        ator,
        pessoa,
        { nome: 'Ana Souza', empresa: 'ACME', [orcamento]: ORCAMENTO },
        { conversaId },
      );

      expect(resultado).toEqual({
        gravados: ['nome', 'empresa', orcamento],
        pendencias: [],
        recusados: [],
        negacao: null,
      });

      const lead = await buscarLeadPorId(tenantId, pessoa);

      expect(lead).toMatchObject({ nome: 'Ana Souza', empresa: 'ACME' });
      expect(lead.custom_fields).toMatchObject({ [orcamentoId]: ORCAMENTO });

      const { itens } = await listarHistorico(tenantId, pessoa, PAGINA, DONO);
      const edicao = itens.find((evento) => evento.tipo === 'atualizado');

      expect(edicao?.autor).toEqual({ id: ator.usuarioId, nome: 'Assistente', papel: ROLES.BOT });
      expect(edicao?.detalhes).toMatchObject({ origem: 'extracao_da_conversa', conversaId });
    });

    it('T3 campo não liberado: não grava, vira pendência e o 403 lista os campos', async () => {
      const pessoa = await pessoaDoDono('Bia');

      const resultado = await api.gravarCamposPeloBot(ator, pessoa, {
        empresa: 'Nova',
        telefone: '11987654321',
        cpf: '52998224725',
        [segmento]: 'Varejo',
      });

      expect(resultado.gravados).toEqual(['empresa']);

      expect(resultado.pendencias.map((item) => [item.chave, item.motivo])).toEqual([
        ['telefone', 'campo_nao_liberado'],
        ['cpf', 'campo_nao_liberado'],
        [segmento, 'campo_nao_liberado'],
      ]);

      expect(resultado.negacao).toMatchObject({
        statusCode: HTTP_STATUS.FORBIDDEN,
        code: ERROR_CODES.FORBIDDEN,
        fields: {
          telefone: expect.any(Array),
          cpf: expect.any(Array),
          [segmento]: expect.any(Array),
        },
      });

      const lead = await buscarLeadPorId(tenantId, pessoa);

      expect(lead.empresa).toBe('Nova');
      expect(lead.telefone).toBeNull();
      expect(lead.cpf).toBeNull();
      expect(lead.custom_fields?.[segmento]).toBeUndefined();
    });

    it('T3 tipo inválido e campo inexistente: recusados, a linha não muda', async () => {
      const pessoa = await pessoaDoDono('Caio');

      const resultado = await api.gravarCamposPeloBot(ator, pessoa, {
        [orcamento]: 'mil reais',
        corFavorita: 'azul',
      });

      expect(resultado).toEqual({
        gravados: [],
        pendencias: [],
        recusados: [
          { chave: orcamento, motivo: 'valor_invalido', mensagem: expect.any(String) },
          { chave: 'corFavorita', motivo: 'campo_inexistente', mensagem: expect.any(String) },
        ],
        negacao: null,
      });

      const lead = await buscarLeadPorId(tenantId, pessoa);

      expect(lead.empresa).toBe('Antiga');
      expect(lead.custom_fields?.[orcamentoId]).toBeUndefined();
    });

    it('arquivada e anonimizada: 409 e nada gravado', async () => {
      const arquivada = await pessoaDoDono('Arquivada');

      await prisma.$executeRaw`
      UPDATE modulo_crm.leads SET archived_at = now() WHERE id = ${arquivada}::uuid
    `;

      const anonimizada = await pessoaDoDono('Anonimizada');

      await anonimizarLeadDoTitular(tenantId, anonimizada, donoId);

      for (const pessoa of [arquivada, anonimizada]) {
        await expect(
          api.gravarCamposPeloBot(ator, pessoa, { empresa: 'Nova' }),
        ).rejects.toMatchObject({ statusCode: HTTP_STATUS.CONFLICT });
      }

      expect((await buscarLeadPorId(tenantId, arquivada)).empresa).toBe('Antiga');
    });
  },
);
