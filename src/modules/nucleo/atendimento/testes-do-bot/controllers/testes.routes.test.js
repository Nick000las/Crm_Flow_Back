/**
 * @file Testes de rota dos testes do bot (S2-A16): só o DONO (nem o MASTER), flag, validação,
 * aviso de custo confirmado e o corpo da publicação. Os services são dublês.
 */
import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AppError } from '#core/errors/app-error.js';
import { registerErrorHandlers } from '#core/errors/error-handler.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { URL_BASE_DOS_TESTES } from '../constants.js';
import { registrarTestesDoBot } from '../registro.js';

const mocks = vi.hoisted(() => ({
  flagLigada: { valor: true },
  criarCaso: vi.fn(),
  listarCasos: vi.fn(),
  iniciarExecucao: vi.fn(),
  publicar: vi.fn(),
  estimarExecucao: vi.fn(),
  listarCasosDeOuro: vi.fn(),
  definirCasoDeOuro: vi.fn(),
  registrarAvaliacao: vi.fn(),
  listarAvaliacoes: vi.fn(),
  conferirTenant: vi.fn(),
  exigirConferenciaLimpa: vi.fn(),
  obterNumeroDeTeste: vi.fn(),
  definirNumeroDeTeste: vi.fn(),
  removerNumeroDeTeste: vi.fn(),
  listarRespostas: vi.fn(),
}));

vi.mock('#core/tenant/feature-flags.js', () => ({
  exigirFeature: vi.fn(() => async () => {
    if (!mocks.flagLigada.valor) {
      throw new AppError({
        statusCode: HTTP_STATUS.FORBIDDEN,
        code: ERROR_CODES.FEATURE_NOT_ENABLED,
        message: 'Recurso desligado',
      });
    }
  }),
}));

vi.mock('../services/casos.service.js', () => ({
  criarCaso: mocks.criarCaso,
  listarCasos: mocks.listarCasos,
  obterCaso: vi.fn(),
  editarCaso: vi.fn(),
  definirAtivo: vi.fn(),
  apagarCasoDoTenant: vi.fn(),
}));

vi.mock('../services/casos-de-ouro.service.js', () => ({
  listarCasosDeOuro: mocks.listarCasosDeOuro,
  definirCasoDeOuro: mocks.definirCasoDeOuro,
}));

vi.mock('../services/avaliacoes.service.js', () => ({
  registrarAvaliacao: mocks.registrarAvaliacao,
  listarAvaliacoes: mocks.listarAvaliacoes,
}));

vi.mock('../services/whatsapp-de-teste.service.js', () => ({
  obterNumeroDeTeste: mocks.obterNumeroDeTeste,
  definirNumeroDeTeste: mocks.definirNumeroDeTeste,
  removerNumeroDeTeste: mocks.removerNumeroDeTeste,
  listarRespostasDoWhatsappDeTeste: mocks.listarRespostas,
}));

vi.mock('../services/conferencia.service.js', () => ({
  conferirTenant: mocks.conferirTenant,
  exigirConferenciaLimpa: mocks.exigirConferenciaLimpa,
}));

vi.mock('../services/execucao.service.js', () => ({
  iniciarExecucao: mocks.iniciarExecucao,
  publicar: mocks.publicar,
  estimarExecucao: mocks.estimarExecucao,
  lerSituacaoDosTestes: vi.fn(),
  obterExecucao: vi.fn(),
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const EXECUCAO = '00000000-0000-4000-8000-0000000000e1';
const CASO = {
  titulo: 'Pergunta de preço',
  mensagens: [{ direcao: 'entrada', texto: 'Quanto custa?' }],
  esperado: { contem: ['R$'] },
};

let app;

const chamar = (method, url, payload, papel = 'DONO') =>
  app.inject({
    method,
    url: `${URL_BASE_DOS_TESTES}${url}`,
    payload,
    headers: { 'x-papel': papel },
  });

beforeEach(async () => {
  vi.clearAllMocks();
  mocks.flagLigada.valor = true;
  mocks.criarCaso.mockResolvedValue({ id: 'c1' });
  mocks.listarCasos.mockResolvedValue({ itens: [] });

  mocks.iniciarExecucao.mockResolvedValue({
    execucao: { id: EXECUCAO },
    pronta: Promise.resolve(),
  });

  mocks.publicar.mockResolvedValue({ id: 'p1' });
  mocks.estimarExecucao.mockResolvedValue({ casosAtivos: 0 });
  mocks.conferirTenant.mockResolvedValue({ inconsistencias: [], bloqueios: 0, avisos: 0 });
  mocks.exigirConferenciaLimpa.mockReturnValue({ bloqueios: 0, avisos: 0 });
  mocks.listarCasosDeOuro.mockResolvedValue([]);
  mocks.definirCasoDeOuro.mockResolvedValue({ id: 'ouro-1', ativo: false });
  mocks.registrarAvaliacao.mockResolvedValue({ id: 'a1' });
  mocks.obterNumeroDeTeste.mockResolvedValue({ numero: null });
  mocks.definirNumeroDeTeste.mockResolvedValue({ numero: '5511912345678' });
  mocks.removerNumeroDeTeste.mockResolvedValue({ numero: null });
  mocks.listarRespostas.mockResolvedValue({ itens: [] });
  mocks.listarAvaliacoes.mockResolvedValue({ resumo: { total: 0 }, ultimas: [] });

  await app?.close();
  app = Fastify();
  app.decorateRequest('tenantContext', null);

  app.addHook('onRequest', async (req) => {
    req.tenantContext = { tenantId: TENANT, userId: 'u1', role: req.headers['x-papel'] ?? 'DONO' };
  });

  registerErrorHandlers(app);
  registrarTestesDoBot(app);
  await app.ready();
});

describe('acesso', () => {
  it.each([
    ['GET', '', undefined],
    ['GET', '/casos', undefined],
    ['GET', '/estimativa', undefined],
    ['GET', '/conferencia', undefined],
    ['POST', '/casos', CASO],
    ['POST', '/execucoes', { confirmaCusto: true }],
    ['POST', '/publicacoes', { execucaoId: EXECUCAO }],
    ['GET', '/casos-de-ouro', undefined],
    ['PUT', '/casos-de-ouro/ouro-1/ativo', { ativo: true }],
    ['GET', '/avaliacoes', undefined],
    ['POST', '/avaliacoes', { origem: 'simulador', avaliacao: 'boa', trechoDaResposta: 'Oi' }],
    ['POST', '/avaliacoes', { origem: 'whatsapp', avaliacao: 'boa', trechoDaResposta: 'Oi' }],
    ['GET', '/whatsapp-de-teste', undefined],
    ['PUT', '/whatsapp-de-teste', { numero: '11912345678' }],
    ['DELETE', '/whatsapp-de-teste', undefined],
    ['GET', '/whatsapp-de-teste/respostas', undefined],
  ])('%s %s: MASTER e OPERADOR recebem 403', async (metodo, url, corpo) => {
    for (const papel of ['MASTER', 'OPERADOR']) {
      expect((await chamar(metodo, url, corpo, papel)).statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    }

    expect(mocks.iniciarExecucao).not.toHaveBeenCalled();
    expect(mocks.publicar).not.toHaveBeenCalled();
  });

  it('flag desligada: 403, sem tocar o service', async () => {
    mocks.flagLigada.valor = false;

    expect((await chamar('GET', '/casos')).statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(mocks.listarCasos).not.toHaveBeenCalled();
  });
});

describe('casos', () => {
  it('cria com 201 e passa o tenant e o autor do login', async () => {
    const resposta = await chamar('POST', '/casos', CASO);

    expect(resposta.statusCode).toBe(HTTP_STATUS.CREATED);

    expect(mocks.criarCaso).toHaveBeenCalledWith(
      TENANT,
      expect.objectContaining({ usuarioId: 'u1' }),
    );
  });

  it('caso sem critério ou com tenantId no corpo: 400', async () => {
    expect((await chamar('POST', '/casos', { ...CASO, esperado: {} })).statusCode).toBe(
      HTTP_STATUS.BAD_REQUEST,
    );

    expect((await chamar('POST', '/casos', { ...CASO, tenantId: 'x' })).statusCode).toBe(
      HTTP_STATUS.BAD_REQUEST,
    );

    expect(mocks.criarCaso).not.toHaveBeenCalled();
  });
});

describe('execução e publicação', () => {
  it('rodar sem confirmar o custo: 400, sem gastar IA', async () => {
    expect((await chamar('POST', '/execucoes', {})).statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(mocks.iniciarExecucao).not.toHaveBeenCalled();
  });

  it('rodar confirmando o custo devolve a execução em andamento', async () => {
    const resposta = await chamar('POST', '/execucoes', { confirmaCusto: true });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(resposta.json().data.id).toBe(EXECUCAO);
    expect(mocks.iniciarExecucao).toHaveBeenCalledWith(TENANT, { usuarioId: 'u1', tipo: 'manual' });
  });

  it('verificar agora devolve a conferência do tenant (S2-AJ10)', async () => {
    const resposta = await chamar('GET', '/conferencia');

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(resposta.json().data).toMatchObject({ bloqueios: 0, avisos: 0 });
    expect(mocks.conferirTenant).toHaveBeenCalledWith(TENANT);
  });

  it('rodar para publicar com bloqueio: 409, sem gastar IA; o aviso não impede de rodar', async () => {
    mocks.exigirConferenciaLimpa.mockImplementationOnce(() => {
      throw new AppError({
        statusCode: HTTP_STATUS.CONFLICT,
        code: ERROR_CODES.RESOURCE_CONFLICT,
        message: 'Há problemas',
        details: { codigo: 'CONFERENCIA_BLOQUEIA' },
      });
    });

    const barrada = await chamar('POST', '/execucoes', { confirmaCusto: true, tipo: 'publicacao' });

    expect(barrada.statusCode).toBe(HTTP_STATUS.CONFLICT);
    expect(mocks.iniciarExecucao).not.toHaveBeenCalled();

    const liberada = await chamar('POST', '/execucoes', {
      confirmaCusto: true,
      tipo: 'publicacao',
    });

    expect(liberada.statusCode).toBe(HTTP_STATUS.OK);

    expect(mocks.exigirConferenciaLimpa).toHaveBeenLastCalledWith(expect.anything(), {
      confirmarAvisos: true,
    });
  });

  it('publicar: 201 e o autor vem do login', async () => {
    const resposta = await chamar('POST', '/publicacoes', {
      execucaoId: EXECUCAO,
      confirmarAvisos: true,
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.CREATED);

    expect(mocks.publicar).toHaveBeenCalledWith(
      TENANT,
      { usuarioId: 'u1' },
      expect.objectContaining({ execucaoId: EXECUCAO, confirmarAvisos: true }),
    );
  });

  it('publicar com o campo antigo "confirmarReprovados": 400 e nada publicado', async () => {
    const resposta = await chamar('POST', '/publicacoes', {
      execucaoId: EXECUCAO,
      confirmarReprovados: true,
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(mocks.publicar).not.toHaveBeenCalled();
  });

  it('publicar com id inválido ou campo a mais: 400', async () => {
    expect((await chamar('POST', '/publicacoes', { execucaoId: 'x' })).statusCode).toBe(
      HTTP_STATUS.BAD_REQUEST,
    );

    expect(
      (await chamar('POST', '/publicacoes', { execucaoId: EXECUCAO, usuarioId: 'u2' })).statusCode,
    ).toBe(HTTP_STATUS.BAD_REQUEST);
  });
});

describe('casos de ouro e avaliações (S2-AJ11, S2-A17)', () => {
  it('lista os casos de ouro com o estado do tenant', async () => {
    const resposta = await chamar('GET', '/casos-de-ouro');

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(mocks.listarCasosDeOuro).toHaveBeenCalledWith(TENANT);
  });

  it('desligar sem confirmar chega ao service como confirmaDesligar falso', async () => {
    const resposta = await chamar('PUT', '/casos-de-ouro/ouro-3/ativo', { ativo: false });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);

    expect(mocks.definirCasoDeOuro).toHaveBeenCalledWith(
      TENANT,
      'ouro-3',
      { ativo: false, confirmaDesligar: false },
      'u1',
    );
  });

  it('um id que não é de ouro (uuid do caso do dono) não passa: 400', async () => {
    expect(
      (await chamar('PUT', `/casos-de-ouro/${EXECUCAO}/ativo`, { ativo: false })).statusCode,
    ).toBe(HTTP_STATUS.BAD_REQUEST);

    expect(mocks.definirCasoDeOuro).not.toHaveBeenCalled();
  });

  it('o caso de ouro não se edita nem se apaga pelo caminho do dono: 400', async () => {
    expect((await chamar('PUT', '/casos/ouro-1', CASO)).statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect((await chamar('DELETE', '/casos/ouro-1')).statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
  });

  it('avaliação do simulador: 201 e o autor vem do login', async () => {
    const resposta = await chamar('POST', '/avaliacoes', {
      origem: 'simulador',
      avaliacao: 'ruim',
      comentario: 'Pediu o nome',
      trechoDaResposta: 'Qual é o seu nome?',
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.CREATED);

    expect(mocks.registrarAvaliacao).toHaveBeenCalledWith(
      TENANT,
      { usuarioId: 'u1' },
      expect.objectContaining({ origem: 'simulador', avaliacao: 'ruim' }),
    );
  });

  it('avaliação de caso sem a execução, ou nota fora de boa/ruim: 400', async () => {
    expect(
      (
        await chamar('POST', '/avaliacoes', {
          origem: 'caso',
          avaliacao: 'ruim',
          trechoDaResposta: 'x',
          casoReferencia: 'ouro-1',
        })
      ).statusCode,
    ).toBe(HTTP_STATUS.BAD_REQUEST);

    expect(
      (
        await chamar('POST', '/avaliacoes', {
          origem: 'simulador',
          avaliacao: 'talvez',
          trechoDaResposta: 'x',
        })
      ).statusCode,
    ).toBe(HTTP_STATUS.BAD_REQUEST);

    expect(mocks.registrarAvaliacao).not.toHaveBeenCalled();
  });

  it('avaliação do WhatsApp de teste: 201 e leva a mensagem avaliada', async () => {
    const resposta = await chamar('POST', '/avaliacoes', {
      origem: 'whatsapp',
      avaliacao: 'boa',
      trechoDaResposta: 'Temos horário amanhã.',
      mensagemId: EXECUCAO,
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.CREATED);

    expect(mocks.registrarAvaliacao).toHaveBeenCalledWith(
      TENANT,
      { usuarioId: 'u1' },
      expect.objectContaining({ origem: 'whatsapp', mensagemId: EXECUCAO, execucaoId: null }),
    );
  });

  it('número de teste: lê, grava normalizado (autor do login), remove e lista as respostas', async () => {
    expect((await chamar('GET', '/whatsapp-de-teste')).statusCode).toBe(HTTP_STATUS.OK);
    expect(mocks.obterNumeroDeTeste).toHaveBeenCalledWith(TENANT);

    const gravou = await chamar('PUT', '/whatsapp-de-teste', { numero: '(11) 91234-5678' });

    expect(gravou.statusCode).toBe(HTTP_STATUS.OK);

    expect(mocks.definirNumeroDeTeste).toHaveBeenCalledWith(
      TENANT,
      { usuarioId: 'u1' },
      '5511912345678',
    );

    expect((await chamar('DELETE', '/whatsapp-de-teste')).statusCode).toBe(HTTP_STATUS.OK);
    expect(mocks.removerNumeroDeTeste).toHaveBeenCalledWith(TENANT);

    expect((await chamar('GET', '/whatsapp-de-teste/respostas')).statusCode).toBe(HTTP_STATUS.OK);
    expect(mocks.listarRespostas).toHaveBeenCalledWith(TENANT);
  });

  it('número de teste inválido: 400 e nada é gravado', async () => {
    expect((await chamar('PUT', '/whatsapp-de-teste', { numero: '123' })).statusCode).toBe(
      HTTP_STATUS.BAD_REQUEST,
    );

    expect(mocks.definirNumeroDeTeste).not.toHaveBeenCalled();
  });

  it('lista o resumo 👍/👎', async () => {
    expect((await chamar('GET', '/avaliacoes')).statusCode).toBe(HTTP_STATUS.OK);
    expect(mocks.listarAvaliacoes).toHaveBeenCalledWith(TENANT);
  });
});
