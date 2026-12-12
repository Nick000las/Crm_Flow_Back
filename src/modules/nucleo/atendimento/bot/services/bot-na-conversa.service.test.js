/**
 * @file Testes do bot na conversa (S1-D07): estado, devolver ao bot e pausar, com o banco e os
 * avisos dublados.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { HTTP_STATUS } from '#shared/constants/index.js';

import {
  devolverAoBot,
  obterBotDaConversa,
  pausarBot,
  retomarPausasVencidas,
} from './bot-na-conversa.service.js';

const mocks = vi.hoisted(() => ({
  lerBotDaConversa: vi.fn(),
  encerrarPausaVencida: vi.fn(),
  encerrarPausasVencidas: vi.fn(),
  listarTenantsAtivosDoModulo: vi.fn(),
  devolverConversaAoBot: vi.fn(),
  pausarBotNaConversa: vi.fn(),
  retomarBotPausadoPorLoop: vi.fn(),
  avisarSemFalhar: vi.fn(),
  featureAtiva: vi.fn(),
  botEstaLigado: vi.fn(),
  modoObservacaoLigado: vi.fn(),
}));

vi.mock('#core/tenant/feature-flags.js', () => ({ featureAtiva: mocks.featureAtiva }));

vi.mock('#core/tenant/module-access.js', () => ({
  listarTenantsAtivosDoModulo: mocks.listarTenantsAtivosDoModulo,
}));

vi.mock('../../configuracao/services/bot.service.js', () => ({
  botEstaLigado: mocks.botEstaLigado,
}));

vi.mock('../../ferramentas/services/configuracao.service.js', () => ({
  modoObservacaoLigado: mocks.modoObservacaoLigado,
}));

vi.mock('../adapters/bot-na-conversa.repository.js', () => ({
  lerBotDaConversa: mocks.lerBotDaConversa,
  encerrarPausaVencida: mocks.encerrarPausaVencida,
  encerrarPausasVencidas: mocks.encerrarPausasVencidas,
  devolverConversaAoBot: mocks.devolverConversaAoBot,
  pausarBotNaConversa: mocks.pausarBotNaConversa,
}));

vi.mock('./anti-loop.service.js', () => ({
  retomarBotPausadoPorLoop: mocks.retomarBotPausadoPorLoop,
}));

vi.mock('../../services/avisar-conversa.service.js', () => ({
  avisarSemFalhar: mocks.avisarSemFalhar,
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const USUARIO = '00000000-0000-4000-8000-0000000000a1';
const OUTRO = '00000000-0000-4000-8000-0000000000a2';
const CONVERSA = '00000000-0000-4000-8000-0000000000b1';
const CANAL = '00000000-0000-4000-8000-0000000000c1';
const PRAZO = new Date('2026-12-08T13:00:00Z');
const DEVOLVIDO = new Date('2026-12-08T12:00:00Z');
const MINUTOS = 60;

const OPERADOR = { tenantId: TENANT, userId: USUARIO, role: 'OPERADOR' };
const MASTER = { tenantId: TENANT, userId: USUARIO, role: 'MASTER' };

/** @param {object} [extra] */
const linha = (extra = {}) => ({
  responsavelId: null,
  canalId: CANAL,
  status: 'aberta',
  modoIa: 'autopilot',
  pausadoAte: null,
  pausadoPorId: null,
  pausadoPorNome: null,
  devolvidoEm: null,
  devolvidoPorId: null,
  devolvidoPorNome: null,
  aguardandoHumano: false,
  pausadoPorLoop: false,
  saidaHumana: false,
  transbordoPendente: false,
  ...extra,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'info').mockImplementation(() => {});
  mocks.lerBotDaConversa.mockResolvedValue(linha());
  mocks.encerrarPausaVencida.mockResolvedValue(false);
  mocks.devolverConversaAoBot.mockResolvedValue(true);
  mocks.pausarBotNaConversa.mockResolvedValue(true);
  mocks.retomarBotPausadoPorLoop.mockResolvedValue(false);
  mocks.avisarSemFalhar.mockResolvedValue(undefined);
  mocks.featureAtiva.mockResolvedValue(true);
  mocks.botEstaLigado.mockResolvedValue(true);
  mocks.modoObservacaoLigado.mockResolvedValue(false);
});

describe('obterBotDaConversa', () => {
  it('humano na conversa: calado, com devolver e pausar', async () => {
    mocks.lerBotDaConversa.mockResolvedValue(
      linha({
        saidaHumana: true,
        devolvidoEm: DEVOLVIDO,
        devolvidoPorId: OUTRO,
        devolvidoPorNome: 'Bia',
      }),
    );

    await expect(obterBotDaConversa(OPERADOR, CONVERSA)).resolves.toEqual({
      bot: {
        conversaId: CONVERSA,
        ligado: true,
        modoIa: 'autopilot',
        calado: true,
        motivo: 'humano_na_conversa',
        pausa: null,
        devolvido: { em: DEVOLVIDO.toISOString(), por: { id: OUTRO, nome: 'Bia' } },
        aguardandoHumano: false,
        humanoNaConversa: true,
        pausadoPorLoop: false,
        podeDevolver: true,
        podePausar: true,
        quemResponde: {
          responde: 'humano',
          motivo: 'Uma pessoa da equipe já respondeu nesta conversa.',
          regraAplicada: 'humano_na_conversa',
          observa: false,
        },
      },
    });
  });

  it('pausado: traz o prazo e quem pausou', async () => {
    mocks.lerBotDaConversa.mockResolvedValue(
      linha({
        modoIa: 'desativado',
        pausadoAte: PRAZO,
        pausadoPorId: OUTRO,
        pausadoPorNome: 'Bia',
      }),
    );

    const { bot } = await obterBotDaConversa(OPERADOR, CONVERSA);

    expect(bot).toMatchObject({
      calado: true,
      motivo: 'pausado',
      pausa: { ate: PRAZO.toISOString(), por: { id: OUTRO, nome: 'Bia' } },
      podeDevolver: true,
    });
  });

  it('`ligado` segue a flag de IA e a chave do bot do canal', async () => {
    mocks.botEstaLigado.mockResolvedValueOnce(false);

    await expect(obterBotDaConversa(OPERADOR, CONVERSA)).resolves.toMatchObject({
      bot: { ligado: false },
    });

    expect(mocks.botEstaLigado).toHaveBeenCalledWith(TENANT, CANAL);

    mocks.featureAtiva.mockResolvedValueOnce(false);

    await expect(obterBotDaConversa(OPERADOR, CONVERSA)).resolves.toMatchObject({
      bot: { ligado: false },
    });
  });

  it('pausa vencida é encerrada na leitura e o inbox é avisado', async () => {
    mocks.encerrarPausaVencida.mockResolvedValue(true);

    const { bot } = await obterBotDaConversa(MASTER, CONVERSA);

    expect(bot).toMatchObject({ calado: false, motivo: null });
    expect(mocks.encerrarPausaVencida).toHaveBeenCalledWith(TENANT, CONVERSA);
    expect(mocks.avisarSemFalhar).toHaveBeenCalledWith(TENANT, CONVERSA, 'conversa');
  });

  it('conversa de outro operador ou inexistente: 404', async () => {
    mocks.lerBotDaConversa.mockResolvedValueOnce(linha({ responsavelId: OUTRO }));

    await expect(obterBotDaConversa(OPERADOR, CONVERSA)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });

    mocks.lerBotDaConversa.mockResolvedValueOnce(null);

    await expect(obterBotDaConversa(OPERADOR, CONVERSA)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });
  });
});

describe('obterBotDaConversa: quem responde (S2-AJ04)', () => {
  /** @param {object} extra */
  const regra = async (extra = {}) => {
    mocks.lerBotDaConversa.mockResolvedValue(linha(extra));

    const { bot } = await obterBotDaConversa(OPERADOR, CONVERSA);

    return bot.quemResponde.regraAplicada;
  };

  it.each([
    [{}, 'bot_ativo'],
    [{ modoIa: 'shadow' }, 'bot_em_sombra'],
    [{ modoIa: 'desativado', pausadoAte: PRAZO }, 'pausa_manual'],
    [{ modoIa: 'desativado' }, 'bot_desativado_na_conversa'],
    [{ saidaHumana: true }, 'humano_na_conversa'],
    [{ aguardandoHumano: true, transbordoPendente: true }, 'aguardando_humano'],
    [
      { aguardandoHumano: true, transbordoPendente: true, transbordoGatilho: 'etapa' },
      'etapa_parar_bot',
    ],
    [{ pausadoPorLoop: true }, 'pausado_por_loop'],
    [{ status: 'resolvida' }, 'conversa_resolvida'],
  ])('linha %o: %s', async (extra, esperada) => {
    await expect(regra(extra)).resolves.toBe(esperada);
  });

  it('o campo antigo `motivo` não muda (compatível): aguardando + loop segue `pausado_por_loop`', async () => {
    mocks.lerBotDaConversa.mockResolvedValue(
      linha({ aguardandoHumano: true, transbordoPendente: true, pausadoPorLoop: true }),
    );

    const { bot } = await obterBotDaConversa(OPERADOR, CONVERSA);

    expect(bot.motivo).toBe('pausado_por_loop');
    expect(bot.quemResponde.regraAplicada).toBe('aguardando_humano');
  });

  it('tenant: flag de IA, chave do bot e modo observação (que vale com o bot desligado)', async () => {
    mocks.featureAtiva.mockResolvedValueOnce(false);

    await expect(regra()).resolves.toBe('ia_desligada');
    expect(mocks.modoObservacaoLigado).not.toHaveBeenCalled();

    mocks.botEstaLigado.mockResolvedValueOnce(false);

    await expect(regra()).resolves.toBe('bot_desligado');

    mocks.botEstaLigado.mockResolvedValueOnce(false);
    mocks.modoObservacaoLigado.mockResolvedValueOnce(true);

    const { bot } = await obterBotDaConversa(OPERADOR, CONVERSA);

    expect(bot.quemResponde).toMatchObject({
      responde: 'humano',
      regraAplicada: 'observacao',
      observa: true,
    });
  });

  it('erro ao ler o modo observação: desligado, sem derrubar a leitura', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    mocks.modoObservacaoLigado.mockRejectedValueOnce(new Error('cache fora'));

    await expect(regra()).resolves.toBe('bot_ativo');
  });
});

describe('devolverAoBot', () => {
  it('marca o corte, encerra a pausa do anti-loop e avisa o inbox', async () => {
    mocks.lerBotDaConversa
      .mockResolvedValueOnce(linha({ aguardandoHumano: true, pausadoPorLoop: true }))
      .mockResolvedValueOnce(linha({ devolvidoEm: DEVOLVIDO, devolvidoPorId: USUARIO }));

    const { bot } = await devolverAoBot(OPERADOR, CONVERSA);

    expect(mocks.devolverConversaAoBot).toHaveBeenCalledWith(TENANT, {
      conversaId: CONVERSA,
      usuarioId: USUARIO,
    });

    expect(mocks.retomarBotPausadoPorLoop).toHaveBeenCalledWith({
      tenantId: TENANT,
      conversaId: CONVERSA,
      usuarioId: USUARIO,
    });

    expect(mocks.avisarSemFalhar).toHaveBeenCalledWith(TENANT, CONVERSA, 'transbordo');
    expect(bot).toMatchObject({ calado: false, motivo: null, podeDevolver: false });
  });

  it('MASTER só lê: 403 sem gravar', async () => {
    await expect(devolverAoBot(MASTER, CONVERSA)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.FORBIDDEN,
    });

    expect(mocks.devolverConversaAoBot).not.toHaveBeenCalled();
  });

  it('conversa resolvida: 409 `conversa_resolvida`', async () => {
    mocks.lerBotDaConversa.mockResolvedValue(linha({ status: 'resolvida' }));

    await expect(devolverAoBot(OPERADOR, CONVERSA)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
      details: { codigo: 'conversa_resolvida' },
    });

    expect(mocks.devolverConversaAoBot).not.toHaveBeenCalled();
  });

  it('resolvida no meio (a gravação não pegou): 409, sem mexer no anti-loop', async () => {
    mocks.devolverConversaAoBot.mockResolvedValue(false);

    await expect(devolverAoBot(OPERADOR, CONVERSA)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
    });

    expect(mocks.retomarBotPausadoPorLoop).not.toHaveBeenCalled();
  });
});

describe('pausarBot', () => {
  it('pausa com prazo e avisa o inbox', async () => {
    mocks.lerBotDaConversa
      .mockResolvedValueOnce(linha())
      .mockResolvedValueOnce(
        linha({ modoIa: 'desativado', pausadoAte: PRAZO, pausadoPorId: USUARIO }),
      );

    const { bot } = await pausarBot(OPERADOR, CONVERSA, { minutos: MINUTOS });

    expect(mocks.pausarBotNaConversa).toHaveBeenCalledWith(TENANT, {
      conversaId: CONVERSA,
      usuarioId: USUARIO,
      minutos: MINUTOS,
    });

    expect(mocks.avisarSemFalhar).toHaveBeenCalledWith(TENANT, CONVERSA, 'conversa');
    expect(bot).toMatchObject({ calado: true, motivo: 'pausado', podeDevolver: true });
  });

  it('desativado sem prazo: 409 `bot_desativado`', async () => {
    mocks.lerBotDaConversa.mockResolvedValue(linha({ modoIa: 'desativado' }));
    mocks.pausarBotNaConversa.mockResolvedValue(false);

    await expect(pausarBot(OPERADOR, CONVERSA, { minutos: MINUTOS })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
      details: { codigo: 'bot_desativado' },
    });
  });

  it('MASTER: 403; resolvida: 409', async () => {
    await expect(pausarBot(MASTER, CONVERSA, { minutos: MINUTOS })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.FORBIDDEN,
    });

    mocks.lerBotDaConversa.mockResolvedValue(linha({ status: 'resolvida' }));

    await expect(pausarBot(OPERADOR, CONVERSA, { minutos: MINUTOS })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
      details: { codigo: 'conversa_resolvida' },
    });

    expect(mocks.pausarBotNaConversa).not.toHaveBeenCalled();
  });
});

describe('retomarPausasVencidas (varredura do worker)', () => {
  const OUTRO_TENANT = '00000000-0000-4000-8000-000000000002';
  const OUTRA_CONVERSA = '00000000-0000-4000-8000-0000000000b2';
  const DUAS = 2;

  it('devolve o modo de antes em cada tenant e avisa o inbox de cada conversa', async () => {
    mocks.listarTenantsAtivosDoModulo.mockResolvedValue([
      { tenantId: TENANT },
      { tenantId: OUTRO_TENANT },
    ]);

    mocks.encerrarPausasVencidas
      .mockResolvedValueOnce([CONVERSA, OUTRA_CONVERSA])
      .mockResolvedValueOnce([]);

    await expect(retomarPausasVencidas()).resolves.toEqual({ retomadas: DUAS, falhas: 0 });

    expect(mocks.encerrarPausasVencidas).toHaveBeenCalledWith(TENANT, expect.any(Number));
    expect(mocks.encerrarPausasVencidas).toHaveBeenCalledWith(OUTRO_TENANT, expect.any(Number));

    expect(mocks.avisarSemFalhar.mock.calls).toEqual([
      [TENANT, CONVERSA, 'conversa'],
      [TENANT, OUTRA_CONVERSA, 'conversa'],
    ]);
  });

  it('um tenant que falha não para os outros', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    mocks.listarTenantsAtivosDoModulo.mockResolvedValue([
      { tenantId: TENANT },
      { tenantId: OUTRO_TENANT },
    ]);

    mocks.encerrarPausasVencidas
      .mockRejectedValueOnce(new Error('banco'))
      .mockResolvedValueOnce([OUTRA_CONVERSA]);

    await expect(retomarPausasVencidas()).resolves.toEqual({ retomadas: 1, falhas: 1 });
    expect(mocks.avisarSemFalhar).toHaveBeenCalledWith(OUTRO_TENANT, OUTRA_CONVERSA, 'conversa');
  });
});
