/* eslint-disable no-magic-numbers -- datas e horas de fixture */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { cacheDel, encerrarCache } from '#core/cache/cache.js';
import { featureAtiva } from '#core/tenant/feature-flags.js';
import { lerPromessasProibidas } from '#modules/nucleo/atendimento/configuracao/adapters/promessas.repository.js';
import { lerTextosAutomaticos } from '#modules/nucleo/atendimento/configuracao/adapters/textos-automaticos.repository.js';

import { lerBaseDeConhecimento } from './adapters/conhecimento.repository.js';
import { lerHorarioGravado } from './adapters/horario.repository.js';
import { camposQueOBotColeta } from './campos-do-crm.js';
import {
  chaveDoContexto,
  invalidarContextoDoNegocio,
  obterContextoDoNegocio,
  PERSONA_PADRAO,
} from './contexto.service.js';

vi.mock('./adapters/conhecimento.repository.js', () => ({ lerBaseDeConhecimento: vi.fn() }));
vi.mock('./adapters/horario.repository.js', () => ({ lerHorarioGravado: vi.fn() }));
vi.mock('#core/tenant/feature-flags.js', () => ({ featureAtiva: vi.fn() }));
vi.mock('./campos-do-crm.js', () => ({ camposQueOBotColeta: vi.fn() }));

vi.mock(
  '#modules/nucleo/atendimento/configuracao/adapters/textos-automaticos.repository.js',
  () => ({
    lerTextosAutomaticos: vi.fn(),
  }),
);

vi.mock('#modules/nucleo/atendimento/configuracao/adapters/promessas.repository.js', () => ({
  lerPromessasProibidas: vi.fn(),
}));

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
  instrucoes: '',
  atualizadoEm,
});

beforeEach(async () => {
  await encerrarCache();
  vi.clearAllMocks();
  vi.mocked(featureAtiva).mockResolvedValue(true);
  vi.mocked(lerTextosAutomaticos).mockResolvedValue(null);
  vi.mocked(lerPromessasProibidas).mockResolvedValue([]);
  vi.mocked(camposQueOBotColeta).mockResolvedValue([]);
  vi.mocked(lerBaseDeConhecimento).mockResolvedValue(baseCom('Aceita pix?'));

  vi.mocked(lerHorarioGravado).mockResolvedValue({
    intervalos: [],
    feriados: [],
    atualizadoEm: null,
  });
});

describe('obterContextoDoNegocio', () => {
  it('instruções do dono vão ao contexto e mudar o texto muda a versão', async () => {
    const antes = await obterContextoDoNegocio(TENANT_A);

    vi.mocked(lerBaseDeConhecimento).mockResolvedValue({
      ...baseCom('Aceita pix?', '2026-12-03T10:00:00.000000'),
      instrucoes: 'Seja direto e não prometa prazo.',
    });

    await invalidarContextoDoNegocio(TENANT_A);

    const depois = await obterContextoDoNegocio(TENANT_A);

    expect(depois.instrucoes).toBe('Seja direto e não prometa prazo.');
    expect(depois.versao).not.toBe(antes.versao);
  });

  it('textos automáticos (S1-C09) entram em `mensagens` e mudam a versão', async () => {
    const antes = await obterContextoDoNegocio(TENANT_A);

    vi.mocked(lerTextosAutomaticos).mockResolvedValue({
      boasVindas: 'Olá!',
      foraDoHorario: '',
      inatividade: 'Até logo!',
      inatividadeHoras: 3,
      atualizadoEm: new Date('2026-12-08T10:00:00Z'),
    });

    await invalidarContextoDoNegocio(TENANT_A);

    const depois = await obterContextoDoNegocio(TENANT_A);

    expect(depois.mensagens).toEqual({
      boasVindas: 'Olá!',
      foraDoHorario: null,
      encerramento: 'Até logo!',
    });

    expect(depois.versao).not.toBe(antes.versao);
  });

  it('monta o contexto no formato do contrato, com padrões para o que outras tarefas guardam', async () => {
    const contexto = await obterContextoDoNegocio(TENANT_A);

    expect(contexto).toMatchObject({
      empresa: { nome: 'Loja', fuso: 'America/Manaus' },
      persona: PERSONA_PADRAO,
      instrucoes: '',
      promessasProibidas: [],
      horario: null,
      mensagens: { boasVindas: null, foraDoHorario: null, encerramento: null },
      faq: [{ id: 'f1', pergunta: 'Aceita pix?', resposta: 'Sim.' }],
      dadosFixos: [{ id: 'd1', rotulo: 'Endereço', valor: 'Rua A' }],
    });

    expect(contexto.versao).toMatch(/^[0-9a-f]{12}$/);
    expect(new Date(contexto.geradoEm).toISOString()).toBe(contexto.geradoEm);
  });

  it('promessas proibidas do dono (S1-C07) entram no contexto e trocar um termo muda a versão', async () => {
    vi.mocked(lerPromessasProibidas).mockResolvedValue(['frete grátis']);

    const antes = await obterContextoDoNegocio(TENANT_A);

    expect(antes.promessasProibidas).toEqual(['frete grátis']);

    vi.mocked(lerPromessasProibidas).mockResolvedValue(['brinde']);
    await invalidarContextoDoNegocio(TENANT_A);

    const depois = await obterContextoDoNegocio(TENANT_A);

    expect(depois.promessasProibidas).toEqual(['brinde']);
    expect(depois.versao).not.toBe(antes.versao);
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

  it('persona gravada (S1-G04): nome e tom do banco entram no contexto, o resto segue o padrão', async () => {
    vi.mocked(lerBaseDeConhecimento).mockResolvedValue({
      ...baseCom('Aceita pix?'),
      persona: { nomeAssistente: 'Luna', tom: 'descontraido' },
    });

    const contexto = await obterContextoDoNegocio(TENANT_A);

    expect(contexto.persona).toEqual({
      ...PERSONA_PADRAO,
      nomeAssistente: 'Luna',
      tom: 'descontraido',
    });
  });

  it('trocar o nome muda a versão, para a auditoria ver a edição', async () => {
    vi.mocked(lerBaseDeConhecimento).mockResolvedValueOnce({
      ...baseCom('Aceita pix?'),
      persona: { nomeAssistente: 'Luna', tom: 'neutro' },
    });

    vi.mocked(lerBaseDeConhecimento).mockResolvedValueOnce({
      ...baseCom('Aceita pix?'),
      atualizadoEm: '2026-12-02T10:00:00.000000',
      persona: { nomeAssistente: 'Sol', tom: 'neutro' },
    });

    const antes = await obterContextoDoNegocio(TENANT_A);

    await invalidarContextoDoNegocio(TENANT_A);

    const depois = await obterContextoDoNegocio(TENANT_A);

    expect(depois.persona.nomeAssistente).toBe('Sol');
    expect(depois.versao).not.toBe(antes.versao);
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

describe('horário no contexto (S1-G05)', () => {
  it('sem intervalo cadastrado: horario null', async () => {
    expect((await obterContextoDoNegocio(TENANT_A)).horario).toBeNull();
  });

  it('com intervalos: agrupa por dia, usa o fuso da empresa e expande o feriado anual', async () => {
    const ano = new Date().getUTCFullYear();

    vi.mocked(lerHorarioGravado).mockResolvedValue({
      intervalos: [
        { dia: 1, inicio: '08:00', fim: '12:00' },
        { dia: 1, inicio: '14:00', fim: '18:00' },
        { dia: 2, inicio: '08:00', fim: '12:00' },
      ],
      feriados: [{ id: 'x', data: `${ano - 3}-09-07`, nome: 'Independência', repetir: true }],
      atualizadoEm: '2026-12-01T10:00:00.000000',
    });

    const { horario } = await obterContextoDoNegocio(TENANT_A);

    expect(horario.fuso).toBe('America/Manaus');

    expect(horario.semana).toEqual([
      {
        dia: 1,
        intervalos: [
          { inicio: '08:00', fim: '12:00' },
          { inicio: '14:00', fim: '18:00' },
        ],
      },
      { dia: 2, intervalos: [{ inicio: '08:00', fim: '12:00' }] },
    ]);

    expect(horario.feriados.length).toBeGreaterThan(0);
    expect(horario.feriados.every(({ data }) => data.endsWith('-09-07'))).toBe(true);
  });

  it('gravar horário muda a versão', async () => {
    const antes = (await obterContextoDoNegocio(TENANT_A)).versao;

    await invalidarContextoDoNegocio(TENANT_A);

    vi.mocked(lerHorarioGravado).mockResolvedValue({
      intervalos: [{ dia: 1, inicio: '08:00', fim: '12:00' }],
      feriados: [],
      atualizadoEm: '2026-12-02T10:00:00.000000',
    });

    expect((await obterContextoDoNegocio(TENANT_A)).versao).not.toBe(antes);
  });
});

describe('campos a coletar no contexto (CFG-05)', () => {
  const marcados = [{ chave: 'empresa', obrigatorio: true }];
  const coletado = { chave: 'empresa', rotulo: 'Empresa', tipo: 'texto', obrigatorio: true };

  it('o recorte pelo CRM vale a cada leitura, mesmo com o resto em cache', async () => {
    vi.mocked(lerBaseDeConhecimento).mockResolvedValue({
      ...baseCom('Aceita pix?'),
      camposMarcados: marcados,
    });

    vi.mocked(camposQueOBotColeta).mockResolvedValueOnce([coletado]);

    const antes = await obterContextoDoNegocio(TENANT_A);
    const depois = await obterContextoDoNegocio(TENANT_A);

    expect(antes.campos).toEqual([coletado]);
    expect(depois.campos).toEqual([]);
    expect(antes).not.toHaveProperty('camposMarcados');
    expect(camposQueOBotColeta).toHaveBeenLastCalledWith(TENANT_A, marcados);
    expect(lerBaseDeConhecimento).toHaveBeenCalledTimes(1);
  });

  it('mudar a obrigatoriedade muda a versão', async () => {
    const antes = (await obterContextoDoNegocio(TENANT_A)).versao;

    await invalidarContextoDoNegocio(TENANT_A);

    vi.mocked(lerBaseDeConhecimento).mockResolvedValue({
      ...baseCom('Aceita pix?'),
      camposMarcados: marcados,
    });

    expect((await obterContextoDoNegocio(TENANT_A)).versao).not.toBe(antes);
  });
});
