/* eslint-disable no-magic-numbers -- os valores e contagens são o próprio cenário */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { getAdminClient } from '#core/db/tenantClient.js';

import { obterMetricasDoAtendimento } from './services/metricas.service.js';

/**
 * S3-F01 (receita influenciada) e S3-F02 (funil da conversa) contra o Postgres: a borda dos 30 dias,
 * quem conta como bot, uma soma por negócio, o filtro de canal, as etapas em cadeia e o outro
 * tenant. GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só com `CRM_DB_TESTS=1`.
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const SUFIXO = 8;
const PERIODO = { de: '2026-06-01', ate: '2026-06-30' };
const GANHO = '2026-06-15 12:00:00';
const HA_29_DIAS = '2026-05-17 12:00:00';
const HA_30_DIAS = '2026-05-16 12:00:00';
const HA_31_DIAS = '2026-05-15 12:00:00';

rodar('Receita influenciada e funil (S3-F01/F02)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenants = [randomUUID(), randomUUID()];
  const [tenantA, tenantB] = tenants;
  const base = {};

  /** @param {string} tenant */
  const prepararTenant = async (tenant) => {
    await prisma.tenant.create({
      data: {
        id: tenant,
        nome: 'SMOKE receita',
        subdomain: `smoke-rec-${tenant.slice(0, SUFIXO)}`,
        fusoHorario: 'America/Sao_Paulo',
      },
    });

    const canais = [];

    for (const nome of ['A', 'B']) {
      const [{ id }] = await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
        VALUES (${tenant}::uuid, 'whatsapp', ${nome}, ${randomUUID()}, 'ativo')
        RETURNING id::text`;

      canais.push(id);
    }

    const [{ id: pipeline }] = await prisma.$queryRaw`
      INSERT INTO modulo_crm.crm_pipeline (tenant_id, name, type)
      VALUES (${tenant}::uuid, 'Funil', 'sales')
      RETURNING id::text`;

    const [{ id: posVenda }] = await prisma.$queryRaw`
      INSERT INTO modulo_crm.crm_pipeline (tenant_id, name, type)
      VALUES (${tenant}::uuid, 'Pós-venda', 'service')
      RETURNING id::text`;

    base[tenant] = { canais, pipeline, posVenda };
  };

  /** @param {string} [tenant] */
  const pessoa = async (tenant = tenantA) =>
    (
      await prisma.$queryRaw`
        INSERT INTO modulo_crm.leads (tenant_id, nome, telefone)
        VALUES (${tenant}::uuid, 'Pessoa', ${`55${randomUUID().slice(0, SUFIXO)}`})
        RETURNING id::text`
    )[0].id;

  const negocio = (
    lead,
    { tenant = tenantA, valor = null, ganhoEm = GANHO, excluido = false, funil = 'pipeline' },
  ) =>
    prisma.$executeRaw`
      INSERT INTO modulo_crm.crm_deal
        (tenant_id, lead_id, pipeline_id, status, status_category, won_at, amount, deleted_at)
      VALUES (${tenant}::uuid, ${lead}::uuid, ${base[tenant][funil]}::uuid,
        ${ganhoEm ? 'ganho' : 'novo'}, ${ganhoEm ? 'ganho' : 'aberto'}, ${ganhoEm}::timestamp,
        ${valor}::numeric, ${excluido ? GANHO : null}::timestamp)`;

  /** Conversa da pessoa com uma saída `tipoEnvio` em `quando`. */
  const conversa = async (
    lead,
    { tenant = tenantA, canal = 0, aberta = GANHO, envios = [['ia', HA_29_DIAS]] },
  ) => {
    const canalId = base[tenant].canais[canal];
    const [{ id: contato }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo)
      VALUES (${tenant}::uuid, ${canalId}::uuid, ${randomUUID()})
      RETURNING id::text`;
    const [{ id }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.conversas
        (tenant_id, canal_id, contato_id, lead_id, created_at)
      VALUES (${tenant}::uuid, ${canalId}::uuid, ${contato}::uuid, ${lead}::uuid, ${aberta}::timestamp)
      RETURNING id::text`;

    for (const [tipoEnvio, quando] of envios) {
      await prisma.$executeRaw`
        INSERT INTO modulo_atendimento.mensagens
          (tenant_id, conversa_id, canal_id, direcao, tipo_envio, conteudo, created_at)
        VALUES (${tenant}::uuid, ${id}::uuid, ${canalId}::uuid, 'saida', ${tipoEnvio}, 'x',
          ${quando}::timestamp)`;
    }

    return id;
  };

  beforeAll(async () => {
    for (const tenant of tenants) {
      await prepararTenant(tenant);
    }
  });

  afterAll(async () => {
    for (const id of tenants) {
      await prisma.$executeRaw`DELETE FROM modulo_crm.crm_deal WHERE tenant_id = ${id}::uuid`;
    }

    await prisma.tenant.deleteMany({ where: { id: { in: tenants } } });
  });

  it('receita: 29 e 30 dias contam, 31 não; só IA; um negócio soma uma vez', async () => {
    const casos = [
      { valor: 100, envios: [['ia', HA_29_DIAS]] },
      { valor: 200, envios: [['ia', HA_30_DIAS]] },
      { valor: 400, envios: [['ia', HA_31_DIAS]] },
      { valor: 800, envios: [['manual', HA_29_DIAS]] },
      { valor: 1600, envios: [['automacao', HA_29_DIAS]] },
      { valor: null, envios: [['ia', GANHO]] },
    ];

    for (const { valor, envios } of casos) {
      const lead = await pessoa();

      await negocio(lead, { valor });
      await conversa(lead, { envios });
    }

    // Duas conversas do bot com a mesma pessoa: o negócio entra uma vez.
    const duas = await pessoa();

    await negocio(duas, { valor: 50 });
    await conversa(duas, {});
    await conversa(duas, { canal: 1 });

    // O card do Pós-venda concluído não é outro negócio ganho.
    await negocio(duas, { valor: 6400, funil: 'posVenda' });

    // Excluído, ganho fora do período e mensagem depois do ganho não contam.
    for (const extra of [
      { excluido: true },
      { ganhoEm: '2026-07-15 12:00:00' },
      { envios: [['ia', '2026-06-15 12:00:01']] },
    ]) {
      const lead = await pessoa();

      await negocio(lead, { valor: 3200, ...extra });
      await conversa(lead, extra);
    }

    // Outro tenant, mesmas datas.
    const fora = await pessoa(tenantB);

    await negocio(fora, { tenant: tenantB, valor: 9999 });
    await conversa(fora, { tenant: tenantB });

    const todos = await obterMetricasDoAtendimento(tenantA, PERIODO);

    expect(todos.receitaInfluenciada).toEqual({
      valor: 350,
      negocios: 4,
      semValor: 1,
      janelaDias: 30,
    });

    const soB = await obterMetricasDoAtendimento(tenantA, {
      ...PERIODO,
      canalId: base[tenantA].canais[1],
    });

    expect(soB.receitaInfluenciada).toMatchObject({ valor: 50, negocios: 1, semValor: 0 });

    const outro = await obterMetricasDoAtendimento(tenantB, PERIODO);

    expect(outro.receitaInfluenciada).toMatchObject({ valor: 9999, negocios: 1 });
  });

  it('funil: cada etapa exige a anterior', async () => {
    const periodo = { de: '2026-03-01', ate: '2026-03-31' };
    const aberta = '2026-03-10 12:00:00';
    const agendar = async (conversaId) => {
      const [{ id: chamada }] = await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.ferramentas_chamadas
          (tenant_id, conversa_id, ferramenta, autonomia, chave_idempotencia)
        VALUES (${tenantA}::uuid, ${conversaId}::uuid, 'agendar_horario', 'autonomo',
          ${randomUUID()})
        RETURNING id::text`;

      await prisma.$executeRaw`
        INSERT INTO modulo_atendimento.agendamentos_do_bot
          (tenant_id, conversa_id, chamada_id, reserva_id)
        VALUES (${tenantA}::uuid, ${conversaId}::uuid, ${chamada}::uuid, ${randomUUID()}::uuid)`;
    };
    const nova = async (deal) => {
      const lead = await pessoa();

      if (deal) {
        await negocio(lead, deal);
      }

      return conversa(lead, { aberta, envios: [] });
    };

    // Só iniciada; agendada sem oportunidade (não passa); excluída (não qualifica).
    await nova(null);
    await agendar(await nova(null));
    await agendar(await nova({ ganhoEm: null, excluido: true }));
    // Qualificada; qualificada e agendada; as três; ganha sem agendar (para em qualificada);
    // ganho de antes da conversa não conta como ganha.
    await nova({ ganhoEm: null });
    await agendar(await nova({ ganhoEm: null }));
    await agendar(await nova({ ganhoEm: '2026-03-20 12:00:00' }));
    await nova({ ganhoEm: '2026-03-20 12:00:00' });
    await agendar(await nova({ ganhoEm: '2026-02-01 12:00:00' }));

    const { funil } = await obterMetricasDoAtendimento(tenantA, periodo);

    expect(funil.map(({ etapa, conversas }) => [etapa, conversas])).toEqual([
      ['iniciada', 8],
      ['qualificada', 5],
      ['agendada_ou_orcada', 3],
      ['ganha', 1],
    ]);

    expect(funil[1].taxa).toBe(0.625);

    const outro = await obterMetricasDoAtendimento(tenantB, periodo);

    expect(outro.funil[0]).toEqual({ etapa: 'iniciada', conversas: 0, taxa: null });
  });
});
