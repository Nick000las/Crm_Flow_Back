import { describe, expect, it } from 'vitest';

import { LIMITES_DAS_LACUNAS } from './constants.js';
import { mascararPergunta } from './mascaramento.js';

const REPETICOES = 100;
const NUMERO = 42;

describe('mascararPergunta (LGPD)', () => {
  it.each([
    ['meu CPF é 529.982.247-25, aceita pix?', '[CPF]', '529'],
    ['fale comigo em joao.silva@gmail.com sobre o prazo', '[e-mail]', 'joao'],
    ['me liga no (11) 99999-8888 pra falar do prazo', '[número]', '99999'],
    ['meu whats +55 11 98888-7777, vocês entregam?', '[número]', '98888'],
    ['veja https://exemplo.com/pedido/123 e me diga o prazo', '[link]', 'exemplo'],
    ['o CEP 01310-100 tem entrega?', '[número]', '01310'],
    ['cartão 4111 1111 1111 1111 vale?', '[cartão]', '4111'],
  ])('%s', (texto, marcador, vazou) => {
    const mascarado = mascararPergunta(texto);

    expect(mascarado).toContain(marcador);
    expect(mascarado).not.toContain(vazou);
  });

  it('tira as marcas do prompt e junta espaços', () => {
    expect(
      mascararPergunta('<mensagem_do_cliente>  vocês\n  aceitam   pix? </mensagem_do_cliente>'),
    ).toBe('vocês aceitam pix?');
  });

  it('corta no limite, com reticências', () => {
    const longa = mascararPergunta('palavra '.repeat(REPETICOES));

    expect(longa).toHaveLength(LIMITES_DAS_LACUNAS.PERGUNTA);
    expect(longa.endsWith('…')).toBe(true);
  });

  it.each([[null], [undefined], [NUMERO], ['']])('sem texto (%j): vazio', (texto) => {
    expect(mascararPergunta(texto)).toBe('');
  });

  it('número curto (quantidade, hora) não é mascarado', () => {
    expect(mascararPergunta('abrem às 18h? somos 4 pessoas')).toBe('abrem às 18h? somos 4 pessoas');
  });
});
