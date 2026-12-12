import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { definirFerramenta } from '#modules/nucleo/atendimento/ferramentas/definicao.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { LIMITES_DAS_ROTINAS } from '../constants.js';
import { semCodigo } from '../interativas.js';
import {
  apagarRotinaDoTenant,
  criarRotina,
  definirAtivaDaRotina,
  editarRotina,
  listarRotinasDoTenant,
  previaDaRotina,
} from './rotinas.service.js';

/**
 * S2-A02: regras do cadastro com o repository em dublê (limite por tenant e de ativas, título
 * único, trava de versão, histórico, ferramentas só do catálogo e autonomia limitada ao teto) e a
 * prévia do que o bot recebe.
 */

const repo = vi.hoisted(() => ({
  listarRotinas: vi.fn(),
  buscarRotina: vi.fn(),
  buscarRotinaNaTransacao: vi.fn(),
  comTransacaoDasRotinas: vi.fn(),
  contarRotinas: vi.fn(),
  tituloEmUso: vi.fn(),
  inserirRotina: vi.fn(),
  atualizarRotina: vi.fn(),
  definirRotinaAtiva: vi.fn(),
  apagarRotina: vi.fn(),
  registrarVersao: vi.fn(),
  listarVersoes: vi.fn(),
  listarRotinasAtivas: vi.fn(),
}));
const catalogo = vi.hoisted(() => ({ ferramentas: new Map() }));
const motor = vi.hoisted(() => ({
  listarConfiguracaoDeFerramentas: vi.fn(),
  ferramentasParaOModelo: vi.fn(),
}));

vi.mock('../adapters/rotinas.repository.js', () => repo);

vi.mock('#modules/nucleo/atendimento/ferramentas/catalogo.js', () => ({
  obterFerramenta: (nome) => catalogo.ferramentas.get(nome) ?? null,
}));

vi.mock('#modules/nucleo/atendimento/ferramentas/services/configuracao.service.js', () => ({
  listarConfiguracaoDeFerramentas: motor.listarConfiguracaoDeFerramentas,
}));

vi.mock('#modules/nucleo/atendimento/ferramentas/services/executor.service.js', () => ({
  ferramentasParaOModelo: motor.ferramentasParaOModelo,
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const DONA = '00000000-0000-4000-8000-0000000000a1';
const ID = '00000000-0000-4000-8000-0000000000b1';
const TX = { tx: true };
const VERSAO = 3;

const ferramenta = (nome, extra = {}) =>
  definirFerramenta({
    nome,
    descricao: `Ferramenta ${nome}.`,
    entrada: z.object({}),
    saida: z.unknown(),
    modulo: 'crm',
    executar: async () => ({}),
    ...extra,
  });

const CONTEUDO = Object.freeze({
  titulo: 'Orçamento de transplante',
  quandoUsar: 'quando o cliente pedir orçamento',
  passos: 'Pergunte o nome, o perfil e o prazo.',
  quandoTermina: null,
  aoTerminar: 'voltar_ao_fluxo',
  ferramentas: [],
});

const linha = (extra = {}) => ({
  id: ID,
  ...CONTEUDO,
  ativa: false,
  versao: 1,
  criadaEm: new Date(),
  atualizadaEm: new Date(),
  atualizadoPorId: DONA,
  atualizadoPorNome: 'Dona',
  ...extra,
});

beforeEach(() => {
  vi.clearAllMocks();
  catalogo.ferramentas.clear();
  catalogo.ferramentas.set('mover_etapa', ferramenta('mover_etapa'));
  catalogo.ferramentas.set('marcar_ganho', ferramenta('marcar_ganho', { reversivel: false }));
  repo.comTransacaoDasRotinas.mockImplementation(async (_tenant, casoDeUso) => casoDeUso(TX));
  repo.contarRotinas.mockResolvedValue({ total: 0, ativas: 0 });
  repo.tituloEmUso.mockResolvedValue(false);
  repo.inserirRotina.mockResolvedValue(ID);
  repo.atualizarRotina.mockResolvedValue(true);
  repo.definirRotinaAtiva.mockResolvedValue(true);
  repo.buscarRotinaNaTransacao.mockResolvedValue(linha());
  repo.apagarRotina.mockResolvedValue(true);
  repo.listarRotinasAtivas.mockResolvedValue([]);
  motor.listarConfiguracaoDeFerramentas.mockResolvedValue({ itens: [] });
  motor.ferramentasParaOModelo.mockResolvedValue([]);
});

describe('criar', () => {
  it('nasce desativada, na versão 1, e grava "criada" no histórico', async () => {
    const criada = await criarRotina(TENANT, { conteudo: CONTEUDO, usuarioId: DONA });

    expect(repo.inserirRotina).toHaveBeenCalledWith(TX, TENANT, { ...CONTEUDO, usuarioId: DONA });

    expect(repo.registrarVersao).toHaveBeenCalledWith(TX, TENANT, {
      rotinaId: ID,
      acao: 'criada',
      usuarioId: DONA,
    });

    expect(criada).toMatchObject({ id: ID, ativa: false, versao: 1 });
    expect(criada.atualizadoPor).toEqual({ id: DONA, nome: 'Dona' });
  });

  it('com botões ou lista (S2-A12): grava sem o código (vem da posição) e devolve com ele', async () => {
    const interativas = [
      {
        id: 'I1',
        tipo: 'botoes',
        corpo: 'Escolha',
        rotuloDoBotao: null,
        opcoes: [{ titulo: 'Sim', descricao: null }],
      },
    ];
    const gravada = semCodigo(interativas[0]);

    repo.buscarRotinaNaTransacao.mockResolvedValue(linha({ interativas: [gravada] }));

    const criada = await criarRotina(TENANT, {
      conteudo: { ...CONTEUDO, interativas },
      usuarioId: DONA,
    });

    expect(repo.inserirRotina.mock.calls[0][2].interativas).toEqual([gravada]);
    expect(criada.interativas).toEqual(interativas);
  });

  it('rotina antiga, sem o campo no banco: `interativas` vem vazio', async () => {
    const criada = await criarRotina(TENANT, { conteudo: CONTEUDO, usuarioId: DONA });

    expect(criada.interativas).toEqual([]);
  });

  it(`a ${LIMITES_DAS_ROTINAS.ROTINAS + 1}ª rotina do tenant: 409 limite_de_rotinas`, async () => {
    repo.contarRotinas.mockResolvedValue({ total: LIMITES_DAS_ROTINAS.ROTINAS, ativas: 0 });

    await expect(
      criarRotina(TENANT, { conteudo: CONTEUDO, usuarioId: DONA }),
    ).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
      details: { codigo: 'limite_de_rotinas' },
    });

    expect(repo.inserirRotina).not.toHaveBeenCalled();
  });

  it('título repetido: 409 com o campo', async () => {
    repo.tituloEmUso.mockResolvedValue(true);

    await expect(
      criarRotina(TENANT, { conteudo: CONTEUDO, usuarioId: DONA }),
    ).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
      details: { codigo: 'titulo_repetido' },
      fields: { titulo: [expect.any(String)] },
    });
  });

  it('ferramenta fora do catálogo: 400 em `ferramentas`, nada gravado', async () => {
    const conteudo = { ...CONTEUDO, ferramentas: [{ nome: 'dar_desconto', autonomia: 'sombra' }] };

    await expect(criarRotina(TENANT, { conteudo, usuarioId: DONA })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      fields: { ferramentas: [expect.stringContaining('dar_desconto')] },
    });

    expect(repo.comTransacaoDasRotinas).not.toHaveBeenCalled();
  });

  it('a autonomia da rotina fica limitada ao teto da ferramenta (irreversível: pede aprovação)', async () => {
    const conteudo = {
      ...CONTEUDO,
      ferramentas: [
        { nome: 'marcar_ganho', autonomia: 'autonomo' },
        { nome: 'mover_etapa', autonomia: 'autonomo' },
      ],
    };

    await criarRotina(TENANT, { conteudo, usuarioId: DONA });

    expect(repo.inserirRotina.mock.calls[0][2].ferramentas).toEqual([
      { nome: 'marcar_ganho', autonomia: 'sombra' },
      { nome: 'mover_etapa', autonomia: 'autonomo' },
    ]);
  });
});

describe('editar', () => {
  it('com a versão lida: grava, sobe a versão e registra "editada"', async () => {
    repo.buscarRotinaNaTransacao.mockResolvedValue(linha({ versao: VERSAO }));

    await editarRotina(TENANT, ID, { conteudo: CONTEUDO, versao: VERSAO, usuarioId: DONA });

    expect(repo.atualizarRotina).toHaveBeenCalledWith(TX, TENANT, ID, {
      ...CONTEUDO,
      versao: VERSAO,
      usuarioId: DONA,
    });

    expect(repo.registrarVersao).toHaveBeenCalledWith(TX, TENANT, {
      rotinaId: ID,
      acao: 'editada',
      usuarioId: DONA,
    });

    expect(repo.tituloEmUso).toHaveBeenCalledWith(TX, TENANT, {
      titulo: CONTEUDO.titulo,
      excetoId: ID,
    });
  });

  it('versão desatualizada: 409, nada gravado', async () => {
    repo.buscarRotinaNaTransacao.mockResolvedValue(linha({ versao: VERSAO + 1 }));

    await expect(
      editarRotina(TENANT, ID, { conteudo: CONTEUDO, versao: VERSAO, usuarioId: DONA }),
    ).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
      details: { codigo: 'versao_desatualizada' },
    });

    expect(repo.atualizarRotina).not.toHaveBeenCalled();
  });

  it('rotina de outro tenant (não encontrada): 404', async () => {
    repo.buscarRotinaNaTransacao.mockResolvedValue(null);

    await expect(
      editarRotina(TENANT, ID, { conteudo: CONTEUDO, versao: 1, usuarioId: DONA }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });
  });
});

describe('ativar e desativar', () => {
  it('ativar além do limite de ativas: 409 limite_de_ativas', async () => {
    repo.contarRotinas.mockResolvedValue({
      total: LIMITES_DAS_ROTINAS.ATIVAS + 1,
      ativas: LIMITES_DAS_ROTINAS.ATIVAS,
    });

    await expect(
      definirAtivaDaRotina(TENANT, ID, { ativa: true, usuarioId: DONA }),
    ).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
      details: { codigo: 'limite_de_ativas' },
    });

    expect(repo.definirRotinaAtiva).not.toHaveBeenCalled();
  });

  it('desativar não conta o limite e registra "desativada"', async () => {
    repo.buscarRotinaNaTransacao.mockResolvedValue(linha({ ativa: true }));

    repo.contarRotinas.mockResolvedValue({
      total: LIMITES_DAS_ROTINAS.ROTINAS,
      ativas: LIMITES_DAS_ROTINAS.ATIVAS,
    });

    await definirAtivaDaRotina(TENANT, ID, { ativa: false, usuarioId: DONA });

    expect(repo.definirRotinaAtiva).toHaveBeenCalledWith(TX, TENANT, ID, {
      ativa: false,
      usuarioId: DONA,
    });

    expect(repo.registrarVersao.mock.calls[0][2].acao).toBe('desativada');
  });

  it('pedir o estado que já está não grava nada', async () => {
    await definirAtivaDaRotina(TENANT, ID, { ativa: false, usuarioId: DONA });

    expect(repo.definirRotinaAtiva).not.toHaveBeenCalled();
    expect(repo.registrarVersao).not.toHaveBeenCalled();
  });
});

describe('listar e apagar', () => {
  it('a lista leva os limites para a tela', async () => {
    repo.listarRotinas.mockResolvedValue([linha()]);

    const { itens, limites } = await listarRotinasDoTenant(TENANT);

    expect(itens).toHaveLength(1);

    expect(limites).toMatchObject({
      rotinas: LIMITES_DAS_ROTINAS.ROTINAS,
      ativas: LIMITES_DAS_ROTINAS.ATIVAS,
      passos: LIMITES_DAS_ROTINAS.PASSOS,
      passosMinimo: LIMITES_DAS_ROTINAS.PASSOS_MINIMO,
    });
  });

  it('apagar o que não existe no tenant: 404', async () => {
    repo.apagarRotina.mockResolvedValue(false);

    await expect(apagarRotinaDoTenant(TENANT, ID)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });
  });
});

describe('prévia do que o bot recebe', () => {
  it('lista com as outras ativas e o rascunho; detalhe só dele; autonomia efetiva', async () => {
    repo.listarRotinasAtivas.mockResolvedValue([
      linha({ id: 'outra', titulo: 'Remarcar consulta', ativa: true }),
      linha({ ativa: true, titulo: 'Título antigo salvo' }),
    ]);

    motor.listarConfiguracaoDeFerramentas.mockResolvedValue({
      itens: [{ nome: 'mover_etapa', descricao: 'Move.', autonomia: 'sombra' }],
    });

    motor.ferramentasParaOModelo.mockResolvedValue([catalogo.ferramentas.get('mover_etapa')]);

    const previa = await previaDaRotina(TENANT, {
      ...CONTEUDO,
      id: ID,
      ferramentas: [{ nome: 'mover_etapa', autonomia: 'autonomo' }],
    });

    expect(previa.lista).toContain('- R1 "Remarcar consulta"');
    expect(previa.lista).toContain('- R2 "Orçamento de transplante"');
    expect(previa.lista).not.toContain('Título antigo salvo');
    expect(previa.detalhe).toContain('Rotina em andamento: R2');
    expect(previa.detalhe).toContain('Ferramentas desta rotina: mover_etapa.');
    expect(previa.tokensEstimados.lista).toBeGreaterThan(0);

    expect(previa.ferramentas).toEqual([
      {
        nome: 'mover_etapa',
        descricao: 'Move.',
        autonomiaDoTenant: 'sombra',
        autonomiaNaRotina: 'autonomo',
        autonomiaEfetiva: 'sombra',
        disponivel: true,
      },
    ]);
  });

  it('ferramenta em "Nunca faz" aparece como indisponível, e o detalhe diz só conversa', async () => {
    const previa = await previaDaRotina(TENANT, {
      ...CONTEUDO,
      ferramentas: [{ nome: 'mover_etapa', autonomia: 'sombra' }],
    });

    expect(previa.ferramentas[0]).toMatchObject({
      autonomiaDoTenant: 'desligado',
      autonomiaEfetiva: 'desligado',
      disponivel: false,
    });

    expect(previa.detalhe).toContain('Esta rotina não usa ferramentas');
  });
});
