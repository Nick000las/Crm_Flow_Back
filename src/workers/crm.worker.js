/**
 * @file Job agendado da fila de manutenção → o que roda e como sai no log.
 */
import { clearInterval, setInterval } from 'node:timers';

import { Worker } from 'bullmq';

import { MODULES } from '#api/modules.js';
import { processarPendencias } from '#core/anonimizacao/anonimizacao.js';
import { ANONIMIZACAO_PENDENTE } from '#core/anonimizacao/constants.js';
import { codigoDoErro } from '#core/anonimizacao/regras.js';
import { configurarArmazenamento } from '#core/armazenamento/armazenamento.js';
import { loadEnv } from '#core/config/env.js';
import { disconnectDatabase } from '#core/db/tenantClient.js';
import { limparEventosProcessados, sincronizarConsumidores } from '#core/eventos/eventos.js';
import { encerrarComErro, iniciarObservabilidade } from '#core/observabilidade/processo.js';
import { criarConexaoRedis } from '#core/queue/connection.js';
import { registrarModulos } from '#core/registry/modules.js';
import {
  CNPJ_FILA,
  IMPORT_FILA,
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
 */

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

async function main() {
  const config = loadEnv();

  await iniciarObservabilidade('worker-crm', config);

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
    console.error(`[crm-cnpj] lead ${job?.data.leadId} falhou:`, erro),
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

  const encerrar = async () => {
    clearInterval(anonimizacoes);
    await Promise.all([importacao.close(), manutencao.close(), cnpj.close()]);
    await disconnectDatabase();
  };

  // Os agendamentos e as filas deixam conexões Redis abertas, que seguram o processo de pé.
  // Depois do fechamento normal (que espera o job em andamento), sai de vez.
  const sair = () =>
    void encerrar()
      .catch((erro) => console.error(erro))
      .finally(() => process.exit(0));

  process.once('SIGINT', sair);
  process.once('SIGTERM', sair);

  console.info(
    `[crm] aguardando jobs nas filas "${IMPORT_FILA}", "${MANUTENCAO_FILA}" e "${CNPJ_FILA}"`,
  );
}

main().catch(encerrarComErro);
