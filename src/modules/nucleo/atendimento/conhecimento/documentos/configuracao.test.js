import { describe, expect, it } from 'vitest';

import {
  dataDeCalendario,
  dataDeCalendarioValida,
  diferencasDaConfiguracao,
  situacaoDeUso,
  validoAteDaData,
} from './configuracao.js';

describe('validade de documento (S2-C05)', () => {
  it('aceita só data de calendário real no formato AAAA-MM-DD', () => {
    expect(dataDeCalendarioValida('2026-12-31')).toBe(true);
    expect(dataDeCalendarioValida('2024-02-29')).toBe(true);
    expect(dataDeCalendarioValida('2026-02-29')).toBe(false);
    expect(dataDeCalendarioValida('2026-13-01')).toBe(false);
    expect(dataDeCalendarioValida('31/12/2026')).toBe(false);
    expect(dataDeCalendarioValida('1999-12-31')).toBe(false);
    expect(dataDeCalendarioValida('2101-01-01')).toBe(false);
    expect(dataDeCalendarioValida(null)).toBe(false);
  });

  it('vence no fim do dia informado, no fuso do produto', () => {
    const fim = validoAteDaData('2026-12-31');

    expect(fim.toISOString()).toBe('2027-01-01T02:59:59.999Z');
    expect(dataDeCalendario(fim)).toBe('2026-12-31');
    expect(validoAteDaData(null)).toBeNull();
  });

  it('devolve a data de calendário do instante no fuso do dia, não em UTC', () => {
    expect(dataDeCalendario(new Date('2026-12-01T02:30:00.000Z'))).toBe('2026-11-30');
    expect(dataDeCalendario(null)).toBeNull();
  });

  it('situação: arquivado tem prioridade; vencido quando a validade já passou', () => {
    const agora = new Date('2026-06-01T12:00:00.000Z');

    expect(
      situacaoDeUso({ arquivadoEm: new Date(), validoAte: new Date('2020-01-01') }, agora),
    ).toBe('arquivado');

    expect(
      situacaoDeUso({ arquivadoEm: null, validoAte: new Date('2026-05-31T23:00:00Z') }, agora),
    ).toBe('vencido');

    expect(
      situacaoDeUso({ arquivadoEm: null, validoAte: new Date('2026-12-31T23:00:00Z') }, agora),
    ).toBe('vigente');

    expect(situacaoDeUso({ arquivadoEm: null, validoAte: null }, agora)).toBe('vigente');
  });
});

describe('diferencas da configuracao (auditoria)', () => {
  const atual = { validoAte: null, arquivadoEm: null, categoria: null };

  it('sem mudança, nenhuma linha (categoria nula conta como geral)', () => {
    expect(
      diferencasDaConfiguracao(atual, { validoAte: null, arquivado: false, categoria: 'geral' }),
    ).toEqual([]);
  });

  it('uma linha por campo que mudou, com antes e depois legíveis', () => {
    expect(
      diferencasDaConfiguracao(atual, {
        validoAte: '2026-12-31',
        arquivado: true,
        categoria: 'faq',
      }),
    ).toEqual([
      { campo: 'validade', antes: null, depois: '2026-12-31' },
      { campo: 'arquivamento', antes: 'ativo', depois: 'arquivado' },
      { campo: 'categoria', antes: 'geral', depois: 'faq' },
    ]);
  });

  it('reativar e tirar a validade também são auditados', () => {
    const arquivado = {
      validoAte: new Date('2026-12-31T23:59:59.999-03:00'),
      arquivadoEm: new Date(),
      categoria: 'politica',
    };

    expect(
      diferencasDaConfiguracao(arquivado, {
        validoAte: null,
        arquivado: false,
        categoria: 'politica',
      }),
    ).toEqual([
      { campo: 'validade', antes: '2026-12-31', depois: null },
      { campo: 'arquivamento', antes: 'arquivado', depois: 'ativo' },
    ]);
  });
});
