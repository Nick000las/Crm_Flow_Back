import { describe, expect, it } from 'vitest';

import { HTTP_STATUS } from '#shared/constants/index.js';

import { alvoDaEsperaNoEscopo } from './lista-de-espera-pelo-link.service.js';

/**
 * S3-B01 com S3-B02: o alvo da entrada pela página sai sempre do escopo do link. O visitante não
 * escolhe unidade, não sai do escopo e, no link de um profissional, não troca de profissional.
 */
const DURACAO = 30;
const SERVICO = '00000000-0000-4000-8000-000000000001';
const OUTRO_SERVICO = '00000000-0000-4000-8000-000000000002';
const ANA = '00000000-0000-4000-8000-00000000000a';
const BIA = '00000000-0000-4000-8000-00000000000b';
const UNIDADE = '00000000-0000-4000-8000-0000000000aa';
const ESTRANHO = '00000000-0000-4000-8000-0000000000ff';

const catalogo = {
  servicos: [{ id: SERVICO, nome: 'Consulta', duracaoMinutos: DURACAO }],
  recursos: [
    { id: ANA, nome: 'Dra. Ana', tipo: 'profissional', servicoIds: [SERVICO] },
    { id: BIA, nome: 'Dra. Bia', tipo: 'profissional', servicoIds: [] },
    { id: UNIDADE, nome: 'Centro', tipo: 'unidade', servicoIds: [SERVICO] },
  ],
};
const link = (escopo, recursoId = null) => /** @type {any} */ ({ escopo, recurso_id: recursoId });

describe('alvoDaEsperaNoEscopo', () => {
  it('empresa: qualquer profissional do catálogo que atende o serviço, ou nenhum', () => {
    expect(alvoDaEsperaNoEscopo(link('empresa'), catalogo, { servicoId: SERVICO })).toEqual({
      servicoId: SERVICO,
      recursoId: null,
      unidadeId: null,
    });

    expect(
      alvoDaEsperaNoEscopo(link('empresa'), catalogo, { servicoId: SERVICO, recursoId: ANA }),
    ).toEqual({ servicoId: SERVICO, recursoId: ANA, unidadeId: null });
  });

  it('recusa serviço fora do catálogo, profissional que não atende e id estranho', () => {
    for (const corpo of [
      { servicoId: OUTRO_SERVICO },
      { servicoId: SERVICO, recursoId: BIA },
      { servicoId: SERVICO, recursoId: ESTRANHO },
    ]) {
      expect(() => alvoDaEsperaNoEscopo(link('empresa'), catalogo, corpo)).toThrow(
        expect.objectContaining({ statusCode: HTTP_STATUS.CONFLICT }),
      );
    }
  });

  it('profissional: é sempre o do link; pedir outro é recusado', () => {
    expect(
      alvoDaEsperaNoEscopo(link('profissional', ANA), catalogo, { servicoId: SERVICO }),
    ).toEqual({ servicoId: SERVICO, recursoId: ANA, unidadeId: null });

    expect(() =>
      alvoDaEsperaNoEscopo(link('profissional', ANA), catalogo, {
        servicoId: SERVICO,
        recursoId: BIA,
      }),
    ).toThrow(expect.objectContaining({ statusCode: HTTP_STATUS.CONFLICT }));
  });

  it('unidade: grava a unidade do link; a própria unidade escolhida vale como nenhuma', () => {
    expect(
      alvoDaEsperaNoEscopo(link('unidade', UNIDADE), catalogo, { servicoId: SERVICO }),
    ).toEqual({ servicoId: SERVICO, recursoId: null, unidadeId: UNIDADE });

    expect(
      alvoDaEsperaNoEscopo(link('unidade', UNIDADE), catalogo, {
        servicoId: SERVICO,
        recursoId: UNIDADE,
      }),
    ).toEqual({ servicoId: SERVICO, recursoId: null, unidadeId: UNIDADE });
  });

  it('unidade escolhida no link da empresa vira unidade, nunca profissional', () => {
    expect(
      alvoDaEsperaNoEscopo(link('empresa'), catalogo, { servicoId: SERVICO, recursoId: UNIDADE }),
    ).toEqual({ servicoId: SERVICO, recursoId: null, unidadeId: UNIDADE });
  });
});
