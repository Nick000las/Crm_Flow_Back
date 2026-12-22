/**
 * @file Job agendado da fila de manutenção → o que roda e como sai no log.
 */
import { clearInterval, setInterval } from 'node:timers';

import { Worker } from 'bullmq';

import { MODULES } from '#api/modules.js';
import { purgarAcessosAntigos } from '#core/acessos/acessos.js';
import { processarPendencias } from '#core/anonimizacao/anonimizacao.js';
import { ANONIMIZACAO_PENDENTE } from '#core/anonimizacao/constants.js';
import { codigoDoErro } from '#core/anonimizacao/regras.js';
import { configurarArmazenamento } from '#core/armazenamento/armazenamento.js';
import { loadEnv } from '#core/config/env.js';
import { disconnectDatabase } from '#core/db/tenantClient.js';
import { FILA_EMAIL } from '#core/email/constants.js';
import { processarFilaDeEmails, purgarEmailsAntigos } from '#core/email/fila.js';
import { limparEventosProcessados, sincronizarConsumidores } from '#core/eventos/eventos.js';
import { criarConexaoRedis } from '#core/queue/connection.js';
import { registrarModulos } from '#core/registry/modules.js';
import { avisarManutencoesIniciadas } from '#core/status/avisos.js';
import { encerrarChecagens } from '#core/status/checagens.js';
import { TEMPOS_STATUS } from '#core/status/constants.js';
import { executarChecagens, purgarChecagens } from '#core/status/status.js';
import { avisarFimDoTrial } from '#core/tenant/avisos-da-conta.js';
import { AVISOS_DA_CONTA } from '#core/tenant/constants.js';
import {
  CNPJ_FILA,
  EMAILS_ENTRADA,
  IMPORT_FILA,
  LEMBRETES,
  LIMPEZA_EVENTOS,
  MANUTENCAO_FILA,
  NOTIFICACAO_ESFRIANDO,
  PURGA_LIXEIRA,
  SNAPSHOT_FORECAST,
} from '#modules/nucleo/crm/constants.js';
import {
  agendarPurgaDaLixeira,
  purgarLixeiras,
} from '#modules/nucleo/crm/services/arquivo.service.js';
import {
  opcoesDoWorkerCnpj,
  processarEnriquecimento,
} from '#modules/nucleo/crm/services/cnpj-enriquecimento.service.js';
import {
  manterEmails,
  processarEntradas,
} from '#modules/nucleo/crm/services/emails-entrada.service.js';
import { agendarLimpezaDeEventos } from '#modules/nucleo/crm/services/eventos-fonte.service.js';
import {
  agendarSnapshotsDoForecast,
  executarSnapshotsDoForecast,
} from '#modules/nucleo/crm/services/forecast-snapshot.service.js';
import { processarImportacao } from '#modules/nucleo/crm/services/import.service.js';
import {
  agendarResumoDeEsfriando,
  notificarLeadsEsfriando,
} from '#modules/nucleo/crm/services/inatividade.service.js';
import { processarLembretes } from '#modules/nucleo/crm/services/lembretes.service.js';
import { MANUTENCAO_FINANCEIRO } from '#modules/nucleo/financeiro/constants.js';
import { executarManutencao } from '#modules/nucleo/financeiro/services/manutencao.service.js';

/**
 * Entrypoint do worker do CRM — processo separado do HTTP
 * (`pnpm worker:crm`), mesmo papel de um controller: recebe o evento da
 * fila e delega pro service. Três filas:
 *
 * - `crm-import`: importação de planilha
 *   (docs/produto/crm-busca-e-dados-em-massa.md). Um job por vez:
 *   cada import já é sequencial por linha, e concorrência aqui só
 *   disputaria o pool do Neon com o servidor HTTP.
 * - `crm-manutencao`: jobs agendados ao subir, despachados pelo nome — a
 *   purga diária da lixeira (M5, docs/produto/crm-historico-arquivo-e-lgpd.md) e o
 *   resumo de leads esfriando, de hora em hora (M9), o snapshot semanal
 *   do forecast, também de hora em hora (FC3), e a limpeza diária do outbox
 *   de eventos (B1, `#core/eventos`), que lê as fontes pelos módulos
 *   registrados.
 * - `crm-cnpj`: enriquecimento automático por CNPJ (M11b), com rate limit
 *   do provedor; erro transitório volta pra fila com espera crescente.
 *
 * Fora das filas, a cada minuto (e ao subir): as pendências de anonimização
 * dos outros módulos (C4, `#core/anonimizacao`), uma rodada por vez. O
 * gancho de cada módulo roda aqui, por isso o processo registra os módulos e
 * configura o armazenamento (a mídia do atendimento sai pelo provedor).
 *
 * Também a cada minuto, a checagem da página de status (M4, `#core/status`:
 * uma linha por componente e minuto, então duas instâncias não duplicam); e
 * de hora em hora, a purga do log de acessos (6 meses) e das checagens
 * antigas.
 *
 * A cada 15 segundos, os e-mails do lead (M6.4): busca no provedor o que o
 * webhook avisou e cuida do que ficou pela metade ou venceu.
 *
 * De hora em hora (e ao subir), o job do financeiro (M7.1): as próximas
 * ocorrências das recorrências, a purga da lixeira (30 dias) e a troca da
 * pessoa mesclada no CRM. Idempotente, então duas instâncias não duplicam.
 */

const FAILURE_EXIT_CODE = 1;

/** Job agendado da fila de manutenção → o que roda e como sai no log. */
const JOBS_DE_MANUTENCAO = Object.freeze({
  [PURGA_LIXEIRA.JOB]: {
    executar: () => purgarLixeiras(),
    resumir: (relatorio) =>
      `purga: ${relatorio.apagados} lead(s) em ${relatorio.tenants} tenant(s)`,
  },
  [NOTIFICACAO_ESFRIANDO.JOB]: {
    executar: () => notificarLeadsEsfriando(),
    resumir: (relatorio) =>
      `esfriando: ${relatorio.notificacoes} notificação(ões) em ${relatorio.tenants} tenant(s)`,
  },
  [SNAPSHOT_FORECAST.JOB]: {
    executar: () => executarSnapshotsDoForecast(),
    resumir: (relatorio) =>
      `snapshot do forecast: ${relatorio.gravados} gravado(s), ${relatorio.pulados} pulado(s) em ${relatorio.tenants} tenant(s)`,
  },
  [LIMPEZA_EVENTOS.JOB]: {
    executar: () => limparEventosProcessados(),
    resumir: (relatorio) =>
      `limpeza de eventos: ${relatorio.apagados} apagado(s) em ${relatorio.tenants} tenant(s)`,
  },
});

/** A rodada do job do financeiro em curso (uma por vez); o encerramento espera por ela. */
let rodadaFinanceiro = null;

function manterFinanceiro() {
  if (rodadaFinanceiro) {
    return rodadaFinanceiro;
  }

  rodadaFinanceiro = (async () => {
    try {
      const relatorio = await executarManutencao();

      console.info(
        `[financeiro] ${relatorio.geradas} ocorrência(s) criada(s), ${relatorio.apagados} lançamento(s) purgado(s), ${relatorio.pessoas} vínculo(s) atualizado(s) em ${relatorio.tenants} tenant(s)`,
      );

      for (const falha of relatorio.falhas) {
        console.error(`[financeiro] falhou no tenant ${falha.tenantId}: ${falha.erro}`);
      }
    } catch (erro) {
      console.error('[financeiro] rodada falhou:', erro);
    } finally {
      rodadaFinanceiro = null;
    }
  })();

  return rodadaFinanceiro;
}

/** Uma rodada das pendências de anonimização por vez neste processo. */
let anonimizando = false;

async function processarAnonimizacoes() {
  if (anonimizando) {
    return;
  }

  anonimizando = true;

  try {
    const relatorio = await processarPendencias();

    if (relatorio.tentadas > 0) {
      console.info(
        `[anonimizacao] ${relatorio.concluidas} de ${relatorio.tentadas} pendência(s) concluída(s), ${relatorio.avisos} aviso(s)`,
      );
    }

    for (const falha of relatorio.falhas) {
      console.error(`[anonimizacao] falhou no tenant ${falha.tenantId}: ${falha.erro}`);
    }
  } catch (erro) {
    console.error('[anonimizacao] rodada das pendências falhou:', codigoDoErro(erro));
  } finally {
    anonimizando = false;
  }
}

/** Uma checagem de status por vez neste processo. */
let checando = false;

async function checarStatus() {
  if (checando) {
    return;
  }

  checando = true;

  try {
    await executarChecagens();
  } catch (erro) {
    console.error('[status] checagem falhou:', /** @type {Error} */ (erro).message);
  } finally {
    checando = false;
  }
}

/** Uma rodada da fila de e-mails da plataforma por vez neste processo (M6). */
let enviandoEmails = false;

/** @param {ReturnType<typeof loadEnv>} config */
async function enviarEmailsDaPlataforma(config) {
  if (enviandoEmails) {
    return;
  }

  enviandoEmails = true;

  try {
    // A manutenção que entrou na janela vira aviso antes da rodada de envio.
    await avisarManutencoesIniciadas();

    const { enviados, falhas } = await processarFilaDeEmails({ config });

    if (enviados + falhas > 0) {
      console.info(`[email] ${enviados} enviado(s), ${falhas} falha(s)`);
    }
  } catch (erro) {
    console.error('[email] rodada da fila falhou:', /** @type {Error} */ (erro).message);
  } finally {
    enviandoEmails = false;
  }
}

async function avisarTrials() {
  try {
    const { enfileirados } = await avisarFimDoTrial();

    if (enfileirados > 0) {
      console.info(`[trial] ${enfileirados} aviso(s) de fim do trial enfileirado(s)`);
    }
  } catch (erro) {
    console.error('[trial] aviso de fim do trial falhou:', /** @type {Error} */ (erro).message);
  }
}

/** Uma rodada de lembretes de tarefas do CRM por vez neste processo (M6.2). */
/** @type {Promise<void> | null} */
let rodadaLembretes = null;

/** @param {ReturnType<typeof loadEnv>} config */
function enviarLembretesDoCrm(config) {
  if (rodadaLembretes) {
    return rodadaLembretes;
  }

  rodadaLembretes = (async () => {
    try {
      const relatorio = await processarLembretes({ config });

      if (relatorio.enviados + relatorio.falhas + relatorio.ignorados > 0) {
        console.info(
          `[lembretes] ${relatorio.enviados} enviado(s), ${relatorio.falhas} falha(s), ${relatorio.ignorados} ignorado(s)`,
        );
      }

      for (const falha of relatorio.erros) {
        console.error(`[lembretes] falhou no tenant ${falha.tenantId}: ${falha.erro}`);
      }
    } catch (erro) {
      console.error('[lembretes] rodada falhou:', /** @type {Error} */ (erro).message);
    } finally {
      rodadaLembretes = null;
    }
  })();

  return rodadaLembretes;
}

/** Uma rodada dos e-mails do lead por vez neste processo (M6.4). */
/** @type {Promise<void> | null} */
let rodadaEmailsDoLead = null;

/** @param {ReturnType<typeof loadEnv>} config */
function cuidarDosEmailsDoLead(config) {
  if (rodadaEmailsDoLead) {
    return rodadaEmailsDoLead;
  }

  rodadaEmailsDoLead = (async () => {
    try {
      const { processados, falhas } = await processarEntradas({ config });

      if (processados + falhas > 0) {
        console.info(`[emails] ${processados} recebido(s), ${falhas} falha(s)`);
      }

      for (const falha of (await manterEmails({ config })).falhas) {
        console.error(`[emails] manutenção falhou no tenant ${falha.tenantId}: ${falha.erro}`);
      }
    } catch (erro) {
      console.error('[emails] rodada falhou:', codigoDoErro(erro));
    } finally {
      rodadaEmailsDoLead = null;
    }
  })();

  return rodadaEmailsDoLead;
}

async function purgarRegistrosDaPlataforma() {
  try {
    const [acessos, checagens, emails] = await Promise.all([
      purgarAcessosAntigos(),
      purgarChecagens(),
      purgarEmailsAntigos(),
    ]);

    if (acessos + checagens + emails > 0) {
      console.info(
        `[plataforma] purga: ${acessos} acesso(s), ${checagens} checagem(ns), ${emails} e-mail(s)`,
      );
    }
  } catch (erro) {
    console.error('[plataforma] purga falhou:', /** @type {Error} */ (erro).message);
  }
}

async function main() {
  const config = loadEnv();

  // A limpeza de eventos lê cada fonte pelo módulo dono (`Module.fonteDeEventos`),
  // e as pendências de anonimização chamam o gancho de cada módulo.
  registrarModulos(MODULES);
  // Provedor de arquivos (C5) pelas `STORAGE_*`: o gancho de anonimização do
  // atendimento apaga a mídia por ele.
  configurarArmazenamento({ config });
  // Os consumidores do atendimento entram no B4/B6; hoje não há nenhum neste processo.
  await sincronizarConsumidores();

  const conexao = () => criarConexaoRedis({ paraWorker: true, redisUrl: config.REDIS_URL });

  const importacao = new Worker(
    IMPORT_FILA,
    (job) => processarImportacao(job.data.tenantId, job.data.jobId),
    { connection: conexao(), concurrency: 1 },
  );

  importacao.on('completed', (job) => console.info(`[crm-import] job ${job.data.jobId} concluído`));

  importacao.on('failed', (job, erro) =>
    console.error(`[crm-import] job ${job?.data.jobId} falhou:`, erro),
  );

  importacao.on('error', (erro) => console.error('[crm-import] erro de conexão:', erro));

  const manutencao = new Worker(
    MANUTENCAO_FILA,
    (job) => JOBS_DE_MANUTENCAO[job.name]?.executar(),
    {
      connection: conexao(),
      concurrency: 1,
    },
  );

  manutencao.on('completed', (job, relatorio) => {
    const tipo = JOBS_DE_MANUTENCAO[job.name];

    if (!tipo || !relatorio) {
      return;
    }

    console.info(`[crm-manutencao] ${tipo.resumir(relatorio)}`);

    for (const falha of relatorio.falhas) {
      console.error(
        `[crm-manutencao] ${job.name} falhou no tenant ${falha.tenantId}: ${falha.erro}`,
      );
    }
  });

  manutencao.on('failed', (job, erro) =>
    console.error(`[crm-manutencao] ${job?.name} falhou:`, erro),
  );

  manutencao.on('error', (erro) => console.error('[crm-manutencao] erro de conexão:', erro));

  // O limiter vale pra fila inteira — uma fila por provedor de CNPJ.
  const cnpj = new Worker(CNPJ_FILA, (job) => processarEnriquecimento(job.data), {
    connection: conexao(),
    ...opcoesDoWorkerCnpj(config),
  });

  cnpj.on('completed', (job, relatorio) => {
    if (relatorio?.resultado === 'enriquecido') {
      console.info(`[crm-cnpj] lead ${job.data.leadId}: ${relatorio.campos.join(', ')}`);
    }
  });

  cnpj.on('failed', (job, erro) =>
    console.error(`[crm-cnpj] lead ${job?.data.leadId} falhou:`, erro.message),
  );

  cnpj.on('error', (erro) => console.error('[crm-cnpj] erro de conexão:', erro));

  await agendarPurgaDaLixeira(config.REDIS_URL);
  await agendarResumoDeEsfriando(config.REDIS_URL);
  await agendarSnapshotsDoForecast(config.REDIS_URL);
  await agendarLimpezaDeEventos(config.REDIS_URL);

  const anonimizacoes = setInterval(
    () => void processarAnonimizacoes(),
    ANONIMIZACAO_PENDENTE.INTERVALO_DO_JOB_MS,
  );

  void processarAnonimizacoes();

  const status = setInterval(() => void checarStatus(), TEMPOS_STATUS.INTERVALO_CHECAGEM_MS);
  const purgas = setInterval(
    () => void purgarRegistrosDaPlataforma(),
    TEMPOS_STATUS.INTERVALO_PURGA_MS,
  );

  const emails = setInterval(
    () => void enviarEmailsDaPlataforma(config),
    FILA_EMAIL.INTERVALO_DO_JOB_MS,
  );
  const trials = setInterval(() => void avisarTrials(), AVISOS_DA_CONTA.INTERVALO_DO_JOB_MS);
  const lembretes = setInterval(
    () => void enviarLembretesDoCrm(config),
    LEMBRETES.INTERVALO_DO_JOB_MS,
  );
  const emailsDoLead = setInterval(
    () => void cuidarDosEmailsDoLead(config),
    EMAILS_ENTRADA.INTERVALO_DO_JOB_MS,
  );
  const financeiro = setInterval(
    () => void manterFinanceiro(),
    MANUTENCAO_FINANCEIRO.INTERVALO_DO_JOB_MS,
  );

  void checarStatus();
  void purgarRegistrosDaPlataforma();
  void enviarEmailsDaPlataforma(config);
  void avisarTrials();
  void enviarLembretesDoCrm(config);
  void cuidarDosEmailsDoLead(config);
  void manterFinanceiro();

  const encerrar = async () => {
    clearInterval(anonimizacoes);
    clearInterval(status);
    clearInterval(purgas);
    clearInterval(emails);
    clearInterval(trials);
    clearInterval(lembretes);
    clearInterval(emailsDoLead);
    clearInterval(financeiro);
    await rodadaLembretes;
    await rodadaEmailsDoLead;
    await rodadaFinanceiro;
    await encerrarChecagens();
    await Promise.all([importacao.close(), manutencao.close(), cnpj.close()]);
    await disconnectDatabase();
  };

  process.once('SIGINT', () => void encerrar());
  process.once('SIGTERM', () => void encerrar());

  console.info(
    `[crm] aguardando jobs nas filas "${IMPORT_FILA}", "${MANUTENCAO_FILA}" e "${CNPJ_FILA}"`,
  );
}

main().catch((erro) => {
  console.error(erro);
  process.exit(FAILURE_EXIT_CODE);
});
