import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  confirmarLote,
  consumidorRegistrado,
  registrarConsumidor,
  reservarLote,
} from '#core/eventos/eventos.js';

import { buscarOportunidadesParaEventos } from '../adapters/crm-outbox.repository.js';
import { DESPACHO_DE_EVENTOS } from '../constants.js';
import { confirmarEventos, drenarEventos } from './quadro-eventos.service.js';

vi.mock('#core/eventos/eventos.js', () => ({
  reservarLote: vi.fn(),
  confirmarLote: vi.fn(),
  consumidorRegistrado: vi.fn(),
  registrarConsumidor: vi.fn(),
}));

vi.mock('../adapters/crm-outbox.repository.js', () => ({
  buscarOportunidadesParaEventos: vi.fn(),
}));

const TENANT = 't1';
const LIMITE = 10;
const MS_POR_SEGUNDO = 1000;
const agora = () => new Date().toISOString();
const vencido = () =>
  new Date(Date.now() - (DESPACHO_DE_EVENTOS.VALIDADE_SEGUNDOS + 1) * MS_POR_SEGUNDO).toISOString();
const evento = (id, tipoEntidade, entidadeId, chaves = {}, criadoEm = agora()) => ({
  id,
  tenantId: TENANT,
  tipo: `${tipoEntidade}.updated`,
  entidade: { tipo: tipoEntidade, id: entidadeId },
  chaves,
  criadoEm,
});
const lote = (token, eventos, lidos = eventos.length) => ({
  tenantId: TENANT,
  token,
  eventos,
  lidos,
});

beforeEach(() => {
  vi.clearAllMocks();
  buscarOportunidadesParaEventos.mockResolvedValue([]);
  consumidorRegistrado.mockReturnValue(true);
});

describe('drenarEventos', () => {
  it('ids traz o token uma vez por evento lido, para o Kanban seguir pedindo lotes', async () => {
    const TRES_LIDOS = 3;

    reservarLote.mockResolvedValue([
      lote('k1', [evento('e1', 'deal', 'd1', { pipelineId: 'p1' }), evento('e2', 'form', 'f1')]),
      lote('k2', [evento('e3', 'deal', 'd2', { pipelineId: 'p1' })], TRES_LIDOS),
    ]);

    const { ids } = await drenarEventos(LIMITE);

    expect(ids).toEqual(['k1', 'k1', 'k2', 'k2', 'k2']);
  });

  it('lê pelo cursor do consumidor quadro, e ids são os tokens', async () => {
    reservarLote.mockResolvedValue([
      lote('k1', [evento('e1', 'deal', 'd1', { pipelineId: 'p1' })]),
    ]);

    expect(await drenarEventos(LIMITE)).toEqual({
      ids: ['k1'],
      eventos: [{ tenantId: TENANT, quadroRef: 'p1', entidadeId: 'd1' }],
    });

    expect(reservarLote).toHaveBeenCalledWith(DESPACHO_DE_EVENTOS.CONSUMIDOR, LIMITE);
  });

  it('registra o consumidor uma vez, sem reter eventos', async () => {
    consumidorRegistrado.mockReturnValue(false);
    reservarLote.mockResolvedValue([]);
    await drenarEventos(LIMITE);

    expect(registrarConsumidor).toHaveBeenCalledWith(
      expect.objectContaining({ nome: 'quadro', fonte: 'crm', retemEventos: false }),
    );

    consumidorRegistrado.mockReturnValue(true);
    await drenarEventos(LIMITE);
    expect(registrarConsumidor).toHaveBeenCalledTimes(1);
  });

  it('troca de funil (S2-015) avisa o quadro de destino e o de origem', async () => {
    reservarLote.mockResolvedValue([
      lote('k1', [evento('e1', 'deal', 'd1', { pipelineId: 'p2', pipelineAnteriorId: 'p1' })]),
    ]);

    expect((await drenarEventos(LIMITE)).eventos).toEqual([
      { tenantId: TENANT, quadroRef: 'p2', entidadeId: 'd1' },
      { tenantId: TENANT, quadroRef: 'p1', entidadeId: 'd1' },
    ]);
  });

  it('pessoa vira aviso em cada card dela', async () => {
    reservarLote.mockResolvedValue([lote('k1', [evento('e1', 'pessoa', 'l1')])]);

    buscarOportunidadesParaEventos.mockResolvedValue([
      { tenant_id: TENANT, pipeline_id: 'p1', id: 'd1' },
      { tenant_id: TENANT, pipeline_id: 'p2', id: 'd2' },
    ]);

    expect((await drenarEventos(LIMITE)).eventos).toEqual([
      { tenantId: TENANT, quadroRef: 'p1', entidadeId: 'd1' },
      { tenantId: TENANT, quadroRef: 'p2', entidadeId: 'd2' },
    ]);

    expect(buscarOportunidadesParaEventos).toHaveBeenCalledWith(['l1']);
  });

  it('outra entidade (formulário) é confirmada sem aviso', async () => {
    reservarLote.mockResolvedValue([
      lote('k1', [evento('e1', 'form', 'f1'), evento('e2', 'deal', 'd1', { pipelineId: 'p1' })]),
      lote('k2', [evento('e3', 'form', 'f2')]),
    ]);

    expect(await drenarEventos(LIMITE)).toEqual({
      ids: ['k1', 'k1', 'k2'],
      eventos: [{ tenantId: TENANT, quadroRef: 'p1', entidadeId: 'd1' }],
    });
  });

  it('evento antigo é confirmado sem aviso', async () => {
    reservarLote.mockResolvedValue([
      lote('k1', [evento('e1', 'deal', 'd1', { pipelineId: 'p1' }, vencido())]),
    ]);

    expect(await drenarEventos(LIMITE)).toEqual({ ids: ['k1'], eventos: [] });
  });
});

describe('confirmarEventos', () => {
  it('confirma cada token uma vez só, mesmo repetido por evento', async () => {
    await confirmarEventos(['k1', 'k1', 'k2', 'k1', 'k2']);
    expect(confirmarLote.mock.calls).toEqual([['k1'], ['k2']]);
  });

  it('sem tokens, não faz nada', async () => {
    await confirmarEventos([]);
    expect(confirmarLote).not.toHaveBeenCalled();
  });
});
