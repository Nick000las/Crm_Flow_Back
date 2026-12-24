import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Sem uso: nenhum script do `package.json` chama este arquivo, e o SQL que ele gera a partir dos
 * `schema.prisma.part` não é aplicado. O schema é o das migrations em `prisma/migrations/`,
 * aplicadas com `pnpm db:migrate:deploy` (`pnpm db:migrate` é proibido).
 */

const ROOT_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
const MODULES_DIR = join(ROOT_DIR, 'src', 'modules');
const OUTPUT_PATH = join(ROOT_DIR, 'prisma', 'modules-schema.generated.sql');

/**
 * @param {string} dir
 * @returns {string[]}
 */
function encontrarSchemaParts(dir) {
  /** @type {string[]} */
  const partes = [];

  for (const categoria of readdirSync(dir, { withFileTypes: true })) {
    if (!categoria.isDirectory()) {
      continue;
    }

    const categoriaPath = join(dir, categoria.name);

    for (const modulo of readdirSync(categoriaPath, { withFileTypes: true })) {
      if (!modulo.isDirectory()) {
        continue;
      }

      const partPath = join(categoriaPath, modulo.name, 'prisma', 'schema.prisma.part');

      if (existsSync(partPath)) {
        partes.push(partPath);
      }
    }
  }

  return partes;
}

function main() {
  const partes = encontrarSchemaParts(MODULES_DIR);

  if (partes.length === 0) {
    console.log('Nenhum schema.prisma.part encontrado.');

    return;
  }

  const conteudo = partes
    .map((p) => `-- ===== ${p.replace(ROOT_DIR, '')} =====\n${readFileSync(p, 'utf-8')}`)
    .join('\n\n');

  mkdirSync(join(ROOT_DIR, 'prisma'), { recursive: true });
  writeFileSync(OUTPUT_PATH, conteudo);

  console.log(`Schema combinado gerado a partir de ${partes.length} módulo(s):`);
  partes.forEach((p) => console.log(`  - ${p}`));
  console.log(`\nSaída: ${OUTPUT_PATH}`);
  console.log('\nPróximo passo: npm run db:apply-modules');
}

main();
