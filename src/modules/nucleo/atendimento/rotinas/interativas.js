/**
 * @file Mensagens com botões ou lista nas rotinas do bot (S2-A12, RESP-13): a estrutura que o dono
 * monta na rotina (validada com os limites da Cloud API da Meta), o texto que o modelo recebe, a
 * leitura da escolha do modelo e a conversão para a mensagem de saída do C9 (`botoes` ou `lista`),
 * que o envio normal entrega (fila, janela de 24 h, modo sombra e auditoria). Funções puras.
 *
 * O texto e as opções são do dono (dado do tenant, nunca instrução de sistema): o modelo só diz
 * QUAL mensagem usar (`"interativa": "I1"`); o conteúdo sai exatamente como o dono escreveu. A
 * resposta do cliente (clique) volta como texto igual ao rótulo escolhido (entrada.service).
 */
import { z } from 'zod';

import { semCerca } from '../bot/decisao.js';
import { LIMITES_DO_WHATSAPP as META } from '../canais/constants.js';

/** `rotinas.interativas[].tipo`. */
export const TIPOS_DA_INTERATIVA = Object.freeze({
  /** Até 3 botões de resposta rápida. */
  BOTOES: 'botoes',
  /** Lista de até 10 itens, com descrição opcional. */
  LISTA: 'lista',
});

const MAXIMO_POR_ROTINA = 5;

/** Limites das mensagens com opções: espelham os da Cloud API (`LIMITES_DO_WHATSAPP`). */
export const LIMITES_DAS_INTERATIVAS = Object.freeze({
  /** Mensagens com opções por rotina. */
  POR_ROTINA: MAXIMO_POR_ROTINA,
  CORPO: META.corpoInterativoMax,
  BOTOES: META.botoesMax,
  TITULO_DO_BOTAO: META.tituloBotaoMax,
  ITENS: META.itensListaMax,
  TITULO_DO_ITEM: META.tituloItemMax,
  DESCRICAO_DO_ITEM: META.descricaoItemMax,
  ROTULO_DA_LISTA: META.rotuloDoBotaoListaMax,
});

/** Rótulo do botão que abre a lista, quando o dono não escreve um. */
export const ROTULO_PADRAO_DA_LISTA = 'Ver opções';

const L = LIMITES_DAS_INTERATIVAS;
const CODIGO_DA_INTERATIVA = /^I\d{1,2}$/u;

/**
 * Texto obrigatório com limite.
 *
 * @param {number} maximo
 * @param {string} faltou
 * @param {string} passou
 */
const texto = (maximo, faltou, passou) =>
  z
    .string({ required_error: faltou, invalid_type_error: faltou })
    .trim()
    .min(1, faltou)
    .max(maximo, passou);

const opcao = z
  .object({
    titulo: texto(
      L.TITULO_DO_ITEM,
      'Escreva o texto de cada opção',
      `O texto da opção cabe em até ${L.TITULO_DO_BOTAO} caracteres nos botões e ${L.TITULO_DO_ITEM} na lista`,
    ),
    descricao: z
      .string({ invalid_type_error: 'A descrição da opção é um texto' })
      .trim()
      .max(L.DESCRICAO_DO_ITEM, `A descrição cabe em até ${L.DESCRICAO_DO_ITEM} caracteres`)
      .nullish()
      .transform((valor) => valor || null),
  })
  .strict();

const interativaBruta = z
  .object({
    tipo: z.enum([TIPOS_DA_INTERATIVA.BOTOES, TIPOS_DA_INTERATIVA.LISTA], {
      errorMap: () => ({ message: 'Escolha "Botões" ou "Lista"' }),
    }),
    corpo: texto(
      L.CORPO,
      'Escreva o texto que aparece acima dos botões ou da lista',
      `O texto cabe em até ${L.CORPO} caracteres`,
    ),
    rotuloDoBotao: z
      .string({ invalid_type_error: 'O nome do botão da lista é um texto' })
      .trim()
      .max(L.ROTULO_DA_LISTA, `O nome do botão da lista cabe em até ${L.ROTULO_DA_LISTA} letras`)
      .nullish()
      .transform((valor) => valor || null),
    opcoes: z
      .array(opcao, { invalid_type_error: 'Escreva as opções' })
      .min(1, 'Coloque pelo menos uma opção'),
  })
  .strict()
  .superRefine((item, contexto) => {
    const botoes = item.tipo === TIPOS_DA_INTERATIVA.BOTOES;
    const maximo = botoes ? L.BOTOES : L.ITENS;

    if (item.opcoes.length > maximo) {
      contexto.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['opcoes'],
        message: botoes
          ? `Botões aceitam até ${L.BOTOES} opções. Para mais, use uma lista`
          : `A lista aceita até ${L.ITENS} itens. Divida em duas mensagens`,
      });
    }

    item.opcoes.forEach((opcaoDoItem, indice) => {
      if (botoes && opcaoDoItem.titulo.length > L.TITULO_DO_BOTAO) {
        contexto.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['opcoes', indice, 'titulo'],
          message: `O texto do botão cabe em até ${L.TITULO_DO_BOTAO} caracteres. Encurte ou use uma lista`,
        });
      }

      if (botoes && opcaoDoItem.descricao) {
        contexto.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['opcoes', indice, 'descricao'],
          message: 'Botões não têm descrição. Use uma lista para descrever as opções',
        });
      }
    });

    const titulos = item.opcoes.map((opcaoDoItem) => opcaoDoItem.titulo.toLowerCase());

    if (new Set(titulos).size !== titulos.length) {
      contexto.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['opcoes'],
        message: 'Cada opção precisa de um texto diferente, para o bot saber qual o cliente tocou',
      });
    }
  })
  .transform((item) => ({
    tipo: item.tipo,
    corpo: item.corpo,
    rotuloDoBotao:
      item.tipo === TIPOS_DA_INTERATIVA.LISTA
        ? (item.rotuloDoBotao ?? ROTULO_PADRAO_DA_LISTA)
        : null,
    opcoes: item.opcoes,
  }));

/**
 * `interativas` da rotina: opcional (rotina sem o campo continua válida), até 5. O código de cada
 * uma (`I1`, `I2`...) vem da posição, sem o dono precisar escrevê-lo.
 */
export const interativasSchema = z
  .array(interativaBruta, { invalid_type_error: 'Monte as mensagens com botões ou lista' })
  .max(L.POR_ROTINA, `Use até ${L.POR_ROTINA} mensagens com botões ou lista por rotina`)
  .transform((lista) => lista.map((item, indice) => ({ id: `I${indice + 1}`, ...item })));

/**
 * @typedef {{ titulo: string, descricao: string | null }} OpcaoDaInterativa
 * @typedef {{
 *   id: string, tipo: string, corpo: string, rotuloDoBotao: string | null,
 *   opcoes: OpcaoDaInterativa[],
 * }} Interativa
 */

/**
 * O objeto sem o código (`id`): no banco o código vem da posição.
 *
 * @template {Record<string, unknown>} T
 * @param {T} item
 */
export function semCodigo(item) {
  return Object.fromEntries(Object.entries(item).filter(([chave]) => chave !== 'id'));
}

/**
 * As mensagens com opções como estão no banco, já no formato de resposta. Linha antiga (sem o
 * campo) ou valor estranho: lista vazia, nunca lança.
 *
 * @param {unknown} valor
 * @returns {Interativa[]}
 */
export function lerInterativas(valor) {
  const semId = Array.isArray(valor)
    ? valor.map((item) => {
        if (!item || typeof item !== 'object') {
          return item;
        }

        return semCodigo(item);
      })
    : valor;
  const lida = interativasSchema.safeParse(semId);

  return lida.success ? lida.data : [];
}

/**
 * A mensagem de saída do C9 (`botoes` ou `lista`) da mensagem com opções. Os ids das opções são
 * internos (`I1.1`...); o título é o que o cliente vê e o que volta no clique.
 *
 * @param {Interativa} interativa
 * @param {{ corpo?: string }} [opcoes]  corpo diferente do original (o humano editou o rascunho)
 * @returns {Record<string, unknown>}
 */
export function paraMensagemDeSaida(interativa, { corpo } = {}) {
  const corpoFinal = corpo ?? interativa.corpo;
  const ids = interativa.opcoes.map((_, indice) => `${interativa.id}.${indice + 1}`);

  if (interativa.tipo === TIPOS_DA_INTERATIVA.BOTOES) {
    return {
      tipo: 'botoes',
      texto: corpoFinal,
      botoes: interativa.opcoes.map((item, indice) => ({ id: ids[indice], titulo: item.titulo })),
    };
  }

  return {
    tipo: 'lista',
    texto: corpoFinal,
    rotuloDoBotao: interativa.rotuloDoBotao ?? ROTULO_PADRAO_DA_LISTA,
    secoes: [
      {
        itens: interativa.opcoes.map((item, indice) => ({
          id: ids[indice],
          titulo: item.titulo,
          ...(item.descricao ? { descricao: item.descricao } : {}),
        })),
      },
    ],
  };
}

/**
 * A mensagem com opções que o modelo escolheu no JSON da decisão (`"interativa": "I1"`), entre as
 * da rotina carregada. Sem a chave, código desconhecido ou JSON inválido: `null` (sai o texto).
 *
 * @param {unknown} textoDoModelo  o texto bruto do modelo
 * @param {Interativa[] | null | undefined} disponiveis  as da rotina em andamento
 * @returns {Interativa | null}
 */
export function interativaEscolhida(textoDoModelo, disponiveis) {
  if (
    typeof textoDoModelo !== 'string' ||
    !Array.isArray(disponiveis) ||
    disponiveis.length === 0
  ) {
    return null;
  }

  let json;

  try {
    json = JSON.parse(semCerca(textoDoModelo));
  } catch {
    return null;
  }

  const codigo = json && typeof json === 'object' ? /** @type {any} */ (json).interativa : null;

  if (typeof codigo !== 'string' || !CODIGO_DA_INTERATIVA.test(codigo.trim())) {
    return null;
  }

  return disponiveis.find((item) => item.id === codigo.trim()) ?? null;
}

/**
 * A mensagem com opções que a rodada vai mandar, ou `null` (sai o texto normal). Só vale com a
 * rotina em andamento (não saiu), sem transbordo e fora da primeira resposta (que leva o aviso de
 * assistente virtual junto do texto).
 *
 * @param {{ textoDoModelo: unknown, carregada: { interativas?: unknown } | null | undefined,
 *   situacaoDaRotina: string | null | undefined, transbordou: boolean,
 *   primeiraResposta: boolean }} rodada
 * @returns {Interativa | null}
 */
export function interativaDaRodada({
  textoDoModelo,
  carregada,
  situacaoDaRotina,
  transbordou,
  primeiraResposta,
}) {
  if (!carregada || transbordou || primeiraResposta || situacaoDaRotina === 'saiu') {
    return null;
  }

  return interativaEscolhida(textoDoModelo, lerInterativas(carregada.interativas));
}

/**
 * A mensagem com opções gravada na rodada (`fontes.interativa`), conferida de novo antes de
 * enviar o rascunho do modo sombra. Valor estranho: `null`.
 *
 * @param {unknown} valor
 * @returns {Interativa | null}
 */
export function lerInterativaGravada(valor) {
  const [lida] = lerInterativas([valor]);
  const codigo = /** @type {any} */ (valor)?.id;

  return lida ? { ...lida, id: CODIGO_DA_INTERATIVA.test(codigo) ? codigo : lida.id } : null;
}
