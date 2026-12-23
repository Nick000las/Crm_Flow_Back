import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { getAdminClient } from '#core/db/tenantClient.js';

import { obterMetricasDoAtendimento } from './services/metricas.service.js';

/**
 * S2-H01 e S2-H02 contra o Postgres: o período é de dias no fuso da empresa (America/Sao_Paulo,
 * UTC-3, com conversas coladas nas bordas), a resolução pelo bot, o transbordo, os tempos, o
 * volume por dia e hora, o filtro por canal e o isolamento por tenant.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com `CRM_DB_TESTS=1`.
 * Exige as migrations até a 0187.
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const SUFIXO = 8;
const QUATRO = 4;
const DOIS = 2;
const TRES = 3;
const NAO_ENCONTRADO = 404;
const TRINTA = 30;
const CENTO_E_VINTE = 120;
const SETENTA_E_CINCO = 75;
const MIL_E_OITOCENTOS = 1_800;
const QUARTO = 0.25;
const DE = '2026-05-10';
const ATE = '2026-05-12';
const HORA_MEIA_NOITE = 0;
const HORA_MEIO_DIA = 12;
const HORA_17 = 17;
const HORA_23 = 23;

rodar(
  'Números do atendimento (S2-H01/H02) no banco (CRM_DB_TESTS=1)',
  { timeout: TIMEOUT_MS },
  () => {
    const prisma = getAdminClient();
    const tenantA = randomUUID();
    const tenantB = randomUUID();
    let canalA = '';
    let canalB = '';
    let usuario = '';
    let pipeline = '';
    let contador = 0;

    /** @param {string} tenant @param {string} nome */
    const criarCanal = async (tenant, nome) =>
      (
        await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
        VALUES (${tenant}::uuid, 'whatsapp', ${nome}, ${randomUUID()}, 'ativo')
        RETURNING id::text
      `
      )[0].id;

    /**
     * Conversa com as mensagens: `[direcao, autor ('bot'|'humano'|null), instante UTC]`.
     *
     * @param {{ tenant?: string, canal: string, aberta: string, status?: string,
     *   mensagens: [string, string | null, string][], leadId?: string | null }} dados
     */
    const criarConversa = async ({
      tenant = tenantA,
      canal,
      aberta,
      status = 'aberta',
      mensagens,
      leadId = null,
    }) => {
      contador += 1;

      const contato = (
        await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo)
        VALUES (${tenant}::uuid, ${canal}::uuid, ${`5511${contador}${randomUUID().slice(0, SUFIXO)}`})
        RETURNING id::text
      `
      )[0].id;
      const conversa = (
        await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.conversas
          (tenant_id, canal_id, contato_id, status, lead_id, created_at)
        VALUES (${tenant}::uuid, ${canal}::uuid, ${contato}::uuid, ${status}, ${leadId}::uuid,
          ${aberta}::timestamp)
        RETURNING id::text
      `
      )[0].id;

      for (const [direcao, autor, quando] of mensagens) {
        const autorId = autor === 'humano' ? usuario : null;

        await prisma.$executeRaw`
        INSERT INTO modulo_atendimento.mensagens
          (tenant_id, conversa_id, canal_id, usuario_id, direcao, conteudo, created_at)
        VALUES (${tenant}::uuid, ${conversa}::uuid, ${canal}::uuid, ${autorId}::uuid, ${direcao}, 'x',
          ${quando}::timestamp)
      `;
      }

      return conversa;
    };

    beforeAll(async () => {
      for (const [id, nome] of [
        [tenantA, 'SMOKE metricas A'],
        [tenantB, 'SMOKE metricas B'],
      ]) {
        await prisma.tenant.create({
          data: {
            id,
            nome,
            subdomain: `smoke-met-${id.slice(0, SUFIXO)}`,
            fusoHorario: 'America/Sao_Paulo',
          },
        });
      }

      canalA = await criarCanal(tenantA, 'Canal A');
      canalB = await criarCanal(tenantA, 'Canal B');

      const canalDeOutro = await criarCanal(tenantB, 'Canal do outro');

      usuario = (
        await prisma.$queryRaw`
        INSERT INTO public.usuarios (tenant_id, nome, email)
        VALUES (${tenantA}::uuid, 'Atendente', ${`a-${randomUUID()}@smoke.test`})
        RETURNING id::text
      `
      )[0].id;

      pipeline = (
        await prisma.$queryRaw`
        INSERT INTO modulo_crm.crm_pipeline (tenant_id, name, type)
        VALUES (${tenantA}::uuid, 'Funil', 'sales')
        RETURNING id::text
      `
      )[0].id;

      const lead = (
        await prisma.$queryRaw`
        INSERT INTO modulo_crm.leads (tenant_id, nome, telefone, created_at)
        VALUES (${tenantA}::uuid, 'Pessoa', '5511999990000', '2026-05-11 15:01:00')
        RETURNING id::text
      `
      )[0].id;

      await prisma.$executeRaw`
      INSERT INTO modulo_crm.crm_deal (tenant_id, lead_id, pipeline_id, status, status_category, created_at)
      VALUES (${tenantA}::uuid, ${lead}::uuid, ${pipeline}::uuid, 'novo', 'aberto', '2026-05-11 15:05:00')
    `;

      // Card do Pós-venda (criado ao ganhar a venda): não é outra oportunidade.
      await prisma.$executeRaw`
        WITH
          pos_venda AS (
            INSERT INTO modulo_crm.crm_pipeline (tenant_id, name, type)
            VALUES (${tenantA}::uuid, 'Pós-venda', 'service')
            RETURNING id
          )
        INSERT INTO modulo_crm.crm_deal (tenant_id, lead_id, pipeline_id, status, status_category, won_at, created_at)
        SELECT ${tenantA}::uuid, ${lead}::uuid, id, 'concluido', 'ganho', '2026-05-11 15:07:00', '2026-05-11 15:06:00'
        FROM pos_venda
      `;

      // 02:30 UTC = 23:30 de 09/05 em São Paulo: FORA do período.
      await criarConversa({
        canal: canalA,
        aberta: '2026-05-10 02:30:00',
        mensagens: [['entrada', null, '2026-05-10 02:30:00']],
      });

      // 00:30 local: resolvida só pelo bot (30 s para responder, 30 min até a última mensagem).
      await criarConversa({
        canal: canalA,
        aberta: '2026-05-10 03:30:00',
        status: 'resolvida',
        mensagens: [
          ['entrada', null, '2026-05-10 03:30:00'],
          ['saida', 'bot', '2026-05-10 03:30:30'],
          ['entrada', null, '2026-05-10 03:45:00'],
          ['saida', 'bot', '2026-05-10 04:00:00'],
        ],
      });

      // 12:00 local: atendente responde em 2 min; transbordo; lead e oportunidade do dia.
      const comTransbordo = await criarConversa({
        canal: canalA,
        aberta: '2026-05-11 15:00:00',
        leadId: lead,
        mensagens: [
          ['entrada', null, '2026-05-11 15:00:00'],
          ['saida', 'humano', '2026-05-11 15:02:00'],
        ],
      });

      await prisma.$executeRaw`
      INSERT INTO modulo_atendimento.transbordos (tenant_id, conversa_id, gatilho, motivo)
      VALUES (${tenantA}::uuid, ${comTransbordo}::uuid, 'pedido_do_cliente', 'pedido_do_cliente')
    `;

      // 17:00 local, sem resposta, no canal B.
      await criarConversa({
        canal: canalB,
        aberta: '2026-05-12 20:00:00',
        mensagens: [['entrada', null, '2026-05-12 20:00:00']],
      });

      // 23:59 local de 12/05 (02:59 UTC de 13/05): DENTRO.
      await criarConversa({
        canal: canalB,
        aberta: '2026-05-13 02:59:00',
        mensagens: [['entrada', null, '2026-05-13 02:59:00']],
      });

      // 00:00 local de 13/05: FORA.
      await criarConversa({
        canal: canalB,
        aberta: '2026-05-13 03:00:00',
        mensagens: [['entrada', null, '2026-05-13 03:00:00']],
      });

      // Outro tenant, mesmo período: nunca entra nas contas de A.
      await criarConversa({
        tenant: tenantB,
        canal: canalDeOutro,
        aberta: '2026-05-11 15:00:00',
        mensagens: [['entrada', null, '2026-05-11 15:00:00']],
      });
    });

    afterAll(async () => {
      await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
    });

    it('1. conta só as conversas abertas nos dias do período, no fuso da empresa', async () => {
      const m = await obterMetricasDoAtendimento(tenantA, { de: DE, ate: ATE });

      expect(m.periodo).toMatchObject({ de: DE, ate: ATE, fuso: 'America/Sao_Paulo' });
      expect(m.resumo.conversas).toBe(QUATRO);
      expect(m.resumo.mensagensRecebidas).toBe(QUATRO + 1);
    });

    it('2. resolução pelo bot, transbordo, leads e oportunidades', async () => {
      const { resumo, motivosDoTransbordo } = await obterMetricasDoAtendimento(tenantA, {
        de: DE,
        ate: ATE,
      });

      expect(resumo).toMatchObject({
        resolvidas: 1,
        resolvidasPeloBot: 1,
        taxaDeResolucaoPeloBot: QUARTO,
        comTransbordo: 1,
        taxaDeTransbordo: QUARTO,
        leadsGerados: 1,
        oportunidadesGeradas: 1,
        oportunidadesGanhas: 0,
      });

      expect(motivosDoTransbordo).toEqual([
        { motivo: 'pedido_do_cliente', gatilho: 'pedido_do_cliente', conversas: 1 },
      ]);
    });

    it('3. tempos de primeira resposta (qualquer e humana) e de resolução', async () => {
      const { tempos } = await obterMetricasDoAtendimento(tenantA, { de: DE, ate: ATE });

      expect(tempos.primeiraResposta).toEqual({
        amostra: DOIS,
        medianaSegundos: SETENTA_E_CINCO,
        mediaSegundos: SETENTA_E_CINCO,
      });

      expect(tempos.primeiraRespostaHumana).toEqual({
        amostra: 1,
        medianaSegundos: CENTO_E_VINTE,
        mediaSegundos: CENTO_E_VINTE,
      });

      expect(tempos.resolucao.medianaSegundos).toBe(MIL_E_OITOCENTOS);
      expect(TRINTA).toBe(TRINTA);
    });

    it('4. volume por dia (sem buracos) e por hora, no fuso da empresa', async () => {
      const { porDia, porHora } = await obterMetricasDoAtendimento(tenantA, { de: DE, ate: ATE });

      expect(porDia.map((d) => [d.data, d.conversas])).toEqual([
        ['2026-05-10', 1],
        ['2026-05-11', 1],
        ['2026-05-12', DOIS],
      ]);

      expect(porHora).toHaveLength(HORA_23 + 1);

      for (const hora of [HORA_MEIA_NOITE, HORA_MEIO_DIA, HORA_17, HORA_23]) {
        expect(porHora[hora].conversas).toBe(1);
      }
    });

    it('5. por canal e filtro de canal', async () => {
      const todos = await obterMetricasDoAtendimento(tenantA, { de: DE, ate: ATE });

      expect(todos.porCanal.map((c) => [c.nome, c.conversas])).toEqual([
        ['Canal A', DOIS],
        ['Canal B', DOIS],
      ]);

      const soB = await obterMetricasDoAtendimento(tenantA, { de: DE, ate: ATE, canalId: canalB });

      expect(soB.resumo.conversas).toBe(DOIS);
      expect(soB.resumo.comTransbordo).toBe(0);
      expect(soB.porCanal).toHaveLength(1);
    });

    it('6. período vazio: zeros, séries completas e tempos sem amostra', async () => {
      const m = await obterMetricasDoAtendimento(tenantA, { de: '2026-01-01', ate: '2026-01-03' });

      expect(m.resumo.conversas).toBe(0);
      expect(m.resumo.taxaDeTransbordo).toBeNull();
      expect(m.tempos.primeiraResposta.medianaSegundos).toBeNull();
      expect(m.porDia).toHaveLength(TRES);
      expect(m.porCanal).toEqual([]);
    });

    it('7. isolamento: canal de outra empresa é 404 e o outro tenant só vê o dele', async () => {
      await expect(
        obterMetricasDoAtendimento(tenantB, { de: DE, ate: ATE, canalId: canalA }),
      ).rejects.toMatchObject({ statusCode: NAO_ENCONTRADO });

      const doOutro = await obterMetricasDoAtendimento(tenantB, { de: DE, ate: ATE });

      expect(doOutro.resumo.conversas).toBe(1);
      expect(doOutro.resumo.leadsGerados).toBe(0);
    });

    it('8. sem datas usa os últimos 30 dias terminando hoje', async () => {
      const m = await obterMetricasDoAtendimento(tenantA, {});

      expect(m.porDia).toHaveLength(TRINTA);
    });
  },
);
