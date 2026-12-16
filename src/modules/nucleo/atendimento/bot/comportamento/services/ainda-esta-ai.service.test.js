/**
 * S2-G09 (RESP-15): o job do "ainda está aí?" só age com o recurso ligado, fora do modo
 * observação e com o bot ligado; respeita opt-out e CRM fora; marca antes de enviar (reserva
 * recusada = nada sai) e solta a marca se o envio for recusado. O SQL da listagem e da marca
 * (idempotência, cliente que voltou, bloqueio, humano) está em `comportamento.db.test.js`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { PADRAO_DO_COMPORTAMENTO } from '../configuracao.js';
import { AINDA_ESTA_AI } from '../constants.js';
import { reengajarDoTenant } from './ainda-esta-ai.service.js';

const mocks = vi.hoisted(() => ({
  featureAtiva: vi.fn(),
  obterApiPublica: vi.fn(),
  podeReceberMarketing: vi.fn(),
  botEstaLigado: vi.fn(),
  obterContextoDoNegocio: vi.fn(),
  enviarMensagem: vi.fn(),
  modoObservacaoLigado: vi.fn(),
  listar: vi.fn(),
  reservar: vi.fn(),
  soltar: vi.fn(),
  lerComportamento: vi.fn(),
}));

vi.mock('#core/tenant/feature-flags.js', () => ({ featureAtiva: mocks.featureAtiva }));
vi.mock('#core/registry/modules.js', () => ({ obterApiPublica: mocks.obterApiPublica }));
vi.mock('#core/tenant/module-access.js', () => ({ listarTenantsAtivosDoModulo: vi.fn() }));

vi.mock('#modules/nucleo/atendimento/configuracao/services/bot.service.js', () => ({
  botEstaLigado: mocks.botEstaLigado,
}));

vi.mock('#modules/nucleo/atendimento/conhecimento/contexto.publico.js', () => ({
  obterContextoDoNegocio: mocks.obterContextoDoNegocio,
}));

vi.mock('#modules/nucleo/atendimento/envio/services/envio.service.js', () => ({
  enviarMensagem: mocks.enviarMensagem,
}));

vi.mock('#modules/nucleo/atendimento/ferramentas/services/configuracao.service.js', () => ({
  modoObservacaoLigado: mocks.modoObservacaoLigado,
}));

vi.mock('#modules/nucleo/atendimento/bot/protecao/prompt.js', () => ({
  documentosDaBase: () => [],
  mascararResposta: (texto) => texto,
}));

vi.mock('../adapters/comportamento.repository.js', () => ({
  listarConversasParadasNaRotina: mocks.listar,
  reservarAindaEstaAi: mocks.reservar,
  soltarAindaEstaAi: mocks.soltar,
}));

vi.mock('./comportamento.service.js', () => ({ lerComportamentoDoBot: mocks.lerComportamento }));

const TENANT = '00000000-0000-4000-8000-000000000001';
const AGORA = new Date('2026-12-08T12:00:00Z');
const MINUTOS = 45;
const CONVERSA = {
  conversaId: '00000000-0000-4000-8000-0000000000b1',
  canalId: '00000000-0000-4000-8000-0000000000c1',
  pessoaId: '00000000-0000-4000-8000-0000000000e1',
  ultimaMensagemId: '00000000-0000-4000-8000-0000000000f1',
  rodadaId: '00000000-0000-4000-8000-0000000000d1',
};
const LIGADO = {
  ...PADRAO_DO_COMPORTAMENTO,
  aindaEstaAi: { ligado: true, minutos: MINUTOS, texto: '' },
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => {});

  mocks.featureAtiva.mockResolvedValue(true);
  mocks.lerComportamento.mockResolvedValue(LIGADO);
  mocks.modoObservacaoLigado.mockResolvedValue(false);
  mocks.listar.mockResolvedValue([CONVERSA]);
  mocks.botEstaLigado.mockResolvedValue(true);
  mocks.podeReceberMarketing.mockResolvedValue({ permitido: true, motivo: null });
  mocks.obterApiPublica.mockReturnValue({ podeReceberMarketing: mocks.podeReceberMarketing });
  mocks.obterContextoDoNegocio.mockResolvedValue({});
  mocks.reservar.mockResolvedValue(true);
  mocks.enviarMensagem.mockResolvedValue({ mensagemId: 'm1' });
});

describe('reengajarDoTenant', () => {
  it('ligado: marca antes e manda uma mensagem do bot com o texto padrão', async () => {
    await expect(reengajarDoTenant(TENANT, AGORA)).resolves.toEqual({ enviadas: 1, falhas: 0 });

    expect(mocks.listar).toHaveBeenCalledWith(TENANT, {
      minutos: MINUTOS,
      agora: AGORA,
      limite: AINDA_ESTA_AI.LOTE,
    });

    expect(mocks.reservar).toHaveBeenCalledWith(TENANT, {
      conversaId: CONVERSA.conversaId,
      chave: CONVERSA.ultimaMensagemId,
      rodadaId: CONVERSA.rodadaId,
    });

    expect(mocks.reservar.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.enviarMensagem.mock.invocationCallOrder[0],
    );

    expect(mocks.enviarMensagem).toHaveBeenCalledWith({
      tenantId: TENANT,
      conversaId: CONVERSA.conversaId,
      mensagem: { tipo: 'texto', texto: AINDA_ESTA_AI.TEXTO_PADRAO },
      tipoEnvio: 'ia',
      usuarioId: null,
    });
  });

  it('desligado (o padrão), sem a flag ou no modo observação: nem lista', async () => {
    mocks.lerComportamento.mockResolvedValueOnce(PADRAO_DO_COMPORTAMENTO);
    await reengajarDoTenant(TENANT, AGORA);

    mocks.featureAtiva.mockResolvedValueOnce(false);
    await reengajarDoTenant(TENANT, AGORA);

    mocks.modoObservacaoLigado.mockResolvedValueOnce(true);
    await reengajarDoTenant(TENANT, AGORA);

    mocks.modoObservacaoLigado.mockRejectedValueOnce(new Error('fora'));
    await reengajarDoTenant(TENANT, AGORA);

    expect(mocks.listar).not.toHaveBeenCalled();
    expect(mocks.enviarMensagem).not.toHaveBeenCalled();
  });

  it.each([
    [
      'opt-out',
      () => mocks.podeReceberMarketing.mockResolvedValue({ permitido: false, motivo: 'opt_out' }),
    ],
    [
      'anonimizada',
      () =>
        mocks.podeReceberMarketing.mockResolvedValue({ permitido: false, motivo: 'anonimizada' }),
    ],
    ['CRM fora', () => mocks.podeReceberMarketing.mockRejectedValue(new Error('fora'))],
    ['bot desligado no canal', () => mocks.botEstaLigado.mockResolvedValue(false)],
  ])('%s: nada sai e nada é marcado', async (_caso, preparar) => {
    preparar();

    await expect(reengajarDoTenant(TENANT, AGORA)).resolves.toEqual({ enviadas: 0, falhas: 0 });
    expect(mocks.reservar).not.toHaveBeenCalled();
    expect(mocks.enviarMensagem).not.toHaveBeenCalled();
  });

  it('reserva recusada (outra execução, cliente voltou, já mandado): não envia', async () => {
    mocks.reservar.mockResolvedValue(false);

    await expect(reengajarDoTenant(TENANT, AGORA)).resolves.toEqual({ enviadas: 0, falhas: 0 });
    expect(mocks.enviarMensagem).not.toHaveBeenCalled();
  });

  it('envio recusado: solta a marca e conta a falha', async () => {
    mocks.enviarMensagem.mockRejectedValue(new Error('janela_fechada'));

    await expect(reengajarDoTenant(TENANT, AGORA)).resolves.toEqual({ enviadas: 0, falhas: 1 });

    expect(mocks.soltar).toHaveBeenCalledWith(TENANT, {
      conversaId: CONVERSA.conversaId,
      chave: CONVERSA.ultimaMensagemId,
      rodadaId: CONVERSA.rodadaId,
    });
  });

  it('o texto do dono vale no lugar do padrão', async () => {
    mocks.lerComportamento.mockResolvedValue({
      ...LIGADO,
      aindaEstaAi: { ...LIGADO.aindaEstaAi, texto: 'Seguimos?' },
    });

    await reengajarDoTenant(TENANT, AGORA);

    expect(mocks.enviarMensagem.mock.calls[0][0].mensagem.texto).toBe('Seguimos?');
  });
});
