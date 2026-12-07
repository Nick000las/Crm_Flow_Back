import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { ROLES } from '#shared/constants/index.js';

import { listarHistoricoDaConversa } from '../inbox/adapters/atribuicao.repository.js';
import { contarConversas, listarConversas } from '../inbox/services/inbox.service.js';
import {
  gravarConfigDoTransbordo,
  lerConfigDoTransbordo,
  marcarAguardandoHumano,
} from './adapters/transbordo.repository.js';

/**
 * S1-D04 contra o Postgres (0082): o transbordo grava estado e motivo na conversa e o evento no
 * histórico, uma vez só; o recorte "aguardando humano" do inbox lê essa coluna; a
 * configuração do dono grava e lê; a RLS isola o tenant.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com
 * `CRM_DB_TESTS=1`. Exige as migrations 0070 a 0077, 0080, 0082 e 0095.
 */

vi.mock('#core/registry/modules.js', () => ({
  obterApiPublica: () => ({ buscarPessoasParaVinculo: async () => ({ itens: [] }) }),
}));

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const LIMITE_ALEATORIO = 1_000_000_000;
const TUDO = 50;

rodar('Transbordo (S1-D04) no banco (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const dona = randomUUID();
  let conversaA = '';

  beforeAll(async () => {
    for (const [tenantId, nome] of [
      [tenantA, 'SMOKE transbordo A'],
      [tenantB, 'SMOKE transbordo B'],
    ]) {
      await prisma.tenant.create({
        data: { id: tenantId, nome, subdomain: `smoke-trb-${tenantId.slice(0, TAMANHO_SUFIXO)}` },
      });
    }

    await prisma.usuario.create({
      data: {
        id: dona,
        tenantId: tenantA,
        nome: 'Dona',
        email: `${dona}@smoke.test`,
        senhaHash: 'test',
        role: ROLES.DONO,
      },
    });

    const canal = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
        VALUES (${tenantA}::uuid, 'whatsapp', 'Canal SMOKE', ${`94${randomInt(LIMITE_ALEATORIO)}`}, 'ativo')
        RETURNING id::text
      `
    )[0].id;

    const contato = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo)
        VALUES (${tenantA}::uuid, ${canal}::uuid, ${`55119${randomInt(LIMITE_ALEATORIO)}`})
        RETURNING id::text
      `
    )[0].id;

    conversaA = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.conversas (tenant_id, canal_id, contato_id, modo_ia, ultima_mensagem_em)
        VALUES (${tenantA}::uuid, ${canal}::uuid, ${contato}::uuid, 'autopilot', now())
        RETURNING id::text
      `
    )[0].id;
  });

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
    await encerrarCache();
  });

  const leitor = () => ({ tenantId: tenantA, userId: dona, role: ROLES.DONO });

  it('1. antes do transbordo: com bot, não aguarda humano', async () => {
    await expect(contarConversas(leitor())).resolves.toMatchObject({
      comBot: 1,
      aguardandoHumano: 0,
    });
  });

  it('2. RLS: o tenant B não transborda a conversa de A', async () => {
    await expect(
      marcarAguardandoHumano(tenantB, {
        conversaId: conversaA,
        rodadaId: null,
        gatilho: 'palavra_de_risco',
        motivo: 'palavra_de_risco',
        termo: 'procon',
      }),
    ).resolves.toBe(false);
  });

  it('3. transborda com motivo: estado na conversa, evento no histórico, uma vez só', async () => {
    const transbordo = {
      conversaId: conversaA,
      rodadaId: null,
      gatilho: 'pedido_do_cliente',
      motivo: 'pedido_do_cliente',
      termo: 'atendente',
    };

    await expect(marcarAguardandoHumano(tenantA, transbordo)).resolves.toBe(true);

    await expect(
      marcarAguardandoHumano(tenantA, { ...transbordo, gatilho: 'regra', motivo: 'sem_ia' }),
    ).resolves.toBe(false);

    const historico = await listarHistoricoDaConversa(tenantA, conversaA);

    expect(historico).toHaveLength(1);

    expect(historico[0]).toMatchObject({
      tipo: 'transbordo',
      gatilho: 'pedido_do_cliente',
      motivo: 'pedido_do_cliente',
      termo: 'atendente',
    });
  });

  it('4. o inbox: recorte e contagem "aguardando humano" pela coluna; sai de "com bot"', async () => {
    await expect(contarConversas(leitor())).resolves.toMatchObject({
      comBot: 0,
      aguardandoHumano: 1,
    });

    const { itens } = await listarConversas(leitor(), {
      escopo: 'todas',
      recorte: 'aguardando_humano',
      limite: TUDO,
    });

    expect(itens.map((item) => item.id)).toEqual([conversaA]);

    expect(itens[0].transbordo).toMatchObject({
      gatilho: 'pedido_do_cliente',
      motivo: 'pedido_do_cliente',
      termo: 'atendente',
    });
  });

  it('5. configuração do dono grava, lê e é isolada por tenant', async () => {
    await gravarConfigDoTransbordo(tenantA, {
      pedidoHumano: ['vendedor'],
      palavrasDeRisco: ['anvisa'],
      assuntosParaHumano: ['reembolso'],
      usuarioId: dona,
    });

    await expect(lerConfigDoTransbordo(tenantA)).resolves.toMatchObject({
      pedidoHumano: ['vendedor'],
      palavrasDeRisco: ['anvisa'],
      assuntosParaHumano: ['reembolso'],
    });

    await expect(lerConfigDoTransbordo(tenantB)).resolves.toBeNull();
  });
});
