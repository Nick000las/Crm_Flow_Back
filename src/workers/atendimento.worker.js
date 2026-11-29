import { MODULES } from '#api/modules.js';
import { loadEnv } from '#core/config/env.js';
import { disconnectDatabase } from '#core/db/tenantClient.js';
import { criarConexaoRedis } from '#core/queue/connection.js';
import { registrarModulos } from '#core/registry/modules.js';

/**
 * Entrypoint do worker do Atendimento: processo separado do HTTP
 * (`pnpm worker:atendimento`). Neste marco só sobe, conecta ao Redis e
 * espera; não processa fila nenhuma.
 */

const FAILURE_EXIT_CODE = 1;

async function main() {
  const config = loadEnv();
  registrarModulos(MODULES);

  const conexao = criarConexaoRedis({ paraWorker: true, redisUrl: config.REDIS_URL });
  conexao.on('error', (erro) => console.error('[atendimento] erro de conexão:', erro));

  // Aqui entram os Workers da fila `atendimento-entrada` (B6) e os
  // consumidores de evento (B6 a B8).

  const encerrar = async () => {
    await conexao.quit();
    await disconnectDatabase();
  };
  process.once('SIGINT', () => void encerrar());
  process.once('SIGTERM', () => void encerrar());

  console.info('[atendimento] worker no ar (sem filas neste marco)');
}

main().catch((erro) => {
  console.error(erro);
  process.exit(FAILURE_EXIT_CODE);
});
