/** @file Testes da validação das variáveis da resposta rápida (S2-G03). */
import { describe, expect, it } from 'vitest';

import { problemaNasVariaveis } from './variaveis.js';

describe('problemaNasVariaveis', () => {
  it.each([
    'Olá!',
    'Olá, {{primeiro_nome}}!',
    'Olá, {{ primeiro_nome | tudo bem }}! Aqui é {{atendente|a equipe}}.',
    'Seu número: {{telefone}} / {{nome|cliente}}',
  ])('aceita %s', (texto) => {
    expect(problemaNasVariaveis(texto)).toBeNull();
  });

  it('recusa variável que não existe', () => {
    expect(problemaNasVariaveis('Oi {{cpf}}')).toMatch(/\{\{cpf\}\}/);
    expect(problemaNasVariaveis('Oi {{}}')).toMatch(/não existe/);
  });

  it.each(['Oi {{nome', 'Oi nome}}', 'Oi {{nome|a{b}}'])(
    'recusa chave mal fechada: %s',
    (texto) => {
      expect(problemaNasVariaveis(texto)).toMatch(/mal escrita/);
    },
  );
});
