import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { MODULES } from '#api/modules.js';
import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { registrarModulos } from '#core/registry/modules.js';
import { TenantManagement } from '#core/tenant/management.js';
import { invalidarAcessoModulo } from '#core/tenant/module-access.js';

import { PHONE_NUMBER_ID, valueDaFixture, WA_ID } from './__fixtures__/index.js';
import { ATENDIMENTO_FEATURES, DEPENDENCIAS_DO_CRM, MODULO_ATENDIMENTO } from './constants.js';
import { processarEntrada } from './services/entrada.service.js';

/**
 * S2-E05 (CAN-06 e CAN-07) contra o Postgres: a primeira mensagem com código de origem (link
 * `wa.me`) ou com `referral` de anúncio cria a pessoa e a oportunidade com a origem; a mensagem
 * seguinte não sobrescreve; código inválido é ignorado; o tenant é isolado.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com `CRM_DB_TESTS=1`.
 * Exige as migrations até a 0112.
 */

vi.mock('./adapters/filas.repository.js', () => ({
  enfileirarEntradas: vi.fn(),
  enfileirarMidia: vi.fn(),
  encerrarFilas: vi.fn(),
}));

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const LIMITE_ALEATORIO = 1_000_000_000;
const NENHUMA = 0;
const UMA = 1;
const PRIMEIRA_PESSOA = 5_000;
const TAMANHO_DO_NUMERO_LOCAL = 5;

rodar(
  'Origem do link e do anúncio (S2-E05) no banco (CRM_DB_TESTS=1)',
  { timeout: TIMEOUT_MS },
  () => {
    const prisma = getAdminClient();
    const tenants = { a: randomUUID(), b: randomUUID() };
    const numeros = {
      a: `97${randomInt(LIMITE_ALEATORIO)}1`,
      b: `97${randomInt(LIMITE_ALEATORIO)}2`,
    };
    let sequencia = 0;
    let pessoaSeguinte = PRIMEIRA_PESSOA;

    /** Um contato novo: o `wa_id` e o telefone nacional (formato brasileiro válido). */
    function novoContato() {
      pessoaSeguinte += UMA;

      const telefone = `119222${String(pessoaSeguinte).padStart(TAMANHO_DO_NUMERO_LOCAL, '0')}`;

      return { waId: `55${telefone}`, telefone };
    }

    /**
     * Entrega uma mensagem de texto de `waId` no canal do tenant `chave`.
     *
     * @param {'a' | 'b'} chave
     * @param {string} waId
     * @param {string} texto
     * @param {Record<string, unknown>} [extra]  campos da mensagem (ex.: `referral`)
     * @param {string} [id]
     */
    function entregar(chave, waId, texto, extra = {}, id = `T${(sequencia += UMA)}`) {
      const value = JSON.parse(
        JSON.stringify(valueDaFixture('texto'))
          .replaceAll(PHONE_NUMBER_ID, numeros[chave])
          .replaceAll(WA_ID, waId)
          .replaceAll('FICTICIO', `ORIGEM${id}`),
      );

      Object.assign(value.messages[0], { text: { body: texto }, ...extra });

      return processarEntrada(value);
    }

    /** @param {string} tenantId @param {string} waId */
    const contato = async (tenantId, waId) =>
      (
        await getTenantClient(
          tenantId,
          (tx) => tx.$queryRaw`
          SELECT id::text, lead_id::text AS "leadId"
          FROM modulo_atendimento.contatos_canal WHERE identificador_externo = ${waId}
        `,
        )
      )[0];

    /** @param {string} tenantId @param {string} leadId */
    const pessoa = async (tenantId, leadId) =>
      (
        await getTenantClient(
          tenantId,
          (tx) => tx.$queryRaw`
          SELECT origem_codigo, origem_detalhe, fonte_lead, origem_registro
          FROM modulo_crm.leads WHERE id = ${leadId}::uuid
        `,
        )
      )[0];

    /** @param {string} tenantId @param {string} leadId */
    const oportunidades = (tenantId, leadId) =>
      getTenantClient(
        tenantId,
        (tx) => tx.$queryRaw`
        SELECT origem_codigo, origem_detalhe FROM modulo_crm.crm_deal
        WHERE lead_id = ${leadId}::uuid AND deleted_at IS NULL
      `,
      );

    /** @param {string} tenantId @param {string} contatoId */
    const conversa = async (tenantId, contatoId) =>
      (
        await getTenantClient(
          tenantId,
          (tx) => tx.$queryRaw`
          SELECT origem FROM modulo_atendimento.conversas WHERE contato_id = ${contatoId}::uuid
        `,
        )
      )[0];

    /** @param {string} tenantId @param {string} waId */
    const textos = (tenantId, waId) =>
      getTenantClient(
        tenantId,
        (tx) => tx.$queryRaw`
        SELECT m.conteudo
        FROM modulo_atendimento.mensagens m
          JOIN modulo_atendimento.conversas v ON v.tenant_id = m.tenant_id AND v.id = m.conversa_id
          JOIN modulo_atendimento.contatos_canal c ON c.tenant_id = v.tenant_id AND c.id = v.contato_id
        WHERE c.identificador_externo = ${waId}
        ORDER BY m.created_at, m.id
      `,
      );

    /** Opção ativa da lista "Origem do lead" do tenant. @param {string} tenantId @param {string} key */
    const criarOpcaoDeOrigem = (tenantId, key) =>
      prisma.$executeRaw`
      INSERT INTO modulo_crm.crm_option (tenant_id, kind, key, label, position)
      VALUES (${tenantId}::uuid, 'fonte_lead', ${key}, ${key}, 99)
      ON CONFLICT DO NOTHING
    `;

    beforeAll(async () => {
      registrarModulos(MODULES);

      for (const [chave, tenantId] of Object.entries(tenants)) {
        await prisma.tenant.create({
          data: {
            id: tenantId,
            nome: `SMOKE origem ${chave}`,
            subdomain: `smoke-or-${tenantId.slice(0, TAMANHO_SUFIXO)}`,
          },
        });

        await prisma.tenantModule.create({
          data: { tenantId, moduleKey: DEPENDENCIAS_DO_CRM.MODULO },
        });

        await prisma.tenantModule.create({ data: { tenantId, moduleKey: MODULO_ATENDIMENTO } });
        await invalidarAcessoModulo(tenantId);

        await TenantManagement.atualizarFeaturesTenant(tenantId, [
          ATENDIMENTO_FEATURES.CANAL_WHATSAPP,
          DEPENDENCIAS_DO_CRM.FEATURE_ASSISTENTE,
        ]);

        for (const modulo of MODULES.filter((item) => typeof item.reconciliar === 'function')) {
          await modulo.reconciliar?.(tenantId);
        }

        await prisma.$executeRaw`
        INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
        VALUES (${tenantId}::uuid, 'whatsapp', 'Canal de teste', ${numeros[chave === 'a' ? 'a' : 'b']}, 'ativo')
      `;
      }

      await criarOpcaoDeOrigem(tenants.a, 'feira_2026');
      await criarOpcaoDeOrigem(tenants.a, 'trafego_pago');
    });

    afterAll(async () => {
      vi.restoreAllMocks();

      // Os leads do CRM têm FK composta com o tenant: saem antes dele.
      for (const tenantId of Object.values(tenants)) {
        await prisma.$executeRaw`DELETE FROM modulo_crm.leads WHERE tenant_id = ${tenantId}::uuid`;
      }

      await prisma.tenant.deleteMany({ where: { id: { in: Object.values(tenants) } } });

      const restantes = await prisma.tenant.count({
        where: { id: { in: Object.values(tenants) } },
      });

      await encerrarCache();
      expect(restantes).toBe(NENHUMA);
    });

    beforeEach(() => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      vi.spyOn(console, 'info').mockImplementation(() => {});
    });

    it('primeira mensagem com código: cria a pessoa e a oportunidade com a origem e tira o código do texto', async () => {
      const { waId } = novoContato();

      await entregar('a', waId, 'Olá! Quero saber mais [origem:site-botao]');

      const { id, leadId } = await contato(tenants.a, waId);

      expect(leadId).toEqual(expect.any(String));

      expect(await pessoa(tenants.a, leadId)).toMatchObject({
        origem_codigo: 'site-botao',
        origem_detalhe: null,
        origem_registro: 'whatsapp',
      });

      const negocios = await oportunidades(tenants.a, leadId);

      expect(negocios).toHaveLength(UMA);
      expect(negocios[0]).toEqual({ origem_codigo: 'site-botao', origem_detalhe: null });
      expect(await textos(tenants.a, waId)).toEqual([{ conteudo: 'Olá! Quero saber mais' }]);

      expect((await conversa(tenants.a, id)).origem).toEqual({
        tipo: 'link',
        codigo: 'site-botao',
        detalhe: null,
        anuncio: null,
      });
    });

    it('o código que casa com uma opção ativa de "Origem do lead" também preenche esse campo', async () => {
      const { waId } = novoContato();

      await entregar('a', waId, 'Oi [origem:feira-2026]');

      const { leadId } = await contato(tenants.a, waId);

      expect(await pessoa(tenants.a, leadId)).toMatchObject({
        origem_codigo: 'feira-2026',
        fonte_lead: 'feira_2026',
      });
    });

    it('a segunda mensagem não sobrescreve a origem da pessoa, da oportunidade nem da conversa', async () => {
      const { waId } = novoContato();

      await entregar('a', waId, 'Oi [origem:primeira]');
      await entregar('a', waId, 'Oi de novo [origem:segunda]');

      const { id, leadId } = await contato(tenants.a, waId);

      expect((await pessoa(tenants.a, leadId)).origem_codigo).toBe('primeira');

      expect((await oportunidades(tenants.a, leadId)).map((o) => o.origem_codigo)).toEqual([
        'primeira',
      ]);

      expect((await conversa(tenants.a, id)).origem.codigo).toBe('primeira');

      // O marcador sai de toda mensagem, a origem só vale na primeira.
      expect((await textos(tenants.a, waId)).map((t) => t.conteudo).sort()).toEqual([
        'Oi',
        'Oi de novo',
      ]);
    });

    it('a mesma mensagem repetida pela Meta não duplica nada', async () => {
      const { waId } = novoContato();

      await entregar('a', waId, 'Oi [origem:repetida]', {}, 'REP');
      await entregar('a', waId, 'Oi [origem:repetida]', {}, 'REP');

      const { leadId } = await contato(tenants.a, waId);

      expect(await textos(tenants.a, waId)).toHaveLength(UMA);
      expect(await oportunidades(tenants.a, leadId)).toHaveLength(UMA);
    });

    it('código inválido é ignorado: pessoa criada sem origem, texto intacto, nada quebra', async () => {
      const { waId } = novoContato();

      const relatorio = await entregar('a', waId, 'Oi [origem:meu site!!]');

      expect(relatorio).toMatchObject({ gravadas: UMA, invalidas: NENHUMA });

      const { id, leadId } = await contato(tenants.a, waId);

      expect(await pessoa(tenants.a, leadId)).toMatchObject({
        origem_codigo: null,
        origem_detalhe: null,
        fonte_lead: null,
      });

      expect(await textos(tenants.a, waId)).toEqual([{ conteudo: 'Oi [origem:meu site!!]' }]);
      expect((await conversa(tenants.a, id)).origem).toBeNull();
    });

    it('anúncio Click-to-WhatsApp: origem Anúncio com o título, dados do referral na conversa', async () => {
      const { waId } = novoContato();

      await entregar('a', waId, 'Quero o produto', {
        referral: {
          source_url: 'https://fb.me/abc',
          source_id: '1203',
          source_type: 'ad',
          headline: 'Oferta de verão',
          ctwa_clid: 'clid-1',
          extra_que_nao_guarda: 'x',
        },
      });

      const { id, leadId } = await contato(tenants.a, waId);

      expect(await pessoa(tenants.a, leadId)).toMatchObject({
        origem_codigo: 'anuncio',
        origem_detalhe: 'Oferta de verão',
        fonte_lead: 'trafego_pago',
      });

      expect(await oportunidades(tenants.a, leadId)).toEqual([
        { origem_codigo: 'anuncio', origem_detalhe: 'Oferta de verão' },
      ]);

      expect((await conversa(tenants.a, id)).origem).toEqual({
        tipo: 'anuncio',
        codigo: 'anuncio',
        detalhe: 'Oferta de verão',
        anuncio: {
          sourceUrl: 'https://fb.me/abc',
          sourceId: '1203',
          sourceType: 'ad',
          headline: 'Oferta de verão',
          ctwaClid: 'clid-1',
        },
      });
    });

    it('referral malformado não derruba a mensagem: pessoa criada sem origem', async () => {
      const { waId } = novoContato();

      const relatorio = await entregar('a', waId, 'Oi', { referral: 'lixo' });

      expect(relatorio).toMatchObject({ gravadas: UMA, invalidas: NENHUMA });

      expect(
        (await pessoa(tenants.a, (await contato(tenants.a, waId)).leadId)).origem_codigo,
      ).toBeNull();
    });

    it('pessoa que já existe no CRM sem origem recebe a da primeira mensagem; com origem, mantém', async () => {
      const semOrigem = novoContato();
      const comOrigem = novoContato();
      const criar = async (telefone, origem) =>
        (
          await prisma.$queryRaw`
          INSERT INTO modulo_crm.leads (tenant_id, nome, telefone, origem_codigo)
          VALUES (${tenants.a}::uuid, 'Pessoa de teste', ${telefone}, ${origem})
          RETURNING id::text
        `
        )[0].id;
      const idSem = await criar(semOrigem.telefone, null);
      const idCom = await criar(comOrigem.telefone, 'antiga');

      await entregar('a', semOrigem.waId, 'Oi [origem:bio]');
      await entregar('a', comOrigem.waId, 'Oi [origem:bio]');

      expect((await pessoa(tenants.a, idSem)).origem_codigo).toBe('bio');
      expect((await pessoa(tenants.a, idCom)).origem_codigo).toBe('antiga');
    });

    it('isolamento: a origem de um tenant não vai para o outro, mesmo com o mesmo telefone', async () => {
      const { waId, telefone } = novoContato();
      const [{ id: pessoaDeB }] = await prisma.$queryRaw`
      INSERT INTO modulo_crm.leads (tenant_id, nome, telefone)
      VALUES (${tenants.b}::uuid, 'Pessoa do B', ${telefone})
      RETURNING id::text
    `;

      await entregar('a', waId, 'Oi [origem:so-do-a]');

      expect((await pessoa(tenants.b, pessoaDeB)).origem_codigo).toBeNull();
      expect(await contato(tenants.b, waId)).toBeUndefined();

      const doTenantB = await getTenantClient(
        tenants.b,
        (tx) =>
          tx.$queryRaw`SELECT count(*)::int AS total FROM modulo_crm.leads WHERE origem_codigo = 'so-do-a'`,
      );

      expect(doTenantB[0].total).toBe(NENHUMA);
    });
  },
);
