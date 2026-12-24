import { beforeEach, describe, expect, it, vi } from 'vitest';

import { responderMensagem } from '../services/orquestrador.service.js';

/**
 * A parte de vendas ligada ao orquestrador (S1-C04, S1-C10): o pedido ao modelo só lista os
 * campos liberados, o preço fora do catálogo não sai e o simulador devolve o que faria.
 */

const mocks = vi.hoisted(() => ({
  lerSituacaoDaRodada: vi.fn(),
  lerHistorico: vi.fn(),
  tomarRodada: vi.fn(),
  registrarDecisao: vi.fn(),
  concluirEnvioDaRodada: vi.fn(),
  botEstaLigado: vi.fn(),
  obterContextoDoNegocio: vi.fn(),
  haHumanoNoHorario: vi.fn(),
  enviarMensagem: vi.fn(),
  gerarRespostaIA: vi.fn(),
  featureAtiva: vi.fn(),
  obterApiPublica: vi.fn(),
  buscarUsuarioBot: vi.fn(),
  pedirTransbordo: vi.fn(),
  lerCamposDaExtracao: vi.fn(),
  aplicarVendas: vi.fn(),
  lerTagsDoBot: vi.fn(),
}));

vi.mock('../adapters/intencao.repository.js', () => ({
  gravarIntencaoDaConversa: vi.fn(async () => false),
}));

vi.mock('../../conhecimento/busca-hibrida/adapters/busca-hibrida.repository.js', () => ({
  temTrechosAtivos: vi.fn(async () => false),
  buscarCandidatos: vi.fn(async () => ({ porVetor: [], porTexto: [] })),
}));

vi.mock('../../ferramentas/adapters/ferramentas.repository.js', async (importOriginal) => ({
  ...(await importOriginal()),
  lerAutonomiasDoTenant: vi.fn(async () => new Map()),
}));

// Rotinas (S2-A02): nenhuma ativa, a rodada fica como antes (e o teste não toca o banco).
vi.mock('#modules/nucleo/atendimento/rotinas/adapters/rotinas.repository.js', () => ({
  listarRotinasAtivas: async () => [],
  lerUsoRecente: async () => [],
  registrarUsoDaRotina: async () => 0,
}));

vi.mock('../adapters/rodadas.repository.js', () => ({
  lerSituacaoDaRodada: mocks.lerSituacaoDaRodada,
  lerHistorico: mocks.lerHistorico,
  tomarRodada: mocks.tomarRodada,
  liberarRodada: vi.fn(),
  registrarDecisao: mocks.registrarDecisao,
  concluirEnvioDaRodada: mocks.concluirEnvioDaRodada,
  falharEnvioDaRodada: vi.fn(),
}));

vi.mock('../../configuracao/services/bot.service.js', () => ({
  botEstaLigado: mocks.botEstaLigado,
}));

vi.mock('../../conhecimento/contexto.publico.js', () => ({
  obterContextoDoNegocio: mocks.obterContextoDoNegocio,
  haHumanoNoHorario: mocks.haHumanoNoHorario,
}));

vi.mock('../../envio/services/envio.service.js', () => ({ enviarMensagem: mocks.enviarMensagem }));
vi.mock('../../services/ia.service.js', () => ({ gerarRespostaIA: mocks.gerarRespostaIA }));
vi.mock('#core/tenant/feature-flags.js', () => ({ featureAtiva: mocks.featureAtiva }));
vi.mock('#core/registry/modules.js', () => ({ obterApiPublica: mocks.obterApiPublica }));
vi.mock('#core/tenant/usuario-bot.js', () => ({ buscarUsuarioBot: mocks.buscarUsuarioBot }));

vi.mock('../services/ganchos-do-bloco-d.service.js', () => ({
  pedirTransbordo: mocks.pedirTransbordo,
  guardarRascunho: vi.fn(),
  obsoletarRascunhos: vi.fn(async () => {}),
  transbordoAntesDaIA: vi.fn(async () => null),
}));

vi.mock('../services/anti-loop.service.js', () => ({
  botPausadoNaConversa: async () => false,
  conferirLoop: async () => null,
}));

vi.mock('./services/vendas.service.js', () => ({
  lerCamposDaExtracao: mocks.lerCamposDaExtracao,
  aplicarVendas: mocks.aplicarVendas,
}));

vi.mock('./services/tags.service.js', () => ({ lerTagsDoBot: mocks.lerTagsDoBot }));

const TENANT = '00000000-0000-4000-8000-000000000001';
const MENSAGEM = '00000000-0000-4000-8000-0000000000a1';
const CONVERSA = '00000000-0000-4000-8000-0000000000b1';
const PESSOA = '00000000-0000-4000-8000-0000000000e1';
const RODADA = '00000000-0000-4000-8000-0000000000d1';
const AGORA = new Date('2026-12-07T12:00:00Z');
const DEPOIS = new Date('2026-12-08T10:00:00Z');
const PLANO = 9990;

const CONTEXTO = {
  versao: 'v1',
  empresa: { nome: 'Loja Fictícia' },
  persona: { nomeAssistente: 'Ana', tom: 'neutro', usarEmoji: false },
  instrucoes: '',
  faq: [],
  dadosFixos: [],
  horario: null,
  // O dono marcou o e-mail para o bot coletar (S1-G03).
  campos: [{ chave: 'email', rotulo: 'E-mail', tipo: 'email', obrigatorio: false, opcoes: null }],
};
const CAMPOS = [{ chave: 'email', rotulo: 'E-mail', tipo: 'email', opcoes: null }];
const CATALOGO = [{ nome: 'Plano', descricao: null, preco: { centavos: PLANO, aPartirDe: false } }];
const TAGS = [
  { chave: 'vip', rotulo: 'VIP' },
  { chave: 'atacado', rotulo: 'Atacado' },
];
const BOT = '00000000-0000-4000-8000-0000000000b0';

const ia = (objeto) => ({
  semIA: false,
  texto: JSON.stringify(objeto),
  modelo: 'gpt-4o-mini',
  custoCentavos: 0,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'info').mockImplementation(() => {});

  mocks.lerSituacaoDaRodada.mockResolvedValue({
    mensagem: {
      id: MENSAGEM,
      conversaId: CONVERSA,
      direcao: 'entrada',
      tipo: 'texto',
      texto: 'Quanto custa?',
    },
    conversa: {
      id: CONVERSA,
      canalId: CONVERSA,
      status: 'aberta',
      modoIa: 'shadow',
      leadId: PESSOA,
      janelaExpiraEm: DEPOIS,
    },
    ultimaSaidaManual: false,
    ultimaDecisao: null,
    haEntradaMaisNova: false,
  });

  mocks.lerHistorico.mockResolvedValue([{ direcao: 'entrada', texto: 'Quanto custa?' }]);
  mocks.tomarRodada.mockResolvedValue({ id: RODADA, tentativas: 1 });
  mocks.registrarDecisao.mockResolvedValue(true);
  mocks.botEstaLigado.mockResolvedValue(true);
  mocks.obterContextoDoNegocio.mockResolvedValue(CONTEXTO);
  mocks.haHumanoNoHorario.mockReturnValue({ disponivel: true, proximaAbertura: null });
  mocks.featureAtiva.mockResolvedValue(true);
  mocks.buscarUsuarioBot.mockResolvedValue(null);

  mocks.obterApiPublica.mockReturnValue({
    lerContextoPessoa: vi.fn(),
    listarCatalogo: vi.fn().mockResolvedValue({ itens: CATALOGO }),
  });

  mocks.lerCamposDaExtracao.mockResolvedValue(CAMPOS);
  mocks.aplicarVendas.mockResolvedValue(null);
  mocks.lerTagsDoBot.mockResolvedValue(TAGS);
});

const sistema = () => mocks.gerarRespostaIA.mock.calls[0][0].mensagens[0].content;

describe('orquestrador com a parte de vendas', () => {
  it('o pedido ao modelo lista só os campos que o CRM liberou ao BOT', async () => {
    mocks.gerarRespostaIA.mockResolvedValue(ia({ decisao: 'responder', resposta: 'R$ 99,90' }));

    await responderMensagem({ tenantId: TENANT, mensagemId: MENSAGEM }, { agora: AGORA });

    expect(mocks.lerCamposDaExtracao).toHaveBeenCalledWith(TENANT);
    expect(sistema()).toContain('- email: E-mail (email; vazio)');
    expect(sistema()).toContain('"leadQuente"');
  });

  it('preço fora do catálogo: a rodada transborda com `preco_fora_do_catalogo`', async () => {
    mocks.gerarRespostaIA.mockResolvedValue(
      ia({ decisao: 'responder', resposta: 'Pra você faço R$ 79,90.' }),
    );

    const resultado = await responderMensagem(
      { tenantId: TENANT, mensagemId: MENSAGEM },
      { agora: AGORA },
    );

    expect(resultado).toMatchObject({ decisao: 'transbordar', motivo: 'preco_fora_do_catalogo' });

    expect(mocks.registrarDecisao.mock.calls[0][1]).toMatchObject({
      decisao: 'transbordar',
      resposta: null,
      entrega: 'nenhuma',
    });

    expect(mocks.pedirTransbordo).toHaveBeenCalled();
  });

  it('entrega os extras ao `aplicarVendas` depois de gravar a decisão (também no shadow)', async () => {
    mocks.gerarRespostaIA.mockResolvedValue(
      ia({
        decisao: 'responder',
        resposta: 'Anotado!',
        dados: { email: 'm@x.com', cpf: '1' },
        leadQuente: true,
        resumoDoLead: 'Quer o plano.',
      }),
    );

    await responderMensagem({ tenantId: TENANT, mensagemId: MENSAGEM }, { agora: AGORA });

    expect(mocks.aplicarVendas).toHaveBeenCalledWith(
      expect.objectContaining({
        teste: false,
        tenantId: TENANT,
        conversaId: CONVERSA,
        leadId: PESSOA,
        rodadaId: RODADA,
        vendas: expect.objectContaining({
          dados: { email: 'm@x.com' },
          leadQuente: true,
          resumoDoLead: 'Quer o plano.',
        }),
      }),
    );
  });

  it('simulador: campos do dublê, sem ler o CRM; devolve o que faria', async () => {
    mocks.gerarRespostaIA.mockResolvedValue(
      ia({ decisao: 'responder', resposta: 'Anotado!', dados: { email: 'm@x.com' } }),
    );

    mocks.aplicarVendas.mockResolvedValue({ dados: { gravaria: { email: 'm@x.com' } } });

    const resultado = await responderMensagem(
      { tenantId: TENANT },
      {
        agora: AGORA,
        teste: {
          historico: [{ direcao: 'entrada', texto: 'meu email é m@x.com' }],
          camposDaExtracao: CAMPOS,
        },
      },
    );

    expect(mocks.lerCamposDaExtracao).not.toHaveBeenCalled();
    expect(mocks.obterApiPublica).not.toHaveBeenCalled();
    expect(mocks.aplicarVendas.mock.calls[0][0].teste).toBe(true);
    expect(resultado.vendas).toEqual({ dados: { gravaria: { email: 'm@x.com' } } });
  });
});

describe('S1-B09: tags automáticas na mesma chamada da IA', () => {
  /** @param {string} situacao */
  const comPessoa = (situacao) => {
    mocks.buscarUsuarioBot.mockResolvedValue(BOT);

    mocks.obterApiPublica.mockReturnValue({
      lerContextoPessoa: vi.fn().mockResolvedValue({ campos: { nome: 'Maria' }, situacao }),
      listarCatalogo: vi.fn().mockResolvedValue({ itens: CATALOGO }),
    });
  };

  it('pessoa ativa: o pedido lista as tags do CRM e as propostas vão ao `aplicarVendas`', async () => {
    comPessoa('ativa');

    mocks.gerarRespostaIA.mockResolvedValue(
      ia({ decisao: 'responder', resposta: 'Anotado!', tags: ['VIP', 'inventada', 'vip'] }),
    );

    await responderMensagem({ tenantId: TENANT, mensagemId: MENSAGEM }, { agora: AGORA });

    // Uma chamada de IA só: as tags vêm no mesmo JSON da resposta.
    expect(mocks.gerarRespostaIA).toHaveBeenCalledTimes(1);
    expect(mocks.lerTagsDoBot).toHaveBeenCalledWith(TENANT);
    expect(sistema()).toContain('- vip: VIP');
    expect(sistema()).toContain('"tags"');

    expect(mocks.aplicarVendas.mock.calls[0][0].vendas).toMatchObject({ tags: ['vip'] });
  });

  it('pessoa arquivada: nenhuma tag no pedido nem na proposta (o bot lê, não grava)', async () => {
    comPessoa('arquivada');

    mocks.gerarRespostaIA.mockResolvedValue(
      ia({ decisao: 'responder', resposta: 'Anotado!', tags: ['vip'] }),
    );

    await responderMensagem({ tenantId: TENANT, mensagemId: MENSAGEM }, { agora: AGORA });

    expect(sistema()).not.toContain('- vip: VIP');
    expect(mocks.aplicarVendas.mock.calls[0][0].vendas).toMatchObject({ tags: [] });
  });

  it('conversa sem pessoa: nem lê as tags', async () => {
    mocks.lerSituacaoDaRodada.mockResolvedValue({
      ...(await mocks.lerSituacaoDaRodada()),
      conversa: {
        id: CONVERSA,
        canalId: CONVERSA,
        status: 'aberta',
        modoIa: 'shadow',
        leadId: null,
        janelaExpiraEm: DEPOIS,
      },
    });

    mocks.gerarRespostaIA.mockResolvedValue(ia({ decisao: 'responder', resposta: 'Oi!' }));

    await responderMensagem({ tenantId: TENANT, mensagemId: MENSAGEM }, { agora: AGORA });

    expect(mocks.lerTagsDoBot).not.toHaveBeenCalled();
    expect(sistema()).not.toContain('"tags"');
  });

  it('falha ao ler as tags: a rodada segue sem tags', async () => {
    comPessoa('ativa');
    mocks.lerTagsDoBot.mockRejectedValue(new Error('crm fora'));
    mocks.gerarRespostaIA.mockResolvedValue(ia({ decisao: 'responder', resposta: 'Oi!' }));

    const resultado = await responderMensagem(
      { tenantId: TENANT, mensagemId: MENSAGEM },
      { agora: AGORA },
    );

    expect(resultado.decisao).toBe('responder');
    expect(sistema()).not.toContain('"tags"');
  });

  it('simulador: as tags do dublê, sem ler o CRM', async () => {
    mocks.gerarRespostaIA.mockResolvedValue(
      ia({ decisao: 'responder', resposta: 'Anotado!', tags: ['atacado'] }),
    );

    await responderMensagem(
      { tenantId: TENANT },
      {
        agora: AGORA,
        teste: {
          historico: [{ direcao: 'entrada', texto: 'compro no atacado' }],
          pessoa: { campos: {}, situacao: 'ativa' },
          tags: TAGS,
        },
      },
    );

    expect(mocks.lerTagsDoBot).not.toHaveBeenCalled();
    expect(mocks.obterApiPublica).not.toHaveBeenCalled();

    expect(mocks.aplicarVendas.mock.calls[0][0]).toMatchObject({
      teste: true,
      vendas: { tags: ['atacado'] },
    });
  });
});
