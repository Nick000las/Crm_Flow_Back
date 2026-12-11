import { randomUUID } from 'node:crypto';
import { URLSearchParams } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '#api/app.js';
import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { invalidarFeatures } from '#core/tenant/feature-flags.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { CRM_FEATURES, MODULO_CRM } from '../constants.js';
import { reconciliarTenant } from '../services/reconcile.service.js';

/**
 * S2-012: `GET /crm/oportunidades`, a lista de Negócios. Cobre paginação estável, filtros,
 * visibilidade de funil por papel, isolamento de tenant e arquivadas fora do padrão. GRAVA no banco
 * de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com `CRM_DB_TESTS=1`.
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const SETE = 7;
const TRES = 3;
const QUATRO = 4;
const DUAS_DE_RECOMPRA = 2;
const DOIS = 2;
const TAMANHO_PADRAO = 25;

rodar('lista de oportunidades (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantId = randomUUID();
  const outroTenantId = randomUUID();
  const donoId = randomUUID();
  const operadorId = randomUUID();
  const outroDonoId = randomUUID();
  let app;
  let vendas;
  let recompra;
  /** Oportunidades de Vendas criadas na ordem, com a pessoa. */
  const criadas = [];

  const operador = { papel: 'OPERADOR', userId: operadorId };

  async function chamar(
    method,
    url,
    payload,
    { papel = 'DONO', userId = donoId, tenant = tenantId } = {},
  ) {
    const token = app.jwt.access.sign({ tenantId: tenant, userId, role: papel });
    const resposta = await app.inject({
      method,
      url,
      payload,
      headers: { authorization: `Bearer ${token}` },
    });
    const corpo = resposta.body ? JSON.parse(resposta.body) : null;

    return { status: resposta.statusCode, corpo, dados: corpo?.data };
  }

  const ok = async (promessa, status = HTTP_STATUS.OK) => {
    const resposta = await promessa;

    expect(resposta.status, JSON.stringify(resposta.corpo)).toBe(status);

    return resposta.dados;
  };

  const lista = (consulta = {}, opcoes) => {
    const query = new URLSearchParams(consulta).toString();

    return chamar('GET', `/crm/oportunidades${query ? `?${query}` : ''}`, undefined, opcoes);
  };
  const listar = (consulta, opcoes) => ok(lista(consulta, opcoes));
  const ids = (resposta) => resposta.itens.map((item) => item.id);

  const novaPessoa = async (nome) =>
    (
      await ok(
        chamar('POST', '/crm/leads', { nome, email: `${randomUUID()}@smoke.test` }),
        HTTP_STATUS.CREATED,
      )
    ).id;
  const oportunidadesDa = (leadId) => ok(chamar('GET', `/crm/leads/${leadId}/oportunidades`));
  const ocultar = (id, oculto) =>
    ok(chamar('PUT', `/crm/configuracoes/pipelines/${id}`, { visivelOperador: !oculto }));

  async function criarTenant(id, dono) {
    await prisma.tenant.create({
      data: { id, nome: 'SMOKE lista', subdomain: `smoke-lista-${id.slice(0, TAMANHO_SUFIXO)}` },
    });

    await prisma.usuario.create({
      data: {
        id: dono,
        tenantId: id,
        nome: 'Dono',
        email: `${dono}@smoke.test`,
        senhaHash: 'test',
        role: 'DONO',
      },
    });

    await prisma.tenantModule.create({ data: { tenantId: id, moduleKey: MODULO_CRM } });

    await prisma.tenantModuleFeature.create({
      data: { tenantId: id, moduleKey: MODULO_CRM, featureKey: CRM_FEATURES.ARQUIVO },
    });

    await invalidarFeatures(id);
    await reconciliarTenant(id);
  }

  beforeAll(async () => {
    await criarTenant(tenantId, donoId);
    await criarTenant(outroTenantId, outroDonoId);

    await prisma.usuario.create({
      data: {
        id: operadorId,
        tenantId,
        nome: 'Operador',
        email: `${operadorId}@smoke.test`,
        senhaHash: 'test',
        role: 'OPERADOR',
      },
    });

    app = await buildApp({
      config: {
        APP_NAME: 'crm-lista',
        NODE_ENV: 'test',
        CORS_ORIGIN: '*',
        JWT_SECRET: 'local-test-secret-access-only',
        JWT_REFRESH_SECRET: 'local-test-secret-refresh-only',
      },
    });

    [vendas] = await ok(chamar('GET', '/crm/configuracoes/pipelines'));

    recompra = await ok(
      chamar('POST', '/crm/configuracoes/pipelines', { nome: 'Recompra', tipo: 'sales' }),
      HTTP_STATUS.CREATED,
    );

    for (let numero = 1; numero <= SETE; numero += 1) {
      const nome = `Pessoa ${String(numero).padStart(DOIS, '0')}`;
      const leadId = await novaPessoa(nome);
      const [deal] = await oportunidadesDa(leadId);

      criadas.push({ id: deal.id, leadId, nome });
    }

    // Duas pessoas ganham uma segunda oportunidade no outro funil, com título.
    for (const [indice, titulo] of [
      [0, 'Contrato anual'],
      [1, 'Upgrade do plano'],
    ]) {
      const extra = await ok(
        chamar('POST', `/crm/leads/${criadas[indice].leadId}/oportunidades`, {
          pipelineId: recompra.id,
          titulo,
        }),
        HTTP_STATUS.CREATED,
      );

      criadas[indice].recompraId = extra.id;
    }
  });

  afterAll(async () => {
    for (const id of [tenantId, outroTenantId]) {
      await prisma.$executeRaw`DELETE FROM modulo_crm.leads WHERE tenant_id = ${id}::uuid`;
      await prisma.$executeRaw`DELETE FROM modulo_crm.crm_event WHERE tenant_id = ${id}::uuid`;
      await prisma.tenant.deleteMany({ where: { id } });
    }

    await app?.close();
    await encerrarCache();
  });

  it('traz a pessoa, o funil e a etapa, com total e página', async () => {
    const resposta = await listar({ pipelineId: vendas.id, ordem: 'nome', direcao: 'asc' });

    expect(resposta).toMatchObject({ total: SETE, pagina: 1, tamanho: TAMANHO_PADRAO });

    expect(resposta.itens[0]).toMatchObject({
      leadId: criadas[0].leadId,
      pessoaNome: 'Pessoa 01',
      funilNome: vendas.nome,
      pipelineId: vendas.id,
      status: 'novo',
      categoria: 'aberto',
    });

    expect(resposta.itens[0].etapaNome).toBeTruthy();
    expect(resposta.itens[0]).toHaveProperty('ultimaInteracaoEm');
  });

  it('a paginação é estável: páginas seguidas cobrem tudo, sem repetir nem pular', async () => {
    const vistos = [];

    for (const pagina of [1, DOIS, TRES]) {
      const resposta = await listar({
        pipelineId: vendas.id,
        tamanho: TRES,
        pagina,
        ordem: 'criadoEm',
        direcao: 'asc',
      });

      expect(resposta.total).toBe(SETE);
      vistos.push(...ids(resposta));
    }

    expect(vistos).toEqual(criadas.map((item) => item.id));
    expect(ids(await listar({ pipelineId: vendas.id, tamanho: TRES, pagina: QUATRO }))).toEqual([]);
  });

  it('filtra por funil, etapa, status e responsável', async () => {
    expect((await listar({ pipelineId: recompra.id })).total).toBe(DUAS_DE_RECOMPRA);

    await ok(chamar('PATCH', `/crm/oportunidades/${criadas[2].id}/status`, { status: 'proposta' }));
    await ok(chamar('PATCH', `/crm/oportunidades/${criadas[3].id}/status`, { status: 'ganho' }));

    expect(ids(await listar({ pipelineId: vendas.id, etapa: 'proposta' }))).toEqual([
      criadas[2].id,
    ]);

    expect(ids(await listar({ pipelineId: vendas.id, categoria: 'ganho' }))).toEqual([
      criadas[3].id,
    ]);

    expect((await listar({ pipelineId: vendas.id, categoria: 'aberto' })).total).toBe(SETE - 1);

    const atual = (await oportunidadesDa(criadas[4].leadId)).find(
      (item) => item.pipelineId === vendas.id,
    );

    await ok(
      chamar('PUT', `/crm/oportunidades/${criadas[4].id}`, {
        responsavelId: operadorId,
        expectedUpdatedAt: atual.atualizadaEm,
      }),
    );

    const doOperador = await listar({ responsavelId: operadorId });

    expect(ids(doOperador)).toEqual([criadas[4].id]);
    expect(doOperador.itens[0].responsavelId).toBe(operadorId);
  });

  it('busca pelo nome da pessoa e pelo título da oportunidade', async () => {
    expect(ids(await listar({ busca: 'Pessoa 05' }))).toEqual([criadas[4].id]);

    const porTitulo = await listar({ busca: 'upgrade' });

    expect(ids(porTitulo)).toEqual([criadas[1].recompraId]);
    expect(porTitulo.itens[0]).toMatchObject({ titulo: 'Upgrade do plano', funilNome: 'Recompra' });
    // `%` e `_` valem como texto, não como curinga.
    expect((await listar({ busca: '%' })).total).toBe(0);
  });

  it('ordena por nome e por título, nos dois sentidos, com desempate pelo id', async () => {
    const asc = await listar({ pipelineId: vendas.id, ordem: 'nome', direcao: 'asc' });
    const desc = await listar({ pipelineId: vendas.id, ordem: 'nome', direcao: 'desc' });

    expect(asc.itens.map((item) => item.pessoaNome)).toEqual(
      desc.itens.map((item) => item.pessoaNome).reverse(),
    );

    expect(asc.itens[0].pessoaNome).toBe('Pessoa 01');

    const porTitulo = await listar({ pipelineId: recompra.id, ordem: 'titulo', direcao: 'asc' });

    expect(porTitulo.itens.map((item) => item.titulo)).toEqual([
      'Contrato anual',
      'Upgrade do plano',
    ]);

    expect((await lista({ ordem: 'inexistente' })).status).toBe(HTTP_STATUS.BAD_REQUEST);
  });

  it('o operador não vê o funil oculto: some da lista e pedi-lo é 404', async () => {
    const todos = (await listar({})).total;

    await ocultar(recompra.id, true);

    try {
      const doOperador = await listar({}, operador);

      expect(doOperador.itens.map((item) => item.pipelineId)).not.toContain(recompra.id);
      expect(doOperador.total).toBe(todos - DUAS_DE_RECOMPRA);

      expect((await lista({ pipelineId: recompra.id }, operador)).status).toBe(
        HTTP_STATUS.NOT_FOUND,
      );

      // O dono segue vendo tudo.
      expect((await listar({ pipelineId: recompra.id })).total).toBe(DUAS_DE_RECOMPRA);
      expect((await listar({})).total).toBe(todos);
    } finally {
      await ocultar(recompra.id, false);
    }
  });

  it('não vaza entre empresas: outro tenant não vê nada e funil de fora é 404', async () => {
    const fora = { userId: outroDonoId, tenant: outroTenantId };

    expect((await listar({}, fora)).total).toBe(0);
    expect((await lista({ pipelineId: vendas.id }, fora)).status).toBe(HTTP_STATUS.NOT_FOUND);
  });

  it('arquivadas e lixeira ficam fora do padrão e voltam pelo filtro de situação', async () => {
    const alvo = criadas[5];
    const antes = (await listar({})).total;

    await ok(chamar('POST', `/crm/oportunidades/${alvo.id}/arquivar`));

    expect(ids(await listar({ pipelineId: vendas.id }))).not.toContain(alvo.id);
    expect((await listar({})).total).toBe(antes - 1);
    expect(ids(await listar({ situacao: 'arquivadas' }))).toEqual([alvo.id]);

    await ok(chamar('POST', `/crm/oportunidades/${alvo.id}/desarquivar`));
    await ok(chamar('POST', `/crm/oportunidades/${alvo.id}/excluir`));

    expect(ids(await listar({}))).not.toContain(alvo.id);
    expect(ids(await listar({ situacao: 'arquivadas' }))).toEqual([]);

    const naLixeira = await listar({ situacao: 'lixeira' });

    expect(ids(naLixeira)).toEqual([alvo.id]);
    expect(naLixeira.itens[0].excluidaEm).toBeTruthy();

    await ok(chamar('POST', `/crm/oportunidades/${alvo.id}/restaurar`));
    expect(ids(await listar({ pipelineId: vendas.id }))).toContain(alvo.id);
  });

  it('sem a flag crm.arquivo, arquivadas e lixeira são recusadas', async () => {
    await prisma.tenantModuleFeature.deleteMany({
      where: { tenantId, featureKey: CRM_FEATURES.ARQUIVO },
    });

    await invalidarFeatures(tenantId);

    expect((await lista({ situacao: 'lixeira' })).status).toBeGreaterThanOrEqual(
      HTTP_STATUS.BAD_REQUEST,
    );

    expect((await lista({})).status).toBe(HTTP_STATUS.OK);
  });
});
