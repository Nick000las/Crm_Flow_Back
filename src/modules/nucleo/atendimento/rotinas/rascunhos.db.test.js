/**
 * @file S3-E04 contra o Postgres (migration 0215): rascunho e publicação da rotina e dos gatilhos
 * de etapa, com os módulos reais: isolamento entre tenants, revisão concorrente, o rascunho não
 * muda o que o bot lê e publicar troca a versão.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com `CRM_DB_TESTS=1`.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MODULES } from '#api/modules.js';
import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { obterApiPublica, registrarModulos } from '#core/registry/modules.js';
import { reconciliarTenant } from '#modules/nucleo/crm/services/reconcile.service.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import {
  obterRascunhoDosGatilhos,
  publicarRascunhoDosGatilhos,
  salvarRascunhoDosGatilhos,
} from '../gatilhos-de-etapa/services/rascunho-dos-gatilhos.service.js';
import { listarRotinasAtivas, listarVersoes } from './adapters/rotinas.repository.js';
import {
  descartarRascunho,
  obterRascunho,
  publicarRascunho,
  salvarRascunho,
} from './services/rascunhos.service.js';
import { criarRotina, definirAtivaDaRotina, editarRotina } from './services/rotinas.service.js';

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 180_000;
const TAMANHO_SUFIXO = 8;

const LIMITE = 10;
const REVISAO_FINAL = 2;
/** Depois do teste da conferência (mais duas gravações). */
const REVISAO_PUBLICADA = 4;
const VERSAO_PUBLICADA = 2;

const CONTEUDO = Object.freeze({
  titulo: 'Agendamento',
  quandoUsar: 'quando o cliente quiser marcar um horário',
  passos: 'Pergunte o nome e o melhor horário do cliente.',
  aoTerminar: 'voltar_ao_fluxo',
  ferramentas: [],
});

/** Início, uma pergunta livre e o fim. */
const GRAFO = JSON.parse(
  readFileSync(new URL('../__fixtures__/fluxo-exemplo.json', import.meta.url)),
);
const inicio = GRAFO.nos.find((no) => no.tipo === 'trigger');
/** Sem falar de orçamento: o tenant não tem o recurso e a conferência barraria. */
const gatilho = { ...inicio, dados: { quandoUsar: 'quando o cliente quiser marcar um horário' } };
const pergunta = GRAFO.nos.find((no) => no.id === 'cidade');
const FLUXO = Object.freeze({
  esquema: 1,
  nos: [gatilho, { ...pergunta, dados: { ...pergunta.dados, campo: null } }],
  arestas: [{ id: 'a1', de: gatilho.id, saida: 'padrao', para: pergunta.id }],
  fim: { quandoTermina: null, aoTerminar: 'voltar_ao_fluxo' },
});

const codigo = (valor) => ({ details: expect.objectContaining({ codigo: valor }) });

rodar('Rascunho e publicação no banco (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const dona = randomUUID();
  let rotinaId;

  const publicar = (revisao) =>
    publicarRascunho(tenantA, rotinaId, { revisao, confirmarAvisos: true, usuarioId: dona });
  const salvar = (revisao, extra = { grafo: FLUXO }) =>
    salvarRascunho(tenantA, rotinaId, { ...extra, revisao, usuarioId: dona });

  beforeAll(async () => {
    registrarModulos(MODULES);

    for (const tenantId of [tenantA, tenantB]) {
      await prisma.tenant.create({
        data: {
          id: tenantId,
          nome: 'SMOKE rascunho',
          subdomain: `smoke-rsc-${tenantId.slice(0, TAMANHO_SUFIXO)}`,
        },
      });

      await prisma.tenantModule.createMany({
        data: ['atendimento', 'crm'].map((moduleKey) => ({ tenantId, moduleKey })),
      });
    }

    await prisma.usuario.create({
      data: {
        id: dona,
        tenantId: tenantA,
        nome: 'Dona',
        email: `${dona}@smoke.test`,
        senhaHash: 't',
        role: ROLES.DONO,
      },
    });

    ({ id: rotinaId } = await criarRotina(tenantA, { conteudo: CONTEUDO, usuarioId: dona }));
    await definirAtivaDaRotina(tenantA, rotinaId, { ativa: true, usuarioId: dona });
  }, TIMEOUT_MS);

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
    await encerrarCache();
    await prisma.$disconnect();
  }, TIMEOUT_MS);

  it('o rascunho não muda o que o bot lê', async () => {
    const antes = await listarRotinasAtivas(tenantA, LIMITE);
    const salvo = await salvar(0);

    expect(salvo).toMatchObject({
      revisao: 1,
      versaoBase: 1,
      desatualizado: false,
      atualizadoPor: { id: dona, nome: 'Dona' },
    });

    expect(salvo.conteudo.titulo).toBe(CONTEUDO.titulo);
    await expect(listarRotinasAtivas(tenantA, LIMITE)).resolves.toEqual(antes);
  });

  it('outro tenant não vê nem mexe', async () => {
    await expect(obterRascunho(tenantB, rotinaId)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });

    await expect(descartarRascunho(tenantB, rotinaId)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });

    await expect(
      publicarRascunho(tenantB, rotinaId, { revisao: 1, confirmarAvisos: true }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });

    const [linha] = await getTenantClient(
      tenantB,
      (tx) => tx.$queryRaw`
        SELECT
          count(*)::int AS total
        FROM
          modulo_atendimento.rotinas_rascunhos
      `,
    );

    expect(linha.total).toBe(0);
  });

  it('duas gravações com a mesma revisão: uma passa, a outra é recusada', async () => {
    const resultados = await Promise.allSettled([salvar(1), salvar(1)]);

    expect(resultados.map((item) => item.status).sort()).toEqual(['fulfilled', 'rejected']);

    expect(resultados.find((item) => item.status === 'rejected').reason).toMatchObject(
      codigo('RASCUNHO_DESATUALIZADO'),
    );
  });

  it('a conferência olha a rotina como ficaria: o que ela barra não publica', async () => {
    const comOrcamento = { ...FLUXO, nos: [inicio, FLUXO.nos[1]] };
    const { revisao } = await salvar(REVISAO_FINAL, { grafo: comOrcamento });

    await expect(publicar(revisao)).rejects.toMatchObject(codigo('CONFERENCIA_BLOQUEIA'));

    await expect(listarRotinasAtivas(tenantA, LIMITE)).resolves.toEqual([
      expect.objectContaining({ passos: CONTEUDO.passos, versao: 1 }),
    ]);

    await salvar(revisao);
  });

  it('publica: troca o texto, guarda o fluxo, registra publicada e não altera ativa', async () => {
    const publicado = await publicar(REVISAO_PUBLICADA);

    expect(publicado.rotina).toMatchObject({ versao: VERSAO_PUBLICADA, ativa: true });
    expect(publicado.rotina.passos).toContain('Em qual cidade');

    await expect(obterRascunho(tenantA, rotinaId)).resolves.toMatchObject({
      publicado: { grafo: { esquema: 1 } },
      rascunho: null,
    });

    await expect(listarVersoes(tenantA, rotinaId, LIMITE)).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ acao: 'publicada', versao: VERSAO_PUBLICADA }),
      ]),
    );
  });

  it('editar o texto zera o fluxo e deixa o rascunho desatualizado', async () => {
    await salvar(0, { conteudo: { ...CONTEUDO, passos: 'Pergunte só o nome do cliente.' } });

    await editarRotina(tenantA, rotinaId, {
      conteudo: CONTEUDO,
      versao: VERSAO_PUBLICADA,
      usuarioId: dona,
    });

    await expect(obterRascunho(tenantA, rotinaId)).resolves.toMatchObject({
      publicado: { grafo: null },
      rascunho: { desatualizado: true, grafo: null },
    });

    await expect(publicar(1)).rejects.toMatchObject(codigo('versao_desatualizada'));
  });

  it('gatilhos: rascunho não vale até publicar', async () => {
    await reconciliarTenant(tenantA);

    const { funis } = await obterApiPublica('crm').listarEtapasDosFunis(tenantA);
    const etapas = [{ pipelineId: funis[0].id, etapa: funis[0].etapas[0].chave, pararBot: true }];
    const ator = { tenantId: tenantA, usuarioId: dona, papel: ROLES.DONO, origem: 'usuario' };

    const { rascunho } = await salvarRascunhoDosGatilhos(tenantA, {
      etapas,
      revisao: 0,
      usuarioId: dona,
    });

    expect(rascunho).toMatchObject({ revisao: 1, versaoBase: 0, desatualizado: false });
    await expect(obterRascunhoDosGatilhos(tenantB)).resolves.toEqual({ rascunho: null });

    await expect(
      salvarRascunhoDosGatilhos(tenantA, { etapas, revisao: 0, usuarioId: dona }),
    ).rejects.toMatchObject(codigo('RASCUNHO_DESATUALIZADO'));

    // Publicar uma revisão velha não grava a configuração nem apaga o rascunho.
    await expect(
      publicarRascunhoDosGatilhos(ator, { revisao: REVISAO_FINAL, confirmarAvisos: true }),
    ).rejects.toMatchObject(codigo('RASCUNHO_DESATUALIZADO'));

    const simultaneas = await Promise.allSettled([
      publicarRascunhoDosGatilhos(ator, { revisao: 1, confirmarAvisos: true }),
      salvarRascunhoDosGatilhos(tenantA, { etapas: [], revisao: 1, usuarioId: dona }),
    ]);

    // Só um dos dois vale: ou publicou a revisão 1, ou ela já era outra.
    expect(simultaneas.filter((item) => item.status === 'fulfilled')).toHaveLength(1);

    if (simultaneas[0].status === 'fulfilled') {
      await expect(obterRascunhoDosGatilhos(tenantA)).resolves.toEqual({ rascunho: null });

      return;
    }

    const publicado = await publicarRascunhoDosGatilhos(ator, {
      revisao: REVISAO_FINAL,
      confirmarAvisos: true,
    });

    expect(publicado.gatilhos.versao).toBe(1);
    await expect(obterRascunhoDosGatilhos(tenantA)).resolves.toEqual({ rascunho: null });
  });
});
