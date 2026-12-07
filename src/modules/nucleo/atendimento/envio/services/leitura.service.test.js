/**
 * @file Testes da leitura e do "digitando" (S1-A06): lida ao abrir (com a visibilidade do inbox),
 * digitando antes de responder, sem repetir a mesma mensagem recebida, modo sombra e nada que
 * impeça o envio.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AppError } from '#core/errors/app-error.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import { erroDoCanal } from '../../canais/erro-do-canal.js';
import { MODOS_DA_IA, TIPOS_DE_ENVIO } from '../../constants.js';
import { TEMPO_LIMITE_DO_AVISO_MS } from '../constants.js';
import { avisarAntesDeEnviar, marcarConversaComoLida } from './leitura.service.js';

const mocks = vi.hoisted(() => ({
  obterAdaptador: vi.fn(),
  buscarConversaParaEnvio: vi.fn(),
  buscarUltimaRecebida: vi.fn(),
  cache: new Map(),
}));

vi.mock('#core/cache/cache.js', () => ({
  cacheGet: vi.fn(async (chave) => mocks.cache.get(chave)),
  cacheSet: vi.fn(async (chave, valor) => {
    mocks.cache.set(chave, valor);
  }),
}));

vi.mock('../../canais/adaptadores.js', () => ({ obterAdaptador: mocks.obterAdaptador }));

vi.mock('../adapters/envio.repository.js', () => ({
  buscarConversaParaEnvio: mocks.buscarConversaParaEnvio,
  buscarUltimaRecebida: mocks.buscarUltimaRecebida,
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const CONVERSA = '00000000-0000-4000-8000-0000000000c2';
const CANAL = '00000000-0000-4000-8000-0000000000c1';
const OPERADOR = '00000000-0000-4000-8000-0000000000b1';
const OUTRO_OPERADOR = '00000000-0000-4000-8000-0000000000b2';
const PARA = '5511911112222';
const ID_RECEBIDA = 'wamid.FICTICIO.ENTRADA.0001';
const ID_NOVA = 'wamid.FICTICIO.ENTRADA.0002';
const TIPO_FALSO = 'canal_falso';
const DUAS_VEZES = 2;

let adaptador;
let avisos;
let erros;

/** @param {Partial<{ responsavelId: string | null }>} [extra] */
const conversa = (extra = {}) => ({
  id: CONVERSA,
  canalId: CANAL,
  canalTipo: TIPO_FALSO,
  status: 'aberta',
  modoIa: MODOS_DA_IA.SHADOW,
  responsavelId: null,
  ...extra,
});

/** Posse como `tomarPosseDoEnvio` devolve. */
const posse = (extra = {}) => ({
  mensagemId: '00000000-0000-4000-8000-0000000000a1',
  conversaId: CONVERSA,
  canalId: CANAL,
  canalTipo: TIPO_FALSO,
  para: PARA,
  modoIa: MODOS_DA_IA.AUTOPILOT,
  tipoEnvio: TIPOS_DE_ENVIO.MANUAL,
  ...extra,
});

const logs = () => [...avisos.mock.calls, ...erros.mock.calls].flat().join('\n');

beforeEach(() => {
  vi.clearAllMocks();
  mocks.cache.clear();
  avisos = vi.spyOn(console, 'warn').mockImplementation(() => {});
  erros = vi.spyOn(console, 'error').mockImplementation(() => {});

  adaptador = {
    marcarComoLida: vi.fn().mockResolvedValue(undefined),
    indicarDigitando: vi.fn().mockResolvedValue(undefined),
  };

  mocks.obterAdaptador.mockImplementation(() => adaptador);
  mocks.buscarConversaParaEnvio.mockResolvedValue(conversa());
  mocks.buscarUltimaRecebida.mockResolvedValue(ID_RECEBIDA);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('marcarConversaComoLida (ao abrir)', () => {
  const ator = { usuarioId: OPERADOR, papel: ROLES.OPERADOR };

  it('marca a última mensagem recebida como lida e guarda o id marcado', async () => {
    const resultado = await marcarConversaComoLida({
      tenantId: TENANT,
      conversaId: CONVERSA,
      ator,
    });

    expect(resultado).toEqual({ marcada: true });

    expect(adaptador.marcarComoLida).toHaveBeenCalledWith({
      tenantId: TENANT,
      canalId: CANAL,
      externalId: ID_RECEBIDA,
    });

    expect(mocks.cache.size).toBe(1);
  });

  it('a mesma mensagem recebida não vai duas vezes à Meta', async () => {
    await marcarConversaComoLida({ tenantId: TENANT, conversaId: CONVERSA, ator });

    const segunda = await marcarConversaComoLida({ tenantId: TENANT, conversaId: CONVERSA, ator });

    expect(segunda).toEqual({ marcada: false, motivo: 'ja_marcada' });
    expect(adaptador.marcarComoLida).toHaveBeenCalledTimes(1);
  });

  it('chega mensagem nova: marca de novo', async () => {
    await marcarConversaComoLida({ tenantId: TENANT, conversaId: CONVERSA, ator });
    mocks.buscarUltimaRecebida.mockResolvedValue(ID_NOVA);

    const resultado = await marcarConversaComoLida({
      tenantId: TENANT,
      conversaId: CONVERSA,
      ator,
    });

    expect(resultado).toEqual({ marcada: true });
    expect(adaptador.marcarComoLida).toHaveBeenCalledTimes(DUAS_VEZES);
  });

  it('cliente que nunca mandou nada: não chama a Meta', async () => {
    mocks.buscarUltimaRecebida.mockResolvedValue(null);

    const resultado = await marcarConversaComoLida({
      tenantId: TENANT,
      conversaId: CONVERSA,
      ator,
    });

    expect(resultado).toEqual({ marcada: false, motivo: 'sem_mensagem_recebida' });
    expect(adaptador.marcarComoLida).not.toHaveBeenCalled();
  });

  it('OPERADOR sem a conversa (de outro operador) → 404, sem ir à Meta', async () => {
    mocks.buscarConversaParaEnvio.mockResolvedValue(conversa({ responsavelId: OUTRO_OPERADOR }));

    const erro = await marcarConversaComoLida({
      tenantId: TENANT,
      conversaId: CONVERSA,
      ator,
    }).catch((e) => e);

    expect(erro).toBeInstanceOf(AppError);
    expect(erro.statusCode).toBe(HTTP_STATUS.NOT_FOUND);
    expect(adaptador.marcarComoLida).not.toHaveBeenCalled();
  });

  it('papel sem acesso ao inbox (BOT) → 404', async () => {
    const erro = await marcarConversaComoLida({
      tenantId: TENANT,
      conversaId: CONVERSA,
      ator: { usuarioId: OPERADOR, papel: ROLES.BOT },
    }).catch((e) => e);

    expect(erro.statusCode).toBe(HTTP_STATUS.NOT_FOUND);
    expect(adaptador.marcarComoLida).not.toHaveBeenCalled();
  });

  it('falha do canal não vira erro: volta marcada false, e o log só leva o código', async () => {
    adaptador.marcarComoLida.mockRejectedValue(erroDoCanal('token_invalido'));

    const resultado = await marcarConversaComoLida({
      tenantId: TENANT,
      conversaId: CONVERSA,
      ator,
    });

    expect(resultado).toEqual({ marcada: false, motivo: 'falhou_no_canal' });
    expect(logs()).toContain('token_invalido');
    expect(logs()).not.toContain(PARA);
  });
});

describe('avisarAntesDeEnviar (ao responder)', () => {
  it('manda "digitando" com o id da última recebida, antes do envio, e guarda o id', async () => {
    await avisarAntesDeEnviar({ tenantId: TENANT, adaptador, posse: posse() });

    expect(adaptador.indicarDigitando).toHaveBeenCalledWith({
      tenantId: TENANT,
      canalId: CANAL,
      para: PARA,
      externalId: ID_RECEBIDA,
    });

    expect(mocks.cache.size).toBe(1);
  });

  it('sem mensagem recebida, não chama a Meta', async () => {
    mocks.buscarUltimaRecebida.mockResolvedValue(null);

    await avisarAntesDeEnviar({ tenantId: TENANT, adaptador, posse: posse() });

    expect(adaptador.indicarDigitando).not.toHaveBeenCalled();
  });

  it('modo sombra com mensagem de IA: não mostra nada (nem "lida", nem "digitando")', async () => {
    await avisarAntesDeEnviar({
      tenantId: TENANT,
      adaptador,
      posse: posse({ modoIa: MODOS_DA_IA.SHADOW, tipoEnvio: TIPOS_DE_ENVIO.IA }),
    });

    expect(mocks.buscarUltimaRecebida).not.toHaveBeenCalled();
    expect(adaptador.indicarDigitando).not.toHaveBeenCalled();
  });

  it('modo sombra com mensagem manual (humano) mostra "digitando" normalmente', async () => {
    await avisarAntesDeEnviar({
      tenantId: TENANT,
      adaptador,
      posse: posse({ modoIa: MODOS_DA_IA.SHADOW, tipoEnvio: TIPOS_DE_ENVIO.MANUAL }),
    });

    expect(adaptador.indicarDigitando).toHaveBeenCalledTimes(1);
  });

  it('o adaptador falha (até token inválido): não lança, e o log só leva o código', async () => {
    adaptador.indicarDigitando.mockRejectedValue(erroDoCanal('token_invalido'));

    await expect(
      avisarAntesDeEnviar({ tenantId: TENANT, adaptador, posse: posse() }),
    ).resolves.toBeUndefined();

    expect(logs()).toContain('token_invalido');
    expect(logs()).not.toContain(PARA);
  });

  it('o banco falha ao ler a última recebida: não lança', async () => {
    mocks.buscarUltimaRecebida.mockRejectedValue(new Error('banco fora'));

    await expect(
      avisarAntesDeEnviar({ tenantId: TENANT, adaptador, posse: posse() }),
    ).resolves.toBeUndefined();

    expect(adaptador.indicarDigitando).not.toHaveBeenCalled();
  });

  it('a Meta demora mais que o limite: segue sem esperar', async () => {
    vi.useFakeTimers();
    adaptador.indicarDigitando.mockReturnValue(new Promise(() => {}));

    const pendente = avisarAntesDeEnviar({ tenantId: TENANT, adaptador, posse: posse() });

    await vi.advanceTimersByTimeAsync(TEMPO_LIMITE_DO_AVISO_MS);

    await expect(pendente).resolves.toBeUndefined();
  });
});

describe('marcarConversaComoLida por papel (EQP-06, S1-E05)', () => {
  it.each([
    [ROLES.DONO, OUTRO_OPERADOR, true],
    [ROLES.OPERADOR, OPERADOR, true],
    [ROLES.OPERADOR, null, true],
    [ROLES.OPERADOR, OUTRO_OPERADOR, false],
    [ROLES.BOT, null, false],
  ])('%s, conversa com responsável %s: vê = %s', async (papel, responsavelId, ve) => {
    mocks.buscarConversaParaEnvio.mockResolvedValue(conversa({ responsavelId }));

    const resultado = await marcarConversaComoLida({
      tenantId: TENANT,
      conversaId: CONVERSA,
      ator: { usuarioId: OPERADOR, papel },
    }).catch((e) => e);

    if (ve) {
      expect(resultado).toEqual({ marcada: true });
    } else {
      expect(resultado.statusCode).toBe(HTTP_STATUS.NOT_FOUND);
      expect(adaptador.marcarComoLida).not.toHaveBeenCalled();
    }
  });
});
