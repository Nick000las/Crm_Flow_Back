/**
 * S2-G09 pelo orquestrador: a irritação vira transbordo antes da IA (só ligada, e depois das
 * palavras de risco), a resposta citada leva o id da Meta da pergunta, a resposta longa sai em
 * partes (com a auditoria em `fontes`, e inteira quando o anti-loop não deixa folga) e o
 * simulador mostra cada um. Tudo desligado por padrão: nada muda.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { PADRAO_DO_COMPORTAMENTO } from '../comportamento/configuracao.js';
import { MOTIVO_IRRITACAO } from '../comportamento/constants.js';
import { responderMensagem } from './orquestrador.service.js';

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
  pedirTransbordo: vi.fn(),
  guardarRascunho: vi.fn(),
  obsoletarRascunhos: vi.fn(),
  transbordoAntesDaIA: vi.fn(),
  botPausadoNaConversa: vi.fn(),
  conferirLoop: vi.fn(),
  avisarClienteSemIA: vi.fn(),
  lerComportamento: vi.fn(),
  idExternoParaCitar: vi.fn(),
  mensagensDoBot: vi.fn(),
  esperar: vi.fn(),
}));

vi.mock('../../conhecimento/busca-hibrida/adapters/busca-hibrida.repository.js', () => ({
  temTrechosAtivos: vi.fn(async () => false),
  buscarCandidatos: vi.fn(async () => ({ porVetor: [], porTexto: [] })),
}));

vi.mock('../../ferramentas/adapters/ferramentas.repository.js', async (importOriginal) => ({
  ...(await importOriginal()),
  lerAutonomiasDoTenant: vi.fn(async () => new Map()),
}));

vi.mock('node:timers/promises', () => ({ setTimeout: mocks.esperar }));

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

vi.mock('../adapters/intencao.repository.js', () => ({ gravarIntencaoDaConversa: vi.fn() }));

vi.mock('../vendas/services/vendas.service.js', () => ({
  aplicarVendas: vi.fn(async () => null),
  lerCamposDaExtracao: vi.fn(async () => null),
}));

vi.mock('../comportamento/services/comportamento.service.js', () => ({
  lerComportamentoDoBot: mocks.lerComportamento,
  idExternoParaCitar: mocks.idExternoParaCitar,
  mensagensDoBotNaConversa: mocks.mensagensDoBot,
}));

vi.mock('../../configuracao/services/bot.service.js', () => ({
  botEstaLigado: mocks.botEstaLigado,
}));

vi.mock('../../conhecimento/contexto.publico.js', () => ({
  obterContextoDoNegocio: mocks.obterContextoDoNegocio,
  haHumanoNoHorario: mocks.haHumanoNoHorario,
  PERSONA_PADRAO: { avisoAssistenteVirtual: 'Sou o assistente virtual da empresa.' },
}));

vi.mock('../../envio/services/envio.service.js', () => ({ enviarMensagem: mocks.enviarMensagem }));
vi.mock('../../services/ia.service.js', () => ({ gerarRespostaIA: mocks.gerarRespostaIA }));
vi.mock('#core/tenant/feature-flags.js', () => ({ featureAtiva: mocks.featureAtiva }));
vi.mock('#core/registry/modules.js', () => ({ obterApiPublica: mocks.obterApiPublica }));
vi.mock('#core/tenant/usuario-bot.js', () => ({ buscarUsuarioBot: vi.fn(async () => null) }));

vi.mock('./ganchos-do-bloco-d.service.js', () => ({
  pedirTransbordo: mocks.pedirTransbordo,
  guardarRascunho: mocks.guardarRascunho,
  obsoletarRascunhos: mocks.obsoletarRascunhos,
  transbordoAntesDaIA: mocks.transbordoAntesDaIA,
}));

vi.mock('./anti-loop.service.js', () => ({
  botPausadoNaConversa: mocks.botPausadoNaConversa,
  conferirLoop: mocks.conferirLoop,
}));

vi.mock('./plano-b.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  avisarClienteSemIA: mocks.avisarClienteSemIA,
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const MENSAGEM = '00000000-0000-4000-8000-0000000000a1';
const ANTERIOR = '00000000-0000-4000-8000-0000000000a2';
const CONVERSA = '00000000-0000-4000-8000-0000000000b1';
const CANAL = '00000000-0000-4000-8000-0000000000c1';
const RODADA = '00000000-0000-4000-8000-0000000000d1';
const SAIDA = '00000000-0000-4000-8000-0000000000f1';
const AGORA = new Date('2026-12-08T12:00:00Z');
const DEPOIS = new Date('2026-12-09T10:00:00Z');
const JOB = { tenantId: TENANT, mensagemId: MENSAGEM };
const WAMID = 'wamid.HBgNNTUxMTk5OTk5OTk5ORUCABIYFjNFQjA';
const DUAS = 2;
const LIMITE_DO_LOOP = 10;

const CONTEXTO = {
  versao: 'v1',
  geradoEm: AGORA.toISOString(),
  empresa: { nome: 'Loja Fictícia', fuso: 'America/Sao_Paulo' },
  persona: { nomeAssistente: 'Ana', tom: 'neutro', usarEmoji: false, avisoAssistenteVirtual: '' },
  instrucoes: '',
  faq: [],
  dadosFixos: [],
  horario: null,
  mensagens: { boasVindas: null, foraDoHorario: null, encerramento: null },
};

const RESPOSTA_LONGA = [
  'Que bom que você quer conhecer a loja! A gente atende pelo WhatsApp e responde as dúvidas sobre os modelos.',
  'As cores disponíveis aparecem no site, e você pode escolher a que combina mais com o seu ambiente.',
  'Se preferir, eu te ajudo a comparar os modelos e escolher o tamanho certo para o espaço que você tem.',
  'É só me contar o que você procura que eu sigo daqui com você, sem pressa nenhuma.',
].join('\n\n');

/** @param {Partial<typeof PADRAO_DO_COMPORTAMENTO>} extra */
const comportamento = (extra = {}) => ({ ...PADRAO_DO_COMPORTAMENTO, ...extra });

/** @param {string} texto */
const situacao = (texto) => ({
  mensagem: { id: MENSAGEM, conversaId: CONVERSA, direcao: 'entrada', tipo: 'texto', texto },
  conversa: {
    id: CONVERSA,
    canalId: CANAL,
    status: 'aberta',
    modoIa: 'autopilot',
    leadId: null,
    janelaExpiraEm: DEPOIS,
  },
  ultimaSaidaManual: false,
  ultimaDecisao: 'responder',
  transbordoPendente: false,
  haEntradaMaisNova: false,
});

/** @param {string} resposta */
const iaResponde = (resposta) =>
  mocks.gerarRespostaIA.mockResolvedValue({
    semIA: false,
    texto: JSON.stringify({ decisao: 'responder', resposta }),
    modelo: 'gpt-4o-mini',
    tokens: { entrada: 1, saida: 1, cache: 0 },
    custoCentavos: 0,
  });

const gravada = () => mocks.registrarDecisao.mock.calls[0][1];

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});

  mocks.lerSituacaoDaRodada.mockResolvedValue(situacao('Quanto custa?'));

  mocks.lerHistorico.mockResolvedValue([
    { id: SAIDA, direcao: 'saida', tipo: 'texto', texto: 'Olá!' },
    { id: ANTERIOR, direcao: 'entrada', tipo: 'texto', texto: 'Vocês entregam em Curitiba?' },
    { id: MENSAGEM, direcao: 'entrada', tipo: 'texto', texto: 'Queria o azul' },
  ]);

  mocks.tomarRodada.mockResolvedValue({ id: RODADA, tentativas: 1 });
  mocks.registrarDecisao.mockResolvedValue(true);
  mocks.concluirEnvioDaRodada.mockResolvedValue(true);
  mocks.botEstaLigado.mockResolvedValue(true);
  mocks.obterContextoDoNegocio.mockResolvedValue(CONTEXTO);
  mocks.haHumanoNoHorario.mockReturnValue({ disponivel: true, proximaAbertura: null });
  mocks.enviarMensagem.mockResolvedValue({ mensagemId: SAIDA });
  mocks.featureAtiva.mockResolvedValue(true);
  mocks.obterApiPublica.mockReturnValue({});
  mocks.obsoletarRascunhos.mockResolvedValue(undefined);
  mocks.transbordoAntesDaIA.mockResolvedValue(null);
  mocks.botPausadoNaConversa.mockResolvedValue(false);
  mocks.conferirLoop.mockResolvedValue(null);
  mocks.avisarClienteSemIA.mockResolvedValue({ avisado: false, mensagemId: null });
  mocks.lerComportamento.mockResolvedValue(comportamento());
  mocks.idExternoParaCitar.mockResolvedValue(WAMID);
  mocks.mensagensDoBot.mockResolvedValue({ curta: 0, longa: 0, dia: 0 });
  mocks.esperar.mockResolvedValue(undefined);
  iaResponde('Entregamos sim!');
});

describe('irritação do cliente vira transbordo (ENT-09)', () => {
  it('ligada: transborda antes da IA, com o motivo e os sinais na auditoria', async () => {
    mocks.lerComportamento.mockResolvedValue(comportamento({ irritacaoVaiParaHumano: true }));

    mocks.lerSituacaoDaRodada.mockResolvedValue(
      situacao('Que absurdo, ninguém resolve nada aqui!'),
    );

    await expect(responderMensagem(JOB, { agora: AGORA })).resolves.toMatchObject({
      decisao: 'transbordar',
      motivo: MOTIVO_IRRITACAO,
    });

    expect(mocks.gerarRespostaIA).not.toHaveBeenCalled();

    expect(gravada()).toMatchObject({
      decisao: 'transbordar',
      motivo: MOTIVO_IRRITACAO,
      fontes: { irritacao: { sinais: ['frase_forte'] } },
    });

    expect(mocks.pedirTransbordo).toHaveBeenCalledWith(
      expect.objectContaining({ motivo: MOTIVO_IRRITACAO, termo: null }),
    );
  });

  it('desligada (o padrão): a mesma mensagem vai à IA', async () => {
    mocks.lerSituacaoDaRodada.mockResolvedValue(
      situacao('Que absurdo, ninguém resolve nada aqui!'),
    );

    await responderMensagem(JOB, { agora: AGORA });

    expect(mocks.gerarRespostaIA).toHaveBeenCalledTimes(1);
    expect(mocks.pedirTransbordo).not.toHaveBeenCalled();
  });

  it('palavrão em contexto positivo não transborda', async () => {
    mocks.lerComportamento.mockResolvedValue(comportamento({ irritacaoVaiParaHumano: true }));
    mocks.lerSituacaoDaRodada.mockResolvedValue(situacao('Porra, adorei o produto!!!'));

    await responderMensagem(JOB, { agora: AGORA });

    expect(mocks.gerarRespostaIA).toHaveBeenCalledTimes(1);
    expect(mocks.pedirTransbordo).not.toHaveBeenCalled();
  });

  it('palavra de risco vem antes (o motivo mais grave fica)', async () => {
    mocks.lerComportamento.mockResolvedValue(comportamento({ irritacaoVaiParaHumano: true }));
    mocks.lerSituacaoDaRodada.mockResolvedValue(situacao('Que absurdo, vou no procon'));

    mocks.transbordoAntesDaIA.mockResolvedValue({
      decisao: 'transbordar',
      motivo: 'palavra_de_risco',
      termo: 'procon',
      resposta: null,
      contextoVersao: null,
      modelo: null,
      custoCentavos: null,
    });

    await responderMensagem(JOB, { agora: AGORA });

    expect(gravada()).toMatchObject({ motivo: 'palavra_de_risco' });
  });
});

describe('resposta citada (ENT-13)', () => {
  it('ligada, várias mensagens seguidas com pergunta: cita a pergunta pelo id da Meta', async () => {
    mocks.lerComportamento.mockResolvedValue(comportamento({ responderCitando: true }));

    await responderMensagem(JOB, { agora: AGORA });

    expect(mocks.idExternoParaCitar).toHaveBeenCalledWith(TENANT, {
      conversaId: CONVERSA,
      mensagemId: ANTERIOR,
    });

    expect(mocks.enviarMensagem.mock.calls[0][0].mensagem).toEqual({
      tipo: 'texto',
      texto: 'Entregamos sim!',
      respondendoA: WAMID,
    });

    expect(gravada().fontes).toMatchObject({ citacao: { mensagemId: ANTERIOR } });
  });

  it('uma mensagem só, ou desligada: sem citação', async () => {
    mocks.lerHistorico.mockResolvedValue([
      { id: SAIDA, direcao: 'saida', tipo: 'texto', texto: 'Olá!' },
      { id: MENSAGEM, direcao: 'entrada', tipo: 'texto', texto: 'Vocês entregam?' },
    ]);

    mocks.lerComportamento.mockResolvedValue(comportamento({ responderCitando: true }));

    await responderMensagem(JOB, { agora: AGORA });

    expect(mocks.enviarMensagem.mock.calls[0][0].mensagem).not.toHaveProperty('respondendoA');
    expect(mocks.idExternoParaCitar).not.toHaveBeenCalled();
  });

  it('sem o id da Meta: sai sem citar e sem a marca na auditoria', async () => {
    mocks.lerComportamento.mockResolvedValue(comportamento({ responderCitando: true }));
    mocks.idExternoParaCitar.mockResolvedValue(null);

    await responderMensagem(JOB, { agora: AGORA });

    expect(mocks.enviarMensagem.mock.calls[0][0].mensagem).not.toHaveProperty('respondendoA');
    expect(gravada().fontes ?? {}).not.toHaveProperty('citacao');
  });
});

describe('resposta longa dividida (RESP-07)', () => {
  it('ligada: sai em partes, com intervalo, e a rodada guarda a resposta inteira', async () => {
    mocks.lerComportamento.mockResolvedValue(comportamento({ dividirRespostaLonga: true }));
    iaResponde(RESPOSTA_LONGA);

    await responderMensagem(JOB, { agora: AGORA });

    const enviados = mocks.enviarMensagem.mock.calls.map(([pedido]) => pedido.mensagem.texto);

    expect(enviados.length).toBeGreaterThanOrEqual(DUAS);
    expect(enviados.join('\n\n')).toBe(RESPOSTA_LONGA);
    expect(mocks.esperar).toHaveBeenCalledTimes(enviados.length - 1);
    expect(mocks.concluirEnvioDaRodada).toHaveBeenCalledTimes(1);
    expect(gravada().resposta).toBe(RESPOSTA_LONGA);
    expect(gravada().fontes).toMatchObject({ divisao: { partes: enviados.length } });
  });

  it('sem folga no anti-loop: sai inteira', async () => {
    mocks.lerComportamento.mockResolvedValue(comportamento({ dividirRespostaLonga: true }));
    mocks.mensagensDoBot.mockResolvedValue({ curta: LIMITE_DO_LOOP / DUAS, longa: 0, dia: 0 });
    iaResponde(RESPOSTA_LONGA);

    await responderMensagem(JOB, { agora: AGORA });

    expect(mocks.enviarMensagem).toHaveBeenCalledTimes(1);
    expect(gravada().fontes ?? {}).not.toHaveProperty('divisao');
  });

  it('desligada (o padrão): uma mensagem só, sem contar nada', async () => {
    iaResponde(RESPOSTA_LONGA);

    await responderMensagem(JOB, { agora: AGORA });

    expect(mocks.enviarMensagem).toHaveBeenCalledTimes(1);
    expect(mocks.mensagensDoBot).not.toHaveBeenCalled();
  });

  it('modo sombra: vira rascunho inteiro, sem dividir nem citar', async () => {
    mocks.lerComportamento.mockResolvedValue(
      comportamento({ dividirRespostaLonga: true, responderCitando: true }),
    );

    mocks.lerSituacaoDaRodada.mockResolvedValue({
      ...situacao('Quanto custa?'),
      conversa: { ...situacao('').conversa, modoIa: 'shadow' },
    });

    iaResponde(RESPOSTA_LONGA);

    await responderMensagem(JOB, { agora: AGORA });

    expect(mocks.enviarMensagem).not.toHaveBeenCalled();
    expect(mocks.guardarRascunho).toHaveBeenCalledTimes(1);
    expect(gravada().fontes ?? {}).not.toHaveProperty('divisao');
  });
});

describe('simulador (cada um com caso)', () => {
  const historico = [
    { direcao: 'saida', texto: 'Olá!' },
    { direcao: 'entrada', texto: 'Vocês entregam em Curitiba?' },
    { direcao: 'entrada', texto: 'Queria o azul' },
  ];

  it('mostra as partes e a mensagem que seria citada, sem esperar', async () => {
    mocks.lerComportamento.mockResolvedValue(
      comportamento({ dividirRespostaLonga: true, responderCitando: true }),
    );

    iaResponde(RESPOSTA_LONGA);

    const resultado = await responderMensagem(
      { tenantId: TENANT },
      { agora: AGORA, teste: { historico } },
    );

    expect(resultado.envioSimulado).toMatchObject({
      tipo: 'texto',
      citando: 'Vocês entregam em Curitiba?',
    });

    expect(resultado.envioSimulado.partes.join('\n\n')).toBe(RESPOSTA_LONGA);
    expect(mocks.esperar).not.toHaveBeenCalled();
    expect(mocks.enviarMensagem).not.toHaveBeenCalled();
  });

  it('mostra a irritação que passou para a equipe', async () => {
    mocks.lerComportamento.mockResolvedValue(comportamento({ irritacaoVaiParaHumano: true }));

    const resultado = await responderMensagem(
      { tenantId: TENANT },
      {
        agora: AGORA,
        teste: { historico: [{ direcao: 'entrada', texto: 'JÁ FALEI QUE QUERO O AZUL!!!' }] },
      },
    );

    expect(resultado).toMatchObject({
      decisao: 'transbordar',
      motivo: MOTIVO_IRRITACAO,
      irritacao: { sinais: ['frase_fraca', 'enfase'] },
    });
  });
});
