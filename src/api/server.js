/**
 * @file Centraliza o transporte HTTP de server, na área de aplicação, preservando os contratos
 * da API.
 */
import { pathToFileURL } from 'node:url';

import { loadEnv } from '#core/config/env.js';
import { encerrarComErro, iniciarObservabilidade } from '#core/observabilidade/processo.js';

import { listenOptions } from './listen-options.js';

const ENTRY_SCRIPT_ARGUMENT_INDEX = 1;

async function main() {
  const config = loadEnv();

  await iniciarObservabilidade('api', config);

  // Import only after dotenv has been loaded and configuration validated.
  // The app imports Prisma clients at module evaluation time.
  const { buildApp } = await import('#api/app.js');
  const app = await buildApp({ config, logger: true });

  const shutdown = async () => {
    await app.close();
  };

  process.once('SIGINT', () => void shutdown());
  process.once('SIGTERM', () => void shutdown());

  await app.listen(listenOptions(config));
}

if (
  process.argv[ENTRY_SCRIPT_ARGUMENT_INDEX] &&
  import.meta.url === pathToFileURL(process.argv[ENTRY_SCRIPT_ARGUMENT_INDEX]).href
) {
  main().catch(encerrarComErro);
}
