/**
 * @file Registro das checagens da página de status (M4): uma por componente de
 * `COMPONENTES`, conferido ao carregar (falta ou sobra = erro na partida, como em
 * `#core/quadros/registro.js`) e congelado.
 */
import { performance } from 'node:perf_hooks';

import { getAdminClient } from '#core/db/tenantClient.js';
import { criarConexaoRedis } from '#core/queue/connection.js';

import { checarBatimento } from './batimento.js';
import { COMPONENTES, TIPO_CHECAGEM } from './constants.js';
import { COMPONENTE_EXTERNO, janelaDoComponente } from './sinais.js';

/**
 * Disponibilidade: `(agora) => { ok, latenciaMs, detalhe? }`.
 * Taxa de erro: `(agora) => { sucessos, erros }`.
 *
 * @typedef {(agora: Date) => Promise<{ ok: boolean, latenciaMs: number | null, detalhe?: string } | { inconclusivo: true }>} ChecagemDeDisponibilidade
 * @typedef {(agora: Date) => Promise<{ sucessos: number, erros: number }>} ChecagemDeTaxa
 * @typedef {Record<string, ChecagemDeDisponibilidade | ChecagemDeTaxa>} RegistroDeChecagens
 */

/** @template T @param {() => Promise<T>} fn */
async function cronometrar(fn) {
  const inicio = performance.now();

  await fn();

  return { ok: true, latenciaMs: Math.round(performance.now() - inicio) };
}

/** @type {import('ioredis').Redis | null} */
let redis = null;

/** Conexão própria e preguiçosa: sem `REDIS_URL` não há fila, então a checagem falha. */
function conexaoDaFila() {
  redis ??= criarConexaoRedis();

  return redis;
}

/** Fecha a conexão da checagem da fila (desligamento do worker). */
export async function encerrarChecagens() {
  await redis?.quit().catch(() => {});
  redis = null;
}

/** @param {string} componente @param {Date} agora */
const pelaTaxa = (componente) => (agora) => janelaDoComponente(componente, agora);

/**
 * Confere que o registro cobre exatamente os componentes, com o tipo certo
 * de função, e congela.
 *
 * @param {RegistroDeChecagens} registro
 * @returns {Readonly<RegistroDeChecagens>}
 */
export function validarRegistroDeChecagens(registro) {
  const chaves = COMPONENTES.map((item) => item.chave);
  const sobrando = Object.keys(registro).filter((chave) => !chaves.includes(chave));
  const faltando = chaves.filter((chave) => typeof registro[chave] !== 'function');

  if (sobrando.length > 0 || faltando.length > 0) {
    throw new Error(
      `Registro de checagens inválido (faltando: ${faltando.join(', ') || '-'}; sobrando: ${sobrando.join(', ') || '-'})`,
    );
  }

  return Object.freeze({ ...registro });
}

export const CHECAGENS = validarRegistroDeChecagens({
  api: checarBatimento,
  banco: () => cronometrar(() => getAdminClient().$queryRaw`
    SELECT
      1
  `),
  fila: () => cronometrar(() => conexaoDaFila().ping()),
  [COMPONENTE_EXTERNO.WHATSAPP]: pelaTaxa(COMPONENTE_EXTERNO.WHATSAPP),
  [COMPONENTE_EXTERNO.IA]: pelaTaxa(COMPONENTE_EXTERNO.IA),
});

/** @param {string} chave */
export const tipoDoComponente = (chave) =>
  COMPONENTES.find((item) => item.chave === chave)?.tipo ?? TIPO_CHECAGEM.DISPONIBILIDADE;
