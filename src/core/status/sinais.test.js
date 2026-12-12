/* eslint-disable no-magic-numbers -- contagens de fixture */
import { afterEach, describe, expect, it } from 'vitest';

import { encerrarContadores } from '#core/cache/contador-janela.js';

import { LIMIARES } from './constants.js';
import { COMPONENTE_EXTERNO, janelaDoComponente, registrarResultadoExterno } from './sinais.js';

const AGORA = new Date('2026-12-11T12:00:30Z');
const MS_POR_MINUTO = 60_000;
const antes = (minutos) => new Date(AGORA.getTime() - minutos * MS_POR_MINUTO);

describe('sinais do WhatsApp e da IA (contador por minuto)', () => {
  afterEach(async () => {
    await encerrarContadores();
  });

  it('soma sucessos e erros da janela de 15 minutos, por componente', async () => {
    await registrarResultadoExterno(COMPONENTE_EXTERNO.WHATSAPP, true, AGORA);
    await registrarResultadoExterno(COMPONENTE_EXTERNO.WHATSAPP, false, antes(1));

    await registrarResultadoExterno(
      COMPONENTE_EXTERNO.WHATSAPP,
      true,
      antes(LIMIARES.JANELA_TAXA_MINUTOS - 1),
    );

    // Fora da janela e de outro componente: não contam.
    await registrarResultadoExterno(
      COMPONENTE_EXTERNO.WHATSAPP,
      false,
      antes(LIMIARES.JANELA_TAXA_MINUTOS),
    );

    await registrarResultadoExterno(COMPONENTE_EXTERNO.IA, false, AGORA);

    expect(await janelaDoComponente(COMPONENTE_EXTERNO.WHATSAPP, AGORA)).toEqual({
      sucessos: 2,
      erros: 1,
    });

    expect(await janelaDoComponente(COMPONENTE_EXTERNO.IA, AGORA)).toEqual({
      sucessos: 0,
      erros: 1,
    });
  });
});
