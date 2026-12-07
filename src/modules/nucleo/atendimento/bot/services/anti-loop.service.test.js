import { beforeEach, describe, expect, it, vi } from 'vitest';

import { encerrarPausa, inserirPausa, lerSinaisDeLoop } from '../adapters/protecao.repository.js';
import { LIMITES_DO_LOOP } from '../protecao/constants.js';
import { conferirLoop, retomarBotPausadoPorLoop } from './anti-loop.service.js';

vi.mock('../adapters/protecao.repository.js', () => ({
  conversaTemPausaAtiva: vi.fn(),
  encerrarPausa: vi.fn(),
  inserirPausa: vi.fn(),
  lerSinaisDeLoop: vi.fn(),
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const CONVERSA = '00000000-0000-4000-8000-0000000000b1';
const MENSAGEM = '00000000-0000-4000-8000-0000000000a1';
const USUARIO = '00000000-0000-4000-8000-0000000000e1';
const TEXTO_SECRETO = 'Obrigado pela mensagem, retornaremos em breve';
const PEDIDO = { tenantId: TENANT, conversaId: CONVERSA, mensagemId: MENSAGEM, texto: 'Oi' };

const sinais = (extra = {}) => ({
  respostasNaJanelaCurta: 0,
  respostasNaJanelaLonga: 0,
  ultimasRespostasDoBot: [],
  entradasRecentes: ['Oi'],
  ...extra,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.mocked(lerSinaisDeLoop).mockResolvedValue(sinais());
  vi.mocked(inserirPausa).mockResolvedValue(true);
});

describe('conferirLoop (S1-C11, SEG-15)', () => {
  it('sem loop: null, nada gravado', async () => {
    await expect(conferirLoop(PEDIDO)).resolves.toBeNull();

    expect(lerSinaisDeLoop).toHaveBeenCalledWith(TENANT, {
      conversaId: CONVERSA,
      janelaCurtaSegundos: LIMITES_DO_LOOP.JANELA_CURTA_SEGUNDOS,
      janelaLongaSegundos: LIMITES_DO_LOOP.JANELA_LONGA_SEGUNDOS,
      respostasComparadas: LIMITES_DO_LOOP.RESPOSTAS_COMPARADAS,
      entradasComparadas: LIMITES_DO_LOOP.ENTRADAS_COMPARADAS,
    });

    expect(inserirPausa).not.toHaveBeenCalled();
  });

  it('respostas demais: grava a pausa com o motivo e devolve o motivo', async () => {
    vi.mocked(lerSinaisDeLoop).mockResolvedValue(
      sinais({ respostasNaJanelaCurta: LIMITES_DO_LOOP.MAX_RESPOSTAS_NA_JANELA_CURTA }),
    );

    await expect(conferirLoop(PEDIDO)).resolves.toBe('limite_de_respostas');

    expect(inserirPausa).toHaveBeenCalledWith(TENANT, {
      conversaId: CONVERSA,
      mensagemId: MENSAGEM,
      motivo: 'limite_de_respostas',
    });
  });

  it('repetição de resposta automática: pausa; o texto não vai ao log', async () => {
    vi.mocked(lerSinaisDeLoop).mockResolvedValue(
      sinais({ entradasRecentes: [TEXTO_SECRETO, TEXTO_SECRETO, TEXTO_SECRETO] }),
    );

    await expect(conferirLoop({ ...PEDIDO, texto: TEXTO_SECRETO })).resolves.toBe('repeticao');

    const logado = vi.mocked(console.warn).mock.calls.flat().join('\n');

    expect(logado).toContain('repeticao');
    expect(logado).not.toContain('retornaremos');
  });

  it('banco fora: lança (a rodada é solta e o job repete)', async () => {
    vi.mocked(lerSinaisDeLoop).mockRejectedValue(new Error('banco fora'));

    await expect(conferirLoop(PEDIDO)).rejects.toThrow('banco fora');
  });

  it('retomarBotPausadoPorLoop encerra a pausa com quem retomou', async () => {
    vi.mocked(encerrarPausa).mockResolvedValue(true);

    await expect(
      retomarBotPausadoPorLoop({ tenantId: TENANT, conversaId: CONVERSA, usuarioId: USUARIO }),
    ).resolves.toBe(true);

    expect(encerrarPausa).toHaveBeenCalledWith(TENANT, {
      conversaId: CONVERSA,
      usuarioId: USUARIO,
    });
  });
});
