/**
 * S2-G09: a chave do comportamento do bot nasce toda desligada, valida os limites e, fora do
 * esquema, volta ao padrão (nunca liga nada sem querer).
 */
import { describe, expect, it } from 'vitest';

import { assertChavesDeConfiguracao } from '#core/configuracao-tenant/registro.js';

import {
  comportamentoDoValor,
  comportamentoSchema,
  CONFIGURACAO_DO_COMPORTAMENTO,
  PADRAO_DO_COMPORTAMENTO,
  textoDoAindaEstaAi,
} from './configuracao.js';
import { AINDA_ESTA_AI } from './constants.js';

const ligado = {
  irritacaoVaiParaHumano: true,
  responderCitando: true,
  dividirRespostaLonga: true,
  aindaEstaAi: {
    ligado: true,
    minutos: AINDA_ESTA_AI.MINUTOS_PADRAO + AINDA_ESTA_AI.MINUTOS_MIN,
    texto: 'Ainda por aí?',
  },
};

describe('configuração do comportamento do bot', () => {
  it('a chave segue o contrato do core e o padrão é tudo desligado', () => {
    expect(() =>
      assertChavesDeConfiguracao('atendimento', [CONFIGURACAO_DO_COMPORTAMENTO]),
    ).not.toThrow();

    expect(PADRAO_DO_COMPORTAMENTO).toEqual({
      irritacaoVaiParaHumano: false,
      responderCitando: false,
      dividirRespostaLonga: false,
      aindaEstaAi: { ligado: false, minutos: AINDA_ESTA_AI.MINUTOS_PADRAO, texto: '' },
    });

    expect(comportamentoSchema.safeParse(PADRAO_DO_COMPORTAMENTO).success).toBe(true);
  });

  it('valida os minutos (dentro da janela) e o texto', () => {
    const com = (aindaEstaAi) => ({
      ...ligado,
      aindaEstaAi: { ...ligado.aindaEstaAi, ...aindaEstaAi },
    });

    expect(comportamentoSchema.safeParse(ligado).success).toBe(true);

    expect(
      comportamentoSchema.safeParse(com({ minutos: AINDA_ESTA_AI.MINUTOS_MIN - 1 })).success,
    ).toBe(false);

    expect(
      comportamentoSchema.safeParse(com({ minutos: AINDA_ESTA_AI.MINUTOS_MAX + 1 })).success,
    ).toBe(false);

    expect(
      comportamentoSchema.safeParse(com({ texto: 'x'.repeat(AINDA_ESTA_AI.TEXTO_MAX + 1) }))
        .success,
    ).toBe(false);

    expect(comportamentoSchema.safeParse({ ...ligado, extra: true }).success).toBe(false);
  });

  it('valor fora do esquema: o padrão', () => {
    expect(comportamentoDoValor({ irritacaoVaiParaHumano: 'sim' })).toBe(PADRAO_DO_COMPORTAMENTO);
    expect(comportamentoDoValor(ligado)).toEqual(ligado);
  });

  it('texto vazio: o padrão', () => {
    expect(textoDoAindaEstaAi(PADRAO_DO_COMPORTAMENTO)).toBe(AINDA_ESTA_AI.TEXTO_PADRAO);
    expect(textoDoAindaEstaAi(ligado)).toBe('Ainda por aí?');
  });
});
