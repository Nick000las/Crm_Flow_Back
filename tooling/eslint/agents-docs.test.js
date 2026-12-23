/** @file Valida as instruções de IA: limites, seções, órfãos, links, caminhos e comandos citados. */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, URL } from 'node:url';

const ROOT_DIR = fileURLToPath(new URL('../..', import.meta.url));
const ENTRADA = 'CLAUDE.md';
const INDICE = '.agents/AGENTS.md';

/** Só estes lugares existem; o primeiro padrão que casa define o limite de linhas. */
const LIMITES = [
  { padrao: /^CLAUDE\.md$/, linhas: 30 },
  { padrao: /^\.agents\/AGENTS\.md$/, linhas: 60 },
  { padrao: /^\.agents\/skills\/[^/]+\/SKILL\.md$/, linhas: 80, secoes: true },
  { padrao: /^\.agents\/patterns\/[^/]+\.md$/, linhas: 60, secoes: true },
  { padrao: /^\.agents\/references\/[^/]+\.md$/, linhas: 100 },
];
const SECOES = ['Regras', 'Exemplar', 'Armadilhas', 'Validar'];

const LINK = /\[[^\]]+\]\(([^)\s]+)\)/g;
/** Caminho do repositório entre crases, sem curinga nem marcador (`*`, `<area>`, `NNNN`). */
const CAMINHO =
  /`((?:src|docs|prisma|scripts|tooling|deploy|\.agents|\.github)\/[^\s`*<>{}]+|[\w.-]+\.yaml)`/g;
const COMANDO = /\bpnpm ([a-z][\w:-]*)/g;
const COMANDOS_DO_PNPM = new Set(['exec', 'install']);

async function listarMarkdown(pasta) {
  const entradas = await readdir(path.join(ROOT_DIR, pasta), {
    recursive: true,
    withFileTypes: true,
  });

  return entradas
    .filter((entrada) => entrada.isFile() && entrada.name.endsWith('.md'))
    .map((entrada) =>
      path
        .relative(ROOT_DIR, path.join(entrada.parentPath, entrada.name))
        .split(path.sep)
        .join('/'),
    );
}

const arquivos = [ENTRADA, ...(await listarMarkdown('.agents'))];
const conteudos = new Map(
  await Promise.all(
    arquivos.map(async (arquivo) => [
      arquivo,
      await readFile(path.join(ROOT_DIR, arquivo), 'utf8'),
    ]),
  ),
);

/** Destinos locais dos links, relativos à raiz do repositório. */
function destinos(arquivo) {
  return [...conteudos.get(arquivo).matchAll(LINK)]
    .map(([, href]) => href.split('#')[0])
    .filter((href) => href && !/^[a-z]+:/i.test(href))
    .map((href) => path.posix.normalize(path.posix.join(path.posix.dirname(arquivo), href)));
}

test('cada arquivo está num lugar previsto, dentro do limite e com as seções', () => {
  for (const [arquivo, conteudo] of conteudos) {
    const regra = LIMITES.find(({ padrao }) => padrao.test(arquivo));

    assert.ok(regra, `${arquivo}: fora da estrutura (skills, patterns ou references)`);

    const linhas = conteudo.trimEnd().split('\n').length;

    assert.ok(linhas <= regra.linhas, `${arquivo}: ${linhas} linhas (limite ${regra.linhas})`);

    if (regra.secoes) {
      const titulos = [...conteudo.matchAll(/^## (.+)$/gm)].map(([, titulo]) => titulo);

      assert.deepEqual(titulos, SECOES, `${arquivo}: seções devem ser ${SECOES.join(', ')}`);
    }
  }
});

test('toda skill tem name igual à pasta e description', () => {
  for (const [arquivo, conteudo] of conteudos) {
    const pasta = arquivo.match(/^\.agents\/skills\/([^/]+)\//)?.[1];

    if (pasta) {
      const cabecalho = conteudo.match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? '';

      assert.match(cabecalho, new RegExp(`^name: ${pasta}$`, 'm'), `${arquivo}: name`);
      assert.match(cabecalho, /^description: \S.+$/m, `${arquivo}: description`);
    }
  }
});

test('links locais existem', () => {
  for (const arquivo of arquivos) {
    for (const destino of destinos(arquivo)) {
      assert.ok(existsSync(path.join(ROOT_DIR, destino)), `${arquivo}: link quebrado ${destino}`);
    }
  }
});

test('nenhum arquivo é órfão: todos se alcançam a partir do CLAUDE.md', () => {
  const alcancados = new Set([ENTRADA]);

  for (const arquivo of alcancados) {
    destinos(arquivo)
      .filter((destino) => conteudos.has(destino))
      .forEach((destino) => alcancados.add(destino));
  }

  assert.ok(alcancados.has(INDICE), `${ENTRADA} precisa apontar para ${INDICE}`);

  assert.deepEqual(
    arquivos.filter((arquivo) => !alcancados.has(arquivo)),
    [],
    'arquivos sem link',
  );
});

test('caminhos e comandos citados existem', async () => {
  const { scripts } = JSON.parse(await readFile(path.join(ROOT_DIR, 'package.json'), 'utf8'));

  for (const [arquivo, conteudo] of conteudos) {
    for (const [, caminho] of conteudo.matchAll(CAMINHO)) {
      if (!caminho.includes('NNNN')) {
        assert.ok(existsSync(path.join(ROOT_DIR, caminho)), `${arquivo}: não existe ${caminho}`);
      }
    }

    for (const [, comando] of conteudo.matchAll(COMANDO)) {
      assert.ok(
        COMANDOS_DO_PNPM.has(comando) || Object.hasOwn(scripts, comando),
        `${arquivo}: comando inexistente "pnpm ${comando}"`,
      );
    }
  }
});
