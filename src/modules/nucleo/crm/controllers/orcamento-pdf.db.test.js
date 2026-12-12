/* eslint-disable no-magic-numbers -- fixture: centavos, percentuais e contagens literais */
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';

import { getDocumentProxy } from 'unpdf';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '#api/app.js';
import { encerrarCache } from '#core/cache/cache.js';
import { salvarConfiguracao } from '#core/configuracao-tenant/configuracao-tenant.service.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { invalidarFeatures } from '#core/tenant/feature-flags.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { CHAVE_DO_TETO_DE_DESCONTO, CRM_FEATURES, MODULO_CRM } from '../constants.js';
import { somarDias } from '../services/orcamento-calculo.service.js';
import { criarOrcamento, hojeDoTenant } from '../services/orcamentos.service.js';
import { reconciliarTenant } from '../services/reconcile.service.js';

/**
 * S2-D03 no banco (CRM_DB_TESTS=1): `GET /crm/oportunidades/:id/orcamentos/:orcamentoId/pdf` pela
 * aplicação inteira: permissões, flag, 404 de outro tenant, de outro negócio e de funil oculto,
 * cabeçalhos, marca do tenant (nome, cor e logo do `tema_json`), valores do orçamento salvo, 50
 * itens dentro de 10 s e a linha de auditoria sem conteúdo. GRAVA no banco de `DATABASE_URL`
 * (tenants SMOKE, apagados no fim).
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const PNG_1X1 =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==';

rodar('PDF do orçamento (S2-D03) no banco', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantId = randomUUID();
  const semFlagId = randomUUID();
  const outroTenantId = randomUUID();
  const donoId = randomUUID();
  const operadorId = randomUUID();
  const donoSemFlagId = randomUUID();
  const donoDeOutroId = randomUUID();
  let app;
  let validade;
  let negocio;
  let orcamento;

  const chamar = async (
    url,
    { papel = 'DONO', userId = donoId, tenant = tenantId, anonimo } = {},
  ) => {
    const token = app.jwt.access.sign({ tenantId: tenant, userId, role: papel });

    return app.inject({
      method: 'GET',
      url,
      headers: anonimo ? {} : { authorization: `Bearer ${token}` },
    });
  };
  const post = async (url, payload, tenant = tenantId, userId = donoId) =>
    app.inject({
      method: 'POST',
      url,
      payload,
      headers: {
        authorization: `Bearer ${app.jwt.access.sign({ tenantId: tenant, userId, role: 'DONO' })}`,
      },
    });
  const rotaDoPdf = (dealId, orcamentoId) =>
    `/crm/oportunidades/${dealId}/orcamentos/${orcamentoId}/pdf`;
  const textoDo = async (corpo) => {
    const documento = await getDocumentProxy(new Uint8Array(corpo), { verbosity: 0 });
    const paginas = [];

    for (let numero = 1; numero <= documento.numPages; numero += 1) {
      const { items } = await (await documento.getPage(numero)).getTextContent();

      paginas.push(items.map((item) => ('str' in item ? item.str : '')).join(' '));
    }

    return paginas.join('\n');
  };

  async function criarTenant(id, nome, usuarios, features) {
    await prisma.tenant.create({
      data: { id, nome, subdomain: `smoke-pdf-${id.slice(0, TAMANHO_SUFIXO)}` },
    });

    for (const [uid, role] of usuarios) {
      await prisma.usuario.create({
        data: {
          id: uid,
          tenantId: id,
          nome: `U ${role}`,
          email: `${uid}@smoke.test`,
          senhaHash: 'test',
          role,
        },
      });
    }

    await prisma.tenantModule.create({ data: { tenantId: id, moduleKey: MODULO_CRM } });

    for (const featureKey of features) {
      await prisma.tenantModuleFeature.create({
        data: { tenantId: id, moduleKey: MODULO_CRM, featureKey },
      });
    }

    await invalidarFeatures(id);
    await reconciliarTenant(id);
  }

  async function novoNegocio(tenant, userId, nome) {
    const lead = await post(
      '/crm/leads',
      { nome, email: `${randomUUID()}@smoke.test` },
      tenant,
      userId,
    );

    expect(lead.statusCode, lead.body).toBe(HTTP_STATUS.CREATED);

    const { id: leadId } = lead.json().data;
    const [deal] = await prisma.$queryRaw`
      SELECT id::text, pipeline_id::text FROM modulo_crm.crm_deal
      WHERE tenant_id = ${tenant}::uuid AND lead_id = ${leadId}::uuid`;

    return { dealId: deal.id, pipelineId: deal.pipeline_id, leadId };
  }

  const conteudo = (itens, mudanca = {}) => ({
    itens,
    descontoGeralPercentual: 0,
    validade,
    observacoes: null,
    excederTeto: false,
    ...mudanca,
  });
  const avulso = (mudanca = {}) => ({
    catalogoItemId: null,
    nome: 'Serviço avulso',
    quantidade: 1,
    precoUnitarioCentavos: 10_000,
    descontoPercentual: 0,
    ...mudanca,
  });

  beforeAll(async () => {
    const features = [CRM_FEATURES.ORCAMENTOS];

    await criarTenant(
      tenantId,
      'Studio Ágape',
      [
        [donoId, 'DONO'],
        [operadorId, 'OPERADOR'],
      ],
      features,
    );

    await criarTenant(semFlagId, 'SMOKE pdf sem flag', [[donoSemFlagId, 'DONO']], []);
    await criarTenant(outroTenantId, 'SMOKE pdf outro', [[donoDeOutroId, 'DONO']], features);

    app = await buildApp({
      config: {
        APP_NAME: 'crm-orcamento-pdf',
        NODE_ENV: 'test',
        CORS_ORIGIN: '*',
        JWT_SECRET: 'local-test-secret-access-only',
        JWT_REFRESH_SECRET: 'local-test-secret-refresh-only',
      },
    });

    await prisma.tenant.update({
      where: { id: tenantId },
      data: { temaJson: { cores: { primaria: '#7c3aed' }, logo: PNG_1X1 } },
    });

    await salvarConfiguracao(
      tenantId,
      CHAVE_DO_TETO_DE_DESCONTO,
      { percentualMaximo: 20, porProduto: [] },
      { tenantId, usuarioId: donoId, papel: 'DONO', origem: 'usuario' },
    );

    validade = somarDias(await hojeDoTenant(tenantId), 10);
    negocio = await novoNegocio(tenantId, donoId, 'Maria da Conceição');

    orcamento = await criarOrcamento(
      tenantId,
      negocio.dealId,
      conteudo(
        [
          avulso({
            nome: 'Consultoria açaí',
            quantidade: 2,
            precoUnitarioCentavos: 15_050,
            descontoPercentual: 10,
          }),
          avulso({ nome: 'Taxa', quantidade: 3, precoUnitarioCentavos: 33 }),
        ],
        { descontoGeralPercentual: 2.5, observacoes: 'Pagamento em 3x 🎉' },
      ),
      { usuarioId: donoId, papel: 'DONO' },
    );
  }, TIMEOUT_MS);

  afterAll(async () => {
    for (const id of [tenantId, semFlagId, outroTenantId]) {
      await prisma.$executeRaw`DELETE FROM modulo_crm.crm_deal WHERE tenant_id = ${id}::uuid`;
      await prisma.$executeRaw`DELETE FROM modulo_crm.leads WHERE tenant_id = ${id}::uuid`;
      await prisma.$executeRaw`DELETE FROM modulo_crm.crm_event WHERE tenant_id = ${id}::uuid`;
    }

    await prisma.tenant.deleteMany({ where: { id: { in: [tenantId, semFlagId, outroTenantId] } } });
    await app?.close();
    await encerrarCache();
  }, TIMEOUT_MS);

  it('o DONO e o OPERADOR baixam; cabeçalhos seguros e conteúdo do orçamento salvo', async () => {
    for (const [papel, userId] of [
      ['DONO', donoId],
      ['OPERADOR', operadorId],
    ]) {
      const resposta = await chamar(rotaDoPdf(negocio.dealId, orcamento.id), { papel, userId });

      expect(resposta.statusCode, resposta.body.toString().slice(0, 200)).toBe(HTTP_STATUS.OK);
      expect(resposta.headers['content-type']).toBe('application/pdf');

      expect(resposta.headers['content-disposition']).toBe(
        'attachment; filename="orcamento-1.pdf"',
      );

      expect(resposta.headers['cache-control']).toBe('no-store');
      expect(resposta.headers['x-content-type-options']).toBe('nosniff');
      expect(resposta.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');

      const texto = await textoDo(resposta.rawPayload);

      expect(texto).toContain('Studio Ágape');
      expect(texto).toContain('Maria da Conceição');
      expect(texto).toContain('Consultoria açaí');
      expect(texto).toContain('Orçamento nº 1');
      // Consultoria: 2 × 150,50 = 301,00; 10 % = 30,10. Taxa 0,99. Soma 271,89; 2,5 % = 6,79.
      expect(orcamento.totalCentavos).toBe(26_510);
      expect(texto).toContain('R$ 265,10');
      expect(texto).toContain('Pagamento em 3x');
      expect(texto).not.toContain('🎉');
      expect(resposta.rawPayload.toString('latin1')).toContain('/Subtype /Image');
    }
  });

  it('autenticação, flag, outro tenant e outro negócio', async () => {
    const rota = rotaDoPdf(negocio.dealId, orcamento.id);

    expect((await chamar(rota, { anonimo: true })).statusCode).toBe(HTTP_STATUS.UNAUTHORIZED);

    // Sem a flag crm.orcamentos: recusado antes de qualquer leitura.
    expect((await chamar(rota, { tenant: semFlagId, userId: donoSemFlagId })).statusCode).toBe(
      HTTP_STATUS.FORBIDDEN,
    );

    // Outro tenant (com a flag) não enxerga o negócio nem o orçamento: 404.
    expect((await chamar(rota, { tenant: outroTenantId, userId: donoDeOutroId })).statusCode).toBe(
      HTTP_STATUS.NOT_FOUND,
    );

    // Orçamento de outro negócio do mesmo tenant: 404 (o negócio da rota manda).
    const outro = await novoNegocio(tenantId, donoId, 'Outra Pessoa');

    expect((await chamar(rotaDoPdf(outro.dealId, orcamento.id))).statusCode).toBe(
      HTTP_STATUS.NOT_FOUND,
    );

    expect((await chamar(rotaDoPdf(negocio.dealId, randomUUID()))).statusCode).toBe(
      HTTP_STATUS.NOT_FOUND,
    );

    expect((await chamar(rotaDoPdf(randomUUID(), orcamento.id))).statusCode).toBe(
      HTTP_STATUS.NOT_FOUND,
    );

    expect((await chamar(rotaDoPdf('nao-e-uuid', orcamento.id))).statusCode).toBe(
      HTTP_STATUS.BAD_REQUEST,
    );
  });

  it('funil oculto para o OPERADOR é 404; o DONO continua baixando', async () => {
    const { dealId, pipelineId } = negocio;
    const ocultar = (visivel) =>
      app.inject({
        method: 'PUT',
        url: `/crm/configuracoes/pipelines/${pipelineId}`,
        payload: { visivelOperador: visivel },
        headers: {
          authorization: `Bearer ${app.jwt.access.sign({ tenantId, userId: donoId, role: 'DONO' })}`,
        },
      });

    expect((await ocultar(false)).statusCode).toBe(HTTP_STATUS.OK);

    try {
      const rota = rotaDoPdf(dealId, orcamento.id);

      expect((await chamar(rota, { papel: 'OPERADOR', userId: operadorId })).statusCode).toBe(
        HTTP_STATUS.NOT_FOUND,
      );

      expect((await chamar(rota)).statusCode).toBe(HTTP_STATUS.OK);
    } finally {
      expect((await ocultar(true)).statusCode).toBe(HTTP_STATUS.OK);
    }
  });

  it('audita quem baixou, sem o conteúdo', async () => {
    await chamar(rotaDoPdf(negocio.dealId, orcamento.id), {
      papel: 'OPERADOR',
      userId: operadorId,
    });

    const linhas = await prisma.$queryRaw`
      SELECT usuario_id::text, entidade, entidade_id::text, detalhes
      FROM audit_log
      WHERE tenant_id = ${tenantId}::uuid AND acao = 'crm.orcamento.pdf_baixado'
        AND usuario_id = ${operadorId}::uuid`;

    expect(linhas.length).toBeGreaterThanOrEqual(1);
    expect(linhas[0]).toMatchObject({ entidade: 'crm_orcamento', entidade_id: orcamento.id });

    expect(Object.keys(linhas[0].detalhes).sort()).toEqual([
      'bytes',
      'duracaoMs',
      'itens',
      'numero',
    ]);

    expect(JSON.stringify(linhas[0].detalhes)).not.toContain('Consultoria');
  });

  it('sem tema, usa o nome do tenant e a cor padrão; PDF sem logo', async () => {
    await prisma.tenant.update({ where: { id: tenantId }, data: { temaJson: {} } });

    try {
      const resposta = await chamar(rotaDoPdf(negocio.dealId, orcamento.id));

      expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
      expect(await textoDo(resposta.rawPayload)).toContain('Studio Ágape');
      expect(resposta.rawPayload.toString('latin1')).not.toContain('/Subtype /Image');
    } finally {
      await prisma.tenant.update({
        where: { id: tenantId },
        data: { temaJson: { cores: { primaria: '#7c3aed' }, logo: PNG_1X1 } },
      });
    }
  });

  it('orçamento de 50 itens sai em menos de 10 s com todos os valores', async () => {
    const { dealId } = await novoNegocio(tenantId, donoId, 'Cliente 50 Itens');
    const itens = Array.from({ length: 50 }, (_, indice) =>
      avulso({
        nome: `Item de teste número ${indice + 1} com descrição razoavelmente longa para quebrar linha`,
        quantidade: indice + 1,
        precoUnitarioCentavos: 1_000 + indice,
        descontoPercentual: indice % 4 === 0 ? 5 : 0,
      }),
    );
    const grande = await criarOrcamento(
      tenantId,
      dealId,
      conteudo(itens, { descontoGeralPercentual: 3, observacoes: 'Obs. '.repeat(90).trim() }),
      { usuarioId: donoId, papel: 'DONO' },
    );
    const inicio = performance.now();
    const resposta = await chamar(rotaDoPdf(dealId, grande.id));
    const duracao = performance.now() - inicio;

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(duracao).toBeLessThan(10_000);

    console.info(
      `[S2-D03] PDF de 50 itens: ${Math.round(duracao)} ms, ${resposta.rawPayload.length} bytes`,
    );

    const texto = await textoDo(resposta.rawPayload);
    const total = `R$ ${String(Math.trunc(grande.totalCentavos / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${String(grande.totalCentavos % 100).padStart(2, '0')}`;

    expect(texto).toContain(total);
    expect(texto).toContain('número 1 ');
    expect(texto).toContain('número 50 ');
  });
});
