import { randomUUID } from 'node:crypto';
import { setTimeout as esperar } from 'node:timers/promises';

import Fastify from 'fastify';
import { io as conectarCliente } from 'socket.io-client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AppError } from '#core/errors/app-error.js';
import { exigirAceitesLegais } from '#core/legal/portao-legal.js';
import { registerRealtime } from '#core/realtime/socket-server.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

vi.mock('../adapters/tempo-real.repository.js', () => ({
  buscarResponsavelDaConversa: vi.fn(),
  buscarUsuarioDaConexao: vi.fn(),
}));

vi.mock('#core/tenant/feature-flags.js', () => ({ featureAtiva: vi.fn() }));
vi.mock('#core/tenant/module-access.js', () => ({ moduloAtivo: vi.fn() }));

const { buscarResponsavelDaConversa, buscarUsuarioDaConexao } =
  await import('../adapters/tempo-real.repository.js');
const { featureAtiva } = await import('#core/tenant/feature-flags.js');
const { moduloAtivo } = await import('#core/tenant/module-access.js');
const { CAMPOS_DO_AVISO, SOCKET_DO_ATENDIMENTO, TIPOS_DE_AVISO } = await import('../constants.js');
const { avisarConversa } = await import('../tempo-real.publico.js');
const { registrarSocketsAtendimento } = await import('./tempo-real.controller.js');

/**
 * C12 de ponta a ponta num processo: `avisarConversa` publica como o worker
 * (sem app), o barramento em memória faz o papel do Redis (sem `REDIS_URL`),
 * e cada "instância HTTP" é um servidor Socket.IO de verdade. Banco e flags
 * são dublês; nada toca banco ou Redis reais.
 */

const SILENCIO_MS = 150;
const INTERVALO_MS = 10;
/** Avisos que o DONO recebe no teste da transferência: conversa, atribuição e mensagem. */
const AVISOS_DO_DONO_NA_TRANSFERENCIA = 3;
const AVISOS_DE_B_NA_TRANSFERENCIA = 2;
const ESPERA_MS = 2_000;
const SEGUNDOS_DE_TOKEN = 3_600;
const MS_POR_SEGUNDO = 1_000;

const tenantA = randomUUID();
const tenantB = randomUUID();
const usuarios = {
  dono: { tenantId: tenantA, userId: randomUUID(), role: 'DONO' },
  master: { tenantId: tenantA, userId: randomUUID(), role: 'MASTER' },
  opA: { tenantId: tenantA, userId: randomUUID(), role: 'OPERADOR' },
  opB: { tenantId: tenantA, userId: randomUUID(), role: 'OPERADOR' },
  opC: { tenantId: tenantA, userId: randomUUID(), role: 'OPERADOR' },
  donoB: { tenantId: tenantB, userId: randomUUID(), role: 'DONO' },
  opB2: { tenantId: tenantB, userId: randomUUID(), role: 'OPERADOR' },
};
const papelPorUsuario = new Map(Object.values(usuarios).map((u) => [u.userId, u.role]));
/** Conversa → responsável atual (o que o repositório leria). */
const responsaveis = new Map();

const tokenDe = (usuario, exp = Math.floor(Date.now() / MS_POR_SEGUNDO) + SEGUNDOS_DE_TOKEN) =>
  JSON.stringify({ ...usuario, exp });

async function criarInstancia() {
  const app = Fastify();

  app.decorate('config', { NODE_ENV: 'test', CORS_ORIGIN: '*' });

  app.decorate('jwt', {
    access: {
      verify(token) {
        return JSON.parse(token);
      },
    },
  });

  await registerRealtime(app);
  registrarSocketsAtendimento(app, { janelaDeStatusMs: 0 });
  await app.listen({ port: 0, host: '127.0.0.1' });

  const { port } = app.server.address();

  return { app, url: `http://127.0.0.1:${port}` };
}

const abertos = [];

/** Conecta e guarda tudo o que chegar. */
function conectar(instancia, usuario, token = tokenDe(usuario)) {
  return new Promise((resolve, reject) => {
    const cliente = conectarCliente(`${instancia.url}${SOCKET_DO_ATENDIMENTO.NAMESPACE}`, {
      transports: ['websocket'],
      auth: { accessToken: token },
      reconnection: false,
      forceNew: true,
    });

    cliente.avisos = [];
    cliente.revogados = [];
    cliente.on(SOCKET_DO_ATENDIMENTO.EVENTO_CONVERSA, (aviso) => cliente.avisos.push(aviso));

    cliente.on(SOCKET_DO_ATENDIMENTO.EVENTO_ACESSO_REVOGADO, (dados) =>
      cliente.revogados.push(dados),
    );

    abertos.push(cliente);
    cliente.once('connect', () => resolve(cliente));
    cliente.once('connect_error', reject);
  });
}

async function esperarAte(condicao) {
  const limite = Date.now() + ESPERA_MS;

  while (!condicao()) {
    if (Date.now() > limite) {
      throw new Error('O aviso não chegou.');
    }

    await esperar(INTERVALO_MS);
  }
}

/** Espera os que devem receber e dá um tempo para quem não deve. */
async function entregue(quemRecebe, quantos = 1) {
  await esperarAte(() => quemRecebe.every((cliente) => cliente.avisos.length >= quantos));
  await esperar(SILENCIO_MS);
}

let instancia;
let outraInstancia;

beforeAll(async () => {
  instancia = await criarInstancia();
  outraInstancia = await criarInstancia();
});

afterAll(async () => {
  await instancia.app.close();
  await outraInstancia.app.close();
});

beforeEach(() => {
  vi.clearAllMocks();
  responsaveis.clear();

  buscarUsuarioDaConexao.mockImplementation(async ({ userId }) =>
    papelPorUsuario.has(userId) ? { role: papelPorUsuario.get(userId) } : undefined,
  );

  buscarResponsavelDaConversa.mockImplementation(async (_tenantId, conversaId) =>
    responsaveis.has(conversaId) ? { responsavelId: responsaveis.get(conversaId) } : null,
  );

  moduloAtivo.mockResolvedValue(true);
  featureAtiva.mockResolvedValue(true);
});

afterEach(() => {
  while (abertos.length) {
    abertos.pop().disconnect();
  }
});

describe('socket /atendimento: conexão', () => {
  it('recusa token inválido com AUTH_TOKEN_INVALID', async () => {
    await expect(conectar(instancia, usuarios.dono, 'lixo')).rejects.toMatchObject({
      data: { code: 'AUTH_TOKEN_INVALID' },
    });
  });

  it('recusa sem a flag `atendimento.inbox` (D-C12-5) ou com o módulo inativo', async () => {
    featureAtiva.mockResolvedValue(false);

    await expect(conectar(instancia, usuarios.dono)).rejects.toMatchObject({
      data: { code: 'FORBIDDEN' },
    });

    expect(featureAtiva).toHaveBeenCalledWith(tenantA, 'atendimento.inbox');

    featureAtiva.mockResolvedValue(true);
    moduloAtivo.mockResolvedValue(false);

    await expect(conectar(instancia, usuarios.dono)).rejects.toMatchObject({
      data: { code: 'FORBIDDEN' },
    });

    expect(moduloAtivo).toHaveBeenCalledWith(tenantA, 'atendimento');
  });

  it('recusa o BOT e usuário inativo', async () => {
    const bot = { tenantId: tenantA, userId: randomUUID(), role: 'BOT' };

    await expect(conectar(instancia, bot)).rejects.toMatchObject({ data: { code: 'FORBIDDEN' } });

    const sumido = { tenantId: tenantA, userId: randomUUID(), role: 'DONO' };

    await expect(conectar(instancia, sumido)).rejects.toMatchObject({
      data: { code: 'FORBIDDEN' },
    });
  });

  // M2 (dono, 11/12): bloqueio total até aceitar, o socket incluído.
  it('com aceite legal pendente, recusa com ACEITE_LEGAL_PENDENTE', async () => {
    exigirAceitesLegais.mockRejectedValueOnce(
      new AppError({
        statusCode: HTTP_STATUS.FORBIDDEN,
        code: ERROR_CODES.ACEITE_LEGAL_PENDENTE,
        message: 'Há documentos para aceitar antes de continuar',
      }),
    );

    await expect(conectar(instancia, usuarios.dono)).rejects.toMatchObject({
      data: { code: ERROR_CODES.ACEITE_LEGAL_PENDENTE },
    });

    expect(exigirAceitesLegais).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: tenantA, role: 'DONO' }),
    );
  });

  it('falha do banco na conexão vira REALTIME_UNAVAILABLE', async () => {
    buscarUsuarioDaConexao.mockRejectedValue(new Error('banco fora'));

    await expect(conectar(instancia, usuarios.dono)).rejects.toMatchObject({
      data: { code: 'REALTIME_UNAVAILABLE' },
    });
  });

  it('a sessão expira junto com o token', async () => {
    const cliente = await conectar(
      instancia,
      usuarios.dono,
      tokenDe(usuarios.dono, Math.floor(Date.now() / MS_POR_SEGUNDO) + 1),
    );
    const expirou = new Promise((resolve) =>
      cliente.once(SOCKET_DO_ATENDIMENTO.EVENTO_SESSAO_EXPIRADA, resolve),
    );

    await expect(expirou).resolves.toBeUndefined();
  });
});

describe('socket /atendimento: quem recebe (aceite do C12)', () => {
  it('1. mensagem gravada pelo worker chega ao DONO, ao MASTER e ao OPERADOR responsável; não a outro OPERADOR', async () => {
    const conversaId = randomUUID();
    const mensagemId = randomUUID();

    responsaveis.set(conversaId, usuarios.opA.userId);

    const [dono, master, opA, opB] = await Promise.all([
      conectar(instancia, usuarios.dono),
      conectar(instancia, usuarios.master),
      conectar(instancia, usuarios.opA),
      conectar(instancia, usuarios.opB),
    ]);

    await avisarConversa(tenantA, conversaId, TIPOS_DE_AVISO.MENSAGEM, { mensagemId });
    await entregue([dono, master, opA]);

    expect(opB.avisos).toHaveLength(0);

    for (const cliente of [dono, master, opA]) {
      expect(cliente.avisos).toHaveLength(1);
      expect(cliente.avisos[0]).toMatchObject({ tipo: 'mensagem', conversaId, mensagemId });
    }
  });

  it('2. conversa sem dono chega a todos os OPERADORes e à gestão', async () => {
    const conversaId = randomUUID();

    responsaveis.set(conversaId, null);

    const clientes = await Promise.all([
      conectar(instancia, usuarios.dono),
      conectar(instancia, usuarios.opA),
      conectar(instancia, usuarios.opB),
      conectar(instancia, usuarios.opC),
    ]);

    await avisarConversa(tenantA, conversaId, TIPOS_DE_AVISO.TRANSBORDO);
    await entregue(clientes);

    expect(clientes.map((cliente) => cliente.avisos.length)).toEqual([1, 1, 1, 1]);
  });

  it('3. transferência de A para B: B passa a receber; A recebe acesso-revogado e para de receber', async () => {
    const conversaId = randomUUID();

    responsaveis.set(conversaId, usuarios.opA.userId);

    const [dono, opA, opB] = await Promise.all([
      conectar(instancia, usuarios.dono),
      conectar(instancia, usuarios.opA),
      conectar(instancia, usuarios.opB),
    ]);

    await avisarConversa(tenantA, conversaId, TIPOS_DE_AVISO.CONVERSA);
    await entregue([dono, opA]);
    expect(opB.avisos).toHaveLength(0);

    responsaveis.set(conversaId, usuarios.opB.userId);

    await avisarConversa(tenantA, conversaId, TIPOS_DE_AVISO.ATRIBUICAO, {
      responsavelAnteriorId: usuarios.opA.userId,
    });

    await esperarAte(() => opA.revogados.length === 1);
    await entregue([dono, opB], 1);

    expect(opA.revogados).toEqual([{ conversaId }]);
    expect(dono.revogados).toHaveLength(0);
    expect(opB.revogados).toHaveLength(0);
    expect(opB.avisos.at(-1)).toMatchObject({ tipo: 'atribuicao', conversaId });
    expect(opB.avisos.at(-1)).not.toHaveProperty('responsavelAnteriorId');

    await avisarConversa(tenantA, conversaId, TIPOS_DE_AVISO.MENSAGEM, {
      mensagemId: randomUUID(),
    });

    await esperarAte(() => opB.avisos.length === AVISOS_DE_B_NA_TRANSFERENCIA);
    await esperar(SILENCIO_MS);

    expect(opA.avisos).toHaveLength(1);
    expect(dono.avisos).toHaveLength(AVISOS_DO_DONO_NA_TRANSFERENCIA);
  });

  it('transferência que sai de um DONO não manda acesso-revogado a ele', async () => {
    const conversaId = randomUUID();

    responsaveis.set(conversaId, usuarios.opB.userId);

    const [dono, opB] = await Promise.all([
      conectar(instancia, usuarios.dono),
      conectar(instancia, usuarios.opB),
    ]);

    await avisarConversa(tenantA, conversaId, TIPOS_DE_AVISO.ATRIBUICAO, {
      responsavelAnteriorId: usuarios.dono.userId,
    });

    await entregue([dono, opB]);

    expect(dono.revogados).toHaveLength(0);
  });

  it('da fila para B (S1-E05): os outros OPERADORes recebem acesso-revogado; B e a gestão não', async () => {
    const conversaId = randomUUID();

    responsaveis.set(conversaId, usuarios.opB.userId);

    const [dono, opA, opB, opC] = await Promise.all([
      conectar(instancia, usuarios.dono),
      conectar(instancia, usuarios.opA),
      conectar(instancia, usuarios.opB),
      conectar(instancia, usuarios.opC),
    ]);

    await avisarConversa(tenantA, conversaId, TIPOS_DE_AVISO.ATRIBUICAO);

    await esperarAte(() => opA.revogados.length === 1 && opC.revogados.length === 1);
    await entregue([dono, opB]);

    expect(opA.revogados).toEqual([{ conversaId }]);
    expect(opB.revogados).toHaveLength(0);
    expect(dono.revogados).toHaveLength(0);
    expect(opA.avisos).toHaveLength(0);
    expect(opC.avisos).toHaveLength(0);
  });

  it('4. tenant A nunca recebe aviso do tenant B', async () => {
    const conversaId = randomUUID();

    responsaveis.set(conversaId, null);

    const [donoA, opA, donoB, opB2] = await Promise.all([
      conectar(instancia, usuarios.dono),
      conectar(instancia, usuarios.opA),
      conectar(instancia, usuarios.donoB),
      conectar(instancia, usuarios.opB2),
    ]);

    await avisarConversa(tenantB, conversaId, TIPOS_DE_AVISO.MENSAGEM, {
      mensagemId: randomUUID(),
    });

    await entregue([donoB, opB2]);

    expect(donoA.avisos).toHaveLength(0);
    expect(opA.avisos).toHaveLength(0);
  });

  it('5. o payload só tem os campos da lista (compara as chaves)', async () => {
    const conversaId = randomUUID();

    responsaveis.set(conversaId, null);

    const dono = await conectar(instancia, usuarios.dono);

    await avisarConversa(tenantA, conversaId, TIPOS_DE_AVISO.AVISO, { codigo: 'escrita_negada' });
    await entregue([dono]);

    const [aviso] = dono.avisos;

    expect(Object.keys(aviso).sort()).toEqual(['codigo', 'conversaId', 'em', 'id', 'tipo']);
    expect(Object.keys(aviso).every((chave) => CAMPOS_DO_AVISO.includes(chave))).toBe(true);
  });

  it('6. duas instâncias HTTP: cada aviso chega uma vez a cada socket', async () => {
    const conversaId = randomUUID();

    responsaveis.set(conversaId, usuarios.opA.userId);

    const [donoAqui, donoLa, opAAqui, opALa] = await Promise.all([
      conectar(instancia, usuarios.dono),
      conectar(outraInstancia, usuarios.dono),
      conectar(instancia, usuarios.opA),
      conectar(outraInstancia, usuarios.opA),
    ]);

    await avisarConversa(tenantA, conversaId, TIPOS_DE_AVISO.STATUS, {
      mensagemId: randomUUID(),
    });

    await entregue([donoAqui, donoLa, opAAqui, opALa]);

    expect([donoAqui, donoLa, opAAqui, opALa].map((cliente) => cliente.avisos.length)).toEqual([
      1, 1, 1, 1,
    ]);

    expect(new Set([donoAqui, donoLa].map((cliente) => cliente.avisos[0].id)).size).toBe(1);
  });
});
