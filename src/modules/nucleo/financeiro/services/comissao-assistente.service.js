/**
 * @file A comissão vista pelo assistente de configuração (M7.4 sobre o M8.2): o que ele sabe da
 * empresa, o que o cliente tem de ter dito e a prévia. Nada aqui grava: a tela manda o corpo para
 * `/regras`, e o DONO ainda confirma a prévia para ativar.
 */
import { isDeepStrictEqual } from 'node:util';

import { nomeInteiroDito, numeroDaOpcao, opcoesDitas, pessoasDitas } from '#core/assistente/citacao.js';
import { ACAO } from '#core/assistente/constants.js';
import { normalizar } from '#core/assistente/conversa.js';
import { erroDeConflito, erroDeValidacao, erroNaoEncontrado } from '#core/errors/app-error.js';
import { LIMITES_DE_REGRAS } from '#core/regras/constants.js';
import { listarRegras, regrasAtivasDoTipo } from '#core/regras/regras.service.js';

import { listarCategorias } from '../adapters/cadastros.repository.js';
import { listarClassificacoes, listarProfissionais } from '../adapters/comissao.repository.js';
import {
  COMISSAO,
  TIPOS_DE_CALCULO,
  TIPOS_DE_CATEGORIA,
  TIPOS_DE_CLASSIFICACAO,
} from '../constants.js';
import { regraDeComissaoSchema } from '../schemas/comissao.schema.js';
import { mesmosLimites, previaDaComissao, reais } from './comissao.calculo.js';
import { conferirLimites } from './comissao.regra.js';
import {
  centavosDitos,
  custoDito,
  paraTodosDito,
  percentuaisDitos,
  taxaDita,
  vencimentosDitos,
} from './comissao-citacao.service.js';

const CAMINHO = '/regras';
/** Dito assim, sem completar ("vale para todos os convênios"), solta todos os limites. */
const VALE_PARA_TODOS =
  /\bpara (?:tod[oa]s(?=$|[.,;!])|tod[oa]s (?:os|as) (?:pessoas|profissionais|vendedor[ea]s)|todo mundo|qualquer (?:um|pessoa))/u;
const PERGUNTA_DO_CUSTO =
  'O custo informado na conta é descontado antes do percentual? Escreva "descontar o custo" ou "sem descontar o custo".';

/** Cada limite da regra: a lista do contexto e como perguntar por ele. */
const LIMITES_DA_REGRA = Object.freeze([
  {
    campo: 'profissionalId',
    lista: 'profissionais',
    nome: 'profissional',
    todos: 'vale para todas as pessoas',
  },
  { campo: 'especialidadeId', lista: 'especialidades', nome: 'especialidade', todos: 'vale para todas as especialidades' },
  { campo: 'convenioId', lista: 'convenios', nome: 'convênio', todos: 'vale para todos os convênios' },
  { campo: 'categoriaId', lista: 'categorias', nome: 'categoria', todos: 'vale para todas as categorias' },
]);

/**
 * @typedef {{ id: string, nome: string }} Opcao
 * @typedef {{ profissionais: Opcao[], especialidades: Opcao[], convenios: Opcao[],
 *   categorias: Opcao[], regras: { id: string, nome: string, dados: any }[] }} Contexto
 * @typedef {import('#core/types/module.js').PropostaDoAssistente} Proposta
 */

/** @param {string} tenantId @returns {Promise<Contexto>} */
async function lerContexto(tenantId) {
  const [profissionais, classificacoes, categorias, regras, ativas] = await Promise.all([
    listarProfissionais(tenantId, {}),
    listarClassificacoes(tenantId, {}),
    listarCategorias(tenantId),
    listarRegras(tenantId, COMISSAO.TIPO_DE_REGRA),
    regrasAtivasDoTipo(tenantId, COMISSAO.TIPO_DE_REGRA),
  ]);
  const opcoes = (/** @type {Opcao[]} */ itens) => itens.map(({ id, nome }) => ({ id, nome }));
  const doTipo = (/** @type {string} */ tipo) =>
    opcoes(classificacoes.filter((item) => item.tipo === tipo));

  return {
    profissionais: opcoes(profissionais),
    especialidades: doTipo(TIPOS_DE_CLASSIFICACAO.ESPECIALIDADE),
    convenios: doTipo(TIPOS_DE_CLASSIFICACAO.CONVENIO),
    categorias: opcoes(categorias.filter(({ tipo }) => tipo === TIPOS_DE_CATEGORIA.RECEITA)),
    // A alteração parte do que está em edição, se houver, e não o descarta.
    regras: regras.map(({ id, nome, rascunho }) => ({
      id,
      nome,
      dados: rascunho ?? ativas.find((ativa) => ativa.id === id)?.dados,
    })),
  };
}

/** @param {Contexto} contexto */
const nomesDe = (contexto) =>
  new Map(LIMITES_DA_REGRA.flatMap(({ lista }) => contexto[lista].map(({ id, nome }) => [id, nome])));

/** @param {any} dados @param {Contexto} contexto */
const previa = (dados, contexto) =>
  previaDaComissao(dados, { nomes: Object.fromEntries(nomesDe(contexto)) });

/** @param {Contexto} contexto */
function instrucoes(contexto) {
  const cadastros = LIMITES_DA_REGRA.map(
    ({ campo, lista }) => `- ${campo}: o id de um destes (${lista}): ${JSON.stringify(contexto[lista])}`,
  ).join('\n');

  return `Aqui você configura REGRAS DE COMISSÃO: quanto uma pessoa recebe quando o cliente da empresa paga uma conta a receber.
Você cria regras e altera as que existem. Apagar uma regra, ou tirar dela uma pessoa ou outro limite, é feito pela tela: responda "nao_suportada" explicando isso. Uma regra por vez: se o cliente pedir várias, faça a primeira e diga que faz as outras em seguida.
A comissão é sempre gerada no pagamento do cliente. Comissão gerada em outro momento (ex.: na venda, por meta, por faixa) é "nao_suportada".

Campos de "dados" (ao alterar, só os que mudam):
Para quem ou para quais contas vale (nenhum = vale para todos; só se o cliente disser isso):
${cadastros}
Se o cliente citar um nome que não está nessas listas, pergunte e diga que ele precisa ser cadastrado antes.
Quanto (um dos dois):
- percentual: número de 0 a 100, com até 2 casas
- valorFixoCentavos: valor por venda em centavos inteiros (R$ 50 = 5000)
Só com percentual, e só se o cliente disser:
- abaterCusto: true para descontar o custo informado na conta (laboratório, material) antes do percentual
- taxaCredito e taxaDebito: percentual da taxa do cartão a descontar, sempre os dois (0 se um deles não desconta)
Quando a comissão vence:
- vencimento: {"tipo":"mesmo_dia"}, {"tipo":"dias_depois","dias":N} ou {"tipo":"dia_do_mes_seguinte","dia":N}

Em "citacoes", cite todos os campos que estiverem em "dados", cada um pelo seu nome. Se a regra vale para todos, cite em "limites" o trecho que diz isso. Ao alterar, cite sempre "id" (o trecho que diz qual regra é).

Regras que a empresa já tem: ${JSON.stringify(contexto.regras)}`;
}

/** @param {Contexto['regras'][number]} regra @param {Contexto} contexto */
const rotuloDaRegra = ({ nome, dados }, contexto) => {
  const nomes = nomesDe(contexto);

  return [nome, ...Object.values(dados?.limites ?? {}).map((id) => nomes.get(id) ?? '')]
    .join(' ')
    .replace(/\b(?:comiss(?:ão|ao|ões|oes)|regra)\b/giu, ' ');
};

/** Campo ausente é igual a `undefined`, e a ordem das chaves (o JSONB muda) não importa. */
const igual = (/** @type {unknown} */ a, /** @type {unknown} */ b) => {
  const limpo = (/** @type {unknown} */ item) => JSON.parse(JSON.stringify(item ?? null));

  return isDeepStrictEqual(limpo(a), limpo(b));
};

/** @template T @param {T[]} ditos @param {T} valor @param {T} [atual] o valor que a regra já tem */
function soEste(ditos, valor, atual) {
  // "de 40% para 50%": o valor de agora não conta como pedido.
  const novos = ditos.filter((dito) => !igual(dito, atual));

  return novos.length > 0 && novos.every((dito) => igual(dito, valor));
}

/** As opções do limite citadas no texto. @param {string} campo @param {string} texto @param {Opcao[]} opcoes */
const citadas = (campo, texto, opcoes) =>
  campo === 'profissionalId'
    ? pessoasDitas(texto, opcoes)
    : opcoesDitas(texto, opcoes, ({ nome }) => nome);

/** "15 dias" não escolhe a regra da Carla Dias. @param {string} texto */
const semDatas = (texto) => texto.replace(/\b\d+ dias?\b|\bdia \d+\b/gu, ' ');

/**
 * Em dinheiro, todo campo preenchido tem de ter sido dito, no trecho e no contexto da mensagem.
 *
 * @param {Proposta} proposta
 * @param {Contexto} contexto
 */
function decisivos({ acao, id, dados }, contexto) {
  const criando = acao === ACAO.CRIAR;
  const { regras } = contexto;
  const atual = regras.find((regra) => regra.id === id)?.dados;
  const veio = (/** @type {string} */ campo) => dados[campo] !== undefined && dados[campo] !== null;
  /** O que o modelo repete sem mudar não precisa ter sido dito (`exigirNumerosDitos` confere). */
  const mudou = (/** @type {string} */ campo, /** @type {unknown} */ valorAtual) =>
    veio(campo) && (criando || !igual(dados[campo], valorAtual));
  /** Confirma pelo que `ler` acha no trecho e na mensagem inteira. */
  const lido =
    (/** @type {(texto: string) => unknown[]} */ ler, /** @type {unknown} */ valor, atualDoCampo) =>
    ({ trecho, fala }) =>
      ler(trecho).length > 0 && soEste(ler(fala), valor, atualDoCampo);
  const temTaxa = veio('taxaCredito') || veio('taxaDebito');
  const taxaAtual = atual?.calculo.taxaCartao;

  return [
    {
      campo: 'id',
      vale: !criando,
      pergunta:
        regras.length === 0
          ? 'Você ainda não tem regras de comissão para alterar. Quer criar uma? Diga quem recebe, quanto e quando vence.'
          : `Qual destas regras você quer alterar? ${regras.map(({ nome }, i) => `${i + 1}) ${nome}`).join('; ')}.`,
      confirma: ({ fala }) => {
        const numero = numeroDaOpcao(fala);
        const ditas =
          numero === null
            ? opcoesDitas(semDatas(fala), regras, (regra) => rotuloDaRegra(regra, contexto), {
                mesma: nomeInteiroDito,
              })
            : [regras[numero - 1]];

        return ditas.length === 1 && ditas[0]?.id === id;
      },
    },
    ...LIMITES_DA_REGRA.map(({ campo, lista, nome }) => ({
      campo,
      vale: mudou(campo, atual?.limites?.[campo]),
      pergunta:
        contexto[lista].length === 0
          ? `Você ainda não tem ${nome} no cadastro. Cadastre primeiro e volte aqui.`
          : `Qual ${nome}? Uma por regra. Opções: ${contexto[lista].map((opcao) => opcao.nome).join(', ')}.`,
      confirma: ({ trecho, fala }) =>
        [trecho, fala].every((texto) => {
          const ditas = citadas(campo, texto, contexto[lista]);

          return ditas.length === 1 && ditas[0].id === dados[campo];
        }),
    })),
    {
      campo: 'limites',
      vale: criando && !LIMITES_DA_REGRA.some(({ campo }) => veio(campo)),
      pergunta:
        'Quem recebe esta comissão? Diga o nome da pessoa, a especialidade, o convênio ou a categoria, ou diga que vale para todos.',
      confirma: ({ trecho }) => paraTodosDito(trecho),
    },
    {
      campo: 'percentual',
      vale: mudou('percentual', atual?.calculo.percentual) || (criando && !veio('valorFixoCentavos')),
      pergunta: 'Quanto é a comissão? Diga o percentual (ex.: 40%) ou o valor fixo (ex.: R$ 50).',
      confirma: lido(
        (texto) => percentuaisDitos(texto).comissao,
        dados.percentual,
        atual?.calculo.percentual,
      ),
    },
    {
      campo: 'valorFixoCentavos',
      vale: mudou('valorFixoCentavos', atual?.calculo.valorCentavos),
      pergunta: 'Qual é o valor fixo da comissão por venda, em reais?',
      confirma: lido(centavosDitos, dados.valorFixoCentavos, atual?.calculo.valorCentavos),
    },
    {
      campo: 'abaterCusto',
      vale: mudou('abaterCusto', atual?.calculo.abaterCusto),
      pergunta: PERGUNTA_DO_CUSTO,
      confirma: ({ trecho, fala }) =>
        custoDito(trecho) !== null && custoDito(fala) === dados.abaterCusto,
    },
    ...[
      ['taxaCredito', 'credito', 'crédito'],
      ['taxaDebito', 'debito', 'débito'],
    ].map(([campo, tipo, nome]) => ({
      campo,
      vale: temTaxa && (criando || !taxaAtual || mudou(campo, taxaAtual[tipo])),
      pergunta: `Qual a taxa do cartão no ${nome}? Escreva, por exemplo, "2% no ${tipo === 'credito' ? 'crédito' : 'débito'}" (0% se não desconta).`,
      confirma: ({ fala }) =>
        soEste(percentuaisDitos(fala)[tipo], dados[campo], taxaAtual?.[tipo]),
    })),
    {
      campo: 'vencimento',
      vale: criando || mudou('vencimento', atual?.vencimento),
      pergunta:
        'Quando a comissão vence: no mesmo dia do pagamento do cliente, alguns dias corridos depois (quantos?) ou num dia fixo do mês seguinte (qual?)?',
      confirma: ({ trecho, fala }) => {
        const { tipo, dias, dia } = /** @type {any} */ (dados.vencimento) ?? {};

        return lido(vencimentosDitos, { tipo, dias, dia }, atual?.vencimento)({ trecho, fala });
      },
    },
  ].filter(({ vale }) => vale);
}

/**
 * Os dados da regra a partir dos campos soltos do modelo, sobre a regra atual ao alterar.
 *
 * @param {Record<string, any>} campos
 * @param {any} [atual]
 */
function montarRegra(campos, atual) {
  const limites = { ...atual?.limites };

  for (const { campo } of LIMITES_DA_REGRA) {
    if (campos[campo]) {
      limites[campo] = campos[campo];
    }
  }

  const { percentual, valorFixoCentavos, abaterCusto, taxaCredito, taxaDebito } = campos;
  const mudaCalculo = [percentual, abaterCusto, taxaCredito, taxaDebito].some(
    (valor) => valor !== undefined && valor !== null,
  );
  const anterior = atual?.calculo;

  if (valorFixoCentavos && mudaCalculo) {
    throw erroDeValidacao(
      'calculo',
      'A comissão é um percentual ou um valor fixo, não os dois. Qual dos dois?',
    );
  }

  let calculo = anterior;

  if (valorFixoCentavos) {
    calculo = { tipo: TIPOS_DE_CALCULO.FIXO, valorCentavos: valorFixoCentavos };
  } else if (mudaCalculo) {
    const base = anterior?.tipo === TIPOS_DE_CALCULO.PERCENTUAL ? anterior : {};
    const taxas = {
      credito: taxaCredito ?? base.taxaCartao?.credito,
      debito: taxaDebito ?? base.taxaCartao?.debito,
    };

    calculo = {
      ...base,
      tipo: TIPOS_DE_CALCULO.PERCENTUAL,
      percentual: percentual ?? base.percentual,
      ...(typeof abaterCusto === 'boolean' && { abaterCusto }),
      ...(taxas.credito !== undefined && { taxaCartao: taxas }),
    };
  }

  return regraDeComissaoSchema.parse({
    limites,
    calculo,
    vencimento: campos.vencimento ?? atual?.vencimento,
  });
}

/**
 * Na última mensagem que fala de um número (quanto, taxa, vencimento), tudo o que foi dito tem de
 * estar na regra, ou ser o valor de antes ("de 40% para 50%").
 *
 * @param {any} regra
 * @param {any} atual
 * @param {string[]} falas
 */
function exigirNumerosDitos(regra, atual, falas) {
  const doCalculo = (/** @type {any} */ { calculo } = {}) => [
    calculo?.percentual !== undefined && `${calculo.percentual}%`,
    calculo?.valorCentavos !== undefined && reais(calculo.valorCentavos),
  ];
  const taxas = (/** @type {any} */ { calculo } = {}) =>
    Object.entries(calculo?.taxaCartao ?? {}).map(([tipo, valor]) => `${valor}% (${tipo})`);
  const leituras = [
    {
      ler: (texto) => {
        const { comissao, relativo } = percentuaisDitos(texto);

        return [
          ...comissao.map((valor) => `${valor}%`),
          ...relativo.map((valor) => `${valor}% a mais ou a menos`),
          ...centavosDitos(texto).map(reais),
        ];
      },
      valores: doCalculo,
      ajuda: 'Quanto fica a comissão? Escreva só o percentual ou só o valor fixo.',
    },
    {
      ler: (texto) => {
        const { credito, debito } = percentuaisDitos(texto);

        return [
          ...credito.map((valor) => `${valor}% (credito)`),
          ...debito.map((valor) => `${valor}% (debito)`),
        ];
      },
      // A taxa que falta inteira tem o próprio aviso.
      valores: (dados) => (regra.calculo.taxaCartao ? taxas(dados) : null),
      ajuda: 'Escreva as taxas de novo, por exemplo "3% no crédito e 1% no débito".',
    },
    {
      ler: vencimentosDitos,
      valores: (dados) => [dados?.vencimento],
      ajuda:
        'Quando ela vence: no mesmo dia do pagamento do cliente, tantos dias corridos depois ou num dia fixo do mês seguinte?',
    },
  ];

  for (const { ler, valores, ajuda } of leituras) {
    const ditos = falas.map(ler).findLast((lidos) => lidos.length > 0) ?? [];
    const aceitos = valores(regra) && [...valores(regra), ...(valores(atual) ?? [])];

    if (aceitos && ditos.some((dito) => !aceitos.some((aceito) => igual(dito, aceito)))) {
      const sobrou = ditos.filter((dito) => typeof dito === 'string').join(' e ');

      throw erroDeValidacao(
        'dados',
        `${sobrou ? `Você falou em ${sobrou}, e isso` : 'O vencimento que você disse'} não cabe inteiro nesta regra. ${ajuda}`,
      );
    }
  }
}

/** A última mensagem que diz que a regra não se limita por este campo. @param {string[]} falas @param {string} todos */
const desfeitoEm = (falas, todos) =>
  falas.findLastIndex(
    (fala) => fala.includes(normalizar(todos)) || (VALE_PARA_TODOS.test(fala) && paraTodosDito(fala)),
  );

/**
 * O que o cliente citou não pode sumir da regra em silêncio: um nome, o custo ou a taxa fora dela
 * mudaria quem recebe ou quanto.
 *
 * @param {any} regra
 * @param {any} atual
 * @param {string} textoDoCliente
 * @param {Contexto} contexto
 */
function exigirTudoOQueFoiDito(regra, atual, textoDoCliente, contexto) {
  const { limites, calculo } = regra;
  const falas = textoDoCliente.split('\n').map(normalizar);
  const dito = falas.join(' ');

  for (const { campo, lista, nome, todos } of LIMITES_DA_REGRA) {
    // "Na verdade, vale para todos" desfaz os nomes ditos antes.
    const nomesDitos = falas.slice(Math.max(desfeitoEm(falas, todos), 0)).join(' ');
    const ditas =
      campo === 'profissionalId'
        ? pessoasDitas(nomesDitos, contexto[lista])
        : contexto[lista].filter((opcao) => nomeInteiroDito(nomesDitos, opcao.nome));
    // Ao alterar, o nome de agora pode ter sido dito só para apontar a regra.
    const novas = ditas.filter(({ id }) => id !== atual?.limites?.[campo]);

    if (novas.length > 0 && !novas.some(({ id }) => id === limites[campo])) {
      throw erroDeValidacao(
        campo,
        `Você citou "${novas[0].nome}" (${nome}), mas a regra ficou sem esse limite. Ela vale só para "${novas[0].nome}"? Se sim, escreva o pedido de novo, em uma frase, com tudo o que limita a regra. Se não, escreva "${todos}".`,
      );
    }
  }

  exigirNumerosDitos(regra, atual, falas);

  const comPercentual = calculo.tipo === TIPOS_DE_CALCULO.PERCENTUAL;

  if (custoDito(dito) && !calculo.abaterCusto) {
    throw erroDeValidacao(
      'abaterCusto',
      comPercentual
        ? `Você falou em custo, mas a regra ficou sem descontá-lo. ${PERGUNTA_DO_CUSTO}`
        : 'Comissão de valor fixo não desconta custo. Escreva "sem descontar o custo", ou diga um percentual no lugar do valor fixo.',
    );
  }

  if (taxaDita(dito) && !calculo.taxaCartao) {
    throw erroDeValidacao(
      'taxaCartao',
      comPercentual
        ? 'Você falou em taxa, mas a regra ficou sem ela. Qual é a taxa do cartão no crédito e no débito? Se não desconta, escreva "sem descontar a taxa".'
        : 'Comissão de valor fixo não desconta taxa. Escreva "sem descontar a taxa", ou diga um percentual no lugar do valor fixo.',
    );
  }
}

/** Um nome livre para a regra, pelo que ela limita. @param {any} regra @param {Contexto} contexto */
function sugerirNome({ limites, calculo }, contexto) {
  const nomes = nomesDe(contexto);
  const partes = LIMITES_DA_REGRA.map(({ campo }) => nomes.get(limites[campo])).filter(Boolean);
  const quanto =
    calculo.tipo === TIPOS_DE_CALCULO.FIXO ? reais(calculo.valorCentavos) : `${calculo.percentual}%`;
  const base = ['Comissão', ...(partes.length > 0 ? partes : [`geral de ${quanto}`])].join(' — ');
  const usados = new Set(contexto.regras.map(({ nome }) => nome.toLowerCase()));

  for (let numero = 1; ; numero += 1) {
    const sufixo = numero === 1 ? '' : ` (${numero})`;
    const nome = `${base.slice(0, LIMITES_DE_REGRAS.NOME - sufixo.length).trim()}${sufixo}`;

    if (!usados.has(nome.toLowerCase())) {
      return nome;
    }
  }
}

/** @type {import('#core/types/module.js').AlvoDoAssistente} */
export const alvoDaComissao = Object.freeze({
  alvo: COMISSAO.TIPO_DE_REGRA,
  titulo: 'Comissão e repasse',
  contexto: lerContexto,
  instrucoes,
  decisivos,
  async conferir(_tenantId, { acao, id, dados: campos }, contexto, textoDoCliente) {
    const atual = contexto.regras.find((regra) => regra.id === id);

    if (acao === ACAO.ALTERAR && !atual) {
      throw erroNaoEncontrado('Regra de comissão não encontrada');
    }

    const regra = montarRegra(campos, atual?.dados);

    exigirTudoOQueFoiDito(regra, atual?.dados, textoDoCliente, contexto);
    conferirLimites(regra.limites, nomesDe(contexto));

    if (atual?.dados && isDeepStrictEqual(regra, atual.dados)) {
      throw erroDeValidacao(
        'dados',
        'Com esse pedido a regra fica como está. Diga o que muda nela. Para tirar uma pessoa ou outro limite, edite a regra pela tela.',
      );
    }

    const igual = contexto.regras.find(
      (outra) => outra.id !== id && outra.dados && mesmosLimites(outra.dados, regra),
    );

    if (igual) {
      throw erroDeConflito(
        'limites',
        `A regra "${igual.nome}" já vale para os mesmos casos. Peça para alterar essa regra, ou diga o que limita a nova.`,
      );
    }

    if (atual) {
      return {
        dados: { dados: regra },
        sugeridos: [],
        previa: { ...previa(regra, contexto), antes: atual.dados ? previa(atual.dados, contexto) : null },
        salvar: { metodo: 'PUT', caminho: `${CAMINHO}/${id}/rascunho` },
      };
    }

    return {
      dados: { tipo: COMISSAO.TIPO_DE_REGRA, nome: sugerirNome(regra, contexto), dados: regra },
      sugeridos: ['nome'],
      previa: { ...previa(regra, contexto), antes: null },
      salvar: { metodo: 'POST', caminho: CAMINHO },
    };
  },
});
