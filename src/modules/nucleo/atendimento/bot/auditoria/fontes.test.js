import { describe, expect, it } from 'vitest';

import { montarFontes } from './fontes.js';

const CONTEXTO = /** @type {any} */ ({
  instrucoes: 'Seja breve.',
  faq: [{ id: 'f1', pergunta: 'Qual o horário?', resposta: 'Das 9h às 18h.' }],
  dadosFixos: [{ id: 'd1', rotulo: 'Endereço', valor: 'Rua A, 10' }],
});
const CENTAVOS = 5_000;
const PRECO = { centavos: CENTAVOS, aPartirDe: false };

describe('montarFontes (S1-D09)', () => {
  const fontes = montarFontes({
    contexto: CONTEXTO,
    pessoa: { campos: { nome: 'Maria Souza', cidade: '', plano: null } },
    catalogo: [{ id: 'c1', nome: 'Corte', preco: PRECO }],
    historico: [
      { id: 'm1', texto: 'meu CPF é 123' },
      { texto: 'sem id' },
      { id: 'm2', texto: 'print', leituraDeImagem: true },
    ],
  });

  it('guarda ids, títulos, chaves de campo e preço', () => {
    expect(fontes).toEqual({
      faq: [{ id: 'f1', titulo: 'Qual o horário?' }],
      dadosFixos: [{ id: 'd1', titulo: 'Endereço' }],
      catalogo: [{ id: 'c1', titulo: 'Corte', preco: PRECO }],
      instrucoes: true,
      camposDaPessoa: ['nome'],
      mensagens: ['m1', 'm2'],
      // S2-D05: a fonte `imagem` são só os ids das mensagens cuja leitura entrou no prompt.
      imagens: ['m2'],
    });
  });

  it('não guarda valor da pessoa, texto do cliente, resposta da FAQ nem instruções', () => {
    const gravado = JSON.stringify(fontes);

    for (const proibido of ['Maria', 'CPF', '9h às 18h', 'Rua A', 'Seja breve']) {
      expect(gravado).not.toContain(proibido);
    }
  });
});
