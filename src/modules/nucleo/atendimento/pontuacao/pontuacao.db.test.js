import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { MODULES } from '#api/modules.js';
import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { desregistrarConsumidor } from '#core/eventos/eventos.js';
import { obterApiPublica, registrarModulos } from '#core/registry/modules.js';
import { TenantManagement } from '#core/tenant/management.js';
import { buscarUsuarioBot } from '#core/tenant/usuario-bot.js';
import { publicarEventos } from '#modules/nucleo/atendimento/eventos/adapters/eventos.repository.js';
import { eventoMensagemRecebida } from '#modules/nucleo/atendimento/eventos/payloads.js';
import { ACOES_CRM, CRM_FEATURES, MODULO_CRM } from '#modules/nucleo/crm/constants.js';
import { salvarAcoesDoAssistente } from '#modules/nucleo/crm/services/acoes.service.js';
import { anonimizarLeadDoTitular } from '#modules/nucleo/crm/services/lgpd.service.js';
import { reconciliarTenant } from '#modules/nucleo/crm/services/reconcile.service.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import { CONSUMIDOR_DA_PONTUACAO, MS_POR_DIA } from './constants.js';
import {
  processarEventosDaPontuacao,
  registrarConsumidorDaPontuacao,
} from './services/consumidor.service.js';
import {
  obterConfiguracaoDaPontuacao,
  preverConfiguracaoDaPontuacao,
  recalcularDaPessoa,
  recalcularNotasGuardadas,
  salvarConfiguracaoDaPontuacao,
  varrerPontuacaoPeloTempo,
} from './services/pontuacao.service.js';
import { BANCO as B } from './testes/constants.js';

/**
 * S2-E06 (VEN-02) contra o Postgres: o consumidor do C1 recalcula a nota da pessoa a cada evento da
 * conversa, sem IA; a explicação, a idempotência, o recálculo por mudança de pesos e pela passagem
 * do tempo, a prévia (não grava), o isolamento de tenant, "só informação" (nunca muda etapa,
 * atribuição nem silencia o bot) e a anonimização (apaga e não pontua).
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com `CRM_DB_TESTS=1`.
 * Exige as migrations até a 0176.
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 180_000;
const TAMANHO_SUFIXO = 8;
const LIMITE_ALEATORIO = 1_000_000_000;
const DIGITOS_DO_NUMERO = 8;
const DEZ_DIAS = B.DIAS_DA_VARREDURA * MS_POR_DIA;

rodar('pontuação do lead pela conversa (S2-E06) no banco', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const donoA = randomUUID();
  const donoB = randomUUID();
  const operadorA = randomUUID();
  /** @type {Record<string, string>} */
  const canais = {};
  /** @type {Record<string, (...args: any[]) => Promise<any>>} */
  let api;
  /** @type {Record<string, import('#core/types/module.js').Ator>} */
  const bots = {};

  const humano = (tenantId, usuarioId, papel = ROLES.DONO) => ({
    tenantId,
    usuarioId,
    papel,
    origem: /** @type {'usuario'} */ ('usuario'),
  });

  const telefone = () =>
    `+55119${String(randomInt(LIMITE_ALEATORIO)).slice(0, DIGITOS_DO_NUMERO).padStart(DIGITOS_DO_NUMERO, '0')}`;

  const novaConversa = async (tenantId, pessoaId, extras = {}) => {
    const [{ id: contatoId }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo)
      VALUES (${tenantId}::uuid, ${canais[tenantId]}::uuid, ${`55119${randomInt(LIMITE_ALEATORIO)}`})
      RETURNING id::text`;
    const [{ id }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.conversas
        (tenant_id, canal_id, contato_id, lead_id, modo_ia, janela_24h_expira_em, ultima_mensagem_em,
         status, intencao, origem)
      VALUES (${tenantId}::uuid, ${canais[tenantId]}::uuid, ${contatoId}::uuid, ${pessoaId}::uuid,
              'autopilot', now() + interval '1 day', now(), 'aberta', ${extras.intencao ?? null},
              ${extras.origem ? JSON.stringify(extras.origem) : null}::jsonb)
      RETURNING id::text`;

    return id;
  };

  /** Pessoa do CRM (com o negócio aberto) e uma conversa dela. */
  const conversaComPessoa = async (tenantId, extras = {}) => {
    const { pessoaId } = await api.identificarOuCriarPessoa(bots[tenantId], {
      canal: 'whatsapp',
      telefone: telefone(),
      nome: 'Joana',
    });

    return { pessoaId, conversaId: await novaConversa(tenantId, pessoaId, extras) };
  };

  /** Uma mensagem na hora dada (`minutosAtras` antes de agora). */
  const mensagem = async (tenantId, conversaId, direcao, texto, minutosAtras) => {
    const [{ id }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.mensagens
        (tenant_id, conversa_id, canal_id, direcao, tipo, conteudo, external_id, created_at)
      VALUES (${tenantId}::uuid, ${conversaId}::uuid, ${canais[tenantId]}::uuid, ${direcao}, 'texto',
              ${texto}, ${`wamid.SMOKE.PNT.${randomInt(LIMITE_ALEATORIO)}`},
              now() - (${minutosAtras} * interval '1 minute'))
      RETURNING id::text`;

    return id;
  };

  /** O evento "mensagem do cliente" no outbox do C1, como a entrada grava. */
  const publicarMensagemRecebida = (tenantId, conversaId, mensagemId) =>
    getTenantClient(tenantId, (tx) =>
      publicarEventos(tx, tenantId, [
        eventoMensagemRecebida({ conversaId, mensagemId, tipo: 'texto' }),
      ]),
    );

  /** Uma conversa de compra: preço, orçamento, agendamento, respostas rápidas. */
  const conversaDeCompra = async (tenantId, extras = {}) => {
    const { pessoaId, conversaId } = await conversaComPessoa(tenantId, extras);

    await mensagem(
      tenantId,
      conversaId,
      'entrada',
      'Oi! Quanto custa o tratamento?',
      B.MINUTOS.PRIMEIRA,
    );

    await mensagem(tenantId, conversaId, 'saida', 'Olá, Joana! Posso ajudar.', B.MINUTOS.RESPOSTA);

    await mensagem(
      tenantId,
      conversaId,
      'entrada',
      'Pode me passar um orçamento?',
      B.MINUTOS.SEGUNDA,
    );

    await mensagem(tenantId, conversaId, 'saida', 'Claro! Qual a sua cidade?', B.MINUTOS.PERGUNTA);

    const ultima = await mensagem(
      tenantId,
      conversaId,
      'entrada',
      'Recife. Quero agendar!',
      B.MINUTOS.ULTIMA,
    );

    return { pessoaId, conversaId, ultima };
  };

  const notaDe = (ator, pessoaId) => api.lerScoreDoLead(ator, { pessoaId });

  const linhasDeNota = (tenantId) =>
    getTenantClient(
      tenantId,
      (tx) => tx.$queryRaw`
        SELECT lead_id::text AS "leadId", score::int AS score, calculado_em AS "calculadoEm"
        FROM modulo_crm.lead_pontuacao_conversa WHERE tenant_id = ${tenantId}::uuid`,
    );

  /** Tudo o que a nota NUNCA pode mexer: etapa, atribuição, estado do bot, transbordos, pausas. */
  const retratoDoQueNaoMuda = async (tenantId, pessoaId, conversaId) => {
    const [negocio] = await prisma.$queryRaw`
      SELECT status, status_category, pipeline_id::text AS pipeline, owner_id::text AS dono
      FROM modulo_crm.crm_deal WHERE tenant_id = ${tenantId}::uuid AND lead_id = ${pessoaId}::uuid`;
    const [conversa] = await prisma.$queryRaw`
      SELECT status, modo_ia, usuario_atribuido_id::text AS atribuido,
             aguardando_humano_desde AS aguardando, transbordo_motivo AS motivo
      FROM modulo_atendimento.conversas WHERE id = ${conversaId}::uuid`;
    const [{ total: transbordos }] = await prisma.$queryRaw`
      SELECT count(*)::int AS total FROM modulo_atendimento.transbordos
      WHERE tenant_id = ${tenantId}::uuid AND conversa_id = ${conversaId}::uuid`;
    const [{ total: pausas }] = await prisma.$queryRaw`
      SELECT count(*)::int AS total FROM modulo_atendimento.pausas_bot
      WHERE tenant_id = ${tenantId}::uuid AND conversa_id = ${conversaId}::uuid`;
    const [{ total: mensagens }] = await prisma.$queryRaw`
      SELECT count(*)::int AS total FROM modulo_atendimento.mensagens
      WHERE tenant_id = ${tenantId}::uuid AND conversa_id = ${conversaId}::uuid AND direcao = 'saida'`;

    return { negocio, conversa, transbordos, pausas, mensagens };
  };

  async function reconciliarCrm(id) {
    await reconciliarTenant(id);
    await TenantManagement.atualizarFeaturesTenant(id, [CRM_FEATURES.ASSISTENTE]);
    await salvarAcoesDoAssistente(id, { [ACOES_CRM.PESSOA_LER]: true });
  }

  beforeAll(async () => {
    registrarModulos(MODULES);
    api = /** @type {any} */ (obterApiPublica(MODULO_CRM));

    for (const [id, dono] of [
      [tenantA, donoA],
      [tenantB, donoB],
    ]) {
      await prisma.tenant.create({
        data: {
          id,
          nome: 'SMOKE pontuacao',
          subdomain: `smoke-pnt-${id.slice(0, TAMANHO_SUFIXO)}`,
        },
      });

      await prisma.usuario.create({
        data: {
          id: dono,
          tenantId: id,
          nome: 'Dono',
          email: `${dono}@smoke.test`,
          role: ROLES.DONO,
        },
      });

      await prisma.tenantModule.createMany({
        data: [
          { tenantId: id, moduleKey: 'atendimento' },
          { tenantId: id, moduleKey: MODULO_CRM },
        ],
      });

      await reconciliarCrm(id);

      bots[id] = {
        tenantId: id,
        usuarioId: /** @type {string} */ (await buscarUsuarioBot(id)),
        papel: ROLES.BOT,
        origem: 'bot',
      };

      canais[id] = (
        await prisma.$queryRaw`
          INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
          VALUES (${id}::uuid, 'whatsapp', 'Canal SMOKE', ${`97${randomInt(LIMITE_ALEATORIO)}`}, 'ativo')
          RETURNING id::text`
      )[0].id;
    }

    await prisma.usuario.create({
      data: {
        id: operadorA,
        tenantId: tenantA,
        nome: 'Operador',
        email: `${operadorA}@smoke.test`,
        role: ROLES.OPERADOR,
      },
    });

    // O consumidor nasce do "agora" (C1): registrado e sincronizado antes dos eventos do teste.
    registrarConsumidorDaPontuacao();
  });

  beforeEach(async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await processarEventosDaPontuacao();
  });

  afterAll(async () => {
    desregistrarConsumidor(CONSUMIDOR_DA_PONTUACAO.NOME);

    await prisma.$executeRaw`
      DELETE FROM public.evento_consumidor WHERE nome = ${CONSUMIDOR_DA_PONTUACAO.NOME}`;

    for (const id of [tenantA, tenantB]) {
      await prisma.$executeRaw`DELETE FROM modulo_crm.crm_deal WHERE tenant_id = ${id}::uuid`;
      await prisma.$executeRaw`DELETE FROM modulo_crm.leads WHERE tenant_id = ${id}::uuid`;
      await prisma.$executeRaw`DELETE FROM modulo_crm.crm_event WHERE tenant_id = ${id}::uuid`;
    }

    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
    await encerrarCache();
  });

  it('sem permissão de ler a pessoa, o evento é consumido sem nota nem nova tentativa', async () => {
    const { pessoaId, conversaId, ultima } = await conversaDeCompra(tenantA, {});

    await salvarAcoesDoAssistente(tenantA, { [ACOES_CRM.PESSOA_LER]: false });

    try {
      await publicarMensagemRecebida(tenantA, conversaId, ultima);

      const { entregues, falhas } = await processarEventosDaPontuacao();

      expect(entregues).toBeGreaterThanOrEqual(1);
      expect(falhas).toBe(0);
      expect(await notaDe(humano(tenantA, donoA), pessoaId)).toBeNull();
    } finally {
      await salvarAcoesDoAssistente(tenantA, { [ACOES_CRM.PESSOA_LER]: true });
    }
  });

  it('um evento da conversa pelo consumidor do C1 vira nota com explicação, sem IA', async () => {
    const { pessoaId, conversaId, ultima } = await conversaDeCompra(tenantA, {
      intencao: 'compra',
      origem: { tipo: 'anuncio', codigo: 'anuncio', detalhe: null, anuncio: null },
    });

    expect(await notaDe(humano(tenantA, donoA), pessoaId)).toBeNull();

    await publicarMensagemRecebida(tenantA, conversaId, ultima);

    const { entregues, falhas } = await processarEventosDaPontuacao();

    expect(entregues).toBeGreaterThanOrEqual(1);
    expect(falhas).toBe(0);

    const nota = await notaDe(humano(tenantA, donoA), pessoaId);

    expect(nota.score).toBeGreaterThanOrEqual(B.NOTA_QUENTE);
    expect(nota.faixa).toMatchObject({ chave: 'quente', rotulo: 'Quente' });
    expect(nota.explicacao.length).toBeGreaterThanOrEqual(B.EXPLICACAO_MINIMA);
    expect(nota.explicacao.length).toBeLessThanOrEqual(B.EXPLICACAO_MAXIMA);

    expect(nota.explicacao.map((linha) => linha.sinal)).toEqual(
      expect.arrayContaining(['pediuOrcamento', 'pediuAgendamento']),
    );

    expect(nota.explicacao.find((linha) => linha.sinal === 'pediuOrcamento')).toMatchObject({
      rotulo: 'Pediu orçamento',
      pontos: B.PONTOS_DO_ORCAMENTO,
    });

    // Nunca guarda texto do cliente: só o retrato dos sinais.
    const [{ sinais }] = await prisma.$queryRaw`
      SELECT sinais::text FROM modulo_crm.lead_pontuacao_conversa
      WHERE tenant_id = ${tenantA}::uuid AND lead_id = ${pessoaId}::uuid`;

    expect(sinais).not.toMatch(/Recife|tratamento|orçamento/);

    expect(JSON.parse(sinais)).toMatchObject({
      perguntouPreco: true,
      pediuOrcamento: true,
      pediuAgendamento: true,
      mensagensDoCliente: B.MENSAGENS_DO_CLIENTE,
      intencao: 'compra',
      origem: 'anuncio',
    });
  });

  it('recalcular sem mudança não grava de novo (idempotente) e conversa sem pessoa é ignorada', async () => {
    const { pessoaId } = await conversaDeCompra(tenantA);

    expect(await recalcularDaPessoa(tenantA, pessoaId)).toEqual({ resultado: 'gravada' });

    const antes = (await linhasDeNota(tenantA)).find((linha) => linha.leadId === pessoaId);

    expect(await recalcularDaPessoa(tenantA, pessoaId)).toEqual({ resultado: 'sem_mudanca' });

    const depois = (await linhasDeNota(tenantA)).find((linha) => linha.leadId === pessoaId);

    expect(depois.calculadoEm).toEqual(antes.calculadoEm);
    expect((await notaDe(humano(tenantA, donoA), pessoaId)).historico).toHaveLength(1);

    const { pessoaId: semMensagem } = await conversaComPessoa(tenantA);

    expect(await recalcularDaPessoa(tenantA, semMensagem)).toMatchObject({ resultado: 'ignorada' });
    expect(await notaDe(humano(tenantA, donoA), semMensagem)).toBeNull();
  });

  it('é só informação: não muda etapa, atribuição nem silencia o bot', async () => {
    const { pessoaId, conversaId, ultima } = await conversaDeCompra(tenantA);
    const antes = await retratoDoQueNaoMuda(tenantA, pessoaId, conversaId);

    await publicarMensagemRecebida(tenantA, conversaId, ultima);
    await processarEventosDaPontuacao();
    await recalcularDaPessoa(tenantA, pessoaId);
    await recalcularNotasGuardadas(tenantA, { agora: new Date(Date.now() + DEZ_DIAS) });

    expect(await notaDe(humano(tenantA, donoA), pessoaId)).not.toBeNull();
    expect(await retratoDoQueNaoMuda(tenantA, pessoaId, conversaId)).toEqual(antes);
    expect(antes.conversa).toMatchObject({ modo_ia: 'autopilot', aguardando: null });
  });

  it('isolamento de tenant: a nota de um não aparece, nem é recalculada, pelo outro', async () => {
    const { pessoaId: doA } = await conversaDeCompra(tenantA);
    const { pessoaId: doB } = await conversaDeCompra(tenantB);

    await recalcularDaPessoa(tenantA, doA);
    await recalcularDaPessoa(tenantB, doB);

    expect((await linhasDeNota(tenantA)).map((linha) => linha.leadId)).toContain(doA);
    expect((await linhasDeNota(tenantA)).map((linha) => linha.leadId)).not.toContain(doB);
    expect((await linhasDeNota(tenantB)).map((linha) => linha.leadId)).not.toContain(doA);
    expect(await notaDe(humano(tenantB, donoB), doA)).toBeNull();

    const guardadoA = (await linhasDeNota(tenantA)).find((linha) => linha.leadId === doA);

    // Pesos do B não mexem no A: salvar no B recalcula só o B.
    await salvarConfiguracaoDaPontuacao(humano(tenantB, donoB), {
      ...(await configuracaoParaSalvar(tenantB)),
      pesos: { ...(await configuracaoParaSalvar(tenantB)).pesos, pediuOrcamento: B.PESO_ALTO },
    });

    await recalcularNotasGuardadas(tenantB);

    expect((await linhasDeNota(tenantA)).find((linha) => linha.leadId === doA)).toEqual(guardadoA);
    expect((await obterConfiguracaoDaPontuacao(tenantA)).fonte).toBe('padrao');
  });

  /** A configuração de hoje no formato do PUT. */
  const configuracaoParaSalvar = async (tenantId) => {
    const { ativo, pesos, faixas } = await obterConfiguracaoDaPontuacao(tenantId);

    return {
      ativo,
      pesos: JSON.parse(JSON.stringify(pesos)),
      faixas: JSON.parse(JSON.stringify(faixas)),
    };
  };

  it('a configuração: padrão com catálogo, só o dono grava, valida, versiona e detecta conflito', async () => {
    const inicial = await obterConfiguracaoDaPontuacao(tenantA);

    expect(inicial).toMatchObject({ ativo: true, fonte: expect.any(String) });
    expect(inicial.sinais.map((sinal) => sinal.chave)).toContain('pediuOrcamento');
    expect(inicial.padrao.faixas.map((faixa) => faixa.chave)).toEqual(['frio', 'morno', 'quente']);

    const corpo = await configuracaoParaSalvar(tenantA);

    corpo.pesos.perguntouPreco = B.PESO_NOVO;

    await expect(
      salvarConfiguracaoDaPontuacao(humano(tenantA, operadorA, ROLES.OPERADOR), corpo),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.FORBIDDEN });

    await expect(
      salvarConfiguracaoDaPontuacao(humano(tenantA, donoA), {
        ...corpo,
        pesos: { ...corpo.pesos, pediuOrcamento: B.PESO_ABSURDO },
      }),
    ).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      fields: { 'pesos.pediuOrcamento': [expect.any(String)] },
    });

    const salvo = await salvarConfiguracaoDaPontuacao(humano(tenantA, donoA), {
      ...corpo,
      versaoAtual: inicial.versao,
    });

    expect(salvo).toMatchObject({ fonte: 'tenant', versao: inicial.versao + 1 });
    expect(salvo.pesos.perguntouPreco).toBe(B.PESO_NOVO);

    await expect(
      salvarConfiguracaoDaPontuacao(humano(tenantA, donoA), {
        ...corpo,
        versaoAtual: inicial.versao,
      }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.CONFLICT });
  });

  it('mudar os pesos recalcula as notas guardadas (sem reler a conversa) e a prévia não grava', async () => {
    const { pessoaId } = await conversaDeCompra(tenantA);

    await recalcularDaPessoa(tenantA, pessoaId);

    const base = await notaDe(humano(tenantA, donoA), pessoaId);
    const corpo = await configuracaoParaSalvar(tenantA);

    corpo.pesos.pediuOrcamento = 0;
    corpo.pesos.pediuAgendamento = 0;
    corpo.pesos.perguntouPreco = 0;

    const versaoAntes = (await obterConfiguracaoDaPontuacao(tenantA)).versao;
    const previa = await preverConfiguracaoDaPontuacao(tenantA, corpo);

    expect(previa.total).toBeGreaterThanOrEqual(1);
    expect(previa.mudaram).toBeGreaterThanOrEqual(1);
    expect(previa.media.previa).toBeLessThan(previa.media.atual);
    expect(previa.porFaixa.map((faixa) => faixa.chave)).toEqual(['frio', 'morno', 'quente']);
    expect(previa.porFaixa.reduce((soma, faixa) => soma + faixa.previa, 0)).toBe(previa.total);
    expect((await obterConfiguracaoDaPontuacao(tenantA)).versao).toBe(versaoAntes);
    expect((await notaDe(humano(tenantA, donoA), pessoaId)).score).toBe(base.score);

    await expect(
      preverConfiguracaoDaPontuacao(tenantA, { ...corpo, faixas: [] }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.BAD_REQUEST });

    await salvarConfiguracaoDaPontuacao(humano(tenantA, donoA), corpo);

    await recalcularNotasGuardadas(tenantA);

    const depois = await notaDe(humano(tenantA, donoA), pessoaId);

    await vi.waitFor(async () => {
      expect((await notaDe(humano(tenantA, donoA), pessoaId)).score).toBeLessThan(base.score);
    });

    expect(depois.historico.length).toBeGreaterThanOrEqual(1);

    // Volta o padrão para os outros testes.
    const padrao = (await obterConfiguracaoDaPontuacao(tenantA)).padrao;

    await salvarConfiguracaoDaPontuacao(humano(tenantA, donoA), padrao);
    await recalcularNotasGuardadas(tenantA);
  });

  it('a passagem do tempo derruba a nota de quem parou de responder (varredura)', async () => {
    const { pessoaId } = await conversaDeCompra(tenantA);

    await recalcularDaPessoa(tenantA, pessoaId);

    const hoje = await notaDe(humano(tenantA, donoA), pessoaId);

    const { gravadas } = await varrerPontuacaoPeloTempo({ agora: new Date(Date.now() + DEZ_DIAS) });

    expect(gravadas).toBeGreaterThanOrEqual(1);

    const depois = await notaDe(humano(tenantA, donoA), pessoaId);

    expect(depois.score).toBeLessThan(hoje.score);
    expect(depois.tendencia).toBe('caiu');

    expect(depois.explicacao.find((linha) => linha.sinal === 'semResposta')).toMatchObject({
      rotulo: 'Sem resposta há 10 dias',
      pontos: B.PONTOS_SEM_RESPOSTA,
    });
  });

  it('desligada: não pontua; religar volta a valer', async () => {
    const { pessoaId } = await conversaDeCompra(tenantB);
    const corpo = await configuracaoParaSalvar(tenantB);

    await salvarConfiguracaoDaPontuacao(humano(tenantB, donoB), { ...corpo, ativo: false });

    expect(await recalcularDaPessoa(tenantB, pessoaId)).toEqual({
      resultado: 'ignorada',
      motivo: 'desligada',
    });

    expect(await notaDe(humano(tenantB, donoB), pessoaId)).toBeNull();

    await salvarConfiguracaoDaPontuacao(humano(tenantB, donoB), { ...corpo, ativo: true });

    expect(await recalcularDaPessoa(tenantB, pessoaId)).toMatchObject({ resultado: 'gravada' });
    expect(await notaDe(humano(tenantB, donoB), pessoaId)).not.toBeNull();
  });

  it('anonimizada: a nota some e a pessoa deixa de ser pontuada', async () => {
    const { pessoaId, conversaId, ultima } = await conversaDeCompra(tenantA);

    await recalcularDaPessoa(tenantA, pessoaId);
    expect(await notaDe(humano(tenantA, donoA), pessoaId)).not.toBeNull();

    await anonimizarLeadDoTitular(tenantA, pessoaId, donoA);

    expect((await linhasDeNota(tenantA)).map((linha) => linha.leadId)).not.toContain(pessoaId);
    expect(await notaDe(humano(tenantA, donoA), pessoaId)).toBeNull();

    expect(await recalcularDaPessoa(tenantA, pessoaId)).toEqual({
      resultado: 'ignorada',
      motivo: 'pessoa_anonimizada',
    });

    await publicarMensagemRecebida(tenantA, conversaId, ultima);

    const { falhas } = await processarEventosDaPontuacao();

    expect(falhas).toBe(0);
    expect((await linhasDeNota(tenantA)).map((linha) => linha.leadId)).not.toContain(pessoaId);
  });
});
