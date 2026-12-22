/* eslint-disable no-magic-numbers -- posições, limites e contagens de fixture */
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { criarRotinaSchema } from '../schemas/rotinas.schema.js';
import { grafoEmTexto } from './grafo-em-texto.js';

const ler = (nome) =>
  JSON.parse(readFileSync(new URL(`../../__fixtures__/${nome}`, import.meta.url), 'utf8'));
const CATALOGO = ler('fluxo-exemplo.catalogo.json');

const FIM = { quandoTermina: null, aoTerminar: 'voltar_ao_fluxo' };
const INICIO = {
  id: 'inicio',
  tipo: 'trigger',
  dados: { quandoUsar: 'quando o cliente pedir orçamento' },
};
const bloco = (id, objetivo, ferramentas = []) => ({
  id,
  tipo: 'ai_handoff_block',
  dados: { objetivo, ferramentas },
});
const botoes = (id, texto, titulos) => ({
  id,
  tipo: 'question',
  dados: {
    texto,
    campo: null,
    resposta: {
      tipo: 'botoes',
      rotuloDoBotao: null,
      opcoes: titulos.map((titulo, i) => ({ id: `o${i + 1}`, titulo, descricao: null })),
    },
  },
});

/** @param {string[]} ligacoes  `de:saida:para` */
const grafo = (nos, ligacoes) => ({
  esquema: 1,
  nos: [INICIO, ...nos],
  arestas: ligacoes.map((ligacao, i) => {
    const [de, saida, para] = ligacao.split(':');

    return { id: `a${i}`, de, saida, para };
  }),
  fim: FIM,
});

describe('grafoEmTexto', () => {
  it('transforma o exemplo no corpo do POST de rotina', () => {
    const { rotina, passoDoNo, pendencias } = grafoEmTexto(ler('fluxo-exemplo.json'), {
      titulo: 'Orçamento',
      catalogo: CATALOGO,
    });

    expect(rotina.passos.split('\n')).toEqual([
      '1. Pergunte: Em qual cidade você está? A resposta preenche o campo "Cidade".',
      '2. Mande a mensagem I1 e espere a resposta. Se o cliente escolher "Orçamento", vá ao passo 3. Se o cliente escolher "Marcar avaliação", vá ao passo 8. Em qualquer outra resposta, vá ao passo 9.',
      '3. Use a ferramenta etiquetar (etiqueta "Orçamento"). Marque a conversa como pedido de orçamento.',
      '4. Veja se o cliente quer continuar. Se o cliente quiser seguir com o atendimento, vá ao passo 5. Caso contrário, vá ao passo 7.',
      '5. Use a ferramenta mover_etapa (etapa "Proposta", funil "Vendas").',
      '6. Passe a conversa para a equipe. Diga que alguém continua o atendimento em seguida.',
      '7. Agradeça e diga que a empresa está à disposição. Depois, encerre a rotina.',
      '8. Use a ferramenta consultar_disponibilidade (serviço "Avaliação"). Ofereça até três horários. Depois, vá ao passo 4.',
      '9. Entenda o que o cliente precisa e responda só com o que está na base de conhecimento. Depois, vá ao passo 2.',
    ]);

    expect(rotina.interativas).toEqual([
      {
        tipo: 'botoes',
        corpo: 'O que você precisa hoje?',
        rotuloDoBotao: null,
        opcoes: [
          { titulo: 'Orçamento', descricao: null },
          { titulo: 'Marcar avaliação', descricao: null },
        ],
      },
    ]);

    // `etiquetar` está em dois nós: fica a autonomia mais restrita.
    expect(rotina.ferramentas).toEqual([
      { nome: 'etiquetar', autonomia: 'sombra' },
      { nome: 'mover_etapa', autonomia: 'sombra' },
      { nome: 'consultar_disponibilidade', autonomia: 'sombra' },
    ]);

    expect(passoDoNo).toMatchObject({ cidade: 1, equipe: 6, duvidas: 9 });
    expect(pendencias).toEqual([]);
    expect(criarRotinaSchema.safeParse(rotina).success).toBe(true);
  });

  it('fluxo em fila vira passos sem "vá ao passo"; um passo só fica sem número', () => {
    const fila = grafo(
      [
        bloco('a', 'Cumprimente'),
        botoes('b', 'Qual turno?', ['Manhã', 'Tarde']),
        bloco('c', 'Fim'),
      ],
      ['inicio:padrao:a', 'a:padrao:b', 'b:o1:c', 'b:o2:c', 'b:padrao:c'],
    );

    expect(grafoEmTexto(fila).rotina.passos).toBe(
      '1. Cumprimente\n2. Mande a mensagem I1 e espere a resposta.\n3. Fim',
    );

    expect(
      grafoEmTexto(grafo([bloco('a', 'Só um texto\ncom linhas')], ['inicio:padrao:a'])).rotina
        .passos,
    ).toBe('Só um texto\ncom linhas');
  });

  it('agrupa opções com o mesmo destino e aceita laço no próprio bloco', () => {
    const { rotina } = grafoEmTexto(
      grafo(
        [botoes('b', 'Qual?', ['A', 'B', 'C']), bloco('c', 'Fim')],
        ['inicio:padrao:b', 'b:o1:c', 'b:o2:c', 'b:o3:b', 'b:padrao:b'],
      ),
    );

    expect(rotina.passos.split('\n')[0]).toBe(
      '1. Mande a mensagem I1 e espere a resposta. Se o cliente escolher "A" ou "B", vá ao passo 2. Se o cliente escolher "C", vá ao passo 1. Em qualquer outra resposta, vá ao passo 1.',
    );
  });

  it('perguntas idênticas dividem a mesma mensagem', () => {
    const { rotina } = grafoEmTexto(
      grafo(
        [botoes('a', 'Qual?', ['A']), botoes('b', 'Qual?', ['A']), botoes('c', 'Outra?', ['A'])],
        ['inicio:padrao:a', 'a:o1:b', 'a:padrao:b', 'b:o1:c', 'b:padrao:c'],
      ),
    );

    expect(rotina.interativas).toHaveLength(2);
    expect(rotina.passos).toContain('2. Mande a mensagem I1 ');
    expect(rotina.passos).toContain('3. Mande a mensagem I2 ');
  });

  it('passar dos limites da rotina é pendência', () => {
    const nomes = Array.from({ length: 11 }, (_, i) => ({
      nome: `ferramenta_${i}`,
      autonomia: 'sombra',
    }));
    const nos = [
      bloco('a', 'x'.repeat(3_990), nomes.slice(0, 6)),
      bloco('b', 'y'.repeat(20), nomes.slice(6)),
      ...Array.from({ length: 6 }, (_, i) => botoes(`q${i}`, `Pergunta ${i}`, ['A'])),
    ];
    const ligacoes = nos.map((no, i) => `${i === 0 ? 'inicio' : nos[i - 1].id}:padrao:${no.id}`);

    expect(grafoEmTexto(grafo(nos, ligacoes)).pendencias.map((item) => item.codigo)).toEqual([
      'passos_longos',
      'interativas_demais',
      'ferramentas_demais',
    ]);
  });
});
