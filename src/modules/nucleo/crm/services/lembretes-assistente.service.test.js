/* eslint-disable no-magic-numbers -- valores de exemplo dos casos de teste */
import { describe, expect, it } from 'vitest';

import { campoNaoDito } from '#core/assistente/conversa.js';

import { OPCOES_ANTECEDENCIA_LEMBRETE, OPCOES_CANAL_LEMBRETE } from '../constants.js';
import { alvoDosLembretes } from './lembretes-assistente.service.js';

/**
 * Frases reais contra o que o modelo possa ter preenchido (M8.2): o que o cliente não disse vira
 * pergunta, e o que ele disse de um jeito comum não pode prendê-lo na mesma pergunta.
 */

const TIPOS = [
  ['ligacao', 'Ligação'],
  ['whatsapp', 'WhatsApp'],
  ['reuniao', 'Reunião'],
  ['email', 'E-mail'],
  ['tarefa', 'Tarefa'],
  ['visita', 'Visita'],
  ['rh', 'RH'],
].map(([key, label]) => ({ key, label, ativo: true }));

const TEMPLATES = ['lembrete_v1', 'lembrete_v2'].map((nome) => ({ id: nome, nome }));

const regra = (id, tipoAtividade, antecedenciaMinutos, extras = {}) => ({
  id,
  tipoAtividade,
  antecedenciaMinutos,
  canal: 'email',
  ativo: true,
  assunto: 'Lembrete',
  texto: 'x',
  variaveis: {},
  ...extras,
});

/** O campo perguntado; nulo quando a proposta passa. `falas`: a primeira é do cliente. */
function perguntado({ regras = [], proposta, citacoes, falas, templates = [] }) {
  const contexto = {
    tipos: TIPOS,
    regras,
    opcoes: {
      canais: OPCOES_CANAL_LEMBRETE,
      antecedencias: OPCOES_ANTECEDENCIA_LEMBRETE,
      templates,
    },
  };
  const mensagens = falas.map((texto, i) => ({ autor: i % 2 ? 'assistente' : 'cliente', texto }));

  return campoNaoDito(alvoDosLembretes.decisivos(proposta, contexto), citacoes, mensagens)?.campo ?? null;
}

const PARA_2_HORAS = { antecedenciaMinutos: 120 };
const WHATS = { canal: 'whatsapp', assunto: null };

/** Alterar o lembrete `id` para 2 horas, com o trecho que o modelo cita para o identificar. */
const alterar = (regras, id, trecho, falas, dados = PARA_2_HORAS) =>
  perguntado({
    regras,
    proposta: { acao: 'alterar', id, dados },
    citacoes: { id: trecho, antecedenciaMinutos: '2 horas', ativo: trecho },
    falas,
  });

/** Criar com os valores dados, citando os trechos. */
const criar = (dados, citacoes, falas, templates) =>
  perguntado({ proposta: { acao: 'criar', dados }, citacoes, falas, templates });

const BASE = { tipoAtividade: 'reuniao', canal: 'email', antecedenciaMinutos: 60 };
const CITADO = { tipoAtividade: 'reunião', canal: 'e-mail', antecedenciaMinutos: '1 hora' };

describe('assistente de lembretes: qual lembrete alterar', () => {
  const doisCanais = [regra('A', 'reuniao', 1440), regra('B', 'reuniao', 60, WHATS)];
  const duas = [regra('A', 'reuniao', 1440), regra('B', 'reuniao', 60, { assunto: 'Confirmação' })];

  it('reconhece o lembrete dito pelo canal, pelo tempo, pelo tipo ou pelo assunto', () => {
    const casos = [
      [[duas[0]], 'A', 'o lembrete por e-mail', ['mude o lembrete por e-mail para 2 horas']],
      [[duas[0]], 'A', 'lembrete da tarefa', ['mude o lembrete da tarefa para 2 horas']],
      [doisCanais, 'A', 'o de e-mail', ['mude para 2 horas', 'Qual?', 'o de e-mail']],
      [doisCanais, 'B', 'o do WhatsApp', ['mude para 2 horas', 'Qual?', 'o do WhatsApp']],
      [duas, 'A', 'o de 1 dia', ['mude o de 1 dia para 2 horas']],
      [duas, 'A', 'mude o de 1 dia para 2 horas', ['mude o de 1 dia para 2 horas']],
      [duas, 'B', 'Confirmação', ['mude para 2 horas', 'Qual?', 'o do assunto Confirmação']],
      [[...duas, regra('C', 'visita', 60)], 'C', 'de visita', ['mude o de visita para 2 horas']],
      [
        [...doisCanais, regra('C', 'visita', 1440)],
        'A',
        'o de e-mail',
        ['mude o de reunião para 2 horas', 'Qual?', 'o de e-mail'],
      ],
    ];

    for (const [regras, id, trecho, falas] of casos) {
      expect([falas.at(-1), alterar(regras, id, trecho, falas)]).toEqual([falas.at(-1), null]);
    }
  });

  it('aceita a resposta pelo número, só quando ela é a mensagem inteira', () => {
    for (const resposta of ['2', '2)', 'o 2', 'é o 2', 'quero o 2', 'o 2º', 'o segundo', 'a segunda', 'número 2', 'opção 2.']) {
      const falas = ['mude para 2 horas', 'Qual?', resposta];

      expect([resposta, alterar(duas, 'B', resposta, falas)]).toEqual([resposta, null]);
      expect([resposta, alterar(duas, 'A', resposta, falas)]).toEqual([resposta, 'id']);
    }

    expect(alterar(duas, 'B', '2', ['muda para 2 horas antes'])).toBe('id');
  });

  it('pergunta quando a fala não leva a um só, ou fala de outro', () => {
    const outros = [regra('A', 'reuniao', 1440), regra('B', 'ligacao', 120)];
    const soEmail = [regra('A', 'reuniao', 1440)];

    // O tempo novo não identifica o lembrete.
    expect(alterar(outros, 'B', '2 horas', ['mude o lembrete para 2 horas antes'])).toBe('id');
    // O trecho é neutro, mas a fala fala de outro tipo ou de outro canal.
    expect(alterar(soEmail, 'A', '2 horas', ['mude o de ligação para 2 horas'])).toBe('id');

    expect(
      alterar(soEmail, 'A', 'desligue', ['desligue o lembrete do WhatsApp'], { ativo: false }),
    ).toBe('id');

    expect(alterar(duas, 'A', 'o de reunião', ['mude o de reunião para 2 horas'])).toBe('id');
  });

  it('"ligar" não é "ligação"', () => {
    const regras = [
      regra('A', 'ligacao', 60, { ativo: false }),
      regra('B', 'visita', 60, { ativo: false }),
    ];

    expect(alterar(regras, 'B', 'ligar', ['ligar o de visita'], { ativo: true })).toBeNull();

    expect(
      alterar(regras, 'A', 'ligação', ['mude o de ligação para 2 horas'], {
        ...PARA_2_HORAS,
        ativo: true,
      }),
    ).toBe('ativo');

    expect(
      alterar(regras, 'B', 'desligue', ['não desligue o de visita'], { ativo: false }),
    ).toBe('ativo');
  });
});

describe('assistente de lembretes: o que o trecho sustenta ao criar', () => {
  it('nomes curtos e parecidos funcionam', () => {
    const comTemplate = { ...BASE, canal: 'whatsapp', templateId: 'lembrete_v2' };
    const citado = { ...CITADO, canal: 'WhatsApp' };
    const pedido = 'crie um lembrete por WhatsApp 1 hora antes da reunião';

    expect(
      criar(
        comTemplate,
        { ...citado, templateId: 'lembrete_v2' },
        [pedido, 'Qual template?', 'lembrete_v2'],
        TEMPLATES,
      ),
    ).toBeNull();

    // Com um template só, a palavra "lembrete" do pedido não o escolhe.
    expect(
      criar(comTemplate, { ...citado, templateId: 'lembrete' }, [pedido], [TEMPLATES[1]]),
    ).toBe('templateId');

    expect(
      criar({ ...BASE, tipoAtividade: 'rh' }, { ...CITADO, tipoAtividade: 'RH' }, [
        'e-mail 1 hora antes do RH',
      ]),
    ).toBeNull();
  });

  it('tipo com nome de canal ou genérico só vale dito como tipo', () => {
    const doTipo = (tipoAtividade, trecho, falas) =>
      criar({ ...BASE, tipoAtividade }, { ...CITADO, tipoAtividade: trecho }, falas);

    expect(doTipo('email', 'e-mail', ['mande um e-mail 1 hora antes'])).toBe('tipoAtividade');

    expect(doTipo('tarefa', 'tarefa', ['e-mail 1 hora antes de cada tarefa'])).toBe(
      'tipoAtividade',
    );

    expect(doTipo('tarefa', 'Tarefa', ['e-mail 1 hora antes', 'Qual tipo?', 'Tarefa'])).toBeNull();

    expect(
      doTipo('whatsapp', 'tarefas de WhatsApp', [
        'e-mail 1 hora antes',
        'Qual tipo?',
        'das tarefas de WhatsApp',
      ]),
    ).toBeNull();

    expect(doTipo('reuniao', 'Reunião', ['e-mail 1 hora antes de tarefa do tipo Reunião'])).toBeNull();
  });

  it('negação, dois canais, duração e fração não valem como dito', () => {
    expect(criar(BASE, CITADO, ['não é por e-mail, é WhatsApp, 1 hora antes da reunião'])).toBe(
      'canal',
    );

    const comTempo = (minutos, trecho, fala) =>
      criar({ ...BASE, antecedenciaMinutos: minutos }, { ...CITADO, antecedenciaMinutos: trecho }, [
        fala,
      ]);

    expect(comTempo(120, '2 horas', 'e-mail antes da reunião de 2 horas')).toBe(
      'antecedenciaMinutos',
    );

    expect(comTempo(60, 'uma hora', 'e-mail uma hora e meia antes da reunião')).toBe(
      'antecedenciaMinutos',
    );

    expect(comTempo(60, 'hora antes', 'e-mail um quarto de hora antes da reunião')).toBe(
      'antecedenciaMinutos',
    );

    expect(comTempo(120, '2 horas', 'e-mail de reunião com antecedência de 2 horas')).toBeNull();
    expect(comTempo(1440, '1 dia', 'e-mail 1 dia antes da reunião de 2 horas')).toBeNull();
  });
});
