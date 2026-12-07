/**
 * @file Testes do status de template pelo webhook (S1-F02): tenant pela WABA, motivo e idempotência.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { criarNotificacoes } from '#core/notificacoes/notificacoes.js';
import { featureAtiva } from '#core/tenant/feature-flags.js';

import {
  aplicarStatusDaMeta,
  localizarTemplate,
  tenantsDaWaba,
} from '../adapters/status.repository.js';
import { tratarStatusDeTemplate } from './status.service.js';

vi.mock('#core/notificacoes/notificacoes.js', () => ({
  criarNotificacoes: vi.fn(),
  donosAtivosDoTenant: async () => ['dono-1'],
}));

vi.mock('#core/tenant/feature-flags.js', () => ({ featureAtiva: vi.fn() }));
vi.mock('#core/tenant/module-access.js', () => ({ moduloAtivo: async () => true }));

vi.mock('#modules/nucleo/atendimento/adapters/canal-com-erro.repository.js', () => ({
  listarMasterAtivos: async () => [],
}));

vi.mock('../adapters/status.repository.js', () => ({
  aplicarStatusDaMeta: vi.fn(),
  localizarTemplate: vi.fn(),
  tenantsDaWaba: vi.fn(),
}));

const EVENTO = 1_765_000_000;
const QUANDO = new Date('2025-12-06T05:46:40.000Z');
const entrada = (value = {}) => ({
  wabaId: '123',
  eventoEm: EVENTO,
  value: {
    event: 'APPROVED',
    message_template_id: '9988776655443322',
    message_template_name: 'boas_vindas',
    message_template_language: 'pt_BR',
    ...value,
  },
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  featureAtiva.mockResolvedValue(true);
  tenantsDaWaba.mockResolvedValue(['t1']);
  localizarTemplate.mockResolvedValue({ templateId: 'tpl', envioEmAberto: false });

  aplicarStatusDaMeta.mockImplementation(async (_t, id, { estado }) => ({
    id,
    nome: 'boas_vindas',
    estado,
  }));
});

describe('tratarStatusDeTemplate', () => {
  it.each([
    ['APPROVED', 'aprovado'],
    ['PENDING', 'em_aprovacao'],
    ['REINSTATED', 'aprovado'],
  ])('%s → %s, sem motivo e sem aviso', async (event, estado) => {
    expect(await tratarStatusDeTemplate(entrada({ event }))).toEqual({ atualizado: true });

    expect(aplicarStatusDaMeta).toHaveBeenCalledWith(
      't1',
      'tpl',
      expect.objectContaining({ estado, motivo: null, eventoEm: QUANDO }),
    );

    expect(criarNotificacoes).not.toHaveBeenCalled();
  });

  it('rejeitado: grava o motivo em português e avisa a gestão', async () => {
    await tratarStatusDeTemplate(entrada({ event: 'REJECTED', reason: 'INVALID_FORMAT' }));

    const [, , status] = aplicarStatusDaMeta.mock.calls[0];

    expect(status.estado).toBe('rejeitado');
    expect(status.motivo).toMatch(/formato foi recusado/);
    expect(status.erroExterno).toBe('INVALID_FORMAT');

    expect(criarNotificacoes).toHaveBeenCalledWith('t1', [
      expect.objectContaining({ usuarioId: 'dono-1', tipo: 'template_status' }),
    ]);
  });

  it('motivo desconhecido nunca vira texto da Meta na tela', async () => {
    await tratarStatusDeTemplate(entrada({ event: 'REJECTED', reason: 'texto livre da Meta' }));

    const [, , status] = aplicarStatusDaMeta.mock.calls[0];

    expect(status.motivo).toBe('A Meta recusou o template na análise.');
    expect(status.erroExterno).toBeNull();
  });

  it('evento repetido ou velho (o banco não muda) não avisa', async () => {
    aplicarStatusDaMeta.mockResolvedValue(null);

    expect(await tratarStatusDeTemplate(entrada({ event: 'REJECTED' }))).toEqual({
      atualizado: false,
    });

    expect(criarNotificacoes).not.toHaveBeenCalled();
  });

  it('WABA desconhecida, evento sem mudança, flag desligada e template de fora: descarta', async () => {
    tenantsDaWaba.mockResolvedValueOnce([]);

    expect(await tratarStatusDeTemplate(entrada())).toEqual({ descartado: 'waba_desconhecida' });

    expect(await tratarStatusDeTemplate(entrada({ event: 'FLAGGED' }))).toEqual({
      descartado: 'evento_sem_mudanca',
    });

    featureAtiva.mockResolvedValueOnce(false);

    expect(await tratarStatusDeTemplate(entrada())).toEqual({
      descartado: 'template_desconhecido',
    });

    expect(aplicarStatusDaMeta).not.toHaveBeenCalled();
  });

  it('webhook antes de o envio gravar o id: lança para o job repetir', async () => {
    localizarTemplate.mockResolvedValue({ templateId: null, envioEmAberto: true });

    await expect(tratarStatusDeTemplate(entrada())).rejects.toThrow('sem id da Meta');
  });
});
