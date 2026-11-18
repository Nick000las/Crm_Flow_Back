/** @file Valida integridade da documentação de IA em .agents/ (índice, frontmatter, limites e links). */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, URL } from 'node:url';

import { buildCodebaseIndex } from '../generate-codebase-index.js';
import { buildDbIndex } from '../generate-db-index.js';

const ROOT_DIR = fileURLToPath(new URL('../..', import.meta.url));
const AGENTS_DIR = path.join(ROOT_DIR, '.agents');
const AGENTS_INDEX = path.join(AGENTS_DIR, 'AGENTS.md');
const CODEBASE_INDEX = path.join(AGENTS_DIR, 'references', 'codebase-index.md');
const DB_INDEX = path.join(AGENTS_DIR, 'references', 'db-index.md');
const SKILLS_DIR = path.join(AGENTS_DIR, 'skills');
const REFERENCES_DIR = path.join(AGENTS_DIR, 'references');

const MAX_INDEX_LINES = 100;
const MAX_SKILL_LINES = 180;
const LINK_REGEX = /\[[^\]]+\]\(([^)]+)\)/g;
const FRONTMATTER_REGEX = /^---\n([\s\S]*?)\n---\n/;

async function collectMarkdownFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    const fullPath = path.join(directory, entry.name);

    if (entry.isDirectory()) {
      files.push(...(await collectMarkdownFiles(fullPath)));
    } else if (entry.name.endsWith('.md')) {
      files.push(fullPath);
    }
  }

  return files;
}

function parseFrontmatter(content) {
  const match = content.match(FRONTMATTER_REGEX);

  if (!match) {
    return null;
  }

  const fields = {};

  for (const line of match[1].split('\n')) {
    const separatorIndex = line.indexOf(':');

    if (separatorIndex > 0) {
      const key = line.slice(0, separatorIndex).trim();
      const value = line.slice(separatorIndex + 1).trim();

      fields[key] = value;
    }
  }

  return fields;
}

test('.agents/AGENTS.md existe e respeita o limite de linhas do índice', async () => {
  assert.equal(existsSync(AGENTS_INDEX), true, 'Esperado .agents/AGENTS.md na raiz de .agents/');

  const content = await readFile(AGENTS_INDEX, 'utf8');
  const lineCount = content.split('\n').length;

  assert.ok(
    lineCount <= MAX_INDEX_LINES,
    `.agents/AGENTS.md excedeu o limite de ${MAX_INDEX_LINES} linhas (atual: ${lineCount}).`,
  );
});

test('toda skill em .agents/skills/ tem frontmatter válido, tamanho controlado e consta no índice', async () => {
  const indexContent = await readFile(AGENTS_INDEX, 'utf8');
  const skillDirs = (await readdir(SKILLS_DIR, { withFileTypes: true })).filter((entry) =>
    entry.isDirectory(),
  );

  assert.ok(skillDirs.length > 0, 'Nenhuma skill encontrada em .agents/skills/');

  for (const dir of skillDirs) {
    const skillPath = path.join(SKILLS_DIR, dir.name, 'SKILL.md');

    assert.equal(existsSync(skillPath), true, `Falta SKILL.md em .agents/skills/${dir.name}`);

    const content = await readFile(skillPath, 'utf8');
    const frontmatter = parseFrontmatter(content);
    const lineCount = content.split('\n').length;

    assert.ok(frontmatter, `Frontmatter YAML ausente em ${skillPath}`);

    assert.equal(
      frontmatter.name,
      dir.name,
      `Frontmatter name deve coincidir com a pasta (${dir.name}) em ${skillPath}`,
    );

    assert.ok(
      frontmatter.description && frontmatter.description.length > 0,
      `Frontmatter description obrigatório em ${skillPath}`,
    );

    assert.ok(
      lineCount <= MAX_SKILL_LINES,
      `${skillPath} excedeu o limite de ${MAX_SKILL_LINES} linhas (atual: ${lineCount}).`,
    );

    assert.ok(
      indexContent.includes(`skills/${dir.name}/SKILL.md`),
      `Skill "${dir.name}" não está linkada em .agents/AGENTS.md`,
    );
  }
});

test('toda referência em .agents/references/ está referenciada em .agents/AGENTS.md ou em uma skill', async () => {
  const referenceFiles = (await readdir(REFERENCES_DIR)).filter((name) => name.endsWith('.md'));
  const allDocs = await collectMarkdownFiles(AGENTS_DIR);
  const nonReferenceDocs = allDocs.filter((file) => !file.startsWith(REFERENCES_DIR));
  const combinedContent = (
    await Promise.all(nonReferenceDocs.map((file) => readFile(file, 'utf8')))
  ).join('\n');

  for (const refName of referenceFiles) {
    assert.ok(
      combinedContent.includes(`references/${refName}`),
      `Referência órfã em .agents/references/${refName}: adicione link em AGENTS.md ou em uma skill.`,
    );
  }
});

test('todos os links relativos em .agents/**/*.md apontam para arquivos existentes', async () => {
  const markdownFiles = await collectMarkdownFiles(AGENTS_DIR);

  for (const file of markdownFiles) {
    const content = await readFile(file, 'utf8');

    for (const match of content.matchAll(LINK_REGEX)) {
      const href = match[1];

      if (href.startsWith('http://') || href.startsWith('https://') || href.startsWith('#')) {
        continue;
      }

      const [relativeTarget] = href.split('#');
      const resolvedTarget = path.resolve(path.dirname(file), relativeTarget);

      assert.equal(
        existsSync(resolvedTarget),
        true,
        `Link quebrado em ${path.relative(ROOT_DIR, file)}: "${href}"`,
      );
    }
  }
});

test('.agents/references/codebase-index.md está sincronizado com src/ e scripts/', async () => {
  const [current, expected] = await Promise.all([
    readFile(CODEBASE_INDEX, 'utf8'),
    buildCodebaseIndex(ROOT_DIR),
  ]);

  assert.equal(
    current,
    expected,
    'Índice .agents/references/codebase-index.md desatualizado. Execute `pnpm index:agents`.',
  );
});

test('.agents/references/db-index.md está sincronizado com prisma/', async () => {
  const [current, expected] = await Promise.all([
    readFile(DB_INDEX, 'utf8'),
    buildDbIndex(ROOT_DIR),
  ]);

  assert.equal(
    current,
    expected,
    'Índice .agents/references/db-index.md desatualizado. Execute `pnpm index:agents`.',
  );
});
