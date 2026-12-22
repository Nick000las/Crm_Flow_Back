/**
 * @file Fluxo → texto (S3-E02): transforma o grafo no mesmo corpo que a rota de criar rotina
 * recebe (quando usar, passo a passo, ferramentas e mensagens com opções). É o texto que o bot
 * segue; o grafo é só a forma de editar. Função pura: recebe um grafo já no formato
 * (`lerGrafo`) e diz o que passa dos limites da rotina como pendência.
 */
import { menorAutonomia } from '#modules/nucleo/atendimento/ferramentas/definicao.js';

import { LIMITES_DAS_ROTINAS } from '../constants.js';
import { LIMITES_DAS_INTERATIVAS } from '../interativas.js';
import {
  PENDENCIAS_DO_FLUXO as P,
  SAIDAS,
  TIPOS_DE_NO as T,
  TIPOS_DE_RESPOSTA,
} from './constants.js';
import { destinosDasSaidas, nosDoGatilhoEmDiante } from './grafo.schema.js';

/**
 * @typedef {import('./grafo.schema.js').Grafo} Grafo
 * @typedef {import('./grafo.schema.js').NoDoGrafo} NoDoGrafo
 * @typedef {import('./catalogo-do-fluxo.service.js').CatalogoDoFluxo} CatalogoDoFluxo
 * @typedef {{ codigo: string, mensagem: string, noId: string | null, arestaId: string | null,
 *   campo: string | null }} ItemDoFluxo
 * @typedef {{
 *   tipo: string, corpo: string, rotuloDoBotao: string | null,
 *   opcoes: { titulo: string, descricao: string | null }[],
 * }} InterativaDaRotina
 * @typedef {{
 *   titulo?: string, quandoUsar: string, passos: string, quandoTermina: string | null,
 *   aoTerminar: string, ferramentas: { nome: string, autonomia: string }[],
 *   interativas: InterativaDaRotina[],
 * }} CorpoDaRotina
 */

const FIM_DE_FRASE = /[.!?:…]["”')]*$/u;

/** @param {string} texto */
const comPonto = (texto) => (!texto || FIM_DE_FRASE.test(texto) ? texto : `${texto}.`);

/** @param {(string | null | undefined | false)[]} frases */
const juntar = (frases) => frases.filter(Boolean).join(' ');

/** @param {string} codigo @param {string} mensagem @param {string} campo @returns {ItemDoFluxo} */
const pendencia = (codigo, mensagem, campo) => ({
  codigo,
  mensagem,
  noId: null,
  arestaId: null,
  campo,
});

/** @param {NoDoGrafo} no */
const temOpcoes = (no) => no.tipo === T.PERGUNTA && no.dados.resposta.opcoes.length > 0;

/**
 * As mensagens com opções do fluxo, na ordem dos passos, e o código (`I1`...) da de cada
 * pergunta. Perguntas idênticas dividem a mesma mensagem.
 *
 * @param {NoDoGrafo[]} ordem
 */
function interativasDoFluxo(ordem) {
  /** @type {InterativaDaRotina[]} */
  const interativas = [];
  const chaves = [];
  const codigos = new Map();

  for (const no of ordem.filter(temOpcoes)) {
    const { texto, resposta } = no.dados;
    const interativa = {
      tipo: resposta.tipo,
      corpo: texto,
      rotuloDoBotao: resposta.tipo === TIPOS_DE_RESPOSTA.LISTA ? resposta.rotuloDoBotao : null,
      opcoes: resposta.opcoes.map(({ titulo, descricao }) => ({ titulo, descricao })),
    };
    const chave = JSON.stringify(interativa);

    if (!chaves.includes(chave)) {
      chaves.push(chave);
      interativas.push(interativa);
    }

    codigos.set(no.id, `I${chaves.indexOf(chave) + 1}`);
  }

  return { interativas, codigos };
}

/**
 * As ferramentas de todos os nós, sem repetir; em dois nós com autonomias diferentes, fica a mais
 * restrita (a rotina tem uma autonomia só por ferramenta).
 *
 * @param {NoDoGrafo[]} ordem
 */
function ferramentasDoFluxo(ordem) {
  /** @type {Map<string, string>} */
  const uniao = new Map();

  for (const { dados } of ordem) {
    const doNo = dados.ferramenta
      ? [{ nome: dados.ferramenta, autonomia: dados.autonomia }]
      : (dados.ferramentas ?? []);

    for (const { nome, autonomia } of doNo) {
      uniao.set(nome, menorAutonomia(autonomia, uniao.get(nome) ?? autonomia));
    }
  }

  return [...uniao].map(([nome, autonomia]) => ({ nome, autonomia }));
}

/**
 * O que a ação usa, pelos nomes do cadastro (as ferramentas do bot recebem nomes, nunca ids).
 *
 * @param {Record<string, any>} parametros
 * @param {Partial<CatalogoDoFluxo>} catalogo
 */
function detalhesDaAcao({ pipelineId, etapa, etiquetaId, servicoId }, catalogo) {
  const funil = catalogo.funis?.find((item) => item.id === pipelineId);
  const nomeDaEtapa = funil?.etapas.find((item) => item.chave === etapa)?.nome;
  const etiqueta = catalogo.etiquetas?.find((item) => item.id === etiquetaId)?.nome;
  const servico = catalogo.servicos?.find((item) => item.id === servicoId)?.nome;
  const detalhes = [
    nomeDaEtapa && `etapa "${nomeDaEtapa}"`,
    funil && `funil "${funil.nome}"`,
    etiqueta && `etiqueta "${etiqueta}"`,
    servico && `serviço "${servico}"`,
  ].filter(Boolean);

  return detalhes.length > 0 ? ` (${detalhes.join(', ')})` : '';
}

/**
 * O que o passo manda fazer, sem o caminho seguinte.
 *
 * @param {NoDoGrafo} no
 * @param {{ codigo: string | undefined, catalogo: Partial<CatalogoDoFluxo> }} contexto
 * @returns {string}
 */
function fazerDoPasso({ tipo, dados }, { codigo, catalogo }) {
  if (tipo === T.PERGUNTA) {
    const campo = catalogo.campos?.find((item) => item.chave === dados.campo);

    return juntar([
      codigo
        ? `Mande a mensagem ${codigo} e espere a resposta.`
        : comPonto(`Pergunte: ${dados.texto}`),
      dados.campo && `A resposta preenche o campo "${campo?.rotulo ?? dados.campo}".`,
    ]);
  }

  if (tipo === T.CONDICAO) {
    return comPonto(dados.texto);
  }

  if (tipo === T.TRANSBORDO) {
    return juntar(['Passe a conversa para a equipe.', comPonto(dados.instrucao)]);
  }

  if (tipo === T.BLOCO_DE_IA) {
    return dados.objetivo;
  }

  return juntar([
    `Use a ferramenta ${dados.ferramenta}${detalhesDaAcao(dados.parametros, catalogo)}.`,
    comPonto(dados.instrucao),
  ]);
}

/**
 * As frases de caminho de um passo que se divide: opções com o mesmo destino ficam juntas.
 *
 * @param {NoDoGrafo} no
 * @param {(saida: string) => string} caminho  "vá ao passo 4" ou "encerre a rotina"
 */
function caminhosDoPasso({ tipo, dados }, caminho) {
  if (tipo === T.CONDICAO) {
    return [
      ...dados.ramos.map(
        ({ id, quando }) => `Se ${quando.replace(/^se\s+/iu, '')}, ${caminho(id)}.`,
      ),
      `Caso contrário, ${caminho(SAIDAS.SENAO)}.`,
    ];
  }

  /** @type {Map<string, string[]>} */
  const porDestino = new Map();

  for (const { id, titulo } of dados.resposta.opcoes) {
    porDestino.set(caminho(id), [...(porDestino.get(caminho(id)) ?? []), `"${titulo}"`]);
  }

  return [
    ...[...porDestino].map(
      ([destino, titulos]) => `Se o cliente escolher ${titulos.join(' ou ')}, ${destino}.`,
    ),
    `Em qualquer outra resposta, ${caminho(SAIDAS.PADRAO)}.`,
  ];
}

/**
 * O texto de um passo, com o caminho seguinte só quando ele não é o passo de baixo.
 *
 * @param {NoDoGrafo} no
 * @param {{ numero: number, total: number, numeros: Map<string, number>,
 *   saidas: Map<string, string> | undefined, codigo: string | undefined,
 *   catalogo: Partial<CatalogoDoFluxo> }} contexto
 */
function textoDoPasso(no, { numero, total, numeros, saidas, codigo, catalogo }) {
  const fazer = fazerDoPasso(no, { codigo, catalogo });

  if (no.tipo === T.TRANSBORDO) {
    return fazer;
  }

  const destinoDa = (/** @type {string} */ saida) => numeros.get(saidas?.get(saida) ?? '') ?? null;
  const caminho = (/** @type {string} */ saida) => {
    const destino = destinoDa(saida);

    return destino === null ? 'encerre a rotina' : `vá ao passo ${destino}`;
  };
  const unico = destinoDa(SAIDAS.PADRAO);
  const divide =
    no.tipo === T.CONDICAO ||
    (temOpcoes(no) && no.dados.resposta.opcoes.some(({ id }) => destinoDa(id) !== unico));

  if (divide) {
    return juntar([fazer, ...caminhosDoPasso(no, caminho)]);
  }

  const segueParaODeBaixo = unico === null ? numero === total : unico === numero + 1;

  return segueParaODeBaixo ? fazer : `${comPonto(fazer)} Depois, ${caminho(SAIDAS.PADRAO)}.`;
}

/**
 * O que passa dos limites da rotina em texto.
 *
 * @param {CorpoDaRotina} rotina
 * @param {boolean} temPassos
 * @returns {ItemDoFluxo[]}
 */
function pendenciasDosLimites({ quandoUsar, passos, interativas, ferramentas }, temPassos) {
  const L = LIMITES_DAS_ROTINAS;
  const MAXIMO_DE_INTERATIVAS = LIMITES_DAS_INTERATIVAS.POR_ROTINA;

  return [
    quandoUsar.length < L.QUANDO_USAR_MINIMO &&
      pendencia(
        P.QUANDO_USAR_CURTO,
        `Diga quando o bot usa a rotina, com pelo menos ${L.QUANDO_USAR_MINIMO} caracteres`,
        'quandoUsar',
      ),
    temPassos &&
      passos.length < L.PASSOS_MINIMO &&
      pendencia(P.PASSOS_CURTOS, 'O fluxo está curto demais. Detalhe os blocos', 'passos'),
    passos.length > L.PASSOS &&
      pendencia(
        P.PASSOS_LONGOS,
        `O fluxo virou um texto de ${passos.length} caracteres e o limite é ${L.PASSOS}. Encurte os blocos ou divida em duas rotinas`,
        'passos',
      ),
    interativas.length > MAXIMO_DE_INTERATIVAS &&
      pendencia(
        P.INTERATIVAS_DEMAIS,
        `Use até ${MAXIMO_DE_INTERATIVAS} perguntas com botões ou lista por rotina`,
        'interativas',
      ),
    ferramentas.length > L.FERRAMENTAS &&
      pendencia(
        P.FERRAMENTAS_DEMAIS,
        `Use até ${L.FERRAMENTAS} ferramentas diferentes por rotina`,
        'ferramentas',
      ),
  ].filter((item) => typeof item === 'object');
}

/**
 * O fluxo como rotina em texto. `rotina` é o corpo do POST de rotinas (com `titulo` só quando
 * recebido: ele não faz parte do grafo). `passoDoNo` diz o número do passo de cada nó. Nó que o
 * gatilho não alcança fica de fora.
 *
 * @param {Grafo} grafo
 * @param {{ titulo?: string, catalogo?: Partial<CatalogoDoFluxo> }} [opcoes]
 * @returns {{ rotina: CorpoDaRotina, passoDoNo: Record<string, number>, pendencias: ItemDoFluxo[] }}
 */
export function grafoEmTexto(grafo, { titulo, catalogo = {} } = {}) {
  const [gatilho, ...passos] = nosDoGatilhoEmDiante(grafo);
  const destinos = destinosDasSaidas(grafo.arestas);
  const numeros = new Map(passos.map((no, indice) => [no.id, indice + 1]));
  const { interativas, codigos } = interativasDoFluxo(passos);
  const textos = passos.map((no, indice) =>
    textoDoPasso(no, {
      numero: indice + 1,
      total: passos.length,
      numeros,
      saidas: destinos.get(no.id),
      codigo: codigos.get(no.id),
      catalogo,
    }),
  );
  /** @type {CorpoDaRotina} */
  const rotina = {
    ...(titulo === undefined ? {} : { titulo }),
    quandoUsar: gatilho?.dados.quandoUsar ?? '',
    // Um passo só não precisa de número (a rotina de texto corrido volta igual).
    passos:
      textos.length === 1
        ? textos[0]
        : textos.map((texto, indice) => `${indice + 1}. ${texto}`).join('\n'),
    quandoTermina: grafo.fim.quandoTermina,
    aoTerminar: grafo.fim.aoTerminar,
    ferramentas: ferramentasDoFluxo(passos),
    interativas,
  };

  return {
    rotina,
    passoDoNo: Object.fromEntries(numeros),
    pendencias: pendenciasDosLimites(rotina, passos.length > 0),
  };
}
