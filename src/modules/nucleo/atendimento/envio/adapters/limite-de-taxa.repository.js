/**
 * @file ADAPTER: limite de envio por número no Redis (S1-A03, OPS-01): janela fixa por canal e a
 * pausa que a Meta pede (429 com Retry-After).
 */
import { LIMITE_POR_NUMERO } from '../constants.js';

/**
 * Compartilhado entre os workers (todas as instâncias contam na mesma
 * chave). As chaves levam só o id do canal; nada do cliente.
 *
 * - `reservar(canalId)`: conta um envio na janela do número. Devolve `0` se
 *   pode enviar agora, ou quantos ms esperar (fim da janela ou da pausa).
 * - `pausar(canalId, ms)`: o número inteiro espera (a Meta respondeu com
 *   limite de taxa e disse quanto esperar).
 *
 * @typedef {object} LimiteDeTaxa
 * @property {(canalId: string) => Promise<number>} reservar
 * @property {(canalId: string, esperaMs: number) => Promise<void>} pausar
 *
 * @typedef {{ multi: () => any, set: (...args: any[]) => Promise<unknown> }} RedisDoLimite
 *   o subconjunto do `ioredis` usado aqui
 */

/**
 * @param {RedisDoLimite} redis
 * @param {{ mensagens?: number, janelaMs?: number }} [opcoes]
 * @returns {LimiteDeTaxa}
 */
export function criarLimiteDeTaxa(redis, opcoes = {}) {
  const { mensagens = LIMITE_POR_NUMERO.MENSAGENS, janelaMs = LIMITE_POR_NUMERO.JANELA_MS } =
    opcoes;

  return {
    async reservar(canalId) {
      const janela = `${LIMITE_POR_NUMERO.CHAVE_DA_JANELA}${canalId}`;
      const pausa = `${LIMITE_POR_NUMERO.CHAVE_DA_PAUSA}${canalId}`;

      // SET NX PX abre a janela com validade; INCR mantém a validade.
      const respostas = await redis
        .multi()
        .pttl(pausa)
        .set(janela, 0, 'PX', janelaMs, 'NX')
        .incr(janela)
        .pttl(janela)
        .exec();

      const [[, restanteDaPausa], , [, contagem], [, restanteDaJanela]] = respostas;

      if (Number(restanteDaPausa) > 0) {
        return Number(restanteDaPausa);
      }

      if (Number(contagem) > mensagens) {
        // Sem validade (não deveria acontecer): espera uma janela inteira.
        return Number(restanteDaJanela) > 0 ? Number(restanteDaJanela) : janelaMs;
      }

      return 0;
    },

    async pausar(canalId, esperaMs) {
      if (!(esperaMs > 0)) {
        return;
      }

      await redis.set(
        `${LIMITE_POR_NUMERO.CHAVE_DA_PAUSA}${canalId}`,
        1,
        'PX',
        Math.ceil(esperaMs),
      );
    },
  };
}
