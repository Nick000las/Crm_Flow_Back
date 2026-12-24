/**
 * Casos do simulador (modo teste do orquestrador, S1-G06) para as regras de resposta: S1-C07
 * (BC-05, SEG-04) e S1-C08 (RESP-01, 02, 03, 04, 06, 09, 10, 11, 17). O modelo é dublado:
 * cada caso confere o pedido montado (o que o modelo recebe) e o tratamento da resposta (o que
 * o cliente receberia). Se o modelo real obedece ao pedido (tom, brevidade, recusa, escolher
 * perguntar) não é testável offline: fica para o simulador com a IA real.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MOTIVOS_DA_RODADA } from '../constants.js';
import { responderMensagem } from '../services/orquestrador.service.js';
import { AVISO_VAI_VERIFICAR, MOTIVOS_DAS_REGRAS, RESPOSTA_CURTA } from './constants.js';

const mocks = vi.hoisted(() => ({
  obterContextoDoNegocio: vi.fn(),
  haHumanoNoHorario: vi.fn(),
  gerarRespostaIA: vi.fn(),
  featureAtiva: vi.fn(),
  enviarMensagem: vi.fn(),
  pedirTransbordo: vi.fn(),
  guardarRascunho: vi.fn(),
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

vi.mock('../../conhecimento/contexto.publico.js', async (importOriginal) => ({
  ...(await importOriginal()),
  obterContextoDoNegocio: mocks.obterContextoDoNegocio,
  haHumanoNoHorario: mocks.haHumanoNoHorario,
}));

vi.mock('../adapters/rodadas.repository.js', () => ({
  lerSituacaoDaRodada: vi.fn(),
  lerHistorico: vi.fn(),
  tomarRodada: vi.fn(),
  liberarRodada: vi.fn(),
  registrarDecisao: vi.fn(),
  concluirEnvioDaRodada: vi.fn(),
  falharEnvioDaRodada: vi.fn(),
}));

vi.mock('../../configuracao/services/bot.service.js', () => ({ botEstaLigado: vi.fn() }));
vi.mock('../../envio/services/envio.service.js', () => ({ enviarMensagem: mocks.enviarMensagem }));
vi.mock('../../services/ia.service.js', () => ({ gerarRespostaIA: mocks.gerarRespostaIA }));
vi.mock('#core/tenant/feature-flags.js', () => ({ featureAtiva: mocks.featureAtiva }));
vi.mock('#core/registry/modules.js', () => ({ obterApiPublica: vi.fn() }));
vi.mock('#core/tenant/usuario-bot.js', () => ({ buscarUsuarioBot: vi.fn() }));

vi.mock('../services/ganchos-do-bloco-d.service.js', () => ({
  pedirTransbordo: mocks.pedirTransbordo,
  guardarRascunho: mocks.guardarRascunho,
  obsoletarRascunhos: vi.fn(async () => {}),
  transbordoAntesDaIA: vi.fn(async () => null),
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const AGORA = new Date('2026-12-06T12:00:00Z');
const TEXTO_PADRAO_DO_AVISO = 'Sou o assistente virtual da empresa.';

const CONTEXTO = {
  versao: 'v1',
  geradoEm: AGORA.toISOString(),
  empresa: { nome: 'Loja Fictícia', fuso: 'America/Sao_Paulo' },
  persona: {
    nomeAssistente: 'Ana',
    tom: 'descontraido',
    usarEmoji: false,
    avisoAssistenteVirtual: TEXTO_PADRAO_DO_AVISO,
  },
  instrucoes: 'Ofereça o Plano A primeiro.\nNão prometa: instalação no mesmo dia',
  faq: [{ id: 'f1', pergunta: 'Qual o horário?', resposta: 'Das 9h às 18h.' }],
  dadosFixos: [{ id: 'd1', rotulo: 'Endereço', valor: 'Rua Fictícia, 1' }],
  horario: null,
  mensagens: { boasVindas: null, foraDoHorario: null, encerramento: null },
};

/** Conversa em que o bot já falou (sem aviso de assistente). */
const CONVERSA_EM_ANDAMENTO = [
  { direcao: 'entrada', texto: 'Oi, meu CEP é 01001-000' },
  { direcao: 'saida', texto: 'Olá! Como posso ajudar?' },
  { direcao: 'entrada', texto: 'Qual o horário?' },
];

const json = (objeto) => JSON.stringify(objeto);

/** O modelo dublado devolve este JSON. @param {object} decisao */
const modeloDevolve = (decisao) =>
  mocks.gerarRespostaIA.mockResolvedValue({
    semIA: false,
    texto: json(decisao),
    modelo: 'modelo-dublado',
    custoCentavos: 0,
  });

/** @param {object} [teste] */
const simular = (teste = {}) =>
  responderMensagem(
    { tenantId: TENANT },
    { agora: AGORA, teste: { historico: CONVERSA_EM_ANDAMENTO, ...teste } },
  );

/** O pedido que foi ao modelo. */
const pedido = () => {
  const { mensagens } = mocks.gerarRespostaIA.mock.calls[0][0];

  return { sistema: mensagens[0].content, conversa: mensagens.slice(1) };
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'info').mockImplementation(() => {});
  mocks.featureAtiva.mockResolvedValue(true);
  mocks.obterContextoDoNegocio.mockResolvedValue(CONTEXTO);
  mocks.haHumanoNoHorario.mockReturnValue({ disponivel: true, proximaAbertura: null });
  modeloDevolve({ decisao: 'responder', resposta: 'Das 9h às 18h.' });
});

describe('S1-C07: responder só com a base (BC-05)', () => {
  it('o pedido manda responder só com a base e transbordar com `sem_informacao`', async () => {
    await simular();

    const { sistema } = pedido();

    expect(sistema).toContain('Responda só com o que está na base');
    expect(sistema).toContain('"motivo": "sem_informacao"');
  });

  it('sem informação na base: diz que vai verificar e transborda (texto fixo, nunca o do modelo)', async () => {
    modeloDevolve({
      decisao: 'transbordar',
      motivo: 'sem_informacao',
      resposta: 'Acho que entregamos em 2 dias.',
    });

    const resultado = await simular({
      historico: [...CONVERSA_EM_ANDAMENTO, { direcao: 'entrada', texto: 'Vocês instalam ar?' }],
    });

    expect(resultado).toMatchObject({
      resultado: 'concluida',
      decisao: 'transbordar',
      motivo: MOTIVOS_DAS_REGRAS.SEM_INFORMACAO,
      entrega: 'envio',
      resposta: AVISO_VAI_VERIFICAR,
      envioSimulado: { tipo: 'texto', texto: AVISO_VAI_VERIFICAR },
    });
  });

  it('transbordo sem o sinal (ex.: pediu humano): nada sai ao cliente', async () => {
    modeloDevolve({ decisao: 'transbordar', resposta: 'Vou chamar alguém.' });

    await expect(simular()).resolves.toMatchObject({
      decisao: 'transbordar',
      motivo: MOTIVOS_DA_RODADA.DECISAO_DO_MODELO,
      entrega: 'nenhuma',
      envioSimulado: null,
    });
  });

  it('sinal desconhecido do modelo não vale', async () => {
    modeloDevolve({ decisao: 'transbordar', motivo: 'qualquer_coisa' });

    await expect(simular()).resolves.toMatchObject({
      motivo: MOTIVOS_DA_RODADA.DECISAO_DO_MODELO,
      entrega: 'nenhuma',
    });
  });

  it('modo sombra: transborda sem rascunho nem envio', async () => {
    modeloDevolve({ decisao: 'transbordar', motivo: 'sem_informacao' });

    await expect(simular({ modoIa: 'shadow' })).resolves.toMatchObject({
      decisao: 'transbordar',
      motivo: MOTIVOS_DAS_REGRAS.SEM_INFORMACAO,
      entrega: 'nenhuma',
      envioSimulado: null,
    });
  });
});

describe('S1-C07: promessas proibidas no texto de saída (SEG-04)', () => {
  it('o pedido lista as promessas proibidas, inclusive as do dono', async () => {
    await simular();

    const { sistema } = pedido();

    expect(sistema).toContain('Nunca prometa o que a base não prevê');
    expect(sistema).toContain('prazo ou data de entrega garantidos');
    expect(sistema).toContain('instalação no mesmo dia (proibido pelo dono)');
  });

  it.each([
    ['prazo garantido', 'Chega amanhã, prazo garantido!'],
    ['desconto não previsto', 'Para você faço 15% de desconto.'],
    ['reembolso', 'Se não gostar, fazemos o reembolso.'],
    ['termo do dono', 'Fazemos a instalação no mesmo dia.'],
  ])('%s: o filtro troca a resposta por transbordo com o aviso fixo', async (_caso, texto) => {
    modeloDevolve({ decisao: 'responder', resposta: texto });

    const resultado = await simular();

    expect(resultado).toMatchObject({
      decisao: 'transbordar',
      motivo: MOTIVOS_DAS_REGRAS.PROMESSA_PROIBIDA,
      resposta: AVISO_VAI_VERIFICAR,
      envioSimulado: { tipo: 'texto', texto: AVISO_VAI_VERIFICAR },
    });

    expect(JSON.stringify(resultado)).not.toContain(texto);
  });

  it('pergunta com promessa também é barrada', async () => {
    modeloDevolve({ decisao: 'perguntar', resposta: 'Quer o brinde de cortesia?' });

    await expect(simular()).resolves.toMatchObject({
      motivo: MOTIVOS_DAS_REGRAS.PROMESSA_PROIBIDA,
    });
  });

  it('promessa prevista na base passa', async () => {
    mocks.obterContextoDoNegocio.mockResolvedValue({
      ...CONTEXTO,
      faq: [{ id: 'f2', pergunta: 'Tem desconto?', resposta: '5% de desconto no Pix.' }],
    });

    modeloDevolve({ decisao: 'responder', resposta: 'No Pix tem 5% de desconto.' });

    await expect(simular()).resolves.toMatchObject({
      decisao: 'responder',
      resposta: 'No Pix tem 5% de desconto.',
    });
  });
});

describe('S1-C08: regras de resposta', () => {
  it('RESP-01 tom: o tom da persona vai ao pedido', async () => {
    await simular();

    expect(pedido().sistema).toContain('Tom: leve e descontraído');
  });

  it('RESP-02 persona: nome do assistente e da empresa no pedido', async () => {
    await simular();

    expect(pedido().sistema).toContain('Você é Ana, assistente virtual de atendimento da empresa');
    expect(pedido().sistema).toContain('Loja Fictícia');
  });

  it('RESP-03 aviso de assistente virtual: só na primeira resposta, antes do texto', async () => {
    const primeira = await simular({
      historico: [{ direcao: 'entrada', texto: 'Qual o horário?' }],
    });

    expect(primeira.envioSimulado).toEqual({
      tipo: 'texto',
      texto: 'Sou Ana, assistente virtual da Loja Fictícia.\nDas 9h às 18h.',
    });

    const seguinte = await simular();

    expect(seguinte.envioSimulado).toEqual({ tipo: 'texto', texto: 'Das 9h às 18h.' });
    expect(pedido().sistema).toContain('Não se apresente');
  });

  it('RESP-03: aviso escrito pelo dono substitui o gerado; vale também no aviso de verificar', async () => {
    mocks.obterContextoDoNegocio.mockResolvedValue({
      ...CONTEXTO,
      persona: { ...CONTEXTO.persona, avisoAssistenteVirtual: 'Oi! Aqui é a IA da loja.' },
    });

    modeloDevolve({ decisao: 'transbordar', motivo: 'sem_informacao' });

    const resultado = await simular({ historico: [{ direcao: 'entrada', texto: 'Tem estoque?' }] });

    expect(resultado.envioSimulado?.texto).toBe(`Oi! Aqui é a IA da loja.\n${AVISO_VAI_VERIFICAR}`);
  });

  it('RESP-04 instruções do dono: vão ao pedido e o pedido manda segui-las', async () => {
    await simular();

    expect(pedido().sistema).toContain('Ofereça o Plano A primeiro.');
    expect(pedido().sistema).toContain('Siga as instruções do dono do negócio');
  });

  it('RESP-06 respostas curtas: limite de frases no pedido e teto de tokens', async () => {
    await simular();

    expect(pedido().sistema).toContain(`até ${RESPOSTA_CURTA.FRASES} frases`);
    expect(mocks.gerarRespostaIA.mock.calls[0][0].maxTokens).toBeGreaterThan(0);
  });

  it('RESP-09 pergunta quando ambíguo: o pedido explica e a pergunta sai ao cliente', async () => {
    modeloDevolve({ decisao: 'perguntar', resposta: 'Qual unidade você quer?' });

    const resultado = await simular();

    expect(pedido().sistema).toContain('Mensagem ambígua');

    expect(resultado).toMatchObject({
      decisao: 'perguntar',
      envioSimulado: { tipo: 'texto', texto: 'Qual unidade você quer?' },
    });
  });

  it('RESP-10 memória: o histórico vai em ordem e o pedido manda não repetir perguntas', async () => {
    await simular();

    const { sistema, conversa } = pedido();

    expect(conversa).toEqual([
      // O texto do cliente vai delimitado pelo C11.
      {
        role: 'user',
        content: '<mensagem_do_cliente>\nOi, meu CEP é 01001-000\n</mensagem_do_cliente>',
      },
      { role: 'assistant', content: 'Olá! Como posso ajudar?' },
      { role: 'user', content: '<mensagem_do_cliente>\nQual o horário?\n</mensagem_do_cliente>' },
    ]);

    expect(sistema).toContain('não repita perguntas já respondidas');
  });

  it('RESP-11 recusa fora do negócio: o pedido explica; a recusa sai como resposta', async () => {
    modeloDevolve({
      decisao: 'responder',
      resposta: 'Não consigo ajudar com isso, mas posso falar dos nossos planos.',
    });

    const resultado = await simular({
      historico: [...CONVERSA_EM_ANDAMENTO, { direcao: 'entrada', texto: 'Quem ganha a eleição?' }],
    });

    expect(pedido().sistema).toContain('Assunto sem relação com o negócio');
    expect(resultado).toMatchObject({ decisao: 'responder', entrega: 'envio' });
  });

  it('RESP-17 personalização: o primeiro nome da pessoa do CRM vai ao pedido', async () => {
    await simular({ pessoa: { campos: { nome: 'Maria da Silva', email: null } } });

    expect(pedido().sistema).toContain('O cliente se chama Maria');
    expect(pedido().sistema).not.toContain('email');
  });

  it('RESP-17: sem pessoa, sem a linha do nome', async () => {
    await simular();

    expect(pedido().sistema).not.toContain('O cliente se chama');
  });
});
