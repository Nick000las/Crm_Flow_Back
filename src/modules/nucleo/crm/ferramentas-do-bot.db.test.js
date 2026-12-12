import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { MODULES } from '#api/modules.js';
import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { obterApiPublica, registrarModulos } from '#core/registry/modules.js';
import { TenantManagement } from '#core/tenant/management.js';
import { buscarUsuarioBot } from '#core/tenant/usuario-bot.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import { buscarPipelines } from './adapters/crm-pipelines.repository.js';
import {
  ACOES_CRM,
  CRM_FEATURES,
  MODULO_CRM,
  MOTIVOS_DAS_FERRAMENTAS,
  TIPOS_EVENTO_LEAD,
  TIPOS_PIPELINE,
} from './constants.js';
import { salvarAcoesDoAssistente } from './services/acoes.service.js';
import {
  atualizarConfiguracaoCampo,
  listarConfiguracaoCampos,
} from './services/configuracoes-campos.service.js';
import { listarHistorico } from './services/historico.service.js';
import { registrarNovoLead } from './services/leads.service.js';
import { salvarPermissoes } from './services/permissoes.service.js';
import { criarPipeline, criarStatus } from './services/pipelines.service.js';
import { reconciliarTenant } from './services/reconcile.service.js';

/**
 * S2-A04 a S2-A06 no banco (CRM_DB_TESTS=1): as funções da API pública do CRM (C3 v3) que as
 * ferramentas `mover_etapa`, `criar_tarefa`, `atribuir_responsavel` e `abrir_card_servico` usam,
 * chamadas como em produção (`obterApiPublica('crm')`, ator BOT). Cobre isolamento de tenant,
 * funil e etapa de outro lugar, decisão 7 (ganho, perdido e etapa que para o bot só com pessoa
 * aprovando), idempotência, usuário inativo e MASTER.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim).
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

/** Etapas que o teste finge serem "para o bot ao entrar" (a configuração é do S2-A09). */
const etapasQueParamOBot = vi.hoisted(() => new Set());

vi.mock('./adapters/crm-options.repository.js', async (importOriginal) => {
  const original = await importOriginal();

  return {
    ...original,
    buscarStatusDoPipeline: async (tenantId, pipelineId) =>
      (await original.buscarStatusDoPipeline(tenantId, pipelineId)).map((opcao) =>
        etapasQueParamOBot.has(opcao.key) ? { ...opcao, pararBotAoEntrar: true } : opcao,
      ),
  };
});

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const DONO = { papel: ROLES.DONO };
const EM_PARALELO = 5;
const TAMANHO_PAGINA = 50;
const UM_DIA_MS = 86_400_000;
const UM_SEGUNDO_MS = 1000;
const SUFIXO_DO_NOME = 4;
const FLAGS = [CRM_FEATURES.ASSISTENTE, CRM_FEATURES.REGRAS, CRM_FEATURES.ATIVIDADES];
const ACOES = [
  ACOES_CRM.PESSOA_LER,
  ACOES_CRM.OPORTUNIDADE_CRIAR,
  ACOES_CRM.OPORTUNIDADE_MOVER,
  ACOES_CRM.OPORTUNIDADE_GANHAR,
  ACOES_CRM.OPORTUNIDADE_PERDER,
  ACOES_CRM.ATIVIDADE_CRIAR,
  ACOES_CRM.RESPONSAVEL_ATRIBUIR,
];

rodar('Ferramentas do bot no CRM (S2-A04 a S2-A06) no banco', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantId = randomUUID();
  const outroTenantId = randomUUID();
  const donoId = randomUUID();
  const operadorId = randomUUID();
  const inativoId = randomUUID();
  const masterId = randomUUID();
  const donoDeOutroId = randomUUID();
  let botId = '';
  /** @type {import('#core/types/module.js').Ator} */
  let ator;
  /** @type {import('#core/types/module.js').Ator} */
  let atorDeOutroTenant;
  /** @type {Record<string, (...args: any[]) => Promise<any>>} */
  let api;
  let vendasId = '';
  let suporteId = '';
  let outroFunilId = '';

  const tenantSmoke = (id, nome) =>
    prisma.tenant.create({
      data: { id, nome, subdomain: `smoke-ferr-${id.slice(0, TAMANHO_SUFIXO)}` },
    });
  const usuario = (id, tenant, role, ativo = true) =>
    prisma.usuario.create({
      data: {
        id,
        tenantId: tenant,
        nome: `U ${role} ${id.slice(0, SUFIXO_DO_NOME)}`,
        email: `${id}@smoke.test`,
        role,
        ativo,
      },
    });
  const idDoCampo = async (chave) =>
    /** @type {{ id: string }} */ (
      (await listarConfiguracaoCampos(tenantId)).find((item) => item.chave === chave)
    ).id;
  const pessoa = async (nome) =>
    (await registrarNovoLead(tenantId, { nome, email: `${randomUUID()}@smoke.test` }, donoId, DONO))
      .id;
  const negociosDe = (pessoaId) =>
    prisma.$queryRaw`
      SELECT id::text, pipeline_id::text AS pipeline, status, status_category AS categoria,
        lost_reason, owner_id::text AS dono
      FROM modulo_crm.crm_deal
      WHERE tenant_id = ${tenantId}::uuid AND lead_id = ${pessoaId}::uuid
      ORDER BY created_at, id`;
  const abertoDe = async (pessoaId) =>
    (await negociosDe(pessoaId)).find((d) => d.categoria === 'aberto');
  const historicoDe = async (pessoaId) =>
    (await listarHistorico(tenantId, pessoaId, { pagina: 1, tamanho: TAMANHO_PAGINA }, DONO)).itens;
  const liberar = (acoes) =>
    salvarAcoesDoAssistente(tenantId, Object.fromEntries(acoes.map((acao) => [acao, true])));
  const rejeita = (promessa, status, motivo) =>
    expect(promessa).rejects.toMatchObject({
      statusCode: status,
      ...(motivo ? { details: expect.objectContaining({ motivo }) } : {}),
    });

  beforeAll(async () => {
    registrarModulos(MODULES);
    api = /** @type {any} */ (obterApiPublica(MODULO_CRM));
    await tenantSmoke(tenantId, 'SMOKE ferramentas');
    await tenantSmoke(outroTenantId, 'SMOKE ferramentas (outro)');

    await usuario(donoId, tenantId, ROLES.DONO);
    await usuario(operadorId, tenantId, ROLES.OPERADOR);
    await usuario(inativoId, tenantId, ROLES.OPERADOR, false);
    await usuario(masterId, tenantId, ROLES.MASTER);
    await usuario(donoDeOutroId, outroTenantId, ROLES.DONO);

    for (const id of [tenantId, outroTenantId]) {
      await prisma.tenantModule.create({ data: { tenantId: id, moduleKey: MODULO_CRM } });
      await reconciliarTenant(id);
      await TenantManagement.atualizarFeaturesTenant(id, FLAGS);
    }

    botId = /** @type {string} */ (await buscarUsuarioBot(tenantId));
    ator = { tenantId, usuarioId: botId, papel: ROLES.BOT, origem: 'bot' };

    atorDeOutroTenant = {
      tenantId: outroTenantId,
      usuarioId: /** @type {string} */ (await buscarUsuarioBot(outroTenantId)),
      papel: ROLES.BOT,
      origem: 'bot',
    };

    await atualizarConfiguracaoCampo(tenantId, await idDoCampo('motivoPerda'), {
      visibilidade: { create_form: true, detail: true, table: true, filter: true },
    });

    const acessos = {
      nome: 'edit',
      status: 'edit',
      motivoPerda: 'edit',
    };
    const porId = {};

    for (const [chave, acesso] of Object.entries(acessos)) {
      porId[await idDoCampo(chave)] = acesso;
    }

    await salvarPermissoes(tenantId, { BOT: porId });
    await liberar(ACOES);

    await salvarAcoesDoAssistente(
      outroTenantId,
      Object.fromEntries(ACOES.map((acao) => [acao, true])),
    );

    vendasId = /** @type {{ id: string }} */ (
      (await buscarPipelines(tenantId)).find((pipeline) => pipeline.padrao)
    ).id;

    suporteId = (
      await criarPipeline(tenantId, { nome: 'Suporte', tipo: TIPOS_PIPELINE.ATENDIMENTO })
    ).id;

    await criarStatus(tenantId, suporteId, { label: 'Só no suporte', category: 'aberto' });

    outroFunilId = (
      await criarPipeline(tenantId, { nome: 'Garantia', tipo: TIPOS_PIPELINE.ATENDIMENTO })
    ).id;
  });

  afterAll(async () => {
    for (const id of [tenantId, outroTenantId]) {
      await prisma.$executeRaw`DELETE FROM modulo_crm.crm_activity WHERE tenant_id = ${id}::uuid`;
      await prisma.$executeRaw`DELETE FROM modulo_crm.crm_deal WHERE tenant_id = ${id}::uuid`;
      await prisma.$executeRaw`DELETE FROM modulo_crm.leads WHERE tenant_id = ${id}::uuid`;
      await prisma.$executeRaw`DELETE FROM modulo_crm.crm_event WHERE tenant_id = ${id}::uuid`;
    }

    await prisma.tenant.deleteMany({ where: { id: { in: [tenantId, outroTenantId] } } });
    await encerrarCache();
  });

  describe('mover_etapa (S2-A04)', () => {
    it('etapa por nome (sem acento, qualquer caixa) no funil da própria oportunidade; mesmo caminho do histórico', async () => {
      const id = await pessoa('Mover Aberta');
      const antes = await abertoDe(id);
      const etapas = await prisma.$queryRaw`
        SELECT key, label FROM modulo_crm.crm_option
        WHERE tenant_id = ${tenantId}::uuid AND kind = 'status' AND pipeline_id = ${vendasId}::uuid
          AND category = 'aberto' AND is_active AND key <> ${antes.status} ORDER BY position LIMIT 1`;
      const destino = etapas[0];
      const pedido = { pessoaId: id, etapa: destino.label.toUpperCase() };

      const previa = await api.resolverMovimentoDeEtapa(ator, pedido);

      expect(previa).toMatchObject({
        oportunidadeId: antes.id,
        de: { key: antes.status },
        para: { key: destino.key, categoria: 'aberto' },
        mudou: true,
        exigeConfirmacaoHumana: false,
      });

      expect((await abertoDe(id)).status).toBe(antes.status);

      const movida = await api.moverEtapaDaOportunidade(ator, pedido);

      expect(movida).toMatchObject({
        mudou: true,
        pararBot: false,
        de: { key: antes.status },
        para: { key: destino.key },
      });

      expect((await abertoDe(id)).status).toBe(destino.key);

      expect(
        (await historicoDe(id)).find((evento) => evento.tipo === TIPOS_EVENTO_LEAD.ATUALIZADO)
          ?.autor,
      ).toEqual({ id: botId, nome: 'Assistente', papel: ROLES.BOT });

      // Repetir é inofensivo: já está lá.
      expect(await api.moverEtapaDaOportunidade(ator, pedido)).toMatchObject({ mudou: false });
    });

    it('etapa de outro funil, oportunidade de outra pessoa ou de outro tenant: recusa', async () => {
      const id = await pessoa('Mover Isolada');
      const outra = await pessoa('Mover Outra Pessoa');
      const deal = await abertoDe(id);
      const dealDaOutra = await abertoDe(outra);

      await rejeita(
        api.moverEtapaDaOportunidade(ator, { pessoaId: id, etapa: 'Só no suporte' }),
        HTTP_STATUS.BAD_REQUEST,
        MOTIVOS_DAS_FERRAMENTAS.ETAPA_INEXISTENTE,
      );

      await rejeita(
        api.moverEtapaDaOportunidade(ator, {
          pessoaId: id,
          oportunidadeId: dealDaOutra.id,
          etapa: 'ganho',
        }),
        HTTP_STATUS.NOT_FOUND,
      );

      await rejeita(
        api.moverEtapaDaOportunidade(atorDeOutroTenant, {
          oportunidadeId: deal.id,
          etapa: 'ganho',
        }),
        HTTP_STATUS.NOT_FOUND,
      );

      expect((await abertoDe(id)).id).toBe(deal.id);
    });

    it('sem a ação liberada ao BOT: 403 e nada muda', async () => {
      const id = await pessoa('Mover Sem Acao');

      await salvarAcoesDoAssistente(tenantId, { [ACOES_CRM.OPORTUNIDADE_MOVER]: false });

      await rejeita(
        api.moverEtapaDaOportunidade(ator, { pessoaId: id, etapa: 'ganho' }),
        HTTP_STATUS.FORBIDDEN,
      );

      await liberar(ACOES);
      expect((await abertoDe(id)).categoria).toBe('aberto');
    });

    it('decisão 7: ganho nunca é autônomo; só uma pessoa da equipe ativa aprova', async () => {
      const id = await pessoa('Ganho');
      const deal = await abertoDe(id);
      const pedido = { pessoaId: id, etapa: 'ganho' };

      expect(await api.resolverMovimentoDeEtapa(ator, pedido)).toMatchObject({
        para: { categoria: 'ganho' },
        exigeConfirmacaoHumana: true,
      });

      await rejeita(
        api.moverEtapaDaOportunidade(ator, pedido),
        HTTP_STATUS.CONFLICT,
        MOTIVOS_DAS_FERRAMENTAS.CONFIRMACAO_HUMANA,
      );

      // Quem "aprova" tem de ser pessoa da equipe, ativa, deste tenant: nunca o BOT, o MASTER...
      for (const intruso of [botId, masterId, inativoId, donoDeOutroId, randomUUID()]) {
        await rejeita(
          api.moverEtapaDaOportunidade(ator, pedido, { aprovadoPorId: intruso }),
          HTTP_STATUS.CONFLICT,
          MOTIVOS_DAS_FERRAMENTAS.CONFIRMACAO_HUMANA,
        );
      }

      expect((await abertoDe(id)).id).toBe(deal.id);

      expect(
        await api.moverEtapaDaOportunidade(ator, pedido, { aprovadoPorId: operadorId }),
      ).toMatchObject({ mudou: true, para: { key: 'ganho' } });

      expect((await negociosDe(id))[0].categoria).toBe('ganho');
    });

    it('decisão 7: perdido exige o motivo (da lista do tenant) e a aprovação de uma pessoa', async () => {
      const id = await pessoa('Perdido');

      await rejeita(
        api.resolverMovimentoDeEtapa(ator, { pessoaId: id, etapa: 'perdido' }),
        HTTP_STATUS.BAD_REQUEST,
      );

      await rejeita(
        api.resolverMovimentoDeEtapa(ator, {
          pessoaId: id,
          etapa: 'perdido',
          motivoPerda: 'inventado',
        }),
        HTTP_STATUS.BAD_REQUEST,
      );

      const pedido = { pessoaId: id, etapa: 'Perdido', motivoPerda: 'Baixo interesse' };

      expect(await api.resolverMovimentoDeEtapa(ator, pedido)).toMatchObject({
        exigeConfirmacaoHumana: true,
      });

      await rejeita(
        api.moverEtapaDaOportunidade(ator, pedido),
        HTTP_STATUS.CONFLICT,
        MOTIVOS_DAS_FERRAMENTAS.CONFIRMACAO_HUMANA,
      );

      await api.moverEtapaDaOportunidade(ator, pedido, { aprovadoPorId: donoId });

      expect((await negociosDe(id))[0]).toMatchObject({
        categoria: 'perdido',
        lost_reason: expect.any(String),
      });
    });

    it('decisão 7: etapa que para o bot exige pessoa e só então pede a pausa; sem a configuração, nada', async () => {
      const id = await pessoa('Para o bot');
      const deal = await abertoDe(id);
      const [alvo] = await prisma.$queryRaw`
        SELECT key, label FROM modulo_crm.crm_option
        WHERE tenant_id = ${tenantId}::uuid AND kind = 'status' AND pipeline_id = ${vendasId}::uuid
          AND category = 'aberto' AND is_active AND key <> ${deal.status} ORDER BY position LIMIT 1`;
      const pedido = { pessoaId: id, etapa: alvo.key };

      expect(await api.resolverMovimentoDeEtapa(ator, pedido)).toMatchObject({
        pararBotAoEntrar: false,
        exigeConfirmacaoHumana: false,
      });

      etapasQueParamOBot.add(alvo.key);

      try {
        expect(await api.resolverMovimentoDeEtapa(ator, pedido)).toMatchObject({
          pararBotAoEntrar: true,
          exigeConfirmacaoHumana: true,
        });

        await rejeita(
          api.moverEtapaDaOportunidade(ator, pedido),
          HTTP_STATUS.CONFLICT,
          MOTIVOS_DAS_FERRAMENTAS.CONFIRMACAO_HUMANA,
        );

        expect((await abertoDe(id)).status).toBe(deal.status);

        expect(
          await api.moverEtapaDaOportunidade(ator, pedido, { aprovadoPorId: donoId }),
        ).toMatchObject({ mudou: true, pararBot: true });
      } finally {
        etapasQueParamOBot.delete(alvo.key);
      }
    });

    it('sem negócio aberto ou com mais de um e sem dizer qual: 409 com o motivo', async () => {
      const id = await pessoa('Ambigua');
      const primeiro = await abertoDe(id);

      await api.criarOportunidade(ator, id, { pipelineId: suporteId });

      await rejeita(
        api.resolverMovimentoDeEtapa(ator, { pessoaId: id, etapa: 'ganho' }),
        HTTP_STATUS.CONFLICT,
        MOTIVOS_DAS_FERRAMENTAS.OPORTUNIDADE_AMBIGUA,
      );

      // Com o id dito, resolve (e só no funil dele).
      expect(
        await api.resolverMovimentoDeEtapa(ator, {
          pessoaId: id,
          oportunidadeId: primeiro.id,
          etapa: 'ganho',
        }),
      ).toMatchObject({ oportunidadeId: primeiro.id, pipelineId: vendasId });

      const sem = await pessoa('Sem negocio');

      await prisma.$executeRaw`DELETE FROM modulo_crm.crm_deal WHERE lead_id = ${sem}::uuid`;

      await rejeita(
        api.resolverMovimentoDeEtapa(ator, { pessoaId: sem, etapa: 'ganho' }),
        HTTP_STATUS.CONFLICT,
        MOTIVOS_DAS_FERRAMENTAS.SEM_OPORTUNIDADE_ABERTA,
      );
    });
  });

  describe('criar_tarefa (S2-A05)', () => {
    it('cria a tarefa em aberto na ficha, com prazo e responsável; repetir a chave não duplica', async () => {
      const id = await pessoa('Tarefa');
      const deal = await abertoDe(id);
      const prazo = new Date(Date.now() + UM_DIA_MS);
      const entrada = {
        titulo: 'Ligar para confirmar a proposta',
        prazo,
        responsavelId: operadorId,
        oportunidadeId: deal.id,
        chave: `chamada:${randomUUID()}`,
      };

      const primeira = await api.criarTarefa(ator, id, entrada);

      expect(primeira).toMatchObject({
        criada: true,
        tarefa: {
          titulo: entrada.titulo,
          responsavel: { id: operadorId },
          oportunidadeId: deal.id,
        },
      });

      const repetida = await api.criarTarefa(ator, id, entrada);

      expect(repetida).toMatchObject({ criada: false, tarefa: { id: primeira.tarefa.id } });

      const linhas = await prisma.$queryRaw`
        SELECT tipo, titulo, agendada_para, concluida_em, autor_id::text AS autor, notas
        FROM modulo_crm.crm_activity WHERE tenant_id = ${tenantId}::uuid AND lead_id = ${id}::uuid`;

      expect(linhas).toHaveLength(1);
      expect(linhas[0]).toMatchObject({ tipo: 'tarefa', concluida_em: null, autor: botId });
      expect(new Date(linhas[0].agendada_para).getTime()).toBe(prazo.getTime());
      expect(linhas[0].notas).toContain('Responsável:');
    });

    it('responsável MASTER, BOT, inativo ou de outro tenant: 400 e nada gravado', async () => {
      const id = await pessoa('Tarefa Responsavel');

      for (const responsavelId of [masterId, botId, inativoId, donoDeOutroId, randomUUID()]) {
        await rejeita(
          api.criarTarefa(ator, id, {
            titulo: 'Retornar',
            prazo: new Date(Date.now() + UM_SEGUNDO_MS),
            responsavelId,
            chave: `chamada:${randomUUID()}`,
          }),
          HTTP_STATUS.BAD_REQUEST,
          MOTIVOS_DAS_FERRAMENTAS.RESPONSAVEL_INVALIDO,
        );
      }

      const [{ total }] = await prisma.$queryRaw`
        SELECT count(*)::int AS total FROM modulo_crm.crm_activity WHERE lead_id = ${id}::uuid`;

      expect(total).toBe(0);
    });

    it('negócio de outra pessoa: 404; pessoa de outro tenant: 404', async () => {
      const id = await pessoa('Tarefa Isolada');
      const outra = await pessoa('Tarefa Outra');
      const dealDaOutra = await abertoDe(outra);

      await rejeita(
        api.criarTarefa(ator, id, {
          titulo: 'Retornar',
          prazo: new Date(),
          oportunidadeId: dealDaOutra.id,
          chave: `chamada:${randomUUID()}`,
        }),
        HTTP_STATUS.NOT_FOUND,
      );

      await rejeita(
        api.criarTarefa(atorDeOutroTenant, id, {
          titulo: 'Retornar',
          prazo: new Date(),
          chave: `chamada:${randomUUID()}`,
        }),
        HTTP_STATUS.NOT_FOUND,
      );
    });
  });

  describe('atribuir_responsavel (S2-A05)', () => {
    it('passa o negócio para pessoa da equipe; já é o responsável: nada muda', async () => {
      const id = await pessoa('Atribuir');
      const deal = await abertoDe(id);

      expect(await api.atribuirResponsavel(ator, id, { responsavelId: operadorId })).toMatchObject({
        alvo: 'oportunidade',
        oportunidadeId: deal.id,
        responsavel: { id: operadorId },
        mudou: true,
      });

      expect((await abertoDe(id)).dono).toBe(operadorId);

      expect(await api.atribuirResponsavel(ator, id, { responsavelId: operadorId })).toMatchObject({
        mudou: false,
      });
    });

    it('alvo pessoa grava o responsável da pessoa', async () => {
      const id = await pessoa('Atribuir Pessoa');

      expect(
        await api.atribuirResponsavel(ator, id, { responsavelId: operadorId, alvo: 'pessoa' }),
      ).toMatchObject({ alvo: 'pessoa', mudou: true });

      const [{ responsavel }] = await prisma.$queryRaw`
        SELECT usuario_responsavel_id::text AS responsavel FROM modulo_crm.leads WHERE id = ${id}::uuid`;

      expect(responsavel).toBe(operadorId);
    });

    it('nunca MASTER, BOT, inativo, de outro tenant ou inexistente', async () => {
      const id = await pessoa('Atribuir Intruso');
      const antes = (await abertoDe(id)).dono;

      for (const responsavelId of [masterId, botId, inativoId, donoDeOutroId, randomUUID()]) {
        await rejeita(
          api.atribuirResponsavel(ator, id, { responsavelId }),
          HTTP_STATUS.BAD_REQUEST,
          MOTIVOS_DAS_FERRAMENTAS.RESPONSAVEL_INVALIDO,
        );
      }

      expect((await abertoDe(id)).dono).toBe(antes);
    });

    it('sem a ação `responsavel.atribuir` liberada ao BOT: 403', async () => {
      const id = await pessoa('Atribuir Sem Acao');

      await salvarAcoesDoAssistente(tenantId, { [ACOES_CRM.RESPONSAVEL_ATRIBUIR]: false });

      await rejeita(
        api.atribuirResponsavel(ator, id, { responsavelId: operadorId }),
        HTTP_STATUS.FORBIDDEN,
      );

      await liberar(ACOES);
    });
  });

  describe('abrir_card_servico (S2-A06)', () => {
    it('abre o card no funil de serviço, na etapa inicial, para a mesma pessoa; repetir não duplica', async () => {
      const id = await pessoa('Card');
      const antes = await negociosDe(id);

      const aberto = await api.abrirCardDeServico(ator, id, { funil: 'suporte' });

      expect(aberto).toMatchObject({ criada: true, funil: { id: suporteId, nome: 'Suporte' } });

      const [primeiraEtapa] = await prisma.$queryRaw`
        SELECT key FROM modulo_crm.crm_option
        WHERE tenant_id = ${tenantId}::uuid AND kind = 'status' AND pipeline_id = ${suporteId}::uuid
          AND category = 'aberto' AND is_active ORDER BY position LIMIT 1`;

      expect(aberto.oportunidade.statusKey).toBe(primeiraEtapa.key);

      const repetida = await api.abrirCardDeServico(ator, id, { funil: suporteId });

      expect(repetida).toMatchObject({
        criada: false,
        oportunidade: { id: aberto.oportunidade.id },
      });

      const depois = await negociosDe(id);

      expect(depois).toHaveLength(antes.length + 1);
      expect(depois.filter((d) => d.pipeline === suporteId)).toHaveLength(1);

      const [{ pessoas }] = await prisma.$queryRaw`
        SELECT count(*)::int AS pessoas FROM modulo_crm.leads WHERE id = ${id}::uuid`;

      expect(pessoas).toBe(1);
    });

    it('chamadas simultâneas não criam dois cards abertos no mesmo funil', async () => {
      const id = await pessoa('Card Corrida');

      await Promise.all(
        Array.from({ length: EM_PARALELO }, () =>
          api.abrirCardDeServico(ator, id, { funil: 'Garantia' }),
        ),
      );

      expect((await negociosDe(id)).filter((d) => d.pipeline === outroFunilId)).toHaveLength(1);
    });

    it('funil de vendas, inativo, oculto ao BOT ou de outro tenant: 404 e nada criado', async () => {
      const id = await pessoa('Card Recusado');
      const antes = (await negociosDe(id)).length;
      const doOutroTenant = (
        await criarPipeline(outroTenantId, { nome: 'Suporte B', tipo: TIPOS_PIPELINE.ATENDIMENTO })
      ).id;

      await rejeita(
        api.abrirCardDeServico(ator, id, { funil: vendasId }),
        HTTP_STATUS.NOT_FOUND,
        MOTIVOS_DAS_FERRAMENTAS.FUNIL_INDISPONIVEL,
      );

      await rejeita(
        api.abrirCardDeServico(ator, id, { funil: doOutroTenant }),
        HTTP_STATUS.NOT_FOUND,
        MOTIVOS_DAS_FERRAMENTAS.FUNIL_INDISPONIVEL,
      );

      for (const [coluna, valor] of [
        ['is_active', false],
        ['operator_visible', false],
      ]) {
        await prisma.$executeRawUnsafe(
          `UPDATE modulo_crm.crm_pipeline SET ${coluna} = $1 WHERE id = $2::uuid`,
          valor,
          outroFunilId,
        );

        await rejeita(
          api.abrirCardDeServico(ator, id, { funil: 'Garantia' }),
          HTTP_STATUS.NOT_FOUND,
          MOTIVOS_DAS_FERRAMENTAS.FUNIL_INDISPONIVEL,
        );

        await prisma.$executeRawUnsafe(
          `UPDATE modulo_crm.crm_pipeline SET ${coluna} = TRUE WHERE id = $1::uuid`,
          outroFunilId,
        );
      }

      expect((await negociosDe(id)).length).toBe(antes);
    });

    it('pessoa de outro tenant: 404; sem `oportunidade.criar`: 403', async () => {
      const id = await pessoa('Card Isolado');

      await rejeita(
        api.abrirCardDeServico(atorDeOutroTenant, id, { funil: 'Suporte' }),
        HTTP_STATUS.NOT_FOUND,
      );

      await salvarAcoesDoAssistente(tenantId, { [ACOES_CRM.OPORTUNIDADE_CRIAR]: false });
      await rejeita(api.abrirCardDeServico(ator, id, { funil: 'Suporte' }), HTTP_STATUS.FORBIDDEN);
      await liberar(ACOES);
    });
  });
});
