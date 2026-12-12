/* eslint-disable no-magic-numbers -- fixture: centavos, percentuais e contagens literais */
import { Buffer } from 'node:buffer';
import { performance } from 'node:perf_hooks';
import { setImmediate } from 'node:timers';

import { getDocumentProxy } from 'unpdf';
import { describe, expect, it } from 'vitest';

import { calcularTotais } from './orcamento-calculo.service.js';
import { estadoDoLimite, gerarPdfComLimite, gerarPdfDoOrcamento } from './orcamento-pdf.service.js';
import {
  divergenciasDoOrcamento,
  formatarDataNoFuso,
  formatarDataSimples,
  formatarPercentual,
  formatarReais,
  logoDoTema,
  marcaDoTenant,
  montarDadosDoOrcamentoParaPdf,
  nomeDoArquivoDoOrcamento,
  textoSeguroParaPdf,
} from './orcamento-pdf-dados.service.js';

const AGORA = new Date('2026-12-12T15:00:00Z');
const MARCA = { nome: 'Clínica Ágape', corPrimaria: '#0f766e', logo: null };

/** Orçamento no formato de `formatarOrcamento`, com os totais da conta do serviço. */
function orcamentoDe(
  itensEntrada,
  { descontoGeralPercentual = 0, observacoes = null, ...resto } = {},
) {
  const conta = calcularTotais({
    itens: itensEntrada.map((item) => ({
      quantidade: item.quantidade,
      precoUnitarioCentavos: item.precoUnitarioCentavos,
      descontoCentesimos: Math.round((item.descontoPercentual ?? 0) * 100),
    })),
    descontoGeralCentesimos: Math.round(descontoGeralPercentual * 100),
  });

  return {
    id: '00000000-0000-0000-0000-0000000000e1',
    numero: 7,
    situacao: 'enviado',
    expirado: false,
    validade: '2026-12-31',
    observacoes,
    moeda: 'BRL',
    descontoGeralPercentual,
    itens: itensEntrada.map((item, indice) => ({
      posicao: indice,
      descontoPercentual: 0,
      ...item,
      brutoCentavos: conta.itens[indice].brutoCentavos,
      descontoCentavos: conta.itens[indice].descontoCentavos,
      totalCentavos: conta.itens[indice].totalCentavos,
    })),
    subtotalCentavos: conta.subtotalCentavos,
    descontoItensCentavos: conta.descontoItensCentavos,
    descontoGeralCentavos: conta.descontoGeralCentavos,
    descontoCentavos: conta.descontoCentavos,
    totalCentavos: conta.totalCentavos,
    ...resto,
  };
}

async function lerPdf(buffer) {
  const documento = await getDocumentProxy(new Uint8Array(buffer), { verbosity: 0 });
  const paginas = [];

  for (let numero = 1; numero <= documento.numPages; numero += 1) {
    const { items } = await (await documento.getPage(numero)).getTextContent();

    paginas.push(items.map((item) => ('str' in item ? item.str : '')).join(' '));
  }

  return { paginas, texto: paginas.join('\n'), total: documento.numPages, documento };
}

describe('formatação do PDF do orçamento', () => {
  it('formata centavos em reais no padrão brasileiro, sem ponto flutuante', () => {
    expect(formatarReais(0)).toBe('R$ 0,00');
    expect(formatarReais(5)).toBe('R$ 0,05');
    expect(formatarReais(123_456)).toBe('R$ 1.234,56');
    expect(formatarReais(100_000_000_000)).toBe('R$ 1.000.000.000,00');
    expect(formatarReais(-250)).toBe('-R$ 2,50');
    expect(() => formatarReais(1.5)).toThrow();
  });

  it('formata percentuais com até duas casas e vírgula', () => {
    expect(formatarPercentual(10)).toBe('10%');
    expect(formatarPercentual(12.5)).toBe('12,5%');
    expect(formatarPercentual(0.05)).toBe('0,05%');
    expect(formatarPercentual(100)).toBe('100%');
  });

  it('formata datas de calendário sem deslocar por fuso e instantes no fuso do tenant', () => {
    expect(formatarDataSimples('2026-12-31')).toBe('31/12/2026');
    expect(() => formatarDataSimples('lixo')).toThrow();
    // 01:30 UTC de 1/1 ainda é 31/12 em São Paulo (UTC-3), mas já é 1/1 em Lisboa.
    expect(formatarDataNoFuso('2026-01-01T01:30:00Z', 'America/Sao_Paulo')).toBe('31/12/2025');
    expect(formatarDataNoFuso('2026-01-01T01:30:00Z', 'Europe/Lisbon')).toBe('01/01/2026');
  });

  it('sanea o nome do arquivo', () => {
    expect(nomeDoArquivoDoOrcamento(12)).toBe('orcamento-12.pdf');
    expect(nomeDoArquivoDoOrcamento('3"; x=../')).toBe('orcamento-3.pdf');
  });

  it('mantém acentos e símbolos do Windows-1252 e remove emojis e marcas invisíveis', () => {
    expect(textoSeguroParaPdf('Ação, coração: Pão de açúcar — “top” R$ 5 €')).toBe(
      'Ação, coração: Pão de açúcar — “top” R$ 5 €',
    );

    expect(textoSeguroParaPdf('Olá 😀 mundo 👨‍👩‍👧 ❤️')).toBe('Olá mundo');
    expect(textoSeguroParaPdf('ā ł 中')).toBe('a ? ?');
    expect(textoSeguroParaPdf('a\u0000b\tc\r\nd')).toBe('ab c\nd');
    expect(textoSeguroParaPdf(null)).toBe('');
  });

  it('lê a marca do tema do tenant e cai no padrão sem tema', () => {
    expect(marcaDoTenant({ nome: 'Loja', temaJson: {} })).toEqual({
      nome: 'Loja',
      corPrimaria: '#1e3a5f',
      logo: null,
    });

    expect(
      marcaDoTenant({ nome: 'Loja', temaJson: { cores: { primaria: '#AA0000' } } }).corPrimaria,
    ).toBe('#AA0000');

    expect(marcaDoTenant({ nome: 'Loja', temaJson: { corPrimaria: 'vermelho' } }).corPrimaria).toBe(
      '#1e3a5f',
    );

    expect(marcaDoTenant({ nome: null, temaJson: null }).nome).toBe('Orçamento');
  });

  it('aceita só logo PNG ou JPEG embutida, pequena; nunca busca URL', () => {
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.from('xx'),
    ]);

    expect(logoDoTema(`data:image/png;base64,${png.toString('base64')}`)).toBeInstanceOf(Buffer);
    expect(logoDoTema('https://exemplo.com/logo.png')).toBeNull();

    expect(
      logoDoTema(`data:image/png;base64,${Buffer.from('nao e png').toString('base64')}`),
    ).toBeNull();

    expect(logoDoTema('data:image/svg+xml;base64,PHN2Zz4=')).toBeNull();
  });
});

describe('conferência dos valores', () => {
  const itens = [
    { nome: 'Corte', quantidade: 2, precoUnitarioCentavos: 5_000, descontoPercentual: 10 },
  ];

  it('confere quando o salvo bate com a conta do serviço', () => {
    expect(divergenciasDoOrcamento(orcamentoDe(itens, { descontoGeralPercentual: 5 }))).toEqual([]);
  });

  it('aponta divergência no total e no item, e a montagem falha', () => {
    const adulterado = { ...orcamentoDe(itens), totalCentavos: 1 };

    expect(divergenciasDoOrcamento(adulterado)).toContain('totalCentavos');

    expect(() =>
      montarDadosDoOrcamentoParaPdf(adulterado, MARCA, { fuso: 'America/Sao_Paulo' }),
    ).toThrow(/não conferem/);

    const itemErrado = orcamentoDe(itens);

    itemErrado.itens[0].totalCentavos += 1;
    expect(divergenciasDoOrcamento(itemErrado)).toContain('item 1');
  });

  it('recusa moeda sem suporte', () => {
    expect(() =>
      montarDadosDoOrcamentoParaPdf({ ...orcamentoDe(itens), moeda: 'USD' }, MARCA, {
        fuso: 'UTC',
      }),
    ).toThrow(/Moeda/);
  });
});

describe('PDF do orçamento', () => {
  it('gera um PDF legível com marca, dados, itens, desconto, total e rodapé', async () => {
    const orcamento = orcamentoDe(
      [
        {
          nome: 'Corte de cabelo',
          quantidade: 2,
          precoUnitarioCentavos: 5_000,
          descontoPercentual: 10,
        },
        { nome: 'Hidratação profunda', quantidade: 1, precoUnitarioCentavos: 12_345 },
      ],
      {
        descontoGeralPercentual: 5,
        observacoes: 'Pagamento em até 3x. Atenção: açaí é cortesia 🎉',
      },
    );
    const buffer = await gerarPdfDoOrcamento(orcamento, MARCA, {
      pessoa: { nome: 'João da Conceição', empresa: 'Padaria São José' },
      fuso: 'America/Sao_Paulo',
      agora: AGORA,
    });
    const { texto, total, documento } = await lerPdf(buffer);

    expect(buffer.subarray(0, 5).toString()).toBe('%PDF-');
    expect(buffer.subarray(-6).toString()).toContain('%%EOF');
    expect(total).toBe(1);

    for (const esperado of [
      'Clínica Ágape',
      'Orçamento nº 7',
      '12/12/2026',
      '31/12/2026',
      'Enviado',
      'João da Conceição',
      'Padaria São José',
      'Corte de cabelo',
      'Hidratação profunda',
      'R$ 50,00',
      'R$ 123,45',
      'Desconto geral (5%)',
      'TOTAL',
      formatarReais(orcamento.totalCentavos),
      'Pagamento em até 3x',
      'açaí é cortesia',
      'Proposta válida até 31/12/2026',
      'Página 1 de 1',
    ]) {
      expect(texto).toContain(esperado);
    }

    expect(texto).not.toContain('🎉');

    // Sem script, sem ação, sem anexo, sem metadado que vaze autor ou caminho.
    const cru = buffer.toString('latin1');

    expect(cru).not.toMatch(
      /\/JavaScript|\/JS\b|\/OpenAction|\/Launch|\/URI|\/EmbeddedFile|\/Annots/,
    );

    expect(cru).not.toContain('http');

    const { info } = await documento.getMetadata();

    expect(info.Author).toBeUndefined();
    expect(info.Producer).toBe('Flow CRM');
    expect(info.Title).toBe('Orçamento nº 7');
  });

  it('mostra o orçamento vencido e a pessoa padrão sem dados', async () => {
    const buffer = await gerarPdfDoOrcamento(
      orcamentoDe([{ nome: 'Item', quantidade: 1, precoUnitarioCentavos: 100 }], {
        situacao: 'expirado',
        expirado: true,
      }),
      MARCA,
      { agora: AGORA },
    );
    const { texto } = await lerPdf(buffer);

    expect(texto).toContain('Vencido');
    expect(texto).toContain('vencido desde 31/12/2026');
    expect(texto).toContain('Cliente');
  });

  it('quebra texto longo e usa várias páginas, repetindo os títulos da tabela', async () => {
    const longo = 'Descrição muito comprida sem fim '.repeat(3).trim();
    const itens = Array.from({ length: 50 }, (_, indice) => ({
      nome: `${longo} #${indice + 1}`.slice(0, 120),
      quantidade: indice + 1,
      precoUnitarioCentavos: 1_000 + indice,
      descontoPercentual: indice % 3 === 0 ? 7.5 : 0,
    }));
    const orcamento = orcamentoDe(itens, {
      descontoGeralPercentual: 2,
      observacoes:
        'Observação enorme sem espaços: ' +
        'x'.repeat(200) +
        '\n'.repeat(3) +
        'fim das observações.',
    });
    const inicio = performance.now();
    const buffer = await gerarPdfDoOrcamento(orcamento, MARCA, {
      pessoa: { nome: 'Cliente Teste' },
      agora: AGORA,
    });
    const duracao = performance.now() - inicio;
    const { paginas, texto, total } = await lerPdf(buffer);

    expect(duracao).toBeLessThan(10_000);
    expect(total).toBeGreaterThan(1);
    expect(paginas.filter((pagina) => pagina.includes('Descrição')).length).toBe(total);
    expect(texto).toContain('#1');
    expect(texto).toContain('#50');
    expect(texto).toContain(`Página ${total} de ${total}`);
    expect(texto).toContain(formatarReais(orcamento.totalCentavos));
    expect(texto).toContain('fim das observações.');
    expect(buffer.length).toBeLessThan(2 * 1024 * 1024);

    // Cada total de item aparece no PDF.
    for (const item of orcamento.itens) {
      expect(texto).toContain(formatarReais(item.totalCentavos));
    }
  });

  it('é determinístico para a mesma entrada e data', async () => {
    const orcamento = orcamentoDe([{ nome: 'Item', quantidade: 1, precoUnitarioCentavos: 100 }]);
    const [a, b] = await Promise.all([
      gerarPdfDoOrcamento(orcamento, MARCA, { agora: AGORA }),
      gerarPdfDoOrcamento(orcamento, MARCA, { agora: AGORA }),
    ]);

    expect(a.length).toBeGreaterThan(1000);
    expect(a.length).toBe(b.length);
  });

  it('desenha uma logo PNG válida e ignora uma corrompida sem falhar', async () => {
    // PNG 1x1 vermelho válido.
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==',
      'base64',
    );
    const orcamento = orcamentoDe([{ nome: 'Item', quantidade: 1, precoUnitarioCentavos: 100 }]);
    const com = await gerarPdfDoOrcamento(orcamento, { ...MARCA, logo: png }, { agora: AGORA });
    const sem = await gerarPdfDoOrcamento(orcamento, MARCA, { agora: AGORA });
    const corrompida = await gerarPdfDoOrcamento(
      orcamento,
      { ...MARCA, logo: Buffer.concat([png.subarray(0, 8), Buffer.from('lixo')]) },
      { agora: AGORA },
    );

    expect(com.toString('latin1')).toContain('/Subtype /Image');
    expect(sem.toString('latin1')).not.toContain('/Subtype /Image');
    expect((await lerPdf(corrompida)).texto).toContain('Clínica Ágape');
  });
});

describe('limite de concorrência', () => {
  it('roda no máximo N ao mesmo tempo, enfileira o resto e recusa com a fila cheia', async () => {
    let simultaneas = 0;
    let pico = 0;
    const liberar = [];
    const tarefa = () =>
      new Promise((resolver) => {
        simultaneas += 1;
        pico = Math.max(pico, simultaneas);

        liberar.push(() => {
          simultaneas -= 1;
          resolver('ok');
        });
      });
    const limites = { concorrencia: 2, filaMaxima: 1 };
    const a = gerarPdfComLimite(tarefa, limites);
    const b = gerarPdfComLimite(tarefa, limites);
    const c = gerarPdfComLimite(tarefa, limites);

    await new Promise((resolver) => setImmediate(resolver));
    expect(estadoDoLimite()).toEqual({ emAndamento: 2, naFila: 1 });
    await expect(gerarPdfComLimite(tarefa, limites)).rejects.toMatchObject({ codigo: 'OCUPADO' });

    liberar.shift()();
    await a;
    await new Promise((resolver) => setImmediate(resolver));
    expect(estadoDoLimite()).toEqual({ emAndamento: 2, naFila: 0 });

    while (liberar.length > 0) {
      liberar.shift()();
      await new Promise((resolver) => setImmediate(resolver));
    }

    await Promise.all([b, c]);
    expect(pico).toBe(2);
    expect(estadoDoLimite()).toEqual({ emAndamento: 0, naFila: 0 });
  });

  it('libera a vaga quando a tarefa falha', async () => {
    await expect(
      gerarPdfComLimite(() => Promise.reject(new Error('falhou')), { concorrencia: 1 }),
    ).rejects.toThrow('falhou');

    expect(estadoDoLimite()).toEqual({ emAndamento: 0, naFila: 0 });
  });
});
