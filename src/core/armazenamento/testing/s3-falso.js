/**
 * @file Provedor S3 falso, em memória, com a mesma interface do real (`ProvedorDeArquivos`, `../provedores/s3.js`). Só para testes: injete com…
 */
import { Buffer } from 'node:buffer';

/**
 * Provedor S3 falso, em memória, com a mesma interface do real
 * (`ProvedorDeArquivos`, `../provedores/s3.js`). Só para testes: injete com
 * `configurarArmazenamento({ provedor })`.
 *
 * A URL de leitura leva a expiração embutida (`expira`, em ms desde a época);
 * `expirou(url)` e `ler(url)` conferem contra o relógio do fake, que o teste
 * pode trocar por `agora`.
 */

const MS_POR_SEGUNDO = 1000;
const ORIGEM_FALSA = 'https://s3-falso.test';

/**
 * @param {{ agora?: () => number }} [opcoes]
 */
export function criarProvedorFalso({ agora = () => Date.now() } = {}) {
  /** @type {Map<string, { mime: string, corpo: Buffer, tamanho: number }>} */
  const objetos = new Map();
  /** @type {Error | null} */
  let falha = null;
  const chamadas = { enviar: 0, urlDeLeitura: 0, apagar: 0 };

  const conferirFalha = () => {
    if (falha) {
      throw falha;
    }
  };

  return {
    objetos,
    chamadas,
    /** Próximas chamadas lançam este erro; `null` volta ao normal. @param {Error | null} erro */
    falharCom(erro) {
      falha = erro;
    },
    /** @param {{ chave: string, mime: string, corpo: Uint8Array, tamanho: number }} envio */
    async enviar({ chave, mime, corpo, tamanho }) {
      chamadas.enviar += 1;
      conferirFalha();
      objetos.set(chave, { mime, corpo: Buffer.from(corpo), tamanho });
    },
    /** @param {{ chave: string, ttlSegundos: number, mime: string, disposicao: string }} leitura */
    async urlDeLeitura({ chave, ttlSegundos, mime, disposicao }) {
      chamadas.urlDeLeitura += 1;
      conferirFalha();

      const url = new URL(`/${chave}`, ORIGEM_FALSA);

      url.searchParams.set('expira', String(agora() + ttlSegundos * MS_POR_SEGUNDO));
      url.searchParams.set('tipo', mime);
      url.searchParams.set('disposicao', disposicao);

      return url.toString();
    },
    /** @param {{ chave: string }} remocao */
    async apagar({ chave }) {
      chamadas.apagar += 1;
      conferirFalha();
      objetos.delete(chave);
    },
    /** @param {string} url @param {number} [instante] */
    expirou(url, instante = agora()) {
      return instante >= Number(new URL(url).searchParams.get('expira'));
    },
    /**
     * O que a URL devolveria: `null` se expirou ou o objeto não existe.
     *
     * @param {string} url
     */
    ler(url) {
      if (this.expirou(url)) {
        return null;
      }

      const { pathname, searchParams } = new URL(url);
      const objeto = objetos.get(decodeURIComponent(pathname.slice(1)));

      if (!objeto) {
        return null;
      }

      return {
        corpo: objeto.corpo,
        contentType: searchParams.get('tipo'),
        contentDisposition: searchParams.get('disposicao'),
      };
    },
  };
}
