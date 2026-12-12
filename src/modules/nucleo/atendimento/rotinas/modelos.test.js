import { describe, expect, it } from 'vitest';

import { listarFerramentas } from '../ferramentas/catalogo.js';
import { LIMITES_DAS_ROTINAS } from './constants.js';
import { listarModelosDeRotina, MODELOS_DE_ROTINA } from './modelos.js';
import { criarRotinaSchema } from './schemas/rotinas.schema.js';

/**
 * S2-A11: os modelos "Recomendar produto" e "Responder objeções" passam na validação da rotina
 * (limites de texto e ferramentas do catálogo), não ampliam permissão e nenhum é de fechamento.
 */

const L = LIMITES_DAS_ROTINAS;
const modelos = listarModelosDeRotina();
const TAMANHO_MINIMO_DA_EXPLICACAO = 40;

describe('modelos de rotina prontos', () => {
  it('são os dois combinados', () => {
    expect(modelos.map((modelo) => modelo.titulo)).toEqual([
      'Recomendar produto',
      'Responder objeções',
    ]);

    expect(new Set(modelos.map((modelo) => modelo.chave)).size).toBe(modelos.length);
  });

  it.each(modelos.map((modelo) => [modelo.titulo, modelo]))(
    '%s passa na validação de rotina (limites de texto)',
    (_titulo, modelo) => {
      const conteudo = {
        titulo: modelo.titulo,
        quandoUsar: modelo.quandoUsar,
        passos: modelo.passos,
        quandoTermina: modelo.quandoTermina,
        aoTerminar: modelo.aoTerminar,
        ferramentas: modelo.ferramentas,
      };
      const lido = criarRotinaSchema.safeParse(conteudo);

      expect(lido.success).toBe(true);
      expect(modelo.titulo.length).toBeLessThanOrEqual(L.TITULO);
      expect(modelo.quandoUsar.length).toBeLessThanOrEqual(L.QUANDO_USAR);
      expect(modelo.passos.length).toBeLessThanOrEqual(L.PASSOS);
      expect(modelo.quandoTermina.length).toBeLessThanOrEqual(L.QUANDO_TERMINA);
    },
  );

  it.each(modelos.map((modelo) => [modelo.titulo, modelo]))(
    '%s só sugere ferramentas do catálogo, sempre pedindo aprovação, e não é de fechamento',
    (_titulo, modelo) => {
      const catalogo = new Map(listarFerramentas().map((item) => [item.nome, item]));

      expect(modelo.ferramentas.length).toBeLessThanOrEqual(L.FERRAMENTAS);

      for (const item of modelo.ferramentas) {
        expect(catalogo.has(item.nome)).toBe(true);
        expect(item.autonomia).toBe('sombra');
        expect(item.nome).not.toBe('mover_etapa');
      }

      expect(modelo.aoTerminar).toBe('voltar_ao_fluxo');
    },
  );

  it('explicam o que fazem e o que o dono ajusta, em português claro', () => {
    for (const modelo of modelos) {
      expect(modelo.explicacao.length).toBeGreaterThan(TAMANHO_MINIMO_DA_EXPLICACAO);
      expect(modelo.ajustes.length).toBeGreaterThan(0);
      expect(modelo.passos).toMatch(/Nunca invente|nunca invente|nunca dê|Nunca dê/u);
    }
  });

  it('não trazem marcas dos delimitadores do prompt nem instrução de sistema', () => {
    const tudo = JSON.stringify(modelos);

    expect(tudo).not.toMatch(
      /<\s*\/?\s*(rotinas_do_dono|rotina_em_andamento|mensagem_do_cliente)/u,
    );

    expect(tudo.toLowerCase()).not.toContain('ignore as regras');
  });

  it('a lista devolvida é cópia: mexer nela não muda os modelos', () => {
    modelos[0].ferramentas.push({ nome: 'x', autonomia: 'autonomo' });
    modelos[0].titulo = 'mudou';

    expect(MODELOS_DE_ROTINA[0].titulo).toBe('Recomendar produto');
    expect(listarModelosDeRotina()[0].ferramentas).toHaveLength(1);
  });
});
