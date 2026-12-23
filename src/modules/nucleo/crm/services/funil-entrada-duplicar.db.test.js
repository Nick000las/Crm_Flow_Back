import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MODULES } from '#api/modules.js';
import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { obterApiPublica, registrarModulos } from '#core/registry/modules.js';
import { TenantManagement } from '#core/tenant/management.js';
import { buscarUsuarioBot } from '#core/tenant/usuario-bot.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import { buscarStatusDoPipeline } from '../adapters/crm-options.repository.js';
import { buscarPipelines } from '../adapters/crm-pipelines.repository.js';
import {
  ACOES_CRM,
  CATEGORIAS_STATUS,
  CRM_FEATURES,
  MODULO_CRM,
  ORIGENS_REGISTRO,
  PIPELINES,
  TIPOS_PIPELINE,
} from '../constants.js';
import { salvarAcoesDoAssistente } from './acoes.service.js';
import { listarConfiguracaoCampos } from './configuracoes-campos.service.js';
import { salvarDestinoDaOportunidade } from './destino-oportunidade.service.js';
import { registrarNovoLead } from './leads.service.js';
import { salvarPermissoes } from './permissoes.service.js';
import {
  atualizarPipeline,
  atualizarStatus,
  criarPipeline,
  criarStatus,
  duplicarPipeline,
  excluirStatus,
  reordenarStatus,
} from './pipelines.service.js';
import { reconciliarTenant } from './reconcile.service.js';

/**
 * S2-018 (duplicar funil), S2-016 (etapa Entrada) e a unicidade da origem da automação (S2-011)
 * contra o Postgres: a migration 0108, o limite com trava, as chaves de etapa e onde nasce cada
 * oportunidade.
 *
 * GRAVA no banco de `DATABASE_URL` (tenant SMOKE, apagado no fim): só roda com `CRM_DB_TESTS=1`.
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const DONO = { papel: ROLES.DONO };
const ACAO = 'lead_qualificado';
const CHAMADAS_EM_PARALELO = 6;

rodar('duplicar funil e etapa Entrada no banco (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantId = randomUUID();
  const donoId = randomUUID();
  const ator = { usuarioId: donoId, papel: ROLES.DONO };
  /** @type {import('#core/types/module.js').Ator} */
  let atorBot;
  /** @type {Record<string, (...args: any[]) => Promise<any>>} */
  let api;
  let vendasId = '';
  let posVendaId = '';
  let recompraId = '';

  const etapasDe = (pipelineId) => buscarStatusDoPipeline(tenantId, pipelineId);
  const statusDoDeal = async (leadId) => {
    const [linha] = await prisma.$queryRaw`
      SELECT status FROM modulo_crm.crm_deal
      WHERE tenant_id = ${tenantId}::uuid AND lead_id = ${leadId}::uuid`;

    return linha?.status;
  };
  const pessoa = async (nome, origem) =>
    (
      await registrarNovoLead(tenantId, { nome, email: `${randomUUID()}@smoke.test` }, donoId, {
        ...DONO,
        origem,
      })
    ).id;

  beforeAll(async () => {
    registrarModulos(MODULES);
    api = /** @type {any} */ (obterApiPublica(MODULO_CRM));

    await prisma.tenant.create({
      data: {
        id: tenantId,
        nome: 'SMOKE funil entrada',
        subdomain: `smoke-fe-${tenantId.slice(0, TAMANHO_SUFIXO)}`,
      },
    });

    await prisma.usuario.create({
      data: {
        id: donoId,
        tenantId,
        nome: 'Dono',
        email: `${donoId}@smoke.test`,
        role: ROLES.DONO,
        ativo: true,
      },
    });

    await prisma.tenantModule.create({ data: { tenantId, moduleKey: MODULO_CRM } });
    await reconciliarTenant(tenantId);
    await TenantManagement.atualizarFeaturesTenant(tenantId, [CRM_FEATURES.ASSISTENTE]);

    const botId = /** @type {string} */ (await buscarUsuarioBot(tenantId));

    atorBot = { tenantId, usuarioId: botId, papel: ROLES.BOT, origem: 'bot' };

    await salvarAcoesDoAssistente(tenantId, {
      [ACOES_CRM.OPORTUNIDADE_CRIAR]: true,
      [ACOES_CRM.OPORTUNIDADE_MOVER]: true,
    });

    const campos = await listarConfiguracaoCampos(tenantId);
    const porId = {};

    for (const chave of ['nome', 'status', 'valor']) {
      const campo = campos.find((item) => item.chave === chave);

      if (campo) {
        porId[campo.id] = 'edit';
      }
    }

    await salvarPermissoes(tenantId, { BOT: porId });

    const pipelines = await buscarPipelines(tenantId);

    vendasId = pipelines.find((pipeline) => pipeline.padrao).id;
    posVendaId = pipelines.find((pipeline) => pipeline.tipo === TIPOS_PIPELINE.ATENDIMENTO).id;

    recompraId = (await criarPipeline(tenantId, { nome: 'Recompra', tipo: TIPOS_PIPELINE.VENDAS }))
      .id;
  });

  afterAll(async () => {
    await prisma.$executeRaw`DELETE FROM modulo_crm.crm_deal WHERE tenant_id = ${tenantId}::uuid`;
    await prisma.$executeRaw`DELETE FROM modulo_crm.leads WHERE tenant_id = ${tenantId}::uuid`;
    await prisma.$executeRaw`DELETE FROM modulo_crm.crm_event WHERE tenant_id = ${tenantId}::uuid`;
    await prisma.tenant.deleteMany({ where: { id: tenantId } });
    await encerrarCache();
  });

  describe('duplicar (S2-018)', () => {
    it('copia etapas, ordem, probabilidade, dias e visibilidade com chaves que não repetem as de outro funil', async () => {
      await atualizarPipeline(tenantId, recompraId, { visivelOperador: false }, ator);

      const copia = await duplicarPipeline(tenantId, recompraId);
      const original = await etapasDe(recompraId);
      const copiadas = await etapasDe(copia.id);

      expect(copia).toMatchObject({
        nome: 'Recompra (cópia)',
        tipo: TIPOS_PIPELINE.VENDAS,
        ativo: true,
        padrao: false,
        visivelOperador: false,
      });

      expect(copiadas.map((etapa) => etapa.label)).toEqual(original.map((etapa) => etapa.label));

      expect(copiadas.map((etapa) => etapa.category)).toEqual(
        original.map((etapa) => etapa.category),
      );

      expect(copiadas.map((etapa) => etapa.probabilidadePadrao)).toEqual(
        original.map((etapa) => etapa.probabilidadePadrao),
      );

      expect(copiadas.map((etapa) => etapa.staleDays)).toEqual(
        original.map((etapa) => etapa.staleDays),
      );

      const chavesOriginais = new Set(original.map((etapa) => etapa.key));

      expect(copiadas.some((etapa) => chavesOriginais.has(etapa.key))).toBe(false);
    });

    it('Pós-venda: a cópia leva a automação desligada, com a etapa inicial mapeada; o nome "(cópia)"', async () => {
      const copia = await duplicarPipeline(tenantId, posVendaId);
      const etapas = await etapasDe(copia.id);

      expect(copia.nome).toBe('Pós-venda (cópia)');
      expect(copia.automacao).toMatchObject({ ativa: false });
      expect(copia.automacao.origemId).toBe(vendasId);
      expect(etapas.map((etapa) => etapa.key)).toContain(copia.automacao.statusInicial);
      expect(copia.automacao.statusInicial).not.toBe('aguardando');
    });

    it('limite: pedidos simultâneos além do limite não passam juntos', async () => {
      const resultados = await Promise.allSettled(
        Array.from({ length: CHAMADAS_EM_PARALELO }, () => duplicarPipeline(tenantId, vendasId)),
      );
      const recusados = resultados.filter((resultado) => resultado.status === 'rejected');

      expect(await buscarPipelines(tenantId)).toHaveLength(PIPELINES.LIMITE_POR_TENANT);
      expect(recusados.length).toBeGreaterThan(0);

      expect(recusados[0].reason).toMatchObject({
        statusCode: HTTP_STATUS.BAD_REQUEST,
        message: expect.stringContaining('limite desta empresa'),
      });
    });

    it('funil inexistente: 404', async () => {
      await expect(duplicarPipeline(tenantId, randomUUID())).rejects.toMatchObject({
        statusCode: HTTP_STATUS.NOT_FOUND,
      });
    });
  });

  describe('origem da automação sem concorrente (S2-011)', () => {
    it('dois Pós-venda ligados para a mesma origem: 400 que ensina; desligando um, o outro liga', async () => {
      const copia = (await buscarPipelines(tenantId)).find(
        (item) => item.nome === 'Pós-venda (cópia)',
      );

      await expect(
        atualizarPipeline(tenantId, copia.id, { automacao: { ativa: true } }, ator),
      ).rejects.toMatchObject({
        statusCode: HTTP_STATUS.BAD_REQUEST,
        message: expect.stringContaining('já cria um negócio ao ganhar'),
      });

      await atualizarPipeline(tenantId, posVendaId, { automacao: { ativa: false } }, ator);

      await expect(
        atualizarPipeline(tenantId, copia.id, { automacao: { ativa: true } }, ator),
      ).resolves.toMatchObject({ automacao: { ativa: true } });

      await atualizarPipeline(tenantId, copia.id, { automacao: { ativa: false } }, ator);
      await atualizarPipeline(tenantId, posVendaId, { automacao: { ativa: true } }, ator);
    });
  });

  describe('etapa Entrada (S2-016)', () => {
    it('ligar cria a etapa Entrada aberta, a primeira', async () => {
      const ligado = await atualizarPipeline(tenantId, vendasId, { entradaAtiva: true }, ator);

      expect(ligado.entrada).toEqual({ ativa: true, key: 'entrada' });

      const etapas = await etapasDe(vendasId);

      expect(etapas[0]).toMatchObject({
        key: 'entrada',
        label: 'Entrada',
        category: CATEGORIAS_STATUS.ABERTO,
        ativo: true,
      });

      expect(etapas.filter((etapa) => etapa.key === 'entrada')).toHaveLength(1);
    });

    it('a Entrada não se desativa nem exclui pelas rotas de etapa; renomear pode', async () => {
      const [entrada] = await etapasDe(vendasId);

      await expect(
        atualizarStatus(tenantId, vendasId, entrada.id, { ativo: false }),
      ).rejects.toMatchObject({ statusCode: HTTP_STATUS.CONFLICT });

      await expect(excluirStatus(tenantId, vendasId, entrada.id)).rejects.toMatchObject({
        statusCode: HTTP_STATUS.CONFLICT,
      });

      await expect(
        atualizarStatus(tenantId, vendasId, entrada.id, { label: 'Triagem' }),
      ).resolves.toMatchObject({ label: 'Triagem' });
    });

    it('reordenar sem mandar a Entrada mantém a Entrada na frente', async () => {
      const etapas = await etapasDe(vendasId);
      const semEntrada = etapas.filter((etapa) => etapa.key !== 'entrada').map((etapa) => etapa.id);

      await reordenarStatus(tenantId, vendasId, semEntrada);

      expect((await etapasDe(vendasId))[0].key).toBe('entrada');
    });

    it('WhatsApp e API nascem na Entrada; manual nasce na primeira etapa comum', async () => {
      const doWhatsapp = await pessoa('Via WhatsApp', ORIGENS_REGISTRO.WHATSAPP);
      const doApi = await pessoa('Via API', ORIGENS_REGISTRO.API);
      const manual = await pessoa('Manual', ORIGENS_REGISTRO.MANUAL);

      expect(await statusDoDeal(doWhatsapp)).toBe('entrada');
      expect(await statusDoDeal(doApi)).toBe('entrada');
      expect(await statusDoDeal(manual)).not.toBe('entrada');
    });

    it('bot (destino gravado em outra etapa) e criarOportunidade sem etapa caem na Entrada', async () => {
      const ligada = await atualizarPipeline(
        tenantId,
        recompraId,
        { entradaAtiva: true, visivelOperador: true },
        ator,
      );

      // A chave da Entrada nunca repete a de outro funil: a de Vendas já é "entrada".
      expect(ligada.entrada).toEqual({ ativa: true, key: 'entrada_2' });

      const etapas = await etapasDe(recompraId);
      const comum = etapas.find(
        (etapa) => etapa.key !== 'entrada_2' && etapa.category === 'aberto',
      );

      await salvarDestinoDaOportunidade(
        tenantId,
        ACAO,
        { pipelineId: recompraId, statusKey: comum.key },
        donoId,
      );

      const doBot = await pessoa('Via bot', ORIGENS_REGISTRO.MANUAL);
      const resultado = await api.registrarOportunidadeDaAcao(atorBot, doBot, { acao: ACAO });

      expect(resultado.oportunidade.statusKey).toBe('entrada_2');

      const outra = await pessoa('Via API pública', ORIGENS_REGISTRO.MANUAL);
      const criada = await api.criarOportunidade(atorBot, outra, { pipelineId: recompraId });

      expect(criada.statusKey).toBe('entrada_2');

      const explicita = await pessoa('Etapa pedida', ORIGENS_REGISTRO.MANUAL);
      const pedida = await api.criarOportunidade(atorBot, explicita, {
        pipelineId: recompraId,
        statusKey: comum.key,
      });

      expect(pedida.statusKey).toBe(comum.key);
    });

    it('desligar leva os negócios para a próxima etapa aberta e desativa a etapa; religar reativa a mesma', async () => {
      const doWhatsapp = await pessoa('Antes de desligar', ORIGENS_REGISTRO.WHATSAPP);

      expect(await statusDoDeal(doWhatsapp)).toBe('entrada');

      const desligado = await atualizarPipeline(tenantId, vendasId, { entradaAtiva: false }, ator);

      expect(desligado.entrada).toEqual({ ativa: false, key: 'entrada' });
      expect(await statusDoDeal(doWhatsapp)).toBe('novo');

      const [entrada] = (await etapasDe(vendasId)).filter((etapa) => etapa.key === 'entrada');

      expect(entrada.ativo).toBe(false);

      const novo = await pessoa('Depois de desligar', ORIGENS_REGISTRO.WHATSAPP);

      expect(await statusDoDeal(novo)).toBe('novo');

      await atualizarPipeline(tenantId, vendasId, { entradaAtiva: true }, ator);

      const etapas = await etapasDe(vendasId);

      expect(etapas.filter((etapa) => etapa.key === 'entrada')).toHaveLength(1);
      expect(etapas[0]).toMatchObject({ key: 'entrada', ativo: true });
    });

    it('sem outra etapa aberta ativa, não desliga e ensina o que fazer', async () => {
      const etapas = await etapasDe(recompraId);
      const comuns = etapas.filter(
        (item) => item.key !== 'entrada_2' && item.category === 'aberto',
      );

      for (const etapa of comuns) {
        await atualizarStatus(tenantId, recompraId, etapa.id, { ativo: false });
      }

      await expect(
        atualizarPipeline(tenantId, recompraId, { entradaAtiva: false }, ator),
      ).rejects.toMatchObject({
        statusCode: HTTP_STATUS.CONFLICT,
        message: expect.stringContaining('Crie uma etapa'),
      });

      const recompra = (await buscarPipelines(tenantId)).find((item) => item.id === recompraId);

      expect(recompra.entrada_ativa).toBe(true);

      await criarStatus(tenantId, recompraId, { label: 'Nova etapa', category: 'aberto' });
    });
  });
});
