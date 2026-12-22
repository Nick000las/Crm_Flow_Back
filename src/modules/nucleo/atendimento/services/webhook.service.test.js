import { Buffer } from 'node:buffer';

import { describe, expect, it, vi } from 'vitest';

import { HTTP_STATUS } from '#shared/constants/index.js';

import { assinar, carregarFixture } from '../__fixtures__/index.js';
import {
  assinaturaValida,
  desafioDaVerificacao,
  receberNotificacao,
  valuesDasMensagens,
} from './webhook.service.js';

const filas = vi.hoisted(() => ({
  enfileirarEntradas: vi.fn(),
  enfileirarStatusDeTemplates: vi.fn(),
  enfileirarEventosDeQualidade: vi.fn(),
  encerrarFilas: vi.fn(),
}));

vi.mock('../adapters/filas.repository.js', () => filas);

const SEGREDO = 'segredo-do-app';
const TOKEN = 'token-de-verificacao';
const HORA_DO_EVENTO = 1_765_000_000;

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

describe('status de template (S1-F02)', () => {
  it('vira job próprio com a WABA e a hora; o id grande não perde precisão', async () => {
    const corpo = Buffer.from(
      '{"object":"whatsapp_business_account","entry":[{"id":"555","time":1765000000,' +
        '"changes":[{"field":"message_template_status_update","value":' +
        '{"event":"APPROVED","message_template_id":12345678901234567}}]}]}',
    );

    const resultado = await receberNotificacao({
      corpo,
      assinatura: assinar(corpo, SEGREDO),
      segredo: SEGREDO,
    });

    expect(resultado).toEqual({ enfileirados: 1 });
    expect(filas.enfileirarEntradas).toHaveBeenCalledWith([]);

    expect(filas.enfileirarStatusDeTemplates).toHaveBeenCalledWith([
      {
        wabaId: '555',
        eventoEm: HORA_DO_EVENTO,
        recebidoEm: expect.any(Number),
        value: { event: 'APPROVED', message_template_id: '12345678901234567' },
      },
    ]);
  });
});

describe('qualidade do número (S3-D04)', () => {
  /** @param {string} json */
  const receber = (json) => {
    const corpo = Buffer.from(json);

    return receberNotificacao({ corpo, assinatura: assinar(corpo, SEGREDO), segredo: SEGREDO });
  };

  it('phone_number_quality_update vira job próprio com a WABA e a hora', async () => {
    filas.enfileirarEventosDeQualidade.mockClear();

    const resultado = await receber(
      '{"object":"whatsapp_business_account","entry":[{"id":"102290129340398","time":1765000000,' +
        '"changes":[{"field":"phone_number_quality_update","value":' +
        '{"display_phone_number":"15550783881","event":"THROUGHPUT_UPGRADE",' +
        '"current_limit":"TIER_UNLIMITED"}}]}]}',
    );

    expect(resultado).toEqual({ enfileirados: 1 });

    expect(filas.enfileirarEventosDeQualidade).toHaveBeenCalledWith([
      {
        wabaId: '102290129340398',
        eventoEm: HORA_DO_EVENTO,
        recebidoEm: expect.any(Number),
        value: {
          display_phone_number: '15550783881',
          event: 'THROUGHPUT_UPGRADE',
          current_limit: 'TIER_UNLIMITED',
        },
      },
    ]);
  });

  it('value que não é objeto (null, lista, texto) não enfileira', async () => {
    filas.enfileirarEventosDeQualidade.mockClear();

    const resultado = await receber(
      '{"object":"whatsapp_business_account","entry":[{"id":"1","changes":[' +
        '{"field":"phone_number_quality_update","value":null},' +
        '{"field":"phone_number_quality_update","value":[1]},' +
        '{"field":"phone_number_quality_update","value":"RED"}]}]}',
    );

    expect(resultado).toEqual({ enfileirados: 0 });
    expect(filas.enfileirarEventosDeQualidade).not.toHaveBeenCalled();
  });

  it('assinatura inválida: 401 e nada enfileirado', async () => {
    filas.enfileirarEventosDeQualidade.mockClear();

    const corpo = Buffer.from(
      '{"object":"whatsapp_business_account","entry":[{"id":"1","changes":[' +
        '{"field":"phone_number_quality_update","value":{"display_phone_number":"5511900000000"}}]}]}',
    );

    await expect(
      receberNotificacao({ corpo, assinatura: assinar(corpo, 'outro'), segredo: SEGREDO }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.UNAUTHORIZED });

    expect(filas.enfileirarEventosDeQualidade).not.toHaveBeenCalled();
  });
});
