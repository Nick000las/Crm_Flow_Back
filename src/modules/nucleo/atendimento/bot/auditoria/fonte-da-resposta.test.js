import { describe, expect, it } from 'vitest';

import { montarFonteDaResposta, trechoIdsDaFonte, trechoParaExibir } from './fonte-da-resposta.js';

const LIMITE_DO_TRECHO = 200;
const CAUDA_LONGA = 400;
const TAMANHO_DO_TEXTO_CPF = 300;
const PONTUACAO_ALTA = 0.9;
const PONTUACAO_MEDIA = 0.8;
const PONTUACAO_BAIXA = 0.5;
const PONTUACAO_RUIM = 0.4;
const PONTUACAO_BOA = 0.6;
const PONTUACAO_DO_APAGADO = 0.7;
const PAGINA_TRES = 3;
const PAGINA_DOIS = 2;
const PAGINA_UM = 1;

const RODADA = {
  rodadaId: '00000000-0000-4000-8000-0000000000a1',
  mensagemId: '00000000-0000-4000-8000-0000000000b1',
  criadaEm: new Date('2026-06-01T12:00:00.000Z'),
};

const TEXTO_LONGO = `Prazo de entrega: 5 dias úteis. ${'x'.repeat(CAUDA_LONGA)}`;

describe('fonte da resposta do bot (S2-C04)', () => {
  it('trecho para exibir: no máximo 200 caracteres e dados sensíveis mascarados', () => {
    const trecho = trechoParaExibir(`CPF 123.456.789-09 ${'a'.repeat(TAMANHO_DO_TEXTO_CPF)}`);

    expect(trecho.length).toBeLessThanOrEqual(LIMITE_DO_TRECHO);
    expect(trecho).not.toContain('123.456.789-09');
    expect(trechoParaExibir('')).toBeNull();
    expect(trechoParaExibir(null)).toBeNull();
  });

  it('extrai os ids dos trechos usados, sem repetir', () => {
    const ids = trechoIdsDaFonte({
      conhecimento: {
        trechos: [
          { trechoId: 't1', documentoId: 'd1', pontuacao: PONTUACAO_ALTA },
          { trechoId: 't1', documentoId: 'd1', pontuacao: PONTUACAO_MEDIA },
          { trechoId: 't2', documentoId: 'd2', pontuacao: PONTUACAO_BAIXA },
        ],
      },
    });

    expect(ids).toEqual(['t1', 't2']);
    expect(trechoIdsDaFonte({})).toEqual([]);
    expect(trechoIdsDaFonte(null)).toEqual([]);
  });

  it('agrupa por documento: título, páginas em ordem, melhor pontuação e trecho curto', () => {
    const fonte = montarFonteDaResposta(
      {
        ...RODADA,
        fontes: {
          conhecimento: {
            trechos: [
              { trechoId: 't1', documentoId: 'd1', pontuacao: PONTUACAO_RUIM },
              { trechoId: 't2', documentoId: 'd1', pontuacao: PONTUACAO_ALTA },
              { trechoId: 't3', documentoId: 'd2', pontuacao: PONTUACAO_BOA },
            ],
          },
        },
      },
      [
        { trechoId: 't1', documentoId: 'd1', documento: 'Tabela', pagina: PAGINA_TRES, texto: 'a' },
        {
          trechoId: 't2',
          documentoId: 'd1',
          documento: 'Tabela',
          pagina: PAGINA_UM,
          texto: TEXTO_LONGO,
        },
        { trechoId: 't3', documentoId: 'd2', documento: 'FAQ de prazos', pagina: null, texto: 'b' },
      ],
    );

    expect(fonte.documentos).toHaveLength(PAGINA_DOIS);

    expect(fonte.documentos[0]).toMatchObject({
      documentoId: 'd1',
      titulo: 'Tabela',
      disponivel: true,
      paginas: [PAGINA_UM, PAGINA_TRES],
      pontuacao: PONTUACAO_ALTA,
      trecho: { trechoId: 't2', pagina: PAGINA_UM },
    });

    expect(fonte.documentos[0].trecho.texto.length).toBeLessThanOrEqual(LIMITE_DO_TRECHO);
    expect(fonte.documentos[1].paginas).toEqual([]);
  });

  it('trecho apagado da base sai como indisponível, sem título', () => {
    const fonte = montarFonteDaResposta(
      {
        ...RODADA,
        fontes: {
          conhecimento: {
            trechos: [{ trechoId: 'sumiu', documentoId: 'd9', pontuacao: PONTUACAO_DO_APAGADO }],
          },
        },
      },
      [],
    );

    expect(fonte.documentos).toEqual([
      {
        documentoId: 'd9',
        titulo: null,
        disponivel: false,
        paginas: [],
        pontuacao: PONTUACAO_DO_APAGADO,
        trecho: null,
      },
    ]);
  });

  it('rotina, seleção, regras do dono, FAQ, dados fixos e catálogo só com títulos e códigos', () => {
    const fonte = montarFonteDaResposta(
      {
        ...RODADA,
        fontes: {
          rotina: {
            id: 'r1',
            titulo: 'Qualificação',
            versao: PAGINA_DOIS,
            situacao: 'ativa',
            progresso: true,
            motivoDaSaida: null,
          },
          selecaoDeRotina: { motivo: 'indicada', escolhida: {}, indicadas: [] },
          instrucoes: true,
          faq: [{ id: 'f1', titulo: 'Atendem aos sábados?' }],
          dadosFixos: [{ id: 'g1', titulo: 'Endereço' }],
          catalogo: [{ id: 'c1', titulo: 'Plano Básico' }],
          mensagens: ['m1'],
        },
      },
      [],
    );

    expect(fonte.rotina).toEqual({
      id: 'r1',
      titulo: 'Qualificação',
      versao: PAGINA_DOIS,
      situacao: 'ativa',
      motivoDaSaida: null,
    });

    expect(fonte.selecaoDeRotina).toEqual({ motivo: 'indicada' });
    expect(fonte.regrasDoDono).toEqual({ instrucoes: true });
    expect(fonte.faq).toEqual([{ id: 'f1', titulo: 'Atendem aos sábados?' }]);
    expect(fonte.dadosFixos).toEqual([{ id: 'g1', titulo: 'Endereço' }]);
    expect(fonte.catalogo).toEqual([{ id: 'c1', titulo: 'Plano Básico' }]);
    expect(JSON.stringify(fonte)).not.toContain('"mensagens"');
  });

  it('sem fontes registradas: tudo vazio, sem erro', () => {
    const fonte = montarFonteDaResposta({ ...RODADA, fontes: null }, []);

    expect(fonte).toMatchObject({
      documentos: [],
      rotina: null,
      selecaoDeRotina: null,
      regrasDoDono: { instrucoes: false },
      faq: [],
      catalogo: [],
      travaComercial: null,
    });
  });

  it('trava comercial (S2-AJ09): o que a primeira versão citava sem fonte, só em forma canônica', () => {
    const fonte = montarFonteDaResposta(
      {
        ...RODADA,
        fontes: {
          travaComercial: {
            resultado: 'regenerada',
            regeneracoes: 1,
            chamadasExtras: 1,
            violacoes: [
              { tipo: 'valor', trecho: 'R$ 999,00', regra: 'sem_fonte' },
              { tipo: 'conta', trecho: 'total R$ 1.300,00', regra: 'total_nao_bate' },
            ],
          },
        },
      },
      [],
    );

    expect(fonte.travaComercial).toEqual({
      resultado: 'regenerada',
      regeneracoes: 1,
      violacoes: [
        { tipo: 'valor', regra: 'sem_fonte', trecho: 'R$ 999,00' },
        { tipo: 'conta', regra: 'total_nao_bate', trecho: 'total R$ 1.300,00' },
      ],
    });
  });
});
