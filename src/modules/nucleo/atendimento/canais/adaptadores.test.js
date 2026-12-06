import { describe, expect, it, vi } from 'vitest';

import { criarRegistroDeAdaptadores, obterAdaptador, tiposComAdaptador } from './adaptadores.js';
import { ErroDoCanal } from './erro-do-canal.js';
import { adaptadorWhatsApp } from './whatsapp.canal.js';

vi.mock('../adapters/canais.repository.js', () => ({ buscarCanalParaEnvio: vi.fn() }));

/** Adaptador falso de outro tipo, como o do Bloco H. */
function adaptadorFalso(extras = {}) {
  return {
    tipo: 'whatsapp_nao_oficial',
    capacidades: {
      templates: false,
      janela24h: false,
      botoes: false,
      listas: false,
      digitando: true,
      statusEntrega: false,
      midiaSaida: true,
    },
    limites: {},
    validar: vi.fn(),
    enviar: vi.fn(async () => ({ externalId: 'falso-1' })),
    marcarComoLida: vi.fn(),
    indicarDigitando: vi.fn(),
    ...extras,
  };
}

describe('registro de adaptadores', () => {
  it('whatsapp tem o adaptador oficial', () => {
    expect(obterAdaptador('whatsapp')).toBe(adaptadorWhatsApp);
    expect(tiposComAdaptador()).toEqual(['whatsapp']);
  });

  it.each([['instagram'], [undefined], [null], ['']])(
    'tipo sem adaptador (%s) → canal_nao_suportado',
    (tipo) => {
      let erro;

      try {
        obterAdaptador(tipo);
      } catch (e) {
        erro = e;
      }

      expect(erro).toBeInstanceOf(ErroDoCanal);
      expect(erro).toMatchObject({ codigo: 'canal_nao_suportado', classe: 'definitivo' });
    },
  );

  it('um segundo adaptador entra sem mudar quem pede (Bloco H)', async () => {
    const falso = adaptadorFalso();
    const registro = criarRegistroDeAdaptadores([adaptadorWhatsApp, falso]);

    expect(registro.obterAdaptador('whatsapp')).toBe(adaptadorWhatsApp);
    expect(registro.obterAdaptador('whatsapp_nao_oficial')).toBe(falso);

    await expect(
      registro.obterAdaptador('whatsapp_nao_oficial').enviar(/** @type {any} */ ({})),
    ).resolves.toEqual({ externalId: 'falso-1' });
  });

  it('recusa tipo repetido e adaptador sem a forma do C9', () => {
    expect(() => criarRegistroDeAdaptadores([adaptadorWhatsApp, adaptadorWhatsApp])).toThrow(
      /repetido/,
    );

    expect(() => criarRegistroDeAdaptadores([adaptadorFalso({ enviar: undefined })])).toThrow(
      /enviar/,
    );

    expect(() =>
      criarRegistroDeAdaptadores([adaptadorFalso({ capacidades: { templates: true } })]),
    ).toThrow(/capacidade/);

    expect(() => criarRegistroDeAdaptadores([adaptadorFalso({ limites: null })])).toThrow(
      /limites/,
    );

    expect(() => criarRegistroDeAdaptadores([adaptadorFalso({ tipo: '' })])).toThrow(/tipo/);
  });
});
