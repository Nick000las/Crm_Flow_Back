import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AppError } from '#core/errors/app-error.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { AVISO_DO_PRAZO } from '../constants.js';
import {
  aplicarPrazosDeAprovacao,
  obterConfigDoPrazo,
  tratarPrazosDoTenant,
} from './prazo.service.js';

const mocks = vi.hoisted(() => ({
  lerConfigDoPrazo: vi.fn(),
  gravarConfigDoPrazo: vi.fn(),
  listarRascunhosVencidos: vi.fn(),
  tomarParaEnvioPeloPrazo: vi.fn(),
  segurarEnvioRecusado: vi.fn(),
  marcarVencido: vi.fn(),
  desfazerAvisoDoPrazo: vi.fn(),
  devolverAoPrazo: vi.fn(),
  concluirEnvioDoRascunho: vi.fn(),
  marcarObsoleto: vi.fn(),
  enviarMensagem: vi.fn(),
  avisarSemFalhar: vi.fn(),
  botEstaLigado: vi.fn(),
  botPausadoNaConversa: vi.fn(),
  featureAtiva: vi.fn(),
  listarTenantsAtivosDoModulo: vi.fn(),
  podeReceberMarketing: vi.fn(),
}));

vi.mock('../adapters/prazo.repository.js', () => ({
  lerConfigDoPrazo: mocks.lerConfigDoPrazo,
  gravarConfigDoPrazo: mocks.gravarConfigDoPrazo,
  listarRascunhosVencidos: mocks.listarRascunhosVencidos,
  tomarParaEnvioPeloPrazo: mocks.tomarParaEnvioPeloPrazo,
  segurarEnvioRecusado: mocks.segurarEnvioRecusado,
  marcarVencido: mocks.marcarVencido,
  desfazerAvisoDoPrazo: mocks.desfazerAvisoDoPrazo,
  devolverAoPrazo: mocks.devolverAoPrazo,
}));

vi.mock('#modules/nucleo/atendimento/bot/adapters/rascunhos.repository.js', () => ({
  concluirEnvioDoRascunho: mocks.concluirEnvioDoRascunho,
  marcarObsoleto: mocks.marcarObsoleto,
}));

vi.mock('#modules/nucleo/atendimento/envio/services/envio.service.js', () => ({
  enviarMensagem: mocks.enviarMensagem,
}));

vi.mock('#modules/nucleo/atendimento/services/avisar-conversa.service.js', () => ({
  avisarSemFalhar: mocks.avisarSemFalhar,
}));

vi.mock('#modules/nucleo/atendimento/configuracao/services/bot.service.js', () => ({
  botEstaLigado: mocks.botEstaLigado,
}));

vi.mock('#modules/nucleo/atendimento/bot/services/anti-loop.service.js', () => ({
  botPausadoNaConversa: mocks.botPausadoNaConversa,
}));

vi.mock('#core/tenant/feature-flags.js', () => ({ featureAtiva: mocks.featureAtiva }));

vi.mock('#core/tenant/module-access.js', () => ({
  listarTenantsAtivosDoModulo: mocks.listarTenantsAtivosDoModulo,
}));

vi.mock('#core/registry/modules.js', () => ({
  obterApiPublica: () => ({ podeReceberMarketing: mocks.podeReceberMarketing }),
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const OUTRO_TENANT = '00000000-0000-4000-8000-000000000002';
const CONVERSA = '00000000-0000-4000-8000-0000000000b1';
const CANAL = '00000000-0000-4000-8000-0000000000c1';
const PESSOA = '00000000-0000-4000-8000-0000000000e1';
const RASCUNHO = '00000000-0000-4000-8000-0000000000f1';
const SAIDA = '00000000-0000-4000-8000-0000000000f2';
const AGORA = new Date('2026-12-08T12:00:00Z');
const PRAZO = 30;
const DUAS_TENTATIVAS = 2;
const MINIMO = 5;
const MAXIMO = 1_440;

/** @param {object} [extra] */
const vencido = (extra = {}) => ({
  id: RASCUNHO,
  conversaId: CONVERSA,
  canalId: CANAL,
  leadId: PESSOA,
  modoIa: 'shadow',
  status: 'aberta',
  aguardandoHumano: false,
  janelaExpiraEm: new Date('2026-12-09T10:00:00Z'),
  motivoSuperado: null,
  ...extra,
});

const comAcao = (acao) => mocks.lerConfigDoPrazo.mockResolvedValue({ prazoMinutos: PRAZO, acao });
const tratar = () => tratarPrazosDoTenant(TENANT, AGORA);

/** O que impede qualquer mensagem automática ao cliente. */
const BLOQUEIOS = [
  ['janela fechada', () => ({ janelaExpiraEm: new Date('2026-12-08T11:00:00Z') })],
  ['sem janela', () => ({ janelaExpiraEm: null })],
  ['fora do modo sombra', () => ({ modoIa: 'desativado' })],
  ['conversa resolvida', () => ({ status: 'resolvida' })],
  ['transbordo pendente', () => ({ aguardandoHumano: true })],
  ['sem pessoa no CRM', () => ({ leadId: null })],
  [
    'opt-out',
    () => {
      mocks.podeReceberMarketing.mockResolvedValue({ permitido: false, motivo: 'opt_out' });

      return {};
    },
  ],
  [
    'CRM fora',
    () => {
      mocks.podeReceberMarketing.mockRejectedValue(new Error('fora'));

      return {};
    },
  ],
  [
    'bot desligado',
    () => {
      mocks.botEstaLigado.mockResolvedValue(false);

      return {};
    },
  ],
  [
    'bot pausado por loop',
    () => {
      mocks.botPausadoNaConversa.mockResolvedValue(true);

      return {};
    },
  ],
];

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  comAcao('segurar');
  mocks.listarRascunhosVencidos.mockResolvedValue([vencido()]);
  mocks.tomarParaEnvioPeloPrazo.mockResolvedValue({ texto: 'Das 9h às 18h.' });
  mocks.marcarVencido.mockImplementation(async (_t, { avisar }) => ({ avisar }));
  mocks.enviarMensagem.mockResolvedValue({ mensagemId: SAIDA });
  mocks.featureAtiva.mockResolvedValue(true);
  mocks.botEstaLigado.mockResolvedValue(true);
  mocks.botPausadoNaConversa.mockResolvedValue(false);
  mocks.podeReceberMarketing.mockResolvedValue({ permitido: true });
});

describe('configuração do prazo', () => {
  it('sem linha: sem prazo e segurar', async () => {
    mocks.lerConfigDoPrazo.mockResolvedValue(null);

    await expect(obterConfigDoPrazo(TENANT)).resolves.toEqual({
      prazoMinutos: null,
      acao: 'segurar',
      limites: { minutosMinimo: MINIMO, minutosMaximo: MAXIMO },
      atualizadoEm: null,
    });
  });

  it.each([
    ['sem configuração', null],
    ['sem prazo', { prazoMinutos: null, acao: 'segurar' }],
  ])('%s: a varredura não lê rascunho', async (_nome, config) => {
    mocks.lerConfigDoPrazo.mockResolvedValue(config);

    await expect(tratar()).resolves.toEqual([]);
    expect(mocks.listarRascunhosVencidos).not.toHaveBeenCalled();
  });

  it('flag `atendimento.ia` desligada: nada', async () => {
    comAcao('enviar');
    mocks.featureAtiva.mockResolvedValue(false);

    await expect(tratar()).resolves.toEqual([]);
    expect(mocks.enviarMensagem).not.toHaveBeenCalled();
  });
});

describe('o que fazer quando o prazo vence', () => {
  it('segurar: marca vencido, avisa o inbox e nada sai ao cliente', async () => {
    await expect(tratar()).resolves.toEqual(['segurado']);

    expect(mocks.marcarVencido.mock.calls[0][1]).toMatchObject({ avisar: false });
    expect(mocks.avisarSemFalhar).toHaveBeenCalledTimes(1);
    expect(mocks.enviarMensagem).not.toHaveBeenCalled();
  });

  it('enviar: manda o texto da rodada como `ia`, sem usuário, e conclui o rascunho', async () => {
    comAcao('enviar');

    await expect(tratar()).resolves.toEqual(['enviado']);

    expect(mocks.enviarMensagem).toHaveBeenCalledWith({
      tenantId: TENANT,
      conversaId: CONVERSA,
      mensagem: { tipo: 'texto', texto: 'Das 9h às 18h.' },
      tipoEnvio: 'ia',
      usuarioId: null,
    });

    expect(mocks.concluirEnvioDoRascunho).toHaveBeenCalledWith(TENANT, {
      rascunhoId: RASCUNHO,
      estado: 'aprovado',
      mensagemId: SAIDA,
    });
  });

  it('avisar: segura o rascunho e manda só o aviso fixo', async () => {
    comAcao('avisar');

    await expect(tratar()).resolves.toEqual(['avisado']);

    expect(mocks.enviarMensagem).toHaveBeenCalledTimes(1);

    expect(mocks.enviarMensagem.mock.calls[0][0]).toMatchObject({
      mensagem: { tipo: 'texto', texto: AVISO_DO_PRAZO },
      tipoEnvio: 'automacao',
    });
  });

  it('avisar: cliente já avisado no período não recebe outro', async () => {
    comAcao('avisar');
    mocks.marcarVencido.mockResolvedValue({ avisar: false });

    await expect(tratar()).resolves.toEqual(['segurado']);
    expect(mocks.enviarMensagem).not.toHaveBeenCalled();
  });

  it('avisar: envio recusado solta a reserva', async () => {
    comAcao('avisar');
    mocks.enviarMensagem.mockRejectedValue(new Error('janela'));

    await expect(tratar()).resolves.toEqual(['segurado']);
    expect(mocks.desfazerAvisoDoPrazo).toHaveBeenCalledWith(TENANT, RASCUNHO);
  });

  it.each(BLOQUEIOS)('%s: enviar e avisar viram só segurar', async (_nome, preparar) => {
    for (const acao of ['enviar', 'avisar']) {
      comAcao(acao);
      mocks.listarRascunhosVencidos.mockResolvedValue([vencido(preparar())]);

      await expect(tratar()).resolves.toEqual(['segurado']);
    }

    expect(mocks.tomarParaEnvioPeloPrazo).not.toHaveBeenCalled();
    expect(mocks.enviarMensagem).not.toHaveBeenCalled();
  });

  it('superado (cliente escreveu de novo): obsoleto, sem envio', async () => {
    comAcao('enviar');
    mocks.listarRascunhosVencidos.mockResolvedValue([vencido({ motivoSuperado: 'nova_mensagem' })]);

    await expect(tratar()).resolves.toEqual(['obsoleto']);
    expect(mocks.marcarObsoleto).toHaveBeenCalled();
    expect(mocks.enviarMensagem).not.toHaveBeenCalled();
  });

  it('alguém decidiu no meio (sem posse): não envia', async () => {
    comAcao('enviar');
    mocks.tomarParaEnvioPeloPrazo.mockResolvedValue(null);
    mocks.marcarVencido.mockResolvedValue(null);

    await expect(tratar()).resolves.toEqual(['ignorado']);
    expect(mocks.enviarMensagem).not.toHaveBeenCalled();
  });

  it('envio recusado antes de gravar: segura o rascunho', async () => {
    comAcao('enviar');

    mocks.enviarMensagem.mockRejectedValue(
      new AppError({
        statusCode: HTTP_STATUS.UNPROCESSABLE_ENTITY,
        code: ERROR_CODES.FORBIDDEN,
        message: 'x',
      }),
    );

    await expect(tratar()).resolves.toEqual(['segurado']);
    expect(mocks.segurarEnvioRecusado).toHaveBeenCalledWith(TENANT, RASCUNHO);
  });

  it('R-25: fila fora no envio: nada é concluído, o rascunho volta a pendente e o próximo ciclo envia', async () => {
    comAcao('enviar');

    mocks.enviarMensagem.mockResolvedValueOnce({
      mensagemId: SAIDA,
      envioEstado: 'falhou',
      erroCodigo: 'rede',
      foraDaFila: true,
    });

    await expect(tratar()).resolves.toEqual(['adiado']);

    expect(mocks.devolverAoPrazo).toHaveBeenCalledWith(TENANT, RASCUNHO);
    expect(mocks.concluirEnvioDoRascunho).not.toHaveBeenCalled();
    expect(mocks.segurarEnvioRecusado).not.toHaveBeenCalled();
    expect(mocks.avisarSemFalhar).toHaveBeenCalledTimes(1);

    // A fila voltou: o próximo ciclo toma a posse de novo e conclui com a mensagem nova.
    await expect(tratar()).resolves.toEqual(['enviado']);

    expect(mocks.enviarMensagem).toHaveBeenCalledTimes(DUAS_TENTATIVAS);
    expect(mocks.concluirEnvioDoRascunho).toHaveBeenCalledTimes(1);
  });

  it('R-25: fila fora no aviso: solta a reserva e só segura', async () => {
    comAcao('avisar');
    mocks.enviarMensagem.mockResolvedValue({ mensagemId: SAIDA, foraDaFila: true });

    await expect(tratar()).resolves.toEqual(['segurado']);
    expect(mocks.desfazerAvisoDoPrazo).toHaveBeenCalledWith(TENANT, RASCUNHO);
  });

  it('falha inesperada no envio: fica em envio, nunca reenvia', async () => {
    comAcao('enviar');
    mocks.enviarMensagem.mockRejectedValue(new Error('texto que não pode ir ao log'));

    await expect(tratar()).resolves.toEqual(['ignorado']);
    expect(mocks.segurarEnvioRecusado).not.toHaveBeenCalled();
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain('não pode ir');
  });
});

describe('varredura do worker', () => {
  it('um tenant que falha não para os outros', async () => {
    mocks.listarTenantsAtivosDoModulo.mockResolvedValue([
      { tenantId: OUTRO_TENANT },
      { tenantId: TENANT },
    ]);

    mocks.lerConfigDoPrazo.mockRejectedValueOnce(new Error('banco'));

    await expect(aplicarPrazosDeAprovacao({ agora: AGORA })).resolves.toMatchObject({
      falhas: 1,
      segurado: 1,
    });
  });
});
