import { beforeEach, describe, expect, it, vi } from 'vitest';

import { enviarMensagem } from '#modules/nucleo/atendimento/envio/services/envio.service.js';

import {
  confirmarAvisoSemIA,
  desfazerAvisoSemIA,
  reservarAvisoSemIA,
} from '../adapters/protecao.repository.js';
import { PLANO_B } from '../protecao/constants.js';
import { avisarClienteSemIA, pedeAvisoSemIA } from './plano-b.service.js';

vi.mock('../adapters/protecao.repository.js', () => ({
  confirmarAvisoSemIA: vi.fn(),
  desfazerAvisoSemIA: vi.fn(),
  reservarAvisoSemIA: vi.fn(),
}));

vi.mock('#modules/nucleo/atendimento/envio/services/envio.service.js', () => ({
  enviarMensagem: vi.fn(),
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const CONVERSA = '00000000-0000-4000-8000-0000000000b1';
const RODADA = '00000000-0000-4000-8000-0000000000d1';
const SAIDA = '00000000-0000-4000-8000-0000000000f1';
const AGORA = new Date('2026-12-06T12:00:00Z');
const DEPOIS = new Date('2026-12-07T10:00:00Z');
const ANTES = new Date('2026-12-06T11:00:00Z');

const PEDIDO = {
  tenantId: TENANT,
  conversaId: CONVERSA,
  rodadaId: RODADA,
  motivo: 'sem_ia',
  modoIa: 'autopilot',
  janelaExpiraEm: DEPOIS,
  agora: AGORA,
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.mocked(reservarAvisoSemIA).mockResolvedValue(true);
  vi.mocked(confirmarAvisoSemIA).mockResolvedValue(true);
  vi.mocked(desfazerAvisoSemIA).mockResolvedValue(true);
  vi.mocked(enviarMensagem).mockResolvedValue(/** @type {any} */ ({ mensagemId: SAIDA }));
});

describe('pedeAvisoSemIA', () => {
  it.each([
    ['sem_ia no autopilot com janela', {}, true],
    ['ia_falhou', { motivo: 'ia_falhou' }, true],
    ['resposta inválida', { motivo: 'resposta_invalida' }, false],
    ['decisão do modelo', { motivo: 'decisao_do_modelo' }, false],
    ['loop', { motivo: 'eco' }, false],
    ['modo shadow', { modoIa: 'shadow' }, false],
    ['janela fechada', { janelaExpiraEm: ANTES }, false],
    ['sem janela', { janelaExpiraEm: null }, false],
  ])('%s', (_caso, extra, esperado) => {
    expect(pedeAvisoSemIA({ ...PEDIDO, ...extra })).toBe(esperado);
  });
});

describe('avisarClienteSemIA (S1-C12, OPS-03)', () => {
  it('reserva, envia a mensagem padrão como automação e liga a rodada à mensagem', async () => {
    await expect(avisarClienteSemIA(PEDIDO)).resolves.toEqual({
      avisado: true,
      mensagemId: SAIDA,
    });

    expect(reservarAvisoSemIA).toHaveBeenCalledWith(TENANT, {
      conversaId: CONVERSA,
      rodadaId: RODADA,
      texto: PLANO_B.MENSAGEM,
      periodoSegundos: PLANO_B.PERIODO_SEGUNDOS,
    });

    expect(enviarMensagem).toHaveBeenCalledWith({
      tenantId: TENANT,
      conversaId: CONVERSA,
      mensagem: { tipo: 'texto', texto: PLANO_B.MENSAGEM },
      tipoEnvio: 'automacao',
      usuarioId: null,
    });

    expect(confirmarAvisoSemIA).toHaveBeenCalledWith(TENANT, {
      rodadaId: RODADA,
      mensagemId: SAIDA,
    });
  });

  it('já avisou nesta conversa no período (reserva recusada): não envia de novo', async () => {
    vi.mocked(reservarAvisoSemIA).mockResolvedValue(false);

    await expect(avisarClienteSemIA(PEDIDO)).resolves.toEqual({
      avisado: false,
      mensagemId: null,
    });

    expect(enviarMensagem).not.toHaveBeenCalled();
  });

  it('fora da regra (shadow, janela fechada, outro motivo): nem reserva', async () => {
    await avisarClienteSemIA({ ...PEDIDO, modoIa: 'shadow' });
    await avisarClienteSemIA({ ...PEDIDO, janelaExpiraEm: ANTES });
    await avisarClienteSemIA({ ...PEDIDO, motivo: 'resposta_invalida' });

    expect(reservarAvisoSemIA).not.toHaveBeenCalled();
    expect(enviarMensagem).not.toHaveBeenCalled();
  });

  it('envio recusado: solta a reserva e não lança', async () => {
    vi.mocked(enviarMensagem).mockRejectedValue(new Error('janela'));

    await expect(avisarClienteSemIA(PEDIDO)).resolves.toEqual({
      avisado: false,
      mensagemId: null,
    });

    expect(desfazerAvisoSemIA).toHaveBeenCalledWith(TENANT, { rodadaId: RODADA });
  });

  it('banco fora na reserva: não envia e não lança', async () => {
    vi.mocked(reservarAvisoSemIA).mockRejectedValue(new Error('banco fora'));

    await expect(avisarClienteSemIA(PEDIDO)).resolves.toMatchObject({ avisado: false });

    expect(enviarMensagem).not.toHaveBeenCalled();
  });
});
