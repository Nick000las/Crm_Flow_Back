import { beforeEach, describe, expect, it, vi } from 'vitest';

import { fonteDeEventos } from '#core/registry/modules.js';

import { SEQ_ZERADO } from './constants.js';
import { registrarConsumidor, reservarLote } from './eventos.js';
import {
  avancarCursor,
  buscarConsumidor,
  garantirCursores,
  lerHorizonte,
  posicaoMinimaDoConsumidor,
  reservarCursor,
} from './eventos.repository.js';
import { decodificarToken } from './regras.js';

vi.mock('./eventos.repository.js', () => ({
  avancarCursor: vi.fn(),
  avancarCursoresOciosos: vi.fn(),
  avancarVarredura: vi.fn(),
  buscarConsumidor: vi.fn(),
  garantirCursores: vi.fn(),
  gravarFalho: vi.fn(),
  idsFalhosPreservados: vi.fn(),
  lerHorizonte: vi.fn(),
  liberarCursor: vi.fn(),
  listarFalhosPendentes: vi.fn(),
  marcarAviso: vi.fn(),
  marcarReprocessado: vi.fn(),
  posicaoMinimaDoConsumidor: vi.fn(),
  posicaoMinimaParaLimpeza: vi.fn(),
  registrarFalha: vi.fn(),
  registrarFalhaNoReprocesso: vi.fn(),
  reservarCursor: vi.fn(),
  salvarConsumidor: vi.fn(),
}));

vi.mock('#core/registry/modules.js', () => ({
  fonteDeEventos: vi.fn(),
  fontesDeEventos: vi.fn(),
}));

vi.mock('#core/notificacoes/notificacoes.js', () => ({
  criarNotificacoes: vi.fn(),
  donosAtivosDoTenant: vi.fn(),
}));

const NOME = 'teste-lote';
const ATE = '1000';
const LIMITE = 5;
const POUCOS = 3;
const MUITOS = 10;
const ALGUNS = 4;
/** Eventos que cada tenant tem para ler. */
const DISPONIVEIS = { t1: POUCOS, t2: MUITOS, t3: ALGUNS };
const TENANTS = Object.keys(DISPONIVEIS);

/** Eventos `deal.updated` do tenant, em ordem, com a posição. */
const eventosDe = (tenantId, quantos) =>
  Array.from({ length: quantos }, (_, indice) => ({
    id: `${tenantId}-e${indice}`,
    tenantId,
    tipo: 'deal.updated',
    entidade: { tipo: 'deal', id: 'd1' },
    chaves: {},
    criadoEm: new Date(0).toISOString(),
    txid: '900',
    seq: String(indice + 1),
  }));

const fonte = {
  tenantsComEventos: vi.fn(),
  ler: vi.fn(),
  lerPorIds: vi.fn(),
  limpar: vi.fn(),
};

registrarConsumidor({ nome: NOME, fonte: 'crm', tipos: ['deal.*'], retemEventos: false });

beforeEach(() => {
  vi.clearAllMocks();
  fonteDeEventos.mockReturnValue(fonte);
  buscarConsumidor.mockResolvedValue({ nome: NOME, fonte: 'crm', ativo: true });
  lerHorizonte.mockResolvedValue({ ateTxid: ATE, agora: new Date() });
  posicaoMinimaDoConsumidor.mockResolvedValue('1');
  fonte.tenantsComEventos.mockResolvedValue(TENANTS);
  garantirCursores.mockResolvedValue(TENANTS);
  reservarCursor.mockResolvedValue({ txid: '1', seq: SEQ_ZERADO, tentativas: 0, reserva: 'r' });

  fonte.ler.mockImplementation(async ({ tenantId, limite }) =>
    eventosDe(tenantId, Math.min(limite, DISPONIVEIS[tenantId])),
  );
});

describe('reservarLote', () => {
  it('limita o total de eventos somando os tenants', async () => {
    const lotes = await reservarLote(NOME, LIMITE);

    expect(lotes.map((lote) => [lote.tenantId, lote.lidos])).toEqual([
      ['t1', DISPONIVEIS.t1],
      ['t2', LIMITE - DISPONIVEIS.t1],
    ]);

    expect(fonte.ler.mock.calls.map(([consulta]) => consulta.limite)).toEqual([
      LIMITE,
      LIMITE - DISPONIVEIS.t1,
    ]);

    // O terceiro tenant fica para a próxima rodada: nem é reservado.
    expect(reservarCursor).toHaveBeenCalledTimes(lotes.length);
  });

  it('o token leva até onde o tenant foi lido', async () => {
    const [primeiro, segundo] = await reservarLote(NOME, LIMITE);

    // Leu tudo o que tinha: o cursor pode ir até o horizonte.
    expect(decodificarToken(primeiro.token).posicao).toEqual({ txid: ATE, seq: SEQ_ZERADO });

    // Cortado pelo limite: para no último evento lido.
    expect(decodificarToken(segundo.token).posicao).toEqual({
      txid: '900',
      seq: String(LIMITE - DISPONIVEIS.t1),
    });

    expect(primeiro.eventos[0]).not.toHaveProperty('txid');
    expect(primeiro.eventos[0]).not.toHaveProperty('seq');
  });

  it('tenant sem nada a entregar anda na hora e não vira lote', async () => {
    fonte.ler.mockResolvedValue([]);
    expect(await reservarLote(NOME, LIMITE)).toEqual([]);
    expect(avancarCursor).toHaveBeenCalledTimes(TENANTS.length);
  });
});
