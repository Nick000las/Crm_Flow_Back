import { clearInterval, setInterval } from 'node:timers';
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

/**
 * Entrypoint do worker do Atendimento: processo separado do HTTP
 * (`pnpm worker:atendimento`). Neste marco conecta ao Redis e roda um job
 * simples: a cada intervalo, tenta de novo apagar no provedor os arquivos com
 * exclusão pendente (C5). As filas entram no B6.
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
    console.error('[atendimento] reprocessar exclusões pendentes falhou:', erro);
  } finally {
    rodando = false;
  }
}

async function main() {
  const config = loadEnv();
  registrarModulos(MODULES);
  configurarArmazenamento({ config });

  const conexao = criarConexaoRedis({ paraWorker: true, redisUrl: config.REDIS_URL });
  conexao.on('error', (erro) => console.error('[atendimento] erro de conexão:', erro));

  // Aqui entram os Workers da fila `atendimento-entrada` (B6) e os
  // consumidores de evento (B6 a B8).
  const exclusoes = setInterval(() => void reprocessarExclusoes(), EXCLUSAO_PENDENTE.INTERVALO_MS);
  void reprocessarExclusoes();

  const encerrar = async () => {
    clearInterval(exclusoes);
    await conexao.quit();
    await disconnectDatabase();
  };
  process.once('SIGINT', () => void encerrar());
  process.once('SIGTERM', () => void encerrar());

  console.info('[atendimento] worker no ar (reprocesso de exclusões de arquivo; sem filas)');
}

main().catch((erro) => {
  console.error(erro);
  process.exit(FAILURE_EXIT_CODE);
});
