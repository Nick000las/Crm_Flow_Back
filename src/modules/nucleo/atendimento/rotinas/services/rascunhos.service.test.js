/**
 * @file Regras do rascunho e da publicação da rotina (S3-E04) sem banco: revisão, versão, fluxo
 * inválido ou incompleto, conferência e o que é gravado.
 */
import { readFileSync } from 'node:fs';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  conferirCandidato,
  exigirConferenciaLimpa,
} from '#modules/nucleo/atendimento/testes-do-bot/services/conferencia.service.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import * as rascunhos from '../adapters/rascunhos.repository.js';
import * as repositorio from '../adapters/rotinas.repository.js';
import { obterCatalogoDoFluxo } from '../fluxo/catalogo-do-fluxo.service.js';
import { previaDoFluxo, publicarRascunho, salvarRascunho } from './rascunhos.service.js';

vi.mock('../adapters/rascunhos.repository.js');
vi.mock('../adapters/rotinas.repository.js');
vi.mock('../fluxo/catalogo-do-fluxo.service.js');
vi.mock('#modules/nucleo/atendimento/testes-do-bot/services/conferencia.service.js');

const lerFixture = (nome) =>
  JSON.parse(readFileSync(new URL(`../../__fixtures__/${nome}`, import.meta.url), 'utf8'));
const GRAFO = lerFixture('fluxo-exemplo.json');
const CATALOGO = {
  limites: {},
  servicos: [],
  filas: [],
  etiquetas: [],
  ...lerFixture('fluxo-exemplo.catalogo.json'),
};
const TENANT = 'tenant';
const ID = 'rotina';
const VERSAO = 3;
const REVISAO = 2;
const ROTINA = Object.freeze({
  id: ID,
  titulo: 'Orçamento',
  versao: VERSAO,
  ativa: true,
  ferramentas: [],
  interativas: [],
  grafo: null,
});

const rascunho = (extra = {}) => ({
  conteudo: { titulo: 'Orçamento novo' },
  grafo: GRAFO,
  versaoBase: VERSAO,
  revisao: REVISAO,
  ...extra,
});

const codigo = (valor) => expect.objectContaining({ details: expect.objectContaining(valor) });

beforeEach(() => {
  vi.resetAllMocks();
  repositorio.comTransacaoDasRotinas.mockImplementation((_tenant, caso) => caso({}));
  repositorio.buscarRotina.mockResolvedValue(ROTINA);
  repositorio.buscarRotinaNaTransacao.mockResolvedValue(ROTINA);
  obterCatalogoDoFluxo.mockResolvedValue(CATALOGO);
  exigirConferenciaLimpa.mockReturnValue({ bloqueios: 0, avisos: 0 });
});

describe('salvar', () => {
  it('revisão diferente da gravada → RASCUNHO_DESATUALIZADO, sem gravar', async () => {
    rascunhos.buscarRascunhoNaTransacao.mockResolvedValue(rascunho());

    await expect(salvarRascunho(TENANT, ID, { grafo: GRAFO, revisao: 1 })).rejects.toThrow(
      codigo({ codigo: 'RASCUNHO_DESATUALIZADO' }),
    );

    expect(rascunhos.gravarRascunho).not.toHaveBeenCalled();
  });

  it('criar sobre uma versão que a tela não leu → versao_desatualizada, sem gravar', async () => {
    rascunhos.buscarRascunhoNaTransacao.mockResolvedValue(null);

    await expect(
      salvarRascunho(TENANT, ID, { grafo: GRAFO, revisao: 0, versaoLida: VERSAO - 1 }),
    ).rejects.toThrow(codigo({ codigo: 'versao_desatualizada' }));

    expect(rascunhos.gravarRascunho).not.toHaveBeenCalled();
  });

  it('com fluxo, deriva o texto e mantém o título da rotina; não toca na rotina', async () => {
    rascunhos.buscarRascunhoNaTransacao
      .mockResolvedValueOnce(null)
      .mockResolvedValue(rascunho({ revisao: 1 }));

    await salvarRascunho(TENANT, ID, { grafo: GRAFO, revisao: 0, usuarioId: 'dona' });

    const [, , , gravado] = rascunhos.gravarRascunho.mock.calls[0];

    expect(gravado.conteudo).toMatchObject({ titulo: 'Orçamento' });
    expect(gravado.conteudo.passos).toContain('1. ');
    expect(gravado.versaoBase).toBe(ROTINA.versao);
    expect(repositorio.atualizarRotina).not.toHaveBeenCalled();
  });

  it('fluxo com erro → 400 FLUXO_INVALIDO com os itens', async () => {
    await expect(salvarRascunho(TENANT, ID, { grafo: {}, revisao: 0 })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      details: { codigo: 'FLUXO_INVALIDO', erros: expect.any(Array) },
    });
  });
});

describe('prévia', () => {
  it('fluxo ilegível não tem conteúdo', async () => {
    await expect(previaDoFluxo(TENANT, {})).resolves.toMatchObject({
      valido: false,
      conteudo: null,
    });
  });
});

describe('publicar', () => {
  const publicar = (revisao = REVISAO) =>
    publicarRascunho(TENANT, ID, { revisao, confirmarAvisos: false, usuarioId: 'dona' });

  it.each([
    ['sem rascunho', null, REVISAO, 'RASCUNHO_DESATUALIZADO'],
    ['revisão velha', rascunho(), 1, 'RASCUNHO_DESATUALIZADO'],
    ['rotina mudou', rascunho({ versaoBase: VERSAO - 1 }), REVISAO, 'versao_desatualizada'],
  ])('%s → 409 %s', async (_caso, linha, revisao, esperado) => {
    rascunhos.buscarRascunho.mockResolvedValue(linha);

    await expect(publicar(revisao)).rejects.toThrow(codigo({ codigo: esperado }));
    expect(repositorio.atualizarRotina).not.toHaveBeenCalled();
  });

  it('fluxo incompleto → 409 FLUXO_INCOMPLETO com as pendências', async () => {
    const solto = { ...GRAFO, arestas: GRAFO.arestas.slice(0, 1) };

    rascunhos.buscarRascunho.mockResolvedValue(rascunho({ grafo: solto }));

    await expect(publicar()).rejects.toThrow(
      codigo({ codigo: 'FLUXO_INCOMPLETO', pendencias: expect.any(Array) }),
    );

    expect(conferirCandidato).not.toHaveBeenCalled();
  });

  it('conferência que barra não grava', async () => {
    rascunhos.buscarRascunho.mockResolvedValue(rascunho());

    exigirConferenciaLimpa.mockImplementation(() => {
      throw new Error('barrou');
    });

    await expect(publicar()).rejects.toThrow('barrou');
    expect(repositorio.comTransacaoDasRotinas).not.toHaveBeenCalled();
  });

  it('grava o texto derivado com o fluxo, registra publicada e apaga o rascunho', async () => {
    rascunhos.buscarRascunho.mockResolvedValue(rascunho());
    rascunhos.buscarRascunhoNaTransacao.mockResolvedValue(rascunho());

    await expect(publicar()).resolves.toMatchObject({ precisaRodarTestes: true });

    const [, , , dados] = repositorio.atualizarRotina.mock.calls[0];

    expect(dados).toMatchObject({ titulo: 'Orçamento novo', versao: VERSAO, usuarioId: 'dona' });
    expect(dados.grafo).toBeTruthy();
    expect(dados).not.toHaveProperty('ativa');
    expect(repositorio.registrarVersao.mock.calls[0][2].acao).toBe('publicada');
    expect(rascunhos.apagarRascunho).toHaveBeenCalled();
  });
});
