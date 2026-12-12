import { describe, expect, it } from 'vitest';

import { listarFerramentas } from '../ferramentas/catalogo.js';
import { LIMITES_DAS_ROTINAS } from './constants.js';
import { listarModelosDeRotina, MODELOS_DE_ROTINA, SEGMENTOS_DOS_MODELOS } from './modelos.js';
import { criarRotinaSchema } from './schemas/rotinas.schema.js';

/**
 * S2-A11: os modelos "Recomendar produto" e "Responder objeções" passam na validação da rotina
 * (limites de texto e ferramentas do catálogo), não ampliam permissão e nenhum é de fechamento.
 */

const L = LIMITES_DAS_ROTINAS;
const modelos = listarModelosDeRotina();
const TAMANHO_MINIMO_DA_EXPLICACAO = 40;

const OS_DO_S2_A11 = 2;

describe('modelos de rotina prontos', () => {
  it('os dois primeiros são os combinados no S2-A11 e há modelos por segmento (S2-A13)', () => {
    expect(modelos.slice(0, OS_DO_S2_A11).map((modelo) => modelo.titulo)).toEqual([
      'Recomendar produto',
      'Responder objeções',
    ]);

    expect(new Set(modelos.map((modelo) => modelo.segmento))).toEqual(
      new Set(['generico', 'clinica', 'tatuagem']),
    );

    for (const segmento of SEGMENTOS_DOS_MODELOS) {
      expect(modelos.filter((modelo) => modelo.segmento === segmento).length).toBeGreaterThan(1);
    }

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

      expect(['voltar_ao_fluxo', 'transbordar']).toContain(modelo.aoTerminar);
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

  it('filtra por segmento e o filtro não devolve modelo de outro segmento', () => {
    for (const segmento of SEGMENTOS_DOS_MODELOS) {
      const doSegmento = listarModelosDeRotina(segmento);

      expect(doSegmento.length).toBeGreaterThan(0);
      expect(doSegmento.every((modelo) => modelo.segmento === segmento)).toBe(true);
    }

    expect(listarModelosDeRotina('inexistente')).toEqual([]);
    expect(listarModelosDeRotina()).toHaveLength(MODELOS_DE_ROTINA.length);
  });

  it('nenhum modelo é de fechamento nem agenda sozinho (CFG-03): só passa para a equipe', () => {
    const proibidas = ['mover_etapa', 'abrir_card_servico', 'criar_tarefa', 'atribuir_responsavel'];

    for (const modelo of modelos) {
      for (const item of modelo.ferramentas) {
        expect(proibidas).not.toContain(item.nome);
      }

      // Modelo de segmento que agenda/fecha sozinho: nenhum texto manda marcar horário.
      expect(modelo.passos).not.toMatch(/\b(marque|agende|feche) (o|a|um|uma)\b/iu);
    }

    const genericos = modelos.filter((modelo) => modelo.segmento === 'generico');

    expect(genericos.every((modelo) => modelo.aoTerminar === 'voltar_ao_fluxo')).toBe(true);
  });

  it('a lista devolvida é cópia: mexer nela não muda os modelos', () => {
    modelos[0].ferramentas.push({ nome: 'x', autonomia: 'autonomo' });
    modelos[0].titulo = 'mudou';

    expect(MODELOS_DE_ROTINA[0].titulo).toBe('Recomendar produto');
    expect(listarModelosDeRotina()[0].ferramentas).toHaveLength(1);
    expect(listarModelosDeRotina()[0].segmento).toBe('generico');
  });
});
