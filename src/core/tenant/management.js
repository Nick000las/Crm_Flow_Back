/**
 * @file Gestão administrativa de tenants (listagem, status, módulos, flags e exclusão permanente pelo MASTER).
 */
import { apagarObjetosDoTenant } from '#core/armazenamento/armazenamento.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { AppError, erroDeConflito } from '#core/errors/app-error.js';
import { dependentesDe, modulosRegistrados, validarModuleKeys } from '#core/registry/modules.js';
import { avisarMudancaDeStatus } from '#core/tenant/avisos-da-conta.js';
import { invalidarFeatures } from '#core/tenant/feature-flags.js';
import { invalidarAcessoModulo } from '#core/tenant/module-access.js';
import { avisarFeaturesLigadas, reconciliarModulos } from '#core/tenant/reconcile.js';
import { invalidarStatusDoTenant } from '#core/tenant/status-acesso.js';
import {
  buscarTenantOuFalhar,
  erroTenantNaoEncontrado,
  travarTenantOuFalhar,
} from '#core/tenant/tenant-existente.js';
import { HTTP_STATUS, TENANT_STATUS } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';
import { fimDoDiaNoFuso } from '#shared/validators/index.js';

/**
 * Catálogo de feature flags: o que cada módulo declara em `featureFlags`.
 *
 * @returns {{ moduleKey: string, featureKey: string }[]}
 */
export function listarCatalogoFeatures() {
  return modulosRegistrados().flatMap((mod) =>
    (mod.featureFlags ?? []).map((featureKey) => ({ moduleKey: mod.key, featureKey })),
  );
}

/** @param {string[]} featureKeys */
function validarFeatureKeys(featureKeys) {
  const catalogo = new Set(listarCatalogoFeatures().map((item) => item.featureKey));
  const invalidas = featureKeys.filter((featureKey) => !catalogo.has(featureKey));

  if (invalidas.length > 0) {
    throw new AppError({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      code: ERROR_CODES.VALIDATION_ERROR,
      message: `Feature flag inválida: ${invalidas.join(', ')}`,
      fields: { features: invalidas.map((featureKey) => `"${featureKey}" não está no catálogo`) },
    });
  }
}

/**
 * Uma linha do histórico de plataforma (M1): o que mudou, de quê para quê,
 * o motivo e quem trocou, com o e-mail do momento.
 *
 * @param {import('@prisma/client').Prisma.TransactionClient} tx
 * @param {{ tenantId: string, campo: 'status' | 'origem_cobranca' | 'trial_ate',
 *   de: string | null, para: string, motivo: string, autorId: string }} alteracao
 * @returns {Promise<{ id: string }>}
 */
async function registrarAlteracao(tx, { tenantId, campo, de, para, motivo, autorId }) {
  const autor = await tx.usuario.findUnique({ where: { id: autorId }, select: { email: true } });

  return tx.tenantAlteracao.create({
    data: {
      alvoTenantId: tenantId,
      campo,
      de,
      para,
      motivo,
      autorUsuarioId: autorId,
      autorEmail: autor?.email ?? null,
    },
    select: { id: true },
  });
}

/**
 * Chaves dos módulos contratados e não desligados — o formato que a área
 * admin lê (`modulosContratados`), o mesmo do body de criação/PUT.
 *
 * @param {{ moduleKey: string, disabledAt?: Date | null }[]} modulos
 * @returns {string[]}
 */
function chavesContratadas(modulos) {
  return modulos.filter((modulo) => !modulo.disabledAt).map((modulo) => modulo.moduleKey);
}

export class TenantManagement {
  static async listTenants() {
    const prisma = getAdminClient();
    const tenants = await prisma.tenant.findMany({
      select: {
        id: true,
        nome: true,
        subdomain: true,
        status: true,
        trialAte: true,
        createdAt: true,
        modulosAtivos: { where: { disabledAt: null }, select: { moduleKey: true } },
      },
    });

    return tenants.map(({ modulosAtivos, ...tenant }) => ({
      ...tenant,
      modulosContratados: chavesContratadas(modulosAtivos),
    }));
  }

  static async getTenantById(tenantId) {
    const prisma = getAdminClient();
    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
      select: {
        id: true,
        nome: true,
        subdomain: true,
        status: true,
        createdAt: true,
        dominioCustomizado: true,
        dataRegion: true,
        retencaoConversaMeses: true,
        fusoHorario: true,
        origemCobranca: true,
        statusAlteradoEm: true,
        trialAte: true,
        modulosAtivos: { select: { moduleKey: true, enabledAt: true, disabledAt: true } },
        featureFlags: { select: { featureKey: true }, orderBy: { featureKey: 'asc' } },
      },
    });

    if (!tenant) {
      throw erroTenantNaoEncontrado(tenantId);
    }

    const { featureFlags, ...resto } = tenant;

    // `modulosAtivos` segue com as linhas cruas (inclui `disabledAt`, o
    // histórico); `modulosContratados` é a lista pronta pra UI.
    return {
      ...resto,
      modulosContratados: chavesContratadas(resto.modulosAtivos),
      features: featureFlags.map((flag) => flag.featureKey),
    };
  }

  /**
   * Atualiza campos simples do tenant. NÃO mexe em status nem em módulos
   * contratados — isso é garantido pelo schema Zod da rota
   * (admin-tenants.routes.js), que só aceita os campos permitidos aqui; não
   * precisa reforçar de novo nesta camada.
   *
   * @param {string} tenantId
   * @param {object} data
   */
  static async atualizarTenant(tenantId, data) {
    const prisma = getAdminClient();

    await buscarTenantOuFalhar(prisma, tenantId);

    return prisma.tenant.update({ where: { id: tenantId }, data });
  }

  /**
   * Troca o status (M1): qualquer status para qualquer outro, com motivo, numa
   * transação com o histórico. Trocar para o status atual é 409 (a UI já
   * impede; decisão do dono, 10/12). `cancelado_em` acompanha o status (os
   * jobs filtram por ele): entrar em `cancelado` preenche, sair limpa. O cache do status é invalidado depois do commit, e a
   * troca vale na hora para webhook e bot; o login confere a cada entrada.
   *
   * @param {string} tenantId
   * @param {{ status: string, motivo: string, autorId: string }} troca
   */
  static async atualizarStatusTenant(tenantId, { status, motivo, autorId }) {
    const agora = new Date();

    const tenant = await getAdminClient().$transaction(async (tx) => {
      const atual = await travarTenantOuFalhar(tx, tenantId);

      if (atual.status === status) {
        throw new AppError({
          statusCode: HTTP_STATUS.CONFLICT,
          code: ERROR_CODES.RESOURCE_CONFLICT,
          message: `O tenant já está com o status "${status}"`,
        });
      }

      const canceladoEm = status === TENANT_STATUS.CANCELADO ? agora : null;

      const alteracao = await registrarAlteracao(tx, {
        tenantId,
        campo: 'status',
        de: atual.status,
        para: status,
        motivo,
        autorId,
      });
      const atualizado = await tx.tenant.update({
        where: { id: tenantId },
        data: { status, canceladoEm, statusAlteradoEm: agora },
      });

      // M6: suspensa, cancelada e reativada avisam os DONOs (na mesma transação).
      await avisarMudancaDeStatus(tx, {
        tenant: atualizado,
        de: atual.status,
        para: status,
        canceladoEm,
        alteracaoId: alteracao.id,
      });

      return atualizado;
    });

    await invalidarStatusDoTenant(tenantId);

    return tenant;
  }

  /**
   * Troca quem cobra o tenant (`manual` | `asaas`, M1), com motivo e histórico.
   *
   * @param {string} tenantId
   * @param {{ origemCobranca: string, motivo: string, autorId: string }} troca
   */
  static async atualizarOrigemCobranca(tenantId, { origemCobranca, motivo, autorId }) {
    return getAdminClient().$transaction(async (tx) => {
      const atual = await travarTenantOuFalhar(tx, tenantId);

      await registrarAlteracao(tx, {
        tenantId,
        campo: 'origem_cobranca',
        de: atual.origemCobranca,
        para: origemCobranca,
        motivo,
        autorId,
      });

      return tx.tenant.update({ where: { id: tenantId }, data: { origemCobranca } });
    });
  }

  /**
   * Muda o fim do trial (M6): o tenant fica em trial até o fim de `dia` no
   * fuso dele, com motivo e histórico, como o status. O aviso do fim segue a
   * data nova.
   *
   * @param {string} tenantId
   * @param {{ trialAte: string, motivo: string, autorId: string }} troca  `trialAte` em `AAAA-MM-DD`
   */
  static async atualizarTrial(tenantId, { trialAte, motivo, autorId }) {
    return getAdminClient().$transaction(async (tx) => {
      const atual = await travarTenantOuFalhar(tx, tenantId);
      const fim = fimDoDiaNoFuso(trialAte, atual.fusoHorario);

      await registrarAlteracao(tx, {
        tenantId,
        campo: 'trial_ate',
        de: atual.trialAte?.toISOString() ?? null,
        para: fim.toISOString(),
        motivo,
        autorId,
      });

      return tx.tenant.update({ where: { id: tenantId }, data: { trialAte: fim } });
    });
  }

  /**
   * Limite diário de e-mails escritos pela empresa (M6.4), com motivo no histórico.
   *
   * @param {string} tenantId
   * @param {{ limite: number, motivo: string, autorId: string }} troca
   */
  static async atualizarLimiteDeEmails(tenantId, { limite, motivo, autorId }) {
    return getAdminClient().$transaction(async (tx) => {
      const atual = await travarTenantOuFalhar(tx, tenantId);

      await registrarAlteracao(tx, {
        tenantId,
        campo: 'limite_emails_dia',
        de: String(atual.limiteEmailsDia),
        para: String(limite),
        motivo,
        autorId,
      });

      return tx.tenant.update({ where: { id: tenantId }, data: { limiteEmailsDia: limite } });
    });
  }

  /**
   * Histórico de status, da origem da cobrança e do fim do trial, do mais novo ao mais antigo.
   * Não exige o tenant: o histórico de um tenant excluído continua legível.
   *
   * @param {string} tenantId
   */
  static async listarAlteracoes(tenantId) {
    const linhas = await getAdminClient().tenantAlteracao.findMany({
      where: { alvoTenantId: tenantId },
      orderBy: { criadoEm: 'desc' },
    });

    return linhas.map((linha) => ({
      id: linha.id,
      campo: linha.campo,
      de: linha.de,
      para: linha.para,
      motivo: linha.motivo,
      autorId: linha.autorUsuarioId,
      autorEmail: linha.autorEmail,
      criadoEm: linha.criadoEm,
    }));
  }

  /**
   * PUT = substitui o conjunto inteiro de módulos contratados (remove os que
   * saíram da lista, adiciona os que entraram) — não é um PATCH incremental.
   *
   * @param {string} tenantId
   * @param {string[]} modulosContratados
   */
  static async atualizarModulosTenant(tenantId, modulosContratados) {
    validarModuleKeys(modulosContratados);

    const prisma = getAdminClient();

    let adicionados = [];
    const resultado = await prisma.$transaction(async (tx) => {
      await buscarTenantOuFalhar(tx, tenantId);

      const atuais = await tx.tenantModule.findMany({
        where: { tenantId },
        select: { moduleKey: true, disabledAt: true },
      });
      const todasKeys = atuais.map((m) => m.moduleKey);
      const ativosKeys = atuais.filter((m) => !m.disabledAt).map((m) => m.moduleKey);
      const desligadosKeys = atuais.filter((m) => m.disabledAt).map((m) => m.moduleKey);

      const paraRemover = ativosKeys.filter((key) => !modulosContratados.includes(key));
      // Desligado por `desligarModuleTenant` (soft-disable) e marcado de novo:
      // a linha existe, então é reativar — criar daria conflito no unique.
      const paraReativar = desligadosKeys.filter((key) => modulosContratados.includes(key));
      const paraAdicionar = modulosContratados.filter((key) => !todasKeys.includes(key));

      if (paraRemover.length > 0) {
        await tx.tenantModule.deleteMany({ where: { tenantId, moduleKey: { in: paraRemover } } });
      }

      if (paraReativar.length > 0) {
        await tx.tenantModule.updateMany({
          where: { tenantId, moduleKey: { in: paraReativar } },
          data: { disabledAt: null, enabledAt: new Date() },
        });
      }

      if (paraAdicionar.length > 0) {
        await tx.tenantModule.createMany({
          data: paraAdicionar.map((moduleKey) => ({ tenantId, moduleKey })),
        });
      }

      adicionados = [...paraAdicionar, ...paraReativar];

      return tx.tenant.findUnique({
        where: { id: tenantId },
        include: { modulosAtivos: true },
      });
    });

    await invalidarAcessoModulo(tenantId);

    // Módulo recém-contratado (ou reativado) ganha o estado inicial (best-effort).
    if (adicionados.length > 0) {
      await reconciliarModulos(tenantId, adicionados);
    }

    return resultado;
  }

  /**
   * PUT = substitui o conjunto inteiro de flags ligadas do tenant (lista
   * vazia desliga todas). Ligar flag de módulo não contratado é permitido:
   * a rota do módulo continua barrada por `exigirModuloAtivo` — dá pra
   * preparar o rollout antes da contratação.
   *
   * @param {string} tenantId
   * @param {string[]} featureKeys
   * @returns {Promise<string[]>} flags ligadas depois da mudança
   */
  static async atualizarFeaturesTenant(tenantId, featureKeys) {
    validarFeatureKeys(featureKeys);

    const moduloDaFeature = new Map(
      listarCatalogoFeatures().map((item) => [item.featureKey, item.moduleKey]),
    );
    const prisma = getAdminClient();

    const antes = await prisma.$transaction(async (tx) => {
      await buscarTenantOuFalhar(tx, tenantId);

      const ligadasAntes = await tx.tenantModuleFeature.findMany({
        where: { tenantId },
        select: { featureKey: true },
      });

      await tx.tenantModuleFeature.deleteMany({
        where: { tenantId, featureKey: { notIn: featureKeys } },
      });

      await tx.tenantModuleFeature.createMany({
        data: featureKeys.map((featureKey) => ({
          tenantId,
          moduleKey: moduloDaFeature.get(featureKey),
          featureKey,
        })),
        skipDuplicates: true,
      });

      return new Set(ligadasAntes.map((linha) => linha.featureKey));
    });

    await invalidarFeatures(tenantId);

    const ligadas = [...new Set(featureKeys)].sort();

    // Depois do commit e da invalidação: o módulo lê a flag já ligada.
    await avisarFeaturesLigadas(
      tenantId,
      ligadas.filter((chave) => !antes.has(chave)),
    );

    return ligadas;
  }

  /**
   * Soft-disable — mantém a linha (histórico de billing), só marca `disabledAt`.
   * 409 se outro módulo ativo exige este (`Module.requer`; ex.: o CRM com o
   * financeiro ativo, M7.1).
   */
  static async desligarModuleTenant(tenantId, moduleKey) {
    const prisma = getAdminClient();
    const ativos = await prisma.tenantModule.findMany({
      where: { tenantId, disabledAt: null },
      select: { moduleKey: true },
    });
    const dependentes = dependentesDe(
      moduleKey,
      ativos.map((linha) => linha.moduleKey),
    );

    if (dependentes.length > 0) {
      throw erroDeConflito(
        'moduleKey',
        `Desligue antes o(s) módulo(s) que exigem "${moduleKey}": ${dependentes.join(', ')}`,
      );
    }

    const resultado = await prisma.tenantModule.updateMany({
      where: { tenantId, moduleKey, disabledAt: null },
      data: { disabledAt: new Date() },
    });

    if (resultado.count === 0) {
      throw new AppError({
        statusCode: HTTP_STATUS.NOT_FOUND,
        code: ERROR_CODES.RESOURCE_NOT_FOUND,
        message: `Tenant "${tenantId}" não tem o módulo "${moduleKey}" ativo`,
      });
    }

    await invalidarAcessoModulo(tenantId);

    return { tenantId, moduleKey, disabled: true };
  }

  /**
   * Hard delete de verdade — com onDelete: Cascade no schema, isso apaga
   * usuários, módulos, assinaturas, cobranças e audit log desse tenant
   * PERMANENTEMENTE.
   *
   * Decisão de produto: hard delete só deve acontecer X tempo depois do
   * tenant já estar em status 'cancelado' (Bloco 1.1.5) — não imediatamente
   * a pedido. Esta função é só a operação de exclusão em si; ainda falta o
   * job agendado que dispara isso automaticamente depois do prazo. Até esse
   * job existir, chamar isso direto (via rota) pula esse prazo.
   *
   * Arquivos (B8, C5): antes do delete, todo objeto da empresa sai do
   * provedor (`apagarObjetosDoTenant`, todos os módulos). Se algum não sair
   * (provedor fora do ar ou não configurado com arquivo guardado), a empresa
   * NÃO é excluída: 503, e o MASTER tenta de novo. A linha do arquivo sairia
   * em cascata e o objeto ficaria órfão no provedor, sem ninguém saber a chave.
   *
   * @param {string} tenantId
   */
  static async deleteTenant(tenantId) {
    const prisma = getAdminClient();

    await buscarTenantOuFalhar(prisma, tenantId);

    const { restantes } = await apagarObjetosDoTenant({ tenantId });

    if (restantes > 0) {
      console.error(
        `[tenant] exclusão do tenant ${tenantId} recusada: ${restantes} arquivo(s) ainda no provedor`,
      );

      throw new AppError({
        statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
        code: ERROR_CODES.EXTERNAL_SERVICE_UNAVAILABLE,
        message: 'Não foi possível apagar os arquivos da empresa. Tente de novo.',
      });
    }

    return prisma.tenant.delete({ where: { id: tenantId } });
  }
}
