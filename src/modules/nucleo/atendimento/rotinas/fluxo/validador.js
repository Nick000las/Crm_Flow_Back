/**
 * @file Validador único do fluxo da rotina (S3-E01, CFG-08): o canvas, a conversão, o rascunho e a
 * publicação passam por aqui. Confere o formato, as ligações e as referências contra o catálogo
 * do tenant. Função pura.
 *
 * - `erros`: formato inválido, ligação impossível ou referência que não existe no tenant. O fluxo
 *   não pode ser usado.
 * - `pendencias`: falta algo (nó solto, saída sem destino, texto em branco, limite da rotina).
 *   Serve de rascunho, não de publicação.
 * - `avisos`: não impedem nada.
 */
import { AUTONOMIAS } from '#modules/nucleo/atendimento/ferramentas/constants.js';
import { menorAutonomia } from '#modules/nucleo/atendimento/ferramentas/definicao.js';

import {
  AVISOS_DO_FLUXO as A,
  ERROS_DO_FLUXO as E,
  PENDENCIAS_DO_FLUXO as P,
  SAIDAS,
  TIPOS_DE_NO as T,
  TIPOS_DE_RESPOSTA,
} from './constants.js';
import { destinosDasSaidas, lerGrafo, nosDoGatilhoEmDiante, saidasDoNo } from './grafo.schema.js';
import { grafoEmTexto } from './grafo-em-texto.js';

/**
 * @typedef {import('./grafo.schema.js').Grafo} Grafo
 * @typedef {import('./grafo.schema.js').NoDoGrafo} NoDoGrafo
 * @typedef {import('./catalogo-do-fluxo.service.js').CatalogoDoFluxo} CatalogoDoFluxo
 * @typedef {import('./grafo-em-texto.js').ItemDoFluxo} ItemDoFluxo
 * @typedef {{ erros: ItemDoFluxo[], pendencias: ItemDoFluxo[], avisos: ItemDoFluxo[] }} Achados
 */

/**
 * @param {string} codigo
 * @param {string} mensagem
 * @param {{ noId?: string | null, arestaId?: string | null, campo?: string | null }} [onde]
 * @returns {ItemDoFluxo}
 */
export function itemDoFluxo(codigo, mensagem, { noId = null, arestaId = null, campo = null } = {}) {
  return { codigo, mensagem, noId, arestaId, campo };
}

/**
 * Um erro do Zod como item: `nos.3.dados.texto` vira o id do nó e `texto`.
 *
 * @param {import('zod').ZodIssue} issue
 * @param {any} valor  o que chegou (só para achar o id; pode ser qualquer coisa)
 */
function itemDoFormato({ path, message }, valor) {
  const [lista, indice, ...resto] = path;
  const dono = typeof indice === 'number' ? valor?.[lista]?.[indice]?.id : null;
  const id = typeof dono === 'string' ? dono : null;
  const campo = (
    id ? resto.filter((parte, posicao) => posicao > 0 || parte !== 'dados') : path
  ).join('.');

  return itemDoFluxo(E.FORMATO_INVALIDO, message, {
    noId: lista === 'nos' ? id : null,
    arestaId: lista === 'arestas' ? id : null,
    campo: campo || null,
  });
}

/** @param {string[]} ids @returns {string[]} */
const repetidos = (ids) => [...new Set(ids.filter((id, indice) => ids.indexOf(id) !== indice))];

/**
 * Ligações: um gatilho só, ids únicos, aresta entre nós que existem, saída que o nó tem e uma
 * ligação por saída.
 *
 * @param {Grafo} grafo
 * @returns {ItemDoFluxo[]}
 */
function errosDasLigacoes({ nos, arestas }) {
  const porId = new Map(nos.map((no) => [no.id, no]));
  const usadas = new Set();
  const erros = [
    ...repetidos(nos.map((no) => no.id)).map((noId) =>
      itemDoFluxo(E.NO_REPETIDO, 'Dois blocos têm o mesmo identificador', { noId }),
    ),
    ...repetidos(arestas.map((aresta) => aresta.id)).map((arestaId) =>
      itemDoFluxo(E.ARESTA_REPETIDA, 'Duas ligações têm o mesmo identificador', { arestaId }),
    ),
  ];

  if (nos.filter((no) => no.tipo === T.GATILHO).length !== 1) {
    erros.push(itemDoFluxo(E.GATILHO_UNICO, 'O fluxo precisa de exatamente um início'));
  }

  for (const { id: arestaId, de, saida, para } of arestas) {
    const origem = porId.get(de);
    const destino = porId.get(para);

    if (!origem || !destino) {
      erros.push(
        itemDoFluxo(E.ARESTA_SEM_NO, 'A ligação aponta para um bloco que não existe', { arestaId }),
      );

      continue;
    }

    if (destino.tipo === T.GATILHO) {
      erros.push(
        itemDoFluxo(E.ARESTA_PARA_O_GATILHO, 'Nenhum bloco pode voltar para o início', {
          arestaId,
        }),
      );
    }

    if (!saidasDoNo(origem).includes(saida)) {
      erros.push(
        itemDoFluxo(E.SAIDA_INEXISTENTE, 'A ligação sai de um caminho que o bloco não tem', {
          noId: de,
          arestaId,
        }),
      );
    }

    if (usadas.has(`${de}:${saida}`)) {
      erros.push(
        itemDoFluxo(E.SAIDA_REPETIDA, 'Cada caminho do bloco leva a um lugar só', {
          noId: de,
          arestaId,
        }),
      );
    }

    usadas.add(`${de}:${saida}`);
  }

  return erros;
}

/**
 * Confere uma ferramenta do nó no catálogo e devolve a autonomia que vale (até o teto dela).
 *
 * @param {{ nome: string, autonomia: string }} ferramenta
 * @param {{ no: NoDoGrafo, campo: string, catalogo: CatalogoDoFluxo, achados: Achados }} contexto
 * @returns {string}
 */
function conferirFerramenta({ nome, autonomia }, { no, campo, catalogo, achados }) {
  const onde = { noId: no.id, campo };
  const doCatalogo = catalogo.ferramentas.find((item) => item.nome === nome);

  if (!doCatalogo) {
    achados.erros.push(
      itemDoFluxo(
        E.FERRAMENTA_INDISPONIVEL,
        `A ferramenta "${nome}" não está disponível nesta conta. Escolha outra ou tire do bloco`,
        onde,
      ),
    );

    return autonomia;
  }

  if (no.tipo !== T.BLOCO_DE_IA && doCatalogo.tipoDeNo !== no.tipo) {
    achados.erros.push(
      itemDoFluxo(
        E.FERRAMENTA_DE_OUTRO_TIPO,
        `"${doCatalogo.titulo}" não cabe neste tipo de bloco`,
        onde,
      ),
    );
  }

  if (doCatalogo.autonomiaDoTenant === AUTONOMIAS.DESLIGADO) {
    achados.avisos.push(
      itemDoFluxo(
        A.FERRAMENTA_NAO_LIBERADA,
        `"${doCatalogo.titulo}" não está liberada para o bot. Libere em "O que o bot pode fazer" para ele usar`,
        onde,
      ),
    );
  }

  const efetiva = menorAutonomia(autonomia, doCatalogo.autonomiaMaxima);

  if (efetiva !== autonomia) {
    achados.avisos.push(
      itemDoFluxo(
        A.AUTONOMIA_REDUZIDA,
        `"${doCatalogo.titulo}" sempre pede aprovação: o bloco ficou com "Pede minha aprovação"`,
        onde,
      ),
    );
  }

  return efetiva;
}

/**
 * Funil, etapa, etiqueta e serviço de uma ação.
 *
 * @param {NoDoGrafo} no
 * @param {CatalogoDoFluxo} catalogo
 * @param {Achados} achados
 */
function conferirParametros({ id: noId, dados }, catalogo, { erros, pendencias }) {
  const { pipelineId, etapa, etiquetaId, servicoId } = dados.parametros;
  const funil = catalogo.funis.find((item) => item.id === pipelineId);

  if (pipelineId && !funil) {
    erros.push(
      itemDoFluxo(E.FUNIL_INEXISTENTE, 'Este funil não existe mais ou está desativado', {
        noId,
        campo: 'parametros.pipelineId',
      }),
    );
  }

  if (etapa && !pipelineId) {
    pendencias.push(
      itemDoFluxo(P.ETAPA_SEM_FUNIL, 'Escolha o funil da etapa', {
        noId,
        campo: 'parametros.pipelineId',
      }),
    );
  }

  if (etapa && funil && !funil.etapas.some((item) => item.chave === etapa)) {
    erros.push(
      itemDoFluxo(E.ETAPA_INEXISTENTE, 'Esta etapa não existe mais neste funil', {
        noId,
        campo: 'parametros.etapa',
      }),
    );
  }

  if (etiquetaId && !catalogo.etiquetas.some((item) => item.id === etiquetaId)) {
    erros.push(
      itemDoFluxo(E.ETIQUETA_INEXISTENTE, 'Esta etiqueta não existe mais ou está desativada', {
        noId,
        campo: 'parametros.etiquetaId',
      }),
    );
  }

  if (servicoId && !catalogo.servicos.some((item) => item.id === servicoId)) {
    erros.push(
      itemDoFluxo(E.SERVICO_INEXISTENTE, 'Este serviço não existe mais ou está desativado', {
        noId,
        campo: 'parametros.servicoId',
      }),
    );
  }
}

/**
 * O que o dono ainda não escreveu no nó.
 *
 * @param {NoDoGrafo} no
 * @returns {ItemDoFluxo[]}
 */
function pendenciasDoConteudo({ id: noId, tipo, dados }) {
  /** @type {ItemDoFluxo[]} */
  const itens = [];
  const exigirTexto = (/** @type {string} */ valor, /** @type {string} */ campo) => {
    if (!valor) {
      itens.push(itemDoFluxo(P.TEXTO_VAZIO, 'Escreva o texto deste bloco', { noId, campo }));
    }
  };

  if (tipo === T.PERGUNTA) {
    const { opcoes, tipo: formato } = dados.resposta;
    const titulos = opcoes.map((item) => item.titulo.toLowerCase()).filter(Boolean);

    exigirTexto(dados.texto, 'texto');

    opcoes.forEach((item, indice) => exigirTexto(item.titulo, `resposta.opcoes.${indice}.titulo`));

    if (formato !== TIPOS_DE_RESPOSTA.LIVRE && opcoes.length === 0) {
      itens.push(
        itemDoFluxo(P.SEM_OPCOES, 'Coloque pelo menos uma opção', {
          noId,
          campo: 'resposta.opcoes',
        }),
      );
    }

    if (repetidos(titulos).length > 0) {
      itens.push(
        itemDoFluxo(
          P.OPCOES_REPETIDAS,
          'Cada opção precisa de um texto diferente, para o bot saber qual o cliente tocou',
          { noId, campo: 'resposta.opcoes' },
        ),
      );
    }
  }

  if (tipo === T.CONDICAO) {
    dados.ramos.forEach((item, indice) => exigirTexto(item.quando, `ramos.${indice}.quando`));
  }

  if (tipo === T.BLOCO_DE_IA) {
    exigirTexto(dados.objetivo, 'objetivo');
  }

  if (dados.ferramenta === '') {
    itens.push(
      itemDoFluxo(P.SEM_FERRAMENTA, 'Escolha o que o bot faz neste bloco', {
        noId,
        campo: 'ferramenta',
      }),
    );
  }

  return itens;
}

/**
 * Confere um nó contra o catálogo e devolve a cópia com as autonomias limitadas.
 *
 * @param {NoDoGrafo} no
 * @param {CatalogoDoFluxo} catalogo
 * @param {Achados} achados
 * @returns {NoDoGrafo}
 */
function conferirNo(no, catalogo, achados) {
  const { id: noId, tipo, dados } = no;

  achados.pendencias.push(...pendenciasDoConteudo(no));

  if (
    tipo === T.PERGUNTA &&
    dados.campo &&
    !catalogo.campos.some((item) => item.chave === dados.campo)
  ) {
    achados.erros.push(
      itemDoFluxo(E.CAMPO_INEXISTENTE, 'O bot não pode preencher este campo do CRM', {
        noId,
        campo: 'campo',
      }),
    );
  }

  if (tipo === T.TRANSBORDO && dados.filaId) {
    const onde = { noId, campo: 'filaId' };

    if (catalogo.filas.some((item) => item.id === dados.filaId)) {
      achados.avisos.push(
        itemDoFluxo(
          A.FILA_SEM_EFEITO,
          'A fila escolhida ainda não muda o destino: vale a regra de Equipes',
          onde,
        ),
      );
    } else {
      achados.erros.push(itemDoFluxo(E.FILA_INEXISTENTE, 'Esta fila não existe mais', onde));
    }
  }

  if (tipo === T.BLOCO_DE_IA) {
    const ferramentas = dados.ferramentas.map((item, indice) => ({
      nome: item.nome,
      autonomia: conferirFerramenta(item, {
        no,
        campo: `ferramentas.${indice}`,
        catalogo,
        achados,
      }),
    }));

    return { ...no, dados: { ...dados, ferramentas } };
  }

  if (tipo === T.ACAO_DO_CRM || tipo === T.ACAO_DA_AGENDA) {
    conferirParametros(no, catalogo, achados);

    if (dados.ferramenta) {
      const autonomia = conferirFerramenta(
        { nome: dados.ferramenta, autonomia: dados.autonomia },
        { no, campo: 'ferramenta', catalogo, achados },
      );

      return { ...no, dados: { ...dados, autonomia } };
    }
  }

  return no;
}

/**
 * As saídas que faltam ligar. A `padrao` sem ligação termina a rotina (só a do início é
 * obrigatória); pergunta com opções e nenhuma ligação também termina.
 *
 * @param {NoDoGrafo} no
 * @param {Map<string, string> | undefined} ligadas
 * @returns {string[]}
 */
function saidasSemDestino(no, ligadas) {
  const faltam = saidasDoNo(no).filter((saida) => !ligadas?.has(saida));

  if (no.tipo === T.GATILHO) {
    return faltam;
  }

  return no.tipo === T.PERGUNTA && !ligadas
    ? []
    : faltam.filter((saida) => saida !== SAIDAS.PADRAO);
}

/**
 * Nó que o início não alcança e saída sem destino.
 *
 * @param {Grafo} grafo
 * @returns {ItemDoFluxo[]}
 */
function pendenciasDasLigacoes(grafo) {
  const alcancados = new Set(nosDoGatilhoEmDiante(grafo).map((no) => no.id));
  const destinos = destinosDasSaidas(grafo.arestas);

  return grafo.nos.flatMap((no) => [
    ...(alcancados.has(no.id)
      ? []
      : [
          itemDoFluxo(P.NO_SOLTO, 'Este bloco está solto: nenhum caminho chega até ele', {
            noId: no.id,
          }),
        ]),
    ...saidasSemDestino(no, destinos.get(no.id)).map((saida) =>
      itemDoFluxo(P.SAIDA_SEM_DESTINO, 'Ligue este caminho a um bloco', {
        noId: no.id,
        campo: saida,
      }),
    ),
  ]);
}

/**
 * Valida um fluxo contra o catálogo do tenant.
 *
 * `grafo` é o que se grava: normalizado (textos aparados, autonomia até o teto da ferramenta), ou
 * `null` quando o formato nem pôde ser lido. `valido` = sem erros (serve de rascunho);
 * `publicavel` = sem erros nem pendências.
 *
 * @param {unknown} valor
 * @param {CatalogoDoFluxo} catalogo
 * @returns {{ valido: boolean, publicavel: boolean, grafo: Grafo | null } & Achados}
 */
export function validarGrafo(valor, catalogo) {
  const lido = lerGrafo(valor);

  if (!lido.success) {
    return {
      valido: false,
      publicavel: false,
      grafo: null,
      erros: lido.error.issues.map((issue) => itemDoFormato(issue, valor)),
      pendencias: [],
      avisos: [],
    };
  }

  const lidoDoZod = /** @type {Grafo} */ (lido.data);
  /** @type {Achados} */
  const achados = { erros: errosDasLigacoes(lidoDoZod), pendencias: [], avisos: [] };
  const ligacoesCertas = achados.erros.length === 0;
  const grafo = {
    ...lidoDoZod,
    nos: lidoDoZod.nos.map((no) => conferirNo(no, catalogo, achados)),
  };

  // Com ligação errada, "solto" e "sem destino" só repetiriam o erro.
  if (ligacoesCertas) {
    achados.pendencias.push(
      ...pendenciasDasLigacoes(grafo),
      ...grafoEmTexto(grafo, { catalogo }).pendencias,
    );
  }

  const valido = achados.erros.length === 0;

  return { valido, publicavel: valido && achados.pendencias.length === 0, grafo, ...achados };
}
