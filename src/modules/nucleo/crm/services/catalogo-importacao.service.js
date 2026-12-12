/**
 * @file Importação e exportação do catálogo estruturado (S2-AJ02), a parte pura: lê o CSV (`;`
 * ou `,`) ou a tabela colada (TAB), reconhece as colunas pelo cabeçalho, converte cada linha no
 * corpo do item (preço em centavos, composição, datas) e valida com o mesmo schema da tela,
 * linha a linha, com o erro na coluna certa. A exportação escreve as mesmas colunas: o arquivo
 * exportado reimporta sem perda.
 * @layer service
 */
import {
  INCLUSOES,
  LIMITES_CATALOGO_ESTRUTURADO as L,
  TIPOS_DE_ITEM,
  UNIDADES_DO_PRAZO,
} from '../constants.js';
import {
  chaveDoComponente,
  itemEstruturadoSchema,
} from '../schemas/catalogo-estruturado.schema.js';

const CENTAVOS_POR_REAL = 100;
const CASAS = 2;
const LINHA_DO_CABECALHO = 1;
const SEPARADOR_DA_LISTA = '|';
const BOM = '﻿';
const PRIMEIRO = 0;

/** Coluna canônica → apelidos aceitos no cabeçalho (comparados sem acento e sem espaço). */
export const COLUNAS_DA_IMPORTACAO = Object.freeze({
  nome: ['nome', 'produto', 'servico', 'item'],
  tipo: ['tipo'],
  codigo: ['codigo', 'sku', 'cod'],
  categoria: ['categoria'],
  descricao_curta: ['descricao_curta', 'descricaocurta', 'resumo'],
  descricao: ['descricao', 'descricao_longa'],
  preco: ['preco', 'valor', 'preco_r$'],
  a_partir_de: ['a_partir_de', 'apartirde'],
  unidade: ['unidade', 'unidade_de_venda'],
  preco_especial: ['preco_especial', 'promocao', 'preco_promocional'],
  especial_inicio: ['especial_inicio', 'especial_de', 'promocao_de'],
  especial_fim: ['especial_fim', 'especial_ate', 'promocao_ate'],
  inclusos: ['inclusos', 'incluso', 'inclui'],
  opcionais: ['opcionais', 'opcional'],
  nao_inclusos: ['nao_inclusos', 'nao_incluso', 'nao_inclui'],
  prazo: ['prazo', 'prazo_texto'],
  prazo_valor: ['prazo_valor'],
  prazo_unidade: ['prazo_unidade'],
  ativo: ['ativo'],
  ordem: ['ordem', 'posicao'],
});

/** Ordem das colunas da exportação (e do modelo). */
export const ORDEM_DAS_COLUNAS = Object.freeze(Object.keys(COLUNAS_DA_IMPORTACAO));

const SIM = new Set(['sim', 's', 'true', '1', 'ativo', 'x', 'yes']);
const NAO = new Set(['nao', 'n', 'false', '0', 'inativo', 'no']);
const DATA_ISO = /^(\d{4})-(\d{2})-(\d{2})$/u;
const DATA_BR = /^(\d{2})\/(\d{2})\/(\d{4})$/u;
const DATA_E_HORA_ISO =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/u;
const OPCIONAL = /^(.+?)\s*\(\s*\+?\s*(?:r\$)?\s*([\d.,]+)\s*\)$/iu;
const QUANTIDADE = /^(\d{1,4})\s*x\s+(.+)$/iu;
const MILHAR = /^\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?$/u;
const DECIMAL_COM_VIRGULA = /^\d+(?:,\d{1,2})?$/u;
const DECIMAL_COM_PONTO = /^\d+(?:\.\d{1,2})?$/u;

/** Sem acento, minúsculo, espaços viram `_`. @param {string} texto */
export function chaveDaColuna(texto) {
  return chaveDoComponente(texto).replaceAll(/[\s-]+/gu, '_');
}

/**
 * Reais escritos (`1.200,00`, `1200,00`, `1200.00`, `R$ 1200`) em centavos inteiros, sem ponto
 * flutuante. Texto que não é valor: `NaN`.
 *
 * @param {string} texto
 */
export function reaisEmCentavos(texto) {
  const limpo = texto.replaceAll(/r\$|\s/giu, '');
  let normalizado = null;

  if (MILHAR.test(limpo)) {
    normalizado = limpo.replaceAll('.', '').replace(',', '.');
  } else if (DECIMAL_COM_VIRGULA.test(limpo)) {
    normalizado = limpo.replace(',', '.');
  } else if (DECIMAL_COM_PONTO.test(limpo)) {
    normalizado = limpo;
  }

  if (normalizado === null) {
    return Number.NaN;
  }

  const [inteiro, fracao = ''] = normalizado.split('.');

  return Number(inteiro) * CENTAVOS_POR_REAL + Number(fracao.padEnd(CASAS, '0'));
}

/** Centavos em reais para o CSV (`1200,00`, sem milhar). @param {number} centavos */
export function centavosEmReais(centavos) {
  const inteiro = Math.trunc(centavos / CENTAVOS_POR_REAL);
  const fracao = String(centavos % CENTAVOS_POR_REAL).padStart(CASAS, '0');

  return `${inteiro},${fracao}`;
}

/** O separador da primeira linha: TAB (tabela colada), `;` ou `,`. @param {string} cabecalho */
function separadorDe(cabecalho) {
  const contagem = (caractere) => cabecalho.split(caractere).length;

  if (contagem('\t') > 1) {
    return '\t';
  }

  return contagem(';') >= contagem(',') ? ';' : ',';
}

/**
 * Divide o texto em linhas e campos, com aspas (`"a; b"` e `""` dentro das aspas).
 *
 * @param {string} texto
 * @param {string} separador
 * @returns {string[][]}
 */
function lerTabela(texto, separador) {
  /** @type {string[][]} */
  const linhas = [];
  let linha = [];
  let campo = '';
  let entreAspas = false;

  for (let i = 0; i < texto.length; i += 1) {
    const caractere = texto[i];

    if (entreAspas) {
      if (caractere === '"' && texto[i + 1] === '"') {
        campo += '"';
        i += 1;
      } else if (caractere === '"') {
        entreAspas = false;
      } else {
        campo += caractere;
      }

      continue;
    }

    if (caractere === '"' && campo === '') {
      entreAspas = true;
    } else if (caractere === separador) {
      linha.push(campo);
      campo = '';
    } else if (caractere === '\n') {
      linha.push(campo);
      linhas.push(linha);
      linha = [];
      campo = '';
    } else if (caractere !== '\r') {
      campo += caractere;
    }
  }

  linha.push(campo);
  linhas.push(linha);

  return linhas;
}

/** @param {string} valor */
const vazio = (valor) => valor.trim() === '';

/**
 * @param {string} valor
 * @returns {{ ok: true, valor: boolean } | { ok: false }}
 */
function simOuNao(valor) {
  const chave = chaveDoComponente(valor);

  if (SIM.has(chave)) {
    return { ok: true, valor: true };
  }

  if (NAO.has(chave)) {
    return { ok: true, valor: false };
  }

  return { ok: false };
}

/**
 * `AAAA-MM-DD` ou `DD/MM/AAAA` (início do dia em Brasília, UTC-3), ou a data e hora ISO completa
 * que a exportação escreve quando a vigência não começa à meia-noite.
 *
 * @param {string} valor
 */
function dataDaPlanilha(valor) {
  const limpo = valor.trim();

  if (DATA_E_HORA_ISO.test(limpo)) {
    return Number.isNaN(Date.parse(limpo)) ? null : new Date(limpo).toISOString();
  }

  const iso = DATA_ISO.exec(limpo);
  const br = DATA_BR.exec(limpo);
  const partes = iso ? [iso[1], iso[2], iso[3]] : br ? [br[3], br[2], br[1]] : null;

  if (!partes) {
    return null;
  }

  const texto = `${partes[0]}-${partes[1]}-${partes[2]}T00:00:00-03:00`;

  return Number.isNaN(Date.parse(texto)) ? null : texto;
}

/**
 * @typedef {{ coluna: string, mensagem: string }} ErroDaLinha
 */

/**
 * A lista `A | 2x B | C` em componentes de uma inclusão.
 *
 * @param {string} valor
 * @param {string} inclusao
 * @param {string} coluna
 * @param {ErroDaLinha[]} erros
 */
function componentesDaCelula(valor, inclusao, coluna, erros) {
  return valor
    .split(SEPARADOR_DA_LISTA)
    .map((parte) => parte.trim())
    .filter(Boolean)
    .map((parte) => {
      let texto = parte;
      let precoAdicionalCentavos = null;

      if (inclusao === INCLUSOES.OPCIONAL) {
        const opcional = OPCIONAL.exec(texto);

        if (opcional) {
          texto = opcional[1].trim();
          precoAdicionalCentavos = reaisEmCentavos(opcional[2]);
        }

        if (!opcional || Number.isNaN(precoAdicionalCentavos)) {
          erros.push({
            coluna,
            mensagem: `"${parte}": escreva o preço adicional entre parênteses, ex.: "Suporte (+50,00)"`,
          });
        }
      }

      const comQuantidade = QUANTIDADE.exec(texto);

      return {
        nome: comQuantidade ? comQuantidade[2].trim() : texto,
        inclusao,
        precoAdicionalCentavos: Number.isNaN(precoAdicionalCentavos)
          ? null
          : precoAdicionalCentavos,
        quantidade: comQuantidade ? Number(comQuantidade[1]) : null,
      };
    });
}

/**
 * Converte as células de uma linha no corpo do item; problemas de formato vão para `erros`.
 *
 * @param {Record<string, string>} celulas  coluna canônica → texto
 * @param {ErroDaLinha[]} erros
 */
function corpoDaLinha(celulas, erros) {
  const get = (coluna) => (celulas[coluna] ?? '').trim();
  /** @type {Record<string, any>} */
  const corpo = {
    nome: get('nome'),
    tipo:
      chaveDoComponente(get('tipo')) === 'servico' ? TIPOS_DE_ITEM.SERVICO : TIPOS_DE_ITEM.PRODUTO,
    codigo: get('codigo') || null,
    categoria: get('categoria') || null,
    descricaoCurta: get('descricao_curta') || null,
    descricao: get('descricao') || null,
    unidade: get('unidade') || null,
  };
  const tipo = chaveDoComponente(get('tipo'));

  if (tipo && tipo !== TIPOS_DE_ITEM.PRODUTO && tipo !== TIPOS_DE_ITEM.SERVICO) {
    erros.push({ coluna: 'tipo', mensagem: 'Use "produto" ou "serviço"' });
  }

  /** @param {string} coluna */
  const centavosDa = (coluna) => {
    const centavos = reaisEmCentavos(get(coluna));

    if (Number.isNaN(centavos)) {
      erros.push({ coluna, mensagem: `"${get(coluna)}" não é um valor: use 1.200,00 ou 1200,00` });
    }

    return centavos;
  };

  /** @param {string} coluna @param {boolean} padrao */
  const booleanoDa = (coluna, padrao) => {
    if (vazio(get(coluna))) {
      return padrao;
    }

    const lido = simOuNao(get(coluna));

    if (!lido.ok) {
      erros.push({ coluna, mensagem: 'Use sim ou não' });

      return padrao;
    }

    return lido.valor;
  };

  /** @param {string} coluna */
  const dataDa = (coluna) => {
    if (vazio(get(coluna))) {
      return null;
    }

    const data = dataDaPlanilha(get(coluna));

    if (!data) {
      erros.push({ coluna, mensagem: 'Data inválida: use AAAA-MM-DD ou DD/MM/AAAA' });
    }

    return data;
  };

  corpo.preco = vazio(get('preco'))
    ? null
    : { centavos: centavosDa('preco'), aPartirDe: booleanoDa('a_partir_de', false) };

  corpo.precoEspecial = vazio(get('preco_especial'))
    ? null
    : {
        centavos: centavosDa('preco_especial'),
        inicio: dataDa('especial_inicio'),
        fim: dataDa('especial_fim'),
      };

  corpo.composicao = [
    ...componentesDaCelula(get('inclusos'), INCLUSOES.INCLUSO, 'inclusos', erros),
    ...componentesDaCelula(get('opcionais'), INCLUSOES.OPCIONAL, 'opcionais', erros),
    ...componentesDaCelula(get('nao_inclusos'), INCLUSOES.NAO_INCLUSO, 'nao_inclusos', erros),
  ];

  const unidadeDoPrazo = chaveDoComponente(get('prazo_unidade'));

  corpo.prazo = vazio(get('prazo'))
    ? null
    : {
        texto: get('prazo'),
        valor: vazio(get('prazo_valor')) ? null : Number(get('prazo_valor')),
        unidade:
          unidadeDoPrazo === 'hora'
            ? UNIDADES_DO_PRAZO.HORAS
            : unidadeDoPrazo === 'dia'
              ? UNIDADES_DO_PRAZO.DIAS
              : unidadeDoPrazo || null,
      };

  corpo.ativo = booleanoDa('ativo', true);
  corpo.ordem = vazio(get('ordem')) ? 0 : Number(get('ordem'));

  return corpo;
}

/** O caminho do erro do schema na coluna do CSV. @param {(string | number)[]} caminho */
function colunaDoCaminho(caminho) {
  const [raiz, , campo] = caminho;
  const mapa = {
    descricaoCurta: 'descricao_curta',
    precoEspecial: caminho[1] === 'centavos' ? 'preco_especial' : `especial_${caminho[1]}`,
    prazo: caminho[1] === 'texto' ? 'prazo' : `prazo_${caminho[1]}`,
  };

  if (raiz === 'composicao') {
    return campo === 'precoAdicionalCentavos' ? 'opcionais' : 'composicao';
  }

  return mapa[/** @type {keyof typeof mapa} */ (raiz)] ?? String(raiz);
}

/**
 * @typedef {{ numero: number, acao: 'criar' | 'atualizar' | 'erro', nome: string | null,
 *   item: Record<string, any> | null, erros: ErroDaLinha[], alvoId: string | null }} LinhaDaPrevia
 */

/**
 * Lê o texto inteiro. Erro de estrutura (sem cabeçalho com `nome`, acima do limite de linhas)
 * vem em `erroGeral`; o resto vem por linha.
 *
 * @param {string} texto
 * @param {{ id: string, nome: string, codigo: string | null }[]} existentes
 * @returns {{ erroGeral: string | null, linhas: LinhaDaPrevia[], colunasReconhecidas: string[],
 *   colunasIgnoradas: string[] }}
 */
export function lerImportacao(texto, existentes) {
  const semBom = texto.startsWith(BOM) ? texto.slice(1) : texto;
  const primeiraLinha = semBom.split('\n', 1)[PRIMEIRO] ?? '';
  const tabela = lerTabela(semBom, separadorDe(primeiraLinha)).filter((linha) =>
    linha.some((celula) => celula.trim() !== ''),
  );
  const vaziaGeral = { linhas: [], colunasReconhecidas: [], colunasIgnoradas: [] };

  if (tabela.length === 0) {
    return { erroGeral: 'Cole a tabela com o cabeçalho na primeira linha.', ...vaziaGeral };
  }

  const [cabecalho, ...dados] = tabela;
  /** @type {(string | null)[]} */
  const colunas = cabecalho.map((titulo) => {
    const chave = chaveDaColuna(titulo);

    return (
      Object.entries(COLUNAS_DA_IMPORTACAO).find(([, apelidos]) => apelidos.includes(chave))?.[
        PRIMEIRO
      ] ?? null
    );
  });
  const colunasReconhecidas = [...new Set(colunas.filter(Boolean))];
  const colunasIgnoradas = cabecalho.filter((_, i) => !colunas[i]).map((t) => t.trim());

  if (!colunas.includes('nome')) {
    return {
      erroGeral:
        'A primeira linha precisa ser o cabeçalho, com ao menos a coluna "nome". Baixe o modelo para ver as colunas.',
      linhas: [],
      colunasReconhecidas,
      colunasIgnoradas,
    };
  }

  if (dados.length === 0) {
    return {
      erroGeral: 'Nenhuma linha de item depois do cabeçalho.',
      linhas: [],
      colunasReconhecidas,
      colunasIgnoradas,
    };
  }

  if (dados.length > L.LINHAS_DA_IMPORTACAO) {
    return {
      erroGeral: `São ${dados.length} linhas; importe até ${L.LINHAS_DA_IMPORTACAO} por vez.`,
      linhas: [],
      colunasReconhecidas,
      colunasIgnoradas,
    };
  }

  const porCodigo = new Map(
    existentes
      .filter((e) => e.codigo)
      .map((e) => [chaveDoComponente(/** @type {string} */ (e.codigo)), e]),
  );
  const porNome = new Map(existentes.map((e) => [chaveDoComponente(e.nome), e]));
  const vistosNoArquivo = new Map();

  const linhas = dados.map((celulasDaLinha, indice) => {
    const numero = indice + LINHA_DO_CABECALHO + 1;
    /** @type {Record<string, string>} */
    const celulas = {};

    colunas.forEach((coluna, i) => {
      if (coluna && celulas[coluna] === undefined) {
        celulas[coluna] = celulasDaLinha[i] ?? '';
      }
    });

    /** @type {ErroDaLinha[]} */
    const erros = [];
    const corpo = corpoDaLinha(celulas, erros);
    const validado = itemEstruturadoSchema.safeParse(corpo);

    if (!validado.success) {
      // A coluna que já teve erro de formato não repete o erro do schema (mesma causa).
      const comFormatoErrado = new Set(erros.map((erro) => erro.coluna));

      for (const problema of validado.error.issues) {
        const coluna = colunaDoCaminho(problema.path);

        if (!comFormatoErrado.has(coluna)) {
          erros.push({ coluna, mensagem: problema.message });
        }
      }
    }

    const chaveNoArquivo = corpo.codigo
      ? `codigo:${chaveDoComponente(corpo.codigo)}`
      : `nome:${chaveDoComponente(corpo.nome || '')}`;

    if (corpo.nome && vistosNoArquivo.has(chaveNoArquivo)) {
      erros.push({
        coluna: corpo.codigo ? 'codigo' : 'nome',
        mensagem: `Repetido na linha ${vistosNoArquivo.get(chaveNoArquivo)}: deixe uma linha por item`,
      });
    }

    vistosNoArquivo.set(chaveNoArquivo, numero);

    const alvo =
      (corpo.codigo && porCodigo.get(chaveDoComponente(corpo.codigo))) ||
      porNome.get(chaveDoComponente(corpo.nome || '')) ||
      null;
    const xara = porNome.get(chaveDoComponente(corpo.nome || ''));

    if (alvo && xara && xara.id !== alvo.id) {
      erros.push({
        coluna: 'nome',
        mensagem: `Já existe outro item chamado "${xara.nome}": mude o nome ou o código`,
      });
    }

    return {
      numero,
      acao: erros.length > 0 ? 'erro' : alvo ? 'atualizar' : 'criar',
      nome: corpo.nome || null,
      item: validado.success && erros.length === 0 ? validado.data : null,
      erros,
      alvoId: alvo ? alvo.id : null,
    };
  });

  return { erroGeral: null, linhas, colunasReconhecidas, colunasIgnoradas };
}

/** Célula com aspas quando precisa (`;`, aspas ou quebra de linha). @param {unknown} valor */
function celula(valor) {
  const texto = valor === null || valor === undefined ? '' : String(valor);

  return /[;"\n\r]/u.test(texto) ? `"${texto.replaceAll('"', '""')}"` : texto;
}

/**
 * ISO → `AAAA-MM-DD` (fuso de Brasília) quando é meia-noite lá; senão a data e hora ISO, para a
 * ida e volta não perder a hora da vigência.
 *
 * @param {string | null} iso
 */
function dataParaPlanilha(iso) {
  if (!iso) {
    return '';
  }

  const dia = new Date(iso).toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });

  return dataDaPlanilha(dia) &&
    Date.parse(/** @type {string} */ (dataDaPlanilha(dia))) === Date.parse(iso)
    ? dia
    : new Date(iso).toISOString();
}

/**
 * O catálogo em CSV (`;`, com BOM para o Excel abrir em UTF-8), nas colunas da importação.
 *
 * @param {import('./catalogo-estruturado-formato.service.js').ItemEstruturado[]} itens
 */
export function catalogoEmCsv(itens) {
  const lista = (inclusao) => (item) =>
    item.composicao
      .filter((c) => c.inclusao === inclusao)
      .map((c) => {
        const nome = c.quantidade ? `${c.quantidade}x ${c.nome}` : c.nome;

        return inclusao === INCLUSOES.OPCIONAL
          ? `${nome} (+${centavosEmReais(c.precoAdicionalCentavos ?? 0)})`
          : nome;
      })
      .join(` ${SEPARADOR_DA_LISTA} `);
  const valores = {
    nome: (i) => i.nome,
    tipo: (i) => i.tipo,
    codigo: (i) => i.codigo,
    categoria: (i) => i.categoria,
    descricao_curta: (i) => i.descricaoCurta,
    descricao: (i) => i.descricao,
    preco: (i) => (i.preco ? centavosEmReais(i.preco.centavos) : ''),
    a_partir_de: (i) => (i.preco?.aPartirDe ? 'sim' : 'não'),
    unidade: (i) => i.unidade,
    preco_especial: (i) => (i.precoEspecial ? centavosEmReais(i.precoEspecial.centavos) : ''),
    especial_inicio: (i) => dataParaPlanilha(i.precoEspecial?.inicio ?? null),
    especial_fim: (i) => dataParaPlanilha(i.precoEspecial?.fim ?? null),
    inclusos: lista(INCLUSOES.INCLUSO),
    opcionais: lista(INCLUSOES.OPCIONAL),
    nao_inclusos: lista(INCLUSOES.NAO_INCLUSO),
    prazo: (i) => i.prazo?.texto,
    prazo_valor: (i) => i.prazo?.valor,
    prazo_unidade: (i) => i.prazo?.unidade,
    ativo: (i) => (i.ativo ? 'sim' : 'não'),
    ordem: (i) => i.ordem,
  };
  const linhas = [
    ORDEM_DAS_COLUNAS.join(';'),
    ...itens.map((item) => ORDEM_DAS_COLUNAS.map((c) => celula(valores[c](item))).join(';')),
  ];

  return `${BOM}${linhas.join('\n')}\n`;
}
