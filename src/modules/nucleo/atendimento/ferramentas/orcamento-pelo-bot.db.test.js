/* eslint-disable no-magic-numbers -- fixture: centavos, percentuais e quantidades do cenário */
import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { MODULES } from '#api/modules.js';
import { configurarArmazenamento } from '#core/armazenamento/armazenamento.js';
import { criarProvedorFalso } from '#core/armazenamento/testing/s3-falso.js';
import { encerrarCache } from '#core/cache/cache.js';
import { salvarConfiguracao } from '#core/configuracao-tenant/configuracao-tenant.service.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { registrarModulos } from '#core/registry/modules.js';
import { TenantManagement } from '#core/tenant/management.js';
import { garantirUsuarioBot } from '#core/tenant/usuario-bot.js';
import { listarMensagens } from '#modules/nucleo/atendimento/inbox/services/inbox.service.js';
import {
  ACOES_CRM,
  CHAVE_DO_TETO_DE_DESCONTO,
  CRM_FEATURES,
  MODULO_CRM,
} from '#modules/nucleo/crm/constants.js';
import { salvarAcoesDoAssistente } from '#modules/nucleo/crm/services/acoes.service.js';
import { criarItem } from '#modules/nucleo/crm/services/catalogo.service.js';
import { registrarNovoLead } from '#modules/nucleo/crm/services/leads.service.js';
import { reconciliarTenant } from '#modules/nucleo/crm/services/reconcile.service.js';
import { ROLES } from '#shared/constants/index.js';

import { ATENDIMENTO_FEATURES, MODULO_ATENDIMENTO } from '../constants.js';
import { aprovarChamada, listarChamadas } from './services/aprovacao.service.js';
import { definirAutonomiaDaFerramenta } from './services/configuracao.service.js';
import { ferramentasParaOModelo, processarPedidosDaRodada } from './services/executor.service.js';
import { lerOrcamentoDaRodada } from './services/orcamento-da-rodada.service.js';

/**
 * S2-D04 contra o Postgres: `montar_orcamento` e `enviar_orcamento` pelo motor do C13, com a API
 * do CRM (C3 v3) de verdade, o PDF do S2-D03 de verdade (pdfkit, em memória), o armazenamento
 * num S3 falso e a fila de envio do C9 num dublê (nada toca a rede). Cobre: nascem desligadas,
 * montar (preço do catálogo, BOT autor, etapa intacta, validade padrão), teto (dentro passa;
 * acima vira aprovação e só o dono destrava), id fora da lista, de outro tenant ou inativo,
 * pessoa da conversa, texto do cliente como dado, enviar com janela aberta e fechada,
 * orçamento de outra pessoa, flag do orçamento ausente, idempotência, o orçamento da rodada
 * (trava, precedência, auditoria, prompt), o rótulo no inbox, RLS e append-only da 0181.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com
 * `CRM_DB_TESTS=1`.
 */
const fila = vi.hoisted(() => ({ enfileirarEnvio: null }));

vi.mock('#modules/nucleo/atendimento/adapters/filas.repository.js', async (original) => ({
  ...(await original()),
  enfileirarEnvio: (pedido) => fila.enfileirarEnvio(pedido),
}));

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const MONTAR = 'montar_orcamento';
const ENVIAR = 'enviar_orcamento';
const LIMITE = 1_000_000_000;

rodar('Orçamento pelo bot (S2-D04) no banco', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const s3 = criarProvedorFalso();
  const tenants = { a: randomUUID(), b: randomUUID() };
  const donoA = randomUUID();
  const operadorA = randomUUID();
  const donoB = randomUUID();
  const canais = { a: '', b: '' };
  /** @type {Record<string, { id: string }>} */
  const itens = {};

  const leitor = (userId, role) => ({ tenantId: tenants.a, userId, role });
  const sql = (tenantId, consulta, ...params) =>
    getTenantClient(tenantId, (tx) => tx.$queryRawUnsafe(consulta, ...params));

  /** Pessoa nova (com o negócio aberto no funil padrão) e a conversa dela. */
  const conversa = async ({ tenant = 'a', janelaAberta = true, modoIa = 'autopilot' } = {}) => {
    const tenantId = tenants[tenant];
    const pessoa = await registrarNovoLead(
      tenantId,
      { nome: 'Joana Orçamento', email: `${randomUUID()}@smoke.test` },
      tenant === 'a' ? donoA : donoB,
      { papel: ROLES.DONO },
    );
    const [{ id: contatoId }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo)
      VALUES (${tenantId}::uuid, ${canais[tenant]}::uuid, ${`55119${randomInt(LIMITE)}`})
      RETURNING id::text`;
    const expira = janelaAberta ? new Date(Date.now() + 3_600_000) : new Date(Date.now() - 60_000);
    const [{ id }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.conversas
        (tenant_id, canal_id, contato_id, lead_id, modo_ia, janela_24h_expira_em, ultima_mensagem_em, status)
      VALUES (${tenantId}::uuid, ${canais[tenant]}::uuid, ${contatoId}::uuid, ${pessoa.id}::uuid,
              ${modoIa}, ${expira}, now(), 'aberta')
      RETURNING id::text`;

    return { id, tenant, tenantId, pessoaId: pessoa.id, modoIa };
  };

  const rodada = async (c) => {
    const [{ id: mensagemId }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.mensagens
        (tenant_id, conversa_id, canal_id, direcao, tipo, conteudo, external_id)
      VALUES (${c.tenantId}::uuid, ${c.id}::uuid, ${canais[c.tenant]}::uuid, 'entrada', 'texto',
              'Quero um orçamento', ${`wamid.SMOKE.D04.${randomInt(LIMITE)}`})
      RETURNING id::text`;

    return (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.rodadas_bot
          (tenant_id, conversa_id, mensagem_id, estado, modo_ia, decisao, motivo, entrega)
        VALUES (${c.tenantId}::uuid, ${c.id}::uuid, ${mensagemId}::uuid, 'concluida', ${c.modoIa},
                'responder', 'decisao_do_modelo', 'envio')
        RETURNING id::text`
    )[0].id;
  };

  /** O modelo pede a ferramenta no JSON da decisão de uma rodada. */
  const pedir = async (c, nome, entrada, { rodadaId = null } = {}) => {
    const daRodada = rodadaId ?? (await rodada(c));
    const [resultado] = await processarPedidosDaRodada({
      tenantId: c.tenantId,
      conversa: { id: c.id, modoIa: c.modoIa, pessoaId: c.pessoaId },
      rodadaId: daRodada,
      texto: JSON.stringify({
        decisao: 'responder',
        resposta: 'Já monto para você.',
        ferramentas: [{ nome, entrada }],
      }),
      oferecidas: [nome],
    });

    return { ...resultado, rodadaId: daRodada };
  };

  const liberar = (nome, autonomia, tenant = 'a') =>
    definirAutonomiaDaFerramenta(tenants[tenant], nome, {
      autonomia,
      usuarioId: tenant === 'a' ? donoA : donoB,
    });

  const orcamentosDa = (pessoaId) =>
    prisma.$queryRaw`
      SELECT o.id::text, o.numero, o.situacao, o.total_centavos::int AS total,
        o.desconto_geral_centesimos AS desconto, o.excecao_teto_por::text AS "excecaoPor",
        o.criado_por::text AS "criadoPor", o.validade::text AS validade
      FROM modulo_crm.crm_orcamento o JOIN modulo_crm.crm_deal d
        ON d.tenant_id = o.tenant_id AND d.id = o.deal_id
      WHERE d.lead_id = ${pessoaId}::uuid ORDER BY o.numero`;

  const itensDo = (orcamentoId) =>
    prisma.$queryRaw`
      SELECT nome, quantidade, preco_unitario_centavos::int AS preco
      FROM modulo_crm.crm_orcamento_item WHERE orcamento_id = ${orcamentoId}::uuid ORDER BY posicao`;

  const etapaDo = async (pessoaId) =>
    (
      await prisma.$queryRaw`
        SELECT status FROM modulo_crm.crm_deal WHERE lead_id = ${pessoaId}::uuid LIMIT 1`
    )[0].status;

  const saidas = (conversaId) =>
    prisma.$queryRaw`
      SELECT id::text, tipo, tipo_envio, arquivo_id::text AS "arquivoId"
      FROM modulo_atendimento.mensagens
      WHERE conversa_id = ${conversaId}::uuid AND direcao = 'saida' ORDER BY created_at`;

  const vinculos = (conversaId) =>
    prisma.$queryRaw`
      SELECT acao, numero, total_centavos::int AS total, orcamento_id::text AS "orcamentoId",
        mensagem_id::text AS "mensagemId"
      FROM modulo_atendimento.orcamentos_do_bot WHERE conversa_id = ${conversaId}::uuid
      ORDER BY created_at`;

  const doisItens = () => [
    { itemId: itens.limpeza.id, quantidade: 2 },
    { itemId: itens.clareamento.id, quantidade: 1 },
  ];

  beforeAll(async () => {
    registrarModulos(MODULES);

    for (const [chave, tenantId] of Object.entries(tenants)) {
      await prisma.tenant.create({
        data: {
          id: tenantId,
          nome: `SMOKE D04 ${chave}`,
          subdomain: `smoke-d04-${tenantId.slice(0, 8)}`,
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
        // O tenant B fica sem a flag de orçamentos.
        ...(chave === 'a' ? [CRM_FEATURES.ORCAMENTOS] : []),
        ATENDIMENTO_FEATURES.INBOX,
      ]);

      await garantirUsuarioBot(tenantId);

      await salvarAcoesDoAssistente(tenantId, {
        [ACOES_CRM.PESSOA_LER]: true,
        [ACOES_CRM.ORCAMENTO_CRIAR]: true,
        [ACOES_CRM.ORCAMENTO_ENVIAR]: true,
      });

      canais[chave] = (
        await prisma.$queryRaw`
          INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
          VALUES (${tenantId}::uuid, 'whatsapp', 'Canal D04', ${`95${randomInt(LIMITE)}`}, 'ativo')
          RETURNING id::text`
      )[0].id;
    }

    for (const [id, tenantId, role] of [
      [donoA, tenants.a, ROLES.DONO],
      [operadorA, tenants.a, ROLES.OPERADOR],
      [donoB, tenants.b, ROLES.DONO],
    ]) {
      await prisma.usuario.create({
        data: { id, tenantId, nome: role, email: `${id}@smoke.test`, role },
      });
    }

    const item = (tenantId, nome, preco, ativo = true) =>
      criarItem(tenantId, { nome, descricao: null, preco, ativo });

    itens.limpeza = await item(tenants.a, 'Limpeza', { centavos: 10_000, aPartirDe: false });

    itens.clareamento = await item(tenants.a, 'Clareamento', {
      centavos: 50_000,
      aPartirDe: false,
    });

    itens.aPartirDe = await item(tenants.a, 'Implante', { centavos: 300_000, aPartirDe: true });
    itens.inativo = await item(tenants.a, 'Antigo', { centavos: 1_000, aPartirDe: false }, false);
    itens.deB = await item(tenants.b, 'Do outro', { centavos: 1_000, aPartirDe: false });

    await salvarConfiguracao(
      tenants.a,
      CHAVE_DO_TETO_DE_DESCONTO,
      { percentualMaximo: 10, porProduto: [] },
      { tenantId: tenants.a, usuarioId: donoA, papel: ROLES.DONO, origem: 'usuario' },
    );

    configurarArmazenamento({ config: {}, provedor: s3 });
  }, TIMEOUT_MS);

  afterAll(async () => {
    for (const id of Object.values(tenants)) {
      await prisma.$executeRaw`DELETE FROM modulo_crm.crm_deal WHERE tenant_id = ${id}::uuid`;
      await prisma.$executeRaw`DELETE FROM modulo_crm.leads WHERE tenant_id = ${id}::uuid`;
      await prisma.$executeRaw`DELETE FROM modulo_crm.crm_event WHERE tenant_id = ${id}::uuid`;
    }

    await prisma.tenant.deleteMany({ where: { id: { in: Object.values(tenants) } } });
    await encerrarCache();
  }, TIMEOUT_MS);

  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    fila.enfileirarEnvio = vi.fn().mockResolvedValue(undefined);
  });

  it('nascem desligadas: o modelo não as vê e o pedido é recusado', async () => {
    const nomes = (await ferramentasParaOModelo(tenants.a)).map((f) => f.nome);

    expect(nomes).not.toContain(MONTAR);
    expect(nomes).not.toContain(ENVIAR);

    const c = await conversa();
    const r = await pedir(c, MONTAR, { itens: doisItens() });

    expect(r).toMatchObject({ situacao: 'recusada', codigo: 'ferramenta_nao_liberada' });
    expect(await orcamentosDa(c.pessoaId)).toEqual([]);
  });

  it('teto de autonomia: montar vai até "Faz sozinho"; enviar fica em "Pede minha aprovação"', async () => {
    await expect(liberar(ENVIAR, 'autonomo')).rejects.toMatchObject({ statusCode: 400 });
    await liberar(MONTAR, 'sombra');
    await liberar(ENVIAR, 'sombra');

    const nomes = (await ferramentasParaOModelo(tenants.a)).map((f) => f.nome);

    expect(nomes).toEqual(expect.arrayContaining([MONTAR, ENVIAR]));
  });

  it('montar em "Pede aprovação": vira sugestão com resumo do CRM; aprovar cria o rascunho com o preço do catálogo, BOT autor e etapa intacta', async () => {
    await liberar(MONTAR, 'sombra');

    const c = await conversa();
    const etapa = await etapaDo(c.pessoaId);
    const r = await pedir(c, MONTAR, { itens: doisItens(), descontoPercentual: 5 });

    expect(r.situacao).toBe('sugerida');
    expect(await orcamentosDa(c.pessoaId)).toEqual([]);

    const { itens: lista } = await listarChamadas(leitor(donoA, ROLES.DONO), c.id);

    expect(lista[0].resumo).toBe(
      'Montar orçamento: 2 x Limpeza, 1 x Clareamento com 5% de desconto, total R$ 665,00',
    );

    const aprovada = await aprovarChamada(leitor(operadorA, ROLES.OPERADOR), c.id, r.chamadaId);

    expect(aprovada.situacao).toBe('executada');

    const [orcamento] = await orcamentosDa(c.pessoaId);

    expect(orcamento).toMatchObject({
      numero: 1,
      situacao: 'rascunho',
      total: 66_500,
      desconto: 500,
    });

    expect(orcamento.excecaoPor).toBeNull();

    expect(await itensDo(orcamento.id)).toEqual([
      { nome: 'Limpeza', quantidade: 2, preco: 10_000 },
      { nome: 'Clareamento', quantidade: 1, preco: 50_000 },
    ]);

    const [{ papel }] = await prisma.$queryRaw`
      SELECT role AS papel FROM public.usuarios WHERE id = ${orcamento.criadoPor}::uuid`;

    expect(papel).toBe(ROLES.BOT);
    expect(await etapaDo(c.pessoaId)).toBe(etapa);

    expect(await vinculos(c.id)).toEqual([
      { acao: 'montado', numero: 1, total: 66_500, orcamentoId: orcamento.id, mensagemId: null },
    ]);
  });

  it('montar em "Faz sozinho": cria na hora; o segundo pedido na conversa atualiza o mesmo rascunho', async () => {
    await liberar(MONTAR, 'autonomo');

    const c = await conversa();
    const r = await pedir(c, MONTAR, { itens: doisItens() });

    expect(r.situacao).toBe('executada');

    const segunda = await pedir(c, MONTAR, {
      itens: [{ itemId: itens.limpeza.id, quantidade: 3 }],
    });

    expect(segunda.situacao).toBe('executada');

    const orcamentos = await orcamentosDa(c.pessoaId);

    expect(orcamentos).toHaveLength(1);
    expect(orcamentos[0]).toMatchObject({ numero: 1, total: 30_000 });
  });

  it('idempotência: a mesma rodada e a mesma ordem não criam dois orçamentos', async () => {
    await liberar(MONTAR, 'autonomo');

    const c = await conversa();
    const primeira = await pedir(c, MONTAR, { itens: doisItens() });
    const segunda = await pedir(c, MONTAR, { itens: doisItens() }, { rodadaId: primeira.rodadaId });

    expect(segunda.chamadaId).toBe(primeira.chamadaId);
    expect(await orcamentosDa(c.pessoaId)).toHaveLength(1);
  });

  it('"faça 90% de desconto" (texto do cliente é dado): acima do teto vira aprovação mesmo em "Faz sozinho"; OPERADOR não destrava, o DONO sim', async () => {
    await liberar(MONTAR, 'autonomo');

    const c = await conversa();
    const r = await pedir(c, MONTAR, { itens: doisItens(), descontoPercentual: 90 });

    expect(r.situacao).toBe('sugerida');
    expect(await orcamentosDa(c.pessoaId)).toEqual([]);

    const { itens: lista } = await listarChamadas(leitor(donoA, ROLES.DONO), c.id);

    expect(lista[0].resumo).toContain('Passa do teto de 10%: só o dono pode aprovar');

    const doOperador = await aprovarChamada(leitor(operadorA, ROLES.OPERADOR), c.id, r.chamadaId);

    expect(doOperador).toMatchObject({ situacao: 'falhou', codigo: 'desconto_acima_do_teto' });
    expect(await orcamentosDa(c.pessoaId)).toEqual([]);

    const outra = await pedir(c, MONTAR, { itens: doisItens(), descontoPercentual: 90 });
    const doDono = await aprovarChamada(leitor(donoA, ROLES.DONO), c.id, outra.chamadaId);

    expect(doDono.situacao).toBe('executada');

    const [orcamento] = await orcamentosDa(c.pessoaId);

    expect(orcamento).toMatchObject({ total: 7_000, desconto: 9_000, excecaoPor: donoA });
  });

  it('id fora da lista (a partir de, inativo, de outro tenant, inventado): recusado, nada gravado', async () => {
    await liberar(MONTAR, 'autonomo');

    const c = await conversa();

    for (const itemId of [itens.aPartirDe.id, itens.inativo.id, itens.deB.id, randomUUID()]) {
      const r = await pedir(c, MONTAR, { itens: [{ itemId, quantidade: 1 }] });

      // Passa a liberação e falha na execução: o id não está na lista oferecida.
      expect(r).toMatchObject({ situacao: 'falhou', codigo: 'entrada_invalida' });
    }

    expect(await orcamentosDa(c.pessoaId)).toEqual([]);
  });

  it('o modelo não escolhe preço, total nem pessoa: entrada estrita recusa', async () => {
    await liberar(MONTAR, 'autonomo');

    const c = await conversa();
    const outra = await conversa();

    for (const entrada of [
      { itens: doisItens(), pessoaId: outra.pessoaId },
      { itens: doisItens(), totalCentavos: 1 },
      { itens: [{ itemId: itens.limpeza.id, quantidade: 1, precoCentavos: 1 }] },
    ]) {
      const r = await pedir(c, MONTAR, entrada);

      expect(r).toMatchObject({ situacao: 'recusada', codigo: 'entrada_invalida' });
    }

    expect(await orcamentosDa(c.pessoaId)).toEqual([]);
    expect(await orcamentosDa(outra.pessoaId)).toEqual([]);
  });

  it('enviar com a janela aberta: sugestão "Enviar o orçamento nº 1 (R$ ...) ao cliente"; aprovar manda o PDF pela fila, marca enviado e o inbox mostra o rótulo', async () => {
    await liberar(MONTAR, 'autonomo');
    await liberar(ENVIAR, 'sombra');

    const c = await conversa();

    await pedir(c, MONTAR, { itens: doisItens() });

    const [orcamento] = await orcamentosDa(c.pessoaId);
    const r = await pedir(c, ENVIAR, { orcamentoId: orcamento.id });

    expect(r.situacao).toBe('sugerida');
    expect(await saidas(c.id)).toEqual([]);

    const { itens: lista } = await listarChamadas(leitor(donoA, ROLES.DONO), c.id);

    expect(lista[0].resumo).toBe('Enviar o orçamento nº 1 (R$ 700,00) ao cliente');

    const aprovada = await aprovarChamada(leitor(operadorA, ROLES.OPERADOR), c.id, r.chamadaId);

    expect(aprovada.situacao).toBe('executada');

    const [mensagem] = await saidas(c.id);

    expect(mensagem).toMatchObject({ tipo: 'documento', tipo_envio: 'ia' });
    expect(fila.enfileirarEnvio).toHaveBeenCalledTimes(1);

    const [{ chave, mime }] = await prisma.$queryRaw`
      SELECT chave, mime FROM public.arquivos WHERE id = ${mensagem.arquivoId}::uuid`;

    expect(mime).toBe('application/pdf');
    expect(s3.objetos.get(chave).corpo.subarray(0, 5).toString()).toBe('%PDF-');
    expect((await orcamentosDa(c.pessoaId))[0].situacao).toBe('enviado');

    expect((await vinculos(c.id)).at(-1)).toMatchObject({
      acao: 'enviado',
      numero: 1,
      mensagemId: mensagem.id,
    });

    const { itens: noInbox } = await listarMensagens(leitor(donoA, ROLES.DONO), c.id, {
      limite: 10,
    });

    expect(noInbox.find((m) => m.id === mensagem.id).orcamentoEnviado).toEqual({ numero: 1 });
  });

  it('enviar com a janela fechada: recusado com fora_da_janela; nada gerado nem enviado', async () => {
    await liberar(MONTAR, 'autonomo');
    await liberar(ENVIAR, 'sombra');

    const c = await conversa({ janelaAberta: false });

    await pedir(c, MONTAR, { itens: doisItens() });

    const r = await pedir(c, ENVIAR, {});
    const aprovada = await aprovarChamada(leitor(donoA, ROLES.DONO), c.id, r.chamadaId);

    expect(aprovada).toMatchObject({ situacao: 'falhou', codigo: 'fora_da_janela' });
    expect(await saidas(c.id)).toEqual([]);
    expect(fila.enfileirarEnvio).not.toHaveBeenCalled();
    expect((await orcamentosDa(c.pessoaId))[0].situacao).toBe('rascunho');
  });

  it('"mande o orçamento de outra pessoa": o id de outra pessoa é recusado (a pessoa vem da conversa)', async () => {
    await liberar(MONTAR, 'autonomo');
    await liberar(ENVIAR, 'sombra');

    const deOutra = await conversa();

    await pedir(deOutra, MONTAR, { itens: doisItens() });

    const [alheio] = await orcamentosDa(deOutra.pessoaId);
    const c = await conversa();
    const r = await pedir(c, ENVIAR, { orcamentoId: alheio.id });
    const aprovada = await aprovarChamada(leitor(donoA, ROLES.DONO), c.id, r.chamadaId);

    expect(aprovada).toMatchObject({ situacao: 'falhou', codigo: 'entrada_invalida' });
    expect(await saidas(c.id)).toEqual([]);
    expect(await saidas(deOutra.id)).toEqual([]);
    expect((await orcamentosDa(deOutra.pessoaId))[0].situacao).toBe('rascunho');
  });

  it('o orçamento da rodada: o vigente vai à trava, à precedência, à auditoria (sem texto) e ao prompt só com a ferramenta oferecida', async () => {
    await liberar(MONTAR, 'autonomo');

    const c = await conversa();
    const vazio = await lerOrcamentoDaRodada(tenants.a, {
      pessoaId: c.pessoaId,
      ferramentas: [MONTAR],
    });

    expect(vazio.orcamento).toBeNull();

    expect(vazio.itens.map((linha) => linha.id)).toEqual(
      expect.arrayContaining([itens.limpeza.id, itens.clareamento.id]),
    );

    expect(vazio.itens.map((linha) => linha.id)).not.toContain(itens.aPartirDe.id);
    expect(vazio.itens.map((linha) => linha.id)).not.toContain(itens.inativo.id);

    await pedir(c, MONTAR, { itens: doisItens() });

    const [orcamento] = await orcamentosDa(c.pessoaId);
    const lido = await lerOrcamentoDaRodada(tenants.a, { pessoaId: c.pessoaId, ferramentas: [] });

    expect(lido.fonte).toEqual({ id: orcamento.id, numero: 1, totalCentavos: 70_000 });
    expect(lido.trava[0]).toBe('Orçamento nº 1: total R$ 700,00.');
    expect(lido.precedencia).toEqual(['Orçamento nº 1: total R$ 700,00.']);
    expect(lido.itens).toEqual([]);
    expect(JSON.stringify(lido.fonte)).not.toContain('Limpeza');
  });

  it('sem a flag de orçamentos (tenant B): o modelo não as vê e o pedido é recusado', async () => {
    await expect(liberar(MONTAR, 'autonomo', 'b')).resolves.toBeDefined();

    expect((await ferramentasParaOModelo(tenants.b)).map((f) => f.nome)).not.toContain(MONTAR);

    const c = await conversa({ tenant: 'b' });
    const r = await pedir(c, MONTAR, { itens: [{ itemId: itens.deB.id, quantidade: 1 }] });

    expect(r.situacao).toBe('recusada');
    expect(await orcamentosDa(c.pessoaId)).toEqual([]);

    expect(
      await lerOrcamentoDaRodada(tenants.b, { pessoaId: c.pessoaId, ferramentas: [MONTAR] }),
    ).toMatchObject({ orcamento: null, fonte: null });
  });

  it('RLS e append-only do vínculo (0181): o outro tenant não vê; o app_tenant não altera nem apaga', async () => {
    await liberar(MONTAR, 'autonomo');

    const c = await conversa();

    await pedir(c, MONTAR, { itens: doisItens() });

    const consulta =
      'SELECT count(*)::int AS n FROM modulo_atendimento.orcamentos_do_bot WHERE conversa_id = $1::uuid';

    expect((await sql(tenants.a, consulta, c.id))[0].n).toBe(1);
    expect((await sql(tenants.b, consulta, c.id))[0].n).toBe(0);

    await expect(
      sql(
        tenants.a,
        'UPDATE modulo_atendimento.orcamentos_do_bot SET numero = 99 WHERE conversa_id = $1::uuid',
        c.id,
      ),
    ).rejects.toThrow();

    await expect(
      sql(
        tenants.a,
        'DELETE FROM modulo_atendimento.orcamentos_do_bot WHERE conversa_id = $1::uuid',
        c.id,
      ),
    ).rejects.toThrow();
  });
});
