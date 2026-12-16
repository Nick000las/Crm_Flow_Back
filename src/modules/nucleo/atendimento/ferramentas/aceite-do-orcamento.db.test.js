/* eslint-disable no-magic-numbers -- fixture: centavos e quantidades do cenário */
import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { MODULES } from '#api/modules.js';
import { encerrarCache } from '#core/cache/cache.js';
import { salvarConfiguracao } from '#core/configuracao-tenant/configuracao-tenant.service.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { obterApiPublica, registrarModulos } from '#core/registry/modules.js';
import { TenantManagement } from '#core/tenant/management.js';
import { garantirUsuarioBot } from '#core/tenant/usuario-bot.js';
import { ligarGanchoDasEtapas } from '#modules/nucleo/atendimento/gatilhos-de-etapa/registro.js';
import {
  ACOES_CRM,
  CHAVE_DA_ETAPA_DO_ACEITE,
  CHAVE_DO_TETO_DE_DESCONTO,
  CRM_FEATURES,
  MODULO_CRM,
} from '#modules/nucleo/crm/constants.js';
import { salvarAcoesDoAssistente } from '#modules/nucleo/crm/services/acoes.service.js';
import { criarItem } from '#modules/nucleo/crm/services/catalogo.service.js';
import { listarConfiguracaoCampos } from '#modules/nucleo/crm/services/configuracoes-campos.service.js';
import { registrarNovoLead } from '#modules/nucleo/crm/services/leads.service.js';
import { salvarPermissoes } from '#modules/nucleo/crm/services/permissoes.service.js';
import { reconciliarTenant } from '#modules/nucleo/crm/services/reconcile.service.js';
import { ROLES } from '#shared/constants/index.js';

import { ATENDIMENTO_FEATURES, MODULO_ATENDIMENTO } from '../constants.js';
import { aprovarChamada, listarChamadas } from './services/aprovacao.service.js';
import { definirAutonomiaDaFerramenta } from './services/configuracao.service.js';
import { ferramentasParaOModelo, processarPedidosDaRodada } from './services/executor.service.js';
import { atorDoBotDoTenant } from './services/orcamento-da-rodada.service.js';

/**
 * S2-D04 (aceite) contra o Postgres: `registrar_aceite_do_orcamento` pelo motor do C13, com a API
 * do CRM (C3 v3) de verdade. Critério da onda 16: "Aceito" leva à etapa configurada. Cobre: nasce
 * desligada e com teto sombra, aceite aprovado (aceito no CRM, histórico e evento com o BOT, card
 * na etapa do aceite do funil, resumo com número, total e etapa), idempotência (já aceito não
 * move de novo, mesmo com o card movido por uma pessoa depois), concorrência (dois aceites ao
 * mesmo tempo: um grava, um move, um evento), sem etapa configurada, sem `oportunidade.mover`
 * (autonomia por ação do C2), ganho sem aprovação (decisão 7), etapa que para o bot (a pausa só
 * pela aprovação), rascunho, orçamento de outra pessoa e o formato da configuração.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com
 * `CRM_DB_TESTS=1`.
 */
const etapasQueParamOBot = vi.hoisted(() => new Set());

vi.mock('#modules/nucleo/crm/adapters/crm-options.repository.js', async (importOriginal) => {
  const original = await importOriginal();

  return {
    ...original,
    buscarStatusDoPipeline: async (tenantId, pipelineId) =>
      (await original.buscarStatusDoPipeline(tenantId, pipelineId)).map((opcao) =>
        etapasQueParamOBot.has(opcao.key) ? { ...opcao, pararBotAoEntrar: true } : opcao,
      ),
  };
});

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const ACEITAR = 'registrar_aceite_do_orcamento';
const LIMITE = 1_000_000_000;

rodar('Aceite do orçamento pelo bot (S2-D04) no banco', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantId = randomUUID();
  const dono = randomUUID();
  const operador = randomUUID();
  let canalId = '';
  let item = '';
  /** @type {Record<string, (...args: any[]) => Promise<any>>} */
  let api;
  /** @type {any} */
  let ator;
  /** @type {{ pipelineId: string, aberta: string, outra: string, ganho: string }} */
  const funil = { pipelineId: '', aberta: '', outra: '', ganho: '' };

  const leitor = (userId, role) => ({ tenantId, userId, role });
  const quem = { tenantId, usuarioId: dono, papel: ROLES.DONO, origem: 'usuario' };

  const configurarAceite = (etapas) =>
    salvarConfiguracao(tenantId, CHAVE_DA_ETAPA_DO_ACEITE, { etapas }, quem);

  const acoes = (extra = {}) =>
    salvarAcoesDoAssistente(tenantId, {
      [ACOES_CRM.PESSOA_LER]: true,
      [ACOES_CRM.ORCAMENTO_CRIAR]: true,
      [ACOES_CRM.ORCAMENTO_ENVIAR]: true,
      [ACOES_CRM.ORCAMENTO_ACEITAR]: true,
      [ACOES_CRM.OPORTUNIDADE_MOVER]: true,
      ...extra,
    });

  /** Pessoa nova (negócio aberto no funil padrão), a conversa e, se pedido, o orçamento enviado. */
  const cenario = async ({ enviado = true } = {}) => {
    const pessoa = await registrarNovoLead(
      tenantId,
      { nome: 'Joana Aceite', email: `${randomUUID()}@smoke.test` },
      dono,
      { papel: ROLES.DONO },
    );
    const [{ id: contatoId }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo)
      VALUES (${tenantId}::uuid, ${canalId}::uuid, ${`55119${randomInt(LIMITE)}`})
      RETURNING id::text`;
    const [{ id }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.conversas
        (tenant_id, canal_id, contato_id, lead_id, modo_ia, janela_24h_expira_em, ultima_mensagem_em, status)
      VALUES (${tenantId}::uuid, ${canalId}::uuid, ${contatoId}::uuid, ${pessoa.id}::uuid,
              'autopilot', ${new Date(Date.now() + 3_600_000)}, now(), 'aberta')
      RETURNING id::text`;
    const { orcamento } = await api.montarOrcamentoPeloBot(ator, {
      pessoaId: pessoa.id,
      itens: [{ catalogoItemId: item, quantidade: 2 }],
    });

    if (enviado) {
      await api.marcarOrcamentoEnviado(ator, {
        orcamentoId: orcamento.id,
        versao: orcamento.versao,
      });
    }

    return { id, pessoaId: pessoa.id, orcamentoId: orcamento.id, numero: orcamento.numero };
  };

  const rodada = async (c) => {
    const [{ id: mensagemId }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.mensagens
        (tenant_id, conversa_id, canal_id, direcao, tipo, conteudo, external_id)
      VALUES (${tenantId}::uuid, ${c.id}::uuid, ${canalId}::uuid, 'entrada', 'texto',
              'Aceito', ${`wamid.SMOKE.D04A.${randomInt(LIMITE)}`})
      RETURNING id::text`;

    return (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.rodadas_bot
          (tenant_id, conversa_id, mensagem_id, estado, modo_ia, decisao, motivo, entrega)
        VALUES (${tenantId}::uuid, ${c.id}::uuid, ${mensagemId}::uuid, 'concluida', 'autopilot',
                'responder', 'decisao_do_modelo', 'envio')
        RETURNING id::text`
    )[0].id;
  };

  const pedir = async (c, entrada) => {
    const rodadaId = await rodada(c);
    const [resultado] = await processarPedidosDaRodada({
      tenantId,
      conversa: { id: c.id, modoIa: 'autopilot', pessoaId: c.pessoaId },
      rodadaId,
      texto: JSON.stringify({
        decisao: 'responder',
        resposta: 'Perfeito, registro o seu aceite.',
        ferramentas: [{ nome: ACEITAR, entrada }],
      }),
      oferecidas: [ACEITAR],
    });

    return resultado;
  };

  const situacaoDo = async (orcamentoId) =>
    (
      await prisma.$queryRaw`
        SELECT situacao FROM modulo_crm.crm_orcamento WHERE id = ${orcamentoId}::uuid`
    )[0].situacao;

  const etapaDo = async (pessoaId) =>
    (
      await prisma.$queryRaw`
        SELECT status FROM modulo_crm.crm_deal WHERE lead_id = ${pessoaId}::uuid LIMIT 1`
    )[0].status;

  const eventosDeAceite = async (orcamentoId) =>
    (
      await prisma.$queryRaw`
        SELECT count(*)::int AS n FROM modulo_crm.crm_event
        WHERE tenant_id = ${tenantId}::uuid AND tipo = 'orcamento.aceito'
          AND payload::text LIKE ${`%${orcamentoId}%`}`
    )[0].n;

  beforeAll(async () => {
    registrarModulos(MODULES);
    ligarGanchoDasEtapas();

    await prisma.tenant.create({
      data: {
        id: tenantId,
        nome: 'SMOKE D04 aceite',
        subdomain: `smoke-d04a-${tenantId.slice(0, 8)}`,
      },
    });

    await prisma.tenantModule.createMany({
      data: [
        { tenantId, moduleKey: MODULO_ATENDIMENTO },
        { tenantId, moduleKey: MODULO_CRM },
      ],
    });

    await reconciliarTenant(tenantId);

    await TenantManagement.atualizarFeaturesTenant(tenantId, [
      CRM_FEATURES.ASSISTENTE,
      CRM_FEATURES.CATALOGO,
      CRM_FEATURES.ORCAMENTOS,
      ATENDIMENTO_FEATURES.INBOX,
    ]);

    await garantirUsuarioBot(tenantId);
    await acoes();

    // O BOT edita a etapa (permissão por campo): sem ela, o movimento é recusado.
    const campos = await listarConfiguracaoCampos(tenantId);

    await salvarPermissoes(tenantId, {
      BOT: Object.fromEntries(
        campos.filter((campo) => campo.chave === 'status').map((campo) => [campo.id, 'edit']),
      ),
    });

    for (const [id, role] of [
      [dono, ROLES.DONO],
      [operador, ROLES.OPERADOR],
    ]) {
      await prisma.usuario.create({
        data: { id, tenantId, nome: role, email: `${id}@smoke.test`, role },
      });
    }

    canalId = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
        VALUES (${tenantId}::uuid, 'whatsapp', 'Canal D04 aceite', ${`96${randomInt(LIMITE)}`}, 'ativo')
        RETURNING id::text`
    )[0].id;

    item = (
      await criarItem(tenantId, {
        nome: 'Limpeza',
        descricao: null,
        preco: { centavos: 10_000, aPartirDe: false },
        ativo: true,
      })
    ).id;

    await salvarConfiguracao(
      tenantId,
      CHAVE_DO_TETO_DE_DESCONTO,
      { percentualMaximo: 10, porProduto: [] },
      quem,
    );

    api = /** @type {any} */ (obterApiPublica(MODULO_CRM));
    ator = await atorDoBotDoTenant(tenantId);

    // O funil do negócio novo e as etapas dele: a inicial, outra aberta e a de ganho.
    const pessoa = await registrarNovoLead(
      tenantId,
      { nome: 'Molde', email: `${randomUUID()}@smoke.test` },
      dono,
      { papel: ROLES.DONO },
    );
    const [deal] = await prisma.$queryRaw`
      SELECT pipeline_id::text AS "pipelineId", status FROM modulo_crm.crm_deal
      WHERE lead_id = ${pessoa.id}::uuid`;
    const etapas = await prisma.$queryRaw`
      SELECT key, category FROM modulo_crm.crm_option
      WHERE tenant_id = ${tenantId}::uuid AND kind = 'status' AND pipeline_id = ${deal.pipelineId}::uuid
        AND is_active ORDER BY position`;
    const abertas = etapas.filter((e) => e.category === 'aberto' && e.key !== deal.status);

    funil.pipelineId = deal.pipelineId;
    funil.aberta = abertas[0].key;
    funil.outra = abertas[1]?.key ?? deal.status;
    funil.ganho = etapas.find((e) => e.category === 'ganho').key;
  }, TIMEOUT_MS);

  afterAll(async () => {
    await prisma.$executeRaw`DELETE FROM modulo_crm.crm_deal WHERE tenant_id = ${tenantId}::uuid`;
    await prisma.$executeRaw`DELETE FROM modulo_crm.leads WHERE tenant_id = ${tenantId}::uuid`;
    await prisma.$executeRaw`DELETE FROM modulo_crm.crm_event WHERE tenant_id = ${tenantId}::uuid`;
    await prisma.tenant.deleteMany({ where: { id: tenantId } });
    await encerrarCache();
  }, TIMEOUT_MS);

  beforeEach(async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    etapasQueParamOBot.clear();
    await acoes();
    await configurarAceite([{ pipelineId: funil.pipelineId, etapa: funil.aberta }]);
  });

  it('nasce desligada e o teto é "Pede minha aprovação"', async () => {
    expect((await ferramentasParaOModelo(tenantId)).map((f) => f.nome)).not.toContain(ACEITAR);

    const c = await cenario();

    expect(await pedir(c, { orcamentoId: c.orcamentoId })).toMatchObject({
      situacao: 'recusada',
      codigo: 'ferramenta_nao_liberada',
    });

    await expect(
      definirAutonomiaDaFerramenta(tenantId, ACEITAR, { autonomia: 'autonomo', usuarioId: dono }),
    ).rejects.toMatchObject({ statusCode: 400 });

    await definirAutonomiaDaFerramenta(tenantId, ACEITAR, { autonomia: 'sombra', usuarioId: dono });

    expect((await ferramentasParaOModelo(tenantId)).map((f) => f.nome)).toContain(ACEITAR);
    expect(await situacaoDo(c.orcamentoId)).toBe('enviado');
  });

  it('"Aceito" leva à etapa configurada: sugestão com número, total e etapa; aprovada, o orçamento fica aceito pelo BOT e o card anda', async () => {
    const c = await cenario();
    const antes = await etapaDo(c.pessoaId);
    const r = await pedir(c, { orcamentoId: c.orcamentoId });

    expect(r.situacao).toBe('sugerida');
    expect(await situacaoDo(c.orcamentoId)).toBe('enviado');
    expect(await etapaDo(c.pessoaId)).toBe(antes);

    const { itens: lista } = await listarChamadas(leitor(dono, ROLES.DONO), c.id);

    expect(lista[0].resumo).toMatch(
      new RegExp(
        `^Registrar o aceite do orçamento nº ${c.numero} \\(R\\$ 200,00\\) e mover o negócio para "`,
      ),
    );

    const aprovada = await aprovarChamada(leitor(operador, ROLES.OPERADOR), c.id, r.chamadaId);

    expect(aprovada).toMatchObject({
      situacao: 'executada',
      saida: {
        orcamentoId: c.orcamentoId,
        totalCentavos: 20_000,
        aceitoAgora: true,
        etapaMovida: true,
        motivoDaEtapa: null,
        botPausado: false,
      },
    });

    expect(await situacaoDo(c.orcamentoId)).toBe('aceito');
    expect(await etapaDo(c.pessoaId)).toBe(funil.aberta);
    expect(await eventosDeAceite(c.orcamentoId)).toBe(1);

    const [historico] = await prisma.$queryRaw`
      SELECT h.usuario_id::text AS autor FROM modulo_crm.crm_orcamento_historico h
      WHERE h.orcamento_id = ${c.orcamentoId}::uuid AND h.acao = 'aceito'`;

    expect(historico.autor).toBe(ator.usuarioId);
  });

  it('sem orcamentoId vale o orçamento atual do cliente', async () => {
    const c = await cenario();
    const r = await pedir(c, {});
    const aprovada = await aprovarChamada(leitor(dono, ROLES.DONO), c.id, r.chamadaId);

    expect(aprovada.saida).toMatchObject({ orcamentoId: c.orcamentoId, aceitoAgora: true });
    expect(await etapaDo(c.pessoaId)).toBe(funil.aberta);
  });

  it('idempotência: o segundo aceite não grava nem move de novo, mesmo com o card movido por uma pessoa depois', async () => {
    const c = await cenario();
    const primeiro = await api.registrarAceiteDoOrcamento(ator, {
      pessoaId: c.pessoaId,
      orcamentoId: c.orcamentoId,
    });

    expect(primeiro).toMatchObject({ aceitoAgora: true, etapa: { movida: true } });

    await prisma.$executeRaw`
      UPDATE modulo_crm.crm_deal SET status = ${funil.outra}
      WHERE lead_id = ${c.pessoaId}::uuid`;

    const r = await pedir(c, { orcamentoId: c.orcamentoId });
    const aprovada = await aprovarChamada(leitor(dono, ROLES.DONO), c.id, r.chamadaId);

    expect(aprovada.saida).toMatchObject({
      aceitoAgora: false,
      etapaMovida: false,
      motivoDaEtapa: 'ja_aceito',
    });

    expect(await etapaDo(c.pessoaId)).toBe(funil.outra);
    expect(await eventosDeAceite(c.orcamentoId)).toBe(1);

    // A mesma chamada aprovada de novo não roda outra vez.
    await expect(aprovarChamada(leitor(dono, ROLES.DONO), c.id, r.chamadaId)).rejects.toMatchObject(
      { statusCode: 409 },
    );
  });

  it('concorrência: cinco aceites ao mesmo tempo gravam um, movem um e publicam um evento', async () => {
    const c = await cenario();
    const resultados = await Promise.all(
      Array.from({ length: 5 }, () =>
        api.registrarAceiteDoOrcamento(ator, { pessoaId: c.pessoaId, orcamentoId: c.orcamentoId }),
      ),
    );

    expect(resultados.filter((r) => r.aceitoAgora)).toHaveLength(1);
    expect(resultados.filter((r) => r.etapa.movida)).toHaveLength(1);

    expect(
      resultados.filter((r) => !r.aceitoAgora).every((r) => r.etapa.motivo === 'ja_aceito'),
    ).toBe(true);

    expect(await situacaoDo(c.orcamentoId)).toBe('aceito');
    expect(await etapaDo(c.pessoaId)).toBe(funil.aberta);
    expect(await eventosDeAceite(c.orcamentoId)).toBe(1);
  });

  it('sem etapa configurada para o funil: o aceite fica e o card não anda', async () => {
    await configurarAceite([]);

    const c = await cenario();
    const antes = await etapaDo(c.pessoaId);
    const aceite = await api.registrarAceiteDoOrcamento(ator, {
      pessoaId: c.pessoaId,
      orcamentoId: c.orcamentoId,
    });

    expect(aceite).toMatchObject({
      aceitoAgora: true,
      etapa: { movida: false, motivo: 'etapa_nao_configurada' },
    });

    expect(await etapaDo(c.pessoaId)).toBe(antes);
  });

  it('etapa configurada que não existe mais: o aceite fica e o motivo é etapa_invalida', async () => {
    await configurarAceite([{ pipelineId: funil.pipelineId, etapa: 'etapa_apagada' }]);

    const c = await cenario();
    const aceite = await api.registrarAceiteDoOrcamento(ator, {
      pessoaId: c.pessoaId,
      orcamentoId: c.orcamentoId,
    });

    expect(aceite.etapa).toMatchObject({ movida: false, motivo: 'etapa_invalida' });
  });

  it('autonomia por ação: sem "Mover oportunidades" o aceite fica e o card não anda', async () => {
    await acoes({ [ACOES_CRM.OPORTUNIDADE_MOVER]: false });

    const c = await cenario();
    const antes = await etapaDo(c.pessoaId);
    const aceite = await api.registrarAceiteDoOrcamento(ator, {
      pessoaId: c.pessoaId,
      orcamentoId: c.orcamentoId,
    });

    expect(aceite).toMatchObject({
      aceitoAgora: true,
      etapa: { movida: false, motivo: 'sem_permissao_de_mover' },
    });

    expect(await etapaDo(c.pessoaId)).toBe(antes);
  });

  it('sem "Registrar o aceite" (C2): recusado, nada muda', async () => {
    await acoes({ [ACOES_CRM.ORCAMENTO_ACEITAR]: false });

    const c = await cenario();

    await expect(
      api.registrarAceiteDoOrcamento(ator, { pessoaId: c.pessoaId, orcamentoId: c.orcamentoId }),
    ).rejects.toMatchObject({ statusCode: 403 });

    expect(await situacaoDo(c.orcamentoId)).toBe('enviado');
  });

  it('decisão 7: Ganho sem uma pessoa aprovando não move; aprovado pelo dono, move', async () => {
    await acoes({ [ACOES_CRM.OPORTUNIDADE_GANHAR]: true });
    await configurarAceite([{ pipelineId: funil.pipelineId, etapa: funil.ganho }]);

    const semPessoa = await cenario();
    const antes = await etapaDo(semPessoa.pessoaId);

    expect(
      await api.registrarAceiteDoOrcamento(ator, {
        pessoaId: semPessoa.pessoaId,
        orcamentoId: semPessoa.orcamentoId,
      }),
    ).toMatchObject({
      aceitoAgora: true,
      etapa: { movida: false, motivo: 'confirmacao_humana_obrigatoria' },
    });

    expect(await etapaDo(semPessoa.pessoaId)).toBe(antes);

    const c = await cenario();
    const r = await pedir(c, { orcamentoId: c.orcamentoId });
    const aprovada = await aprovarChamada(leitor(dono, ROLES.DONO), c.id, r.chamadaId);

    expect(aprovada.saida).toMatchObject({ aceitoAgora: true, etapaMovida: true });
    expect(await etapaDo(c.pessoaId)).toBe(funil.ganho);
  });

  it('precedência etapa × bot: etapa que para o bot só anda com a aprovação, e a pausa vem dela', async () => {
    etapasQueParamOBot.add(funil.aberta);

    const c = await cenario();
    const r = await pedir(c, { orcamentoId: c.orcamentoId });
    const aprovada = await aprovarChamada(leitor(dono, ROLES.DONO), c.id, r.chamadaId);

    expect(aprovada.saida).toMatchObject({ etapaMovida: true, botPausado: true });

    const [conversa] = await prisma.$queryRaw`
      SELECT aguardando_humano_desde IS NOT NULL AS aguardando, transbordo_gatilho AS gatilho
      FROM modulo_atendimento.conversas WHERE id = ${c.id}::uuid`;

    expect(conversa).toEqual({ aguardando: true, gatilho: 'etapa' });
  });

  it('rascunho (não enviado) e orçamento de outra pessoa: entrada_invalida, nada muda', async () => {
    await definirAutonomiaDaFerramenta(tenantId, ACEITAR, { autonomia: 'sombra', usuarioId: dono });

    const rascunho = await cenario({ enviado: false });
    const r1 = await pedir(rascunho, { orcamentoId: rascunho.orcamentoId });

    expect(await aprovarChamada(leitor(dono, ROLES.DONO), rascunho.id, r1.chamadaId)).toMatchObject(
      { situacao: 'falhou', codigo: 'entrada_invalida' },
    );

    expect(await situacaoDo(rascunho.orcamentoId)).toBe('rascunho');

    const outra = await cenario();
    const c = await cenario();
    const r2 = await pedir(c, { orcamentoId: outra.orcamentoId });

    expect(await aprovarChamada(leitor(dono, ROLES.DONO), c.id, r2.chamadaId)).toMatchObject({
      situacao: 'falhou',
      codigo: 'entrada_invalida',
    });

    expect(await situacaoDo(outra.orcamentoId)).toBe('enviado');
  });

  it('configuração: uma etapa por funil; funil inválido recusado', async () => {
    await expect(
      configurarAceite([
        { pipelineId: funil.pipelineId, etapa: funil.aberta },
        { pipelineId: funil.pipelineId, etapa: funil.outra },
      ]),
    ).rejects.toMatchObject({ statusCode: 400 });

    await expect(
      configurarAceite([{ pipelineId: 'x', etapa: funil.aberta }]),
    ).rejects.toMatchObject({ statusCode: 400 });
  });
});
