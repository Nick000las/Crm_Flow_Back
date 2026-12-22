/* eslint-disable no-magic-numbers -- posições, limites e contagens de fixture */
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { MODELOS_DE_ROTINA } from '../modelos.js';
import { criarRotinaSchema } from '../schemas/rotinas.schema.js';
import { grafoEmTexto } from './grafo-em-texto.js';
import { posicionarEmCamadas } from './posicoes.js';
import { textoEmGrafo } from './texto-em-grafo.js';
import { validarGrafo } from './validador.js';

const CATALOGO = JSON.parse(
  readFileSync(new URL('../../__fixtures__/fluxo-exemplo.catalogo.json', import.meta.url), 'utf8'),
);

const TURNO = {
  tipo: 'botoes',
  corpo: 'Qual turno você prefere?',
  rotuloDoBotao: null,
  opcoes: [
    { titulo: 'Manhã', descricao: null },
    { titulo: 'Tarde', descricao: null },
  ],
};
const lista = (corpo, itens) => ({
  tipo: 'lista',
  corpo,
  rotuloDoBotao: 'Ver opções',
  opcoes: Array.from({ length: itens }, (_, i) => ({ titulo: `Item ${i + 1}`, descricao: 'd' })),
});
const rotina = (passos, extra = {}) => ({
  titulo: 'Teste',
  quandoUsar: 'quando o cliente quiser marcar',
  passos,
  quandoTermina: null,
  aoTerminar: 'voltar_ao_fluxo',
  ferramentas: [],
  interativas: [],
  ...extra,
});
const codigos = (itens) => itens.map((item) => item.codigo);
const resumo = ({ nos }) => nos.slice(1).map((no) => no.dados.objetivo ?? `? ${no.dados.texto}`);

describe('textoEmGrafo', () => {
  it.each(MODELOS_DE_ROTINA.map((modelo) => [modelo.chave, modelo]))(
    'o modelo %s converte, valida e volta igual ao texto',
    (_, modelo) => {
      const { grafo, avisos } = textoEmGrafo(modelo);
      const validado = validarGrafo(grafo, CATALOGO);

      expect(avisos).toEqual([]);
      expect(validado).toMatchObject({ publicavel: true, erros: [], pendencias: [] });

      const { rotina: volta } = grafoEmTexto(validado.grafo, {
        titulo: modelo.titulo,
        catalogo: CATALOGO,
      });

      expect(volta).toEqual({
        titulo: modelo.titulo,
        quandoUsar: modelo.quandoUsar,
        passos: modelo.passos,
        quandoTermina: modelo.quandoTermina,
        aoTerminar: modelo.aoTerminar,
        ferramentas: modelo.ferramentas,
        interativas: [],
      });

      expect(criarRotinaSchema.safeParse(volta).success).toBe(true);
    },
  );

  it('preserva o que vem antes do primeiro número, as continuações e as listas internas', () => {
    const { grafo } = textoEmGrafo(
      rotina(
        'Seja breve.\n1) Pergunte:\n- nome\n- cidade\n2 - Explique:\n1. o prazo\n2 - 3 dias úteis',
      ),
    );

    expect(resumo(grafo)).toEqual([
      'Seja breve.',
      'Pergunte:\n- nome\n- cidade',
      'Explique:\n1. o prazo\n2 - 3 dias úteis',
    ]);
  });

  it('a frase que cita I1 vira pergunta; o resto do passo fica em blocos', () => {
    const { grafo, avisos } = textoEmGrafo(
      rotina('1. Cumprimente. Use I1 para o turno. Nunca prometa horário.\n2. Confirme I1.', {
        interativas: [{ id: 'I1', ...TURNO }],
        ferramentas: [{ nome: 'etiquetar', autonomia: 'sombra' }],
      }),
    );

    expect(resumo(grafo)).toEqual([
      'Cumprimente.',
      '? Qual turno você prefere?',
      'Nunca prometa horário.',
      'Confirme "Qual turno você prefere?".',
    ]);

    expect(avisos).toEqual([
      expect.objectContaining({
        codigo: 'frase_trocada',
        noId: 'passo-2',
        mensagem: expect.stringContaining('Use I1 para o turno.'),
      }),
    ]);

    expect(grafo.nos[1].dados.ferramentas).toEqual([{ nome: 'etiquetar', autonomia: 'sombra' }]);
    expect(validarGrafo(grafo, CATALOGO).publicavel).toBe(true);
  });

  it('interativa não citada entra no fim com aviso; código inexistente avisa', () => {
    const { grafo, avisos } = textoEmGrafo(
      rotina('1. Cumprimente o cliente.\n2. Mande I7.', { interativas: [TURNO] }),
    );

    expect(resumo(grafo).at(-1)).toBe('? Qual turno você prefere?');
    expect(codigos(avisos)).toEqual(['interativa_nao_citada', 'interativa_inexistente']);
    expect(validarGrafo(grafo, CATALOGO).publicavel).toBe(true);
  });

  it('só com perguntas, as ferramentas ganham um bloco', () => {
    const { grafo } = textoEmGrafo(
      rotina('Mande a mensagem I1 e espere a resposta.', {
        interativas: [TURNO],
        ferramentas: [{ nome: 'etiquetar', autonomia: 'sombra' }],
      }),
    );

    expect(grafo.nos.map((no) => no.tipo)).toEqual(['trigger', 'question', 'ai_handoff_block']);
    expect(grafo.nos[2].dados.ferramentas).toHaveLength(1);
  });

  it('muitos passos e muitas opções cabem nos limites sem perder texto', () => {
    const interativas = Array.from({ length: 5 }, (_, i) => lista(`Lista ${i + 1}`, 10));
    const passos = Array.from({ length: 60 }, (_, i) =>
      i % 12 === 5 ? `${i + 1}. Use I${(i - 5) / 12 + 1}.` : `${i + 1}. Faça a coisa ${i + 1}.`,
    ).join('\n');
    const { grafo, avisos } = textoEmGrafo(rotina(passos, { interativas }));
    const validado = validarGrafo(grafo, CATALOGO);

    expect(validado).toMatchObject({ publicavel: true, erros: [] });
    expect(grafo.arestas.length).toBeLessThanOrEqual(80);
    expect(codigos(avisos)).toContain('passos_agrupados');
    expect(resumo(grafo).join('\n')).toContain('Faça a coisa 60.');
    expect(resumo(grafo).filter((texto) => texto.startsWith('?'))).toHaveLength(5);
  });

  it('avisa quando o texto cita o número de um passo e a numeração mudou', () => {
    expect(codigos(textoEmGrafo(rotina('1. A\n2. Volte ao passo 1.')).avisos)).toEqual([]);

    expect(codigos(textoEmGrafo(rotina('Oi\n1. A\n2. Volte ao passo 1.')).avisos)).toEqual([
      'referencia_a_passo',
    ]);
  });
});

describe('posicionarEmCamadas', () => {
  it('uma linha por distância do início, centralizada, com ciclo e nó solto', () => {
    const nos = [
      { id: 'i', tipo: 'trigger' },
      { id: 'a', tipo: 'condition' },
      { id: 'b', tipo: 'x' },
      { id: 'c', tipo: 'x' },
      { id: 'solto', tipo: 'x' },
    ];
    const arestas = [
      { de: 'i', para: 'a' },
      { de: 'a', para: 'b' },
      { de: 'a', para: 'c' },
      { de: 'c', para: 'a' },
    ];

    expect(posicionarEmCamadas(nos, arestas).map((no) => [no.posicao.x, no.posicao.y])).toEqual([
      [0, 0],
      [0, 180],
      [-160, 360],
      [160, 360],
      [0, 540],
    ]);
  });
});
