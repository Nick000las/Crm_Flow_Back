/**
 * @file Processo que extrai o texto de um PDF (`pdf-isolado.js`): lê o arquivo da entrada padrão e
 * escreve no descritor 3 a marca de que começou e um JSON com o texto extraído ou o motivo da falha.
 * Nunca loga o conteúdo.
 */
import { Buffer } from 'node:buffer';
import { writeSync } from 'node:fs';

import { ISOLAMENTO_DO_PDF } from '../constants.js';
import { ErroDeExtracao } from './erro.js';
import { extrairTexto } from './index.js';

const { DESCRITOR_DA_SAIDA: SAIDA, MARCA_DE_INICIO } = ISOLAMENTO_DO_PDF;
const pedacos = [];

for await (const pedaco of process.stdin) {
  pedacos.push(pedaco);
}

writeSync(SAIDA, MARCA_DE_INICIO);

let extracao;

try {
  extracao = await extrairTexto({ tipo: 'pdf', conteudo: Buffer.concat(pedacos) });
} catch (erro) {
  extracao = { motivo: erro instanceof ErroDeExtracao ? erro.motivo : null };
}

let resto = Buffer.from(JSON.stringify(extracao));

while (resto.length > 0) {
  resto = resto.subarray(writeSync(SAIDA, resto));
}

process.exit(0);
