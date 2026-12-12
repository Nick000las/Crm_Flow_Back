import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { MODULES } from '#api/modules.js';
import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { obterApiPublica, registrarModulos } from '#core/registry/modules.js';
import { TenantManagement } from '#core/tenant/management.js';
import { buscarUsuarioBot } from '#core/tenant/usuario-bot.js';
import { gravarChaveGeral } from '#modules/nucleo/atendimento/configuracao/adapters/bot.repository.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import { definirModoObservacao } from '#modules/nucleo/atendimento/ferramentas/services/configuracao.service.js';
import { ligarGanchoDasEtapas } from '#modules/nucleo/atendimento/gatilhos-de-etapa/registro.js';
import { pararOBotPelaAprovacao } from '#modules/nucleo/atendimento/gatilhos-de-etapa/services/gatilhos.service.js';
import { registrarTransbordo } from '#modules/nucleo/atendimento/transbordo/services/transbordo.service.js';
import { ACOES_CRM, CRM_FEATURES, MODULO_CRM } from '#modules/nucleo/crm/constants.js';
import { salvarAcoesDoAssistente } from '#modules/nucleo/crm/services/acoes.service.js';
import { mudarStatusDaOportunidade } from '#modules/nucleo/crm/services/oportunidades.service.js';
import { reconciliarTenant } from '#modules/nucleo/crm/services/reconcile.service.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import {
  devolverAoBot,
  obterBotDaConversa,
  pausarBot,
} from './services/bot-na-conversa.service.js';
import { responderMensagem } from './services/orquestrador.service.js';

/**
 * S2-AJ04 contra o Postgres: "quem responde" pelos caminhos reais (pausa manual, humano na
 * conversa, transbordo, gatilho de etapa aprovado por uma pessoa, modo observação, bot desligado),
 * no estado do bot na conversa (campo próprio, separado da etapa do negócio) e na rodada do bot
 * (o mesmo motivo de sempre). O transbordo e a parada por etapa NÃO mudam a etapa do negócio.
 * Isolamento entre tenants.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com
 * `CRM_DB_TESTS=1`. Exige as migrations até a 0135.
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 180_000;
const TAMANHO_SUFIXO = 8;
const LIMITE_ALEATORIO = 1_000_000_000;
const DIGITOS_DO_NUMERO = 8;
const MINUTOS = 30;

rodar('quem responde (S2-AJ04) no banco', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const donaA = randomUUID();
  const donoB = randomUUID();
  /** @type {Record<string, string>} */
  const donos = { [tenantA]: donaA, [tenantB]: donoB };
  /** @type {Record<string, string>} */
  const canais = {};
  /** @type {Record<string, import('#core/types/module.js').Ator>} */
  const bots = {};
  /** @type {Record<string, (...args: any[]) => Promise<any>>} */
  let api;
  let sequencia = 0;

  const leitor = (tenantId = tenantA) => ({
    tenantId,
    userId: donos[tenantId],
    role: ROLES.DONO,
  });

  const telefone = () =>
    `+55119${String(randomInt(LIMITE_ALEATORIO)).slice(0, DIGITOS_DO_NUMERO).padStart(DIGITOS_DO_NUMERO, '0')}`;

  /** Pessoa do CRM (nasce com o negócio aberto no funil padrão) e uma conversa dela. */
  const conversaComPessoa = async (tenantId = tenantA) => {
    const { pessoaId } = await api.identificarOuCriarPessoa(bots[tenantId], {
      canal: 'whatsapp',
      telefone: telefone(),
      nome: 'Joana',
    });
    const [{ id: contatoId }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo)
      VALUES (${tenantId}::uuid, ${canais[tenantId]}::uuid, ${`55119${randomInt(LIMITE_ALEATORIO)}`})
      RETURNING id::text`;
    const [{ id: conversaId }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.conversas
        (tenant_id, canal_id, contato_id, lead_id, modo_ia, janela_24h_expira_em, ultima_mensagem_em, status)
      VALUES (${tenantId}::uuid, ${canais[tenantId]}::uuid, ${contatoId}::uuid, ${pessoaId}::uuid,
              'autopilot', now() + interval '1 day', now(), 'aberta')
      RETURNING id::text`;

    return { pessoaId, conversaId };
  };

  /** Uma mensagem na conversa (do cliente por padrão). */
  const mensagem = async (tenantId, conversaId, { direcao = 'entrada', tipoEnvio = null } = {}) =>
    (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.mensagens
          (tenant_id, conversa_id, canal_id, direcao, tipo, tipo_envio, conteudo, external_id)
        VALUES (${tenantId}::uuid, ${conversaId}::uuid, ${canais[tenantId]}::uuid, ${direcao},
                'texto', ${tipoEnvio}, 'Oi',
                ${`wamid.SMOKE.AJ04.${(sequencia += 1)}.${randomInt(LIMITE_ALEATORIO)}`})
        RETURNING id::text`
    )[0].id;

  const negocioDe = async (tenantId, pessoaId) =>
    (
      await prisma.$queryRaw`
        SELECT id::text, status, pipeline_id::text AS pipeline
        FROM modulo_crm.crm_deal
        WHERE tenant_id = ${tenantId}::uuid AND lead_id = ${pessoaId}::uuid
        ORDER BY created_at LIMIT 1`
    )[0];

  const etapasAbertas = async (tenantId, negocio) =>
    prisma.$queryRaw`
      SELECT key, label FROM modulo_crm.crm_option
      WHERE tenant_id = ${tenantId}::uuid AND kind = 'status'
        AND pipeline_id = ${negocio.pipeline}::uuid AND category = 'aberto' AND is_active
      ORDER BY position`;

  /** O campo novo do estado do bot na conversa. */
  const quem = async (conversaId, tenantId = tenantA) =>
    (await obterBotDaConversa(leitor(tenantId), conversaId)).bot.quemResponde;

  /** A rodada real do bot para uma mensagem nova do cliente (calada: nada chama a IA). */
  const rodada = async (conversaId, tenantId = tenantA) =>
    responderMensagem({ tenantId, mensagemId: await mensagem(tenantId, conversaId) });

  beforeAll(async () => {
    registrarModulos(MODULES);
    ligarGanchoDasEtapas();
    api = /** @type {any} */ (obterApiPublica(MODULO_CRM));

    for (const id of [tenantA, tenantB]) {
      await prisma.tenant.create({
        data: {
          id,
          nome: 'SMOKE quem responde',
          subdomain: `smoke-aj04-${id.slice(0, TAMANHO_SUFIXO)}`,
        },
      });

      await prisma.usuario.create({
        data: {
          id: donos[id],
          tenantId: id,
          nome: 'Dona',
          email: `${donos[id]}@smoke.test`,
          role: ROLES.DONO,
        },
      });

      await prisma.tenantModule.createMany({
        data: [
          { tenantId: id, moduleKey: 'atendimento' },
          { tenantId: id, moduleKey: MODULO_CRM },
        ],
      });

      await reconciliarTenant(id);

      await TenantManagement.atualizarFeaturesTenant(id, [
        CRM_FEATURES.ASSISTENTE,
        ...Object.values(ATENDIMENTO_FEATURES),
      ]);

      await salvarAcoesDoAssistente(id, { [ACOES_CRM.PESSOA_LER]: true });

      bots[id] = {
        tenantId: id,
        usuarioId: /** @type {string} */ (await buscarUsuarioBot(id)),
        papel: ROLES.BOT,
        origem: 'bot',
      };

      canais[id] = (
        await prisma.$queryRaw`
          INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
          VALUES (${id}::uuid, 'whatsapp', 'Canal SMOKE', ${`96${randomInt(LIMITE_ALEATORIO)}`}, 'ativo')
          RETURNING id::text`
      )[0].id;

      await gravarChaveGeral(id, { ligado: true, usuarioId: donos[id] });
    }
  });

  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterAll(async () => {
    for (const id of [tenantA, tenantB]) {
      await prisma.$executeRaw`DELETE FROM modulo_crm.crm_deal WHERE tenant_id = ${id}::uuid`;
      await prisma.$executeRaw`DELETE FROM modulo_crm.leads WHERE tenant_id = ${id}::uuid`;
      await prisma.$executeRaw`DELETE FROM modulo_crm.crm_event WHERE tenant_id = ${id}::uuid`;
    }

    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
    await encerrarCache();
  });

  it('conversa nova com o bot ligado: o bot responde; o campo vem separado da etapa', async () => {
    const { conversaId } = await conversaComPessoa();
    const { bot } = await obterBotDaConversa(leitor(), conversaId);

    expect(bot.quemResponde).toMatchObject({
      responde: 'bot',
      regraAplicada: 'bot_ativo',
      observa: false,
    });

    // Compatível: os campos de antes seguem iguais.
    expect(bot).toMatchObject({ ligado: true, calado: false, motivo: null });
    expect(bot).not.toHaveProperty('etapa');
  });

  it('pausa manual: a equipe responde e a rodada cala com `bot_pausado`; devolver volta ao bot', async () => {
    const { conversaId } = await conversaComPessoa();

    await pausarBot(leitor(), conversaId, { minutos: MINUTOS });

    expect(await quem(conversaId)).toMatchObject({
      responde: 'humano',
      regraAplicada: 'pausa_manual',
    });

    await expect(rodada(conversaId)).resolves.toEqual({
      resultado: 'ignorada',
      motivo: 'bot_pausado',
    });

    await devolverAoBot(leitor(), conversaId);

    expect((await quem(conversaId)).regraAplicada).toBe('bot_ativo');
  });

  it('humano na conversa: uma resposta manual cala o bot (rodada `conversa_com_humano`)', async () => {
    const { conversaId } = await conversaComPessoa();

    await mensagem(tenantA, conversaId, { direcao: 'saida', tipoEnvio: 'manual' });

    expect(await quem(conversaId)).toMatchObject({
      responde: 'humano',
      regraAplicada: 'humano_na_conversa',
    });

    await expect(rodada(conversaId)).resolves.toMatchObject({ motivo: 'conversa_com_humano' });
  });

  it('transbordo: aguarda humano e a etapa do negócio NÃO muda', async () => {
    const { pessoaId, conversaId } = await conversaComPessoa();
    const antes = await negocioDe(tenantA, pessoaId);

    await registrarTransbordo({ tenantId: tenantA, conversaId, motivo: 'pedido_do_cliente' });

    expect(await quem(conversaId)).toMatchObject({
      responde: 'humano',
      regraAplicada: 'aguardando_humano',
    });

    await expect(rodada(conversaId)).resolves.toMatchObject({ motivo: 'conversa_com_humano' });
    expect(await negocioDe(tenantA, pessoaId)).toEqual(antes);
  });

  it('etapa com "parar o bot" (a pessoa move e aprova): regra própria; parar não move o card; devolver vale com o negócio na etapa', async () => {
    const { pessoaId, conversaId } = await conversaComPessoa();
    const negocio = await negocioDe(tenantA, pessoaId);
    const [, segunda] = await etapasAbertas(tenantA, negocio);

    // Uma pessoa moveu o card (o CRM grava a etapa) e o gancho da etapa para o bot.
    await mudarStatusDaOportunidade(tenantA, negocio.id, { status: segunda.key }, donaA, {
      papel: ROLES.DONO,
    });

    const naEtapa = await negocioDe(tenantA, pessoaId);

    expect(naEtapa.status).toBe(segunda.key);

    await expect(
      pararOBotPelaAprovacao({
        tenantId: tenantA,
        conversaId,
        usuarioId: donaA,
        etapa: segunda.label,
      }),
    ).resolves.toBe(true);

    expect(await quem(conversaId)).toMatchObject({
      responde: 'humano',
      regraAplicada: 'etapa_parar_bot',
    });

    await expect(rodada(conversaId)).resolves.toMatchObject({ motivo: 'conversa_com_humano' });
    // Parar o bot é do atendimento: a etapa segue a que a pessoa escolheu.
    expect(await negocioDe(tenantA, pessoaId)).toEqual(naEtapa);

    // Devolver ao bot: o negócio continua na etapa, e o bot volta a responder.
    await devolverAoBot(leitor(), conversaId);

    expect((await quem(conversaId)).regraAplicada).toBe('bot_ativo');
    expect(await negocioDe(tenantA, pessoaId)).toEqual(naEtapa);
  });

  it('humano na conversa vence o transbordo por etapa (precedência), e os dois calam', async () => {
    const { conversaId } = await conversaComPessoa();

    await pararOBotPelaAprovacao({ tenantId: tenantA, conversaId, usuarioId: donaA, etapa: 'X' });
    await mensagem(tenantA, conversaId, { direcao: 'saida', tipoEnvio: 'manual' });

    expect((await quem(conversaId)).regraAplicada).toBe('humano_na_conversa');
  });

  it('modo observação: a equipe responde e o bot só registra, mesmo com o bot desligado; só no tenant dele', async () => {
    const { conversaId } = await conversaComPessoa();
    const doB = await conversaComPessoa(tenantB);
    const dona = { tenantId: tenantA, usuarioId: donaA, papel: ROLES.DONO, origem: 'usuario' };

    await definirModoObservacao(dona, { ligado: true });

    try {
      expect(await quem(conversaId)).toMatchObject({
        responde: 'humano',
        regraAplicada: 'observacao',
        observa: true,
      });

      await gravarChaveGeral(tenantA, { ligado: false, usuarioId: donaA });

      expect((await quem(conversaId)).regraAplicada).toBe('observacao');

      // O outro tenant não é afetado.
      expect((await quem(doB.conversaId, tenantB)).regraAplicada).toBe('bot_ativo');
    } finally {
      await definirModoObservacao(dona, { ligado: false });
    }

    // Observação desligada e bot desligado: bot desligado (o estado nem mostra a faixa).
    const { bot } = await obterBotDaConversa(leitor(), conversaId);

    expect(bot).toMatchObject({ ligado: false });
    expect(bot.quemResponde.regraAplicada).toBe('bot_desligado');
    await expect(rodada(conversaId)).resolves.toMatchObject({ motivo: 'bot_desligado' });

    await gravarChaveGeral(tenantA, { ligado: true, usuarioId: donaA });
  });

  it('isolamento: o tenant B não lê o estado da conversa do A; o transbordo do A não cala o B', async () => {
    const doA = await conversaComPessoa();
    const doB = await conversaComPessoa(tenantB);

    await registrarTransbordo({
      tenantId: tenantA,
      conversaId: doA.conversaId,
      motivo: 'pedido_do_cliente',
    });

    await expect(obterBotDaConversa(leitor(tenantB), doA.conversaId)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });

    // Pela RLS: o B tentando transbordar a conversa do A não muda nada nela nem na dele.
    await registrarTransbordo({
      tenantId: tenantB,
      conversaId: doA.conversaId,
      motivo: 'pedido_do_cliente',
    });

    expect((await quem(doB.conversaId, tenantB)).regraAplicada).toBe('bot_ativo');
    expect((await quem(doA.conversaId)).regraAplicada).toBe('aguardando_humano');
  });
});
