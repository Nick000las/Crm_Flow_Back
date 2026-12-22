/* eslint-disable no-magic-numbers -- cargas, limites e tamanhos de fixture */
/**
 * @file Testes de atribuir e transferir conversa (S1-E03): papéis, visibilidade, destino válido,
 * corrida (409), idempotência e aviso só quando grava.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { avisoDeLimite } from '#modules/nucleo/atendimento/roteamento/roteamento.publico.js';
import { avisarSemFalhar } from '#modules/nucleo/atendimento/services/avisar-conversa.service.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import {
  buscarDonoDaConversa,
  listarHistoricoDaConversa,
  trocarDono,
  usuarioPodeReceber,
} from '../adapters/atribuicao.repository.js';
import { TIPOS_DE_AVISO } from '../constants.js';
import { atribuirConversa, historicoDaConversa, transferirConversa } from './atribuicao.service.js';

vi.mock('../adapters/atribuicao.repository.js', () => ({
  buscarDonoDaConversa: vi.fn(),
  listarDestinosPossiveis: vi.fn(),
  listarHistoricoDaConversa: vi.fn(),
  trocarDono: vi.fn(),
  usuarioPodeReceber: vi.fn(),
}));

vi.mock('#modules/nucleo/atendimento/services/avisar-conversa.service.js', () => ({
  avisarSemFalhar: vi.fn(),
}));

vi.mock('#modules/nucleo/atendimento/roteamento/roteamento.publico.js', () => ({
  avisoDeLimite: vi.fn(),
  situacaoDosAtendentes: vi.fn(),
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const EU = '00000000-0000-4000-8000-0000000000a1';
const OUTRO = '00000000-0000-4000-8000-0000000000a2';
const CONVERSA = '00000000-0000-4000-8000-0000000000c1';

const OPERADOR = { tenantId: TENANT, userId: EU, role: 'OPERADOR' };
const DONO = { tenantId: TENANT, userId: EU, role: 'DONO' };
const MASTER = { tenantId: TENANT, userId: EU, role: 'MASTER' };

beforeEach(() => {
  vi.clearAllMocks();
  buscarDonoDaConversa.mockResolvedValue({ responsavelId: null });
  usuarioPodeReceber.mockResolvedValue(true);
  trocarDono.mockResolvedValue({ gravou: true, eventoId: 'ev1' });
  avisarSemFalhar.mockResolvedValue(undefined);
  avisoDeLimite.mockResolvedValue(null);
});

describe('aviso de limite na atribuição manual (S3-C03, EQP-04)', () => {
  it('passa do limite: grava assim mesmo e devolve o aviso', async () => {
    avisoDeLimite.mockResolvedValue({ codigo: 'acima_do_limite', abertas: 4, limite: 3 });

    const resposta = await atribuirConversa(DONO, CONVERSA, { paraUsuarioId: OUTRO });

    expect(trocarDono).toHaveBeenCalled();
    expect(avisoDeLimite).toHaveBeenCalledWith(TENANT, OUTRO);

    expect(resposta).toMatchObject({
      responsavelId: OUTRO,
      alterou: true,
      aviso: { codigo: 'acima_do_limite', abertas: 4, limite: 3 },
    });
  });

  it('dentro do limite ou sem limite: sem o campo `aviso`', async () => {
    const resposta = await transferirConversa(DONO, CONVERSA, { paraUsuarioId: OUTRO });

    expect(resposta).not.toHaveProperty('aviso');
  });

  it('falha ao ler o limite não desfaz a troca (sem aviso)', async () => {
    avisoDeLimite.mockRejectedValue(new Error('banco'));

    const resposta = await atribuirConversa(DONO, CONVERSA, { paraUsuarioId: OUTRO });

    expect(resposta).toMatchObject({ alterou: true });
    expect(resposta).not.toHaveProperty('aviso');
  });
});

describe('atribuirConversa', () => {
  it('OPERADOR pega conversa sem dono, grava o evento e avisa', async () => {
    const resposta = await atribuirConversa(OPERADOR, CONVERSA, {});

    expect(resposta).toMatchObject({ responsavelId: EU, alterou: true });

    expect(trocarDono).toHaveBeenCalledWith(TENANT, {
      conversaId: CONVERSA,
      esperadoId: null,
      paraUsuarioId: EU,
      autorId: EU,
      tipo: 'atribuicao',
    });

    expect(avisarSemFalhar).toHaveBeenCalledWith(TENANT, CONVERSA, TIPOS_DE_AVISO.ATRIBUICAO, {});
  });

  it('OPERADOR não pega conversa de outro: 404 (não a vê)', async () => {
    buscarDonoDaConversa.mockResolvedValue({ responsavelId: OUTRO });

    await expect(atribuirConversa(OPERADOR, CONVERSA, {})).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });

    expect(trocarDono).not.toHaveBeenCalled();
  });

  it('OPERADOR não atribui a outra pessoa: 403', async () => {
    await expect(
      atribuirConversa(OPERADOR, CONVERSA, { paraUsuarioId: OUTRO }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.FORBIDDEN });
  });

  it('MASTER só lê: 403', async () => {
    await expect(atribuirConversa(MASTER, CONVERSA, {})).rejects.toMatchObject({
      statusCode: HTTP_STATUS.FORBIDDEN,
    });
  });

  it('DONO atribui a alguém e avisa com o responsável anterior', async () => {
    buscarDonoDaConversa.mockResolvedValue({ responsavelId: EU });

    await atribuirConversa(DONO, CONVERSA, { paraUsuarioId: OUTRO });

    expect(trocarDono).toHaveBeenCalledWith(
      TENANT,
      expect.objectContaining({ esperadoId: EU, paraUsuarioId: OUTRO }),
    );

    expect(avisarSemFalhar).toHaveBeenCalledWith(TENANT, CONVERSA, TIPOS_DE_AVISO.ATRIBUICAO, {
      responsavelAnteriorId: EU,
    });
  });

  it('já ser o dono: sucesso sem gravar nem avisar', async () => {
    buscarDonoDaConversa.mockResolvedValue({ responsavelId: EU });

    expect(await atribuirConversa(OPERADOR, CONVERSA, {})).toMatchObject({ alterou: false });
    expect(trocarDono).not.toHaveBeenCalled();
    expect(avisarSemFalhar).not.toHaveBeenCalled();
  });

  it('perdeu a corrida: 409 e nenhum aviso', async () => {
    trocarDono.mockResolvedValue({ gravou: false });

    await expect(atribuirConversa(OPERADOR, CONVERSA, {})).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
    });

    expect(avisarSemFalhar).not.toHaveBeenCalled();
  });

  it('destino inativo ou sem acesso: 400', async () => {
    usuarioPodeReceber.mockResolvedValue(false);

    await expect(atribuirConversa(DONO, CONVERSA, { paraUsuarioId: OUTRO })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
    });
  });
});

describe('transferirConversa', () => {
  beforeEach(() => buscarDonoDaConversa.mockResolvedValue({ responsavelId: EU }));

  it('OPERADOR transfere a sua, com nota', async () => {
    await transferirConversa(OPERADOR, CONVERSA, { paraUsuarioId: OUTRO, nota: 'Cliente VIP' });

    expect(trocarDono).toHaveBeenCalledWith(TENANT, {
      conversaId: CONVERSA,
      esperadoId: EU,
      paraUsuarioId: OUTRO,
      autorId: EU,
      tipo: 'transferencia',
      nota: 'Cliente VIP',
    });

    expect(avisarSemFalhar).toHaveBeenCalledWith(TENANT, CONVERSA, TIPOS_DE_AVISO.ATRIBUICAO, {
      responsavelAnteriorId: EU,
    });
  });

  it('OPERADOR não transfere conversa sem dono: 403', async () => {
    buscarDonoDaConversa.mockResolvedValue({ responsavelId: null });

    await expect(
      transferirConversa(OPERADOR, CONVERSA, { paraUsuarioId: OUTRO }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.FORBIDDEN });
  });

  it('DONO transfere conversa de qualquer um', async () => {
    buscarDonoDaConversa.mockResolvedValue({ responsavelId: OUTRO });

    await transferirConversa(DONO, CONVERSA, { paraUsuarioId: EU });

    expect(trocarDono).toHaveBeenCalledWith(
      TENANT,
      expect.objectContaining({ esperadoId: OUTRO, paraUsuarioId: EU }),
    );
  });

  it('para quem já é o dono: 400', async () => {
    await expect(
      transferirConversa(OPERADOR, CONVERSA, { paraUsuarioId: EU }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.BAD_REQUEST });
  });

  it('MASTER: 403', async () => {
    await expect(
      transferirConversa(MASTER, CONVERSA, { paraUsuarioId: OUTRO }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.FORBIDDEN });
  });

  it('conversa de outro tenant (inexistente): 404', async () => {
    buscarDonoDaConversa.mockResolvedValue(null);

    await expect(
      transferirConversa(DONO, CONVERSA, { paraUsuarioId: OUTRO }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });
  });
});

describe('historicoDaConversa', () => {
  it('o MASTER lê; devolve nomes e a data em ISO', async () => {
    listarHistoricoDaConversa.mockResolvedValue([
      {
        id: 'e1',
        tipo: 'transferencia',
        criadoEm: new Date('2026-12-06T10:00:00Z'),
        nota: 'Cliente VIP',
        autorId: EU,
        autorNome: 'Ana',
        deUsuarioId: EU,
        deNome: 'Ana',
        paraUsuarioId: OUTRO,
        paraNome: 'Beto',
      },
    ]);

    const { itens } = await historicoDaConversa(MASTER, CONVERSA);

    expect(itens[0]).toMatchObject({
      criadoEm: '2026-12-06T10:00:00.000Z',
      autor: { id: EU, nome: 'Ana' },
      para: { id: OUTRO, nome: 'Beto' },
      nota: 'Cliente VIP',
    });
  });

  it('OPERADOR sem acesso à conversa: 404', async () => {
    buscarDonoDaConversa.mockResolvedValue({ responsavelId: OUTRO });

    await expect(historicoDaConversa(OPERADOR, CONVERSA)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });
  });
});
