import { describe, expect, it } from 'vitest';

import { adaptadorWhatsApp } from '../canais/whatsapp.canal.js';
import {
  interativaDaRodada,
  interativaEscolhida,
  interativasSchema,
  lerInterativaGravada,
  lerInterativas,
  LIMITES_DAS_INTERATIVAS,
  paraMensagemDeSaida,
} from './interativas.js';
import { criarRotinaSchema } from './schemas/rotinas.schema.js';

/**
 * S2-A12: a estrutura de botões e lista da rotina com os limites da Meta, a conversão para a
 * mensagem do C9 (que o `validar` do canal aceita) e a leitura da escolha do modelo.
 */

const L = LIMITES_DAS_INTERATIVAS;
const DOIS = 2;
const botoes = (opcoes, extra = {}) => ({
  tipo: 'botoes',
  corpo: 'Escolha uma opção',
  opcoes: opcoes.map((titulo) => ({ titulo })),
  ...extra,
});
const lista = (opcoes, extra = {}) => ({
  tipo: 'lista',
  corpo: 'Escolha um assunto',
  opcoes,
  ...extra,
});
const itens = (quantos) => Array.from({ length: quantos }, (_, i) => ({ titulo: `Item ${i + 1}` }));
const mensagens = (resultado) => resultado.error.issues.map((item) => item.message);

describe('limites da Meta no schema', () => {
  it('aceita 3 botões de 20 caracteres e dá o código pela posição', () => {
    const lido = interativasSchema.parse([botoes(['a'.repeat(L.TITULO_DO_BOTAO), 'b', 'c'])]);

    expect(lido).toHaveLength(1);
    expect(lido[0]).toMatchObject({ id: 'I1', tipo: 'botoes', rotuloDoBotao: null });
    expect(lido[0].opcoes[0].descricao).toBeNull();
  });

  it('4 botões: recusa e manda usar uma lista', () => {
    const resultado = interativasSchema.safeParse([botoes(['a', 'b', 'c', 'd'])]);

    expect(mensagens(resultado)).toEqual([expect.stringContaining('use uma lista')]);
  });

  it('botão com 21 caracteres: recusa e ensina', () => {
    const resultado = interativasSchema.safeParse([botoes(['a'.repeat(L.TITULO_DO_BOTAO + 1)])]);

    expect(mensagens(resultado)[0]).toContain('até 20 caracteres');
  });

  it('botão com descrição: recusa (só a lista descreve)', () => {
    const resultado = interativasSchema.safeParse([
      botoes([], { opcoes: [{ titulo: 'Sim', descricao: 'Quero' }] }),
    ]);

    expect(mensagens(resultado)[0]).toContain('Botões não têm descrição');
  });

  it('lista: 10 itens, título de 24 e descrição de 72 passam; 11 itens, 25 e 73 não', () => {
    const ok = interativasSchema.safeParse([
      lista([
        { titulo: 'a'.repeat(L.TITULO_DO_ITEM), descricao: 'd'.repeat(L.DESCRICAO_DO_ITEM) },
        ...itens(L.ITENS - 1),
      ]),
    ]);

    expect(ok.success).toBe(true);
    expect(interativasSchema.safeParse([lista(itens(L.ITENS + 1))]).success).toBe(false);

    expect(
      interativasSchema.safeParse([lista([{ titulo: 'a'.repeat(L.TITULO_DO_ITEM + 1) }])]).success,
    ).toBe(false);

    expect(
      interativasSchema.safeParse([
        lista([{ titulo: 'ok', descricao: 'd'.repeat(L.DESCRICAO_DO_ITEM + 1) }]),
      ]).success,
    ).toBe(false);
  });

  it('lista sem nome para o botão usa "Ver opções"; nome acima de 20 é recusado', () => {
    expect(interativasSchema.parse([lista(itens(DOIS))])[0].rotuloDoBotao).toBe('Ver opções');

    expect(
      interativasSchema.safeParse([
        lista(itens(DOIS), { rotuloDoBotao: 'x'.repeat(L.ROTULO_DA_LISTA + 1) }),
      ]).success,
    ).toBe(false);
  });

  it('corpo vazio ou acima de 1024: recusa', () => {
    expect(interativasSchema.safeParse([botoes(['a'], { corpo: '   ' })]).success).toBe(false);

    expect(
      interativasSchema.safeParse([botoes(['a'], { corpo: 'x'.repeat(L.CORPO + 1) })]).success,
    ).toBe(false);
  });

  it('opções com o mesmo texto (sem diferenciar maiúsculas): recusa', () => {
    const resultado = interativasSchema.safeParse([botoes(['Sim', 'sim'])]);

    expect(mensagens(resultado)[0]).toContain('texto diferente');
  });

  it('sem opção, tipo inventado ou campo a mais: recusa; mais de 5 mensagens: recusa', () => {
    expect(interativasSchema.safeParse([botoes([])]).success).toBe(false);

    expect(interativasSchema.safeParse([{ ...botoes(['a']), tipo: 'carrossel' }]).success).toBe(
      false,
    );

    expect(interativasSchema.safeParse([{ ...botoes(['a']), extra: 1 }]).success).toBe(false);

    expect(interativasSchema.safeParse(Array(L.POR_ROTINA + 1).fill(botoes(['a']))).success).toBe(
      false,
    );
  });
});

describe('rotina antiga continua válida', () => {
  const base = {
    titulo: 'Orçamento',
    quandoUsar: 'quando o cliente pedir orçamento',
    passos: 'Pergunte o nome e o prazo do cliente.',
  };

  it('sem o campo: válido e `interativas` fica ausente (a edição mantém as atuais)', () => {
    const lida = criarRotinaSchema.parse(base);

    expect(lida.interativas).toBeUndefined();
  });

  it('com o campo: válido e normalizado', () => {
    const lida = criarRotinaSchema.parse({ ...base, interativas: [botoes(['Sim', 'Não'])] });

    expect(lida.interativas[0]).toMatchObject({ id: 'I1', tipo: 'botoes' });
  });

  it('lerInterativas aceita linha antiga, nula ou estranha sem lançar', () => {
    expect(lerInterativas(undefined)).toEqual([]);
    expect(lerInterativas(null)).toEqual([]);
    expect(lerInterativas('x')).toEqual([]);
    expect(lerInterativas([{ tipo: 'botoes' }])).toEqual([]);
  });
});

describe('mensagem de saída do C9', () => {
  const ler = (item) => lerInterativas([item])[0];

  it('botões: o `validar` do canal aceita e o título é o do dono', () => {
    const mensagem = paraMensagemDeSaida(ler(botoes(['Sim', 'Não'])));

    expect(mensagem).toEqual({
      tipo: 'botoes',
      texto: 'Escolha uma opção',
      botoes: [
        { id: 'I1.1', titulo: 'Sim' },
        { id: 'I1.2', titulo: 'Não' },
      ],
    });

    expect(() => adaptadorWhatsApp.validar(mensagem)).not.toThrow();
  });

  it('lista no limite: o `validar` do canal aceita', () => {
    const mensagem = paraMensagemDeSaida(
      ler(
        lista(
          Array.from({ length: L.ITENS }, (_, i) => ({
            titulo: `${i}`.padEnd(L.TITULO_DO_ITEM, 'x'),
            descricao: 'd'.repeat(L.DESCRICAO_DO_ITEM),
          })),
        ),
      ),
    );

    expect(mensagem.tipo).toBe('lista');
    expect(mensagem.secoes[0].itens).toHaveLength(L.ITENS);
    expect(() => adaptadorWhatsApp.validar(mensagem)).not.toThrow();
  });

  it('corpo editado pelo humano substitui o do dono', () => {
    const mensagem = paraMensagemDeSaida(ler(botoes(['Sim'])), { corpo: 'Texto novo' });

    expect(mensagem.texto).toBe('Texto novo');
  });
});

describe('escolha do modelo', () => {
  const disponiveis = lerInterativas([botoes(['Sim']), lista(itens(DOIS))]);
  const decisao = (extra) => JSON.stringify({ decisao: 'perguntar', resposta: 'x', ...extra });

  it('acha pelo código, também em JSON com cerca', () => {
    expect(interativaEscolhida(decisao({ interativa: 'I2' }), disponiveis)?.tipo).toBe('lista');

    expect(
      interativaEscolhida(`\`\`\`json\n${decisao({ interativa: 'I1' })}\n\`\`\``, disponiveis)?.id,
    ).toBe('I1');
  });

  it.each([
    ['código ausente', {}],
    ['código desconhecido', { interativa: 'I7' }],
    ['formato errado', { interativa: 'i1; DROP' }],
    ['tipo errado', { interativa: ['I1'] }],
  ])('%s: nada', (_nome, extra) => {
    expect(interativaEscolhida(decisao(extra), disponiveis)).toBeNull();
  });

  it('texto que não é JSON ou rotina sem mensagens: nada', () => {
    expect(interativaEscolhida('oi', disponiveis)).toBeNull();
    expect(interativaEscolhida(decisao({ interativa: 'I1' }), [])).toBeNull();
    expect(interativaEscolhida(decisao({ interativa: 'I1' }), null)).toBeNull();
  });

  it('só vale com a rotina em andamento, sem transbordo e fora da primeira resposta', () => {
    const base = {
      textoDoModelo: decisao({ interativa: 'I1' }),
      carregada: { interativas: [botoes(['Sim'])] },
      situacaoDaRotina: 'seguindo',
      transbordou: false,
      primeiraResposta: false,
    };

    expect(interativaDaRodada(base)?.id).toBe('I1');
    expect(interativaDaRodada({ ...base, carregada: null })).toBeNull();
    expect(interativaDaRodada({ ...base, situacaoDaRotina: 'saiu' })).toBeNull();
    expect(interativaDaRodada({ ...base, transbordou: true })).toBeNull();
    expect(interativaDaRodada({ ...base, primeiraResposta: true })).toBeNull();
  });
});

describe('gravada na rodada', () => {
  it('confere de novo e mantém o código; lixo vira nulo', () => {
    const [lida] = lerInterativas([botoes(['Sim'])]);
    const gravada = lerInterativaGravada({ ...lida, id: 'I3' });

    expect(gravada).toMatchObject({ id: 'I3', tipo: 'botoes' });
    expect(lerInterativaGravada(null)).toBeNull();
    expect(lerInterativaGravada({ tipo: 'botoes', opcoes: [] })).toBeNull();
  });
});
