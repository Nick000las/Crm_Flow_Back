import { Buffer } from 'node:buffer';

import { describe, expect, it, vi } from 'vitest';

import { assinar, carregarFixture } from '../__fixtures__/index.js';
import { assinaturaValida, desafioDaVerificacao, valuesDasMensagens } from './webhook.service.js';

vi.mock('../adapters/filas.repository.js', () => ({
  enfileirarEntradas: vi.fn(),
  encerrarFilas: vi.fn(),
}));

const SEGREDO = 'segredo-do-app';
const TOKEN = 'token-de-verificacao';

describe('assinatura X-Hub-Signature-256', () => {
  const corpo = Buffer.from('{"object":"whatsapp_business_account"}');

  it('HMAC-SHA256 do corpo cru com o segredo: válida', () => {
    expect(assinaturaValida(corpo, assinar(corpo, SEGREDO), SEGREDO)).toBe(true);
  });

  it('hex em maiúsculas também confere (é o mesmo valor)', () => {
    const [, hex] = assinar(corpo, SEGREDO).split('=');

    expect(assinaturaValida(corpo, `sha256=${hex.toUpperCase()}`, SEGREDO)).toBe(true);
  });

  it('outro segredo, outro corpo, sem prefixo, ausente: inválida', () => {
    expect(assinaturaValida(corpo, assinar(corpo, 'outro'), SEGREDO)).toBe(false);
    expect(assinaturaValida(Buffer.from('{}'), assinar(corpo, SEGREDO), SEGREDO)).toBe(false);

    expect(assinaturaValida(corpo, assinar(corpo, SEGREDO).slice('sha256='.length), SEGREDO)).toBe(
      false,
    );

    expect(assinaturaValida(corpo, undefined, SEGREDO)).toBe(false);
  });

  it('tamanho diferente ou hex inválido: inválida, sem lançar', () => {
    expect(assinaturaValida(corpo, 'sha256=ab', SEGREDO)).toBe(false);
    expect(assinaturaValida(corpo, 'sha256=zz', SEGREDO)).toBe(false);
    expect(assinaturaValida(corpo, `${assinar(corpo, SEGREDO)}00`, SEGREDO)).toBe(false);
  });

  it('corpo que não é Buffer (já parseado): inválida', () => {
    expect(assinaturaValida({ object: 'x' }, assinar(corpo, SEGREDO), SEGREDO)).toBe(false);
  });
});

describe('verificação do webhook (GET)', () => {
  const query = (token, modo = 'subscribe') => ({
    'hub.mode': modo,
    'hub.verify_token': token,
    'hub.challenge': '42',
  });

  it('modo subscribe e token igual: devolve o challenge', () => {
    expect(desafioDaVerificacao(query(TOKEN), TOKEN)).toBe('42');
  });

  it('token diferente (inclusive de outro tamanho) ou outro modo: null', () => {
    expect(desafioDaVerificacao(query('x'), TOKEN)).toBeNull();
    expect(desafioDaVerificacao(query(`${TOKEN}-mais`), TOKEN)).toBeNull();
    expect(desafioDaVerificacao(query(TOKEN, 'unsubscribe'), TOKEN)).toBeNull();
    expect(desafioDaVerificacao({}, TOKEN)).toBeNull();
    expect(desafioDaVerificacao(undefined, TOKEN)).toBeNull();
  });

  it('sem token no ambiente: sempre null', () => {
    expect(desafioDaVerificacao(query(''), undefined)).toBeNull();
    expect(desafioDaVerificacao(query(''), '')).toBeNull();
  });
});

describe('values da notificação', () => {
  it('um por changes[] com field = messages', () => {
    const { json } = carregarFixture('imagem');

    expect(valuesDasMensagens(json)).toEqual([json.entry[0].changes[0].value]);
  });

  it('ignora outros fields e formatos quebrados', () => {
    const value = { metadata: { phone_number_id: '1' } };
    const notificacao = {
      entry: [
        {
          changes: [
            { field: 'account_update', value: {} },
            { field: 'messages', value },
          ],
        },
        { changes: 'x' },
        null,
        { changes: [{ field: 'messages', value: null }] },
      ],
    };

    expect(valuesDasMensagens(notificacao)).toEqual([value]);
    expect(valuesDasMensagens({})).toEqual([]);
    expect(valuesDasMensagens(null)).toEqual([]);
  });
});
