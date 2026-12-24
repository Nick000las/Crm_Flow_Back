import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MODULES } from '#api/modules.js';
import { assertModule } from '#core/types/module.js';

import {
  ATENDIMENTO_FEATURES,
  MODULO_ATENDIMENTO,
  PENDENCIAS_DO_ATENDIMENTO,
} from './constants.js';
import { atendimentoModule } from './index.js';
import { autorizarArquivo } from './services/arquivos.service.js';
import { reconciliarTenant } from './services/reconcile.service.js';

const mocks = vi.hoisted(() => ({
  moduloAtivo: vi.fn(),
  featureAtiva: vi.fn(),
  buscarUsuarioBot: vi.fn(),
  listarConversasDoArquivo: vi.fn(),
}));

vi.mock('#core/tenant/module-access.js', () => ({ moduloAtivo: mocks.moduloAtivo }));

vi.mock('#core/tenant/feature-flags.js', () => ({
  featureAtiva: mocks.featureAtiva,
  exigirFeature: vi.fn(() => async () => {}),
}));

vi.mock('#core/tenant/usuario-bot.js', () => ({ buscarUsuarioBot: mocks.buscarUsuarioBot }));

vi.mock('./inbox/adapters/midia.repository.js', () => ({
  listarConversasDoArquivo: mocks.listarConversasDoArquivo,
  buscarMidiaDaMensagem: vi.fn(),
}));

vi.mock('./exportacao-do-titular/adapters/exportacao-do-titular.repository.js', () => ({
  solicitanteDoArquivo: vi.fn(async () => null),
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const BOT_ID = '00000000-0000-4000-8000-0000000000b0';
const QUATRO_FLAGS = 4;

describe('módulo atendimento', () => {
  it('passa no assertModule', () => {
    expect(() => assertModule(atendimentoModule)).not.toThrow();
    expect(atendimentoModule.key).toBe(MODULO_ATENDIMENTO);
    expect(atendimentoModule.name).toBe('Atendimento');
  });

  it('está registrado em MODULES', () => {
    expect(MODULES).toContain(atendimentoModule);
  });

  it('declara as quatro flags, todas com o prefixo do módulo', () => {
    expect(atendimentoModule.featureFlags).toHaveLength(QUATRO_FLAGS);

    expect(atendimentoModule.featureFlags).toEqual(
      expect.arrayContaining([
        'atendimento.canal_whatsapp',
        'atendimento.midia',
        'atendimento.ia',
        'atendimento.inbox',
      ]),
    );

    expect(Object.values(ATENDIMENTO_FEATURES)).toEqual(atendimentoModule.featureFlags);
  });

  it('publica o webhook do WhatsApp (registerWebhooks) e nenhuma rota pública', () => {
    expect(typeof atendimentoModule.registerWebhooks).toBe('function');
    expect(atendimentoModule.registerPublicRoutes).toBeUndefined();
  });

  it('publica as rotas do MASTER (registerAdminRoutes), para o teto de IA (B7)', () => {
    expect(typeof atendimentoModule.registerAdminRoutes).toBe('function');
  });

  it('não cria o bot: sem aoLigarFeatures', () => {
    expect(atendimentoModule.aoLigarFeatures).toBeUndefined();
  });
});

describe('reconciliar do atendimento', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('sem nada do CRM, relata as três pendências e não falha', async () => {
    mocks.moduloAtivo.mockResolvedValue(false);
    mocks.featureAtiva.mockResolvedValue(false);
    mocks.buscarUsuarioBot.mockResolvedValue(null);

    const relatorio = await reconciliarTenant(TENANT);

    expect(relatorio).toEqual({
      crmAtivo: false,
      assistenteLigado: false,
      botExiste: false,
      pendencias: [
        PENDENCIAS_DO_ATENDIMENTO.CRM_INATIVO,
        PENDENCIAS_DO_ATENDIMENTO.ASSISTENTE_DESLIGADO,
        PENDENCIAS_DO_ATENDIMENTO.BOT_AUSENTE,
      ],
    });

    expect(mocks.moduloAtivo).toHaveBeenCalledWith(TENANT, 'crm');
    expect(mocks.featureAtiva).toHaveBeenCalledWith(TENANT, 'crm.assistente');
  });

  it('com CRM, flag e bot, não tem pendência', async () => {
    mocks.moduloAtivo.mockResolvedValue(true);
    mocks.featureAtiva.mockResolvedValue(true);
    mocks.buscarUsuarioBot.mockResolvedValue(BOT_ID);

    expect((await reconciliarTenant(TENANT)).pendencias).toEqual([]);
  });

  it('flag ligada sem o bot relata só o bot ausente', async () => {
    mocks.moduloAtivo.mockResolvedValue(true);
    mocks.featureAtiva.mockResolvedValue(true);
    mocks.buscarUsuarioBot.mockResolvedValue(null);

    expect((await reconciliarTenant(TENANT)).pendencias).toEqual([
      PENDENCIAS_DO_ATENDIMENTO.BOT_AUSENTE,
    ]);
  });

  it('o relatório não carrega o id do bot nem do tenant', async () => {
    mocks.moduloAtivo.mockResolvedValue(true);
    mocks.featureAtiva.mockResolvedValue(true);
    mocks.buscarUsuarioBot.mockResolvedValue(BOT_ID);

    const texto = JSON.stringify(await reconciliarTenant(TENANT));

    expect(texto).not.toContain(BOT_ID);
    expect(texto).not.toContain(TENANT);
  });
});

describe('autorizarArquivo do atendimento (EQP-06, S1-E05)', () => {
  const ARQUIVO = {
    arquivoId: '00000000-0000-4000-8000-0000000000f1',
    tenantId: TENANT,
    modulo: MODULO_ATENDIMENTO,
  };
  const EU = '00000000-0000-4000-8000-0000000000c1';
  const OUTRO = '00000000-0000-4000-8000-0000000000c2';
  const CONVERSA = '00000000-0000-4000-8000-0000000000d1';
  const pessoa = { tenantId: TENANT, usuarioId: EU, papel: 'OPERADOR', origem: 'usuario' };
  const usadoEm = (responsavelId) => [{ conversaId: CONVERSA, responsavelId }];

  beforeEach(() => {
    mocks.listarConversasDoArquivo.mockReset();
    mocks.listarConversasDoArquivo.mockResolvedValue(usadoEm(null));
  });

  it('está no módulo', () => {
    expect(atendimentoModule.autorizarArquivo).toBe(autorizarArquivo);
  });

  it.each([
    ['DONO', OUTRO, true],
    ['MASTER', OUTRO, true],
    ['OPERADOR', EU, true],
    ['OPERADOR', null, true],
    ['OPERADOR', OUTRO, false],
  ])('%s, conversa do arquivo com responsável %s: %s', async (papel, responsavelId, esperado) => {
    mocks.listarConversasDoArquivo.mockResolvedValue(usadoEm(responsavelId));

    expect(await autorizarArquivo({ ...pessoa, papel }, ARQUIVO)).toBe(esperado);
    expect(mocks.listarConversasDoArquivo).toHaveBeenCalledWith(TENANT, ARQUIVO.arquivoId);
  });

  it('arquivo em várias conversas: basta o leitor ver uma', async () => {
    mocks.listarConversasDoArquivo.mockResolvedValue([...usadoEm(OUTRO), ...usadoEm(EU)]);

    expect(await autorizarArquivo(pessoa, ARQUIVO)).toBe(true);
  });

  it.each([
    ['DONO', true],
    ['MASTER', true],
    ['OPERADOR', false],
  ])('arquivo fora de mensagem (upload não enviado), %s: %s', async (papel, esperado) => {
    mocks.listarConversasDoArquivo.mockResolvedValue([]);

    expect(await autorizarArquivo({ ...pessoa, papel }, ARQUIVO)).toBe(esperado);
  });

  it('o BOT não lê mídia (nem consulta a conversa)', async () => {
    expect(
      await autorizarArquivo(
        { ...pessoa, papel: 'BOT', origem: 'bot', usuarioId: BOT_ID },
        ARQUIVO,
      ),
    ).toBe(false);

    expect(await autorizarArquivo({ ...pessoa, papel: 'BOT' }, ARQUIVO)).toBe(false);
    expect(mocks.listarConversasDoArquivo).not.toHaveBeenCalled();
  });

  it('o job do sistema lê a mídia do próprio tenant (envio pelo canal, C9)', async () => {
    const sistema = { tenantId: pessoa.tenantId, origem: 'sistema', papel: 'BOT' };

    expect(await autorizarArquivo(sistema, ARQUIVO)).toBe(true);

    expect(
      await autorizarArquivo(
        { ...sistema, tenantId: '00000000-0000-4000-8000-000000000002' },
        ARQUIVO,
      ),
    ).toBe(false);

    expect(await autorizarArquivo(sistema, { ...ARQUIVO, modulo: 'crm' })).toBe(false);
  });

  it('nega outro tenant e arquivo de outro módulo', async () => {
    expect(
      await autorizarArquivo(
        { ...pessoa, tenantId: '00000000-0000-4000-8000-000000000002' },
        ARQUIVO,
      ),
    ).toBe(false);

    expect(await autorizarArquivo(pessoa, { ...ARQUIVO, modulo: 'crm' })).toBe(false);
    expect(await autorizarArquivo(pessoa, undefined)).toBe(false);
  });
});
