import { Buffer } from 'node:buffer';

import { describe, expect, it, vi } from 'vitest';

import { criarBuscadorDePaginas } from './buscador.js';
import { BUSCA_DA_PAGINA, MOTIVOS_DA_IMPORTACAO as M } from './constants.js';

const V4 = 4;
const V6 = 6;
const DOIS_PEDIDOS = 2;
const BYTES_POR_KB = 1_024;
const KB_POR_PARTE = 256;
const PARTE_INFINITA = KB_POR_PARTE * BYTES_POR_KB;
const LETRA_A = 97;
const LEITURAS_ATE_CORTAR = 6;
const TIMEOUT_CURTO_MS = 20;
const STATUS_OK = 200;
const STATUS_SEM_CONTEUDO = 204;
const STATUS_REDIRECIONAMENTO = 302;
const STATUS_PROIBIDO = 403;
const STATUS_NAO_ENCONTRADO = 404;
const STATUS_ERRO = 500;
const STATUS_INDISPONIVEL = 503;
const DOIS = 2;
const TRES = 3;

const PUBLICO = [{ address: '93.184.216.34', family: V4 }];

/** @param {string | Buffer | AsyncIterable<Buffer>} corpo */
async function* partes(corpo) {
  if (typeof corpo === 'string' || Buffer.isBuffer(corpo)) {
    yield Buffer.from(corpo);

    return;
  }

  yield* corpo;
}

/**
 * Mundo falso: `sites` mapeia `href` -> resposta; `dns` mapeia host -> endereços. Nada de rede.
 *
 * @param {Record<string, object>} sites
 * @param {Record<string, { address: string, family: number }[]>} dns
 */
function mundo(sites, dns = {}) {
  const pedidos = [];
  const cancelados = [];
  const resolver = vi.fn(async (host) => {
    if (!(host in dns)) {
      throw new Error('ENOTFOUND');
    }

    return dns[host];
  });
  const requisitar = vi.fn(async ({ url, ip }) => {
    pedidos.push({ href: url.href, ip });

    const site = sites[url.href];

    if (!site) {
      return { status: STATUS_NAO_ENCONTRADO, headers: {}, corpo: partes(''), cancelar: () => {} };
    }

    if (site.falha) {
      throw new Error(site.falha);
    }

    if (site.pendura) {
      return new Promise((_, rejeitar) =>
        site.sinal?.addEventListener?.('abort', () => rejeitar(new Error('abortado'))),
      );
    }

    return {
      status: site.status ?? STATUS_OK,
      headers: site.headers ?? {},
      corpo: partes(site.corpo ?? ''),
      cancelar: () => cancelados.push(url.href),
    };
  });

  return {
    resolver,
    requisitar,
    pedidos,
    cancelados,
    buscar: criarBuscadorDePaginas({ resolver, requisitar }),
  };
}

const HTML = { 'content-type': 'text/html; charset=utf-8' };

describe('buscador de páginas: caminho feliz', () => {
  it('busca, confere o DNS, conecta no IP validado e devolve tipo, charset e corpo', async () => {
    const m = mundo(
      { 'https://exemplo.com.br/a': { headers: HTML, corpo: '<p>oi</p>' } },
      { 'exemplo.com.br': PUBLICO },
    );
    const pagina = await m.buscar('https://exemplo.com.br/a#topo');

    expect(pagina).toMatchObject({
      urlFinal: 'https://exemplo.com.br/a',
      tipo: 'text/html',
      charset: 'utf-8',
    });

    expect(pagina.corpo.toString()).toBe('<p>oi</p>');

    // O robots.txt (404) e a página, os dois no IP que o DNS validou.
    expect(m.pedidos).toEqual([
      { href: 'https://exemplo.com.br/robots.txt', ip: '93.184.216.34' },
      { href: 'https://exemplo.com.br/a', ip: '93.184.216.34' },
    ]);
  });

  it('aceita text/plain', async () => {
    const m = mundo(
      {
        'https://exemplo.com.br/a.txt': { headers: { 'content-type': 'text/plain' }, corpo: 'oi' },
      },
      { 'exemplo.com.br': PUBLICO },
    );

    expect((await m.buscar('https://exemplo.com.br/a.txt')).tipo).toBe('text/plain');
  });
});

describe('buscador de páginas: SSRF', () => {
  const DNS_HOSTIL = {
    'rebind.exemplo.com.br': [{ address: '127.0.0.1', family: V4 }],
    'nuvem.exemplo.com.br': [{ address: '169.254.169.254', family: V4 }],
    'rede.exemplo.com.br': [{ address: '10.1.2.3', family: V4 }],
    'v6.exemplo.com.br': [{ address: '::1', family: V6 }],
    'mapeado.exemplo.com.br': [{ address: '::ffff:192.168.0.10', family: V6 }],
    'misto.exemplo.com.br': [
      { address: '93.184.216.34', family: V4 },
      { address: '10.0.0.9', family: V4 },
    ],
    'exemplo.com.br': PUBLICO,
  };

  it.each([
    'rebind.exemplo.com.br',
    'nuvem.exemplo.com.br',
    'rede.exemplo.com.br',
    'v6.exemplo.com.br',
    'mapeado.exemplo.com.br',
    'misto.exemplo.com.br',
  ])('nome que resolve para endereço privado (%s): recusa SEM abrir conexão', async (host) => {
    const m = mundo({}, DNS_HOSTIL);

    await expect(m.buscar(`https://${host}/`)).rejects.toMatchObject({
      motivo: M.ENDERECO_PRIVADO,
    });

    expect(m.requisitar).not.toHaveBeenCalled();
  });

  it.each([
    'http://127.0.0.1/',
    'http://169.254.169.254/latest/meta-data/',
    'http://[::1]/',
    'http://localhost/',
    'file:///etc/passwd',
    'https://u:p@exemplo.com.br/',
    'https://exemplo.com.br:8443/',
  ])('URL hostil %s: recusa antes do DNS e da rede', async (url) => {
    const m = mundo({}, DNS_HOSTIL);

    await expect(m.buscar(url)).rejects.toBeInstanceOf(Error);
    expect(m.resolver).not.toHaveBeenCalled();
    expect(m.requisitar).not.toHaveBeenCalled();
  });

  it('DNS que falha ou não devolve endereço: dns_falhou', async () => {
    const m = mundo({}, { 'vazio.exemplo.com.br': [] });

    await expect(m.buscar('https://naoexiste.exemplo.com.br/')).rejects.toMatchObject({
      motivo: M.DNS_FALHOU,
    });

    await expect(m.buscar('https://vazio.exemplo.com.br/')).rejects.toMatchObject({
      motivo: M.DNS_FALHOU,
    });
  });

  it.each([
    ['IP privado literal', 'http://10.0.0.1/admin', M.ENDERECO_PRIVADO],
    ['metadado de nuvem', 'http://169.254.169.254/latest/meta-data/', M.ENDERECO_PRIVADO],
    ['loopback decimal', 'http://2130706433/', M.ENDERECO_PRIVADO],
    ['IPv6 local', 'http://[::1]:80/', M.ENDERECO_PRIVADO],
    ['esquema file', 'file:///etc/passwd', M.REDIRECIONAMENTO_INVALIDO],
    ['esquema ftp', 'ftp://exemplo.com.br/', M.REDIRECIONAMENTO_INVALIDO],
    ['porta fora do padrão', 'https://exemplo.com.br:8443/', M.REDIRECIONAMENTO_INVALIDO],
    ['credenciais', 'https://u:p@exemplo.com.br/', M.REDIRECIONAMENTO_INVALIDO],
    ['host que resolve para IP privado', 'https://rebind.exemplo.com.br/', M.ENDERECO_PRIVADO],
    ['localhost', 'http://localhost/segredo', M.ENDERECO_PRIVADO],
  ])('redirecionamento para %s é revalidado e recusado', async (_, destino, motivo) => {
    const m = mundo(
      {
        'https://exemplo.com.br/a': {
          status: STATUS_REDIRECIONAMENTO,
          headers: { location: destino },
        },
      },
      DNS_HOSTIL,
    );

    await expect(m.buscar('https://exemplo.com.br/a')).rejects.toMatchObject({ motivo });

    // Só a origem foi tocada: o destino hostil nunca recebeu pedido.
    expect(m.pedidos.every(({ href }) => href.startsWith('https://exemplo.com.br/'))).toBe(true);
  });

  it('segue até 3 redirecionamentos (relativos inclusive) e recusa o 4º', async () => {
    const cadeia = (n) => ({
      status: STATUS_REDIRECIONAMENTO,
      headers: { location: `/r${n + 1}` },
    });
    const ok = mundo(
      {
        'https://exemplo.com.br/r0': cadeia(0),
        'https://exemplo.com.br/r1': cadeia(1),
        'https://exemplo.com.br/r2': cadeia(DOIS),
        'https://exemplo.com.br/r3': { headers: HTML, corpo: '<p>fim</p>' },
      },
      DNS_HOSTIL,
    );

    expect((await ok.buscar('https://exemplo.com.br/r0')).urlFinal).toBe(
      'https://exemplo.com.br/r3',
    );

    const demais = mundo(
      {
        'https://exemplo.com.br/r0': cadeia(0),
        'https://exemplo.com.br/r1': cadeia(1),
        'https://exemplo.com.br/r2': cadeia(DOIS),
        'https://exemplo.com.br/r3': cadeia(TRES),
        'https://exemplo.com.br/r4': { headers: HTML, corpo: '<p>fim</p>' },
      },
      DNS_HOSTIL,
    );

    await expect(demais.buscar('https://exemplo.com.br/r0')).rejects.toMatchObject({
      motivo: M.REDIRECIONAMENTOS_DEMAIS,
    });
  });

  it('redirecionamento que volta ao mesmo endereço (laço) para por excesso', async () => {
    const m = mundo(
      {
        'https://exemplo.com.br/a': {
          status: STATUS_REDIRECIONAMENTO,
          headers: { location: '/a' },
        },
      },
      DNS_HOSTIL,
    );

    await expect(m.buscar('https://exemplo.com.br/a')).rejects.toMatchObject({
      motivo: M.REDIRECIONAMENTOS_DEMAIS,
    });
  });

  it('o DNS é consultado de novo a cada passo (rebinding no redirecionamento)', async () => {
    const m = mundo(
      {
        'https://exemplo.com.br/a': {
          status: STATUS_REDIRECIONAMENTO,
          headers: { location: 'https://nuvem.exemplo.com.br/x' },
        },
      },
      DNS_HOSTIL,
    );

    await expect(m.buscar('https://exemplo.com.br/a')).rejects.toMatchObject({
      motivo: M.ENDERECO_PRIVADO,
    });

    expect(m.resolver).toHaveBeenCalledWith('nuvem.exemplo.com.br');
  });
});

describe('buscador de páginas: tipo, tamanho e erros', () => {
  const dns = { 'exemplo.com.br': PUBLICO };

  it.each([
    ['application/pdf', M.TIPO_NAO_ACEITO],
    ['image/png', M.TIPO_NAO_ACEITO],
    ['application/json', M.TIPO_NAO_ACEITO],
    ['application/octet-stream', M.TIPO_NAO_ACEITO],
    ['', M.TIPO_NAO_ACEITO],
  ])('content-type %j: recusa', async (tipo, motivo) => {
    const m = mundo({ 'https://exemplo.com.br/a': { headers: { 'content-type': tipo } } }, dns);

    await expect(m.buscar('https://exemplo.com.br/a')).rejects.toMatchObject({ motivo });
  });

  it('Content-Length acima de 1 MB: recusa sem ler o corpo', async () => {
    const m = mundo(
      {
        'https://exemplo.com.br/a': {
          headers: { ...HTML, 'content-length': String(BUSCA_DA_PAGINA.CORPO_MAXIMO_BYTES + 1) },
          corpo: 'x',
        },
      },
      dns,
    );

    await expect(m.buscar('https://exemplo.com.br/a')).rejects.toMatchObject({
      motivo: M.PAGINA_GRANDE,
    });
  });

  it('corpo acima de 1 MB sem Content-Length: corta em streaming e cancela a leitura', async () => {
    let lidos = 0;

    async function* infinito() {
      for (;;) {
        lidos += 1;
        yield Buffer.alloc(PARTE_INFINITA, LETRA_A);
      }
    }

    const m = mundo({ 'https://exemplo.com.br/a': { headers: HTML, corpo: infinito() } }, dns);

    await expect(m.buscar('https://exemplo.com.br/a')).rejects.toMatchObject({
      motivo: M.PAGINA_GRANDE,
    });

    expect(lidos).toBeLessThanOrEqual(LEITURAS_ATE_CORTAR);
    expect(m.cancelados).toContain('https://exemplo.com.br/a');
  });

  it('corpo comprimido (Content-Encoding) é recusado: nada de descompressão sem teto', async () => {
    const m = mundo(
      { 'https://exemplo.com.br/a': { headers: { ...HTML, 'content-encoding': 'gzip' } } },
      dns,
    );

    await expect(m.buscar('https://exemplo.com.br/a')).rejects.toMatchObject({
      motivo: M.PAGINA_INACESSIVEL,
    });
  });

  it.each([
    STATUS_NAO_ENCONTRADO,
    STATUS_PROIBIDO,
    STATUS_ERRO,
    STATUS_INDISPONIVEL,
    STATUS_SEM_CONTEUDO,
  ])('status %i: pagina_inacessivel', async (status) => {
    const m = mundo({ 'https://exemplo.com.br/a': { status, headers: HTML } }, dns);

    await expect(m.buscar('https://exemplo.com.br/a')).rejects.toMatchObject({
      motivo: M.PAGINA_INACESSIVEL,
    });
  });

  it('falha de conexão: pagina_inacessivel', async () => {
    const m = mundo({ 'https://exemplo.com.br/a': { falha: 'ECONNRESET' } }, dns);

    await expect(m.buscar('https://exemplo.com.br/a')).rejects.toMatchObject({
      motivo: M.PAGINA_INACESSIVEL,
    });
  });

  it('servidor que não responde: aborta no timeout e devolve tempo_esgotado', async () => {
    const requisitar = vi.fn(
      ({ signal }) =>
        new Promise((_, rejeitar) => {
          signal.addEventListener('abort', () => rejeitar(new Error('abortado')));
        }),
    );
    const buscar = criarBuscadorDePaginas({
      resolver: async () => PUBLICO,
      requisitar,
      timeoutMs: TIMEOUT_CURTO_MS,
    });

    // O robots.txt trava no timeout e conta como "permitido"; depois a página trava também.
    await expect(buscar('https://exemplo.com.br/a')).rejects.toMatchObject({
      motivo: M.TEMPO_ESGOTADO,
    });

    expect(requisitar).toHaveBeenCalledTimes(DOIS_PEDIDOS);
  });

  it('o tempo total da importação também tem teto', async () => {
    let relogio = 0;
    const m = mundo(
      {
        'https://exemplo.com.br/a': {
          status: STATUS_REDIRECIONAMENTO,
          headers: { location: '/b' },
        },
      },
      { 'exemplo.com.br': PUBLICO },
    );
    const buscar = criarBuscadorDePaginas({
      resolver: m.resolver,
      requisitar: async (pedido) => {
        relogio += BUSCA_DA_PAGINA.TIMEOUT_TOTAL_MS;

        return m.requisitar(pedido);
      },
      agora: () => relogio,
    });

    await expect(buscar('https://exemplo.com.br/a')).rejects.toMatchObject({
      motivo: M.TEMPO_ESGOTADO,
    });
  });
});

describe('buscador de páginas: robots.txt', () => {
  const dns = { 'exemplo.com.br': PUBLICO };

  it('Disallow para o caminho: bloqueada_pelo_robots, sem pedir a página', async () => {
    const m = mundo(
      {
        'https://exemplo.com.br/robots.txt': {
          headers: { 'content-type': 'text/plain' },
          corpo: 'User-agent: *\nDisallow: /privado\n',
        },
        'https://exemplo.com.br/privado/a': { headers: HTML, corpo: '<p>x</p>' },
      },
      dns,
    );

    await expect(m.buscar('https://exemplo.com.br/privado/a')).rejects.toMatchObject({
      motivo: M.BLOQUEADA_PELO_ROBOTS,
    });

    expect(m.pedidos.map(({ href }) => href)).toEqual(['https://exemplo.com.br/robots.txt']);
  });

  it('robots.txt ausente, com erro ou muito grande: não impede', async () => {
    const grande = mundo(
      {
        'https://exemplo.com.br/robots.txt': {
          headers: { 'content-type': 'text/plain' },
          corpo: Buffer.alloc(BUSCA_DA_PAGINA.ROBOTS_MAXIMO_BYTES + 1, LETRA_A),
        },
        'https://exemplo.com.br/a': { headers: HTML, corpo: '<p>x</p>' },
      },
      dns,
    );

    expect((await grande.buscar('https://exemplo.com.br/a')).tipo).toBe('text/html');

    const falha = mundo(
      {
        'https://exemplo.com.br/robots.txt': { falha: 'ECONNRESET' },
        'https://exemplo.com.br/a': { headers: HTML, corpo: '<p>x</p>' },
      },
      dns,
    );

    expect((await falha.buscar('https://exemplo.com.br/a')).tipo).toBe('text/html');
  });

  it('o robots.txt de cada origem do caminho é consultado (também depois de redirecionar)', async () => {
    const m = mundo(
      {
        'https://exemplo.com.br/a': {
          status: STATUS_REDIRECIONAMENTO,
          headers: { location: 'https://outro.com.br/b' },
        },
        'https://outro.com.br/robots.txt': {
          headers: { 'content-type': 'text/plain' },
          corpo: 'User-agent: *\nDisallow: /\n',
        },
      },
      { ...dns, 'outro.com.br': PUBLICO },
    );

    await expect(m.buscar('https://exemplo.com.br/a')).rejects.toMatchObject({
      motivo: M.BLOQUEADA_PELO_ROBOTS,
    });
  });
});
