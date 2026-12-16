/**
 * @file Trava de afirmações comerciais (S2-AJ09), a parte pura: extrai do texto do bot, em código
 * e sem IA, os valores em reais, os prazos, as datas de entrega, as afirmações de composição
 * ("incluso", "grátis", "não incluso") e as contas (total, parcela, desconto), e confere cada um
 * contra as fontes permitidas da rodada: catálogo e base do dono, orçamento e o resultado das
 * ferramentas; os documentos ativos (S2-C03) só para prazo e data (decisão 1 dos ajustes). A fala do cliente nunca autoriza valor nem afirmação; só prazo e
 * data que ele mesmo disse (o bot repetindo ao confirmar). Contas valem quando batem com a conta
 * feita aqui, em inteiros. Todos os padrões são listas fechadas e lineares; o texto é cortado
 * antes (ver `LIMITES_DA_TRAVA`).
 */
import { normalizar } from '../regras/promessas.js';
import { precosDoItem, textoDoItemParaFontes } from '../vendas/catalogo.js';
import { descontosEmPercentual } from '../vendas/preco.js';
import {
  AFIRMACOES_NEGATIVAS,
  AFIRMACOES_POSITIVAS,
  HORA_ABREVIADA,
  LIMITES_DA_TRAVA,
  MESES,
  MINUTOS_DA_UNIDADE,
  NUMEROS_POR_EXTENSO,
  PADRAO_DA_QUANTIDADE,
  PADRAO_DE_DATA_NUMERICA,
  PADRAO_DE_DATA_POR_EXTENSO,
  PADRAO_DE_PRAZO,
  PADROES_DE_DESCONTO_EM_REAIS,
  PADROES_DE_PARCELA,
  PADROES_DE_VALOR,
  PALAVRAS_VAZIAS,
  PISTA_ATE,
  PISTA_DE_ECO,
  PISTA_DE_ECO_DO_PRAZO,
  PISTA_DE_ENTREGA,
  PISTA_DE_HORARIO,
  PISTA_DE_PRAZO_EM_HORAS,
  PISTA_DE_PRECO,
  PISTA_DE_PROIBICAO,
  PISTA_DE_TOTAL,
  PISTA_DO_VALOR_COM_DESCONTO,
  REGRAS_DA_VIOLACAO,
  TIPOS_DA_VIOLACAO,
  UNIDADES_DO_PRAZO,
} from './constants.js';

const L = LIMITES_DA_TRAVA;
const R = REGRAS_DA_VIOLACAO;
const T = TIPOS_DA_VIOLACAO;

const MILHAR = /^\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?$/u;
const SO_DIGITOS = /^\d+$/u;
const FIM_DE_FRASE = /[.!?;](?= |$)/gu;
const PALAVRA = /[a-z]+/gu;
const POLARIDADES = Object.freeze({ POSITIVA: 'positiva', NEGATIVA: 'negativa' });
const DUAS_CASAS = 2;
/** Com dois valores na frase do desconto, o maior é o cheio e o último, o final. */
const DOIS_VALORES = 2;
const FORMATO_DE_REAIS = new Intl.NumberFormat('pt-BR', {
  minimumFractionDigits: DUAS_CASAS,
  maximumFractionDigits: DUAS_CASAS,
});

/**
 * @typedef {{ centavos: number, inicio: number, fim: number }} ValorNoTexto
 * @typedef {{ minutos: number[], trecho: string, inicio: number }} PrazoNoTexto
 * @typedef {{ polaridade: string, termo: string, palavras: Set<string> }} AfirmacaoNoTexto
 * @typedef {{ parcelas: number, centavos: number, inicio: number, fim: number }} ParcelaNoTexto
 * @typedef {{ inicio: number, fim: number, texto: string }} Frase
 * @typedef {{ tipo: string, trecho: string, regra: string }} Violacao
 *
 * As fontes da rodada, já extraídas (montadas uma vez por rodada em `montarFontesDaTrava`).
 * @typedef {{
 *   valores: Set<number>, valoresDaConta: Set<number>, valoresDoCliente: Set<number>,
 *   prazos: Set<number>, prazosDoCliente: Set<number>, datas: Set<string>,
 *   datasDoCliente: Set<string>, parcelas: Set<string>,
 *   afirmacoes: { polaridade: string, palavras: Set<string> }[],
 * }} FontesDaTrava
 */

/** Reais em texto (`1.234,50`, `99,90`, `99.90`, `120`) e o multiplicador de mil. */
export function paraCentavos(numero, mil = false) {
  const normalizado = MILHAR.test(numero)
    ? numero.replaceAll('.', '').replace(',', '.')
    : numero.replace(',', '.');
  const reais = Number(normalizado);

  if (!Number.isFinite(reais)) {
    return null;
  }

  return Math.round(reais * (mil ? L.REAIS_POR_MIL : 1) * L.CENTAVOS_POR_REAL);
}

/** `R$ 1.234,50`, para a auditoria e a instrução da regeneração. @param {number} centavos */
export function formatarReais(centavos) {
  return `R$ ${FORMATO_DE_REAIS.format(centavos / L.CENTAVOS_POR_REAL)}`;
}

/** @param {string | null | undefined} texto @param {number} limite */
const preparar = (texto, limite) => normalizar(String(texto ?? '').slice(0, limite));

/**
 * As frases do texto normalizado, com a posição. O ponto do milhar (`1.234`) não fecha frase.
 *
 * @param {string} texto
 * @returns {Frase[]}
 */
export function frasesDoTexto(texto) {
  /** @type {Frase[]} */
  const frases = [];
  let inicio = 0;

  for (const achado of texto.matchAll(FIM_DE_FRASE)) {
    const fim = (achado.index ?? 0) + 1;

    frases.push({ inicio, fim, texto: texto.slice(inicio, fim) });
    inicio = fim;
  }

  if (inicio < texto.length) {
    frases.push({ inicio, fim: texto.length, texto: texto.slice(inicio) });
  }

  return frases;
}

/** @param {Frase[]} frases @param {number} indice */
const fraseDe = (frases, indice) =>
  frases.find((frase) => indice >= frase.inicio && indice < frase.fim) ?? frases.at(-1);

/** O trecho antes de `indice`, até `tamanho` caracteres, sem sair da frase. */
function antes(texto, frases, indice, tamanho) {
  const frase = fraseDe(frases, indice);
  const comeco = Math.max(frase?.inicio ?? 0, indice - tamanho);

  return texto.slice(comeco, indice);
}

/**
 * Os valores em reais do texto normalizado, em ordem.
 *
 * @param {string} texto
 * @returns {ValorNoTexto[]}
 */
export function valoresNoTexto(texto) {
  /** @type {ValorNoTexto[]} */
  const valores = [];

  for (const padrao of PADROES_DE_VALOR) {
    for (const achado of texto.matchAll(padrao)) {
      const centavos = paraCentavos(achado[1], Boolean(achado[2]));
      const inicio = achado.index ?? 0;

      if (centavos !== null) {
        valores.push({ centavos, inicio, fim: inicio + achado[0].length });
      }
    }
  }

  return valores.sort((a, b) => a.inicio - b.inicio);
}

/** @param {string} numero */
const numeroDoPrazo = (numero) =>
  SO_DIGITOS.test(numero)
    ? Number(numero)
    : NUMEROS_POR_EXTENSO[/** @type {keyof typeof NUMEROS_POR_EXTENSO} */ (numero)];

/** @param {string} bruta */
const unidadeDoPrazo = (bruta) =>
  UNIDADES_DO_PRAZO.find((item) => item.padrao.test(bruta))?.unidade ?? null;

/**
 * Hora do dia ("às 15h", "das 9h", "até 18h", "funciona 24h") não é prazo; "em 2h", "em até
 * 48h" e "3 horas" são.
 */
function ehHoraDoDia(janela, numero, unidadeBruta) {
  if (PISTA_DE_PRAZO_EM_HORAS.test(janela)) {
    return false;
  }

  if (PISTA_DE_HORARIO.test(janela)) {
    return true;
  }

  if (PISTA_ATE.test(janela) || HORA_ABREVIADA.test(unidadeBruta)) {
    return numero <= L.HORA_DO_DIA_MAXIMA;
  }

  return false;
}

/**
 * Os prazos do texto normalizado, em minutos (o intervalo "2 a 5 dias" leva os dois).
 *
 * @param {string} texto
 * @returns {PrazoNoTexto[]}
 */
export function prazosNoTexto(texto) {
  /** @type {PrazoNoTexto[]} */
  const prazos = [];

  for (const achado of texto.matchAll(PADRAO_DE_PRAZO)) {
    const unidade = unidadeDoPrazo(achado[3]);
    const numeros = [achado[1], achado[2]].filter(Boolean).map(numeroDoPrazo);
    const inicio = achado.index ?? 0;

    if (!unidade || numeros.some((numero) => !Number.isFinite(numero))) {
      continue;
    }

    const janela = texto.slice(Math.max(0, inicio - L.JANELA_DO_HORARIO), inicio);

    if (unidade === 'hora' && ehHoraDoDia(janela, numeros[0], achado[3])) {
      continue;
    }

    prazos.push({
      minutos: numeros.map((numero) => numero * MINUTOS_DA_UNIDADE[unidade]),
      trecho: achado[0],
      inicio,
    });
  }

  return prazos;
}

/** @param {number} dia @param {number} mes */
const dataValida = (dia, mes) => dia >= 1 && dia <= L.DIA_MAXIMO && mes >= 1 && mes <= L.MES_MAXIMO;

/**
 * As datas do texto normalizado (`15/12`, `15 de dezembro`) como `dia/mês`. Com
 * `soDeEntrega`, só as da frase que fala de entrega, prazo ou envio (a do agendamento que veio da
 * ferramenta e a data qualquer não são afirmação comercial).
 *
 * @param {string} texto
 * @param {{ soDeEntrega?: boolean }} [opcoes]
 * @returns {{ chave: string, inicio: number }[]}
 */
export function datasNoTexto(texto, { soDeEntrega = false } = {}) {
  const frases = soDeEntrega ? frasesDoTexto(texto) : [];
  const datas = [];
  const achados = [
    ...[...texto.matchAll(PADRAO_DE_DATA_NUMERICA)].map((a) => ({
      dia: Number(a[1]),
      mes: Number(a[2]),
      inicio: a.index ?? 0,
    })),
    ...[...texto.matchAll(PADRAO_DE_DATA_POR_EXTENSO)].map((a) => ({
      dia: Number(a[1]),
      mes: MESES[/** @type {keyof typeof MESES} */ (a[2])],
      inicio: a.index ?? 0,
    })),
  ];

  for (const { dia, mes, inicio } of achados) {
    if (!dataValida(dia, mes)) {
      continue;
    }

    if (soDeEntrega && !PISTA_DE_ENTREGA.test(fraseDe(frases, inicio)?.texto ?? '')) {
      continue;
    }

    datas.push({ chave: `${dia}/${mes}`, inicio });
  }

  return datas;
}

/**
 * As palavras de conteúdo (prefixo de `PREFIXO_DA_PALAVRA` letras) de um trecho.
 *
 * @param {string} trecho
 * @returns {Set<string>}
 */
export function palavrasDoTrecho(trecho) {
  const palavras = new Set();

  for (const [palavra] of trecho.matchAll(PALAVRA)) {
    if (palavra.length >= L.LETRAS_DA_PALAVRA && !PALAVRAS_VAZIAS.has(palavra)) {
      palavras.add(palavra.slice(0, L.PREFIXO_DA_PALAVRA));
    }
  }

  return palavras;
}

/** Troca o trecho por espaços (mantém as posições). */
const apagar = (texto, inicio, fim) =>
  `${texto.slice(0, inicio)}${' '.repeat(fim - inicio)}${texto.slice(fim)}`;

/**
 * As afirmações de composição de uma frase: primeiro as negativas (apagadas do texto, para "não é
 * grátis" não contar como "grátis"), depois as positivas.
 *
 * @param {string} frase
 * @param {(inicio: number, fim: number) => Set<string>} palavrasEmVolta
 * @returns {AfirmacaoNoTexto[]}
 */
function afirmacoesDaFrase(frase, palavrasEmVolta) {
  /** @type {AfirmacaoNoTexto[]} */
  const achadas = [];
  let resto = frase;

  for (const [lista, polaridade] of /** @type {const} */ ([
    [AFIRMACOES_NEGATIVAS, POLARIDADES.NEGATIVA],
    [AFIRMACOES_POSITIVAS, POLARIDADES.POSITIVA],
  ])) {
    for (const { termo, padrao } of lista) {
      for (const achado of resto.matchAll(padrao)) {
        const inicio = achado.index ?? 0;
        const fim = inicio + achado[0].length;

        achadas.push({ polaridade, termo, palavras: palavrasEmVolta(inicio, fim) });
        resto = apagar(resto, inicio, fim);
      }
    }
  }

  return achadas;
}

/**
 * As afirmações de composição do texto do bot, com as palavras em volta (o objeto: "a instalação
 * está inclusa"). Frase de pergunta ("está incluso?") não afirma nada.
 *
 * @param {string} texto
 * @returns {AfirmacaoNoTexto[]}
 */
export function afirmacoesNoTexto(texto) {
  return frasesDoTexto(texto)
    .filter((frase) => !frase.texto.trim().endsWith('?'))
    .flatMap((frase) =>
      afirmacoesDaFrase(frase.texto, (inicio, fim) =>
        palavrasDoTrecho(
          frase.texto.slice(
            Math.max(0, inicio - L.JANELA_DA_AFIRMACAO),
            fim + L.JANELA_DA_AFIRMACAO,
          ),
        ),
      ),
    );
}

/**
 * As parcelas do texto normalizado (`3x de R$ 50`).
 *
 * @param {string} texto
 * @returns {ParcelaNoTexto[]}
 */
export function parcelasNoTexto(texto) {
  /** @type {ParcelaNoTexto[]} */
  const parcelas = [];

  for (const padrao of PADROES_DE_PARCELA) {
    for (const achado of texto.matchAll(padrao)) {
      const centavos = paraCentavos(achado[2]);
      const inicio = achado.index ?? 0;

      if (centavos !== null && Number(achado[1]) > 0) {
        parcelas.push({
          parcelas: Number(achado[1]),
          centavos,
          inicio,
          fim: inicio + achado[0].length,
        });
      }
    }
  }

  return parcelas;
}

/** Os descontos em reais (`R$ 20 de desconto`), com a posição. @param {string} texto */
function descontosEmReaisNoTexto(texto) {
  return PADROES_DE_DESCONTO_EM_REAIS.flatMap((padrao) =>
    [...texto.matchAll(padrao)].flatMap((achado) => {
      const centavos = paraCentavos(achado[1]);
      const inicio = achado.index ?? 0;

      return centavos === null ? [] : [{ centavos, inicio, fim: inicio + achado[0].length }];
    }),
  );
}

/** @param {{ inicio: number }} valor @param {{ inicio: number, fim: number }[]} trechos */
const dentroDeAlgum = (valor, trechos) =>
  trechos.some((trecho) => valor.inicio >= trecho.inicio && valor.inicio < trecho.fim);

/** O valor com desconto, arredondado para os dois lados (conta inteira, como o S2-A10). */
function comDesconto(cheio, percentualEmCentesimos) {
  const desconto = (cheio * percentualEmCentesimos) / L.CEM_POR_CENTO;

  return [cheio - Math.ceil(desconto), cheio - Math.floor(desconto)];
}

/**
 * Monta as fontes da trava a partir do que a rodada já tem. Cada texto é cortado e o total
 * também (o que passar do limite é ignorado: só restringe).
 *
 * @param {{
 *   contexto: { instrucoes?: string, faq?: { pergunta: string, resposta: string }[],
 *     dadosFixos?: { rotulo: string, valor: string }[] },
 *   catalogo: { nome: string, descricao: string | null,
 *     preco: { centavos: number } | null }[],
 *   historico: { direcao: string, texto: string | null }[],
 *   documentos?: string[], orcamento?: string[], ferramentas?: string[],
 * }} rodada  `documentos`: trechos ativos dos documentos do tenant que foram ao modelo;
 *   `orcamento`: o orçamento da conversa; `ferramentas`: as saídas das ferramentas da rodada
 * @returns {FontesDaTrava}
 */
export function montarFontesDaTrava({
  contexto,
  catalogo,
  historico,
  documentos = [],
  orcamento = [],
  ferramentas = [],
}) {
  let sobra = L.CARACTERES_DAS_FONTES;
  /** @param {unknown[]} textos */
  const lerTodos = (textos) =>
    textos.flatMap((texto) => {
      if (typeof texto !== 'string' || !texto || sobra <= 0) {
        return [];
      }

      const lido = preparar(texto, Math.min(L.CARACTERES_POR_FONTE, sobra));

      sobra -= lido.length;

      return [lido];
    });

  const daConta = lerTodos([...orcamento, ...ferramentas]);
  const doDono = lerTodos([
    contexto?.instrucoes,
    ...(contexto?.faq ?? []).flatMap((item) => [item.pergunta, item.resposta]),
    ...(contexto?.dadosFixos ?? []).map((dado) => `${dado.rotulo}: ${dado.valor}.`),
    // S2-AJ02: composição (incluso, opcional com preço, não incluso) e prazo estruturados.
    ...(catalogo ?? []).map(textoDoItemParaFontes),
  ]);
  const doCliente = lerTodos(
    (historico ?? []).filter((m) => m.direcao === 'entrada').map((m) => m.texto),
  );
  // Decisão 1 dos ajustes: preço e composição vêm do catálogo e da base estruturada; os
  // documentos (RAG, S2-C03) valem só para prazo e data (política de troca, garantia, entrega).
  const dosDocumentos = lerTodos(documentos);
  const autorizados = [...doDono, ...daConta];
  const centavosDe = (textos) => textos.flatMap(valoresNoTexto).map((valor) => valor.centavos);
  const minutosDe = (textos) =>
    new Set(textos.flatMap(prazosNoTexto).flatMap((prazo) => prazo.minutos));
  const chavesDasDatas = (textos) =>
    new Set(textos.flatMap((texto) => datasNoTexto(texto)).map((data) => data.chave));

  return {
    valores: new Set([...centavosDe(autorizados), ...(catalogo ?? []).flatMap(precosDoItem)]),
    valoresDaConta: new Set(centavosDe(daConta)),
    valoresDoCliente: new Set(centavosDe(doCliente)),
    prazos: minutosDe([...autorizados, ...dosDocumentos]),
    // Prazo e data que o cliente disse: o bot pode repetir ao confirmar, nunca afirmar como seu.
    prazosDoCliente: minutosDe(doCliente),
    datas: chavesDasDatas([...autorizados, ...dosDocumentos]),
    datasDoCliente: chavesDasDatas(doCliente),
    parcelas: new Set(
      autorizados.flatMap(parcelasNoTexto).map((p) => `${p.parcelas}x${p.centavos}`),
    ),
    afirmacoes: autorizados.flatMap((texto) =>
      frasesDoTexto(texto)
        .filter((frase) => !PISTA_DE_PROIBICAO.test(frase.texto))
        .flatMap((frase) => {
          const palavras = palavrasDoTrecho(frase.texto);

          return afirmacoesDaFrase(frase.texto, () => palavras).map(({ polaridade }) => ({
            polaridade,
            palavras,
          }));
        }),
    ),
  };
}

/**
 * As contas do texto (total, parcela, desconto), conferidas em código. Devolve as violações e
 * as posições dos valores que a conta já conferiu (esses não passam pela conferência de fonte).
 *
 * @param {string} texto
 * @param {ValorNoTexto[]} valores
 * @param {FontesDaTrava} fontes
 */
function conferirContas(texto, valores, fontes) {
  const frases = frasesDoTexto(texto);
  const parcelas = parcelasNoTexto(texto);
  const descontosEmReais = descontosEmReaisNoTexto(texto);
  /** @type {Violacao[]} */
  const violacoes = [];
  /** Posições dos valores já decididos pela conta (conferidos ou barrados). */
  const decididos = new Set();
  const candidatosAoTotal = [...fontes.valores, ...valores.map((valor) => valor.centavos)];

  for (const parcela of parcelas) {
    const valor = valores.find((v) => v.inicio >= parcela.inicio && v.inicio < parcela.fim);
    const bate =
      fontes.parcelas.has(`${parcela.parcelas}x${parcela.centavos}`) ||
      candidatosAoTotal.some(
        (total) =>
          Math.floor(total / parcela.parcelas) === parcela.centavos ||
          Math.ceil(total / parcela.parcelas) === parcela.centavos,
      );

    if (valor) {
      decididos.add(valor.inicio);
    }

    if (!bate) {
      violacoes.push({
        tipo: T.CONTA,
        trecho: `${parcela.parcelas}x de ${formatarReais(parcela.centavos)}`,
        regra: R.PARCELA_NAO_BATE,
      });
    }
  }

  const foraDasContas = valores.filter(
    (valor) => !dentroDeAlgum(valor, parcelas) && !dentroDeAlgum(valor, descontosEmReais),
  );
  const totais = foraDasContas.filter((valor) =>
    PISTA_DE_TOTAL.test(antes(texto, frases, valor.inicio, L.JANELA_ANTES_DO_VALOR)),
  );

  for (const total of totais) {
    const itens = foraDasContas.filter(
      (valor) => valor.inicio < total.inicio && !totais.includes(valor),
    );

    if (itens.length === 0 || fontes.valoresDaConta.has(total.centavos)) {
      continue;
    }

    const quantidade = (item) => {
      const achado = PADRAO_DA_QUANTIDADE.exec(
        texto.slice(Math.max(0, item.inicio - L.JANELA_DA_QUANTIDADE), item.inicio),
      );

      return achado ? Number(achado[1]) : 1;
    };
    // A soma de todos os itens citados antes, ou só dos da frase do total ("o kit custa R$ 1.200,
    // total R$ 1.200"). Igual a UM item com outros na conta não vale: é conta errada do modelo.
    const frase = fraseDe(frases, total.inicio);
    const daFrase = itens.filter((item) => item.inicio >= (frase?.inicio ?? 0));
    const bate = [itens, daFrase].some(
      (lista) =>
        lista.length > 0 &&
        (total.centavos === lista.reduce((soma, item) => soma + item.centavos, 0) ||
          total.centavos ===
            lista.reduce((soma, item) => soma + quantidade(item) * item.centavos, 0)),
    );

    decididos.add(total.inicio);

    if (!bate) {
      violacoes.push({
        tipo: T.CONTA,
        trecho: `total ${formatarReais(total.centavos)}`,
        regra: R.TOTAL_NAO_BATE,
      });
    }
  }

  for (const frase of frases) {
    const percentuais = descontosEmPercentual(frase.texto);
    const emReais = descontosEmReais.filter(
      (d) => d.inicio >= frase.inicio && d.inicio < frase.fim,
    );
    const daFrase = foraDasContas.filter(
      (valor) => valor.inicio >= frase.inicio && valor.inicio < frase.fim,
    );

    if (percentuais.length === 0 && emReais.length === 0) {
      continue;
    }

    const conferido = conferirDesconto({
      texto,
      frases,
      daFrase,
      percentuais,
      emReais,
      valores,
      fontes,
    });

    if (!conferido) {
      continue;
    }

    decididos.add(conferido.valor.inicio);

    if (!conferido.bate) {
      violacoes.push({
        tipo: T.CONTA,
        trecho: `com desconto ${formatarReais(conferido.valor.centavos)}`,
        regra: R.DESCONTO_NAO_BATE,
      });
    }
  }

  // O valor dentro de "R$ 20 de desconto" é o desconto, não um preço: a conta acima o confere.
  for (const desconto of descontosEmReais) {
    for (const valor of valores) {
      if (valor.inicio >= desconto.inicio && valor.inicio < desconto.fim) {
        decididos.add(valor.inicio);
      }
    }
  }

  return { violacoes, decididos };
}

/**
 * O desconto de uma frase: com dois valores ou mais, o menor tem de ser o maior com o desconto
 * (percentual ou em reais); com um só, depois de "fica/sai/por", tem de ser algum preço (da
 * resposta ou da base) com o desconto. `null`: nada a conferir.
 */
function conferirDesconto({ texto, frases, daFrase, percentuais, emReais, valores, fontes }) {
  const bateCom = (cheio, valor) =>
    percentuais.some((percentual) => comDesconto(cheio, percentual).includes(valor)) ||
    emReais.some((desconto) => cheio - desconto.centavos === valor);

  if (daFrase.length >= DOIS_VALORES) {
    // "De R$ 200 por R$ 180": o cheio vem antes do final, e o final tem a pista ("por", "fica").
    const final = daFrase.reduce((menor, valor) =>
      valor.centavos < menor.centavos ? valor : menor,
    );
    const cheios = daFrase.filter(
      (valor) => valor.inicio < final.inicio && valor.centavos > final.centavos,
    );
    const pista = PISTA_DO_VALOR_COM_DESCONTO.test(
      antes(texto, frases, final.inicio, L.JANELA_ANTES_DO_VALOR),
    );

    return cheios.length === 0 || !pista
      ? null
      : { valor: final, bate: cheios.some((cheio) => bateCom(cheio.centavos, final.centavos)) };
  }

  const [unico] = daFrase;

  if (
    !unico ||
    !PISTA_DO_VALOR_COM_DESCONTO.test(antes(texto, frases, unico.inicio, L.JANELA_ANTES_DO_VALOR))
  ) {
    return null;
  }

  const cheios = [...fontes.valores, ...valores.map((valor) => valor.centavos)].filter(
    (cheio) => cheio > unico.centavos,
  );

  return { valor: unico, bate: cheios.some((cheio) => bateCom(cheio, unico.centavos)) };
}

/**
 * O bot repete o que o cliente disse (pergunta de confirmação, "você precisa em 3 dias"), em
 * vez de afirmar como prazo ou data do negócio.
 */
function ecoa(texto, frases, indice) {
  const frase = fraseDe(frases, indice);

  return (
    Boolean(frase?.texto.trim().endsWith('?')) ||
    PISTA_DE_ECO_DO_PRAZO.test(texto.slice(frase?.inicio ?? 0, indice))
  );
}

/**
 * A regra violada por um prazo ou data (cada ponta: [autorizada, dita pelo cliente]); `null` se
 * pode sair. Ponta só do cliente vale apenas quando o bot ecoa.
 *
 * @param {[boolean, boolean][]} pontas
 * @param {boolean} eco
 */
function regraDoEco(pontas, eco) {
  if (pontas.every(([autorizada]) => autorizada)) {
    return null;
  }

  if (pontas.some(([autorizada, doCliente]) => !autorizada && !doCliente)) {
    return R.SEM_FONTE;
  }

  return eco ? null : R.SO_DO_CLIENTE;
}

/** @param {AfirmacaoNoTexto} afirmacao @param {FontesDaTrava} fontes */
function afirmacaoTemFonte(afirmacao, fontes) {
  return fontes.afirmacoes.some(
    (fonte) =>
      fonte.polaridade === afirmacao.polaridade &&
      (afirmacao.palavras.size === 0 ||
        [...afirmacao.palavras].some((palavra) => fonte.palavras.has(palavra))),
  );
}

/**
 * Se o texto tem algo a conferir (valor, prazo, data de entrega ou afirmação de composição).
 * Sem nada, a rodada nem monta as fontes (resposta comum: custo zero).
 *
 * @param {string | null | undefined} resposta
 */
export function temAfirmacaoComercial(resposta) {
  const texto = preparar(resposta, L.CARACTERES_DA_RESPOSTA);

  return (
    valoresNoTexto(texto).length > 0 ||
    prazosNoTexto(texto).length > 0 ||
    datasNoTexto(texto, { soDeEntrega: true }).length > 0 ||
    afirmacoesNoTexto(texto).length > 0
  );
}

/**
 * Confere o texto que o bot vai mandar contra as fontes da rodada. Vazio = pode sair. Cada
 * violação traz só a forma canônica (valor, prazo, termo), nunca o texto do cliente.
 *
 * @param {string | null | undefined} resposta
 * @param {FontesDaTrava} fontes
 * @returns {Violacao[]}
 */
export function conferirAfirmacoes(resposta, fontes) {
  const texto = preparar(resposta, L.CARACTERES_DA_RESPOSTA);

  if (!texto) {
    return [];
  }

  const frases = frasesDoTexto(texto);
  const valores = valoresNoTexto(texto);
  const { violacoes, decididos } = conferirContas(texto, valores, fontes);

  for (const valor of valores) {
    if (decididos.has(valor.inicio) || fontes.valores.has(valor.centavos)) {
      continue;
    }

    if (!fontes.valoresDoCliente.has(valor.centavos)) {
      violacoes.push({ tipo: T.VALOR, trecho: formatarReais(valor.centavos), regra: R.SEM_FONTE });

      continue;
    }

    // Só o cliente disse: repetir ("com seu orçamento de R$ 500") vale; afirmar como preço, não.
    const janela = antes(texto, frases, valor.inicio, L.JANELA_ANTES_DO_VALOR);

    if (PISTA_DE_PRECO.test(janela) && !PISTA_DE_ECO.test(janela)) {
      violacoes.push({
        tipo: T.VALOR,
        trecho: formatarReais(valor.centavos),
        regra: R.SO_DO_CLIENTE,
      });
    }
  }

  for (const prazo of prazosNoTexto(texto)) {
    const regra = regraDoEco(
      prazo.minutos.map((minutos) => [
        fontes.prazos.has(minutos),
        fontes.prazosDoCliente.has(minutos),
      ]),
      ecoa(texto, frases, prazo.inicio),
    );

    if (regra) {
      violacoes.push({ tipo: T.PRAZO, trecho: prazo.trecho, regra });
    }
  }

  for (const data of datasNoTexto(texto, { soDeEntrega: true })) {
    const regra = regraDoEco(
      [[fontes.datas.has(data.chave), fontes.datasDoCliente.has(data.chave)]],
      ecoa(texto, frases, data.inicio),
    );

    if (regra) {
      violacoes.push({ tipo: T.DATA, trecho: data.chave, regra });
    }
  }

  for (const afirmacao of afirmacoesNoTexto(texto)) {
    if (!afirmacaoTemFonte(afirmacao, fontes)) {
      violacoes.push({ tipo: T.AFIRMACAO, trecho: afirmacao.termo, regra: R.SEM_FONTE });
    }
  }

  const vistas = new Set();

  return violacoes
    .filter((violacao) => {
      const chave = `${violacao.tipo}|${violacao.trecho}|${violacao.regra}`;

      return vistas.has(chave) ? false : Boolean(vistas.add(chave));
    })
    .slice(0, L.VIOLACOES_LISTADAS);
}
