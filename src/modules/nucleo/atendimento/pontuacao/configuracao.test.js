import { describe, expect, it } from 'vitest';

import { assertChavesDeConfiguracao } from '#core/configuracao-tenant/registro.js';

import {
  chaveDaFaixa,
  CONFIGURACAO_DA_PONTUACAO,
  configuracaoDoValor,
  PADRAO_GENERICO,
  pontuacaoSchema,
} from './configuracao.js';
import { CONFIGURACOES_INVALIDAS, SEIS_FAIXAS } from './testes/constants.js';

const clonar = (valor) => JSON.parse(JSON.stringify(valor));
const SEM_FAIXAS_NA_CHAVE = 'faixas';
const PONTO_DE_CORTE = 'pronto_pra_fechar';

/** Troca o valor no caminho com pontos (`faixas.1.minimo`). */
function trocar(objeto, caminho, valor) {
  const passos = caminho.split('.');
  const ultimo = passos.pop();
  const alvo = passos.reduce((atual, passo) => atual[passo], objeto);

  alvo[ultimo] = valor;
}

describe('configuração da pontuação (S2-A18)', () => {
  it('a chave é válida para o registro e todo padrão por segmento passa no esquema', () => {
    expect(() =>
      assertChavesDeConfiguracao('atendimento', [CONFIGURACAO_DA_PONTUACAO]),
    ).not.toThrow();

    for (const padrao of Object.values(CONFIGURACAO_DA_PONTUACAO.padroes)) {
      expect(pontuacaoSchema.safeParse(padrao).success).toBe(true);
    }
  });

  it.each(CONFIGURACOES_INVALIDAS.map(({ nome, caminho, valor }) => [nome, caminho, valor]))(
    'recusa: %s',
    (_nome, caminho, valor) => {
      const config = clonar(PADRAO_GENERICO);

      trocar(config, caminho, valor);

      expect(pontuacaoSchema.safeParse(config).success).toBe(false);
    },
  );

  it('recusa seis faixas e aceita a lista padrão sem a chave por faixa', () => {
    const config = clonar(PADRAO_GENERICO);

    trocar(config, SEM_FAIXAS_NA_CHAVE, SEIS_FAIXAS);

    expect(pontuacaoSchema.safeParse(config).success).toBe(false);
  });

  it('aceita e deriva a chave da faixa pelo rótulo quando ela não vem', () => {
    const config = clonar(PADRAO_GENERICO);

    config.faixas = [
      { rotulo: 'Sem interesse', minimo: 0, cor: 'cinza' },
      { rotulo: 'Pronto pra fechar!', minimo: SEIS_FAIXAS[5].minimo, cor: 'verde' },
    ];

    const lido = pontuacaoSchema.parse(config);

    expect(lido.faixas.map((faixa) => faixa.chave)).toEqual(['sem_interesse', PONTO_DE_CORTE]);
    expect(lido.ativo).toBe(true);
  });

  it('chaveDaFaixa nunca começa com número', () => {
    expect(chaveDaFaixa('10 ou mais')).toBe('f_10_ou_mais');
    expect(chaveDaFaixa('Quente')).toBe('quente');
  });

  it('valor fora do esquema volta ao padrão (a nota nunca quebra uma rodada)', () => {
    expect(configuracaoDoValor({ lixo: true })).toEqual(PADRAO_GENERICO);
    expect(configuracaoDoValor(null)).toEqual(PADRAO_GENERICO);
  });
});
