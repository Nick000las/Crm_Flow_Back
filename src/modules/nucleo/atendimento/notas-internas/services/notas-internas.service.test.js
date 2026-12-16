/**
 * @file Testes do service das notas internas (S2-G03): a menção só vale para colega ativo do
 * tenant que vê a conversa (EQP-06), notifica só os mencionados e nunca o autor, e a nota não
 * depende do sino nem do aviso.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { criarNotificacoes } from '#core/notificacoes/notificacoes.js';
import { listarDestinosPossiveis } from '#modules/nucleo/atendimento/inbox/adapters/atribuicao.repository.js';
import { buscarResponsavelDaConversa } from '#modules/nucleo/atendimento/inbox/adapters/tempo-real.repository.js';
import { avisarSemFalhar } from '#modules/nucleo/atendimento/services/avisar-conversa.service.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import {
  buscarColegasAtivos,
  gravarNota,
  listarNotas,
} from '../adapters/notas-internas.repository.js';
import { TIPO_DE_NOTIFICACAO_DA_MENCAO } from '../constants.js';
import {
  colegasParaMencao,
  criarNotaNaConversa,
  listarNotasDaConversa,
} from './notas-internas.service.js';

vi.mock('#core/notificacoes/notificacoes.js', () => ({ criarNotificacoes: vi.fn() }));

vi.mock('#modules/nucleo/atendimento/inbox/adapters/atribuicao.repository.js', () => ({
  listarDestinosPossiveis: vi.fn(),
}));

vi.mock('#modules/nucleo/atendimento/inbox/adapters/tempo-real.repository.js', () => ({
  buscarResponsavelDaConversa: vi.fn(),
}));

vi.mock('#modules/nucleo/atendimento/services/avisar-conversa.service.js', () => ({
  avisarSemFalhar: vi.fn(),
}));

vi.mock('../adapters/notas-internas.repository.js', () => ({
  buscarColegasAtivos: vi.fn(),
  gravarNota: vi.fn(),
  listarNotas: vi.fn(),
}));

const TENANT = 't1';
const CONVERSA = 'c1';
const AUTOR = 'u-autor';
const ANA = 'u-ana';
const BETO = 'u-beto';
const GESTOR = 'u-dono';

const autor = { tenantId: TENANT, userId: AUTOR, role: 'OPERADOR' };

const nota = (mencoes) => ({
  id: 'n1',
  conversaId: CONVERSA,
  texto: 'Confere o valor com a Ana',
  mencoes,
  criadaEm: '2026-12-16T12:00:00.000Z',
  autor: { id: AUTOR, nome: 'Carla' },
});

beforeEach(() => {
  vi.clearAllMocks();
  buscarResponsavelDaConversa.mockResolvedValue({ responsavelId: AUTOR });
  gravarNota.mockImplementation(async (_t, dados) => nota(dados.mencoes));
});

describe('ler as notas', () => {
  it('OPERADOR que não vê a conversa (é de outro) recebe 404, sem ler nada', async () => {
    buscarResponsavelDaConversa.mockResolvedValue({ responsavelId: ANA });

    await expect(listarNotasDaConversa(autor, CONVERSA)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });

    expect(listarNotas).not.toHaveBeenCalled();
  });

  it('conversa de outro tenant (inexistente para a RLS) é 404', async () => {
    buscarResponsavelDaConversa.mockResolvedValue(null);

    await expect(listarNotasDaConversa(autor, CONVERSA)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });
  });

  it('a gestão lê as notas de qualquer conversa', async () => {
    listarNotas.mockResolvedValue([nota([])]);

    const leitor = { tenantId: TENANT, userId: GESTOR, role: 'DONO' };

    expect((await listarNotasDaConversa(leitor, CONVERSA)).itens).toHaveLength(1);
  });
});

describe('colegas para mencionar', () => {
  it('só quem vê a conversa, sem o próprio leitor', async () => {
    buscarResponsavelDaConversa.mockResolvedValue({ responsavelId: AUTOR });

    listarDestinosPossiveis.mockResolvedValue([
      { id: AUTOR, nome: 'Carla', papel: 'OPERADOR' },
      { id: ANA, nome: 'Ana', papel: 'OPERADOR' },
      { id: GESTOR, nome: 'Dono', papel: 'DONO' },
    ]);

    const { itens } = await colegasParaMencao(autor, CONVERSA);

    // Ana é OPERADOR de outra pessoa: não vê a conversa da Carla. O DONO vê.
    expect(itens.map((c) => c.id)).toEqual([GESTOR]);
  });

  it('conversa sem dono: todo operador pode ser mencionado', async () => {
    buscarResponsavelDaConversa.mockResolvedValue({ responsavelId: null });

    listarDestinosPossiveis.mockResolvedValue([
      { id: AUTOR, nome: 'Carla', papel: 'OPERADOR' },
      { id: ANA, nome: 'Ana', papel: 'OPERADOR' },
    ]);

    expect((await colegasParaMencao(autor, CONVERSA)).itens.map((c) => c.id)).toEqual([ANA]);
  });
});

describe('escrever a nota', () => {
  it('grava, notifica só o mencionado e avisa a conversa', async () => {
    buscarResponsavelDaConversa.mockResolvedValue({ responsavelId: null });
    buscarColegasAtivos.mockResolvedValue([{ id: ANA, nome: 'Ana', papel: 'OPERADOR' }]);

    const criada = await criarNotaNaConversa(autor, CONVERSA, { texto: 'Oi @Ana', mencoes: [ANA] });

    expect(criada.mencoes).toEqual([ANA]);
    expect(buscarColegasAtivos).toHaveBeenCalledWith(TENANT, [ANA], ['DONO', 'OPERADOR']);

    expect(criarNotificacoes).toHaveBeenCalledWith(TENANT, [
      expect.objectContaining({
        usuarioId: ANA,
        modulo: 'atendimento',
        tipo: TIPO_DE_NOTIFICACAO_DA_MENCAO,
        titulo: 'Carla mencionou você em uma nota',
        dados: { conversaId: CONVERSA, notaId: 'n1' },
        chaveDedup: `${TIPO_DE_NOTIFICACAO_DA_MENCAO}:n1`,
      }),
    ]);

    expect(avisarSemFalhar).toHaveBeenCalledWith(TENANT, CONVERSA, 'conversa');
  });

  it('sem menção não notifica ninguém', async () => {
    await criarNotaNaConversa(autor, CONVERSA, { texto: 'Cliente pediu desconto', mencoes: [] });

    expect(criarNotificacoes).not.toHaveBeenCalled();
    expect(gravarNota).toHaveBeenCalledOnce();
  });

  it('mencionar a si mesmo não gera notificação', async () => {
    buscarColegasAtivos.mockResolvedValue([{ id: AUTOR, nome: 'Carla', papel: 'OPERADOR' }]);

    await criarNotaNaConversa(autor, CONVERSA, { texto: 'Lembrete', mencoes: [AUTOR] });

    expect(criarNotificacoes).not.toHaveBeenCalled();
  });

  it.each([
    ['id de outro tenant ou inativo (não volta da busca)', []],
    ['colega que não vê a conversa', [{ id: ANA, nome: 'Ana', papel: 'OPERADOR' }]],
  ])('recusa a nota inteira: %s', async (_nome, achados) => {
    // A conversa é do autor: a Ana (operadora) não a vê.
    buscarColegasAtivos.mockResolvedValue(achados);

    await expect(
      criarNotaNaConversa(autor, CONVERSA, { texto: 'Oi', mencoes: [ANA] }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.BAD_REQUEST });

    expect(gravarNota).not.toHaveBeenCalled();
    expect(criarNotificacoes).not.toHaveBeenCalled();
  });

  it('o MASTER não é mencionável (a busca é só de DONO e OPERADOR)', async () => {
    buscarColegasAtivos.mockResolvedValue([]);

    await expect(
      criarNotaNaConversa(autor, CONVERSA, { texto: 'Oi', mencoes: [BETO] }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.BAD_REQUEST });
  });

  it('falha no sino não perde a nota', async () => {
    buscarResponsavelDaConversa.mockResolvedValue({ responsavelId: null });
    buscarColegasAtivos.mockResolvedValue([{ id: ANA, nome: 'Ana', papel: 'OPERADOR' }]);
    criarNotificacoes.mockRejectedValue(new Error('sino fora'));

    const erro = vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(
      criarNotaNaConversa(autor, CONVERSA, { texto: 'Oi', mencoes: [ANA] }),
    ).resolves.toMatchObject({ id: 'n1' });

    erro.mockRestore();
  });

  it('conversa que o autor não vê: 404, nada é gravado', async () => {
    buscarResponsavelDaConversa.mockResolvedValue({ responsavelId: ANA });

    await expect(
      criarNotaNaConversa(autor, CONVERSA, { texto: 'Oi', mencoes: [] }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });

    expect(gravarNota).not.toHaveBeenCalled();
  });
});
