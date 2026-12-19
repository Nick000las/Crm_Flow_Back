/* eslint-disable no-magic-numbers -- quantidades, tempos e códigos HTTP de fixture */
import { randomBytes, randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { invalidarFeatures } from '#core/tenant/feature-flags.js';
import { invalidarAcessoModulo } from '#core/tenant/module-access.js';
import { MODULO_ATENDIMENTO } from '#modules/nucleo/atendimento/constants.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import { CRM_FEATURES, MODULO_CRM } from '../constants.js';
import { processarLembretes } from '../services/lembretes.service.js';
import { reconciliarTenant } from '../services/reconcile.service.js';

/**
 * M6.3 da sprint de negócio contra o Postgres, de ponta a ponta: o job do CRM chama o
 * atendimento, que abre o contato e a conversa e grava a mensagem do template (a fila de envio,
 * Redis, é simulada). Regras por WhatsApp, opt-out de marketing, telefone ausente, falha
 * informada depois e a regra da vez entre os dois canais.
 *
 * GRAVA no banco de `DATABASE_URL`: tenants SMOKE, apagados no fim. Só roda com
 * `CRM_DB_TESTS=1`. Exige as migrations até a 0118.
 */

vi.mock('#modules/nucleo/atendimento/adapters/filas.repository.js', async (original) => ({
  ...(await original()),
  enfileirarEnvio: vi.fn(),
}));

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const MINUTO_MS = 60_000;
const LIMITE_ALEATORIO = 1_000_000_000;
const CHAVE_LINKS_TESTE = randomBytes(32).toString('base64');
const URL_REGRAS = '/crm/configuracoes/lembretes/regras';
const AGORA = new Date('2026-12-20T17:30:00.000Z');

rodar('M6.3: lembretes por WhatsApp no banco', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantsCriados = [];
  const chaveAnterior = process.env.EMAIL_TOKEN_KEY;
  const frontendAnterior = process.env.FRONTEND_URL;
  let app;
  let tenantId;
  let outroTenantId;
  let dono;
  let operador;
  let canalId;
  let templateId;

  async function criarTenant(rotulo) {
    const id = randomUUID();

    tenantsCriados.push(id);

    await prisma.tenant.create({
      data: {
        id,
        nome: `SMOKE m63 ${rotulo}`,
        subdomain: `smoke-m63-${id.slice(0, TAMANHO_SUFIXO)}`,
        fusoHorario: 'America/Sao_Paulo',
      },
    });

    for (const moduleKey of [MODULO_CRM, MODULO_ATENDIMENTO]) {
      await prisma.tenantModule.create({ data: { tenantId: id, moduleKey } });
    }

    await prisma.tenantModuleFeature.createMany({
      data: [CRM_FEATURES.ATIVIDADES, CRM_FEATURES.ARQUIVO, CRM_FEATURES.LGPD].map(
        (featureKey) => ({ tenantId: id, moduleKey: MODULO_CRM, featureKey }),
      ),
    });

    await invalidarFeatures(id);
    await invalidarAcessoModulo(id);
    await reconciliarTenant(id);

    return id;
  }

  async function criarUsuario(tenant, role) {
    const usuario = await prisma.usuario.create({
      data: {
        tenantId: tenant,
        nome: `Usuário ${role}`,
        email: `${role.toLowerCase()}-${randomUUID()}@smoke.invalid`,
        role,
        senhaHash: 'x',
        ativo: true,
      },
    });

    return { tenantId: tenant, userId: usuario.id, role };
  }

  const chamar = (ctx, method, url, payload) =>
    app.inject({
      method,
      url,
      headers: { authorization: `Bearer ${signAccessToken(app, ctx)}` },
      payload,
    });

  async function criarPessoa(nome, campos = {}) {
    const res = await chamar(dono, 'POST', '/crm/leads', {
      nome,
      email: `${randomUUID()}@smoke.invalid`,
      telefone: `+55119${randomInt(10_000_000, 99_999_999)}`,
      ...campos,
    });

    expect(res.statusCode, res.body).toBe(HTTP_STATUS.CREATED);

    return res.json().data.id;
  }

  async function criarTarefa(leadId, dados) {
    const res = await chamar(dono, 'POST', `/crm/leads/${leadId}/atividades`, {
      tipo: 'reuniao',
      titulo: 'Consulta agendada',
      ...dados,
    });

    expect(res.statusCode, res.body).toBe(HTTP_STATUS.CREATED);

    return res.json().data;
  }

  const criarRegra = (extras) =>
    chamar(dono, 'POST', URL_REGRAS, {
      tipoAtividade: 'reuniao',
      canal: 'whatsapp',
      antecedenciaMinutos: 60,
      templateId,
      variaveis: { 1: 'nome', 2: 'data' },
      ...extras,
    });

  const limparRegras = async () => {
    // As tarefas saem junto: uma tarefa aberta de um cenário voltaria a lembrar com a regra do próximo.
    await prisma.$executeRaw`DELETE FROM modulo_crm.crm_activity WHERE tenant_id = ${tenantId}::uuid`;
    await prisma.$executeRaw`DELETE FROM modulo_crm.crm_lembrete_regra WHERE tenant_id = ${tenantId}::uuid`;
  };

  const rodarJob = () =>
    processarLembretes({ config: {}, enviar: vi.fn(), agora: AGORA, tenantIds: [tenantId] });

  const emMeiaHora = () => new Date(AGORA.getTime() + 30 * MINUTO_MS).toISOString();

  const historico = async (leadId, tarefaId) =>
    (await chamar(dono, 'GET', `/crm/leads/${leadId}/atividades/${tarefaId}/lembretes`)).json().data;

  const sinos = (usuarioId) =>
    getTenantClient(
      tenantId,
      (tx) => tx.$queryRaw`
        SELECT id FROM notificacoes
        WHERE tenant_id = ${tenantId}::uuid AND usuario_id = ${usuarioId}::uuid
          AND tipo = 'crm.lembrete_falhou'
      `,
    );

  const mensagensDoTenant = () =>
    getTenantClient(
      tenantId,
      (tx) => tx.$queryRaw`
        SELECT id::text, conteudo, tipo_envio, conversa_id::text AS "conversaId"
        FROM modulo_atendimento.mensagens WHERE tenant_id = ${tenantId}::uuid
      `,
    );

  beforeAll(async () => {
    process.env.EMAIL_TOKEN_KEY = CHAVE_LINKS_TESTE;
    process.env.FRONTEND_URL = 'https://app.matiz.test';

    app = await buildApp({ config: loadEnv(), logger: false });
    await app.ready();

    tenantId = await criarTenant('principal');
    outroTenantId = await criarTenant('outro');
    dono = await criarUsuario(tenantId, ROLES.DONO);
    operador = await criarUsuario(tenantId, ROLES.OPERADOR);

    canalId = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
        VALUES (${tenantId}::uuid, 'whatsapp', 'Canal m63', ${`99${randomInt(LIMITE_ALEATORIO)}`}, 'ativo')
        RETURNING id::text
      `
    )[0].id;

    templateId = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.templates_canal
          (tenant_id, canal_id, nome, idioma, categoria, corpo, variaveis, estado)
        VALUES
          (${tenantId}::uuid, ${canalId}::uuid, 'lembrete_visita', 'pt_BR', 'utility',
           'Olá {{1}}, sua consulta é em {{2}}.',
           '[{"posicao":1,"exemplo":"Nome","campo":null},{"posicao":2,"exemplo":"Data","campo":null}]'::jsonb,
           'aprovado')
        RETURNING id::text
      `
    )[0].id;
  });

  afterAll(async () => {
    for (const [nome, anterior] of [
      ['EMAIL_TOKEN_KEY', chaveAnterior],
      ['FRONTEND_URL', frontendAnterior],
    ]) {
      if (anterior === undefined) {
        delete process.env[nome];
      } else {
        process.env[nome] = anterior;
      }
    }

    await app?.close();

    for (const id of tenantsCriados) {
      await prisma.$executeRaw`DELETE FROM modulo_crm.leads WHERE tenant_id = ${id}::uuid`;
      await prisma.tenant.deleteMany({ where: { id } });
    }

    await encerrarCache();
  });

  it('cria regra de WhatsApp só com template que serve e mapeamento completo; OPERADOR recebe 403; o teto de 3 conta os dois canais', async () => {
    expect((await chamar(operador, 'POST', URL_REGRAS, {})).statusCode).toBe(HTTP_STATUS.FORBIDDEN);

    const config = await chamar(dono, 'GET', '/crm/configuracoes/lembretes');

    expect(config.json().data.opcoes.templates).toEqual([
      expect.objectContaining({ id: templateId, posicoes: [1, 2], posicoesComCampo: [] }),
    ]);

    // Template de outro tenant / inexistente, variável sem valor, posição que não existe.
    for (const extras of [
      { templateId: randomUUID() },
      { variaveis: { 1: 'nome' } },
      { variaveis: { 1: 'nome', 2: 'data', 7: 'hora' } },
    ]) {
      expect((await criarRegra(extras)).statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    }

    // Sem e-mail para respostas, a regra de WhatsApp ativa passa.
    const primeira = await criarRegra({ antecedenciaMinutos: 15 });

    expect(primeira.statusCode, primeira.body).toBe(HTTP_STATUS.CREATED);
    expect(primeira.json().data).toMatchObject({ canal: 'whatsapp', templateId });

    await chamar(dono, 'PUT', '/crm/configuracoes/lembretes', { emailResposta: 'oi@clinica.test' });

    for (const corpo of [
      { canal: 'email', antecedenciaMinutos: 120, assunto: 'Oi', texto: 'Olá' },
      { canal: 'whatsapp', antecedenciaMinutos: 1440 },
    ]) {
      expect((await criarRegra(corpo)).statusCode).toBe(HTTP_STATUS.CREATED);
    }

    expect((await criarRegra({ antecedenciaMinutos: 2880 })).statusCode).toBe(
      HTTP_STATUS.BAD_REQUEST,
    );

    // Edição: o canal da regra não aceita o conteúdo do outro.
    const editar = await chamar(dono, 'PUT', `${URL_REGRAS}/${primeira.json().data.id}`, {
      assunto: 'Oi',
    });

    expect(editar.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);

    await limparRegras();
  });

  it('envia o template pelo atendimento (conversa aberta e ligada à pessoa), uma vez só, e de novo se a tarefa for remarcada', async () => {
    expect((await criarRegra()).statusCode).toBe(HTTP_STATUS.CREATED);

    const leadId = await criarPessoa('Maria Souza');
    const tarefa = await criarTarefa(leadId, { agendadaPara: emMeiaHora() });

    await Promise.all([rodarJob(), rodarJob()]);

    const [envio] = await historico(leadId, tarefa.id);

    expect(envio).toMatchObject({ canal: 'whatsapp', estado: 'enviado' });
    expect(envio).not.toHaveProperty('erro');

    const mensagens = await mensagensDoTenant();

    expect(mensagens).toHaveLength(1);

    expect(mensagens[0]).toMatchObject({
      tipo_envio: 'automacao',
      conteudo: 'Olá Maria, sua consulta é em 20/12/2026.',
    });

    const [conversa] = await getTenantClient(
      tenantId,
      (tx) => tx.$queryRaw`
        SELECT status, lead_id::text AS "leadId" FROM modulo_atendimento.conversas
        WHERE tenant_id = ${tenantId}::uuid AND id = ${mensagens[0].conversaId}::uuid
      `,
    );

    expect(conversa).toEqual({ status: 'aberta', leadId });

    // Remarcada: lembra de novo, na mesma conversa.
    const novaData = new Date(AGORA.getTime() + 45 * MINUTO_MS).toISOString();

    await chamar(dono, 'PUT', `/crm/leads/${leadId}/atividades/${tarefa.id}`, {
      agendadaPara: novaData,
    });

    await rodarJob();

    const depois = await mensagensDoTenant();

    expect(depois).toHaveLength(2);
    expect(new Set(depois.map(({ conversaId }) => conversaId)).size).toBe(1);
    expect(await historico(leadId, tarefa.id)).toHaveLength(2);

    await limparRegras();
  });

  it('opt-out de marketing: ignorado sem enviar nem tocar o sino; sem telefone: falha com sino do autor', async () => {
    expect((await criarRegra()).statusCode).toBe(HTTP_STATUS.CREATED);

    const antes = (await mensagensDoTenant()).length;
    const semMarketing = await criarPessoa('Bia Opt', { optOutMarketing: true });
    const tarefaOpt = await criarTarefa(semMarketing, { agendadaPara: emMeiaHora() });
    const semFone = await criarPessoa('Caio Sem Fone', { telefone: undefined });
    const tarefaFone = await criarTarefa(semFone, { agendadaPara: emMeiaHora() });
    const sinosAntes = (await sinos(dono.userId)).length;

    await rodarJob();

    expect((await historico(semMarketing, tarefaOpt.id))[0]).toMatchObject({
      estado: 'ignorado',
      motivo: 'opt_out_marketing',
    });

    expect((await historico(semFone, tarefaFone.id))[0]).toMatchObject({
      estado: 'falhou',
      motivo: 'sem_telefone',
    });

    expect((await mensagensDoTenant()).length).toBe(antes);
    expect((await sinos(dono.userId)).length).toBe(sinosAntes + 1);

    await limparRegras();
  });

  it('dois canais na mesma tarefa: só a menor antecedência envia; a outra fica superada', async () => {
    await chamar(dono, 'PUT', '/crm/configuracoes/lembretes', { emailResposta: 'oi@clinica.test' });

    expect(
      (
        await chamar(dono, 'POST', URL_REGRAS, {
          tipoAtividade: 'reuniao',
          canal: 'email',
          antecedenciaMinutos: 1440,
          assunto: 'Lembrete',
          texto: 'Olá {nome}',
        })
      ).statusCode,
    ).toBe(HTTP_STATUS.CREATED);

    expect((await criarRegra()).statusCode).toBe(HTTP_STATUS.CREATED);

    const leadId = await criarPessoa('Davi Dois Canais');
    const tarefa = await criarTarefa(leadId, { agendadaPara: emMeiaHora() });
    const enviar = vi.fn();

    await processarLembretes({ config: {}, enviar, agora: AGORA, tenantIds: [tenantId] });

    expect(enviar).not.toHaveBeenCalled();

    const itens = await historico(leadId, tarefa.id);

    expect(itens.map(({ canal, estado, motivo }) => ({ canal, estado, motivo }))).toEqual(
      expect.arrayContaining([
        { canal: 'whatsapp', estado: 'enviado', motivo: null },
        { canal: 'email', estado: 'ignorado', motivo: 'superada' },
      ]),
    );

    await limparRegras();
  });

  it('a mensagem aceita falha depois: o job vê a falha, marca falhou e avisa uma vez só', async () => {
    expect((await criarRegra()).statusCode).toBe(HTTP_STATUS.CREATED);

    const leadId = await criarPessoa('Eva Falha');
    const tarefa = await criarTarefa(leadId, { agendadaPara: emMeiaHora() });

    await rodarJob();

    const [enviado] = await historico(leadId, tarefa.id);

    expect(enviado.estado).toBe('enviado');

    const [{ mensagemId }] = await prisma.$queryRaw`
      SELECT mensagem_id::text AS "mensagemId" FROM modulo_crm.crm_lembrete_envio WHERE id = ${enviado.id}::uuid
    `;

    expect(mensagemId).toBeTruthy();

    await prisma.$executeRaw`
      UPDATE modulo_atendimento.mensagens SET status_entrega = 'falhou' WHERE id = ${mensagemId}::uuid
    `;

    const sinosAntes = (await sinos(dono.userId)).length;
    const relatorio = await rodarJob();

    expect(relatorio.falhas).toBe(1);

    expect((await historico(leadId, tarefa.id))[0]).toMatchObject({
      estado: 'falhou',
      motivo: 'erro_whatsapp',
    });

    expect((await sinos(dono.userId)).length).toBe(sinosAntes + 1);

    await rodarJob();

    expect((await sinos(dono.userId)).length).toBe(sinosAntes + 1);

    await limparRegras();
  });

  it('um tenant não enxerga os templates do outro', async () => {
    const outroDono = await criarUsuario(outroTenantId, ROLES.DONO);
    const config = await chamar(outroDono, 'GET', '/crm/configuracoes/lembretes');

    expect(config.json().data.opcoes.templates).toEqual([]);
    expect(config.json().data.regras).toEqual([]);
  });
});
