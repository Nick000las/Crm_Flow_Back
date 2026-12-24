/**
 * @file Testes da fonte de eventos do atendimento (C1): cada operação delega ao repository.
 * Repository simulado.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import * as repo from '../adapters/eventos.repository.js';
import { fonteDeEventosDoAtendimento as fonte } from './eventos-fonte.service.js';

vi.mock('../adapters/eventos.repository.js');

const PEDIDO = { tenantId: '00000000-0000-4000-8000-000000000001' };

beforeEach(() => vi.resetAllMocks());

describe('fonteDeEventosDoAtendimento', () => {
  it.each([
    ['tenantsComEventos', 'tenantsComEventos'],
    ['ler', 'lerEventos'],
    ['lerPorIds', 'lerEventosPorIds'],
    ['limpar', 'limparEventos'],
  ])('%s repassa o pedido a %s e devolve o resultado', async (operacao, funcao) => {
    repo[funcao].mockResolvedValue(['resultado']);

    expect(await fonte[operacao](PEDIDO)).toEqual(['resultado']);
    expect(repo[funcao]).toHaveBeenCalledWith(PEDIDO);
  });

  it('é imutável e expõe só as quatro operações', () => {
    expect(Object.isFrozen(fonte)).toBe(true);
    expect(Object.keys(fonte)).toEqual(['tenantsComEventos', 'ler', 'lerPorIds', 'limpar']);
  });
});
