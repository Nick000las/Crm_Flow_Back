/**
 * @file Documentos de teste montados em memória (PDF, DOCX/ZIP e TXT), sem arquivo binário no
 * repositório: PDF com páginas de texto, PDF cifrado, ZIP com entradas escolhidas.
 */
/* eslint-disable no-magic-numbers -- posições e tamanhos fixos dos formatos ZIP e PDF da amostra */
import { Buffer } from 'node:buffer';
import { constants, deflateRawSync } from 'node:zlib';

const ESPACO_DO_OFFSET = 10;
const ZIP = Object.freeze({
  LOCAL: 0x04034b50,
  CENTRAL: 0x02014b50,
  FIM: 0x06054b50,
  VERSAO: 20,
  DEFLATE: 8,
  CIFRADO: 1,
  CABECALHO_LOCAL: 30,
  CABECALHO_CENTRAL: 46,
  FIM_TAMANHO: 22,
});

/**
 * PDF mínimo, uma página por texto (Helvetica, texto ASCII). `trailer` entra no dicionário do
 * trailer (ex.: `/Encrypt` para simular senha).
 *
 * @param {string[]} paginas
 * @param {{ trailer?: string }} [opcoes]
 */
export function pdfDeTeste(paginas, { trailer = '' } = {}) {
  const objetos = ['<< /Type /Catalog /Pages 2 0 R >>'];
  const filhos = paginas.map((_, indice) => `${3 + indice * 2} 0 R`).join(' ');
  const fonte = 3 + paginas.length * 2;

  objetos.push(`<< /Type /Pages /Kids [${filhos}] /Count ${paginas.length} >>`);

  paginas.forEach((texto, indice) => {
    const linhas = texto
      .split('\n')
      .map((linha, numero) => `BT /F1 12 Tf 72 ${712 - numero * 14} Td (${linha}) Tj ET`)
      .join('\n');

    objetos.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${4 + indice * 2} 0 R /Resources << /Font << /F1 ${fonte} 0 R >> >> >>`,
      `<< /Length ${linhas.length} >>\nstream\n${linhas}\nendstream`,
    );
  });

  objetos.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');

  let saida = '%PDF-1.4\n';
  const posicoes = [];

  objetos.forEach((objeto, indice) => {
    posicoes.push(saida.length);
    saida += `${indice + 1} 0 obj\n${objeto}\nendobj\n`;
  });

  const xref = saida.length;

  saida += `xref\n0 ${objetos.length + 1}\n0000000000 65535 f \n`;

  saida += posicoes
    .map((posicao) => `${String(posicao).padStart(ESPACO_DO_OFFSET, '0')} 00000 n \n`)
    .join('');

  saida += `trailer\n<< /Size ${objetos.length + 1} /Root 1 0 R ${trailer} >>\nstartxref\n${xref}\n%%EOF\n`;

  return Buffer.from(saida, 'latin1');
}

/**
 * PDF-bomba: uma página cujo conteúdo comprimido (cerca de 1 KB por MB) vira `megabytes` de espaços.
 * O bloco de 1 MB é comprimido uma vez e repetido, então montar a amostra não gasta a memória dela.
 *
 * @param {number} megabytes
 */
export function pdfBomba(megabytes) {
  const mb = 1024 * 1024;
  const espaco = 0x20;
  const bloco = deflateRawSync(Buffer.alloc(mb, espaco), {
    level: 9,
    finishFlush: constants.Z_FULL_FLUSH,
  });
  // Adler-32 de n bytes iguais, pela soma da progressão.
  const n = BigInt(megabytes * mb);
  const modulo = 65_521n;
  const a = (1n + n * BigInt(espaco)) % modulo;
  const b = (n + BigInt(espaco) * ((n * (n + 1n)) / 2n)) % modulo;
  const adler = Buffer.alloc(4);

  adler.writeUInt32BE(Number(b * 65_536n + a));

  const fluxo = Buffer.concat([
    Buffer.from([0x78, 0xda]),
    ...Array.from({ length: megabytes }, () => bloco),
    Buffer.from([0x03, 0x00]),
    adler,
  ]);
  const comeco = [
    '%PDF-1.4',
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 9 9] /Contents 4 0 R /Resources << >> >>\nendobj',
    `4 0 obj\n<< /Filter /FlateDecode /Length ${fluxo.length} >>\nstream\n`,
  ].join('\n');
  const fim = '\nendstream\nendobj\ntrailer\n<< /Size 5 /Root 1 0 R >>\n%%EOF\n';

  return Buffer.concat([Buffer.from(comeco), fluxo, Buffer.from(fim)]);
}

/** PDF com o dicionário `/Encrypt` do manipulador padrão: o pdf.js pede senha. */
export function pdfCifrado() {
  const o = 'ab'.repeat(32);
  const u = 'cd'.repeat(32);
  const id = '01'.repeat(16);

  return pdfDeTeste(['segredo'], {
    trailer: `/Encrypt << /Filter /Standard /V 1 /R 2 /O <${o}> /U <${u}> /P -4 >> /ID [<${id}> <${id}>]`,
  });
}

/**
 * ZIP com as entradas dadas (deflate). `cifrado` liga o bit de cifra em todas;
 * `descomprimidoDeclarado` mente o tamanho no diretório central.
 *
 * @param {Record<string, string | Buffer>} entradas
 * @param {{ cifrado?: boolean, descomprimidoDeclarado?: number }} [opcoes]
 */
export function zipDeTeste(entradas, { cifrado = false, descomprimidoDeclarado } = {}) {
  const locais = [];
  const centrais = [];
  let posicao = 0;

  for (const [nome, conteudo] of Object.entries(entradas)) {
    const dados = Buffer.from(conteudo);
    const comprimido = deflateRawSync(dados);
    const nomeEmBytes = Buffer.from(nome, 'utf8');
    const flags = cifrado ? ZIP.CIFRADO : 0;
    const local = Buffer.alloc(ZIP.CABECALHO_LOCAL);

    local.writeUInt32LE(ZIP.LOCAL, 0);
    local.writeUInt16LE(ZIP.VERSAO, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(ZIP.DEFLATE, 8);
    local.writeUInt32LE(comprimido.length, 18);
    local.writeUInt32LE(dados.length, 22);
    local.writeUInt16LE(nomeEmBytes.length, 26);

    const central = Buffer.alloc(ZIP.CABECALHO_CENTRAL);

    central.writeUInt32LE(ZIP.CENTRAL, 0);
    central.writeUInt16LE(ZIP.VERSAO, 4);
    central.writeUInt16LE(ZIP.VERSAO, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(ZIP.DEFLATE, 10);
    central.writeUInt32LE(comprimido.length, 20);
    central.writeUInt32LE(descomprimidoDeclarado ?? dados.length, 24);
    central.writeUInt16LE(nomeEmBytes.length, 28);
    central.writeUInt32LE(posicao, 42);

    locais.push(local, nomeEmBytes, comprimido);
    centrais.push(central, nomeEmBytes);
    posicao += local.length + nomeEmBytes.length + comprimido.length;
  }

  const diretorio = Buffer.concat(centrais);
  const fim = Buffer.alloc(ZIP.FIM_TAMANHO);
  const total = Object.keys(entradas).length;

  fim.writeUInt32LE(ZIP.FIM, 0);
  fim.writeUInt16LE(total, 8);
  fim.writeUInt16LE(total, 10);
  fim.writeUInt32LE(diretorio.length, 12);
  fim.writeUInt32LE(posicao, 16);

  return Buffer.concat([...locais, diretorio, fim]);
}

/**
 * DOCX mínimo: um `<w:p>` por parágrafo, com entidades e tabulação para exercitar o parser.
 *
 * @param {string[]} paragrafos
 * @param {{ cifrado?: boolean }} [opcoes]
 */
export function docxDeTeste(paragrafos, opcoes = {}) {
  const corpo = paragrafos
    .map(
      (texto) =>
        `<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs></w:pPr><w:r><w:t xml:space="preserve">${texto}</w:t></w:r></w:p>`,
    )
    .join('');

  return zipDeTeste(
    {
      '[Content_Types].xml': '<Types/>',
      'word/document.xml': `<?xml version="1.0"?><w:document><w:body>${corpo}</w:body></w:document>`,
    },
    opcoes,
  );
}
