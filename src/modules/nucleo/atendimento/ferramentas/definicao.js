/**
 * @file Contrato da definição de uma ferramenta do bot (S2-A01, C13): confere o objeto que cada
 * `<nome>.ferramenta.js` exporta (nome, descrição para o modelo, schemas Zod de entrada e saída,
 * módulo, flag, ação do C2, papel, autonomia, idempotência e timeout) e descreve a entrada em
 * texto curto para o prompt. Funções puras: nada aqui executa a ferramenta.
 */
import { z } from 'zod';

import {
  AUTONOMIAS,
  LIMITES_DAS_FERRAMENTAS,
  NOME_DA_FERRAMENTA,
  ORDEM_DAS_AUTONOMIAS,
  PAPEIS_QUE_EXECUTAM,
} from './constants.js';

/**
 * O contexto que o motor entrega ao `executar`. A ferramenta só fala com o mundo por ele: o
 * tenant e o ator vêm do motor (nunca do modelo), e toda escrita passa pela API pública do
 * módulo dono (C3, C14...), que aplica RLS e o C2 de novo.
 *
 * @typedef {object} ContextoDaExecucao
 * @property {string} tenantId
 * @property {string} conversaId
 * @property {string | null} pessoaId  a pessoa do CRM ligada à conversa, se houver
 * @property {{ tenantId: string, usuarioId: string, papel: 'BOT', origem: 'bot' }} ator  o BOT
 * @property {Record<string, unknown>} entrada  já validada pelo schema de entrada
 * @property {string} chaveIdempotencia  o id da chamada: repetir com ela não duplica o efeito
 * @property {AbortSignal} sinal  abortado no timeout
 * @property {(centavos: number) => void} registrarCusto  custo extra da execução (C6), em centavos
 *
 * @typedef {object} DefinicaoDeFerramenta
 * @property {string} nome  `^[a-z][a-z0-9_]{1,59}$`, estável (é a chave da configuração)
 * @property {string} descricao  o que a ferramenta faz, para o modelo (até 500)
 * @property {z.ZodObject<any>} entrada  schema da entrada; o motor o aplica em modo `strict`
 * @property {z.ZodTypeAny} saida  schema da saída; o que não passa vira `saida_invalida`
 * @property {string} modulo  chave do módulo que precisa estar contratado (`crm`, `agenda`...)
 * @property {string | null} [feature]  flag que precisa estar ligada (ex.: `crm.assistente`)
 * @property {string | null} [acaoC2]  ação do C2 exigida do BOT (ex.: `oportunidade.mover`)
 * @property {'BOT'} [papel]  quem executa; hoje só o BOT
 * @property {'sombra' | 'autonomo'} [autonomiaPadrao]  o que a tela sugere ao liberar
 * @property {'sombra' | 'autonomo'} [autonomiaMaxima]  teto da autonomia (`sombra` = sempre
 *   pede aprovação, mesmo que o dono escolha "Faz sozinho")
 * @property {boolean} [reversivel]  `false` limita a autonomia a `sombra`
 * @property {boolean} [idempotente]  repetir com a mesma chave não duplica o efeito
 * @property {number} [timeoutMs]  até 30 s; padrão 10 s
 * @property {(ctx: ContextoDaExecucao) => Promise<unknown>} executar
 * @property {(entrada: any, saida?: any) => string} [resumoParaHumano]  frase curta para quem
 *   aprova (sem dado sensível)
 */

const autonomiaLiberavel = z.enum([AUTONOMIAS.SOMBRA, AUTONOMIAS.AUTONOMO]);

const definicaoSchema = z
  .object({
    nome: z.string().regex(NOME_DA_FERRAMENTA),
    descricao: z.string().trim().min(1).max(LIMITES_DAS_FERRAMENTAS.DESCRICAO_MAXIMA),
    entrada: z.instanceof(z.ZodObject),
    saida: z.instanceof(z.ZodType),
    modulo: z.string().regex(/^[a-z][a-z0-9_-]*$/),
    feature: z.string().min(1).nullish(),
    acaoC2: z.string().min(1).nullish(),
    papel: z.enum(/** @type {[string, ...string[]]} */ ([...PAPEIS_QUE_EXECUTAM])).optional(),
    autonomiaPadrao: autonomiaLiberavel.optional(),
    autonomiaMaxima: autonomiaLiberavel.optional(),
    reversivel: z.boolean().optional(),
    idempotente: z.boolean().optional(),
    timeoutMs: z
      .number()
      .int()
      .positive()
      .max(LIMITES_DAS_FERRAMENTAS.TIMEOUT_MAXIMO_MS)
      .optional(),
    executar: z.function(),
    resumoParaHumano: z.function().optional(),
  })
  .strict();

/**
 * A menor de duas autonomias.
 *
 * @param {string} a
 * @param {string} b
 */
export function menorAutonomia(a, b) {
  const indice = Math.min(ORDEM_DAS_AUTONOMIAS.indexOf(a), ORDEM_DAS_AUTONOMIAS.indexOf(b));

  return ORDEM_DAS_AUTONOMIAS[Math.max(indice, 0)];
}

/**
 * Confere e normaliza a definição. Definição inválida é erro de programação: lança no boot,
 * nunca na conversa. A entrada passa a ser `strict` (chave a mais do modelo é recusada).
 *
 * @param {DefinicaoDeFerramenta} definicao
 * @returns {Readonly<Required<Omit<DefinicaoDeFerramenta, 'resumoParaHumano'>> &
 *   Pick<DefinicaoDeFerramenta, 'resumoParaHumano'>>}
 */
export function definirFerramenta(definicao) {
  const lida = definicaoSchema.safeParse(definicao);

  if (!lida.success) {
    const campos = lida.error.issues.map((issue) => issue.path.join('.') || '(raiz)');

    throw new TypeError(
      `Ferramenta "${String(definicao?.nome)}" inválida: ${[...new Set(campos)].join(', ')}`,
    );
  }

  const valida = lida.data;
  const reversivel = valida.reversivel ?? true;
  const teto = reversivel ? (valida.autonomiaMaxima ?? AUTONOMIAS.AUTONOMO) : AUTONOMIAS.SOMBRA;

  return Object.freeze({
    ...valida,
    entrada: valida.entrada.strict(),
    feature: valida.feature ?? null,
    acaoC2: valida.acaoC2 ?? null,
    papel: valida.papel ?? PAPEIS_QUE_EXECUTAM[0],
    autonomiaPadrao: menorAutonomia(valida.autonomiaPadrao ?? AUTONOMIAS.SOMBRA, teto),
    autonomiaMaxima: teto,
    reversivel,
    idempotente: valida.idempotente ?? false,
    timeoutMs: valida.timeoutMs ?? LIMITES_DAS_FERRAMENTAS.TIMEOUT_PADRAO_MS,
    executar: definicao.executar,
    resumoParaHumano: definicao.resumoParaHumano,
  });
}

/**
 * Tira os invólucros (opcional, nulo, padrão, `refine`) e diz se o campo é opcional.
 *
 * @param {z.ZodTypeAny} tipo
 * @returns {{ base: z.ZodTypeAny, opcional: boolean }}
 */
function semInvolucro(tipo) {
  let base = tipo;
  let opcional = false;

  for (let passo = 0; passo < LIMITES_DAS_FERRAMENTAS.PROFUNDIDADE_NA_AUDITORIA; passo += 1) {
    if (base instanceof z.ZodOptional || base instanceof z.ZodDefault) {
      opcional = true;
      base = base instanceof z.ZodOptional ? base.unwrap() : base.removeDefault();
    } else if (base instanceof z.ZodNullable) {
      base = base.unwrap();
    } else if (base instanceof z.ZodEffects) {
      base = base.innerType();
    } else {
      break;
    }
  }

  return { base, opcional };
}

/** @param {z.ZodTypeAny} base */
function nomeDoTipo(base) {
  if (base instanceof z.ZodString) {
    return base.isUUID ? 'id (uuid)' : 'texto';
  }

  if (base instanceof z.ZodNumber) {
    return base.isInt ? 'inteiro' : 'número';
  }

  if (base instanceof z.ZodBoolean) {
    return 'true/false';
  }

  if (base instanceof z.ZodEnum) {
    return `um de: ${base.options.map((opcao) => `"${opcao}"`).join(', ')}`;
  }

  if (base instanceof z.ZodLiteral) {
    return `exatamente ${JSON.stringify(base.value)}`;
  }

  if (base instanceof z.ZodArray) {
    return `lista de ${nomeDoTipo(semInvolucro(base.element).base)}`;
  }

  return 'valor';
}

/**
 * A entrada em uma linha para o modelo: `campo: tipo (opcional) — descrição`. Usa o
 * `.describe()` do Zod quando há.
 *
 * @param {z.ZodObject<any>} schema
 * @returns {string[]}
 */
export function descreverEntrada(schema) {
  return Object.entries(schema.shape).map(([campo, tipo]) => {
    const { base, opcional } = semInvolucro(/** @type {z.ZodTypeAny} */ (tipo));
    const descricao = /** @type {z.ZodTypeAny} */ (tipo).description ?? base.description;

    return `  - ${campo}: ${nomeDoTipo(base)}${opcional ? ' (opcional)' : ''}${descricao ? ` — ${descricao}` : ''}`;
  });
}
