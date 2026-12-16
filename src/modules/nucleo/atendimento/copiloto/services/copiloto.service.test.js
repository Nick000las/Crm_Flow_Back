/**
 * @file Testes do copiloto do atendente (S2-G01, S2-G02): visibilidade, sugestão pelo mesmo caminho
 * do bot (catálogo, conhecimento, precedência e trava comercial), melhorar texto e resumo, com a
 * IA, o CRM e o banco dublados.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MOTIVOS_DO_COPILOTO as MOTIVOS } from '../constants.js';
import { melhorarTexto, resumirConversa, sugerirResposta } from './copiloto.service.js';

const mocks = vi.hoisted(() => ({
  lerConversaDoCopiloto: vi.fn(),
  lerHistorico: vi.fn(),
  gerarRespostaIA: vi.fn(),
  obterContextoDoNegocio: vi.fn(),
  conhecimentoDaRodada: vi.fn(),
  obterApiPublica: vi.fn(),
  buscarUsuarioBot: vi.fn(),
  lerCamposDaExtracao: vi.fn(),
  lerTetoDeDesconto: vi.fn(),
  lerOrcamentoDaRodada: vi.fn(),
}));

vi.mock('../adapters/copiloto.repository.js', () => ({
  lerConversaDoCopiloto: mocks.lerConversaDoCopiloto,
}));

vi.mock('../../bot/adapters/rodadas.repository.js', () => ({ lerHistorico: mocks.lerHistorico }));
vi.mock('../../services/ia.service.js', () => ({ gerarRespostaIA: mocks.gerarRespostaIA }));

vi.mock('../../conhecimento/contexto.publico.js', () => ({
  obterContextoDoNegocio: mocks.obterContextoDoNegocio,
  haHumanoNoHorario: () => ({ disponivel: true, proximaAbertura: null }),
  PERSONA_PADRAO: {},
}));

vi.mock('../../conhecimento/busca-hibrida/busca-hibrida.publico.js', async (importOriginal) => ({
  ...(await importOriginal()),
  conhecimentoDaRodada: mocks.conhecimentoDaRodada,
}));

vi.mock('#core/registry/modules.js', () => ({ obterApiPublica: mocks.obterApiPublica }));
vi.mock('#core/tenant/usuario-bot.js', () => ({ buscarUsuarioBot: mocks.buscarUsuarioBot }));

vi.mock('../../bot/vendas/services/vendas.service.js', () => ({
  lerCamposDaExtracao: mocks.lerCamposDaExtracao,
}));

vi.mock('../../ferramentas/services/valores.service.js', () => ({
  lerTetoDeDesconto: mocks.lerTetoDeDesconto,
}));

vi.mock('../../ferramentas/services/orcamento-da-rodada.service.js', () => ({
  lerOrcamentoDaRodada: mocks.lerOrcamentoDaRodada,
  SEM_ORCAMENTO: { orcamento: null, itens: [], trava: [], precedencia: [], fonte: null },
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const CONVERSA = '00000000-0000-4000-8000-0000000000b1';
const PESSOA = '00000000-0000-4000-8000-0000000000e1';
const USUARIO = '00000000-0000-4000-8000-0000000000a1';
const OUTRO = '00000000-0000-4000-8000-0000000000a2';
const BOT = '00000000-0000-4000-8000-0000000000b0';
const PRECO_DO_KIT = 120_000;
const NAO_ENCONTRADA = 404;
const TOKENS_ENTRADA = 10;
const TOKENS_SAIDA = 5;
const CUSTO = 0.01;
const TETO = 10;
const DUAS_CHAMADAS = 2;
const operador = { tenantId: TENANT, userId: USUARIO, role: 'OPERADOR' };
const dono = { tenantId: TENANT, userId: OUTRO, role: 'DONO' };

const CONTEXTO = {
  versao: 'v1',
  empresa: { nome: 'Loja Fictícia', fuso: 'America/Sao_Paulo' },
  persona: { nomeAssistente: 'Ana', tom: 'neutro', usarEmoji: false, avisoAssistenteVirtual: '' },
  instrucoes: '',
  faq: [],
  dadosFixos: [],
  horario: null,
  campos: [],
  mensagens: { boasVindas: null, foraDoHorario: null, encerramento: null },
};
const KIT = {
  id: 'p1',
  nome: 'Kit Pro',
  descricao: 'Instalação inclusa.',
  preco: { centavos: PRECO_DO_KIT, aPartirDe: false },
};

/** @param {string} texto */
const ia = (texto) => ({
  semIA: false,
  texto,
  modelo: 'gpt-4o-mini',
  tokens: { entrada: TOKENS_ENTRADA, saida: TOKENS_SAIDA, cache: 0 },
  custoCentavos: CUSTO,
});
const json = (objeto) => JSON.stringify(objeto);
const pedidoDaChamada = (n) => mocks.gerarRespostaIA.mock.calls[n][0];

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  mocks.lerConversaDoCopiloto.mockResolvedValue({ responsavelId: USUARIO, leadId: PESSOA });

  mocks.lerHistorico.mockResolvedValue([
    { id: 'm1', direcao: 'entrada', tipo: 'texto', texto: 'Quanto custa o Kit Pro?' },
  ]);

  mocks.obterContextoDoNegocio.mockResolvedValue(CONTEXTO);
  mocks.conhecimentoDaRodada.mockResolvedValue({ bloco: null, fontes: null });
  mocks.buscarUsuarioBot.mockResolvedValue(BOT);
  mocks.lerCamposDaExtracao.mockResolvedValue([]);
  mocks.lerTetoDeDesconto.mockResolvedValue({ percentualMaximo: TETO, porProduto: [] });

  mocks.lerOrcamentoDaRodada.mockResolvedValue({
    orcamento: null,
    itens: [],
    trava: [],
    precedencia: [],
    fonte: null,
  });

  mocks.obterApiPublica.mockReturnValue({
    lerContextoPessoa: async () => ({ campos: { nome: 'Maria' }, situacao: 'ativa' }),
    listarCatalogo: async () => ({ itens: [KIT] }),
  });

  mocks.gerarRespostaIA.mockResolvedValue(
    ia(json({ decisao: 'responder', resposta: 'O Kit Pro custa R$ 1.200,00.' })),
  );
});

describe('visibilidade', () => {
  it('conversa inexistente ou de outro operador: 404 sem chamar a IA', async () => {
    mocks.lerConversaDoCopiloto.mockResolvedValueOnce(null);

    await expect(sugerirResposta(operador, CONVERSA)).rejects.toMatchObject({
      statusCode: NAO_ENCONTRADA,
    });

    mocks.lerConversaDoCopiloto.mockResolvedValue({ responsavelId: OUTRO, leadId: null });

    await expect(melhorarTexto(operador, CONVERSA, 'oi')).rejects.toMatchObject({
      statusCode: NAO_ENCONTRADA,
    });

    await expect(resumirConversa(operador, CONVERSA)).rejects.toMatchObject({
      statusCode: NAO_ENCONTRADA,
    });

    expect(mocks.gerarRespostaIA).not.toHaveBeenCalled();
  });

  it('DONO vê a conversa de qualquer um', async () => {
    mocks.lerConversaDoCopiloto.mockResolvedValue({ responsavelId: USUARIO, leadId: null });

    expect((await sugerirResposta(dono, CONVERSA)).disponivel).toBe(true);
  });
});

describe('sugerirResposta (S2-G01)', () => {
  it('devolve o rascunho com o preço do catálogo, pelo C6 e sem enviar', async () => {
    const r = await sugerirResposta(operador, CONVERSA);

    expect(r).toMatchObject({ disponivel: true, texto: 'O Kit Pro custa R$ 1.200,00.' });
    expect(mocks.gerarRespostaIA).toHaveBeenCalledTimes(1);
    expect(pedidoDaChamada(0)).toMatchObject({ tenantId: TENANT, conversaId: CONVERSA });
  });

  it('o prompt leva o catálogo, o aviso de rascunho e o cliente delimitado, com a pessoa mascarada', async () => {
    mocks.obterApiPublica.mockReturnValue({
      lerContextoPessoa: async () => ({
        campos: { nome: 'Maria', cpf: '529.982.247-25' },
        situacao: 'ativa',
      }),
      listarCatalogo: async () => ({ itens: [KIT] }),
    });

    await sugerirResposta(operador, CONVERSA);

    const sistema = pedidoDaChamada(0).mensagens[0].content;

    expect(sistema).toContain('Kit Pro');
    expect(sistema).toContain('RASCUNHO');
    expect(sistema).not.toContain('529.982.247-25');
  });

  it('preço fora do catálogo não vira sugestão', async () => {
    mocks.gerarRespostaIA.mockResolvedValue(
      ia(json({ decisao: 'responder', resposta: 'O Kit Pro custa R$ 99,00.' })),
    );

    expect(await sugerirResposta(operador, CONVERSA)).toEqual({
      disponivel: false,
      motivo: MOTIVOS.SEM_SUGESTAO,
    });
  });

  it('prazo sem fonte regenera uma vez e, se repetir, não sugere (sem_fonte)', async () => {
    mocks.gerarRespostaIA.mockResolvedValue(
      ia(json({ decisao: 'responder', resposta: 'Entregamos em 3 dias úteis.' })),
    );

    expect(await sugerirResposta(operador, CONVERSA)).toEqual({
      disponivel: false,
      motivo: MOTIVOS.SEM_FONTE,
    });

    expect(mocks.gerarRespostaIA).toHaveBeenCalledTimes(DUAS_CHAMADAS);
  });

  it('o modelo que transborda não gera sugestão', async () => {
    mocks.gerarRespostaIA.mockResolvedValue(ia(json({ decisao: 'transbordar', resposta: null })));

    expect(await sugerirResposta(operador, CONVERSA)).toEqual({
      disponivel: false,
      motivo: MOTIVOS.SEM_SUGESTAO,
    });
  });

  it('fontes que divergem sobre o valor: sem chamar a IA', async () => {
    mocks.obterContextoDoNegocio.mockResolvedValue({
      ...CONTEXTO,
      dadosFixos: [{ id: 'd1', rotulo: 'Preço do Kit Pro', valor: 'O Kit Pro custa R$ 900,00.' }],
    });

    const r = await sugerirResposta(operador, CONVERSA);

    expect(r).toEqual({ disponivel: false, motivo: MOTIVOS.FONTES_DIVERGENTES });
    expect(mocks.gerarRespostaIA).not.toHaveBeenCalled();
  });

  it('sem fala do cliente: nada a sugerir e sem custo', async () => {
    mocks.lerHistorico.mockResolvedValue([
      { id: 'm1', direcao: 'saida', tipo: 'texto', texto: 'Olá!' },
    ]);

    expect(await sugerirResposta(operador, CONVERSA)).toEqual({
      disponivel: false,
      motivo: MOTIVOS.SEM_FALA_DO_CLIENTE,
    });

    expect(mocks.gerarRespostaIA).not.toHaveBeenCalled();
  });

  it('teto ou flag de IA (semIA) e falha do provedor não quebram: disponivel false', async () => {
    mocks.gerarRespostaIA.mockResolvedValueOnce({ semIA: true, motivo: 'teto_atingido' });

    expect(await sugerirResposta(operador, CONVERSA)).toEqual({
      disponivel: false,
      motivo: MOTIVOS.SEM_IA,
    });

    mocks.gerarRespostaIA.mockRejectedValueOnce(
      Object.assign(new Error('x'), { codigo: 'http_500' }),
    );

    expect(await sugerirResposta(operador, CONVERSA)).toEqual({
      disponivel: false,
      motivo: MOTIVOS.FALHOU,
    });
  });

  it('CRM fora do ar: ainda sugere com o resto das fontes', async () => {
    mocks.obterApiPublica.mockImplementation(() => {
      throw new Error('sem crm');
    });

    mocks.obterContextoDoNegocio.mockResolvedValue({
      ...CONTEXTO,
      faq: [{ id: 'f1', pergunta: 'Horário?', resposta: 'Das 9h às 18h.' }],
    });

    mocks.gerarRespostaIA.mockResolvedValue(
      ia(json({ decisao: 'responder', resposta: 'Das 9h às 18h.' })),
    );

    expect(await sugerirResposta(operador, CONVERSA)).toMatchObject({ disponivel: true });
  });
});

describe('melhorarTexto (S2-G02)', () => {
  it('devolve o texto revisado e mede o uso pelo C6', async () => {
    mocks.gerarRespostaIA.mockResolvedValue(ia('Olá! Tudo bem? Posso ajudar?'));

    const r = await melhorarTexto(operador, CONVERSA, 'ola tudo bem pode ajudar');

    expect(r).toMatchObject({ disponivel: true, texto: 'Olá! Tudo bem? Posso ajudar?' });
    expect(pedidoDaChamada(0).tenantId).toBe(TENANT);
  });

  it('texto com CPF não vai ao provedor', async () => {
    expect(await melhorarTexto(operador, CONVERSA, 'cpf 529.982.247-25')).toEqual({
      disponivel: false,
      motivo: MOTIVOS.DADOS_SENSIVEIS,
    });

    expect(mocks.gerarRespostaIA).not.toHaveBeenCalled();
  });

  it('melhoria que inventa valor ou prazo é descartada', async () => {
    mocks.gerarRespostaIA.mockResolvedValue(ia('Olá! O kit sai por R$ 80 e chega em 2 dias.'));

    expect(await melhorarTexto(operador, CONVERSA, 'ola o kit')).toEqual({
      disponivel: false,
      motivo: MOTIVOS.ALTEROU_VALORES,
    });
  });

  it('barrado, falha ou resposta vazia: disponivel false', async () => {
    mocks.gerarRespostaIA.mockResolvedValueOnce({ semIA: true, motivo: 'sem_teto' });
    expect((await melhorarTexto(operador, CONVERSA, 'oi')).motivo).toBe(MOTIVOS.SEM_IA);

    mocks.gerarRespostaIA.mockRejectedValueOnce(new Error('rede'));
    expect((await melhorarTexto(operador, CONVERSA, 'oi')).motivo).toBe(MOTIVOS.FALHOU);

    mocks.gerarRespostaIA.mockResolvedValueOnce(ia('   '));
    expect((await melhorarTexto(operador, CONVERSA, 'oi')).motivo).toBe(MOTIVOS.FALHOU);
  });
});

describe('resumirConversa (S2-G02)', () => {
  it('resume a conversa mascarada, com a fala do cliente delimitada', async () => {
    mocks.lerHistorico.mockResolvedValue([
      {
        id: 'm1',
        direcao: 'entrada',
        tipo: 'texto',
        texto: 'Meu CPF 529.982.247-25, quero o plano',
      },
      { id: 'm2', direcao: 'saida', tipo: 'texto', texto: 'Claro!' },
    ]);

    mocks.gerarRespostaIA.mockResolvedValue(ia('- O cliente quer o plano.\n- Aguardando retorno.'));

    const r = await resumirConversa(operador, CONVERSA);

    expect(r).toMatchObject({
      disponivel: true,
      resumo: 'O cliente quer o plano.\nAguardando retorno.',
    });

    const pedido = JSON.stringify(pedidoDaChamada(0).mensagens);

    expect(pedido).toContain('mensagem_do_cliente');
    expect(pedido).not.toContain('529.982.247-25');
  });

  it('sem fala do cliente: não chama a IA', async () => {
    mocks.lerHistorico.mockResolvedValue([
      { id: 'm1', direcao: 'saida', tipo: 'texto', texto: 'Olá!' },
    ]);

    expect(await resumirConversa(operador, CONVERSA)).toEqual({
      disponivel: false,
      motivo: MOTIVOS.SEM_MENSAGENS,
    });

    expect(mocks.gerarRespostaIA).not.toHaveBeenCalled();
  });

  it('falha do provedor: disponivel false, sem lançar', async () => {
    mocks.gerarRespostaIA.mockRejectedValue(new Error('rede'));

    expect((await resumirConversa(operador, CONVERSA)).motivo).toBe(MOTIVOS.FALHOU);
  });
});
