import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { HTTP_STATUS } from '#shared/constants/index.js';

import { AUTONOMIAS, LIMITES, MENSAGENS, MOTIVOS, TIPOS_DE_ACAO, TRAVAS } from '../constants.js';
import { configuracaoSchema, listaDeGatilhosSchema } from '../schemas/gatilhos.schema.js';
import {
  classificarErro,
  configuracaoDoValor,
  entradaNaEtapa,
  errosDosGatilhos,
  eventoDoFollowUp,
  gatilhosDaEntrada,
  gatilhosDeGanho,
  instanteDaAcaoDoGanho,
  janelaDoSilencio,
  motivoDaSituacao,
  trocarGatilhosDoFunil,
} from './regras.js';

const funil = randomUUID();
const outroFunil = randomUUID();
const template = randomUUID();

const tarefa = (extra = {}) => ({
  tipo: TIPOS_DE_ACAO.CRIAR_TAREFA,
  titulo: 'Ligar para o cliente',
  ...extra,
});
const gatilho = (extra = {}) => ({
  id: randomUUID(),
  pipelineId: funil,
  etapa: 'proposta',
  acoes: [tarefa(), { tipo: TIPOS_DE_ACAO.ENVIAR_TEMPLATE, templateId: template }],
  ...extra,
});

const evento = (tipo, chaves) => ({
  id: 'e1',
  tipo,
  entidade: { tipo: 'deal', id: randomUUID() },
  chaves: { leadId: randomUUID(), pipelineId: funil, status: 'proposta', ...chaves },
});

describe('entradaNaEtapa', () => {
  it('criado, mudou de etapa e trocou de funil contam; mesma etapa não', () => {
    expect(entradaNaEtapa(evento('deal.created', {}))).toMatchObject({ etapa: 'proposta' });

    expect(
      entradaNaEtapa(evento('deal.status_changed', { statusAnterior: 'novo', autorId: 'u' })),
    ).toMatchObject({ pipelineId: funil, autorId: 'u' });

    expect(
      entradaNaEtapa(evento('deal.pipeline_changed', { pipelineAnteriorId: outroFunil })),
    ).not.toBeNull();

    expect(
      entradaNaEtapa(evento('deal.status_changed', { statusAnterior: 'proposta' })),
    ).toBeNull();

    expect(
      entradaNaEtapa({ ...evento('deal.created', {}), entidade: { tipo: 'lead', id: 'x' } }),
    ).toBeNull();

    expect(entradaNaEtapa(null)).toBeNull();
  });
});

describe('esquema e gatilhos da entrada', () => {
  it('aplica os padrões (ativo, autonomia "Faz sozinho", prazo de 1 dia, limite padrão)', () => {
    const valor = configuracaoSchema.parse({ gatilhos: [gatilho()] });

    expect(valor.mensagensPorPessoaPorDia).toBe(TRAVAS.MENSAGENS_POR_PESSOA_PADRAO);
    expect(valor.gatilhos[0]).toMatchObject({ ativo: true, quando: 'entrou_na_etapa' });

    expect(valor.gatilhos[0].acoes[0]).toMatchObject({
      autonomia: AUTONOMIAS.AUTONOMO,
      prazoEmDias: 1,
    });
  });

  it('recusa gatilho sem ação, id repetido, etapa cheia e limite acima do teto', () => {
    const id = randomUUID();

    expect(listaDeGatilhosSchema.safeParse([gatilho({ acoes: [] })]).error.issues[0].message).toBe(
      MENSAGENS.SEM_ACAO,
    );

    expect(
      listaDeGatilhosSchema.safeParse([gatilho({ id }), gatilho({ id })]).error.issues[0].message,
    ).toBe(MENSAGENS.REPETIDO);

    expect(
      listaDeGatilhosSchema.safeParse(
        Array.from({ length: LIMITES.GATILHOS_POR_ETAPA + 1 }, () => gatilho()),
      ).success,
    ).toBe(false);

    expect(
      configuracaoSchema.safeParse({
        mensagensPorPessoaPorDia: TRAVAS.MENSAGENS_POR_PESSOA_TETO + 1,
      }).success,
    ).toBe(false);
  });

  it('valor fora do esquema vira configuração vazia', () => {
    expect(configuracaoDoValor({ gatilhos: 'x' }).gatilhos).toEqual([]);
  });

  it('só os ativos da etapa, sem as ações "Nunca faz" (índice preservado)', () => {
    const { gatilhos } = configuracaoSchema.parse({
      gatilhos: [
        gatilho({
          acoes: [tarefa({ autonomia: AUTONOMIAS.DESLIGADO }), tarefa({ titulo: 'Segunda' })],
        }),
        gatilho({ ativo: false }),
        gatilho({ etapa: 'outra' }),
        gatilho({ acoes: [tarefa({ autonomia: AUTONOMIAS.DESLIGADO })] }),
      ],
    });
    const alvos = gatilhosDaEntrada(gatilhos, {
      pipelineId: funil,
      etapa: 'proposta',
      oportunidadeId: 'o',
      pessoaId: 'p',
      autorId: null,
    });

    expect(alvos).toHaveLength(1);
    expect(alvos[0].acoes.map(({ indice }) => indice)).toEqual([1]);
  });

  it('troca só os gatilhos do funil', () => {
    const doOutro = gatilho({ pipelineId: outroFunil });
    const novo = gatilho();

    expect(trocarGatilhosDoFunil([gatilho(), doOutro], funil, [novo])).toEqual([doOutro, novo]);
  });
});

describe('errosDosGatilhos', () => {
  const existentes = {
    pipelineId: funil,
    etapas: ['proposta'],
    templates: new Set([template]),
    responsaveis: new Set(),
  };

  it('aponta etapa, template, responsável e funil', () => {
    const lista = configuracaoSchema.parse({
      gatilhos: [
        gatilho({ etapa: 'sumiu' }),
        gatilho({
          acoes: [
            tarefa({ responsavelId: randomUUID() }),
            { tipo: TIPOS_DE_ACAO.ENVIAR_TEMPLATE, templateId: randomUUID() },
          ],
        }),
      ],
    }).gatilhos;

    expect(errosDosGatilhos(lista, existentes)).toEqual({
      'gatilhos.0.etapa': [MENSAGENS.ETAPA_INEXISTENTE],
      'gatilhos.1.acoes.0.responsavelId': [MENSAGENS.RESPONSAVEL_INVALIDO],
      'gatilhos.1.acoes.1.templateId': [MENSAGENS.TEMPLATE_INVALIDO],
    });

    expect(errosDosGatilhos(lista, { ...existentes, etapas: null })).toEqual({
      pipelineId: [MENSAGENS.FUNIL_INEXISTENTE],
    });
  });
});

describe('classificarErro', () => {
  it('4xx vira pulada com o motivo do outro módulo; 403 e módulo têm motivo próprio', () => {
    expect(
      classificarErro({ statusCode: HTTP_STATUS.CONFLICT, details: { motivo: 'opt_out' } }),
    ).toMatchObject({
      pulada: true,
      motivo: 'opt_out',
    });

    expect(classificarErro({ statusCode: HTTP_STATUS.FORBIDDEN, code: 'FORBIDDEN' }).motivo).toBe(
      MOTIVOS.SEM_PERMISSAO,
    );

    expect(
      classificarErro({ statusCode: HTTP_STATUS.FORBIDDEN, code: 'MODULE_NOT_ENABLED' }).motivo,
    ).toBe(MOTIVOS.MODULO_DESLIGADO);

    expect(classificarErro(new TypeError('x'))).toEqual({
      pulada: false,
      motivo: MOTIVOS.ERRO,
      codigo: 'TypeError',
    });
  });
});

describe('gatilhos por tempo (S2-F02 e S2-F03)', () => {
  const dias = (quantidade) => ({ quantidade, unidade: 'dias' });
  const horas = (quantidade) => ({ quantidade, unidade: 'horas' });
  const lido = (extra) => listaDeGatilhosSchema.safeParse([gatilho(extra)]);
  const MS_HORA = 3_600_000;
  const SETE = 7;
  const TRES = 3;
  const TRINTA = 30;
  const DEZ_HORAS = 10;
  const DOIS = 2;

  it('o gatilho antigo continua valendo (entrou na etapa, sem espera)', () => {
    const { gatilhos } = configuracaoSchema.parse({ gatilhos: [gatilho()] });

    expect(gatilhos[0]).toMatchObject({
      quando: 'entrou_na_etapa',
      espera: null,
      maximoDeFollowUps: LIMITES.FOLLOW_UPS_PADRAO,
    });
  });

  it('ganho pede a espera (0 a 60 dias); sem resposta, de 1 hora a 30 dias', () => {
    expect(lido({ quando: 'ganho' }).success).toBe(false);
    expect(lido({ quando: 'ganho', espera: dias(0) }).success).toBe(true);
    expect(lido({ quando: 'ganho', espera: dias(SETE) }).success).toBe(true);

    expect(lido({ quando: 'ganho', espera: dias(LIMITES.PRAZO_MAXIMO_DIAS + 1) }).success).toBe(
      false,
    );

    expect(lido({ quando: 'sem_resposta', espera: horas(0) }).success).toBe(false);
    expect(lido({ quando: 'sem_resposta', espera: horas(1) }).success).toBe(true);
    expect(lido({ quando: 'sem_resposta', espera: dias(TRINTA) }).success).toBe(true);
    expect(lido({ quando: 'sem_resposta', espera: dias(TRINTA + 1) }).success).toBe(false);

    expect(
      lido({ quando: 'sem_resposta', espera: { quantidade: DOIS, unidade: 'anos' } }).success,
    ).toBe(false);

    const erro = lido({ quando: 'ganho', espera: dias(LIMITES.PRAZO_MAXIMO_DIAS + 1) }).error;

    expect(erro.issues[0]).toMatchObject({
      path: [0, 'espera'],
      message: MENSAGENS.ESPERA_DO_GANHO,
    });
  });

  it('o máximo de follow-ups vai de 1 ao teto, padrão 2', () => {
    const base = { quando: 'sem_resposta', espera: horas(TRES) };

    expect(lido(base).data[0].maximoDeFollowUps).toBe(LIMITES.FOLLOW_UPS_PADRAO);
    expect(lido({ ...base, maximoDeFollowUps: 0 }).success).toBe(false);
    expect(lido({ ...base, maximoDeFollowUps: LIMITES.FOLLOW_UPS_TETO + 1 }).success).toBe(false);
    expect(lido({ ...base, maximoDeFollowUps: LIMITES.FOLLOW_UPS_TETO }).success).toBe(true);
  });

  it('gatilhosDeGanho: só o ganho do funil e da etapa; o desligado e o "Nunca faz" saem', () => {
    const entrada = {
      pipelineId: funil,
      etapa: 'ganho',
      oportunidadeId: 'o',
      pessoaId: 'p',
      autorId: null,
    };
    const ganho = (extra) =>
      gatilho({ quando: 'ganho', etapa: 'ganho', espera: dias(SETE), ...extra });
    const lista = configuracaoSchema.parse({
      gatilhos: [
        ganho(),
        ganho({ ativo: false }),
        ganho({ pipelineId: outroFunil }),
        ganho({ etapa: 'outra' }),
        gatilho({ etapa: 'ganho' }),
        ganho({ acoes: [tarefa({ autonomia: AUTONOMIAS.DESLIGADO })] }),
      ],
    }).gatilhos;

    expect(gatilhosDeGanho(lista, entrada)).toHaveLength(1);
    expect(gatilhosDaEntrada(lista, entrada)).toHaveLength(1);
  });

  it('o instante do pós-venda é o ganho mais a espera; a janela do silêncio recua a espera', () => {
    const agora = new Date('2026-12-16T12:00:00Z');
    const posVenda = configuracaoSchema.parse({
      gatilhos: [gatilho({ quando: 'ganho', espera: dias(SETE) })],
    }).gatilhos[0];
    const silencio = configuracaoSchema.parse({
      gatilhos: [gatilho({ quando: 'sem_resposta', espera: horas(TRES) })],
    }).gatilhos[0];

    expect(instanteDaAcaoDoGanho(posVenda, agora)).toEqual(new Date('2026-12-23T12:00:00Z'));

    const { desde, ate } = janelaDoSilencio(silencio, agora, DEZ_HORAS * MS_HORA);

    expect(ate).toEqual(new Date(agora.getTime() - TRES * MS_HORA));
    expect(desde).toEqual(new Date(ate.getTime() - DEZ_HORAS * MS_HORA));
  });

  it('a rodada do follow-up é uma por mensagem sem resposta; a situação vira motivo', () => {
    expect(eventoDoFollowUp('abc')).toBe('sr:abc');
    expect(motivoDaSituacao('sem_resposta')).toBeNull();
    expect(motivoDaSituacao('cliente_respondeu')).toBe(MOTIVOS.CLIENTE_RESPONDEU);
    expect(motivoDaSituacao('conversa_andou')).toBe(MOTIVOS.CONVERSA_ANDOU);
    expect(motivoDaSituacao('qualquer_outra')).toBe(MOTIVOS.CONVERSA_ANDOU);
  });

  it('o PUT confere que o gatilho "ganho" está numa etapa de ganho do funil', () => {
    const doFunil = {
      pipelineId: funil,
      etapas: ['proposta', 'ganho'],
      etapasDeGanho: ['ganho'],
      templates: new Set([template]),
      responsaveis: new Set(),
    };
    const ganho = (etapa) =>
      configuracaoSchema.parse({
        gatilhos: [gatilho({ quando: 'ganho', etapa, espera: dias(SETE) })],
      }).gatilhos;

    expect(errosDosGatilhos(ganho('ganho'), doFunil)).toEqual({});

    expect(errosDosGatilhos(ganho('proposta'), doFunil)).toEqual({
      'gatilhos.0.etapa': [MENSAGENS.ETAPA_DO_GANHO],
    });
  });
});
