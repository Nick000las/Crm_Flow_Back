import { describe, expect, it } from 'vitest';

import { ANONIMIZACAO_PENDENTE } from './constants.js';
import { codigoDoErro, contagensDoGancho, deveAvisar, esperaDepoisDaFalha } from './regras.js';

const MINUTO = 60;
const HORAS_DEPOIS_DO_AVISO = 6;
const MINUTOS_POR_HORA = 60;
const SEIS_HORAS = HORAS_DEPOIS_DO_AVISO * MINUTOS_POR_HORA * MINUTO;
/** A tabela de esperas aprovada pelo dono (B8), em minutos, da 1ª à 5ª falha. */
const UM_MIN = 1;
const CINCO_MIN = 5;
const QUINZE_MIN = 15;
const SESSENTA_MIN = 60;
const DUZENTOS_E_QUARENTA_MIN = 240;
const TABELA_DO_DONO = Object.freeze([
  UM_MIN,
  CINCO_MIN,
  QUINZE_MIN,
  SESSENTA_MIN,
  DUZENTOS_E_QUARENTA_MIN,
]);
const SEXTA_FALHA = TABELA_DO_DONO.length + 1;
const MUITAS_FALHAS = 50;
const NEGATIVO = -3;
const DOBRO = 2;
const TRES = 3;
const FRACAO = 1.5;

describe('esperaDepoisDaFalha', () => {
  it('segue a tabela do dono: 1, 5, 15, 60 e 240 min', () => {
    const esperas = TABELA_DO_DONO.map((_, indice) => esperaDepoisDaFalha(indice + 1));

    expect(esperas).toEqual(TABELA_DO_DONO.map((minutos) => minutos * MINUTO));
  });

  it('depois da 5ª falha, a cada 6 h, para sempre', () => {
    expect(esperaDepoisDaFalha(SEXTA_FALHA)).toBe(SEIS_HORAS);
    expect(esperaDepoisDaFalha(MUITAS_FALHAS)).toBe(SEIS_HORAS);
  });

  it('entrada fora do esperado não quebra: vale a primeira espera', () => {
    expect(esperaDepoisDaFalha(0)).toBe(MINUTO);
    expect(esperaDepoisDaFalha(NEGATIVO)).toBe(MINUTO);
  });
});

describe('deveAvisar', () => {
  it('avisa só na falha que alcança o limite e só uma vez', () => {
    const limite = ANONIMIZACAO_PENDENTE.FALHAS_ATE_O_AVISO;

    expect(limite).toBe(TABELA_DO_DONO.length);
    expect(deveAvisar(limite - 1, false)).toBe(false);
    expect(deveAvisar(limite, false)).toBe(true);
    expect(deveAvisar(limite, true)).toBe(false);
    // Pendência antiga que ainda não foi avisada (ex.: o aviso falhou): avisa.
    expect(deveAvisar(limite + 1, false)).toBe(true);
    expect(deveAvisar(limite + 1, true)).toBe(false);
  });
});

describe('codigoDoErro', () => {
  it('usa `code`, senão `name`, nunca a mensagem', () => {
    expect(codigoDoErro(Object.assign(new Error('Maria 11 99999-0000'), { code: 'P2002' }))).toBe(
      'P2002',
    );

    expect(codigoDoErro(new TypeError('dado pessoal aqui'))).toBe('TypeError');
    expect(codigoDoErro(null)).toBe('ERRO_DESCONHECIDO');
    expect(codigoDoErro('texto solto')).toBe('ERRO_DESCONHECIDO');
  });

  it('corta no tamanho da coluna', () => {
    const longo = 'X'.repeat(ANONIMIZACAO_PENDENTE.MAX_CODIGO_ERRO * DOBRO);

    expect(codigoDoErro({ code: longo })).toHaveLength(ANONIMIZACAO_PENDENTE.MAX_CODIGO_ERRO);
  });
});

describe('contagensDoGancho', () => {
  it('fica só com as contagens inteiras e não negativas', () => {
    expect(
      contagensDoGancho({
        afetados: { mensagens: TRES, conversas: 0, nome: 'Maria', negativa: -1, fracao: FRACAO },
      }),
    ).toEqual({ mensagens: TRES, conversas: 0 });
  });

  it('resposta fora do contrato dá null', () => {
    expect(contagensDoGancho(undefined)).toBeNull();
    expect(contagensDoGancho({})).toBeNull();
    expect(contagensDoGancho({ afetados: [1, DOBRO] })).toBeNull();
    expect(contagensDoGancho({ afetados: 'tudo' })).toBeNull();
  });
});
