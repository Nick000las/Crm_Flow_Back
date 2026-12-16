/**
 * @file Testes de rota das leituras do inbox (S1-E01): papel, flag, validação da query e
 * delegação ao service.
 */
import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { registerErrorHandlers } from '#core/errors/error-handler.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { BUSCA_DO_INBOX, PAGINACAO_DO_INBOX } from '../constants.js';
import { registrarInbox } from '../registro.js';
import {
  contarConversas,
  listarConversas,
  listarMensagens,
  obterConversa,
} from '../services/inbox.service.js';

const flag = vi.hoisted(() => ({ ligada: true, pedidas: [] }));

vi.mock('#core/tenant/feature-flags.js', async () => {
  const { AppError } = await import('#core/errors/app-error.js');
  const { HTTP_STATUS } = await import('#shared/constants/index.js');

  return {
    exigirFeature: vi.fn((chave) => {
      flag.pedidas.push(chave);

      return async () => {
        if (!flag.ligada) {
          throw new AppError({
            statusCode: HTTP_STATUS.FORBIDDEN,
            code: 'FEATURE_NOT_ENABLED',
            message: 'x',
          });
        }
      };
    }),
  };
});

vi.mock('../services/inbox.service.js', () => ({
  contarConversas: vi.fn(),
  listarConversas: vi.fn(),
  listarMensagens: vi.fn(),
  obterConversa: vi.fn(),
}));

vi.mock('../services/vinculo.service.js', () => ({
  buscarPessoasDaConversa: vi.fn(),
  vincularPessoaAConversa: vi.fn(),
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const USUARIO = '00000000-0000-4000-8000-0000000000a1';
const CONVERSA = '00000000-0000-4000-8000-0000000000c1';
const LIMITE = 10;
/** Contagens que o service devolve à rota (valores distintos para ver o mapa). */
const CONTAGENS_DA_ROTA_MINHAS = 1;
const CONTAGENS_DA_ROTA_SEM_DONO = 2;
const CONTAGENS_DA_ROTA_COM_BOT = 3;
const CONTAGENS_DA_ROTA_AGUARDANDO_HUMANO = 4;
const CONTAGENS_DA_ROTA_ENCERRADAS = 5;
const CONTAGENS_DA_ROTA = Object.freeze({
  minhas: CONTAGENS_DA_ROTA_MINHAS,
  semDono: CONTAGENS_DA_ROTA_SEM_DONO,
  comBot: CONTAGENS_DA_ROTA_COM_BOT,
  aguardandoHumano: CONTAGENS_DA_ROTA_AGUARDANDO_HUMANO,
  encerradas: CONTAGENS_DA_ROTA_ENCERRADAS,
});
const URL_LISTA = '/atendimento/conversas';
const URL_CONVERSA = `/atendimento/conversas/${CONVERSA}`;
const URL_MENSAGENS = `${URL_CONVERSA}/mensagens`;

let app;

beforeEach(async () => {
  vi.clearAllMocks();
  flag.ligada = true;
  listarConversas.mockResolvedValue({ itens: [], proximoCursor: null });

  contarConversas.mockResolvedValue({
    minhas: 0,
    semDono: 0,
    comBot: 0,
    aguardandoHumano: 0,
    encerradas: 0,
  });

  listarMensagens.mockResolvedValue({ itens: [], proximoCursor: null });
  obterConversa.mockResolvedValue({ id: CONVERSA });

  if (app) {
    await app.close();
  }

  app = Fastify();
  app.decorateRequest('tenantContext', null);

  app.addHook('onRequest', async (req) => {
    req.tenantContext = {
      tenantId: TENANT,
      userId: USUARIO,
      role: req.headers['x-papel'] ?? 'OPERADOR',
    };
  });

  registerErrorHandlers(app);
  registrarInbox(app);
  await app.ready();
});

const pedir = (url, papel = 'OPERADOR') =>
  app.inject({ method: 'GET', url, headers: { 'x-papel': papel } });

describe('papel e flag', () => {
  it.each(['MASTER', 'DONO', 'OPERADOR'])('%s lê as três rotas', async (papel) => {
    for (const url of [URL_LISTA, URL_CONVERSA, URL_MENSAGENS]) {
      expect((await pedir(url, papel)).statusCode).toBe(HTTP_STATUS.OK);
    }
  });

  it('BOT leva 403 e nada é lido', async () => {
    for (const url of [URL_LISTA, URL_CONVERSA, URL_MENSAGENS]) {
      expect((await pedir(url, 'BOT')).statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    }

    expect(listarConversas).not.toHaveBeenCalled();
    expect(obterConversa).not.toHaveBeenCalled();
    expect(listarMensagens).not.toHaveBeenCalled();
  });

  it('exige a flag atendimento.inbox: desligada, 403', async () => {
    expect(flag.pedidas).toContain('atendimento.inbox');
    expect(exigirFeature).toHaveBeenCalledWith('atendimento.inbox');

    flag.ligada = false;

    expect((await pedir(URL_LISTA, 'DONO')).statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(listarConversas).not.toHaveBeenCalled();
  });
});

describe('GET /atendimento/conversas', () => {
  it('sem query: escopo todas e o limite padrão', async () => {
    await pedir(URL_LISTA);

    expect(listarConversas).toHaveBeenCalledWith(
      { tenantId: TENANT, userId: USUARIO, role: 'OPERADOR' },
      { escopo: 'todas', limite: PAGINACAO_DO_INBOX.CONVERSAS_PADRAO },
    );
  });

  it('repassa escopo, status (lista sem repetição), limite e cursor', async () => {
    await pedir(
      `${URL_LISTA}?escopo=minhas&status=aberta,pausada,aberta&limite=${LIMITE}&cursor=abc`,
    );

    expect(listarConversas).toHaveBeenCalledWith(expect.any(Object), {
      escopo: 'minhas',
      status: ['aberta', 'pausada'],
      limite: LIMITE,
      cursor: 'abc',
    });
  });

  it.each([
    ['escopo desconhecido', 'escopo=outras'],
    ['status desconhecido', 'status=aberta,apagada'],
    ['limite acima do máximo', `limite=${PAGINACAO_DO_INBOX.CONVERSAS_MAXIMO + 1}`],
    ['limite zero', 'limite=0'],
    ['parâmetro a mais', 'tenantId=x'],
  ])('%s: 400 sem chamar o service', async (_caso, query) => {
    expect((await pedir(`${URL_LISTA}?${query}`)).statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(listarConversas).not.toHaveBeenCalled();
  });

  it('devolve o que o service devolve', async () => {
    listarConversas.mockResolvedValue({ itens: [{ id: CONVERSA }], proximoCursor: 'c2' });

    const resposta = await pedir(URL_LISTA);

    expect(resposta.json()).toMatchObject({
      data: { itens: [{ id: CONVERSA }], proximoCursor: 'c2' },
    });
  });
});

describe('GET /atendimento/conversas (S2-G04: busca)', () => {
  it('repassa o texto aparado junto com os demais filtros', async () => {
    await pedir(`${URL_LISTA}?busca=%20Maria%20Silva%20&status=aberta&etiquetas=${CONVERSA}`);

    expect(listarConversas).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({ busca: 'Maria Silva', status: ['aberta'] }),
    );
  });

  it.each([
    ['curta demais', 'busca=a'],
    ['só espaços', 'busca=%20%20'],
    ['longa demais', `busca=${'x'.repeat(BUSCA_DO_INBOX.MAXIMO + 1)}`],
  ])('busca %s: 400 sem chamar o service', async (_caso, query) => {
    expect((await pedir(`${URL_LISTA}?${query}`)).statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(listarConversas).not.toHaveBeenCalled();
  });
});

describe('GET /atendimento/conversas (INB-03: recorte do bot)', () => {
  it('repassa o recorte com o escopo e o status', async () => {
    await pedir(`${URL_LISTA}?escopo=sem_dono&recorte=aguardando_humano&status=aberta,pausada`);

    expect(listarConversas).toHaveBeenCalledWith(expect.any(Object), {
      escopo: 'sem_dono',
      recorte: 'aguardando_humano',
      status: ['aberta', 'pausada'],
      limite: PAGINACAO_DO_INBOX.CONVERSAS_PADRAO,
    });
  });

  it('recorte fora da lista: 400 sem consultar', async () => {
    const resposta = await pedir(`${URL_LISTA}?recorte=arquivadas`);

    expect(resposta.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(listarConversas).not.toHaveBeenCalled();
  });
});

describe('GET /atendimento/conversas/contagens (INB-03)', () => {
  it('responde as cinco contagens, sem confundir com a conversa de id "contagens"', async () => {
    contarConversas.mockResolvedValue(CONTAGENS_DA_ROTA);

    const resposta = await pedir(`${URL_LISTA}/contagens`, 'DONO');

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);

    expect(resposta.json().data).toEqual(CONTAGENS_DA_ROTA);

    expect(contarConversas).toHaveBeenCalledWith({
      tenantId: TENANT,
      userId: USUARIO,
      role: 'DONO',
    });

    expect(obterConversa).not.toHaveBeenCalled();
  });

  it('BOT leva 403 e nada é contado', async () => {
    expect((await pedir(`${URL_LISTA}/contagens`, 'BOT')).statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(contarConversas).not.toHaveBeenCalled();
  });
});

describe('GET /atendimento/conversas/:conversaId e /mensagens', () => {
  it('id que não é uuid: 400 sem chamar o service', async () => {
    expect((await pedir('/atendimento/conversas/nao-e-uuid')).statusCode).toBe(
      HTTP_STATUS.BAD_REQUEST,
    );

    expect((await pedir('/atendimento/conversas/nao-e-uuid/mensagens')).statusCode).toBe(
      HTTP_STATUS.BAD_REQUEST,
    );

    expect(obterConversa).not.toHaveBeenCalled();
    expect(listarMensagens).not.toHaveBeenCalled();
  });

  it('cabeçalho: repassa o id', async () => {
    await pedir(URL_CONVERSA, 'DONO');

    expect(obterConversa).toHaveBeenCalledWith(
      { tenantId: TENANT, userId: USUARIO, role: 'DONO' },
      CONVERSA,
    );
  });

  it('mensagens: limite padrão; limite e cursor repassados; acima do máximo, 400', async () => {
    await pedir(URL_MENSAGENS);

    expect(listarMensagens).toHaveBeenLastCalledWith(expect.any(Object), CONVERSA, {
      limite: PAGINACAO_DO_INBOX.MENSAGENS_PADRAO,
    });

    await pedir(`${URL_MENSAGENS}?limite=${LIMITE}&cursor=abc`);

    expect(listarMensagens).toHaveBeenLastCalledWith(expect.any(Object), CONVERSA, {
      limite: LIMITE,
      cursor: 'abc',
    });

    const acima = await pedir(`${URL_MENSAGENS}?limite=${PAGINACAO_DO_INBOX.MENSAGENS_MAXIMO + 1}`);

    expect(acima.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
  });

  it('404 do service passa adiante', async () => {
    const { erroNaoEncontrado } = await import('#core/errors/app-error.js');

    obterConversa.mockRejectedValue(erroNaoEncontrado('Conversa não encontrada'));

    expect((await pedir(URL_CONVERSA)).statusCode).toBe(HTTP_STATUS.NOT_FOUND);
  });
});
