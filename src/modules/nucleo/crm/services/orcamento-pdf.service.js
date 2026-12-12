/* eslint-disable no-magic-numbers -- layout do PDF: medidas em pontos (1/72 pol) e tamanhos de fonte */
/**
 * @file O PDF do orçamento (S2-D03): desenha o documento com pdfkit (JavaScript puro, sem navegador
 * headless), em memória. Sem script, sem link, sem anexo; o PDF nunca vai a disco. Fonte
 * Helvetica embutida no padrão do formato (acentos do português e símbolos do Windows-1252);
 * emojis e letras fora disso são removidos (ver `textoSeguroParaPdf`). Metadados só com título e
 * produtor: nada de autor, caminho ou nome de máquina.
 *
 * Reuso pelo bot (S2-D04): `montarDadosDoOrcamentoParaPdf` + `gerarPdfDoOrcamento`.
 * @layer service
 */
import { Buffer } from 'node:buffer';

import PDFDocument from 'pdfkit';

import { PDF_ORCAMENTO } from '../constants.js';
import { corDoTextoSobre, montarDadosDoOrcamentoParaPdf } from './orcamento-pdf-dados.service.js';

const MARGEM = 40;
const LARGURA_A4 = 595.28;
const ALTURA_A4 = 841.89;
const LARGURA_UTIL = LARGURA_A4 - 2 * MARGEM;
const ALTURA_DO_CABECALHO = 72;
const TAMANHO_DA_LOGO = 48;
const RESERVA_DO_RODAPE = 40;
const LIMITE_INFERIOR = ALTURA_A4 - RESERVA_DO_RODAPE;
const FONTE = 'Helvetica';
const FONTE_NEGRITO = 'Helvetica-Bold';
const CINZA_TEXTO = '#4b5563';
const CINZA_LINHA = '#e5e7eb';
const CINZA_FUNDO = '#f3f4f6';
const TEXTO = '#111827';
const PADDING_DA_LINHA = 6;

/** Colunas da tabela (x relativo à margem, largura, alinhamento). */
const COLUNAS = Object.freeze({
  posicao: { x: 0, largura: 22, alinhar: 'left' },
  nome: { x: 26, largura: 200, alinhar: 'left' },
  quantidade: { x: 230, largura: 40, alinhar: 'right' },
  unitario: { x: 274, largura: 80, alinhar: 'right' },
  desconto: { x: 358, largura: 70, alinhar: 'right' },
  total: { x: 432, largura: LARGURA_UTIL - 432, alinhar: 'right' },
});

/**
 * @typedef {import('./orcamento-pdf-dados.service.js').DadosDoPdf} DadosDoPdf
 * @typedef {InstanceType<typeof PDFDocument>} Doc
 */

/** @param {Doc} doc @param {DadosDoPdf} dados */
function desenharCabecalho(doc, dados) {
  const { corPrimaria, nome, logo } = dados.marca;
  const textoSobre = corDoTextoSobre(corPrimaria);
  let xDoNome = MARGEM;

  doc.rect(0, 0, LARGURA_A4, ALTURA_DO_CABECALHO).fill(corPrimaria);

  if (logo) {
    try {
      doc.image(logo, MARGEM, (ALTURA_DO_CABECALHO - TAMANHO_DA_LOGO) / 2, {
        fit: [TAMANHO_DA_LOGO, TAMANHO_DA_LOGO],
        align: 'center',
        valign: 'center',
      });

      xDoNome = MARGEM + TAMANHO_DA_LOGO + 12;
    } catch {
      // Logo corrompida: o cabeçalho segue só com o nome.
      xDoNome = MARGEM;
    }
  }

  doc
    .fillColor(textoSobre)
    .font(FONTE_NEGRITO)
    .fontSize(16)
    .text(nome, xDoNome, 26, {
      width: LARGURA_UTIL - (xDoNome - MARGEM) - 150,
      height: 40,
      ellipsis: true,
    });

  doc
    .font(FONTE)
    .fontSize(11)
    .text(dados.titulo, LARGURA_A4 - MARGEM - 150, 30, { width: 150, align: 'right' });

  doc.y = ALTURA_DO_CABECALHO + 20;
  doc.x = MARGEM;
}

/** @param {Doc} doc @param {DadosDoPdf} dados */
function desenharIdentificacao(doc, dados) {
  const topo = doc.y;
  const metade = LARGURA_UTIL / 2;
  const campo = (rotulo, valor, x, y, largura) => {
    doc
      .font(FONTE)
      .fontSize(8)
      .fillColor(CINZA_TEXTO)
      .text(rotulo.toUpperCase(), x, y, { width: largura });

    doc
      .font(FONTE_NEGRITO)
      .fontSize(10)
      .fillColor(TEXTO)
      .text(valor, x, doc.y + 1, { width: largura });
  };

  campo('Cliente', dados.pessoa.nome, MARGEM, topo, metade - 10);

  if (dados.pessoa.empresa) {
    campo('Empresa', dados.pessoa.empresa, MARGEM, doc.y + 6, metade - 10);
  }

  const baixoEsquerda = doc.y;
  const x = MARGEM + metade;

  campo('Emitido em', dados.emitidoEm, x, topo, metade / 2);
  campo('Válido até', dados.validade, x + metade / 2, topo, metade / 2);
  campo('Situação', dados.vencido ? 'Vencido' : dados.situacao, x, topo + 34, metade / 2);

  doc.y = Math.max(baixoEsquerda, topo + 34 + 26) + 16;
  doc.x = MARGEM;
}

/** @param {Doc} doc @param {string} cor */
function desenharTitulosDaTabela(doc, cor) {
  const y = doc.y;
  const textoSobre = corDoTextoSobre(cor);

  doc.rect(MARGEM, y, LARGURA_UTIL, 20).fill(cor);
  doc.fillColor(textoSobre).font(FONTE_NEGRITO).fontSize(8);

  for (const [chave, titulo] of /** @type {const} */ ([
    ['posicao', '#'],
    ['nome', 'Descrição'],
    ['quantidade', 'Qtd.'],
    ['unitario', 'Unitário'],
    ['desconto', 'Desconto'],
    ['total', 'Total'],
  ])) {
    const coluna = COLUNAS[chave];

    doc.text(titulo, MARGEM + coluna.x, y + 6, {
      width: coluna.largura,
      align: coluna.alinhar,
      lineBreak: false,
    });
  }

  doc.y = y + 20;
}

/** @param {Doc} doc @param {DadosDoPdf} dados */
function desenharItens(doc, dados) {
  desenharTitulosDaTabela(doc, dados.marca.corPrimaria);

  dados.itens.forEach((item, indice) => {
    doc.font(FONTE).fontSize(9);

    const alturaDoNome = doc.heightOfString(item.nome || ' ', { width: COLUNAS.nome.largura });
    const alturaDoDesconto = item.desconto ? 22 : 0;
    const altura = Math.max(alturaDoNome, alturaDoDesconto, 12) + 2 * PADDING_DA_LINHA;

    if (doc.y + altura > LIMITE_INFERIOR) {
      doc.addPage();
      doc.y = MARGEM;
      desenharTitulosDaTabela(doc, dados.marca.corPrimaria);
    }

    const y = doc.y;

    if (indice % 2 === 1) {
      doc.rect(MARGEM, y, LARGURA_UTIL, altura).fill(CINZA_FUNDO);
    }

    doc.fillColor(TEXTO).font(FONTE).fontSize(9);

    const topoDoTexto = y + PADDING_DA_LINHA;
    const celula = (chave, texto, opcoes = {}) =>
      doc.text(texto, MARGEM + COLUNAS[chave].x, topoDoTexto, {
        width: COLUNAS[chave].largura,
        align: COLUNAS[chave].alinhar,
        ...opcoes,
      });

    celula('posicao', String(item.posicao), { lineBreak: false });
    celula('nome', item.nome);
    celula('quantidade', item.quantidade, { lineBreak: false });
    celula('unitario', item.unitario, { lineBreak: false });
    celula('desconto', item.desconto ?? '-', { lineBreak: false });

    if (item.descontoValor) {
      doc.fontSize(7).fillColor(CINZA_TEXTO);

      doc.text(item.descontoValor, MARGEM + COLUNAS.desconto.x - 20, topoDoTexto + 11, {
        width: COLUNAS.desconto.largura + 20,
        align: 'right',
        lineBreak: false,
      });
    }

    doc.fillColor(TEXTO).font(FONTE_NEGRITO).fontSize(9);
    celula('total', item.total, { lineBreak: false });

    doc
      .moveTo(MARGEM, y + altura)
      .lineTo(MARGEM + LARGURA_UTIL, y + altura)
      .lineWidth(0.5)
      .strokeColor(CINZA_LINHA)
      .stroke();

    doc.y = y + altura;
  });
}

/** @param {Doc} doc @param {number} altura */
function garantirEspaco(doc, altura) {
  if (doc.y + altura > LIMITE_INFERIOR) {
    doc.addPage();
    doc.y = MARGEM;
  }
}

/** @param {Doc} doc @param {DadosDoPdf} dados */
function desenharTotais(doc, dados) {
  const linhas = [['Subtotal', dados.subtotal]];

  if (dados.descontoItens) {
    linhas.push(['Desconto nos itens', dados.descontoItens]);
  }

  if (dados.descontoGeral) {
    linhas.push([dados.descontoGeralRotulo, dados.descontoGeral]);
  }

  garantirEspaco(doc, linhas.length * 16 + 52);
  doc.y += 12;

  const largura = 230;
  const x = MARGEM + LARGURA_UTIL - largura;

  for (const [rotulo, valor] of linhas) {
    const y = doc.y;

    doc.font(FONTE).fontSize(9).fillColor(CINZA_TEXTO);
    doc.text(rotulo, x, y, { width: largura / 2, lineBreak: false });

    doc
      .fillColor(TEXTO)
      .text(valor, x + largura / 2, y, { width: largura / 2, align: 'right', lineBreak: false });

    doc.y = y + 16;
  }

  const y = doc.y + 4;
  const cor = dados.marca.corPrimaria;

  doc.rect(x, y, largura, 32).fill(cor);
  doc.fillColor(corDoTextoSobre(cor)).font(FONTE_NEGRITO).fontSize(10);
  doc.text('TOTAL', x + 10, y + 11, { width: 60, lineBreak: false });

  doc
    .fontSize(15)
    .text(dados.total, x + 60, y + 8, { width: largura - 70, align: 'right', lineBreak: false });

  doc.y = y + 32 + 16;
  doc.x = MARGEM;
}

/** @param {Doc} doc @param {string} titulo @param {string} texto */
function desenharBloco(doc, titulo, texto) {
  doc.font(FONTE).fontSize(9);

  const altura = doc.heightOfString(texto, { width: LARGURA_UTIL }) + 22;

  garantirEspaco(doc, Math.min(altura, 90));

  doc
    .font(FONTE_NEGRITO)
    .fontSize(9)
    .fillColor(TEXTO)
    .text(titulo, MARGEM, doc.y, { width: LARGURA_UTIL });

  doc
    .font(FONTE)
    .fontSize(9)
    .fillColor(CINZA_TEXTO)
    .text(texto, MARGEM, doc.y + 2, { width: LARGURA_UTIL });

  doc.y += 12;
}

/** @param {Doc} doc @param {DadosDoPdf} dados */
function desenharRodapes(doc, dados) {
  const { count, start } = doc.bufferedPageRange();

  for (let indice = 0; indice < count; indice += 1) {
    doc.switchToPage(start + indice);

    // A margem inferior zerada impede que o texto do rodapé abra uma página nova.
    doc.page.margins.bottom = 0;

    doc
      .moveTo(MARGEM, ALTURA_A4 - 34)
      .lineTo(MARGEM + LARGURA_UTIL, ALTURA_A4 - 34)
      .lineWidth(0.5)
      .strokeColor(CINZA_LINHA)
      .stroke();

    doc.font(FONTE).fontSize(8).fillColor(CINZA_TEXTO);
    doc.text(dados.rodape, MARGEM, ALTURA_A4 - 26, { width: LARGURA_UTIL - 80, lineBreak: false });

    doc.text(`Página ${indice + 1} de ${count}`, MARGEM + LARGURA_UTIL - 80, ALTURA_A4 - 26, {
      width: 80,
      align: 'right',
      lineBreak: false,
    });
  }
}

/**
 * Desenha o PDF a partir dos dados já montados (texto seguro e formatado).
 *
 * @param {DadosDoPdf} dados
 * @param {Date} [agora]  data de criação do arquivo (fixe nos testes)
 * @returns {Promise<Buffer>}
 */
export function desenharPdfDoOrcamento(dados, agora = new Date()) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: MARGEM,
      bufferPages: true,
      compress: true,
      info: {
        Title: dados.titulo,
        Producer: PDF_ORCAMENTO.PRODUTOR,
        Creator: PDF_ORCAMENTO.PRODUTOR,
        CreationDate: agora,
        ModDate: agora,
      },
    });
    /** @type {Buffer[]} */
    const partes = [];
    let bytes = 0;

    doc.on('data', (parte) => {
      bytes += parte.length;
      partes.push(parte);

      if (bytes > PDF_ORCAMENTO.TAMANHO_MAXIMO_BYTES) {
        reject(
          Object.assign(new Error('PDF acima do tamanho permitido'), { codigo: 'MUITO_GRANDE' }),
        );

        doc.destroy();
      }
    });

    doc.on('end', () => resolve(Buffer.concat(partes)));
    doc.on('error', reject);

    try {
      desenharCabecalho(doc, dados);
      desenharIdentificacao(doc, dados);
      desenharItens(doc, dados);
      desenharTotais(doc, dados);

      if (dados.observacoes) {
        desenharBloco(doc, 'Observações', dados.observacoes);
      }

      desenharBloco(
        doc,
        'Condições',
        dados.vencido
          ? `Este orçamento está vencido desde ${dados.validade}. Peça uma nova versão para confirmar valores e prazos.`
          : `Proposta válida até ${dados.validade}. Valores em reais (BRL), conforme os itens acima.`,
      );

      desenharRodapes(doc, dados);
      doc.end();
    } catch (erro) {
      reject(erro);
      doc.destroy();
    }
  });
}

/**
 * O PDF do orçamento salvo, em memória. Função pura (sem banco, sem disco, sem rede): o orçamento é
 * o que `obterOrcamento` devolve, e a marca vem de `marcaDoTenant`. Valor que não confere com a
 * conta do serviço lança erro (nunca é corrigido). Sem limite de concorrência aqui: quem chama de
 * um fluxo concorrente usa `gerarPdfComLimite` (S2-D04 também).
 *
 * @param {Record<string, any>} orcamento
 * @param {{ nome: string, corPrimaria?: string, logo?: Buffer | null }} marca
 * @param {{ pessoa?: { nome?: string | null, empresa?: string | null } | null, fuso?: string,
 *   agora?: Date }} [contexto]
 * @returns {Promise<Buffer>}
 */
export function gerarPdfDoOrcamento(
  orcamento,
  marca,
  { pessoa, fuso = 'America/Sao_Paulo', agora = new Date() } = {},
) {
  const dados = montarDadosDoOrcamentoParaPdf(orcamento, marca, { pessoa, fuso, agora });

  return desenharPdfDoOrcamento(dados, agora);
}

// ---------------------------------------------------------------------------
// Limite de concorrência: no máximo N gerações ao mesmo tempo, por processo
// ---------------------------------------------------------------------------

let emAndamento = 0;
/** @type {(() => void)[]} */
const fila = [];

/** Só para testes. */
export const estadoDoLimite = () => ({ emAndamento, naFila: fila.length });

/**
 * Roda `tarefa` respeitando o limite de gerações simultâneas; as excedentes esperam numa fila
 * curta e, cheia a fila, recusam na hora (`Error` com `codigo: 'OCUPADO'`).
 *
 * @template T
 * @param {() => Promise<T>} tarefa
 * @param {{ concorrencia?: number, filaMaxima?: number }} [limites]
 * @returns {Promise<T>}
 */
export async function gerarPdfComLimite(
  tarefa,
  { concorrencia = PDF_ORCAMENTO.CONCORRENCIA_MAXIMA, filaMaxima = PDF_ORCAMENTO.FILA_MAXIMA } = {},
) {
  if (emAndamento >= concorrencia) {
    if (fila.length >= filaMaxima) {
      throw Object.assign(new Error('Fila de geração de PDF cheia'), { codigo: 'OCUPADO' });
    }

    await new Promise((resolver) => {
      fila.push(() => resolver(undefined));
    });
  } else {
    emAndamento += 1;
  }

  try {
    return await tarefa();
  } finally {
    const proximo = fila.shift();

    if (proximo) {
      // O lugar passa direto ao próximo da fila: `emAndamento` não muda.
      proximo();
    } else {
      emAndamento -= 1;
    }
  }
}
