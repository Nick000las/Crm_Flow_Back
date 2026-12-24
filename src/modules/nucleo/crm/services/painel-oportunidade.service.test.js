/**
 * @file Testes do painel do negócio (S2-013), com repositories e services vizinhos simulados:
 * 404 de funil oculto, próxima tarefa, histórico vinculado e a flag de atividades.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { featureAtiva } from '#core/tenant/feature-flags.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { listarAtividadesDoLead } from '../adapters/crm-activities.repository.js';
import { buscarOportunidadeDoPainel } from '../adapters/crm-oportunidades-lista.repository.js';
import { listarHistorico } from './historico.service.js';
import { buscarLeadFormatado } from './leads.service.js';
import { oportunidadeParaOPapel } from './oportunidades.service.js';
import { buscarPainelDaOportunidade } from './painel-oportunidade.service.js';
import { obterSchemaDoPapel } from './permissoes.service.js';
import { pipelinesOcultos } from './visibilidade-pipeline.service.js';

vi.mock('#core/tenant/feature-flags.js', () => ({ featureAtiva: vi.fn() }));
vi.mock('../adapters/crm-activities.repository.js', () => ({ listarAtividadesDoLead: vi.fn() }));

vi.mock('../adapters/crm-oportunidades-lista.repository.js', () => ({
  buscarOportunidadeDoPainel: vi.fn(),
}));

vi.mock('./historico.service.js', () => ({ listarHistorico: vi.fn() }));
vi.mock('./leads.service.js', () => ({ buscarLeadFormatado: vi.fn() }));
vi.mock('./oportunidades.service.js', () => ({ oportunidadeParaOPapel: vi.fn() }));
vi.mock('./permissoes.service.js', () => ({ obterSchemaDoPapel: vi.fn() }));
vi.mock('./visibilidade-pipeline.service.js', () => ({ pipelinesOcultos: vi.fn() }));

const LINHA = { pipeline_id: 'p', lead_id: 'l', pessoa_nome: 'N', etapa_nome: 'Nova' };

beforeEach(() => {
  vi.resetAllMocks();
  buscarOportunidadeDoPainel.mockResolvedValue(LINHA);
  pipelinesOcultos.mockResolvedValue([]);
  featureAtiva.mockResolvedValue(true);
  oportunidadeParaOPapel.mockReturnValue({ id: 'o', status: 'nova' });

  listarAtividadesDoLead.mockResolvedValue([
    { id: 'feita', concluida_em: new Date() },
    { id: 'aberta', concluida_em: null, autor_id: null },
  ]);

  listarHistorico.mockResolvedValue({ total: 1, itens: ['e'] });
});

describe('buscarPainelDaOportunidade', () => {
  it.each([
    ['inexistente', () => buscarOportunidadeDoPainel.mockResolvedValue(null)],
    ['em funil oculto', () => pipelinesOcultos.mockResolvedValue(['p'])],
  ])('%s: 404 sem ler a pessoa', async (_, preparar) => {
    preparar();

    await expect(buscarPainelDaOportunidade('t', 'o')).rejects.toMatchObject({
      code: ERROR_CODES.RESOURCE_NOT_FOUND,
    });

    expect(buscarLeadFormatado).not.toHaveBeenCalled();
    expect(obterSchemaDoPapel).not.toHaveBeenCalled();
  });

  it('traz a próxima tarefa aberta e o histórico da oportunidade', async () => {
    const painel = await buscarPainelDaOportunidade('t', 'o', { papel: 'DONO' });

    expect(painel.proximaTarefa).toMatchObject({ id: 'aberta', autor: null });
    expect(painel.historico).toEqual({ vinculado: true, itens: ['e'] });
    expect(painel.oportunidade).toMatchObject({ pessoaNome: 'N', etapaNome: 'Nova' });
  });

  it('sem evento da oportunidade, cai no histórico da pessoa', async () => {
    listarHistorico
      .mockResolvedValueOnce({ total: 0, itens: [] })
      .mockResolvedValueOnce({ total: 1, itens: ['da pessoa'] });

    const { historico } = await buscarPainelDaOportunidade('t', 'o');

    expect(historico).toEqual({ vinculado: false, itens: ['da pessoa'] });
  });

  it('sem crm.atividades: nada lido; status oculto também oculta o nome da etapa', async () => {
    featureAtiva.mockResolvedValue(false);
    oportunidadeParaOPapel.mockReturnValue({ id: 'o' });

    const painel = await buscarPainelDaOportunidade('t', 'o');

    expect(painel.proximaTarefa).toBeNull();
    expect(painel.oportunidade).not.toHaveProperty('etapaNome');
    expect(listarAtividadesDoLead).not.toHaveBeenCalled();
    expect(listarHistorico).not.toHaveBeenCalled();
  });
});
