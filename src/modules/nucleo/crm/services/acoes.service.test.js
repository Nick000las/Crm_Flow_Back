import { beforeEach, describe, expect, it, vi } from 'vitest';

import { encerrarCache } from '#core/cache/cache.js';
import { featureAtiva } from '#core/tenant/feature-flags.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import {
  listarPermissoesDeAcao,
  salvarPermissoesDeAcao,
} from '../adapters/crm-acao-permissoes.repository.js';
import {
  ACOES_CRM,
  ACOES_LIBERAVEIS_BOT,
  ACOES_PROIBIDAS_BOT,
  CRM_FEATURES,
} from '../constants.js';
import {
  acaoConhecida,
  exigir,
  obterAcoesDoAssistente,
  podeExecutar,
  salvarAcoesDoAssistente,
} from './acoes.service.js';

vi.mock('#core/tenant/feature-flags.js', () => ({ featureAtiva: vi.fn() }));

vi.mock('../adapters/crm-acao-permissoes.repository.js', () => ({
  listarPermissoesDeAcao: vi.fn(),
  salvarPermissoesDeAcao: vi.fn(),
}));

const TENANT = '00000000-0000-0000-0000-000000000001';
const bot = { tenantId: TENANT, usuarioId: 'u-bot', papel: ROLES.BOT, origem: 'bot' };
/** @param {string} papel */
const humano = (papel) => ({ tenantId: TENANT, usuarioId: 'u-1', papel, origem: 'usuario' });

beforeEach(async () => {
  vi.clearAllMocks();
  await encerrarCache();
  featureAtiva.mockResolvedValue(true);
  listarPermissoesDeAcao.mockResolvedValue([]);
});

describe('catálogo', () => {
  it('liberáveis, proibidas e a família configurar.* são conhecidas; o resto não', () => {
    expect(acaoConhecida(ACOES_CRM.PESSOA_CRIAR)).toBe(true);
    expect(acaoConhecida(ACOES_CRM.PESSOA_EXCLUIR)).toBe(true);
    expect(acaoConhecida('configurar.campos')).toBe(true);
    expect(acaoConhecida('configurar.')).toBe(false);
    expect(acaoConhecida('pessoa.voar')).toBe(false);
    expect(acaoConhecida(undefined)).toBe(false);
  });

  it('nenhuma ação é liberável e proibida ao mesmo tempo', () => {
    const proibidas = new Set(ACOES_PROIBIDAS_BOT.map((item) => item.acao));

    expect(ACOES_LIBERAVEIS_BOT.filter((item) => proibidas.has(item.acao))).toEqual([]);
  });
});

describe('podeExecutar: BOT (default-deny)', () => {
  it('sem linha: nada', async () => {
    expect(await podeExecutar(bot, ACOES_CRM.PESSOA_CRIAR)).toBe(false);
  });

  it('liberada pelo dono e com a flag: pode', async () => {
    listarPermissoesDeAcao.mockResolvedValue([
      { acao: ACOES_CRM.PESSOA_CRIAR, permitido: true },
      { acao: ACOES_CRM.PESSOA_EDITAR, permitido: false },
    ]);

    expect(await podeExecutar(bot, ACOES_CRM.PESSOA_CRIAR)).toBe(true);
    expect(await podeExecutar(bot, ACOES_CRM.PESSOA_EDITAR)).toBe(false);
    expect(listarPermissoesDeAcao).toHaveBeenCalledWith(TENANT, ROLES.BOT);
  });

  it('sem `crm.assistente`: nada, mesmo liberada', async () => {
    listarPermissoesDeAcao.mockResolvedValue([{ acao: ACOES_CRM.PESSOA_CRIAR, permitido: true }]);
    featureAtiva.mockResolvedValue(false);
    expect(await podeExecutar(bot, ACOES_CRM.PESSOA_CRIAR)).toBe(false);
    expect(featureAtiva).toHaveBeenCalledWith(TENANT, CRM_FEATURES.ASSISTENTE);
  });

  it('proibida ou desconhecida: nunca, mesmo com linha forçada', async () => {
    listarPermissoesDeAcao.mockResolvedValue([
      { acao: ACOES_CRM.PESSOA_EXCLUIR, permitido: true },
      { acao: 'configurar.campos', permitido: true },
      { acao: 'pessoa.voar', permitido: true },
    ]);

    for (const acao of [ACOES_CRM.PESSOA_EXCLUIR, 'configurar.campos', 'pessoa.voar']) {
      expect(await podeExecutar(bot, acao), acao).toBe(false);
    }
  });

  it('nunca rejeita: falha do banco vira `false`', async () => {
    listarPermissoesDeAcao.mockRejectedValue(new Error('fora do ar'));
    await expect(podeExecutar(bot, ACOES_CRM.PESSOA_CRIAR)).resolves.toBe(false);

    await expect(podeExecutar(/** @type {any} */ (null), ACOES_CRM.PESSOA_CRIAR)).resolves.toBe(
      false,
    );
  });
});

describe('podeExecutar: papéis humanos (comportamento atual)', () => {
  const SO_GESTAO = [
    ACOES_CRM.IMPORTAR,
    ACOES_CRM.EXPORTAR,
    ACOES_CRM.PESSOA_MESCLAR,
    ACOES_CRM.PESSOA_ANONIMIZAR,
    'configurar.campos',
  ];

  it('OPERADOR faz o que faz hoje (arquivar, excluir, ganhar...), menos o que é de gestão', async () => {
    const operador = humano(ROLES.OPERADOR);

    for (const acao of [
      ACOES_CRM.PESSOA_ARQUIVAR,
      ACOES_CRM.PESSOA_EXCLUIR,
      ACOES_CRM.OPORTUNIDADE_GANHAR,
      ACOES_CRM.FORMULARIO_GERAR_LINK,
    ]) {
      expect(await podeExecutar(operador, acao), acao).toBe(true);
    }

    for (const acao of SO_GESTAO) {
      expect(await podeExecutar(operador, acao), acao).toBe(false);
    }

    expect(listarPermissoesDeAcao).not.toHaveBeenCalled();
  });

  it('DONO e MASTER fazem tudo o que é conhecido', async () => {
    for (const papel of [ROLES.DONO, ROLES.MASTER]) {
      for (const acao of [...SO_GESTAO, ACOES_CRM.PESSOA_EXCLUIR]) {
        expect(await podeExecutar(humano(papel), acao), `${papel} ${acao}`).toBe(true);
      }
    }
  });

  it('ação ou papel desconhecido: negado para todos', async () => {
    expect(await podeExecutar(humano(ROLES.DONO), 'pessoa.voar')).toBe(false);
    expect(await podeExecutar(humano('VISITANTE'), ACOES_CRM.PESSOA_LER)).toBe(false);
  });
});

describe('exigir', () => {
  it('BOT negado: 403 FORBIDDEN com a mensagem do Assistente e `details.acao`', async () => {
    await expect(exigir(bot, ACOES_CRM.PESSOA_EXCLUIR)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.FORBIDDEN,
      message: 'O Assistente não tem permissão para esta ação.',
      details: { acao: ACOES_CRM.PESSOA_EXCLUIR },
    });
  });

  it('liberado: passa', async () => {
    listarPermissoesDeAcao.mockResolvedValue([{ acao: ACOES_CRM.TAG_ALTERAR, permitido: true }]);
    await expect(exigir(bot, ACOES_CRM.TAG_ALTERAR)).resolves.toBeUndefined();
  });

  it('humano negado: o texto do `requireRole`', async () => {
    await expect(exigir(humano(ROLES.OPERADOR), ACOES_CRM.IMPORTAR)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.FORBIDDEN,
      message: 'Permissão insuficiente para esta ação',
      details: { acao: ACOES_CRM.IMPORTAR },
    });
  });
});

describe('configuração', () => {
  it('GET: as liberáveis com o estado e as proibidas só com o rótulo', async () => {
    listarPermissoesDeAcao.mockResolvedValue([{ acao: ACOES_CRM.PESSOA_LER, permitido: true }]);

    const resposta = await obterAcoesDoAssistente(TENANT);

    expect(resposta.liberaveis).toHaveLength(ACOES_LIBERAVEIS_BOT.length);

    expect(resposta.liberaveis[0]).toEqual({
      acao: ACOES_CRM.PESSOA_LER,
      label: 'Ler pessoas',
      permitido: true,
    });

    expect(resposta.liberaveis.filter((item) => item.permitido)).toHaveLength(1);

    expect(resposta.proibidas).toContainEqual({
      acao: 'configurar.*',
      label: 'Alterar configurações',
    });
  });

  it('PUT grava e invalida o cache: a leitura seguinte já vê', async () => {
    await obterAcoesDoAssistente(TENANT); // cache vazio
    listarPermissoesDeAcao.mockResolvedValue([{ acao: ACOES_CRM.PESSOA_LER, permitido: true }]);

    const resposta = await salvarAcoesDoAssistente(TENANT, { [ACOES_CRM.PESSOA_LER]: true });

    expect(salvarPermissoesDeAcao).toHaveBeenCalledWith(TENANT, ROLES.BOT, {
      [ACOES_CRM.PESSOA_LER]: true,
    });

    expect(resposta.liberaveis[0].permitido).toBe(true);
  });

  it('PUT com proibida: 400 sem gravar', async () => {
    await expect(
      salvarAcoesDoAssistente(TENANT, { [ACOES_CRM.PESSOA_EXCLUIR]: true }),
    ).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      fields: { [`acoes.${ACOES_CRM.PESSOA_EXCLUIR}`]: expect.any(Array) },
    });

    expect(salvarPermissoesDeAcao).not.toHaveBeenCalled();
  });
});
