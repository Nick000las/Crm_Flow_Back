import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MODULES } from '#api/modules.js';
import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { registrarModulos } from '#core/registry/modules.js';
import { TenantManagement } from '#core/tenant/management.js';
import { buscarUsuarioBot } from '#core/tenant/usuario-bot.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { contarEsfriandoPorResponsavel } from '../adapters/crm-inatividade.repository.js';
import { buscarLeadPorId } from '../adapters/leads.repository.js';
import {
  ACOES_CRM,
  CATEGORIAS_STATUS,
  CRM_FEATURES,
  FALLBACK_DISTRIBUICAO,
  MODULO_CRM,
} from '../constants.js';
import { exigir, podeExecutar, salvarAcoesDoAssistente } from './acoes.service.js';
import {
  listarAtividades,
  listarTiposDeAtividade,
  registrarAtividade,
} from './atividades.service.js';
import {
  atualizarConfiguracaoCampo,
  listarConfiguracaoCampos,
} from './configuracoes-campos.service.js';
import {
  carregarContextoDistribuicao,
  criarGrupo,
  salvarConfigDistribuicao,
} from './distribuicao.service.js';
import { criarNovaDefinicao } from './field-definitions.service.js';
import { listarHistorico } from './historico.service.js';
import { listarInatividade, salvarInatividade } from './inatividade.service.js';
import { registrarNovoLead } from './leads.service.js';
import { obterPermissoes, obterSchemaDoPapel, salvarPermissoes } from './permissoes.service.js';
import { reconciliarTenant } from './reconcile.service.js';
import { listarResponsaveisPossiveis } from './usuarios.service.js';

/**
 * Testes de aceite do C2 (docs/bot/contratos.md) contra o Postgres de verdade:
 * ligar `crm.assistente` cria o bot; ações e campos do BOT são default-deny e
 * só abrem com liberação do dono; o bot nunca é responsável; e a autoria do
 * histórico e da atividade mostra "Assistente".
 *
 * GRAVA no banco de `DATABASE_URL` (tenant SMOKE, apagado no fim): só roda
 * com `CRM_DB_TESTS=1`. Exige a 0052.
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TAMANHO_SUFIXO = 8;
const ORDEM = 70;
const TIMEOUT_MS = 120_000;
const DONO = { papel: ROLES.DONO };
const BOT = { papel: ROLES.BOT };
const TAMANHO_PAGINA = 20;
const PAGINA = { pagina: 1, tamanho: TAMANHO_PAGINA };
const NOME_DO_ASSISTENTE = 'Assistente';
const DIAS_PARA_ESFRIAR = 1;
/** Bem depois de qualquer lead do teste: todo status aberto já esfriou. */
const ANOS_A_FRENTE = 10;

rodar('Assistente (C2) no banco (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantId = randomUUID();
  const donoId = randomUUID();
  const operadorId = randomUUID();
  let botId = '';
  /** @type {import('#core/types/module.js').Ator} */
  let ator;
  let leadDistribuido = '';

  /** @param {string} chave */
  const idDoCampo = async (chave) =>
    /** @type {{ id: string }} */ (
      (await listarConfiguracaoCampos(tenantId)).find((item) => item.chave === chave)
    ).id;
  const chavesDoBot = async () =>
    (await obterSchemaDoPapel(tenantId, ROLES.BOT)).campos.map((campo) => campo.chave);
  const ligarFlags = (flags) => TenantManagement.atualizarFeaturesTenant(tenantId, flags);

  beforeAll(async () => {
    registrarModulos(MODULES);

    await prisma.tenant.create({
      data: {
        id: tenantId,
        nome: 'SMOKE assistente',
        subdomain: `smoke-assist-${tenantId.slice(0, TAMANHO_SUFIXO)}`,
      },
    });

    await prisma.usuario.createMany({
      data: [
        {
          id: donoId,
          tenantId,
          nome: 'Dono',
          email: `${donoId}@smoke.test`,
          role: ROLES.DONO,
          ativo: true,
        },
        {
          id: operadorId,
          tenantId,
          nome: 'Operador',
          email: `${operadorId}@smoke.test`,
          role: ROLES.OPERADOR,
          ativo: true,
        },
      ],
    });

    await prisma.tenantModule.create({ data: { tenantId, moduleKey: MODULO_CRM } });
    await reconciliarTenant(tenantId);
  });

  afterAll(async () => {
    await prisma.$executeRaw`DELETE FROM modulo_crm.leads WHERE tenant_id = ${tenantId}::uuid`;
    await prisma.$executeRaw`DELETE FROM modulo_crm.crm_event WHERE tenant_id = ${tenantId}::uuid`;
    await prisma.tenant.deleteMany({ where: { id: tenantId } });
    await encerrarCache();
  });

  it('tenant sem a flag não tem bot; ligar `crm.assistente` cria o bot', async () => {
    expect(await buscarUsuarioBot(tenantId)).toBeNull();
    await ligarFlags([CRM_FEATURES.ASSISTENTE, CRM_FEATURES.DISTRIBUICAO]);
    botId = /** @type {string} */ (await buscarUsuarioBot(tenantId));
    expect(botId).toEqual(expect.any(String));
    ator = { tenantId, usuarioId: botId, papel: ROLES.BOT, origem: 'bot' };
    // O reconciliar garante o mesmo bot.
    await reconciliarTenant(tenantId);
    expect(await buscarUsuarioBot(tenantId)).toBe(botId);
  });

  it('(1) sem permissão: 403 com `details.acao`; liberado passa; proibida sempre 403', async () => {
    await expect(exigir(ator, ACOES_CRM.PESSOA_CRIAR)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.FORBIDDEN,
      message: 'O Assistente não tem permissão para esta ação.',
      details: { acao: ACOES_CRM.PESSOA_CRIAR },
    });

    await salvarAcoesDoAssistente(tenantId, { [ACOES_CRM.PESSOA_CRIAR]: true });
    await expect(exigir(ator, ACOES_CRM.PESSOA_CRIAR)).resolves.toBeUndefined();

    // Linha forçada no banco, por fora da validação: continua proibida.
    await prisma.$executeRaw`
      INSERT INTO modulo_crm.crm_acao_permissao (tenant_id, papel, acao, permitido)
      VALUES (${tenantId}::uuid, ${ROLES.BOT}, ${ACOES_CRM.PESSOA_EXCLUIR}, true)
    `;

    await encerrarCache();

    await expect(exigir(ator, ACOES_CRM.PESSOA_EXCLUIR)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.FORBIDDEN,
      details: { acao: ACOES_CRM.PESSOA_EXCLUIR },
    });
  });

  it('(2) o BOT lê só os campos liberados; o Nome nasce oculto', async () => {
    expect(await chavesDoBot()).toEqual([]);

    const matriz = await obterPermissoes(tenantId);

    // Só `crm.assistente`: a matriz traz só a coluna do BOT.
    expect(matriz.papeis).toEqual([ROLES.BOT]);
    expect(matriz.campos.every((campo) => !('OPERADOR' in campo.acessos))).toBe(true);
    expect(matriz.campos.every((campo) => campo.acessos.BOT === 'hidden')).toBe(true);

    await salvarPermissoes(tenantId, {
      BOT: { [await idDoCampo('nome')]: 'edit', [await idDoCampo('email')]: 'edit' },
    });

    expect((await chavesDoBot()).sort()).toEqual(['email', 'nome']);

    // Coluna do OPERADOR com `crm.permissoes` desligada: o 403 da flag.
    await expect(
      salvarPermissoes(tenantId, { OPERADOR: { [await idDoCampo('email')]: 'view' } }),
    ).rejects.toMatchObject({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.FEATURE_NOT_ENABLED,
    });
  });

  it('(3) campo sensível só aparece com liberação explícita', async () => {
    await criarNovaDefinicao(tenantId, {
      label: 'Alergias',
      tipo: 'texto',
      obrigatorio: false,
      ordem: ORDEM,
    });

    const alergias = await idDoCampo('alergias');

    await atualizarConfiguracaoCampo(tenantId, alergias, { sensivel: true });
    expect(await chavesDoBot()).not.toContain('alergias');

    await salvarPermissoes(tenantId, {
      BOT: {
        [await idDoCampo('nome')]: 'edit',
        [await idDoCampo('email')]: 'edit',
        [alergias]: 'view',
      },
    });

    expect(await chavesDoBot()).toContain('alergias');
  });

  it('(4) o BOT fica fora dos responsáveis, do rodízio e dos grupos; a validação o recusa', async () => {
    const responsaveis = (await listarResponsaveisPossiveis(tenantId)).map((usuario) => usuario.id);

    expect(responsaveis.sort()).toEqual([donoId, operadorId].sort());

    await expect(
      criarGrupo(tenantId, { nome: 'Com o bot', membros: [operadorId, botId] }),
    ).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      fields: { membros: expect.any(Array) },
    });

    await expect(
      registrarNovoLead(
        tenantId,
        { nome: 'Para o bot', email: 'para-o-bot@smoke.test', usuarioResponsavelId: botId },
        donoId,
        DONO,
      ),
    ).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      fields: { usuarioResponsavelId: expect.any(Array) },
    });

    // Nem o próprio bot se escolhe.
    await expect(
      registrarNovoLead(
        tenantId,
        { nome: 'Eu mesmo', email: 'eu-mesmo@smoke.test', usuarioResponsavelId: botId },
        botId,
        BOT,
      ),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.BAD_REQUEST });
  });

  it('(4) criada pelo BOT: sem distribuição, sem responsável; com distribuição, um humano', async () => {
    const { id: semDistribuicao } = await registrarNovoLead(
      tenantId,
      { nome: 'Ana do WhatsApp', email: 'ana-wpp@smoke.test' },
      botId,
      BOT,
    );

    expect((await buscarLeadPorId(tenantId, semDistribuicao)).usuario_responsavel_id).toBeNull();

    await salvarConfigDistribuicao(tenantId, {
      ativo: true,
      fallback: FALLBACK_DISTRIBUICAO.RODIZIO_GERAL,
      regras: [],
    });

    const contexto = await carregarContextoDistribuicao(tenantId);

    expect(contexto?.ativos.has(botId)).toBe(false);
    expect(contexto?.rodizioGeral).not.toContain(botId);

    const { id: distribuida } = await registrarNovoLead(
      tenantId,
      { nome: 'Bia do Instagram', email: 'bia-ig@smoke.test' },
      botId,
      BOT,
    );

    leadDistribuido = distribuida;

    expect([donoId, operadorId]).toContain(
      (await buscarLeadPorId(tenantId, distribuida)).usuario_responsavel_id,
    );
  });

  it('(4) resumo de esfriando: lead com responsável BOT (forçado) cai em "sem responsável"', async () => {
    const abertos = (await listarInatividade(tenantId)).filter(
      (opcao) => opcao.category === CATEGORIAS_STATUS.ABERTO,
    );

    // Gravar dias exige `crm.inatividade` no próprio service desde a S2-010 (não só na rota).
    await ligarFlags([
      CRM_FEATURES.ASSISTENTE,
      CRM_FEATURES.DISTRIBUICAO,
      CRM_FEATURES.INATIVIDADE,
    ]);

    await salvarInatividade(tenantId, {
      status: Object.fromEntries(abertos.map((opcao) => [opcao.key, DIAS_PARA_ESFRIAR])),
    });

    await ligarFlags([CRM_FEATURES.ASSISTENTE, CRM_FEATURES.DISTRIBUICAO]);

    const agora = new Date();

    agora.setFullYear(agora.getFullYear() + ANOS_A_FRENTE);

    const semResponsavel = async () =>
      (await contarEsfriandoPorResponsavel(tenantId, agora)).find(
        (linha) => linha.usuario_id === null,
      )?.total ?? 0;

    const antes = await semResponsavel();

    await prisma.$executeRaw`
      UPDATE modulo_crm.leads SET usuario_responsavel_id = ${botId}::uuid
      WHERE id = ${leadDistribuido}::uuid
    `;

    const contagens = await contarEsfriandoPorResponsavel(tenantId, agora);

    expect(contagens.some((linha) => linha.usuario_id === botId)).toBe(false);
    expect(await semResponsavel()).toBe(antes + 1);
  });

  it('(5) a autoria do histórico e da atividade mostra "Assistente"', async () => {
    const { id: leadId } = await registrarNovoLead(
      tenantId,
      { nome: 'Carla Autoria', email: 'carla-autoria@smoke.test' },
      botId,
      BOT,
    );
    const [tipo] = await listarTiposDeAtividade(tenantId);

    await registrarAtividade(
      tenantId,
      leadId,
      { tipo: tipo.key, titulo: 'Conversa no WhatsApp' },
      botId,
    );

    const [atividade] = await listarAtividades(tenantId, leadId);

    expect(atividade.autor).toEqual({
      id: botId,
      nome: NOME_DO_ASSISTENTE,
      papel: ROLES.BOT,
    });

    const { itens } = await listarHistorico(tenantId, leadId, PAGINA, DONO);

    expect(itens.find((evento) => evento.tipo === 'criado')?.autor).toEqual({
      id: botId,
      nome: NOME_DO_ASSISTENTE,
      papel: ROLES.BOT,
    });
  });

  it('sem `crm.assistente`: o BOT não lê campo nenhum, não executa nada e some da matriz', async () => {
    await ligarFlags([CRM_FEATURES.DISTRIBUICAO]);
    expect(await chavesDoBot()).toEqual([]);
    expect(await podeExecutar(ator, ACOES_CRM.PESSOA_CRIAR)).toBe(false);
    expect((await obterPermissoes(tenantId)).papeis).toEqual([]);
    // O bot continua lá (desligar não apaga).
    expect(await buscarUsuarioBot(tenantId)).toBe(botId);
  });
});
