/**
 * @file Lógica da situação da conversa (S2-G05, INB-15) com o repositório mockado: a ação certa é
 * gravada, a conversa resolvida recusa pendente e adiamento, a data é validada antes de gravar, e a
 * varredura avisa o responsável uma vez por devolução (resolvida só limpa a marca).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { criarNotificacoes, donosAtivosDoTenant } from '#core/notificacoes/notificacoes.js';
import { listarTenantsAtivosDoModulo } from '#core/tenant/module-access.js';
import { avisarSemFalhar } from '#modules/nucleo/atendimento/services/avisar-conversa.service.js';

import {
  buscarFusoDoTenant,
  devolverAdiadasVencidasDoTenant,
  gravarSituacao,
  resolverConversaManual,
} from '../adapters/situacao.repository.js';
import { buscarResponsavelDaConversa } from '../adapters/tempo-real.repository.js';
import { alterarSituacaoDaConversa, devolverAdiadasVencidas } from './situacao.service.js';

vi.mock('../adapters/situacao.repository.js', () => ({
  buscarFusoDoTenant: vi.fn(),
  devolverAdiadasVencidasDoTenant: vi.fn(),
  gravarSituacao: vi.fn(),
  resolverConversaManual: vi.fn(),
}));

vi.mock('../adapters/tempo-real.repository.js', () => ({
  buscarResponsavelDaConversa: vi.fn(),
}));

vi.mock('#core/notificacoes/notificacoes.js', () => ({
  criarNotificacoes: vi.fn(),
  donosAtivosDoTenant: vi.fn(),
}));

vi.mock('#core/tenant/module-access.js', () => ({
  listarTenantsAtivosDoModulo: vi.fn(),
}));

vi.mock('#modules/nucleo/atendimento/services/avisar-conversa.service.js', () => ({
  avisarSemFalhar: vi.fn(),
}));

const MS_POR_HORA = 3_600_000;
const MS_POR_DIA = 86_400_000;
const DOIS_DIAS_MS = 172_800_000;
const DIAS_ALEM_DO_LIMITE = 400;
const CONFLITO = 409;
const NAO_ENCONTRADO = 404;
const VALIDACAO = 400;

const TENANT = 'tenant-a';
const CONVERSA = 'conversa-1';
const DONO = { tenantId: TENANT, userId: 'dono-1', role: 'DONO' };

describe('alterarSituacaoDaConversa (S2-G05)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    buscarResponsavelDaConversa.mockResolvedValue({ responsavelId: 'dono-1' });
    buscarFusoDoTenant.mockResolvedValue('America/Sao_Paulo');
  });

  it('resolver grava pelo caminho manual e avisa a tela quando mudou', async () => {
    resolverConversaManual.mockResolvedValue({
      alterou: true,
      status: 'resolvida',
      situacao: 'nenhuma',
      adiadaAte: null,
    });

    const resultado = await alterarSituacaoDaConversa(DONO, CONVERSA, { acao: 'resolver' });

    expect(resolverConversaManual).toHaveBeenCalledWith(TENANT, CONVERSA);

    expect(resultado).toEqual({
      conversaId: CONVERSA,
      status: 'resolvida',
      situacao: 'nenhuma',
      adiadaAte: null,
      alterou: true,
    });

    expect(avisarSemFalhar).toHaveBeenCalledTimes(1);
  });

  it('resolver de novo não grava nem avisa outra vez', async () => {
    resolverConversaManual.mockResolvedValue({
      alterou: false,
      status: 'resolvida',
      situacao: 'nenhuma',
      adiadaAte: null,
    });

    const resultado = await alterarSituacaoDaConversa(DONO, CONVERSA, { acao: 'resolver' });

    expect(resultado.alterou).toBe(false);
    expect(avisarSemFalhar).not.toHaveBeenCalled();
  });

  it('pendente numa conversa resolvida recusa com 409, sem avisar', async () => {
    gravarSituacao.mockResolvedValue({
      alterou: false,
      status: 'resolvida',
      situacao: 'nenhuma',
      adiadaAte: null,
    });

    await expect(
      alterarSituacaoDaConversa(DONO, CONVERSA, { acao: 'pendente' }),
    ).rejects.toMatchObject({ statusCode: CONFLITO });

    expect(avisarSemFalhar).not.toHaveBeenCalled();
  });

  it('adiar sem atalho nem data é recusado antes de gravar', async () => {
    await expect(
      alterarSituacaoDaConversa(DONO, CONVERSA, { acao: 'adiar' }),
    ).rejects.toMatchObject({ statusCode: VALIDACAO });

    expect(gravarSituacao).not.toHaveBeenCalled();
  });

  it('adiar para uma data que já passou é recusado antes de gravar', async () => {
    const passado = new Date(Date.now() - MS_POR_HORA).toISOString();

    await expect(
      alterarSituacaoDaConversa(DONO, CONVERSA, { acao: 'adiar', ate: passado }),
    ).rejects.toMatchObject({ statusCode: VALIDACAO });

    expect(gravarSituacao).not.toHaveBeenCalled();
  });

  it('adiar para mais de um ano à frente é recusado', async () => {
    const longe = new Date(Date.now() + DIAS_ALEM_DO_LIMITE * MS_POR_DIA).toISOString();

    await expect(
      alterarSituacaoDaConversa(DONO, CONVERSA, { acao: 'adiar', ate: longe }),
    ).rejects.toMatchObject({ statusCode: VALIDACAO });

    expect(gravarSituacao).not.toHaveBeenCalled();
  });

  it('adiar com data válida grava "adiada" com essa data', async () => {
    const daqui2Dias = new Date(Date.now() + DOIS_DIAS_MS);

    gravarSituacao.mockImplementation(async (_t, _c, mudanca) => ({
      alterou: true,
      status: 'aberta',
      ...mudanca,
    }));

    const resultado = await alterarSituacaoDaConversa(DONO, CONVERSA, {
      acao: 'adiar',
      ate: daqui2Dias.toISOString(),
    });

    expect(gravarSituacao).toHaveBeenCalledWith(TENANT, CONVERSA, {
      situacao: 'adiada',
      adiadaAte: daqui2Dias,
    });

    expect(resultado.adiadaAte).toBe(daqui2Dias.toISOString());
  });

  it('conversa de outro responsável para quem é OPERADOR devolve 404, sem gravar', async () => {
    const operador = { tenantId: TENANT, userId: 'outro', role: 'OPERADOR' };

    await expect(
      alterarSituacaoDaConversa(operador, CONVERSA, { acao: 'pendente' }),
    ).rejects.toMatchObject({ statusCode: NAO_ENCONTRADO });

    expect(gravarSituacao).not.toHaveBeenCalled();
  });
});

describe('devolverAdiadasVencidas (S2-G05)', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    listarTenantsAtivosDoModulo.mockResolvedValue([
      { tenantId: TENANT, fusoHorario: 'America/Sao_Paulo' },
    ]);
  });

  it('avisa o responsável e a tela de cada devolução, e ignora a resolvida', async () => {
    const adiadaAte = new Date('2026-12-16T12:00:00Z');

    devolverAdiadasVencidasDoTenant.mockResolvedValue([
      { conversaId: 'c1', status: 'aberta', responsavelId: 'ana', adiadaAte },
      { conversaId: 'c2', status: 'resolvida', responsavelId: 'ana', adiadaAte },
    ]);

    const total = await devolverAdiadasVencidas();

    expect(total).toEqual({ devolvidas: 1, falhas: 0 });
    expect(criarNotificacoes).toHaveBeenCalledTimes(1);

    const [tenantEnviado, itens] = criarNotificacoes.mock.calls[0];

    expect(tenantEnviado).toBe(TENANT);

    expect(itens).toEqual([
      expect.objectContaining({
        usuarioId: 'ana',
        tipo: 'conversa_adiada_voltou',
        dados: { conversaId: 'c1' },
        chaveDedup: `conversa_adiada_voltou:c1:${adiadaAte.toISOString()}`,
      }),
    ]);

    expect(avisarSemFalhar).toHaveBeenCalledTimes(1);
  });

  it('sem responsável, avisa os donos ativos', async () => {
    donosAtivosDoTenant.mockResolvedValue(['dono-1', 'dono-2']);

    devolverAdiadasVencidasDoTenant.mockResolvedValue([
      { conversaId: 'c1', status: 'aberta', responsavelId: null, adiadaAte: new Date() },
    ]);

    await devolverAdiadasVencidas();

    expect(criarNotificacoes.mock.calls[0][1].map((item) => item.usuarioId)).toEqual([
      'dono-1',
      'dono-2',
    ]);
  });

  it('uma falha num tenant não para a varredura dos outros', async () => {
    listarTenantsAtivosDoModulo.mockResolvedValue([
      { tenantId: 'ruim', fusoHorario: 'America/Sao_Paulo' },
      { tenantId: TENANT, fusoHorario: 'America/Sao_Paulo' },
    ]);

    devolverAdiadasVencidasDoTenant
      .mockRejectedValueOnce(new Error('falhou'))
      .mockResolvedValueOnce([
        { conversaId: 'c1', status: 'aberta', responsavelId: 'ana', adiadaAte: new Date() },
      ]);

    const total = await devolverAdiadasVencidas();

    expect(total).toEqual({ devolvidas: 1, falhas: 1 });
  });
});
