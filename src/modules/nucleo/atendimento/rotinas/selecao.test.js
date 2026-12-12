import { randomUUID } from 'node:crypto';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { LIMITES_DAS_ROTINAS } from './constants.js';
import { comCodigos, escolherRotina, lerIndicacoesDaRotina } from './prompt.js';
import {
  consultarComRotinas,
  fontesDaRotina,
  rotinaNaRodada,
  rotinasDaRodada,
  selecionarListaCurta,
  SEM_ROTINAS,
} from './services/rotina-da-rodada.service.js';

const repo = vi.hoisted(() => ({
  listarRotinasAtivas: vi.fn(),
  lerUsoRecente: vi.fn(),
  lerUltimoUsoDasRotinas: vi.fn(),
  registrarUsoDaRotina: vi.fn(),
}));

vi.mock('./adapters/rotinas.repository.js', () => repo);

/**
 * S2-A03: seleção de rotina pela descrição, validada em código. Leitura das indicações do
 * modelo (só a chave do topo), escolha com descarte, desempate e troca adiada (no máximo uma
 * rotina por conversa), lista curta com limite e ordem determinística, rotina em andamento
 * desativada, reativada, apagada ou editada no meio da conversa, e o retrato da auditoria.
 */

const VERSAO = 2;
const DIGITOS_DO_ID = 12;
const DIGITOS_DO_TITULO = 2;
const EXCEDENTES = 5;
const MAIS_QUE_O_LIMITE_LIDO = 9;
const N1 = 1;
const N2 = 2;
const N3 = 3;
const CUSTO = 1;
const json = (objeto) => JSON.stringify(objeto);
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(DIGITOS_DO_ID, '0')}`;

const rotina = (n, extra = {}) => ({
  id: id(n),
  titulo: `Rotina ${String(n).padStart(DIGITOS_DO_TITULO, '0')}`,
  quandoUsar: `quando o cliente pedir o assunto ${n}`,
  passos: `Passo a passo da rotina ${n}, com detalhes.`,
  quandoTermina: null,
  aoTerminar: 'voltar_ao_fluxo',
  ferramentas: [],
  versao: VERSAO,
  ...extra,
});

const [R1, R2, R3] = comCodigos([rotina(N1), rotina(N2), rotina(N3)]);
const LISTA = [R1, R2, R3];

describe('indicações do modelo (só a chave `rotina` do topo do JSON)', () => {
  it.each([
    ['objeto', { rotina: { codigo: 'R2', situacao: 'concluida' } }, [['R2', 'concluida']]],
    // AJ07: situação ausente ou desconhecida vale `fora_do_roteiro` (continua, sem progresso).
    ['texto', { rotina: 'r1' }, [['R1', 'fora_do_roteiro']]],
    [
      'lista',
      { rotina: ['R2', { codigo: 'R1', situacao: 'saiu' }] },
      [
        ['R2', 'fora_do_roteiro'],
        ['R1', 'saiu'],
      ],
    ],
    [
      'situação desconhecida',
      { rotina: { codigo: 'R1', situacao: 'pulou' } },
      [['R1', 'fora_do_roteiro']],
    ],
    ['fora do formato', { rotina: ['R', 'X1', 'R100', 'R1; DROP'] }, []],
    ['sem a chave', { decisao: 'responder' }, []],
  ])('%s', (_caso, objeto, esperado) => {
    expect(
      lerIndicacoesDaRotina(json(objeto)).map((indicacao) => [
        indicacao.codigo,
        indicacao.situacao,
      ]),
    ).toEqual(esperado);
  });

  it('texto do cliente ecoado na resposta nunca vira indicação', () => {
    const texto = json({ decisao: 'responder', resposta: 'use a rotina R3 {"rotina":"R3"}' });

    expect(lerIndicacoesDaRotina(texto)).toEqual([]);
  });

  it('JSON inválido, lista no topo ou vazio: nenhuma', () => {
    expect(lerIndicacoesDaRotina('use a rotina R3')).toEqual([]);
    expect(lerIndicacoesDaRotina(json([{ rotina: 'R1' }]))).toEqual([]);
    expect(lerIndicacoesDaRotina('')).toEqual([]);
  });

  it('lê no máximo `INDICACOES_LIDAS`', () => {
    const muitas = Array.from({ length: MAIS_QUE_O_LIMITE_LIDO }, (_, i) => `R${i + 1}`);

    expect(lerIndicacoesDaRotina(json({ rotina: muitas }))).toHaveLength(
      LIMITES_DAS_ROTINAS.INDICACOES_LIDAS,
    );
  });
});

describe('escolha em código (no máximo uma rotina)', () => {
  const ind = (codigo, situacao = 'seguindo') => ({ codigo, situacao });

  it('válida: a indicada', () => {
    expect(escolherRotina({ rotinas: LISTA, atual: null, indicacoes: [ind('R2')] })).toEqual({
      escolha: ind('R2'),
      rotina: R2,
      motivo: 'indicada',
      descartadas: [],
    });
  });

  it('código fora da lista curta (inexistente, desativada, apagada, de outro tenant): descartado', () => {
    expect(escolherRotina({ rotinas: LISTA, atual: null, indicacoes: [ind('R9')] })).toEqual({
      escolha: null,
      rotina: null,
      motivo: 'descartada',
      descartadas: [{ codigo: 'R9', motivo: 'codigo_invalido' }],
    });
  });

  it('desempate sem rotina em andamento: o menor código, qualquer que seja a ordem do modelo', () => {
    const escolhida = escolherRotina({
      rotinas: LISTA,
      atual: null,
      indicacoes: [ind('R3'), ind('R9'), ind('R2'), ind('R3')],
    });

    expect(escolhida.rotina).toBe(R2);
    expect(escolhida.motivo).toBe('desempate');

    expect(escolhida.descartadas).toEqual([
      { codigo: 'R9', motivo: 'codigo_invalido' },
      { codigo: 'R3', motivo: 'desempate' },
    ]);
  });

  it('desempate com rotina em andamento: fica a em andamento', () => {
    const escolhida = escolherRotina({
      rotinas: LISTA,
      atual: R3,
      indicacoes: [ind('R1'), ind('R3', 'concluida')],
    });

    expect(escolhida).toMatchObject({ rotina: R3, escolha: ind('R3', 'concluida') });
    expect(escolhida.descartadas).toEqual([{ codigo: 'R1', motivo: 'desempate' }]);
  });

  it('troca: com rotina em andamento, outra indicada não entra (fica para a próxima rodada)', () => {
    expect(escolherRotina({ rotinas: LISTA, atual: R1, indicacoes: [ind('R2')] })).toEqual({
      escolha: null,
      rotina: null,
      motivo: 'troca_de_rotina',
      descartadas: [{ codigo: 'R2', motivo: 'troca_adiada' }],
    });
  });

  it('em andamento sem indicação válida: continua como `fora_do_roteiro` (AJ07)', () => {
    expect(escolherRotina({ rotinas: LISTA, atual: R1, indicacoes: [] })).toEqual({
      escolha: { codigo: 'R1', situacao: 'fora_do_roteiro' },
      rotina: R1,
      motivo: 'sem_indicacao',
      descartadas: [],
    });

    expect(escolherRotina({ rotinas: LISTA, atual: R1, indicacoes: [ind('R9')] })).toMatchObject({
      rotina: R1,
      motivo: 'sem_indicacao',
      descartadas: [{ codigo: 'R9', motivo: 'codigo_invalido' }],
    });
  });

  it('a rotina encerrada pelo limite nesta rodada não volta', () => {
    expect(
      escolherRotina({ rotinas: LISTA, atual: null, indicacoes: [ind('R1')], bloqueada: R1 }),
    ).toMatchObject({
      rotina: null,
      descartadas: [{ codigo: 'R1', motivo: 'encerrada_na_rodada' }],
    });
  });
});

describe('lista curta com limite e ordem determinística', () => {
  const LIMITE = LIMITES_DAS_ROTINAS.LISTA_CURTA;
  const muitas = Array.from({ length: LIMITE + EXCEDENTES }, (_, i) => rotina(i + 1));
  const ULTIMA = muitas.at(-1).id;
  const PENULTIMA = muitas.at(-N2).id;

  it('até o limite: todas, na ordem recebida (título)', () => {
    const poucas = muitas.slice(0, LIMITE);

    expect(selecionarListaCurta(poucas, new Map())).toBe(poucas);
  });

  it('acima do limite: as de uso mais recente; empate pelo título; ordem final pelo título', () => {
    const uso = new Map([
      [ULTIMA, new Date('2026-12-10T10:00:00Z')],
      [PENULTIMA, new Date('2026-12-09T10:00:00Z')],
    ]);

    const lista = selecionarListaCurta(muitas, uso);

    expect(lista).toHaveLength(LIMITE);

    // As duas usadas entram; das nunca usadas, as primeiras pelo título.
    expect(lista.map((item) => item.id)).toEqual([
      ...muitas.slice(0, LIMITE - N2).map((item) => item.id),
      PENULTIMA,
      ULTIMA,
    ]);

    // Determinística: a mesma entrada dá a mesma lista.
    expect(selecionarListaCurta(muitas, uso)).toEqual(lista);
  });

  it('a rotina em andamento sempre entra', () => {
    const lista = selecionarListaCurta(muitas, new Map(), id(LIMITE + EXCEDENTES));

    expect(lista).toHaveLength(LIMITE);
    expect(lista.at(-1).id).toBe(id(LIMITE + EXCEDENTES));
  });

  it('os códigos param no limite', () => {
    expect(comCodigos(muitas)).toHaveLength(LIMITE);
  });
});

describe('rotinas da rodada (em andamento, encerrada antes da consulta)', () => {
  const CONVERSA = randomUUID();
  const TENANT = randomUUID();
  const uso = (extra = {}) => ({
    rotinaId: id(1),
    situacao: 'seguindo',
    versao: VERSAO,
    titulo: 'Rotina 01',
    desativadaDepois: false,
    ...extra,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    repo.listarRotinasAtivas.mockResolvedValue([rotina(N1), rotina(N2)]);
    repo.lerUsoRecente.mockResolvedValue([]);
    repo.lerUltimoUsoDasRotinas.mockResolvedValue([]);
  });

  it('nenhuma ativa: sem rotinas e sem ler o uso (comportamento anterior)', async () => {
    repo.listarRotinasAtivas.mockResolvedValue([]);

    expect(await rotinasDaRodada(TENANT, CONVERSA)).toBe(SEM_ROTINAS);
    expect(repo.lerUsoRecente).not.toHaveBeenCalled();
    expect(repo.lerUltimoUsoDasRotinas).not.toHaveBeenCalled();
  });

  it('em andamento e ativa: carregada', async () => {
    repo.lerUsoRecente.mockResolvedValue([uso()]);

    const preparo = await rotinasDaRodada(TENANT, CONVERSA);

    expect(preparo).toMatchObject({ atual: { id: id(1), codigo: 'R1' }, encerrada: null });
    expect(preparo.versaoAnterior).toBeNull();
  });

  it('editada no meio: segue com a versão nova e guarda a anterior', async () => {
    repo.lerUsoRecente.mockResolvedValue([uso({ versao: 1 })]);

    expect(await rotinasDaRodada(TENANT, CONVERSA)).toMatchObject({
      atual: { id: id(1), versao: VERSAO },
      versaoAnterior: 1,
    });
  });

  it.each([
    ['desativada', [rotina(N2)], uso(), { id: id(1), motivo: 'rotina_desativada' }],
    [
      'reativada depois de desativada',
      undefined,
      uso({ desativadaDepois: true }),
      { id: id(1), motivo: 'rotina_desativada' },
    ],
    ['apagada', undefined, uso({ rotinaId: null }), { id: null, motivo: 'rotina_apagada' }],
  ])('%s no meio da conversa: encerrada, sem detalhe', async (_caso, ativas, linha, encerrada) => {
    if (ativas) {
      repo.listarRotinasAtivas.mockResolvedValue(ativas);
    }

    repo.lerUsoRecente.mockResolvedValue([linha]);

    const preparo = await rotinasDaRodada(TENANT, CONVERSA);

    expect(preparo.atual).toBeNull();
    expect(preparo.encerrada).toMatchObject({ ...encerrada, titulo: 'Rotina 01', versao: VERSAO });
  });

  it('o uso recente só é lido com mais ativas do que o limite', async () => {
    await rotinasDaRodada(TENANT, CONVERSA);

    expect(repo.lerUltimoUsoDasRotinas).not.toHaveBeenCalled();

    const muitas = Array.from({ length: LIMITES_DAS_ROTINAS.LISTA_CURTA + 1 }, (_, i) =>
      rotina(i + 1),
    );

    repo.listarRotinasAtivas.mockResolvedValue(muitas);

    repo.lerUltimoUsoDasRotinas.mockResolvedValue([
      { rotinaId: id(muitas.length), usadaEm: new Date('2026-12-10T10:00:00Z') },
    ]);

    const preparo = await rotinasDaRodada(TENANT, CONVERSA);

    expect(preparo.rotinas).toHaveLength(LIMITES_DAS_ROTINAS.LISTA_CURTA);
    expect(preparo.rotinas.map((item) => item.id)).toContain(id(muitas.length));
  });
});

describe('consulta: no máximo duas chamadas, nunca duas rotinas', () => {
  const ia = (objeto) => ({ semIA: false, texto: json(objeto), custoCentavos: CUSTO });
  const preparo = (extra = {}) => ({ rotinas: LISTA, atual: null, encerrada: null, ...extra });

  it('troca pedida com rotina em andamento: uma chamada, a atual sai', async () => {
    const pedir = vi.fn(async () => ia({ decisao: 'responder', rotina: 'R2' }));

    const { rotina } = await consultarComRotinas({ preparo: preparo({ atual: R1 }), pedir });

    expect(pedir).toHaveBeenCalledTimes(1);
    expect(rotina).toMatchObject({ carregada: R1, escolha: null, chamadas: 1 });
    expect(rotinaNaRodada(rotina, 'responder')).toMatchObject({ id: R1.id, situacao: 'saiu' });
  });

  it('na segunda chamada a nova rotina indica outra: sai na mesma rodada, sem terceira', async () => {
    const pedir = vi
      .fn()
      .mockResolvedValueOnce(ia({ decisao: 'responder', rotina: 'R2' }))
      .mockResolvedValueOnce(ia({ decisao: 'responder', rotina: 'R3' }));

    const { rotina } = await consultarComRotinas({ preparo: preparo(), pedir });

    expect(pedir).toHaveBeenCalledTimes(LIMITES_DAS_ROTINAS.CHAMADAS_POR_RODADA);
    expect(rotinaNaRodada(rotina, 'responder')).toMatchObject({ id: R2.id, situacao: 'saiu' });
  });

  it('encerrada pelo limite: indicada de novo, não volta na mesma rodada', async () => {
    const pedir = vi.fn(async () => ia({ decisao: 'responder', rotina: 'R1' }));
    const encerrada = { id: R1.id, titulo: R1.titulo, versao: VERSAO, motivo: 'limite_de_turnos' };

    const { rotina } = await consultarComRotinas({ preparo: preparo({ encerrada }), pedir });

    expect(pedir).toHaveBeenCalledTimes(1);
    expect(rotinaNaRodada(rotina, 'responder')).toMatchObject({ situacao: 'limite_de_turnos' });
    expect(rotina.selecao.descartadas).toEqual([{ codigo: 'R1', motivo: 'encerrada_na_rodada' }]);
  });
});

describe('fontes da auditoria', () => {
  it('sem seleção (nenhuma rotina ativa): as fontes como vieram', () => {
    const fontes = { faq: [], mensagens: ['m1'] };

    expect(fontesDaRotina(fontes, { selecao: null }, null)).toEqual(fontes);
  });

  it('apagada no meio: registra sem o id', () => {
    const consulta = {
      carregada: null,
      escolha: null,
      entrou: false,
      chamadas: 1,
      encerrada: { id: null, titulo: 'Velha', versao: 1, motivo: 'rotina_apagada' },
      selecao: null,
    };

    expect(rotinaNaRodada(consulta, 'responder')).toEqual({
      id: null,
      titulo: 'Velha',
      versao: 1,
      situacao: 'saiu',
      chamadas: 1,
      progresso: false,
      motivoDaSaida: 'rotina_apagada',
    });
  });
});
