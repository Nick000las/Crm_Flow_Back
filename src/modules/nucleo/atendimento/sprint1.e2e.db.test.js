import { Buffer } from 'node:buffer';
import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { MODULES } from '#api/modules.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { registrarModulos } from '#core/registry/modules.js';
import { TenantManagement } from '#core/tenant/management.js';
import { invalidarAcessoModulo } from '#core/tenant/module-access.js';
import { ACOES_CRM, MODULO_CRM } from '#modules/nucleo/crm/constants.js';
import { salvarAcoesDoAssistente } from '#modules/nucleo/crm/services/acoes.service.js';
import { listarConfiguracaoCampos } from '#modules/nucleo/crm/services/configuracoes-campos.service.js';
import { salvarPermissoes } from '#modules/nucleo/crm/services/permissoes.service.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import { assinar, carregarFixture, PHONE_NUMBER_ID, WA_ID } from './__fixtures__/index.js';
import { responderMensagem } from './bot/services/orquestrador.service.js';
import {
  ATENDIMENTO_FEATURES,
  DEPENDENCIAS_DO_CRM,
  ESTADOS_DO_CANAL,
  MODULO_ATENDIMENTO,
} from './constants.js';
import { processarEnvio } from './envio/services/envio.service.js';
import { cifrarTokenDoCanal } from './services/canal-token.service.js';
import { processarEntrada } from './services/entrada.service.js';
import { definirTetoDeIA } from './services/uso-ia.service.js';
import { tratarStatusDeTemplate } from './templates/templates.publico.js';

/**
 * Roteiro de ponta a ponta da Sprint 1 (INT-B2, critério de saída: M1 a M4), um fluxo só, em
 * ordem, pelas rotas HTTP e pelos processadores que o worker chama. A fila, a Meta e o provedor
 * de IA são dublês: nada sai da máquina. O que depende da Meta ou de um número real (aprovação
 * de verdade do template, entrega no aparelho) não é provado aqui.
 *
 * GRAVA no banco de `DATABASE_URL` (tenant SMOKE, apagado no fim): só roda com
 * `CRM_DB_TESTS=1`.
 */

const filas = vi.hoisted(() => ({
  enfileirarEntradas: vi.fn(),
  enfileirarStatusDeTemplates: vi.fn(),
  enfileirarMidia: vi.fn(),
  enfileirarEnvio: vi.fn(),
  enfileirarTranscricao: vi.fn(),
  enfileirarRodadaDoBot: vi.fn(),
  encerrarFilas: vi.fn(),
}));

vi.mock('./adapters/filas.repository.js', () => filas);

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const LIMITE_ALEATORIO = 1_000_000_000;
const TAMANHO_DA_CHAVE = 32;
const BYTE_DA_CHAVE = 5;
const CHAVE_DE_TESTE = Buffer.alloc(TAMANHO_DA_CHAVE, BYTE_DA_CHAVE).toString('base64');
const SEGREDO = 'segredo-do-app-de-teste';
const ROTA_DO_WEBHOOK = '/webhooks/atendimento/whatsapp';
const TEXTO_DA_FIXTURE = 'Olá, quero saber o preço';
const GRAPH = 'https://graph.teste.invalid/v23.0';
const IA = 'https://ia.teste.invalid/v1';
const TETO_CENTAVOS = 1_000;
const TOKENS = 100;
const DIAS_DA_SEMANA = 7;
const DIGITOS_ALEATORIOS = 9;
const DIGITOS_DO_NUMERO = 8;
const MS_POR_SEGUNDO = 1000;
const MS_ENTRE_TENTATIVAS = 50;
const IDA_E_VOLTA = 2;
const ID_DO_TEMPLATE_NA_META = 777000111;
const RESPOSTA_DO_BOT = 'Atendemos das 9h às 18h.';
const RESPOSTA_DO_FAQ = 'Aceitamos pix e cartão.';
const NOME_DO_ASSISTENTE = 'Lia';
const INSTRUCAO = 'Sempre cumprimente pelo primeiro nome.';
const SEMANA = Array.from({ length: DIAS_DA_SEMANA }, (_, dia) => ({
  dia,
  intervalos: [{ inicio: '08:00', fim: '18:00' }],
}));

rodar('Sprint 1 do bot, ponta a ponta (INT-B2) (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const { Response } = globalThis;
  const prisma = getAdminClient();
  const tenantId = randomUUID();
  const donoId = randomUUID();
  const numeroDoCanal = `97${randomInt(LIMITE_ALEATORIO)}1`;
  const wabaId = `96${randomInt(LIMITE_ALEATORIO)}`;
  const waId = `55119${String(randomInt(LIMITE_ALEATORIO)).padStart(DIGITOS_ALEATORIOS, '0').slice(0, DIGITOS_DO_NUMERO)}`;
  /** O que saiu para a Meta e para a IA (dublês). */
  const meta = [];
  const ia = [];
  let app;
  let canalId = '';
  let conversaId = '';
  let templateId = '';
  let ultimoSegundo = 0;

  /**
   * O `timestamp` da Meta é em segundos e ordena as mensagens: duas no mesmo segundo teriam
   * ordem arbitrária, e o teste roda o bot sem o atraso que o worker usa para juntá-las.
   */
  async function segundoNovo() {
    while (Math.floor(Date.now() / MS_POR_SEGUNDO) <= ultimoSegundo) {
      await new Promise((resolver) => {
        globalThis.setTimeout(resolver, MS_ENTRE_TENTATIVAS);
      });
    }

    ultimoSegundo = Math.floor(Date.now() / MS_POR_SEGUNDO);

    return ultimoSegundo;
  }

  const json = (corpo) =>
    new Response(JSON.stringify(corpo), {
      status: HTTP_STATUS.OK,
      headers: { 'content-type': 'application/json' },
    });

  async function fetchFalso(url, opcoes = {}) {
    const corpo = typeof opcoes.body === 'string' ? JSON.parse(opcoes.body) : null;

    if (String(url).startsWith(IA)) {
      ia.push(corpo);

      return json({
        choices: [
          {
            message: {
              content: JSON.stringify({ decisao: 'responder', resposta: RESPOSTA_DO_BOT }),
            },
          },
        ],
        usage: { prompt_tokens: TOKENS, completion_tokens: TOKENS },
      });
    }

    if (!String(url).startsWith(GRAPH)) {
      throw new Error(`Chamada externa não prevista no teste: ${url}`);
    }

    if (String(url).endsWith('/message_templates')) {
      return json({ id: String(ID_DO_TEMPLATE_NA_META), status: 'PENDING' });
    }

    // Confirmação de leitura e "digitando" não são mensagem ao cliente.
    if (corpo?.status === 'read') {
      return json({ success: true });
    }

    meta.push(corpo);

    return json({ messages: [{ id: `wamid.SMOKE.S1.${randomUUID()}` }] });
  }

  async function chamar(method, url, payload, esperado = HTTP_STATUS.OK) {
    const resposta = await app.inject({
      method,
      url,
      payload,
      headers: {
        authorization: `Bearer ${app.jwt.access.sign({ tenantId, userId: donoId, role: ROLES.DONO })}`,
      },
    });

    expect(resposta.statusCode, `${method} ${url}: ${resposta.body}`).toBe(esperado);

    return JSON.parse(resposta.body).data;
  }

  /** Entrega assinada pela rota do webhook; devolve o que foi para a fila. */
  async function webhook(corpo, fila) {
    fila.mockClear();

    const resposta = await app.inject({
      method: 'POST',
      url: ROTA_DO_WEBHOOK,
      headers: {
        'content-type': 'application/json',
        'x-hub-signature-256': assinar(corpo, SEGREDO),
      },
      payload: corpo,
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(fila).toHaveBeenCalledTimes(1);

    return fila.mock.calls[0][0][0];
  }

  /** Mensagem do cliente: webhook, worker de entrada e o id que foi para a fila do bot. */
  async function clienteEscreve(texto) {
    const segundo = await segundoNovo();
    const bruto = carregarFixture('texto')
      .corpo.toString('utf8')
      .replaceAll(PHONE_NUMBER_ID, numeroDoCanal)
      .replaceAll(WA_ID, waId)
      .replaceAll(TEXTO_DA_FIXTURE, texto)
      .replaceAll('FICTICIO', randomUUID().slice(0, TAMANHO_SUFIXO))
      .replace(/"timestamp":\s*"\d+"/u, `"timestamp": "${segundo}"`);
    const value = await webhook(Buffer.from(bruto, 'utf8'), filas.enfileirarEntradas);

    filas.enfileirarRodadaDoBot.mockClear();
    expect(await processarEntrada(value, { agora: new Date() })).toMatchObject({ gravadas: 1 });

    return filas.enfileirarRodadaDoBot.mock.calls[0]?.[0];
  }

  /** O worker de envio sobre o que foi enfileirado, duas vezes (T2: o job repetido). */
  async function workerDeEnvio() {
    const jobs = filas.enfileirarEnvio.mock.calls.map(([job]) => job);

    filas.enfileirarEnvio.mockClear();

    for (const job of jobs) {
      await processarEnvio(job);
      await processarEnvio(job).catch(() => {});
    }

    return jobs.length;
  }

  const conversa = () => chamar('GET', `/atendimento/conversas/${conversaId}`);
  const base = () => `/atendimento/conversas/${conversaId}`;

  beforeAll(async () => {
    vi.stubEnv('CANAL_TOKEN_KEY', CHAVE_DE_TESTE);
    vi.stubEnv('WHATSAPP_GRAPH_URL', GRAPH);
    vi.stubEnv('IA_BASE_URL', IA);
    vi.stubEnv('IA_API_KEY', 'chave-de-ia-do-teste');
    vi.stubEnv('IA_MODELO', 'gpt-4o-mini');
    vi.stubEnv('JWT_SECRET', 'access-secret-with-at-least-32-characters');
    vi.stubEnv('JWT_REFRESH_SECRET', 'refresh-secret-with-at-least-32-characters');
    vi.stubGlobal('fetch', fetchFalso);

    for (const nivel of ['info', 'warn', 'error']) {
      vi.spyOn(console, nivel).mockImplementation(() => {});
    }

    for (const fila of Object.values(filas)) {
      fila.mockResolvedValue(undefined);
    }

    registrarModulos(MODULES);

    await prisma.tenant.create({
      data: {
        id: tenantId,
        nome: 'SMOKE sprint1 e2e',
        subdomain: `smoke-s1-${tenantId.slice(0, TAMANHO_SUFIXO)}`,
      },
    });

    await prisma.usuario.create({
      data: {
        id: donoId,
        tenantId,
        nome: 'Dona',
        email: `smoke-${donoId}@smoke.test`,
        role: ROLES.DONO,
        ativo: true,
      },
    });

    await prisma.tenantModule.createMany({
      data: [MODULO_CRM, MODULO_ATENDIMENTO].map((moduleKey) => ({ tenantId, moduleKey })),
    });

    await invalidarAcessoModulo(tenantId);

    await TenantManagement.atualizarFeaturesTenant(tenantId, [
      DEPENDENCIAS_DO_CRM.FEATURE_ASSISTENTE,
      ...Object.values(ATENDIMENTO_FEATURES),
    ]);

    for (const modulo of MODULES.filter((item) => typeof item.reconciliar === 'function')) {
      await modulo.reconciliar?.(tenantId);
    }

    await definirTetoDeIA({ tenantId, tetoCentavos: TETO_CENTAVOS, usuarioId: donoId });

    await salvarAcoesDoAssistente(tenantId, {
      [ACOES_CRM.PESSOA_CRIAR]: true,
      [ACOES_CRM.PESSOA_LER]: true,
      [ACOES_CRM.PESSOA_EDITAR]: true,
    });

    const campos = await listarConfiguracaoCampos(tenantId);

    await salvarPermissoes(tenantId, {
      // O bot só coleta campo liberado para edição (CFG-05).
      BOT: Object.fromEntries(
        campos.filter(({ chave }) => chave === 'nome').map((c) => [c.id, 'edit']),
      ),
    });

    [{ id: canalId }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.canais
        (tenant_id, tipo, nome, phone_number_id, waba_id, estado, token_cifrado)
      VALUES (${tenantId}::uuid, 'whatsapp', 'Canal de teste', ${numeroDoCanal}, ${wabaId},
              ${ESTADOS_DO_CANAL.ATIVO}, ${cifrarTokenDoCanal('EAAG-token-de-teste-0001')})
      RETURNING id::text
    `;

    app = await buildApp({
      config: loadEnv({
        NODE_ENV: 'test',
        JWT_SECRET: 'access-secret-with-at-least-32-characters',
        JWT_REFRESH_SECRET: 'refresh-secret-with-at-least-32-characters',
        WHATSAPP_APP_SECRET: SEGREDO,
        WHATSAPP_VERIFY_TOKEN: 'token-de-verificacao-de-teste',
      }),
      logger: false,
    });
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await prisma.$executeRaw`DELETE FROM modulo_atendimento.uso_ia WHERE tenant_id = ${tenantId}::uuid`;
    await prisma.$executeRaw`DELETE FROM modulo_atendimento.conversas WHERE tenant_id = ${tenantId}::uuid`;
    await prisma.$executeRaw`DELETE FROM modulo_atendimento.contatos_canal WHERE tenant_id = ${tenantId}::uuid`;
    await prisma.$executeRaw`DELETE FROM modulo_crm.crm_event WHERE tenant_id = ${tenantId}::uuid`;
    await prisma.$executeRaw`DELETE FROM modulo_crm.leads WHERE tenant_id = ${tenantId}::uuid`;
    await prisma.tenant.deleteMany({ where: { id: tenantId } });
    await app?.close();
    await encerrarCache();
  });

  it('M4: o dono configura tom, instruções, FAQ, horário e campos', async () => {
    await chamar('PUT', '/atendimento/configuracao/persona', {
      nomeAssistente: NOME_DO_ASSISTENTE,
      tom: (await chamar('GET', '/atendimento/configuracao/persona')).tom,
    });

    await chamar('PUT', '/atendimento/configuracao/instrucoes', { instrucoes: INSTRUCAO });

    await chamar(
      'POST',
      '/atendimento/conhecimento/faq',
      { pergunta: 'Como posso pagar?', resposta: RESPOSTA_DO_FAQ },
      HTTP_STATUS.CREATED,
    );

    await chamar('PUT', '/atendimento/configuracao/horario', { semana: SEMANA });

    await chamar('PUT', '/atendimento/configuracao/campos', {
      campos: [{ chave: 'nome', obrigatorio: true }],
    });

    await chamar('PUT', '/atendimento/configuracao/bot', { ligado: true });
    await chamar('PUT', `/atendimento/configuracao/bot/canais/${canalId}`, { ligado: true });
  });

  it('M4: o simulador responde com o que foi configurado, sem chamar a Meta', async () => {
    const resultado = await chamar('POST', '/atendimento/simulador', {
      historico: [{ direcao: 'entrada', texto: 'Como posso pagar?' }],
    });

    expect(JSON.stringify(resultado)).toContain(RESPOSTA_DO_BOT);

    const prompt = JSON.stringify(ia.at(-1).messages);

    for (const trecho of [NOME_DO_ASSISTENTE, INSTRUCAO, RESPOSTA_DO_FAQ]) {
      expect(prompt).toContain(trecho);
    }

    expect(meta).toHaveLength(0);
  });

  it('M1: a mensagem chega no inbox com a pessoa criada e ligada; a equipe responde', async () => {
    await clienteEscreve('Oi, tudo bem?');

    const { itens } = await chamar('GET', '/atendimento/conversas?escopo=todas');

    expect(itens).toHaveLength(1);
    conversaId = itens[0].id;

    const [linha] = await prisma.$queryRaw`
      SELECT c.lead_id::text AS "leadId", c.modo_ia AS "modoIa", l.id IS NOT NULL AS existe
      FROM modulo_atendimento.conversas c LEFT JOIN modulo_crm.leads l ON l.id = c.lead_id
      WHERE c.id = ${conversaId}::uuid
    `;

    expect(linha).toMatchObject({ leadId: expect.any(String), existe: true, modoIa: 'shadow' });

    await chamar(
      'POST',
      `${base()}/mensagens`,
      { tipo: 'texto', texto: 'Olá! Já te ajudo.' },
      HTTP_STATUS.CREATED,
    );

    expect(await workerDeEnvio()).toBe(1);
    expect(meta).toHaveLength(1);
    expect((await chamar('GET', `${base()}/mensagens`)).itens).toHaveLength(IDA_E_VOLTA);
  });

  it('M2: com humano na conversa o bot fica calado (T6)', async () => {
    const job = await clienteEscreve('Qual o horário?');
    const antes = ia.length;

    expect(await responderMensagem(job)).toMatchObject({
      resultado: 'ignorada',
      motivo: 'conversa_com_humano',
    });

    expect(ia).toHaveLength(antes);
  });

  it('M2: devolvido ao bot, em sombra ele só deixa o rascunho; aprovado, sai uma vez', async () => {
    await chamar('POST', `${base()}/bot/devolver`, {});

    const job = await clienteEscreve('Vocês abrem que horas?');

    meta.length = 0;

    expect(await responderMensagem(job)).toMatchObject({
      resultado: 'concluida',
      entrega: 'rascunho',
    });

    // Reprocessar o mesmo job não abre outra rodada.
    expect(await responderMensagem(job)).toMatchObject({ resultado: 'ignorada' });
    expect(await workerDeEnvio()).toBe(0);
    expect(meta).toHaveLength(0);

    const lido = await chamar('GET', `${base()}/rascunho`);
    const rascunho = lido.rascunho ?? lido;

    expect(rascunho.texto).toContain(RESPOSTA_DO_BOT);

    await chamar('POST', `${base()}/rascunhos/${rascunho.id}/aprovar`, {});
    expect(await workerDeEnvio()).toBe(1);
    expect(meta).toHaveLength(1);
    expect(JSON.stringify(meta[0])).toContain(RESPOSTA_DO_BOT);
  });

  it('M2: pedido de atendente transborda e o bot cala', async () => {
    const pedido = await clienteEscreve('Quero falar com um atendente');
    const antes = ia.length;

    meta.length = 0;
    expect(await responderMensagem(pedido)).toMatchObject({ decisao: 'transbordar' });
    expect(ia).toHaveLength(antes);
    await workerDeEnvio();
    // No máximo uma mensagem ao cliente por transbordo.
    expect(meta.length).toBeLessThanOrEqual(1);

    const depois = await clienteEscreve('Alô?');

    expect(await responderMensagem(depois)).toMatchObject({
      resultado: 'ignorada',
      motivo: 'conversa_com_humano',
    });
  });

  it('M3: template enviado à Meta e aprovado pelo webhook (dublê)', async () => {
    const criado = await chamar(
      'POST',
      '/atendimento/templates',
      { canalId, nome: 'retorno_s1', categoria: 'utility', corpo: 'Podemos continuar?' },
      HTTP_STATUS.CREATED,
    );

    templateId = criado.id;

    const enviado = await chamar('POST', `/atendimento/templates/${templateId}/enviar`);

    expect(enviado.estado).toBe('em_aprovacao');

    const corpo = Buffer.from(
      JSON.stringify({
        object: 'whatsapp_business_account',
        entry: [
          {
            id: wabaId,
            time: Math.floor(Date.now() / MS_POR_SEGUNDO),
            changes: [
              {
                field: 'message_template_status_update',
                value: {
                  event: 'APPROVED',
                  message_template_id: ID_DO_TEMPLATE_NA_META,
                  message_template_name: 'retorno_s1',
                  message_template_language: 'pt_BR',
                },
              },
            ],
          },
        ],
      }),
      'utf8',
    );
    const item = await webhook(corpo, filas.enfileirarStatusDeTemplates);

    expect(await tratarStatusDeTemplate(item)).toEqual({ atualizado: true });
    expect((await chamar('GET', `/atendimento/templates/${templateId}`)).estado).toBe('aprovado');
  });

  it('M3: fora da janela, o texto livre é recusado e o template aprovado sai pelo inbox', async () => {
    await prisma.$executeRaw`
      UPDATE modulo_atendimento.conversas SET janela_24h_expira_em = now() - interval '1 hour'
      WHERE id = ${conversaId}::uuid
    `;

    meta.length = 0;

    const recusa = await app.inject({
      method: 'POST',
      url: `${base()}/mensagens`,
      payload: { tipo: 'texto', texto: 'Ainda por aí?' },
      headers: {
        authorization: `Bearer ${app.jwt.access.sign({ tenantId, userId: donoId, role: ROLES.DONO })}`,
      },
    });

    expect(recusa.statusCode).toBeGreaterThanOrEqual(HTTP_STATUS.BAD_REQUEST);
    expect(recusa.statusCode).toBeLessThan(HTTP_STATUS.INTERNAL_SERVER_ERROR);

    await chamar('POST', `${base()}/templates/${templateId}/enviar`, {}, HTTP_STATUS.CREATED);
    await workerDeEnvio();
    expect(meta).toHaveLength(1);
    expect(meta[0]).toMatchObject({ type: 'template', template: { name: 'retorno_s1' } });
    expect(await conversa()).toBeTruthy();
  });
});
