/* eslint-disable no-magic-numbers -- quantidades, tempos e códigos HTTP de fixture */
import { randomBytes, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { invalidarFeatures } from '#core/tenant/feature-flags.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import { buscarLeadPorId } from '../adapters/leads.repository.js';
import { CRM_FEATURES, MODULO_CRM } from '../constants.js';
import { processarLembretes } from '../services/lembretes.service.js';
import { reconciliarTenant } from '../services/reconcile.service.js';

/**
 * M6.2 da sprint de negócio contra o Postgres: regras por tipo de tarefa,
 * e-mail para respostas, opt-out de e-mail por contato (manual e por link
 * assinado), envio idempotente por (regra, tarefa, data), histórico da tarefa
 * e sino na falha.
 *
 * GRAVA no banco de `DATABASE_URL`: tenants SMOKE, apagados no fim. Só roda
 * com `CRM_DB_TESTS=1`. Exige a migration 0115.
 */

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const MINUTO_MS = 60_000;
const CHAVE_LINKS_TESTE = randomBytes(32).toString('base64');

rodar('M6.2: lembretes por e-mail no banco', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantsCriados = [];
  const chaveAnterior = process.env.EMAIL_TOKEN_KEY;
  const frontendAnterior = process.env.FRONTEND_URL;
  let app;
  let tenantId;
  let outroTenantId;
  let dono;
  let operador;
  let outroDono;
  let pipelineOcultoId;

  /** @param {string} rotulo */
  async function criarTenant(rotulo) {
    const id = randomUUID();

    tenantsCriados.push(id);

    await prisma.tenant.create({
      data: {
        id,
        nome: `SMOKE m62 ${rotulo}`,
        subdomain: `smoke-m62-${id.slice(0, TAMANHO_SUFIXO)}`,
        fusoHorario: 'America/Sao_Paulo',
      },
    });

    await prisma.tenantModule.create({ data: { tenantId: id, moduleKey: MODULO_CRM } });

    await prisma.tenantModuleFeature.createMany({
      data: [CRM_FEATURES.ATIVIDADES, CRM_FEATURES.ARQUIVO, CRM_FEATURES.LGPD].map(
        (featureKey) => ({ tenantId: id, moduleKey: MODULO_CRM, featureKey }),
      ),
    });

    await invalidarFeatures(id);
    await reconciliarTenant(id);

    return id;
  }

  /** @param {string} tenant @param {string} role */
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

  const comToken = (ctx) => ({ authorization: `Bearer ${signAccessToken(app, ctx)}` });

  const chamar = (ctx, method, url, payload) =>
    app.inject({ method, url, headers: comToken(ctx), payload });

  async function criarPessoa(ctx, nome, campos = {}) {
    const res = await chamar(ctx, 'POST', '/crm/leads', {
      nome,
      email: `${randomUUID()}@smoke.invalid`,
      ...campos,
    });

    expect(res.statusCode).toBe(HTTP_STATUS.CREATED);

    return res.json().data.id;
  }

  async function criarTarefa(ctx, leadId, dados) {
    const res = await chamar(ctx, 'POST', `/crm/leads/${leadId}/atividades`, {
      tipo: 'reuniao',
      titulo: 'Consulta agendada',
      ...dados,
    });

    expect(res.statusCode).toBe(HTTP_STATUS.CREATED);

    return res.json().data;
  }

  beforeAll(async () => {
    process.env.EMAIL_TOKEN_KEY = CHAVE_LINKS_TESTE;
    process.env.FRONTEND_URL = 'https://app.matiz.test';

    app = await buildApp({ config: loadEnv(), logger: false });
    await app.ready();

    tenantId = await criarTenant('principal');
    outroTenantId = await criarTenant('outro');

    dono = await criarUsuario(tenantId, ROLES.DONO);
    operador = await criarUsuario(tenantId, ROLES.OPERADOR);
    outroDono = await criarUsuario(outroTenantId, ROLES.DONO);

    // Pipeline oculto ao OPERADOR para testar D4 no histórico de envios.
    const pipe = await chamar(dono, 'POST', '/crm/configuracoes/pipelines', {
      nome: 'Diretoria',
      tipo: 'sales',
    });

    expect(pipe.statusCode, pipe.body).toBe(HTTP_STATUS.CREATED);
    pipelineOcultoId = pipe.json().data.id;

    const ocultar = await chamar(dono, 'PUT', `/crm/configuracoes/pipelines/${pipelineOcultoId}`, {
      visivelOperador: false,
    });

    expect(ocultar.statusCode, ocultar.body).toBe(HTTP_STATUS.OK);
  });

  afterAll(async () => {
    if (chaveAnterior === undefined) {
      delete process.env.EMAIL_TOKEN_KEY;
    } else {
      process.env.EMAIL_TOKEN_KEY = chaveAnterior;
    }

    if (frontendAnterior === undefined) {
      delete process.env.FRONTEND_URL;
    } else {
      process.env.FRONTEND_URL = frontendAnterior;
    }

    await app?.close();

    for (const id of tenantsCriados) {
      await prisma.$executeRaw`DELETE FROM modulo_crm.leads WHERE tenant_id = ${id}::uuid`;
      await prisma.tenant.deleteMany({ where: { id } });
    }

    await encerrarCache();
  });

  it('regras por tipo (até 3), e-mail para respostas obrigatório ao ativar, e OPERADOR recebe 403', async () => {
    // OPERADOR não configura nem cria regra
    const opConfig = await chamar(operador, 'PUT', '/crm/configuracoes/lembretes', {
      emailResposta: 'op@clinica.test',
    });

    expect(opConfig.statusCode).toBe(HTTP_STATUS.FORBIDDEN);

    const opRegra = await chamar(operador, 'POST', '/crm/configuracoes/lembretes/regras', {
      tipoAtividade: 'reuniao',
      canal: 'email',
      antecedenciaMinutos: 60,
      assunto: 'Oi',
      texto: 'Olá {nome}',
    });

    expect(opRegra.statusCode).toBe(HTTP_STATUS.FORBIDDEN);

    // Sem emailResposta, ativar regra de e-mail → 400
    const semReply = await chamar(dono, 'POST', '/crm/configuracoes/lembretes/regras', {
      tipoAtividade: 'reuniao',
      canal: 'email',
      antecedenciaMinutos: 60,
      assunto: 'Lembrete',
      texto: 'Olá {nome}',
      ativo: true,
    });

    expect(semReply.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);

    // Configura emailResposta
    const configRes = await chamar(dono, 'PUT', '/crm/configuracoes/lembretes', {
      emailResposta: 'atendimento@clinica.test',
    });

    expect(configRes.statusCode).toBe(HTTP_STATUS.OK);
    expect(configRes.json().data.emailResposta).toBe('atendimento@clinica.test');

    // Cria 3 regras para o tipo 'reuniao'
    const criadas = [];

    for (const minutos of [15, 60, 1440]) {
      const r = await chamar(dono, 'POST', '/crm/configuracoes/lembretes/regras', {
        tipoAtividade: 'reuniao',
        canal: 'email',
        antecedenciaMinutos: minutos,
        assunto: `Lembrete ${minutos}m — {empresa_tenant}`,
        texto: 'Olá {nome}, sua reunião é em {data} às {hora} com {empresa_tenant}.',
        ativo: true,
      });

      expect(r.statusCode).toBe(HTTP_STATUS.CREATED);
      criadas.push(r.json().data.id);
    }

    // 4ª regra para 'reuniao' → 400
    const quarta = await chamar(dono, 'POST', '/crm/configuracoes/lembretes/regras', {
      tipoAtividade: 'reuniao',
      canal: 'email',
      antecedenciaMinutos: 2880,
      assunto: 'Quarta',
      texto: 'Quarta',
      ativo: true,
    });

    expect(quarta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);

    // Limpa 2 regras extras para os próximos testes usarem só a de 60 min
    await chamar(dono, 'DELETE', `/crm/configuracoes/lembretes/regras/${criadas[0]}`);
    await chamar(dono, 'DELETE', `/crm/configuracoes/lembretes/regras/${criadas[2]}`);
  });

  it('envia com nome do tenant, Reply-To, variáveis trocadas, link de descadastro e idempotência concorrente; remarcada envia de novo', async () => {
    const agora = new Date('2026-12-20T17:30:00.000Z');
    const emMeiaHora = new Date(agora.getTime() + 30 * MINUTO_MS); // já dentro da antecedência de 60 min
    const leadId = await criarPessoa(dono, 'Maria Souza', { email: 'maria@cliente.test' });
    const tarefa = await criarTarefa(dono, leadId, { agendadaPara: emMeiaHora.toISOString() });

    const enviados = [];
    const enviar = vi.fn(async (_cfg, email) => {
      enviados.push(email);
    });

    // Duas execuções concorrentes enviam uma vez só
    await Promise.all([
      processarLembretes({ config: {}, enviar, agora, tenantIds: [tenantId] }),
      processarLembretes({ config: {}, enviar, agora, tenantIds: [tenantId] }),
    ]);

    expect(enviados).toHaveLength(1);
    expect(enviados[0].para).toBe('maria@cliente.test');
    expect(enviados[0].remetenteNome).toBe('SMOKE m62 principal');
    expect(enviados[0].replyTo).toBe('atendimento@clinica.test');
    expect(enviados[0].assunto).toContain('SMOKE m62 principal');
    expect(enviados[0].texto).toContain('Maria');
    expect(enviados[0].texto).toContain('20/12/2026');
    expect(enviados[0].texto).toContain('15:00');
    expect(enviados[0].texto).toContain('https://app.matiz.test/lembretes/descadastro?token=');

    // Remarcada para nova data dentro da antecedência → envia de novo
    const novaData = new Date(agora.getTime() + 45 * MINUTO_MS);
    const edit = await chamar(dono, 'PUT', `/crm/leads/${leadId}/atividades/${tarefa.id}`, {
      agendadaPara: novaData.toISOString(),
    });

    expect(edit.statusCode).toBe(HTTP_STATUS.OK);

    await processarLembretes({ config: {}, enviar, agora, tenantIds: [tenantId] });
    expect(enviados).toHaveLength(2);

    // Histórico da tarefa mostra os 2 envios
    const hist = await chamar(
      dono,
      'GET',
      `/crm/leads/${leadId}/atividades/${tarefa.id}/lembretes`,
    );

    expect(hist.statusCode).toBe(HTTP_STATUS.OK);
    expect(hist.json().data).toHaveLength(2);
    expect(hist.json().data[0].estado).toBe('enviado');
  });

  it('várias janelas abertas na mesma tarefa (inclusive empate): um e-mail só, o da menor antecedência; as outras superadas', async () => {
    const agora = new Date('2026-12-20T17:30:00.000Z');
    const regras = [];

    // Tipo próprio ('visita'), sem as regras de 'reuniao' dos outros testes.
    for (const minutos of [2880, 1440, 1440]) {
      const r = await chamar(dono, 'POST', '/crm/configuracoes/lembretes/regras', {
        tipoAtividade: 'visita',
        canal: 'email',
        antecedenciaMinutos: minutos,
        assunto: `Visita ${minutos}m`,
        texto: 'Olá {nome}',
        ativo: true,
      });

      expect(r.statusCode, r.body).toBe(HTTP_STATUS.CREATED);
      regras.push(r.json().data);
    }

    const leadId = await criarPessoa(dono, 'Paula Visita', { email: 'paula@cliente.test' });
    const tarefa = await criarTarefa(dono, leadId, {
      tipo: 'visita',
      agendadaPara: new Date(agora.getTime() + 3 * 60 * MINUTO_MS).toISOString(),
    });
    const enviar = vi.fn().mockResolvedValue(undefined);

    try {
      await processarLembretes({ config: {}, enviar, agora, tenantIds: [tenantId] });
      await processarLembretes({ config: {}, enviar, agora, tenantIds: [tenantId] });

      expect(enviar).toHaveBeenCalledTimes(1);

      const hist = (
        await chamar(dono, 'GET', `/crm/leads/${leadId}/atividades/${tarefa.id}/lembretes`)
      ).json().data;
      const [daVez] = regras
        .filter((regra) => regra.antecedenciaMinutos === 1440)
        .map((regra) => regra.id)
        .sort();

      expect(hist).toHaveLength(3);

      expect(hist.filter((envio) => envio.estado === 'enviado')).toEqual([
        expect.objectContaining({ regraId: daVez, antecedenciaMinutos: 1440 }),
      ]);

      expect(
        hist.filter((envio) => envio.estado === 'ignorado').map((envio) => envio.motivo),
      ).toEqual(['superada', 'superada']);
    } finally {
      for (const regra of regras) {
        await chamar(dono, 'DELETE', `/crm/configuracoes/lembretes/regras/${regra.id}`);
      }
    }
  });

  it('não envia para concluída, passada ou pessoa na lixeira; pessoa arquivada recebe', async () => {
    const agora = new Date('2026-12-20T17:30:00.000Z');
    const emMeiaHora = new Date(agora.getTime() + 30 * MINUTO_MS);
    const passada = new Date(agora.getTime() - 10 * MINUTO_MS);

    const leadConcluida = await criarPessoa(dono, 'Lead Concluída');

    await criarTarefa(dono, leadConcluida, {
      agendadaPara: emMeiaHora.toISOString(),
      concluida: true,
    });

    const leadPassada = await criarPessoa(dono, 'Lead Passada');

    await criarTarefa(dono, leadPassada, { agendadaPara: passada.toISOString() });

    const leadLixeira = await criarPessoa(dono, 'Lead Lixeira');

    await criarTarefa(dono, leadLixeira, { agendadaPara: emMeiaHora.toISOString() });
    await chamar(dono, 'DELETE', `/crm/leads/${leadLixeira}`);

    const leadArquivada = await criarPessoa(dono, 'Lead Arquivada', {
      email: 'arquivada@cliente.test',
    });

    await criarTarefa(dono, leadArquivada, { agendadaPara: emMeiaHora.toISOString() });
    await chamar(dono, 'POST', `/crm/leads/${leadArquivada}/arquivar`);

    const enviados = [];
    const enviar = vi.fn(async (_cfg, email) => {
      enviados.push(email.para);
    });

    await processarLembretes({ config: {}, enviar, agora, tenantIds: [tenantId] });
    expect(enviados).toEqual(['arquivada@cliente.test']);
  });

  it('opt-out de e-mail (por link e manual) impede envio sem sino e é separado do opt-out de marketing', async () => {
    const agora = new Date('2026-12-20T17:30:00.000Z');
    const emMeiaHora = new Date(agora.getTime() + 30 * MINUTO_MS);

    // 1) Opt-out via link assinado
    const leadLink = await criarPessoa(dono, 'Carlos Link', {
      email: 'carlos@cliente.test',
      optOutMarketing: false,
    });
    const tarefa1 = await criarTarefa(dono, leadLink, { agendadaPara: emMeiaHora.toISOString() });

    const capturados = [];
    const enviar = vi.fn(async (_cfg, email) => {
      capturados.push(email);
    });

    await processarLembretes({ config: {}, enviar, agora, tenantIds: [tenantId] });
    expect(capturados).toHaveLength(1);

    const match = capturados[0].texto.match(/token=([^\s]+)/);

    expect(match).toBeTruthy();

    const descadastro = await app.inject({
      method: 'POST',
      url: '/public/crm/lembretes/descadastro',
      payload: { token: decodeURIComponent(match[1]) },
    });

    expect(descadastro.statusCode).toBe(HTTP_STATUS.OK);
    expect(descadastro.json().data.descadastrado).toBe(true);

    // Confirma que opt-out de marketing continuou null e email_opt_out_at foi preenchido
    const leadDepois = await buscarLeadPorId(tenantId, leadLink);

    expect(leadDepois?.email_opt_out_at).toBeInstanceOf(Date);
    expect(leadDepois?.marketing_opt_out_at).toBeNull();

    // Marcação manual de opt-out de e-mail também funciona sem mexer no marketing
    const leadManual = await criarPessoa(dono, 'Beatriz Manual', {
      email: 'beatriz@cliente.test',
    });
    const marcarManual = await chamar(dono, 'PUT', `/crm/leads/${leadManual}`, {
      optOutEmail: true,
    });

    expect(marcarManual.statusCode).toBe(HTTP_STATUS.OK);

    const leadManualDepois = await buscarLeadPorId(tenantId, leadManual);

    expect(leadManualDepois?.email_opt_out_at).toBeInstanceOf(Date);
    expect(leadManualDepois?.marketing_opt_out_at).toBeNull();

    // Nova tarefa para Carlos não envia e não toca sino
    const tarefa2 = await criarTarefa(dono, leadLink, {
      agendadaPara: new Date(agora.getTime() + 20 * MINUTO_MS).toISOString(),
    });

    await processarLembretes({ config: {}, enviar, agora, tenantIds: [tenantId] });
    expect(capturados).toHaveLength(1);

    const hist2 = await chamar(
      dono,
      'GET',
      `/crm/leads/${leadLink}/atividades/${tarefa2.id}/lembretes`,
    );

    expect(hist2.json().data).toHaveLength(1);
    expect(hist2.json().data[0].estado).toBe('ignorado');
    expect(hist2.json().data[0].motivo).toBe('opt_out_email');

    // Confirma que tarefa1 ainda tem seu histórico de enviado e que token inválido devolve 200
    const hist1 = await chamar(
      dono,
      'GET',
      `/crm/leads/${leadLink}/atividades/${tarefa1.id}/lembretes`,
    );

    expect(hist1.statusCode).toBe(HTTP_STATUS.OK);
    expect(hist1.json().data).toHaveLength(1);
    expect(hist1.json().data[0].estado).toBe('enviado');

    const tokenInvalido = await app.inject({
      method: 'POST',
      url: '/public/crm/lembretes/descadastro',
      payload: { token: 'token.invalido' },
    });

    expect(tokenInvalido.statusCode).toBe(HTTP_STATUS.OK);
    expect(tokenInvalido.json().data.descadastrado).toBe(true);
  });

  it('falha (sem e-mail) toca sino do autor, ou dos DONOs se sem autor; D4 oculta histórico para OPERADOR', async () => {
    const agora = new Date('2026-12-20T17:30:00.000Z');
    const emMeiaHora = new Date(agora.getTime() + 30 * MINUTO_MS);

    // Pessoa sem e-mail (só telefone) criada pelo OPERADOR
    const resLead = await chamar(operador, 'POST', '/crm/leads', {
      nome: 'Sem Email',
      telefone: '11999998888',
    });
    const leadSemEmail = resLead.json().data.id;
    const tarefaOp = await criarTarefa(operador, leadSemEmail, {
      agendadaPara: emMeiaHora.toISOString(),
    });

    await processarLembretes({ config: {}, enviar: vi.fn(), agora, tenantIds: [tenantId] });

    const hist = await chamar(
      operador,
      'GET',
      `/crm/leads/${leadSemEmail}/atividades/${tarefaOp.id}/lembretes`,
    );

    expect(hist.statusCode).toBe(HTTP_STATUS.OK);
    expect(hist.json().data[0]).toMatchObject({ estado: 'falhou', motivo: 'sem_email' });
    // O texto cru do erro fica só no banco (revisão M6.2): o histórico mostra o motivo.
    expect(hist.json().data[0]).not.toHaveProperty('erro');

    const notifsOp = await getTenantClient(
      tenantId,
      (tx) =>
        tx.$queryRaw`
        SELECT id, tipo FROM notificacoes
        WHERE tenant_id = ${tenantId}::uuid AND usuario_id = ${operador.userId}::uuid
          AND tipo = 'crm.lembrete_falhou'
      `,
    );

    expect(notifsOp.length).toBeGreaterThanOrEqual(1);

    // Pessoa em pipeline oculto: OPERADOR recebe 404 no histórico de lembretes
    const leadOculto = await criarPessoa(dono, 'Lead Diretoria', { email: 'dir@cliente.test' });

    await prisma.$executeRaw`
      UPDATE modulo_crm.crm_deal
      SET pipeline_id = ${pipelineOcultoId}::uuid
      WHERE lead_id = ${leadOculto}::uuid
    `;

    const tarefaOculta = await criarTarefa(dono, leadOculto, {
      agendadaPara: emMeiaHora.toISOString(),
    });

    const histOp = await chamar(
      operador,
      'GET',
      `/crm/leads/${leadOculto}/atividades/${tarefaOculta.id}/lembretes`,
    );

    expect(histOp.statusCode).toBe(HTTP_STATUS.NOT_FOUND);

    // Tarefa sem autor e sem emailResposta: falha grava 'sem_email_resposta' e toca sino do DONO
    await chamar(dono, 'PUT', '/crm/configuracoes/lembretes', { emailResposta: null });

    const leadSemAutor = await criarPessoa(dono, 'Lead Sem Autor', {
      email: 'semautor@cliente.test',
    });
    const tarefaSemAutor = await criarTarefa(dono, leadSemAutor, {
      agendadaPara: emMeiaHora.toISOString(),
    });

    await prisma.$executeRaw`
      UPDATE modulo_crm.crm_activity
      SET autor_id = NULL
      WHERE id = ${tarefaSemAutor.id}::uuid
    `;

    await processarLembretes({ config: {}, enviar: vi.fn(), agora, tenantIds: [tenantId] });

    const histSemAutor = await chamar(
      dono,
      'GET',
      `/crm/leads/${leadSemAutor}/atividades/${tarefaSemAutor.id}/lembretes`,
    );

    expect(histSemAutor.json().data[0]).toMatchObject({
      estado: 'falhou',
      motivo: 'sem_email_resposta',
    });

    const notifsDono = await getTenantClient(
      tenantId,
      (tx) =>
        tx.$queryRaw`
        SELECT id, tipo FROM notificacoes
        WHERE tenant_id = ${tenantId}::uuid AND usuario_id = ${dono.userId}::uuid
          AND tipo = 'crm.lembrete_falhou'
      `,
    );

    expect(notifsDono.length).toBeGreaterThanOrEqual(1);

    // Isolamento: outro tenant não vê regras nem config
    const outroConfig = await chamar(outroDono, 'GET', '/crm/configuracoes/lembretes');

    expect(outroConfig.statusCode).toBe(HTTP_STATUS.OK);
    expect(outroConfig.json().data.emailResposta).toBeNull();
    expect(outroConfig.json().data.regras).toEqual([]);
  });

  it('pessoa anonimizada (LGPD) com tarefa aberta: nada é reservado, sem falha nem sino', async () => {
    const agora = new Date('2026-12-20T17:30:00.000Z');

    await chamar(dono, 'PUT', '/crm/configuracoes/lembretes', {
      emailResposta: 'contato@clinica.test',
    });

    const leadId = await criarPessoa(dono, 'Titular Anonimizado');
    const tarefa = await criarTarefa(dono, leadId, {
      agendadaPara: new Date(agora.getTime() + 30 * MINUTO_MS).toISOString(),
    });
    const anonimizar = await chamar(dono, 'POST', `/crm/leads/${leadId}/anonimizar`);

    expect(anonimizar.statusCode, anonimizar.body).toBe(HTTP_STATUS.OK);

    const enviar = vi.fn();

    await processarLembretes({ config: {}, enviar, agora, tenantIds: [tenantId] });

    const envios = await prisma.$queryRaw`
      SELECT id FROM modulo_crm.crm_lembrete_envio WHERE atividade_id = ${tarefa.id}::uuid
    `;

    expect(envios).toEqual([]);
    expect(enviar).not.toHaveBeenCalled();
  });
});
