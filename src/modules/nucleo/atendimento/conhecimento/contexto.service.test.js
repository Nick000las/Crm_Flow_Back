import { beforeEach, describe, expect, it, vi } from 'vitest';

import { cacheDel, encerrarCache } from '#core/cache/cache.js';
import { featureAtiva } from '#core/tenant/feature-flags.js';

import { lerBaseDeConhecimento } from './adapters/conhecimento.repository.js';
import {
  chaveDoContexto,
  invalidarContextoDoNegocio,
  obterContextoDoNegocio,
  PERSONA_PADRAO,
} from './contexto.service.js';

vi.mock('./adapters/conhecimento.repository.js', () => ({ lerBaseDeConhecimento: vi.fn() }));
vi.mock('#core/tenant/feature-flags.js', () => ({ featureAtiva: vi.fn() }));

vi.mock('#core/cache/cache.js', async (importOriginal) => ({
  ...(await importOriginal()),
  cacheDel: vi.fn((await importOriginal()).cacheDel),
}));

const TENANT_A = '00000000-0000-4000-8000-00000000000a';
const TENANT_B = '00000000-0000-4000-8000-00000000000b';
const DUAS = 2;

/** @param {string} pergunta */
const baseCom = (pergunta, atualizadoEm = '2026-12-01T10:00:00.000000') => ({
  empresa: { nome: 'Loja', fuso: 'America/Manaus' },
  faq: [{ id: 'f1', pergunta, resposta: 'Sim.' }],
  dadosFixos: [{ id: 'd1', rotulo: 'Endereço', valor: 'Rua A' }],
  atualizadoEm,
});

beforeEach(async () => {
  await encerrarCache();
  vi.clearAllMocks();
  vi.mocked(featureAtiva).mockResolvedValue(true);
  vi.mocked(lerBaseDeConhecimento).mockResolvedValue(baseCom('Aceita pix?'));
});

describe('obterContextoDoNegocio', () => {
  it('monta o contexto no formato do contrato, com padrões para o que outras tarefas guardam', async () => {
    const contexto = await obterContextoDoNegocio(TENANT_A);

    expect(contexto).toMatchObject({
      empresa: { nome: 'Loja', fuso: 'America/Manaus' },
      persona: PERSONA_PADRAO,
      instrucoes: '',
      horario: null,
      mensagens: { boasVindas: null, foraDoHorario: null, encerramento: null },
      faq: [{ id: 'f1', pergunta: 'Aceita pix?', resposta: 'Sim.' }],
      dadosFixos: [{ id: 'd1', rotulo: 'Endereço', valor: 'Rua A' }],
    });

    expect(contexto.versao).toMatch(/^[0-9a-f]{12}$/);
    expect(new Date(contexto.geradoEm).toISOString()).toBe(contexto.geradoEm);
  });

  it('acerto: duas leituras seguidas fazem uma consulta ao banco', async () => {
    const primeira = await obterContextoDoNegocio(TENANT_A);
    const segunda = await obterContextoDoNegocio(TENANT_A);

    expect(lerBaseDeConhecimento).toHaveBeenCalledTimes(1);
    expect(segunda).toEqual(primeira);
  });

  it('falta: sem valor em cache vai ao banco', async () => {
    await obterContextoDoNegocio(TENANT_A);
    await encerrarCache();
    await obterContextoDoNegocio(TENANT_A);

    expect(lerBaseDeConhecimento).toHaveBeenCalledTimes(DUAS);
  });

  it('invalidação após gravação: a próxima leitura traz o novo valor e outra versão', async () => {
    const antes = await obterContextoDoNegocio(TENANT_A);

    vi.mocked(lerBaseDeConhecimento).mockResolvedValue(
      baseCom('Aceita cartão?', '2026-12-02T10:00:00.000000'),
    );

    expect((await obterContextoDoNegocio(TENANT_A)).faq[0].pergunta).toBe('Aceita pix?');

    await invalidarContextoDoNegocio(TENANT_A);

    const depois = await obterContextoDoNegocio(TENANT_A);

    expect(cacheDel).toHaveBeenCalledWith(chaveDoContexto(TENANT_A));
    expect(depois.faq[0].pergunta).toBe('Aceita cartão?');
    expect(depois.versao).not.toBe(antes.versao);
  });

  it('apagar um item muda a versão mesmo com a mesma data de edição', async () => {
    const antes = await obterContextoDoNegocio(TENANT_A);

    vi.mocked(lerBaseDeConhecimento).mockResolvedValue({
      ...baseCom('Aceita pix?'),
      dadosFixos: [],
    });

    await invalidarContextoDoNegocio(TENANT_A);

    expect((await obterContextoDoNegocio(TENANT_A)).versao).not.toBe(antes.versao);
  });

  it('isola tenants: a chave leva o tenantId', async () => {
    await obterContextoDoNegocio(TENANT_A);
    vi.mocked(lerBaseDeConhecimento).mockResolvedValue(baseCom('Outra loja?'));

    const deB = await obterContextoDoNegocio(TENANT_B);

    expect(chaveDoContexto(TENANT_A)).not.toBe(chaveDoContexto(TENANT_B));
    expect(deB.faq[0].pergunta).toBe('Outra loja?');
    expect(lerBaseDeConhecimento).toHaveBeenLastCalledWith(TENANT_B);
  });

  it('base vazia: listas vazias e persona padrão, sem lançar', async () => {
    vi.mocked(lerBaseDeConhecimento).mockResolvedValue({
      empresa: null,
      faq: [],
      dadosFixos: [],
      atualizadoEm: null,
    });

    const contexto = await obterContextoDoNegocio(TENANT_A);

    expect(contexto.faq).toEqual([]);
    expect(contexto.persona).toEqual(PERSONA_PADRAO);
  });

  it('flag atendimento.ia desligada: contexto vazio sem tocar o banco', async () => {
    vi.mocked(featureAtiva).mockResolvedValue(false);

    const contexto = await obterContextoDoNegocio(TENANT_A);

    expect(lerBaseDeConhecimento).not.toHaveBeenCalled();
    expect(contexto).toMatchObject({ faq: [], dadosFixos: [], persona: PERSONA_PADRAO });
  });

  it('banco fora com o cache vazio: relança o erro', async () => {
    vi.mocked(lerBaseDeConhecimento).mockRejectedValue(new Error('db fora'));

    await expect(obterContextoDoNegocio(TENANT_A)).rejects.toThrow('db fora');
  });
});

describe('invalidarContextoDoNegocio', () => {
  it('nunca lança, mesmo se o cache falhar', async () => {
    vi.mocked(cacheDel).mockRejectedValueOnce(new Error('redis fora'));

    await expect(invalidarContextoDoNegocio(TENANT_A)).resolves.toBeUndefined();
  });
});
