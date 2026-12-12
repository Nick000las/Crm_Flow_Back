import { describe, expect, it } from 'vitest';

import { politicasSchema } from '#modules/nucleo/atendimento/bot/politicas/politicas.js';

import { conferirConfiguracao, resumirConferencia } from './conferir.js';
import { listarRegras, registrarRegra, removerRegra } from './registro.js';

const OPERADORES = 2;
const TEXTO_MINIMO = 10;

const ferramenta = (nome, extra = {}) => ({
  nome,
  titulo: nome,
  modulo: 'crm',
  feature: null,
  autonomiaMaxima: 'autonomo',
  reversivel: true,
  concedeDesconto: false,
  ...extra,
});

const rotina = (id, extra = {}) => ({
  id,
  titulo: `Rotina ${id}`,
  quandoUsar: `Quando o cliente pedir o assunto ${id}`,
  passos: 'Pergunte o nome e depois explique o próximo passo ao cliente.',
  quandoTermina: null,
  aoTerminar: 'voltar_ao_fluxo',
  ativa: true,
  ferramentas: [],
  ...extra,
});

const etapa = (extra = {}) => ({
  pipelineId: 'p1',
  funilNome: 'Vendas',
  etapa: 'fechado',
  nome: 'Fechado',
  existe: true,
  pararBot: false,
  rotinaId: null,
  ...extra,
});

/** Um retrato sem nenhum conflito: cada caso muda só o que a regra olha. */
const limpo = (extra = {}) => ({
  catalogo: [
    ferramenta('mover_etapa'),
    ferramenta('enviar_orcamento', { feature: 'crm.orcamentos', modulo: 'crm' }),
    ferramenta('agendar_horario', { modulo: 'agenda', feature: 'agenda.base' }),
    ferramenta('dar_desconto', { concedeDesconto: true }),
    ferramenta('cancelar', { reversivel: false, autonomiaMaxima: 'sombra' }),
  ],
  autonomias: {
    mover_etapa: 'sombra',
    enviar_orcamento: 'sombra',
    agendar_horario: 'sombra',
    dar_desconto: 'desligado',
    cancelar: 'sombra',
  },
  rotinas: [],
  etapas: [],
  politicas: {
    fechamento: { conduzirProximoPasso: true },
    geografia: { ligada: false, convitePresencial: false, cidades: [] },
  },
  observacao: false,
  tetoDeDescontoDefinido: true,
  modulos: ['crm', 'agenda', 'atendimento'],
  features: ['crm.orcamentos', 'agenda.base', 'crm.assistente'],
  equipe: { operadores: OPERADORES },
  ...extra,
});

const achados = (retrato, regra) =>
  conferirConfiguracao(retrato).inconsistencias.filter((item) => item.regra === regra);

/** Uma linha por regra: o que conflita e o que passa. */
const CASOS = [
  {
    regra: 'orcamento_desligado_com_rotina',
    severidade: 'bloqueia',
    conflita: limpo({
      autonomias: { ...limpo().autonomias, enviar_orcamento: 'desligado' },
      rotinas: [rotina('a', { ferramentas: [{ nome: 'enviar_orcamento', autonomia: 'sombra' }] })],
    }),
    passa: limpo({
      rotinas: [rotina('a', { ferramentas: [{ nome: 'enviar_orcamento', autonomia: 'sombra' }] })],
    }),
    tela: 'rotinas',
    item: 'a',
  },
  {
    regra: 'etapa_para_bot_movida_pelo_bot',
    severidade: 'avisa',
    conflita: limpo({
      etapas: [etapa({ pararBot: true })],
      rotinas: [
        rotina('a', {
          passos: 'Ao final, mova o card para a etapa Fechado para o time assumir.',
          ferramentas: [{ nome: 'mover_etapa', autonomia: 'sombra' }],
        }),
      ],
    }),
    passa: limpo({
      etapas: [etapa({ pararBot: false })],
      rotinas: [
        rotina('a', {
          passos: 'Ao final, mova o card para a etapa Fechado para o time assumir.',
          ferramentas: [{ nome: 'mover_etapa', autonomia: 'sombra' }],
        }),
      ],
    }),
    tela: 'etapas',
    item: 'p1:fechado',
  },
  {
    regra: 'mover_etapa_sozinho_com_etapa_que_para',
    severidade: 'avisa',
    conflita: limpo({
      autonomias: { ...limpo().autonomias, mover_etapa: 'autonomo' },
      etapas: [etapa({ pararBot: true })],
    }),
    passa: limpo({
      autonomias: { ...limpo().autonomias, mover_etapa: 'autonomo' },
      etapas: [etapa({ pararBot: false })],
    }),
    tela: 'autonomia',
    item: 'mover_etapa',
  },
  {
    regra: 'rotina_usa_ferramenta_desligada',
    severidade: 'bloqueia',
    conflita: limpo({
      autonomias: { ...limpo().autonomias, mover_etapa: 'desligado' },
      rotinas: [rotina('a', { ferramentas: [{ nome: 'mover_etapa', autonomia: 'sombra' }] })],
    }),
    passa: limpo({
      rotinas: [rotina('a', { ferramentas: [{ nome: 'mover_etapa', autonomia: 'sombra' }] })],
    }),
    tela: 'rotinas',
    item: 'a',
  },
  {
    regra: 'rotina_autonomia_acima_do_teto',
    severidade: 'avisa',
    conflita: limpo({
      rotinas: [rotina('a', { ferramentas: [{ nome: 'cancelar', autonomia: 'autonomo' }] })],
    }),
    passa: limpo({
      rotinas: [rotina('a', { ferramentas: [{ nome: 'cancelar', autonomia: 'sombra' }] })],
    }),
    tela: 'rotinas',
    item: 'a',
  },
  {
    regra: 'rotina_usa_acao_sem_modulo',
    severidade: 'bloqueia',
    conflita: limpo({
      modulos: ['crm', 'atendimento'],
      rotinas: [rotina('a', { ferramentas: [{ nome: 'agendar_horario', autonomia: 'sombra' }] })],
    }),
    passa: limpo({
      rotinas: [rotina('a', { ferramentas: [{ nome: 'agendar_horario', autonomia: 'sombra' }] })],
    }),
    tela: 'rotinas',
    item: 'a',
  },
  {
    regra: 'rotina_usa_acao_sem_modulo',
    severidade: 'bloqueia',
    rotulo: 'orçamento sem a flag crm.orcamentos',
    conflita: limpo({
      features: ['agenda.base'],
      rotinas: [rotina('a', { ferramentas: [{ nome: 'enviar_orcamento', autonomia: 'sombra' }] })],
    }),
    passa: limpo({
      rotinas: [rotina('a', { ferramentas: [{ nome: 'enviar_orcamento', autonomia: 'sombra' }] })],
    }),
    tela: 'rotinas',
    item: 'a',
  },
  {
    regra: 'rotina_cita_orcamento_sem_modulo',
    severidade: 'avisa',
    conflita: limpo({
      features: ['agenda.base'],
      rotinas: [rotina('a', { passos: 'Monte o orçamento com o valor e envie ao cliente.' })],
    }),
    passa: limpo({
      rotinas: [rotina('a', { passos: 'Monte o orçamento com o valor e envie ao cliente.' })],
    }),
    tela: 'rotinas',
    item: 'a',
  },
  {
    regra: 'etapa_com_rotina_preferida_indisponivel',
    severidade: 'avisa',
    conflita: limpo({
      etapas: [etapa({ rotinaId: 'r1' })],
      rotinas: [rotina('r1', { ativa: false })],
    }),
    passa: limpo({ etapas: [etapa({ rotinaId: 'r1' })], rotinas: [rotina('r1')] }),
    tela: 'etapas',
    item: 'p1:fechado',
  },
  {
    regra: 'etapa_com_rotina_preferida_indisponivel',
    severidade: 'avisa',
    rotulo: 'rotina apagada',
    conflita: limpo({ etapas: [etapa({ rotinaId: 'sumiu' })] }),
    passa: limpo({ etapas: [etapa({ rotinaId: null })] }),
    tela: 'etapas',
    item: 'p1:fechado',
  },
  {
    regra: 'desconto_sem_teto',
    severidade: 'bloqueia',
    conflita: limpo({
      tetoDeDescontoDefinido: false,
      autonomias: { ...limpo().autonomias, dar_desconto: 'sombra' },
    }),
    passa: limpo({ autonomias: { ...limpo().autonomias, dar_desconto: 'sombra' } }),
    tela: 'autonomia',
    item: 'dar_desconto',
  },
  {
    regra: 'rotinas_com_o_mesmo_quando_usar',
    severidade: 'avisa',
    conflita: limpo({
      rotinas: [
        rotina('a', { quandoUsar: 'Quando o cliente pedir PREÇO' }),
        rotina('b', { quandoUsar: 'quando o cliente pedir preço' }),
      ],
    }),
    passa: limpo({ rotinas: [rotina('a'), rotina('b')] }),
    tela: 'rotinas',
    item: 'a',
  },
  {
    regra: 'politica_geografica_sem_cidades',
    severidade: 'bloqueia',
    conflita: limpo({
      politicas: {
        fechamento: { conduzirProximoPasso: true },
        geografia: { ligada: true, convitePresencial: false, cidades: [] },
      },
    }),
    passa: limpo({
      politicas: {
        fechamento: { conduzirProximoPasso: true },
        geografia: { ligada: true, convitePresencial: false, cidades: ['Curitiba'] },
      },
    }),
    tela: 'politicas',
    item: 'geografia',
  },
  {
    regra: 'politica_geografica_contra_convite_presencial',
    severidade: 'avisa',
    conflita: limpo({
      politicas: {
        fechamento: { conduzirProximoPasso: true },
        geografia: { ligada: true, convitePresencial: false, cidades: ['Curitiba'] },
      },
      rotinas: [rotina('a', { passos: 'Convide o cliente para uma visita presencial na loja.' })],
    }),
    passa: limpo({
      politicas: {
        fechamento: { conduzirProximoPasso: true },
        geografia: { ligada: true, convitePresencial: true, cidades: ['Curitiba'] },
      },
      rotinas: [rotina('a', { passos: 'Convide o cliente para uma visita presencial na loja.' })],
    }),
    tela: 'rotinas',
    item: 'a',
  },
  {
    regra: 'modo_observacao_ligado',
    severidade: 'avisa',
    conflita: limpo({ observacao: true }),
    passa: limpo({ observacao: false }),
    tela: 'autonomia',
    item: 'observacao',
  },
  {
    regra: 'rotina_transbordar_sem_equipe',
    severidade: 'avisa',
    conflita: limpo({
      equipe: { operadores: 0 },
      rotinas: [rotina('a', { aoTerminar: 'transbordar' })],
    }),
    passa: limpo({ rotinas: [rotina('a', { aoTerminar: 'transbordar' })] }),
    tela: 'rotinas',
    item: 'a',
  },
  {
    regra: 'etapa_para_bot_sem_quem_assuma',
    severidade: 'avisa',
    conflita: limpo({ etapas: [etapa({ pararBot: true })] }),
    passa: limpo({
      etapas: [etapa({ pararBot: true })],
      rotinas: [rotina('a', { aoTerminar: 'transbordar' })],
    }),
    tela: 'etapas',
    item: 'p1:fechado',
  },
];

describe('conferência da configuração (S2-AJ10): uma regra por linha', () => {
  it('um tenant sem conflito não tem inconsistência', () => {
    const resultado = conferirConfiguracao(limpo());

    expect(resultado).toMatchObject({ bloqueios: 0, avisos: 0, tudoCerto: true });
    expect(resultado.inconsistencias).toEqual([]);
  });

  it.each(CASOS.map((caso) => [caso.regra, caso.rotulo ?? '', caso]))(
    '%s %s: conflita e passa',
    (regra, _rotulo, caso) => {
      const achado = achados(caso.conflita, regra);

      expect(achado.length).toBeGreaterThan(0);

      expect(achado[0]).toMatchObject({
        regra,
        severidade: caso.severidade,
        onde: { tela: caso.tela, itemId: caso.item },
      });

      expect(achado[0].oQue.length).toBeGreaterThan(TEXTO_MINIMO);
      expect(achado[0].porQue.length).toBeGreaterThan(TEXTO_MINIMO);
      expect(achado[0].comoCorrigir.length).toBeGreaterThan(TEXTO_MINIMO);
      expect(achado[0].chave).toContain(regra);
      expect(achados(caso.passa, regra)).toEqual([]);
    },
  );

  it('tem as 12 regras pedidas, com ids únicos e estáveis', () => {
    const ids = listarRegras().map((regra) => regra.id);

    expect(new Set(ids).size).toBe(ids.length);

    expect(ids).toEqual(
      expect.arrayContaining([
        'orcamento_desligado_com_rotina',
        'etapa_para_bot_movida_pelo_bot',
        'rotina_usa_ferramenta_desligada',
        'rotina_autonomia_acima_do_teto',
        'rotina_usa_acao_sem_modulo',
        'etapa_com_rotina_preferida_indisponivel',
        'desconto_sem_teto',
        'rotinas_com_o_mesmo_quando_usar',
        'politica_geografica_sem_cidades',
        'politica_geografica_contra_convite_presencial',
        'modo_observacao_ligado',
        'rotina_transbordar_sem_equipe',
        'etapa_para_bot_sem_quem_assuma',
      ]),
    );
  });

  it('rotina desativada nunca conflita (só a ativa vale)', () => {
    const retrato = limpo({
      autonomias: { ...limpo().autonomias, mover_etapa: 'desligado' },
      rotinas: [
        rotina('a', { ativa: false, ferramentas: [{ nome: 'mover_etapa', autonomia: 'sombra' }] }),
      ],
    });

    expect(conferirConfiguracao(retrato).tudoCerto).toBe(true);
  });

  it('o orçamento desligado não aparece também como ação desligada genérica', () => {
    const retrato = limpo({
      autonomias: { ...limpo().autonomias, enviar_orcamento: 'desligado' },
      rotinas: [rotina('a', { ferramentas: [{ nome: 'enviar_orcamento', autonomia: 'sombra' }] })],
    });
    const regras = conferirConfiguracao(retrato).inconsistencias.map((item) => item.regra);

    expect(regras).toEqual(['orcamento_desligado_com_rotina']);
  });

  it('rotina que cita a ação de orçamento pelo nome conflita, mesmo sem listá-la', () => {
    const retrato = limpo({
      autonomias: { ...limpo().autonomias, enviar_orcamento: 'desligado' },
      rotinas: [rotina('a', { passos: 'Use a ação enviar_orcamento para mandar o valor.' })],
    });

    expect(achados(retrato, 'orcamento_desligado_com_rotina')).toHaveLength(1);
  });

  it('o esquema das políticas já barra geografia ligada sem cidade (a regra cobre o valor antigo)', () => {
    const lido = politicasSchema.safeParse({
      fechamento: { conduzirProximoPasso: true },
      geografia: { ligada: true, convitePresencial: false, cidades: [] },
    });

    expect(lido.success).toBe(false);
  });

  it('ordena bloqueia antes de avisa e resume sem texto do dono', () => {
    const retrato = limpo({
      observacao: true,
      autonomias: { ...limpo().autonomias, mover_etapa: 'desligado' },
      rotinas: [rotina('a', { ferramentas: [{ nome: 'mover_etapa', autonomia: 'sombra' }] })],
    });
    const resultado = conferirConfiguracao(retrato);

    expect(resultado.inconsistencias.map((item) => item.severidade)).toEqual(['bloqueia', 'avisa']);
    expect(resultado).toMatchObject({ bloqueios: 1, avisos: 1, tudoCerto: false });

    expect(resumirConferencia(resultado, { confirmouAvisos: true })).toEqual({
      bloqueios: 1,
      avisos: 1,
      confirmouAvisos: true,
      regras: ['rotina_usa_ferramenta_desligada', 'modo_observacao_ligado'],
    });
  });

  it('é determinístico: o mesmo retrato dá o mesmo resultado', () => {
    const retrato = limpo({ observacao: true, etapas: [etapa({ pararBot: true })] });

    expect(conferirConfiguracao(retrato)).toEqual(conferirConfiguracao(retrato));
  });
});

describe('catálogo extensível', () => {
  it('uma regra nova entra sem mexer nas existentes; id repetido ou inválido lança', () => {
    const regra = {
      id: 'regra_de_teste_aj10',
      severidade: 'avisa',
      titulo: 'Regra de teste',
      avaliar: () => [
        {
          oQue: 'Algo de teste em conflito.',
          porQue: 'Porque é um teste do catálogo.',
          comoCorrigir: 'Nada a fazer: é só um teste.',
          onde: { tela: 'rotinas', itemId: 'x', itemNome: 'X' },
        },
      ],
    };

    registrarRegra(regra);

    try {
      expect(achados(limpo(), 'regra_de_teste_aj10')).toHaveLength(1);
      expect(() => registrarRegra(regra)).toThrow(/duas vezes/);
      expect(() => registrarRegra({ ...regra, id: 'Inválido!' })).toThrow(/inválido/);

      expect(() => registrarRegra({ ...regra, id: 'outra_regra', severidade: 'grave' })).toThrow(
        /severidade/,
      );
    } finally {
      removerRegra('regra_de_teste_aj10');
    }
  });

  it('uma regra que lança vira aviso de conferência incompleta e não derruba as outras', () => {
    const quebrada = {
      id: 'regra_que_quebra',
      severidade: 'bloqueia',
      titulo: 'Regra que quebra',
      avaliar: () => {
        throw new Error('boom');
      },
    };
    const resultado = conferirConfiguracao(limpo({ observacao: true }), {
      regras: [...listarRegras(), quebrada],
    });

    expect(resultado.inconsistencias.map((item) => item.regra)).toEqual(
      expect.arrayContaining(['modo_observacao_ligado', 'regra_que_quebra']),
    );
  });
});
