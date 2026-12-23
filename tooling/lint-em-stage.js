/**
 * @file Confere com ESLint e Prettier somente os arquivos em stage (hook de pré-commit). Lê o
 * conteúdo do índice do Git, e não o do disco, para valer também em commit parcial.
 */
import { Buffer } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { ESLint } from 'eslint';
import * as prettier from 'prettier';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAXIMO_DE_SAIDA_BYTES = 256 * 1024 * 1024;
const CODIGO = /\.(?:js|jsx|mjs|cjs)$/;

/** Roda na raiz do repositório: o Git passa GIT_INDEX_FILE relativo a ela. */
function git(argumentos) {
  const { status, stdout, stderr, error } = spawnSync('git', argumentos, {
    maxBuffer: MAXIMO_DE_SAIDA_BYTES,
  });

  if (error || status !== 0) {
    throw error ?? new Error(stderr.toString());
  }

  return stdout;
}

const raiz = git(['rev-parse', '--show-toplevel']).toString().replace(/\n$/, '');

/** Caminhos separados por NUL: espaço, acento e quebra de linha não atrapalham. */
const emStage = git(['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z'])
  .toString()
  .split('\0')
  .filter(Boolean)
  .map((relativo) => ({ relativo, absoluto: path.join(raiz, relativo) }))
  .filter(({ absoluto }) => absoluto.startsWith(APP + path.sep));

const eslint = new ESLint({ cwd: APP });
const resultados = [];
const semFormato = [];

for (const { relativo, absoluto } of emStage) {
  const { ignored, inferredParser } = await prettier.getFileInfo(absoluto, {
    ignorePath: path.join(APP, '.prettierignore'),
  });
  const formata = !ignored && inferredParser;

  if (!formata && !CODIGO.test(relativo)) {
    continue;
  }

  const conteudo = Buffer.from(git(['show', `:${relativo}`])).toString('utf8');

  if (formata) {
    const opcoes = await prettier.resolveConfig(absoluto, { editorconfig: true });
    // Erro de sintaxe conta como fora do formato; o ESLint mostra a linha.
    const certo = await prettier
      .check(conteudo, { ...opcoes, filepath: absoluto })
      .catch(() => false);

    if (!certo) {
      semFormato.push(relativo);
    }
  }

  if (CODIGO.test(relativo)) {
    resultados.push(
      ...(await eslint.lintText(conteudo, { filePath: absoluto, warnIgnored: false })),
    );
  }
}

const problemas = resultados.some((item) => item.errorCount || item.warningCount);

if (problemas) {
  const formatador = await eslint.loadFormatter('stylish');

  process.stderr.write(await formatador.format(resultados));
}

if (semFormato.length > 0) {
  process.stderr.write(`\nFora do padrão do Prettier:\n  ${semFormato.join('\n  ')}\n`);
}

if (problemas || semFormato.length > 0) {
  process.stderr.write(
    '\nCommit barrado. Rode "pnpm lint:fix", confira o diff e refaça o stage.\n',
  );

  process.exitCode = 1;
}
