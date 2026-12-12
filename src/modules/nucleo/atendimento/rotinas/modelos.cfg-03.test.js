/**
 * @file CFG-03 (S2-AJ04): no modelo genérico nada de fechamento vem ligado por padrão. Confere os
 * modelos de rotina, o padrão de fábrica dos gatilhos de etapa (nenhuma etapa para o bot nem
 * prefere rotina), os modelos de funil (só etapas, sem automação do bot), o padrão do motor de
 * ferramentas (observação desligada) e a linha de política do genérico (não manda agendar).
 */
import { describe, expect, it } from 'vitest';

import { CONFIGURACAO_DAS_POLITICAS } from '#modules/nucleo/atendimento/bot/politicas/politicas.js';
import { linhasDasPoliticas } from '#modules/nucleo/atendimento/bot/politicas/prompt.js';
import { CONFIGURACOES_DO_MOTOR } from '#modules/nucleo/atendimento/ferramentas/configuracoes.js';
import { CONFIGURACAO_DOS_GATILHOS } from '#modules/nucleo/atendimento/gatilhos-de-etapa/gatilhos.js';
import { MODELOS_FUNIL_PADRAO } from '#modules/nucleo/crm/constants/funis-modelos.js';

import { MODELOS_DE_ROTINA } from './modelos.js';

/** Ferramentas que fecham, agendam ou mexem no negócio: nenhuma num modelo pronto. */
const FECHAMENTO = ['mover_etapa', 'abrir_card_servico', 'criar_tarefa', 'atribuir_responsavel'];

/** Texto que manda o bot agendar ou fechar sozinho ("agendar conversa", "marque a reunião"...). */
const MANDA_AGENDAR =
  /\b(agende|agendar|marque|marcar|feche|fechar)\b\s+(a|o|um|uma)?\s*(conversa|reuni[aã]o|hor[aá]rio|visita|venda|neg[oó]cio)/iu;

describe('CFG-03: nada de fechamento ligado por padrão no modelo genérico', () => {
  const genericos = MODELOS_DE_ROTINA.filter((modelo) => modelo.segmento === 'generico');

  it('modelos de rotina genéricos: nenhum de fechamento, nenhum agenda, todos voltam ao fluxo', () => {
    expect(genericos.length).toBeGreaterThan(0);

    for (const modelo of genericos) {
      expect(modelo.aoTerminar).toBe('voltar_ao_fluxo');
      expect(modelo.ferramentas.filter((item) => FECHAMENTO.includes(item.nome))).toEqual([]);
      expect(`${modelo.titulo} ${modelo.quandoUsar} ${modelo.passos}`).not.toMatch(MANDA_AGENDAR);
    }

    expect(genericos.map((modelo) => modelo.chave)).not.toContain('agendar_conversa');
  });

  it('nenhum modelo (de qualquer segmento) usa ferramenta de fechamento ou fora da aprovação', () => {
    for (const modelo of MODELOS_DE_ROTINA) {
      for (const item of modelo.ferramentas) {
        expect(FECHAMENTO).not.toContain(item.nome);
        expect(item.autonomia).toBe('sombra');
      }
    }
  });

  it('gatilhos de etapa: o padrão de fábrica não para o bot nem prefere rotina em etapa alguma', () => {
    expect(Object.keys(CONFIGURACAO_DOS_GATILHOS.padroes)).toEqual(['generico']);
    expect(CONFIGURACAO_DOS_GATILHOS.padroes.generico).toEqual({ etapas: [] });
  });

  it('modelos de funil: só etapas (nome, cor, categoria, probabilidade, prazo), sem automação do bot', () => {
    const campos = ['categoria', 'cor', 'diasParaEsfriar', 'nome', 'probabilidade'];

    for (const modelo of MODELOS_FUNIL_PADRAO) {
      for (const etapa of modelo.etapas) {
        expect(Object.keys(etapa).sort()).toEqual(campos);
      }
    }
  });

  it('motor de ferramentas: modo observação desligado e sem teto (nenhum desconto) por padrão', () => {
    const porId = Object.fromEntries(CONFIGURACOES_DO_MOTOR.map((chave) => [chave.id, chave]));

    expect(porId['atendimento.bot.modo_observacao'].padroes.generico).toEqual({ ligado: false });
    expect(porId['atendimento.vendas.teto_desconto'].padroes.generico.percentualMaximo).toBeNull();
  });

  it('política padrão do genérico: conduz ao próximo passo, mas não manda agendar nem fechar', () => {
    const linhas = linhasDasPoliticas(CONFIGURACAO_DAS_POLITICAS.padroes.generico);

    expect(linhas.join('\n')).not.toMatch(MANDA_AGENDAR);
  });
});
