import { describe, expect, it } from 'vitest';

import { LIMITES_DA_RODADA } from './constants.js';
import { interpretarDecisao, montarMensagensParaIA, textoDoHistorico } from './decisao.js';

const CONTEXTO = {
  versao: 'v1',
  geradoEm: '2026-12-06T12:00:00.000Z',
  empresa: { nome: 'Loja Fictícia', fuso: 'America/Sao_Paulo' },
  persona: { nomeAssistente: 'Ana', tom: 'formal', usarEmoji: false, avisoAssistenteVirtual: '' },
  instrucoes: 'Nunca fale de concorrentes.',
  faq: [{ id: 'f1', pergunta: 'Entregam?', resposta: 'Sim, em todo o Brasil.' }],
  dadosFixos: [{ id: 'd1', rotulo: 'Endereço', valor: 'Rua Fictícia, 1' }],
  horario: null,
  mensagens: { boasVindas: null, foraDoHorario: null, encerramento: null },
};

const PRECO = 12_990;
const EXCESSO = 10;

describe('interpretarDecisao', () => {
  it.each([
    [
      { decisao: 'responder', resposta: ' Sim. ' },
      { decisao: 'responder', resposta: 'Sim.' },
    ],
    [
      { decisao: 'perguntar', resposta: 'Qual?' },
      { decisao: 'perguntar', resposta: 'Qual?' },
    ],
    [{ decisao: 'transbordar' }, { decisao: 'transbordar', resposta: null }],
    [
      { decisao: 'transbordar', resposta: 'Vou chamar' },
      { decisao: 'transbordar', resposta: 'Vou chamar' },
    ],
  ])('%j é válida', (entrada, esperado) => {
    expect(interpretarDecisao(JSON.stringify(entrada))).toEqual(esperado);
  });

  it.each([
    ['vazio', ''],
    ['não texto', null],
    ['texto solto', 'Olá!'],
    ['JSON quebrado', '{"decisao": "responder"'],
    ['lista', '[1]'],
    ['decisão fora da lista', JSON.stringify({ decisao: 'vender', resposta: 'x' })],
    ['responder sem resposta', JSON.stringify({ decisao: 'responder' })],
    ['perguntar em branco', JSON.stringify({ decisao: 'perguntar', resposta: '   ' })],
    ['resposta não texto', JSON.stringify({ decisao: 'responder', resposta: 1 })],
    [
      'acima do limite do WhatsApp',
      JSON.stringify({
        decisao: 'responder',
        resposta: 'x'.repeat(LIMITES_DA_RODADA.RESPOSTA_MAX + EXCESSO),
      }),
    ],
  ])('%s: null', (_caso, texto) => {
    expect(interpretarDecisao(texto)).toBeNull();
  });

  it('aceita a cerca de código ```json', () => {
    expect(interpretarDecisao('```json\n{"decisao":"responder","resposta":"Oi"}\n```')).toEqual({
      decisao: 'responder',
      resposta: 'Oi',
    });
  });
});

describe('montarMensagensParaIA', () => {
  const montar = (extra = {}) =>
    montarMensagensParaIA({
      contexto: CONTEXTO,
      humano: { disponivel: false, proximaAbertura: 'segunda às 09:00' },
      pessoa: null,
      catalogo: [],
      historico: [
        { direcao: 'entrada', tipo: 'texto', texto: 'Oi' },
        { direcao: 'saida', tipo: 'texto', texto: 'Olá!' },
        { direcao: 'entrada', tipo: 'imagem', texto: null },
      ],
      ...extra,
    });

  it('sistema com persona, instruções, base, horário e o formato JSON', () => {
    const [sistema] = montar();

    expect(sistema.role).toBe('system');

    for (const trecho of [
      'Ana',
      'Loja Fictícia',
      'formal',
      'Nunca fale de concorrentes.',
      'Entregam?',
      'Rua Fictícia, 1',
      'segunda às 09:00',
      '"decisao"',
    ]) {
      expect(sistema.content).toContain(trecho);
    }
  });

  it('histórico em ordem: cliente = user, empresa = assistant, mídia sem texto vira marcador', () => {
    expect(montar().slice(1)).toEqual([
      { role: 'user', content: 'Oi' },
      { role: 'assistant', content: 'Olá!' },
      { role: 'user', content: '[imagem]' },
    ]);
  });

  it('pessoa e catálogo entram quando existem', () => {
    const [sistema] = montar({
      pessoa: { campos: { nome: 'Maria', email: null } },
      catalogo: [
        { nome: 'Plano A', descricao: null, preco: { centavos: PRECO, aPartirDe: true } },
        { nome: 'Plano B', descricao: 'Sob medida', preco: null },
      ],
    });

    expect(sistema.content).toContain('nome: Maria');
    expect(sistema.content).not.toContain('email');
    expect(sistema.content).toContain('Plano A (a partir de R$ 129,90)');
    expect(sistema.content).toContain('Plano B (sob consulta): Sob medida');
  });

  it('histórico acima do limite: só as mais recentes', () => {
    const historico = Array.from({ length: LIMITES_DA_RODADA.HISTORICO + EXCESSO }, (_, i) => ({
      direcao: 'entrada',
      tipo: 'texto',
      texto: `m${i}`,
    }));

    const mensagens = montar({ historico });

    expect(mensagens).toHaveLength(LIMITES_DA_RODADA.HISTORICO + 1);
    expect(mensagens.at(-1).content).toBe(`m${LIMITES_DA_RODADA.HISTORICO + EXCESSO - 1}`);
  });

  it('texto longo é cortado', () => {
    const longo = 'a'.repeat(LIMITES_DA_RODADA.CARACTERES_POR_MENSAGEM + EXCESSO);

    expect(textoDoHistorico({ direcao: 'entrada', texto: longo }).length).toBe(
      LIMITES_DA_RODADA.CARACTERES_POR_MENSAGEM + 1,
    );
  });
});

describe('interpretarDecisao: motivo do modelo (S1-C07)', () => {
  it('passa o `motivo` em texto como `motivoDoModelo`; outro tipo é ignorado', () => {
    expect(
      interpretarDecisao(JSON.stringify({ decisao: 'transbordar', motivo: 'sem_informacao' })),
    ).toEqual({ decisao: 'transbordar', resposta: null, motivoDoModelo: 'sem_informacao' });

    expect(interpretarDecisao(JSON.stringify({ decisao: 'transbordar', motivo: 1 }))).toEqual({
      decisao: 'transbordar',
      resposta: null,
    });
  });

  it('o sistema traz as regras de resposta antes do formato', () => {
    const [sistema] = montarMensagensParaIA({
      contexto: CONTEXTO,
      humano: { disponivel: true, proximaAbertura: null },
      pessoa: null,
      catalogo: [],
      historico: [],
    });

    expect(sistema.content.indexOf('Regras de resposta:')).toBeLessThan(
      sistema.content.indexOf('"decisao"'),
    );
  });
});
