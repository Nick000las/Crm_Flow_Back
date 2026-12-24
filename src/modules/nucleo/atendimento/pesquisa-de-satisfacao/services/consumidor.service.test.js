/**
 * @file O consumidor do C1 da pesquisa de satisfação (S2-F04): registra uma vez e processa.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  consumidorRegistrado,
  processarConsumidor,
  registrarConsumidor,
} from '#core/eventos/eventos.js';

import { CONSUMIDOR_DA_PESQUISA } from '../constants.js';
import { processarEventosDaPesquisa, registrarConsumidorDaPesquisa } from './consumidor.service.js';
import { tratarConversaResolvida } from './pesquisa.service.js';

vi.mock('#core/eventos/eventos.js', () => ({
  consumidorRegistrado: vi.fn(),
  processarConsumidor: vi.fn(),
  registrarConsumidor: vi.fn(),
}));

vi.mock('./pesquisa.service.js', () => ({ tratarConversaResolvida: vi.fn() }));

beforeEach(() => {
  vi.resetAllMocks();
});

describe('registrarConsumidorDaPesquisa', () => {
  it('registra o consumidor de conversa resolvida com o handler da pesquisa', () => {
    registrarConsumidorDaPesquisa();

    expect(registrarConsumidor).toHaveBeenCalledWith({
      nome: CONSUMIDOR_DA_PESQUISA.NOME,
      fonte: 'atendimento',
      tipos: ['conversa.resolvida'],
      handler: tratarConversaResolvida,
    });
  });

  it('já registrado: não registra de novo', () => {
    vi.mocked(consumidorRegistrado).mockReturnValue(true);

    registrarConsumidorDaPesquisa();

    expect(registrarConsumidor).not.toHaveBeenCalled();
  });
});

describe('processarEventosDaPesquisa', () => {
  it('registra, processa o consumidor e devolve o resultado', async () => {
    vi.mocked(processarConsumidor).mockResolvedValue({ processados: 1 });

    await expect(processarEventosDaPesquisa()).resolves.toEqual({ processados: 1 });
    expect(registrarConsumidor).toHaveBeenCalledTimes(1);
    expect(processarConsumidor).toHaveBeenCalledWith(CONSUMIDOR_DA_PESQUISA.NOME);
  });
});
