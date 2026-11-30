import { clearInterval, setInterval } from 'node:timers';
import { Worker } from 'bullmq';
import { MODULES } from '#api/modules.js';
import {
  configurarArmazenamento,
  reprocessarExclusoesPendentes,
} from '#core/armazenamento/armazenamento.js';
import { EXCLUSAO_PENDENTE } from '#core/armazenamento/constants.js';
import { loadEnv } from '#core/config/env.js';
import { disconnectDatabase } from '#core/db/tenantClient.js';
import { criarConexaoRedis } from '#core/queue/connection.js';
import { registrarModulos } from '#core/registry/modules.js';
import { FILA_DE_ENTRADA, FILA_DE_MIDIA } from '#modules/nucleo/atendimento/constants.js';
import { processarEntrada } from '#modules/nucleo/atendimento/services/entrada.service.js';
import { baixarMidia } from '#modules/nucleo/atendimento/services/midia.service.js';
import { encerrarFilasDoAtendimento } from '#modules/nucleo/atendimento/services/webhook.service.js';

/**
 * Entrypoint do worker do Atendimento: processo separado do HTTP
 * (`pnpm worker:atendimento`).
 *
 * - `atendimento-entrada`: o que o webhook do WhatsApp recebeu (C8, B6), um
 *   `changes[].value` da Meta por job. Idempotente pelo id da mensagem.
 * - `atendimento-midia`: download da mídia das mensagens recebidas, com
 *   `atendimento.midia` ligada.
 * - A cada intervalo, tenta de novo apagar no provedor os arquivos com
 *   exclusão pendente (C5).
 *
 * Log só com ids e códigos de erro: nunca o conteúdo do job (o `value` da
 * Meta tem telefone, nome e texto).
 */

const FAILURE_EXIT_CODE = 1;

/** Uma rodada por vez nesta instância; entre instâncias, apagar de novo é inofensivo. */
let rodando = false;

async function reprocessarExclusoes() {
  if (rodando) return;
  rodando = true;
  try {
    const { tentados, concluidos } = await reprocessarExclusoesPendentes();
    if (tentados > 0) {
      console.info(`[atendimento] exclusões pendentes: ${concluidos} de ${tentados} concluída(s)`);
    }
  } catch (erro) {
    console.error('[atendimento] reprocessar exclusões pendentes falhou:', codigoDoErro(erro));
  } finally {
    rodando = false;
  }
}

/** Nome e código do erro, nunca a mensagem (pode ter dado do job). @param {unknown} erro */
function codigoDoErro(erro) {
  const { name, code } = /** @type {{ name?: unknown, code?: unknown }} */ (erro ?? {});
  return [name, code].filter((parte) => typeof parte === 'string' && parte).join('/') || 'erro';
}

/** É a última tentativa do job? @param {import('bullmq').Job} job */
function ultimaTentativa(job) {
  return job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
}

async function main() {
  const config = loadEnv();
  // O atendimento chama o CRM pela API pública (`obterApiPublica`).
  registrarModulos(MODULES);
  configurarArmazenamento({ config });
  const conexao = () => criarConexaoRedis({ paraWorker: true, redisUrl: config.REDIS_URL });

  const entrada = new Worker(
    FILA_DE_ENTRADA.NOME,
    (job) => processarEntrada(job.data.value, { agora: new Date() }),
    { connection: conexao(), concurrency: FILA_DE_ENTRADA.CONCORRENCIA },
  );
  entrada.on('failed', (job, erro) =>
    console.error(
      `[atendimento-entrada] job ${job?.id} falhou (tentativa ${job?.attemptsMade}): ${codigoDoErro(erro)}`,
    ),
  );
  entrada.on('error', (erro) =>
    console.error('[atendimento-entrada] erro de conexão:', codigoDoErro(erro)),
  );

  const midia = new Worker(
    FILA_DE_MIDIA.NOME,
    (job) =>
      baixarMidia(job.data, {
        graphUrl: config.WHATSAPP_GRAPH_URL,
        tentativaFinal: ultimaTentativa(job),
      }),
    { connection: conexao(), concurrency: FILA_DE_MIDIA.CONCORRENCIA },
  );
  midia.on('completed', (job, relatorio) => {
    if (relatorio?.resultado === 'baixada') {
      console.info(
        `[atendimento-midia] mensagem ${job.data.mensagemId}: arquivo ${relatorio.arquivoId}`,
      );
    }
  });
  midia.on('failed', (job, erro) =>
    console.error(
      `[atendimento-midia] mensagem ${job?.data.mensagemId} (tenant ${job?.data.tenantId}) falhou: ${codigoDoErro(erro)}`,
    ),
  );
  midia.on('error', (erro) =>
    console.error('[atendimento-midia] erro de conexão:', codigoDoErro(erro)),
  );

  const exclusoes = setInterval(() => void reprocessarExclusoes(), EXCLUSAO_PENDENTE.INTERVALO_MS);
  void reprocessarExclusoes();

  const encerrar = async () => {
    clearInterval(exclusoes);
    await Promise.all([entrada.close(), midia.close()]);
    // O produtor da fila de mídia (usado pelo processamento da entrada).
    await encerrarFilasDoAtendimento();
    await disconnectDatabase();
  };
  process.once('SIGINT', () => void encerrar());
  process.once('SIGTERM', () => void encerrar());

  console.info(
    `[atendimento] worker no ar: filas "${FILA_DE_ENTRADA.NOME}" e "${FILA_DE_MIDIA.NOME}", reprocesso de exclusões de arquivo`,
  );
}

main().catch((erro) => {
  console.error(erro);
  process.exit(FAILURE_EXIT_CODE);
});
