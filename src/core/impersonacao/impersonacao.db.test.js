import { randomUUID } from 'node:crypto';
import { setTimeout as esperar } from 'node:timers/promises';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '#api/app.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { invalidarFeatures } from '#core/tenant/feature-flags.js';
import { invalidarAcessoModulo } from '#core/tenant/module-access.js';
import { crmModule } from '#modules/nucleo/crm/index.js';
import { HTTP_STATUS, ROLES, TENANT_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { ESTADO_IMPERSONACAO, LIMITES_IMPERSONACAO, MODO_IMPERSONACAO } from './constants.js';

/**
 * M4 da sprint de negócio contra o Postgres (decisões do dono em 11/12): o
 * MASTER pede, o DONO aprova (só reduzindo), a sessão respeita o modo e os
 * bloqueios, expira e é revogada na hora; o suporte age como "Suporte
 * Matiz"; o DONO vê a trilha, que não se altera; RLS por tenant.
 *
 * GRAVA no banco de `DATABASE_URL`: tenants SMOKE, apagados no fim (CASCADE).
 * Só roda com `CRM_DB_TESTS=1`. Exige a migration 0110.
 */

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const DURACAO_PEDIDA = 120;
const DURACAO_APROVADA = 30;
const MS_POR_MINUTO = 60_000;
const FOLGA_MS = 10_000;
const MOTIVO = 'Cliente pediu ajuda para configurar o funil';
const TENTATIVAS_DA_TRILHA = 30;
const ACOES_DA_TRILHA = 3;
const INTERVALO_DA_TRILHA_MS = 100;

rodar('M4: impersonação no banco', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantsCriados = [];
  let app;
  let master;

  /** @param {string} rotulo */
  async function criarTenant(rotulo) {
    const id = randomUUID();

    tenantsCriados.push(id);

    await prisma.tenant.create({
      data: {
        id,
        nome: `SMOKE m4 ${rotulo}`,
        subdomain: `smoke-m4-${id.slice(0, TAMANHO_SUFIXO)}`,
        status: TENANT_STATUS.ACTIVE,
        modulosAtivos: { create: [{ moduleKey: 'crm' }] },
      },
    });

    await invalidarAcessoModulo(id);
    await invalidarFeatures(id);
    await crmModule.reconciliar(id);

    return {
      id,
      dono: await criarUsuario(id, ROLES.DONO),
      operador: await criarUsuario(id, ROLES.OPERADOR),
    };
  }

  /** @param {string} tenantId @param {string} role */
  async function criarUsuario(tenantId, role) {
    const usuario = await prisma.usuario.create({
      data: {
        tenantId,
        nome: `Usuário ${role}`,
        email: `${role.toLowerCase()}-${randomUUID()}@smoke.invalid`,
        role,
      },
    });

    return { tenantId, userId: usuario.id, role, email: usuario.email };
  }

  /** @param {{ tenantId: string | null, userId: string, role: string }} ctx */
  const autorizacao = ({ tenantId, userId, role }) => ({
    authorization: `Bearer ${signAccessToken(app, { tenantId, userId, role })}`,
  });

  const comToken = (token) => ({ authorization: `Bearer ${token}` });

  /** @param {string} tenantId @param {object} [corpo] */
  const pedir = (tenantId, corpo = {}) =>
    app.inject({
      method: 'POST',
      url: `/admin/tenants/${tenantId}/impersonacoes`,
      headers: autorizacao(master),
      payload: {
        motivo: MOTIVO,
        modo: MODO_IMPERSONACAO.ACAO,
        duracaoMinutos: DURACAO_PEDIDA,
        ...corpo,
      },
    });

  /** @param {{ dono: object }} tenant @param {string} id @param {object} [corpo] */
  const aprovar = (tenant, id, corpo = {}) =>
    app.inject({
      method: 'POST',
      url: `/impersonacoes/${id}/aprovar`,
      headers: autorizacao(tenant.dono),
      payload: corpo,
    });

  /** @param {string} id */
  const abrirSessao = (id) =>
    app.inject({
      method: 'POST',
      url: `/admin/impersonacoes/${id}/sessao`,
      headers: autorizacao(master),
    });

  /** Pedido aprovado e sessão aberta; devolve o id e o token. */
  async function sessaoAberta(tenant, { modo = MODO_IMPERSONACAO.ACAO, aprovacao = {} } = {}) {
    const pedido = await pedir(tenant.id, { modo });

    expect(pedido.statusCode).toBe(HTTP_STATUS.CREATED);

    const { id } = pedido.json().data;

    expect((await aprovar(tenant, id, aprovacao)).statusCode).toBe(HTTP_STATUS.OK);

    const sessao = await abrirSessao(id);

    expect(sessao.statusCode).toBe(HTTP_STATUS.OK);

    return { id, token: sessao.json().data.accessToken, sessao: sessao.json().data };
  }

  /**
   * A trilha é gravada no `onResponse`, depois da resposta: espera as linhas.
   *
   * @param {string} id @param {number} minimo
   */
  async function esperarTrilha(id, minimo) {
    for (let tentativa = 0; tentativa < TENTATIVAS_DA_TRILHA; tentativa += 1) {
      const [{ n }] = await prisma.$queryRaw`
        SELECT count(*)::int AS n FROM public.impersonacao_acoes WHERE impersonacao_id = ${id}::uuid
      `;

      if (n >= minimo) {
        return n;
      }

      await esperar(INTERVALO_DA_TRILHA_MS);
    }

    throw new Error(`a trilha de ${id} não chegou a ${minimo} linha(s)`);
  }

  /** Encerra a sessão aberta para o próximo teste do mesmo tenant poder pedir. */
  const encerrar = (id) =>
    app.inject({
      method: 'POST',
      url: `/admin/impersonacoes/${id}/encerrar`,
      headers: autorizacao(master),
    });

  beforeAll(async () => {
    app = await buildApp({ config: loadEnv() });

    // O MASTER mora num tenant à parte (como o `plataforma-interna`).
    const plataforma = randomUUID();

    tenantsCriados.push(plataforma);

    await prisma.tenant.create({
      data: {
        id: plataforma,
        nome: 'SMOKE m4 plataforma',
        subdomain: `smoke-m4-${plataforma.slice(0, TAMANHO_SUFIXO)}`,
        status: TENANT_STATUS.ACTIVE,
      },
    });

    master = await criarUsuario(plataforma, ROLES.MASTER);
  });

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: { in: tenantsCriados } } });
    await app?.close();
    await encerrarCache();
  });

  describe('pedido', () => {
    it('o MASTER pede com motivo, modo e duração; o DONO é avisado no sino', async () => {
      const tenant = await criarTenant('pedido');
      const resposta = await pedir(tenant.id);

      expect(resposta.statusCode).toBe(HTTP_STATUS.CREATED);

      expect(resposta.json().data).toMatchObject({
        estado: ESTADO_IMPERSONACAO.PENDENTE,
        motivo: MOTIVO,
        modoPedido: MODO_IMPERSONACAO.ACAO,
        duracaoPedidaMinutos: DURACAO_PEDIDA,
        solicitante: { usuarioId: master.userId, email: master.email },
      });

      const avisos = await getTenantClient(
        tenant.id,
        (tx) => tx.$queryRaw`
          SELECT usuario_id::text, dados FROM notificacoes WHERE tenant_id = ${tenant.id}::uuid
        `,
      );

      expect(avisos).toEqual([
        expect.objectContaining({
          usuario_id: tenant.dono.userId,
          dados: expect.objectContaining({ impersonacaoId: resposta.json().data.id }),
        }),
      ]);
    });

    it('outro pedido com um pendente → 409; motivo curto ou duração acima de 24 h → 400', async () => {
      const tenant = await criarTenant('pedido-duplo');

      expect((await pedir(tenant.id)).statusCode).toBe(HTTP_STATUS.CREATED);

      const duplo = await pedir(tenant.id);

      expect(duplo.statusCode).toBe(HTTP_STATUS.CONFLICT);
      expect(duplo.json().error.code).toBe(ERROR_CODES.IMPERSONACAO_EM_ANDAMENTO);

      expect((await pedir(tenant.id, { motivo: 'curto' })).statusCode).toBe(
        HTTP_STATUS.BAD_REQUEST,
      );

      expect(
        (await pedir(tenant.id, { duracaoMinutos: LIMITES_IMPERSONACAO.DURACAO_MAX_MINUTOS + 1 }))
          .statusCode,
      ).toBe(HTTP_STATUS.BAD_REQUEST);
    });

    it('o DONO e o OPERADOR não pedem; o OPERADOR não vê nem aprova (403)', async () => {
      const tenant = await criarTenant('papeis');
      const { id } = (await pedir(tenant.id)).json().data;

      const peloDono = await app.inject({
        method: 'POST',
        url: `/admin/tenants/${tenant.id}/impersonacoes`,
        headers: autorizacao(tenant.dono),
        payload: { motivo: MOTIVO, modo: 'leitura', duracaoMinutos: DURACAO_PEDIDA },
      });
      const listaOperador = await app.inject({
        method: 'GET',
        url: '/impersonacoes',
        headers: autorizacao(tenant.operador),
      });
      const aprovaOperador = await app.inject({
        method: 'POST',
        url: `/impersonacoes/${id}/aprovar`,
        headers: autorizacao(tenant.operador),
        payload: {},
      });

      expect(peloDono.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
      expect(listaOperador.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
      expect(aprovaOperador.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    });

    it('sem aprovação não há sessão; o pedido expira em 24 h', async () => {
      const tenant = await criarTenant('sem-aprovacao');
      const pedido = (await pedir(tenant.id)).json().data;

      expect(new Date(pedido.expiraEm).getTime()).toBeGreaterThan(
        Date.now() + LIMITES_IMPERSONACAO.PEDIDO_VALIDADE_MS - FOLGA_MS,
      );

      const sessao = await abrirSessao(pedido.id);

      expect(sessao.statusCode).toBe(HTTP_STATUS.CONFLICT);
      expect(sessao.json().error.code).toBe(ERROR_CODES.IMPERSONACAO_NAO_APROVADA);

      // Passou o prazo de resposta: expirado, não dá para aprovar, e cabe outro pedido.
      await prisma.$executeRaw`
        UPDATE public.impersonacoes SET expira_em = now() - interval '1 minute'
        WHERE id = ${pedido.id}::uuid
      `;

      const lista = await app.inject({
        method: 'GET',
        url: '/impersonacoes',
        headers: autorizacao(tenant.dono),
      });

      expect(lista.json().data[0].estado).toBe(ESTADO_IMPERSONACAO.EXPIRADA);
      expect((await aprovar(tenant, pedido.id)).statusCode).toBe(HTTP_STATUS.CONFLICT);
      expect((await pedir(tenant.id)).statusCode).toBe(HTTP_STATUS.CREATED);
    });

    it('o MASTER cancela o pedido pendente', async () => {
      const tenant = await criarTenant('cancela');
      const { id } = (await pedir(tenant.id)).json().data;
      const cancelado = await app.inject({
        method: 'POST',
        url: `/admin/impersonacoes/${id}/cancelar`,
        headers: autorizacao(master),
      });

      expect(cancelado.statusCode).toBe(HTTP_STATUS.OK);
      expect(cancelado.json().data.estado).toBe(ESTADO_IMPERSONACAO.CANCELADA);
      expect((await aprovar(tenant, id)).statusCode).toBe(HTTP_STATUS.CONFLICT);
    });

    it('o DONO recusa', async () => {
      const tenant = await criarTenant('recusa');
      const { id } = (await pedir(tenant.id)).json().data;
      const recusa = await app.inject({
        method: 'POST',
        url: `/impersonacoes/${id}/recusar`,
        headers: autorizacao(tenant.dono),
      });

      expect(recusa.json().data.estado).toBe(ESTADO_IMPERSONACAO.RECUSADA);
      expect((await abrirSessao(id)).statusCode).toBe(HTTP_STATUS.CONFLICT);
    });
  });

  describe('aprovação', () => {
    it('o DONO reduz modo e duração, nunca aumenta (400)', async () => {
      const tenant = await criarTenant('aprova');
      const leitura = (await pedir(tenant.id, { modo: MODO_IMPERSONACAO.LEITURA })).json().data;

      expect(
        (await aprovar(tenant, leitura.id, { modo: MODO_IMPERSONACAO.ACAO })).statusCode,
      ).toBe(HTTP_STATUS.BAD_REQUEST);

      expect(
        (await aprovar(tenant, leitura.id, { duracaoMinutos: DURACAO_PEDIDA + 1 })).statusCode,
      ).toBe(HTTP_STATUS.BAD_REQUEST);

      const aprovada = await aprovar(tenant, leitura.id, { duracaoMinutos: DURACAO_APROVADA });

      expect(aprovada.json().data).toMatchObject({
        estado: ESTADO_IMPERSONACAO.APROVADA,
        modo: MODO_IMPERSONACAO.LEITURA,
        duracaoMinutos: DURACAO_APROVADA,
        respondidoPor: tenant.dono.userId,
      });

      const fim = new Date(aprovada.json().data.expiraEm).getTime();

      expect(Math.abs(fim - (Date.now() + DURACAO_APROVADA * MS_POR_MINUTO))).toBeLessThan(
        FOLGA_MS,
      );
    });
  });

  describe('sessão', () => {
    it('modo leitura: lê; escrever dá 403; a busca por POST é leitura', async () => {
      const tenant = await criarTenant('leitura');
      const { id, token, sessao } = await sessaoAberta(tenant, {
        modo: MODO_IMPERSONACAO.LEITURA,
      });

      expect(sessao).toMatchObject({ modo: MODO_IMPERSONACAO.LEITURA });

      const leitura = await app.inject({
        method: 'GET',
        url: '/crm/leads',
        headers: comToken(token),
      });
      const busca = await app.inject({
        method: 'POST',
        url: '/crm/leads/search',
        headers: comToken(token),
        payload: {},
      });
      const escrita = await app.inject({
        method: 'POST',
        url: '/crm/leads',
        headers: comToken(token),
        payload: { nome: 'Lead do suporte', email: `suporte-${randomUUID()}@smoke.invalid` },
      });

      expect(leitura.statusCode).toBe(HTTP_STATUS.OK);
      expect(busca.statusCode).toBe(HTTP_STATUS.OK);
      expect(escrita.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
      expect(escrita.json().error.code).toBe(ERROR_CODES.IMPERSONACAO_SOMENTE_LEITURA);

      // Sair não é escrita: o front consegue fechar a sessão de leitura.
      const saida = await app.inject({ method: 'POST', url: '/auth/logout', headers: comToken(token) });

      expect(saida.statusCode).toBe(HTTP_STATUS.OK);

      await encerrar(id);
    });

    it('modo ação: escreve como "Suporte Matiz"; a lista bloqueada dá 403', async () => {
      const tenant = await criarTenant('acao');
      const { id, token } = await sessaoAberta(tenant);

      const criado = await app.inject({
        method: 'POST',
        url: '/crm/leads',
        headers: comToken(token),
        payload: { nome: 'Lead do suporte', email: `suporte-${randomUUID()}@smoke.invalid` },
      });

      expect(criado.statusCode).toBe(HTTP_STATUS.CREATED);

      const [evento] = await getTenantClient(
        tenant.id,
        (tx) => tx.$queryRaw`
          SELECT u.nome, u.role, u.ativo
          FROM modulo_crm.crm_lead_event e JOIN usuarios u ON u.id = e.autor_id
          WHERE e.tenant_id = ${tenant.id}::uuid AND e.lead_id = ${criado.json().data.id}::uuid
        `,
      );

      expect(evento).toEqual({ nome: 'Suporte Matiz', role: ROLES.SUPORTE, ativo: false });

      const bloqueadas = [
        { method: 'POST', url: '/onboarding/dispensar' },
        { method: 'POST', url: '/legal/aceites', payload: { documentoId: randomUUID() } },
        { method: 'PUT', url: '/auth/mfa' },
        { method: 'DELETE', url: '/auth/mfa', payload: { senha: 'x' } },
        { method: 'POST', url: '/crm/export', payload: {} },
        { method: 'POST', url: '/crm/export/oportunidades', payload: {} },
        { method: 'POST', url: '/crm/export/tarefas', payload: {} },
        {
          method: 'PUT',
          url: `/crm/export/permissoes/${randomUUID()}`,
          payload: { podeExportar: true },
        },
        { method: 'POST', url: `/crm/leads/${criado.json().data.id}/anonimizar` },
        { method: 'PUT', url: '/crm/configuracoes/lgpd', payload: {} },
        // M6.2: o Reply-To e as regras mandam e-mail em nome do tenant.
        { method: 'PUT', url: '/crm/configuracoes/lembretes', payload: {} },
        { method: 'POST', url: '/crm/configuracoes/lembretes/regras', payload: {} },
        { method: 'PUT', url: `/crm/configuracoes/lembretes/regras/${randomUUID()}`, payload: {} },
        { method: 'DELETE', url: `/crm/configuracoes/lembretes/regras/${randomUUID()}` },
        // M8.1: a regra do cliente (inclusive a de dinheiro) o suporte não muda.
        { method: 'POST', url: '/regras', payload: {} },
        { method: 'PUT', url: `/regras/${randomUUID()}/rascunho`, payload: {} },
        { method: 'POST', url: `/regras/${randomUUID()}/ativar`, payload: {} },
        { method: 'POST', url: `/regras/${randomUUID()}/restaurar`, payload: {} },
        { method: 'DELETE', url: `/regras/${randomUUID()}` },
        // M8.2: o assistente gasta o teto de IA do cliente.
        { method: 'POST', url: '/assistente/propostas', payload: {} },
        { method: 'POST', url: `/impersonacoes/${id}/revogar` },
        { method: 'POST', url: `/impersonacoes/${id}/aprovar`, payload: {} },
        { method: 'POST', url: `/impersonacoes/${id}/recusar` },
      ];

      for (const pedido of bloqueadas) {
        const resposta = await app.inject({ ...pedido, headers: comToken(token) });

        expect([pedido.url, resposta.statusCode]).toEqual([pedido.url, HTTP_STATUS.FORBIDDEN]);
        expect(resposta.json().error.code).toBe(ERROR_CODES.IMPERSONACAO_ACAO_BLOQUEADA);
      }

      await encerrar(id);
    });

    it('o /auth/me da sessão diz que é impersonação, com modo e fim', async () => {
      const tenant = await criarTenant('me');
      const { id, token } = await sessaoAberta(tenant);
      const me = await app.inject({ method: 'GET', url: '/auth/me', headers: comToken(token) });

      expect(me.statusCode).toBe(HTTP_STATUS.OK);

      expect(me.json().data.user).toMatchObject({
        tenantId: tenant.id,
        role: ROLES.DONO,
        impersonacao: { id, modo: MODO_IMPERSONACAO.ACAO, expiraEm: expect.any(String) },
      });

      await encerrar(id);
    });

    it('só o MASTER que pediu abre a sessão', async () => {
      const tenant = await criarTenant('outro-master');
      const { id } = (await pedir(tenant.id)).json().data;

      await aprovar(tenant, id);

      const outro = await criarUsuario(master.tenantId, ROLES.MASTER);
      const resposta = await app.inject({
        method: 'POST',
        url: `/admin/impersonacoes/${id}/sessao`,
        headers: autorizacao(outro),
      });

      expect(resposta.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
      await encerrar(id);
    });

    it('revogada pelo DONO, a requisição seguinte já é recusada (401)', async () => {
      const tenant = await criarTenant('revoga');
      const { id, token } = await sessaoAberta(tenant);

      expect(
        (await app.inject({ method: 'GET', url: '/crm/leads', headers: comToken(token) }))
          .statusCode,
      ).toBe(HTTP_STATUS.OK);

      const revogada = await app.inject({
        method: 'POST',
        url: `/impersonacoes/${id}/revogar`,
        headers: autorizacao(tenant.dono),
      });

      expect(revogada.json().data.estado).toBe(ESTADO_IMPERSONACAO.REVOGADA);

      const depois = await app.inject({ method: 'GET', url: '/crm/leads', headers: comToken(token) });

      expect(depois.statusCode).toBe(HTTP_STATUS.UNAUTHORIZED);
      expect(depois.json().error.code).toBe(ERROR_CODES.IMPERSONACAO_ENCERRADA);
      expect((await abrirSessao(id)).statusCode).toBe(HTTP_STATUS.CONFLICT);
    });

    it('a sessão expira sozinha; o MASTER encerra antes', async () => {
      const tenant = await criarTenant('expira');
      const primeira = await sessaoAberta(tenant);

      await prisma.$executeRaw`
        UPDATE public.impersonacoes SET expira_em = now() - interval '1 minute'
        WHERE id = ${primeira.id}::uuid
      `;

      const expirada = await app.inject({
        method: 'GET',
        url: '/crm/leads',
        headers: comToken(primeira.token),
      });

      expect(expirada.statusCode).toBe(HTTP_STATUS.UNAUTHORIZED);

      const segunda = await sessaoAberta(tenant);

      expect((await encerrar(segunda.id)).json().data.estado).toBe(ESTADO_IMPERSONACAO.ENCERRADA);

      expect(
        (await app.inject({ method: 'GET', url: '/crm/leads', headers: comToken(segunda.token) }))
          .statusCode,
      ).toBe(HTTP_STATUS.UNAUTHORIZED);
    });

    it('tenant suspenso encerra a sessão', async () => {
      const tenant = await criarTenant('suspenso');
      const { token } = await sessaoAberta(tenant);

      await prisma.tenant.update({
        where: { id: tenant.id },
        data: { status: TENANT_STATUS.SUSPENSO },
      });

      const { invalidarStatusDoTenant } = await import('#core/tenant/status-acesso.js');

      await invalidarStatusDoTenant(tenant.id);

      const resposta = await app.inject({
        method: 'GET',
        url: '/crm/leads',
        headers: comToken(token),
      });

      expect(resposta.statusCode).toBe(HTTP_STATUS.UNAUTHORIZED);
    });
  });

  describe('trilha', () => {
    it('o DONO vê o que o suporte fez, e qual MASTER; o MASTER também', async () => {
      const tenant = await criarTenant('trilha');
      const { id, token } = await sessaoAberta(tenant);
      const lead = await app.inject({
        method: 'POST',
        url: '/crm/leads',
        headers: comToken(token),
        payload: { nome: 'Lead da trilha', email: `trilha-${randomUUID()}@smoke.invalid` },
      });

      await app.inject({ method: 'POST', url: '/onboarding/dispensar', headers: comToken(token) });

      await app.inject({
        method: 'GET',
        url: `/crm/leads/${lead.json().data.id}?busca=dado-pessoal`,
        headers: comToken(token),
      });

      await esperarTrilha(id, ACOES_DA_TRILHA);

      const trilha = await app.inject({
        method: 'GET',
        url: `/impersonacoes/${id}/acoes`,
        headers: autorizacao(tenant.dono),
      });

      expect(trilha.statusCode).toBe(HTTP_STATUS.OK);
      expect(trilha.json().data.impersonacao.solicitante.email).toBe(master.email);

      expect(trilha.json().data.itens).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ metodo: 'POST', rota: '/crm/leads', statusCode: HTTP_STATUS.CREATED }),
          expect.objectContaining({
            metodo: 'POST',
            rota: '/onboarding/dispensar',
            statusCode: HTTP_STATUS.FORBIDDEN,
          }),
          expect.objectContaining({
            metodo: 'GET',
            rota: '/crm/leads/:id',
            parametros: { id: lead.json().data.id },
          }),
        ]),
      );

      // Nunca a query string (pode ter dado pessoal).
      expect(JSON.stringify(trilha.json().data.itens)).not.toContain('dado-pessoal');

      const doMaster = await app.inject({
        method: 'GET',
        url: `/admin/impersonacoes/${id}/acoes`,
        headers: autorizacao(master),
      });

      expect(doMaster.json().data.itens.length).toBe(trilha.json().data.itens.length);

      await encerrar(id);
    });

    it('a trilha não se altera (UPDATE recusado), mas sai com o tenant', async () => {
      const tenant = await criarTenant('trilha-imutavel');
      const { id, token } = await sessaoAberta(tenant);

      await app.inject({ method: 'GET', url: '/crm/leads', headers: comToken(token) });
      await esperarTrilha(id, 1);

      await expect(
        prisma.$executeRaw`
          UPDATE public.impersonacao_acoes SET status_code = 200
          WHERE impersonacao_id = ${id}::uuid
        `,
      ).rejects.toThrow(/append-only/);

      await prisma.tenant.delete({ where: { id: tenant.id } });

      const sobra = await prisma.$queryRaw`
        SELECT count(*)::int AS n FROM public.impersonacao_acoes WHERE impersonacao_id = ${id}::uuid
      `;

      expect(sobra[0].n).toBe(0);
    });
  });

  describe('usuário "Suporte Matiz"', () => {
    it('não loga e não aparece na lista de usuários', async () => {
      const tenant = await criarTenant('suporte');
      const { id } = await sessaoAberta(tenant);
      const [suporte] = await prisma.$queryRaw`
        SELECT id::text, email FROM usuarios
        WHERE tenant_id = ${tenant.id}::uuid AND role = ${ROLES.SUPORTE}
      `;

      const login = await app.inject({
        method: 'POST',
        url: '/auth/login',
        payload: { email: suporte.email },
      });
      const usuarios = await app.inject({
        method: 'GET',
        url: '/crm/usuarios',
        headers: autorizacao(tenant.dono),
      });

      expect(login.statusCode).toBe(HTTP_STATUS.UNAUTHORIZED);
      expect(JSON.stringify(usuarios.json().data)).not.toContain(suporte.id);

      // O banco não deixa ativá-lo.
      await expect(
        prisma.$executeRaw`UPDATE usuarios SET ativo = TRUE WHERE id = ${suporte.id}::uuid`,
      ).rejects.toThrow(/chk_usuarios_suporte_inativo/);

      await encerrar(id);
    });
  });

  describe('isolamento', () => {
    it('um tenant não vê nem responde a impersonação de outro', async () => {
      const a = await criarTenant('rls-a');
      const b = await criarTenant('rls-b');
      const { id } = (await pedir(a.id)).json().data;

      const linhas = await getTenantClient(
        b.id,
        (tx) => tx.$queryRaw`SELECT id FROM public.impersonacoes WHERE id = ${id}::uuid`,
      );
      const listaB = await app.inject({
        method: 'GET',
        url: '/impersonacoes',
        headers: autorizacao(b.dono),
      });

      expect(linhas).toHaveLength(0);
      expect(listaB.json().data).toEqual([]);
      expect((await aprovar(b, id)).statusCode).toBe(HTTP_STATUS.NOT_FOUND);
    });
  });
});
