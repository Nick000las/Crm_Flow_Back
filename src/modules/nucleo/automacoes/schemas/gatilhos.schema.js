/**
 * @file Esquemas Zod dos gatilhos de etapa (S2-F01, C15 v1): o valor da chave de configuração
 * (`automacoes.gatilhos`, S2-A18) e os corpos HTTP (gravar os gatilhos de um funil, listar o
 * histórico).
 */
import { z } from 'zod';

import {
  AUTONOMIAS,
  CHAVE_DOS_GATILHOS,
  ESTADOS_DA_EXECUCAO,
  LIMITES,
  MENSAGENS,
  QUANDO,
  TIPOS_DE_ACAO,
  TRAVAS,
} from '../constants.js';

const autonomia = z
  .enum([AUTONOMIAS.AUTONOMO, AUTONOMIAS.APROVACAO, AUTONOMIAS.DESLIGADO], {
    errorMap: () => ({ message: 'Escolha se faz sozinho, pede aprovação ou nunca faz' }),
  })
  .default(AUTONOMIAS.AUTONOMO);

const acaoCriarTarefa = z
  .object({
    tipo: z.literal(TIPOS_DE_ACAO.CRIAR_TAREFA),
    autonomia,
    titulo: z
      .string({ required_error: 'Informe o título da tarefa' })
      .trim()
      .min(1, 'Informe o título da tarefa')
      .max(LIMITES.TITULO_DA_TAREFA, `Use até ${LIMITES.TITULO_DA_TAREFA} caracteres`),
    notas: z
      .string()
      .trim()
      .max(LIMITES.NOTAS_DA_TAREFA, `Use até ${LIMITES.NOTAS_DA_TAREFA} caracteres`)
      .nullable()
      .default(null),
    prazoEmDias: z.coerce
      .number({ invalid_type_error: 'Informe o prazo em dias' })
      .int('Informe um número inteiro de dias')
      .min(0, 'O prazo não pode ser negativo')
      .max(LIMITES.PRAZO_MAXIMO_DIAS, `Use até ${LIMITES.PRAZO_MAXIMO_DIAS} dias`)
      .default(1),
    responsavelId: z.string().uuid('Responsável inválido').nullable().default(null),
  })
  .strict();

const acaoEnviarTemplate = z
  .object({
    tipo: z.literal(TIPOS_DE_ACAO.ENVIAR_TEMPLATE),
    autonomia,
    templateId: z.string({ required_error: 'Escolha o template' }).uuid('Escolha o template'),
  })
  .strict();

export const acaoSchema = z.discriminatedUnion('tipo', [acaoCriarTarefa, acaoEnviarTemplate], {
  errorMap: () => ({ message: 'Escolha a ação: criar tarefa ou enviar template' }),
});

export const gatilhoSchema = z
  .object({
    id: z.string({ required_error: 'Gatilho sem id' }).uuid('Gatilho sem id'),
    pipelineId: z.string({ required_error: 'Informe o funil' }).uuid('Funil inválido'),
    etapa: z
      .string({ required_error: 'Informe a etapa' })
      .trim()
      .min(1, 'Informe a etapa')
      .max(LIMITES.CHAVE_DA_ETAPA, 'Etapa inválida'),
    quando: z.literal(QUANDO.ENTROU_NA_ETAPA).default(QUANDO.ENTROU_NA_ETAPA),
    nome: z.string().trim().max(LIMITES.NOME).nullable().default(null),
    ativo: z.boolean().default(true),
    acoes: z
      .array(acaoSchema)
      .min(1, MENSAGENS.SEM_ACAO)
      .max(LIMITES.ACOES_POR_GATILHO, `Use até ${LIMITES.ACOES_POR_GATILHO} ações`),
  })
  .strict();

/** Ids únicos e no máximo `GATILHOS_POR_ETAPA` por (funil, etapa). */
function conferirLista(gatilhos, ctx) {
  const ids = new Set();
  const porEtapa = new Map();

  gatilhos.forEach((gatilho, indice) => {
    if (ids.has(gatilho.id)) {
      ctx.addIssue({ code: 'custom', path: [indice, 'id'], message: MENSAGENS.REPETIDO });
    }

    ids.add(gatilho.id);

    const chave = `${gatilho.pipelineId}:${gatilho.etapa}`;
    const total = (porEtapa.get(chave) ?? 0) + 1;

    porEtapa.set(chave, total);

    if (total > LIMITES.GATILHOS_POR_ETAPA) {
      ctx.addIssue({ code: 'custom', path: [indice, 'etapa'], message: MENSAGENS.MUITOS_NA_ETAPA });
    }
  });
}

export const listaDeGatilhosSchema = z
  .array(gatilhoSchema)
  .max(LIMITES.GATILHOS, MENSAGENS.MUITOS)
  .superRefine(conferirLista);

/** O valor da chave `automacoes.gatilhos`. */
export const configuracaoSchema = z
  .object({
    gatilhos: listaDeGatilhosSchema.default([]),
    /** Mensagens automáticas por pessoa em 24 h (todas as automações). Teto fixo no código. */
    mensagensPorPessoaPorDia: z.coerce
      .number()
      .int('Informe um número inteiro')
      .min(0, 'Use 0 para não mandar mensagem automática')
      .max(TRAVAS.MENSAGENS_POR_PESSOA_TETO, `O máximo é ${TRAVAS.MENSAGENS_POR_PESSOA_TETO}`)
      .default(TRAVAS.MENSAGENS_POR_PESSOA_PADRAO),
  })
  .strict();

/** @type {import('#core/configuracao-tenant/registro.js').ChaveDeConfiguracao} */
export const CONFIGURACAO_DOS_GATILHOS = {
  id: CHAVE_DOS_GATILHOS,
  descricao:
    'Gatilhos por etapa do funil (C15 v1): quando o negócio entra na etapa, criar tarefa e enviar template, com a autonomia de cada ação e o limite de mensagens automáticas por pessoa por dia.',
  esquema: configuracaoSchema,
  versaoEsquema: 1,
  padroes: {
    generico: { gatilhos: [], mensagensPorPessoaPorDia: TRAVAS.MENSAGENS_POR_PESSOA_PADRAO },
  },
};

/** PUT `/automacoes/funis/:pipelineId/gatilhos`. */
export const salvarGatilhosDoFunilBodySchema = z
  .object({
    gatilhos: z.array(z.unknown()).max(LIMITES.GATILHOS, MENSAGENS.MUITOS),
    mensagensPorPessoaPorDia: z.unknown().optional(),
    versaoAtual: z.coerce.number().int().min(0).optional(),
  })
  .strict();

export const pipelineParamsSchema = z.object({
  pipelineId: z.string().uuid('Funil inválido'),
});

export const execucaoParamsSchema = z.object({
  id: z.string().uuid('Execução inválida'),
});

export const listarExecucoesQuerySchema = z
  .object({
    pipelineId: z.string().uuid('Funil inválido').optional(),
    estado: z.enum(Object.values(ESTADOS_DA_EXECUCAO)).optional(),
    limite: z.coerce.number().int().min(1).max(LIMITES.PAGINA).default(LIMITES.PAGINA),
  })
  .strict();
