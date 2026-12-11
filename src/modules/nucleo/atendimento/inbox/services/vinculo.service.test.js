/**
 * @file Testes do vínculo manual (S1-E06): visibilidade da conversa, pessoa conferida pelo CRM,
 * conflito sem troca, idempotência e aviso só quando grava.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AppError } from '#core/errors/app-error.js';
import { obterApiPublica } from '#core/registry/modules.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { buscarConversaParaVinculo, gravarVinculo } from '../adapters/vinculo.repository.js';
import { TIPOS_DE_AVISO } from '../constants.js';
import { avisarConversa } from '../tempo-real.publico.js';
import { buscarPessoasDaConversa, vincularPessoaAConversa } from './vinculo.service.js';

vi.mock('../adapters/vinculo.repository.js', () => ({
  buscarConversaParaVinculo: vi.fn(),
  gravarVinculo: vi.fn(),
}));

vi.mock('../tempo-real.publico.js', () => ({ avisarConversa: vi.fn() }));
vi.mock('#core/registry/modules.js', () => ({ obterApiPublica: vi.fn() }));

const TENANT = '00000000-0000-4000-8000-000000000001';
const USUARIO = '00000000-0000-4000-8000-0000000000a1';
const OUTRO = '00000000-0000-4000-8000-0000000000a2';
const CONVERSA = '00000000-0000-4000-8000-0000000000c1';
const CONTATO = '00000000-0000-4000-8000-0000000000d1';
const PESSOA = '00000000-0000-4000-8000-0000000000e1';
const OUTRA_PESSOA = '00000000-0000-4000-8000-0000000000e2';

const OPERADOR = { tenantId: TENANT, userId: USUARIO, role: 'OPERADOR' };
const DONO = { tenantId: TENANT, userId: USUARIO, role: 'DONO' };
const CONVERSA_SEM_PESSOA = {
  id: CONVERSA,
  contatoId: CONTATO,
  responsavelId: USUARIO,
  leadId: null,
  contatoLeadId: null,
};

const buscarParaVinculo = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  buscarParaVinculo.mockResolvedValue({ itens: [{ pessoaId: PESSOA }] });
  obterApiPublica.mockReturnValue({ buscarPessoasParaVinculo: buscarParaVinculo });
  buscarConversaParaVinculo.mockResolvedValue(CONVERSA_SEM_PESSOA);
  gravarVinculo.mockResolvedValue(undefined);
  avisarConversa.mockResolvedValue(undefined);
});

describe('buscarPessoasDaConversa', () => {
  it('repassa a busca à API do CRM com o ator humano do leitor', async () => {
    const itens = await buscarPessoasDaConversa(OPERADOR, CONVERSA, { busca: 'Ana' });

    expect(itens).toEqual({ itens: [{ pessoaId: PESSOA }] });

    expect(buscarParaVinculo).toHaveBeenCalledWith(
      { tenantId: TENANT, usuarioId: USUARIO, papel: 'OPERADOR', origem: 'usuario' },
      { busca: 'Ana' },
    );
  });

  it('conversa de outro atendente (OPERADOR): 404, sem consultar o CRM', async () => {
    buscarConversaParaVinculo.mockResolvedValue({ ...CONVERSA_SEM_PESSOA, responsavelId: OUTRO });

    await expect(
      buscarPessoasDaConversa(OPERADOR, CONVERSA, { busca: 'Ana' }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });

    expect(buscarParaVinculo).not.toHaveBeenCalled();
  });

  it('DONO vê qualquer conversa; conversa inexistente: 404', async () => {
    buscarConversaParaVinculo.mockResolvedValue({ ...CONVERSA_SEM_PESSOA, responsavelId: OUTRO });
    await buscarPessoasDaConversa(DONO, CONVERSA, { busca: 'Ana' });
    expect(buscarParaVinculo).toHaveBeenCalledTimes(1);

    buscarConversaParaVinculo.mockResolvedValue(null);

    await expect(buscarPessoasDaConversa(DONO, CONVERSA, { busca: 'Ana' })).rejects.toBeInstanceOf(
      AppError,
    );
  });
});

describe('vincularPessoaAConversa', () => {
  it('contato e conversa sem pessoa: grava o vínculo e avisa a conversa', async () => {
    expect(await vincularPessoaAConversa(OPERADOR, CONVERSA, PESSOA)).toEqual({
      conversaId: CONVERSA,
      pessoaId: PESSOA,
      alterou: true,
    });

    expect(buscarParaVinculo).toHaveBeenCalledWith(expect.any(Object), { ids: [PESSOA] });

    expect(gravarVinculo).toHaveBeenCalledWith(TENANT, {
      conversaId: CONVERSA,
      contatoId: CONTATO,
      pessoaId: PESSOA,
      usuarioId: USUARIO,
    });

    expect(avisarConversa).toHaveBeenCalledWith(TENANT, CONVERSA, TIPOS_DE_AVISO.CONVERSA);
  });

  it('pessoa que o CRM não devolve (oculta, lixeira ou anonimizada): 404, nada gravado', async () => {
    buscarParaVinculo.mockResolvedValue({ itens: [] });

    await expect(vincularPessoaAConversa(OPERADOR, CONVERSA, PESSOA)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });

    expect(gravarVinculo).not.toHaveBeenCalled();
    expect(avisarConversa).not.toHaveBeenCalled();
  });

  it('ligado a OUTRA pessoa (no contato ou na conversa): 409, sem trocar nem avisar', async () => {
    buscarConversaParaVinculo.mockResolvedValue({
      ...CONVERSA_SEM_PESSOA,
      contatoLeadId: OUTRA_PESSOA,
    });

    await expect(vincularPessoaAConversa(OPERADOR, CONVERSA, PESSOA)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
    });

    buscarConversaParaVinculo.mockResolvedValue({ ...CONVERSA_SEM_PESSOA, leadId: OUTRA_PESSOA });

    await expect(vincularPessoaAConversa(OPERADOR, CONVERSA, PESSOA)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
    });

    expect(gravarVinculo).not.toHaveBeenCalled();
    expect(avisarConversa).not.toHaveBeenCalled();
  });

  it('já ligada à mesma pessoa: sucesso sem gravar e sem aviso', async () => {
    buscarConversaParaVinculo.mockResolvedValue({
      ...CONVERSA_SEM_PESSOA,
      leadId: PESSOA,
      contatoLeadId: PESSOA,
    });

    expect(await vincularPessoaAConversa(OPERADOR, CONVERSA, PESSOA)).toEqual({
      conversaId: CONVERSA,
      pessoaId: PESSOA,
      alterou: false,
    });

    expect(gravarVinculo).not.toHaveBeenCalled();
    expect(avisarConversa).not.toHaveBeenCalled();
  });

  it('conversa que o leitor não vê: 404 antes de consultar o CRM', async () => {
    buscarConversaParaVinculo.mockResolvedValue({ ...CONVERSA_SEM_PESSOA, responsavelId: OUTRO });

    await expect(vincularPessoaAConversa(OPERADOR, CONVERSA, PESSOA)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });

    expect(buscarParaVinculo).not.toHaveBeenCalled();
  });
});
