import { describe, expect, it } from 'vitest';

import { MOTIVOS_DA_IMPORTACAO as M } from './constants.js';
import { validarUrl } from './url.js';

const URL_GRANDE = 2_100;
const NUMERO = 42;

const HOSTIS = [
  ['file:///etc/passwd', M.PROTOCOLO_NAO_ACEITO],
  ['ftp://exemplo.com.br/arquivo', M.PROTOCOLO_NAO_ACEITO],
  ['javascript:alert(1)', M.PROTOCOLO_NAO_ACEITO],
  ['data:text/html,<script>alert(1)</script>', M.PROTOCOLO_NAO_ACEITO],
  ['gopher://exemplo.com.br/', M.PROTOCOLO_NAO_ACEITO],
  ['https://usuario:senha@exemplo.com.br/', M.CREDENCIAIS_NA_URL],
  ['https://usuario@exemplo.com.br/', M.CREDENCIAIS_NA_URL],
  ['https://exemplo.com.br:8080/', M.PORTA_NAO_ACEITA],
  ['http://exemplo.com.br:22/', M.PORTA_NAO_ACEITA],
  ['https://exemplo.com.br:6379/', M.PORTA_NAO_ACEITA],
  ['http://127.0.0.1/', M.ENDERECO_PRIVADO],
  ['http://127.1/', M.ENDERECO_PRIVADO],
  ['http://2130706433/', M.ENDERECO_PRIVADO],
  ['http://0x7f000001/', M.ENDERECO_PRIVADO],
  ['http://0177.0.0.1/', M.ENDERECO_PRIVADO],
  ['http://0.0.0.0/', M.ENDERECO_PRIVADO],
  ['http://10.0.0.5/admin', M.ENDERECO_PRIVADO],
  ['http://172.16.0.1/', M.ENDERECO_PRIVADO],
  ['http://192.168.0.1/', M.ENDERECO_PRIVADO],
  ['http://169.254.169.254/latest/meta-data/', M.ENDERECO_PRIVADO],
  ['http://100.100.100.200/', M.ENDERECO_PRIVADO],
  ['http://[::1]/', M.ENDERECO_PRIVADO],
  ['http://[::ffff:127.0.0.1]/', M.ENDERECO_PRIVADO],
  ['http://[::ffff:169.254.169.254]/', M.ENDERECO_PRIVADO],
  ['http://[fd00::1]/', M.ENDERECO_PRIVADO],
  ['http://[fe80::1]/', M.ENDERECO_PRIVADO],
  ['http://localhost/', M.ENDERECO_PRIVADO],
  ['http://LOCALHOST./', M.ENDERECO_PRIVADO],
  ['http://app.localhost/', M.ENDERECO_PRIVADO],
  ['http://servidor-interno/', M.ENDERECO_PRIVADO],
  ['http://metadata.google.internal/', M.ENDERECO_PRIVADO],
  ['http://impressora.local/', M.ENDERECO_PRIVADO],
  ['', M.URL_INVALIDA],
  ['   ', M.URL_INVALIDA],
  ['https://exemplo .com.br', M.URL_INVALIDA],
  ['https://exemplo.com.br/\u0000', M.URL_INVALIDA],
  ['https://', M.URL_INVALIDA],
  [`https://exemplo.com.br/${'a'.repeat(URL_GRANDE)}`, M.URL_INVALIDA],
  [NUMERO, M.URL_INVALIDA],
  [null, M.URL_INVALIDA],
];

describe('validarUrl (tabela de URLs hostis)', () => {
  it.each(HOSTIS)('recusa %j com %s', (entrada, motivo) => {
    expect(() => validarUrl(entrada)).toThrow(expect.objectContaining({ motivo }));
  });

  it('aceita http e https públicos, tira o fragmento e normaliza o host', () => {
    expect(validarUrl('https://Exemplo.com.br/servicos?x=1#topo').href).toBe(
      'https://exemplo.com.br/servicos?x=1',
    );

    expect(validarUrl('http://exemplo.com.br').href).toBe('http://exemplo.com.br/');
    expect(validarUrl('https://exemplo.com.br:443/a').href).toBe('https://exemplo.com.br/a');
    expect(validarUrl('http://exemplo.com.br:80/a').href).toBe('http://exemplo.com.br/a');
    expect(validarUrl('https://93.184.216.34/a').href).toBe('https://93.184.216.34/a');
  });

  it('sem esquema, assume https', () => {
    expect(validarUrl('exemplo.com.br/servicos').href).toBe('https://exemplo.com.br/servicos');
  });
});
