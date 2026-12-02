import { describe, expect, it } from 'vitest';

import { provedorDoAmbiente } from './s3.js';

const CONFIG = {
  STORAGE_ENDPOINT: 'https://s3.exemplo.test',
  STORAGE_REGION: 'us-west-004',
  STORAGE_BUCKET: 'bucket-privado',
  STORAGE_KEY_ID: 'id-da-chave',
  STORAGE_APP_KEY: 'segredo-da-chave',
};
const TTL = 120;

describe('provedor S3 pelo ambiente', () => {
  it('sem as cinco STORAGE_*, não há provedor', () => {
    expect(provedorDoAmbiente({})).toBeNull();
    expect(provedorDoAmbiente({ ...CONFIG, STORAGE_APP_KEY: undefined })).toBeNull();
  });

  it('com elas, assina a leitura (sem rede) com validade, tipo e disposição', async () => {
    const provedor = provedorDoAmbiente({ ...CONFIG, STORAGE_FORCE_PATH_STYLE: true });
    const url = new URL(
      await /** @type {NonNullable<typeof provedor>} */ (provedor).urlDeLeitura({
        chave: 'tenant/atendimento/arquivo',
        ttlSegundos: TTL,
        mime: 'application/pdf',
        disposicao: 'attachment; filename="arquivo.pdf"',
      }),
    );

    expect(url.pathname).toBe('/bucket-privado/tenant/atendimento/arquivo');
    expect(url.searchParams.get('X-Amz-Expires')).toBe(String(TTL));
    expect(url.searchParams.get('response-content-type')).toBe('application/pdf');

    expect(url.searchParams.get('response-content-disposition')).toBe(
      'attachment; filename="arquivo.pdf"',
    );

    expect(url.toString()).not.toContain('segredo-da-chave');
  });
});
