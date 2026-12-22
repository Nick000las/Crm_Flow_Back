/**
 * @file Trava estrutural (S2-G03, INB-06): a nota interna nunca chega ao cliente. A garantia é que
 * `notas_internas` só é tocada pelo repository da própria pasta e pela anonimização (que apaga):
 * nenhum arquivo de envio, canal, bot, webhook ou conhecimento a menciona. Se alguém passar a ler
 * a tabela fora daqui, este teste quebra e pede a revisão.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const RAIZ_DO_MODULO = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(RAIZ_DO_MODULO, '..', '..', '..');

/** Quem pode citar a tabela: a pasta dona (e o teste) e a anonimização, que só apaga. */
const PERMITIDOS = [
  /^modules\/nucleo\/atendimento\/notas-internas\//,
  /^modules\/nucleo\/atendimento\/adapters\/anonimizacao\.repository\.js$/,
  // O teste da retenção (S3) semeia e confere a nota apagada.
  /^modules\/nucleo\/atendimento\/retencao\.db\.test\.js$/,
];

/** @param {string} dir @returns {string[]} */
function arquivos(dir) {
  return readdirSync(dir).flatMap((nome) => {
    const caminho = join(dir, nome);

    if (statSync(caminho).isDirectory()) {
      return arquivos(caminho);
    }

    return caminho.endsWith('.js') ? [caminho] : [];
  });
}

describe('nota interna fora do caminho do cliente', () => {
  it('só a pasta dona e a anonimização citam notas_internas', () => {
    const intrusos = arquivos(SRC)
      .map((arquivo) => relative(SRC, arquivo))
      .filter((arquivo) => !PERMITIDOS.some((regra) => regra.test(arquivo)))
      .filter((arquivo) => readFileSync(join(SRC, arquivo), 'utf8').includes('notas_internas'));

    expect(intrusos).toEqual([]);
  });

  it('a anonimização só apaga (DELETE), nunca lê a nota', () => {
    const fonte = readFileSync(
      join(RAIZ_DO_MODULO, 'adapters', 'anonimizacao.repository.js'),
      'utf8',
    );
    const usos = fonte.match(/.*notas_internas.*/g) ?? [];

    expect(usos).toHaveLength(1);
    expect(usos[0]).toMatch(/DELETE FROM/);
  });

  it('a nota não é mensagem: o repository não escreve em mensagens nem em canais', () => {
    const fonte = readFileSync(
      join(RAIZ_DO_MODULO, 'notas-internas', 'adapters', 'notas-internas.repository.js'),
      'utf8',
    );

    expect(fonte).not.toMatch(/modulo_atendimento\.mensagens|modulo_atendimento\.canais/);
  });
});
