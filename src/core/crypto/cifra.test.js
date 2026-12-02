import { Buffer } from 'node:buffer';
import { randomBytes } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { BYTES_DA_CHAVE, chaveDoAmbiente, chaveValida, cifrar, decifrar } from './cifra.js';

const CHAVE = randomBytes(BYTES_DA_CHAVE);
const BYTES_DO_IV = 12;
const BYTES_DA_TAG = 16;
const TEXTO = 'segredo com acento: ação';

describe('#core/crypto: cifrar e decifrar', () => {
  it('ida e volta devolve o texto; cada cifra é diferente (IV aleatório)', () => {
    const a = cifrar(TEXTO, CHAVE);

    expect(decifrar(a, CHAVE)).toBe(TEXTO);
    expect(cifrar(TEXTO, CHAVE).equals(a)).toBe(false);
  });

  it('formato: iv (12) | tag (16) | texto cifrado', () => {
    const guardado = cifrar(TEXTO, CHAVE);

    expect(guardado.length).toBe(BYTES_DO_IV + BYTES_DA_TAG + Buffer.byteLength(TEXTO, 'utf8'));
  });

  it('chave errada falha', () => {
    const guardado = cifrar(TEXTO, CHAVE);

    expect(() => decifrar(guardado, randomBytes(BYTES_DA_CHAVE))).toThrow();
  });

  it('qualquer byte adulterado falha (iv, tag ou texto)', () => {
    const guardado = cifrar(TEXTO, CHAVE);

    for (const posicao of [0, BYTES_DO_IV, guardado.length - 1]) {
      const adulterado = Buffer.from(guardado);

      adulterado[posicao] ^= 1;
      expect(() => decifrar(adulterado, CHAVE)).toThrow();
    }
  });
});

describe('#core/crypto: chave do ambiente', () => {
  it('32 bytes em base64: devolve a chave', () => {
    const ambiente = { MINHA_CHAVE: CHAVE.toString('base64') };

    expect(chaveDoAmbiente('MINHA_CHAVE', ambiente)?.equals(CHAVE)).toBe(true);
    expect(chaveValida(CHAVE.toString('base64'))).toBe(true);
  });

  it('ausente, vazia ou com outro tamanho: null', () => {
    const curta = Buffer.from('curta').toString('base64');

    expect(chaveDoAmbiente('MINHA_CHAVE', {})).toBeNull();
    expect(chaveDoAmbiente('MINHA_CHAVE', { MINHA_CHAVE: '' })).toBeNull();
    expect(chaveDoAmbiente('MINHA_CHAVE', { MINHA_CHAVE: curta })).toBeNull();
    expect(chaveValida(curta)).toBe(false);
  });
});
