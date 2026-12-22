import { Buffer } from 'node:buffer';
import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { encerrarCache } from '#core/cache/cache.js';
import { WHATSAPP_GRAPH_URL_PADRAO } from '#core/config/env.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { invalidarFeatures } from '#core/tenant/feature-flags.js';
import { invalidarAcessoModulo } from '#core/tenant/module-access.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { ATENDIMENTO_FEATURES, ESTADOS_DO_CANAL, MODULO_ATENDIMENTO } from './constants.js';
import { MENSAGENS_DA_POSSE } from './posse/constants.js';
import { decifrarTokenDoCanal } from './services/canal-token.service.js';

/**
 * Cadastro de canais (B6, parte 2) pelas rotas, contra o Postgres: papéis,
 * flag, RLS, número único no banco inteiro e o token cifrado.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda
 * com `CRM_DB_TESTS=1`. Exige a 0070.
 *
 * A Graph da Meta (posse do número, R-30) é simulada trocando `globalThis.fetch`
 * só para o host de `WHATSAPP_GRAPH_URL`: nenhuma chamada sai para a rede.
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const URL = '/atendimento/canais';
const TAMANHO_DA_CHAVE = 32;
const BYTE_DA_CHAVE = 9;
const CHAVE_DE_TESTE = Buffer.alloc(TAMANHO_DA_CHAVE, BYTE_DA_CHAVE).toString('base64');
const TOKEN = 'EAAG-token-de-teste-do-canal-0001';
const OUTRO_TOKEN = 'EAAG-token-de-teste-do-canal-0002';
const LIMITE_ALEATORIO = 1_000_000_000;
const TOKEN_DE_OUTRA_EMPRESA = 'EAAG-token-de-teste-do-canal-0003';
const UMA_LINHA = 1;
const NENHUMA_LINHA = 0;
const WABA_A = '123456789';
const WABA_DE_OUTRA_EMPRESA = '987654321';
const EXIBICAO_DA_META = '+55 11 4000-0001';
const CODIGO_META_PERMISSAO = 200;
const CODIGO_META_PARAMETRO = 100;

/** Número da Meta fictício, só dígitos e único por chamada. */
const numeroNovo = () => `99${Date.now()}${randomInt(LIMITE_ALEATORIO)}`;

/**
 * Graph falsa: cada token enxerga só os números listados; cada WABA tem os seus. `fora` simula
 * a Meta fora do ar (500). Guarda os caminhos chamados, para conferir quando a Meta é chamada.
 */
function criarGraphFalsa() {
  const graph = {
    fora: false,
    /** @type {Map<string, string[]>} */
    tokens: new Map(),
    /** @type {Map<string, string[]>} */
    wabas: new Map(),
    /** @type {string[]} */
    chamadas: [],
  };
  const host = new globalThis.URL(process.env.WHATSAPP_GRAPH_URL || WHATSAPP_GRAPH_URL_PADRAO).host;
  const fetchDeVerdade = globalThis.fetch;
  const json = (status, corpo) =>
    new globalThis.Response(JSON.stringify(corpo), {
      status,
      headers: { 'content-type': 'application/json' },
    });

  graph.fetch = async (url, opcoes) => {
    const endereco = new globalThis.URL(String(url));

    if (endereco.host !== host) {
      return fetchDeVerdade(url, opcoes);
    }

    graph.chamadas.push(endereco.pathname);

    if (graph.fora) {
      return json(HTTP_STATUS.INTERNAL_SERVER_ERROR, {});
    }

    const token = String(opcoes?.headers?.authorization ?? '').replace('Bearer ', '');
    const visiveis = graph.tokens.get(token) ?? [];
    const [, , id, lista] = endereco.pathname.split('/');

    if (lista === 'phone_numbers') {
      const numeros = graph.wabas.get(id);

      return numeros && numeros.some((numero) => visiveis.includes(numero))
        ? json(HTTP_STATUS.OK, { data: numeros.map((numero) => ({ id: numero })) })
        : json(HTTP_STATUS.FORBIDDEN, {
            error: { code: CODIGO_META_PERMISSAO, message: 'sem acesso' },
          });
    }

    return visiveis.includes(id)
      ? json(HTTP_STATUS.OK, { id, display_phone_number: EXIBICAO_DA_META, verified_name: 'X' })
      : json(HTTP_STATUS.BAD_REQUEST, {
          error: { code: CODIGO_META_PARAMETRO, message: 'objeto de terceiro' },
        });
  };

  return graph;
}

rodar('Cadastro de canais (B6) no banco (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const graph = criarGraphFalsa();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const donoA = randomUUID();
  const masterA = randomUUID();
  const operadorA = randomUUID();
  const donoB = randomUUID();
  const numeroA = numeroNovo();
  const numeroA2 = numeroNovo();
  let app;
  let canalA = '';
  let canalB = '';

  /** @param {string} tenantId @param {string} userId @param {string} role */
  const tokenDe = (tenantId, userId, role) => app.jwt.access.sign({ tenantId, userId, role });

  /**
   * @param {string} method @param {string} url @param {unknown} payload
   * @param {string} tenantId @param {string} userId @param {string} [role]
   */
  async function chamar(method, url, payload, tenantId, userId, role = ROLES.DONO) {
    const resposta = await app.inject({
      method,
      url,
      payload,
      headers: { authorization: `Bearer ${tokenDe(tenantId, userId, role)}` },
    });
    const corpo = resposta.body ? JSON.parse(resposta.body) : null;

    return { status: resposta.statusCode, corpo, dados: corpo?.data, bruto: resposta.body };
  }

  const comoDonoA = (method, url, payload) => chamar(method, url, payload, tenantA, donoA);
  const comoDonoB = (method, url, payload) => chamar(method, url, payload, tenantB, donoB);

  /** @param {string} tenantId @param {string} canalId */
  const lerLinha = async (tenantId, canalId) =>
    (
      await prisma.$queryRaw`
        SELECT estado, token_cifrado AS "tokenCifrado", phone_number_id AS "phoneNumberId"
        FROM modulo_atendimento.canais
        WHERE tenant_id = ${tenantId}::uuid AND id = ${canalId}::uuid
      `
    )[0];

  /** @param {string} tenantId */
  const criarTenant = async (tenantId, nome) => {
    await prisma.tenant.create({
      data: { id: tenantId, nome, subdomain: `smoke-canal-${tenantId.slice(0, TAMANHO_SUFIXO)}` },
    });

    await prisma.tenantModule.create({ data: { tenantId, moduleKey: MODULO_ATENDIMENTO } });

    await prisma.tenantModuleFeature.create({
      data: {
        tenantId,
        moduleKey: MODULO_ATENDIMENTO,
        featureKey: ATENDIMENTO_FEATURES.CANAL_WHATSAPP,
      },
    });

    await invalidarFeatures(tenantId);
    await invalidarAcessoModulo(tenantId);
  };

  beforeAll(async () => {
    vi.stubEnv('CANAL_TOKEN_KEY', CHAVE_DE_TESTE);
    // O serviço de posse lê a URL da Graph por `loadEnv()`, que valida o ambiente inteiro, e o CI
    // usa segredos JWT curtos demais para essa validação. Só o teste ganha segredos válidos.
    vi.stubEnv('JWT_SECRET', 'local-test-secret-access-only-0123456789');
    vi.stubEnv('JWT_REFRESH_SECRET', 'local-test-secret-refresh-only-0123456789');
    vi.stubGlobal('fetch', graph.fetch);
    // Os dois tokens do A enxergam os números do A; o da outra empresa só o seu.
    graph.tokens.set(TOKEN, [numeroA, numeroA2]);
    graph.tokens.set(OUTRO_TOKEN, [numeroA, numeroA2]);
    graph.wabas.set(WABA_A, [numeroA, numeroA2]);
    await criarTenant(tenantA, 'SMOKE canais A');
    await criarTenant(tenantB, 'SMOKE canais B');

    await prisma.usuario.createMany({
      data: [
        { id: donoA, tenantId: tenantA, role: ROLES.DONO },
        { id: masterA, tenantId: tenantA, role: ROLES.MASTER },
        { id: operadorA, tenantId: tenantA, role: ROLES.OPERADOR },
        { id: donoB, tenantId: tenantB, role: ROLES.DONO },
      ].map(({ id, tenantId, role }) => ({
        id,
        tenantId,
        nome: 'Usuário',
        email: `${id}@smoke.test`,
        senhaHash: 'test',
        role,
      })),
    });

    app = await buildApp({
      config: {
        APP_NAME: 'crm-canais',
        NODE_ENV: 'test',
        CORS_ORIGIN: '*',
        JWT_SECRET: 'local-test-secret-access-only',
        JWT_REFRESH_SECRET: 'local-test-secret-refresh-only',
      },
    });
  });

  afterAll(async () => {
    // Apaga o tenant: os canais e o resto vão em cascata.
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });

    const restantes = await prisma.tenant.count({ where: { id: { in: [tenantA, tenantB] } } });

    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    await app?.close();
    await encerrarCache();
    expect(restantes).toBe(NENHUMA_LINHA);
  });

  it('1. DONO cadastra um canal inativo sem token e a resposta não traz segredo', async () => {
    const resposta = await comoDonoA('POST', URL, {
      nome: 'Vendas',
      phoneNumberId: numeroA,
      numeroExibicao: '+55 11 99999-0000',
      wabaId: WABA_A,
    });

    expect(resposta.status, resposta.bruto).toBe(HTTP_STATUS.CREATED);

    expect(resposta.dados).toMatchObject({
      tipo: 'whatsapp',
      nome: 'Vendas',
      numeroExibicao: '+55 11 99999-0000',
      phoneNumberId: numeroA,
      wabaId: WABA_A,
      estado: ESTADOS_DO_CANAL.INATIVO,
      tokenConfigurado: false,
    });

    expect(Object.keys(resposta.dados).sort()).toEqual(
      [
        'atualizadoEm',
        'criadoEm',
        'estado',
        'filaId',
        'id',
        'nome',
        'numeroExibicao',
        'phoneNumberId',
        'tipo',
        'tokenConfigurado',
        'wabaId',
      ].sort(),
    );

    canalA = resposta.dados.id;
  });

  it('2. o token fica cifrado no banco, decifra de volta e nunca aparece na API', async () => {
    const resposta = await comoDonoA('PUT', `${URL}/${canalA}`, { token: TOKEN });

    expect(resposta.status, resposta.bruto).toBe(HTTP_STATUS.OK);
    expect(resposta.dados.tokenConfigurado).toBe(true);
    expect(resposta.bruto).not.toContain(TOKEN);

    const linha = await lerLinha(tenantA, canalA);

    expect(linha.tokenCifrado).toBeTruthy();
    expect(linha.tokenCifrado).not.toContain(TOKEN);
    expect(decifrarTokenDoCanal(linha.tokenCifrado)).toBe(TOKEN);

    const lista = await comoDonoA('GET', URL);

    expect(lista.bruto).not.toContain(linha.tokenCifrado);
    expect(lista.bruto).not.toContain(TOKEN);
  });

  it('3. ativa com o token gravado; trocar o token mantém ativo', async () => {
    const ativo = await comoDonoA('PUT', `${URL}/${canalA}`, { estado: 'ativo' });

    expect(ativo.status, ativo.bruto).toBe(HTTP_STATUS.OK);
    expect(ativo.dados.estado).toBe(ESTADOS_DO_CANAL.ATIVO);

    const antes = (await lerLinha(tenantA, canalA)).tokenCifrado;
    const trocado = await comoDonoA('PUT', `${URL}/${canalA}`, { token: OUTRO_TOKEN });

    expect(trocado.status, trocado.bruto).toBe(HTTP_STATUS.OK);

    const depois = (await lerLinha(tenantA, canalA)).tokenCifrado;

    expect(depois).not.toBe(antes);
    expect(decifrarTokenDoCanal(depois)).toBe(OUTRO_TOKEN);
  });

  it('4. apagar o token de canal ativo é recusado; desativando junto, funciona', async () => {
    const recusado = await comoDonoA('PUT', `${URL}/${canalA}`, { token: null });

    expect(recusado.status).toBe(HTTP_STATUS.BAD_REQUEST);

    expect(recusado.corpo.error.fields.token).toEqual([
      'Desative o canal antes de remover o token.',
    ]);

    expect((await lerLinha(tenantA, canalA)).tokenCifrado).toBeTruthy();

    const feito = await comoDonoA('PUT', `${URL}/${canalA}`, { token: null, estado: 'inativo' });

    expect(feito.status, feito.bruto).toBe(HTTP_STATUS.OK);
    expect(feito.dados).toMatchObject({ tokenConfigurado: false, estado: 'inativo' });
    expect((await lerLinha(tenantA, canalA)).tokenCifrado).toBeNull();
  });

  it('5. ativar sem token (no banco e no corpo) é recusado, no POST e no PUT', async () => {
    const put = await comoDonoA('PUT', `${URL}/${canalA}`, { estado: 'ativo' });

    expect(put.status).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(put.corpo.error.fields).toHaveProperty('estado');

    const post = await comoDonoA('POST', URL, {
      nome: 'Sem token',
      phoneNumberId: numeroNovo(),
      estado: 'ativo',
    });

    expect(post.status).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(post.corpo.error.fields).toHaveProperty('estado');
    expect((await lerLinha(tenantA, canalA)).estado).toBe(ESTADOS_DO_CANAL.INATIVO);
  });

  it('6. cria já ativo com token e WABA conferidos; MASTER também cadastra', async () => {
    const semWaba = await comoDonoA('POST', URL, {
      nome: 'Sem WABA',
      phoneNumberId: numeroNovo(),
      token: TOKEN,
      estado: 'ativo',
    });

    expect(semWaba.status).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(semWaba.corpo.error.fields.wabaId).toEqual([MENSAGENS_DA_POSSE.WABA_PARA_ATIVAR]);

    const resposta = await chamar(
      'POST',
      URL,
      { nome: 'Suporte', phoneNumberId: numeroA2, wabaId: WABA_A, token: TOKEN, estado: 'ativo' },
      tenantA,
      masterA,
      ROLES.MASTER,
    );

    expect(resposta.status, resposta.bruto).toBe(HTTP_STATUS.CREATED);

    // Sem número de exibição digitado, fica o que a Meta mostrou.
    expect(resposta.dados).toMatchObject({
      estado: 'ativo',
      tokenConfigurado: true,
      numeroExibicao: EXIBICAO_DA_META,
    });
  });

  it('7. o phoneNumberId pode mudar; número já usado em qualquer tenant é 409 sem pista', async () => {
    const outro = await comoDonoB('POST', URL, { nome: 'Do B', phoneNumberId: numeroNovo() });

    expect(outro.status, outro.bruto).toBe(HTTP_STATUS.CREATED);
    canalB = outro.dados.id;

    const numeroDoB = outro.dados.phoneNumberId;

    // Cadastrar no A o número que é do B.
    const repetidoNoPost = await comoDonoA('POST', URL, {
      nome: 'Cópia',
      phoneNumberId: numeroDoB,
    });

    expect(repetidoNoPost.status).toBe(HTTP_STATUS.CONFLICT);
    expect(repetidoNoPost.corpo.error.code).toBe(ERROR_CODES.RESOURCE_CONFLICT);
    expect(repetidoNoPost.corpo.error.message).toBe('Este número já está cadastrado.');
    expect(repetidoNoPost.bruto).not.toContain(tenantB);
    expect(repetidoNoPost.bruto).not.toContain('SMOKE');

    // Trocar o número de um canal do A para o do B (PUT) e para o do próprio A.
    const repetidoNoPut = await comoDonoA('PUT', `${URL}/${canalA}`, { phoneNumberId: numeroDoB });

    expect(repetidoNoPut.status).toBe(HTTP_STATUS.CONFLICT);

    const entreOsDoA = await comoDonoA('PUT', `${URL}/${canalA}`, { phoneNumberId: numeroA2 });

    expect(entreOsDoA.status).toBe(HTTP_STATUS.CONFLICT);
    expect((await lerLinha(tenantA, canalA)).phoneNumberId).toBe(numeroA);

    // Um número livre pode ser trocado, e depois o antigo fica livre.
    const novoNumero = numeroNovo();
    const trocado = await comoDonoA('PUT', `${URL}/${canalA}`, { phoneNumberId: novoNumero });

    expect(trocado.status, trocado.bruto).toBe(HTTP_STATUS.OK);
    expect(trocado.dados.phoneNumberId).toBe(novoNumero);

    const reusado = await comoDonoB('POST', URL, { nome: 'Reuso', phoneNumberId: numeroA });

    expect(reusado.status, reusado.bruto).toBe(HTTP_STATUS.CREATED);
  });

  it('8. tenant A nunca vê nem altera canal do B (RLS e filtro)', async () => {
    const lista = await comoDonoA('GET', URL);

    expect(lista.status).toBe(HTTP_STATUS.OK);
    expect(lista.dados.map((canal) => canal.id)).not.toContain(canalB);
    expect(lista.dados.length).toBeGreaterThanOrEqual(UMA_LINHA);

    const mexer = await comoDonoA('PUT', `${URL}/${canalB}`, { nome: 'Invasão' });

    expect(mexer.status).toBe(HTTP_STATUS.NOT_FOUND);
    expect((await lerLinha(tenantB, canalB)).estado).toBe(ESTADOS_DO_CANAL.INATIVO);

    const inexistente = await comoDonoA('PUT', `${URL}/${randomUUID()}`, { nome: 'x' });

    expect(inexistente.status).toBe(HTTP_STATUS.NOT_FOUND);

    const listaB = await comoDonoB('GET', URL);

    expect(listaB.dados.map((canal) => canal.id)).not.toContain(canalA);
  });

  it('9. OPERADOR recebe 403 em tudo; flag desligada recebe 403 FEATURE_NOT_ENABLED', async () => {
    for (const [method, url] of [
      ['GET', URL],
      ['POST', URL],
      ['PUT', `${URL}/${canalA}`],
    ]) {
      const resposta = await chamar(
        method,
        url,
        { nome: 'x', phoneNumberId: numeroNovo() },
        tenantA,
        operadorA,
        ROLES.OPERADOR,
      );

      expect(resposta.status, `${method} ${url}`).toBe(HTTP_STATUS.FORBIDDEN);
      expect(resposta.corpo.error.code).toBe(ERROR_CODES.FORBIDDEN);
    }

    await prisma.tenantModuleFeature.deleteMany({ where: { tenantId: tenantB } });
    await invalidarFeatures(tenantB);

    const semFlag = await comoDonoB('GET', URL);

    expect(semFlag.status).toBe(HTTP_STATUS.FORBIDDEN);
    expect(semFlag.corpo.error.code).toBe(ERROR_CODES.FEATURE_NOT_ENABLED);
  });

  it('10. canal em `erro` mantém o estado numa edição sem estado; só o sistema o grava', async () => {
    await prisma.$executeRaw`
      UPDATE modulo_atendimento.canais SET estado = 'erro'
      WHERE tenant_id = ${tenantA}::uuid AND id = ${canalA}::uuid
    `;

    const editado = await comoDonoA('PUT', `${URL}/${canalA}`, { nome: 'Renomeado' });

    expect(editado.status, editado.bruto).toBe(HTTP_STATUS.OK);
    expect(editado.dados).toMatchObject({ nome: 'Renomeado', estado: ESTADOS_DO_CANAL.ERRO });

    const pedido = await comoDonoA('PUT', `${URL}/${canalA}`, { estado: 'erro' });

    expect(pedido.status).toBe(HTTP_STATUS.BAD_REQUEST);
  });

  it('11. campos opcionais limpam com null e o updatedAt avança', async () => {
    const antes = await comoDonoA('GET', URL);
    const canal = antes.dados.find((item) => item.id === canalA);
    const limpo = await comoDonoA('PUT', `${URL}/${canalA}`, {
      numeroExibicao: null,
      wabaId: null,
    });

    expect(limpo.status, limpo.bruto).toBe(HTTP_STATUS.OK);
    expect(limpo.dados).toMatchObject({ numeroExibicao: null, wabaId: null });

    expect(new Date(limpo.dados.atualizadoEm).getTime()).toBeGreaterThanOrEqual(
      new Date(canal.atualizadoEm).getTime(),
    );
  });

  it('12. sem CANAL_TOKEN_KEY, gravar token dá 503 e nada é gravado', async () => {
    vi.stubEnv('CANAL_TOKEN_KEY', '');

    try {
      const resposta = await comoDonoA('POST', URL, {
        nome: 'Sem chave',
        phoneNumberId: numeroNovo(),
        token: TOKEN,
      });

      expect(resposta.status).toBe(HTTP_STATUS.SERVICE_UNAVAILABLE);
    } finally {
      vi.stubEnv('CANAL_TOKEN_KEY', CHAVE_DE_TESTE);
    }

    const nomes = (await comoDonoA('GET', URL)).dados.map((canal) => canal.nome);

    expect(nomes).not.toContain('Sem chave');
  });

  it('13. token que não enxerga o número: 400 em fields.token, nada gravado, token fora da resposta', async () => {
    const numero = numeroNovo();
    const resposta = await comoDonoA('POST', URL, {
      nome: 'Alheio',
      phoneNumberId: numero,
      wabaId: WABA_A,
      token: TOKEN,
    });

    expect(resposta.status).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(resposta.corpo.error.code).toBe(ERROR_CODES.CANAL_POSSE_NAO_CONFIRMADA);

    expect(resposta.corpo.error.fields).toEqual({
      token: [MENSAGENS_DA_POSSE.TOKEN_NAO_ENXERGA_NUMERO],
    });

    expect(resposta.bruto).not.toContain(TOKEN);
    expect(resposta.bruto).not.toContain('objeto de terceiro');

    const linhas = await prisma.$queryRaw`
      SELECT id FROM modulo_atendimento.canais WHERE phone_number_id = ${numero}
    `;

    expect(linhas).toHaveLength(NENHUMA_LINHA);
  });

  it('14. número fora do WABA informado: 400 em fields.wabaId', async () => {
    const numero = numeroNovo();

    // O teste 9 desligou a flag do B; religa para os testes do B daqui em diante.
    await prisma.tenantModuleFeature.create({
      data: {
        tenantId: tenantB,
        moduleKey: MODULO_ATENDIMENTO,
        featureKey: ATENDIMENTO_FEATURES.CANAL_WHATSAPP,
      },
    });

    await invalidarFeatures(tenantB);

    graph.tokens.set(TOKEN_DE_OUTRA_EMPRESA, [numero]);
    graph.wabas.set(WABA_DE_OUTRA_EMPRESA, [numero]);

    // O token enxerga o número, mas o WABA dado é o do A (onde o número não está).
    const resposta = await comoDonoB('POST', URL, {
      nome: 'WABA trocado',
      phoneNumberId: numero,
      wabaId: WABA_A,
      token: TOKEN_DE_OUTRA_EMPRESA,
    });

    expect(resposta.status).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(resposta.corpo.error.code).toBe(ERROR_CODES.CANAL_POSSE_NAO_CONFIRMADA);
    expect(Object.keys(resposta.corpo.error.fields)).toEqual(['wabaId']);
  });

  it('15. Meta fora do ar: 503 sem gravar', async () => {
    const numero = numeroNovo();

    graph.tokens.set(TOKEN, [numeroA, numeroA2, numero]);
    graph.fora = true;

    try {
      const resposta = await comoDonoA('POST', URL, {
        nome: 'Meta fora',
        phoneNumberId: numero,
        wabaId: WABA_A,
        token: TOKEN,
      });

      expect(resposta.status).toBe(HTTP_STATUS.SERVICE_UNAVAILABLE);
      expect(resposta.corpo.error.code).toBe(ERROR_CODES.EXTERNAL_SERVICE_UNAVAILABLE);
      expect(resposta.corpo.error.message).toBe(MENSAGENS_DA_POSSE.META_FORA);
      expect(resposta.corpo.error.details).toEqual({ motivo: 'meta_indisponivel' });
    } finally {
      graph.fora = false;
    }

    const nomes = (await comoDonoA('GET', URL)).dados.map((canal) => canal.nome);

    expect(nomes).not.toContain('Meta fora');
  });

  it('16. edição que não muda IDs nem token não chama a Meta', async () => {
    const lista = await comoDonoA('GET', URL);
    const suporte = lista.dados.find((canal) => canal.phoneNumberId === numeroA2);
    const antes = graph.chamadas.length;
    const resposta = await comoDonoA('PUT', `${URL}/${suporte.id}`, {
      nome: 'Suporte 2',
      phoneNumberId: numeroA2,
      wabaId: WABA_A,
      estado: 'ativo',
    });

    expect(resposta.status, resposta.bruto).toBe(HTTP_STATUS.OK);
    expect(graph.chamadas.length).toBe(antes);
  });

  it('17. o B tenta cadastrar o número do A com token que a Meta aceita: 409 da UNIQUE, sem pista', async () => {
    graph.tokens.set(TOKEN_DE_OUTRA_EMPRESA, [numeroA2]);
    graph.wabas.set(WABA_DE_OUTRA_EMPRESA, [numeroA2]);

    const resposta = await comoDonoB('POST', URL, {
      nome: 'Cópia do A',
      phoneNumberId: numeroA2,
      wabaId: WABA_DE_OUTRA_EMPRESA,
      token: TOKEN_DE_OUTRA_EMPRESA,
    });

    expect(resposta.status).toBe(HTTP_STATUS.CONFLICT);
    expect(resposta.corpo.error.code).toBe(ERROR_CODES.RESOURCE_CONFLICT);
    expect(resposta.corpo.error.fields.phoneNumberId).toEqual(['Este número já está cadastrado.']);
    expect(resposta.bruto).not.toContain(tenantA);
    expect(resposta.bruto).not.toContain('SMOKE');
    expect(resposta.bruto).not.toContain(TOKEN_DE_OUTRA_EMPRESA);
  });

  it('18. S3-C06: o DONO liga o número a uma fila do próprio tenant; fila alheia é 400', async () => {
    await prisma.tenantModuleFeature.create({
      data: {
        tenantId: tenantA,
        moduleKey: MODULO_ATENDIMENTO,
        featureKey: ATENDIMENTO_FEATURES.INBOX,
      },
    });

    await invalidarFeatures(tenantA);

    const criarFila = async (tenantId) => {
      const filaId = randomUUID();

      await prisma.$executeRaw`
        INSERT INTO modulo_atendimento.filas (id, tenant_id, nome)
        VALUES (${filaId}::uuid, ${tenantId}::uuid, ${'Vendas ' + filaId.slice(0, TAMANHO_SUFIXO)})
      `;

      return filaId;
    };
    const filaA = await criarFila(tenantA);
    const filaB = await criarFila(tenantB);
    const rota = `${URL}/${canalA}/fila`;

    const ligado = await comoDonoA('PUT', rota, { filaId: filaA });

    expect(ligado.status).toBe(HTTP_STATUS.OK);
    expect(ligado.dados.filaId).toBe(filaA);

    const alheia = await comoDonoA('PUT', rota, { filaId: filaB });

    expect(alheia.status).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(alheia.corpo.error.fields.filaId).toEqual(['Fila não encontrada']);

    expect((await comoDonoA('PUT', `${URL}/${canalB}/fila`, { filaId: filaA })).status).toBe(
      HTTP_STATUS.NOT_FOUND,
    );

    expect(
      (await chamar('PUT', rota, { filaId: null }, tenantA, masterA, ROLES.MASTER)).status,
    ).toBe(HTTP_STATUS.FORBIDDEN);

    // Apagar a fila solta o número (FK com SET NULL da coluna).
    await prisma.$executeRaw`DELETE FROM modulo_atendimento.filas WHERE id = ${filaA}::uuid`;

    const lista = await comoDonoA('GET', URL);

    expect(lista.dados.find((item) => item.id === canalA).filaId).toBeNull();
  });
});
