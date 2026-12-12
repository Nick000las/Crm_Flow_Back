/* eslint-disable no-magic-numbers -- valores e quantidades de fixture */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '#api/app.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { invalidarFeatures } from '#core/tenant/feature-flags.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { CRM_FEATURES, MODULO_CRM } from '../constants.js';
import { reconciliarTenant } from '../services/reconcile.service.js';

/**
 * M5 da sprint de negócio contra o Postgres (decisões do dono em 12/12):
 * oportunidades e tarefas exportadas em xlsx e csv, com colunas e filtros; o
 * OPERADOR exporta só com a permissão que o DONO concede, e só o que vê; cada
 * exportação vai para o `audit_log`, que o DONO e o MASTER leem.
 *
 * GRAVA no banco de `DATABASE_URL`: tenants SMOKE, apagados no fim. Só roda
 * com `CRM_DB_TESTS=1`. Exige a migration 0113.
 */

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const CRLF = '\r\n';

/** CSV da exportação (`;`, BOM, CRLF) em linhas de células, sem as aspas. */
function lerCsv(corpo) {
  return corpo
    .replace(/^\uFEFF/, '')
    .split(CRLF)
    .filter(Boolean)
    .map((linha) => linha.split(';').map((celula) => celula.replace(/^"|"$/g, '')));
}

rodar('M5: exportação de oportunidades e tarefas no banco', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantsCriados = [];
  const marca = randomUUID().slice(0, TAMANHO_SUFIXO);
  let app;
  let tenantId;
  let dono;
  let operador;
  let outroOperador;
  let master;
  let pipelineOculto;
  let pessoaVisivel;
  let pessoaOculta;
  let campoEmail;

  /** @param {string} rotulo */
  async function criarTenant(rotulo) {
    const id = randomUUID();

    tenantsCriados.push(id);

    await prisma.tenant.create({
      data: {
        id,
        nome: `SMOKE m5 ${rotulo}`,
        subdomain: `smoke-m5-${id.slice(0, TAMANHO_SUFIXO)}`,
      },
    });

    return id;
  }

  /** @param {string} tenant @param {string} role @param {string} [nome] */
  async function criarUsuario(tenant, role, nome = `Usuário ${role}`) {
    const usuario = await prisma.usuario.create({
      data: {
        tenantId: tenant,
        nome,
        email: `${role.toLowerCase()}-${randomUUID()}@smoke.invalid`,
        role,
        senhaHash: 'x',
      },
    });

    return { tenantId: tenant, userId: usuario.id, role };
  }

  const comToken = (ctx) => ({ authorization: `Bearer ${signAccessToken(app, ctx)}` });

  /** @param {object} ctx @param {string} method @param {string} url @param {unknown} [payload] */
  const chamar = (ctx, method, url, payload) =>
    app.inject({ method, url, headers: comToken(ctx), payload });

  async function criarPessoa(nome, campos = {}) {
    const resposta = await chamar(dono, 'POST', '/crm/leads', {
      nome,
      email: `${randomUUID()}@smoke.invalid`,
      telefone: '11999990000',
      ...campos,
    });

    expect(resposta.statusCode, resposta.body).toBe(HTTP_STATUS.CREATED);

    return resposta.json().data.id;
  }

  /** @param {string} tipo @param {object} [corpo] @param {object} [ctx] */
  const exportar = (tipo, corpo = {}, ctx = dono) =>
    chamar(ctx, 'POST', `/crm/export/${tipo}`, { formato: 'csv', ...corpo });

  beforeAll(async () => {
    app = await buildApp({ config: loadEnv() });
    tenantId = await criarTenant('exportacao');

    await prisma.tenantModule.create({ data: { tenantId, moduleKey: MODULO_CRM } });

    await prisma.tenantModuleFeature.createMany({
      data: [CRM_FEATURES.MASSA, CRM_FEATURES.ATIVIDADES, CRM_FEATURES.PERMISSOES].map(
        (featureKey) => ({ tenantId, moduleKey: MODULO_CRM, featureKey }),
      ),
    });

    await invalidarFeatures(tenantId);
    await reconciliarTenant(tenantId);

    dono = await criarUsuario(tenantId, ROLES.DONO, 'Dona Exporta');
    operador = await criarUsuario(tenantId, ROLES.OPERADOR, 'Operador Um');
    outroOperador = await criarUsuario(tenantId, ROLES.OPERADOR, 'Operador Dois');
    master = await criarUsuario(await criarTenant('plataforma'), ROLES.MASTER);

    // Pipeline que o OPERADOR não vê (D4).
    const criado = await chamar(dono, 'POST', '/crm/configuracoes/pipelines', {
      nome: `Oculto ${marca}`,
      tipo: 'sales',
    });

    expect(criado.statusCode, criado.body).toBe(HTTP_STATUS.CREATED);
    pipelineOculto = criado.json().data.id;

    const oculto = await chamar(dono, 'PUT', `/crm/configuracoes/pipelines/${pipelineOculto}`, {
      visivelOperador: false,
    });

    expect(oculto.statusCode, oculto.body).toBe(HTTP_STATUS.OK);

    pessoaVisivel = await criarPessoa(`Visível ${marca}`, { valor: 500 });
    pessoaOculta = await criarPessoa(`Oculta ${marca}`, { valor: 700 });

    // A pessoa oculta só tem oportunidade no pipeline oculto.
    await prisma.$executeRaw`
      UPDATE modulo_crm.crm_deal SET pipeline_id = ${pipelineOculto}::uuid
      WHERE lead_id = ${pessoaOculta}::uuid
    `;

    // Arquivada e lixeira não saem (nem a oportunidade, nem a pessoa).
    const arquivada = await criarPessoa(`Arquivada ${marca}`);
    const naLixeira = await criarPessoa(`Lixeira ${marca}`);

    await prisma.$executeRaw`
      UPDATE modulo_crm.leads SET archived_at = now() WHERE id = ${arquivada}::uuid
    `;

    await prisma.$executeRaw`
      UPDATE modulo_crm.crm_deal SET deleted_at = now() WHERE lead_id = ${naLixeira}::uuid
    `;

    // Uma ganha, para o filtro de situação.
    const ganha = await criarPessoa(`Ganha ${marca}`, { valor: 900 });

    await prisma.$executeRaw`
      UPDATE modulo_crm.crm_deal SET status_category = 'ganho', won_at = now()
      WHERE lead_id = ${ganha}::uuid
    `;

    const tipos = (await chamar(dono, 'GET', '/crm/atividades/tipos')).json().data;

    for (const [lead, titulo, concluida] of [
      [pessoaVisivel, `Ligar ${marca}`, false],
      [pessoaVisivel, `=HYPERLINK("x") ${marca}`, true],
      [pessoaOculta, `Tarefa oculta ${marca}`, false],
      [arquivada, `Tarefa arquivada ${marca}`, false],
    ]) {
      const tarefa = await chamar(dono, 'POST', `/crm/leads/${lead}/atividades`, {
        tipo: tipos[0].key,
        titulo,
        agendadaPara: '2026-12-20T15:00:00.000Z',
        concluida,
      });

      expect(tarefa.statusCode, tarefa.body).toBe(HTTP_STATUS.CREATED);
    }

    const campos = (await chamar(dono, 'GET', '/crm/configuracoes/campos')).json().data;

    campoEmail = campos.find((campo) => campo.chave === 'email').id;
  });

  afterAll(async () => {
    for (const id of tenantsCriados) {
      await prisma.$executeRaw`DELETE FROM modulo_crm.leads WHERE tenant_id = ${id}::uuid`;
    }

    await prisma.tenant.deleteMany({ where: { id: { in: tenantsCriados } } });
    await app?.close();
    await encerrarCache();
  });

  describe('oportunidades', () => {
    it('exporta em csv e xlsx; arquivada e lixeira não saem', async () => {
      const csv = await exportar('oportunidades');

      expect(csv.statusCode, csv.body).toBe(HTTP_STATUS.OK);
      expect(csv.headers['content-type']).toContain('text/csv');
      expect(csv.headers['content-disposition']).toContain('oportunidades.csv');
      expect(csv.body).toContain(`Visível ${marca}`);
      expect(csv.body).toContain(`Oculta ${marca}`);
      expect(csv.body).toContain(`Ganha ${marca}`);
      expect(csv.body).not.toContain(`Arquivada ${marca}`);
      expect(csv.body).not.toContain(`Lixeira ${marca}`);

      const xlsx = await exportar('oportunidades', { formato: 'xlsx' });

      expect(xlsx.statusCode).toBe(HTTP_STATUS.OK);
      expect(xlsx.headers['content-disposition']).toContain('oportunidades.xlsx');
    });

    it('colunas escolhidas saem na ordem pedida; coluna desconhecida dá 400', async () => {
      const csv = await exportar('oportunidades', {
        colunas: ['pessoaNome', 'valor', 'situacao'],
        filtro: { situacao: 'ganho' },
      });
      const [cabecalho, ...linhas] = lerCsv(csv.body);

      expect(cabecalho).toEqual(['Pessoa', 'Valor', 'Situação']);
      expect(linhas).toEqual([[`Ganha ${marca}`, '900', 'Ganha']]);

      const invalida = await exportar('oportunidades', { colunas: ['senha'] });

      expect(invalida.statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    });

    it('filtra por pipeline, responsável e período de criação', async () => {
      const doPipeline = await exportar('oportunidades', {
        colunas: ['pessoaNome'],
        filtro: { pipelineId: pipelineOculto },
      });

      expect(lerCsv(doPipeline.body).slice(1)).toEqual([[`Oculta ${marca}`]]);

      const semResponsavel = await exportar('oportunidades', {
        colunas: ['pessoaNome'],
        filtro: { responsavelId: outroOperador.userId },
      });

      expect(lerCsv(semResponsavel.body).slice(1)).toEqual([]);

      const futuro = await exportar('oportunidades', {
        colunas: ['pessoaNome'],
        filtro: { criadoDe: '2999-01-01T00:00:00.000Z' },
      });

      expect(lerCsv(futuro.body).slice(1)).toEqual([]);

      // Etapa: a da pessoa visível traz ela; uma etapa sem negócio, nada.
      const [{ status: etapa }] = await prisma.$queryRaw`
        SELECT status FROM modulo_crm.crm_deal WHERE lead_id = ${pessoaVisivel}::uuid
      `;
      const daEtapa = await exportar('oportunidades', {
        colunas: ['pessoaNome'],
        filtro: { status: etapa },
      });

      expect(daEtapa.body).toContain(`Visível ${marca}`);

      const etapaVazia = await exportar('oportunidades', {
        colunas: ['pessoaNome'],
        filtro: { status: `sem-negocio-${marca}` },
      });

      expect(lerCsv(etapaVazia.body).slice(1)).toEqual([]);
    });
  });

  describe('tarefas', () => {
    it('exporta com filtro de situação; pessoa arquivada não sai; fórmula neutralizada', async () => {
      const todas = await exportar('tarefas', { colunas: ['titulo', 'pessoaNome'] });

      expect(todas.statusCode, todas.body).toBe(HTTP_STATUS.OK);
      expect(todas.headers['content-disposition']).toContain('tarefas.csv');
      expect(todas.body).toContain(`Ligar ${marca}`);
      expect(todas.body).toContain(`Tarefa oculta ${marca}`);
      expect(todas.body).not.toContain(`Tarefa arquivada ${marca}`);
      // CSV injection: a célula que começa com `=` vai com apóstrofo.
      expect(todas.body).toContain(`'=HYPERLINK`);

      const pendentes = await exportar('tarefas', {
        colunas: ['titulo'],
        filtro: { situacao: 'pendente' },
      });

      expect(pendentes.body).toContain(`Ligar ${marca}`);
      expect(pendentes.body).not.toContain('HYPERLINK');

      const doAutor = await exportar('tarefas', {
        colunas: ['titulo'],
        filtro: { autorId: outroOperador.userId },
      });

      expect(lerCsv(doAutor.body).slice(1)).toEqual([]);

      const foraDoPeriodo = await exportar('tarefas', {
        colunas: ['titulo'],
        filtro: { agendadaAte: '2000-01-01T00:00:00.000Z' },
      });

      expect(lerCsv(foraDoPeriodo.body).slice(1)).toEqual([]);

      // Tipo: o das tarefas criadas traz elas; outro tipo, nada.
      const tipos = (await chamar(dono, 'GET', '/crm/atividades/tipos')).json().data;
      const doTipo = await exportar('tarefas', {
        colunas: ['titulo'],
        filtro: { tipo: tipos[0].key },
      });

      expect(doTipo.body).toContain(`Ligar ${marca}`);

      const outroTipo = await exportar('tarefas', {
        colunas: ['titulo'],
        filtro: { tipo: `sem-tarefa-${marca}` },
      });

      expect(lerCsv(outroTipo.body).slice(1)).toEqual([]);
    });
  });

  describe('permissão por usuário', () => {
    it('OPERADOR sem permissão: 403 nas três; o DONO concede, ele exporta; revoga, volta o 403', async () => {
      for (const tipo of ['oportunidades', 'tarefas']) {
        const negado = await exportar(tipo, {}, operador);

        expect(negado.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
        expect(negado.json().error.code).toBe(ERROR_CODES.EXPORTACAO_NAO_PERMITIDA);
      }

      const pessoas = await chamar(operador, 'POST', '/crm/export', { colunas: ['nome'] });

      expect(pessoas.statusCode).toBe(HTTP_STATUS.FORBIDDEN);

      expect((await chamar(operador, 'GET', '/crm/export/permissao')).json().data).toEqual({
        podeExportar: false,
      });

      const concedida = await chamar(
        dono,
        'PUT',
        `/crm/export/permissoes/${operador.userId}`,
        { podeExportar: true },
      );

      expect(concedida.statusCode, concedida.body).toBe(HTTP_STATUS.OK);
      expect(concedida.json().data).toMatchObject({ usuarioId: operador.userId, podeExportar: true });

      const lista = (await chamar(dono, 'GET', '/crm/export/permissoes')).json().data;

      expect(lista).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ usuarioId: operador.userId, podeExportar: true }),
          expect.objectContaining({ usuarioId: outroOperador.userId, podeExportar: false }),
        ]),
      );

      expect(lista.some((item) => item.usuarioId === dono.userId)).toBe(false);

      expect((await exportar('oportunidades', {}, operador)).statusCode).toBe(HTTP_STATUS.OK);

      expect((await chamar(operador, 'GET', '/crm/export/permissao')).json().data).toEqual({
        podeExportar: true,
      });

      await chamar(dono, 'PUT', `/crm/export/permissoes/${operador.userId}`, {
        podeExportar: false,
      });

      expect((await exportar('oportunidades', {}, operador)).statusCode).toBe(
        HTTP_STATUS.FORBIDDEN,
      );
    });

    it('só o DONO concede, e só para OPERADOR ativo do próprio tenant', async () => {
      const peloOperador = await chamar(
        operador,
        'PUT',
        `/crm/export/permissoes/${outroOperador.userId}`,
        { podeExportar: true },
      );

      expect(peloOperador.statusCode).toBe(HTTP_STATUS.FORBIDDEN);

      expect((await chamar(operador, 'GET', '/crm/export/permissoes')).statusCode).toBe(
        HTTP_STATUS.FORBIDDEN,
      );

      const paraDono = await chamar(dono, 'PUT', `/crm/export/permissoes/${dono.userId}`, {
        podeExportar: true,
      });

      expect(paraDono.statusCode).toBe(HTTP_STATUS.NOT_FOUND);

      const deOutroTenant = await chamar(
        dono,
        'PUT',
        `/crm/export/permissoes/${master.userId}`,
        { podeExportar: true },
      );

      expect(deOutroTenant.statusCode).toBe(HTTP_STATUS.NOT_FOUND);

      // Desativado com a permissão: conceder dá 404, mas revogar funciona.
      await chamar(dono, 'PUT', `/crm/export/permissoes/${outroOperador.userId}`, {
        podeExportar: true,
      });

      await prisma.usuario.update({ where: { id: outroOperador.userId }, data: { ativo: false } });

      const revogada = await chamar(
        dono,
        'PUT',
        `/crm/export/permissoes/${outroOperador.userId}`,
        { podeExportar: false },
      );

      expect(revogada.statusCode, revogada.body).toBe(HTTP_STATUS.OK);
      expect(revogada.json().data.podeExportar).toBe(false);

      expect(
        (
          await chamar(dono, 'PUT', `/crm/export/permissoes/${outroOperador.userId}`, {
            podeExportar: true,
          })
        ).statusCode,
      ).toBe(HTTP_STATUS.NOT_FOUND);

      await prisma.usuario.update({ where: { id: outroOperador.userId }, data: { ativo: true } });
    });

    it('com permissão, o OPERADOR só exporta o que vê', async () => {
      await chamar(dono, 'PUT', `/crm/export/permissoes/${operador.userId}`, {
        podeExportar: true,
      });

      try {

        const permissoes = await chamar(dono, 'PUT', '/crm/configuracoes/permissoes', {
          [ROLES.OPERADOR]: { [campoEmail]: 'hidden' },
        });

        expect(permissoes.statusCode, permissoes.body).toBe(HTTP_STATUS.OK);

        const oportunidades = await exportar('oportunidades', {}, operador);

        expect(oportunidades.statusCode, oportunidades.body).toBe(HTTP_STATUS.OK);
        expect(oportunidades.body).toContain(`Visível ${marca}`);
        // Pipeline oculto não sai.
        expect(oportunidades.body).not.toContain(`Oculta ${marca}`);
        // Campo oculto não sai como coluna padrão; pedido pelo nome, 400.
        expect(lerCsv(oportunidades.body)[0]).not.toContain('E-mail');

        expect(
          (await exportar('oportunidades', { colunas: ['pessoaEmail'] }, operador)).statusCode,
        ).toBe(HTTP_STATUS.BAD_REQUEST);

        // Tarefa da pessoa oculta não sai.
        const tarefas = await exportar('tarefas', { colunas: ['titulo'] }, operador);

        expect(tarefas.body).toContain(`Ligar ${marca}`);
        expect(tarefas.body).not.toContain(`Tarefa oculta ${marca}`);

        // Pessoas: o mesmo, pelo papel.
        const pessoas = await chamar(operador, 'POST', '/crm/export', {
          formato: 'csv',
          colunas: ['nome'],
        });

        expect(pessoas.statusCode, pessoas.body).toBe(HTTP_STATUS.OK);
        expect(pessoas.body).not.toContain(`Oculta ${marca}`);

        expect(
          (await chamar(operador, 'POST', '/crm/export', { formato: 'csv', colunas: ['email'] }))
            .statusCode,
        ).toBe(HTTP_STATUS.BAD_REQUEST);

        const colunas = (await chamar(operador, 'GET', '/crm/export/colunas?tipo=oportunidades')).json()
          .data;

        expect(colunas.map((coluna) => coluna.chave)).not.toContain('pessoaEmail');
        expect(colunas.map((coluna) => coluna.chave)).toContain('pessoaNome');

        // Filtro que revelaria campo oculto (a etapa, com o status oculto) → 400.
        const campoStatus = (await chamar(dono, 'GET', '/crm/configuracoes/campos'))
          .json()
          .data.find((campo) => campo.chave === 'status').id;
        const statusOculto = await chamar(dono, 'PUT', '/crm/configuracoes/permissoes', {
          [ROLES.OPERADOR]: { [campoEmail]: 'hidden', [campoStatus]: 'hidden' },
        });

        expect(statusOculto.statusCode, statusOculto.body).toBe(HTTP_STATUS.OK);

        expect(
          (await exportar('oportunidades', { filtro: { situacao: 'ganho' } }, operador)).statusCode,
        ).toBe(HTTP_STATUS.BAD_REQUEST);

        const semStatus = (
          await chamar(operador, 'GET', '/crm/export/colunas?tipo=oportunidades')
        ).json().data.map((coluna) => coluna.chave);

        expect(semStatus).not.toContain('etapa');
        expect(semStatus).not.toContain('ganhaEm');
      } finally {
        // Restaura mesmo se um expect falhar no meio (não contamina os testes seguintes).
        const campos = (await chamar(dono, 'GET', '/crm/configuracoes/campos')).json().data;
        const campoStatus = campos.find((campo) => campo.chave === 'status').id;

        await chamar(dono, 'PUT', '/crm/configuracoes/permissoes', {
          [ROLES.OPERADOR]: { [campoEmail]: 'edit', [campoStatus]: 'edit' },
        });

        await chamar(dono, 'PUT', `/crm/export/permissoes/${operador.userId}`, {
          podeExportar: false,
        });
      }
    });
  });

  describe('registro', () => {
    it('cada exportação grava o audit_log, sem os dados; DONO e MASTER leem, OPERADOR não', async () => {
      await exportar('tarefas', { colunas: ['titulo'], filtro: { situacao: 'pendente' } });

      const [linha] = await getTenantClient(
        tenantId,
        (tx) => tx.$queryRaw`
          SELECT usuario_id::text, acao, entidade, detalhes
          FROM audit_log
          WHERE tenant_id = ${tenantId}::uuid AND acao = 'exportar'
          ORDER BY created_at DESC LIMIT 1
        `,
      );

      expect(linha).toMatchObject({
        usuario_id: dono.userId,
        acao: 'exportar',
        entidade: 'tarefas',
        detalhes: {
          formato: 'csv',
          colunas: ['titulo'],
          filtro: { situacao: 'pendente' },
          quantidade: 2, // o DONO vê as duas pendentes, inclusive a da pessoa do pipeline oculto
        },
      });

      expect(JSON.stringify(linha.detalhes)).not.toContain(marca);

      const doDono = await chamar(dono, 'GET', '/crm/exportacoes');

      expect(doDono.statusCode, doDono.body).toBe(HTTP_STATUS.OK);

      expect(doDono.json().data.itens[0]).toMatchObject({
        usuarioId: dono.userId,
        tipo: 'tarefas',
        formato: 'csv',
        quantidade: 2,
      });

      expect(doDono.json().data.total).toBeGreaterThanOrEqual(5);

      const doMaster = await chamar(master, 'GET', `/admin/tenants/${tenantId}/exportacoes`);

      expect(doMaster.statusCode, doMaster.body).toBe(HTTP_STATUS.OK);
      expect(doMaster.json().data.total).toBe(doDono.json().data.total);

      expect((await chamar(operador, 'GET', '/crm/exportacoes')).statusCode).toBe(
        HTTP_STATUS.FORBIDDEN,
      );

      expect((await chamar(dono, 'GET', `/admin/tenants/${tenantId}/exportacoes`)).statusCode).toBe(
        HTTP_STATUS.FORBIDDEN,
      );
    });
  });

  describe('isolamento', () => {
    it('um tenant não vê a permissão de outro', async () => {
      await chamar(dono, 'PUT', `/crm/export/permissoes/${outroOperador.userId}`, {
        podeExportar: true,
      });

      const linhas = await getTenantClient(
        master.tenantId,
        (tx) => tx.$queryRaw`SELECT 1 FROM modulo_crm.crm_exportacao_permissao`,
      );

      expect(linhas).toHaveLength(0);

      await chamar(dono, 'PUT', `/crm/export/permissoes/${outroOperador.userId}`, {
        podeExportar: false,
      });
    });
  });
});
