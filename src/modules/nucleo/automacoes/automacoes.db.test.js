import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { MODULES } from '#api/modules.js';
import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { desregistrarConsumidor } from '#core/eventos/eventos.js';
import { obterApiPublica, registrarModulos } from '#core/registry/modules.js';
import { TenantManagement } from '#core/tenant/management.js';
import { CRM_FEATURES, MODULO_CRM } from '#modules/nucleo/crm/constants.js';
import { mudarStatusDaOportunidade } from '#modules/nucleo/crm/services/oportunidades.service.js';
import { reconciliarTenant } from '#modules/nucleo/crm/services/reconcile.service.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import {
  CONSUMIDOR,
  ESTADOS_DA_EXECUCAO as E,
  LIMITES,
  MOTIVOS,
  TIPOS_DE_ACAO,
} from './constants.js';
import { obterGatilhos, salvarGatilhosDoFunil } from './services/configuracao.service.js';
import {
  processarEventosDasAutomacoes,
  registrarConsumidorDasAutomacoes,
} from './services/consumidor.service.js';
import { aprovarExecucao, listarExecucoes, tratarEventoDoCrm } from './services/motor.service.js';
import { executarAgendadas, seguirLeadsSemResposta } from './services/tempo.service.js';

// O envio do C9 sem fila e sem Meta: grava o pedido e devolve como se a mensagem entrasse na fila.
const enviados = vi.hoisted(() => []);

vi.mock('#modules/nucleo/atendimento/envio/services/envio.service.js', async (original) => ({
  ...(await original()),
  enviarMensagem: vi.fn(async (pedido) => {
    enviados.push(pedido);

    return {
      mensagemId: `00000000-0000-4000-8000-${String(enviados.length).padStart(DIGITOS_DO_ID, '0')}`,
      envioEstado: 'pendente',
    };
  }),
}));

/**
 * S2-F01 (C15 v1) contra o Postgres: gravar os gatilhos de um funil (conferidos e versionados),
 * entrar em "Proposta" cria a tarefa e manda o template (fora da janela de 24 h: só template), e
 * o teste 10: o mesmo evento não dispara duas vezes, opt-out e limite por pessoa por dia seguram
 * a mensagem, o anti-laço segura a reentrada rápida, e um tenant não vê a execução do outro.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com
 * `CRM_DB_TESTS=1`. Exige as migrations até a 0188.
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 180_000;
const LIMITE_ALEATORIO = 1_000_000_000;
const DIGITOS_DO_NUMERO = 8;
const DIGITOS_DO_ID = 12;
const PRAZO_DIAS = 2;
/** Tarefa e mensagem do mesmo gatilho. */
const DUAS_ACOES = 2;

rodar('automações: gatilhos de etapa (S2-F01, teste 10) no banco', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const dona = randomUUID();
  const donoB = randomUUID();
  let canal = '';
  let template = '';
  /** @type {any} */
  let crm;
  /** @type {{ id: string, status: string, pipeline: string }} */
  let base;
  let proposta = '';
  let inicial = '';

  const donaA = () => ({
    tenantId: tenantA,
    usuarioId: dona,
    papel: ROLES.DONO,
    origem: 'usuario',
  });

  /** Pessoa com negócio aberto no funil padrão e uma conversa com a janela de 24 h FECHADA. */
  const pessoaComConversa = async () => {
    const telefone = `+55119${String(randomInt(LIMITE_ALEATORIO)).slice(0, DIGITOS_DO_NUMERO).padStart(DIGITOS_DO_NUMERO, '0')}`;
    const { pessoaId } = await crm.identificarOuCriarPessoa(donaA(), {
      canal: 'whatsapp',
      telefone,
      nome: 'Joana',
    });
    const [{ id: contatoId }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo)
      VALUES (${tenantA}::uuid, ${canal}::uuid, ${`55119${randomInt(LIMITE_ALEATORIO)}`})
      RETURNING id::text`;

    await prisma.$executeRaw`
      INSERT INTO modulo_atendimento.conversas
        (tenant_id, canal_id, contato_id, lead_id, modo_ia, janela_24h_expira_em, ultima_mensagem_em, status)
      VALUES (${tenantA}::uuid, ${canal}::uuid, ${contatoId}::uuid, ${pessoaId}::uuid,
              'autopilot', now() - interval '2 days', now() - interval '2 days', 'aberta')`;

    const [negocio] = await prisma.$queryRaw`
      SELECT id::text, status, pipeline_id::text AS pipeline FROM modulo_crm.crm_deal
      WHERE tenant_id = ${tenantA}::uuid AND lead_id = ${pessoaId}::uuid LIMIT 1`;

    return { pessoaId, negocio };
  };

  const mover = (negocio, status) =>
    mudarStatusDaOportunidade(tenantA, negocio.id, { status }, dona, { papel: ROLES.DONO });

  const execucoesDa = (pessoaId) =>
    prisma.$queryRaw`
      SELECT acao_tipo AS tipo, estado, motivo, resultado
      FROM modulo_automacoes.execucoes
      WHERE tenant_id = ${tenantA}::uuid AND pessoa_id = ${pessoaId}::uuid
      ORDER BY created_at, acao_indice`;

  const tarefasDa = (pessoaId) =>
    prisma.$queryRaw`
      SELECT titulo FROM modulo_crm.crm_activity
      WHERE tenant_id = ${tenantA}::uuid AND lead_id = ${pessoaId}::uuid AND tipo = 'tarefa'`;

  const gatilhoDaProposta = (extra = {}) => ({
    id: randomUUID(),
    etapa: proposta,
    acoes: [
      { tipo: TIPOS_DE_ACAO.CRIAR_TAREFA, titulo: 'Enviar a proposta', prazoEmDias: PRAZO_DIAS },
      { tipo: TIPOS_DE_ACAO.ENVIAR_TEMPLATE, templateId: template },
    ],
    ...extra,
  });

  const salvar = (gatilhos, extra = {}) =>
    salvarGatilhosDoFunil(donaA(), base.pipeline, { gatilhos, ...extra });

  beforeAll(async () => {
    registrarModulos(MODULES);
    crm = obterApiPublica(MODULO_CRM);

    for (const [id, dono] of [
      [tenantA, dona],
      [tenantB, donoB],
    ]) {
      await prisma.tenant.create({
        data: {
          id,
          nome: 'SMOKE automações',
          subdomain: `smoke-aut-${id.slice(0, DIGITOS_DO_NUMERO)}`,
        },
      });

      await prisma.usuario.create({
        data: {
          id: dono,
          tenantId: id,
          nome: 'Dona',
          email: `${dono}@smoke.test`,
          role: ROLES.DONO,
        },
      });

      await prisma.tenantModule.createMany({
        data: ['atendimento', MODULO_CRM, 'automacoes'].map((moduleKey) => ({
          tenantId: id,
          moduleKey,
        })),
      });

      await reconciliarTenant(id);

      await TenantManagement.atualizarFeaturesTenant(id, [
        CRM_FEATURES.ATIVIDADES,
        'atendimento.canal_whatsapp',
      ]);
    }

    canal = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
        VALUES (${tenantA}::uuid, 'whatsapp', 'Canal SMOKE', ${`98${randomInt(LIMITE_ALEATORIO)}`}, 'ativo')
        RETURNING id::text`
    )[0].id;

    template = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.templates_canal
          (tenant_id, canal_id, nome, categoria, corpo, estado)
        VALUES (${tenantA}::uuid, ${canal}::uuid, 'proposta_enviada', 'utility',
                'Sua proposta está pronta. Podemos conversar?', 'aprovado')
        RETURNING id::text`
    )[0].id;

    ({ negocio: base } = await pessoaComConversa());

    const etapas = await prisma.$queryRaw`
      SELECT key FROM modulo_crm.crm_option
      WHERE tenant_id = ${tenantA}::uuid AND kind = 'status' AND pipeline_id = ${base.pipeline}::uuid
        AND category = 'aberto' AND is_active
      ORDER BY position`;

    inicial = base.status;
    proposta = etapas.map((linha) => linha.key).find((chave) => chave !== inicial);

    // O consumidor nasce do "agora" (C1): registrado antes dos movimentos do teste.
    registrarConsumidorDasAutomacoes();
  });

  beforeEach(async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    enviados.length = 0;
    await processarEventosDasAutomacoes();
  });

  afterAll(async () => {
    desregistrarConsumidor(CONSUMIDOR.NOME);
    await prisma.$executeRaw`DELETE FROM public.evento_consumidor WHERE nome = ${CONSUMIDOR.NOME}`;

    for (const id of [tenantA, tenantB]) {
      await prisma.$executeRaw`DELETE FROM modulo_crm.crm_deal WHERE tenant_id = ${id}::uuid`;
      await prisma.$executeRaw`DELETE FROM modulo_crm.leads WHERE tenant_id = ${id}::uuid`;
      await prisma.$executeRaw`DELETE FROM modulo_crm.crm_event WHERE tenant_id = ${id}::uuid`;
    }

    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
    await encerrarCache();
  });

  it('a tela do funil: etapas, templates aprovados e a gravação conferida e versionada', async () => {
    const vazio = await obterGatilhos(tenantA, { pipelineId: base.pipeline });

    expect(vazio.gatilhos).toEqual([]);
    expect(vazio.opcoes.templates.map((item) => item.id)).toEqual([template]);
    expect(vazio.opcoes.funis.some((funil) => funil.id === base.pipeline)).toBe(true);

    await expect(salvar([gatilhoDaProposta({ etapa: 'nao_existe' })])).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      fields: { 'gatilhos.0.etapa': expect.any(Array) },
    });

    await expect(
      salvar([
        gatilhoDaProposta({
          acoes: [{ tipo: TIPOS_DE_ACAO.ENVIAR_TEMPLATE, templateId: randomUUID() }],
        }),
      ]),
    ).rejects.toMatchObject({ fields: { 'gatilhos.0.acoes.0.templateId': expect.any(Array) } });

    const salvo = await salvar([gatilhoDaProposta()], { versaoAtual: vazio.versao });

    expect(salvo.versao).toBeGreaterThan(vazio.versao);
    expect(salvo.gatilhos).toHaveLength(1);
    expect(salvo.atualizadoPor).toBe(dona);

    await expect(salvar([], { versaoAtual: vazio.versao })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
    });
  });

  it('entrar em "Proposta" cria a tarefa e manda o template (janela fechada: só template)', async () => {
    await salvar([gatilhoDaProposta()]);

    const { pessoaId, negocio } = await pessoaComConversa();

    await mover(negocio, proposta);
    await processarEventosDasAutomacoes();

    const linhas = await execucoesDa(pessoaId);

    expect(linhas.map(({ tipo, estado }) => [tipo, estado])).toEqual([
      ['criar_tarefa', E.EXECUTADA],
      ['enviar_template', E.EXECUTADA],
    ]);

    expect(linhas[1].resultado).toMatchObject({ janelaAberta: false });
    expect(await tarefasDa(pessoaId)).toEqual([{ titulo: 'Enviar a proposta' }]);
    expect(enviados).toHaveLength(1);

    expect(enviados[0]).toMatchObject({
      tipoEnvio: 'automacao',
      mensagem: { tipo: 'template', nome: 'proposta_enviada' },
    });

    // Reentrada rápida (saiu e voltou): anti-laço, nada roda de novo.
    await mover(negocio, inicial);
    await mover(negocio, proposta);
    await processarEventosDasAutomacoes();

    expect((await execucoesDa(pessoaId)).slice(DUAS_ACOES).map(({ motivo }) => motivo)).toEqual([
      MOTIVOS.LACO,
      MOTIVOS.LACO,
    ]);

    expect(enviados).toHaveLength(1);
  });

  it('o mesmo evento do C1 entregue de novo não dispara outra vez', async () => {
    await salvar([gatilhoDaProposta()]);

    const { pessoaId, negocio } = await pessoaComConversa();
    const evento = {
      id: randomUUID(),
      tenantId: tenantA,
      tipo: 'deal.status_changed',
      entidade: { tipo: 'deal', id: negocio.id },
      chaves: {
        leadId: pessoaId,
        pipelineId: base.pipeline,
        status: proposta,
        statusAnterior: inicial,
      },
      criadoEm: new Date().toISOString(),
    };

    await tratarEventoDoCrm(evento, { tenantId: tenantA });
    await tratarEventoDoCrm(evento, { tenantId: tenantA });

    expect(await execucoesDa(pessoaId)).toHaveLength(DUAS_ACOES);
    expect(await tarefasDa(pessoaId)).toHaveLength(1);
    expect(enviados).toHaveLength(1);
  });

  it('opt-out e limite por pessoa por dia seguram a mensagem (a tarefa segue)', async () => {
    await salvar([gatilhoDaProposta()], { mensagensPorPessoaPorDia: 1 });

    const comOptOut = await pessoaComConversa();

    await crm.registrarOptOut(donaA(), comOptOut.pessoaId, { origem: 'whatsapp' });
    await mover(comOptOut.negocio, proposta);

    const noLimite = await pessoaComConversa();

    await mover(noLimite.negocio, proposta);
    await processarEventosDasAutomacoes();

    expect(
      (await execucoesDa(comOptOut.pessoaId)).map(({ estado, motivo }) => [estado, motivo]),
    ).toEqual([
      [E.EXECUTADA, null],
      [E.PULADA, MOTIVOS.OPT_OUT],
    ]);

    // Segundo gatilho na mesma etapa: a segunda mensagem do dia passa do limite (1).
    await salvar([
      gatilhoDaProposta(),
      gatilhoDaProposta({ acoes: [{ tipo: TIPOS_DE_ACAO.ENVIAR_TEMPLATE, templateId: template }] }),
    ]);

    await mover(noLimite.negocio, inicial);

    const outro = await pessoaComConversa();

    await mover(outro.negocio, proposta);
    await processarEventosDasAutomacoes();

    expect(
      (await execucoesDa(outro.pessoaId)).map(({ tipo, estado, motivo }) => [tipo, estado, motivo]),
    ).toEqual([
      ['criar_tarefa', E.EXECUTADA, null],
      ['enviar_template', E.EXECUTADA, null],
      ['enviar_template', E.PULADA, MOTIVOS.LIMITE_DIARIO],
    ]);
  });

  it('o outro tenant não vê nem roda o que é deste', async () => {
    expect((await listarExecucoes(tenantB, { limite: LIMITES.PAGINA })).itens).toEqual([]);

    expect(
      (await listarExecucoes(tenantA, { limite: LIMITES.PAGINA })).itens.length,
    ).toBeGreaterThan(0);

    expect((await obterGatilhos(tenantB)).gatilhos).toEqual([]);
  });
});

const DIA_MS = 86_400_000;
const HORA_MS = 3_600_000;
const SETE_DIAS = 7;
const OITO_DIAS = 8;
const TRES_HORAS = 3;
const QUATRO_HORAS = 4;
const VINTE_HORAS = 20;
const DEZ_MINUTOS = 600_000;
const LIMITE_FOLGADO = 5;
const TRES_FOLLOW_UPS = 3;
const DOIS_FOLLOW_UPS = 2;
const SEIS_HORAS = 6;
const DEZ_HORAS = 10;
const CINCO_HORAS = 5;

/**
 * S2-F02 e S2-F03 (C15 v2) contra o Postgres: o pós-venda sai X dias depois do ganho (e reabrir
 * descarta), o follow-up do lead que parou de responder respeita a janela de 24 h (só template),
 * o máximo de follow-ups por lead, o cliente que responde no meio, opt-out, duplicidade e
 * trabalho em paralelo. Exige as migrations até a 0194.
 */
rodar(
  'automações: pós-venda e follow-up por tempo (S2-F02, S2-F03) no banco',
  { timeout: TIMEOUT_MS },
  () => {
    const prisma = getAdminClient();
    const tenant = randomUUID();
    const dono = randomUUID();
    let canal = '';
    let template = '';
    /** @type {any} */
    let crm;
    let pipeline = '';
    let inicial = '';
    let aberta = '';
    let ganha = '';

    const ator = () => ({
      tenantId: tenant,
      usuarioId: dono,
      papel: ROLES.DONO,
      origem: 'usuario',
    });

    /** Pessoa com negócio aberto na etapa inicial e uma conversa aberta no canal do template. */
    const pessoaComConversa = async ({ janelaAbertaAte = null } = {}) => {
      const telefone = `+55119${String(randomInt(LIMITE_ALEATORIO)).slice(0, DIGITOS_DO_NUMERO).padStart(DIGITOS_DO_NUMERO, '0')}`;
      const { pessoaId } = await crm.identificarOuCriarPessoa(ator(), {
        canal: 'whatsapp',
        telefone,
        nome: 'Joana',
      });
      const [{ id: contatoId }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo)
      VALUES (${tenant}::uuid, ${canal}::uuid, ${`55119${randomInt(LIMITE_ALEATORIO)}`})
      RETURNING id::text`;
      const [{ id: conversaId }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.conversas
        (tenant_id, canal_id, contato_id, lead_id, modo_ia, janela_24h_expira_em, status)
      VALUES (${tenant}::uuid, ${canal}::uuid, ${contatoId}::uuid, ${pessoaId}::uuid,
              'autopilot', ${janelaAbertaAte}::timestamptz AT TIME ZONE 'UTC', 'aberta')
      RETURNING id::text`;
      const [negocio] = await prisma.$queryRaw`
      SELECT id::text, status FROM modulo_crm.crm_deal
      WHERE tenant_id = ${tenant}::uuid AND lead_id = ${pessoaId}::uuid LIMIT 1`;

      return { pessoaId, conversaId, negocio };
    };

    /** Uma mensagem da conversa em `quando` (UTC). */
    const mensagem = (conversaId, direcao, quando) =>
      prisma.$queryRaw`
      INSERT INTO modulo_atendimento.mensagens
        (tenant_id, conversa_id, canal_id, direcao, tipo, conteudo, created_at)
      VALUES (${tenant}::uuid, ${conversaId}::uuid, ${canal}::uuid, ${direcao}, 'texto', 'oi',
              ${quando}::timestamptz AT TIME ZONE 'UTC')
      RETURNING id::text`.then(([linha]) => linha.id);

    const execucoesDa = (pessoaId) =>
      prisma.$queryRaw`
      SELECT quando, acao_tipo AS tipo, estado, motivo, resultado, executar_em AS "executarEm"
      FROM modulo_automacoes.execucoes
      WHERE tenant_id = ${tenant}::uuid AND pessoa_id = ${pessoaId}::uuid
      ORDER BY created_at, acao_indice`;

    const mover = (negocio, status) =>
      mudarStatusDaOportunidade(tenant, negocio.id, { status }, dono, { papel: ROLES.DONO });

    const salvar = (gatilhos, extra = {}) =>
      salvarGatilhosDoFunil(ator(), pipeline, { gatilhos, ...extra });

    const posVenda = (extra = {}) => ({
      id: randomUUID(),
      etapa: ganha,
      quando: 'ganho',
      espera: { quantidade: SETE_DIAS, unidade: 'dias' },
      acoes: [{ tipo: TIPOS_DE_ACAO.ENVIAR_TEMPLATE, templateId: template }],
      ...extra,
    });

    const followUp = (extra = {}) => ({
      id: randomUUID(),
      etapa: inicial,
      quando: 'sem_resposta',
      espera: { quantidade: TRES_HORAS, unidade: 'horas' },
      acoes: [{ tipo: TIPOS_DE_ACAO.ENVIAR_TEMPLATE, templateId: template }],
      ...extra,
    });

    beforeAll(async () => {
      registrarModulos(MODULES);
      crm = obterApiPublica(MODULO_CRM);

      await prisma.tenant.create({
        data: {
          id: tenant,
          nome: 'SMOKE tempo',
          subdomain: `smoke-tmp-${tenant.slice(0, DIGITOS_DO_NUMERO)}`,
        },
      });

      await prisma.usuario.create({
        data: {
          id: dono,
          tenantId: tenant,
          nome: 'Dona',
          email: `${dono}@smoke.test`,
          role: ROLES.DONO,
        },
      });

      await prisma.tenantModule.createMany({
        data: ['atendimento', MODULO_CRM, 'automacoes'].map((moduleKey) => ({
          tenantId: tenant,
          moduleKey,
        })),
      });

      await reconciliarTenant(tenant);

      await TenantManagement.atualizarFeaturesTenant(tenant, [
        CRM_FEATURES.ATIVIDADES,
        'atendimento.canal_whatsapp',
      ]);

      canal = (
        await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
        VALUES (${tenant}::uuid, 'whatsapp', 'Canal SMOKE', ${`97${randomInt(LIMITE_ALEATORIO)}`}, 'ativo')
        RETURNING id::text`
      )[0].id;

      template = (
        await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.templates_canal
          (tenant_id, canal_id, nome, categoria, corpo, estado)
        VALUES (${tenant}::uuid, ${canal}::uuid, 'pos_venda', 'utility', 'Como foi a compra?', 'aprovado')
        RETURNING id::text`
      )[0].id;

      const { negocio } = await pessoaComConversa();
      const etapas = await prisma.$queryRaw`
      SELECT key, category FROM modulo_crm.crm_option
      WHERE tenant_id = ${tenant}::uuid AND kind = 'status' AND is_active
        AND pipeline_id = (SELECT pipeline_id FROM modulo_crm.crm_deal WHERE id = ${negocio.id}::uuid)
      ORDER BY position`;

      [{ pipeline_id: pipeline }] = await prisma.$queryRaw`
      SELECT pipeline_id::text FROM modulo_crm.crm_deal WHERE id = ${negocio.id}::uuid`;

      inicial = negocio.status;
      aberta = etapas.find((etapa) => etapa.category === 'aberto' && etapa.key !== inicial).key;
      ganha = etapas.find((etapa) => etapa.category === 'ganho').key;

      registrarConsumidorDasAutomacoes();
    });

    beforeEach(async () => {
      vi.spyOn(console, 'info').mockImplementation(() => {});
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      enviados.length = 0;

      // Cada teste olha só as conversas que ele cria: as dos anteriores já estão resolvidas.
      await prisma.$executeRaw`
        UPDATE modulo_atendimento.conversas SET status = 'resolvida'
        WHERE tenant_id = ${tenant}::uuid`;

      await processarEventosDasAutomacoes();
    });

    afterAll(async () => {
      desregistrarConsumidor(CONSUMIDOR.NOME);
      await prisma.$executeRaw`DELETE FROM public.evento_consumidor WHERE nome = ${CONSUMIDOR.NOME}`;
      await prisma.$executeRaw`DELETE FROM modulo_crm.crm_deal WHERE tenant_id = ${tenant}::uuid`;
      await prisma.$executeRaw`DELETE FROM modulo_crm.leads WHERE tenant_id = ${tenant}::uuid`;
      await prisma.$executeRaw`DELETE FROM modulo_crm.crm_event WHERE tenant_id = ${tenant}::uuid`;
      await prisma.tenant.deleteMany({ where: { id: tenant } });
      await encerrarCache();
    });

    it('a tela grava o gatilho "ganho" só em etapa de ganho e valida a espera', async () => {
      await expect(salvar([posVenda({ etapa: inicial })])).rejects.toMatchObject({
        statusCode: HTTP_STATUS.BAD_REQUEST,
        fields: { 'gatilhos.0.etapa': expect.any(Array) },
      });

      await expect(salvar([posVenda({ espera: null })])).rejects.toMatchObject({
        statusCode: HTTP_STATUS.BAD_REQUEST,
        fields: { 'gatilhos.0.espera': expect.any(Array) },
      });

      const salvo = await salvar([posVenda(), followUp({ maximoDeFollowUps: TRES_FOLLOW_UPS })]);

      expect(salvo.gatilhos.map((gatilho) => gatilho.quando)).toEqual(['ganho', 'sem_resposta']);
      expect(salvo.gatilhos[1].maximoDeFollowUps).toBe(TRES_FOLLOW_UPS);

      expect(salvo.opcoes.travas).toMatchObject({
        followUpsPadrao: DOIS_FOLLOW_UPS,
        followUpsTeto: LIMITE_FOLGADO,
      });
    });

    it('pós-venda: ganhar agenda; a mensagem só sai X dias depois; duas varreduras juntas mandam uma vez', async () => {
      await salvar([posVenda()]);

      const { pessoaId, negocio } = await pessoaComConversa();
      const antes = Date.now();

      await mover(negocio, ganha);
      await processarEventosDasAutomacoes();
      // O mesmo evento processado de novo (C1 entrega de novo) não agenda de novo.
      await processarEventosDasAutomacoes();

      const [agendada, ...resto] = await execucoesDa(pessoaId);

      expect(resto).toEqual([]);

      expect(agendada).toMatchObject({
        quando: 'ganho',
        tipo: 'enviar_template',
        estado: E.AGENDADA,
      });

      expect(new Date(agendada.executarEm).getTime()).toBeGreaterThanOrEqual(
        antes + SETE_DIAS * DIA_MS,
      );

      // Antes do vencimento: nada.
      expect(await executarAgendadas(tenant, { agora: new Date(antes + DIA_MS) })).toBe(0);
      expect(enviados).toHaveLength(0);

      // Dois workers no vencimento: a posse é atômica, a mensagem sai uma vez só.
      const depois = new Date(antes + OITO_DIAS * DIA_MS);
      const tratadas = await Promise.all([
        executarAgendadas(tenant, { agora: depois }),
        executarAgendadas(tenant, { agora: depois }),
      ]);

      expect(tratadas.reduce((soma, quantas) => soma + quantas, 0)).toBe(1);
      expect(enviados).toHaveLength(1);
      expect(enviados[0]).toMatchObject({ tipoEnvio: 'automacao', mensagem: { tipo: 'template' } });
      expect((await execucoesDa(pessoaId))[0]).toMatchObject({ estado: E.EXECUTADA });
    });

    it('pós-venda: reabrir o negócio antes de vencer descarta; opt-out no vencimento segura', async () => {
      await salvar([posVenda()]);

      const reaberto = await pessoaComConversa();

      await mover(reaberto.negocio, ganha);
      await processarEventosDasAutomacoes();
      await mover(reaberto.negocio, aberta);
      await processarEventosDasAutomacoes();

      expect(await execucoesDa(reaberto.pessoaId)).toMatchObject([
        { estado: E.DESCARTADA, motivo: MOTIVOS.REABERTA },
      ]);

      const semConsentimento = await pessoaComConversa();

      await mover(semConsentimento.negocio, ganha);
      await processarEventosDasAutomacoes();
      await crm.registrarOptOut(ator(), semConsentimento.pessoaId, { origem: 'whatsapp' });
      await executarAgendadas(tenant, { agora: new Date(Date.now() + OITO_DIAS * DIA_MS) });

      expect(await execucoesDa(semConsentimento.pessoaId)).toMatchObject([
        { estado: E.PULADA, motivo: MOTIVOS.OPT_OUT },
      ]);

      expect(enviados).toHaveLength(0);
    });

    it('follow-up: depois do silêncio sai o template, dentro ou fora da janela de 24 h, uma vez só', async () => {
      await salvar([followUp()], { mensagensPorPessoaPorDia: LIMITE_FOLGADO });

      const agora = new Date();
      const fechada = await pessoaComConversa();
      const aberta24h = await pessoaComConversa({
        janelaAbertaAte: new Date(agora.getTime() + HORA_MS),
      });

      for (const { conversaId } of [fechada, aberta24h]) {
        await mensagem(conversaId, 'entrada', new Date(agora.getTime() - VINTE_HORAS * HORA_MS));
        await mensagem(conversaId, 'saida', new Date(agora.getTime() - QUATRO_HORAS * HORA_MS));
      }

      // Lead que respondeu há pouco (a última mensagem é dele): não entra.
      const respondeu = await pessoaComConversa();

      await mensagem(
        respondeu.conversaId,
        'saida',
        new Date(agora.getTime() - QUATRO_HORAS * HORA_MS),
      );

      await mensagem(respondeu.conversaId, 'entrada', new Date(agora.getTime() - HORA_MS));

      // Silêncio curto (nossa mensagem há 1 h, a espera é de 3 h): ainda não.
      const recente = await pessoaComConversa();

      await mensagem(
        recente.conversaId,
        'entrada',
        new Date(agora.getTime() - VINTE_HORAS * HORA_MS),
      );

      await mensagem(recente.conversaId, 'saida', new Date(agora.getTime() - HORA_MS));

      expect(await seguirLeadsSemResposta(tenant, { agora })).toBe(DOIS_FOLLOW_UPS);
      expect(await seguirLeadsSemResposta(tenant, { agora })).toBe(0);

      expect(enviados).toHaveLength(DOIS_FOLLOW_UPS);

      expect((await execucoesDa(fechada.pessoaId))[0]).toMatchObject({
        quando: 'sem_resposta',
        estado: E.EXECUTADA,
        resultado: { janelaAberta: false },
      });

      expect((await execucoesDa(aberta24h.pessoaId))[0]).toMatchObject({
        estado: E.EXECUTADA,
        resultado: { janelaAberta: true },
      });

      expect(await execucoesDa(respondeu.pessoaId)).toEqual([]);
      expect(await execucoesDa(recente.pessoaId)).toEqual([]);
    });

    it('follow-up: no máximo N por lead; o cliente responder zera a sequência', async () => {
      await salvar([followUp({ maximoDeFollowUps: DOIS_FOLLOW_UPS })], {
        mensagensPorPessoaPorDia: LIMITE_FOLGADO,
      });

      const { pessoaId, conversaId } = await pessoaComConversa();
      const t0 = new Date();
      const em = (horas) => new Date(t0.getTime() + horas * HORA_MS);

      await mensagem(conversaId, 'entrada', em(-VINTE_HORAS));

      // Rodada 1, 2 e 3: a cada vez o silêncio de 4 h (nossa mensagem nova), duas horas depois.
      for (const [rodada, horas] of [0, DOIS_FOLLOW_UPS, QUATRO_HORAS].entries()) {
        await mensagem(conversaId, 'saida', em(horas - QUATRO_HORAS));
        await seguirLeadsSemResposta(tenant, { agora: em(horas) });

        expect(enviados).toHaveLength(Math.min(rodada + 1, DOIS_FOLLOW_UPS));
      }

      // O cliente respondeu e calou de novo: nova sequência, o follow-up volta.
      await mensagem(conversaId, 'entrada', em(CINCO_HORAS));
      await mensagem(conversaId, 'saida', em(SEIS_HORAS));
      await seguirLeadsSemResposta(tenant, { agora: em(DEZ_HORAS) });

      expect(enviados).toHaveLength(TRES_FOLLOW_UPS);

      expect(
        (await execucoesDa(pessoaId)).filter(({ estado }) => estado === E.EXECUTADA),
      ).toHaveLength(TRES_FOLLOW_UPS);
    });

    it('follow-up: o cliente que responde enquanto espera a aprovação nunca recebe; opt-out segura', async () => {
      await salvar(
        [
          followUp({
            acoes: [
              { tipo: TIPOS_DE_ACAO.ENVIAR_TEMPLATE, templateId: template, autonomia: 'aprovacao' },
            ],
          }),
        ],
        { mensagensPorPessoaPorDia: LIMITE_FOLGADO },
      );

      const agora = new Date();
      const aguardando = await pessoaComConversa();

      await mensagem(
        aguardando.conversaId,
        'entrada',
        new Date(agora.getTime() - VINTE_HORAS * HORA_MS),
      );

      await mensagem(
        aguardando.conversaId,
        'saida',
        new Date(agora.getTime() - QUATRO_HORAS * HORA_MS),
      );

      await seguirLeadsSemResposta(tenant, { agora });

      const [pendente] = await execucoesDa(aguardando.pessoaId);

      expect(pendente).toMatchObject({ estado: E.AGUARDANDO_APROVACAO });

      // O cliente responde no meio; depois o dono aprova.
      await mensagem(aguardando.conversaId, 'entrada', new Date(agora.getTime() - DEZ_MINUTOS));

      const [{ id }] = await prisma.$queryRaw`
      SELECT id::text FROM modulo_automacoes.execucoes
      WHERE tenant_id = ${tenant}::uuid AND pessoa_id = ${aguardando.pessoaId}::uuid`;
      const decidida = await aprovarExecucao(ator(), id);

      expect(decidida).toMatchObject({ estado: E.PULADA, motivo: MOTIVOS.CLIENTE_RESPONDEU });
      expect(enviados).toHaveLength(0);

      // Opt-out: a rodada nasce mas a mensagem não sai (a aprovação nem chega a ser pedida).
      await salvar([followUp()], { mensagensPorPessoaPorDia: LIMITE_FOLGADO });

      const semConsentimento = await pessoaComConversa();

      await mensagem(
        semConsentimento.conversaId,
        'entrada',
        new Date(agora.getTime() - VINTE_HORAS * HORA_MS),
      );

      await mensagem(
        semConsentimento.conversaId,
        'saida',
        new Date(agora.getTime() - QUATRO_HORAS * HORA_MS),
      );

      await crm.registrarOptOut(ator(), semConsentimento.pessoaId, { origem: 'whatsapp' });
      await seguirLeadsSemResposta(tenant, { agora });

      expect(await execucoesDa(semConsentimento.pessoaId)).toMatchObject([
        { estado: E.PULADA, motivo: MOTIVOS.OPT_OUT },
      ]);

      expect(enviados).toHaveLength(0);
    });

    it('follow-up: negócio que saiu da etapa não recebe; o outro tenant não vê nada disto', async () => {
      await salvar([followUp()], { mensagensPorPessoaPorDia: LIMITE_FOLGADO });

      const agora = new Date();
      const moveu = await pessoaComConversa();

      await mensagem(
        moveu.conversaId,
        'entrada',
        new Date(agora.getTime() - VINTE_HORAS * HORA_MS),
      );

      await mensagem(moveu.conversaId, 'saida', new Date(agora.getTime() - QUATRO_HORAS * HORA_MS));
      await mover(moveu.negocio, aberta);

      expect(await seguirLeadsSemResposta(tenant, { agora })).toBe(0);
      expect(await execucoesDa(moveu.pessoaId)).toEqual([]);
      expect((await listarExecucoes(randomUUID(), { limite: LIMITES.PAGINA })).itens).toEqual([]);
    });
  },
);
