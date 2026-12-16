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
import { listarExecucoes, tratarEventoDoCrm } from './services/motor.service.js';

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
