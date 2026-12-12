/**
 * @file Testes do resumo do transbordo (S1-D05, TRA-03): visibilidade, permissões de campo de
 * quem olha, teto da IA e a alternativa sem IA.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { encerrarCache } from '#core/cache/cache.js';
import { erroNaoEncontrado } from '#core/errors/app-error.js';
import { obterApiPublica } from '#core/registry/modules.js';
import { lerCamposMarcados } from '#modules/nucleo/atendimento/configuracao/adapters/campos.repository.js';
import { gerarRespostaIA } from '#modules/nucleo/atendimento/services/ia.service.js';
import { podeUsarIA } from '#modules/nucleo/atendimento/services/uso-ia.service.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { lerConversaDoResumo, lerMensagensAteOTransbordo } from '../adapters/resumo.repository.js';
import { lerTransferenciaExecutada } from '../adapters/transferencia.repository.js';
import { gerarResumoComIA, obterResumoDoTransbordo } from './resumo.service.js';

vi.mock('#core/registry/modules.js', () => ({ obterApiPublica: vi.fn() }));

vi.mock('#modules/nucleo/atendimento/configuracao/adapters/campos.repository.js', () => ({
  lerCamposMarcados: vi.fn(),
}));

vi.mock('#modules/nucleo/atendimento/services/ia.service.js', () => ({
  gerarRespostaIA: vi.fn(),
}));

vi.mock('#modules/nucleo/atendimento/services/uso-ia.service.js', () => ({
  podeUsarIA: vi.fn(),
}));

vi.mock('../adapters/resumo.repository.js', () => ({
  lerConversaDoResumo: vi.fn(),
  lerMensagensAteOTransbordo: vi.fn(),
}));

// S2-AJ03: sem transferência pela ferramenta, salvo no teste que a liga.
vi.mock('../adapters/transferencia.repository.js', () => ({
  lerRodadaDaChamada: vi.fn(),
  lerTransferenciaExecutada: vi.fn(async () => null),
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const EU = '00000000-0000-4000-8000-0000000000a1';
const OUTRO = '00000000-0000-4000-8000-0000000000a2';
const CONVERSA = '00000000-0000-4000-8000-0000000000c1';
const PESSOA = '00000000-0000-4000-8000-0000000000e1';

const leitor = (role = 'OPERADOR') => ({ tenantId: TENANT, userId: EU, role });
const conversa = (extra = {}) => ({
  responsavelId: null,
  pessoaId: PESSOA,
  status: 'aberta',
  intencao: 'orcamento',
  desde: new Date('2026-12-07T12:00:00Z'),
  gatilho: 'pedido_do_cliente',
  motivo: 'pedido_do_cliente',
  termo: 'atendente',
  transbordoId: 't1',
  ...extra,
});

let crm;

beforeEach(async () => {
  vi.clearAllMocks();
  await encerrarCache();

  crm = {
    listarCamposLegiveis: vi.fn().mockResolvedValue({
      campos: [{ chave: 'cidade', rotulo: 'Cidade', tipo: 'texto' }],
    }),
    lerContextoPessoa: vi.fn().mockResolvedValue({ situacao: 'ativa', campos: { cidade: 'Itu' } }),
  };

  obterApiPublica.mockReturnValue(crm);
  lerConversaDoResumo.mockResolvedValue(conversa());

  lerMensagensAteOTransbordo.mockResolvedValue([
    { direcao: 'entrada', conteudo: 'quero um orçamento', transcricao: null },
  ]);

  lerCamposMarcados.mockResolvedValue([
    { chave: 'cidade', obrigatorio: true },
    { chave: 'renda', obrigatorio: false },
  ]);

  podeUsarIA.mockResolvedValue({ permitido: true });
  gerarRespostaIA.mockResolvedValue({ semIA: false, texto: 'Cliente quer orçamento.' });
});

describe('visibilidade e permissões', () => {
  it('conversa de outro operador: 404 sem ler mensagens nem o CRM', async () => {
    lerConversaDoResumo.mockResolvedValue(conversa({ responsavelId: OUTRO }));

    await expect(gerarResumoComIA(leitor(), CONVERSA)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });

    expect(lerMensagensAteOTransbordo).not.toHaveBeenCalled();
    expect(crm.lerContextoPessoa).not.toHaveBeenCalled();
    expect(gerarRespostaIA).not.toHaveBeenCalled();
  });

  it('lê o CRM com o ator de quem olha e só pede os campos legíveis a ele', async () => {
    const resposta = await obterResumoDoTransbordo(leitor(), CONVERSA);

    expect(crm.lerContextoPessoa).toHaveBeenCalledWith(
      { tenantId: TENANT, usuarioId: EU, papel: 'OPERADOR', origem: 'usuario' },
      PESSOA,
      { campos: ['cidade'] },
    );

    expect(resposta.dados).toEqual({
      situacao: 'ok',
      itens: [{ chave: 'cidade', rotulo: 'Cidade', tipo: 'texto', valor: 'Itu' }],
    });
  });

  it('CRM recusa o leitor (404): sem dados, o motivo e o resumo continuam', async () => {
    crm.lerContextoPessoa.mockRejectedValue(erroNaoEncontrado('x'));

    const resposta = await obterResumoDoTransbordo(leitor(), CONVERSA);

    expect(resposta.dados).toEqual({ situacao: 'sem_acesso', itens: [] });
    expect(resposta.transbordo.termo).toBe('atendente');
    expect(resposta.resumo.linhas).toEqual(['quero um orçamento']);
  });

  it('sem transbordo em vigor ou resolvida: nada', async () => {
    lerConversaDoResumo.mockResolvedValue(conversa({ desde: null }));
    expect(await obterResumoDoTransbordo(leitor(), CONVERSA)).toEqual({ transbordo: null });

    lerConversaDoResumo.mockResolvedValue(conversa({ status: 'resolvida' }));
    expect(await obterResumoDoTransbordo(leitor(), CONVERSA)).toEqual({ transbordo: null });
  });
});

describe('transferência pela ferramenta (S2-AJ03)', () => {
  it('sem transferência: `transferencia` nula', async () => {
    expect((await obterResumoDoTransbordo(leitor(), CONVERSA)).transferencia).toBeNull();
  });

  it('com a ferramenta executada no transbordo em vigor: o resumo do bot, o motivo e a etapa', async () => {
    lerTransferenciaExecutada.mockResolvedValueOnce({
      chamadaId: 'c1',
      entrada: {
        resumo: 'Quer 3 kits para a loja de Itu, prazo de 10 dias.',
        motivo: 'pediu_orcamento',
        etapaDestino: 'Proposta',
      },
      saida: { transferida: true, etapa: { situacao: 'movida', nome: 'Proposta' } },
      executadaEm: new Date('2026-12-07T12:00:01Z'),
    });

    const resposta = await obterResumoDoTransbordo(leitor(), CONVERSA);

    expect(lerTransferenciaExecutada).toHaveBeenCalledWith(TENANT, {
      conversaId: CONVERSA,
      ferramenta: 'transferir_para_equipe',
    });

    expect(resposta.transferencia).toEqual({
      resumo: 'Quer 3 kits para a loja de Itu, prazo de 10 dias.',
      motivo: 'pediu_orcamento',
      rotuloDoMotivo: 'pediu orçamento',
      etapaDestino: 'Proposta',
      etapa: 'movida',
      em: '2026-12-07T12:00:01.000Z',
    });
  });

  it('titular anonimizado (entrada apagada): nada do bot aparece', async () => {
    lerTransferenciaExecutada.mockResolvedValueOnce({
      chamadaId: 'c1',
      entrada: null,
      saida: null,
      executadaEm: new Date('2026-12-07T12:00:01Z'),
    });

    expect((await obterResumoDoTransbordo(leitor(), CONVERSA)).transferencia).toBeNull();
  });
});

describe('IA', () => {
  it('o GET não chama a IA e diz que dá para pedir', async () => {
    const resposta = await obterResumoDoTransbordo(leitor(), CONVERSA);

    expect(gerarRespostaIA).not.toHaveBeenCalled();
    expect(resposta).toMatchObject({ resumo: { origem: 'mensagens' }, podeResumirComIa: true });
  });

  it('o POST gera uma vez; as leituras seguintes usam o cache', async () => {
    const gerado = await gerarResumoComIA(leitor(), CONVERSA);
    const relido = await obterResumoDoTransbordo(leitor('DONO'), CONVERSA);

    await gerarResumoComIA(leitor(), CONVERSA);

    expect(gerado.resumo).toEqual({ origem: 'ia', linhas: ['Cliente quer orçamento.'] });
    expect(relido.resumo).toEqual(gerado.resumo);
    expect(gerarRespostaIA).toHaveBeenCalledTimes(1);
  });

  it('conteúdo apagado ou anonimizado não reaproveita o resumo antigo', async () => {
    await gerarResumoComIA(leitor(), CONVERSA);

    lerMensagensAteOTransbordo.mockResolvedValue([
      { direcao: 'entrada', conteudo: null, transcricao: null },
    ]);

    const resposta = await obterResumoDoTransbordo(leitor(), CONVERSA);

    expect(resposta.resumo).toEqual({ origem: 'mensagens', linhas: [] });
  });

  it.each([
    ['teto atingido', () => gerarRespostaIA.mockResolvedValue({ semIA: true, motivo: 'teto' })],
    ['provedor falha', () => gerarRespostaIA.mockRejectedValue(new Error('fora'))],
  ])('%s: alternativa sem IA, sem erro', async (_caso, preparar) => {
    preparar();

    const resposta = await gerarResumoComIA(leitor(), CONVERSA);

    expect(resposta).toMatchObject({
      resumo: { origem: 'mensagens', linhas: ['quero um orçamento'] },
      podeResumirComIa: false,
    });
  });

  it('MASTER não gasta IA', async () => {
    const resposta = await gerarResumoComIA(leitor('MASTER'), CONVERSA);

    expect(gerarRespostaIA).not.toHaveBeenCalled();
    expect(resposta.podeResumirComIa).toBe(false);
  });
});
