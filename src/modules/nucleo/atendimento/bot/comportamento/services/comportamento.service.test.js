/* eslint-disable no-magic-numbers -- contagens literais nos casos */
/**
 * @file O comportamento do bot na rodada (S2-G09): nunca lança; na falha, o padrão seguro.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { lerConfiguracao } from '#core/configuracao-tenant/configuracao-tenant.service.js';
import { LIMITES_DO_LOOP } from '#modules/nucleo/atendimento/bot/protecao/constants.js';

import {
  contarMensagensDoBot,
  lerIdExternoDaMensagem,
} from '../adapters/comportamento.repository.js';
import { PADRAO_DO_COMPORTAMENTO } from '../configuracao.js';
import { CHAVE_DO_COMPORTAMENTO, DIVISAO } from '../constants.js';
import {
  idExternoParaCitar,
  lerComportamentoDoBot,
  mensagensDoBotNaConversa,
} from './comportamento.service.js';

vi.mock('#core/configuracao-tenant/configuracao-tenant.service.js');
vi.mock('../adapters/comportamento.repository.js');

const TENANT = '00000000-0000-4000-8000-000000000001';
const PEDIDO = { conversaId: 'conversa', mensagemId: 'mensagem' };

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('lerComportamentoDoBot', () => {
  it('devolve o que o tenant gravou', async () => {
    const gravado = { ...PADRAO_DO_COMPORTAMENTO, responderCitando: true };

    vi.mocked(lerConfiguracao).mockResolvedValue(gravado);

    await expect(lerComportamentoDoBot(TENANT)).resolves.toEqual(gravado);
    expect(lerConfiguracao).toHaveBeenCalledWith(TENANT, CHAVE_DO_COMPORTAMENTO);
  });

  it.each([
    ['valor fora do esquema', () => Promise.resolve({ responderCitando: 'sim' })],
    ['erro de leitura', () => Promise.reject(new Error('banco'))],
  ])('%s → tudo desligado', async (_caso, leitura) => {
    vi.mocked(lerConfiguracao).mockImplementation(leitura);

    await expect(lerComportamentoDoBot(TENANT)).resolves.toEqual(PADRAO_DO_COMPORTAMENTO);
  });
});

describe('idExternoParaCitar', () => {
  it('devolve o id da Meta da mensagem do tenant', async () => {
    vi.mocked(lerIdExternoDaMensagem).mockResolvedValue('wamid.1');

    await expect(idExternoParaCitar(TENANT, PEDIDO)).resolves.toBe('wamid.1');
    expect(lerIdExternoDaMensagem).toHaveBeenCalledWith(TENANT, PEDIDO);
  });

  it('com erro, sai sem citar', async () => {
    vi.mocked(lerIdExternoDaMensagem).mockRejectedValue(new Error('banco'));

    await expect(idExternoParaCitar(TENANT, PEDIDO)).resolves.toBeNull();
  });
});

describe('mensagensDoBotNaConversa', () => {
  it('conta nas janelas do anti-loop e no dia', async () => {
    const contagem = { curta: 1, longa: 2, dia: 3 };

    vi.mocked(contarMensagensDoBot).mockResolvedValue(contagem);

    await expect(mensagensDoBotNaConversa(TENANT, 'conversa')).resolves.toEqual(contagem);

    expect(contarMensagensDoBot).toHaveBeenCalledWith(TENANT, {
      conversaId: 'conversa',
      curtaSegundos: LIMITES_DO_LOOP.JANELA_CURTA_SEGUNDOS,
      longaSegundos: LIMITES_DO_LOOP.JANELA_LONGA_SEGUNDOS,
      diaSegundos: DIVISAO.JANELA_DO_DIA_SEGUNDOS,
    });
  });

  it('com erro, a contagem vem cheia (a resposta não é dividida)', async () => {
    vi.mocked(contarMensagensDoBot).mockRejectedValue(new Error('banco'));

    await expect(mensagensDoBotNaConversa(TENANT, 'conversa')).resolves.toEqual({
      curta: LIMITES_DO_LOOP.MAX_RESPOSTAS_NA_JANELA_CURTA,
      longa: LIMITES_DO_LOOP.MAX_RESPOSTAS_NA_JANELA_LONGA,
      dia: DIVISAO.MAX_MENSAGENS_DO_BOT_NO_DIA,
    });
  });
});
