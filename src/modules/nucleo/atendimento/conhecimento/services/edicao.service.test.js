/**
 * @file Testes da edição da FAQ e dos dados fixos: limites (400 com o campo) e, sobretudo, a prova
 * do S1-C06: gravar invalida o cache e `obterContextoDoNegocio` devolve o valor novo.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { encerrarCache } from '#core/cache/cache.js';
import { featureAtiva } from '#core/tenant/feature-flags.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { lerBaseDeConhecimento } from '../adapters/conhecimento.repository.js';
import * as repo from '../adapters/edicao.repository.js';
import { lerHorarioGravado } from '../adapters/horario.repository.js';
import { LIMITES_DO_CONTEXTO } from '../constants.js';
import { obterContextoDoNegocio } from '../contexto.service.js';
import {
  criarDadoFixo,
  criarItemDaFaq,
  editarDadoFixo,
  editarItemDaFaq,
  removerDadoFixo,
  removerItemDaFaq,
} from './edicao.service.js';

vi.mock('#core/tenant/feature-flags.js', () => ({ featureAtiva: vi.fn() }));
vi.mock('../adapters/conhecimento.repository.js', () => ({ lerBaseDeConhecimento: vi.fn() }));
vi.mock('../adapters/horario.repository.js', () => ({ lerHorarioGravado: vi.fn() }));
vi.mock('../adapters/edicao.repository.js');

vi.mock(
  '#modules/nucleo/atendimento/configuracao/adapters/textos-automaticos.repository.js',
  () => ({
    lerTextosAutomaticos: vi.fn(async () => null),
  }),
);

vi.mock('#modules/nucleo/atendimento/configuracao/adapters/promessas.repository.js', () => ({
  lerPromessasProibidas: vi.fn(async () => []),
}));

const TENANT = '00000000-0000-4000-8000-00000000000a';
const ID = '00000000-0000-4000-8000-0000000000f1';
const INEXISTENTE = '00000000-0000-4000-8000-0000000000ff';
const TAMANHO_DO_ID = 12;
const ITENS_ACIMA_DE_48_KB = 40;
const DIGITOS_DO_RELOGIO = 2;

/** Banco em memória: o repositório de edição grava aqui e o de leitura do contexto lê daqui. */
let banco;
let proximoId;
let relogio;

function marcar() {
  relogio += 1;

  return `2026-12-01T10:00:${String(relogio).padStart(DIGITOS_DO_RELOGIO, '0')}.000000`;
}

beforeEach(async () => {
  await encerrarCache();
  vi.clearAllMocks();
  vi.mocked(featureAtiva).mockResolvedValue(true);

  vi.mocked(lerHorarioGravado).mockResolvedValue({
    intervalos: [],
    feriados: [],
    atualizadoEm: null,
  });

  banco = { faq: [], dadosFixos: [], atualizadoEm: null };
  proximoId = 0;
  relogio = 0;

  const novoId = () =>
    `00000000-0000-4000-8000-${String((proximoId += 1)).padStart(TAMANHO_DO_ID, '0')}`;

  vi.mocked(lerBaseDeConhecimento).mockImplementation(async () => ({
    empresa: { nome: 'Loja', fuso: 'America/Sao_Paulo' },
    faq: banco.faq
      .filter((i) => i.ativo)
      .map(({ id, pergunta, resposta }) => ({ id, pergunta, resposta })),
    dadosFixos: banco.dadosFixos.map((i) => ({ ...i })),
    atualizadoEm: banco.atualizadoEm,
  }));

  vi.mocked(repo.listarFaq).mockImplementation(async () => banco.faq.map((i) => ({ ...i })));

  vi.mocked(repo.listarDadosFixos).mockImplementation(async () =>
    banco.dadosFixos.map((i) => ({ ...i })),
  );

  vi.mocked(repo.inserirFaq).mockImplementation(async (_t, dados) => {
    const item = { id: novoId(), ...dados };

    banco.faq.push(item);
    banco.atualizadoEm = marcar();

    return item;
  });

  vi.mocked(repo.atualizarFaq).mockImplementation(async (_t, id, dados) => {
    const item = banco.faq.find((i) => i.id === id);

    if (!item) {
      return null;
    }

    Object.assign(item, dados);
    banco.atualizadoEm = marcar();

    return item;
  });

  vi.mocked(repo.excluirFaq).mockImplementation(async (_t, id) => {
    const antes = banco.faq.length;

    banco.faq = banco.faq.filter((i) => i.id !== id);
    banco.atualizadoEm = marcar();

    return banco.faq.length < antes;
  });

  vi.mocked(repo.inserirDadoFixo).mockImplementation(async (_t, dados) => {
    const item = { id: novoId(), ...dados };

    banco.dadosFixos.push(item);
    banco.atualizadoEm = marcar();

    return item;
  });

  vi.mocked(repo.atualizarDadoFixo).mockImplementation(async (_t, id, dados) => {
    const item = banco.dadosFixos.find((i) => i.id === id);

    if (!item) {
      return null;
    }

    Object.assign(item, dados);
    banco.atualizadoEm = marcar();

    return item;
  });

  vi.mocked(repo.excluirDadoFixo).mockImplementation(async (_t, id) => {
    const antes = banco.dadosFixos.length;

    banco.dadosFixos = banco.dadosFixos.filter((i) => i.id !== id);
    banco.atualizadoEm = marcar();

    return banco.dadosFixos.length < antes;
  });
});

describe('gravar invalida o cache do contexto (S1-C06)', () => {
  it('FAQ: criar, editar, desativar e excluir aparecem na próxima leitura do contexto', async () => {
    const vazio = await obterContextoDoNegocio(TENANT);

    expect(vazio.faq).toEqual([]);

    const criada = await criarItemDaFaq(TENANT, {
      pergunta: 'Aceita pix?',
      resposta: 'Sim.',
      ativo: true,
    });
    const depoisDeCriar = await obterContextoDoNegocio(TENANT);

    expect(depoisDeCriar.faq).toEqual([
      { id: criada.id, pergunta: 'Aceita pix?', resposta: 'Sim.' },
    ]);

    expect(depoisDeCriar.versao).not.toBe(vazio.versao);

    await editarItemDaFaq(TENANT, criada.id, {
      pergunta: 'Aceita pix?',
      resposta: 'Sim, sem taxa.',
      ativo: true,
    });

    expect((await obterContextoDoNegocio(TENANT)).faq[0].resposta).toBe('Sim, sem taxa.');

    await editarItemDaFaq(TENANT, criada.id, {
      pergunta: 'Aceita pix?',
      resposta: 'Sim, sem taxa.',
      ativo: false,
    });

    expect((await obterContextoDoNegocio(TENANT)).faq).toEqual([]);

    await editarItemDaFaq(TENANT, criada.id, { pergunta: 'Pix?', resposta: 'Sim.', ativo: true });
    await removerItemDaFaq(TENANT, criada.id);

    expect((await obterContextoDoNegocio(TENANT)).faq).toEqual([]);
  });

  it('dados fixos: criar, editar e excluir aparecem na próxima leitura do contexto', async () => {
    expect((await obterContextoDoNegocio(TENANT)).dadosFixos).toEqual([]);

    const dado = await criarDadoFixo(TENANT, { rotulo: 'Endereço', valor: 'Rua A, 10' });

    expect((await obterContextoDoNegocio(TENANT)).dadosFixos).toEqual([
      { id: dado.id, rotulo: 'Endereço', valor: 'Rua A, 10' },
    ]);

    await editarDadoFixo(TENANT, dado.id, { rotulo: 'Endereço', valor: 'Rua B, 20' });

    expect((await obterContextoDoNegocio(TENANT)).dadosFixos[0].valor).toBe('Rua B, 20');

    await removerDadoFixo(TENANT, dado.id);

    expect((await obterContextoDoNegocio(TENANT)).dadosFixos).toEqual([]);
  });
});

describe('limites e erros', () => {
  it('pergunta longa demais → 400 com o campo, nada gravado', async () => {
    await expect(
      criarItemDaFaq(TENANT, {
        pergunta: 'x'.repeat(LIMITES_DO_CONTEXTO.FAQ_PERGUNTA + 1),
        resposta: 'ok',
        ativo: true,
      }),
    ).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      fields: { pergunta: expect.any(Array) },
    });

    expect(repo.inserirFaq).not.toHaveBeenCalled();
  });

  it('valor vazio de dado fixo → 400', async () => {
    await expect(criarDadoFixo(TENANT, { rotulo: 'Endereço', valor: '  ' })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
    });
  });

  it('passou de 100 FAQ ativas → 400 em faq; inativas não contam', async () => {
    banco.faq = Array.from({ length: LIMITES_DO_CONTEXTO.FAQ_ITENS }, (_v, i) => ({
      id: `id-${i}`,
      pergunta: `P${i}`,
      resposta: 'R',
      ativo: true,
    }));

    await expect(
      criarItemDaFaq(TENANT, { pergunta: 'Mais uma', resposta: 'R', ativo: true }),
    ).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      fields: { faq: expect.any(Array) },
    });

    await expect(
      criarItemDaFaq(TENANT, { pergunta: 'Rascunho', resposta: 'R', ativo: false }),
    ).resolves.toMatchObject({ ativo: false });
  });

  it('passou de 30 dados fixos → 400 em dadosFixos', async () => {
    banco.dadosFixos = Array.from({ length: LIMITES_DO_CONTEXTO.DADOS_FIXOS_ITENS }, (_v, i) => ({
      id: `id-${i}`,
      rotulo: `R${i}`,
      valor: 'V',
    }));

    await expect(criarDadoFixo(TENANT, { rotulo: 'Outro', valor: 'V' })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      fields: { dadosFixos: expect.any(Array) },
    });
  });

  it('contexto acima de 48 KB → 400 em contexto', async () => {
    banco.faq = Array.from({ length: ITENS_ACIMA_DE_48_KB }, (_v, i) => ({
      id: `id-${i}`,
      pergunta: 'P',
      resposta: 'r'.repeat(LIMITES_DO_CONTEXTO.FAQ_RESPOSTA),
      ativo: true,
    }));

    await expect(
      criarItemDaFaq(TENANT, {
        pergunta: 'P',
        resposta: 'r'.repeat(LIMITES_DO_CONTEXTO.FAQ_RESPOSTA),
        ativo: true,
      }),
    ).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      fields: { contexto: expect.any(Array) },
    });
  });

  it('id inexistente → 404 e o cache não é tocado', async () => {
    await obterContextoDoNegocio(TENANT);
    vi.mocked(lerBaseDeConhecimento).mockClear();

    await expect(
      editarItemDaFaq(TENANT, INEXISTENTE, { pergunta: 'a', resposta: 'b', ativo: true }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });

    await expect(removerItemDaFaq(TENANT, ID)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });

    await expect(removerDadoFixo(TENANT, ID)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });

    await expect(editarDadoFixo(TENANT, ID, { rotulo: 'a', valor: 'b' })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });

    await obterContextoDoNegocio(TENANT);

    expect(lerBaseDeConhecimento).not.toHaveBeenCalled();
  });
});
