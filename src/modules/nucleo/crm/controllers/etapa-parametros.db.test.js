import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '#api/app.js';
import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { invalidarFeatures } from '#core/tenant/feature-flags.js';
import { invalidarAcessoModulo } from '#core/tenant/module-access.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { CATEGORIAS_STATUS, CRM_FEATURES, MODULO_CRM } from '../constants.js';
import { definirParametrosDaEtapa } from '../services/etapa-parametros.service.js';
import { reconciliarTenant } from '../services/reconcile.service.js';

/**
 * Dias para esfriar e probabilidade num lugar só (S2-010), contra o Postgres: as rotas antigas
 * (inatividade e status do funil) e o service único gravam a mesma linha, salvar sem editar não
 * perde valor, renomear não zera os dias, etapa que fecha perde os dias, flag, papel e tenant.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com
 * `CRM_DB_TESTS=1`, num banco de dev.
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const DIAS_PELA_INATIVIDADE = 9;
const DIAS_PELO_FUNIL = 12;
const DIAS_PELO_SERVICE = 15;
const DIAS_DO_NOME = 5;
const DIAS_DA_ETAPA_NOVA = 4;
const PROBABILIDADE_NOVA = 35;
const PROBABILIDADE_DA_ETAPA_NOVA = 30;
const PROBABILIDADE_GANHO = 100;
const URL_FUNIS = '/crm/configuracoes/pipelines';
const URL_INATIVIDADE = '/crm/configuracoes/inatividade';

rodar(
  'dias e probabilidade da etapa num service só (CRM_DB_TESTS=1)',
  { timeout: TIMEOUT_MS },
  () => {
    const prisma = getAdminClient();
    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const donoA = randomUUID();
    const operadorA = randomUUID();
    const donoB = randomUUID();
    let app;
    let vendas;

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

    /** `stale_days` e `default_probability` de todas as etapas do tenant. */
    const fotografia = (tenantId) =>
      prisma.$queryRaw`
      SELECT id::text, stale_days::int AS dias, default_probability::int AS probabilidade
      FROM modulo_crm.crm_option
      WHERE kind = 'status' AND tenant_id = ${tenantId}::uuid
      ORDER BY id
    `;

    const linha = async (opcaoId) =>
      (
        await prisma.$queryRaw`
        SELECT label, category, stale_days::int AS dias,
               default_probability::int AS probabilidade, updated_at
        FROM modulo_crm.crm_option
        WHERE id = ${opcaoId}::uuid
      `
      )[0];

    const funis = async (jwt = comoDonoA()) =>
      (await chamar('GET', URL_FUNIS, undefined, jwt)).dados;
    const etapa = (funil, chave) => funil.status.find((opcao) => opcao.key === chave);
    const urlEtapa = (funilId, opcaoId) => `${URL_FUNIS}/${funilId}/status/${opcaoId}`;

    async function ligarFlag(tenantId) {
      await prisma.tenantModuleFeature.createMany({
        data: [{ tenantId, moduleKey: MODULO_CRM, featureKey: CRM_FEATURES.INATIVIDADE }],
        skipDuplicates: true,
      });

      await invalidarFeatures(tenantId);
    }

    async function desligarFlag(tenantId) {
      await prisma.tenantModuleFeature.deleteMany({
        where: { tenantId, featureKey: CRM_FEATURES.INATIVIDADE },
      });

      await invalidarFeatures(tenantId);
    }

    beforeAll(async () => {
      app = await buildApp({
        config: {
          APP_NAME: 'crm-etapa-parametros',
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
            nome: `SMOKE etapa ${nome}`,
            subdomain: `smoke-etp${nome}-${id.slice(0, TAMANHO_SUFIXO)}`.toLowerCase(),
          },
        });

        await prisma.tenantModule.create({ data: { tenantId: id, moduleKey: 'crm' } });
        await invalidarAcessoModulo(id);
        await reconciliarTenant(id);
        await ligarFlag(id);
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

      vendas = (await funis()).find((funil) => funil.padrao);
    });

    afterAll(async () => {
      await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
      await app?.close();
      await encerrarCache();
    });

    it('salvar sem editar nada (editor e Inatividade): nenhuma etapa muda dias ou probabilidade', async () => {
      const antes = await fotografia(tenantA);

      for (const funil of await funis()) {
        // O editor manda só o que mudou: sem edição, no máximo o nome de cada etapa.
        for (const opcao of funil.status) {
          const { status } = await chamar('PUT', urlEtapa(funil.id, opcao.id), {
            label: opcao.label,
          });

          expect(status).toBe(HTTP_STATUS.OK);
        }

        // A rota antiga regravando o mapa que ela mesma devolveu.
        const { dados: atuais } = await chamar('GET', `${URL_INATIVIDADE}?pipelineId=${funil.id}`);
        const mapa = Object.fromEntries(atuais.map((item) => [item.key, item.dias]));
        const salvo = await chamar('PUT', `${URL_INATIVIDADE}?pipelineId=${funil.id}`, {
          status: mapa,
        });

        expect(salvo.status).toBe(HTTP_STATUS.OK);
      }

      expect(await fotografia(tenantA)).toEqual(antes);
    });

    it('a rota de inatividade, a de status e o service gravam a mesma linha', async () => {
      const novo = etapa(vendas, 'novo');
      const inicio = await linha(novo.id);

      const pelaInatividade = await chamar('PUT', `${URL_INATIVIDADE}?pipelineId=${vendas.id}`, {
        status: { novo: DIAS_PELA_INATIVIDADE },
      });

      expect(pelaInatividade.status).toBe(HTTP_STATUS.OK);

      expect(pelaInatividade.dados.find((item) => item.key === 'novo').dias).toBe(
        DIAS_PELA_INATIVIDADE,
      );

      const depoisDaInatividade = await linha(novo.id);

      expect(depoisDaInatividade.dias).toBe(DIAS_PELA_INATIVIDADE);
      expect(depoisDaInatividade.updated_at.getTime()).toBeGreaterThan(inicio.updated_at.getTime());

      const peloFunil = await chamar('PUT', urlEtapa(vendas.id, novo.id), {
        staleDays: DIAS_PELO_FUNIL,
        probabilidadePadrao: PROBABILIDADE_NOVA,
      });

      expect(peloFunil.status).toBe(HTTP_STATUS.OK);

      expect(peloFunil.dados).toMatchObject({
        id: novo.id,
        probabilidadePadrao: PROBABILIDADE_NOVA,
      });

      // Contrato das respostas de escrita mantido: sem `staleDays`.
      expect(peloFunil.dados).not.toHaveProperty('staleDays');

      expect(await linha(novo.id)).toMatchObject({
        dias: DIAS_PELO_FUNIL,
        probabilidade: PROBABILIDADE_NOVA,
      });

      await definirParametrosDaEtapa(
        tenantA,
        { etapa: novo, staleDays: DIAS_PELO_SERVICE },
        { pipelineId: vendas.id },
      );

      expect(await linha(novo.id)).toMatchObject({
        dias: DIAS_PELO_SERVICE,
        probabilidade: PROBABILIDADE_NOVA,
      });

      const lida = etapa(
        (await funis()).find((funil) => funil.id === vendas.id),
        'novo',
      );

      expect(lida).toMatchObject({
        staleDays: DIAS_PELO_SERVICE,
        probabilidadePadrao: PROBABILIDADE_NOVA,
      });
    });

    it('salvar só o nome não zera os dias nem a probabilidade; null desliga os dias', async () => {
      const novo = etapa(vendas, 'novo');

      await chamar('PUT', urlEtapa(vendas.id, novo.id), { staleDays: DIAS_DO_NOME });

      const antes = await linha(novo.id);
      const renomeado = await chamar('PUT', urlEtapa(vendas.id, novo.id), {
        label: 'Entrada nova',
      });

      expect(renomeado.status).toBe(HTTP_STATUS.OK);

      expect(await linha(novo.id)).toMatchObject({
        label: 'Entrada nova',
        dias: DIAS_DO_NOME,
        probabilidade: antes.probabilidade,
      });

      await chamar('PUT', urlEtapa(vendas.id, novo.id), { staleDays: null });

      expect(await linha(novo.id)).toMatchObject({
        dias: null,
        probabilidade: antes.probabilidade,
      });
    });

    it('etapa aberta que vira ganho perde os dias e fica com 100%', async () => {
      const criada = await chamar('POST', `${URL_FUNIS}/${vendas.id}/status`, {
        label: 'Fechamento rápido',
        category: CATEGORIAS_STATUS.ABERTO,
        staleDays: DIAS_DA_ETAPA_NOVA,
        probabilidadePadrao: PROBABILIDADE_DA_ETAPA_NOVA,
      });

      expect(criada.status).toBe(HTTP_STATUS.CREATED);

      expect(await linha(criada.dados.id)).toMatchObject({
        dias: DIAS_DA_ETAPA_NOVA,
        probabilidade: PROBABILIDADE_DA_ETAPA_NOVA,
      });

      const comDias = await chamar('PUT', urlEtapa(vendas.id, criada.dados.id), {
        category: CATEGORIAS_STATUS.GANHO,
        staleDays: DIAS_DA_ETAPA_NOVA,
      });

      expect(comDias.status).toBe(HTTP_STATUS.BAD_REQUEST);

      const virouGanho = await chamar('PUT', urlEtapa(vendas.id, criada.dados.id), {
        category: CATEGORIAS_STATUS.GANHO,
      });

      expect(virouGanho.status).toBe(HTTP_STATUS.OK);

      expect(await linha(criada.dados.id)).toMatchObject({
        category: CATEGORIAS_STATUS.GANHO,
        dias: null,
        probabilidade: PROBABILIDADE_GANHO,
      });
    });

    it('ganho e perdido têm probabilidade fixa e não esfriam', async () => {
      const ganho = etapa(vendas, 'ganho');
      const perdido = etapa(vendas, 'perdido');

      for (const [opcao, corpo] of [
        [ganho, { probabilidadePadrao: PROBABILIDADE_NOVA }],
        [perdido, { probabilidadePadrao: PROBABILIDADE_NOVA }],
        [ganho, { staleDays: DIAS_DO_NOME }],
      ]) {
        const { status } = await chamar('PUT', urlEtapa(vendas.id, opcao.id), corpo);

        expect(status).toBe(HTTP_STATUS.BAD_REQUEST);
      }

      const pelaInatividade = await chamar('PUT', `${URL_INATIVIDADE}?pipelineId=${vendas.id}`, {
        status: { ganho: DIAS_DO_NOME },
      });

      expect(pelaInatividade.status).toBe(HTTP_STATUS.BAD_REQUEST);
      expect(pelaInatividade.corpo.error.fields['status.ganho'][0]).toContain('não esfria');
    });

    it('flag crm.inatividade desligada: dias dão 403 nas duas rotas; probabilidade continua', async () => {
      const novo = etapa(vendas, 'novo');
      const antes = await linha(novo.id);

      await desligarFlag(tenantA);

      try {
        const peloFunil = await chamar('PUT', urlEtapa(vendas.id, novo.id), {
          staleDays: DIAS_PELO_FUNIL,
        });
        const pelaInatividade = await chamar('PUT', `${URL_INATIVIDADE}?pipelineId=${vendas.id}`, {
          status: { novo: DIAS_PELO_FUNIL },
        });

        expect(peloFunil.status).toBe(HTTP_STATUS.FORBIDDEN);
        expect(pelaInatividade.status).toBe(HTTP_STATUS.FORBIDDEN);
        expect((await linha(novo.id)).dias).toBe(antes.dias);

        const probabilidade = await chamar('PUT', urlEtapa(vendas.id, novo.id), {
          probabilidadePadrao: PROBABILIDADE_DA_ETAPA_NOVA,
        });

        expect(probabilidade.status).toBe(HTTP_STATUS.OK);

        expect(await linha(novo.id)).toMatchObject({
          dias: antes.dias,
          probabilidade: PROBABILIDADE_DA_ETAPA_NOVA,
        });
      } finally {
        await ligarFlag(tenantA);
      }
    });

    it('OPERADOR não grava dias nem probabilidade: 403 nas duas rotas', async () => {
      const novo = etapa(vendas, 'novo');
      const antes = await fotografia(tenantA);
      const operador = token(tenantA, operadorA, 'OPERADOR');

      const peloFunil = await chamar(
        'PUT',
        urlEtapa(vendas.id, novo.id),
        { staleDays: DIAS_PELO_FUNIL, probabilidadePadrao: PROBABILIDADE_NOVA },
        operador,
      );
      const pelaInatividade = await chamar(
        'PUT',
        URL_INATIVIDADE,
        { status: { novo: DIAS_PELO_FUNIL } },
        operador,
      );

      expect(peloFunil.status).toBe(HTTP_STATUS.FORBIDDEN);
      expect(pelaInatividade.status).toBe(HTTP_STATUS.FORBIDDEN);
      expect(await fotografia(tenantA)).toEqual(antes);
    });

    it('isolamento: o dono de outro tenant não alcança a etapa, nem pelo service', async () => {
      const novo = etapa(vendas, 'novo');
      const antes = await fotografia(tenantA);
      const donoDeB = token(tenantB, donoB, 'DONO');

      const peloFunil = await chamar(
        'PUT',
        urlEtapa(vendas.id, novo.id),
        { staleDays: DIAS_PELO_FUNIL },
        donoDeB,
      );
      const pelaInatividade = await chamar(
        'PUT',
        `${URL_INATIVIDADE}?pipelineId=${vendas.id}`,
        { status: { novo: DIAS_PELO_FUNIL } },
        donoDeB,
      );

      expect(peloFunil.status).toBe(HTTP_STATUS.NOT_FOUND);
      expect(pelaInatividade.status).toBe(HTTP_STATUS.NOT_FOUND);

      const peloService = await definirParametrosDaEtapa(
        tenantB,
        { etapa: novo, staleDays: DIAS_PELO_FUNIL },
        { pipelineId: vendas.id },
      );

      expect(peloService).toBeUndefined();
      expect(await fotografia(tenantA)).toEqual(antes);
    });
  },
);
