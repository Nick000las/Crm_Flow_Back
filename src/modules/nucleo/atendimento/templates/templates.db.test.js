import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '#api/app.js';
import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { invalidarFeatures } from '#core/tenant/feature-flags.js';
import { invalidarAcessoModulo } from '#core/tenant/module-access.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import { ATENDIMENTO_FEATURES, MODULO_ATENDIMENTO } from '../constants.js';

/**
 * Templates por canal (S1-F01, migration 0096) contra o Postgres: RLS, unicidade de nome e idioma
 * por canal, CHECKs e as rotas entre tenants. GRAVA no banco de `DATABASE_URL` (tenants SMOKE,
 * apagados no fim): só roda com `CRM_DB_TESTS=1`. Exige a 0070 e a 0096.
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const LIMITE_ALEATORIO = 1_000_000_000;
const NENHUMA_LINHA = 0;
const UMA_LINHA = 1;
const CORPO_GRANDE = 1_025;
const URL = '/atendimento/templates';

const numeroNovo = () => `98${Date.now()}${randomInt(LIMITE_ALEATORIO)}`;

rodar('Templates por canal (S1-F01) no banco (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const donoA = randomUUID();
  const operadorA = randomUUID();
  const donoB = randomUUID();
  const canalA1 = randomUUID();
  const canalA2 = randomUUID();
  const canalB = randomUUID();
  let app;

  /** @param {string} tenantId @param {string} userId @param {string} role */
  const tokenDe = (tenantId, userId, role) => app.jwt.access.sign({ tenantId, userId, role });

  /** @param {string} method @param {string} url @param {unknown} payload @param {string} tenantId @param {string} userId @param {string} [role] */
  async function chamar(method, url, payload, tenantId, userId, role = ROLES.DONO) {
    const resposta = await app.inject({
      method,
      url,
      payload,
      headers: { authorization: `Bearer ${tokenDe(tenantId, userId, role)}` },
    });

    return {
      status: resposta.statusCode,
      dados: resposta.body ? JSON.parse(resposta.body)?.data : null,
      bruto: resposta.body,
    };
  }

  const comoDonoA = (method, url, payload) => chamar(method, url, payload, tenantA, donoA);
  const comoDonoB = (method, url, payload) => chamar(method, url, payload, tenantB, donoB);

  const corpo = (canalId, extras = {}) => ({
    canalId,
    nome: 'pedido_confirmado',
    categoria: 'utility',
    corpo: 'Seu pedido foi confirmado. Obrigado!',
    ...extras,
  });

  /** SQL cru dentro do tenant (RLS ligada), para provar as constraints. */
  const inserirComoTenant = (tenantId, canalId, nome, idioma = 'pt_BR', extras = {}) =>
    getTenantClient(
      tenantId,
      (tx) =>
        tx.$executeRaw`
        INSERT INTO modulo_atendimento.templates_canal
          (tenant_id, canal_id, nome, idioma, categoria, corpo, estado)
        VALUES
          (${tenantId}::uuid, ${canalId}::uuid, ${nome}, ${idioma},
           ${extras.categoria ?? 'utility'}, ${extras.corpo ?? 'Texto'}, ${extras.estado ?? 'rascunho'})
      `,
    );

  const criarTenant = async (tenantId, nome, canalId) => {
    await prisma.tenant.create({
      data: { id: tenantId, nome, subdomain: `smoke-tpl-${tenantId.slice(0, TAMANHO_SUFIXO)}` },
    });

    await prisma.tenantModule.create({ data: { tenantId, moduleKey: MODULO_ATENDIMENTO } });

    await prisma.tenantModuleFeature.create({
      data: {
        tenantId,
        moduleKey: MODULO_ATENDIMENTO,
        featureKey: ATENDIMENTO_FEATURES.CANAL_WHATSAPP,
      },
    });

    await invalidarFeatures(tenantId);
    await invalidarAcessoModulo(tenantId);

    await prisma.$executeRaw`
      INSERT INTO modulo_atendimento.canais (id, tenant_id, tipo, nome, phone_number_id, estado)
      VALUES (${canalId}::uuid, ${tenantId}::uuid, 'whatsapp', 'Canal', ${numeroNovo()}, 'inativo')
    `;
  };

  beforeAll(async () => {
    await criarTenant(tenantA, 'SMOKE templates A', canalA1);
    await criarTenant(tenantB, 'SMOKE templates B', canalB);

    await prisma.$executeRaw`
      INSERT INTO modulo_atendimento.canais (id, tenant_id, tipo, nome, phone_number_id, estado)
      VALUES (${canalA2}::uuid, ${tenantA}::uuid, 'whatsapp', 'Canal 2', ${numeroNovo()}, 'inativo')
    `;

    await prisma.usuario.createMany({
      data: [
        { id: donoA, tenantId: tenantA, role: ROLES.DONO },
        { id: operadorA, tenantId: tenantA, role: ROLES.OPERADOR },
        { id: donoB, tenantId: tenantB, role: ROLES.DONO },
      ].map(({ id, tenantId, role }) => ({
        id,
        tenantId,
        nome: 'Usuário',
        email: `${id}@smoke.test`,
        senhaHash: 'test',
        role,
      })),
    });

    app = await buildApp({
      config: {
        APP_NAME: 'crm-templates',
        NODE_ENV: 'test',
        CORS_ORIGIN: '*',
        JWT_SECRET: 'local-test-secret-access-only',
        JWT_REFRESH_SECRET: 'local-test-secret-refresh-only',
      },
    });
  });

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });

    const restantes = await prisma.tenant.count({ where: { id: { in: [tenantA, tenantB] } } });

    await app?.close();
    await encerrarCache();
    expect(restantes).toBe(NENHUMA_LINHA);
  });

  it('1. DONO cria rascunho pela rota; OPERADOR é barrado', async () => {
    const criado = await comoDonoA('POST', URL, corpo(canalA1));

    expect(criado.status, criado.bruto).toBe(HTTP_STATUS.CREATED);
    expect(criado.dados).toMatchObject({ estado: 'rascunho', idioma: 'pt_BR', canalId: canalA1 });

    const barrado = await chamar(
      'POST',
      URL,
      corpo(canalA1, { nome: 'outro' }),
      tenantA,
      operadorA,
      ROLES.OPERADOR,
    );

    expect(barrado.status).toBe(HTTP_STATUS.FORBIDDEN);
  });

  it('2. nome + idioma são únicos por canal: repetir dá 409; outro idioma ou outro canal passa', async () => {
    const repetido = await comoDonoA('POST', URL, corpo(canalA1));

    expect(repetido.status, repetido.bruto).toBe(HTTP_STATUS.CONFLICT);

    expect((await comoDonoA('POST', URL, corpo(canalA1, { idioma: 'en_US' }))).status).toBe(
      HTTP_STATUS.CREATED,
    );

    expect((await comoDonoA('POST', URL, corpo(canalA2))).status).toBe(HTTP_STATUS.CREATED);
  });

  it('3. a constraint única vale no banco, também por SQL cru', async () => {
    await expect(inserirComoTenant(tenantA, canalA1, 'pedido_confirmado')).rejects.toThrow(
      /uq_atendimento_templates_canal_nome_idioma|23505/,
    );
  });

  it('4. RLS: tenant B não lista, não lê, não edita, não exclui nem envia template do A', async () => {
    const lista = await comoDonoA('GET', URL);
    const idA = lista.dados[0].id;

    expect((await comoDonoB('GET', URL)).dados).toEqual([]);
    expect((await comoDonoB('GET', `${URL}/${idA}`)).status).toBe(HTTP_STATUS.NOT_FOUND);

    expect((await comoDonoB('PUT', `${URL}/${idA}`, { corpo: 'x' })).status).toBe(
      HTTP_STATUS.NOT_FOUND,
    );

    expect((await comoDonoB('DELETE', `${URL}/${idA}`)).status).toBe(HTTP_STATUS.NOT_FOUND);
    expect((await comoDonoB('POST', `${URL}/${idA}/enviar`)).status).toBe(HTTP_STATUS.NOT_FOUND);
  });

  it('5. canal de outro tenant não aceita template (404 na rota, FK composta no banco)', async () => {
    expect((await comoDonoB('POST', URL, corpo(canalA1))).status).toBe(HTTP_STATUS.NOT_FOUND);
    await expect(inserirComoTenant(tenantB, canalA1, 'x_y')).rejects.toThrow();
  });

  it('6. RLS no SQL: sem o tenant certo a linha não aparece nem entra', async () => {
    const vistas = await getTenantClient(
      tenantB,
      (tx) => tx.$queryRaw`SELECT id FROM modulo_atendimento.templates_canal`,
    );

    expect(vistas).toHaveLength(NENHUMA_LINHA);

    await expect(
      getTenantClient(
        tenantB,
        (tx) => tx.$executeRaw`
        INSERT INTO modulo_atendimento.templates_canal (tenant_id, canal_id, nome, categoria, corpo)
        VALUES (${tenantA}::uuid, ${canalA1}::uuid, 'invasor', 'utility', 'x')
      `,
      ),
    ).rejects.toThrow();
  });

  it('7. CHECKs: nome fora do padrão, categoria, estado e corpo acima de 1024 são recusados', async () => {
    await expect(inserirComoTenant(tenantA, canalA1, 'Nome Ruim')).rejects.toThrow();

    await expect(
      inserirComoTenant(tenantA, canalA1, 'ok_1', 'pt_BR', { categoria: 'outra' }),
    ).rejects.toThrow();

    await expect(
      inserirComoTenant(tenantA, canalA1, 'ok_2', 'pt_BR', { estado: 'pendente' }),
    ).rejects.toThrow();

    await expect(
      inserirComoTenant(tenantA, canalA1, 'ok_3', 'pt_BR', { corpo: 'a'.repeat(CORPO_GRANDE) }),
    ).rejects.toThrow();
  });

  it('8. só o rascunho sem id da Meta é excluído', async () => {
    const criado = await comoDonoA('POST', URL, corpo(canalA1, { nome: 'para_excluir' }));

    expect((await comoDonoA('DELETE', `${URL}/${criado.dados.id}`)).status).toBe(HTTP_STATUS.OK);

    expect((await comoDonoA('GET', `${URL}/${criado.dados.id}`)).status).toBe(
      HTTP_STATUS.NOT_FOUND,
    );

    await prisma.$executeRaw`
      UPDATE modulo_atendimento.templates_canal SET estado = 'aprovado', meta_template_id = ${randomUUID()}
      WHERE tenant_id = ${tenantA}::uuid AND canal_id = ${canalA1}::uuid
        AND nome = 'pedido_confirmado' AND idioma = 'pt_BR'
    `;

    const aprovado = (await comoDonoA('GET', `${URL}?estado=aprovado`)).dados;

    expect(aprovado).toHaveLength(UMA_LINHA);

    expect((await comoDonoA('DELETE', `${URL}/${aprovado[0].id}`)).status).toBe(
      HTTP_STATUS.CONFLICT,
    );

    expect((await comoDonoA('PUT', `${URL}/${aprovado[0].id}`, { corpo: 'x' })).status).toBe(
      HTTP_STATUS.CONFLICT,
    );
  });

  it('9. envio sem validação mínima volta 400 sem chamar a Meta; o id da Meta é único por tenant', async () => {
    const criado = await comoDonoA(
      'POST',
      URL,
      corpo(canalA2, { nome: 'sem_exemplo', corpo: 'Oi {{1}}, tudo bem por aí?' }),
    );
    const enviado = await comoDonoA('POST', `${URL}/${criado.dados.id}/enviar`);

    expect(enviado.status, enviado.bruto).toBe(HTTP_STATUS.BAD_REQUEST);

    await expect(
      prisma.$executeRaw`
        UPDATE modulo_atendimento.templates_canal SET meta_template_id = 'dup'
        WHERE tenant_id = ${tenantA}::uuid AND nome IN ('sem_exemplo', 'pedido_confirmado')
      `,
    ).rejects.toThrow();
  });
});
