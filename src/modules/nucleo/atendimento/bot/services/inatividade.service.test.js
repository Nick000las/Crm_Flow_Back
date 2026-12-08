/**
 * @file Encerramento por inatividade (S1-C09, RESP-14): condições, envio, opt-out e falhas.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { encerrarPorInatividade } from './inatividade.service.js';

const mocks = vi.hoisted(() => ({
  obterApiPublica: vi.fn(),
  podeReceberMarketing: vi.fn(),
  featureAtiva: vi.fn(),
  listarTenantsAtivosDoModulo: vi.fn(),
  lerTextosAutomaticos: vi.fn(),
  botEstaLigado: vi.fn(),
  obterContextoDoNegocio: vi.fn(),
  enviarMensagem: vi.fn(),
  avisarSemFalhar: vi.fn(),
  listarConversasInativas: vi.fn(),
  reservarEncerramento: vi.fn(),
  soltarEncerramento: vi.fn(),
  encerrarConversaInativa: vi.fn(),
  resumirConversa: vi.fn(),
}));

vi.mock('#core/registry/modules.js', () => ({ obterApiPublica: mocks.obterApiPublica }));
vi.mock('#core/tenant/feature-flags.js', () => ({ featureAtiva: mocks.featureAtiva }));

vi.mock('#core/tenant/module-access.js', () => ({
  listarTenantsAtivosDoModulo: mocks.listarTenantsAtivosDoModulo,
}));

vi.mock('../../configuracao/adapters/textos-automaticos.repository.js', () => ({
  lerTextosAutomaticos: mocks.lerTextosAutomaticos,
}));

vi.mock('../../configuracao/services/bot.service.js', () => ({
  botEstaLigado: mocks.botEstaLigado,
}));

vi.mock('../../conhecimento/contexto.publico.js', () => ({
  obterContextoDoNegocio: mocks.obterContextoDoNegocio,
}));

vi.mock('../../envio/services/envio.service.js', () => ({ enviarMensagem: mocks.enviarMensagem }));

vi.mock('#modules/nucleo/atendimento/services/avisar-conversa.service.js', () => ({
  avisarSemFalhar: mocks.avisarSemFalhar,
}));

vi.mock('../../resumo-da-conversa/services/resumo-da-conversa.service.js', () => ({
  resumirConversa: mocks.resumirConversa,
}));

vi.mock('../adapters/avisos-automaticos.repository.js', () => ({
  listarConversasInativas: mocks.listarConversasInativas,
  reservarEncerramento: mocks.reservarEncerramento,
  soltarEncerramento: mocks.soltarEncerramento,
  encerrarConversaInativa: mocks.encerrarConversaInativa,
}));

const HORAS = 3;
const CONVERSA = {
  conversaId: 'c1',
  canalId: 'k1',
  pessoaId: 'p1',
  janela: '2026-12-08 10:00:00',
  ultimaMensagemId: 'm1',
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  mocks.listarTenantsAtivosDoModulo.mockResolvedValue([{ tenantId: 't1' }]);
  mocks.featureAtiva.mockResolvedValue(true);

  mocks.lerTextosAutomaticos.mockResolvedValue({
    inatividade: 'Até logo!',
    inatividadeHoras: HORAS,
  });

  mocks.listarConversasInativas.mockResolvedValue([CONVERSA]);
  mocks.obterContextoDoNegocio.mockResolvedValue(null);
  mocks.botEstaLigado.mockResolvedValue(true);
  mocks.reservarEncerramento.mockResolvedValue(true);
  mocks.encerrarConversaInativa.mockResolvedValue(true);
  mocks.enviarMensagem.mockResolvedValue({ mensagemId: 'm2' });
  mocks.obterApiPublica.mockReturnValue({ podeReceberMarketing: mocks.podeReceberMarketing });
  mocks.podeReceberMarketing.mockResolvedValue({ permitido: true });
});

describe('encerrarPorInatividade', () => {
  it('envia o texto como automação e encerra a conversa', async () => {
    expect(await encerrarPorInatividade()).toEqual({ encerradas: 1, falhas: 0 });

    expect(mocks.enviarMensagem).toHaveBeenCalledWith(
      expect.objectContaining({
        conversaId: 'c1',
        mensagem: { tipo: 'texto', texto: 'Até logo!' },
        tipoEnvio: 'automacao',
      }),
    );

    expect(mocks.encerrarConversaInativa).toHaveBeenCalledTimes(1);
  });

  it('S1-B10: encerrada, a conversa é resumida na ficha; sem encerrar, não', async () => {
    await encerrarPorInatividade();
    expect(mocks.resumirConversa).toHaveBeenCalledWith('t1', 'c1');

    mocks.resumirConversa.mockClear();
    mocks.encerrarConversaInativa.mockResolvedValue(false);
    await encerrarPorInatividade();
    expect(mocks.resumirConversa).not.toHaveBeenCalled();
  });

  it.each([
    ['flag desligada', () => mocks.featureAtiva.mockResolvedValue(false)],
    ['sem texto', () => mocks.lerTextosAutomaticos.mockResolvedValue(null)],
    ['bot desligado', () => mocks.botEstaLigado.mockResolvedValue(false)],
    ['outra execução marcou', () => mocks.reservarEncerramento.mockResolvedValue(false)],
  ])('%s: nada sai e nada encerra', async (_caso, preparar) => {
    preparar();

    expect(await encerrarPorInatividade()).toEqual({ encerradas: 0, falhas: 0 });
    expect(mocks.enviarMensagem).not.toHaveBeenCalled();
    expect(mocks.encerrarConversaInativa).not.toHaveBeenCalled();
    expect(mocks.resumirConversa).not.toHaveBeenCalled();
  });

  it.each(['opt_out', 'anonimizada'])('%s: encerra sem mensagem', async (motivo) => {
    mocks.podeReceberMarketing.mockResolvedValue({ permitido: false, motivo });

    expect(await encerrarPorInatividade()).toEqual({ encerradas: 1, falhas: 0 });
    expect(mocks.enviarMensagem).not.toHaveBeenCalled();
  });

  it('envio recusado: solta a marca e a conversa fica aberta', async () => {
    mocks.enviarMensagem.mockRejectedValue(new Error('janela'));

    expect(await encerrarPorInatividade()).toEqual({ encerradas: 0, falhas: 1 });
    expect(mocks.soltarEncerramento).toHaveBeenCalledTimes(1);
    expect(mocks.encerrarConversaInativa).not.toHaveBeenCalled();
  });

  it('um tenant que falha não para os outros', async () => {
    mocks.listarTenantsAtivosDoModulo.mockResolvedValue([{ tenantId: 't0' }, { tenantId: 't1' }]);
    mocks.lerTextosAutomaticos.mockRejectedValueOnce(new Error('banco'));

    expect(await encerrarPorInatividade()).toEqual({ encerradas: 1, falhas: 1 });
  });
});
