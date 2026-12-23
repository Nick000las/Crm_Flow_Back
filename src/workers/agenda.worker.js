/**
 * @file Worker da agenda (`pnpm worker:agenda`): a sincronização das reservas com o Google
 * Calendar (S2-B04; sem as credenciais do Google no ambiente, essa parte não faz nada) e os
 * lembretes da agenda para os clientes (S2-B06 e S2-B07).
 */
import { clearInterval, setInterval } from 'node:timers';

import { MODULES } from '#api/modules.js';
import { loadEnv } from '#core/config/env.js';
import { disconnectDatabase } from '#core/db/tenantClient.js';
import {
  encerrarComErro,
  iniciarObservabilidade,
  relatarFalha,
} from '#core/observabilidade/processo.js';
import { registrarModulos } from '#core/registry/modules.js';
import {
  CONSUMIDOR_DO_GOOGLE,
  ESPERA_DA_SINCRONIZACAO,
} from '#modules/nucleo/agenda/google/constants.js';
import { configuracaoDoGoogle } from '#modules/nucleo/agenda/google/provedor.js';
import { processarEventosParaOGoogle } from '#modules/nucleo/agenda/google/services/consumidor.service.js';
import { processarSincronizacoes } from '#modules/nucleo/agenda/google/services/sincronizacao.service.js';
import {
  CONSUMIDOR_DOS_LEMBRETES,
  LIMITES_DOS_LEMBRETES,
} from '#modules/nucleo/atendimento/lembretes/constants.js';
import { processarEventosDosLembretes } from '#modules/nucleo/atendimento/lembretes/services/consumidor.service.js';
import { executarRodadaDeLembretes } from '#modules/nucleo/atendimento/lembretes/services/lembretes.service.js';
import {
  CONSUMIDOR_DA_LISTA_DE_ESPERA,
  LIMITES_DA_LISTA_DE_ESPERA,
} from '#modules/nucleo/atendimento/lista-de-espera/constants.js';
import { executarRodadaDaListaDeEspera } from '#modules/nucleo/atendimento/lista-de-espera/services/avisos.service.js';
import { processarEventosDaListaDeEspera } from '#modules/nucleo/atendimento/lista-de-espera/services/consumidor.service.js';

/**
 * Entrypoint do worker da agenda: processo separado do HTTP.
 *
 * - A cada 5 s, o consumidor `agenda_google` do C1 lê os `agenda.reserva_*` e marca as reservas
 *   para sincronizar (só grava no banco).
 * - A cada 15 s, a rodada da sincronização: reconcilia cada reserva marcada com o Google (só a
 *   confirmada vira evento), com espera crescente nas falhas. Falha do Google nunca toca a
 *   reserva.
 */

/** Nome e código do erro, nunca a mensagem. @param {unknown} erro */
function codigoDoErro(erro) {
  const { name, code } = /** @type {{ name?: unknown, code?: unknown }} */ (erro ?? {});

  return [name, code].filter((parte) => typeof parte === 'string' && parte).join('/') || 'erro';
}

let lendoEventos = false;
let sincronizando = false;

async function rodarConsumidor() {
  if (lendoEventos || !configuracaoDoGoogle()) {
    return;
  }

  lendoEventos = true;

  try {
    const { falhas, falhos } = await processarEventosParaOGoogle();

    if (falhas > 0 || falhos > 0) {
      console.info(`[agenda] google: ${falhas} falha(s) e ${falhos} falho(s) ao marcar reservas`);
    }
  } catch (erro) {
    relatarFalha(`[agenda] consumidor do Google falhou: ${codigoDoErro(erro)}`, erro);
  } finally {
    lendoEventos = false;
  }
}

async function rodarSincronizacao() {
  if (sincronizando) {
    return;
  }

  sincronizando = true;

  try {
    const { sincronizadas, pendentes, falhas } = await processarSincronizacoes();

    if (sincronizadas + pendentes + falhas > 0) {
      console.info(
        `[agenda] google: ${sincronizadas} sincronizada(s), ${pendentes} para tentar de novo, ${falhas} falha(s)`,
      );
    }
  } catch (erro) {
    relatarFalha(`[agenda] sincronização com o Google falhou: ${codigoDoErro(erro)}`, erro);
  } finally {
    sincronizando = false;
  }
}

let lendoEventosDosLembretes = false;
let rodandoLembretes = false;

async function rodarConsumidorDosLembretes() {
  if (lendoEventosDosLembretes) {
    return;
  }

  lendoEventosDosLembretes = true;

  try {
    const { falhas, falhos } = await processarEventosDosLembretes();

    if (falhas > 0 || falhos > 0) {
      console.info(`[agenda] lembretes: ${falhas} falha(s) e ${falhos} falho(s) nos eventos`);
    }
  } catch (erro) {
    relatarFalha(`[agenda] consumidor dos lembretes falhou: ${codigoDoErro(erro)}`, erro);
  } finally {
    lendoEventosDosLembretes = false;
  }
}

async function rodarLembretes() {
  if (rodandoLembretes) {
    return;
  }

  rodandoLembretes = true;

  try {
    const { tentados, enviados, falhas } = await executarRodadaDeLembretes();

    if (tentados + falhas > 0) {
      console.info(
        `[agenda] lembretes: ${tentados} tentado(s), ${enviados} enviado(s), ${falhas} tenant(s) com falha`,
      );
    }
  } catch (erro) {
    relatarFalha(`[agenda] rodada dos lembretes falhou: ${codigoDoErro(erro)}`, erro);
  } finally {
    rodandoLembretes = false;
  }
}

let lendoEventosDaEspera = false;
let rodandoEspera = false;

/** S3-B02: horário liberado vira vaga; reserva confirmada atende a entrada da lista de espera. */
async function rodarConsumidorDaListaDeEspera() {
  if (lendoEventosDaEspera) {
    return;
  }

  lendoEventosDaEspera = true;

  try {
    const { falhas, falhos } = await processarEventosDaListaDeEspera();

    if (falhas > 0 || falhos > 0) {
      console.info(`[agenda] lista de espera: ${falhas} falha(s) e ${falhos} falho(s) nos eventos`);
    }
  } catch (erro) {
    relatarFalha(`[agenda] consumidor da lista de espera falhou: ${codigoDoErro(erro)}`, erro);
  } finally {
    lendoEventosDaEspera = false;
  }
}

/** S3-B02: avisa o próximo lote de cada vaga aberta (janela de resposta vencida). */
async function rodarListaDeEspera() {
  if (rodandoEspera) {
    return;
  }

  rodandoEspera = true;

  try {
    const { vagas, enviados, falhas } = await executarRodadaDaListaDeEspera();

    if (vagas + falhas > 0) {
      console.info(
        `[agenda] lista de espera: ${vagas} vaga(s), ${enviados} aviso(s), ${falhas} tenant(s) com falha`,
      );
    }
  } catch (erro) {
    relatarFalha(`[agenda] rodada da lista de espera falhou: ${codigoDoErro(erro)}`, erro);
  } finally {
    rodandoEspera = false;
  }
}

async function main() {
  await iniciarObservabilidade('worker-agenda', loadEnv());

  // O consumidor lê a fonte de eventos `agenda` pelo registro dos módulos.
  registrarModulos(MODULES);

  const consumidor = setInterval(() => void rodarConsumidor(), CONSUMIDOR_DO_GOOGLE.INTERVALO_MS);
  const sincronizacao = setInterval(
    () => void rodarSincronizacao(),
    ESPERA_DA_SINCRONIZACAO.INTERVALO_MS,
  );

  const lembretes = setInterval(
    () => void rodarLembretes(),
    LIMITES_DOS_LEMBRETES.INTERVALO_DO_JOB_MS,
  );
  const eventosDosLembretes = setInterval(
    () => void rodarConsumidorDosLembretes(),
    CONSUMIDOR_DOS_LEMBRETES.INTERVALO_MS,
  );

  const eventosDaEspera = setInterval(
    () => void rodarConsumidorDaListaDeEspera(),
    CONSUMIDOR_DA_LISTA_DE_ESPERA.INTERVALO_MS,
  );
  const listaDeEspera = setInterval(
    () => void rodarListaDeEspera(),
    LIMITES_DA_LISTA_DE_ESPERA.INTERVALO_DO_JOB_MS,
  );

  const encerrar = async () => {
    clearInterval(consumidor);
    clearInterval(sincronizacao);
    clearInterval(lembretes);
    clearInterval(eventosDosLembretes);
    clearInterval(eventosDaEspera);
    clearInterval(listaDeEspera);
    await disconnectDatabase();
  };

  process.once('SIGINT', () => void encerrar());
  process.once('SIGTERM', () => void encerrar());

  console.info(
    configuracaoDoGoogle()
      ? '[agenda] worker no ar: sincronização com o Google Calendar e lembretes'
      : '[agenda] worker no ar: lembretes (Google Calendar não configurado neste ambiente)',
  );
}

main().catch(encerrarComErro);
