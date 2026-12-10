import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '#api/app.js';
import { encerrarCache } from '#core/cache/cache.js';
import { salvarConfiguracao } from '#core/configuracao-tenant/configuracao-tenant.service.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { invalidarAcessoModulo } from '#core/tenant/module-access.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import {
  CATEGORIAS_STATUS,
  CHAVES_CONFIG_CRM,
  MODELOS_FUNIL_PADRAO,
  PIPELINES,
  TIPOS_PIPELINE,
} from '../constants.js';
import { reconciliarTenant } from '../services/reconcile.service.js';

/**
 * Criar funil por modelo e limite lido da configuração (S2-008, S2-017) pela rota HTTP,
 * contra o Postgres: etapas com os valores do modelo, chaves sem colisão, limite em corrida,
 * limite que muda sem deploy, rota antiga, papéis e isolamento entre tenants.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com
 * `CRM_DB_TESTS=1`, num banco de dev.
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const FUNIS_DE_FABRICA = 2;
const LIMITE_FOLGADO = 30;
const PROBABILIDADE_CLINICA = 50;
const DIAS_CLINICA = 2;
const PROBABILIDADE_GANHO = 100;
const PEDIDOS_SIMULTANEOS = 2;
const URL_FUNIS = '/crm/configuracoes/pipelines';
const URL_MODELOS = `${URL_FUNIS}/modelos`;

rodar('funil por modelo e limite configurável (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const donoA = randomUUID();
  const operadorA = randomUUID();
  const donoB = randomUUID();
  let app;

  const token = (tenantId, userId, role) => app.jwt.access.sign({ tenantId, userId, role });
  const comoDonoA = () => token(tenantA, donoA, 'DONO');

  async function chamar(method, url, payload, jwt = comoDonoA()) {
    const resposta = await app.inject({
      method,
      url,
      payload,
      headers: { authorization: `Bearer ${jwt}` },
    });
    const corpo = resposta.body ? JSON.parse(resposta.body) : null;

    return { status: resposta.statusCode, corpo, dados: corpo?.data };
  }

  const definirLimite = (tenantId, limite) =>
    salvarConfiguracao(tenantId, CHAVES_CONFIG_CRM.LIMITE_FUNIS, limite, {
      tenantId,
      usuarioId: null,
      papel: 'DONO',
      origem: 'sistema',
    });

  const etapasDoFunil = (pipelineId) =>
    prisma.$queryRaw`
      SELECT key, label, color, category, default_probability::int AS probabilidade,
             stale_days::int AS dias, position
      FROM modulo_crm.crm_option
      WHERE kind = 'status' AND pipeline_id = ${pipelineId}::uuid
      ORDER BY position
    `;

  const chavesDoTenant = async (tenantId) =>
    (
      await prisma.$queryRaw`
        SELECT pipeline_id::text AS funil, key FROM modulo_crm.crm_option
        WHERE kind = 'status' AND tenant_id = ${tenantId}::uuid
      `
    ).map((linha) => ({ funil: linha.funil, key: linha.key }));

  const totalDeFunis = async (tenantId) =>
    (
      await prisma.$queryRaw`
        SELECT count(*)::int AS total FROM modulo_crm.crm_pipeline WHERE tenant_id = ${tenantId}::uuid
      `
    )[0].total;

  beforeAll(async () => {
    app = await buildApp({
      config: {
        APP_NAME: 'crm-modelos',
        NODE_ENV: 'test',
        CORS_ORIGIN: '*',
        JWT_SECRET: 'local-test-secret-access-only',
        JWT_REFRESH_SECRET: 'local-test-secret-refresh-only',
      },
    });

    for (const [id, nome] of [
      [tenantA, 'A'],
      [tenantB, 'B'],
    ]) {
      await prisma.tenant.create({
        data: {
          id,
          nome: `SMOKE modelos ${nome}`,
          subdomain: `smoke-mod${nome}-${id.slice(0, TAMANHO_SUFIXO)}`.toLowerCase(),
        },
      });

      await prisma.tenantModule.create({ data: { tenantId: id, moduleKey: 'crm' } });
      await invalidarAcessoModulo(id);
      await reconciliarTenant(id);
    }

    for (const [id, tenantId, role] of [
      [donoA, tenantA, 'DONO'],
      [operadorA, tenantA, 'OPERADOR'],
      [donoB, tenantB, 'DONO'],
    ]) {
      await prisma.usuario.create({
        data: { id, tenantId, nome: role, email: `${id}@smoke.test`, senhaHash: 'x', role },
      });
    }
  });

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
    await app?.close();
    await encerrarCache();
  });

  it('GET modelos: DONO e OPERADOR leem { limite, usados, modelos } com as etapas', async () => {
    for (const jwt of [comoDonoA(), token(tenantA, operadorA, 'OPERADOR')]) {
      const { status, dados } = await chamar('GET', URL_MODELOS, undefined, jwt);

      expect(status).toBe(HTTP_STATUS.OK);

      expect(dados).toMatchObject({
        limite: PIPELINES.LIMITE_POR_TENANT,
        usados: FUNIS_DE_FABRICA,
      });

      expect(dados.modelos.map((modelo) => modelo.id)).toEqual(
        MODELOS_FUNIL_PADRAO.map((modelo) => modelo.id),
      );

      expect(dados.modelos[1]).toEqual({
        id: 'clinica_agendamento',
        nome: 'Clínica com agendamento',
        efeito: expect.any(String),
        tipo: 'vendas',
        etapas: expect.arrayContaining([
          {
            nome: 'Consulta agendada',
            cor: '#8B5CF6',
            categoria: 'aberto',
            probabilidade: PROBABILIDADE_CLINICA,
            diasParaEsfriar: DIAS_CLINICA,
          },
        ]),
      });
    }
  });

  it('OPERADOR não cria funil: 403', async () => {
    const resposta = await chamar(
      'POST',
      URL_FUNIS,
      { nome: 'Nope', modeloId: 'vendas_simples' },
      token(tenantA, operadorA, 'OPERADOR'),
    );

    expect(resposta.status).toBe(HTTP_STATUS.FORBIDDEN);
    expect(await totalDeFunis(tenantA)).toBe(FUNIS_DE_FABRICA);
  });

  it('modeloId inválido: 400 dizendo quais existem; modeloId com tipo, ou nenhum: 400', async () => {
    const invalido = await chamar('POST', URL_FUNIS, { nome: 'X', modeloId: 'nao_existe' });

    expect(invalido.status).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(invalido.corpo.error.fields.modeloId[0]).toContain('vendas_simples');

    for (const corpo of [{ nome: 'X', modeloId: 'em_branco', tipo: 'sales' }, { nome: 'X' }]) {
      const { status } = await chamar('POST', URL_FUNIS, corpo);

      expect(status).toBe(HTTP_STATUS.BAD_REQUEST);
    }

    expect(await totalDeFunis(tenantA)).toBe(FUNIS_DE_FABRICA);
  });

  it('cada modelo cria as etapas com os valores do modelo; chaves únicas e sem colisão', async () => {
    await definirLimite(tenantA, LIMITE_FOLGADO);

    const criados = [];

    // Dois funis de cada modelo: as chaves não podem colidir nem com o outro funil do mesmo modelo.
    for (const modelo of [...MODELOS_FUNIL_PADRAO, ...MODELOS_FUNIL_PADRAO]) {
      const { status, dados } = await chamar('POST', URL_FUNIS, {
        nome: modelo.nome,
        modeloId: modelo.id,
      });

      expect(status).toBe(HTTP_STATUS.CREATED);
      criados.push({ modelo, funil: dados });
    }

    for (const { modelo, funil } of criados) {
      const etapas = await etapasDoFunil(funil.id);

      expect(funil.tipo).toBe(
        modelo.tipo === 'atendimento' ? TIPOS_PIPELINE.ATENDIMENTO : TIPOS_PIPELINE.VENDAS,
      );

      expect(etapas.map((etapa) => etapa.label)).toEqual(modelo.etapas.map((e) => e.nome));
      expect(etapas.map((etapa) => etapa.position)).toEqual(modelo.etapas.map((_, i) => i));
      expect(new Set(etapas.map((etapa) => etapa.key)).size).toBe(etapas.length);

      etapas.forEach((etapa, indice) => {
        const esperada = modelo.etapas[indice];
        const aberta = esperada.categoria === CATEGORIAS_STATUS.ABERTO;

        expect(etapa.color).toBe(esperada.cor);
        expect(etapa.category).toBe(esperada.categoria);
        expect(etapa.probabilidade).toBe(esperada.probabilidade);
        expect(etapa.dias).toBe(aberta ? esperada.diasParaEsfriar : null);
      });

      for (const categoria of Object.values(CATEGORIAS_STATUS)) {
        expect(etapas.some((etapa) => etapa.category === categoria)).toBe(true);
      }

      expect(etapas.filter((e) => e.category === CATEGORIAS_STATUS.GANHO)[0].probabilidade).toBe(
        PROBABILIDADE_GANHO,
      );

      expect(etapas.filter((e) => e.category === CATEGORIAS_STATUS.PERDIDO)[0].probabilidade).toBe(
        0,
      );
    }

    // Nenhuma chave repete em dois funis do tenant (regra por chave não vaza entre funis).
    const todas = await chavesDoTenant(tenantA);
    const funisPorChave = new Map();

    for (const { funil, key } of todas) {
      funisPorChave.set(key, new Set([...(funisPorChave.get(key) ?? []), funil]));
    }

    const repetidas = [...funisPorChave].filter(([, funis]) => funis.size > 1).map(([key]) => key);

    // As de fábrica (Vendas/Pós-venda) não são de modelo: só elas, e só entre si, podem repetir.
    const doModelo = new Set(criados.map(({ funil }) => funil.id));
    const colisoes = todas
      .filter(({ funil, key }) => doModelo.has(funil) && repetidas.includes(key))
      .map(({ key }) => key);

    expect(colisoes).toEqual([]);
  });

  it('a rota antiga { nome, tipo } continua criando, com a lista inicial do tipo', async () => {
    const { status, dados } = await chamar('POST', URL_FUNIS, {
      nome: 'Recompra',
      tipo: TIPOS_PIPELINE.VENDAS,
    });

    expect(status).toBe(HTTP_STATUS.CREATED);

    expect((await etapasDoFunil(dados.id)).map((etapa) => etapa.key)).toEqual([
      'novo',
      'ganho',
      'perdido',
    ]);
  });

  it('o limite vem da configuração e muda sem deploy', async () => {
    const usados = await totalDeFunis(tenantA);

    await definirLimite(tenantA, usados);

    const cheio = await chamar('POST', URL_FUNIS, { nome: 'Extra', modeloId: 'em_branco' });

    expect(cheio.status).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(cheio.corpo.error.fields.pipeline[0]).toContain(`${usados} funis`);
    expect(cheio.corpo.error.fields.pipeline[0]).not.toContain('Vendas e Pós-venda');

    expect((await chamar('GET', URL_MODELOS)).dados).toMatchObject({ limite: usados, usados });

    await definirLimite(tenantA, usados + 1);

    const liberado = await chamar('POST', URL_FUNIS, { nome: 'Extra', modeloId: 'em_branco' });

    expect(liberado.status).toBe(HTTP_STATUS.CREATED);
  });

  it('duas criações simultâneas com uma vaga: só uma passa', async () => {
    const usados = await totalDeFunis(tenantA);

    await definirLimite(tenantA, usados + 1);

    const resultados = await Promise.all(
      Array.from({ length: PEDIDOS_SIMULTANEOS }, () =>
        chamar('POST', URL_FUNIS, { nome: 'Corrida', modeloId: 'vendas_simples' }),
      ),
    );

    expect(resultados.map((r) => r.status).sort()).toEqual([
      HTTP_STATUS.CREATED,
      HTTP_STATUS.BAD_REQUEST,
    ]);

    expect(await totalDeFunis(tenantA)).toBe(usados + 1);
  });

  it('isolamento: o outro tenant tem o próprio limite, uso e funis', async () => {
    const { dados } = await chamar('GET', URL_MODELOS, undefined, token(tenantB, donoB, 'DONO'));

    expect(dados).toMatchObject({ limite: PIPELINES.LIMITE_POR_TENANT, usados: FUNIS_DE_FABRICA });
    expect(await totalDeFunis(tenantB)).toBe(FUNIS_DE_FABRICA);

    const criado = await chamar(
      'POST',
      URL_FUNIS,
      { nome: 'Do B', modeloId: 'vendas_simples' },
      token(tenantB, donoB, 'DONO'),
    );

    // As chaves de A não influenciam B: as do modelo só desviam das que já existem em B.
    const chaves = (await etapasDoFunil(criado.dados.id)).map((etapa) => etapa.key);
    const emB = (await chavesDoTenant(tenantB)).filter(({ funil }) => funil !== criado.dados.id);

    expect(new Set(chaves).size).toBe(chaves.length);
    expect(chaves.filter((chave) => emB.some(({ key }) => key === chave))).toEqual([]);
  });
});
