/**
 * @file Testes das variáveis do CRM nos templates (S1-F03): conversão de `{{campo}}` e formato do valor.
 */
import { describe, expect, it } from 'vitest';

import { limparTexto, resolverVariaveis, valorEmTexto } from './variaveis.js';

const TAMANHO_CURTO = 3;
const SEGUNDA = 2;
const CAMPOS = [
  { chave: 'nome', rotulo: 'Nome', tipo: 'texto' },
  { chave: 'valor', rotulo: 'Valor', tipo: 'monetario' },
  { chave: 'endereco', rotulo: 'Endereço', tipo: 'endereco' },
];

describe('resolverVariaveis', () => {
  it('{{nome}} vira posição, o campo repetido usa a mesma e o exemplo é o rótulo', () => {
    const resolvido = resolverVariaveis({
      corpo: 'Olá {{nome}}, são {{ valor }}. Até, {{nome}}!',
      variaveis: [{ campo: 'valor', exemplo: 'R$ 10,00' }],
      campos: CAMPOS,
    });

    expect(resolvido).toEqual({
      corpo: 'Olá {{1}}, são {{2}}. Até, {{1}}!',
      variaveis: [
        { posicao: 1, exemplo: 'Nome', campo: 'nome' },
        { posicao: SEGUNDA, exemplo: 'R$ 10,00', campo: 'valor' },
      ],
      problemas: [],
    });
  });

  it('mistura com {{n}} manual: renumera pela ordem e mantém o exemplo', () => {
    const resolvido = resolverVariaveis({
      corpo: 'Pedido {{1}} de {{nome}}.',
      variaveis: [{ posicao: 1, exemplo: '123' }],
      campos: CAMPOS,
    });

    expect(resolvido.corpo).toBe('Pedido {{1}} de {{2}}.');

    expect(resolvido.variaveis).toEqual([
      { posicao: 1, exemplo: '123' },
      { posicao: SEGUNDA, exemplo: 'Nome', campo: 'nome' },
    ]);
  });

  it.each(['cpf_secreto', 'endereco'])(
    'campo %s não liberado (ou sem texto) é problema',
    (chave) => {
      const { problemas } = resolverVariaveis({
        corpo: `Olá {{${chave}}}.`,
        variaveis: [],
        campos: CAMPOS,
      });

      expect(problemas).toHaveLength(1);
      expect(problemas[0].campo).toBe('variaveis');
    },
  );
});

describe('valor no envio', () => {
  it('limpa quebra, tabulação, espaços e chaves, e corta', () => {
    expect(limparTexto('  Ana\n\tMaria    {{1}} ')).toBe('Ana Maria 1');
    expect(limparTexto('abcdef', TAMANHO_CURTO)).toBe('abc');
  });

  it('formata data, dinheiro e seleção; vazio continua vazio', () => {
    expect(valorEmTexto({ chave: 'd', rotulo: 'D', tipo: 'data' }, '2026-12-07')).toBe(
      '07/12/2026',
    );

    expect(valorEmTexto(CAMPOS[1], '1500.5').replace(/\s/g, ' ')).toBe('R$ 1.500,50');

    expect(
      valorEmTexto(
        {
          chave: 's',
          rotulo: 'S',
          tipo: 'selecao_multipla',
          opcoes: [{ valor: 'a', rotulo: 'Alfa' }],
        },
        ['a', 'b'],
      ),
    ).toBe('Alfa, b');

    expect(valorEmTexto(CAMPOS[0], null)).toBe('');
    expect(valorEmTexto(CAMPOS[2], { cidade: 'x' })).toBe('');
    expect(valorEmTexto(undefined, 'x')).toBe('');
  });
});
