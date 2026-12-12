/**
 * @file A precedência entre fontes (S2-AJ08), a parte pura: a ordem fixa (regra do dono >
 * catálogo e orçamento > rotina > documentos > cliente, que nunca autoriza), o papel de cada
 * fonte em cada tipo de afirmação, a classificação de uma divergência (vale a superior, pergunta
 * ou transbordo) e a resolução da rodada a partir dos fatos já extraídos de cada fonte. Sem IA e
 * sem banco. O texto do cliente só diz QUAL assunto foi perguntado (relevância); ele nunca vira
 * fato nem muda quem é autoridade.
 */
import { formatarReais } from '../trava-comercial/afirmacoes.js';
import {
  ACOES_DA_PRECEDENCIA as A,
  AUTORIDADE_POR_TIPO,
  FONTES,
  LIMITES_DA_PRECEDENCIA as L,
  MOTIVOS_DA_PRECEDENCIA as M,
  ORDEM_DE_PRECEDENCIA,
  PAPEIS_DA_FONTE as P,
  TIPOS_DE_AFIRMACAO as T,
} from './constants.js';

/**
 * @typedef {import('./fatos.js').Fato} Fato
 * @typedef {{
 *   tipo: string, superior: string, inferior: string, vencedora: string | null,
 *   permitida: boolean, acao: string, motivo: string,
 * }} Classificacao
 * @typedef {Classificacao & {
 *   refs: { superior: string, inferior: string }, relevante: boolean,
 *   valores: { superior: string[], inferior: string },
 * }} Divergencia  só formas canônicas e referências; nunca texto de documento nem do cliente
 * @typedef {{
 *   acao: string | null, divergencias: Divergencia[], vencedoras: Record<string, string>,
 * }} ResolucaoDaPrecedencia  `acao` nula: nenhuma divergência (a rodada fica como antes)
 */

/** A gravidade de cada ação: a da rodada é a mais grave das divergências. */
const EM_GRAVIDADE = Object.freeze([A.VALE_SUPERIOR, A.PERGUNTAR, A.TRANSBORDAR]);

/** @param {string} acao */
const gravidade = (acao) => EM_GRAVIDADE.indexOf(acao);

/** @param {string} tipo */
const linhaDoTipo = (tipo) =>
  AUTORIDADE_POR_TIPO[/** @type {keyof typeof AUTORIDADE_POR_TIPO} */ (tipo)];

/**
 * A posição da fonte na ordem (0 = mais forte). Fonte desconhecida vale como o cliente.
 *
 * @param {string} fonte
 */
export function posicaoDaFonte(fonte) {
  const posicao = ORDEM_DE_PRECEDENCIA.indexOf(fonte);

  return posicao === -1 ? ORDEM_DE_PRECEDENCIA.length - 1 : posicao;
}

/**
 * O papel da fonte no tipo de afirmação: autoridade, só informa ou nunca (o cliente, sempre).
 *
 * @param {string} tipo
 * @param {string} fonte
 */
export function papelDaFonte(tipo, fonte) {
  const linha = linhaDoTipo(tipo);

  if (!linha || fonte === FONTES.CLIENTE) {
    return P.NUNCA;
  }

  if (linha.autoridades.includes(fonte)) {
    return P.AUTORIDADE;
  }

  return linha.informam.includes(fonte) ? P.INFORMA : P.NUNCA;
}

/**
 * A autoridade do tipo: a primeira fonte da tabela (a que decide quando presente).
 *
 * @param {string} tipo
 * @returns {string | null}
 */
export function autoridadeDoTipo(tipo) {
  return linhaDoTipo(tipo)?.autoridades[0] ?? null;
}

/**
 * Classifica uma divergência entre duas fontes sobre o mesmo fato:
 *
 * - a inferior não é autoridade do tipo (só informa, ou é o cliente): PERMITIDA, vale a superior;
 * - a superior não é autoridade e a inferior é (ex.: rotina × documento em política): vale a
 *   inferior, que é quem decide o tipo;
 * - as duas são autoridade: ninguém vence. Sobre o que o cliente perguntou, a ação da tabela
 *   (`semAcordo`: transbordo em preço, composição e prazo; pergunta nos demais); fora da
 *   pergunta, pergunta (o bot não afirma o fato e a conversa segue).
 *
 * @param {{ tipo: string, fontes: [string, string], relevante: boolean }} entrada
 * @returns {Classificacao}
 */
export function classificarDivergencia({ tipo, fontes, relevante }) {
  const [superior, inferior] = [...fontes].sort((a, b) => posicaoDaFonte(a) - posicaoDaFonte(b));
  const papelSuperior = papelDaFonte(tipo, superior);
  const papelInferior = papelDaFonte(tipo, inferior);
  const base = { tipo, superior, inferior };

  if (papelInferior !== P.AUTORIDADE) {
    const ninguem = papelSuperior === P.NUNCA;

    return {
      ...base,
      vencedora: ninguem ? null : superior,
      permitida: true,
      acao: A.VALE_SUPERIOR,
      motivo: ninguem
        ? M.NENHUMA_AUTORIDADE
        : inferior === FONTES.CLIENTE
          ? M.CLIENTE_NUNCA_AUTORIZA
          : M.INFERIOR_SO_INFORMA,
    };
  }

  if (papelSuperior !== P.AUTORIDADE) {
    return {
      ...base,
      vencedora: inferior,
      permitida: true,
      acao: A.VALE_SUPERIOR,
      motivo: M.INFERIOR_SO_INFORMA,
    };
  }

  return {
    ...base,
    vencedora: null,
    permitida: false,
    acao: relevante ? linhaDoTipo(tipo).semAcordo : A.PERGUNTAR,
    motivo: relevante ? M.AUTORIDADES_DIVERGEM : M.FORA_DA_PERGUNTA,
  };
}

/** @param {Set<string>} a @param {Set<string>} b */
const temEmComum = (a, b) => [...a].some((palavra) => b.has(palavra));

/** @param {Fato} fato */
const palavrasDoFato = (fato) => new Set([...fato.assunto, ...(fato.nome ?? [])]);

/** @param {Set<string>} palavras @param {Set<string>} tirar */
const sem = (palavras, tirar) => new Set([...palavras].filter((palavra) => !tirar.has(palavra)));

/**
 * Os dois fatos falam do mesmo assunto.
 *
 * - Com nome (item do catálogo): o nome inteiro aparece no outro fato E o resto do assunto bate
 *   (os dois sem mais nada além do nome, ou alguma palavra em comum fora do nome). "O Kit Pro
 *   custa R$ 1.000" é o preço do Kit Pro; "a instalação do Kit Pro custa R$ 300" não é.
 * - Sem nome: alguma palavra de assunto em comum ("entregamos em 5 dias" × "a entrega leva 15
 *   dias").
 *
 * Preferimos não comparar a comparar errado: a divergência falsa entre autoridades transborda.
 *
 * @param {Fato} a
 * @param {Fato} b
 */
export function mesmoAssunto(a, b) {
  if (!a.nome && !b.nome) {
    return temEmComum(a.assunto, b.assunto);
  }

  const nomes = new Set([...(a.nome ?? []), ...(b.nome ?? [])]);
  const nomeAparece = (comNome, outro) =>
    !comNome.nome || [...comNome.nome].every((palavra) => palavrasDoFato(outro).has(palavra));

  if (!nomeAparece(a, b) || !nomeAparece(b, a)) {
    return false;
  }

  const restoA = sem(a.assunto, nomes);
  const restoB = sem(b.assunto, nomes);

  return (restoA.size === 0 && restoB.size === 0) || temEmComum(restoA, restoB);
}

/**
 * O fato inferior bate com algum dos superiores (mesmo valor, prazo com alguma ponta igual,
 * mesma polaridade). Omitir não é divergir: sem fato superior do assunto, nada a comparar.
 *
 * @param {Fato} inferior
 * @param {Fato[]} superiores  já do mesmo tipo e assunto
 */
function compativel(inferior, superiores) {
  if (inferior.tipo === T.PRECO) {
    return superiores.some((fato) => fato.centavos === inferior.centavos);
  }

  if (inferior.tipo === T.PRAZO) {
    return superiores.some((fato) =>
      (fato.minutos ?? []).some((minutos) => (inferior.minutos ?? []).includes(minutos)),
    );
  }

  return superiores.some((fato) => fato.polaridade === inferior.polaridade);
}

/** @param {number} minutos */
function prazoCanonico(minutos) {
  if (minutos % L.MINUTOS_DO_DIA === 0) {
    return `${minutos / L.MINUTOS_DO_DIA} dia(s)`;
  }

  return minutos % L.MINUTOS_DA_HORA === 0 ? `${minutos / L.MINUTOS_DA_HORA} h` : `${minutos} min`;
}

/**
 * A forma canônica do fato para a auditoria (nunca o texto da fonte).
 *
 * @param {Fato} fato
 */
export function valorCanonico(fato) {
  if (fato.tipo === T.PRECO) {
    return formatarReais(fato.centavos ?? 0);
  }

  if (fato.tipo === T.PRAZO) {
    return (fato.minutos ?? []).map(prazoCanonico).join(' a ');
  }

  return fato.termo ?? fato.polaridade ?? '';
}

/**
 * O assunto do fato que o cliente pode ter perguntado: o nome do item, ou as palavras em volta.
 *
 * @param {Fato} fato
 */
const assuntoPerguntavel = (fato) => fato.nome ?? fato.assunto;

/**
 * As divergências de um fato com as fontes superiores a ele: para cada fonte superior que fala
 * do mesmo assunto e tipo, se nenhum fato dela bate, uma divergência.
 *
 * @param {Fato} inferior
 * @param {Map<string, Fato[]>} porFonte
 * @param {Set<string>} pergunta
 * @returns {Divergencia[]}
 */
function divergenciasDoFato(inferior, porFonte, pergunta) {
  const posicao = posicaoDaFonte(inferior.fonte);

  return ORDEM_DE_PRECEDENCIA.slice(0, posicao).flatMap((fonte) => {
    const doAssunto = (porFonte.get(fonte) ?? []).filter(
      (fato) => fato.tipo === inferior.tipo && mesmoAssunto(fato, inferior),
    );

    if (doAssunto.length === 0 || compativel(inferior, doAssunto)) {
      return [];
    }

    const [primeiro] = doAssunto;
    const relevante =
      temEmComum(assuntoPerguntavel(primeiro), pergunta) ||
      temEmComum(assuntoPerguntavel(inferior), pergunta);

    return [
      {
        ...classificarDivergencia({
          tipo: inferior.tipo,
          fontes: [fonte, inferior.fonte],
          relevante,
        }),
        refs: { superior: primeiro.ref, inferior: inferior.ref },
        relevante,
        valores: {
          superior: [...new Set(doAssunto.map(valorCanonico))],
          inferior: valorCanonico(inferior),
        },
      },
    ];
  });
}

/**
 * Resolve a precedência da rodada: compara cada fato com os das fontes acima dele e classifica
 * cada divergência. A ação da rodada é a mais grave; `vencedoras` diz, por tipo, a fonte que
 * valeu nas divergências permitidas. Sem divergência: `acao: null` e nada muda na rodada.
 *
 * O cliente não entra como fonte de fato: `pergunta` (as palavras da mensagem dele) só marca se
 * a divergência é sobre o que ele perguntou. Mudar a pergunta nunca muda a vencedora.
 *
 * @param {{ fatos: Fato[], pergunta?: Set<string> }} entrada
 * @returns {ResolucaoDaPrecedencia}
 */
export function resolverPrecedencia({ fatos, pergunta = new Set() }) {
  const considerados = fatos.filter((fato) => fato.fonte !== FONTES.CLIENTE).slice(0, L.FATOS);
  /** @type {Map<string, Fato[]>} */
  const porFonte = new Map();

  for (const fato of considerados) {
    porFonte.set(fato.fonte, [...(porFonte.get(fato.fonte) ?? []), fato]);
  }

  const vistas = new Set();
  const divergencias = considerados
    .flatMap((fato) => divergenciasDoFato(fato, porFonte, pergunta))
    .filter((divergencia) => {
      const chave = [
        divergencia.tipo,
        divergencia.refs.superior,
        divergencia.refs.inferior,
        divergencia.valores.inferior,
      ].join('|');

      return vistas.has(chave) ? false : Boolean(vistas.add(chave));
    })
    .sort((a, b) => gravidade(b.acao) - gravidade(a.acao))
    .slice(0, L.DIVERGENCIAS);

  /** @type {Record<string, string>} */
  const vencedoras = {};

  for (const divergencia of divergencias) {
    if (divergencia.permitida && divergencia.vencedora && !vencedoras[divergencia.tipo]) {
      vencedoras[divergencia.tipo] = divergencia.vencedora;
    }
  }

  const acao = divergencias.reduce(
    (maisGrave, divergencia) =>
      !maisGrave || gravidade(divergencia.acao) > gravidade(maisGrave)
        ? divergencia.acao
        : maisGrave,
    /** @type {string | null} */ (null),
  );

  return { acao, divergencias, vencedoras };
}
