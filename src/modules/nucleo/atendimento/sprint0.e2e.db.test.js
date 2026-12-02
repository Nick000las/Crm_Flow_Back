import { Buffer } from 'node:buffer';
import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { MODULES } from '#api/modules.js';
import { processarPendencias } from '#core/anonimizacao/anonimizacao.js';
import { AUDITORIA_DA_ANONIMIZACAO } from '#core/anonimizacao/constants.js';
import { configurarArmazenamento } from '#core/armazenamento/armazenamento.js';
import { criarProvedorFalso } from '#core/armazenamento/testing/s3-falso.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { obterApiPublica, registrarModulos } from '#core/registry/modules.js';
import { TenantManagement } from '#core/tenant/management.js';
import { invalidarAcessoModulo } from '#core/tenant/module-access.js';
import { buscarUsuarioBot } from '#core/tenant/usuario-bot.js';
import { ACOES_CRM, CRM_FEATURES, MODULO_CRM } from '#modules/nucleo/crm/constants.js';
import {
  exigir,
  podeExecutar,
  salvarAcoesDoAssistente,
} from '#modules/nucleo/crm/services/acoes.service.js';
import {
  listarAtividades,
  listarTiposDeAtividade,
} from '#modules/nucleo/crm/services/atividades.service.js';
import { listarConfiguracaoCampos } from '#modules/nucleo/crm/services/configuracoes-campos.service.js';
import { anonimizarLeadDoTitular } from '#modules/nucleo/crm/services/lgpd.service.js';
import { salvarPermissoes } from '#modules/nucleo/crm/services/permissoes.service.js';
import { reconciliarTenant } from '#modules/nucleo/crm/services/reconcile.service.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import { assinar, carregarFixture, PHONE_NUMBER_ID, WA_ID } from './__fixtures__/index.js';
import {
  ANONIMIZACAO_DO_CONTATO,
  ATENDIMENTO_FEATURES,
  DEPENDENCIAS_DO_CRM,
  ESTADOS_DO_CANAL,
  MODULO_ATENDIMENTO,
  STATUS_DA_CONVERSA,
} from './constants.js';
import { cifrarTokenDoCanal } from './services/canal-token.service.js';
import { processarEntrada } from './services/entrada.service.js';
import { gerarRespostaIA } from './services/ia.service.js';
import { definirTetoDeIA, obterUsoMensal } from './services/uso-ia.service.js';

/**
 * Teste de ponta a ponta da Sprint 0 do bot (B9): um fluxo só, em ordem, num
 * tenant com CRM e atendimento. Do webhook assinado ao banco (C8), o bot
 * identificando e lendo a pessoa e registrando atividade pela API pública do
 * CRM (C2, C3), as ações proibidas ao bot, a anonimização do titular que chega
 * ao atendimento (C4) e a medição e o teto de IA (C6). A fila e o fetch são
 * falsos; o armazenamento usa o S3 falso do B5.
 *
 * GRAVA no banco de `DATABASE_URL` (tenant SMOKE, apagado no fim): só roda com
 * `CRM_DB_TESTS=1`.
 */

const filas = vi.hoisted(() => ({
  enfileirarEntradas: vi.fn(),
  enfileirarMidia: vi.fn(),
  encerrarFilas: vi.fn(),
}));

vi.mock('./adapters/filas.repository.js', () => filas);

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const NENHUMA = 0;
const UMA = 1;
const DUAS = 2;
const LIMITE_ALEATORIO = 1_000_000_000;
const TAMANHO_DA_CHAVE = 32;
const BYTE_DA_CHAVE = 5;
const CHAVE_DE_TESTE = Buffer.alloc(TAMANHO_DA_CHAVE, BYTE_DA_CHAVE).toString('base64');
const TOKEN_DO_CANAL = 'EAAG-token-de-teste-do-canal-0001';
const SEGREDO = 'segredo-do-app-de-teste';
const ROTA = '/webhooks/atendimento/whatsapp';
const PREFIXO_DO_DDI = '55';
const TAMANHO_DO_NUMERO_LOCAL = 5;
const LIMITE_DO_NUMERO_LOCAL = 100_000;
const DDD_E_PREFIXO = '119111';
const TEXTO_DA_FIXTURE = 'Olá, quero saber o preço';
const MODELO = 'gpt-4o-mini';
const CONFIG_DA_IA = {
  IA_BASE_URL: 'https://ia.teste.invalid/v1',
  IA_API_KEY: 'chave-de-ia-do-teste',
  IA_MODELO: MODELO,
};
const MENSAGENS_DA_IA = [{ role: 'user', content: 'Oi' }];
const MILHAO_DE_TOKENS = 1_000_000;
const CUSTO_DE_1M_DE_ENTRADA = 90;
const TETO_FOLGADO = 1_000;
const TETO_ABAIXO_DO_TOTAL = 50;
const NOME_DO_ASSISTENTE = 'Assistente';
const MOTIVO_DO_TETO = 'teto_mensal';
const AFETADOS_ESPERADOS = Object.freeze({
  conversas: UMA,
  conversasResolvidas: UMA,
  mensagens: DUAS,
  midias: NENHUMA,
  contatos: UMA,
});
const FLAGS_DO_ATENDIMENTO = [
  ATENDIMENTO_FEATURES.CANAL_WHATSAPP,
  ATENDIMENTO_FEATURES.MIDIA,
  ATENDIMENTO_FEATURES.IA,
];
// `crm.atividades` não está na lista do pedido, mas `registrarAtividade` a exige.
const FLAGS_DO_CRM = [DEPENDENCIAS_DO_CRM.FEATURE_ASSISTENTE, CRM_FEATURES.ATIVIDADES];

rodar('Sprint 0 do bot, ponta a ponta (B9) (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const { Response } = globalThis;
  const prisma = getAdminClient();
  const tenantId = randomUUID();
  const donoId = randomUUID();
  const masterId = randomUUID();
  const numeroDoCanal = `98${randomInt(LIMITE_ALEATORIO)}1`;
  const telefone = `${DDD_E_PREFIXO}${String(randomInt(LIMITE_DO_NUMERO_LOCAL)).padStart(TAMANHO_DO_NUMERO_LOCAL, '0')}`;
  const waId = `${PREFIXO_DO_DDI}${telefone}`;
  const provedor = criarProvedorFalso();
  let app;
  let botId = '';
  /** @type {import('#core/types/module.js').Ator} */
  let ator;
  /** @type {Record<string, (...args: any[]) => Promise<any>>} */
  let api;
  let pessoaId = '';
  let contatoId = '';
  let conversaId = '';
  let atividadeId = '';

  /** @param {string} sql @param {...unknown} params */
  const consultar = (sql, ...params) =>
    getTenantClient(tenantId, (tx) => tx.$queryRawUnsafe(sql, ...params));

  /** O corpo da fixture com o canal, o contato e o sufixo dos ids deste teste, e a assinatura. */
  function corpoAssinado(sufixo) {
    const texto = carregarFixture('texto')
      .corpo.toString('utf8')
      .replaceAll(PHONE_NUMBER_ID, numeroDoCanal)
      .replaceAll(WA_ID, waId)
      .replaceAll('FICTICIO', sufixo);
    const corpo = Buffer.from(texto, 'utf8');

    return {
      corpo,
      value: JSON.parse(texto).entry[0].changes[0].value,
      cabecalhos: {
        'content-type': 'application/json',
        'x-hub-signature-256': assinar(corpo, SEGREDO),
      },
    };
  }

  /** A entrega pela rota; devolve o `value` que foi para a fila. */
  async function entregarPelaRota(sufixo) {
    filas.enfileirarEntradas.mockClear();

    const { corpo, cabecalhos } = corpoAssinado(sufixo);
    const resposta = await app.inject({
      method: 'POST',
      url: ROTA,
      headers: cabecalhos,
      payload: corpo,
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.OK);
    expect(filas.enfileirarEntradas).toHaveBeenCalledTimes(UMA);

    return filas.enfileirarEntradas.mock.calls[NENHUMA][NENHUMA][NENHUMA];
  }

  const contato = async () =>
    (
      await consultar(
        `SELECT id::text, lead_id::text AS "leadId", identificador_externo AS "externo",
                nome_perfil AS "nomePerfil", chave_telefone AS "chave"
         FROM modulo_atendimento.contatos_canal WHERE identificador_externo = $1
            OR id = $2::uuid`,
        waId,
        contatoId || randomUUID(),
      )
    )[NENHUMA];

  const conversas = () =>
    consultar(
      `SELECT id::text, status, lead_id::text AS "leadId"
       FROM modulo_atendimento.conversas ORDER BY created_at`,
    );

  const mensagens = () =>
    consultar(
      `SELECT external_id, conteudo FROM modulo_atendimento.mensagens ORDER BY created_at, id`,
    );

  /** @param {string} chave */
  const idDoCampo = async (chave) =>
    /** @type {{ id: string }} */ (
      (await listarConfiguracaoCampos(tenantId)).find((item) => item.chave === chave)
    ).id;

  /** @param {string[]} acoes */
  const liberar = (acoes) =>
    salvarAcoesDoAssistente(tenantId, Object.fromEntries(acoes.map((acao) => [acao, true])));

  /** Campos que o BOT lê: só nome e telefone; o e-mail fica oculto. */
  async function liberarCamposDoBot() {
    const porId = {};

    for (const chave of ['nome', 'telefone']) {
      porId[await idDoCampo(chave)] = 'view';
    }

    await salvarPermissoes(tenantId, { BOT: porId });
  }

  const respostaDaIA = () =>
    new Response(
      JSON.stringify({
        choices: [{ message: { content: 'Resposta de teste' } }],
        usage: { prompt_tokens: MILHAO_DE_TOKENS, completion_tokens: NENHUMA },
      }),
      { status: HTTP_STATUS.OK, headers: { 'content-type': 'application/json' } },
    );

  beforeAll(async () => {
    vi.stubEnv('CANAL_TOKEN_KEY', CHAVE_DE_TESTE);

    for (const nivel of ['info', 'warn', 'error']) {
      vi.spyOn(console, nivel).mockImplementation(() => {});
    }

    registrarModulos(MODULES);
    configurarArmazenamento({ config: {}, provedor });
    api = /** @type {any} */ (obterApiPublica(MODULO_CRM));

    await prisma.tenant.create({
      data: {
        id: tenantId,
        nome: 'SMOKE sprint0 e2e',
        subdomain: `smoke-s0-${tenantId.slice(0, TAMANHO_SUFIXO)}`,
      },
    });

    for (const [id, role] of [
      [donoId, ROLES.DONO],
      [masterId, ROLES.MASTER],
    ]) {
      await prisma.usuario.create({
        data: {
          id,
          tenantId,
          nome: role,
          email: `smoke-${id}@smoke.test`,
          role,
          ativo: true,
        },
      });
    }

    await prisma.tenantModule.createMany({
      data: [
        { tenantId, moduleKey: MODULO_CRM },
        { tenantId, moduleKey: MODULO_ATENDIMENTO },
      ],
    });

    await invalidarAcessoModulo(tenantId);

    await TenantManagement.atualizarFeaturesTenant(tenantId, [
      ...FLAGS_DO_CRM,
      ...FLAGS_DO_ATENDIMENTO,
    ]);

    // O `reconciliar` cria o usuário bot, os funis e as listas.
    for (const modulo of MODULES.filter((item) => typeof item.reconciliar === 'function')) {
      await modulo.reconciliar?.(tenantId);
    }

    await reconciliarTenant(tenantId);
    botId = /** @type {string} */ (await buscarUsuarioBot(tenantId));
    expect(botId).toBeTruthy();
    ator = { tenantId, usuarioId: botId, papel: ROLES.BOT, origem: 'bot' };

    await prisma.$executeRaw`
      INSERT INTO modulo_atendimento.canais
        (tenant_id, tipo, nome, phone_number_id, estado, token_cifrado)
      VALUES (${tenantId}::uuid, 'whatsapp', 'Canal de teste', ${numeroDoCanal},
              ${ESTADOS_DO_CANAL.ATIVO}, ${cifrarTokenDoCanal(TOKEN_DO_CANAL)})
    `;

    app = await buildApp({
      config: loadEnv({
        NODE_ENV: 'test',
        JWT_SECRET: 'access-secret-with-at-least-32-characters',
        JWT_REFRESH_SECRET: 'refresh-secret-with-at-least-32-characters',
        WHATSAPP_APP_SECRET: SEGREDO,
        WHATSAPP_VERIFY_TOKEN: 'token-de-verificacao-de-teste',
      }),
      logger: false,
    });

    filas.enfileirarEntradas.mockResolvedValue(undefined);
    filas.enfileirarMidia.mockResolvedValue(undefined);
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    registrarModulos(MODULES);
    // As linhas com FK composta no tenant saem antes dele.
    await prisma.$executeRaw`DELETE FROM modulo_atendimento.uso_ia WHERE tenant_id = ${tenantId}::uuid`;
    await prisma.$executeRaw`DELETE FROM modulo_atendimento.mensagens WHERE tenant_id = ${tenantId}::uuid`;
    await prisma.$executeRaw`DELETE FROM modulo_atendimento.conversas WHERE tenant_id = ${tenantId}::uuid`;
    await prisma.$executeRaw`DELETE FROM modulo_atendimento.contatos_canal WHERE tenant_id = ${tenantId}::uuid`;
    await prisma.$executeRaw`DELETE FROM modulo_crm.crm_event WHERE tenant_id = ${tenantId}::uuid`;
    await prisma.$executeRaw`DELETE FROM modulo_crm.leads WHERE tenant_id = ${tenantId}::uuid`;
    await prisma.tenant.deleteMany({ where: { id: tenantId } });

    const restantes = await prisma.tenant.count({ where: { id: tenantId } });

    await app?.close();
    await encerrarCache();
    expect(restantes).toBe(NENHUMA);
  });

  it('1. o webhook assinado grava mensagem, contato e conversa; repetir não duplica', async () => {
    const value = await entregarPelaRota('E2E');

    expect(await processarEntrada(value)).toMatchObject({ gravadas: UMA, repetidas: NENHUMA });

    const gravadas = await mensagens();

    expect(gravadas).toEqual([
      { external_id: value.messages[NENHUMA].id, conteudo: TEXTO_DA_FIXTURE },
    ]);

    const salvo = await contato();

    contatoId = salvo.id;
    expect(salvo).toMatchObject({ leadId: null, nomePerfil: expect.any(String) });

    const [conversa] = await conversas();

    conversaId = conversa.id;
    expect(conversa).toMatchObject({ status: STATUS_DA_CONVERSA.ABERTA, leadId: null });

    // A mesma entrega de novo, pela rota e pela fila: nada duplica.
    const repetido = await entregarPelaRota('E2E');

    expect(await processarEntrada(repetido)).toMatchObject({ gravadas: NENHUMA, repetidas: UMA });
    expect(await mensagens()).toHaveLength(UMA);
    expect(await conversas()).toHaveLength(UMA);
  });

  it('2. o bot cria a pessoa pelo telefone, lê só o liberado e a próxima mensagem liga o contato', async () => {
    // Default-deny: sem as ações, nem criar nem ler.
    await expect(
      api.identificarOuCriarPessoa(ator, { canal: 'whatsapp', telefone: waId }),
    ).rejects.toMatchObject({
      statusCode: HTTP_STATUS.FORBIDDEN,
      details: { acao: ACOES_CRM.PESSOA_CRIAR },
    });

    await liberar([ACOES_CRM.PESSOA_CRIAR, ACOES_CRM.PESSOA_LER, ACOES_CRM.ATIVIDADE_CRIAR]);
    await liberarCamposDoBot();

    const criada = await api.identificarOuCriarPessoa(ator, { canal: 'whatsapp', telefone: waId });

    expect(criada).toEqual({ pessoaId: expect.any(String), criada: true });
    pessoaId = criada.pessoaId;

    const [lead] = await prisma.$queryRaw`
      SELECT telefone, origem_registro FROM modulo_crm.leads WHERE id = ${pessoaId}::uuid
    `;

    expect(lead).toMatchObject({ telefone, origem_registro: 'whatsapp' });

    const contexto = await api.lerContextoPessoa(ator, pessoaId);

    expect(contexto.campos).toMatchObject({ telefone });
    expect(Object.keys(contexto.campos).sort()).toEqual(['nome', 'telefone']);
    expect(contexto.campos).not.toHaveProperty('email');

    const filtrado = await api.lerContextoPessoa(ator, pessoaId, { campos: ['telefone', 'email'] });

    expect(filtrado.campos).toEqual({ telefone });

    // Antes de uma mensagem nova, a conversa e o contato seguem sem pessoa.
    expect((await contato()).leadId).toBeNull();

    const nova = await entregarPelaRota('E2E2');

    expect(await processarEntrada(nova)).toMatchObject({ gravadas: UMA });
    expect((await contato()).leadId).toBe(pessoaId);

    const todas = await conversas();

    expect(todas).toHaveLength(UMA);
    expect(todas[NENHUMA]).toMatchObject({ id: conversaId, leadId: pessoaId });
  });

  it('3. o bot registra a atividade: autor é o usuário bot, a leitura mostra "Assistente"', async () => {
    const [tipo] = await listarTiposDeAtividade(tenantId);
    const atividade = await api.registrarAtividade(ator, pessoaId, {
      tipoKey: tipo.key,
      titulo: 'Conversa no WhatsApp',
      concluida: true,
    });

    atividadeId = atividade.id;
    expect(atividade.autor).toEqual({ id: botId, nome: NOME_DO_ASSISTENTE, papel: ROLES.BOT });

    const [linha] = await prisma.$queryRaw`
      SELECT autor_id::text AS autor FROM modulo_crm.crm_activity
      WHERE id = ${atividadeId}::uuid AND tenant_id = ${tenantId}::uuid
    `;

    expect(linha.autor).toBe(botId);

    const lidas = await listarAtividades(tenantId, pessoaId);

    expect(lidas.find((item) => item.id === atividadeId)?.autor).toMatchObject({
      nome: NOME_DO_ASSISTENTE,
    });
  });

  it('4. arquivar e excluir são negados ao bot: o 403 lista a ação', async () => {
    // Mesmo com linha liberada no banco, as ações proibidas seguem negadas.
    await prisma.$executeRaw`
      INSERT INTO modulo_crm.crm_acao_permissao (tenant_id, papel, acao, permitido)
      VALUES (${tenantId}::uuid, ${ROLES.BOT}, ${ACOES_CRM.PESSOA_ARQUIVAR}, true),
             (${tenantId}::uuid, ${ROLES.BOT}, ${ACOES_CRM.PESSOA_EXCLUIR}, true)
      ON CONFLICT DO NOTHING
    `;

    await encerrarCache();

    for (const acao of [ACOES_CRM.PESSOA_ARQUIVAR, ACOES_CRM.PESSOA_EXCLUIR]) {
      expect(await podeExecutar(ator, acao)).toBe(false);

      await expect(exigir(ator, acao)).rejects.toMatchObject({
        statusCode: HTTP_STATUS.FORBIDDEN,
        details: { acao },
      });
    }
  });

  it('5. anonimizar a pessoa e rodar o job limpa a conversa, resolve, neutraliza o contato e audita', async () => {
    await anonimizarLeadDoTitular(tenantId, pessoaId, donoId);

    const [pendente] = await prisma.$queryRaw`
      SELECT concluida_em FROM public.anonimizacao_pendente
      WHERE tenant_id = ${tenantId}::uuid AND pessoa_id = ${pessoaId}::uuid
    `;

    expect(pendente.concluida_em).toBeNull();

    expect(await processarPendencias({ tenantIds: [tenantId] })).toMatchObject({
      concluidas: UMA,
      falhas: [],
    });

    const linhas = await mensagens();

    expect(linhas).toHaveLength(DUAS);

    for (const linha of linhas) {
      expect(linha.conteudo).toBeNull();
    }

    const [conversa] = await conversas();

    expect(conversa.status).toBe(STATUS_DA_CONVERSA.RESOLVIDA);

    const neutro = await contato();

    expect(neutro).toMatchObject({
      id: contatoId,
      externo: `${ANONIMIZACAO_DO_CONTATO.PREFIXO}${contatoId}`,
      nomePerfil: null,
      chave: null,
    });

    const [concluida] = await prisma.$queryRaw`
      SELECT concluida_em FROM public.anonimizacao_pendente
      WHERE tenant_id = ${tenantId}::uuid AND pessoa_id = ${pessoaId}::uuid
    `;

    expect(concluida.concluida_em).not.toBeNull();

    const auditorias = await prisma.$queryRaw`
      SELECT entidade, detalhes FROM audit_log
      WHERE tenant_id = ${tenantId}::uuid AND acao = ${AUDITORIA_DA_ANONIMIZACAO.ACAO}
        AND entidade_id = ${pessoaId}::uuid
    `;

    expect(auditorias).toHaveLength(UMA);
    expect(auditorias[NENHUMA]).toMatchObject({ entidade: MODULO_ATENDIMENTO });
    expect(auditorias[NENHUMA].detalhes.afetados).toEqual(AFETADOS_ESPERADOS);
  });

  it('6. IA: a chamada registra uma linha; com o teto abaixo do total, a seguinte é barrada sem fetch', async () => {
    await definirTetoDeIA({ tenantId, tetoCentavos: TETO_FOLGADO, usuarioId: masterId });

    const falso = vi.fn(async () => respostaDaIA());

    vi.stubGlobal('fetch', falso);

    const resposta = await gerarRespostaIA(
      { tenantId, mensagens: MENSAGENS_DA_IA },
      { config: CONFIG_DA_IA },
    );

    expect(resposta).toMatchObject({ semIA: false, custoCentavos: CUSTO_DE_1M_DE_ENTRADA });
    expect(falso).toHaveBeenCalledTimes(UMA);

    const [{ total }] = await consultar(
      'SELECT count(*)::int AS total FROM modulo_atendimento.uso_ia',
    );

    expect(total).toBe(UMA);
    expect((await obterUsoMensal(tenantId)).totalCentavos).toBe(CUSTO_DE_1M_DE_ENTRADA);

    await definirTetoDeIA({ tenantId, tetoCentavos: TETO_ABAIXO_DO_TOTAL, usuarioId: masterId });
    falso.mockClear();

    expect(
      await gerarRespostaIA({ tenantId, mensagens: MENSAGENS_DA_IA }, { config: CONFIG_DA_IA }),
    ).toEqual({ semIA: true, motivo: MOTIVO_DO_TETO });

    expect(falso).not.toHaveBeenCalled();

    const [{ depois }] = await consultar(
      'SELECT count(*)::int AS depois FROM modulo_atendimento.uso_ia',
    );

    expect(depois).toBe(UMA);
  });
});
