/**
 * @file Resumo da conversa na ficha (S1-B10): flags, marca, IA com alternativa, CRM e falhas.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AppError } from '#core/errors/app-error.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { FIM_DE_CICLO } from '../constants.js';
import { resumirConversa, resumirFimDeCiclo } from './resumo-da-conversa.service.js';

const mocks = vi.hoisted(() => ({
  obterApiPublica: vi.fn(),
  registrarResumoDaConversa: vi.fn(),
  featureAtiva: vi.fn(),
  listarTenantsAtivosDoModulo: vi.fn(),
  buscarUsuarioBot: vi.fn(),
  gerarRespostaIA: vi.fn(),
  reservarTrecho: vi.fn(),
  soltarTrecho: vi.fn(),
  lerMensagensDoTrecho: vi.fn(),
  listarConversasDeFimDeCiclo: vi.fn(),
}));

vi.mock('#core/registry/modules.js', () => ({ obterApiPublica: mocks.obterApiPublica }));
vi.mock('#core/tenant/feature-flags.js', () => ({ featureAtiva: mocks.featureAtiva }));
vi.mock('#core/tenant/usuario-bot.js', () => ({ buscarUsuarioBot: mocks.buscarUsuarioBot }));

vi.mock('#core/tenant/module-access.js', () => ({
  listarTenantsAtivosDoModulo: mocks.listarTenantsAtivosDoModulo,
}));

vi.mock('#modules/nucleo/atendimento/services/ia.service.js', () => ({
  gerarRespostaIA: mocks.gerarRespostaIA,
}));

vi.mock('../adapters/resumo-da-conversa.repository.js', () => ({
  reservarTrecho: mocks.reservarTrecho,
  soltarTrecho: mocks.soltarTrecho,
  lerMensagensDoTrecho: mocks.lerMensagensDoTrecho,
  listarConversasDeFimDeCiclo: mocks.listarConversasDeFimDeCiclo,
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const BOT = '00000000-0000-4000-8000-0000000000b0';
const CONVERSA = '00000000-0000-4000-8000-0000000000c1';
const PESSOA = '00000000-0000-4000-8000-0000000000e1';
const ATE = '2026-12-08T10:00:00.123456';
const TRECHO = { pessoaId: PESSOA, de: null, ate: ATE };
const ATOR = { tenantId: TENANT, usuarioId: BOT, papel: 'BOT', origem: 'bot' };
const CPF_VALIDO = '529.982.247-25';

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  mocks.featureAtiva.mockResolvedValue(true);
  mocks.buscarUsuarioBot.mockResolvedValue(BOT);
  mocks.reservarTrecho.mockResolvedValue(TRECHO);

  mocks.lerMensagensDoTrecho.mockResolvedValue([
    { direcao: 'entrada', conteudo: `Quero o plano, CPF ${CPF_VALIDO}`, transcricao: null },
    { direcao: 'saida', conteudo: 'O plano custa R$ 99,90.', transcricao: null },
  ]);

  mocks.gerarRespostaIA.mockResolvedValue({ semIA: false, texto: 'Quer o plano de R$ 99,90.' });
  mocks.registrarResumoDaConversa.mockResolvedValue({ registrada: true, criada: true });

  mocks.obterApiPublica.mockReturnValue({
    registrarResumoDaConversa: mocks.registrarResumoDaConversa,
  });
});

describe('resumirConversa', () => {
  it('gera com a IA (mascarada) e grava na ficha com o ator BOT e o período da marca', async () => {
    expect(await resumirConversa(TENANT, CONVERSA)).toBe('registrado');

    const pedido = mocks.gerarRespostaIA.mock.calls[0][0];

    expect(pedido).toMatchObject({ tenantId: TENANT, conversaId: CONVERSA });
    expect(JSON.stringify(pedido.mensagens)).not.toContain(CPF_VALIDO);

    expect(mocks.registrarResumoDaConversa).toHaveBeenCalledWith(ATOR, PESSOA, {
      conversaId: CONVERSA,
      resumo: 'Quer o plano de R$ 99,90.',
      periodo: ATE,
    });

    expect(mocks.soltarTrecho).not.toHaveBeenCalled();
  });

  it.each([
    [
      'IA barrada pelo teto',
      () => mocks.gerarRespostaIA.mockResolvedValue({ semIA: true, motivo: 'teto' }),
    ],
    ['IA com falha', () => mocks.gerarRespostaIA.mockRejectedValue(new Error('provedor'))],
  ])('%s: grava a alternativa sem IA, sem lançar', async (_caso, preparar) => {
    preparar();

    expect(await resumirConversa(TENANT, CONVERSA)).toBe('registrado');

    const { resumo } = mocks.registrarResumoDaConversa.mock.calls[0][2];

    expect(resumo).toContain('Quero o plano');
    expect(resumo).not.toContain(CPF_VALIDO);
  });

  it.each([
    [
      'flag atendimento.ia ou crm.atividades desligada',
      () => mocks.featureAtiva.mockResolvedValueOnce(false),
    ],
    [
      'nada novo, sem pessoa ou outra execução pegou o trecho',
      () => mocks.reservarTrecho.mockResolvedValue(null),
    ],
  ])('%s: nada gasta nem grava', async (_caso, preparar) => {
    preparar();

    expect(await resumirConversa(TENANT, CONVERSA)).toBe('nada_a_resumir');
    expect(mocks.gerarRespostaIA).not.toHaveBeenCalled();
    expect(mocks.registrarResumoDaConversa).not.toHaveBeenCalled();
  });

  it('sem usuário BOT: não reserva', async () => {
    mocks.buscarUsuarioBot.mockResolvedValue(null);

    expect(await resumirConversa(TENANT, CONVERSA)).toBe('sem_bot');
    expect(mocks.reservarTrecho).not.toHaveBeenCalled();
  });

  it('trecho sem fala do cliente: a marca fica e nada é gravado nem gasto', async () => {
    mocks.lerMensagensDoTrecho.mockResolvedValue([
      { direcao: 'saida', conteudo: 'Até logo!', transcricao: null },
    ]);

    expect(await resumirConversa(TENANT, CONVERSA)).toBe('sem_fala_do_cliente');
    expect(mocks.gerarRespostaIA).not.toHaveBeenCalled();
    expect(mocks.soltarTrecho).not.toHaveBeenCalled();
  });

  it('pessoa arquivada ou anonimizada (`registrada: false`): recusado, a marca fica', async () => {
    mocks.registrarResumoDaConversa.mockResolvedValue({ registrada: false, motivo: 'arquivada' });

    expect(await resumirConversa(TENANT, CONVERSA)).toBe('recusado');
    expect(mocks.soltarTrecho).not.toHaveBeenCalled();
  });

  it('CRM recusa (403 sem `atividade.criar`): recusado, a marca fica, sem lançar', async () => {
    mocks.registrarResumoDaConversa.mockRejectedValue(
      new AppError({ statusCode: HTTP_STATUS.FORBIDDEN, code: 'FORBIDDEN', message: 'x' }),
    );

    expect(await resumirConversa(TENANT, CONVERSA)).toBe('recusado');
    expect(mocks.soltarTrecho).not.toHaveBeenCalled();
  });

  it('CRM fora (erro inesperado): solta a marca para o próximo ciclo, sem lançar', async () => {
    mocks.registrarResumoDaConversa.mockRejectedValue(new Error('conexão'));

    expect(await resumirConversa(TENANT, CONVERSA)).toBe('falhou');
    expect(mocks.soltarTrecho).toHaveBeenCalledWith(TENANT, CONVERSA, TRECHO);
  });

  it('banco fora ao reservar: falhou, sem lançar e sem soltar', async () => {
    mocks.reservarTrecho.mockRejectedValue(new Error('banco'));

    expect(await resumirConversa(TENANT, CONVERSA)).toBe('falhou');
    expect(mocks.soltarTrecho).not.toHaveBeenCalled();
  });
});

describe('resumirFimDeCiclo (job do worker)', () => {
  it('resume as conversas de fim de ciclo de cada tenant e soma os resultados', async () => {
    mocks.listarTenantsAtivosDoModulo.mockResolvedValue([{ tenantId: TENANT }]);

    mocks.listarConversasDeFimDeCiclo.mockResolvedValue([
      { conversaId: CONVERSA },
      { conversaId: 'c2' },
    ]);

    mocks.registrarResumoDaConversa
      .mockResolvedValueOnce({ registrada: true })
      .mockRejectedValueOnce(new Error('crm fora'));

    expect(await resumirFimDeCiclo({ agora: new Date('2026-12-08T12:00:00Z') })).toEqual({
      registrados: 1,
      falhas: 1,
    });

    expect(mocks.listarConversasDeFimDeCiclo).toHaveBeenCalledWith(TENANT, {
      agora: new Date('2026-12-08T12:00:00Z'),
      janelaHoras: FIM_DE_CICLO.JANELA_HORAS,
      limite: FIM_DE_CICLO.LOTE,
    });
  });

  it('flags desligadas: nem lista; um tenant que falha não para os outros', async () => {
    mocks.listarTenantsAtivosDoModulo.mockResolvedValue([{ tenantId: 't0' }, { tenantId: TENANT }]);
    mocks.featureAtiva.mockRejectedValueOnce(new Error('banco')).mockResolvedValue(false);

    expect(await resumirFimDeCiclo()).toEqual({ registrados: 0, falhas: 1 });
    expect(mocks.listarConversasDeFimDeCiclo).not.toHaveBeenCalled();
  });
});
