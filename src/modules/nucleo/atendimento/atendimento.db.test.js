import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MODULES } from '#api/modules.js';
import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { registrarModulos } from '#core/registry/modules.js';
import { TenantManagement } from '#core/tenant/management.js';
import { invalidarAcessoModulo } from '#core/tenant/module-access.js';
import { buscarUsuarioBot } from '#core/tenant/usuario-bot.js';
import { ROLES } from '#shared/constants/index.js';

import { DEPENDENCIAS_DO_CRM, MODULO_ATENDIMENTO, PENDENCIAS_DO_ATENDIMENTO } from './constants.js';

/**
 * Testes de aceite do B4 (S0-09) contra o Postgres: as tabelas da 0070, a RLS,
 * as FKs com o CRM e o `reconciliar`.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda
 * com `CRM_DB_TESTS=1`. Exige a 0070.
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const UMA_LINHA = 1;
const DUAS_VEZES = 2;
const NENHUMA_LINHA = 0;

rodar('Atendimento (B4) no banco (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const phoneNumberA = `smoke-${randomUUID()}`;
  const phoneNumberA2 = `smoke-${randomUUID()}`;
  const phoneNumberB = `smoke-${randomUUID()}`;
  const donoA = randomUUID();
  let canalA = '';
  let canalA2 = '';
  let contatoA = '';
  let conversaA = '';
  let leadA = '';

  /** @param {string} id @param {string} nome */
  const tenantSmoke = (id, nome) =>
    prisma.tenant.create({
      data: { id, nome, subdomain: `smoke-atend-${id.slice(0, TAMANHO_SUFIXO)}` },
    });

  /** @param {string} tenantId @param {string} phoneNumberId */
  const criarCanal = (tenantId, phoneNumberId) =>
    getTenantClient(tenantId, (tx) =>
      tx.$queryRaw`
        INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id)
        VALUES (${tenantId}::uuid, 'whatsapp', 'Canal de teste', ${phoneNumberId})
        RETURNING id::text
      `.then((linhas) => /** @type {string} */ (linhas[0].id)),
    );

  /** @param {string} tenantId @param {string} tabela */
  const contar = (tenantId, tabela) =>
    getTenantClient(tenantId, (tx) =>
      tx
        .$queryRawUnsafe(`SELECT count(*)::int AS total FROM modulo_atendimento.${tabela}`)
        .then((linhas) => /** @type {number} */ (linhas[0].total)),
    );

  /** @param {string} tenantId */
  const contarBots = (tenantId) => prisma.usuario.count({ where: { tenantId, role: ROLES.BOT } });

  /** @param {string} tenantId */
  const reconciliarTodos = async (tenantId) => {
    const relatorios = {};

    for (const modulo of MODULES.filter((m) => typeof m.reconciliar === 'function')) {
      relatorios[modulo.key] = await modulo.reconciliar?.(tenantId);
    }

    return relatorios;
  };

  beforeAll(async () => {
    registrarModulos(MODULES);
    await tenantSmoke(tenantA, 'SMOKE atendimento A');
    await tenantSmoke(tenantB, 'SMOKE atendimento B');

    await prisma.usuario.create({
      data: {
        id: donoA,
        tenantId: tenantA,
        nome: 'Dono',
        email: `${donoA}@smoke.test`,
        role: ROLES.DONO,
        ativo: true,
      },
    });

    leadA = /** @type {string} */ (
      (
        await prisma.$queryRaw`
          INSERT INTO modulo_crm.leads (tenant_id, nome, telefone)
          VALUES (${tenantA}::uuid, 'Pessoa de teste', '11999990000')
          RETURNING id::text
        `
      )[0].id
    );
  });

  afterAll(async () => {
    await prisma.$executeRaw`DELETE FROM modulo_crm.leads WHERE tenant_id IN (${tenantA}::uuid, ${tenantB}::uuid)`;
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
    await encerrarCache();
  });

  it('1. insere em cada tabela do módulo', async () => {
    canalA = await criarCanal(tenantA, phoneNumberA);
    canalA2 = await criarCanal(tenantA, phoneNumberA2);

    contatoA = await getTenantClient(tenantA, (tx) =>
      tx.$queryRaw`
        INSERT INTO modulo_atendimento.contatos_canal
          (tenant_id, canal_id, identificador_externo, lead_id)
        VALUES (${tenantA}::uuid, ${canalA}::uuid, '5511999990000', ${leadA}::uuid)
        RETURNING id::text
      `.then((linhas) => /** @type {string} */ (linhas[0].id)),
    );

    conversaA = await getTenantClient(tenantA, (tx) =>
      tx.$queryRaw`
        INSERT INTO modulo_atendimento.conversas
          (tenant_id, canal_id, contato_id, lead_id, usuario_atribuido_id)
        VALUES (${tenantA}::uuid, ${canalA}::uuid, ${contatoA}::uuid, ${leadA}::uuid, ${donoA}::uuid)
        RETURNING id::text, status, modo_ia
      `.then((linhas) => {
        expect(linhas[0]).toMatchObject({ status: 'aberta', modo_ia: 'shadow' });

        return /** @type {string} */ (linhas[0].id);
      }),
    );

    await getTenantClient(
      tenantA,
      (tx) => tx.$executeRaw`
        INSERT INTO modulo_atendimento.mensagens
          (tenant_id, conversa_id, canal_id, direcao, conteudo, external_id)
        VALUES (${tenantA}::uuid, ${conversaA}::uuid, ${canalA}::uuid, 'entrada', 'oi', 'wamid.1')
      `,
    );

    await getTenantClient(
      tenantA,
      (tx) => tx.$executeRaw`
        INSERT INTO modulo_atendimento.templates_hsm (tenant_id, canal_id, nome, corpo)
        VALUES (${tenantA}::uuid, ${canalA}::uuid, 'boas_vindas', 'Olá')
      `,
    );

    for (const tabela of ['canais', 'contatos_canal', 'conversas', 'mensagens', 'templates_hsm']) {
      expect(await contar(tenantA, tabela)).toBeGreaterThanOrEqual(UMA_LINHA);
    }
  });

  it('2. outro tenant não lê (RLS) e não grava no tenant alheio', async () => {
    for (const tabela of ['canais', 'contatos_canal', 'conversas', 'mensagens', 'templates_hsm']) {
      expect(await contar(tenantB, tabela)).toBe(NENHUMA_LINHA);
    }

    await expect(
      getTenantClient(
        tenantB,
        (tx) => tx.$executeRaw`
          INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id)
          VALUES (${tenantA}::uuid, 'whatsapp', 'Invasor', ${`smoke-${randomUUID()}`})
        `,
      ),
    ).rejects.toThrow();
  });

  it('3. external_id duplicado no mesmo canal é recusado e em outro canal é aceito', async () => {
    const inserir = (canalId) =>
      getTenantClient(
        tenantA,
        (tx) => tx.$executeRaw`
          INSERT INTO modulo_atendimento.mensagens
            (tenant_id, conversa_id, canal_id, direcao, conteudo, external_id)
          VALUES (${tenantA}::uuid, ${conversaA}::uuid, ${canalId}::uuid, 'entrada', 'oi', 'wamid.dup')
        `,
      );

    await inserir(canalA);
    await expect(inserir(canalA)).rejects.toThrow();
    await expect(inserir(canalA2)).resolves.toBe(UMA_LINHA);
  });

  it('4. phone_number_id duplicado entre tenants é recusado', async () => {
    await criarCanal(tenantB, phoneNumberB);
    await expect(criarCanal(tenantB, phoneNumberA)).rejects.toThrow();
  });

  it('5. excluir a pessoa zera lead_id no contato e na conversa e mantém as linhas', async () => {
    await prisma.$executeRaw`DELETE FROM modulo_crm.leads WHERE id = ${leadA}::uuid`;

    const contato = await getTenantClient(
      tenantA,
      (tx) =>
        tx.$queryRaw`SELECT lead_id, tenant_id::text FROM modulo_atendimento.contatos_canal WHERE id = ${contatoA}::uuid`,
    );
    const conversa = await getTenantClient(
      tenantA,
      (tx) =>
        tx.$queryRaw`SELECT lead_id, tenant_id::text, usuario_atribuido_id::text AS atribuido FROM modulo_atendimento.conversas WHERE id = ${conversaA}::uuid`,
    );

    expect(contato).toHaveLength(UMA_LINHA);
    expect(contato[0].lead_id).toBeNull();
    expect(contato[0].tenant_id).toBe(tenantA);
    expect(conversa).toHaveLength(UMA_LINHA);
    expect(conversa[0].lead_id).toBeNull();
    expect(conversa[0].tenant_id).toBe(tenantA);
    // O SET NULL é só da coluna da pessoa: o atendente continua.
    expect(conversa[0].atribuido).toBe(donoA);
  });

  it('6. reconciliar duas vezes não cria nada nem lança, com e sem crm.assistente', async () => {
    const reconciliar = /** @type {(id: string) => Promise<any>} */ (
      MODULES.find((m) => m.key === MODULO_ATENDIMENTO)?.reconciliar
    );
    const tabelas = ['canais', 'contatos_canal', 'conversas', 'mensagens', 'templates_hsm'];
    const antes = await Promise.all(tabelas.map((t) => contar(tenantA, t)));

    // Sem o CRM nem a flag: relata e não cria o bot.
    const primeiro = await reconciliar(tenantA);
    const segundo = await reconciliar(tenantA);

    expect(segundo).toEqual(primeiro);

    expect(primeiro.pendencias).toEqual([
      PENDENCIAS_DO_ATENDIMENTO.CRM_INATIVO,
      PENDENCIAS_DO_ATENDIMENTO.ASSISTENTE_DESLIGADO,
      PENDENCIAS_DO_ATENDIMENTO.BOT_AUSENTE,
    ]);

    expect(await buscarUsuarioBot(tenantA)).toBeNull();

    // Com o CRM e a flag ligados pelo MASTER: o bot nasce pelo CRM, não por aqui.
    await prisma.tenantModule.create({
      data: { tenantId: tenantA, moduleKey: DEPENDENCIAS_DO_CRM.MODULO },
    });

    // A lista de módulos ativos é cacheada: a leitura anterior ficou velha.
    await invalidarAcessoModulo(tenantA);

    await TenantManagement.atualizarFeaturesTenant(tenantA, [
      DEPENDENCIAS_DO_CRM.FEATURE_ASSISTENTE,
    ]);

    const completo = await reconciliar(tenantA);

    expect(await reconciliar(tenantA)).toEqual(completo);
    expect(completo.pendencias).toEqual([]);

    const depois = await Promise.all(tabelas.map((t) => contar(tenantA, t)));

    expect(depois).toEqual(antes);
  });

  it('7. reconciliar duas vezes não duplica o usuário bot', async () => {
    expect(await contarBots(tenantA)).toBe(UMA_LINHA);

    for (let rodada = 0; rodada < DUAS_VEZES; rodada += 1) {
      await reconciliarTodos(tenantA);
    }

    expect(await contarBots(tenantA)).toBe(UMA_LINHA);
  });
});
