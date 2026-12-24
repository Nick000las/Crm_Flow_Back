import { beforeEach, describe, expect, it, vi } from 'vitest';

import { responderMensagem } from '../bot/services/orquestrador.service.js';
import { LIMITES_DAS_ROTINAS } from './constants.js';
import { blocoDasRotinas, blocoDoDetalhe, estimarTokens } from './prompt.js';

/**
 * S2-A03: medição dos tokens de entrada por rodada no C6 (`registrarUsoIA`), com o provedor
 * falso (sem rede: conta 1 token a cada 4 caracteres do pedido) e N rotinas ativas (0, 1, 10 e
 * 30), todas no tamanho máximo (pior caso). Compara o "antes" (todas as rotinas com o detalhe
 * em toda rodada) com o "depois" (lista curta com limite e o detalhe só da escolhida) e fixa as
 * metas. `MEDIR_TOKENS=1` imprime a tabela.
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
  featureAtiva: vi.fn(),
  obterApiPublica: vi.fn(),
  buscarUsuarioBot: vi.fn(),
  pedirTransbordo: vi.fn(),
  guardarRascunho: vi.fn(),
  obsoletarRascunhos: vi.fn(),
  transbordoAntesDaIA: vi.fn(),
  botPausadoNaConversa: vi.fn(),
  conferirLoop: vi.fn(),
  avisarClienteSemIA: vi.fn(),
  ferramentasParaOModelo: vi.fn(),
  processarPedidosDaRodada: vi.fn(),
  listarRotinasAtivas: vi.fn(),
  lerUsoRecente: vi.fn(),
  lerUltimoUsoDasRotinas: vi.fn(),
  registrarUsoDaRotina: vi.fn(),
  // C6 de verdade (`gerarRespostaIA`), com o provedor e o registro de uso falsos.
  chamarIA: vi.fn(),
  podeUsarIA: vi.fn(),
  registrarUsoIA: vi.fn(),
}));

vi.mock('../ferramentas/adapters/ferramentas.repository.js', async (importOriginal) => ({
  ...(await importOriginal()),
  lerAutonomiasDoTenant: vi.fn(async () => new Map()),
}));

vi.mock('./adapters/rotinas.repository.js', () => ({
  listarRotinasAtivas: mocks.listarRotinasAtivas,
  lerUsoRecente: mocks.lerUsoRecente,
  lerUltimoUsoDasRotinas: mocks.lerUltimoUsoDasRotinas,
  registrarUsoDaRotina: mocks.registrarUsoDaRotina,
}));

vi.mock('../adapters/ia-openai-compat.provider.js', async (importOriginal) => ({
  ...(await importOriginal()),
  chamarIA: mocks.chamarIA,
}));

// A configuração da IA do provedor falso (o resto do ambiente não importa aqui).
vi.mock('#core/config/env.js', async (importOriginal) => ({
  ...(await importOriginal()),
  loadEnv: () => ({
    IA_BASE_URL: 'https://ia.falsa.test/v1',
    IA_API_KEY: 'chave-falsa',
    IA_MODELO: 'gpt-4o-mini',
  }),
}));

vi.mock('../services/uso-ia.service.js', () => ({
  podeUsarIA: mocks.podeUsarIA,
  registrarUsoIA: mocks.registrarUsoIA,
}));

vi.mock('../ferramentas/services/executor.service.js', () => ({
  ferramentasParaOModelo: mocks.ferramentasParaOModelo,
  processarPedidosDaRodada: mocks.processarPedidosDaRodada,
}));

vi.mock('../bot/adapters/rodadas.repository.js', () => ({
  lerSituacaoDaRodada: mocks.lerSituacaoDaRodada,
  lerHistorico: mocks.lerHistorico,
  tomarRodada: mocks.tomarRodada,
  liberarRodada: mocks.liberarRodada,
  registrarDecisao: mocks.registrarDecisao,
  concluirEnvioDaRodada: mocks.concluirEnvioDaRodada,
  falharEnvioDaRodada: mocks.falharEnvioDaRodada,
}));

vi.mock('../bot/adapters/intencao.repository.js', () => ({ gravarIntencaoDaConversa: vi.fn() }));
vi.mock('../configuracao/services/bot.service.js', () => ({ botEstaLigado: mocks.botEstaLigado }));

vi.mock('../conhecimento/contexto.publico.js', () => ({
  obterContextoDoNegocio: mocks.obterContextoDoNegocio,
  haHumanoNoHorario: mocks.haHumanoNoHorario,
  PERSONA_PADRAO: { avisoAssistenteVirtual: 'Sou o assistente virtual da empresa.' },
}));

vi.mock('../envio/services/envio.service.js', () => ({ enviarMensagem: mocks.enviarMensagem }));
vi.mock('#core/tenant/feature-flags.js', () => ({ featureAtiva: mocks.featureAtiva }));

vi.mock('#core/registry/modules.js', async (importOriginal) => ({
  ...(await importOriginal()),
  obterApiPublica: mocks.obterApiPublica,
}));

// Modo observação (S2-A08) desligado: a rodada segue o caminho normal.
vi.mock('../ferramentas/services/configuracao.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  modoObservacaoLigado: async () => false,
}));

vi.mock('#core/tenant/usuario-bot.js', () => ({ buscarUsuarioBot: mocks.buscarUsuarioBot }));

vi.mock('../bot/services/ganchos-do-bloco-d.service.js', () => ({
  pedirTransbordo: mocks.pedirTransbordo,
  guardarRascunho: mocks.guardarRascunho,
  obsoletarRascunhos: mocks.obsoletarRascunhos,
  transbordoAntesDaIA: mocks.transbordoAntesDaIA,
}));

vi.mock('../bot/services/anti-loop.service.js', () => ({
  botPausadoNaConversa: mocks.botPausadoNaConversa,
  conferirLoop: mocks.conferirLoop,
}));

vi.mock('../bot/services/plano-b.service.js', async (importOriginal) => ({
  ...(await importOriginal()),
  avisarClienteSemIA: mocks.avisarClienteSemIA,
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const MENSAGEM = '00000000-0000-4000-8000-0000000000a1';
const CONVERSA = '00000000-0000-4000-8000-0000000000b1';
const JOB = { tenantId: TENANT, mensagemId: MENSAGEM };
const AGORA = new Date('2026-12-06T12:00:00Z');
const L = LIMITES_DAS_ROTINAS;
const CENARIOS = [0, 1, L.LISTA_CURTA, L.ROTINAS];
const DIGITOS_DO_ID = 12;
const DIGITOS_DO_TITULO = 2;
const PREFIXO_DO_TITULO = 3;
const DUAS = 2;

/**
 * Metas (tokens de entrada por rodada, pior caso: textos no tamanho máximo).
 * - lista curta: no máximo `META_LISTA` a mais que a rodada sem rotina, qualquer que seja N;
 * - rotina em andamento: no máximo `META_DETALHE` a mais que a rodada só com a lista;
 * - com 10 ou mais rotinas, a rodada seguindo uma rotina custa no máximo `FRACAO_SEGUINDO` do
 *   "antes", e o acréscimo da lista curta no máximo `FRACAO_LISTA` do acréscimo do "antes".
 *
 * Medido (MEDIR_TOKENS=1; 4 caracteres por token): sem rotina 1.311; só a lista 1.624 (N=1) e
 * 2.524 (N=10 e N=30); seguindo 2.807 / 3.707; entrando (2 chamadas) 4.431 / 6.231; antes
 * (todas com o detalhe) 2.454 / 12.741 / 35.601.
 *
 * S2-AJ07 (saída de rotina, mesmo método): a decisão de continuar, ficar fora do roteiro, concluir
 * ou sair vem no mesmo JSON (nenhuma chamada a mais) e só a regra do prompt cresce. Medido: só a
 * lista 1.629 / 2.529 (+5); seguindo 2.831 / 3.731 (+24, +0,6%); entrando 4.460 / 6.260 (+29).
 * A regra de uso com rotina em andamento custa 59 tokens a mais que a sem rotina (meta: até
 * `META_REGRA_DE_SAIDA`).
 */
const META_LISTA = 1_500;
const META_REGRA_DE_SAIDA = 80;
const META_DETALHE = 1_300;
const FRACAO_SEGUINDO = 0.35;
const FRACAO_LISTA = 0.15;

const CONTEXTO = {
  versao: 'v1',
  geradoEm: AGORA.toISOString(),
  empresa: { nome: 'Loja Fictícia', fuso: 'America/Sao_Paulo' },
  persona: { nomeAssistente: 'Ana', tom: 'neutro', usarEmoji: false, avisoAssistenteVirtual: '' },
  instrucoes: '',
  faq: [{ id: 'f1', pergunta: 'Horário?', resposta: 'Das 9h às 18h.' }],
  dadosFixos: [],
  horario: null,
  mensagens: { boasVindas: null, foraDoHorario: null, encerramento: null },
};

const texto = (tamanho, semente) => `${semente} `.repeat(tamanho).slice(0, tamanho);

/** N rotinas no tamanho máximo de cada campo, ordenadas pelo título. */
const rotinasMaximas = (n) =>
  Array.from({ length: n }, (_, i) => ({
    id: `00000000-0000-4000-8000-${String(i + 1).padStart(DIGITOS_DO_ID, '0')}`,
    titulo: `${String(i + 1).padStart(DIGITOS_DO_TITULO, '0')} ${texto(L.TITULO - PREFIXO_DO_TITULO, 'titulo')}`,
    quandoUsar: texto(L.QUANDO_USAR, 'quando'),
    passos: texto(L.PASSOS, 'passo'),
    quandoTermina: texto(L.QUANDO_TERMINA, 'termina'),
    aoTerminar: 'voltar_ao_fluxo',
    ferramentas: [],
    versao: 1,
  }));

const decisao = (extra = {}) =>
  JSON.stringify({ decisao: 'perguntar', resposta: 'Qual o seu nome?', ...extra });

/** Os tokens de entrada que o C6 registrou na rodada (todas as chamadas somadas). */
const tokensDaRodada = () =>
  mocks.registrarUsoIA.mock.calls.reduce((total, [uso]) => total + uso.tokensEntrada, 0);

/**
 * Roda uma rodada com N rotinas e as respostas dadas do modelo (uma por chamada).
 *
 * @param {{ n: number, respostas: string[], emAndamento?: boolean }} cenario
 */
async function medir({ n, respostas, emAndamento = false }) {
  vi.clearAllMocks();

  const rotinas = rotinasMaximas(n);

  mocks.listarRotinasAtivas.mockResolvedValue(rotinas);

  mocks.lerUsoRecente.mockResolvedValue(
    emAndamento ? [{ rotinaId: rotinas[0].id, situacao: 'seguindo', versao: 1, titulo: 'x' }] : [],
  );

  for (const resposta of respostas) {
    mocks.chamarIA.mockImplementationOnce(async ({ mensagens }) => ({
      texto: resposta,
      tokensEntrada: estimarTokens(mensagens.map((mensagem) => mensagem.content).join('\n')),
      tokensSaida: estimarTokens(resposta),
      tokensCache: 0,
      usageAusente: false,
    }));
  }

  await responderMensagem(JOB, { agora: AGORA });

  return { tokens: tokensDaRodada(), chamadas: mocks.chamarIA.mock.calls.length };
}

/** "Antes": a rodada sem rotina mais o detalhe de todas as N (sem lista curta nem seleção). */
const antes = (base, n) =>
  rotinasMaximas(n)
    .map((rotina, i) => ({ ...rotina, codigo: `R${i + 1}` }))
    .reduce((total, rotina) => total + estimarTokens(blocoDoDetalhe(rotina, [])), base);

beforeEach(() => {
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});

  mocks.lerSituacaoDaRodada.mockResolvedValue({
    mensagem: {
      id: MENSAGEM,
      conversaId: CONVERSA,
      direcao: 'entrada',
      tipo: 'texto',
      texto: 'Oi',
    },
    conversa: {
      id: CONVERSA,
      canalId: CONVERSA,
      status: 'aberta',
      modoIa: 'shadow',
      leadId: null,
      janelaExpiraEm: new Date('2026-12-07T10:00:00Z'),
    },
    ultimaSaidaManual: false,
    ultimaDecisao: 'responder',
    haEntradaMaisNova: false,
  });

  mocks.lerHistorico.mockResolvedValue([
    { direcao: 'entrada', tipo: 'texto', texto: 'Quero um orçamento' },
  ]);

  mocks.tomarRodada.mockResolvedValue({ id: MENSAGEM, tentativas: 1 });
  mocks.registrarDecisao.mockResolvedValue(true);
  mocks.botEstaLigado.mockResolvedValue(true);
  mocks.obterContextoDoNegocio.mockResolvedValue(CONTEXTO);
  mocks.haHumanoNoHorario.mockReturnValue({ disponivel: true, proximaAbertura: null });
  mocks.featureAtiva.mockResolvedValue(true);

  mocks.obterApiPublica.mockReturnValue({
    lerContextoPessoa: async () => null,
    listarCatalogo: async () => ({ itens: [], truncado: false }),
  });

  mocks.transbordoAntesDaIA.mockResolvedValue(null);
  mocks.botPausadoNaConversa.mockResolvedValue(false);
  mocks.conferirLoop.mockResolvedValue(null);
  mocks.ferramentasParaOModelo.mockResolvedValue([]);
  mocks.processarPedidosDaRodada.mockResolvedValue([]);
  mocks.lerUltimoUsoDasRotinas.mockResolvedValue([]);
  mocks.podeUsarIA.mockResolvedValue({ permitido: true });
  mocks.registrarUsoIA.mockResolvedValue(undefined);
});

describe('S2-A03: tokens por rodada no C6 com N rotinas ativas (provedor falso)', () => {
  it('mede antes × depois e cumpre as metas', async () => {
    const sem = await medir({ n: 0, respostas: [decisao()] });
    const linhas = [];

    for (const n of CENARIOS.filter((valor) => valor > 0)) {
      const lista = await medir({ n, respostas: [decisao()] });
      const entrando = await medir({
        n,
        respostas: [decisao({ rotina: 'R1' }), decisao({ rotina: 'R1' })],
      });
      const seguindo = await medir({
        n,
        respostas: [decisao({ rotina: 'R1' })],
        emAndamento: true,
      });

      linhas.push({ n, lista, entrando, seguindo, antes: antes(sem.tokens, n) });
    }

    if (process.env.MEDIR_TOKENS === '1') {
      console.table([
        { n: 0, semRotina: sem.tokens },
        ...linhas.map((linha) => ({
          n: linha.n,
          semRotina: sem.tokens,
          soLista: linha.lista.tokens,
          entrando2Chamadas: linha.entrando.tokens,
          seguindo: linha.seguindo.tokens,
          antesTodasComDetalhe: linha.antes,
        })),
      ]);
    }

    expect(sem.chamadas).toBe(1);

    for (const linha of linhas) {
      expect(linha.lista.chamadas).toBe(1);
      expect(linha.seguindo.chamadas).toBe(1);
      expect(linha.entrando.chamadas).toBe(DUAS);
      expect(linha.lista.tokens - sem.tokens).toBeLessThanOrEqual(META_LISTA);
      expect(linha.seguindo.tokens - linha.lista.tokens).toBeLessThanOrEqual(META_DETALHE);
      // Entrar custa a rodada só com a lista mais a mesma rodada com o detalhe da escolhida.
      expect(linha.entrando.tokens).toBe(linha.lista.tokens + linha.seguindo.tokens);

      if (linha.n >= L.LISTA_CURTA) {
        expect(linha.seguindo.tokens).toBeLessThanOrEqual(linha.antes * FRACAO_SEGUINDO);

        expect(linha.lista.tokens - sem.tokens).toBeLessThanOrEqual(
          (linha.antes - sem.tokens) * FRACAO_LISTA,
        );
      }
    }

    // Com o limite da lista curta, 30 ativas custam o mesmo que 10.
    const [, dez, trinta] = linhas;

    expect(trinta.lista.tokens).toBe(dez.lista.tokens);
    expect(trinta.seguindo.tokens).toBe(dez.seguindo.tokens);
  });

  it('S2-AJ07: a regra de saída com rotina em andamento fica na meta, sem chamada a mais', async () => {
    const [rotina] = rotinasMaximas(1).map((item) => ({ ...item, codigo: 'R1' }));
    const com = blocoDasRotinas({ rotinas: [rotina], carregada: rotina, ferramentas: [] });
    const sem = blocoDasRotinas({ rotinas: [rotina], carregada: null, ferramentas: [] });
    const detalhe = `\n\n${blocoDoDetalhe(rotina, [])}`;

    expect(estimarTokens(com) - estimarTokens(sem) - estimarTokens(detalhe)).toBeLessThanOrEqual(
      META_REGRA_DE_SAIDA,
    );

    const foraDoRoteiro = await medir({
      n: 1,
      respostas: [decisao({ rotina: { codigo: 'R1', situacao: 'fora_do_roteiro' } })],
      emAndamento: true,
    });

    expect(foraDoRoteiro.chamadas).toBe(1);
  });

  it('nenhuma rotina ativa: o pedido ao modelo é o mesmo de antes do S2-A02', async () => {
    await medir({ n: 0, respostas: [decisao()] });

    const [{ mensagens }] = mocks.chamarIA.mock.calls[0];

    expect(mensagens[0].content).not.toContain('<rotinas_do_dono>');
    expect(mocks.lerUsoRecente).not.toHaveBeenCalled();
    expect(mocks.registrarUsoDaRotina).not.toHaveBeenCalled();
  });
});
