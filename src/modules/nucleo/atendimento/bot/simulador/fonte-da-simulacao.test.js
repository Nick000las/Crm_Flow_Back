/**
 * @file Testes do resumo "por que o bot respondeu isso" do simulador (S2-AJ06): função pura, sem
 * banco. Documentos com título e página, rotina, regras, precedência e trava; trecho curto e
 * mascarado.
 */
import { describe, expect, it } from 'vitest';

import { montarFonteDaSimulacao } from './fonte-da-simulacao.js';

const TRECHO_ID = '11111111-1111-4111-8111-111111111111';
const DOC_ID = '22222222-2222-4222-8222-222222222222';
const LIMITE_DO_TRECHO = 200;
const TAMANHO_DO_TEXTO = 500;
const PAGINA = 3;
const PONTUACAO = 0.9;
const VERSAO = 2;

describe('montarFonteDaSimulacao', () => {
  it('sem fontes: tudo vazio e nulo, sem quebrar', () => {
    expect(montarFonteDaSimulacao(null)).toEqual({
      documentos: [],
      rotina: null,
      selecaoDeRotina: null,
      regrasDoDono: { instrucoes: false },
      faq: [],
      dadosFixos: [],
      catalogo: [],
      precedencia: null,
      travaComercial: null,
      acaoBloqueada: null,
    });
  });

  it('S3-A07: a ação em "Bloqueado" que passou para a equipe, só nomes e a origem', () => {
    const fonte = montarFonteDaSimulacao({
      acaoBloqueada: { acoes: ['aplicar_desconto'], origem: 'pedido_do_cliente', extra: 'x' },
    });

    expect(fonte.acaoBloqueada).toEqual({
      acoes: ['aplicar_desconto'],
      origem: 'pedido_do_cliente',
    });
  });

  it('documento com título e página; trecho de 200 caracteres e CPF mascarado', () => {
    const fonte = montarFonteDaSimulacao(
      {
        conhecimento: {
          trechos: [{ trechoId: TRECHO_ID, documentoId: DOC_ID, pontuacao: PONTUACAO }],
        },
        rotina: { id: 'r1', titulo: 'Orçamento', versao: VERSAO, situacao: 'ativa' },
        selecaoDeRotina: { motivo: 'escolhida' },
        instrucoes: true,
      },
      [
        {
          trechoId: TRECHO_ID,
          documentoId: DOC_ID,
          documento: 'Tabela de preços',
          pagina: PAGINA,
          texto: `CPF 123.456.789-09 ${'a'.repeat(TAMANHO_DO_TEXTO)}`,
        },
      ],
    );

    expect(fonte.documentos[0]).toMatchObject({ titulo: 'Tabela de preços', paginas: [PAGINA] });
    expect(fonte.documentos[0].trecho.texto).not.toContain('123.456.789-09');
    expect(fonte.documentos[0].trecho.texto.length).toBeLessThanOrEqual(LIMITE_DO_TRECHO);
    expect(fonte.rotina.titulo).toBe('Orçamento');
    expect(fonte.selecaoDeRotina).toEqual({ motivo: 'escolhida' });
    expect(fonte.regrasDoDono.instrucoes).toBe(true);
  });

  it('precedência e trava: só códigos e um trecho curto da resposta', () => {
    const fonte = montarFonteDaSimulacao({
      precedencia: {
        resultado: 'transbordar',
        divergencias: [
          {
            tipo: 'preco',
            superior: { fonte: 'catalogo', ref: 'Corte' },
            inferior: { fonte: 'documento', ref: 'Tabela' },
            vencedora: null,
            acao: 'transbordar',
            motivo: 'autoridades_divergem',
            relevante: true,
            valores: { superior: ['R$ 50,00'], inferior: 'R$ 60,00' },
          },
        ],
        trechosRetirados: [TRECHO_ID],
      },
      travaComercial: {
        resultado: 'transbordo',
        regeneracoes: 1,
        chamadasExtras: 1,
        violacoes: [{ tipo: 'preco', trecho: 'x'.repeat(TAMANHO_DO_TEXTO), regra: 'sem_fonte' }],
      },
    });

    expect(fonte.precedencia.divergencias[0]).toMatchObject({
      tipo: 'preco',
      superior: { fonte: 'catalogo', ref: 'Corte' },
      motivo: 'autoridades_divergem',
    });

    expect(fonte.precedencia).not.toHaveProperty('trechosRetirados');
    expect(fonte.travaComercial.resultado).toBe('transbordo');
    expect(fonte.travaComercial.violacoes[0].trecho.length).toBeLessThanOrEqual(LIMITE_DO_TRECHO);
  });
});
