import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AppError } from '#core/errors/app-error.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { aplicarVendas, lerCamposDaExtracao } from './vendas.service.js';

const mocks = vi.hoisted(() => ({
  criarNotificacoes: vi.fn(),
  donosAtivosDoTenant: vi.fn(),
  obterApiPublica: vi.fn(),
  buscarUsuarioBot: vi.fn(),
  avisarSemFalhar: vi.fn(),
  avisarSeRecusadaPorPessoaArquivada: vi.fn(),
  avisarPessoaArquivada: vi.fn(),
  aplicarTagsPeloBot: vi.fn(),
  lerResponsavelDaConversa: vi.fn(),
  gravarCamposPeloBot: vi.fn(),
  registrarOportunidadeDaAcao: vi.fn(),
  listarCamposDaExtracao: vi.fn(),
}));

vi.mock('#core/notificacoes/notificacoes.js', () => ({
  criarNotificacoes: mocks.criarNotificacoes,
  donosAtivosDoTenant: mocks.donosAtivosDoTenant,
}));

vi.mock('#core/registry/modules.js', () => ({ obterApiPublica: mocks.obterApiPublica }));
vi.mock('#core/tenant/usuario-bot.js', () => ({ buscarUsuarioBot: mocks.buscarUsuarioBot }));

vi.mock('#modules/nucleo/atendimento/services/avisar-conversa.service.js', () => ({
  avisarSemFalhar: mocks.avisarSemFalhar,
}));

vi.mock('#modules/nucleo/atendimento/services/avisar-pessoa-arquivada.service.js', () => ({
  avisarPessoaArquivada: mocks.avisarPessoaArquivada,
  avisarSeRecusadaPorPessoaArquivada: mocks.avisarSeRecusadaPorPessoaArquivada,
}));

vi.mock('../adapters/vendas.repository.js', () => ({
  lerResponsavelDaConversa: mocks.lerResponsavelDaConversa,
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const BOT = '00000000-0000-4000-8000-0000000000b0';
const CONVERSA = '00000000-0000-4000-8000-0000000000b1';
const PESSOA = '00000000-0000-4000-8000-0000000000e1';
const RODADA = '00000000-0000-4000-8000-0000000000d1';
const RESPONSAVEL = '00000000-0000-4000-8000-0000000000a9';
const DONO = '00000000-0000-4000-8000-0000000000a8';
const DEAL = '00000000-0000-4000-8000-0000000000f5';
const AGORA = new Date('2026-12-07T15:00:00Z');
const ATOR = { tenantId: TENANT, usuarioId: BOT, papel: 'BOT', origem: 'bot' };

const CAMPOS = [
  { chave: 'email', rotulo: 'E-mail', tipo: 'email', opcoes: null },
  { chave: 'cidade', rotulo: 'Cidade', tipo: 'texto', opcoes: null },
];

/** @param {object} [extra] */
const vendas = (extra = {}) => ({
  dados: {},
  leadQuente: false,
  resumoDoLead: null,
  campos: CAMPOS,
  pessoa: { campos: { nome: 'Maria', email: null, cidade: 'Recife' } },
  ...extra,
});

/** @param {object} [extra] */
const pedido = (extra = {}) => ({
  teste: false,
  tenantId: TENANT,
  conversaId: CONVERSA,
  leadId: PESSOA,
  rodadaId: RODADA,
  agora: AGORA,
  ...extra,
});

const notificacoes = () => mocks.criarNotificacoes.mock.calls.flatMap((chamada) => chamada[1]);

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  mocks.buscarUsuarioBot.mockResolvedValue(BOT);
  mocks.lerResponsavelDaConversa.mockResolvedValue(RESPONSAVEL);
  mocks.donosAtivosDoTenant.mockResolvedValue([DONO]);
  mocks.criarNotificacoes.mockResolvedValue(1);
  mocks.avisarSeRecusadaPorPessoaArquivada.mockResolvedValue(false);

  mocks.gravarCamposPeloBot.mockResolvedValue({
    gravados: ['email'],
    pendencias: [],
    recusados: [],
    negacao: null,
  });

  mocks.registrarOportunidadeDaAcao.mockResolvedValue({
    oportunidade: { id: DEAL },
    criada: true,
    conflito: false,
    avisos: [],
  });

  mocks.obterApiPublica.mockReturnValue({
    gravarCamposPeloBot: mocks.gravarCamposPeloBot,
    registrarOportunidadeDaAcao: mocks.registrarOportunidadeDaAcao,
    listarCamposDaExtracao: mocks.listarCamposDaExtracao,
    aplicarTagsPeloBot: mocks.aplicarTagsPeloBot,
  });

  mocks.aplicarTagsPeloBot.mockResolvedValue({ aplicadas: ['vip'], ignoradas: [] });
});

describe('lerCamposDaExtracao', () => {
  it('pede ao CRM com o ator BOT e devolve a lista', async () => {
    mocks.listarCamposDaExtracao.mockResolvedValue({ campos: CAMPOS });

    expect(await lerCamposDaExtracao(TENANT)).toEqual(CAMPOS);
    expect(mocks.listarCamposDaExtracao).toHaveBeenCalledWith(ATOR);
  });

  it('sem bot, sem CRM ou com erro: nenhum campo (nada é proposto)', async () => {
    mocks.buscarUsuarioBot.mockResolvedValueOnce(null);
    expect(await lerCamposDaExtracao(TENANT)).toEqual([]);

    mocks.listarCamposDaExtracao.mockRejectedValueOnce(new Error('x'));
    expect(await lerCamposDaExtracao(TENANT)).toEqual([]);

    mocks.obterApiPublica.mockImplementationOnce(() => {
      throw new Error('sem crm');
    });

    expect(await lerCamposDaExtracao(TENANT)).toEqual([]);
  });
});

describe('aplicarVendas: extração (S1-C04)', () => {
  it('grava pelo `gravarCamposPeloBot` com a rodada e a proteção do que uma pessoa preencheu (S2-AJ03)', async () => {
    // O CRM decide pela autoria: a cidade foi preenchida por uma pessoa e volta como pendência.
    mocks.gravarCamposPeloBot.mockResolvedValueOnce({
      gravados: ['email'],
      pendencias: [
        { chave: 'cidade', rotulo: 'Cidade', valor: 'Olinda', motivo: 'campo_preenchido' },
      ],
      recusados: [],
      negacao: null,
    });

    const resultado = await aplicarVendas(
      pedido({ vendas: vendas({ dados: { email: 'm@x.com', cidade: 'Olinda' } }) }),
    );

    expect(mocks.gravarCamposPeloBot).toHaveBeenCalledWith(
      ATOR,
      PESSOA,
      { email: 'm@x.com', cidade: 'Olinda' },
      { conversaId: CONVERSA, rodadaId: RODADA, protegerPreenchidos: true },
    );

    expect(resultado).toEqual({ gravados: 1, paraRevisar: 1 });

    const [nota] = notificacoes();

    expect(nota).toMatchObject({
      usuarioId: RESPONSAVEL,
      modulo: 'atendimento',
      tipo: 'dados_para_revisar',
      chaveDedup: `dados_para_revisar:${RODADA}`,
    });

    expect(nota.corpo).toContain('Cidade: Olinda (já preenchido por uma pessoa)');

    expect(mocks.avisarSemFalhar).toHaveBeenCalledWith(TENANT, CONVERSA, 'aviso', {
      codigo: 'escrita_negada',
    });
  });

  it('valor igual ao cadastro não vai ao CRM', async () => {
    await aplicarVendas(
      pedido({ vendas: vendas({ dados: { email: 'm@x.com', cidade: ' recife ' } }) }),
    );

    expect(mocks.gravarCamposPeloBot.mock.calls[0][2]).toEqual({ email: 'm@x.com' });
  });

  it('pessoa anonimizada (LGPD): nada gravado, nada notificado, nenhum valor guardado', async () => {
    const resultado = await aplicarVendas(
      pedido({
        vendas: vendas({
          dados: { email: 'm@x.com' },
          pessoa: { situacao: 'anonimizada', campos: {} },
        }),
      }),
    );

    expect(mocks.gravarCamposPeloBot).not.toHaveBeenCalled();
    expect(mocks.criarNotificacoes).not.toHaveBeenCalled();
    expect(mocks.avisarSemFalhar).not.toHaveBeenCalled();

    expect(resultado).toEqual({
      gravados: 0,
      paraRevisar: 0,
      descartados: 1,
      motivo: 'pessoa_anonimizada',
    });
  });

  it('pessoa ligada mas não lida nesta rodada: não grava (não sabe o que está preenchido)', async () => {
    const resultado = await aplicarVendas(
      pedido({ vendas: vendas({ dados: { email: 'm@x.com' }, pessoa: null }) }),
    );

    expect(mocks.gravarCamposPeloBot).not.toHaveBeenCalled();
    expect(mocks.criarNotificacoes).not.toHaveBeenCalled();
    expect(resultado).toMatchObject({ gravados: 0, motivo: 'pessoa_nao_lida' });
  });

  it('pendências e recusas do CRM vão ao atendente (gestão, sem responsável)', async () => {
    mocks.lerResponsavelDaConversa.mockResolvedValue(null);

    mocks.gravarCamposPeloBot.mockResolvedValue({
      gravados: [],
      pendencias: [
        { chave: 'email', rotulo: 'E-mail', valor: 'm@x.com', motivo: 'possivel_duplicidade' },
      ],
      recusados: [],
      negacao: null,
    });

    await aplicarVendas(pedido({ vendas: vendas({ dados: { email: 'm@x.com' } }) }));

    const [nota] = notificacoes();

    expect(nota.usuarioId).toBe(DONO);
    expect(nota.corpo).toContain('E-mail: m@x.com (já está em outro cadastro)');
    expect(nota.dados.itens).toHaveLength(1);
  });

  it('tudo gravado: sem notificação nem aviso', async () => {
    await aplicarVendas(pedido({ vendas: vendas({ dados: { email: 'm@x.com' } }) }));

    expect(mocks.criarNotificacoes).not.toHaveBeenCalled();
    expect(mocks.avisarSemFalhar).not.toHaveBeenCalled();
  });

  it('pessoa arquivada: a API recusa e o aviso de arquivada é dado (não o de escrita negada)', async () => {
    const erro = new AppError({
      statusCode: HTTP_STATUS.CONFLICT,
      code: 'RESOURCE_CONFLICT',
      message: 'arquivada',
      details: { motivo: 'pessoa_arquivada' },
    });

    mocks.gravarCamposPeloBot.mockRejectedValue(erro);
    mocks.avisarSeRecusadaPorPessoaArquivada.mockResolvedValue(true);

    const resultado = await aplicarVendas(
      pedido({ vendas: vendas({ dados: { email: 'm@x.com' }, leadQuente: true }) }),
    );

    expect(mocks.avisarSeRecusadaPorPessoaArquivada).toHaveBeenCalledWith(erro, TENANT, PESSOA);
    expect(mocks.registrarOportunidadeDaAcao).not.toHaveBeenCalled();
    expect(mocks.avisarSemFalhar).not.toHaveBeenCalled();
    expect(resultado).toMatchObject({ gravados: 0, paraRevisar: 1, oportunidade: 'recusada' });
  });

  it('conversa sem pessoa: nada grava; o dado vai ao atendente', async () => {
    await aplicarVendas(pedido({ leadId: null, vendas: vendas({ dados: { email: 'm@x.com' } }) }));

    expect(mocks.gravarCamposPeloBot).not.toHaveBeenCalled();
    expect(notificacoes()[0].corpo).toContain('conversa sem pessoa ligada');
  });
});

describe('aplicarVendas: lead quente (S1-C10, VEN-09)', () => {
  const quente = () =>
    vendas({ leadQuente: true, resumoDoLead: 'Quer 3 licenças do plano anual para janeiro.' });

  it('notifica o responsável com o resumo e registra a oportunidade da ação', async () => {
    const resultado = await aplicarVendas(pedido({ vendas: quente() }));

    expect(mocks.registrarOportunidadeDaAcao).toHaveBeenCalledWith(ATOR, PESSOA, {
      acao: 'lead_qualificado',
    });

    const [nota] = notificacoes();

    expect(nota).toMatchObject({
      usuarioId: RESPONSAVEL,
      tipo: 'lead_quente',
      titulo: 'Lead quente no atendimento',
      dados: { conversaId: CONVERSA, pessoaId: PESSOA, rodadaId: RODADA, oportunidadeId: DEAL },
      chaveDedup: `lead_quente:${CONVERSA}:2026-12-07`,
    });

    expect(nota.corpo).toBe(
      'Maria mostrou intenção de compra na conversa.\nResumo: Quer 3 licenças do plano anual para janeiro.',
    );

    expect(resultado).toEqual({
      gravados: 0,
      paraRevisar: 0,
      oportunidade: 'criada',
      leadQuente: { destinatarios: 'responsavel_da_conversa', notificados: 1 },
    });
  });

  it('sem destino configurado (409): não cria e ainda notifica', async () => {
    mocks.registrarOportunidadeDaAcao.mockRejectedValue(
      new AppError({
        statusCode: HTTP_STATUS.CONFLICT,
        code: 'RESOURCE_CONFLICT',
        message: 'sem destino',
        details: { motivo: 'destino_nao_configurado' },
      }),
    );

    const resultado = await aplicarVendas(pedido({ vendas: quente() }));

    expect(resultado).toMatchObject({ oportunidade: 'destino_nao_configurado' });
    expect(notificacoes()[0].tipo).toBe('lead_quente');
    expect(mocks.avisarSemFalhar).not.toHaveBeenCalled();
  });

  it('BOT sem `oportunidade.criar` (403): avisa `escrita_negada` e notifica', async () => {
    mocks.registrarOportunidadeDaAcao.mockRejectedValue(
      new AppError({ statusCode: HTTP_STATUS.FORBIDDEN, code: 'FORBIDDEN', message: 'não' }),
    );

    const resultado = await aplicarVendas(pedido({ vendas: quente() }));

    expect(resultado).toMatchObject({ oportunidade: 'recusada' });

    expect(mocks.avisarSemFalhar).toHaveBeenCalledWith(TENANT, CONVERSA, 'aviso', {
      codigo: 'escrita_negada',
    });
  });

  it('falha ao notificar nunca lança', async () => {
    mocks.criarNotificacoes.mockRejectedValue(new Error('banco fora'));

    await expect(aplicarVendas(pedido({ vendas: quente() }))).resolves.toBeNull();
  });
});

describe('aplicarVendas: modo teste (simulador)', () => {
  it('não grava, não notifica, não chama o CRM: devolve o que faria', async () => {
    const resultado = await aplicarVendas(
      pedido({
        teste: true,
        vendas: vendas({
          dados: { email: 'm@x.com', cidade: 'Olinda' },
          leadQuente: true,
          resumoDoLead: 'Quer fechar hoje.',
        }),
      }),
    );

    expect(resultado).toEqual({
      dados: {
        gravaria: { email: 'm@x.com' },
        paraRevisar: [
          {
            chave: 'cidade',
            rotulo: 'Cidade',
            valor: 'Olinda',
            motivo: 'valor_diferente_do_cadastro',
          },
        ],
      },
      leadQuente: {
        notificacao: {
          titulo: 'Lead quente no atendimento',
          corpo: 'Maria mostrou intenção de compra na conversa.\nResumo: Quer fechar hoje.',
        },
        oportunidade: { resultado: 'simulada', acao: 'lead_qualificado' },
      },
    });

    for (const fn of [
      mocks.obterApiPublica,
      mocks.gravarCamposPeloBot,
      mocks.registrarOportunidadeDaAcao,
      mocks.criarNotificacoes,
      mocks.avisarSemFalhar,
      mocks.lerResponsavelDaConversa,
    ]) {
      expect(fn).not.toHaveBeenCalled();
    }
  });

  it('nada extraído nem lead quente: `null`', async () => {
    expect(await aplicarVendas(pedido({ vendas: vendas() }))).toBeNull();
    expect(await aplicarVendas(pedido({ vendas: null }))).toBeNull();
  });
});

describe('S1-B09: tags propostas na rodada', () => {
  it('aplica pelo `aplicarTagsPeloBot` com o ator BOT e devolve só contagens', async () => {
    const resultado = await aplicarVendas(pedido({ vendas: vendas({ tags: ['vip'] }) }));

    expect(mocks.aplicarTagsPeloBot).toHaveBeenCalledWith(ATOR, PESSOA, { tags: ['vip'] });
    expect(resultado.tags).toEqual({ resultado: 'aplicadas', aplicadas: 1, ignoradas: 0 });
    expect(mocks.avisarSemFalhar).not.toHaveBeenCalled();
  });

  it('pessoa arquivada (`motivo`): nada gravado e o inbox é avisado', async () => {
    mocks.aplicarTagsPeloBot.mockResolvedValue({ aplicadas: [], motivo: 'pessoa_arquivada' });

    const resultado = await aplicarVendas(pedido({ vendas: vendas({ tags: ['vip'] }) }));

    expect(resultado.tags).toEqual({ resultado: 'recusadas' });
    expect(mocks.avisarPessoaArquivada).toHaveBeenCalledWith(TENANT, PESSOA);
  });

  it('sem `tag.alterar` (403): recusada e aviso de escrita negada; nunca lança', async () => {
    mocks.aplicarTagsPeloBot.mockRejectedValue(
      new AppError({ statusCode: HTTP_STATUS.FORBIDDEN, code: 'FORBIDDEN', message: 'x' }),
    );

    const resultado = await aplicarVendas(pedido({ vendas: vendas({ tags: ['vip'] }) }));

    expect(resultado.tags).toEqual({ resultado: 'recusadas' });

    expect(mocks.avisarSemFalhar).toHaveBeenCalledWith(TENANT, CONVERSA, 'aviso', {
      codigo: 'escrita_negada',
    });
  });

  it('conversa sem pessoa: não chama o CRM', async () => {
    const resultado = await aplicarVendas(
      pedido({ leadId: null, vendas: vendas({ tags: ['vip'] }) }),
    );

    expect(mocks.aplicarTagsPeloBot).not.toHaveBeenCalled();
    expect(resultado.tags).toEqual({ resultado: 'sem_pessoa' });
  });

  it('modo teste: não grava; devolve o que aplicaria', async () => {
    const resultado = await aplicarVendas(
      pedido({ teste: true, vendas: vendas({ tags: ['vip'] }) }),
    );

    expect(mocks.aplicarTagsPeloBot).not.toHaveBeenCalled();
    expect(resultado).toEqual({ tags: { resultado: 'simuladas', aplicaria: ['vip'] } });
  });

  it('sem tags propostas (nem dados nem lead quente): nada a fazer', async () => {
    expect(await aplicarVendas(pedido({ vendas: vendas({ tags: [] }) }))).toBeNull();
    expect(mocks.aplicarTagsPeloBot).not.toHaveBeenCalled();
  });
});
