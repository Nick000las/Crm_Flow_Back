import { describe, expect, it } from 'vitest';

import { estimarTokens } from '#modules/nucleo/atendimento/rotinas/prompt.js';
import { custoEmCentavos } from '#modules/nucleo/atendimento/services/uso-ia.calculo.js';

import { blocoDeVendas } from './pedido.js';

/**
 * S2-AJ03 (a): o custo da extração a cada turno, medido com as peças do C6 (`custoEmCentavos` e a
 * tabela `PRECOS_IA`). A extração vai na MESMA chamada da resposta (nenhuma chamada extra): o que
 * ela soma é o trecho do prompt com a lista de campos e o pedido de "dados" (entrada, todo turno)
 * mais o objeto "dados" na resposta (saída, só no turno em que o cliente diz algo da lista).
 * Tokens estimados por 4 caracteres (a mesma régua das rotinas). Os tetos abaixo travam a
 * regressão; os números medidos estão em docs/bot/contratos.md (S2-AJ03).
 */

const MODELO = 'gpt-4o-mini';
const TURNOS_DA_CONVERSA = 12;
const TURNOS_COM_DADOS = 3;
const TETO_DE_TOKENS_DE_ENTRADA = 400;
const TETO_DE_TOKENS_DE_SAIDA = 40;
const TETO_DE_CENTAVOS_POR_CONVERSA = 0.5;

/** Um cadastro típico: nome, cidade, e-mail e o interesse com as opções do catálogo. */
const CAMPOS = [
  { chave: 'nome', rotulo: 'Nome', tipo: 'texto', opcoes: null },
  { chave: 'cidade', rotulo: 'Cidade', tipo: 'texto', opcoes: null },
  { chave: 'email', rotulo: 'E-mail', tipo: 'email', opcoes: null },
  {
    chave: 'interesse',
    rotulo: 'Interesse',
    tipo: 'selecao',
    opcoes: [
      { chave: 'kit_basico', rotulo: 'Kit básico' },
      { chave: 'kit_pro', rotulo: 'Kit pro' },
      { chave: 'sob_medida', rotulo: 'Sob medida' },
    ],
  },
];
const PESSOA = { campos: { nome: '+55 11 98765-4321' } };
const DADOS = JSON.stringify({
  dados: { nome: 'Joana Lima', cidade: 'Itu', interesse: 'kit_pro' },
});

/** O que a extração soma ao prompt de cada turno (o bloco com e sem campos marcados). */
const tokensDeEntrada = () =>
  estimarTokens(blocoDeVendas({ campos: CAMPOS, pessoa: PESSOA })) -
  estimarTokens(blocoDeVendas({ campos: [], pessoa: PESSOA }));

describe('custo da extração a cada turno (S2-AJ03, medido no C6)', () => {
  it('soma poucos tokens por turno e nenhuma chamada a mais', () => {
    const entrada = tokensDeEntrada();
    const saida = estimarTokens(DADOS);

    expect(entrada).toBeGreaterThan(0);
    expect(entrada).toBeLessThanOrEqual(TETO_DE_TOKENS_DE_ENTRADA);
    expect(saida).toBeLessThanOrEqual(TETO_DE_TOKENS_DE_SAIDA);
  });

  it('por conversa, fica abaixo de meio centavo de real no modelo de produção', () => {
    const centavos = custoEmCentavos({
      modelo: MODELO,
      tokensEntrada: tokensDeEntrada() * TURNOS_DA_CONVERSA,
      tokensSaida: estimarTokens(DADOS) * TURNOS_COM_DADOS,
    });

    expect(centavos).not.toBeNull();
    expect(centavos).toBeLessThan(TETO_DE_CENTAVOS_POR_CONVERSA);
  });
});
