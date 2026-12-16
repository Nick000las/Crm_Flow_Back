/* eslint-disable no-magic-numbers -- valores de dinheiro e contagens literais deixam as contas dos testes legíveis */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '#api/app.js';
import { MODULES } from '#api/modules.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { registrarModulos } from '#core/registry/modules.js';
import { invalidarAcessoModulo } from '#core/tenant/module-access.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import { MODULO_ATENDIMENTO } from '../constants.js';
import { obterCustosMensais } from './services/custos.service.js';

/**
 * S2-H03 no banco: custo mensal (IA e templates da Meta), isolamento por tenant e a chave de
 * configuração do dono. GRAVA no banco de `DATABASE_URL`: só com `CRM_DB_TESTS=1`.
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const SUFIXO = 8;
const AGORA = new Date('2026-12-15T15:00:00Z');
const URL = '/atendimento/custos';
const CHAVE = '/configuracoes/atendimento.custos.meta';

rodar('Custos mensais S2-H03 (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const a = { id: randomUUID(), canal: randomUUID(), conversa: randomUUID(), dono: randomUUID() };
  const b = { id: randomUUID(), canal: randomUUID(), conversa: randomUUID(), dono: randomUUID() };
  const operadorA = randomUUID();
  let app;

  const chamar = async (token, metodo, url, body) => {
    const resposta = await app.inject({
      method: metodo,
      url,
      headers: { authorization: `Bearer ${token}` },
      ...(body ? { payload: body } : {}),
    });

    return { status: resposta.statusCode, dados: resposta.json().data };
  };

  /** Cria tenant, canal, contato, conversa e o usuário DONO. */
  async function montar(t, nome) {
    await prisma.tenant.create({
      data: { id: t.id, nome, subdomain: `smoke-cus-${t.id.slice(0, SUFIXO)}` },
    });

    await prisma.tenantModule.create({ data: { tenantId: t.id, moduleKey: MODULO_ATENDIMENTO } });
    await invalidarAcessoModulo(t.id);

    await prisma.$executeRaw`
      INSERT INTO modulo_atendimento.canais (id, tenant_id, tipo, nome, phone_number_id, estado)
      VALUES (${t.canal}::uuid, ${t.id}::uuid, 'whatsapp', 'Canal', ${`pn-${t.id}`}, 'inativo')
    `;

    const [{ id: contato }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo)
      VALUES (${t.id}::uuid, ${t.canal}::uuid, ${`55${t.id.slice(0, SUFIXO)}`})
      RETURNING id::text
    `;

    await prisma.$executeRaw`
      INSERT INTO modulo_atendimento.conversas (id, tenant_id, canal_id, contato_id)
      VALUES (${t.conversa}::uuid, ${t.id}::uuid, ${t.canal}::uuid, ${contato}::uuid)
    `;

    await prisma.usuario.create({
      data: {
        id: t.dono,
        tenantId: t.id,
        nome: 'Dono',
        email: `${t.dono}@smoke.test`,
        role: ROLES.DONO,
      },
    });
  }

  const template = (t, nome, categoria) =>
    prisma.$executeRaw`
      INSERT INTO modulo_atendimento.templates_canal
        (tenant_id, canal_id, nome, idioma, categoria, corpo, estado)
      VALUES (${t.id}::uuid, ${t.canal}::uuid, ${nome}, 'pt_BR', ${categoria}, 'x', 'aprovado')
    `;

  /** Envio de template já enviado, no instante dado (UTC). */
  const envio = (t, nome, quando, { status = 'enviado', estado = 'enviado' } = {}) =>
    prisma.$executeRaw`
      INSERT INTO modulo_atendimento.mensagens
        (tenant_id, conversa_id, canal_id, direcao, tipo, tipo_envio, conteudo, conteudo_saida,
         envio_estado, status_entrega, created_at)
      VALUES (${t.id}::uuid, ${t.conversa}::uuid, ${t.canal}::uuid, 'saida', 'template', 'manual',
        'x', ${JSON.stringify({ nome, idioma: 'pt_BR' })}::jsonb, ${estado}, ${status},
        ${quando}::timestamp)
    `;

  const uso = (t, quando, custo, modelo = 'gpt-4o-mini') =>
    prisma.$executeRaw`
      INSERT INTO modulo_atendimento.uso_ia
        (tenant_id, modulo, modelo, unidade, quantidade, tokens_entrada, tokens_saida,
         tokens_cache, custo_centavos, versao_precos, em)
      VALUES (${t.id}::uuid, 'atendimento', ${modelo}, 'tokens', 20, 10, 10, 0, ${custo}::numeric,
        'v', ${quando}::timestamptz)
    `;

  beforeAll(async () => {
    registrarModulos(MODULES);
    await montar(a, 'SMOKE custos A');
    await montar(b, 'SMOKE custos B');

    await prisma.usuario.create({
      data: {
        id: operadorA,
        tenantId: a.id,
        nome: 'Operador',
        email: `${operadorA}@smoke.test`,
        role: ROLES.OPERADOR,
      },
    });

    await template(a, 'promo', 'marketing');
    await template(a, 'aviso', 'utility');
    await template(a, 'codigo', 'authentication');
    await template(b, 'promo', 'marketing');

    // Dezembro (fuso de São Paulo): 2 marketing, 1 utility; falhos e não enviados não contam.
    await envio(a, 'promo', '2026-12-10 12:00:00');
    await envio(a, 'promo', '2026-12-11 12:00:00');
    await envio(a, 'aviso', '2026-12-12 12:00:00');
    await envio(a, 'promo', '2026-12-12 12:00:00', { status: 'falhou' });
    await envio(a, 'promo', '2026-12-12 12:00:00', { estado: 'pendente' });
    // 01/12 01:00 UTC ainda é novembro em São Paulo (UTC-3).
    await envio(a, 'codigo', '2026-12-01 01:00:00');
    // Template sem par em templates_canal (apagado): sem categoria.
    await envio(a, 'sumido', '2026-12-13 12:00:00');
    // Mês antigo.
    await envio(a, 'promo', '2026-06-10 12:00:00');
    // Do tenant B: nunca aparece no A.
    await envio(b, 'promo', '2026-12-10 12:00:00');
    await envio(b, 'promo', '2026-12-11 12:00:00');

    await uso(a, '2026-12-10T15:00:00Z', '10.5');
    await uso(a, '2026-12-11T15:00:00Z', '4.5', 'gpt-4o');
    await uso(a, '2026-11-20T15:00:00Z', '3');
    await uso(b, '2026-12-10T15:00:00Z', '999');

    app = await buildApp({
      config: loadEnv({
        NODE_ENV: 'test',
        JWT_SECRET: 'access-secret-with-at-least-32-characters',
        JWT_REFRESH_SECRET: 'refresh-secret-with-at-least-32-characters',
      }),
      logger: false,
    });
  });

  afterAll(async () => {
    await app?.close();

    for (const t of [a, b]) {
      await prisma.tenant.delete({ where: { id: t.id } }).catch(() => {});
    }

    await encerrarCache();
  });

  const tokenDe = (t, userId, role = 'DONO') =>
    signAccessToken(app, { tenantId: t.id, userId, role });

  it('1. conta por categoria e mês no fuso da empresa, sem valor da Meta por padrão', async () => {
    const r = await obterCustosMensais(a.id, { meses: 12, agora: AGORA });
    const dez = r.meses[0];
    const nov = r.meses[1];

    expect(r.meses).toHaveLength(12);
    expect(r.valorInformado).toBe(false);
    expect(r.aviso).toBeNull();
    expect(dez.mes).toBe('2026-12');

    expect(dez.meta.mensagens).toMatchObject({
      marketing: 2,
      utility: 1,
      authentication: 0,
      semCategoria: 1,
      total: 4,
    });

    expect(dez.meta.custoCentavos).toBeNull();
    expect(nov.meta.mensagens.authentication).toBe(1);
    expect(r.meses.find((m) => m.mes === '2026-06').meta.mensagens.marketing).toBe(1);
  });

  it('2. IA por mês com total e por modelo; total do mês é parcial sem valor da Meta', async () => {
    const r = await obterCustosMensais(a.id, { meses: 3, agora: AGORA });

    expect(r.meses[0].ia.totalCentavos).toBe(15);
    expect(r.meses[0].ia.porModelo.map((m) => m.modelo)).toEqual(['gpt-4o-mini', 'gpt-4o']);
    expect(r.meses[1].ia.totalCentavos).toBe(3);
    expect(r.meses[0].totalCentavos).toBe(15);
    expect(r.meses[0].totalParcial).toBe(true);
  });

  it('3. isolamento: o tenant B só vê o dele', async () => {
    const r = await obterCustosMensais(b.id, { meses: 1, agora: AGORA });

    expect(r.meses[0].meta.mensagens).toMatchObject({ marketing: 2, utility: 0, total: 2 });
    expect(r.meses[0].ia.totalCentavos).toBe(999);
  });

  it('4. rota: DONO lê; OPERADOR é barrado; mês inválido é 400', async () => {
    const dono = tokenDe(a, a.dono);

    expect((await chamar(dono, 'GET', `${URL}?meses=2`)).status).toBe(HTTP_STATUS.OK);
    expect((await chamar(dono, 'GET', `${URL}?meses=0`)).status).toBe(HTTP_STATUS.BAD_REQUEST);
    expect((await chamar(dono, 'GET', `${URL}?meses=99`)).status).toBe(HTTP_STATUS.BAD_REQUEST);

    expect((await chamar(tokenDe(a, operadorA, 'OPERADOR'), 'GET', URL)).status).toBe(
      HTTP_STATUS.FORBIDDEN,
    );
  });

  it('5. o dono informa o valor pela rota genérica; o custo aparece e é só do tenant dele', async () => {
    const dono = tokenDe(a, a.dono);
    const salvo = await chamar(dono, 'PUT', CHAVE, {
      valor: {
        valoresPorMensagem: { marketing: 0.5, utility: 0.1, authentication: null },
      },
    });

    expect(salvo.status).toBe(HTTP_STATUS.OK);

    const r = (await chamar(dono, 'GET', `${URL}?meses=1`)).dados;

    expect(r.valorInformado).toBe(true);
    expect(r.aviso).toMatch(/não é a fatura da Meta/);
    // 2 x 0,50 + 1 x 0,10 = R$ 1,10 = 110 centavos; o "sem categoria" não entra.
    expect(r.meses[0].meta.custoCentavos).toBe(110);
    expect(r.meses[0].meta.completo).toBe(true);
    expect(r.meses[0].totalCentavos).toBe(125);
    expect(r.meses[0].totalParcial).toBe(false);

    const doB = (await chamar(tokenDe(b, b.dono), 'GET', `${URL}?meses=1`)).dados;

    expect(doB.valorInformado).toBe(false);
    expect(doB.meses[0].meta.custoCentavos).toBeNull();
  });

  it('6. a chave recusa valor inválido e OPERADOR não grava', async () => {
    const dono = tokenDe(a, a.dono);
    const valor = (v) => ({
      valor: { valoresPorMensagem: { marketing: v, utility: null, authentication: null } },
    });

    expect((await chamar(dono, 'PUT', CHAVE, valor(-1))).status).toBe(HTTP_STATUS.BAD_REQUEST);

    expect((await chamar(dono, 'PUT', CHAVE, valor(0.12345))).status).toBe(HTTP_STATUS.BAD_REQUEST);

    expect((await chamar(tokenDe(a, operadorA, 'OPERADOR'), 'PUT', CHAVE, valor(1))).status).toBe(
      HTTP_STATUS.FORBIDDEN,
    );
  });
});
