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
  NOVA_TENTATIVA,
  TIPOS_DE_ACAO,
} from './constants.js';
import { obterGatilhos, salvarGatilhosDoFunil } from './services/configuracao.service.js';
import {
  processarEventosDasAutomacoes,
  registrarConsumidorDasAutomacoes,
} from './services/consumidor.service.js';
import { aprovarExecucao, listarExecucoes, tratarEventoDoCrm } from './services/motor.service.js';
import {
  cancelarPassosDeQuemRespondeu,
  dispararPorData,
  executarAgendadas,
  reativarSemInteracao,
  seguirLeadsSemResposta,
} from './services/tempo.service.js';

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

  it('contato bloqueado pela equipe: nem tarefa nem template; as ações ficam puladas e não repetem', async () => {
    await salvar([gatilhoDaProposta()]);

    const bloqueada = await pessoaComConversa();

    await prisma.$executeRaw`
      UPDATE modulo_atendimento.contatos_canal SET bloqueado_em = now()
      WHERE tenant_id = ${tenantA}::uuid
        AND id IN (
          SELECT contato_id FROM modulo_atendimento.conversas
          WHERE tenant_id = ${tenantA}::uuid AND lead_id = ${bloqueada.pessoaId}::uuid
        )`;

    await mover(bloqueada.negocio, proposta);
    await processarEventosDasAutomacoes();
    await processarEventosDasAutomacoes();

    expect(
      (await execucoesDa(bloqueada.pessoaId)).map(({ tipo, estado, motivo }) => [
        tipo,
        estado,
        motivo,
      ]),
    ).toEqual([
      ['criar_tarefa', E.PULADA, MOTIVOS.CONTATO_BLOQUEADO],
      ['enviar_template', E.PULADA, MOTIVOS.CONTATO_BLOQUEADO],
    ]);

    expect(await tarefasDa(bloqueada.pessoaId)).toEqual([]);
    expect(enviados).toEqual([]);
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
const UM_SEGUNDO_MS = 1000;
/** 15 h UTC. */
const MEIO_DIA_EM_SAO_PAULO = 15;
/** Do domingo ao meio-dia à segunda às 9 h. */
const DE_DOMINGO_A_SEGUNDA_HORAS = 21;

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

      // Cada teste olha só as conversas que ele cria: as dos anteriores ficam com a equipe
      // (pausadas com transbordo pendente, que o follow-up não toca).
      await prisma.$executeRaw`
        UPDATE modulo_atendimento.conversas
        SET status = 'pausada', aguardando_humano_desde = now(),
            transbordo_gatilho = 'pedido_do_cliente', transbordo_motivo = 'pedido_do_cliente'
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

    it('follow-up: conversa resolvida ou pausada entra (a mais recente da pessoa); transbordo pendente não', async () => {
      await salvar([followUp()], { mensagensPorPessoaPorDia: LIMITE_FOLGADO });

      const agora = new Date();
      const ha = (horas) => new Date(agora.getTime() - horas * HORA_MS);
      const silencio = async (status, extra = {}) => {
        const pessoa = await pessoaComConversa();

        await mensagem(pessoa.conversaId, 'entrada', ha(VINTE_HORAS));
        await mensagem(pessoa.conversaId, 'saida', ha(QUATRO_HORAS));

        await prisma.$executeRaw`
          UPDATE modulo_atendimento.conversas
          SET status = ${status}, aguardando_humano_desde = ${extra.aguardando ?? null}::timestamptz,
            transbordo_gatilho = ${extra.aguardando ? 'pedido_do_cliente' : null},
            transbordo_motivo = ${extra.aguardando ? 'pedido_do_cliente' : null}
          WHERE id = ${pessoa.conversaId}::uuid`;

        return pessoa;
      };

      const resolvida = await silencio('resolvida');
      const pausada = await silencio('pausada');
      const comTransbordo = await silencio('pausada', { aguardando: ha(QUATRO_HORAS) });
      // Escreveu depois em outra conversa: a mais recente é a dele, sem follow-up.
      const voltou = await silencio('resolvida');
      const [{ id: outra }] = await prisma.$queryRaw`
        WITH contato AS (
          INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo)
          VALUES (${tenant}::uuid, ${canal}::uuid, ${`55119${randomInt(LIMITE_ALEATORIO)}`})
          RETURNING id
        )
        INSERT INTO modulo_atendimento.conversas (tenant_id, canal_id, contato_id, lead_id, status)
        SELECT ${tenant}::uuid, ${canal}::uuid, id, ${voltou.pessoaId}::uuid, 'aberta' FROM contato
        RETURNING id::text`;

      await mensagem(outra, 'entrada', ha(1));

      expect(await seguirLeadsSemResposta(tenant, { agora })).toBe(DOIS_FOLLOW_UPS);
      expect(await enviosDe(resolvida.pessoaId)).toBe(1);
      expect(await enviosDe(pausada.pessoaId)).toBe(1);
      expect(await execucoesDa(comTransbordo.pessoaId)).toEqual([]);
      expect(await execucoesDa(voltou.pessoaId)).toEqual([]);
    });

    it('follow-up: o limite do dia reagenda a mesma linha e desiste na 3ª tentativa', async () => {
      await salvar([followUp()], { mensagensPorPessoaPorDia: 1 });

      const agora = new Date();
      const { pessoaId, conversaId } = await pessoaComConversa();

      await mensagem(conversaId, 'entrada', new Date(agora.getTime() - VINTE_HORAS * HORA_MS));
      await mensagem(conversaId, 'saida', new Date(agora.getTime() - QUATRO_HORAS * HORA_MS));

      // O limite já foi gasto por outra automação, "agora" em cada tentativa.
      const gastar = (quando) => prisma.$executeRaw`
        INSERT INTO modulo_automacoes.execucoes
          (tenant_id, evento_id, gatilho_id, acao_indice, acao_tipo, acao, pipeline_id, etapa,
           pessoa_id, quando, estado, executar_em)
        VALUES (${tenant}::uuid, ${randomUUID()}, ${randomUUID()}::uuid, 0, 'enviar_template',
          '{}'::jsonb, ${pipeline}::uuid, ${inicial}, ${pessoaId}::uuid, 'entrou_na_etapa',
          'executada', ${quando}::timestamptz)`;
      const doFollowUp = async () =>
        (await execucoesDa(pessoaId)).filter(({ quando }) => quando === 'sem_resposta');

      await gastar(agora);
      await seguirLeadsSemResposta(tenant, { agora });
      await seguirLeadsSemResposta(tenant, { agora });

      expect(await doFollowUp()).toMatchObject([
        { estado: E.AGENDADA, motivo: MOTIVOS.LIMITE_DIARIO, resultado: { tentativas: 1 } },
      ]);

      for (const dias of [1, DOIS_FOLLOW_UPS]) {
        const depois = new Date(agora.getTime() + dias * DIA_MS + DEZ_MINUTOS);

        await gastar(depois);
        await executarAgendadas(tenant, { agora: depois });
      }

      expect(await doFollowUp()).toMatchObject([
        {
          estado: E.PULADA,
          motivo: MOTIVOS.LIMITE_DIARIO,
          resultado: { tentativas: NOVA_TENTATIVA.MAXIMO },
        },
      ]);

      expect(enviados).toHaveLength(0);
    });

    const enviosDe = async (pessoaId) =>
      (await execucoesDa(pessoaId)).filter(({ estado }) => estado === E.EXECUTADA).length;

    const emDias = (dias, base = Date.now()) => new Date(base + dias * DIA_MS);

    const gatilhoNovoTipo = (extra) => ({
      id: randomUUID(),
      ativo: true,
      acoes: [{ tipo: TIPOS_DE_ACAO.ENVIAR_TEMPLATE, templateId: template }],
      ...extra,
    });

    const regua = () =>
      [0, TRES_FOLLOW_UPS, SETE_DIAS].map((quantidade) =>
        posVenda({ espera: { quantidade, unidade: 'dias' } }),
      );

    it('régua D+0, D+3, D+7: a resposta entre um passo e outro descarta tudo que falta', async () => {
      await salvar(regua(), { mensagensPorPessoaPorDia: LIMITE_FOLGADO });

      const varrida = await pessoaComConversa();
      const semVarredura = await pessoaComConversa();

      // Mensagem de antes do ganho não cancela nada.
      await mensagem(varrida.conversaId, 'entrada', emDias(-1));
      await mover(varrida.negocio, ganha);
      await mover(semVarredura.negocio, ganha);
      await processarEventosDasAutomacoes();
      await cancelarPassosDeQuemRespondeu(tenant);
      await executarAgendadas(tenant, { agora: new Date(Date.now() + DEZ_MINUTOS) });

      expect(await enviosDe(varrida.pessoaId)).toBe(1);
      expect(await enviosDe(semVarredura.pessoaId)).toBe(1);

      const resposta = new Date(Date.now() + UM_SEGUNDO_MS);

      await mensagem(varrida.conversaId, 'entrada', resposta);

      expect(await cancelarPassosDeQuemRespondeu(tenant)).toBe(DOIS_FOLLOW_UPS);

      expect((await execucoesDa(varrida.pessoaId)).slice(1)).toMatchObject([
        { estado: E.DESCARTADA, motivo: MOTIVOS.CLIENTE_RESPONDEU },
        { estado: E.DESCARTADA, motivo: MOTIVOS.CLIENTE_RESPONDEU },
      ]);

      // Resposta que chega depois da varredura: o passo confere de novo na hora de sair.
      await mensagem(semVarredura.conversaId, 'entrada', resposta);
      await executarAgendadas(tenant, { agora: emDias(OITO_DIAS) });

      expect((await execucoesDa(semVarredura.pessoaId)).slice(1)).toMatchObject([
        { estado: E.PULADA, motivo: MOTIVOS.CLIENTE_RESPONDEU },
        { estado: E.PULADA, motivo: MOTIVOS.CLIENTE_RESPONDEU },
      ]);

      expect(enviados).toHaveLength(DOIS_FOLLOW_UPS);
    });

    it('fora do horário de atendimento a mensagem é adiada para a abertura, não descartada', async () => {
      await salvar([posVenda()]);

      const { pessoaId, negocio } = await pessoaComConversa();

      await mover(negocio, ganha);
      await processarEventosDasAutomacoes();

      // Só segunda, das 9h às 18h (São Paulo, UTC-3).
      await prisma.$executeRaw`
        INSERT INTO modulo_atendimento.horario_atendimento (tenant_id, dia, inicio, fim)
        VALUES (${tenant}::uuid, 1, '09:00', '18:00')`;

      try {
        const domingo = emDias(OITO_DIAS);

        domingo.setUTCDate(domingo.getUTCDate() + ((SETE_DIAS - domingo.getUTCDay()) % SETE_DIAS));
        domingo.setUTCHours(MEIO_DIA_EM_SAO_PAULO, 0, 0, 0);
        await executarAgendadas(tenant, { agora: domingo });

        const [adiada] = await execucoesDa(pessoaId);
        const segunda = new Date(domingo.getTime() + DE_DOMINGO_A_SEGUNDA_HORAS * HORA_MS);

        expect(adiada).toMatchObject({ estado: E.AGENDADA, motivo: MOTIVOS.FORA_DO_HORARIO });
        expect(new Date(adiada.executarEm)).toEqual(segunda);
        expect(enviados).toHaveLength(0);

        await executarAgendadas(tenant, { agora: new Date(segunda.getTime() + DEZ_MINUTOS) });

        expect(await enviosDe(pessoaId)).toBe(1);
        expect(enviados).toHaveLength(1);
      } finally {
        await prisma.$executeRaw`
          DELETE FROM modulo_atendimento.horario_atendimento WHERE tenant_id = ${tenant}::uuid`;
      }
    });

    it('data do campo: uma vez por pessoa e data, no fuso da empresa, com 29/02', async () => {
      const [{ id: campo }] = await prisma.$queryRaw`
        INSERT INTO modulo_crm.crm_field (tenant_id, chave, label, type)
        VALUES (${tenant}::uuid, 'vencimento', 'Vencimento', 'data')
        RETURNING id::text`;
      const comData = async (data) => {
        const pessoa = await pessoaComConversa();

        await prisma.$executeRaw`
          UPDATE modulo_crm.leads SET custom_fields = ${JSON.stringify({ [campo]: data })}::jsonb
          WHERE id = ${pessoa.pessoaId}::uuid`;

        return pessoa;
      };

      const bissexto = await comData('2028-02-29');
      const inexistente = await comData('2027-02-29');
      const marco = await comData('2028-03-01T00:00:00.000Z');
      const porData = (direcao, quantidade, extra = {}) =>
        gatilhoNovoTipo({
          quando: 'data_do_campo',
          campo,
          direcao,
          espera: { quantidade, unidade: 'dias' },
          ...extra,
        });

      // Sem `ativo`, nasce desligado e não dispara.
      const salvo = await salvar([porData('depois', 0, { ativo: undefined })]);

      expect(salvo.gatilhos[0]).toMatchObject({ ativo: false, etapa: '' });
      expect(salvo.opcoes.camposDeData.map((item) => item.chave)).toContain(campo);

      const rodar29 = (instante) =>
        dispararPorData(tenant, { agora: new Date(instante), fusoHorario: 'America/Sao_Paulo' });

      expect(await rodar29('2028-02-29T15:00:00Z')).toBe(0);

      await expect(salvar([porData('depois', 0, { campo: randomUUID() })])).rejects.toMatchObject({
        fields: { 'gatilhos.0.campo': expect.any(Array) },
      });

      await salvar([porData('depois', 0)]);

      // 29/02 às 8h em São Paulo: ainda não é hora.
      expect(await rodar29('2028-02-29T11:00:00Z')).toBe(0);

      // Duas varreduras juntas: uma mensagem só.
      await Promise.all([rodar29('2028-02-29T15:00:00Z'), rodar29('2028-02-29T15:00:00Z')]);
      await rodar29('2028-02-29T16:00:00Z');

      // 01/03 em UTC, mas ainda 29/02 em São Paulo: a data de março não sai.
      expect(await rodar29('2028-03-01T02:00:00Z')).toBe(0);

      expect(await enviosDe(bissexto.pessoaId)).toBe(1);
      expect(await execucoesDa(inexistente.pessoaId)).toEqual([]);
      expect(await execucoesDa(marco.pessoaId)).toEqual([]);

      await rodar29('2028-03-01T15:00:00Z');

      expect(await enviosDe(marco.pessoaId)).toBe(1);

      // "1 dia antes" de 01/03 em ano bissexto é 29/02.
      await salvar([porData('antes', 1)]);
      await rodar29('2028-02-29T15:00:00Z');

      expect(await enviosDe(marco.pessoaId)).toBe(DOIS_FOLLOW_UPS);
      expect(enviados).toHaveLength(TRES_FOLLOW_UPS);
    });

    it('reativação: dias sem interação, uma por intervalo, com opt-out, bloqueio e anonimizada', async () => {
      const quarenta = 40;
      const parada = async () => {
        const pessoa = await pessoaComConversa();

        await mensagem(pessoa.conversaId, 'entrada', emDias(-quarenta - 1));
        await mensagem(pessoa.conversaId, 'saida', emDias(-quarenta));

        return pessoa;
      };

      const silencio = await parada();
      const optOut = await parada();
      const bloqueada = await parada();
      const anonimizada = await parada();
      const recente = await parada();
      const nuncaEscreveu = await pessoaComConversa();

      await mensagem(nuncaEscreveu.conversaId, 'saida', emDias(-quarenta));
      await mensagem(recente.conversaId, 'saida', emDias(-DOIS_FOLLOW_UPS));
      await crm.registrarOptOut(ator(), optOut.pessoaId, { origem: 'whatsapp' });

      await prisma.$executeRaw`
        UPDATE modulo_atendimento.contatos_canal SET bloqueado_em = now()
        WHERE id = (SELECT contato_id FROM modulo_atendimento.conversas
                    WHERE id = ${bloqueada.conversaId}::uuid)`;

      await prisma.$executeRaw`
        UPDATE modulo_crm.leads SET anonimizado_em = now()
        WHERE id = ${anonimizada.pessoaId}::uuid`;

      await salvar(
        [
          gatilhoNovoTipo({
            quando: 'sem_interacao',
            espera: { quantidade: VINTE_HORAS + DEZ_HORAS, unidade: 'dias' },
          }),
        ],
        { mensagensPorPessoaPorDia: LIMITE_FOLGADO },
      );

      await Promise.all([reativarSemInteracao(tenant), reativarSemInteracao(tenant)]);
      await reativarSemInteracao(tenant);

      expect(await enviosDe(silencio.pessoaId)).toBe(1);
      expect(await execucoesDa(optOut.pessoaId)).toMatchObject([{ motivo: MOTIVOS.OPT_OUT }]);

      expect(await execucoesDa(bloqueada.pessoaId)).toMatchObject([
        { motivo: MOTIVOS.CONTATO_BLOQUEADO },
      ]);

      for (const { pessoaId } of [anonimizada, recente, nuncaEscreveu]) {
        expect(await execucoesDa(pessoaId)).toEqual([]);
      }

      expect(enviados).toHaveLength(1);

      // Novo silêncio completo, mas dentro do intervalo de 30 dias: não repete.
      await mensagem(silencio.conversaId, 'saida', emDias(-VINTE_HORAS - DEZ_HORAS - 1));
      await reativarSemInteracao(tenant);

      expect(await enviosDe(silencio.pessoaId)).toBe(1);

      await reativarSemInteracao(tenant, { agora: emDias(quarenta) });

      expect(await enviosDe(silencio.pessoaId)).toBe(DOIS_FOLLOW_UPS);
    });
  },
);
