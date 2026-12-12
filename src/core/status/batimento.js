/**
 * @file Batimento da API para a página de status (M4): o processo HTTP escreve, a cada 15 s,
 * quando bateu e o atraso do event loop; a checagem do worker lê. Sem batimento recente, a
 * API está fora; atraso acima do limiar, degradada.
 */
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { clearInterval, setInterval } from 'node:timers';

import { cacheGet, cacheSet } from '#core/cache/cache.js';

import { TEMPOS_STATUS } from './constants.js';

const CHAVE = 'status:api:batimento';
const CHAVE_SONDA = 'status:api:sonda';
const SONDA_TTL_SEGUNDOS = 60;
const NS_POR_MS = 1e6;
const RESOLUCAO_MS = 20;

/**
 * Liga o batimento neste processo (só o servidor HTTP, `server.js`).
 * Devolve a função que desliga.
 */
export function iniciarBatimento() {
  const atraso = monitorEventLoopDelay({ resolution: RESOLUCAO_MS });

  atraso.enable();

  const bater = () => {
    const atrasoMs = Math.round(atraso.max / NS_POR_MS);

    atraso.reset();

    void cacheSet(CHAVE, { em: Date.now(), atrasoMs }, TEMPOS_STATUS.BATIMENTO_TTL_SEGUNDOS).catch(
      () => {},
    );
  };

  bater();

  const timer = setInterval(bater, TEMPOS_STATUS.BATIMENTO_INTERVALO_MS);

  timer.unref?.();

  return () => {
    clearInterval(timer);
    atraso.disable();
  };
}

/** @param {Date} agora */
async function cacheResponde(agora) {
  const marca = agora.getTime();

  await cacheSet(CHAVE_SONDA, marca, SONDA_TTL_SEGUNDOS);

  return (await cacheGet(CHAVE_SONDA)) === marca;
}

/**
 * Checagem da API: ok se houve batimento nos últimos 90 s; a latência é o
 * pior atraso do event loop no intervalo.
 *
 * @param {Date} agora
 */
export async function checarBatimento(agora) {
  const batimento = /** @type {{ em: number, atrasoMs: number } | undefined} */ (
    await cacheGet(CHAVE)
  );

  if (!batimento || agora.getTime() - batimento.em > TEMPOS_STATUS.BATIMENTO_VALIDADE_MS) {
    // O cache engole falha do Redis (leitura vira miss): sem conseguir ler o
    // que acabou de escrever, a ausência do batimento não prova nada. Supõe
    // a conexão do cache sem fila offline (falha rápido); se ela esperasse,
    // o timeout de `rodarChecagem` acusaria a API por engano.
    if (!(await cacheResponde(agora))) {
      return { inconclusivo: true };
    }

    return { ok: false, latenciaMs: null, detalhe: 'sem_batimento' };
  }

  return { ok: true, latenciaMs: batimento.atrasoMs };
}
