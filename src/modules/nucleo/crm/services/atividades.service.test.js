import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  atualizarAtividade,
  buscarAtividade,
  criarAtividade,
  excluirAtividade,
  listarAtividadesDoLead,
  registrarConcluidaUmaVez,
} from '../adapters/crm-activities.repository.js';
import {
  editarAtividade,
  listarAtividades,
  listarTiposDeAtividade,
  registrarAtividade,
  registrarResumoDaConversa,
  removerAtividade,
} from './atividades.service.js';

vi.mock('../adapters/crm-activities.repository.js', () => ({
  listarAtividadesDoLead: vi.fn(),
  buscarAtividade: vi.fn(),
  criarAtividade: vi.fn(),
  atualizarAtividade: vi.fn(),
  excluirAtividade: vi.fn(),
  registrarConcluidaUmaVez: vi.fn(),
}));

vi.mock('./field-schema.service.js', () => ({
  obterSchemaCampos: vi.fn(async () => ({
    listas: {
      tipo_atividade: [
        { key: 'ligacao', label: 'Ligação', ativo: true },
        { key: 'whatsapp', label: 'WhatsApp', ativo: true },
        { key: 'fax', label: 'Fax', ativo: false },
      ],
    },
  })),
}));

const TENANT = 'tenant-1';
const LEAD = 'lead-1';
const AGORA = new Date('2026-10-16T15:00:00Z');

const linha = (extra = {}) => ({
  id: 'at-1',
  lead_id: LEAD,
  tipo: 'ligacao',
  titulo: 'Ligar',
  notas: null,
  agendada_para: null,
  concluida_em: null,
  autor_id: 'u-1',
  autor_nome: 'Dono',
  autor_papel: 'DONO',
  created_at: AGORA,
  updated_at: AGORA,
  ...extra,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(AGORA);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('listarTiposDeAtividade', () => {
  it('todas as opções, com `ativo`, sem depender da tela de Listas', async () => {
    await expect(listarTiposDeAtividade(TENANT)).resolves.toEqual([
      { key: 'ligacao', label: 'Ligação', color: undefined, ativo: true },
      { key: 'whatsapp', label: 'WhatsApp', color: undefined, ativo: true },
      { key: 'fax', label: 'Fax', color: undefined, ativo: false },
    ]);
  });
});

describe('registrarAtividade', () => {
  it('grava a origem quando vem e devolve `null` sem ela', async () => {
    const entrada = { tipo: 'ligacao', titulo: 'Agendamento: Corte' };

    criarAtividade.mockResolvedValueOnce(linha({ origem: 'agenda' }));

    await expect(
      registrarAtividade(TENANT, LEAD, { ...entrada, origem: 'agenda' }),
    ).resolves.toMatchObject({ origem: 'agenda' });

    expect(criarAtividade).toHaveBeenLastCalledWith(
      TENANT,
      LEAD,
      expect.objectContaining({ origem: 'agenda' }),
    );

    // Mesmo título, registrada à mão (ou antiga, sem a coluna): sem origem.
    criarAtividade.mockResolvedValueOnce(linha());

    await expect(registrarAtividade(TENANT, LEAD, entrada)).resolves.toMatchObject({
      origem: null,
    });

    expect(criarAtividade).toHaveBeenLastCalledWith(
      TENANT,
      LEAD,
      expect.objectContaining({ origem: null }),
    );
  });

  it('em aberto por padrão; `concluida: true` grava a conclusão agora', async () => {
    criarAtividade.mockResolvedValue(linha());
    await registrarAtividade(TENANT, LEAD, { tipo: 'ligacao', titulo: 'Ligar' }, 'u-1');

    expect(criarAtividade).toHaveBeenLastCalledWith(
      TENANT,
      LEAD,
      expect.objectContaining({ concluidaEm: null, autorId: 'u-1' }),
    );

    await registrarAtividade(
      TENANT,
      LEAD,
      { tipo: 'ligacao', titulo: 'Liguei', concluida: true },
      'u-1',
    );

    expect(criarAtividade).toHaveBeenLastCalledWith(
      TENANT,
      LEAD,
      expect.objectContaining({ concluidaEm: AGORA }),
    );
  });

  it('formata pra API (camelCase, autor com nome)', async () => {
    criarAtividade.mockResolvedValueOnce(linha());

    await expect(
      registrarAtividade(TENANT, LEAD, { tipo: 'ligacao', titulo: 'Ligar' }),
    ).resolves.toMatchObject({
      id: 'at-1',
      leadId: LEAD,
      concluidaEm: null,
      autor: { id: 'u-1', nome: 'Dono', papel: 'DONO' },
    });
  });

  it('tipo fora da lista ou desativado → 400; lead na lixeira → 404', async () => {
    await expect(registrarAtividade(TENANT, LEAD, { tipo: 'pombo', titulo: 'x' })).rejects.toThrow(
      '"pombo" não é um tipo de atividade',
    );

    await expect(registrarAtividade(TENANT, LEAD, { tipo: 'fax', titulo: 'x' })).rejects.toThrow(
      'está desativado',
    );

    criarAtividade.mockResolvedValueOnce(undefined);

    await expect(
      registrarAtividade(TENANT, LEAD, { tipo: 'ligacao', titulo: 'x' }),
    ).rejects.toThrow('Lead não encontrado');
  });
});

describe('editarAtividade', () => {
  it('concluir grava a data; concluir de novo não muda; reabrir limpa', async () => {
    atualizarAtividade.mockResolvedValue(linha());

    buscarAtividade.mockResolvedValueOnce(linha());
    await editarAtividade(TENANT, LEAD, 'at-1', { concluida: true });

    expect(atualizarAtividade).toHaveBeenLastCalledWith(TENANT, LEAD, 'at-1', {
      concluidaEm: AGORA,
    });

    buscarAtividade.mockResolvedValueOnce(
      linha({ concluida_em: new Date('2026-10-01T00:00:00Z') }),
    );

    await editarAtividade(TENANT, LEAD, 'at-1', { concluida: true, titulo: 'Novo' });
    expect(atualizarAtividade).toHaveBeenLastCalledWith(TENANT, LEAD, 'at-1', { titulo: 'Novo' });

    buscarAtividade.mockResolvedValueOnce(linha({ concluida_em: AGORA }));
    await editarAtividade(TENANT, LEAD, 'at-1', { concluida: false });

    expect(atualizarAtividade).toHaveBeenLastCalledWith(TENANT, LEAD, 'at-1', {
      concluidaEm: null,
    });
  });

  it('tipo desativado só passa se a atividade já tinha ele', async () => {
    atualizarAtividade.mockResolvedValue(linha({ tipo: 'fax' }));
    buscarAtividade.mockResolvedValueOnce(linha({ tipo: 'fax' }));

    await expect(editarAtividade(TENANT, LEAD, 'at-1', { tipo: 'fax' })).resolves.toMatchObject({
      tipo: 'fax',
    });

    buscarAtividade.mockResolvedValueOnce(linha());

    await expect(editarAtividade(TENANT, LEAD, 'at-1', { tipo: 'fax' })).rejects.toThrow(
      'está desativado',
    );
  });

  it('atividade de outro lead (ou lead na lixeira) → 404', async () => {
    buscarAtividade.mockResolvedValueOnce(undefined);

    await expect(editarAtividade(TENANT, LEAD, 'at-x', { titulo: 'x' })).rejects.toThrow(
      'Atividade não encontrada',
    );

    expect(atualizarAtividade).not.toHaveBeenCalled();
  });
});

describe('listar e remover', () => {
  it('lead inexistente → 404; atividade inexistente → 404', async () => {
    listarAtividadesDoLead.mockResolvedValueOnce(undefined);
    await expect(listarAtividades(TENANT, LEAD)).rejects.toThrow('Lead não encontrado');

    excluirAtividade.mockResolvedValueOnce(undefined);

    await expect(removerAtividade(TENANT, LEAD, 'at-x')).rejects.toThrow(
      'Atividade não encontrada',
    );

    excluirAtividade.mockResolvedValueOnce({ id: 'at-1' });
    await expect(removerAtividade(TENANT, LEAD, 'at-1')).resolves.toEqual({ removido: true });
  });
});

describe('registrarResumoDaConversa (S1-B10)', () => {
  const dados = { resumo: 'Quer orçamento.', referencia: 'conversa:c-1' };

  it('grava concluída, tipo WhatsApp, com a referência na última linha das notas', async () => {
    registrarConcluidaUmaVez.mockResolvedValue({
      atividade: linha({ tipo: 'whatsapp', concluida_em: AGORA }),
      criada: true,
    });

    await expect(registrarResumoDaConversa(TENANT, LEAD, dados, 'bot-1')).resolves.toMatchObject({
      criada: true,
      atividade: { tipo: 'whatsapp', concluidaEm: AGORA },
    });

    expect(registrarConcluidaUmaVez).toHaveBeenCalledWith(TENANT, LEAD, {
      tipo: 'whatsapp',
      titulo: 'Resumo da conversa no WhatsApp',
      notas: 'Quer orçamento.\n\nRef.: conversa:c-1',
      referencia: 'Ref.: conversa:c-1',
      concluidaEm: AGORA,
      autorId: 'bot-1',
    });
  });

  it('repetido: devolve a existente com criada false', async () => {
    registrarConcluidaUmaVez.mockResolvedValue({ atividade: linha(), criada: false });

    await expect(registrarResumoDaConversa(TENANT, LEAD, dados)).resolves.toMatchObject({
      criada: false,
    });
  });

  it('pessoa na lixeira → 404', async () => {
    registrarConcluidaUmaVez.mockResolvedValue(undefined);

    await expect(registrarResumoDaConversa(TENANT, LEAD, dados)).rejects.toThrow(
      'Lead não encontrado',
    );
  });
});
