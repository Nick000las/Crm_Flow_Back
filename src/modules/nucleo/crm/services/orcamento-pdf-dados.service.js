/* eslint-disable no-magic-numbers -- assinaturas de bytes PNG/JPEG, faixas Unicode, fórmula WCAG e aritmética de moeda */
/**
 * @file Os dados do PDF do orçamento (S2-D03), puros: marca do tenant, formatação em reais e datas,
 * texto seguro para a fonte do PDF e a conferência dos valores contra a conta do serviço. Não lê
 * banco nem lança `AppError`: quem decide o erro é `orcamento-pdf.service.js`. Os valores vêm
 * sempre do orçamento salvo; a conta aqui só CONFERE (divergência é erro, nunca é corrigida).
 * @layer service
 */
import { Buffer } from 'node:buffer';

import { MOEDA_DO_ORCAMENTO, PDF_ORCAMENTO, ROTULOS_SITUACAO_PDF } from '../constants.js';
import { calcularTotais } from './orcamento-calculo.service.js';

const CENTAVOS_POR_REAL = 100;
const CENTESIMOS_POR_PONTO = 100;
const TAMANHO_DO_ANO_MINIMO = 4;
const BASE_DECIMAL = 10;
const COR_HEX = /^#[0-9a-f]{6}$/i;
const LOGO_DATA_URI = /^data:image\/(?:png|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/;
const ASSINATURA_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const ASSINATURA_JPEG = Buffer.from([0xff, 0xd8, 0xff]);

/**
 * Caracteres que a fonte embutida do PDF (Helvetica, codificação WinAnsi) desenha: ASCII,
 * Latin-1 (acentos do português) e os símbolos do Windows-1252 (aspas curvas, travessão, euro...).
 */
const EXTRAS_WINANSI = new Set(
  [...'€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ'].map((caractere) => caractere.codePointAt(0)),
);
/** Marcas invisíveis e símbolos de emoji: somem, sem deixar "?" no lugar. */
const FAIXAS_QUE_SOMEM = [
  [0x200b, 0x200f],
  [0x2028, 0x202e],
  [0x2060, 0x206f],
  [0xfe00, 0xfe0f],
  [0xfeff, 0xfeff],
  [0x2190, 0x2bff],
  [0x3030, 0x3030],
  [0x303d, 0x303d],
  [0x3297, 0x3297],
  [0x3299, 0x3299],
];
/** @param {number} codigo */
const deveSumir = (codigo) =>
  FAIXAS_QUE_SOMEM.some(
    ([inicio, fim]) =>
      codigo >= /** @type {number} */ (inicio) && codigo <= /** @type {number} */ (fim),
  );
const MARCAS_COMBINANTES = new RegExp('[\\u0300-\\u036F]', 'g');
const CODIGO_DA_QUEBRA = 0x0a;
const CODIGO_DO_TAB = 0x09;
const CODIGO_DO_RETORNO = 0x0d;
const PRIMEIRO_IMPRIMIVEL = 0x20;
const ULTIMO_ASCII = 0x7e;
const PRIMEIRO_LATIN1 = 0xa0;
const ULTIMO_LATIN1 = 0xff;
const ACIMA_DO_BMP = 0xffff;

/** @param {number} codigo */
const desenhavel = (codigo) =>
  (codigo >= PRIMEIRO_IMPRIMIVEL && codigo <= ULTIMO_ASCII) ||
  (codigo >= PRIMEIRO_LATIN1 && codigo <= ULTIMO_LATIN1) ||
  EXTRAS_WINANSI.has(codigo);

/**
 * Texto que a fonte do PDF consegue desenhar. Acentos e símbolos comuns ficam; emojis e marcas
 * invisíveis somem; letra fora do Latin-1 perde o acento se der ("ā" vira "a"); o que sobrar vira
 * "?". Quebras de linha viram `\n`; tabulação vira espaço; controles somem.
 *
 * @param {unknown} valor
 * @returns {string}
 */
export function textoSeguroParaPdf(valor) {
  let saida = '';

  for (const caractere of String(valor ?? '').normalize('NFC')) {
    const codigo = /** @type {number} */ (caractere.codePointAt(0));

    if (codigo === CODIGO_DA_QUEBRA || codigo === CODIGO_DO_RETORNO) {
      saida += codigo === CODIGO_DA_QUEBRA ? '\n' : '';
    } else if (codigo === CODIGO_DO_TAB) {
      saida += ' ';
    } else if (desenhavel(codigo)) {
      saida += caractere;
    } else if (codigo > ACIMA_DO_BMP || deveSumir(codigo) || codigo < 0x20) {
      // emoji (par substituto), símbolo, marca invisível ou controle: some
    } else {
      const base = caractere.normalize('NFD').replace(MARCAS_COMBINANTES, '');

      saida +=
        base !== caractere && [...base].every((c) => desenhavel(c.codePointAt(0) ?? 0))
          ? base
          : '?';
    }
  }

  return saida.replace(/[ ]{2,}/g, ' ').trim();
}

/**
 * Centavos em reais no padrão brasileiro (`R$ 1.234,56`), por aritmética de inteiros: sem ponto
 * flutuante e sem depender do ICU do Node. Só moeda BRL por enquanto.
 *
 * @param {number} centavos
 */
export function formatarReais(centavos) {
  if (!Number.isSafeInteger(centavos)) {
    throw new TypeError('formatarReais exige centavos inteiros');
  }

  const negativo = centavos < 0;
  const absoluto = Math.abs(centavos);
  const reais = Math.trunc(absoluto / CENTAVOS_POR_REAL)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const resto = String(absoluto % CENTAVOS_POR_REAL).padStart(2, '0');

  return `${negativo ? '-' : ''}R$ ${reais},${resto}`;
}

/**
 * Percentual do desconto: até 2 casas, vírgula decimal, sem zeros sobrando (`10%`, `12,5%`).
 *
 * @param {number} percentual
 */
export function formatarPercentual(percentual) {
  const centesimos = Math.round(percentual * CENTESIMOS_POR_PONTO);
  const inteiro = Math.trunc(centesimos / CENTESIMOS_POR_PONTO);
  const fracao = String(centesimos % CENTESIMOS_POR_PONTO)
    .padStart(2, '0')
    .replace(/0+$/, '');

  return `${inteiro}${fracao ? `,${fracao}` : ''}%`;
}

/**
 * `AAAA-MM-DD` em `DD/MM/AAAA`, sem passar por `Date` (nenhum fuso mexe numa data de calendário).
 *
 * @param {string} data
 */
export function formatarDataSimples(data) {
  const [ano = '', mes = '', dia = ''] = String(data).slice(0, 10).split('-');

  if (ano.length !== TAMANHO_DO_ANO_MINIMO || !mes || !dia) {
    throw new TypeError(`Data inválida: ${data}`);
  }

  return `${dia}/${mes}/${ano}`;
}

/**
 * Um instante (ISO) em `DD/MM/AAAA` no fuso do tenant.
 *
 * @param {string | Date} instante
 * @param {string} fuso  nome IANA, ex.: `America/Sao_Paulo`
 */
export function formatarDataNoFuso(instante, fuso) {
  const partes = new Intl.DateTimeFormat('en-CA', {
    timeZone: fuso,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(instante));

  return formatarDataSimples(partes);
}

/**
 * Nome do arquivo seguro: `orcamento-<numero>.pdf`, só dígitos no número.
 *
 * @param {number} numero
 */
export function nomeDoArquivoDoOrcamento(numero) {
  const digitos = String(Number.parseInt(String(numero), BASE_DECIMAL)).replace(/\D/g, '') || '0';

  return `orcamento-${digitos}.pdf`;
}

/** @param {unknown} cor */
export const corValida = (cor) => typeof cor === 'string' && COR_HEX.test(cor);

/**
 * Logo do tema: só imagem PNG ou JPEG embutida (`data:image/...;base64,`) e pequena. Nunca busca
 * URL (sem rede na geração: nada de SSRF nem de link externo no PDF). Qualquer outra coisa: sem
 * logo.
 *
 * @param {unknown} valor
 * @returns {Buffer | null}
 */
export function logoDoTema(valor) {
  const encontrada = typeof valor === 'string' ? LOGO_DATA_URI.exec(valor) : null;

  if (!encontrada) {
    return null;
  }

  const bytes = Buffer.from(/** @type {string} */ (encontrada[1]), 'base64');
  const formatoConhecido =
    bytes.subarray(0, ASSINATURA_PNG.length).equals(ASSINATURA_PNG) ||
    bytes.subarray(0, ASSINATURA_JPEG.length).equals(ASSINATURA_JPEG);

  return formatoConhecido && bytes.length <= PDF_ORCAMENTO.LOGO_MAXIMA_BYTES ? bytes : null;
}

/**
 * A marca do tenant para o PDF: `tenants.nome` e o `tema_json` ("Camaleão", migration 0001).
 * Lê `tema.cores.primaria` (ou `tema.corPrimaria`) e `tema.logo`; sem tema, nome e cor padrão.
 *
 * @param {{ nome?: string | null, temaJson?: unknown }} tenant
 * @returns {{ nome: string, corPrimaria: string, logo: Buffer | null }}
 */
export function marcaDoTenant({ nome, temaJson }) {
  const tema = /** @type {Record<string, any>} */ (
    temaJson && typeof temaJson === 'object' && !Array.isArray(temaJson) ? temaJson : {}
  );
  const cor = tema.cores?.primaria ?? tema.corPrimaria;

  return {
    nome: textoSeguroParaPdf(nome) || 'Orçamento',
    corPrimaria: corValida(cor) ? cor : PDF_ORCAMENTO.COR_PADRAO,
    logo: logoDoTema(tema.logo),
  };
}

/**
 * Preto ou branco, o que contrasta mais com o fundo (luminância relativa WCAG).
 *
 * @param {string} hex
 */
export function corDoTextoSobre(hex) {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((posicao) => {
    const canal = Number.parseInt(hex.slice(posicao, posicao + 2), 16) / 255;

    return canal <= 0.03928 ? canal / 12.92 : ((canal + 0.055) / 1.055) ** 2.4;
  });
  const luminancia = 0.2126 * r + 0.7152 * g + 0.0722 * b;

  return luminancia > 0.4 ? '#111827' : '#ffffff';
}

/**
 * Confere os valores salvos contra a conta do serviço (`calcularTotais`). Devolve as divergências
 * (vazio = confere). Não corrige nada: o PDF mostra o que está salvo.
 *
 * @param {Record<string, any>} orcamento  o que `formatarOrcamento` devolve
 * @returns {string[]}
 */
export function divergenciasDoOrcamento(orcamento) {
  const conta = calcularTotais({
    itens: orcamento.itens.map((item) => ({
      quantidade: item.quantidade,
      precoUnitarioCentavos: item.precoUnitarioCentavos,
      descontoCentesimos: Math.round(item.descontoPercentual * CENTESIMOS_POR_PONTO),
    })),
    descontoGeralCentesimos: Math.round(orcamento.descontoGeralPercentual * CENTESIMOS_POR_PONTO),
  });
  const divergencias = [];

  orcamento.itens.forEach((item, indice) => {
    if (item.totalCentavos !== conta.itens[indice]?.totalCentavos) {
      divergencias.push(`item ${indice + 1}`);
    }
  });

  for (const [campo, calculado] of [
    ['subtotalCentavos', conta.subtotalCentavos],
    ['descontoItensCentavos', conta.descontoItensCentavos],
    ['descontoGeralCentavos', conta.descontoGeralCentavos],
    ['totalCentavos', conta.totalCentavos],
  ]) {
    if (orcamento[campo] !== calculado) {
      divergencias.push(String(campo));
    }
  }

  return divergencias;
}

/**
 * @typedef {{
 *   marca: { nome: string, corPrimaria: string, logo: Buffer | null },
 *   numero: number, titulo: string, situacao: string, emitidoEm: string, validade: string,
 *   pessoa: { nome: string, empresa: string | null },
 *   itens: { posicao: number, nome: string, quantidade: string, unitario: string,
 *     desconto: string | null, descontoValor: string | null, total: string }[],
 *   subtotal: string, descontoItens: string | null, descontoGeral: string | null,
 *   descontoGeralRotulo: string, total: string, observacoes: string | null,
 *   vencido: boolean, rodape: string,
 * }} DadosDoPdf
 */

/**
 * Monta o que o PDF mostra, tudo já em texto seguro e formatado. Os valores são os do orçamento
 * salvo; se não conferirem com a conta do serviço, lança `Error` com `divergencias`.
 *
 * @param {Record<string, any>} orcamento  o que `formatarOrcamento` devolve
 * @param {{ nome: string, corPrimaria?: string, logo?: Buffer | null }} marca
 * @param {{ pessoa?: { nome?: string | null, empresa?: string | null } | null,
 *   fuso: string, agora?: Date }} contexto
 * @returns {DadosDoPdf}
 */
export function montarDadosDoOrcamentoParaPdf(
  orcamento,
  marca,
  { pessoa, fuso, agora = new Date() },
) {
  if (orcamento.moeda !== MOEDA_DO_ORCAMENTO) {
    throw new TypeError(`Moeda sem suporte no PDF: ${orcamento.moeda}`);
  }

  const divergencias = divergenciasDoOrcamento(orcamento);

  if (divergencias.length > 0) {
    throw Object.assign(new Error('Os valores do orçamento não conferem com a conta'), {
      divergencias,
    });
  }

  const nomeDaMarca = textoSeguroParaPdf(marca.nome) || 'Orçamento';
  const empresa = textoSeguroParaPdf(pessoa?.empresa);
  const observacoes = textoSeguroParaPdf(orcamento.observacoes);
  const comDesconto = (centavos) => (centavos > 0 ? `- ${formatarReais(centavos)}` : null);

  return {
    marca: {
      nome: nomeDaMarca,
      corPrimaria: corValida(marca.corPrimaria)
        ? /** @type {string} */ (marca.corPrimaria)
        : PDF_ORCAMENTO.COR_PADRAO,
      logo: marca.logo ?? null,
    },
    numero: orcamento.numero,
    titulo: `Orçamento nº ${orcamento.numero}`,
    situacao: ROTULOS_SITUACAO_PDF[orcamento.situacao] ?? textoSeguroParaPdf(orcamento.situacao),
    emitidoEm: formatarDataNoFuso(agora, fuso),
    validade: formatarDataSimples(orcamento.validade),
    pessoa: { nome: textoSeguroParaPdf(pessoa?.nome) || 'Cliente', empresa: empresa || null },
    itens: orcamento.itens.map((item, indice) => ({
      posicao: indice + 1,
      nome: textoSeguroParaPdf(item.nome),
      quantidade: String(item.quantidade),
      unitario: formatarReais(item.precoUnitarioCentavos),
      desconto: item.descontoPercentual > 0 ? formatarPercentual(item.descontoPercentual) : null,
      descontoValor: comDesconto(item.descontoCentavos),
      total: formatarReais(item.totalCentavos),
    })),
    subtotal: formatarReais(orcamento.subtotalCentavos),
    descontoItens: comDesconto(orcamento.descontoItensCentavos),
    descontoGeral: comDesconto(orcamento.descontoGeralCentavos),
    descontoGeralRotulo:
      orcamento.descontoGeralPercentual > 0
        ? `Desconto geral (${formatarPercentual(orcamento.descontoGeralPercentual)})`
        : 'Desconto geral',
    total: formatarReais(orcamento.totalCentavos),
    observacoes: observacoes || null,
    vencido: orcamento.expirado === true,
    rodape: `${nomeDaMarca} · orçamento nº ${orcamento.numero} · valores em reais (BRL)`,
  };
}
