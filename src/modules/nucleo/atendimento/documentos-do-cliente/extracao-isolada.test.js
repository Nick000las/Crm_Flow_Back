/* eslint-disable no-magic-numbers -- prazos, tetos e contagens dos casos de teste */
import { Buffer } from 'node:buffer';

import { describe, expect, it } from 'vitest';

import { pdfCifrado, pdfDeTeste } from '../conhecimento/documentos/testing/amostras.js';
import { LIMITES_DA_LEITURA_DE_DOCUMENTO as LIMITES } from './constants.js';
import { extrairPdfIsolado } from './extracao-isolada.js';

const PAGINAS_ENORMES = 301;

describe('extrairPdfIsolado (thread real)', () => {
  it('PDF normal: texto e páginas', async () => {
    const extracao = await extrairPdfIsolado(pdfDeTeste(['Pedido 10', 'Total 50 reais']));

    expect(extracao).toMatchObject({ paginas: 2 });
    expect(extracao.texto).toMatch(/Pedido 10[\s\S]*Total 50 reais/u);
  });

  it.each([
    ['com senha', pdfCifrado(), 'protegido_por_senha'],
    ['corrompido', Buffer.from('%PDF-1.7 lixo'), 'arquivo_corrompido'],
    ['escaneado (sem texto)', pdfDeTeste(['']), 'sem_texto'],
    [
      'páginas demais',
      pdfDeTeste(Array.from({ length: LIMITES.PAGINAS + 1 }, () => 'x')),
      'documento_grande_demais',
    ],
    [
      'páginas acima do teto do extrator',
      pdfDeTeste(Array.from({ length: PAGINAS_ENORMES }, () => 'x')),
      'documento_grande_demais',
    ],
  ])('%s', async (_caso, pdf, motivo) => {
    expect(await extrairPdfIsolado(pdf)).toEqual({ motivo });
  });

  it('passou do prazo: desiste e encerra a thread', async () => {
    expect(await extrairPdfIsolado(pdfDeTeste(['x']), { prazoMs: 1 })).toEqual({
      motivo: 'documento_grande_demais',
    });
  });
});
