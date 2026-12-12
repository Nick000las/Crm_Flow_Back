import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { LOGIN_RATE_LIMIT } from '#core/auth/constants.js';
import { loadEnv } from '#core/config/env.js';
import { AppError } from '#core/errors/app-error.js';
import { HTTP_STATUS, TIME_UNITS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { authenticateWithPassword, identifyEmail } from '../services/login.service.js';

vi.mock('../services/login.service.js', () => ({
  identifyEmail: vi.fn(),
  authenticateWithPassword: vi.fn(),
  verifyActivationCode: vi.fn(),
  verifyLoginMfaCode: vi.fn(),
  activatePassword: vi.fn(),
  enableMfa: vi.fn(),
  disableMfa: vi.fn(),
  getUserContext: vi.fn(),
  getSessionUser: vi.fn(),
  getUserSettings: vi.fn(),
  quemTentou: vi.fn().mockResolvedValue(null),
}));

// O log de acessos (M4) iria ao banco: aqui só o limite importa.
vi.mock('#core/acessos/acessos.js', () => ({
  dadosDaRequisicao: vi.fn(() => ({ ip: null, dispositivo: null })),
  registrarAcesso: vi.fn().mockResolvedValue(undefined),
}));

const FRONTEND_ORIGIN = 'http://localhost:5173';
const IP_A = '198.51.100.10';
const IP_B = '198.51.100.20';
const IP_DO_PROXY = '10.0.0.1';
const EMAIL = 'pessoa@example.com';
const EMAIL_INEXISTENTE = 'ninguem@example.com';
const SENHA_ERRADA = 'senha-errada';
const SENHA_CERTA = 'senha-certa';
const JANELA_SEGUNDOS = LOGIN_RATE_LIMIT.WINDOW_MS / TIME_UNITS.MILLISECONDS_PER_SECOND;
const UM_MS = 1;
const MAX_PAR = LOGIN_RATE_LIMIT.MAX_PASSWORD_FAILURES_PER_EMAIL_IP;
const MAX_IP = LOGIN_RATE_LIMIT.MAX_PASSWORD_FAILURES_PER_IP;
const MAX_IDENTIFICACAO = LOGIN_RATE_LIMIT.MAX_UNKNOWN_EMAILS_PER_IP;
const TENANT_CONTEXT = { tenantId: 'tenant-id', userId: 'user-id', role: 'DONO' };
const RESPOSTA_BLOQUEADA = {
  statusCode: HTTP_STATUS.TOO_MANY_REQUESTS,
  error: {
    code: ERROR_CODES.RATE_LIMITED,
    message: 'Muitas tentativas. Tente de novo em alguns minutos.',
  },
};

function credenciaisInvalidas() {
  return new AppError({
    statusCode: HTTP_STATUS.UNAUTHORIZED,
    code: ERROR_CODES.AUTH_INVALID_CREDENTIALS,
    message: 'E-mail ou senha inválidos',
  });
}

function conviteNaoEncontrado() {
  return new AppError({
    statusCode: HTTP_STATUS.UNAUTHORIZED,
    code: ERROR_CODES.AUTH_INVITE_NOT_FOUND,
    message: 'Convite não encontrado para este e-mail',
  });
}

/** Simula o service: só `SENHA_CERTA` passa; identifica só `EMAIL`. */
function simularService() {
  vi.mocked(authenticateWithPassword).mockImplementation(async ({ senha }) => {
    if (senha !== SENHA_CERTA) {
      throw credenciaisInvalidas();
    }

    return TENANT_CONTEXT;
  });

  vi.mocked(identifyEmail).mockImplementation(async ({ email }) => {
    if (email !== EMAIL) {
      throw conviteNaoEncontrado();
    }

    return { nextStep: 'password' };
  });
}

/** @param {Record<string, string>} [extra] */
function createTestApp(extra = {}) {
  const config = loadEnv({
    NODE_ENV: 'test',
    APP_NAME: 'crm-flow-back-test',
    HOST: '127.0.0.1',
    PORT: '3000',
    CORS_ORIGIN: FRONTEND_ORIGIN,
    JWT_SECRET: 'access-secret-with-at-least-32-characters',
    JWT_REFRESH_SECRET: 'refresh-secret-with-at-least-32-characters',
    ...extra,
  });

  return buildApp({ config, logger: false });
}

/**
 * @param {import('fastify').FastifyInstance} app
 * @param {{ email?: string, senha?: string, ip?: string, headers?: Record<string, string> }} [opcoes]
 */
function tentarSenha(app, { email = EMAIL, senha = SENHA_ERRADA, ip = IP_A, headers } = {}) {
  return app.inject({
    method: 'POST',
    url: '/auth/login/password',
    remoteAddress: ip,
    headers,
    payload: { email, senha },
  });
}

/**
 * @param {import('fastify').FastifyInstance} app
 * @param {{ email: string, ip?: string }} opcoes
 */
function identificar(app, { email, ip = IP_A }) {
  return app.inject({
    method: 'POST',
    url: '/auth/login',
    remoteAddress: ip,
    payload: { email },
  });
}

/** @param {number} vezes @param {() => Promise<unknown>} acao */
async function repetir(vezes, acao) {
  const respostas = [];

  for (let i = 0; i < vezes; i += 1) {
    respostas.push(await acao(i));
  }

  return respostas;
}

/** @param {import('light-my-request').Response} response */
function expectBloqueada(response) {
  expect(response.statusCode).toBe(HTTP_STATUS.TOO_MANY_REQUESTS);
  expect(response.json()).toMatchObject(RESPOSTA_BLOQUEADA);
  // Contrato: sempre segundos inteiros, nunca data HTTP.
  expect(response.headers['retry-after']).toMatch(/^\d+$/);

  const retryAfter = Number(response.headers['retry-after']);

  expect(retryAfter).toBeGreaterThan(0);
  expect(retryAfter).toBeLessThanOrEqual(JANELA_SEGUNDOS);
}

/** @param {import('light-my-request').Response[]} respostas @param {number} status */
function expectTodas(respostas, status) {
  expect(respostas.map((response) => response.statusCode)).toEqual(respostas.map(() => status));
}

/** @type {import('fastify').FastifyInstance | undefined} */
let app;

beforeEach(() => {
  vi.resetAllMocks();
  simularService();
});

afterEach(async () => {
  // Fechar o app esquece o contador em memória (onClose).
  await app?.close();
  app = undefined;
  vi.useRealTimers();
});

describe('limite de senha por e-mail + IP', () => {
  it('a 6ª tentativa dá 429 com Retry-After, e a senha certa também é barrada', async () => {
    app = await createTestApp();

    expectTodas(await repetir(MAX_PAR, () => tentarSenha(app)), HTTP_STATUS.UNAUTHORIZED);

    expectBloqueada(await tentarSenha(app));

    const comSenhaCerta = await tentarSenha(app, { senha: SENHA_CERTA });

    expectBloqueada(comSenhaCerta);
    // Bloqueado, o pedido nem consulta a senha.
    expect(authenticateWithPassword).toHaveBeenCalledTimes(MAX_PAR);
  });

  it('o 429 expõe Retry-After ao front de outra origem (CORS)', async () => {
    app = await createTestApp();

    await repetir(MAX_PAR, () => tentarSenha(app));

    const response = await tentarSenha(app, { headers: { origin: FRONTEND_ORIGIN } });

    expectBloqueada(response);
    expect(response.headers['access-control-allow-origin']).toBe(FRONTEND_ORIGIN);
    expect(response.headers['access-control-expose-headers']).toMatch(/\bRetry-After\b/i);
  });

  it('libera depois que a janela passa', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    app = await createTestApp();

    await repetir(MAX_PAR, () => tentarSenha(app));
    expectBloqueada(await tentarSenha(app, { senha: SENHA_CERTA }));

    vi.setSystemTime(Date.now() + LOGIN_RATE_LIMIT.WINDOW_MS + UM_MS);

    const response = await tentarSenha(app, { senha: SENHA_CERTA });

    expect(response.statusCode).toBe(HTTP_STATUS.OK);
  });

  it('um acerto antes da 5ª falha zera o contador', async () => {
    app = await createTestApp();

    await repetir(MAX_PAR - 1, () => tentarSenha(app));
    expect((await tentarSenha(app, { senha: SENHA_CERTA })).statusCode).toBe(HTTP_STATUS.OK);

    // Zerado: mais 5 falhas ainda chegam a conferir a senha.
    expectTodas(await repetir(MAX_PAR, () => tentarSenha(app)), HTTP_STATUS.UNAUTHORIZED);
    expectBloqueada(await tentarSenha(app));
  });

  it('o mesmo e-mail vindo de outro IP não é bloqueado', async () => {
    app = await createTestApp();

    await repetir(MAX_PAR, () => tentarSenha(app, { ip: IP_A }));
    expectBloqueada(await tentarSenha(app, { ip: IP_A, senha: SENHA_CERTA }));

    const outroIp = await tentarSenha(app, { ip: IP_B, senha: SENHA_CERTA });

    expect(outroIp.statusCode).toBe(HTTP_STATUS.OK);
  });
});

describe('teto de senha só por IP', () => {
  it('vale mesmo trocando de e-mail', async () => {
    app = await createTestApp();

    // Cada e-mail falha menos que o limite do par; o IP soma todas.
    const respostas = await repetir(MAX_IP, (i) =>
      tentarSenha(app, { email: `pessoa${i}@example.com` }),
    );

    expectTodas(respostas, HTTP_STATUS.UNAUTHORIZED);

    expectBloqueada(await tentarSenha(app, { email: 'nova@example.com', senha: SENHA_CERTA }));

    expect((await tentarSenha(app, { ip: IP_B, senha: SENHA_CERTA })).statusCode).toBe(
      HTTP_STATUS.OK,
    );
  });

  it('bloqueado, e-mail que existe e que não existe recebem a mesma resposta', async () => {
    app = await createTestApp();
    await repetir(MAX_IP, (i) => tentarSenha(app, { email: `pessoa${i}@example.com` }));

    const existente = await tentarSenha(app, { email: EMAIL, senha: SENHA_CERTA });
    const inexistente = await tentarSenha(app, { email: EMAIL_INEXISTENTE });

    expectBloqueada(existente);
    expect(inexistente.statusCode).toBe(existente.statusCode);

    // Tirando o id da requisição, o corpo é idêntico.
    const semRequestId = (response) => ({ ...response.json(), requestId: undefined });

    expect(semRequestId(inexistente)).toEqual(semRequestId(existente));
    expect(inexistente.headers['retry-after']).toBe(existente.headers['retry-after']);
  });
});

describe('limite da identificação de e-mail', () => {
  it('20 e-mails inexistentes passam, o 21º dá 429 e e-mail existente continua passando', async () => {
    app = await createTestApp();

    const respostas = await repetir(MAX_IDENTIFICACAO, (i) =>
      identificar(app, { email: `ninguem${i}@example.com` }),
    );

    expectTodas(respostas, HTTP_STATUS.UNAUTHORIZED);
    expect(respostas[0].json().error.code).toBe(ERROR_CODES.AUTH_INVITE_NOT_FOUND);

    expectBloqueada(await identificar(app, { email: EMAIL_INEXISTENTE }));

    const existente = await identificar(app, { email: EMAIL });

    expect(existente.statusCode).toBe(HTTP_STATUS.OK);
    expect(existente.json().data).toEqual({ nextStep: 'password' });

    // Outro IP não herda o bloqueio.
    const outroIp = await identificar(app, { email: EMAIL_INEXISTENTE, ip: IP_B });

    expect(outroIp.statusCode).toBe(HTTP_STATUS.UNAUTHORIZED);
  });

  it('outro erro da identificação (usuário inativo) não conta para o limite', async () => {
    vi.mocked(identifyEmail).mockImplementation(async () => {
      throw new AppError({
        statusCode: HTTP_STATUS.UNAUTHORIZED,
        code: ERROR_CODES.AUTH_USER_INACTIVE,
        message: 'Usuário inativo',
      });
    });

    app = await createTestApp();

    const respostas = await repetir(MAX_IDENTIFICACAO + 1, () =>
      identificar(app, { email: EMAIL }),
    );

    expectTodas(respostas, HTTP_STATUS.UNAUTHORIZED);
    expect(respostas.at(-1).json().error.code).toBe(ERROR_CODES.AUTH_USER_INACTIVE);
  });
});

describe('TRUST_PROXY', () => {
  const ENV_BASE = {
    NODE_ENV: 'test',
    JWT_SECRET: 'access-secret-with-at-least-32-characters',
    JWT_REFRESH_SECRET: 'refresh-secret-with-at-least-32-characters',
  };

  it('com TRUST_PROXY=<IP do proxy>, o IP do x-forwarded-for vale e o bloqueio é por ele', async () => {
    app = await createTestApp({ TRUST_PROXY: IP_DO_PROXY });

    const doCliente = (ip) => ({ ip: IP_DO_PROXY, headers: { 'x-forwarded-for': ip } });

    await repetir(MAX_PAR, () => tentarSenha(app, doCliente(IP_A)));
    expectBloqueada(await tentarSenha(app, { ...doCliente(IP_A), senha: SENHA_CERTA }));

    // Mesmo proxy, outro cliente: não bloqueado.
    const outroCliente = await tentarSenha(app, { ...doCliente(IP_B), senha: SENHA_CERTA });

    expect(outroCliente.statusCode).toBe(HTTP_STATUS.OK);
  });

  it('sem a variável, o x-forwarded-for é ignorado', async () => {
    app = await createTestApp();

    const doCliente = (ip) => ({ ip: IP_DO_PROXY, headers: { 'x-forwarded-for': ip } });

    await repetir(MAX_PAR, () => tentarSenha(app, doCliente(IP_A)));

    // O bloqueio ficou no IP da conexão: trocar o cabeçalho não escapa dele.
    expectBloqueada(await tentarSenha(app, { ...doCliente(IP_B), senha: SENHA_CERTA }));
  });

  it('aceita vazio ou lista de IPs/CIDRs', () => {
    expect(loadEnv(ENV_BASE).TRUST_PROXY).toBe(false);
    expect(loadEnv({ ...ENV_BASE, TRUST_PROXY: '' }).TRUST_PROXY).toBe(false);
    expect(loadEnv({ ...ENV_BASE, TRUST_PROXY: '127.0.0.1' }).TRUST_PROXY).toEqual(['127.0.0.1']);

    expect(loadEnv({ ...ENV_BASE, TRUST_PROXY: '10.0.0.0/8, ::1' }).TRUST_PROXY).toEqual([
      '10.0.0.0/8',
      '::1',
    ]);
  });

  it.each(['1', 'true', '10.0.0.0/33'])('recusa TRUST_PROXY=%s', (valor) => {
    expect(() => loadEnv({ ...ENV_BASE, TRUST_PROXY: valor })).toThrow(
      'TRUST_PROXY deve ser o IP ou CIDR do proxy, separado por vírgula',
    );
  });
});
