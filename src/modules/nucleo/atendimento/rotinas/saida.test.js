import { beforeEach, describe, expect, it, vi } from 'vitest';

import { LIMITES_DAS_ROTINAS } from './constants.js';
import {
  consultarComRotinas,
  fontesDaRotina,
  limiteAtingido,
  progressoDaRodada,
  rodadasSemProgresso,
  rotinaNaRodada,
  rotinasDaRodada,
  trouxeDadoNovo,
} from './services/rotina-da-rodada.service.js';

const repo = vi.hoisted(() => ({
  listarRotinasAtivas: vi.fn(),
  lerUsoRecente: vi.fn(),
  lerUltimoUsoDasRotinas: vi.fn(),
  registrarUsoDaRotina: vi.fn(),
}));

vi.mock('./adapters/rotinas.repository.js', () => repo);

/**
 * S2-AJ07: saída de rotina. Progresso determinístico por rodada, limite de rodadas sem
 * progresso (e o teto de segurança), pergunta fora do roteiro que retoma, mudança de assunto
 * que sai, situação desconhecida ou chave ausente que continua, e a calibração do limite num
 * simulador em memória (o mesmo caminho do orquestrador: lê o uso, consulta o modelo falso,
 * decide, grava o uso e as fontes; o progresso volta pela linha de uso, como o JOIN do banco).
 */

const L = LIMITES_DAS_ROTINAS;
const DIGITOS_DO_ID = 12;
const VERSAO = 1;
const CUSTO = 1;
const DUAS = 2;
const TENANT = '00000000-0000-4000-8000-000000000001';
const CONVERSA = '00000000-0000-4000-8000-0000000000b1';
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(DIGITOS_DO_ID, '0')}`;
const json = (objeto) => JSON.stringify(objeto);

const rotina = (n, titulo) => ({
  id: id(n),
  titulo,
  quandoUsar: `quando o cliente falar de ${titulo}`,
  passos: '1. Pergunte o nome. 2. Pergunte o perfil. 3. Pergunte o prazo. 4. Sugira a avaliação.',
  quandoTermina: 'quando tiver nome, perfil e prazo',
  aoTerminar: 'voltar_ao_fluxo',
  ferramentas: [],
  versao: VERSAO,
});

const ORCAMENTO = rotina(1, 'A orçamento');
const REMARCAR = rotina(DUAS, 'B remarcar');

/** A resposta do modelo falso com a indicação dada (ou sem a chave). */
const modelo = (indicacao) =>
  json({ decisao: 'responder', resposta: 'Ok', ...(indicacao ? { rotina: indicacao } : {}) });
const seguindo = modelo({ codigo: 'R1', situacao: 'seguindo' });
const fora = modelo({ codigo: 'R1', situacao: 'fora_do_roteiro' });
const concluida = modelo({ codigo: 'R1', situacao: 'concluida' });
const saiu = modelo({ codigo: 'R1', situacao: 'saiu' });
const semChave = modelo(null);

const CAMPOS = [{ chave: 'nome', rotulo: 'Nome', tipo: 'texto', opcoes: null }];
const comNome = (nome, cadastrado = null) => ({
  dados: { nome },
  campos: CAMPOS,
  pessoa: { campos: cadastrado ? { nome: cadastrado } : {} },
});

/**
 * Simulador em memória de uma conversa: as linhas de uso (mais recente primeiro) com o progresso
 * que o orquestrador grava em `fontes.rotina.progresso`.
 */
function conversa(ativas = [ORCAMENTO, REMARCAR]) {
  /** @type {any[]} */
  const linhas = [];
  let rodadas = 0;

  repo.listarRotinasAtivas.mockImplementation(async () => ativas);

  repo.lerUsoRecente.mockImplementation(async (_tenant, _conversa, limite) =>
    linhas.slice(0, limite),
  );

  /**
   * Uma rodada: o modelo responde (uma resposta por chamada) e a rodada grava como o
   * orquestrador.
   *
   * @param {string[]} respostas
   * @param {{ vendas?: any }} [extra]
   */
  async function rodada(respostas, { vendas } = {}) {
    const fila = [...respostas];
    const pedidos = [];
    const preparo = await rotinasDaRodada(TENANT, CONVERSA);
    const { rotina: consulta } = await consultarComRotinas({
      preparo,
      pedir: async (carregada) => {
        pedidos.push(carregada?.id ?? null);

        return { semIA: false, texto: fila.shift() ?? semChave, custoCentavos: CUSTO };
      },
    });
    const daRodada = rotinaNaRodada(consulta, 'responder', { vendas });
    const fontes = fontesDaRotina({}, consulta, daRodada);

    rodadas += 1;

    if (daRodada) {
      linhas.unshift({
        rotinaId: daRodada.id,
        situacao: daRodada.situacao,
        versao: daRodada.versao,
        titulo: daRodada.titulo,
        desativadaDepois: false,
        // O que o JOIN com `rodadas_bot.fontes` devolve.
        progresso: fontes.rotina?.progresso ?? null,
      });
    }

    return { preparo, rotina: daRodada, pedidos, fontes, numero: rodadas };
  }

  /** Roda a sequência; devolve a rodada em que a rotina deixou de estar em andamento. */
  async function roteiro(sequencia) {
    const resultados = [];

    for (const passo of sequencia) {
      resultados.push(await rodada(passo.respostas, passo));
    }

    return resultados;
  }

  return { rodada, roteiro, linhas };
}

const entra = { respostas: [seguindo, seguindo] };
const passo = (resposta, extra = {}) => ({ respostas: [resposta], ...extra });
const situacoes = (resultados) => resultados.map((item) => item.rotina?.situacao ?? null);

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  repo.lerUltimoUsoDasRotinas.mockResolvedValue([]);
  repo.lerUsoRecente.mockResolvedValue([]);
});

describe('progresso da rodada (determinístico)', () => {
  const escolha = (situacao) => ({ codigo: 'R1', situacao });

  it.each([
    ['entrou', 'entrou', escolha('fora_do_roteiro'), false, true],
    ['concluída', 'concluida', escolha('concluida'), false, true],
    ['seguindo e o modelo diz que avançou', 'seguindo', escolha('seguindo'), false, true],
    ['fora do roteiro, sem dado novo', 'seguindo', escolha('fora_do_roteiro'), false, false],
    ['fora do roteiro, com dado novo', 'seguindo', escolha('fora_do_roteiro'), true, true],
    ['saiu', 'saiu', escolha('saiu'), true, false],
    ['transbordou', 'transbordou', escolha('seguindo'), true, false],
  ])('%s', (_caso, situacao, escolhaDoModelo, dadoNovo, esperado) => {
    expect(progressoDaRodada({ situacao, escolha: escolhaDoModelo, dadoNovo })).toBe(esperado);
  });

  it('dado novo: só campo vazio preenchido ou valor diferente do cadastro', () => {
    expect(trouxeDadoNovo(undefined)).toBe(false);
    expect(trouxeDadoNovo({ dados: {}, campos: CAMPOS, pessoa: null })).toBe(false);
    expect(trouxeDadoNovo(comNome('Maria'))).toBe(true);
    // Repetir o que já está no cadastro não é progresso.
    expect(trouxeDadoNovo(comNome('Maria', 'Maria'))).toBe(false);
    // Diferente do cadastro vira pendência: o cliente disse algo novo.
    expect(trouxeDadoNovo(comNome('Mariana', 'Maria'))).toBe(true);
    // Campo que não foi pedido não conta.
    expect(trouxeDadoNovo({ dados: { cpf: '1' }, campos: CAMPOS, pessoa: null })).toBe(false);
  });

  it('conta só as rodadas seguidas sem progresso da mesma rotina em andamento', () => {
    const linha = (progresso, extra = {}) => ({
      rotinaId: 'a',
      situacao: 'seguindo',
      progresso,
      ...extra,
    });

    expect(rodadasSemProgresso([linha(false), linha(false), linha(true), linha(false)], 'a')).toBe(
      DUAS,
    );

    // Linha antiga, sem o dado (`null`): conta como progresso, nunca encerra por engano.
    expect(rodadasSemProgresso([linha(false), linha(null), linha(false)], 'a')).toBe(1);
    expect(rodadasSemProgresso([linha(false, { rotinaId: 'b' })], 'a')).toBe(0);
    expect(rodadasSemProgresso([linha(false, { situacao: 'saiu' })], 'a')).toBe(0);
  });

  it('limite: sem progresso primeiro, depois o teto de segurança', () => {
    const sem = Array.from({ length: L.TURNOS_SEM_PROGRESSO }, () => ({
      rotinaId: 'a',
      situacao: 'seguindo',
      progresso: false,
    }));
    const com = Array.from({ length: L.TETO_DE_TURNOS }, () => ({
      rotinaId: 'a',
      situacao: 'seguindo',
      progresso: true,
    }));

    expect(limiteAtingido(sem, 'a')).toBe('limite_de_turnos_sem_progresso');
    expect(limiteAtingido(sem.slice(1), 'a')).toBeNull();
    expect(limiteAtingido(com, 'a')).toBe('limite_de_turnos');
    expect(limiteAtingido(com.slice(1), 'a')).toBeNull();
  });
});

describe('a cada rodada o modelo diz se continua, sem chamada extra', () => {
  it('pergunta fora do roteiro: responde, continua sem progresso e retoma', async () => {
    const simulador = conversa();
    const [, foraDoRoteiro, retomou] = await simulador.roteiro([
      entra,
      passo(fora),
      passo(seguindo),
    ]);

    expect(foraDoRoteiro.pedidos).toEqual([ORCAMENTO.id]);
    expect(foraDoRoteiro.rotina).toMatchObject({ situacao: 'seguindo', progresso: false });
    expect(foraDoRoteiro.fontes.rotina).not.toHaveProperty('motivoDaSaida');
    expect(retomou.rotina).toMatchObject({ situacao: 'seguindo', progresso: true });
  });

  it('mudou de assunto: sai (`mudou_de_assunto`) e libera a próxima escolha na rodada seguinte', async () => {
    const simulador = conversa();
    const [, mudou] = await simulador.roteiro([entra, passo(saiu)]);

    expect(mudou.rotina).toMatchObject({
      id: ORCAMENTO.id,
      situacao: 'saiu',
      motivoDaSaida: 'mudou_de_assunto',
    });

    // A rodada seguinte não carrega nada e pode entrar em outra (A03: duas chamadas).
    const depois = await simulador.rodada([
      modelo({ codigo: 'R2', situacao: 'seguindo' }),
      modelo({ codigo: 'R2', situacao: 'seguindo' }),
    ]);

    expect(depois.preparo.atual).toBeNull();
    expect(depois.pedidos).toEqual([null, REMARCAR.id]);
    expect(depois.rotina).toMatchObject({ id: REMARCAR.id, situacao: 'entrou' });
  });

  it('concluída: sai com `concluida`', async () => {
    const [, fim] = await conversa().roteiro([entra, passo(concluida)]);

    expect(fim.rotina).toMatchObject({ situacao: 'concluida', motivoDaSaida: 'concluida' });
  });

  it('troca de rotina: sai com `troca_de_rotina`', async () => {
    const [, troca] = await conversa().roteiro([entra, passo(modelo({ codigo: 'R2' }))]);

    expect(troca.rotina).toMatchObject({ situacao: 'saiu', motivoDaSaida: 'troca_de_rotina' });
  });

  it.each([
    ['situação desconhecida', modelo({ codigo: 'R1', situacao: 'pausar' })],
    ['sem a chave', semChave],
    ['código inválido', modelo({ codigo: 'R9', situacao: 'saiu' })],
    ['só o código', modelo('R1')],
  ])('%s com rotina em andamento: continua, conservadoramente, sem progresso', async (_c, resp) => {
    const [, rodada] = await conversa().roteiro([entra, passo(resp)]);

    expect(rodada.pedidos).toEqual([ORCAMENTO.id]);
    expect(rodada.rotina).toMatchObject({ situacao: 'seguindo', progresso: false });
  });

  it('transbordo com rotina em andamento: sai com `transbordo`', async () => {
    const simulador = conversa();

    await simulador.rodada(entra.respostas);

    const preparo = await rotinasDaRodada(TENANT, CONVERSA);
    const { rotina: consulta } = await consultarComRotinas({
      preparo,
      pedir: async () => ({ semIA: false, texto: seguindo, custoCentavos: CUSTO }),
    });

    expect(rotinaNaRodada(consulta, 'transbordar')).toMatchObject({
      situacao: 'transbordou',
      motivoDaSaida: 'transbordo',
    });
  });

  it('rotina desativada no meio: sai antes da consulta, sem detalhe', async () => {
    const simulador = conversa();

    await simulador.roteiro([entra, passo(fora)]);
    repo.listarRotinasAtivas.mockResolvedValue([REMARCAR]);

    // Sem a indicação do modelo (a lista mudou: `R1` agora seria a outra rotina).
    const depois = await simulador.rodada([semChave]);

    expect(depois.pedidos).toEqual([null]);
    expect(depois.rotina).toMatchObject({ situacao: 'saiu', motivoDaSaida: 'rotina_desativada' });
  });
});

describe('limite de rodadas sem progresso (calibração, decisão 5)', () => {
  const foraN = (n, extra = {}) => Array.from({ length: n }, () => passo(fora, extra));

  it('roteiro típico com duas perguntas fora do roteiro no meio: conclui sem encerrar', async () => {
    const resultados = await conversa().roteiro([
      entra,
      passo(seguindo),
      ...foraN(DUAS),
      passo(seguindo),
      passo(concluida),
    ]);

    expect(situacoes(resultados)).toEqual([
      'entrou',
      'seguindo',
      'seguindo',
      'seguindo',
      'seguindo',
      'concluida',
    ]);
  });

  it('limite - 1 perguntas seguidas fora do roteiro e o cliente volta: a rotina continua', async () => {
    const resultados = await conversa().roteiro([
      entra,
      ...foraN(L.TURNOS_SEM_PROGRESSO - 1),
      passo(seguindo),
      passo(concluida),
    ]);

    expect(situacoes(resultados).at(-1)).toBe('concluida');
    expect(situacoes(resultados)).not.toContain('limite_de_turnos');
  });

  it('parada no limite: a rodada seguinte encerra antes da consulta, sem detalhe, e registra', async () => {
    const simulador = conversa();
    const resultados = await simulador.roteiro([
      entra,
      ...foraN(L.TURNOS_SEM_PROGRESSO),
      // O modelo ainda indicaria a R1: não volta nesta rodada.
      passo(seguindo),
    ]);
    const encerrou = resultados.at(-1);

    expect(encerrou.preparo.atual).toBeNull();
    expect(encerrou.pedidos).toEqual([null]);

    expect(encerrou.rotina).toMatchObject({
      id: ORCAMENTO.id,
      situacao: 'limite_de_turnos',
      motivoDaSaida: 'limite_de_turnos_sem_progresso',
    });

    expect(encerrou.fontes.selecaoDeRotina).toMatchObject({
      encerrada: { id: ORCAMENTO.id, motivo: 'limite_de_turnos_sem_progresso' },
      descartadas: [{ codigo: 'R1', motivo: 'encerrada_na_rodada' }],
    });

    // Rodadas: a que entrou, `TURNOS_SEM_PROGRESSO` sem progresso e a que encerrou.
    expect(encerrou.numero).toBe(L.TURNOS_SEM_PROGRESSO + DUAS);

    // Na rodada seguinte a escolha está livre (pode até voltar à mesma, do zero).
    const seguinte = await simulador.rodada([seguindo, seguindo]);

    expect(seguinte.preparo).toMatchObject({ atual: null, encerrada: null });
    expect(seguinte.rotina).toMatchObject({ id: ORCAMENTO.id, situacao: 'entrou' });
  });

  it('esquecer a chave seguidamente também conta como sem progresso', async () => {
    const resultados = await conversa().roteiro([
      entra,
      ...Array.from({ length: L.TURNOS_SEM_PROGRESSO }, () => passo(semChave)),
      passo(semChave),
    ]);

    expect(resultados.at(-1).rotina).toMatchObject({ situacao: 'limite_de_turnos' });
  });

  it('fora do roteiro mas com dado novo a cada rodada: é progresso, não encerra', async () => {
    const nomes = ['Ana', 'Bia', 'Caio', 'Duda', 'Edu', 'Fabi'];
    const resultados = await conversa().roteiro([
      entra,
      ...nomes.map((nome) => passo(fora, { vendas: comNome(nome) })),
    ]);

    expect(situacoes(resultados)).not.toContain('limite_de_turnos');
    expect(resultados.at(-1).rotina).toMatchObject({ situacao: 'seguindo', progresso: true });
  });

  it('progresso no meio zera a contagem', async () => {
    const resultados = await conversa().roteiro([
      entra,
      ...foraN(L.TURNOS_SEM_PROGRESSO - 1),
      passo(seguindo),
      ...foraN(L.TURNOS_SEM_PROGRESSO - 1),
      passo(seguindo),
    ]);

    expect(situacoes(resultados)).not.toContain('limite_de_turnos');
  });

  it('modelo que diz `seguindo` para sempre: o teto de segurança encerra', async () => {
    const resultados = await conversa().roteiro([
      entra,
      ...Array.from({ length: L.TETO_DE_TURNOS - 1 }, () => passo(seguindo)),
      passo(seguindo),
    ]);

    expect(resultados.at(-1).rotina).toMatchObject({
      situacao: 'limite_de_turnos',
      motivoDaSaida: 'limite_de_turnos',
    });

    expect(situacoes(resultados.slice(0, -1))).not.toContain('limite_de_turnos');
  });
});
