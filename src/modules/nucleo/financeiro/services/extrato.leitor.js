/**
 * @file Leitor de extrato bancário (M7.2): OFX (SGML ou XML) e CSV. Função pura, sem banco:
 * devolve movimentos com data civil, valor em centavos inteiros e com sinal (positivo = entrada,
 * negativo = saída) e uma chave estável (`idExterno`), para que o mesmo extrato lido outra vez, ou
 * um que se sobreponha, não duplique linhas.
 */
import { Buffer, isUtf8 } from 'node:buffer';
import { createHash } from 'node:crypto';

import { erroDeValidacao } from '#core/errors/app-error.js';

import { LIMITES, MENSAGENS_DO_EXTRATO } from '../constants.js';

const CAMPO = 'arquivo';
const CENTAVOS_POR_REAL = 100;
const ULTIMO_DIA_DO_MES = 31;
const DIGITOS_DO_GRUPO = 3;
const MAX_DIGITOS = 12;
const TAMANHO_DA_CHAVE = 16;
const INTERVALO_DO_MES = 2;
const MAX_FITID = 100;
const MAX_TEXTO_DO_VALOR = 40;
const PRIMEIRO_CARACTERE_VISIVEL = 32;
/** A linha 1 é o cabeçalho; o índice 0 dos registros é a linha 2. */
const PRIMEIRA_LINHA_DE_DADOS = 2;

const SEPARADORES_DO_CSV = [';', ',', '\t'];
const CABECALHOS = Object.freeze({
  data: ['data', 'date', 'dt', 'data lancamento', 'data movimento', 'data da transacao'],
  descricao: ['descricao', 'historico', 'memo', 'description', 'lancamento', 'detalhe', 'nome'],
  valor: ['valor', 'amount', 'value', 'montante', 'valor r'],
});

/** Sem caracteres de controle (o byte NUL derruba o INSERT), e com no máximo `limite`. */
const limpo = (texto, limite) =>
  Array.from(texto, (letra) => (letra.charCodeAt(0) < PRIMEIRO_CARACTERE_VISIVEL ? ' ' : letra))
    .join('')
    .trim()
    .slice(0, limite);

/** @param {string} texto */
const semAcento = (texto) =>
  texto
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/**
 * Valor monetário de extrato em centavos, ou `null` se não for um valor. Aceita `1500.50`,
 * `1.234,56`, `R$ 12,5`, `(12,50)` (negativo) e `+7`. Com 3 dígitos depois do ponto é milhar
 * (`1.234` = R$ 1.234); depois da vírgula é ambíguo, então não vale.
 *
 * @param {string} texto
 * @returns {number | null}
 */
export function valorEmCentavos(texto, { pontoDecimal = false } = {}) {
  if (String(texto).length > MAX_TEXTO_DO_VALOR) {
    return null;
  }

  let bruto = String(texto).replace(/R\$|\s/gi, '');
  let negativo = false;

  if (/^\(.*\)$/.test(bruto)) {
    negativo = true;
    bruto = bruto.slice(1, -1);
  }

  const sinal = /^[+-]/.exec(bruto)?.[0];

  if (sinal) {
    negativo = negativo || sinal === '-';
    bruto = bruto.slice(1);
  }

  if (!/^[\d.,]+$/.test(bruto) || !/\d/.test(bruto)) {
    return null;
  }

  const ultimo = Math.max(bruto.lastIndexOf('.'), bruto.lastIndexOf(','));
  let reais = bruto;
  let centavos = '00';

  if (ultimo >= 0) {
    const decimais = bruto.slice(ultimo + 1);
    const separador = bruto[ultimo];
    const outro = separador === '.' ? ',' : '.';
    const inteiro = bruto.slice(0, ultimo);
    const milhar = new RegExp(`^\\d{1,3}(\\${outro}\\d{3})*$`);

    if (decimais.length === 1 || decimais.length === INTERVALO_DO_MES) {
      const limpo = inteiro.replaceAll(outro, '');

      if (!/^\d*$/.test(limpo) || (inteiro.includes(outro) && !milhar.test(inteiro))) {
        return null;
      }

      reais = limpo || '0';
      centavos = decimais.padEnd(INTERVALO_DO_MES, '0');
    } else if (
      !pontoDecimal &&
      decimais.length === DIGITOS_DO_GRUPO &&
      separador === '.' &&
      /^\d{1,3}(\.\d{3})+$/.test(bruto)
    ) {
      reais = bruto.replaceAll('.', '');
    } else {
      return null;
    }
  }

  if (reais.length > MAX_DIGITOS) {
    return null;
  }

  const total = Number(reais) * CENTAVOS_POR_REAL + Number(centavos);

  if (total > LIMITES.MAX_CENTAVOS) {
    return null;
  }

  return negativo ? -total : total;
}

/**
 * @param {string} ano @param {string} mes @param {string} dia
 * @returns {string | null} `AAAA-MM-DD` de uma data que existe, entre 2000 e 2100
 */
function diaValido(ano, mes, dia) {
  const data = new Date(Date.UTC(Number(ano), Number(mes) - 1, Number(dia)));
  const iso = `${ano}-${mes.padStart(INTERVALO_DO_MES, '0')}-${dia.padStart(INTERVALO_DO_MES, '0')}`;

  if (
    Number(dia) > ULTIMO_DIA_DO_MES ||
    data.toISOString().slice(0, iso.length) !== iso ||
    iso < LIMITES.PRIMEIRO_DIA ||
    iso > LIMITES.ULTIMO_DIA
  ) {
    return null;
  }

  return iso;
}

/** @param {string} texto */
function dataDoCsv(texto) {
  const valor = texto.trim();
  const iso = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/.exec(valor);

  if (iso) {
    return diaValido(iso[1], iso[2], iso[3]);
  }

  const br = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/.exec(valor);

  return br ? diaValido(br[3], br[2], br[1]) : null;
}

/** @param {string} texto */
function dataDoOfx(texto) {
  const dia = /^(\d{4})(\d{2})(\d{2})/.exec(texto.trim());

  return dia ? diaValido(dia[1], dia[2], dia[3]) : null;
}

/** @param {Uint8Array} bytes */
function decodificar(bytes) {
  const conteudo = Buffer.from(bytes);
  // OFX de banco brasileiro costuma vir em Windows-1252, que o latin1 cobre nos acentos.
  const texto = conteudo.toString(isUtf8(conteudo) ? 'utf8' : 'latin1');

  return texto.replace(/^\uFEFF/, '');
}

/**
 * A chave do movimento: o FITID do banco, ou o conteúdo; igual repetida no arquivo ganha `#n`.
 *
 * @param {{ data: string, descricao: string, valorCentavos: number }} movimento
 * @param {string | undefined} fitid
 * @param {Map<string, number>} vistas
 */
function chaveDoMovimento(movimento, fitid, vistas) {
  const conteudo = createHash('sha1')
    .update(`${movimento.data}|${movimento.valorCentavos}|${movimento.descricao}`)
    .digest('hex')
    .slice(0, TAMANHO_DA_CHAVE);
  // O FITID de alguns bancos se repete entre movimentos: com a data e o valor junto, dois
  // movimentos diferentes nunca viram a mesma chave, e o mesmo movimento reimportado sim.
  const base = fitid ? `${fitid}|${movimento.data}|${movimento.valorCentavos}` : conteudo;
  const vez = (vistas.get(base) ?? 0) + 1;

  vistas.set(base, vez);

  return vez === 1 ? base : `${base}#${vez}`;
}

/** @param {string} bloco @param {string} etiqueta */
function etiqueta(bloco, etiqueta_) {
  const achado = new RegExp(`<${etiqueta_}>([^<\\r\\n]*)`, 'i').exec(bloco);

  return achado ? achado[1].trim() : undefined;
}

/** @param {string} texto */
function lerOfx(texto) {
  const blocos = texto.split(/<STMTTRN>/i).slice(1);

  return blocos.map((conteudo, indice) => {
    const bloco = conteudo.split(/<\/STMTTRN>/i)[0];
    const posicao = `movimento ${indice + 1}`;
    const data = dataDoOfx(etiqueta(bloco, 'DTPOSTED') ?? '');
    const valorCentavos = valorEmCentavos(etiqueta(bloco, 'TRNAMT') ?? '', { pontoDecimal: true });

    if (!data || valorCentavos === null) {
      throw erroDeValidacao(CAMPO, `${MENSAGENS_DO_EXTRATO.MOVIMENTO_INVALIDO} (${posicao})`);
    }

    const nome = etiqueta(bloco, 'NAME');
    const memo = etiqueta(bloco, 'MEMO');
    const descricao = [...new Set([nome, memo].filter(Boolean))].join(' - ');

    return {
      data,
      descricao: limpo(descricao, LIMITES.DESCRICAO),
      valorCentavos,
      fitid: limpo(etiqueta(bloco, 'FITID') ?? '', MAX_FITID),
    };
  });
}

/**
 * Registros do CSV com aspas (RFC 4180): separador e quebra de linha dentro das aspas ficam no
 * campo; `""` é uma aspa.
 *
 * @param {string} texto @param {string} separador
 * @returns {string[][]}
 */
function registrosDoCsv(texto, separador) {
  const registros = [];
  let campo = '';
  let registro = [];
  let aspas = false;

  const fecharCampo = () => {
    registro.push(campo);
    campo = '';
  };
  const fecharRegistro = () => {
    fecharCampo();

    if (registro.some((valor) => valor.trim() !== '')) {
      registros.push(registro);
    }

    registro = [];
  };

  for (let posicao = 0; posicao < texto.length; posicao += 1) {
    const letra = texto[posicao];

    if (aspas) {
      if (letra === '"' && texto[posicao + 1] === '"') {
        campo += '"';
        posicao += 1;
      } else if (letra === '"') {
        aspas = false;
      } else {
        campo += letra;
      }
    } else if (letra === '"' && campo === '') {
      aspas = true;
    } else if (letra === separador) {
      fecharCampo();
    } else if (letra === '\n') {
      fecharRegistro();
    } else if (letra !== '\r') {
      campo += letra;
    }
  }

  if (aspas) {
    throw erroDeValidacao(CAMPO, MENSAGENS_DO_EXTRATO.ASPAS_ABERTAS);
  }

  fecharRegistro();

  return registros;
}

/** @param {string} texto */
function separadorDoCsv(texto) {
  const cabecalho = texto.split('\n', 1)[0];

  return SEPARADORES_DO_CSV.map((separador) => ({
    separador,
    vezes: cabecalho.split(separador).length,
  })).sort((a, b) => b.vezes - a.vezes)[0].separador;
}

/** @param {string} texto */
function lerCsv(texto) {
  const [cabecalho, ...registros] = registrosDoCsv(texto, separadorDoCsv(texto));
  const nomes = cabecalho.map(semAcento);
  const coluna = (chave) => nomes.findIndex((nome) => CABECALHOS[chave].includes(nome));
  const colunas = { data: coluna('data'), descricao: coluna('descricao'), valor: coluna('valor') };

  if (Object.values(colunas).includes(-1)) {
    throw erroDeValidacao(CAMPO, MENSAGENS_DO_EXTRATO.CSV_SEM_COLUNAS);
  }

  return registros.map((campos, indice) => {
    const posicao = `linha ${indice + PRIMEIRA_LINHA_DE_DADOS}`;
    const data = dataDoCsv(campos[colunas.data] ?? '');
    const valorCentavos = valorEmCentavos(campos[colunas.valor] ?? '');

    if (!data || valorCentavos === null) {
      throw erroDeValidacao(CAMPO, `${MENSAGENS_DO_EXTRATO.MOVIMENTO_INVALIDO} (${posicao})`);
    }

    return {
      data,
      descricao: limpo(campos[colunas.descricao] ?? '', LIMITES.DESCRICAO),
      valorCentavos,
      fitid: undefined,
    };
  });
}

/**
 * @typedef {{ data: string, descricao: string, valorCentavos: number, idExterno: string }} Movimento
 */

/**
 * Lê o extrato (formato pelo conteúdo, não pelo nome nem pelo mime). 400 se estiver vazio, sem
 * movimentos, com mais de `LIMITES.MAX_LINHAS_DO_EXTRATO` ou com um movimento ilegível (a mensagem
 * diz qual). Movimento de valor zero é descartado e contado.
 *
 * @param {Uint8Array} bytes
 * @returns {{ formato: 'ofx' | 'csv', linhas: Movimento[], descartadas: number }}
 */
export function lerExtrato(bytes) {
  if (bytes.byteLength === 0) {
    throw erroDeValidacao(CAMPO, MENSAGENS_DO_EXTRATO.VAZIO);
  }

  const texto = decodificar(bytes);
  const formato = /<STMTTRN>|<OFX[\s>]/i.test(texto) ? 'ofx' : 'csv';
  const lidos = formato === 'ofx' ? lerOfx(texto) : lerCsv(texto);

  if (lidos.length > LIMITES.MAX_LINHAS_DO_EXTRATO) {
    throw erroDeValidacao(CAMPO, MENSAGENS_DO_EXTRATO.MUITAS_LINHAS);
  }

  if (lidos.length === 0) {
    throw erroDeValidacao(CAMPO, MENSAGENS_DO_EXTRATO.SEM_MOVIMENTOS);
  }

  const vistas = new Map();
  const comValor = lidos.filter((movimento) => movimento.valorCentavos !== 0);

  return {
    formato,
    descartadas: lidos.length - comValor.length,
    linhas: comValor.map(({ fitid, ...movimento }) => ({
      ...movimento,
      idExterno: chaveDoMovimento(movimento, fitid, vistas),
    })),
  };
}
