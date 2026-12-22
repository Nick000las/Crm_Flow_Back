/**
 * @file Formato do fluxo da rotina, esquema 1 (S3-E01, CFG-08): nós, arestas e o fim, com Zod
 * estrito e as saídas de cada nó. Aqui fica só o que é formato; ligação entre nós, referência ao
 * catálogo do tenant e o que falta preencher são do `validador.js`. Texto em branco é aceito (o
 * rascunho pode estar pela metade).
 */
import { z } from 'zod';

import { NOME_DA_FERRAMENTA } from '#modules/nucleo/atendimento/ferramentas/constants.js';

import { AO_TERMINAR, AUTONOMIAS_NA_ROTINA, LIMITES_DAS_ROTINAS } from '../constants.js';
import { LIMITES_DAS_INTERATIVAS } from '../interativas.js';
import {
  ESQUEMA_DO_GRAFO,
  ID_NO_GRAFO,
  LIMITES_DO_FLUXO as L,
  SAIDAS,
  TIPOS_DE_NO as T,
  TIPOS_DE_RESPOSTA,
} from './constants.js';

/**
 * @typedef {{ nome: string, autonomia: string }} FerramentaDoNo
 * @typedef {{ id: string, titulo: string, descricao: string | null }} OpcaoDaPergunta
 * @typedef {{ id: string, tipo: string, posicao: { x: number, y: number },
 *   dados: Record<string, any> }} NoDoGrafo
 * @typedef {{ id: string, de: string, saida: string, para: string }} ArestaDoGrafo
 * @typedef {{
 *   esquema: 1, nos: NoDoGrafo[], arestas: ArestaDoGrafo[],
 *   fim: { quandoTermina: string | null, aoTerminar: string },
 * }} Grafo
 */

const I = LIMITES_DAS_INTERATIVAS;

const id = z.string().regex(ID_NO_GRAFO, 'Identificador inválido no fluxo');

/** @param {number} maximo */
const texto = (maximo) => z.string().trim().max(maximo, `Use até ${maximo} caracteres`);

/** @param {number} maximo */
const textoOuNulo = (maximo) =>
  texto(maximo)
    .nullable()
    .transform((valor) => valor || null);

const autonomia = z.enum([AUTONOMIAS_NA_ROTINA.SOMBRA, AUTONOMIAS_NA_ROTINA.AUTONOMO]);
const nomeDaFerramenta = z.string().regex(NOME_DA_FERRAMENTA, 'Ferramenta inválida');

/** @param {string[]} valores */
const semRepetir = (valores) => new Set(valores).size === valores.length;

const opcao = z
  .object({
    id: id.refine((valor) => valor !== SAIDAS.PADRAO, 'Identificador reservado'),
    titulo: texto(I.TITULO_DO_ITEM),
    descricao: textoOuNulo(I.DESCRICAO_DO_ITEM),
  })
  .strict();

const resposta = z
  .object({
    tipo: z.enum([TIPOS_DE_RESPOSTA.LIVRE, TIPOS_DE_RESPOSTA.BOTOES, TIPOS_DE_RESPOSTA.LISTA]),
    rotuloDoBotao: textoOuNulo(I.ROTULO_DA_LISTA),
    opcoes: z
      .array(opcao)
      .refine((lista) => semRepetir(lista.map((item) => item.id)), 'Opção com id repetido'),
  })
  .strict()
  .superRefine((valor, contexto) => {
    /** @param {(string | number)[]} path @param {string} message */
    const erro = (path, message) =>
      contexto.addIssue({ code: z.ZodIssueCode.custom, path, message });

    if (valor.tipo === TIPOS_DE_RESPOSTA.LIVRE && valor.opcoes.length > 0) {
      erro(['opcoes'], 'Resposta livre não tem opções. Escolha botões ou lista');
    }

    if (valor.tipo === TIPOS_DE_RESPOSTA.LISTA && valor.opcoes.length > I.ITENS) {
      erro(['opcoes'], `A lista aceita até ${I.ITENS} itens`);
    }

    if (valor.tipo !== TIPOS_DE_RESPOSTA.BOTOES) {
      return;
    }

    if (valor.opcoes.length > I.BOTOES) {
      erro(['opcoes'], `Botões aceitam até ${I.BOTOES} opções. Para mais, use uma lista`);
    }

    valor.opcoes.forEach((item, indice) => {
      if (item.titulo.length > I.TITULO_DO_BOTAO) {
        erro(['opcoes', indice, 'titulo'], `O botão cabe em até ${I.TITULO_DO_BOTAO} caracteres`);
      }

      if (item.descricao) {
        erro(['opcoes', indice, 'descricao'], 'Botões não têm descrição. Use uma lista');
      }
    });
  });

const ramo = z
  .object({
    id: id.refine((valor) => valor !== SAIDAS.SENAO, 'Identificador reservado'),
    quando: texto(L.QUANDO_DO_RAMO),
  })
  .strict();

const parametrosDoCrm = z
  .object({
    pipelineId: z.string().uuid('Funil inválido').optional(),
    etapa: z.string().trim().min(1).max(L.CHAVE_DA_ETAPA).optional(),
    etiquetaId: z.string().uuid('Etiqueta inválida').optional(),
  })
  .strict();

const parametrosDaAgenda = z
  .object({ servicoId: z.string().uuid('Serviço inválido').optional() })
  .strict();

/** @param {z.ZodTypeAny} parametros */
const dadosDaAcao = (parametros) =>
  z
    .object({
      // Vazio: o dono criou o nó e ainda não escolheu (pendência).
      ferramenta: z.union([z.literal(''), nomeDaFerramenta]),
      autonomia,
      instrucao: texto(L.INSTRUCAO),
      parametros,
    })
    .strict();

const DADOS = {
  [T.GATILHO]: z.object({ quandoUsar: texto(LIMITES_DAS_ROTINAS.QUANDO_USAR) }).strict(),
  [T.PERGUNTA]: z
    .object({
      texto: texto(L.TEXTO_DA_PERGUNTA),
      campo: textoOuNulo(L.CHAVE_DO_CAMPO),
      resposta,
    })
    .strict(),
  [T.CONDICAO]: z
    .object({
      texto: texto(L.TEXTO_DA_CONDICAO),
      ramos: z
        .array(ramo)
        .min(1, 'A condição precisa de pelo menos um caminho')
        .max(L.RAMOS, `A condição aceita até ${L.RAMOS} caminhos`)
        .refine((lista) => semRepetir(lista.map((item) => item.id)), 'Caminho com id repetido'),
    })
    .strict(),
  [T.ACAO_DO_CRM]: dadosDaAcao(parametrosDoCrm),
  [T.ACAO_DA_AGENDA]: dadosDaAcao(parametrosDaAgenda),
  [T.BLOCO_DE_IA]: z
    .object({
      objetivo: texto(L.OBJETIVO),
      ferramentas: z
        .array(z.object({ nome: nomeDaFerramenta, autonomia }).strict())
        .max(
          LIMITES_DAS_ROTINAS.FERRAMENTAS,
          `Escolha até ${LIMITES_DAS_ROTINAS.FERRAMENTAS} ferramentas`,
        )
        .refine(
          (lista) => semRepetir(lista.map((item) => item.nome)),
          'Cada ferramenta aparece uma vez só no bloco',
        ),
    })
    .strict(),
  [T.TRANSBORDO]: z
    .object({
      instrucao: texto(L.INSTRUCAO),
      filaId: z.string().uuid('Fila inválida').nullable(),
    })
    .strict(),
};

const coordenada = z.number().finite().min(-L.POSICAO).max(L.POSICAO);
const posicao = z.object({ x: coordenada, y: coordenada }).strict();

/** @param {string} tipo */
const noDoTipo = (tipo) =>
  z.object({ id, tipo: z.literal(tipo), posicao, dados: DADOS[tipo] }).strict();

const no = z.discriminatedUnion('tipo', [
  noDoTipo(T.GATILHO),
  noDoTipo(T.PERGUNTA),
  noDoTipo(T.CONDICAO),
  noDoTipo(T.ACAO_DO_CRM),
  noDoTipo(T.ACAO_DA_AGENDA),
  noDoTipo(T.BLOCO_DE_IA),
  noDoTipo(T.TRANSBORDO),
]);

const aresta = z.object({ id, de: id, saida: id, para: id }).strict();

/** O fluxo inteiro. Só o formato: use `validarGrafo` para saber se ele pode ser usado. */
export const grafoSchema = z
  .object({
    esquema: z.literal(ESQUEMA_DO_GRAFO),
    nos: z.array(no).max(L.NOS, `O fluxo aceita até ${L.NOS} blocos`),
    arestas: z.array(aresta).max(L.ARESTAS, `O fluxo aceita até ${L.ARESTAS} ligações`),
    fim: z
      .object({
        quandoTermina: textoOuNulo(LIMITES_DAS_ROTINAS.QUANDO_TERMINA),
        aoTerminar: z.enum([AO_TERMINAR.VOLTAR_AO_FLUXO, AO_TERMINAR.TRANSBORDAR]),
      })
      .strict(),
  })
  .strict();

/** Formato inválido sem mensagem própria: em português, sem ecoar o valor. */
const MENSAGEM_DO_TIPO = Object.freeze({
  [z.ZodIssueCode.unrecognized_keys]: 'Há uma informação que este bloco não aceita',
  [z.ZodIssueCode.invalid_union_discriminator]: 'Tipo de bloco desconhecido',
});

/**
 * Lê um valor como fluxo, com as mensagens em português.
 *
 * @param {unknown} valor
 */
export function lerGrafo(valor) {
  return grafoSchema.safeParse(valor, {
    errorMap: (issue) => ({
      message: MENSAGEM_DO_TIPO[issue.code] ?? 'Informação ausente ou inválida no fluxo',
    }),
  });
}

/**
 * As saídas que um nó tem, na ordem da tela.
 *
 * @param {{ tipo: string, dados: Record<string, any> }} no
 * @returns {string[]}
 */
export function saidasDoNo({ tipo, dados }) {
  if (tipo === T.PERGUNTA) {
    return [...dados.resposta.opcoes.map((item) => item.id), SAIDAS.PADRAO];
  }

  if (tipo === T.CONDICAO) {
    return [...dados.ramos.map((item) => item.id), SAIDAS.SENAO];
  }

  return tipo === T.TRANSBORDO ? [] : [SAIDAS.PADRAO];
}

/**
 * O destino de cada saída ligada: `destinos.get(noId)?.get(saida)`.
 *
 * @param {ArestaDoGrafo[]} arestas
 * @returns {Map<string, Map<string, string>>}
 */
export function destinosDasSaidas(arestas) {
  /** @type {Map<string, Map<string, string>>} */
  const destinos = new Map();

  for (const { de, saida, para } of arestas) {
    const doNo = destinos.get(de) ?? new Map();

    doNo.set(saida, para);
    destinos.set(de, doNo);
  }

  return destinos;
}

/**
 * Os nós alcançados a partir do gatilho, em profundidade e na ordem das saídas (o próximo passo
 * vem logo depois). Aceita ciclos.
 *
 * @param {Pick<Grafo, 'nos' | 'arestas'>} grafo
 * @returns {NoDoGrafo[]}
 */
export function nosDoGatilhoEmDiante({ nos, arestas }) {
  const porId = new Map(nos.map((item) => [item.id, item]));
  const destinos = destinosDasSaidas(arestas);
  const vistos = new Set();
  const ordem = [];
  const pilha = nos.filter((item) => item.tipo === T.GATILHO).slice(0, 1);

  while (pilha.length > 0) {
    const atual = /** @type {NoDoGrafo} */ (pilha.pop());

    if (vistos.has(atual.id)) {
      continue;
    }

    vistos.add(atual.id);
    ordem.push(atual);

    const proximos = saidasDoNo(atual)
      .map((saida) => porId.get(destinos.get(atual.id)?.get(saida) ?? ''))
      .filter(Boolean);

    pilha.push(.../** @type {NoDoGrafo[]} */ (proximos).reverse());
  }

  return ordem;
}
