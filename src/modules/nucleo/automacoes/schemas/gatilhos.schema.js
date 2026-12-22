/**
 * @file Esquemas Zod dos gatilhos de etapa (S2-F01, C15 v1): o valor da chave de configuração
 * (`automacoes.gatilhos`, S2-A18) e os corpos HTTP (gravar os gatilhos de um funil, listar o
 * histórico).
 */
import { z } from 'zod';

import {
  AUTONOMIAS,
  CHAVE_DOS_GATILHOS,
  DIRECOES_DA_DATA,
  ESTADOS_DA_EXECUCAO,
  LIMITES,
  MENSAGENS,
  QUANDO,
  TEMPO,
  TIPOS_DE_ACAO,
  TRAVAS,
  UNIDADES_DE_ESPERA,
} from '../constants.js';

const HORAS_POR_DIA = TEMPO.MS_POR_DIA / TEMPO.MS_POR_HORA;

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

/** Quanto esperar (gatilhos por tempo): a quantidade e a unidade (horas ou dias). */
export const esperaSchema = z
  .object({
    quantidade: z.coerce
      .number({ invalid_type_error: MENSAGENS.ESPERA_OBRIGATORIA })
      .int('Informe um número inteiro')
      .min(0, 'A espera não pode ser negativa')
      .max(LIMITES.SEM_INTERACAO_MAXIMO_DIAS * HORAS_POR_DIA, 'Espera grande demais'),
    unidade: z.enum([UNIDADES_DE_ESPERA.HORAS, UNIDADES_DE_ESPERA.DIAS], {
      errorMap: () => ({ message: 'Escolha horas ou dias' }),
    }),
  })
  .strict();

/** A espera em horas (a unidade traduzida). @param {{ quantidade: number, unidade: string }} espera */
export function esperaEmHoras({ quantidade, unidade }) {
  return unidade === UNIDADES_DE_ESPERA.DIAS
    ? quantidade * (TEMPO.MS_POR_DIA / TEMPO.MS_POR_HORA)
    : quantidade;
}

const gatilhoBase = z
  .object({
    id: z.string({ required_error: 'Gatilho sem id' }).uuid('Gatilho sem id'),
    pipelineId: z.string({ required_error: 'Informe o funil' }).uuid('Funil inválido'),
    /** Obrigatória, menos em `data_do_campo` e `sem_interacao` ('' = o funil inteiro). */
    etapa: z.string().trim().max(LIMITES.CHAVE_DA_ETAPA, 'Etapa inválida').default(''),
    quando: z
      .enum(Object.values(QUANDO), {
        errorMap: () => ({ message: 'Escolha quando o gatilho dispara' }),
      })
      .default(QUANDO.ENTROU_NA_ETAPA),
    /** Os gatilhos por tempo usam; em `data_do_campo` e `sem_interacao`, sempre em dias. */
    espera: esperaSchema.nullable().default(null),
    /** Só `sem_resposta`: máximo de follow-ups por lead, até o cliente responder. */
    maximoDeFollowUps: z.coerce
      .number()
      .int('Informe um número inteiro')
      .min(1, 'Use ao menos 1 follow-up')
      .max(LIMITES.FOLLOW_UPS_TETO, `O máximo é ${LIMITES.FOLLOW_UPS_TETO}`)
      .default(LIMITES.FOLLOW_UPS_PADRAO),
    /** Só `data_do_campo`: o campo de data da pessoa e se é antes ou depois dela. */
    campo: z.string().trim().max(LIMITES.CAMPO_DE_DATA).nullable().default(null),
    direcao: z
      .enum(Object.values(DIRECOES_DA_DATA), {
        errorMap: () => ({ message: MENSAGENS.DIRECAO_DA_DATA }),
      })
      .nullable()
      .default(null),
    /** Só `sem_interacao`: intervalo mínimo entre duas reativações da mesma pessoa. */
    intervaloMinimoDias: z.coerce
      .number()
      .int('Informe um número inteiro')
      .min(
        LIMITES.INTERVALO_DE_REATIVACAO_MINIMO_DIAS,
        `Use ao menos ${LIMITES.INTERVALO_DE_REATIVACAO_MINIMO_DIAS} dias`,
      )
      .max(
        LIMITES.INTERVALO_DE_REATIVACAO_MAXIMO_DIAS,
        `O máximo é ${LIMITES.INTERVALO_DE_REATIVACAO_MAXIMO_DIAS} dias`,
      )
      .default(LIMITES.INTERVALO_DE_REATIVACAO_PADRAO_DIAS),
    nome: z.string().trim().max(LIMITES.NOME).nullable().default(null),
    /** Sem informar: os por data e de reativação nascem desligados. */
    ativo: z.boolean().optional(),
    acoes: z
      .array(acaoSchema)
      .min(1, MENSAGENS.SEM_ACAO)
      .max(LIMITES.ACOES_POR_GATILHO, `Use até ${LIMITES.ACOES_POR_GATILHO} ações`),
  })
  .strict();

/** Os gatilhos do C15 v3: nascem desligados e a etapa é opcional. */
const SEM_ETAPA_OBRIGATORIA = new Set([QUANDO.DATA_DO_CAMPO, QUANDO.SEM_INTERACAO]);

/** Os limites da espera (em horas) e a mensagem de cada gatilho por tempo. */
const ESPERAS = {
  [QUANDO.GANHO]: [0, LIMITES.ESPERA_DO_GANHO_MAXIMA_HORAS, MENSAGENS.ESPERA_DO_GANHO],
  [QUANDO.SEM_RESPOSTA]: [
    LIMITES.SILENCIO_MINIMO_HORAS,
    LIMITES.SILENCIO_MAXIMO_HORAS,
    MENSAGENS.ESPERA_DO_SILENCIO,
  ],
  [QUANDO.DATA_DO_CAMPO]: [
    0,
    LIMITES.DIAS_DA_DATA_MAXIMO * HORAS_POR_DIA,
    MENSAGENS.ESPERA_DA_DATA,
  ],
  [QUANDO.SEM_INTERACAO]: [
    LIMITES.SEM_INTERACAO_MINIMO_DIAS * HORAS_POR_DIA,
    LIMITES.SEM_INTERACAO_MAXIMO_DIAS * HORAS_POR_DIA,
    MENSAGENS.ESPERA_SEM_INTERACAO,
  ],
};

/** A etapa, a espera e os campos combinam com o tipo do gatilho. */
export const gatilhoSchema = gatilhoBase
  .superRefine((gatilho, ctx) => {
    const erro = (campo, message) => ctx.addIssue({ code: 'custom', path: [campo], message });
    const novo = SEM_ETAPA_OBRIGATORIA.has(gatilho.quando);

    if (!novo && !gatilho.etapa) {
      erro('etapa', MENSAGENS.ETAPA_OBRIGATORIA);
    }

    if (gatilho.quando === QUANDO.ENTROU_NA_ETAPA) {
      return;
    }

    if (gatilho.quando === QUANDO.DATA_DO_CAMPO) {
      if (!gatilho.campo) {
        erro('campo', MENSAGENS.CAMPO_DE_DATA);
      }

      if (!gatilho.direcao) {
        erro('direcao', MENSAGENS.DIRECAO_DA_DATA);
      }
    }

    if (!gatilho.espera) {
      erro('espera', MENSAGENS.ESPERA_OBRIGATORIA);

      return;
    }

    const horas = esperaEmHoras(gatilho.espera);
    const [minimo, maximo, mensagem] = ESPERAS[gatilho.quando];

    if (
      horas < minimo ||
      horas > maximo ||
      (novo && gatilho.espera.unidade !== UNIDADES_DE_ESPERA.DIAS)
    ) {
      erro('espera', mensagem);
    }
  })
  .transform((gatilho) => ({
    ...gatilho,
    ativo: gatilho.ativo ?? !SEM_ETAPA_OBRIGATORIA.has(gatilho.quando),
  }));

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
