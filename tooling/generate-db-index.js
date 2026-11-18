/** @file Gera o índice de modelos Prisma e tabelas SQL em .agents/references/db-index.md. */
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';

const ROOT_DIR = fileURLToPath(new URL('..', import.meta.url));
const OUTPUT_PATH = path.join(ROOT_DIR, '.agents', 'references', 'db-index.md');

const MAX_FIELDS_SHOWN = 8;
const MODEL_BLOCK_REGEX = /^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm;
const MAP_REGEX = /@@map\("([^"]+)"\)/;
const FIELD_LINE_REGEX = /^(\w+)\s+([\w?[\]]+)/;
const CREATE_TABLE_REGEX =
  /^\s*CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:(?:"?([a-zA-Z0-9_]+)"?\.)?"?([a-zA-Z0-9_]+)"?)/i;
const DROP_TABLE_REGEX =
  /^\s*DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:(?:"?([a-zA-Z0-9_]+)"?\.)?"?([a-zA-Z0-9_]+)"?)/i;
const RENAME_TABLE_REGEX =
  /^\s*ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:(?:"?([a-zA-Z0-9_]+)"?\.)?"?([a-zA-Z0-9_]+)"?)\s+RENAME\s+TO\s+"?([a-zA-Z0-9_]+)"?/i;

const PRISMA_SCALAR_TYPES = new Set([
  'String',
  'Boolean',
  'Int',
  'BigInt',
  'Float',
  'Decimal',
  'DateTime',
  'Json',
  'Bytes',
]);

async function parsePrismaModels(rootDir) {
  const schemaPath = path.join(rootDir, 'prisma', 'schema.prisma');
  const content = await readFile(schemaPath, 'utf8');
  const models = [];

  for (const match of content.matchAll(MODEL_BLOCK_REGEX)) {
    const [, modelName, body] = match;
    const mapMatch = body.match(MAP_REGEX);
    const tableName = mapMatch ? mapMatch[1] : modelName;
    const fields = [];

    for (const rawLine of body.split('\n')) {
      const line = rawLine.trim();

      if (!line || line.startsWith('//') || line.startsWith('@@')) {
        continue;
      }

      const fieldMatch = line.match(FIELD_LINE_REGEX);

      if (!fieldMatch) {
        continue;
      }

      const [, fieldName, fieldType] = fieldMatch;
      const baseType = fieldType.replace(/[?[\]]/g, '');

      if (PRISMA_SCALAR_TYPES.has(baseType)) {
        fields.push(fieldName);
      }
    }

    models.push({ modelName, tableName, fields });
  }

  return models;
}

async function collectMigrationTables(rootDir) {
  const migrationsDir = path.join(rootDir, 'prisma', 'migrations');
  const entries = (await readdir(migrationsDir, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();

  const tables = new Map();

  for (const migrationName of entries) {
    const migrationFile = path.join(migrationsDir, migrationName, 'migration.sql');
    let sql = '';

    try {
      sql = await readFile(migrationFile, 'utf8');
    } catch {
      continue;
    }

    for (const rawLine of sql.split('\n')) {
      const line = rawLine.trim();

      if (!line || line.startsWith('--')) {
        continue;
      }

      const createMatch = line.match(CREATE_TABLE_REGEX);

      if (createMatch) {
        const schema = createMatch[1] || 'public';
        const table = createMatch[2];
        const key = `${schema}.${table}`;

        if (!tables.has(key)) {
          tables.set(key, { schema, table, origin: migrationName });
        }

        continue;
      }

      const dropMatch = line.match(DROP_TABLE_REGEX);

      if (dropMatch) {
        const schema = dropMatch[1] || 'public';
        const table = dropMatch[2];

        tables.delete(`${schema}.${table}`);
        continue;
      }

      const renameMatch = line.match(RENAME_TABLE_REGEX);

      if (renameMatch) {
        const schema = renameMatch[1] || 'public';
        const oldTable = renameMatch[2];
        const newTable = renameMatch[3];
        const existing = tables.get(`${schema}.${oldTable}`);

        tables.delete(`${schema}.${oldTable}`);

        tables.set(`${schema}.${newTable}`, {
          schema,
          table: newTable,
          origin: existing ? existing.origin : migrationName,
        });
      }
    }
  }

  return [...tables.values()];
}

function groupBySchema(tables) {
  const grouped = new Map();

  for (const item of tables) {
    if (!grouped.has(item.schema)) {
      grouped.set(item.schema, []);
    }

    grouped.get(item.schema).push(item);
  }

  for (const items of grouped.values()) {
    items.sort((a, b) => a.table.localeCompare(b.table));
  }

  return grouped;
}

export async function buildDbIndex(rootDir = ROOT_DIR) {
  const [models, tables] = await Promise.all([
    parsePrismaModels(rootDir),
    collectMigrationTables(rootDir),
  ]);

  const lines = [
    '# Índice de Banco de Dados — Flow CRM Backend',
    '',
    '> Gerado automaticamente a partir de `prisma/schema.prisma` e `prisma/migrations/` (`pnpm index:agents`).',
    '> Consulte este mapa antes de abrir o schema completo ou procurar nomes de tabelas/schemas em queries SQL.',
    '',
    '## Modelos Prisma do Núcleo (`public`)',
    '',
  ];

  for (const model of models) {
    const shown = model.fields.slice(0, MAX_FIELDS_SHOWN).join(', ');
    const suffix = model.fields.length > MAX_FIELDS_SHOWN ? ', …' : '';

    lines.push(
      `- \`public.${model.tableName}\` (Prisma: \`${model.modelName}\`) — ${shown}${suffix}`,
    );
  }

  lines.push('', '## Tabelas Ativas por Schema (`prisma/migrations/`)', '');

  const grouped = groupBySchema(tables);
  const preferredOrder = ['public', 'modulo_crm', 'modulo_kanban_universal'];
  const remainingSchemas = [...grouped.keys()]
    .filter((schema) => !preferredOrder.includes(schema))
    .sort();

  for (const schema of [...preferredOrder, ...remainingSchemas]) {
    const items = grouped.get(schema);

    if (!items || items.length === 0) {
      continue;
    }

    lines.push(`### \`${schema}\` (${items.length})`, '');

    for (const item of items) {
      lines.push(`- \`${schema}.${item.table}\` — origem: \`${item.origin}\``);
    }

    lines.push('');
  }

  return `${lines.join('\n').trimEnd()}\n`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const markdown = await buildDbIndex(ROOT_DIR);

  await writeFile(OUTPUT_PATH, markdown, 'utf8');
}
