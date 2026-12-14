import { randomBytes } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BYTES_DA_CHAVE } from '#core/crypto/cifra.js';

import { assinarLink, lerLink, linksConfigurados } from './links.js';

const CHAVE = 'EMAIL_TOKEN_KEY';
const ID = '6f1c7a52-6c55-4b55-9b1e-1f1f1f1f1f1f';
const UMA_HORA_MS = 3_600_000;
let anterior;

beforeEach(() => {
  anterior = process.env[CHAVE];
  process.env[CHAVE] = randomBytes(BYTES_DA_CHAVE).toString('base64');
});

afterEach(() => {
  if (anterior === undefined) {
    delete process.env[CHAVE];
  } else {
    process.env[CHAVE] = anterior;
  }
});

describe('links assinados dos e-mails (M6)', () => {
  it('o token volta ao id só com o mesmo propósito', () => {
    const token = assinarLink('status-descadastro', ID);

    expect(lerLink('status-descadastro', token)).toBe(ID);
    expect(lerLink('status-confirmar', token)).toBeNull();
  });

  it('token adulterado, vazio ou de outra chave não vale', () => {
    const token = assinarLink('status-descadastro', ID);
    const [dados, assinatura] = token.split('.');

    expect(lerLink('status-descadastro', `${dados}x.${assinatura}`)).toBeNull();
    expect(lerLink('status-descadastro', `${dados}.${assinatura.slice(1)}`)).toBeNull();
    expect(lerLink('status-descadastro', '')).toBeNull();
    expect(lerLink('status-descadastro', 'sem-ponto')).toBeNull();

    process.env[CHAVE] = randomBytes(BYTES_DA_CHAVE).toString('base64');

    expect(lerLink('status-descadastro', token)).toBeNull();
  });

  it('com validade, passa até o fim e expira depois', () => {
    const agora = new Date('2026-12-12T12:00:00Z');
    const token = assinarLink('status-confirmar', ID, { validadeMs: UMA_HORA_MS, agora });

    expect(lerLink('status-confirmar', token, new Date(agora.getTime() + UMA_HORA_MS - 1))).toBe(ID);
    expect(lerLink('status-confirmar', token, new Date(agora.getTime() + UMA_HORA_MS))).toBeNull();
  });

  it('sem a chave no ambiente, não há link (quem chama decide o erro)', () => {
    delete process.env[CHAVE];

    expect(linksConfigurados()).toBe(false);

    expect(() => assinarLink('status-descadastro', ID)).toThrow(
      expect.objectContaining({ code: 'EMAIL_UNAVAILABLE' }),
    );

    expect(lerLink('status-descadastro', 'qualquer.coisa')).toBeNull();
  });
});
