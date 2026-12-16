/**
 * @file Testes da trava de ligar o bot (S2-AJ10 e S2-AJ11), parte pura: bloqueio na conferência ou
 * caso de ouro reprovado recusam com 409 e a lista; aviso e caso do dono reprovado não barram.
 */
import { describe, expect, it } from 'vitest';

import { HTTP_STATUS } from '#shared/constants/index.js';

import { CODIGOS_DA_CONFERENCIA, SEVERIDADES } from '../conferencia/constants.js';
import { exigirQueOBotPossaLigar } from './conferencia.service.js';

const BLOQUEIO = { chave: 'r1:x', severidade: SEVERIDADES.BLOQUEIA, titulo: 'Bloqueia' };
const AVISO = { chave: 'r2:y', severidade: SEVERIDADES.AVISA, titulo: 'Avisa' };

const conferencia = (inconsistencias) => ({
  inconsistencias,
  bloqueios: inconsistencias.filter((item) => item.severidade === SEVERIDADES.BLOQUEIA).length,
  avisos: inconsistencias.filter((item) => item.severidade === SEVERIDADES.AVISA).length,
});

const OURO_REPROVADO = {
  casoId: 'ouro-1',
  titulo: 'Esquece o nome',
  ouro: true,
  aprovado: false,
  falhas: [{ motivo: 'Não usou o nome' }],
};

function erroDe(funcao) {
  try {
    funcao();
  } catch (erro) {
    return erro;
  }

  return null;
}

describe('exigirQueOBotPossaLigar', () => {
  it('sem bloqueio e sem ouro reprovado: liga (aviso e caso do dono reprovado não barram)', () => {
    const doDono = { casoId: 'c1', ouro: false, aprovado: false, falhas: [] };

    expect(() => exigirQueOBotPossaLigar(conferencia([AVISO]), [doDono])).not.toThrow();
    expect(() => exigirQueOBotPossaLigar(conferencia([]), null)).not.toThrow();
  });

  it('bloqueio na conferência: 409 BOT_NAO_PODE_LIGAR só com os bloqueios', () => {
    const erro = erroDe(() => exigirQueOBotPossaLigar(conferencia([BLOQUEIO, AVISO]), []));

    expect(erro).toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
      details: {
        codigo: CODIGOS_DA_CONFERENCIA.BOT_NAO_PODE_LIGAR,
        bloqueios: 1,
        inconsistencias: [BLOQUEIO],
        casosDeOuroReprovados: [],
      },
    });
  });

  it('caso de ouro reprovado na última execução: 409 com o caso e o motivo', () => {
    const erro = erroDe(() => exigirQueOBotPossaLigar(conferencia([]), [OURO_REPROVADO]));

    expect(erro.message).toContain('caso(s) de ouro');

    expect(erro.details).toMatchObject({
      codigo: CODIGOS_DA_CONFERENCIA.BOT_NAO_PODE_LIGAR,
      bloqueios: 0,
      casosDeOuroReprovados: [
        { casoId: 'ouro-1', titulo: 'Esquece o nome', ouro: true, motivos: ['Não usou o nome'] },
      ],
    });
  });
});
