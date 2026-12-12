/**
 * @file Amostras mínimas, só com os bytes iniciais certos, para os testes da biblioteca de
 * arquivos enviáveis (S2-D01). Não são arquivos abríveis: a validação é por assinatura.
 */
/* eslint-disable no-magic-numbers -- assinaturas de arquivo são bytes literais */
import { Buffer } from 'node:buffer';

const resto = (tamanho) => Buffer.alloc(tamanho, 0x41);

export const pdf = (tamanho = 64) =>
  Buffer.concat([Buffer.from('%PDF-1.4\n'), resto(tamanho), Buffer.from('\n%%EOF')]);

export const jpeg = (tamanho = 64) =>
  Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), resto(tamanho)]);

export const png = (tamanho = 64) =>
  Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), resto(tamanho)]);

export const mp3 = (tamanho = 64) => Buffer.concat([Buffer.from('ID3'), resto(tamanho)]);

export const ogg = (tamanho = 64) => Buffer.concat([Buffer.from('OggS'), resto(tamanho)]);

export const windowsExe = () => Buffer.concat([Buffer.from('MZ'), resto(128)]);

export const linuxElf = () => Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46]), resto(128)]);

export const script = () => Buffer.from('#!/bin/sh\nrm -rf /\n');

export const html = () => Buffer.from('<html><script>alert(1)</script></html>');

export const texto = () => Buffer.from('apenas texto comum, sem assinatura');
