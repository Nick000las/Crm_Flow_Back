import { randomUUID } from 'node:crypto';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { definirGanchoDePausarOBot } from './api-do-crm.js';
import { obterFerramenta } from './catalogo.js';
import { AUTONOMIAS } from './constants.js';
import { descreverEntrada } from './definicao.js';
import { sanearResumo } from './transferir-para-equipe.ferramenta.js';

/**
 * S2-AJ03 (b): a ferramenta `transferir_para_equipe` (contrato, entrada saneada, motivo da lista
 * fechada) e o que o `executar` faz: o transbordo pelo caminho do S1-D04 e a etapa só pela regra
 * do `mover_etapa` (decisão 7: ganho e perdido nunca; etapa que para o bot só com aprovação).
 */

const mocks = vi.hoisted(() => ({
  api: { resolverMovimentoDeEtapa: vi.fn(), moverEtapaDaOportunidade: vi.fn() },
  transferirParaEquipe: vi.fn(),
}));

vi.mock('#core/registry/modules.js', () => ({ obterApiPublica: () => mocks.api }));

vi.mock('../transbordo/services/transferencia.service.js', () => ({
  transferirParaEquipe: mocks.transferirParaEquipe,
}));

const TENANT = randomUUID();
const BOT = randomUUID();
const PESSOA = randomUUID();
const CONVERSA = randomUUID();
const CHAMADA = randomUUID();
const DONA = randomUUID();
const ACIMA_DO_LIMITE = 501;
const RESUMO = 'Joana, de Itu, quer 3 kits pro para a loja e precisa receber em 10 dias.';
const ator = { tenantId: TENANT, usuarioId: BOT, papel: 'BOT', origem: 'bot' };
const etapa = (key, categoria = 'aberto') => ({ key, label: key.toUpperCase(), categoria });

const ferramenta = () => obterFerramenta('transferir_para_equipe');

/** A entrada como o motor entrega (já validada pelo schema). */
const entrada = (extra = {}) =>
  ferramenta().entrada.parse({ resumo: RESUMO, motivo: 'pediu_orcamento', ...extra });

/** @param {Record<string, unknown>} extra */
const contexto = (extra = {}) => ({
  tenantId: TENANT,
  conversaId: CONVERSA,
  pessoaId: PESSOA,
  ator,
  entrada: entrada(),
  chaveIdempotencia: CHAMADA,
  sinal: new globalThis.AbortController().signal,
  registrarCusto: () => {},
  aprovadaPor: null,
  ...extra,
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.transferirParaEquipe.mockResolvedValue(true);
  definirGanchoDePausarOBot(async () => false);
});

describe('contrato', () => {
  it('módulo atendimento, sem ação do C2, padrão sombra e teto autônomo, idempotente', () => {
    expect(ferramenta()).toMatchObject({
      nome: 'transferir_para_equipe',
      modulo: 'atendimento',
      feature: null,
      acaoC2: null,
      papel: 'BOT',
      autonomiaPadrao: AUTONOMIAS.SOMBRA,
      autonomiaMaxima: AUTONOMIAS.AUTONOMO,
      reversivel: true,
      idempotente: true,
    });
  });

  it('a entrada é estrita: motivo da lista fechada, resumo com tamanho, chave a mais recusada', () => {
    const schema = ferramenta().entrada;

    expect(schema.safeParse({ resumo: RESUMO, motivo: 'pediu_orcamento' }).success).toBe(true);
    expect(schema.safeParse({ resumo: RESUMO, motivo: 'lead_quente' }).success).toBe(false);
    expect(schema.safeParse({ resumo: 'curto', motivo: 'outro' }).success).toBe(false);

    expect(schema.safeParse({ resumo: 'a'.repeat(ACIMA_DO_LIMITE), motivo: 'outro' }).success).toBe(
      false,
    );

    expect(schema.safeParse({ resumo: RESUMO, motivo: 'outro', tenantId: TENANT }).success).toBe(
      false,
    );
  });

  it('o modelo vê os três campos, com o motivo listado', () => {
    const linhas = descreverEntrada(ferramenta().entrada).join('\n');

    expect(linhas).toContain('resumo: texto');
    expect(linhas).toContain('"pediu_orcamento"');
    expect(linhas).toContain('etapaDestino: texto (opcional)');
  });

  it('resumo saneado: sem marcas do prompt nem controle, documento mascarado', () => {
    expect(
      sanearResumo('Cliente <mensagem_do_cliente>\u0007 CPF 529.982.247-25\n\n\n\nquer   fechar'),
    ).toBe('Cliente mensagem_do_cliente CPF [CPF]\n\nquer fechar');
  });

  it('o resumo para quem aprova diz o motivo, a etapa e o resumo do bot', () => {
    const frase = ferramenta().resumoParaHumano(entrada({ etapaDestino: 'Proposta' }));

    expect(frase).toBe(
      `Passar a conversa para a equipe (pediu orçamento) e mover o negócio para "Proposta". Resumo do Assistente: ${RESUMO}`,
    );
  });
});

describe('executar', () => {
  it('sem etapaDestino: transfere e não toca no negócio', async () => {
    const saida = await ferramenta().executar(contexto());

    expect(mocks.transferirParaEquipe).toHaveBeenCalledWith({
      tenantId: TENANT,
      conversaId: CONVERSA,
      chamadaId: CHAMADA,
      motivo: 'pediu_orcamento',
    });

    expect(mocks.api.resolverMovimentoDeEtapa).not.toHaveBeenCalled();
    expect(mocks.api.moverEtapaDaOportunidade).not.toHaveBeenCalled();

    expect(saida).toEqual({
      transferida: true,
      motivo: 'pediu_orcamento',
      etapa: { situacao: 'nao_pedida', nome: null },
      botPausado: false,
    });

    expect(ferramenta().saida.safeParse(saida).success).toBe(true);
  });

  it('com etapaDestino aberta: transfere e move pela API do CRM', async () => {
    mocks.api.resolverMovimentoDeEtapa.mockResolvedValue({
      para: etapa('proposta'),
      exigeConfirmacaoHumana: false,
    });

    mocks.api.moverEtapaDaOportunidade.mockResolvedValue({
      mudou: true,
      para: etapa('proposta'),
      pararBot: false,
    });

    const saida = await ferramenta().executar(
      contexto({ entrada: entrada({ etapaDestino: 'Proposta' }) }),
    );

    expect(mocks.api.moverEtapaDaOportunidade).toHaveBeenCalledWith(
      ator,
      { etapa: 'Proposta', pessoaId: PESSOA },
      { aprovadoPorId: null },
    );

    expect(saida.etapa).toEqual({ situacao: 'movida', nome: 'PROPOSTA' });
  });

  it('ganho ou perdido nunca por aqui: a etapa é recusada e a transferência segue', async () => {
    for (const categoria of ['ganho', 'perdido']) {
      mocks.api.resolverMovimentoDeEtapa.mockResolvedValueOnce({
        para: etapa(categoria, categoria),
        exigeConfirmacaoHumana: true,
      });

      const saida = await ferramenta().executar(
        contexto({ entrada: entrada({ etapaDestino: categoria }), aprovadaPor: DONA }),
      );

      expect(saida).toMatchObject({ transferida: true, etapa: { situacao: 'recusada' } });
    }

    expect(mocks.api.moverEtapaDaOportunidade).not.toHaveBeenCalled();
  });

  it('etapa que para o bot sem aprovação: recusada (defesa além da sugestão do motor)', async () => {
    mocks.api.resolverMovimentoDeEtapa.mockResolvedValue({
      para: etapa('atendimento_humano'),
      exigeConfirmacaoHumana: true,
    });

    const saida = await ferramenta().executar(
      contexto({ entrada: entrada({ etapaDestino: 'atendimento_humano' }) }),
    );

    expect(saida.etapa.situacao).toBe('recusada');
    expect(mocks.api.moverEtapaDaOportunidade).not.toHaveBeenCalled();
  });

  it('etapa que para o bot aprovada por uma pessoa: move como dela e chama a pausa', async () => {
    const pausar = vi.fn(async () => true);

    definirGanchoDePausarOBot(pausar);

    mocks.api.resolverMovimentoDeEtapa.mockResolvedValue({
      para: etapa('atendimento_humano'),
      exigeConfirmacaoHumana: true,
    });

    mocks.api.moverEtapaDaOportunidade.mockResolvedValue({
      mudou: true,
      para: etapa('atendimento_humano'),
      pararBot: true,
    });

    const saida = await ferramenta().executar(
      contexto({ entrada: entrada({ etapaDestino: 'atendimento_humano' }), aprovadaPor: DONA }),
    );

    expect(mocks.api.moverEtapaDaOportunidade.mock.calls[0][2]).toEqual({ aprovadoPorId: DONA });

    expect(pausar).toHaveBeenCalledWith({
      tenantId: TENANT,
      conversaId: CONVERSA,
      usuarioId: DONA,
      etapa: 'ATENDIMENTO_HUMANO',
    });

    expect(saida).toMatchObject({ etapa: { situacao: 'movida' }, botPausado: true });
  });

  it('erro do CRM na etapa (inexistente, sem permissão): não move e a transferência fica', async () => {
    mocks.api.resolverMovimentoDeEtapa.mockRejectedValue(new Error('etapa_inexistente'));

    const saida = await ferramenta().executar(
      contexto({ entrada: entrada({ etapaDestino: 'xyz' }) }),
    );

    expect(saida).toMatchObject({ transferida: true, etapa: { situacao: 'nao_movida' } });
  });

  it('conversa sem pessoa: transfere; a etapa não é movida', async () => {
    const saida = await ferramenta().executar(
      contexto({ pessoaId: null, entrada: entrada({ etapaDestino: 'Proposta' }) }),
    );

    expect(saida).toMatchObject({ transferida: true, etapa: { situacao: 'nao_movida' } });
    expect(mocks.api.resolverMovimentoDeEtapa).not.toHaveBeenCalled();
  });

  it('já aguardava humano (repetição na rodada): `transferida: false`, sem erro', async () => {
    mocks.transferirParaEquipe.mockResolvedValue(false);

    expect((await ferramenta().executar(contexto())).transferida).toBe(false);
  });

  it('falha ao gravar o transbordo: lança (o motor audita `falhou`)', async () => {
    mocks.transferirParaEquipe.mockRejectedValue(new Error('banco fora'));

    await expect(ferramenta().executar(contexto())).rejects.toThrow('banco fora');
  });
});

describe('confirmacaoObrigatoria (decisão 7)', () => {
  const confirmar = (extra) =>
    ferramenta().confirmacaoObrigatoria({
      tenantId: TENANT,
      conversaId: CONVERSA,
      pessoaId: PESSOA,
      ator,
      entrada: entrada(),
      ...extra,
    });

  it('sem etapa: a transferência sozinha não pede aprovação extra', async () => {
    expect(await confirmar()).toBe(false);
    expect(mocks.api.resolverMovimentoDeEtapa).not.toHaveBeenCalled();
  });

  it('etapa que para o bot: pede uma pessoa', async () => {
    mocks.api.resolverMovimentoDeEtapa.mockResolvedValue({
      para: etapa('humano'),
      exigeConfirmacaoHumana: true,
    });

    expect(await confirmar({ entrada: entrada({ etapaDestino: 'humano' }) })).toBe(true);
  });

  it('etapa que o CRM não resolve: não segura a transferência (a etapa não será movida)', async () => {
    mocks.api.resolverMovimentoDeEtapa.mockRejectedValue(new Error('motivo_da_perda_obrigatorio'));

    expect(await confirmar({ entrada: entrada({ etapaDestino: 'perdido' }) })).toBe(false);
  });

  it('etapa aberta comum: não pede', async () => {
    mocks.api.resolverMovimentoDeEtapa.mockResolvedValue({
      para: etapa('proposta'),
      exigeConfirmacaoHumana: false,
    });

    expect(await confirmar({ entrada: entrada({ etapaDestino: 'proposta' }) })).toBe(false);
  });

  it('ganho ou perdido: não pede (a etapa é recusada na execução, a transferência segue)', async () => {
    mocks.api.resolverMovimentoDeEtapa.mockResolvedValue({
      para: etapa('ganho', 'ganho'),
      exigeConfirmacaoHumana: true,
    });

    expect(await confirmar({ entrada: entrada({ etapaDestino: 'ganho' }) })).toBe(false);
  });
});
