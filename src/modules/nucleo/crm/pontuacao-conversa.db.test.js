import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MODULES } from '#api/modules.js';
import { encerrarCache } from '#core/cache/cache.js';
import { salvarConfiguracao } from '#core/configuracao-tenant/configuracao-tenant.service.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { obterApiPublica, registrarModulos } from '#core/registry/modules.js';
import { TenantManagement } from '#core/tenant/management.js';
import { buscarUsuarioBot } from '#core/tenant/usuario-bot.js';
import { PADRAO_GENERICO } from '#modules/nucleo/atendimento/pontuacao/configuracao.js';
import { CHAVE_DA_PONTUACAO } from '#modules/nucleo/atendimento/pontuacao/constants.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import { CRM_FEATURES, MODULO_CRM, PONTUACAO_DA_CONVERSA } from './constants.js';
import { listarOportunidadesDaListaQuerySchema } from './schemas/lista-oportunidades.schema.js';
import { anonimizarLeadDoTitular } from './services/lgpd.service.js';
import { listarOportunidades } from './services/lista-oportunidades.service.js';
import { reconciliarTenant } from './services/reconcile.service.js';
import { NOTAS as N } from './services/testes/constants.js';

/**
 * S2-E06 (VEN-02, C3 v3) contra o Postgres: a nota da pessoa pela conversa guardada no CRM. Grava
 * (só o BOT), lê com a faixa do tenant, tendência e histórico limitado, isolamento de tenant (RLS),
 * visibilidade, a coluna e o filtro da lista de Negócios e o apagar na anonimização.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com `CRM_DB_TESTS=1`.
 * Exige as migrations até a 0176.
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 180_000;
const TAMANHO_SUFIXO = 8;
const LIMITE_ALEATORIO = 1_000_000_000;
const NOTAS_DO_HISTORICO = PONTUACAO_DA_CONVERSA.HISTORICO + N.NOTAS_EXTRAS;
const DIGITOS = 8;

rodar('pontuação do lead pela conversa (S2-E06) no banco', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const donoA = randomUUID();
  const donoB = randomUUID();
  /** @type {Record<string, (...args: any[]) => Promise<any>>} */
  let api;
  /** @type {Record<string, import('#core/types/module.js').Ator>} */
  const bots = {};

  const humano = (tenantId, usuarioId, papel = ROLES.DONO) => ({
    tenantId,
    usuarioId,
    papel,
    origem: 'usuario',
  });

  const telefone = () =>
    `+55119${String(randomInt(LIMITE_ALEATORIO)).slice(0, DIGITOS).padStart(DIGITOS, '0')}`;

  const novaPessoa = async (tenantId, nome = 'Joana') =>
    (
      await api.identificarOuCriarPessoa(bots[tenantId], {
        canal: 'whatsapp',
        telefone: telefone(),
        nome,
      })
    ).pessoaId;

  const nota = (score, extras = {}) => ({
    score,
    sinais: { versao: 1, perguntouPreco: true },
    explicacao: [
      { sinal: 'pediuOrcamento', rotulo: 'Pediu orçamento', pontos: N.PONTOS_DO_ORCAMENTO },
    ],
    ...extras,
  });

  const linhas = (tenantId, pessoaId) =>
    getTenantClient(
      tenantId,
      (tx) => tx.$queryRaw`
        SELECT count(*)::int AS total FROM modulo_crm.lead_pontuacao_conversa
        WHERE tenant_id = ${tenantId}::uuid AND lead_id = ${pessoaId}::uuid`,
    ).then((resultado) => resultado[0].total);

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

      await reconciliarTenant(id);
      await TenantManagement.atualizarFeaturesTenant(id, [CRM_FEATURES.ASSISTENTE]);

      bots[id] = {
        tenantId: id,
        usuarioId: /** @type {string} */ (await buscarUsuarioBot(id)),
        papel: ROLES.BOT,
        origem: 'bot',
      };
    }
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

  it('grava, lê com a faixa padrão e a explicação, e repetir não muda nada (idempotente)', async () => {
    const pessoaId = await novaPessoa(tenantA);

    expect(await api.lerScoreDoLead(humano(tenantA, donoA), { pessoaId })).toBeNull();

    expect(await api.gravarScoreDoLead(bots[tenantA], pessoaId, nota(N.QUENTE))).toEqual({
      gravada: true,
    });

    const lida = await api.lerScoreDoLead(humano(tenantA, donoA), { pessoaId });

    expect(lida).toMatchObject({
      leadId: pessoaId,
      score: N.QUENTE,
      faixa: { chave: 'quente', rotulo: 'Quente' },
      tendencia: null,
    });

    expect(lida.explicacao).toEqual([
      { sinal: 'pediuOrcamento', rotulo: 'Pediu orçamento', pontos: N.PONTOS_DO_ORCAMENTO },
    ]);

    expect(lida.historico).toHaveLength(1);

    expect(await api.gravarScoreDoLead(bots[tenantA], pessoaId, nota(N.QUENTE))).toEqual({
      gravada: false,
    });

    expect((await api.lerScoreDoLead(humano(tenantA, donoA), { pessoaId })).historico).toHaveLength(
      1,
    );
  });

  it('a oportunidade vale pela pessoa dela; histórico limitado e tendência', async () => {
    const pessoaId = await novaPessoa(tenantA);
    const [{ id: oportunidadeId }] = await prisma.$queryRaw`
      SELECT id::text FROM modulo_crm.crm_deal
      WHERE tenant_id = ${tenantA}::uuid AND lead_id = ${pessoaId}::uuid LIMIT 1`;

    for (let valor = 0; valor < NOTAS_DO_HISTORICO; valor += 1) {
      await api.gravarScoreDoLead(bots[tenantA], pessoaId, nota(valor * N.PASSO));
    }

    const lida = await api.lerScoreDoLead(humano(tenantA, donoA), { oportunidadeId });

    expect(lida.leadId).toBe(pessoaId);
    expect(lida.historico).toHaveLength(PONTUACAO_DA_CONVERSA.HISTORICO);
    expect(lida.historico.at(-1).score).toBe(lida.score);
    expect(lida.tendencia).toBe('estavel');

    await api.gravarScoreDoLead(bots[tenantA], pessoaId, nota(N.MUITO_QUENTE));

    expect((await api.lerScoreDoLead(humano(tenantA, donoA), { pessoaId })).tendencia).toBe(
      'subiu',
    );

    await api.gravarScoreDoLead(bots[tenantA], pessoaId, nota(N.FRIA));
    expect((await api.lerScoreDoLead(humano(tenantA, donoA), { pessoaId })).tendencia).toBe('caiu');
  });

  it('só o BOT grava; nota fora de 0 a 100 e retrato enorme são recusados', async () => {
    const pessoaId = await novaPessoa(tenantA);

    await expect(
      api.gravarScoreDoLead(humano(tenantA, donoA), pessoaId, nota(N.MEIA)),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.FORBIDDEN });

    await expect(
      api.gravarScoreDoLead(bots[tenantA], pessoaId, nota(N.ACIMA_DO_LIMITE)),
    ).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
    });

    await expect(api.gravarScoreDoLead(bots[tenantA], pessoaId, nota(-1))).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
    });

    await expect(
      api.gravarScoreDoLead(
        bots[tenantA],
        pessoaId,
        nota(N.MEIA, { sinais: { texto: 'x'.repeat(N.TEXTO_ENORME) } }),
      ),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.BAD_REQUEST });

    expect(await linhas(tenantA, pessoaId)).toBe(0);
  });

  it('isolamento de tenant: o outro tenant não lê, não grava e a RLS esconde a linha', async () => {
    const pessoaId = await novaPessoa(tenantA);

    await api.gravarScoreDoLead(bots[tenantA], pessoaId, nota(N.ALTA));

    // Pessoa de outro tenant: a RLS a esconde, então não há nota (nada vaza, nem a existência).
    expect(await api.lerScoreDoLead(humano(tenantB, donoB), { pessoaId })).toBeNull();

    await expect(
      api.gravarScoreDoLead(bots[tenantB], pessoaId, nota(N.ALTA)),
    ).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });

    expect(await linhas(tenantB, pessoaId)).toBe(0);
    expect(await api.lerScoresDosLeads(humano(tenantB, donoB), [pessoaId])).toEqual({});
    expect(await linhas(tenantA, pessoaId)).toBe(1);
  });

  it('arquivada não recebe nota (409); lote devolve só quem tem nota', async () => {
    const arquivada = await novaPessoa(tenantA);
    const comNota = await novaPessoa(tenantA);
    const semNota = await novaPessoa(tenantA);

    await api.gravarScoreDoLead(bots[tenantA], comNota, nota(N.MORNA));

    await prisma.$executeRaw`
      UPDATE modulo_crm.leads SET archived_at = now()
      WHERE tenant_id = ${tenantA}::uuid AND id = ${arquivada}::uuid`;

    await expect(
      api.gravarScoreDoLead(bots[tenantA], arquivada, nota(N.MORNA)),
    ).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
    });

    const lote = await api.lerScoresDosLeads(humano(tenantA, donoA), [comNota, semNota, arquivada]);

    expect(Object.keys(lote)).toEqual([comNota]);
    expect(lote[comNota]).toMatchObject({ score: N.MORNA, faixa: { chave: 'morno' } });
  });

  it('a lista de Negócios traz a nota, filtra pela faixa do tenant e ordena', async () => {
    const fria = await novaPessoa(tenantB, 'Fria');
    const quente = await novaPessoa(tenantB, 'Quente');
    const sem = await novaPessoa(tenantB, 'Sem nota');

    await api.gravarScoreDoLead(bots[tenantB], fria, nota(N.FRIA));
    await api.gravarScoreDoLead(bots[tenantB], quente, nota(N.MUITO_QUENTE));

    const consulta = (extra) =>
      listarOportunidadesDaListaQuerySchema.parse({ tamanho: N.CEM, ...extra });
    const lista = await listarOportunidades(tenantB, consulta({}), { papel: ROLES.DONO });
    const doLead = (itens, leadId) => itens.find((item) => item.leadId === leadId);

    expect(doLead(lista.itens, quente).pontuacao).toMatchObject({
      score: N.MUITO_QUENTE,
      faixa: { chave: 'quente' },
    });

    expect(doLead(lista.itens, sem).pontuacao).toBeNull();

    const soQuentes = await listarOportunidades(tenantB, consulta({ faixaPontuacao: 'quente' }), {
      papel: ROLES.DONO,
    });

    expect(soQuentes.itens.map((item) => item.leadId)).toEqual([quente]);
    expect(soQuentes.total).toBe(1);

    const decrescente = await listarOportunidades(
      tenantB,
      consulta({ ordem: 'pontuacao', direcao: 'desc' }),
      { papel: ROLES.DONO },
    );

    expect(decrescente.itens.map((item) => item.leadId).slice(0, N.PASSO)).toEqual([quente, fria]);

    await expect(
      listarOportunidades(tenantB, consulta({ faixaPontuacao: 'inexistente' }), {
        papel: ROLES.DONO,
      }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.BAD_REQUEST });
  });

  it('as faixas e o liga/desliga vêm da configuração do tenant', async () => {
    const pessoaId = await novaPessoa(tenantB, 'Configurada');

    await api.gravarScoreDoLead(bots[tenantB], pessoaId, nota(N.MEIA));

    const faixas = [
      { chave: 'gelado', rotulo: 'Gelado', minimo: 0, cor: 'azul' },
      { chave: 'pronto', rotulo: 'Pronto', minimo: N.PONTO_DE_CORTE, cor: 'verde' },
    ];

    await salvarConfiguracao(
      tenantB,
      CHAVE_DA_PONTUACAO,
      { ...PADRAO_GENERICO, faixas },
      humano(tenantB, donoB),
    );

    expect((await api.lerScoreDoLead(humano(tenantB, donoB), { pessoaId })).faixa).toEqual({
      chave: 'pronto',
      rotulo: 'Pronto',
      cor: 'verde',
    });

    await salvarConfiguracao(
      tenantB,
      CHAVE_DA_PONTUACAO,
      { ...PADRAO_GENERICO, ativo: false },
      humano(tenantB, donoB),
    );

    expect(await api.lerScoreDoLead(humano(tenantB, donoB), { pessoaId })).toBeNull();
    expect(await api.lerScoresDosLeads(humano(tenantB, donoB), [pessoaId])).toEqual({});
  });

  it('anonimizar a pessoa apaga a nota (e a leitura devolve nada)', async () => {
    const pessoaId = await novaPessoa(tenantA, 'Titular');

    await api.gravarScoreDoLead(bots[tenantA], pessoaId, nota(N.SESSENTA));
    expect(await linhas(tenantA, pessoaId)).toBe(1);

    await anonimizarLeadDoTitular(tenantA, pessoaId, donoA);

    expect(await linhas(tenantA, pessoaId)).toBe(0);
    expect(await api.lerScoreDoLead(humano(tenantA, donoA), { pessoaId })).toBeNull();

    await expect(
      api.gravarScoreDoLead(bots[tenantA], pessoaId, nota(N.SESSENTA)),
    ).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
    });
  });

  it('a página do recálculo anda por id e não traz anonimizada', async () => {
    const pagina = await api.listarSinaisParaRecalculo(bots[tenantA], {
      limite: N.LIMITE_DA_PAGINA,
    });

    expect(pagina.itens.length).toBeLessThanOrEqual(N.LIMITE_DA_PAGINA);
    expect(pagina.itens.every((item) => item.sinais.versao === 1)).toBe(true);

    await expect(api.listarSinaisParaRecalculo(humano(tenantA, donoA), {})).rejects.toMatchObject({
      statusCode: HTTP_STATUS.FORBIDDEN,
    });
  });
});
