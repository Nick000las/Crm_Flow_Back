/**
 * @file Texto → fluxo sem IA (S3-E02): cada passo numerado da rotina vira um bloco de IA com o
 * texto do dono, em fila; a frase que manda usar `I1` vira a pergunta com as opções dela. Função
 * pura e determinística: é também a saída segura quando a IA não pode ou não consegue converter.
 */
import { AO_TERMINAR } from '../constants.js';
import { lerInterativas, TIPOS_DA_INTERATIVA } from '../interativas.js';
import {
  AVISOS_DA_CONVERSAO as A,
  ESQUEMA_DO_GRAFO,
  LIMITES_DO_FLUXO,
  SAIDAS,
  TIPOS_DE_NO as T,
} from './constants.js';
import { posicionarEmCamadas } from './posicoes.js';
import { itemDoFluxo } from './validador.js';

/**
 * @typedef {import('../interativas.js').Interativa} Interativa
 * @typedef {import('./grafo-em-texto.js').ItemDoFluxo} ItemDoFluxo
 * @typedef {{
 *   titulo?: string, quandoUsar: string, passos: string, quandoTermina?: string | null,
 *   aoTerminar?: string, ferramentas?: { nome: string, autonomia: string }[],
 *   interativas?: unknown,
 * }} RotinaEmTexto  a rotina da rota (GET) ou o corpo do POST
 * @typedef {{ texto: string } | { interativa: Interativa, frase: string | null }} Parte
 */

/** Id do nó de início nos fluxos convertidos. */
export const ID_DO_INICIO = 'inicio';

/** "1. ", "2) ", "3: " ou "4 - " (mas não "2 - 3 dias", que é texto). */
const PASSO_NUMERADO = /^\s*(\d{1,3})\s*(?:[.):]\s+|[–-]\s+(?!\d))/u;
const CITACAO = /\bI(\d{1,2})\b/gu;
const REFERENCIA_A_PASSO = /\bpassos?\s+\d/iu;
/** Fim de frase ou de linha, com o separador capturado para remontar o texto igual. */
const ENTRE_FRASES = /((?<=[.!?])\s+|\n+)/u;
/** A frase que `grafoEmTexto` escreve: trocá-la pela pergunta não perde nada. */
const FRASE_GERADA = /^Mande a mensagem I\d{1,2} e espere a resposta\.$/u;
const BLOCO_SO_COM_FERRAMENTAS =
  'Siga a conversa e use as ferramentas da rotina quando o cliente precisar.';

/**
 * Os `dados` da pergunta que manda esta mensagem com opções (texto e opções do dono, sem mudar).
 *
 * @param {Interativa} interativa
 * @param {string | null} [campo]
 */
export function perguntaDaInterativa({ tipo, corpo, rotuloDoBotao, opcoes }, campo = null) {
  return {
    texto: corpo,
    campo,
    resposta: {
      tipo,
      rotuloDoBotao: tipo === TIPOS_DA_INTERATIVA.LISTA ? rotuloDoBotao : null,
      opcoes: opcoes.map(({ titulo, descricao }, indice) => ({
        id: `opcao-${indice + 1}`,
        titulo,
        descricao,
      })),
    },
  };
}

/** @param {string} noId @param {Interativa} interativa */
export function avisoDaNaoCitada(noId, interativa) {
  return itemDoFluxo(
    A.INTERATIVA_NAO_CITADA,
    `Nenhum passo dizia quando mandar a mensagem ${interativa.id}. Ela ficou no fim: ponha no lugar certo`,
    { noId },
  );
}

/**
 * Os passos do texto, sem o número. O que vem antes do primeiro número é um passo; linha sem
 * número, ou com número que volta (lista dentro do passo), continua o de cima. Texto sem números
 * é um passo só.
 *
 * @param {string} passos
 */
function passosDoTexto(passos) {
  /** @type {string[][]} */
  const partes = [[]];
  let ultimo = 0;

  for (const linha of passos.split(/\r?\n/u)) {
    const numero = Number(PASSO_NUMERADO.exec(linha)?.[1] ?? -1);

    if (numero >= ultimo) {
      ultimo = numero;
      partes.push([linha.replace(PASSO_NUMERADO, '')]);
    } else {
      partes[partes.length - 1].push(linha);
    }
  }

  return partes.map((linhas) => linhas.join('\n').trim()).filter(Boolean);
}

/**
 * Separa um passo em textos e perguntas. Só a primeira citação de cada mensagem vira pergunta; as
 * seguintes citam o texto dela, porque o código muda quando o fluxo volta a ser texto.
 *
 * @param {string} passo
 * @param {{ interativas: Interativa[], usadas: Set<string>, desconhecidas: Set<string> }} contexto
 * @returns {Parte[]}
 */
function partesDoPasso(passo, { interativas, usadas, desconhecidas }) {
  /** @type {Parte[]} */
  const partes = [];
  let corrente = '';
  const fecharTexto = () => {
    if (corrente.trim()) {
      partes.push({ texto: corrente.trim() });
    }

    corrente = '';
  };

  for (const pedaco of passo.split(ENTRE_FRASES)) {
    const novas = [];

    for (const [codigo] of pedaco.matchAll(CITACAO)) {
      const interativa = interativas.find((item) => item.id === codigo);

      if (!interativa) {
        desconhecidas.add(codigo);
      } else if (!usadas.has(codigo)) {
        usadas.add(codigo);
        novas.push(interativa);
      }
    }

    if (novas.length === 0) {
      corrente += pedaco.replace(CITACAO, (codigo) => {
        const interativa = interativas.find((item) => item.id === codigo);

        return interativa ? `"${interativa.corpo}"` : codigo;
      });

      continue;
    }

    fecharTexto();

    partes.push(
      ...novas.map((interativa, indice) => ({
        interativa,
        frase: indice === 0 && !FRASE_GERADA.test(pedaco.trim()) ? pedaco.trim() : null,
      })),
    );
  }

  fecharTexto();

  return partes;
}

/**
 * Junta textos vizinhos, do fim para o começo, até caber no limite de nós e de ligações.
 *
 * @param {Parte[]} partes
 * @returns {Parte[]}
 */
function agrupar(partes) {
  const opcoes = partes.reduce(
    (total, parte) => total + ('interativa' in parte ? parte.interativa.opcoes.length : 0),
    0,
  );
  // Um nó é o início; cada parte recebe uma ligação e cada opção tem a sua.
  const maximo = Math.min(LIMITES_DO_FLUXO.NOS - 1, LIMITES_DO_FLUXO.ARESTAS - opcoes);
  const cabem = [...partes];

  for (let indice = cabem.length - 1; indice > 0 && cabem.length > maximo; indice -= 1) {
    const anterior = cabem[indice - 1];
    const atual = cabem[indice];

    if ('texto' in anterior && 'texto' in atual) {
      cabem.splice(indice - 1, 1 + 1, { texto: `${anterior.texto}\n${atual.texto}` });
    }
  }

  return cabem;
}

/**
 * Converte a rotina em texto num fluxo em fila, já com posições. Não confere o catálogo: passe o
 * resultado por `validarGrafo`.
 *
 * @param {RotinaEmTexto} rotina
 * @returns {{ grafo: import('./grafo.schema.js').Grafo, avisos: ItemDoFluxo[] }}
 */
export function textoEmGrafo(rotina) {
  const interativas = lerInterativas(rotina.interativas);
  const ferramentas = (rotina.ferramentas ?? []).map(({ nome, autonomia }) => ({
    nome,
    autonomia,
  }));
  const contexto = { interativas, usadas: new Set(), desconhecidas: new Set() };
  const passos = passosDoTexto(rotina.passos);
  const citadas = passos.flatMap((passo) => partesDoPasso(passo, contexto));
  const naoCitadas = interativas.filter((item) => !contexto.usadas.has(item.id));
  const todas = [...citadas, ...naoCitadas.map((interativa) => ({ interativa, frase: null }))];
  const partes = agrupar(todas);

  if (ferramentas.length > 0 && !partes.some((parte) => 'texto' in parte)) {
    partes.push({ texto: BLOCO_SO_COM_FERRAMENTAS });
  }

  const primeiroTexto = partes.findIndex((parte) => 'texto' in parte);
  const idDaParte = (/** @type {number} */ indice) => `passo-${indice + 1}`;
  const nos = [
    { id: ID_DO_INICIO, tipo: T.GATILHO, dados: { quandoUsar: rotina.quandoUsar } },
    ...partes.map((parte, indice) => ({
      id: idDaParte(indice),
      ...('interativa' in parte
        ? { tipo: T.PERGUNTA, dados: perguntaDaInterativa(parte.interativa) }
        : {
            tipo: T.BLOCO_DE_IA,
            dados: {
              objetivo: parte.texto,
              ferramentas: indice === primeiroTexto ? ferramentas : [],
            },
          }),
    })),
  ];
  const arestas = nos.slice(0, -1).flatMap((no, indice) => {
    const opcoes = no.tipo === T.PERGUNTA ? no.dados.resposta.opcoes : [];

    return [...opcoes.map((/** @type {{ id: string }} */ item) => item.id), SAIDAS.PADRAO].map(
      (saida) => ({ de: no.id, saida, para: idDaParte(indice) }),
    );
  });
  const avisos = partes.flatMap((parte, indice) => {
    if (!('interativa' in parte)) {
      return [];
    }

    const noId = idDaParte(indice);

    if (naoCitadas.includes(parte.interativa)) {
      return [avisoDaNaoCitada(noId, parte.interativa)];
    }

    return parte.frase
      ? [
          itemDoFluxo(
            A.FRASE_TROCADA,
            `A pergunta entrou no lugar de: "${parte.frase}". Confira se falta alguma instrução`,
            { noId },
          ),
        ]
      : [];
  });

  for (const codigo of contexto.desconhecidas) {
    avisos.push(
      itemDoFluxo(
        A.INTERATIVA_INEXISTENTE,
        `O texto cita a mensagem ${codigo}, que não existe na rotina. Corrija o bloco`,
      ),
    );
  }

  if (partes.length < todas.length) {
    avisos.push(
      itemDoFluxo(
        A.PASSOS_AGRUPADOS,
        'A rotina tem passos demais para um bloco cada: os últimos ficaram juntos',
      ),
    );
  }

  const mesmaNumeracao =
    partes.length === passos.length && PASSO_NUMERADO.test(rotina.passos.trimStart());

  if (!mesmaNumeracao && REFERENCIA_A_PASSO.test(rotina.passos)) {
    avisos.push(
      itemDoFluxo(
        A.REFERENCIA_A_PASSO,
        'O texto cita outro passo pelo número e a numeração mudou. Confira os blocos',
      ),
    );
  }

  return {
    grafo: {
      esquema: ESQUEMA_DO_GRAFO,
      nos: posicionarEmCamadas(nos, arestas),
      arestas: arestas.map((aresta, indice) => ({ id: `ligacao-${indice + 1}`, ...aresta })),
      fim: {
        quandoTermina: rotina.quandoTermina || null,
        aoTerminar: rotina.aoTerminar ?? AO_TERMINAR.VOLTAR_AO_FLUXO,
      },
    },
    avisos,
  };
}
