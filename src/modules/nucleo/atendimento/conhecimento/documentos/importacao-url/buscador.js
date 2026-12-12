/**
 * @file O buscador de páginas da importação por URL (S2-C02): a parte que toca a rede, com as
 * proteções contra SSRF. É INJETÁVEL: o service recebe um `buscarPagina` e os testes entregam
 * um falso (sem rede). Aqui o `criarBuscadorDePaginas` recebe `resolver` e `requisitar`, que
 * também são injetáveis, e aplica as regras em cada etapa.
 */
import { Buffer } from 'node:buffer';
import { clearTimeout, setTimeout } from 'node:timers';

import { BUSCA_DA_PAGINA, MOTIVOS_DA_IMPORTACAO } from './constants.js';
import { ErroDeImportacao } from './erro.js';
import { ipPublico } from './ip.js';
import { robotsPermite } from './robots.js';
import { requisitarHttp, resolverDns } from './transporte.js';
import { hostEhIp, hostSemColchetes, validarUrl } from './url.js';

const ERROS_DA_URL_NO_REDIRECIONAMENTO = new Set([
  MOTIVOS_DA_IMPORTACAO.URL_INVALIDA,
  MOTIVOS_DA_IMPORTACAO.PROTOCOLO_NAO_ACEITO,
  MOTIVOS_DA_IMPORTACAO.CREDENCIAIS_NA_URL,
  MOTIVOS_DA_IMPORTACAO.PORTA_NAO_ACEITA,
]);
const STATUS_OK = 200;

/**
 * Proteções, em ordem, a CADA passo (pedido original e cada redirecionamento):
 *
 * 1. `validarUrl`: http/https, sem credenciais, porta 80/443, sem IP privado literal nem nome
 *    interno.
 * 2. DNS: resolve o nome e exige que TODOS os endereços sejam públicos (`ipPublico`); conecta
 *    no primeiro, já validado (sem segunda resolução).
 * 3. robots.txt da origem (falha ao ler = permitido; só um 200 é considerado).
 * 4. Pedido: timeout de 10 s (cabeçalho e corpo), `Accept-Encoding: identity`, corpo lido em
 *    streaming e cortado em 1 MB, só `text/html` ou `text/plain`.
 * 5. Redirecionamento: no máximo 3, cada `Location` volta ao passo 1.
 *
 * Nunca executa nada da página: devolve só os bytes.
 *
 * @typedef {{ urlFinal: string, tipo: string, corpo: Buffer, charset: string | null }} PaginaBuscada
 * @typedef {(url: string) => Promise<PaginaBuscada>} BuscarPagina
 * @typedef {import('./transporte.js').Requisitar} Requisitar
 * @typedef {import('./transporte.js').Resolver} Resolver
 */

/** @param {unknown} valor */
const textoDoCabecalho = (valor) => (Array.isArray(valor) ? String(valor[0]) : String(valor ?? ''));

/** @param {string} cabecalho */
function tipoECharset(cabecalho) {
  const [tipo, ...parametros] = cabecalho.split(';');
  const charset = parametros
    .map((p) => p.trim().match(/^charset\s*=\s*"?([^";\s]+)"?$/iu)?.[1])
    .find(Boolean);

  return { tipo: tipo.trim().toLowerCase(), charset: charset ? charset.toLowerCase() : null };
}

/**
 * @param {{ resolver?: Resolver, requisitar?: Requisitar, agora?: () => number,
 *   timeoutMs?: number }} [deps]  `timeoutMs` só encurta nos testes
 * @returns {BuscarPagina}
 */
export function criarBuscadorDePaginas({
  resolver = resolverDns,
  requisitar = requisitarHttp,
  agora = Date.now,
  timeoutMs = BUSCA_DA_PAGINA.TIMEOUT_MS,
} = {}) {
  /** O IP público para conectar nesse host (valida todos os que o DNS devolveu). */
  async function ipDaUrl(/** @type {URL} */ url) {
    if (hostEhIp(url)) {
      return hostSemColchetes(url);
    }

    let enderecos;

    try {
      enderecos = await resolver(url.hostname);
    } catch {
      throw new ErroDeImportacao(MOTIVOS_DA_IMPORTACAO.DNS_FALHOU);
    }

    if (!enderecos?.length) {
      throw new ErroDeImportacao(MOTIVOS_DA_IMPORTACAO.DNS_FALHOU);
    }

    if (!enderecos.every(({ address }) => ipPublico(address))) {
      throw new ErroDeImportacao(MOTIVOS_DA_IMPORTACAO.ENDERECO_PRIVADO);
    }

    return enderecos[0].address;
  }

  /**
   * Um GET com timeout; entrega a resposta ao `usar` dentro do mesmo prazo.
   *
   * @template T
   * @param {{ url: URL, ip: string }} alvo
   * @param {(resposta: import('./transporte.js').RespostaDoTransporte) => Promise<T>} usar
   * @returns {Promise<T>}
   */
  async function pedir({ url, ip }, usar) {
    const controle = new globalThis.AbortController();
    const relogio = setTimeout(() => controle.abort(), timeoutMs);
    let resposta;

    try {
      resposta = await requisitar({ url, ip, signal: controle.signal });

      return await usar(resposta);
    } catch (erro) {
      resposta?.cancelar();

      if (erro instanceof ErroDeImportacao) {
        throw erro;
      }

      throw new ErroDeImportacao(
        controle.signal.aborted
          ? MOTIVOS_DA_IMPORTACAO.TEMPO_ESGOTADO
          : MOTIVOS_DA_IMPORTACAO.PAGINA_INACESSIVEL,
      );
    } finally {
      clearTimeout(relogio);
    }
  }

  /** @param {AsyncIterable<Buffer>} corpo @param {number} maximo @param {string} motivo */
  async function lerCorpo(corpo, maximo, motivo) {
    /** @type {Buffer[]} */
    const partes = [];
    let total = 0;

    for await (const parte of corpo) {
      total += parte.length;

      if (total > maximo) {
        throw new ErroDeImportacao(motivo);
      }

      partes.push(parte);
    }

    return Buffer.concat(partes);
  }

  /** `true` se o robots.txt da origem permite (ou não existe, ou não deu para ler). */
  async function robotsPermiteLer(/** @type {URL} */ url, /** @type {string} */ ip) {
    const robots = new URL('/robots.txt', url.origin);

    try {
      const texto = await pedir({ url: robots, ip }, async (resposta) => {
        if (resposta.status !== STATUS_OK) {
          resposta.cancelar();

          return null;
        }

        try {
          const corpo = await lerCorpo(
            resposta.corpo,
            BUSCA_DA_PAGINA.ROBOTS_MAXIMO_BYTES,
            MOTIVOS_DA_IMPORTACAO.PAGINA_GRANDE,
          );

          return corpo.toString('utf8');
        } catch {
          return null;
        }
      });

      return texto === null
        ? true
        : robotsPermite(texto, `${url.pathname}${url.search}`, BUSCA_DA_PAGINA.TOKEN_DO_ROBOTS);
    } catch {
      return true;
    }
  }

  return async function buscarPagina(urlPedida) {
    const inicio = agora();
    let url = validarUrl(urlPedida);

    for (let salto = 0; ; salto += 1) {
      if (agora() - inicio > BUSCA_DA_PAGINA.TIMEOUT_TOTAL_MS) {
        throw new ErroDeImportacao(MOTIVOS_DA_IMPORTACAO.TEMPO_ESGOTADO);
      }

      const ip = await ipDaUrl(url);

      if (!(await robotsPermiteLer(url, ip))) {
        throw new ErroDeImportacao(MOTIVOS_DA_IMPORTACAO.BLOQUEADA_PELO_ROBOTS);
      }

      const alvo = url;
      const resultado = await pedir({ url: alvo, ip }, async (resposta) => {
        if (BUSCA_DA_PAGINA.STATUS_REDIRECIONAMENTO.includes(resposta.status)) {
          resposta.cancelar();

          return { redirecionar: textoDoCabecalho(resposta.headers.location) };
        }

        if (resposta.status !== STATUS_OK) {
          throw new ErroDeImportacao(MOTIVOS_DA_IMPORTACAO.PAGINA_INACESSIVEL);
        }

        const codificacao = textoDoCabecalho(resposta.headers['content-encoding'])
          .trim()
          .toLowerCase();

        // Pedimos `identity`: corpo comprimido seria lido sem teto de descompressão.
        if (codificacao && codificacao !== 'identity') {
          throw new ErroDeImportacao(MOTIVOS_DA_IMPORTACAO.PAGINA_INACESSIVEL);
        }

        const { tipo, charset } = tipoECharset(textoDoCabecalho(resposta.headers['content-type']));

        if (!BUSCA_DA_PAGINA.TIPOS_ACEITOS.includes(tipo)) {
          throw new ErroDeImportacao(MOTIVOS_DA_IMPORTACAO.TIPO_NAO_ACEITO);
        }

        const declarado = Number(textoDoCabecalho(resposta.headers['content-length']));

        if (declarado > BUSCA_DA_PAGINA.CORPO_MAXIMO_BYTES) {
          throw new ErroDeImportacao(MOTIVOS_DA_IMPORTACAO.PAGINA_GRANDE);
        }

        const corpo = await lerCorpo(
          resposta.corpo,
          BUSCA_DA_PAGINA.CORPO_MAXIMO_BYTES,
          MOTIVOS_DA_IMPORTACAO.PAGINA_GRANDE,
        );

        return { pagina: { urlFinal: alvo.href, tipo, corpo, charset } };
      });

      if ('pagina' in resultado) {
        return resultado.pagina;
      }

      if (salto >= BUSCA_DA_PAGINA.REDIRECIONAMENTOS_MAXIMOS) {
        throw new ErroDeImportacao(MOTIVOS_DA_IMPORTACAO.REDIRECIONAMENTOS_DEMAIS);
      }

      try {
        url = validarUrl(new URL(resultado.redirecionar, alvo).href);
      } catch (erro) {
        const motivo = /** @type {{ motivo?: string }} */ (erro)?.motivo;

        throw new ErroDeImportacao(
          ERROS_DA_URL_NO_REDIRECIONAMENTO.has(String(motivo)) || !motivo
            ? MOTIVOS_DA_IMPORTACAO.REDIRECIONAMENTO_INVALIDO
            : motivo,
        );
      }
    }
  };
}
