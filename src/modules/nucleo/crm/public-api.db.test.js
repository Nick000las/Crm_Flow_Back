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

import { buscarPipelines } from './adapters/crm-pipelines.repository.js';
import { buscarLeadPorId } from './adapters/leads.repository.js';
import {
  ACOES_CRM,
  ACOES_DUPLICIDADE,
  CRM_FEATURES,
  EVENTOS_OPORTUNIDADE,
  EVENTOS_PESSOA,
  MODULO_CRM,
  TIPOS_EVENTO_LEAD,
} from './constants.js';
import { salvarAcoesDoAssistente } from './services/acoes.service.js';
import { listarAtividades, listarTiposDeAtividade } from './services/atividades.service.js';
import {
  atualizarConfiguracaoCampo,
  listarConfiguracaoCampos,
} from './services/configuracoes-campos.service.js';
import { salvarRegras } from './services/duplicidade.service.js';
import { criarNovaDefinicao } from './services/field-definitions.service.js';
import { invalidarSchemaCampos } from './services/field-schema.service.js';
import { listarHistorico } from './services/historico.service.js';
import { registrarNovoLead } from './services/leads.service.js';
import { anonimizarLeadDoTitular } from './services/lgpd.service.js';
import { salvarPermissoes } from './services/permissoes.service.js';
import { reconciliarTenant } from './services/reconcile.service.js';
import { criarRegra, listarRegras, removerRegra } from './services/regras.service.js';

/**
 * Testes de aceite do B3 (C3 e C7, docs/bot/contratos.md) contra o Postgres:
 * a API pública do CRM chamada como em produção, por `obterApiPublica('crm')`,
 * com o ator do Assistente.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda
 * com `CRM_DB_TESTS=1`. Exige a 0053.
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const DONO = { papel: ROLES.DONO };
const TAMANHO_PAGINA = 50;
const PAGINA = { pagina: 1, tamanho: TAMANHO_PAGINA };
const DUAS_PESSOAS = 2;
const CHAMADAS_EM_PARALELO = 5;
const ORDEM_DO_CAMPO = 80;
const FLAGS = [CRM_FEATURES.ASSISTENTE, CRM_FEATURES.REGRAS, CRM_FEATURES.ATIVIDADES];
const AUTOR_BOT = (botId) => ({ id: botId, nome: 'Assistente', papel: ROLES.BOT });

rodar('API pública do CRM (B3) no banco (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantId = randomUUID();
  const outroTenantId = randomUUID();
  const donoId = randomUUID();
  let botId = '';
  /** @type {import('#core/types/module.js').Ator} */
  let ator;
  /** @type {import('#core/types/module.js').Ator} */
  let atorDeOutroTenant;
  /** @type {Record<string, (...args: any[]) => Promise<any>>} */
  let api;
  let vendasId = '';
  let pessoaDoWhatsapp = '';

  /** @param {string} id */
  const tenantSmoke = (id, nome) =>
    prisma.tenant.create({
      data: { id, nome, subdomain: `smoke-api-${id.slice(0, TAMANHO_SUFIXO)}` },
    });
  /** @param {string} chave */
  const idDoCampo = async (chave) =>
    /** @type {{ id: string }} */ (
      (await listarConfiguracaoCampos(tenantId)).find((item) => item.chave === chave)
    ).id;
  /**
   * O que o dono libera para o BOT: o e-mail fica oculto. O PUT troca o mapa
   * inteiro, então `extras` vem por cima do básico.
   *
   * @param {Record<string, string>} [extras]  chave do campo → acesso
   */
  const permitirAoBot = async (extras = {}) => {
    const acessos = {
      nome: 'edit',
      telefone: 'view',
      status: 'edit',
      motivoPerda: 'edit',
      tags: 'edit',
      ...extras,
    };
    const porId = {};

    for (const [chave, acesso] of Object.entries(acessos)) {
      porId[await idDoCampo(chave)] = acesso;
    }

    await salvarPermissoes(tenantId, { BOT: porId });
  };
  /** @param {string} chave */
  const removerRegrasDoCampo = async (chave) => {
    for (const regra of await listarRegras(tenantId)) {
      if (regra.alvo?.chave === chave) {
        await removerRegra(tenantId, regra.id);
      }
    }
  };
  /** @param {string[]} acoes */
  const liberar = (acoes) =>
    salvarAcoesDoAssistente(tenantId, Object.fromEntries(acoes.map((acao) => [acao, true])));
  /** @param {string} id */
  const eventosDe = async (id) =>
    (
      await prisma.$queryRaw`
        SELECT tipo FROM modulo_crm.crm_event
        WHERE tenant_id = ${tenantId}::uuid AND entidade_id = ${id}::uuid ORDER BY seq
      `
    ).map((linha) => linha.tipo);
  /** @param {string} id */
  const historicoDe = async (id) => (await listarHistorico(tenantId, id, PAGINA, DONO)).itens;
  /** @param {string} nome @param {Record<string, unknown>} [extras] */
  const pessoaDoDono = async (nome, extras = {}) =>
    (
      await registrarNovoLead(
        tenantId,
        { nome, email: `${randomUUID()}@smoke.test`, ...extras },
        donoId,
        DONO,
      )
    ).id;

  beforeAll(async () => {
    registrarModulos(MODULES);
    api = /** @type {any} */ (obterApiPublica(MODULO_CRM));
    await tenantSmoke(tenantId, 'SMOKE api publica');
    await tenantSmoke(outroTenantId, 'SMOKE api publica (outro)');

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

    // A regra "Perdido exige Motivo" só vale com o campo ligado.
    await atualizarConfiguracaoCampo(tenantId, await idDoCampo('motivoPerda'), {
      visibilidade: { create_form: true, detail: true, table: true, filter: true },
    });

    await permitirAoBot();

    vendasId = /** @type {{ id: string }} */ (
      (await buscarPipelines(tenantId)).find((pipeline) => pipeline.padrao)
    ).id;
  });

  afterAll(async () => {
    for (const id of [tenantId, outroTenantId]) {
      await prisma.$executeRaw`DELETE FROM modulo_crm.crm_deal WHERE tenant_id = ${id}::uuid`;
      await prisma.$executeRaw`DELETE FROM modulo_crm.leads WHERE tenant_id = ${id}::uuid`;
      await prisma.$executeRaw`DELETE FROM modulo_crm.crm_event WHERE tenant_id = ${id}::uuid`;
    }

    await prisma.tenant.deleteMany({ where: { id: { in: [tenantId, outroTenantId] } } });
    await encerrarCache();
  });

  it('a API vem do registro do core, com as funções do contrato', () => {
    expect(Object.keys(api).sort()).toEqual(
      [
        'abrirCardDeServico',
        'adicionarTags',
        'atribuirResponsavel',
        'aplicarTagsPeloBot',
        'atualizarCamposPessoa',
        'buscarPessoasParaVinculo',
        'criarOportunidade',
        'criarOrcamentoRascunho',
        'criarTarefa',
        'etapasAbertasDaPessoa',
        'gerarLinkFormulario',
        'gravarCamposPeloBot',
        'identificarOuCriarPessoa',
        'identificarPessoa',
        'lerContextoPessoa',
        'lerSituacaoDosLinksFormulario',
        'listarCamposColetaveis',
        'listarCamposDaExtracao',
        'listarCamposLegiveis',
        'listarEtapasDosFunis',
        'listarCatalogo',
        'listarItensDoCatalogo',
        'listarTagsDoBot',
        'moverEtapaDaOportunidade',
        'moverOportunidade',
        'obterDestinoOportunidade',
        'obterOrcamento',
        // S2-D04: o orçamento pelo bot.
        'lerOrcamentoVigenteDaPessoa',
        'previaDoOrcamentoDoBot',
        'montarOrcamentoPeloBot',
        'prepararEnvioDoOrcamento',
        'marcarOrcamentoEnviado',
        // S2-D04: o aceite do cliente pela conversa.
        'previaDoAceiteDoOrcamento',
        'registrarAceiteDoOrcamento',
        'podeExecutar',
        'podeReceberMarketing',
        'registrarAtividade',
        'registrarOportunidadeDaAcao',
        'registrarOptOut',
        'registrarResumoDaConversa',
        'removerTags',
        'resolverMovimentoDeEtapa',
        'resumirOportunidadesAbertas',
        'gravarScoreDoLead',
        'lerScoreDoLead',
        'lerScoresDosLeads',
        'listarEventosDaPessoaNoCrm',
        'listarSinaisParaRecalculo',
        'pessoaVisivelParaOPapel',
        'pessoasVisiveisParaOPapel',
        // S3-A02: vínculo da reserva da agenda com o negócio.
        'oportunidadeAbertaUnicaDaPessoa',
        'oportunidadeVisivelParaOPapel',
        // S3-B01: a pessoa do link público de autoagendamento.
        'identificarOuCriarPessoaPeloAgendamento',
        // S3-C01: o responsável do cliente para o roteamento do atendimento.
        'responsavelDaCarteira',
        // S3-D05: o texto público do status para o bot.
        'statusPublicoDaPessoa',
        // S3-D02 e S3-D03: gatilhos por data e reativação.
        'listarCamposDeData',
        'listarPessoasPorData',
        'dataDoCampoDaPessoa',
        'filtrarPessoasSemInteracao',
      ].sort(),
    );
  });

  it('(3) D-C3-1: criar pelo canal não exige `pessoa.criar`; identificar também não', async () => {
    expect(await api.identificarPessoa(ator, { telefone: '11987654321' })).toEqual({
      pessoaId: null,
    });

    const criada = await api.identificarOuCriarPessoa(ator, {
      canal: 'whatsapp',
      telefone: '+14155550123',
      nome: 'Cliente Fictício',
    });

    expect(criada).toEqual({ pessoaId: expect.any(String), criada: true, situacao: 'ativa' });

    const [lead] = await prisma.$queryRaw`
      SELECT telefone, origem_registro FROM modulo_crm.leads WHERE id = ${criada.pessoaId}::uuid`;

    expect(lead).toEqual({ telefone: '+14155550123', origem_registro: 'whatsapp' });

    expect(
      await api.identificarOuCriarPessoa(ator, { canal: 'whatsapp', telefone: '+14155550123' }),
    ).toEqual({
      pessoaId: criada.pessoaId,
      criada: false,
      situacao: 'ativa',
    });
  });

  it('(1) com e sem máscara, DDI e 9º dígito: a mesma pessoa; origem = canal', async () => {
    await liberar([ACOES_CRM.PESSOA_CRIAR]);

    const criada = await api.identificarOuCriarPessoa(ator, {
      canal: 'whatsapp',
      telefone: '+55 (11) 98765-4321',
    });

    expect(criada).toEqual({ pessoaId: expect.any(String), criada: true, situacao: 'ativa' });
    pessoaDoWhatsapp = criada.pessoaId;

    for (const telefone of ['11987654321', '1187654321']) {
      expect(await api.identificarOuCriarPessoa(ator, { canal: 'whatsapp', telefone })).toEqual({
        pessoaId: pessoaDoWhatsapp,
        criada: false,
        situacao: 'ativa',
      });
    }

    expect(await api.identificarPessoa(ator, { telefone: '(11) 8765-4321' })).toEqual({
      pessoaId: pessoaDoWhatsapp,
      situacao: 'ativa',
    });

    const lead = await buscarLeadPorId(tenantId, pessoaDoWhatsapp);

    expect(lead).toMatchObject({
      telefone: '11987654321',
      // Sem nome: o telefone formatado.
      nome: '(11) 98765-4321',
      origem_registro: 'whatsapp',
      // Sem distribuição: sem responsável, nunca o BOT.
      usuario_responsavel_id: null,
    });
  });

  it('(S1-B02) 9º dígito: com e sem o 9 é a mesma pessoa; a criação grava o celular com o 9', async () => {
    await liberar([ACOES_CRM.PESSOA_CRIAR]);

    // Sem o 9 (10 dígitos): cria, e o número gravado já tem o 9.
    const criada = await api.identificarOuCriarPessoa(ator, {
      canal: 'whatsapp',
      telefone: '+55 47 9100-0000',
    });

    expect(criada).toEqual({ pessoaId: expect.any(String), criada: true, situacao: 'ativa' });

    const [lead] = await prisma.$queryRaw`
      SELECT telefone, dedup_telefone FROM modulo_crm.leads WHERE id = ${criada.pessoaId}::uuid`;

    expect(lead).toEqual({ telefone: '47991000000', dedup_telefone: '4791000000' });

    // Com o 9, e com o número antigo sem o 9: a mesma pessoa, sem criar outra.
    for (const telefone of ['+55 47 99100-0000', '4791000000']) {
      expect(await api.identificarOuCriarPessoa(ator, { canal: 'whatsapp', telefone })).toEqual({
        pessoaId: criada.pessoaId,
        criada: false,
        situacao: 'ativa',
      });
    }
  });

  it('instagram: grava a origem; sem telefone, 400', async () => {
    const { pessoaId } = await api.identificarOuCriarPessoa(ator, {
      canal: 'instagram',
      telefone: '21 99999-0000',
      nome: 'Bia do Instagram',
    });

    expect((await buscarLeadPorId(tenantId, pessoaId)).origem_registro).toBe('instagram');

    await expect(
      api.identificarOuCriarPessoa(ator, { canal: 'instagram', handle: '@bia' }),
    ).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      code: ERROR_CODES.VALIDATION_ERROR,
      fields: { telefone: [expect.any(String)] },
    });
  });

  it('(2) duplicidade: `bloquear` devolve a existente; `avisar` não cria e devolve os candidatos', async () => {
    // Duas pessoas com o mesmo telefone, gravadas antes da flag de duplicidade.
    const primeira = await pessoaDoDono('Carlos 1', { telefone: '31988887777' });
    const segunda = await pessoaDoDono('Carlos 2', { telefone: '(31) 8888-7777' });
    const entrada = { canal: 'whatsapp', telefone: '31 98888-7777' };
    const candidatos = [primeira, segunda];

    // Sem a flag de duplicidade: a mais antiga, só informando os candidatos.
    expect(await api.identificarOuCriarPessoa(ator, entrada)).toEqual({
      pessoaId: primeira,
      criada: false,
      situacao: 'ativa',
      duplicidade: { acao: 'informar', candidatos },
    });

    expect(await api.identificarPessoa(ator, { telefone: entrada.telefone })).toEqual({
      pessoaId: primeira,
      situacao: 'ativa',
      duplicidade: { acao: 'informar', candidatos },
    });

    await TenantManagement.atualizarFeaturesTenant(tenantId, [...FLAGS, CRM_FEATURES.DUPLICIDADE]);

    await salvarRegras(tenantId, [
      { campo: 'telefone', acao: ACOES_DUPLICIDADE.BLOQUEAR, ativo: true },
    ]);

    expect(await api.identificarOuCriarPessoa(ator, entrada)).toEqual({
      pessoaId: primeira,
      criada: false,
      situacao: 'ativa',
      duplicidade: { acao: 'bloquear', candidatos: [primeira, segunda] },
    });

    await salvarRegras(tenantId, [
      { campo: 'telefone', acao: ACOES_DUPLICIDADE.AVISAR, ativo: true },
    ]);

    expect(await api.identificarOuCriarPessoa(ator, entrada)).toEqual({
      pessoaId: null,
      criada: false,
      duplicidade: { acao: 'avisar', candidatos: [primeira, segunda] },
    });

    const [{ total }] = await prisma.$queryRaw`
      SELECT COUNT(*)::int AS total FROM modulo_crm.leads
      WHERE tenant_id = ${tenantId}::uuid AND dedup_telefone = '3188887777'
    `;

    expect(total).toBe(DUAS_PESSOAS);
    await TenantManagement.atualizarFeaturesTenant(tenantId, FLAGS);
  });

  it('(3) sem a ação: 403 com `details.acao`; campo sem permissão: 403 listando os campos', async () => {
    await expect(api.lerContextoPessoa(ator, pessoaDoWhatsapp)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.FORBIDDEN,
      details: { acao: ACOES_CRM.PESSOA_LER },
    });

    await expect(
      api.atualizarCamposPessoa(ator, pessoaDoWhatsapp, { nome: 'Ana' }),
    ).rejects.toMatchObject({ details: { acao: ACOES_CRM.PESSOA_EDITAR } });

    await liberar([ACOES_CRM.PESSOA_EDITAR]);

    await expect(
      api.atualizarCamposPessoa(ator, pessoaDoWhatsapp, {
        email: 'ana@smoke.test',
        telefone: '11912345678',
      }),
    ).rejects.toMatchObject({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.FORBIDDEN,
      fields: { email: [expect.any(String)], telefone: [expect.any(String)] },
    });

    // Responsável exige a ação própria; tags e status têm função própria.
    await expect(
      api.atualizarCamposPessoa(ator, pessoaDoWhatsapp, { usuarioResponsavelId: donoId }),
    ).rejects.toMatchObject({ details: { acao: ACOES_CRM.RESPONSAVEL_ATRIBUIR } });

    await expect(
      api.atualizarCamposPessoa(ator, pessoaDoWhatsapp, { tags: ['vip'], status: 'ganho' }),
    ).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      fields: { tags: [expect.any(String)], status: [expect.any(String)] },
    });
  });

  it('(5) editar: histórico com autoria do Assistente e evento no outbox; versão velha é 409', async () => {
    const lido = await buscarLeadPorId(tenantId, pessoaDoWhatsapp);
    const editado = await api.atualizarCamposPessoa(
      ator,
      pessoaDoWhatsapp,
      { nome: 'Ana do WhatsApp' },
      { expectedUpdatedAt: new Date(lido.updated_at).toISOString() },
    );

    expect(editado.nome).toBe('Ana do WhatsApp');
    // O e-mail é oculto para o BOT: não volta na resposta.
    expect(editado).not.toHaveProperty('email');

    const historico = await historicoDe(pessoaDoWhatsapp);

    for (const tipo of ['criado', 'atualizado']) {
      expect(historico.find((evento) => evento.tipo === tipo)?.autor).toEqual(AUTOR_BOT(botId));
    }

    expect(await eventosDe(pessoaDoWhatsapp)).toContain(EVENTOS_PESSOA.ATUALIZADA);

    await expect(
      api.atualizarCamposPessoa(
        ator,
        pessoaDoWhatsapp,
        { nome: 'Outro nome' },
        { expectedUpdatedAt: new Date(lido.updated_at).toISOString() },
      ),
    ).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
      details: { atual: expect.objectContaining({ nome: 'Ana do WhatsApp' }) },
    });
  });

  it('lerContextoPessoa: só os campos que o BOT lê, ciclo de vida e oportunidade aberta por pipeline', async () => {
    await liberar([ACOES_CRM.PESSOA_LER]);

    const contexto = await api.lerContextoPessoa(ator, pessoaDoWhatsapp);

    expect(contexto.campos).toMatchObject({ nome: 'Ana do WhatsApp', telefone: '11987654321' });
    expect(contexto.campos).not.toHaveProperty('email');
    expect(contexto.situacao).toBe('ativa');
    // O ciclo (FC4) sai com as datas do ciclo: o BOT não lê a Data de conversão.
    expect(contexto.cicloDeVida).toBeNull();

    expect(contexto.oportunidades).toEqual([
      expect.objectContaining({
        pipelineId: vendasId,
        categoria: 'aberto',
        aberta: true,
        statusKey: expect.any(String),
      }),
    ]);

    // O valor é oculto para o BOT.
    expect(contexto.oportunidades[0]).not.toHaveProperty('valor');

    const filtrado = await api.lerContextoPessoa(ator, pessoaDoWhatsapp, {
      campos: ['nome', 'email'],
    });

    expect(filtrado.campos).toEqual({ nome: 'Ana do WhatsApp' });

    await atualizarConfiguracaoCampo(tenantId, await idDoCampo('dataConversao'), {
      visibilidade: { create_form: false, detail: true, table: true, filter: true },
    });

    await permitirAoBot({ dataConversao: 'view' });
    expect((await api.lerContextoPessoa(ator, pessoaDoWhatsapp)).cicloDeVida).toBe('oportunidade');
    await permitirAoBot();
  });

  it('(S1-E08) resumirOportunidadesAbertas: lote numa chamada, a mais recente aberta; BOT recusado; outro tenant, null', async () => {
    const equipe = { tenantId, usuarioId: donoId, papel: ROLES.DONO, origem: 'usuario' };
    const [comVenda, semVenda] = [await pessoaDoDono('Lote Um'), await pessoaDoDono('Lote Dois')];

    await prisma.$executeRaw`
      DELETE FROM modulo_crm.crm_deal WHERE tenant_id = ${tenantId}::uuid AND lead_id = ${semVenda}::uuid
    `;

    const resumos = await api.resumirOportunidadesAbertas(equipe, [comVenda, semVenda]);

    expect(resumos[semVenda]).toBeNull();

    expect(resumos[comVenda]).toMatchObject({
      pipelineNome: expect.any(String),
      etapaId: expect.any(String),
      etapaNome: expect.any(String),
      moeda: 'BRL',
    });

    const [deal] = await prisma.$queryRaw`
      SELECT id::text, status FROM modulo_crm.crm_deal
      WHERE tenant_id = ${tenantId}::uuid AND lead_id = ${comVenda}::uuid
    `;

    expect(resumos[comVenda].oportunidadeId).toBe(deal.id);
    expect(resumos[comVenda].etapaId).toBe(deal.status);

    await expect(api.resumirOportunidadesAbertas(ator, [comVenda])).rejects.toMatchObject({
      statusCode: HTTP_STATUS.FORBIDDEN,
    });

    const deOutroTenant = { ...equipe, tenantId: outroTenantId };

    expect(await api.resumirOportunidadesAbertas(deOutroTenant, [comVenda])).toEqual({
      [comVenda]: null,
    });
  });

  it('tags: só as existentes; desconhecida é 400 com a lista', async () => {
    await pessoaDoDono('Dona da tag', { tags: ['VIP'] });

    await expect(api.adicionarTags(ator, pessoaDoWhatsapp, ['VIP'])).rejects.toMatchObject({
      details: { acao: ACOES_CRM.TAG_ALTERAR },
    });

    await liberar([ACOES_CRM.TAG_ALTERAR]);

    await expect(
      api.adicionarTags(ator, pessoaDoWhatsapp, ['vip', 'nao-existe', 'Outra']),
    ).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      code: ERROR_CODES.VALIDATION_ERROR,
      details: { desconhecidas: ['nao-existe', 'Outra'] },
    });

    expect(await api.adicionarTags(ator, pessoaDoWhatsapp, ['vip'])).toEqual({ tags: ['vip'] });
    expect(await api.removerTags(ator, pessoaDoWhatsapp, ['VIP'])).toEqual({ tags: [] });
  });

  it('S1-B09: o bot aplica tag existente (lida na pessoa), ignora a inexistente e não duplica', async () => {
    await pessoaDoDono('Semente do parceiro', { tags: ['Parceiro'] });
    await liberar([ACOES_CRM.TAG_ALTERAR]);

    const primeira = await api.aplicarTagsPeloBot(ator, pessoaDoWhatsapp, {
      tags: ['parceiro', 'Inventada'],
    });

    expect(primeira.ignoradas).toEqual(['Inventada']);
    expect(primeira.aplicadas).toHaveLength(1);

    const [chave] = primeira.aplicadas;

    // A lista que vai ao modelo (S1-B09) traz a tag ativa com a mesma chave.
    expect((await api.listarTagsDoBot(ator)).tags).toContainEqual({
      chave,
      rotulo: 'Parceiro',
    });

    const depois = await buscarLeadPorId(tenantId, pessoaDoWhatsapp);

    expect(depois.tags).toEqual([chave]);
    // A tag aplicada aparece na pessoa pela leitura do bot (`tags` é campo que ele lê).
    expect((await api.lerContextoPessoa(ator, pessoaDoWhatsapp)).campos.tags).toEqual([chave]);

    // Repetir: nada muda e a pessoa não ganha a tag duas vezes nem é regravada.
    const segunda = await api.aplicarTagsPeloBot(ator, pessoaDoWhatsapp, { tags: ['Parceiro'] });

    expect(segunda).toEqual({ aplicadas: [chave], ignoradas: [] });

    const repetida = await buscarLeadPorId(tenantId, pessoaDoWhatsapp);

    expect(repetida.tags).toEqual([chave]);
    expect(repetida.updated_at).toEqual(depois.updated_at);
  });

  it('(4) oportunidade: Perdido sem motivo é CAMPOS_OBRIGATORIOS; ganhar sem a ação é 403', async () => {
    await liberar([
      ACOES_CRM.OPORTUNIDADE_CRIAR,
      ACOES_CRM.OPORTUNIDADE_MOVER,
      ACOES_CRM.OPORTUNIDADE_PERDER,
    ]);

    const deal = await api.criarOportunidade(ator, pessoaDoWhatsapp, {
      pipelineId: vendasId,
      titulo: 'Segunda venda',
    });

    expect(deal).toMatchObject({ pipelineId: vendasId, aberta: true, titulo: 'Segunda venda' });
    expect(deal).not.toHaveProperty('valor');

    await expect(
      api.moverOportunidade(ator, deal.id, { statusKey: 'ganho' }),
    ).rejects.toMatchObject({
      statusCode: HTTP_STATUS.FORBIDDEN,
      details: { acao: ACOES_CRM.OPORTUNIDADE_GANHAR },
    });

    await expect(
      api.moverOportunidade(ator, deal.id, { statusKey: 'perdido' }),
    ).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      code: ERROR_CODES.CAMPOS_OBRIGATORIOS,
      fields: { motivoPerda: [expect.any(String)] },
    });

    expect(
      await api.moverOportunidade(ator, deal.id, {
        statusKey: 'perdido',
        campos: { motivoPerda: 'preco' },
      }),
    ).toEqual({ ok: true, conflito: false, avisos: expect.any(Array) });

    expect(await eventosDe(deal.id)).toEqual([
      EVENTOS_OPORTUNIDADE.CRIADA,
      EVENTOS_OPORTUNIDADE.PERDIDA,
    ]);

    const historico = await historicoDe(pessoaDoWhatsapp);

    expect(
      historico.find((evento) => evento.tipo === TIPOS_EVENTO_LEAD.OPORTUNIDADE_CRIADA)?.autor,
    ).toEqual(AUTOR_BOT(botId));
  });

  it('atividade: exige a ação e grava o Assistente como autor', async () => {
    const entrada = { tipoKey: 'ligacao', titulo: 'Conversa no WhatsApp', concluida: true };

    await expect(api.registrarAtividade(ator, pessoaDoWhatsapp, entrada)).rejects.toMatchObject({
      details: { acao: ACOES_CRM.ATIVIDADE_CRIAR },
    });

    await liberar([ACOES_CRM.ATIVIDADE_CRIAR]);

    const [tipo] = await listarTiposDeAtividade(tenantId);
    const atividade = await api.registrarAtividade(ator, pessoaDoWhatsapp, {
      ...entrada,
      tipoKey: tipo.key,
    });

    expect(atividade.autor).toEqual(AUTOR_BOT(botId));

    expect((await listarAtividades(tenantId, pessoaDoWhatsapp)).map((item) => item.id)).toContain(
      atividade.id,
    );
  });

  it('C7: opt-out sem ação, mantém a primeira data e dá `motivo: opt_out`', async () => {
    expect(await api.podeReceberMarketing(tenantId, pessoaDoWhatsapp)).toEqual({
      permitido: true,
    });

    expect(await api.registrarOptOut(ator, pessoaDoWhatsapp, { origem: 'whatsapp' })).toEqual({
      ok: true,
    });

    const primeira = (await buscarLeadPorId(tenantId, pessoaDoWhatsapp)).marketing_opt_out_at;

    expect(primeira).toBeInstanceOf(Date);

    expect(await api.podeReceberMarketing(tenantId, pessoaDoWhatsapp)).toEqual({
      permitido: false,
      motivo: 'opt_out',
    });

    await api.registrarOptOut(ator, pessoaDoWhatsapp, { origem: 'instagram' });

    expect((await buscarLeadPorId(tenantId, pessoaDoWhatsapp)).marketing_opt_out_at).toEqual(
      primeira,
    );

    // Direto na tabela: a timeline esconde o evento de quem não vê o campo
    // Opt-out (Camada 2, desligado por padrão). Ligar de novo não gera outro.
    const eventos = await prisma.$queryRaw`
      SELECT autor_id::text, diff, detalhes FROM modulo_crm.crm_lead_event
      WHERE tenant_id = ${tenantId}::uuid AND lead_id = ${pessoaDoWhatsapp}::uuid
        AND detalhes ? 'origemOptOut'
    `;

    expect(eventos).toEqual([
      {
        autor_id: botId,
        detalhes: { origemOptOut: 'whatsapp' },
        diff: [expect.objectContaining({ campo: 'optOutMarketingEm', antes: null })],
      },
    ]);
  });

  it('arquivada: escrita é 409, opt-out passa e o marketing dá `arquivada`', async () => {
    const pessoa = await pessoaDoDono('Arquivada', { telefone: '41977776666' });

    await prisma.$executeRaw`
      UPDATE modulo_crm.leads SET archived_at = now() WHERE id = ${pessoa}::uuid
    `;

    expect(await api.podeReceberMarketing(tenantId, pessoa)).toEqual({
      permitido: false,
      motivo: 'arquivada',
    });

    await expect(api.atualizarCamposPessoa(ator, pessoa, { nome: 'X' })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
    });

    expect((await api.lerContextoPessoa(ator, pessoa)).situacao).toBe('arquivada');
    expect(await api.registrarOptOut(ator, pessoa, { origem: 'whatsapp' })).toEqual({ ok: true });
  });

  it('(6) anonimizada trava a escrita; o marketing dá `anonimizada`', async () => {
    const pessoa = await pessoaDoDono('Vai anonimizar', { telefone: '51966665555', tags: ['vip'] });

    await anonimizarLeadDoTitular(tenantId, pessoa, donoId);

    const conflito = { statusCode: HTTP_STATUS.CONFLICT, code: ERROR_CODES.RESOURCE_CONFLICT };

    await expect(api.atualizarCamposPessoa(ator, pessoa, { nome: 'X' })).rejects.toMatchObject(
      conflito,
    );

    await expect(api.adicionarTags(ator, pessoa, ['vip'])).rejects.toMatchObject(conflito);

    await expect(
      api.criarOportunidade(ator, pessoa, { pipelineId: vendasId }),
    ).rejects.toMatchObject(conflito);

    // Opt-out de anonimizada: `ok` em silêncio, sem gravar nada.
    expect(await api.registrarOptOut(ator, pessoa, { origem: 'whatsapp' })).toEqual({ ok: true });
    expect((await buscarLeadPorId(tenantId, pessoa)).marketing_opt_out_at).toBeNull();

    expect(await api.podeReceberMarketing(tenantId, pessoa)).toEqual({
      permitido: false,
      motivo: 'anonimizada',
    });

    expect((await api.lerContextoPessoa(ator, pessoa)).situacao).toBe('anonimizada');

    // O telefone foi apagado: ninguém mais é identificado por ele.
    expect(await api.identificarPessoa(ator, { telefone: '51966665555' })).toEqual({
      pessoaId: null,
    });
  });

  it('identificar ignora anonimizada mesmo se o telefone tivesse sobrado', async () => {
    // Defesa além da anonimização (que apaga o telefone): a marca basta para
    // a pessoa nunca mais ser ligada a uma conversa.
    const pessoa = await pessoaDoDono('Marcada anonimizada', { telefone: '71944443333' });

    await prisma.$executeRaw`
      UPDATE modulo_crm.leads SET anonimizado_em = now() WHERE id = ${pessoa}::uuid
    `;

    expect(await api.identificarPessoa(ator, { telefone: '71944443333' })).toEqual({
      pessoaId: null,
    });
  });

  it('corrida: 5 chamadas em paralelo com o mesmo telefone criam uma pessoa só', async () => {
    const respostas = await Promise.all(
      Array.from({ length: CHAMADAS_EM_PARALELO }, () =>
        api.identificarOuCriarPessoa(ator, { canal: 'whatsapp', telefone: '61 95555-4444' }),
      ),
    );
    const ids = new Set(respostas.map((resposta) => resposta.pessoaId));

    expect(ids.size).toBe(1);
    expect(respostas.filter((resposta) => resposta.criada)).toHaveLength(1);
    expect(respostas.every((resposta) => resposta.duplicidade === undefined)).toBe(true);

    const [{ total }] = await prisma.$queryRaw`
      SELECT COUNT(*)::int AS total FROM modulo_crm.leads
      WHERE tenant_id = ${tenantId}::uuid AND dedup_telefone = '6155554444'
    `;

    expect(total).toBe(1);
  });

  it('criação pelo canal pula obrigatório e regra do M8; o opt-out também; a edição não', async () => {
    const { id: campoId } = await criarNovaDefinicao(tenantId, {
      label: 'Unidade',
      tipo: 'texto',
      obrigatorio: true,
      ordem: ORDEM_DO_CAMPO,
    });

    await criarRegra(tenantId, {
      kind: 'required_from_status',
      campoId,
      condicao: { categorias: ['aberto'] },
    });

    await permitirAoBot({ unidade: 'edit' });

    // Sanidade: quem cria pela tela precisa do campo.
    await expect(pessoaDoDono('Sem unidade')).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
    });

    const { pessoaId, criada } = await api.identificarOuCriarPessoa(ator, {
      canal: 'whatsapp',
      telefone: '71944443333',
    });

    expect(criada).toBe(true);

    // A edição segue as regras: a pessoa está aberta sem a Unidade.
    await expect(api.atualizarCamposPessoa(ator, pessoaId, { nome: 'Edu' })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
    });

    // O opt-out, não.
    expect(await api.registrarOptOut(ator, pessoaId, { origem: 'whatsapp' })).toEqual({
      ok: true,
    });

    expect((await buscarLeadPorId(tenantId, pessoaId)).marketing_opt_out_at).toBeInstanceOf(Date);

    await removerRegrasDoCampo('unidade');

    await prisma.$executeRaw`
      UPDATE modulo_crm.crm_field SET is_required = false WHERE id = ${campoId}::uuid
    `;

    await invalidarSchemaCampos(tenantId);
  });

  it('ator de outro tenant nunca acessa a pessoa', async () => {
    expect(await api.identificarPessoa(atorDeOutroTenant, { telefone: '11987654321' })).toEqual({
      pessoaId: null,
    });

    const naoEncontrada = { statusCode: HTTP_STATUS.NOT_FOUND };

    await expect(
      api.registrarOptOut(atorDeOutroTenant, pessoaDoWhatsapp, { origem: 'whatsapp' }),
    ).rejects.toMatchObject(naoEncontrada);

    await expect(api.podeReceberMarketing(outroTenantId, pessoaDoWhatsapp)).rejects.toMatchObject(
      naoEncontrada,
    );
  });

  it('tenant sem o CRM ativo: 403 MODULE_NOT_ENABLED', async () => {
    await prisma.tenantModule.updateMany({
      where: { tenantId: outroTenantId, moduleKey: MODULO_CRM },
      data: { disabledAt: new Date() },
    });

    await encerrarCache();

    await expect(
      api.identificarPessoa(atorDeOutroTenant, { telefone: '11987654321' }),
    ).rejects.toMatchObject({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.MODULE_NOT_ENABLED,
    });
  });
});
