/** @file Gera o índice navegável de arquivos de produção em .agents/references/codebase-index.md. */
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';

const ROOT_DIR = fileURLToPath(new URL('..', import.meta.url));
const OUTPUT_PATH = path.join(ROOT_DIR, '.agents', 'references', 'codebase-index.md');

const IGNORED_DIRS = new Set(['testing', '__tests__']);
const MAX_SUMMARY_LENGTH = 140;
const SLICE_HEADER_BYTES = 1200;
const MODULE_LAYER_ORDER = ['controllers', 'services', 'adapters', 'schemas', 'outros'];

const SCRIPT_DESCRIPTIONS = {
  'scripts/build-schema.js': 'Combina partes do schema Prisma do núcleo e dos módulos.',
  'scripts/create-master.js': 'Cria usuário MASTER inicial da plataforma.',
  'scripts/create-tenant.js': 'Provisiona novo tenant (empresa) e módulos iniciais.',
  'scripts/create-user.js': 'Cria usuário e gera convite/ativação em um tenant.',
  'scripts/reconcile.js': 'Reconcilia metadados padrão de módulos (ex.: --modulo=crm).',
};

async function collectJsFiles(baseDir, relativePrefix) {
  const fullDir = path.join(baseDir, relativePrefix);
  const entries = await readdir(fullDir, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (IGNORED_DIRS.has(entry.name)) {
        continue;
      }

      files.push(...(await collectJsFiles(baseDir, path.posix.join(relativePrefix, entry.name))));
    } else if (entry.name.endsWith('.js') && !entry.name.endsWith('.test.js')) {
      files.push(path.posix.join(relativePrefix, entry.name));
    }
  }

  return files.sort();
}

function cleanDescription(raw) {
  const normalized = raw
    .replace(/\r/g, '')
    .split('\n')
    .map((line) => line.replace(/^\s*\*\s?/, '').trim())
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (normalized.length <= MAX_SUMMARY_LENGTH) {
    return normalized;
  }

  return `${normalized.slice(0, MAX_SUMMARY_LENGTH - 1).trimEnd()}…`;
}

async function extractSummary(rootDir, relativeFile) {
  const fullPath = path.join(rootDir, relativeFile);
  const content = (await readFile(fullPath, 'utf8')).slice(0, SLICE_HEADER_BYTES);
  const fileTagMatch = content.match(/@file\s+([\s\S]*?)(?:\n\s*\*\s*@|\*\/)/);

  if (fileTagMatch) {
    const cleaned = cleanDescription(fileTagMatch[1]);

    if (cleaned.length > 0) {
      return cleaned;
    }
  }

  if (SCRIPT_DESCRIPTIONS[relativeFile]) {
    return SCRIPT_DESCRIPTIONS[relativeFile];
  }

  return 'Sem descrição @file.';
}

function getModuleLayer(relativeFile, modulePrefix) {
  const rest = relativeFile.slice(modulePrefix.length);
  const [firstSegment] = rest.split('/');

  if (MODULE_LAYER_ORDER.includes(firstSegment)) {
    return firstSegment;
  }

  return 'outros';
}

function formatEntry(relativeFile, summary) {
  return `- \`${relativeFile}\` — ${summary}`;
}

function renderFlatSection(title, entries) {
  const lines = [`## ${title}`, ''];

  for (const entry of entries) {
    lines.push(formatEntry(entry.file, entry.summary));
  }

  lines.push('');

  return lines;
}

function renderModuleSection(title, modulePrefix, entries) {
  const grouped = new Map();

  for (const layer of MODULE_LAYER_ORDER) {
    grouped.set(layer, []);
  }

  for (const entry of entries) {
    const layer = getModuleLayer(entry.file, modulePrefix);

    grouped.get(layer).push(entry);
  }

  const lines = [`## ${title}`, ''];

  for (const layer of MODULE_LAYER_ORDER) {
    const items = grouped.get(layer);

    if (items.length === 0) {
      continue;
    }

    lines.push(`### ${layer}`, '');

    for (const item of items) {
      lines.push(formatEntry(item.file, item.summary));
    }

    lines.push('');
  }

  return lines;
}

export async function buildCodebaseIndex(rootDir = ROOT_DIR) {
  const files = [
    ...(await collectJsFiles(rootDir, 'src')),
    ...(await collectJsFiles(rootDir, 'scripts')),
  ];
  const entries = await Promise.all(
    files.map(async (file) => ({
      file,
      summary: await extractSummary(rootDir, file),
    })),
  );

  const crmPrefix = 'src/modules/nucleo/crm/';
  const kanbanPrefix = 'src/modules/nucleo/kanban-universal/';

  const buckets = {
    api: entries.filter((e) => e.file.startsWith('src/api/')),
    core: entries.filter((e) => e.file.startsWith('src/core/')),
    shared: entries.filter((e) => e.file.startsWith('src/shared/')),
    workers: entries.filter((e) => e.file.startsWith('src/workers/')),
    crm: entries.filter((e) => e.file.startsWith(crmPrefix)),
    kanban: entries.filter((e) => e.file.startsWith(kanbanPrefix)),
    skeletons: entries.filter(
      (e) =>
        e.file.startsWith('src/modules/') &&
        !e.file.startsWith(crmPrefix) &&
        !e.file.startsWith(kanbanPrefix),
    ),
    scripts: entries.filter((e) => e.file.startsWith('scripts/')),
  };

  const lines = [
    '# Índice de Código — Flow CRM Backend',
    '',
    '> Gerado automaticamente a partir dos cabeçalhos `@file` de `src/` e `scripts/` (`pnpm index:agents`).',
    '> Consulte ou pesquise neste arquivo antes de varrer o repositório para localizar arquivos exatos em 1 passo.',
    '',
    ...renderFlatSection('API e Bootstrap (`src/api/`)', buckets.api),
    ...renderFlatSection('Infraestrutura Compartilhada (`src/core/`)', buckets.core),
    ...renderFlatSection('Utilitários Puros (`src/shared/`)', buckets.shared),
    ...renderFlatSection('Workers Assíncronos (`src/workers/`)', buckets.workers),
    ...renderModuleSection('Módulo CRM (`src/modules/nucleo/crm/`)', crmPrefix, buckets.crm),
    ...renderModuleSection(
      'Módulo Kanban Universal (`src/modules/nucleo/kanban-universal/`)',
      kanbanPrefix,
      buckets.kanban,
    ),
    ...renderFlatSection('Módulos em Esqueleto (`src/modules/`)', buckets.skeletons),
    ...renderFlatSection('Scripts Operacionais (`scripts/`)', buckets.scripts),
  ];

  return `${lines.join('\n').trimEnd()}\n`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const markdown = await buildCodebaseIndex(ROOT_DIR);

  await writeFile(OUTPUT_PATH, markdown, 'utf8');
}
