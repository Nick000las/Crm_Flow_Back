/* eslint-disable no-magic-numbers -- tempos, tamanhos e códigos HTTP de fixture */
import { Buffer } from 'node:buffer';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { configurarArmazenamento } from '#core/armazenamento/armazenamento.js';
import { amostra } from '#core/armazenamento/testing/amostras.js';
import { criarProvedorFalso } from '#core/armazenamento/testing/s3-falso.js';
import { signAccessToken, signImpersonationToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { MODO_IMPERSONACAO } from '#core/impersonacao/constants.js';
import {
  abrirSessao,
  responderImpersonacao,
  solicitarImpersonacao,
} from '#core/impersonacao/impersonacao.js';
import { invalidarFeatures } from '#core/tenant/feature-flags.js';
import { invalidarStatusDoTenant } from '#core/tenant/status-acesso.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import { purgarLixeira } from '../adapters/leads.repository.js';
import { CRM_FEATURES, MODULO_CRM } from '../constants.js';
import { manterEmails, processarEntradas } from '../services/emails-entrada.service.js';
import { processarLembretes } from '../services/lembretes.service.js';
import { reconciliarTenant } from '../services/reconcile.service.js';

/**
 * M6.4 contra o Postgres (decisões do dono, 21/12): o e-mail recebido cai no lead ou na triagem,
 * e a equipe escreve pela plataforma. O provedor de recebimento, o SMTP e o armazenamento são
 * falsos: nada sai para a rede.
 *
 * GRAVA no banco de `DATABASE_URL`: tenants SMOKE, apagados no fim. Só roda com `CRM_DB_TESTS=1`.
 * Exige a migration 0130.
 */

const { sendMail } = vi.hoisted(() => ({ sendMail: vi.fn() }));

vi.mock('nodemailer', () => ({
  default: { createTransport: () => ({ sendMail, close: () => {} }) },
}));

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const DOMINIO = `r-${randomUUID().slice(0, 8)}.smoke.invalid`;
const CHAVE_DO_WEBHOOK = randomBytes(32);
const { OK, CREATED, BAD_REQUEST, UNAUTHORIZED, FORBIDDEN, NOT_FOUND, CONFLICT } = HTTP_STATUS;
const DIA_MS = 86_400_000;
/** Só os avisos deste processo: a fila é de toda a plataforma. */
const PREFIXO = `smoke-${randomUUID()}-`;

rodar('M6.4: e-mail do lead no banco', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantsCriados = [];
  /** Endereços que sobrevivem à exclusão da empresa. */
  const enderecosOrfaos = [];
  const ambiente = {
    EMAIL_DOMINIO_ENTRADA: DOMINIO,
    RESEND_API_KEY: 'chave-de-teste',
    RESEND_WEBHOOK_SECRET: `whsec_${CHAVE_DO_WEBHOOK.toString('base64')}`,
    SMTP_HOST: 'smtp.smoke.invalid',
    SMTP_USER: 'matiz@smoke.invalid',
    SMTP_PASS: 'x',
    EMAIL_REMETENTE: 'matiz@smoke.invalid',
    EMAIL_TOKEN_KEY: randomBytes(32).toString('base64'),
    FRONTEND_URL: 'https://app.matiz.test',
  };
  const anterior = Object.fromEntries(
    Object.keys(ambiente).map((nome) => [nome, process.env[nome]]),
  );
  const provedor = criarProvedorFalso();
  /** O que o provedor de recebimento guarda, por id. */
  const caixa = new Map();
  const cliente = {
    buscarEmail: vi.fn(async (id) => {
      const email = caixa.get(id);

      if (!email) {
        throw new Error('404');
      }

      return email;
    }),
    listarAnexos: vi.fn(async (id) => caixa.get(id).anexos),
    baixarAnexo: vi.fn(async (url) => Buffer.from(url.split(',')[1], 'base64')),
  };
  let app;
  let config;

  async function criarUsuario(
    tenantId,
    role,
    email = `${role.toLowerCase()}-${randomUUID()}@smoke.invalid`,
  ) {
    const usuario = await prisma.usuario.create({
      data: { tenantId, nome: `Usuário ${role}`, email, role, senhaHash: 'x', ativo: true },
    });

    return { tenantId, userId: usuario.id, role, email };
  }

  const chamar = (ctx, method, url, payload) =>
    app.inject({
      method,
      url,
      headers: { authorization: `Bearer ${signAccessToken(app, ctx)}` },
      ...(payload && { payload }),
    });

  async function pedir(ctx, method, url, payload, status = OK) {
    const resposta = await chamar(ctx, method, url, payload);

    expect(resposta.statusCode, resposta.body).toBe(status);

    return resposta.json().data;
  }

  async function criarPessoa(ctx, campos = {}) {
    const dados = { nome: 'João Cliente', email: `${randomUUID()}@cliente.invalid`, ...campos };
    const { id } = await pedir(ctx, 'POST', '/crm/leads', dados, CREATED);

    return { id, email: dados.email };
  }

  async function cenario({ nome = `Clínica São João ${randomUUID().slice(0, 6)}`, features } = {}) {
    const id = randomUUID();

    tenantsCriados.push(id);

    await prisma.tenant.create({
      data: {
        id,
        nome,
        subdomain: `smoke-m64-${id.slice(0, 8)}`,
        fusoHorario: 'America/Sao_Paulo',
      },
    });

    await prisma.tenantModule.create({ data: { tenantId: id, moduleKey: MODULO_CRM } });

    await prisma.tenantModuleFeature.createMany({
      data: (
        features ?? [
          CRM_FEATURES.EMAIL,
          CRM_FEATURES.ATIVIDADES,
          CRM_FEATURES.TIMELINE,
          CRM_FEATURES.ARQUIVO,
          CRM_FEATURES.LGPD,
          CRM_FEATURES.DUPLICIDADE,
          CRM_FEATURES.PERMISSOES,
        ]
      ).map((featureKey) => ({ tenantId: id, moduleKey: MODULO_CRM, featureKey })),
    });

    await invalidarFeatures(id);
    await reconciliarTenant(id);

    const dono = await criarUsuario(id, ROLES.DONO);
    const t = { id, nome, dono };

    t.emailResposta = `dono-${id.slice(0, 8)}@smoke.invalid`;
    await pedir(dono, 'PUT', '/crm/configuracoes/lembretes', { emailResposta: t.emailResposta });

    if (!features) {
      t.endereco = (await pedir(dono, 'GET', '/crm/configuracoes/email')).endereco;
    }

    return t;
  }

  async function ultimaInteracao(leadId) {
    const [lead] =
      await prisma.$queryRaw`SELECT ultima_interacao_em FROM modulo_crm.leads WHERE id = ${leadId}::uuid`;

    return lead.ultima_interacao_em;
  }

  const emailsDe = async (t, leadId, ctx = t.dono) =>
    (await pedir(ctx, 'GET', `/crm/leads/${leadId}/emails`)).itens;
  const triagem = async (t) => (await pedir(t.dono, 'GET', '/crm/emails/triagem')).itens;

  /** @param {object} evento @param {object} [opcoes] */
  function avisar(
    evento,
    { chave = CHAVE_DO_WEBHOOK, tempo = Math.floor(Date.now() / 1000), semAssinatura } = {},
  ) {
    const corpo = JSON.stringify(evento);
    const id = `msg_${randomUUID()}`;
    const assinatura = createHmac('sha256', chave)
      .update(`${id}.${tempo}.${corpo}`)
      .digest('base64');

    return app.inject({
      method: 'POST',
      url: '/webhooks/crm/email',
      headers: {
        'content-type': 'application/json',
        ...(!semAssinatura && {
          'svix-id': id,
          'svix-timestamp': String(tempo),
          'svix-signature': `v1,${assinatura}`,
        }),
      },
      payload: corpo,
    });
  }

  const novoId = () => `${PREFIXO}${randomUUID()}`;

  const eventoDe = (id, email) => ({
    type: 'email.received',
    data: {
      email_id: id,
      to: email.para,
      cc: email.cc,
      bcc: email.bcc,
      received_for: email.recebidoPara,
    },
  });

  const montarEmail = (campos) => ({
    remetente: 'alguem@cliente.invalid',
    remetenteNome: 'Alguém',
    responderPara: null,
    para: [],
    cc: [],
    bcc: [],
    recebidoPara: [],
    assunto: 'Assunto',
    texto: 'Olá, tudo bem?',
    messageId: `<${randomUUID()}@cliente.invalid>`,
    dmarc: 'pass',
    cabecalhos: {},
    anexos: [],
    ...campos,
  });

  const processar = (agora) => processarEntradas({ config, cliente, agora, prefixoDoId: PREFIXO });

  /** O e-mail chega ao provedor, o webhook avisa e o worker processa. */
  async function receber(campos) {
    const id = novoId();
    const email = montarEmail(campos);

    caixa.set(id, email);
    expect((await avisar(eventoDe(id, email))).statusCode).toBe(OK);
    await processar();

    return { id, ...email };
  }

  const enviar = (ctx, leadId, extra) =>
    chamar(ctx, 'POST', `/crm/leads/${leadId}/emails`, {
      chave: randomUUID(),
      assunto: 'Sua consulta',
      texto: 'Podemos marcar às 15h?',
      ...extra,
    });

  /** Os e-mails que saíram para este endereço. */
  const enviadosPara = (para) =>
    sendMail.mock.calls.map(([email]) => email).filter((email) => email.to === para);

  beforeAll(async () => {
    Object.assign(process.env, ambiente);
    config = loadEnv();
    app = await buildApp({ config, logger: false });
    await app.ready();
  });

  beforeEach(() => {
    // Cada `buildApp` reconfigura o armazenamento pelo ambiente.
    configurarArmazenamento({ config: {}, provedor });
    sendMail.mockReset();
    sendMail.mockResolvedValue({});
  });

  afterAll(async () => {
    for (const [nome, valor] of Object.entries(anterior)) {
      if (valor === undefined) {
        delete process.env[nome];
      } else {
        process.env[nome] = valor;
      }
    }

    await app?.close();

    for (const id of tenantsCriados) {
      await prisma.$executeRaw`DELETE FROM modulo_crm.crm_email_endereco WHERE tenant_id = ${id}::uuid`;
      await prisma.$executeRaw`DELETE FROM modulo_crm.leads WHERE tenant_id = ${id}::uuid`;
      await prisma.tenant.deleteMany({ where: { id } });
    }

    await prisma.$executeRaw`DELETE FROM modulo_crm.crm_email_endereco WHERE tenant_id IS NULL AND endereco = ANY (${enderecosOrfaos}::TEXT[])`;
    await prisma.$executeRaw`DELETE FROM public.emails_entrada WHERE provedor_id = ANY (${[...caixa.keys()]}::TEXT[])`;
    await encerrarCache();
  });

  describe('webhook', () => {
    it('sem assinatura, com outra chave ou vencida é 401 e nada entra na fila', async () => {
      const id = novoId();
      const evento = eventoDe(id, montarEmail({ para: [`x@${DOMINIO}`] }));

      caixa.set(id, montarEmail());

      for (const opcoes of [
        { semAssinatura: true },
        { chave: randomBytes(32) },
        { tempo: Math.floor(Date.now() / 1000) - 3600 },
      ]) {
        expect((await avisar(evento, opcoes)).statusCode).toBe(UNAUTHORIZED);
      }

      const [{ total }] =
        await prisma.$queryRaw`SELECT count(*)::int AS total FROM public.emails_entrada WHERE provedor_id = ${id}`;

      expect(total).toBe(0);
    });

    it('sem o segredo no servidor é 503', async () => {
      const semSegredo = await buildApp({
        config: { ...config, RESEND_WEBHOOK_SECRET: undefined },
        logger: false,
      });

      try {
        const resposta = await semSegredo.inject({
          method: 'POST',
          url: '/webhooks/crm/email',
          headers: { 'content-type': 'application/json' },
          payload: '{}',
        });

        expect(resposta.statusCode).toBe(503);
      } finally {
        await semSegredo.close();
      }
    });

    it('o mesmo aviso repetido, mesmo processado ao mesmo tempo, grava um e-mail só', async () => {
      const t = await cenario();
      const lead = await criarPessoa(t.dono);
      const id = novoId();
      const email = montarEmail({ remetente: lead.email, para: [t.endereco] });

      caixa.set(id, email);
      await Promise.all([avisar(eventoDe(id, email)), avisar(eventoDe(id, email))]);
      await Promise.all([processar(), processar()]);
      await avisar(eventoDe(id, email));
      await processar();

      expect(await emailsDe(t, lead.id)).toHaveLength(1);
      expect(enviadosPara(t.emailResposta)).toHaveLength(1);
    });

    it('outro tipo de evento e endereço que não é de ninguém são aceitos e ignorados', async () => {
      expect(
        (await avisar({ type: 'email.sent', data: { email_id: randomUUID() } })).statusCode,
      ).toBe(OK);

      await receber({ para: [`ninguem-${randomUUID().slice(0, 8)}@${DOMINIO}`] });
    });

    it('o provedor fora do ar: tenta de novo depois, sem perder o e-mail', async () => {
      const t = await cenario();
      const lead = await criarPessoa(t.dono);

      cliente.buscarEmail.mockRejectedValueOnce(new Error('503'));
      await receber({ remetente: lead.email, para: [t.endereco] });
      expect(await emailsDe(t, lead.id)).toEqual([]);

      await processar(new Date(Date.now() + 2 * 60_000));
      expect(await emailsDe(t, lead.id)).toHaveLength(1);
    });
  });

  describe('para qual lead', () => {
    it('remetente conhecido: cai no lead, com aviso, cópia, histórico e última interação', async () => {
      const t = await cenario();
      const operador = await criarUsuario(t.id, ROLES.OPERADOR);
      const lead = await criarPessoa(t.dono, { usuarioResponsavelId: operador.userId });

      expect(await ultimaInteracao(lead.id)).toBeNull();

      await receber({
        remetente: lead.email.toUpperCase(),
        para: [t.endereco.toUpperCase()],
        assunto: 'Remarcar',
        texto:
          'Pode ser sexta?\n\nEm seg., 21 de dez. de 2026 às 10:00, Clínica <a@b.c> escreveu:\n> Olá',
      });

      const [email] = await emailsDe(t, lead.id);

      expect(email).toMatchObject({
        direcao: 'entrada',
        estado: 'recebido',
        assunto: 'Remarcar',
        resposta: 'Pode ser sexta?',
        outroRemetente: false,
        autor: null,
        anexos: [],
      });

      expect(email.texto).toContain('escreveu:');
      expect(await ultimaInteracao(lead.id)).not.toBeNull();

      const [copia, ...outras] = enviadosPara(t.emailResposta);

      expect(outras).toEqual([]);
      expect(copia).toMatchObject({ replyTo: lead.email.toUpperCase(), subject: 'Remarcar' });
      expect(copia.headers['Auto-Submitted']).toBe('auto-forwarded');
      expect(copia.text).toContain(`https://app.matiz.test/crm/leads/${lead.id}`);

      const avisos = await pedir(operador, 'GET', '/notificacoes');

      expect(JSON.stringify(avisos)).toContain('crm.email_recebido');

      expect(JSON.stringify(await pedir(t.dono, 'GET', '/notificacoes'))).not.toContain(
        'crm.email_recebido',
      );

      const historico = await pedir(
        t.dono,
        'GET',
        `/crm/leads/${lead.id}/historico?categorias=emails`,
      );

      expect(historico.itens).toMatchObject([
        { tipo: 'email_recebido', detalhes: { emailId: email.id } },
      ]);

      expect(JSON.stringify(historico)).not.toContain('Remarcar');
    });

    it('resposta a um e-mail da plataforma cai no lead certo, mesmo de outro endereço', async () => {
      const t = await cenario();
      const lead = await criarPessoa(t.dono);

      expect((await enviar(t.dono, lead.id)).statusCode).toBe(CREATED);

      const [{ replyTo }] = enviadosPara(lead.email);

      await receber({ remetente: 'esposa@outro.invalid', para: [replyTo] });

      const [resposta] = await emailsDe(t, lead.id);

      expect(resposta).toMatchObject({ direcao: 'entrada', outroRemetente: true });
      expect(await triagem(t)).toEqual([]);
    });

    it('resposta a um lembrete cai no lead, e a mesclagem leva os e-mails e o endereço', async () => {
      const t = await cenario();
      const [lead, principal] = [
        await criarPessoa(t.dono),
        await criarPessoa(t.dono, { nome: 'Principal' }),
      ];

      await pedir(
        t.dono,
        'POST',
        '/crm/configuracoes/lembretes/regras',
        {
          tipoAtividade: 'reuniao',
          canal: 'email',
          antecedenciaMinutos: 60,
          assunto: 'Lembrete',
          texto: 'Olá {nome}',
          ativo: true,
        },
        CREATED,
      );

      await pedir(
        t.dono,
        'POST',
        `/crm/leads/${lead.id}/atividades`,
        {
          tipo: 'reuniao',
          titulo: 'Consulta',
          agendadaPara: new Date(Date.now() + 30 * 60_000).toISOString(),
        },
        CREATED,
      );

      await processarLembretes({ config, tenantIds: [t.id] });

      const [{ replyTo }] = enviadosPara(lead.email);

      expect(replyTo).toMatch(new RegExp(`\\+[0-9a-f]{32}@${DOMINIO}$`));
      await receber({ remetente: 'outro@x.invalid', para: [replyTo] });
      expect(await emailsDe(t, lead.id)).toHaveLength(1);

      await pedir(t.dono, 'POST', '/crm/leads/merge', {
        principalId: principal.id,
        secundarioId: lead.id,
      });

      await receber({ remetente: 'outro@x.invalid', para: [replyTo] });
      expect(await emailsDe(t, principal.id)).toHaveLength(2);
    });

    it.each([
      ['desconhecido', async () => ({ remetente: `${randomUUID()}@x.invalid` })],
      [
        'e-mail de dois leads',
        async (t) => {
          const lead = await criarPessoa(t.dono);

          await criarPessoa(t.dono, { email: lead.email, ignorarDuplicados: true });

          return { remetente: lead.email };
        },
      ],
      [
        'DMARC reprovado',
        async (t) => ({ remetente: (await criarPessoa(t.dono)).email, dmarc: 'fail' }),
      ],
      [
        'lead na lixeira',
        async (t) => {
          const lead = await criarPessoa(t.dono);

          await pedir(t.dono, 'DELETE', `/crm/leads/${lead.id}`);

          return { remetente: lead.email };
        },
      ],
    ])('%s vai para a triagem, sem cópia', async (_nome, preparar) => {
      const t = await cenario();

      await receber({ para: [t.endereco], ...(await preparar(t)) });
      expect(await triagem(t)).toHaveLength(1);
      expect(enviadosPara(t.emailResposta)).toEqual([]);
    });

    it('resposta a lead na lixeira vai para a triagem, mesmo com outro lead de mesmo e-mail', async () => {
      const t = await cenario();
      const lead = await criarPessoa(t.dono);

      await enviar(t.dono, lead.id);

      const [{ replyTo }] = enviadosPara(lead.email);

      await pedir(t.dono, 'DELETE', `/crm/leads/${lead.id}`);
      await criarPessoa(t.dono, { email: lead.email, ignorarDuplicados: true });
      await receber({ remetente: lead.email, para: [replyTo] });
      expect(await triagem(t)).toHaveLength(1);
    });

    it('sem FRONTEND_URL a cópia sai sem o link, e nada trava', async () => {
      const t = await cenario();
      const lead = await criarPessoa(t.dono);
      const { FRONTEND_URL, ...semFront } = config;

      cliente.buscarEmail.mockRejectedValueOnce(new Error('503'));
      await receber({ remetente: lead.email, para: [t.endereco] });

      await processarEntradas({
        config: semFront,
        cliente,
        prefixoDoId: PREFIXO,
        agora: new Date(Date.now() + 2 * 60_000),
      });

      expect(FRONTEND_URL).toBeTruthy();
      expect(enviadosPara(t.emailResposta)).toHaveLength(1);
      expect(enviadosPara(t.emailResposta)[0].text).not.toContain('Abrir o lead');
    });

    it('cópia da equipe ao cliente (Cc) entra no lead como enviada; forjada, não', async () => {
      const t = await cenario();
      const lead = await criarPessoa(t.dono);
      const copia = { remetente: t.dono.email, para: [lead.email], cc: [t.endereco] };

      await receber(copia);

      expect(await emailsDe(t, lead.id)).toMatchObject([
        {
          direcao: 'saida',
          estado: 'enviado',
          autor: { id: t.dono.userId },
          destinatario: lead.email,
        },
      ]);

      expect(enviadosPara(t.emailResposta)).toEqual([]);

      await receber({ ...copia, dmarc: 'gray' });
      expect(await emailsDe(t, lead.id)).toHaveLength(1);
      expect(await triagem(t)).toHaveLength(1);
    });

    it('endereço em cópia oculta também recebe; o mesmo e-mail a duas empresas entra nas duas', async () => {
      const [a, b] = [await cenario(), await cenario()];
      const [leadA, leadB] = [await criarPessoa(a.dono), await criarPessoa(b.dono)];

      await prisma.$executeRaw`UPDATE modulo_crm.leads SET email = ${leadA.email} WHERE id = ${leadB.id}::uuid`;
      await receber({ remetente: leadA.email, para: [a.endereco], recebidoPara: [b.endereco] });

      expect(await emailsDe(a, leadA.id)).toHaveLength(1);
      expect(await emailsDe(b, leadB.id)).toHaveLength(1);
    });

    it('resposta automática e cópia que voltou não geram aviso, cópia nem interação', async () => {
      const t = await cenario();
      const lead = await criarPessoa(t.dono);

      await receber({
        remetente: lead.email,
        para: [t.endereco],
        cabecalhos: { 'auto-submitted': 'auto-replied' },
      });

      expect(await emailsDe(t, lead.id)).toMatchObject([{ automatica: true }]);
      expect(await ultimaInteracao(lead.id)).toBeNull();

      await receber({
        remetente: lead.email,
        para: [t.endereco],
        cabecalhos: { 'x-matiz-copia': '1' },
      });

      expect(await emailsDe(t, lead.id)).toHaveLength(1);
      expect(enviadosPara(t.emailResposta)).toEqual([]);
    });

    it('e-mail só em HTML vira texto; byte NUL e texto enorme não derrubam', async () => {
      const t = await cenario();
      const lead = await criarPessoa(t.dono);

      await receber({
        remetente: lead.email,
        para: [t.endereco],
        texto: null,
        html: '<p>Oi <b>tudo</b></p><script>x</script>',
      });

      await receber({
        remetente: lead.email,
        para: [t.endereco],
        assunto: 'a\u0000b',
        texto: `x\u0000${'y'.repeat(300_000)}`,
      });

      const [enorme, html] = await emailsDe(t, lead.id);

      expect(html.texto).toBe('Oi tudo');
      expect(enorme.assunto).toBe('ab');
      expect(enorme.texto.length).toBeLessThanOrEqual(100_000);
    });

    it('empresa suspensa: grava, e nada é enviado', async () => {
      const t = await cenario();
      const lead = await criarPessoa(t.dono);

      await prisma.tenant.update({ where: { id: t.id }, data: { status: 'suspenso' } });
      await invalidarStatusDoTenant(t.id);
      await receber({ remetente: lead.email, para: [t.endereco] });
      expect((await enviar(t.dono, lead.id)).statusCode).toBe(FORBIDDEN);
      expect(sendMail).not.toHaveBeenCalled();

      await prisma.tenant.update({ where: { id: t.id }, data: { status: 'active' } });
      await invalidarStatusDoTenant(t.id);
      expect(await emailsDe(t, lead.id)).toHaveLength(1);
    });
  });

  describe('anexos', () => {
    const anexo = (campos = {}) => ({
      id: randomUUID(),
      nome: 'exame.pdf',
      mime: 'application/pdf',
      tamanho: 100,
      url: `data:,${amostra('application/pdf').toString('base64')}`,
      ...campos,
    });

    it('o aceito abre por link; o recusado aparece com o motivo; repetir não duplica', async () => {
      const t = await cenario();
      const outro = await cenario();
      const lead = await criarPessoa(t.dono);

      cliente.baixarAnexo.mockRejectedValueOnce(new Error('queda'));

      await receber({
        remetente: lead.email,
        para: [t.endereco],
        anexos: [
          anexo(),
          anexo({ nome: 'programa.exe', mime: 'application/x-msdownload' }),
          anexo({ nome: 'grande.pdf', tamanho: 50 * 1024 * 1024 }),
        ],
      });

      await processar(new Date(Date.now() + 2 * 60_000));

      const [email] = await emailsDe(t, lead.id);
      const [bom, exe, grande] = ['exame.pdf', 'programa.exe', 'grande.pdf'].map((nome) =>
        email.anexos.find((item) => item.nome === nome),
      );

      expect(email.anexos).toHaveLength(3);
      expect(bom).toMatchObject({ disponivel: true, motivo: null });
      expect(exe).toMatchObject({ disponivel: false, motivo: 'tipo_nao_aceito' });
      expect(grande).toMatchObject({ disponivel: false, motivo: 'acima_do_teto' });

      const { url } = await pedir(t.dono, 'GET', `/crm/emails/anexos/${bom.id}`);

      expect(url).toContain('s3-falso.test');

      expect((await chamar(outro.dono, 'GET', `/crm/emails/anexos/${bom.id}`)).statusCode).toBe(
        NOT_FOUND,
      );

      expect((await chamar(t.dono, 'GET', `/crm/emails/anexos/${exe.id}`)).statusCode).toBe(
        NOT_FOUND,
      );
    });

    it('anonimizar apaga conteúdo e arquivos, também o que estava na triagem', async () => {
      const t = await cenario();
      const lead = await criarPessoa(t.dono);

      await receber({
        remetente: lead.email,
        para: [t.endereco],
        assunto: 'Segredo',
        anexos: [anexo()],
      });

      await receber({
        remetente: lead.email,
        para: [t.endereco],
        assunto: 'Segredo',
        dmarc: 'fail',
        anexos: [anexo()],
      });

      const antes = [...provedor.objetos.keys()].filter((chave) => chave.startsWith(t.id));

      // O da triagem não é baixado.
      expect(antes).toHaveLength(1);
      await pedir(t.dono, 'POST', `/crm/leads/${lead.id}/anonimizar`);
      await manterEmails({ config, tenantIds: [t.id] });

      expect([...provedor.objetos.keys()].filter((chave) => chave.startsWith(t.id))).toEqual([]);
      expect(await triagem(t)).toEqual([]);

      const [{ sobra }] = await prisma.$queryRaw`
        SELECT count(*)::int AS sobra FROM modulo_crm.crm_email
        WHERE tenant_id = ${t.id}::uuid
          AND (assunto IS NOT NULL OR texto IS NOT NULL OR remetente IS NOT NULL OR destinatario IS NOT NULL)
      `;

      expect(sobra).toBe(0);
    });

    it('o da triagem só é baixado depois de ligado a um lead', async () => {
      const t = await cenario();
      const lead = await criarPessoa(t.dono);

      await receber({ remetente: 'x@x.invalid', para: [t.endereco], anexos: [anexo()] });

      const [email] = await triagem(t);

      expect(email.anexos).toMatchObject([{ nome: 'exame.pdf', disponivel: false, motivo: null }]);
      expect([...provedor.objetos.keys()].filter((chave) => chave.startsWith(t.id))).toEqual([]);

      await pedir(t.dono, 'POST', `/crm/emails/triagem/${email.id}/vincular`, { leadId: lead.id });
      await processar();
      expect(await emailsDe(t, lead.id)).toMatchObject([{ anexos: [{ disponivel: true }] }]);
    });

    it('ligado a um lead enquanto o worker processa: o anexo é baixado do mesmo jeito', async () => {
      const [t, u] = [await cenario(), await cenario()];
      const leads = new Map([
        [t, await criarPessoa(t.dono)],
        [u, await criarPessoa(u.dono)],
      ]);
      const ligarOsProntos = async (comAnexo) => {
        for (const [dona, lead] of leads) {
          for (const email of await triagem(dona)) {
            if (email.anexos.length > 0 === comAnexo) {
              await pedir(dona.dono, 'POST', `/crm/emails/triagem/${email.id}/vincular`, {
                leadId: lead.id,
              });
            }
          }
        }
      };

      // A primeira empresa é ligada antes de os anexos dela serem registrados.
      cliente.listarAnexos.mockImplementationOnce(async (id) => {
        await ligarOsProntos(false);

        return caixa.get(id).anexos;
      });

      await receber({ remetente: 'x@x.invalid', para: [t.endereco], anexos: [anexo()] });
      await processar();

      expect(await emailsDe(t, leads.get(t).id)).toMatchObject([
        { anexos: [{ disponivel: true }] },
      ]);

      // Com duas empresas no mesmo aviso, a primeira é ligada depois de registrar os anexos e
      // antes de o aviso ser concluído.
      cliente.listarAnexos
        .mockImplementationOnce(async (id) => caixa.get(id).anexos)
        .mockImplementationOnce(async (id) => {
          await ligarOsProntos(true);

          return caixa.get(id).anexos;
        });

      await receber({
        remetente: 'y@x.invalid',
        para: [t.endereco, u.endereco],
        anexos: [anexo()],
      });

      await processar();

      // A segunda fica na triagem: ligá-la reabriria o aviso e esconderia o problema da primeira.
      const ligados = [];

      for (const [dona, lead] of leads) {
        ligados.push(...(await emailsDe(dona, lead.id)));
      }

      expect(ligados).toHaveLength(2);
      expect(ligados.map(({ anexos }) => anexos[0].disponivel)).toEqual([true, true]);
    });

    it('anexo que sumiu do provedor ganha o motivo', async () => {
      const t = await cenario();
      const lead = await criarPessoa(t.dono);
      const { id } = await receber({
        remetente: 'x@x.invalid',
        para: [t.endereco],
        anexos: [anexo()],
      });

      caixa.get(id).anexos = [];

      await pedir(t.dono, 'POST', `/crm/emails/triagem/${(await triagem(t))[0].id}/vincular`, {
        leadId: lead.id,
      });

      await processar();

      expect(await emailsDe(t, lead.id)).toMatchObject([
        { anexos: [{ motivo: 'falha_ao_baixar' }] },
      ]);
    });

    it('descartado ou anonimizado entre as tentativas não volta', async () => {
      const t = await cenario();
      const lead = await criarPessoa(t.dono);
      const nosArquivos = () =>
        [...provedor.objetos.keys()].filter((chave) => chave.startsWith(t.id));

      cliente.listarAnexos.mockRejectedValueOnce(new Error('queda'));

      await receber({
        remetente: 'x@x.invalid',
        para: [t.endereco],
        assunto: 'Segredo',
        anexos: [anexo()],
      });

      await pedir(t.dono, 'DELETE', `/crm/emails/triagem/${(await triagem(t))[0].id}`);

      cliente.listarAnexos.mockRejectedValueOnce(new Error('queda'));

      await receber({
        remetente: lead.email,
        para: [t.endereco],
        assunto: 'Segredo',
        anexos: [anexo()],
      });

      await pedir(t.dono, 'POST', `/crm/leads/${lead.id}/anonimizar`);
      await processar(new Date(Date.now() + 2 * 60_000));

      expect(await triagem(t)).toEqual([]);
      expect(nosArquivos()).toEqual([]);

      expect(await emailsDe(t, lead.id)).toMatchObject([
        { assunto: null, texto: null, anexos: [] },
      ]);

      const [{ sobra }] = await prisma.$queryRaw`
        SELECT count(*)::int AS sobra FROM modulo_crm.crm_email
        WHERE tenant_id = ${t.id}::uuid AND (assunto IS NOT NULL OR texto IS NOT NULL OR remetente IS NOT NULL)
      `;

      expect(sobra).toBe(0);
    });

    it('lista de anexos fora do ar: avisa e copia mesmo assim, e a tela sabe que faltou', async () => {
      const t = await cenario();
      const lead = await criarPessoa(t.dono);

      cliente.listarAnexos.mockRejectedValueOnce(new Error('queda'));
      await receber({ remetente: lead.email, para: [t.endereco], anexos: [anexo()] });

      expect(await emailsDe(t, lead.id)).toMatchObject([
        { anexos: [{ motivo: 'falha_ao_listar' }] },
      ]);

      expect(enviadosPara(t.emailResposta)).toHaveLength(1);
      expect(enviadosPara(t.emailResposta)[0].text).not.toContain('Anexos:');

      expect(JSON.stringify(await pedir(t.dono, 'GET', '/notificacoes'))).toContain(
        'crm.email_recebido',
      );

      await processar(new Date(Date.now() + 2 * 60_000));

      expect(await emailsDe(t, lead.id)).toMatchObject([
        { anexos: [{ nome: 'exame.pdf', disponivel: true }] },
      ]);

      expect(enviadosPara(t.emailResposta)).toHaveLength(1);
    });

    it('sem espaço é definitivo; falha em todas as tentativas vira motivo', async () => {
      const t = await cenario();
      const lead = await criarPessoa(t.dono);

      configurarArmazenamento({ config: { STORAGE_COTA_BYTES: 0 }, provedor });

      try {
        await receber({ remetente: lead.email, para: [t.endereco], anexos: [anexo()] });
      } finally {
        configurarArmazenamento({ config: {}, provedor });
      }

      const { id } = await receber({ remetente: lead.email, para: [t.endereco], anexos: [] });

      caixa.get(id).anexos = [anexo({ nome: 'nunca.pdf' })];
      await prisma.$executeRaw`UPDATE public.emails_entrada SET estado = 'pendente', tentativas = 6 WHERE provedor_id = ${id}`;
      cliente.baixarAnexo.mockRejectedValueOnce(new Error('queda'));
      await processar(new Date(Date.now() + 20 * 60_000));

      const [nunca, semEspaco] = await emailsDe(t, lead.id);

      expect(semEspaco.anexos).toMatchObject([{ disponivel: false, motivo: 'cota_estourada' }]);
      expect(nunca.anexos).toMatchObject([{ disponivel: false, motivo: 'falha_ao_baixar' }]);
    });

    it('OPERADOR sem o campo e-mail não abre o anexo nem é avisado: o aviso vai ao DONO', async () => {
      const t = await cenario();
      const operador = await criarUsuario(t.id, ROLES.OPERADOR);
      const lead = await criarPessoa(t.dono, { usuarioResponsavelId: operador.userId });
      const [campo] =
        await prisma.$queryRaw`SELECT id::text FROM modulo_crm.crm_field WHERE tenant_id = ${t.id}::uuid AND system_key = 'email'`;

      await receber({ remetente: lead.email, para: [t.endereco], anexos: [anexo()] });

      const [
        {
          anexos: [{ id }],
        },
      ] = await emailsDe(t, lead.id);

      expect((await chamar(operador, 'GET', `/crm/emails/anexos/${id}`)).statusCode).toBe(OK);

      await pedir(t.dono, 'PUT', '/crm/configuracoes/permissoes', {
        OPERADOR: { [campo.id]: 'hidden' },
      });

      expect((await chamar(operador, 'GET', `/crm/emails/anexos/${id}`)).statusCode).toBe(
        NOT_FOUND,
      );

      await receber({ remetente: lead.email, para: [t.endereco] });

      const avisos = async (ctx) =>
        (
          JSON.stringify(await pedir(ctx, 'GET', '/notificacoes')).match(/crm\.email_recebido/g) ??
          []
        ).length;

      expect(await avisos(operador)).toBe(1);
      expect(await avisos(t.dono)).toBe(1);
    });

    it('a purga da lixeira apaga os e-mails e não deixa arquivo solto', async () => {
      const t = await cenario();
      const lead = await criarPessoa(t.dono);

      await receber({ remetente: lead.email, para: [t.endereco], anexos: [anexo()] });
      await pedir(t.dono, 'DELETE', `/crm/leads/${lead.id}`);
      await purgarLixeira(t.id, new Date(Date.now() + 60_000));
      await manterEmails({ config, tenantIds: [t.id] });

      expect([...provedor.objetos.keys()].filter((chave) => chave.startsWith(t.id))).toEqual([]);
    });
  });

  describe('endereço', () => {
    it('é gerado do nome, trocável, e o antigo continua desta empresa', async () => {
      const [t, outro] = [await cenario(), await cenario()];
      const lead = await criarPessoa(t.dono);

      expect(t.endereco).toMatch(new RegExp(`^clinica-sao-joao-[0-9a-f]{6}@${DOMINIO}$`));

      const novo = `sorriso-${randomUUID().slice(0, 8)}`;
      const antigo = t.endereco.split('@')[0];

      expect(
        (await pedir(t.dono, 'PUT', '/crm/configuracoes/email', { endereco: novo.toUpperCase() }))
          .endereco,
      ).toBe(`${novo}@${DOMINIO}`);

      for (const endereco of [novo, antigo]) {
        expect(
          (await chamar(outro.dono, 'PUT', '/crm/configuracoes/email', { endereco })).statusCode,
        ).toBe(CONFLICT);
      }

      await receber({ remetente: lead.email, para: [t.endereco] });
      expect(await emailsDe(t, lead.id)).toHaveLength(1);

      expect(
        (await pedir(t.dono, 'PUT', '/crm/configuracoes/email', { endereco: antigo })).endereco,
      ).toBe(t.endereco);
    });

    it('empresa excluída: o endereço não passa para outra', async () => {
      const [t, outro] = [await cenario(), await cenario()];
      const endereco = t.endereco.split('@')[0];

      await prisma.tenant.delete({ where: { id: t.id } });
      enderecosOrfaos.push(endereco);

      expect(
        (await chamar(outro.dono, 'PUT', '/crm/configuracoes/email', { endereco })).statusCode,
      ).toBe(CONFLICT);

      await receber({ remetente: 'x@x.invalid', para: [t.endereco] });
      expect(await triagem(outro)).toEqual([]);
    });

    it('nome reservado ou inválido é 400; só o DONO troca; sem a flag, 403', async () => {
      const t = await cenario();
      const operador = await criarUsuario(t.id, ROLES.OPERADOR);

      for (const endereco of ['postmaster', 'suporte', 'a', '-abc', 'com espaço', 'a'.repeat(31)]) {
        expect(
          (await chamar(t.dono, 'PUT', '/crm/configuracoes/email', { endereco })).statusCode,
          endereco,
        ).toBe(BAD_REQUEST);
      }

      expect(
        (await chamar(operador, 'PUT', '/crm/configuracoes/email', { endereco: 'abc-def' }))
          .statusCode,
      ).toBe(FORBIDDEN);

      const semFlag = await cenario({ features: [] });

      expect((await chamar(semFlag.dono, 'GET', '/crm/configuracoes/email')).statusCode).toBe(
        FORBIDDEN,
      );
    });

    it('o e-mail para respostas não pode ser do domínio de entrada (laço)', async () => {
      const t = await cenario();

      expect(
        (await chamar(t.dono, 'PUT', '/crm/configuracoes/lembretes', { emailResposta: t.endereco }))
          .statusCode,
      ).toBe(BAD_REQUEST);
    });
  });

  describe('triagem', () => {
    it('só o DONO vê; ligar leva ao lead; descartar apaga; 30 dias apaga', async () => {
      const t = await cenario();
      const operador = await criarUsuario(t.id, ROLES.OPERADOR);
      const lead = await criarPessoa(t.dono);

      for (const assunto of ['ligar', 'descartar', 'velho', 'novo']) {
        await receber({ remetente: `${assunto}@x.invalid`, para: [t.endereco], assunto });
      }

      const itens = await triagem(t);
      const id = (assunto) => itens.find((item) => item.assunto === assunto).id;

      expect((await chamar(operador, 'GET', '/crm/emails/triagem')).statusCode).toBe(FORBIDDEN);

      expect(
        (await chamar(operador, 'DELETE', `/crm/emails/triagem/${id('ligar')}`)).statusCode,
      ).toBe(FORBIDDEN);

      await pedir(t.dono, 'POST', `/crm/emails/triagem/${id('ligar')}/vincular`, {
        leadId: lead.id,
      });

      expect(await emailsDe(t, lead.id)).toMatchObject([
        { assunto: 'ligar', outroRemetente: true },
      ]);

      expect(await ultimaInteracao(lead.id)).not.toBeNull();

      expect(
        (
          await chamar(t.dono, 'POST', `/crm/emails/triagem/${id('ligar')}/vincular`, {
            leadId: lead.id,
          })
        ).statusCode,
      ).toBe(NOT_FOUND);

      await pedir(t.dono, 'DELETE', `/crm/emails/triagem/${id('descartar')}`);
      await prisma.$executeRaw`UPDATE modulo_crm.crm_email SET created_at = ${new Date(Date.now() - 31 * DIA_MS)} WHERE id = ${id('velho')}::uuid`;
      await prisma.$executeRaw`UPDATE modulo_crm.crm_email SET created_at = ${new Date(Date.now() - 31 * DIA_MS)} WHERE lead_id = ${lead.id}::uuid`;
      await manterEmails({ config, tenantIds: [t.id] });

      expect((await triagem(t)).map((item) => item.assunto)).toEqual(['novo']);
      expect(await emailsDe(t, lead.id)).toHaveLength(1);
    });

    it('vários e-mails na triagem avisam o DONO uma vez por dia', async () => {
      const t = await cenario();

      await receber({ para: [t.endereco] });
      await receber({ para: [t.endereco] });

      const avisos = await pedir(t.dono, 'GET', '/notificacoes');

      expect(JSON.stringify(avisos).match(/crm\.email_triagem/g)).toHaveLength(1);
    });
  });

  describe('envio', () => {
    it('sai com o nome da empresa, na mesma conversa, e fica no lead', async () => {
      const t = await cenario();
      const operador = await criarUsuario(t.id, ROLES.OPERADOR);
      const lead = await criarPessoa(t.dono);
      const recebido = await receber({ remetente: lead.email, para: [t.endereco] });
      const [{ id: emRespostaA }] = await emailsDe(t, lead.id);

      const resposta = await enviar(operador, lead.id, {
        assunto: 'Re: Assunto',
        texto: '<b>Sexta</b> às 15h',
        emRespostaA,
      });

      expect(resposta.statusCode, resposta.body).toBe(CREATED);

      expect(resposta.json().data).toMatchObject({
        direcao: 'saida',
        estado: 'enviado',
        destinatario: lead.email,
        autor: { id: operador.userId },
        emRespostaA,
      });

      const [saiu] = enviadosPara(lead.email);

      expect(saiu.from).toEqual({ name: t.nome, address: 'matiz@smoke.invalid' });
      expect(saiu.headers['In-Reply-To']).toBe(recebido.messageId);
      expect(saiu.headers.References).toBe(recebido.messageId);
      expect(saiu.html).toContain('&lt;b&gt;Sexta&lt;/b&gt;');
      expect(saiu.html).not.toContain('descadastro');

      const historico = await pedir(
        t.dono,
        'GET',
        `/crm/leads/${lead.id}/historico?categorias=emails`,
      );

      expect(historico.itens.map((item) => item.tipo)).toEqual(['email_enviado', 'email_recebido']);
    });

    it('a mesma chave, até ao mesmo tempo, envia uma vez', async () => {
      const t = await cenario();
      const lead = await criarPessoa(t.dono);
      const chave = randomUUID();
      const respostas = await Promise.all([
        enviar(t.dono, lead.id, { chave }),
        enviar(t.dono, lead.id, { chave }),
      ]);

      expect(respostas.every(({ statusCode }) => [OK, CREATED].includes(statusCode))).toBe(true);
      expect(enviadosPara(lead.email)).toHaveLength(1);
      expect(await emailsDe(t, lead.id)).toHaveLength(1);
    });

    it('falha do SMTP fica registrada, não conta como interação; envio preso vira falha', async () => {
      const t = await cenario();
      const lead = await criarPessoa(t.dono);

      sendMail.mockRejectedValueOnce(new Error('550 segredo-do-servidor'));

      const resposta = await enviar(t.dono, lead.id);

      expect(resposta.statusCode).toBe(CREATED);
      expect(resposta.json().data).toMatchObject({ estado: 'falhou', motivo: 'erro_smtp' });
      expect(resposta.body).not.toContain('segredo-do-servidor');
      expect(await ultimaInteracao(lead.id)).toBeNull();

      await prisma.$executeRaw`
        UPDATE modulo_crm.crm_email SET estado = 'enviando', motivo = NULL, updated_at = now() - INTERVAL '10 minutes'
        WHERE lead_id = ${lead.id}::uuid
      `;

      await manterEmails({ config, tenantIds: [t.id] });

      expect(await emailsDe(t, lead.id)).toMatchObject([
        { estado: 'falhou', motivo: 'interrompido' },
      ]);
    });

    it('o limite do dia vale com envios ao mesmo tempo, e o MASTER muda com motivo', async () => {
      const t = await cenario();
      const lead = await criarPessoa(t.dono);
      const master = await criarUsuario(t.id, ROLES.MASTER);
      const rota = `/admin/tenants/${t.id}/limite-emails`;

      expect((await pedir(t.dono, 'GET', '/crm/configuracoes/email')).limiteDiario).toBe(200);

      expect(
        (await chamar(t.dono, 'PUT', rota, { limite: 2, motivo: 'Conta nova em teste' }))
          .statusCode,
      ).toBe(FORBIDDEN);

      expect((await chamar(master, 'PUT', rota, { limite: 2, motivo: 'curto' })).statusCode).toBe(
        BAD_REQUEST,
      );

      await pedir(master, 'PUT', rota, { limite: 2, motivo: 'Conta nova em teste' });

      const respostas = await Promise.all([1, 2, 3, 4].map(() => enviar(t.dono, lead.id)));

      expect(respostas.map(({ statusCode }) => statusCode).sort()).toEqual([201, 201, 429, 429]);
      expect(enviadosPara(lead.email)).toHaveLength(2);

      expect(await pedir(t.dono, 'GET', '/crm/configuracoes/email')).toMatchObject({
        limiteDiario: 2,
        enviadosHoje: 2,
      });

      const alteracoes = await pedir(master, 'GET', `/admin/tenants/${t.id}/alteracoes`);

      expect(alteracoes[0]).toMatchObject({ campo: 'limite_emails_dia', de: '200', para: '2' });

      await prisma.$executeRaw`UPDATE modulo_crm.crm_email SET created_at = now() - INTERVAL '25 hours' WHERE lead_id = ${lead.id}::uuid`;
      expect((await enviar(t.dono, lead.id)).statusCode).toBe(CREATED);
    });

    it('lead sem e-mail é 400, na lixeira 404, resposta a e-mail de outro lead 400', async () => {
      const t = await cenario();
      const semEmail = await criarPessoa(t.dono, { email: undefined, telefone: '11999998888' });
      const [lead, outro] = [await criarPessoa(t.dono), await criarPessoa(t.dono)];

      await receber({ remetente: outro.email, para: [t.endereco] });

      const [{ id: emRespostaA }] = await emailsDe(t, outro.id);

      expect((await enviar(t.dono, semEmail.id)).statusCode).toBe(BAD_REQUEST);
      expect((await enviar(t.dono, lead.id, { emRespostaA })).statusCode).toBe(BAD_REQUEST);
      await pedir(t.dono, 'DELETE', `/crm/leads/${lead.id}`);
      expect((await enviar(t.dono, lead.id)).statusCode).toBe(NOT_FOUND);
      expect(enviadosPara(lead.email)).toEqual([]);
    });

    it('o suporte lê o lead, mas não escreve, não vê a triagem nem troca o endereço', async () => {
      const t = await cenario();
      const plataforma = await cenario();
      const master = await criarUsuario(plataforma.id, ROLES.MASTER);
      const lead = await criarPessoa(t.dono);
      const { id } = await solicitarImpersonacao({
        tenantId: t.id,
        masterId: master.userId,
        motivo: 'Investigar um erro no e-mail',
        modo: MODO_IMPERSONACAO.ACAO,
        duracaoMinutos: 60,
      });

      await responderImpersonacao({ tenantId: t.id, id, donoId: t.dono.userId, aprovar: true });

      const { tenantContext, segundos } = await abrirSessao({ id, masterId: master.userId });
      const comoSuporte = (method, url, payload) =>
        app.inject({
          method,
          url,
          payload,
          headers: {
            authorization: `Bearer ${signImpersonationToken(app, tenantContext, segundos)}`,
          },
        });
      const mensagem = { chave: randomUUID(), assunto: 'Oi', texto: 'Oi' };

      expect((await comoSuporte('GET', `/crm/leads/${lead.id}/emails`)).statusCode).toBe(OK);

      for (const pedido of [
        ['POST', `/crm/leads/${lead.id}/emails`, mensagem],
        ['GET', '/crm/emails/triagem'],
        ['POST', `/crm/emails/triagem/${randomUUID()}/vincular`, { leadId: lead.id }],
        ['DELETE', `/crm/emails/triagem/${randomUUID()}`],
        ['PUT', '/crm/configuracoes/email', { endereco: 'do-suporte' }],
      ]) {
        const resposta = await comoSuporte(...pedido);

        expect(resposta.json().error?.code, resposta.body).toBe('IMPERSONACAO_ACAO_BLOQUEADA');
      }

      expect(enviadosPara(lead.email)).toEqual([]);
    });

    it('quem saiu dos lembretes ainda recebe, e a tela sabe para avisar', async () => {
      const t = await cenario();
      const lead = await criarPessoa(t.dono);

      await pedir(t.dono, 'PUT', `/crm/leads/${lead.id}`, { optOutEmail: true });

      expect(await pedir(t.dono, 'GET', `/crm/leads/${lead.id}/emails`)).toMatchObject({
        optOutEmail: true,
      });

      expect((await enviar(t.dono, lead.id)).statusCode).toBe(CREATED);
    });

    it('OPERADOR fora do pipeline é 404; papel sem o campo e-mail, BOT e outra empresa não acessam', async () => {
      const [t, outra] = [await cenario(), await cenario()];
      const operador = await criarUsuario(t.id, ROLES.OPERADOR);
      const [bot, master] = [
        await criarUsuario(t.id, ROLES.BOT),
        await criarUsuario(t.id, ROLES.MASTER),
      ];
      const pipeline = await pedir(
        t.dono,
        'POST',
        '/crm/configuracoes/pipelines',
        { nome: 'Diretoria', tipo: 'sales' },
        CREATED,
      );

      await pedir(t.dono, 'PUT', `/crm/configuracoes/pipelines/${pipeline.id}`, {
        visivelOperador: false,
      });

      const oculto = await criarPessoa(t.dono);

      await prisma.$executeRaw`UPDATE modulo_crm.crm_deal SET pipeline_id = ${pipeline.id}::uuid WHERE lead_id = ${oculto.id}::uuid`;

      const lead = await criarPessoa(t.dono);

      for (const [ctx, alvo, esperado] of [
        [operador, oculto, NOT_FOUND],
        [outra.dono, lead, NOT_FOUND],
      ]) {
        expect((await chamar(ctx, 'GET', `/crm/leads/${alvo.id}/emails`)).statusCode).toBe(
          esperado,
        );

        expect((await enviar(ctx, alvo.id)).statusCode).toBe(esperado);
      }

      expect([UNAUTHORIZED, FORBIDDEN]).toContain((await enviar(bot, lead.id)).statusCode);
      expect((await enviar(master, lead.id)).statusCode).toBe(FORBIDDEN);

      const [campo] =
        await prisma.$queryRaw`SELECT id::text FROM modulo_crm.crm_field WHERE tenant_id = ${t.id}::uuid AND system_key = 'email'`;

      await pedir(t.dono, 'PUT', '/crm/configuracoes/permissoes', {
        OPERADOR: { [campo.id]: 'hidden' },
      });

      expect((await chamar(operador, 'GET', `/crm/leads/${lead.id}/emails`)).statusCode).toBe(
        FORBIDDEN,
      );

      expect((await enviar(operador, lead.id)).statusCode).toBe(FORBIDDEN);
      expect(enviadosPara(lead.email)).toEqual([]);
    });
  });
});
