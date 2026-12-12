/* eslint-disable no-magic-numbers -- fixture: centavos e códigos HTTP literais */
import { Buffer } from 'node:buffer';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { baixarPdfDoOrcamento } from './orcamento-pdf-download.service.js';

const orcamentoSalvo = vi.fn();
const registrar = vi.fn();
const gerar = vi.fn();
const limite = vi.fn();

vi.mock('./orcamentos.service.js', () => ({
  obterOrcamento: (...args) => orcamentoSalvo(...args),
}));

vi.mock('./forecast.service.js', () => ({
  fusoDoTenant: vi.fn().mockResolvedValue('America/Sao_Paulo'),
}));

vi.mock('../adapters/crm-orcamento-pdf.repository.js', () => ({
  buscarMarcaDoTenant: vi.fn().mockResolvedValue({ nome: 'Loja', temaJson: {} }),
  buscarPessoaDoNegocio: vi.fn().mockResolvedValue({ nome: 'Ana', empresa: null }),
  registrarDownloadDoPdf: (...args) => registrar(...args),
}));

vi.mock('./orcamento-pdf.service.js', () => ({
  gerarPdfDoOrcamento: (...args) => gerar(...args),
  gerarPdfComLimite: (tarefa) => limite(tarefa),
}));

const ALVO = { dealId: 'd1', orcamentoId: 'o1' };
const AUTOR = { usuarioId: 'u1', papel: 'OPERADOR' };

beforeEach(() => {
  vi.clearAllMocks();
  orcamentoSalvo.mockResolvedValue({ id: 'o1', numero: 4, itens: [{}, {}] });
  gerar.mockResolvedValue(Buffer.from('%PDF-x'));
  limite.mockImplementation((tarefa) => tarefa());
});

describe('baixarPdfDoOrcamento', () => {
  it('devolve o PDF, o nome seguro e audita sem o conteúdo', async () => {
    const { buffer, nomeDoArquivo } = await baixarPdfDoOrcamento('t1', ALVO, AUTOR);

    expect(buffer.toString()).toBe('%PDF-x');
    expect(nomeDoArquivo).toBe('orcamento-4.pdf');

    expect(registrar).toHaveBeenCalledWith('t1', {
      usuarioId: 'u1',
      acao: 'crm.orcamento.pdf_baixado',
      entidade: 'crm_orcamento',
      entidadeId: 'o1',
      detalhes: { numero: 4, itens: 2, bytes: 6, duracaoMs: expect.any(Number) },
    });
  });

  it('orçamento inexistente propaga o 404 e não gera nem audita', async () => {
    orcamentoSalvo.mockRejectedValue(Object.assign(new Error('x'), { statusCode: 404 }));

    await expect(baixarPdfDoOrcamento('t1', ALVO, AUTOR)).rejects.toMatchObject({
      statusCode: 404,
    });

    expect(gerar).not.toHaveBeenCalled();
    expect(registrar).not.toHaveBeenCalled();
  });

  it('fila cheia vira 503 com Retry-After, sem auditar', async () => {
    limite.mockRejectedValue(Object.assign(new Error('cheia'), { codigo: 'OCUPADO' }));

    await expect(baixarPdfDoOrcamento('t1', ALVO, AUTOR)).rejects.toMatchObject({
      statusCode: 503,
      headers: { 'Retry-After': '5' },
    });

    expect(registrar).not.toHaveBeenCalled();
  });

  it('valores que não conferem viram 409 e PDF grande demais vira 409', async () => {
    limite.mockRejectedValue(Object.assign(new Error('x'), { divergencias: ['totalCentavos'] }));

    await expect(baixarPdfDoOrcamento('t1', ALVO, AUTOR)).rejects.toMatchObject({
      statusCode: 409,
      details: { motivo: 'valores_divergentes' },
    });

    limite.mockRejectedValue(Object.assign(new Error('x'), { codigo: 'MUITO_GRANDE' }));

    await expect(baixarPdfDoOrcamento('t1', ALVO, AUTOR)).rejects.toMatchObject({
      statusCode: 409,
      details: { motivo: 'pdf_muito_grande' },
    });
  });
});
