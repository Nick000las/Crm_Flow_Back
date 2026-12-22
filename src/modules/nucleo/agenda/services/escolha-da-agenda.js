/**
 * @file Escolha determinística do que o bot vai consultar na agenda (S3-A05, AG-07): serviço,
 * unidade e profissional a partir dos nomes que o cliente usou. Funções puras sobre o catálogo
 * ativo do tenant (lido em `escolha-da-agenda.service.js`).
 *
 * Regras:
 *
 * - Nome casa sem diferenciar maiúscula nem acento e por trecho: cada palavra do pedido tem de
 *   ser o começo de uma palavra do nome ("ana" casa "Dra. Ana Paula"). Nome igual ao pedido
 *   ganha dos que só casam por trecho. Dois casamentos (e nenhum igual) é ambíguo.
 * - A ordem é serviço, unidade, profissional. Com uma única opção relevante, ela vale sem
 *   pergunta; com mais de uma, devolve o pedido de escolha (no máximo `OPCOES_MAXIMAS` nomes
 *   do cadastro, nunca o texto do pedido nem ids).
 * - Unidade relevante é a unidade ativa de quem atende o serviço. Escolhida a unidade, só ficam
 *   os profissionais dela. Profissional nomeado de forma única dispensa a pergunta da unidade.
 * - Sem profissional e com mais de um que atende: pergunta, a não ser que o cliente tenha dito
 *   que tanto faz (`qualquerProfissional`); aí valem todos os da unidade.
 */

import { CAMPOS_DA_ESCOLHA, LIMITES_DA_ESCOLHA, MOTIVOS_DA_ESCOLHA } from '../constants/escolha.js';

export { CAMPOS_DA_ESCOLHA, LIMITES_DA_ESCOLHA, MOTIVOS_DA_ESCOLHA };

const UNIDADE = 'unidade';

/**
 * Texto comparável: sem acento, minúsculo, só letras e números separados por um espaço.
 *
 * @param {unknown} texto
 * @returns {string}
 */
export function normalizarNome(texto) {
  return String(texto ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/**
 * Os itens que casam com o pedido: os de nome igual, se houver; senão os que casam por trecho.
 *
 * @template {{ nome: string }} T
 * @param {T[]} itens
 * @param {string} pedido
 * @returns {T[]}
 */
export function casarPorNome(itens, pedido) {
  const alvo = normalizarNome(pedido);

  if (alvo.length === 0) {
    return [];
  }

  const palavras = alvo.split(' ');
  const iguais = [];
  const porTrecho = [];

  for (const item of itens) {
    const nome = normalizarNome(item.nome);

    if (nome === alvo) {
      iguais.push(item);
      continue;
    }

    const doNome = nome.split(' ');

    if (palavras.every((palavra) => doNome.some((parte) => parte.startsWith(palavra)))) {
      porTrecho.push(item);
    }
  }

  return iguais.length > 0 ? iguais : porTrecho;
}

/** Nome do cadastro pronto para sair como opção: sem marca nem quebra, curto. */
function nomeDaOpcao(texto) {
  return String(texto ?? '')
    .replace(/[<>{}[\]`]/gu, ' ')
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, LIMITES_DA_ESCOLHA.NOME_DA_OPCAO);
}

/**
 * @param {string} campo
 * @param {string} motivo
 * @param {string[]} nomes
 */
function pedidoDeEscolha(campo, motivo, nomes) {
  const unicos = [...new Set(nomes.map(nomeDaOpcao).filter(Boolean))];

  return {
    campo,
    motivo,
    opcoes: unicos.slice(0, LIMITES_DA_ESCOLHA.OPCOES_MAXIMAS),
    maisOpcoes: unicos.length > LIMITES_DA_ESCOLHA.OPCOES_MAXIMAS,
  };
}

/**
 * @typedef {{ id: string, nome: string, duracaoMinutos: number }} ServicoDaEscolha
 * @typedef {{ id: string, tipo: string, nome: string, unidadeId: string | null,
 *   servicoIds: string[] }} RecursoDaEscolha
 * @typedef {{ servicos: ServicoDaEscolha[], recursos: RecursoDaEscolha[] }} CatalogoDaEscolha
 * @typedef {{ campo: string, motivo: string, opcoes: string[], maisOpcoes: boolean }}
 *   PedidoDeEscolha
 * @typedef {{
 *   servico?: string | null, unidade?: string | null, profissional?: string | null,
 *   avulso?: boolean, qualquerProfissional?: boolean,
 * }} PedidoDoBot  `avulso`: sem serviço, pela duração
 * @typedef {{
 *   escolha: PedidoDeEscolha | null,
 *   servico: ServicoDaEscolha | null,
 *   unidade: { id: string, nome: string } | null,
 *   profissional: { id: string, nome: string, tipo: string } | null,
 *   recursoIds: string[],
 * }} ResultadoDaEscolha  sem `escolha`: `recursoIds` é quem consultar (vazio = ninguém atende)
 */

/** @param {PedidoDeEscolha} escolha  @returns {ResultadoDaEscolha} */
const perguntar = (escolha) => ({
  escolha,
  servico: null,
  unidade: null,
  profissional: null,
  recursoIds: [],
});

/** Os serviços que alguém ativo (fora as unidades) atende. */
function servicosComQuemAtende(catalogo) {
  const atendidos = new Set(
    catalogo.recursos
      .filter((recurso) => recurso.tipo !== UNIDADE)
      .flatMap((recurso) => recurso.servicoIds),
  );

  return catalogo.servicos.filter((servico) => atendidos.has(servico.id));
}

/**
 * O serviço do pedido, ou o pedido de escolha.
 *
 * @param {CatalogoDaEscolha} catalogo
 * @param {PedidoDoBot} pedido
 * @returns {{ servico: ServicoDaEscolha | null } | { escolha: PedidoDeEscolha }}
 */
function escolherServico(catalogo, pedido) {
  const relevantes = servicosComQuemAtende(catalogo);
  const nomes = (lista) => lista.map((servico) => servico.nome);

  if (pedido.servico) {
    const casados = casarPorNome(catalogo.servicos, pedido.servico);

    if (casados.length === 1) {
      return { servico: casados[0] };
    }

    return casados.length > 1
      ? {
          escolha: pedidoDeEscolha(
            CAMPOS_DA_ESCOLHA.SERVICO,
            MOTIVOS_DA_ESCOLHA.AMBIGUO,
            nomes(casados),
          ),
        }
      : {
          escolha: pedidoDeEscolha(
            CAMPOS_DA_ESCOLHA.SERVICO,
            MOTIVOS_DA_ESCOLHA.NAO_ENCONTRADO,
            nomes(relevantes),
          ),
        };
  }

  if (pedido.avulso || relevantes.length === 0) {
    return { servico: null };
  }

  return relevantes.length === 1
    ? { servico: relevantes[0] }
    : {
        escolha: pedidoDeEscolha(
          CAMPOS_DA_ESCOLHA.SERVICO,
          MOTIVOS_DA_ESCOLHA.ESCOLHER,
          nomes(relevantes),
        ),
      };
}

/**
 * Quem pode atender: com serviço, os ativos ligados a ele; avulso, os profissionais e salas.
 *
 * @param {CatalogoDaEscolha} catalogo
 * @param {ServicoDaEscolha | null} servico
 */
function quemAtende(catalogo, servico) {
  return catalogo.recursos.filter((recurso) =>
    servico ? recurso.servicoIds.includes(servico.id) : recurso.tipo !== UNIDADE,
  );
}

/**
 * A unidade de cada recurso que vale para a escolha (a ativa; unidade inativa conta como sem).
 *
 * @param {CatalogoDaEscolha} catalogo
 */
function unidadesAtivas(catalogo) {
  return catalogo.recursos.filter((recurso) => recurso.tipo === UNIDADE);
}

/** O profissional nomeado entre os possíveis; sem casamento, por que não. */
function escolherProfissional(pool, catalogo, nome, rotulo) {
  const casados = casarPorNome(pool, nome);

  if (casados.length === 1) {
    return { profissional: casados[0] };
  }

  if (casados.length > 1) {
    return {
      escolha: pedidoDeEscolha(
        CAMPOS_DA_ESCOLHA.PROFISSIONAL,
        MOTIVOS_DA_ESCOLHA.AMBIGUO,
        casados.map(rotulo),
      ),
    };
  }

  const existe =
    casarPorNome(
      catalogo.recursos.filter((recurso) => recurso.tipo !== UNIDADE),
      nome,
    ).length > 0;

  return {
    escolha: pedidoDeEscolha(
      CAMPOS_DA_ESCOLHA.PROFISSIONAL,
      existe ? MOTIVOS_DA_ESCOLHA.NAO_ATENDE : MOTIVOS_DA_ESCOLHA.NAO_ENCONTRADO,
      pool.map(rotulo),
    ),
  };
}

/**
 * Resolve o pedido do bot no catálogo. Nunca escolhe sozinho entre duas opções.
 *
 * @param {CatalogoDaEscolha} catalogo
 * @param {PedidoDoBot} pedido
 * @returns {ResultadoDaEscolha}
 */
export function resolverEscolha(catalogo, pedido) {
  const doServico = escolherServico(catalogo, pedido);

  if ('escolha' in doServico) {
    return perguntar(doServico.escolha);
  }

  const { servico } = doServico;
  const candidatos = quemAtende(catalogo, servico);
  const unidades = unidadesAtivas(catalogo);
  const unidadePorId = new Map(unidades.map((unidade) => [unidade.id, unidade]));
  const unidadeDe = (recurso) =>
    recurso.tipo === UNIDADE ? recurso : (unidadePorId.get(recurso.unidadeId ?? '') ?? null);
  const relevantes = unidades.filter((unidade) =>
    candidatos.some((recurso) => unidadeDe(recurso)?.id === unidade.id),
  );
  let unidade = null;
  let profissionalPedido = pedido.profissional ?? null;
  let unidadePedida = pedido.unidade ?? null;

  // Compatível com o pedido antigo ("o profissional, a sala ou a unidade"): o nome que não casa
  // com profissional nem sala, mas casa com uma única unidade, é a unidade.
  if (profissionalPedido && !unidadePedida) {
    const pessoas = catalogo.recursos.filter((recurso) => recurso.tipo !== UNIDADE);
    const comoUnidade = casarPorNome(unidades, profissionalPedido);

    if (casarPorNome(pessoas, profissionalPedido).length === 0 && comoUnidade.length === 1) {
      unidadePedida = comoUnidade[0].nome;
      profissionalPedido = null;
    }
  }

  if (unidadePedida) {
    const casadas = casarPorNome(unidades, unidadePedida);

    if (casadas.length !== 1) {
      return perguntar(
        pedidoDeEscolha(
          CAMPOS_DA_ESCOLHA.UNIDADE,
          casadas.length > 1 ? MOTIVOS_DA_ESCOLHA.AMBIGUO : MOTIVOS_DA_ESCOLHA.NAO_ENCONTRADO,
          (casadas.length > 1 ? casadas : relevantes).map((item) => item.nome),
        ),
      );
    }

    if (!relevantes.some((item) => item.id === casadas[0].id)) {
      return perguntar(
        pedidoDeEscolha(
          CAMPOS_DA_ESCOLHA.UNIDADE,
          MOTIVOS_DA_ESCOLHA.NAO_ATENDE,
          relevantes.map((item) => item.nome),
        ),
      );
    }

    unidade = casadas[0];
  }

  const pool = unidade
    ? candidatos.filter((recurso) => unidadeDe(recurso)?.id === unidade.id)
    : candidatos;
  const variasUnidades = !unidade && relevantes.length > 1;
  const rotulo = (recurso) => {
    const daUnidade = unidadeDe(recurso);

    return variasUnidades && daUnidade && daUnidade.id !== recurso.id
      ? `${nomeDaOpcao(recurso.nome)} (${nomeDaOpcao(daUnidade.nome)})`
      : recurso.nome;
  };
  const resultado = (profissional, recursoIds) => ({
    escolha: null,
    servico,
    unidade: unidade
      ? { id: unidade.id, nome: unidade.nome }
      : profissional && unidadeDe(profissional) && unidadeDe(profissional).id !== profissional.id
        ? { id: unidadeDe(profissional).id, nome: unidadeDe(profissional).nome }
        : null,
    profissional: profissional
      ? { id: profissional.id, nome: profissional.nome, tipo: profissional.tipo }
      : null,
    recursoIds,
  });

  if (profissionalPedido) {
    const doProfissional = escolherProfissional(pool, catalogo, profissionalPedido, rotulo);

    if ('escolha' in doProfissional) {
      // Com várias unidades, as opções levam a unidade entre parênteses.
      return perguntar(doProfissional.escolha);
    }

    return resultado(doProfissional.profissional, [doProfissional.profissional.id]);
  }

  if (variasUnidades) {
    return perguntar(
      pedidoDeEscolha(
        CAMPOS_DA_ESCOLHA.UNIDADE,
        MOTIVOS_DA_ESCOLHA.ESCOLHER,
        relevantes.map((item) => item.nome),
      ),
    );
  }

  if (pool.length === 1) {
    return resultado(pool[0], [pool[0].id]);
  }

  if (pool.length > 1 && !pedido.qualquerProfissional) {
    return perguntar(
      pedidoDeEscolha(
        CAMPOS_DA_ESCOLHA.PROFISSIONAL,
        MOTIVOS_DA_ESCOLHA.ESCOLHER,
        pool.map(rotulo),
      ),
    );
  }

  return resultado(
    null,
    pool.map((recurso) => recurso.id),
  );
}
