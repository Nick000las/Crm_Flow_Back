/**
 * @file Job da fila de envio (S1-A03, OPS-01): respeita o limite por número, chama
 * `processarEnvio`, repete só o `transitorio` com espera crescente e aplica o prazo do `incerto`.
 */
import { DelayedError, UnrecoverableError } from 'bullmq';

import { tenantLiberado } from '#core/tenant/status-acesso.js';
import { TIPOS_DE_AVISO } from '#modules/nucleo/atendimento/inbox/tempo-real.publico.js';
import { avisarSemFalhar } from '#modules/nucleo/atendimento/services/avisar-conversa.service.js';

import {
  falharEnvioPendente,
  lerEnvioDaFila,
  marcarResultadoIncerto,
} from '../adapters/envio.repository.js';
import { criarLimiteDeTaxa } from '../adapters/limite-de-taxa.repository.js';
import {
  CODIGOS_DA_FILA,
  ESTADOS_DO_ENVIO,
  FILA_DE_ENVIO,
  PRAZO_DO_INCERTO_MS,
} from '../constants.js';
import { processarEnvio } from './envio.service.js';

/**
 * Regra de idempotência do C9, do lado da fila:
 *
 * - O job leva só `{ tenantId, mensagemId }` e lê o estado gravado antes de
 *   tudo. `external_id` ou `enviado` → termina sem chamar nada; `falhou` →
 *   termina; `enviando` → regra do incerto; só `pendente` segue.
 * - Ordem na conversa (S1-A04): se há saída mais antiga da mesma conversa
 *   `pendente` ou `enviando`, o job é adiado 1 s (sem gastar tentativa) e
 *   confere de novo. Anterior `enviado` ou `falhou` libera a seguinte;
 *   `enviando` preso solta no máximo em 2 min (prazo do incerto) e `pendente`
 *   perdida (job sumiu) deixa de segurar depois de 30 min.
 * - O limite por número é reservado antes da posse: sem vaga, o job é
 *   adiado (`DelayedError`, não gasta tentativa) e a mensagem continua
 *   `pendente`.
 * - A posse (`pendente` → `enviando`) é do `processarEnvio`: duas execuções
 *   do mesmo job nunca chamam o adaptador duas vezes.
 * - `transitorio`: lança `ErroTransitorioDoEnvio` e o BullMQ repete com a
 *   espera de `esperaDoEnvio` (crescente, ou o `tentarAposMs` do canal). Na
 *   última tentativa, `falhou` com o código e `tentativas_esgotadas`.
 * - `definitivo`: `falhou` (gravado pelo serviço) e `UnrecoverableError`.
 * - `incerto`: fica `enviando` e o job volta quando o prazo (2 min desde a
 *   posse) vencer. Se o webhook resolveu pela `referencia`, termina; senão,
 *   `falhou` com `resultado_incerto`. Nunca reenvia sozinho.
 * - Erro que não é do canal (banco fora, bug) relança e o BullMQ repete;
 *   a execução seguinte decide pelo estado gravado.
 *
 * Log: tenant, mensagem e código. Nunca destinatário nem texto.
 *
 * @typedef {import('../adapters/limite-de-taxa.repository.js').LimiteDeTaxa} LimiteDeTaxa
 *
 * @typedef {object} JobDeEnvio  o subconjunto do `Job` do BullMQ usado aqui
 * @property {{ tenantId: string, mensagemId: string }} data
 * @property {number} attemptsMade
 * @property {{ attempts?: number }} opts
 * @property {(timestamp: number, token?: string) => Promise<void>} moveToDelayed
 *
 * @typedef {object} RelatorioDoEnvio
 * @property {'enviado' | 'falhou' | 'ausente' | 'resolvido'} resultado
 */

const PREFIXO_DO_LOG = '[atendimento:envio]';

/** Falha que o BullMQ deve repetir (classe `transitorio` do C9). */
export class ErroTransitorioDoEnvio extends Error {
  /**
   * @param {string} codigo  código do C9
   * @param {number} [tentarAposMs]
   */
  constructor(codigo, tentarAposMs) {
    super(codigo);
    this.name = 'ErroTransitorioDoEnvio';
    this.code = codigo;

    if (tentarAposMs !== undefined) {
      this.tentarAposMs = tentarAposMs;
    }
  }
}

/**
 * Falha que não se repete; leva o código do C9 (o log do worker lê `code`).
 *
 * @param {string} codigo
 */
function falhaFinal(codigo) {
  return Object.assign(new UnrecoverableError(codigo), { code: codigo });
}

/**
 * Espera antes da próxima tentativa (`settings.backoffStrategy` do worker):
 * 2 s, 4 s, 8 s… até 5 min; se o canal pediu mais (`tentarAposMs`), vale o
 * que ele pediu.
 *
 * @param {number} tentativasFeitas
 * @param {string} [_tipo]
 * @param {Error & { tentarAposMs?: number }} [erro]
 * @returns {number}
 */
export function esperaDoEnvio(tentativasFeitas, _tipo, erro) {
  const expoente = Math.max(0, tentativasFeitas - 1);
  const crescente = Math.min(
    FILA_DE_ENVIO.ESPERA_INICIAL_MS * FILA_DE_ENVIO.FATOR_DA_ESPERA ** expoente,
    FILA_DE_ENVIO.ESPERA_MAXIMA_MS,
  );
  const pedida = erro?.tentarAposMs;

  return Number.isFinite(pedida) && /** @type {number} */ (pedida) > crescente
    ? Math.ceil(/** @type {number} */ (pedida))
    : crescente;
}

/**
 * O limite por número no Redis do worker.
 *
 * @param {import('../adapters/limite-de-taxa.repository.js').RedisDoLimite} redis
 * @returns {LimiteDeTaxa}
 */
export function limiteDeTaxaNoRedis(redis) {
  return criarLimiteDeTaxa(redis);
}

/** É a última tentativa do job? @param {JobDeEnvio} job */
function ultimaTentativa(job) {
  return job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
}

/**
 * Devolve o job à fila daqui a `esperaMs`, sem gastar tentativa.
 *
 * @param {JobDeEnvio} job
 * @param {string | undefined} token
 * @param {number} esperaMs
 * @returns {Promise<never>}
 */
async function adiar(job, token, esperaMs) {
  await job.moveToDelayed(Date.now() + Math.ceil(esperaMs), token);

  throw new DelayedError();
}

/**
 * Mensagem `enviando` sem `external_id`: espera o prazo e então marca
 * `resultado_incerto` (se o webhook não resolveu antes).
 *
 * @param {JobDeEnvio} job
 * @param {string | undefined} token
 * @param {import('../adapters/envio.repository.js').EnvioDaFila} envio
 * @returns {Promise<RelatorioDoEnvio>}
 */
async function resolverIncerto(job, token, envio) {
  const { tenantId, mensagemId } = job.data;

  if (envio.restanteDoPrazoMs > 0) {
    return adiar(job, token, envio.restanteDoPrazoMs);
  }

  const marcou = await marcarResultadoIncerto(tenantId, mensagemId, {
    erroCodigo: CODIGOS_DA_FILA.RESULTADO_INCERTO,
    prazoDoIncertoMs: PRAZO_DO_INCERTO_MS,
  });

  if (!marcou) {
    // O webhook achou a mensagem pela `referencia` (ou outro passo a resolveu).
    return { resultado: 'resolvido' };
  }

  await avisarSemFalhar(tenantId, envio.conversaId, TIPOS_DE_AVISO.STATUS, { mensagemId });

  console.warn(
    `${PREFIXO_DO_LOG} mensagem ${mensagemId} (tenant ${tenantId}): ${CODIGOS_DA_FILA.RESULTADO_INCERTO}`,
  );

  throw falhaFinal(CODIGOS_DA_FILA.RESULTADO_INCERTO);
}

/**
 * A mensagem pendente de um tenant bloqueado vira `falhou` (M1), com aviso à conversa.
 *
 * @param {string} tenantId
 * @param {string} mensagemId
 * @param {string} conversaId
 * @returns {Promise<RelatorioDoEnvio>}
 */
async function falharPorTenantBloqueado(tenantId, mensagemId, conversaId) {
  const falhou = await falharEnvioPendente(tenantId, mensagemId, {
    erroCodigo: CODIGOS_DA_FILA.TENANT_BLOQUEADO,
    erroExterno: null,
  });

  if (falhou) {
    await avisarSemFalhar(tenantId, conversaId, TIPOS_DE_AVISO.STATUS, { mensagemId });
  }

  console.warn(
    `${PREFIXO_DO_LOG} mensagem ${mensagemId} (tenant ${tenantId}): ${CODIGOS_DA_FILA.TENANT_BLOQUEADO}`,
  );

  return { resultado: 'falhou' };
}

/**
 * Falha transitória: pausa o número se a Meta pediu, e repete (ou desiste na
 * última tentativa).
 *
 * @param {JobDeEnvio} job
 * @param {LimiteDeTaxa} limite
 * @param {string} canalId
 * @param {import('./envio.service.js').ResultadoDoEnvio} resultado
 * @returns {Promise<never>}
 */
async function repetirTransitorio(job, limite, canalId, resultado) {
  const { tenantId, mensagemId } = job.data;
  const codigo = resultado.codigoTransitorio ?? CODIGOS_DA_FILA.REDE;

  if (codigo === CODIGOS_DA_FILA.LIMITE_TAXA && resultado.tentarAposMs !== undefined) {
    await limite.pausar(canalId, resultado.tentarAposMs);
  }

  if (!ultimaTentativa(job)) {
    throw new ErroTransitorioDoEnvio(codigo, resultado.tentarAposMs);
  }

  const falhou = await falharEnvioPendente(tenantId, mensagemId, {
    erroCodigo: codigo,
    erroExterno: CODIGOS_DA_FILA.TENTATIVAS_ESGOTADAS,
  });

  if (falhou) {
    await avisarSemFalhar(tenantId, resultado.conversaId, TIPOS_DE_AVISO.STATUS, { mensagemId });
  }

  console.warn(
    `${PREFIXO_DO_LOG} mensagem ${mensagemId} (tenant ${tenantId}): ${codigo} ${CODIGOS_DA_FILA.TENTATIVAS_ESGOTADAS}`,
  );

  throw falhaFinal(codigo);
}

/**
 * O processador do worker (`new Worker(FILA_DE_ENVIO.NOME, processador)`).
 *
 * @param {{ limite: LimiteDeTaxa }} dependencias
 * @returns {(job: JobDeEnvio, token?: string) => Promise<RelatorioDoEnvio>}
 */
export function criarProcessadorDoEnvio({ limite }) {
  return async function processarJobDeEnvio(job, token) {
    const { tenantId, mensagemId } = job.data;
    const envio = await lerEnvioDaFila(
      tenantId,
      mensagemId,
      PRAZO_DO_INCERTO_MS,
      FILA_DE_ENVIO.IDADE_MAXIMA_DA_ANTERIOR_MS,
    );

    if (!envio) {
      return { resultado: 'ausente' };
    }

    if (envio.externalId || envio.envioEstado === ESTADOS_DO_ENVIO.ENVIADO) {
      return { resultado: 'enviado' };
    }

    if (envio.envioEstado === ESTADOS_DO_ENVIO.ENVIANDO) {
      return resolverIncerto(job, token, envio);
    }

    if (envio.envioEstado !== ESTADOS_DO_ENVIO.PENDENTE) {
      return { resultado: 'falhou' };
    }

    // M1: tenant suspenso ou cancelado não envia, nem o que já estava na fila. Falha
    // definitiva: depois de reativar, o atendente reenvia se quiser.
    if (!(await tenantLiberado(tenantId))) {
      return falharPorTenantBloqueado(tenantId, mensagemId, envio.conversaId);
    }

    // Ordem na conversa (S1-A04): a anterior ainda em andamento segura esta. Antes do limite, para
    // não gastar vaga do número; o adiamento não gasta tentativa.
    if (envio.anteriorAberta) {
      return adiar(job, token, FILA_DE_ENVIO.ESPERA_DA_ANTERIOR_MS);
    }

    const espera = await limite.reservar(envio.canalId);

    if (espera > 0) {
      return adiar(job, token, espera);
    }

    const resultado = await processarEnvio({ tenantId, mensagemId });

    switch (resultado.envioEstado) {
      case ESTADOS_DO_ENVIO.ENVIADO:
        return { resultado: 'enviado' };
      case ESTADOS_DO_ENVIO.FALHOU:
        throw falhaFinal(resultado.erroCodigo ?? ESTADOS_DO_ENVIO.FALHOU);
      case ESTADOS_DO_ENVIO.ENVIANDO:
        // `incerto` (ou outra execução com a posse): volta no fim do prazo.
        return adiar(job, token, PRAZO_DO_INCERTO_MS);
      case ESTADOS_DO_ENVIO.PENDENTE:
        return repetirTransitorio(job, limite, envio.canalId, resultado);
      default:
        return { resultado: 'ausente' };
    }
  };
}
