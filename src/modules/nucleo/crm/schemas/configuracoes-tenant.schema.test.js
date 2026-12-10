import { describe, expect, it } from 'vitest';

import { MODELOS_FUNIL_PADRAO, PIPELINES } from '../constants.js';
import {
  CONFIGURACOES_DO_CRM,
  limiteFunisSchema,
  modelosFunilSchema,
} from './configuracoes-tenant.schema.js';

const LIMITE_ACIMA_DO_TETO = 101;
const PROBABILIDADE_ERRADA = 50;
const DIAS = 3;
const FRACAO = 1.5;

const modeloBase = () => JSON.parse(JSON.stringify(MODELOS_FUNIL_PADRAO[0]));

/** @param {unknown} valor */
const mensagens = (valor) =>
  modelosFunilSchema.safeParse(valor).error?.issues.map((issue) => issue.message) ?? [];

describe('chaves de configuração do CRM (S2-A18)', () => {
  it('o padrão do limite é a constante atual do CRM', () => {
    const limite = CONFIGURACOES_DO_CRM.find((chave) => chave.id === 'crm.funis.limite');

    expect(limite?.padroes).toEqual({ generico: PIPELINES.LIMITE_POR_TENANT });
  });

  it('os modelos de fábrica passam no esquema e trazem os do S2-008', () => {
    expect(modelosFunilSchema.safeParse(MODELOS_FUNIL_PADRAO).success).toBe(true);

    expect(MODELOS_FUNIL_PADRAO.map((modelo) => modelo.nome)).toEqual([
      'Vendas simples',
      'Clínica com agendamento',
      'Serviço com orçamento',
      'Pós-venda',
      'Em branco',
    ]);

    const clinica = MODELOS_FUNIL_PADRAO.find((modelo) => modelo.id === 'clinica_agendamento');

    expect(clinica?.etapas.map((etapa) => etapa.nome)).toEqual([
      'Novo contato',
      'Qualificado',
      'Consulta agendada',
      'Compareceu',
      'Fechou tratamento',
      'Perdido',
    ]);

    const servico = MODELOS_FUNIL_PADRAO.find((modelo) => modelo.id === 'servico_orcamento');

    expect(servico?.etapas.map((etapa) => etapa.nome)).toEqual([
      'Novo',
      'Orçamento enviado',
      'Negociação',
      'Fechado',
      'Perdido',
    ]);

    expect(MODELOS_FUNIL_PADRAO.find((modelo) => modelo.id === 'pos_venda')?.tipo).toBe(
      'atendimento',
    );
  });

  it.each([0, FRACAO, LIMITE_ACIMA_DO_TETO, '5'])('limite %s é recusado', (valor) => {
    expect(limiteFunisSchema.safeParse(valor).success).toBe(false);
  });

  it('etapa de ganho com probabilidade diferente de 100 é recusada', () => {
    const modelo = modeloBase();
    const ganho = modelo.etapas.find((etapa) => etapa.categoria === 'ganho');

    ganho.probabilidade = PROBABILIDADE_ERRADA;

    expect(mensagens([modelo])).toContain('Etapa de ganho tem sempre 100% de probabilidade');
  });

  it('etapa fechada não esfria', () => {
    const modelo = modeloBase();
    const perdido = modelo.etapas.find((etapa) => etapa.categoria === 'perdido');

    perdido.diasParaEsfriar = DIAS;

    expect(mensagens([modelo])[0]).toContain('Só etapa aberta esfria');
  });

  it('modelo sem etapa de perda é recusado com o que fazer', () => {
    const modelo = modeloBase();

    modelo.etapas = modelo.etapas.filter((etapa) => etapa.categoria !== 'perdido');

    expect(mensagens([modelo])).toContain(
      'Inclua ao menos uma etapa de perda para o funil funcionar',
    );
  });

  it('códigos de modelo repetidos e lista vazia são recusados', () => {
    expect(mensagens([modeloBase(), modeloBase()])).toContain(
      'Já existe um modelo com este código: use outro',
    );

    expect(mensagens([])).toContain('Deixe ao menos um modelo para criar funis');
  });

  it('campo desconhecido é recusado', () => {
    expect(modelosFunilSchema.safeParse([{ ...modeloBase(), extra: 1 }]).success).toBe(false);
  });
});
