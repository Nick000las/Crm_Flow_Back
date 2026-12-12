import { describe, expect, it } from 'vitest';

import { calcularPontuacao, diasSemResposta, faixaDoScore, SINAIS_VAZIOS } from './calculo.js';
import { MS_POR_DIA, PADROES_DA_PONTUACAO } from './constants.js';
import { CASOS_DO_CALCULO, DIAS_SEM_RESPOSTA, FAIXAS_E_NOTAS } from './testes/constants.js';

const { PADRAO_GENERICO, PADRAO_TATUAGEM } = PADROES_DA_PONTUACAO;
const AGORA = new Date('2026-03-10T12:00:00.000Z');
const NOTA_MAXIMA = 100;
const SEIS_DIAS = 6;
const DEZ_DIAS = 10;
const TRES_DADOS = 3;
const CINCO_DIAS = 5;
const MUITAS_MENSAGENS = 50;
const QUATRO_MENSAGENS = 4;
const DEZ_PONTOS = 10;
const TRINTA_PONTOS = 30;
const TRINTA_E_CINCO = 35;
const BASE_NEGATIVA = -50;
const SEM_PESO = 0;
const PERGUNTOU_PRECO = 12;
const PEDIU_ORCAMENTO = 20;
const SEM_RESPOSTA_10_DIAS = -30;
const SEM_RESPOSTA_5_DIAS = -20;
const MAXIMO_DA_EXPLICACAO = 5;
const MINIMO_DA_EXPLICACAO = 3;
const DIAS_NO_HISTORICO = 40;

/** O instante de `dias` dias antes de `AGORA`. */
const haDias = (dias, referencia = AGORA) =>
  new Date(referencia.getTime() - dias * MS_POR_DIA).toISOString();

/** Os sinais de um caso da tabela: `diasSemResposta` vira a data da última resposta. */
const sinaisDoCaso = ({ diasSemResposta: dias, ...resto }) => ({
  ...SINAIS_VAZIOS,
  ...resto,
  ...(dias === undefined ? {} : { ultimaRespostaDoClienteEm: haDias(dias) }),
});

const pontosDe = (resultado, sinal) =>
  resultado.parcelas.find((parcela) => parcela.sinal === sinal)?.pontos;

describe('pontuação do lead: sinais e pesos viram a nota', () => {
  it.each(CASOS_DO_CALCULO.map((caso) => [caso.nome, caso.sinais, caso.esperado]))(
    '%s',
    (_nome, sinais, esperado) => {
      expect(calcularPontuacao(sinaisDoCaso(sinais), PADRAO_GENERICO, AGORA).score).toBe(esperado);
    },
  );

  it('é determinística: a mesma entrada dá a mesma nota e a mesma explicação', () => {
    const entrada = sinaisDoCaso({
      pediuOrcamento: true,
      perguntouPreco: true,
      mensagensDoCliente: QUATRO_MENSAGENS,
      diasSemResposta: 1,
    });

    expect(calcularPontuacao(entrada, PADRAO_GENERICO, AGORA)).toEqual(
      calcularPontuacao(entrada, PADRAO_GENERICO, AGORA),
    );
  });

  it('presa entre 0 e 100', () => {
    const tudo = sinaisDoCaso({
      perguntouPreco: true,
      pediuOrcamento: true,
      pediuAgendamento: true,
      respondeuRapido: true,
      origem: 'anuncio',
      mensagensDoCliente: MUITAS_MENSAGENS,
      intencao: 'compra',
      campos: { preenchidos: CINCO_DIAS, total: CINCO_DIAS },
      diasSemResposta: 0,
    });
    const pesada = {
      ...PADRAO_GENERICO,
      pesos: { ...PADRAO_GENERICO.pesos, base: BASE_NEGATIVA },
    };
    const pessimo = sinaisDoCaso({
      objecao: true,
      intencao: 'cancelamento',
      diasSemResposta: DIAS_NO_HISTORICO,
    });

    expect(calcularPontuacao(tudo, PADRAO_GENERICO, AGORA).score).toBe(NOTA_MAXIMA);
    expect(calcularPontuacao(pessimo, pesada, AGORA).score).toBe(SEM_PESO);
    expect(calcularPontuacao(pessimo, PADRAO_GENERICO, AGORA).score).toBe(SEM_PESO);
  });

  it('os pesos do tenant mandam (tatuagem pesa mais o orçamento)', () => {
    const pediu = sinaisDoCaso({ pediuOrcamento: true });

    expect(calcularPontuacao(pediu, PADRAO_TATUAGEM, AGORA).score).toBe(TRINTA_E_CINCO);
    expect(calcularPontuacao(pediu, PADRAO_GENERICO, AGORA).score).toBe(TRINTA_PONTOS);

    const zerado = {
      ...PADRAO_GENERICO,
      pesos: { ...PADRAO_GENERICO.pesos, pediuOrcamento: SEM_PESO },
    };

    expect(calcularPontuacao(pediu, zerado, AGORA).score).toBe(DEZ_PONTOS);
    expect(pontosDe(calcularPontuacao(pediu, zerado, AGORA), 'pediuOrcamento')).toBeUndefined();
  });

  it('o tempo sem resposta cai por degraus e a explicação diz em português', () => {
    const entrada = sinaisDoCaso({ mensagensDoCliente: 1, diasSemResposta: CINCO_DIAS });
    const resultado = calcularPontuacao(entrada, PADRAO_GENERICO, AGORA);
    const noFuturo = new Date(AGORA.getTime() + SEIS_DIAS * MS_POR_DIA);

    expect(resultado.explicacao).toContainEqual({
      sinal: 'semResposta',
      rotulo: 'Sem resposta há 5 dias',
      pontos: SEM_RESPOSTA_5_DIAS,
    });

    expect(pontosDe(calcularPontuacao(entrada, PADRAO_GENERICO, noFuturo), 'semResposta')).toBe(
      SEM_RESPOSTA_10_DIAS,
    );

    expect(DEZ_DIAS).toBeGreaterThan(CINCO_DIAS);
  });

  it('a explicação traz os que mais pesaram, no máximo 5, com o sinal dos pontos', () => {
    const entrada = sinaisDoCaso({
      perguntouPreco: true,
      pediuOrcamento: true,
      pediuAgendamento: true,
      respondeuRapido: true,
      origem: 'anuncio',
      mensagensDoCliente: CINCO_DIAS,
      intencao: 'compra',
      objecao: true,
      campos: { preenchidos: TRES_DADOS, total: TRES_DADOS },
      diasSemResposta: SEIS_DIAS,
    });
    const { explicacao, parcelas } = calcularPontuacao(entrada, PADRAO_GENERICO, AGORA);
    const valores = explicacao.map((linha) => Math.abs(linha.pontos));

    expect(explicacao).toHaveLength(MAXIMO_DA_EXPLICACAO);
    expect(valores).toEqual([...valores].sort((a, b) => b - a));
    expect(parcelas.length).toBeGreaterThan(MAXIMO_DA_EXPLICACAO);
    expect(explicacao[0]).toMatchObject({ sinal: 'pediuOrcamento', pontos: PEDIU_ORCAMENTO });
    expect(explicacao[0].rotulo).toBe('Pediu orçamento');
    expect(MINIMO_DA_EXPLICACAO).toBeLessThanOrEqual(explicacao.length);
  });

  it('com poucos sinais, a explicação é só o que existe (e vazia sem nenhum)', () => {
    expect(calcularPontuacao(sinaisDoCaso({}), PADRAO_GENERICO, AGORA).explicacao).toEqual([]);

    expect(
      calcularPontuacao(sinaisDoCaso({ perguntouPreco: true }), PADRAO_GENERICO, AGORA).explicacao,
    ).toEqual([{ sinal: 'perguntouPreco', rotulo: 'Perguntou o preço', pontos: PERGUNTOU_PRECO }]);
  });
});

describe('dias sem resposta e faixas', () => {
  it.each(
    DIAS_SEM_RESPOSTA.map(({ ultima, dias }) => [
      typeof ultima === 'number' ? haDias(ultima) : ultima,
      dias,
    ]),
  )('dias desde %s = %s', (ultima, esperado) => {
    expect(diasSemResposta(ultima, AGORA)).toBe(esperado);
  });

  it('data no futuro não dá dia negativo', () => {
    expect(diasSemResposta(haDias(-1), AGORA)).toBe(SEM_PESO);
  });

  it.each(FAIXAS_E_NOTAS.map(({ score, chave }) => [score, chave]))(
    'a nota %s cai na faixa %s',
    (score, chave) => {
      expect(faixaDoScore(score, PADRAO_GENERICO.faixas).chave).toBe(chave);
    },
  );

  it('sem faixas não há faixa', () => {
    expect(faixaDoScore(DEZ_PONTOS, [])).toBeNull();
  });
});
