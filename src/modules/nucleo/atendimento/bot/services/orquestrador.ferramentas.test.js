import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { definirFerramenta } from '../../ferramentas/definicao.js';
import { responderMensagem } from './orquestrador.service.js';

/**
 * S2-A01 (C13) no orquestrador: sem ferramenta liberada, o prompt e a entrega são os de antes;
 * com ferramenta liberada, o bloco entra no prompt e os pedidos da rodada gravada vão ao motor,
 * sem mudar a entrega (no modo sombra continua rascunho, nada é enviado pelo motor).
 */

const mocks = vi.hoisted(() => ({
  lerSituacaoDaRodada: vi.fn(),
  lerHistorico: vi.fn(),
  tomarRodada: vi.fn(),
  liberarRodada: vi.fn(),
  registrarDecisao: vi.fn(),
  concluirEnvioDaRodada: vi.fn(),
  falharEnvioDaRodada: vi.fn(),
  botEstaLigado: vi.fn(),
  obterContextoDoNegocio: vi.fn(),
  haHumanoNoHorario: vi.fn(),
  enviarMensagem: vi.fn(),
  gerarRespostaIA: vi.fn(),
  featureAtiva: vi.fn(),
  obterApiPublica: vi.fn(),
  buscarUsuarioBot: vi.fn(),
  lerContextoPessoa: vi.fn(),
  listarCatalogo: vi.fn(),
  pedirTransbordo: vi.fn(),
  guardarRascunho: vi.fn(),
  botPausadoNaConversa: vi.fn(),
  conferirLoop: vi.fn(),
  avisarClienteSemIA: vi.fn(),
  obsoletarRascunhos: vi.fn(),
  transbordoAntesDaIA: vi.fn(),
  ferramentasParaOModelo: vi.fn(),
  processarPedidosDaRodada: vi.fn(),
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

vi.mock('../../ferramentas/services/executor.service.js', () => ({
  ferramentasParaOModelo: mocks.ferramentasParaOModelo,
  processarPedidosDaRodada: mocks.processarPedidosDaRodada,
}));

vi.mock('../adapters/rodadas.repository.js', () => ({
  lerSituacaoDaRodada: mocks.lerSituacaoDaRodada,
  lerHistorico: mocks.lerHistorico,
  tomarRodada: mocks.tomarRodada,
  liberarRodada: mocks.liberarRodada,
  registrarDecisao: mocks.registrarDecisao,
  concluirEnvioDaRodada: mocks.concluirEnvioDaRodada,
  falharEnvioDaRodada: mocks.falharEnvioDaRodada,
}));

vi.mock('../adapters/intencao.repository.js', () => ({ gravarIntencaoDaConversa: vi.fn() }));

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
vi.mock('#core/tenant/usuario-bot.js', () => ({ buscarUsuarioBot: mocks.buscarUsuarioBot }));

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
const CONVERSA = '00000000-0000-4000-8000-0000000000b1';
const CANAL = '00000000-0000-4000-8000-0000000000c1';
const PESSOA = '00000000-0000-4000-8000-0000000000e1';
const BOT = '00000000-0000-4000-8000-0000000000b0';
const RODADA = '00000000-0000-4000-8000-0000000000d1';
const SAIDA = '00000000-0000-4000-8000-0000000000f1';
const AGORA = new Date('2026-12-06T12:00:00Z');
const DEPOIS = new Date('2026-12-07T10:00:00Z');
const CUSTO = 0.0123;
const TOKENS_ENTRADA = 10;
const TOKENS_SAIDA = 5;
const JOB = { tenantId: TENANT, mensagemId: MENSAGEM };

const CONTEXTO = {
  versao: 'v1abc',
  geradoEm: AGORA.toISOString(),
  empresa: { nome: 'Loja Fictícia', fuso: 'America/Sao_Paulo' },
  persona: { nomeAssistente: 'Ana', tom: 'neutro', usarEmoji: false, avisoAssistenteVirtual: '' },
  instrucoes: '',
  faq: [{ id: 'f1', pergunta: 'Horário?', resposta: 'Das 9h às 18h.' }],
  dadosFixos: [],
  horario: null,
  mensagens: { boasVindas: null, foraDoHorario: null, encerramento: null },
};

/** @param {object} [extra] */
const situacao = (extra = {}) => ({
  mensagem: {
    id: MENSAGEM,
    conversaId: CONVERSA,
    direcao: 'entrada',
    tipo: 'texto',
    texto: 'Qual o horário?',
  },
  conversa: {
    id: CONVERSA,
    canalId: CANAL,
    status: 'aberta',
    modoIa: 'autopilot',
    leadId: PESSOA,
    janelaExpiraEm: DEPOIS,
  },
  ultimaSaidaManual: false,
  // O bot já falou antes: sem o aviso de assistente virtual (a primeira resposta tem teste próprio).
  ultimaDecisao: 'responder',
  haEntradaMaisNova: false,
  ...extra,
});

/** @param {object} conversa */
const comConversa = (conversa) => {
  const base = situacao();

  return { ...base, conversa: { ...base.conversa, ...conversa } };
};

/** Resposta da IA com o texto dado. @param {string} texto */
const ia = (texto) => ({
  semIA: false,
  texto,
  modelo: 'gpt-4o-mini',
  tokens: { entrada: TOKENS_ENTRADA, saida: TOKENS_SAIDA, cache: 0 },
  custoCentavos: CUSTO,
});

const json = (objeto) => JSON.stringify(objeto);

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  mocks.lerSituacaoDaRodada.mockResolvedValue(situacao());

  mocks.lerHistorico.mockResolvedValue([
    { direcao: 'saida', tipo: 'texto', texto: 'Olá!' },
    { direcao: 'entrada', tipo: 'texto', texto: 'Oi' },
  ]);

  mocks.tomarRodada.mockResolvedValue({ id: RODADA, tentativas: 1 });
  mocks.liberarRodada.mockResolvedValue(true);
  mocks.registrarDecisao.mockResolvedValue(true);
  mocks.obsoletarRascunhos.mockResolvedValue(undefined);
  mocks.transbordoAntesDaIA.mockResolvedValue(null);
  mocks.concluirEnvioDaRodada.mockResolvedValue(true);
  mocks.falharEnvioDaRodada.mockResolvedValue(true);
  mocks.botEstaLigado.mockResolvedValue(true);
  mocks.obterContextoDoNegocio.mockResolvedValue(CONTEXTO);
  mocks.haHumanoNoHorario.mockReturnValue({ disponivel: true, proximaAbertura: null });
  mocks.enviarMensagem.mockResolvedValue({ mensagemId: SAIDA });
  mocks.featureAtiva.mockResolvedValue(true);
  mocks.buscarUsuarioBot.mockResolvedValue(BOT);
  mocks.lerContextoPessoa.mockResolvedValue({ campos: { nome: 'Maria' }, situacao: 'ativa' });
  mocks.listarCatalogo.mockResolvedValue({ itens: [], truncado: false });

  mocks.obterApiPublica.mockReturnValue({
    lerContextoPessoa: mocks.lerContextoPessoa,
    listarCatalogo: mocks.listarCatalogo,
  });

  mocks.gerarRespostaIA.mockResolvedValue(
    ia(json({ decisao: 'responder', resposta: 'Das 9h às 18h.' })),
  );

  mocks.pedirTransbordo.mockResolvedValue(undefined);
  mocks.guardarRascunho.mockResolvedValue(undefined);
  mocks.botPausadoNaConversa.mockResolvedValue(false);
  mocks.conferirLoop.mockResolvedValue(null);
  mocks.avisarClienteSemIA.mockResolvedValue({ avisado: false, mensagemId: null });
  mocks.ferramentasParaOModelo.mockResolvedValue([]);
  mocks.processarPedidosDaRodada.mockResolvedValue([]);
});

const FERRAMENTA = definirFerramenta({
  nome: 'mover_etapa',
  descricao: 'Move a oportunidade.',
  entrada: z.object({ etapa: z.string() }),
  saida: z.unknown(),
  modulo: 'crm',
  executar: async () => ({}),
});
const PEDIDO = {
  decisao: 'responder',
  resposta: 'Vou ver.',
  ferramentas: [{ nome: 'mover_etapa', entrada: { etapa: 'x' } }],
};
const prompt = () => mocks.gerarRespostaIA.mock.calls[0][0].mensagens[0].content;

describe('ferramentas na rodada (C13)', () => {
  it('sem ferramenta liberada: prompt sem bloco e o motor não é chamado, mesmo com a chave', async () => {
    mocks.gerarRespostaIA.mockResolvedValue(ia(json(PEDIDO)));

    const resultado = await responderMensagem(JOB, { agora: AGORA });

    expect(prompt()).not.toContain('Ferramentas que você pode pedir');
    expect(mocks.processarPedidosDaRodada).not.toHaveBeenCalled();
    expect(resultado).toMatchObject({ resultado: 'concluida', entrega: 'envio' });
  });

  it('com ferramenta liberada no modo sombra: bloco no prompt, pedido ao motor, entrega rascunho', async () => {
    mocks.lerSituacaoDaRodada.mockResolvedValue(comConversa({ modoIa: 'shadow' }));
    mocks.ferramentasParaOModelo.mockResolvedValue([FERRAMENTA]);
    mocks.gerarRespostaIA.mockResolvedValue(ia(json(PEDIDO)));

    const resultado = await responderMensagem(JOB, { agora: AGORA });

    expect(prompt()).toContain('- mover_etapa: Move a oportunidade.');

    expect(mocks.processarPedidosDaRodada).toHaveBeenCalledWith({
      tenantId: TENANT,
      conversa: { id: CONVERSA, modoIa: 'shadow', pessoaId: PESSOA },
      rodadaId: RODADA,
      texto: json(PEDIDO),
      oferecidas: ['mover_etapa'],
    });

    expect(mocks.guardarRascunho).toHaveBeenCalledTimes(1);
    expect(mocks.enviarMensagem).not.toHaveBeenCalled();
    expect(resultado.entrega).toBe('rascunho');
  });

  it('falha ao listar ferramentas não derruba a rodada', async () => {
    mocks.ferramentasParaOModelo.mockRejectedValue(new Error('banco fora'));

    const resultado = await responderMensagem(JOB, { agora: AGORA });

    expect(resultado.resultado).toBe('concluida');
    expect(mocks.processarPedidosDaRodada).not.toHaveBeenCalled();
  });
});
