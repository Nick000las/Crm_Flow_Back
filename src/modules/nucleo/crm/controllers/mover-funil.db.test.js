import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '#api/app.js';
import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { invalidarFeatures } from '#core/tenant/feature-flags.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { CRM_FEATURES, EVENTOS_OPORTUNIDADE, MODULO_CRM, TIPOS_EVENTO_LEAD } from '../constants.js';
import {
  atualizarConfiguracaoCampo,
  listarConfiguracaoCampos,
} from '../services/configuracoes-campos.service.js';
import { reconciliarTenant } from '../services/reconcile.service.js';
import { criarRegra, removerRegra } from '../services/regras.service.js';

/**
 * Mover o negócio para outro funil (S2-015) pela rota `POST /crm/oportunidades/:id/mover-funil`.
 * GRAVA no banco de `DATABASE_URL` (dois tenants SMOKE, apagados no fim): só roda com
 * `CRM_DB_TESTS=1`, num banco descartável.
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 180_000;
const TAMANHO_SUFIXO = 8;
const VALOR = 1500;
const PROBABILIDADE = 80;

rodar('mover negócio para outro funil (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantId = randomUUID();
  const outroTenantId = randomUUID();
  const donoId = randomUUID();
  const operadorId = randomUUID();
  const donoDoOutroId = randomUUID();
  const operador = { papel: 'OPERADOR', userId: operadorId };
  const doOutroTenant = { tenant: outroTenantId, userId: donoDoOutroId };
  let app;
  let vendas;
  let posVenda;

  async function chamar(method, url, payload, opcoes = {}) {
    const { papel = 'DONO', userId = donoId, tenant = tenantId } = opcoes;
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

  const pipelines = (opcoes) =>
    ok(chamar('GET', '/crm/configuracoes/pipelines', undefined, opcoes));
  const etapaDaCategoria = (pipeline, categoria) =>
    pipeline.status.find((etapa) => etapa.ativo && etapa.category === categoria);
  /** A resposta do POST não traz as etapas: relê o funil criado na listagem. */
  const criarFunil = async (nome, tipo) => {
    const { id } = await ok(
      chamar('POST', '/crm/configuracoes/pipelines', { nome, tipo }),
      HTTP_STATUS.CREATED,
    );

    return (await pipelines()).find((pipeline) => pipeline.id === id);
  };
  const moverFunil = (id, corpo, opcoes) =>
    chamar('POST', `/crm/oportunidades/${id}/mover-funil`, corpo, opcoes);
  const oportunidades = (leadId) => ok(chamar('GET', `/crm/leads/${leadId}/oportunidades`));
  const linha = async (id) =>
    (
      await prisma.$queryRaw`
        SELECT pipeline_id::text, status, status_category, won_at, lost_reason, probability_override
        FROM modulo_crm.crm_deal WHERE id = ${id}::uuid
      `
    )[0];
  const cicloDa = async (leadId) =>
    (
      await prisma.$queryRaw`
        SELECT lifecycle_stage FROM modulo_crm.leads WHERE id = ${leadId}::uuid
      `
    )[0].lifecycle_stage;
  const atendimentosDaVenda = async (vendaId) =>
    (
      await prisma.$queryRaw`
        SELECT count(*)::int AS total FROM modulo_crm.crm_deal
        WHERE tenant_id = ${tenantId}::uuid AND source_deal_id = ${vendaId}::uuid
      `
    )[0].total;

  /** Pessoa nova com a oportunidade que nasce em Vendas. */
  const novoNegocio = async (dados = {}) => {
    const lead = await ok(
      chamar('POST', '/crm/leads', {
        nome: 'Pessoa',
        email: `${randomUUID()}@smoke.test`,
        ...dados,
      }),
      HTTP_STATUS.CREATED,
    );
    const [deal] = await oportunidades(lead.id);

    return { leadId: lead.id, deal };
  };

  async function criarTenant(id, nome, usuarios) {
    await prisma.tenant.create({
      data: { id, nome, subdomain: `smoke-funil-${id.slice(0, TAMANHO_SUFIXO)}` },
    });

    await prisma.usuario.createMany({
      data: usuarios.map(({ id: userId, role }) => ({
        id: userId,
        tenantId: id,
        nome: 'Usuário',
        email: `${userId}@smoke.test`,
        senhaHash: 'test',
        role,
      })),
    });

    await prisma.tenantModule.create({ data: { tenantId: id, moduleKey: MODULO_CRM } });

    await prisma.tenantModuleFeature.createMany({
      data: [CRM_FEATURES.LISTAS, CRM_FEATURES.REGRAS, CRM_FEATURES.ATIVIDADES].map(
        (featureKey) => ({
          tenantId: id,
          moduleKey: MODULO_CRM,
          featureKey,
        }),
      ),
    });

    await invalidarFeatures(id);
    await reconciliarTenant(id);

    const campos = await listarConfiguracaoCampos(id);

    for (const chave of ['motivoPerda', 'valor', 'probabilidadeFechamento']) {
      await atualizarConfiguracaoCampo(id, campos.find((c) => c.chave === chave).id, {
        visibilidade: { create_form: true, detail: true, table: true, filter: true },
      });
    }
  }

  beforeAll(async () => {
    await criarTenant(tenantId, 'SMOKE mover funil', [
      { id: donoId, role: 'DONO' },
      { id: operadorId, role: 'OPERADOR' },
    ]);

    await criarTenant(outroTenantId, 'SMOKE mover funil (outro)', [
      { id: donoDoOutroId, role: 'DONO' },
    ]);

    app = await buildApp({
      config: {
        APP_NAME: 'crm-mover-funil',
        NODE_ENV: 'test',
        CORS_ORIGIN: '*',
        JWT_SECRET: 'local-test-secret-access-only',
        JWT_REFRESH_SECRET: 'local-test-secret-refresh-only',
      },
    });

    [vendas, posVenda] = await pipelines();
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

  it('move de funil e etapa, grava histórico "Movido de…" e o evento com origem e destino', async () => {
    const { leadId, deal } = await novoNegocio();
    const destino = etapaDaCategoria(posVenda, 'aberto');

    await ok(
      chamar('PUT', `/crm/oportunidades/${deal.id}`, {
        probabilidadeFechamento: PROBABILIDADE,
        expectedUpdatedAt: deal.atualizadaEm,
      }),
    );

    const [atual] = await oportunidades(leadId);
    const movida = await ok(
      moverFunil(deal.id, {
        pipelineId: posVenda.id,
        status: destino.key,
        expectedUpdatedAt: atual.atualizadaEm,
      }),
    );

    expect(movida).toMatchObject({
      id: deal.id,
      pipelineId: posVenda.id,
      pipelineAnteriorId: vendas.id,
      status: destino.key,
      probabilidadeFechamento: null,
      avisos: [expect.objectContaining({ codigo: 'PROBABILIDADE_REDEFINIDA' })],
    });

    expect(await linha(deal.id)).toMatchObject({
      pipeline_id: posVenda.id,
      status: destino.key,
      probability_override: null,
    });

    const [historico] = await prisma.$queryRaw`
      SELECT tipo, detalhes FROM modulo_crm.crm_lead_event
      WHERE tenant_id = ${tenantId}::uuid AND detalhes->>'oportunidadeId' = ${deal.id}
        AND tipo = ${TIPOS_EVENTO_LEAD.OPORTUNIDADE_MOVIDA_DE_FUNIL}
    `;

    expect(historico.detalhes).toMatchObject({
      resumo: `Movido de ${vendas.nome} para ${posVenda.nome}`,
      pipelineId: posVenda.id,
      pipelineAnteriorId: vendas.id,
      statusAnterior: deal.status,
    });

    const eventos = await prisma.$queryRaw`
      SELECT payload FROM modulo_crm.crm_event
      WHERE tenant_id = ${tenantId}::uuid AND entidade_id = ${deal.id}::uuid
        AND tipo = ${EVENTOS_OPORTUNIDADE.FUNIL_MUDOU}
    `;

    expect(eventos).toEqual([
      {
        payload: expect.objectContaining({
          leadId,
          pipelineId: posVenda.id,
          status: destino.key,
          pipelineAnteriorId: vendas.id,
          statusAnterior: deal.status,
        }),
      },
    ]);

    // O outbox não leva nomes: só ids, chaves e categorias.
    expect(eventos[0].payload).not.toHaveProperty('resumo');

    // A timeline mostra o movimento na categoria Ciclo de vida.
    const timeline = await ok(chamar('GET', `/crm/leads/${leadId}/historico?pagina=1&tamanho=20`));

    expect(timeline.itens).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          tipo: TIPOS_EVENTO_LEAD.OPORTUNIDADE_MOVIDA_DE_FUNIL,
          categorias: ['ciclo'],
        }),
      ]),
    );
  });

  it('destino perdido exige o motivo; com ele, grava o motivo', async () => {
    const { deal } = await novoNegocio();
    const cancelado = etapaDaCategoria(posVenda, 'perdido');

    const semMotivo = await moverFunil(deal.id, { pipelineId: posVenda.id, status: cancelado.key });

    expect(semMotivo.status).toBe(HTTP_STATUS.BAD_REQUEST);
    expect(semMotivo.corpo.error.code).toBe(ERROR_CODES.CAMPOS_OBRIGATORIOS);
    expect(semMotivo.corpo.error.fields).toHaveProperty('motivoPerda');
    expect((await linha(deal.id)).pipeline_id).toBe(vendas.id);

    await ok(
      moverFunil(deal.id, {
        pipelineId: posVenda.id,
        status: cancelado.key,
        motivoPerda: 'preco',
      }),
    );

    expect(await linha(deal.id)).toMatchObject({
      pipeline_id: posVenda.id,
      status_category: 'perdido',
      lost_reason: 'preco',
    });
  });

  it('respeita a obrigatoriedade de campos da etapa de destino', async () => {
    const campos = await listarConfiguracaoCampos(tenantId);
    const regra = await criarRegra(tenantId, {
      kind: 'required_from_status',
      campoId: campos.find((campo) => campo.chave === 'valor').id,
      condicao: { categorias: ['ganho'] },
    });
    const concluido = etapaDaCategoria(posVenda, 'ganho');

    try {
      const { deal } = await novoNegocio();
      const recusa = await moverFunil(deal.id, { pipelineId: posVenda.id, status: concluido.key });

      expect(recusa.status).toBe(HTTP_STATUS.BAD_REQUEST);
      expect(recusa.corpo.error.code).toBe(ERROR_CODES.CAMPOS_OBRIGATORIOS);
      expect(recusa.corpo.error.fields).toHaveProperty('valor');
      expect((await linha(deal.id)).pipeline_id).toBe(vendas.id);

      const { deal: comValor } = await novoNegocio({ valor: VALOR });

      await ok(moverFunil(comValor.id, { pipelineId: posVenda.id, status: concluido.key }));
    } finally {
      await removerRegra(tenantId, regra.id);
    }
  });

  it('venda ganha levada para o Pós-venda muda o ciclo da pessoa (cliente = ganho em Vendas)', async () => {
    const { leadId, deal } = await novoNegocio();

    await ok(chamar('PATCH', `/crm/oportunidades/${deal.id}/status`, { status: 'ganho' }));

    expect(await cicloDa(leadId)).toBe('cliente');

    await ok(
      moverFunil(deal.id, {
        pipelineId: posVenda.id,
        status: etapaDaCategoria(posVenda, 'ganho').key,
      }),
    );

    // Sem venda ganha em funil de Vendas; o atendimento automático (aberto) a deixa "em negociação".
    expect(await cicloDa(leadId)).toBe('oportunidade');
    // Ganho → ganho: a data do ganho fica.
    expect((await linha(deal.id)).won_at).not.toBeNull();

    // De volta à etapa ganha de Vendas, volta a ser cliente.
    await ok(moverFunil(deal.id, { pipelineId: vendas.id, status: 'ganho' }));

    expect(await cicloDa(leadId)).toBe('cliente');
  });

  it('mover não recria o pós-venda automático: um por venda de origem', async () => {
    const segundaVendas = await criarFunil('Vendas B2B', 'sales');
    const segundoPos = await criarFunil('Pós-venda B2B', 'service');

    await ok(
      chamar('PUT', `/crm/configuracoes/pipelines/${segundoPos.id}`, {
        automacao: {
          ativa: true,
          origemId: segundaVendas.id,
          statusInicial: etapaDaCategoria(segundoPos, 'aberto').key,
        },
      }),
    );

    try {
      const { deal } = await novoNegocio();

      await ok(chamar('PATCH', `/crm/oportunidades/${deal.id}/status`, { status: 'ganho' }));

      expect(await atendimentosDaVenda(deal.id)).toBe(1);

      // Reabre e é ganha de novo, agora no outro funil de Vendas, cuja automação cria em outro
      // Pós-venda: a venda já gerou o seu, então nada nasce.
      await ok(chamar('PATCH', `/crm/oportunidades/${deal.id}/status`, { status: 'novo' }));

      await ok(
        moverFunil(deal.id, {
          pipelineId: segundaVendas.id,
          status: etapaDaCategoria(segundaVendas, 'ganho').key,
        }),
      );

      expect(await atendimentosDaVenda(deal.id)).toBe(1);

      // Ida e volta entre os funis também não.
      await ok(
        moverFunil(deal.id, {
          pipelineId: posVenda.id,
          status: etapaDaCategoria(posVenda, 'aberto').key,
        }),
      );

      await ok(moverFunil(deal.id, { pipelineId: vendas.id, status: 'ganho' }));

      expect(await atendimentosDaVenda(deal.id)).toBe(1);
    } finally {
      await prisma.$executeRaw`
        DELETE FROM modulo_crm.crm_deal
        WHERE tenant_id = ${tenantId}::uuid
          AND pipeline_id = ANY(${[segundaVendas.id, segundoPos.id]}::uuid[])
      `;

      await ok(chamar('DELETE', `/crm/configuracoes/pipelines/${segundoPos.id}`));
      await ok(chamar('DELETE', `/crm/configuracoes/pipelines/${segundaVendas.id}`));
    }
  });

  it('versão antiga é 409, com o estado atual, e nada muda', async () => {
    const { deal } = await novoNegocio();

    await ok(
      chamar('PUT', `/crm/oportunidades/${deal.id}`, {
        titulo: 'Mudou',
        expectedUpdatedAt: deal.atualizadaEm,
      }),
    );

    const conflito = await moverFunil(deal.id, {
      pipelineId: posVenda.id,
      status: etapaDaCategoria(posVenda, 'aberto').key,
      expectedUpdatedAt: deal.atualizadaEm,
    });

    expect(conflito.status).toBe(HTTP_STATUS.CONFLICT);
    expect(conflito.corpo.error.details.atual).toMatchObject({ id: deal.id, titulo: 'Mudou' });
    expect((await linha(deal.id)).pipeline_id).toBe(vendas.id);
  });

  it('arquivado e na lixeira ficam fora', async () => {
    const destino = { pipelineId: posVenda.id, status: etapaDaCategoria(posVenda, 'aberto').key };
    const { deal: arquivada } = await novoNegocio();
    const { deal: excluida } = await novoNegocio();

    await ok(chamar('POST', `/crm/oportunidades/${arquivada.id}/arquivar`));
    await ok(chamar('POST', `/crm/oportunidades/${excluida.id}/excluir`));

    expect((await moverFunil(arquivada.id, destino)).status).toBe(HTTP_STATUS.CONFLICT);
    expect((await moverFunil(excluida.id, destino)).status).toBe(HTTP_STATUS.NOT_FOUND);
    expect((await linha(arquivada.id)).pipeline_id).toBe(vendas.id);
    expect((await linha(excluida.id)).pipeline_id).toBe(vendas.id);
  });

  it('funil desativado, o mesmo funil ou etapa de outro funil são 400', async () => {
    const { deal } = await novoNegocio();
    const extra = await criarFunil('Desativado', 'sales');

    await ok(chamar('PUT', `/crm/configuracoes/pipelines/${extra.id}`, { ativo: false }));

    try {
      const pedidos = [
        { pipelineId: extra.id, status: etapaDaCategoria(extra, 'aberto').key },
        { pipelineId: vendas.id, status: 'ganho' },
        { pipelineId: posVenda.id, status: 'nao_existe' },
      ];

      for (const pedido of pedidos) {
        const resposta = await moverFunil(deal.id, pedido);

        expect(resposta.status, JSON.stringify(pedido)).toBe(HTTP_STATUS.BAD_REQUEST);
      }

      expect((await linha(deal.id)).pipeline_id).toBe(vendas.id);
    } finally {
      await ok(chamar('DELETE', `/crm/configuracoes/pipelines/${extra.id}`));
    }
  });

  it('OPERADOR: funil oculto é 403; negócio em funil oculto é 404; visível move', async () => {
    const { deal } = await novoNegocio();
    const destino = { pipelineId: posVenda.id, status: etapaDaCategoria(posVenda, 'aberto').key };

    await ok(
      chamar('PUT', `/crm/configuracoes/pipelines/${posVenda.id}`, { visivelOperador: false }),
    );

    try {
      const oculto = await moverFunil(deal.id, destino, operador);

      expect(oculto.status).toBe(HTTP_STATUS.FORBIDDEN);
      expect((await linha(deal.id)).pipeline_id).toBe(vendas.id);

      // O DONO leva para o funil oculto; dali o OPERADOR nem enxerga o negócio.
      await ok(moverFunil(deal.id, destino));

      const deOculto = await moverFunil(
        deal.id,
        { pipelineId: vendas.id, status: 'novo' },
        operador,
      );

      expect(deOculto.status).toBe(HTTP_STATUS.NOT_FOUND);
    } finally {
      await ok(
        chamar('PUT', `/crm/configuracoes/pipelines/${posVenda.id}`, { visivelOperador: true }),
      );
    }

    await ok(moverFunil(deal.id, { pipelineId: vendas.id, status: 'novo' }, operador));

    expect((await linha(deal.id)).pipeline_id).toBe(vendas.id);
  });

  it('isolamento: funil de outro tenant é 404, e negócio de outro tenant também', async () => {
    const { deal } = await novoNegocio();
    const [vendasDoOutro] = await pipelines(doOutroTenant);

    const paraOutroTenant = await moverFunil(deal.id, {
      pipelineId: vendasDoOutro.id,
      status: 'novo',
    });

    expect(paraOutroTenant.status).toBe(HTTP_STATUS.NOT_FOUND);

    const peloOutroTenant = await moverFunil(
      deal.id,
      { pipelineId: vendasDoOutro.id, status: 'novo' },
      doOutroTenant,
    );

    expect(peloOutroTenant.status).toBe(HTTP_STATUS.NOT_FOUND);
    expect((await linha(deal.id)).pipeline_id).toBe(vendas.id);

    const eventosNoOutro = await prisma.$queryRaw`
      SELECT count(*)::int AS total FROM modulo_crm.crm_event
      WHERE tenant_id = ${outroTenantId}::uuid AND tipo = ${EVENTOS_OPORTUNIDADE.FUNIL_MUDOU}
    `;

    expect(eventosNoOutro[0].total).toBe(0);
  });
});
