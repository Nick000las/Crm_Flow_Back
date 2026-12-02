import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { setTimeout as esperar } from 'node:timers/promises';

import { describe, expect, it } from 'vitest';

import { loadEnv } from '#core/config/env.js';

import { DISPOSICOES } from './constants.js';
import { provedorDoAmbiente } from './provedores/s3.js';
import { amostra } from './testing/amostras.js';

/**
 * Fumaça contra o provedor de verdade (item 5 do aceite do C5): manual, para o
 * dono rodar com o bucket do B2. Só roda com `STORAGE_SMOKE=1` e as cinco
 * `STORAGE_*` reais no ambiente; sem isso, é pulado.
 *
 *   STORAGE_SMOKE=1 npx vitest run src/core/armazenamento/armazenamento.smoke.test.js
 *
 * Envia um PNG pequeno com chave de teste, lê pela URL assinada (conferindo o
 * Content-Type gravado), espera a URL curta vencer, apaga e confere que sumiu.
 */
const config = process.env.STORAGE_SMOKE === '1' ? loadEnv() : null;
const provedor = config ? provedorDoAmbiente(config) : null;
const rodar = provedor ? describe : describe.skip;

const TIMEOUT_MS = 60_000;
const TTL_CURTO_S = 2;
const FOLGA_MS = 3_000;
const MS_POR_SEGUNDO = 1000;
const HTTP_OK = 200;

rodar('Armazenamento: fumaça no provedor real (STORAGE_SMOKE=1)', { timeout: TIMEOUT_MS }, () => {
  const chave = `smoke/atendimento/${randomUUID()}`;
  const corpo = amostra('image/png');
  const provedorReal = /** @type {NonNullable<typeof provedor>} */ (provedor);

  it('envia, lê pela URL assinada, a URL expira e o apagar remove', async () => {
    await provedorReal.enviar({ chave, mime: 'image/png', corpo, tamanho: corpo.length });

    const url = await provedorReal.urlDeLeitura({
      chave,
      ttlSegundos: TTL_CURTO_S,
      mime: 'image/png',
      disposicao: DISPOSICOES.INLINE,
    });
    const leitura = await globalThis.fetch(url);

    expect(leitura.status).toBe(HTTP_OK);
    expect(leitura.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await leitura.arrayBuffer()).equals(corpo)).toBe(true);

    await esperar(TTL_CURTO_S * MS_POR_SEGUNDO + FOLGA_MS);
    expect((await globalThis.fetch(url)).status).not.toBe(HTTP_OK);

    await provedorReal.apagar({ chave });

    const depois = await provedorReal.urlDeLeitura({
      chave,
      ttlSegundos: TTL_CURTO_S,
      mime: 'image/png',
      disposicao: DISPOSICOES.INLINE,
    });

    expect((await globalThis.fetch(depois)).status).not.toBe(HTTP_OK);
  });
});
