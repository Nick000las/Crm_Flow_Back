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
  gatilhosDaEntrada,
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
