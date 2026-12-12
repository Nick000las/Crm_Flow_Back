import { describe, expect, it } from 'vitest';

import { ITENS_ONBOARDING, montarChecklist } from './checklist.js';
import { ESTADO_ITEM } from './constants.js';

const { FEITO, PENDENTE, NAO_SE_APLICA } = ESTADO_ITEM;

const CHAVES = [
  'whatsapp_conectado',
  'lead_respondido',
  'funil_configurado',
  'bot_configurado',
  'horario_configurado',
  'campos_crm',
  'usuario_convidado',
  'formulario_publicado',
];
const SCORE_MAXIMO = 100;
const PESO_OBRIGATORIOS = 60;
const PESO_BOT = 12;
const SEM_LEAD_RESPONDIDO = 80;
// Sem o atendimento sobram 35 pontos (15 + 8 + 6 + 6), redistribuídos.
const FUNIL_SEM_ATENDIMENTO = 43;
const CAMPOS_SEM_ATENDIMENTO = 23;
const CONVITE_OU_FORMULARIO_SEM_ATENDIMENTO = 17;
const SEM_ATENDIMENTO = Object.freeze({
  funil: FUNIL_SEM_ATENDIMENTO,
  campos: CAMPOS_SEM_ATENDIMENTO,
  convite: CONVITE_OU_FORMULARIO_SEM_ATENDIMENTO,
  formulario: CONVITE_OU_FORMULARIO_SEM_ATENDIMENTO,
});
const DO_ATENDIMENTO = [
  'whatsapp_conectado',
  'lead_respondido',
  'bot_configurado',
  'horario_configurado',
];

/** @param {(chave: string) => string} estadoDe */
const estados = (estadoDe) => Object.fromEntries(CHAVES.map((chave) => [chave, estadoDe(chave)]));

/** @param {ReturnType<typeof montarChecklist>} checklist @param {string} chave */
const item = (checklist, chave) => checklist.itens.find((atual) => atual.chave === chave);

/** @param {ReturnType<typeof montarChecklist>} checklist */
const somaDosPesos = (checklist) =>
  checklist.itens.reduce((soma, atual) => soma + atual.pesoEfetivo, 0);

const semAtendimento = (estado) => (chave) =>
  DO_ATENDIMENTO.includes(chave) ? NAO_SE_APLICA : estado;

describe('registro dos itens (decisão do dono, 11/12)', () => {
  it('tem as 8 chaves estáveis, na ordem do guia', () => {
    expect(ITENS_ONBOARDING.map((atual) => atual.chave)).toEqual(CHAVES);
  });

  it('pesos fecham 100, e os obrigatórios são WhatsApp, lead respondido e funil (60)', () => {
    const soma = ITENS_ONBOARDING.reduce((total, atual) => total + atual.peso, 0);
    const obrigatorios = ITENS_ONBOARDING.filter((atual) => atual.obrigatorio);

    expect(soma).toBe(SCORE_MAXIMO);

    expect(obrigatorios.map((atual) => atual.chave)).toEqual([
      'whatsapp_conectado',
      'lead_respondido',
      'funil_configurado',
    ]);

    expect(obrigatorios.reduce((total, atual) => total + atual.peso, 0)).toBe(PESO_OBRIGATORIOS);
  });

  it('cada item diz o módulo de origem (null = do core)', () => {
    expect(
      Object.fromEntries(ITENS_ONBOARDING.map((atual) => [atual.chave, atual.modulo])),
    ).toEqual({
      whatsapp_conectado: 'atendimento',
      lead_respondido: 'atendimento',
      funil_configurado: 'crm',
      bot_configurado: 'atendimento',
      horario_configurado: 'atendimento',
      campos_crm: 'crm',
      usuario_convidado: null,
      formulario_publicado: 'crm',
    });
  });

  it('o registro é congelado', () => {
    expect(Object.isFrozen(ITENS_ONBOARDING)).toBe(true);
    expect(Object.isFrozen(ITENS_ONBOARDING[0])).toBe(true);
  });
});

describe('montarChecklist', () => {
  it('tudo pendente: score 0, peso efetivo igual ao peso, obrigatórios pendentes', () => {
    const checklist = montarChecklist(estados(() => PENDENTE));

    expect(checklist.score).toBe(0);
    expect(checklist.obrigatoriosFeitos).toBe(false);

    expect(checklist.obrigatoriosPendentes).toEqual([
      'whatsapp_conectado',
      'lead_respondido',
      'funil_configurado',
    ]);

    expect(checklist.itens.map((atual) => atual.pesoEfetivo)).toEqual(
      ITENS_ONBOARDING.map((atual) => atual.peso),
    );
  });

  it('tudo feito: 100', () => {
    const checklist = montarChecklist(estados(() => FEITO));

    expect(checklist.score).toBe(SCORE_MAXIMO);
    expect(checklist.obrigatoriosFeitos).toBe(true);
    expect(checklist.obrigatoriosPendentes).toEqual([]);
  });

  it('só os obrigatórios feitos: 60 e já pode dispensar', () => {
    const obrigatorias = new Set(['whatsapp_conectado', 'lead_respondido', 'funil_configurado']);
    const checklist = montarChecklist(estados((chave) => (obrigatorias.has(chave) ? FEITO : PENDENTE)));

    expect(checklist.score).toBe(PESO_OBRIGATORIOS);
    expect(checklist.obrigatoriosFeitos).toBe(true);
  });

  it('um obrigatório faltando segura a dispensa', () => {
    const checklist = montarChecklist(
      estados((chave) => (chave === 'lead_respondido' ? PENDENTE : FEITO)),
    );

    expect(checklist.score).toBe(SEM_LEAD_RESPONDIDO);
    expect(checklist.obrigatoriosFeitos).toBe(false);
    expect(checklist.obrigatoriosPendentes).toEqual(['lead_respondido']);
  });

  it('cada item devolve chave, módulo, obrigatório, peso, peso efetivo e estado', () => {
    const checklist = montarChecklist(estados(() => PENDENTE));

    expect(item(checklist, 'bot_configurado')).toEqual({
      chave: 'bot_configurado',
      modulo: 'atendimento',
      obrigatorio: false,
      peso: PESO_BOT,
      pesoEfetivo: PESO_BOT,
      estado: PENDENTE,
    });
  });

  describe('módulo não contratado', () => {
    it('os itens dele valem 0 e o peso vai para os outros na proporção, fechando 100', () => {
      const checklist = montarChecklist(estados(semAtendimento(PENDENTE)));

      // Sobram 35 pontos (15 + 8 + 6 + 6): 42,86 / 22,86 / 17,14 / 17,14.
      // Maior resto: os dois primeiros ganham o ponto que falta para 100.
      expect(
        Object.fromEntries(checklist.itens.map((atual) => [atual.chave, atual.pesoEfetivo])),
      ).toEqual({
        whatsapp_conectado: 0,
        lead_respondido: 0,
        funil_configurado: SEM_ATENDIMENTO.funil,
        bot_configurado: 0,
        horario_configurado: 0,
        campos_crm: SEM_ATENDIMENTO.campos,
        usuario_convidado: SEM_ATENDIMENTO.convite,
        formulario_publicado: SEM_ATENDIMENTO.formulario,
      });

      expect(somaDosPesos(checklist)).toBe(SCORE_MAXIMO);
    });

    it('tudo o que se aplica feito: 100', () => {
      expect(montarChecklist(estados(semAtendimento(FEITO))).score).toBe(SCORE_MAXIMO);
    });

    it('obrigatório que não se aplica não segura a dispensa', () => {
      const checklist = montarChecklist(
        estados((chave) =>
          DO_ATENDIMENTO.includes(chave)
            ? NAO_SE_APLICA
            : chave === 'funil_configurado'
              ? FEITO
              : PENDENTE,
        ),
      );

      expect(checklist.obrigatoriosFeitos).toBe(true);
      expect(checklist.obrigatoriosPendentes).toEqual([]);
      expect(checklist.score).toBe(SEM_ATENDIMENTO.funil);
    });

    it('sem CRM nem atendimento, só o convite vale 100', () => {
      const checklist = montarChecklist(
        estados((chave) => (chave === 'usuario_convidado' ? FEITO : NAO_SE_APLICA)),
      );

      expect(item(checklist, 'usuario_convidado').pesoEfetivo).toBe(SCORE_MAXIMO);
      expect(checklist.score).toBe(SCORE_MAXIMO);
      expect(checklist.obrigatoriosFeitos).toBe(true);
    });
  });

  it('com qualquer combinação, a soma dos pesos efetivos fecha 100 e 100 só com tudo feito', () => {
    const estadosPossiveis = [FEITO, PENDENTE, NAO_SE_APLICA];
    const combinacoes = estadosPossiveis.length ** CHAVES.length;

    for (let indice = 0; indice < combinacoes; indice += 1) {
      const sorteio = CHAVES.map(
        (_, posicao) =>
          estadosPossiveis[
            Math.floor(indice / estadosPossiveis.length ** posicao) % estadosPossiveis.length
          ],
      );

      const convite = CHAVES.indexOf('usuario_convidado');

      // O convite é do core: sempre se aplica.
      if (sorteio[convite] === NAO_SE_APLICA) {
        sorteio[convite] = PENDENTE;
      }

      const checklist = montarChecklist(
        Object.fromEntries(CHAVES.map((chave, posicao) => [chave, sorteio[posicao]])),
      );
      const tudoFeito = sorteio.every((estado) => estado !== PENDENTE);

      expect(somaDosPesos(checklist)).toBe(SCORE_MAXIMO);
      expect(checklist.score === SCORE_MAXIMO).toBe(tudoFeito);
    }
  });

  it('estado desconhecido ou chave faltando é erro de programação', () => {
    const faltando = estados(() => PENDENTE);

    delete faltando.campos_crm;

    expect(() => montarChecklist(faltando)).toThrow(/campos_crm/);
    expect(() => montarChecklist(estados(() => 'talvez'))).toThrow(/talvez/);
  });
});
