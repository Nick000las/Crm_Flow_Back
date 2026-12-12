import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '#api/app.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { ESTADO_ITEM } from '#core/onboarding/constants.js';
import {
  calcularOnboarding,
  dispensarOnboarding,
  resumoOnboarding,
  resumosDosTenants,
} from '#core/onboarding/onboarding.js';
import { invalidarFeatures } from '#core/tenant/feature-flags.js';
import { invalidarAcessoModulo } from '#core/tenant/module-access.js';
import { crmModule } from '#modules/nucleo/crm/index.js';
import { HTTP_STATUS, ROLES, TENANT_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

/**
 * M3 da sprint de negócio contra o Postgres (decisões do dono em 11/12): cada
 * item do guia muda de estado com o dado real; módulo não contratado vira
 * `nao_se_aplica` e o score ainda fecha 100; dispensar exige os
 * obrigatórios; a conclusão é gravada uma vez só; RLS por tenant.
 *
 * GRAVA no banco de `DATABASE_URL`: tenants SMOKE, apagados no fim (CASCADE).
 * Só roda com `CRM_DB_TESTS=1`. Exige a migration 0108.
 */

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const SCORE_MAXIMO = 100;
const SCORE_OBRIGATORIOS = 60;
const PESO_CONVITE = 6;
const ITENS = 8;
const ITENS_DO_ATENDIMENTO = 4;
const MODULOS = ['atendimento', 'crm'];
const { FEITO, PENDENTE, NAO_SE_APLICA } = ESTADO_ITEM;

rodar('M3: onboarding no banco', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantsCriados = [];
  let app;

  /** @param {string} rotulo @param {string[]} [modulos] */
  async function criarTenant(rotulo, modulos = MODULOS) {
    const id = randomUUID();

    tenantsCriados.push(id);

    await prisma.tenant.create({
      data: {
        id,
        nome: `SMOKE m3 ${rotulo}`,
        subdomain: `smoke-m3-${id.slice(0, TAMANHO_SUFIXO)}`,
        status: TENANT_STATUS.ACTIVE,
        modulosAtivos: { create: modulos.map((moduleKey) => ({ moduleKey })) },
        // A tela de listas do CRM fica atrás desta flag.
        featureFlags: {
          create: modulos.includes('crm') ? [{ moduleKey: 'crm', featureKey: 'crm.listas' }] : [],
        },
      },
    });

    await invalidarAcessoModulo(id);
    await invalidarFeatures(id);

    if (modulos.includes('crm')) {
      await crmModule.reconciliar(id);
    }

    const dono = await criarUsuario(id, ROLES.DONO);

    return { id, dono };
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

    return { tenantId, userId: usuario.id, role };
  }

  /** @param {string} tenantId @param {(tx: any) => Promise<T>} fn @template T */
  const comTenant = (tenantId, fn) => getTenantClient(tenantId, fn);

  /** @param {string} tenantId @param {string} chave */
  async function estadoDe(tenantId, chave) {
    const { itens } = await calcularOnboarding(tenantId);

    return itens.find((item) => item.chave === chave).estado;
  }

  /** @param {string} tenantId @param {string} [estado] */
  const criarCanal = (tenantId, estado = 'inativo') =>
    comTenant(tenantId, (tx) =>
      tx.$queryRaw`
        INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
        VALUES (${tenantId}::uuid, 'whatsapp', 'Canal M3', ${`smoke-m3-${randomUUID()}`}, ${estado})
        RETURNING id::text
      `.then((linhas) => /** @type {string} */ (linhas[0].id)),
    );

  /** Conversa com uma mensagem de entrada; devolve o que precisa para responder. */
  async function criarConversa(tenantId) {
    const canalId = await criarCanal(tenantId);

    return comTenant(tenantId, async (tx) => {
      const [contato] = await tx.$queryRaw`
        INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo)
        VALUES (${tenantId}::uuid, ${canalId}::uuid, ${`55119${Date.now()}`})
        RETURNING id::text
      `;
      const [conversa] = await tx.$queryRaw`
        INSERT INTO modulo_atendimento.conversas (tenant_id, canal_id, contato_id)
        VALUES (${tenantId}::uuid, ${canalId}::uuid, ${contato.id}::uuid)
        RETURNING id::text
      `;

      await tx.$executeRaw`
        INSERT INTO modulo_atendimento.mensagens (tenant_id, conversa_id, canal_id, direcao, conteudo)
        VALUES (${tenantId}::uuid, ${conversa.id}::uuid, ${canalId}::uuid, 'entrada', 'oi')
      `;

      return { canalId, conversaId: conversa.id };
    });
  }

  /**
   * @param {string} tenantId
   * @param {{ canalId: string, conversaId: string }} conversa
   * @param {{ tipoEnvio: string, envioEstado: string, statusEntrega?: string }} saida
   */
  const responder = (tenantId, { canalId, conversaId }, saida) =>
    comTenant(
      tenantId,
      (tx) => tx.$executeRaw`
        INSERT INTO modulo_atendimento.mensagens
          (tenant_id, conversa_id, canal_id, direcao, conteudo, tipo_envio, envio_estado, status_entrega)
        VALUES (
          ${tenantId}::uuid, ${conversaId}::uuid, ${canalId}::uuid, 'saida', 'olá',
          ${saida.tipoEnvio}, ${saida.envioEstado}, ${saida.statusEntrega ?? 'enviado'}
        )
      `,
    );

  /** @param {string} tenantId */
  const pipelinePadrao = (tenantId) =>
    comTenant(tenantId, (tx) =>
      tx.$queryRaw`
        SELECT id::text FROM modulo_crm.crm_pipeline WHERE tenant_id = ${tenantId}::uuid AND is_default
      `.then((linhas) => /** @type {string} */ (linhas[0].id)),
    );

  /** @param {{ tenantId: string, userId: string, role: string }} usuario */
  const autorizacao = (usuario) => ({
    authorization: `Bearer ${signAccessToken(app, usuario)}`,
  });

  /** @param {string} tenantId */
  const ligarBot = (tenantId) =>
    comTenant(
      tenantId,
      (tx) => tx.$executeRaw`
        INSERT INTO modulo_atendimento.config_bot (tenant_id, ligado) VALUES (${tenantId}::uuid, true)
        ON CONFLICT (tenant_id) DO UPDATE SET ligado = true
      `,
    );

  /** @param {string} tenantId */
  const salvarPersona = (tenantId) =>
    comTenant(
      tenantId,
      (tx) => tx.$executeRaw`
        INSERT INTO modulo_atendimento.persona (tenant_id, nome_assistente, tom)
        VALUES (${tenantId}::uuid, 'Ana', 'neutro')
      `,
    );

  /** @param {string} tenantId */
  const configurarHorario = (tenantId) =>
    comTenant(
      tenantId,
      (tx) => tx.$executeRaw`
        INSERT INTO modulo_atendimento.horario_atendimento (tenant_id, dia, inicio, fim)
        VALUES (${tenantId}::uuid, 1, '08:00', '12:00')
      `,
    );

  /** @param {string} tenantId @param {boolean} [ativo] */
  const criarCampo = (tenantId, ativo = true) =>
    comTenant(
      tenantId,
      (tx) => tx.$executeRaw`
        INSERT INTO modulo_crm.crm_field (tenant_id, chave, label, type, is_active)
        VALUES (${tenantId}::uuid, ${`campo_${randomUUID().slice(0, TAMANHO_SUFIXO)}`}, 'Campo M3', 'text', ${ativo})
      `,
    );

  /** @param {string} tenantId @param {{ publicar: boolean }} opcoes */
  const criarFormulario = (tenantId, { publicar }) =>
    comTenant(tenantId, async (tx) => {
      const [formulario] = await tx.$queryRaw`
        INSERT INTO modulo_crm.crm_form (tenant_id, name)
        VALUES (${tenantId}::uuid, ${`Form ${randomUUID()}`})
        RETURNING id::text
      `;

      if (publicar) {
        const [versao] = await tx.$queryRaw`
          INSERT INTO modulo_crm.crm_form_version
            (tenant_id, form_id, version, sections, fields_snapshot, consent_text)
          VALUES (${tenantId}::uuid, ${formulario.id}::uuid, 1, '[]'::jsonb, '[]'::jsonb, 'ok')
          RETURNING id::text
        `;

        await tx.$executeRaw`
          UPDATE modulo_crm.crm_form SET current_version_id = ${versao.id}::uuid
          WHERE id = ${formulario.id}::uuid
        `;
      }

      return /** @type {string} */ (formulario.id);
    });

  /** Os 3 obrigatórios: WhatsApp ativo, funil editado (pela rota) e lead respondido pelo bot. */
  async function fazerObrigatorios({ id, dono }) {
    await criarCanal(id, 'ativo');
    await responder(id, await criarConversa(id), { tipoEnvio: 'ia', envioEstado: 'enviado' });

    const resposta = await app.inject({
      method: 'PUT',
      url: `/crm/configuracoes/pipelines/${await pipelinePadrao(id)}`,
      headers: autorizacao(dono),
      payload: { nome: 'Vendas da loja' },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
  }

  /** Todos os itens feitos. */
  async function fazerTudo(tenant) {
    await fazerObrigatorios(tenant);
    await ligarBot(tenant.id);
    await salvarPersona(tenant.id);
    await configurarHorario(tenant.id);
    await criarCampo(tenant.id);
    await criarUsuario(tenant.id, ROLES.OPERADOR);
    await criarFormulario(tenant.id, { publicar: true });
  }

  /** @param {string} tenantId */
  const lerRegistro = (tenantId) =>
    prisma.$queryRaw`
      SELECT concluido_em, score_conclusao, motivo_conclusao, dispensado_em
      FROM public.onboarding_tenant WHERE tenant_id = ${tenantId}::uuid
    `.then((linhas) => linhas[0]);

  beforeAll(async () => {
    app = await buildApp({
      config: loadEnv({
        ...process.env,
        NODE_ENV: 'test',
        CORS_ORIGIN: 'http://localhost:5173',
        JWT_SECRET: 'access-secret-with-at-least-32-characters',
        JWT_REFRESH_SECRET: 'refresh-secret-with-at-least-32-characters',
      }),
      logger: false,
    });
  });

  afterAll(async () => {
    if (tenantsCriados.length > 0) {
      await prisma.$executeRaw`
        DELETE FROM modulo_crm.leads WHERE tenant_id = ANY (${tenantsCriados}::uuid[])
      `;

      await prisma.tenant.deleteMany({ where: { id: { in: tenantsCriados } } });
    }

    await app?.close();
    await encerrarCache();
  });

  it('tenant novo: os 8 itens pendentes e score 0 (o pipeline padrão não conta)', async () => {
    const { id } = await criarTenant('novo');
    const onboarding = await calcularOnboarding(id);

    expect(onboarding.itens.map((item) => item.estado)).toEqual(Array(ITENS).fill(PENDENTE));

    expect(onboarding).toMatchObject({
      score: 0,
      obrigatoriosFeitos: false,
      podeDispensar: false,
      oculto: false,
      dispensadoEm: null,
      conclusao: null,
    });
  });

  it('WhatsApp conectado: canal inativo não conta; ativo conta', async () => {
    const { id } = await criarTenant('whatsapp');
    const canalId = await criarCanal(id, 'inativo');

    expect(await estadoDe(id, 'whatsapp_conectado')).toBe(PENDENTE);

    await comTenant(
      id,
      (tx) => tx.$executeRaw`
        UPDATE modulo_atendimento.canais SET estado = 'ativo' WHERE id = ${canalId}::uuid
      `,
    );

    expect(await estadoDe(id, 'whatsapp_conectado')).toBe(FEITO);
  });

  describe('lead respondido (decisão do dono: humano ou bot, enviado de verdade)', () => {
    it('só a entrada, texto automático, template ou envio que falhou não contam', async () => {
      const { id } = await criarTenant('respondido-nao');
      const conversa = await criarConversa(id);

      expect(await estadoDe(id, 'lead_respondido')).toBe(PENDENTE);

      await responder(id, conversa, { tipoEnvio: 'automacao', envioEstado: 'enviado' });
      await responder(id, conversa, { tipoEnvio: 'template_hsm', envioEstado: 'enviado' });
      await responder(id, conversa, { tipoEnvio: 'manual', envioEstado: 'falhou' });
      await responder(id, conversa, { tipoEnvio: 'manual', envioEstado: 'pendente' });

      await responder(id, conversa, {
        tipoEnvio: 'ia',
        envioEstado: 'enviado',
        statusEntrega: 'falhou',
      });

      expect(await estadoDe(id, 'lead_respondido')).toBe(PENDENTE);
    });

    it('a resposta do bot conta', async () => {
      const { id } = await criarTenant('respondido-bot');

      await responder(id, await criarConversa(id), { tipoEnvio: 'ia', envioEstado: 'enviado' });

      expect(await estadoDe(id, 'lead_respondido')).toBe(FEITO);
    });

    it('a resposta humana conta', async () => {
      const { id } = await criarTenant('respondido-humano');

      await responder(id, await criarConversa(id), {
        tipoEnvio: 'manual',
        envioEstado: 'enviado',
      });

      expect(await estadoDe(id, 'lead_respondido')).toBe(FEITO);
    });
  });

  describe('funil configurado (decisão do dono: marca de edição pelo usuário)', () => {
    it('o reconcile de novo não marca o pipeline padrão como editado', async () => {
      const { id } = await criarTenant('funil-reconcile');

      await crmModule.reconciliar(id);

      expect(await estadoDe(id, 'funil_configurado')).toBe(PENDENTE);
    });

    it('renomear o pipeline pela rota conta', async () => {
      const tenant = await criarTenant('funil-renomear');
      const resposta = await app.inject({
        method: 'PUT',
        url: `/crm/configuracoes/pipelines/${await pipelinePadrao(tenant.id)}`,
        headers: autorizacao(tenant.dono),
        payload: { nome: 'Funil da loja' },
      });

      expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
      expect(await estadoDe(tenant.id, 'funil_configurado')).toBe(FEITO);
    });

    it('criar uma etapa no pipeline conta', async () => {
      const tenant = await criarTenant('funil-etapa');
      const resposta = await app.inject({
        method: 'POST',
        url: `/crm/configuracoes/pipelines/${await pipelinePadrao(tenant.id)}/status`,
        headers: autorizacao(tenant.dono),
        payload: { label: 'Proposta enviada', category: 'aberto' },
      });

      expect(resposta.statusCode).toBe(HTTP_STATUS.CREATED);
      expect(await estadoDe(tenant.id, 'funil_configurado')).toBe(FEITO);
    });

    it('mexer nos status pela tela de listas (sem pipeline) marca o padrão', async () => {
      const tenant = await criarTenant('funil-listas');
      const resposta = await app.inject({
        method: 'POST',
        url: '/crm/configuracoes/listas/status',
        headers: autorizacao(tenant.dono),
        payload: { label: 'Visita marcada', category: 'aberto' },
      });

      expect(resposta.statusCode).toBe(HTTP_STATUS.CREATED);
      expect(await estadoDe(tenant.id, 'funil_configurado')).toBe(FEITO);
    });

    it('mexer em outra lista (origem) não conta', async () => {
      const tenant = await criarTenant('funil-origem');
      const resposta = await app.inject({
        method: 'POST',
        url: '/crm/configuracoes/listas/fonte_lead',
        headers: autorizacao(tenant.dono),
        payload: { label: 'Feira' },
      });

      expect(resposta.statusCode).toBe(HTTP_STATUS.CREATED);
      expect(await estadoDe(tenant.id, 'funil_configurado')).toBe(PENDENTE);
    });
  });

  it('bot configurado: só ligado ou só persona não conta; os dois contam', async () => {
    const { id } = await criarTenant('bot');

    await ligarBot(id);
    expect(await estadoDe(id, 'bot_configurado')).toBe(PENDENTE);

    await comTenant(
      id,
      (tx) => tx.$executeRaw`
        UPDATE modulo_atendimento.config_bot SET ligado = false WHERE tenant_id = ${id}::uuid
      `,
    );

    await salvarPersona(id);
    expect(await estadoDe(id, 'bot_configurado')).toBe(PENDENTE);

    await ligarBot(id);
    expect(await estadoDe(id, 'bot_configurado')).toBe(FEITO);
  });

  it('horário de atendimento: um intervalo cadastrado conta', async () => {
    const { id } = await criarTenant('horario');

    expect(await estadoDe(id, 'horario_configurado')).toBe(PENDENTE);
    await configurarHorario(id);
    expect(await estadoDe(id, 'horario_configurado')).toBe(FEITO);
  });

  it('campos do CRM: os do sistema e o personalizado desativado não contam', async () => {
    const { id } = await criarTenant('campos');

    await criarCampo(id, false);
    expect(await estadoDe(id, 'campos_crm')).toBe(PENDENTE);

    await criarCampo(id, true);
    expect(await estadoDe(id, 'campos_crm')).toBe(FEITO);
  });

  it('usuário convidado: o usuário técnico do bot não conta; um OPERADOR sem senha conta', async () => {
    const { id } = await criarTenant('convite');

    await criarUsuario(id, ROLES.BOT);
    expect(await estadoDe(id, 'usuario_convidado')).toBe(PENDENTE);

    await criarUsuario(id, ROLES.OPERADOR);
    expect(await estadoDe(id, 'usuario_convidado')).toBe(FEITO);
  });

  it('formulário publicado: rascunho e formulário desativado não contam', async () => {
    const { id } = await criarTenant('formulario');

    await criarFormulario(id, { publicar: false });
    expect(await estadoDe(id, 'formulario_publicado')).toBe(PENDENTE);

    const publicado = await criarFormulario(id, { publicar: true });

    expect(await estadoDe(id, 'formulario_publicado')).toBe(FEITO);

    await comTenant(
      id,
      (tx) => tx.$executeRaw`
        UPDATE modulo_crm.crm_form SET is_active = false WHERE id = ${publicado}::uuid
      `,
    );

    expect(await estadoDe(id, 'formulario_publicado')).toBe(PENDENTE);
  });

  it('sem o atendimento contratado: os itens dele não se aplicam e o resto fecha 100', async () => {
    const tenant = await criarTenant('so-crm', ['crm']);
    const antes = await calcularOnboarding(tenant.id);
    const doAtendimento = antes.itens.filter((item) => item.modulo === 'atendimento');

    expect(doAtendimento.map((item) => [item.estado, item.pesoEfetivo])).toEqual(
      Array(ITENS_DO_ATENDIMENTO).fill([NAO_SE_APLICA, 0]),
    );

    expect(antes.itens.reduce((soma, item) => soma + item.pesoEfetivo, 0)).toBe(SCORE_MAXIMO);

    const resposta = await app.inject({
      method: 'PUT',
      url: `/crm/configuracoes/pipelines/${await pipelinePadrao(tenant.id)}`,
      headers: autorizacao(tenant.dono),
      payload: { nome: 'Funil' },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);

    // WhatsApp e lead respondido (obrigatórios) não se aplicam: o funil basta.
    expect(await calcularOnboarding(tenant.id)).toMatchObject({
      obrigatoriosFeitos: true,
      podeDispensar: true,
    });

    await criarCampo(tenant.id);
    await criarUsuario(tenant.id, ROLES.OPERADOR);
    await criarFormulario(tenant.id, { publicar: true });

    expect((await calcularOnboarding(tenant.id)).score).toBe(SCORE_MAXIMO);
  });

  describe('dispensa e conclusão', () => {
    it('obrigatório pendente → 409 com as chaves, e nada é gravado', async () => {
      const { id } = await criarTenant('dispensa-cedo');

      await expect(dispensarOnboarding(id)).rejects.toMatchObject({
        statusCode: HTTP_STATUS.CONFLICT,
        code: ERROR_CODES.ONBOARDING_OBRIGATORIOS_PENDENTES,
        details: {
          pendentes: ['whatsapp_conectado', 'lead_respondido', 'funil_configurado'],
        },
      });

      expect(await lerRegistro(id)).toBeUndefined();
    });

    it('com os obrigatórios feitos: o guia some e a conclusão grava score e motivo, uma vez só', async () => {
      const tenant = await criarTenant('dispensa');

      await fazerObrigatorios(tenant);

      const dispensado = await dispensarOnboarding(tenant.id);

      expect(dispensado).toMatchObject({
        oculto: true,
        podeDispensar: false,
        score: SCORE_OBRIGATORIOS,
        conclusao: { score: SCORE_OBRIGATORIOS, motivo: 'dispensa' },
      });

      expect(dispensado.dispensadoEm).toBe(dispensado.conclusao.concluidoEm);

      const gravado = await lerRegistro(tenant.id);

      // Dispensar de novo e chegar a 100 depois não sobrescrevem nada.
      await expect(dispensarOnboarding(tenant.id)).resolves.toMatchObject({
        conclusao: dispensado.conclusao,
        dispensadoEm: dispensado.dispensadoEm,
      });

      await ligarBot(tenant.id);
      await salvarPersona(tenant.id);
      await configurarHorario(tenant.id);
      await criarCampo(tenant.id);
      await criarUsuario(tenant.id, ROLES.OPERADOR);
      await criarFormulario(tenant.id, { publicar: true });

      const depois = await calcularOnboarding(tenant.id);

      expect(depois.score).toBe(SCORE_MAXIMO);
      expect(depois.conclusao).toEqual(dispensado.conclusao);
      expect(await lerRegistro(tenant.id)).toEqual(gravado);
    });

    it('chegar a 100 grava a conclusão "score_100"; dispensar depois só marca a dispensa', async () => {
      const tenant = await criarTenant('cem');

      await fazerTudo(tenant);

      const concluido = await calcularOnboarding(tenant.id);

      expect(concluido).toMatchObject({
        score: SCORE_MAXIMO,
        oculto: false,
        conclusao: { score: SCORE_MAXIMO, motivo: 'score_100' },
      });

      // Ler de novo não regrava.
      await expect(calcularOnboarding(tenant.id)).resolves.toMatchObject({
        conclusao: concluido.conclusao,
      });

      const dispensado = await dispensarOnboarding(tenant.id);

      expect(dispensado.oculto).toBe(true);
      expect(dispensado.conclusao).toEqual(concluido.conclusao);
    });

    it('o banco recusa reescrever uma conclusão gravada, mesmo direto no SQL', async () => {
      const tenant = await criarTenant('imutavel');

      await fazerObrigatorios(tenant);
      await dispensarOnboarding(tenant.id);

      await expect(
        comTenant(
          tenant.id,
          (tx) => tx.$executeRaw`
            UPDATE public.onboarding_tenant
            SET score_conclusao = 100, motivo_conclusao = 'score_100'
            WHERE tenant_id = ${tenant.id}::uuid
          `,
        ),
      ).rejects.toThrow();

      await expect(
        comTenant(
          tenant.id,
          (tx) => tx.$executeRaw`
            UPDATE public.onboarding_tenant SET dispensado_em = NULL
            WHERE tenant_id = ${tenant.id}::uuid
          `,
        ),
      ).rejects.toThrow();
    });
  });

  it('RLS: um tenant não lê nem grava o onboarding de outro', async () => {
    const a = await criarTenant('rls-a');
    const b = await criarTenant('rls-b');

    await fazerObrigatorios(a);
    await dispensarOnboarding(a.id);

    const vistoPorB = await comTenant(
      b.id,
      (tx) => tx.$queryRaw`
        SELECT tenant_id FROM public.onboarding_tenant WHERE tenant_id = ${a.id}::uuid
      `,
    );

    expect(vistoPorB).toEqual([]);

    await expect(
      comTenant(
        b.id,
        (tx) => tx.$executeRaw`
          INSERT INTO public.onboarding_tenant (tenant_id, dispensado_em) VALUES (${a.id}::uuid, now())
        `,
      ),
    ).rejects.toThrow();
  });

  it('a linha sai junto com o tenant (FK com CASCADE)', async () => {
    const tenant = await criarTenant('cascade');

    await fazerObrigatorios(tenant);
    await dispensarOnboarding(tenant.id);
    await prisma.$executeRaw`DELETE FROM modulo_crm.leads WHERE tenant_id = ${tenant.id}::uuid`;
    await prisma.tenant.delete({ where: { id: tenant.id } });

    expect(await lerRegistro(tenant.id)).toBeUndefined();
  });

  it('resumo do /auth/me: só o DONO recebe; OPERADOR e MASTER recebem null', async () => {
    const tenant = await criarTenant('resumo');
    const operador = await criarUsuario(tenant.id, ROLES.OPERADOR);

    await expect(resumoOnboarding(tenant.dono)).resolves.toEqual({
      score: PESO_CONVITE,
      oculto: false,
      obrigatoriosFeitos: false,
    });

    await expect(resumoOnboarding(operador)).resolves.toBeNull();

    await expect(
      resumoOnboarding({ tenantId: tenant.id, userId: randomUUID(), role: ROLES.MASTER }),
    ).resolves.toBeNull();
  });

  it('painel do MASTER: score e conclusão de vários tenants', async () => {
    const vazio = await criarTenant('painel-vazio');
    const dispensado = await criarTenant('painel-dispensado');

    await fazerObrigatorios(dispensado);
    await dispensarOnboarding(dispensado.id);

    const resumos = await resumosDosTenants([vazio.id, dispensado.id]);

    expect(resumos.get(vazio.id)).toEqual({ score: 0, conclusao: null });

    expect(resumos.get(dispensado.id)).toMatchObject({
      score: SCORE_OBRIGATORIOS,
      conclusao: { score: SCORE_OBRIGATORIOS, motivo: 'dispensa' },
    });
  });

  it('HTTP: o DONO lê e dispensa; o OPERADOR recebe 403', async () => {
    const tenant = await criarTenant('http');
    const operador = await criarUsuario(tenant.id, ROLES.OPERADOR);

    const comoOperador = await app.inject({
      method: 'GET',
      url: '/onboarding',
      headers: autorizacao(operador),
    });
    const conflito = await app.inject({
      method: 'POST',
      url: '/onboarding/dispensar',
      headers: autorizacao(tenant.dono),
    });

    expect(comoOperador.statusCode).toBe(HTTP_STATUS.FORBIDDEN);
    expect(conflito.statusCode).toBe(HTTP_STATUS.CONFLICT);

    await fazerObrigatorios(tenant);

    const dispensa = await app.inject({
      method: 'POST',
      url: '/onboarding/dispensar',
      headers: autorizacao(tenant.dono),
    });
    const leitura = await app.inject({
      method: 'GET',
      url: '/onboarding',
      headers: autorizacao(tenant.dono),
    });

    expect(dispensa.statusCode).toBe(HTTP_STATUS.OK);
    expect(leitura.json().data).toMatchObject({ oculto: true, score: SCORE_OBRIGATORIOS + PESO_CONVITE });
  });
});
