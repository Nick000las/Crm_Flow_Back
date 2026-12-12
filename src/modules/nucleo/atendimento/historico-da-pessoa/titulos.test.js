import { describe, expect, it } from 'vitest';

import { TAMANHO_DO_TITULO } from './constants.js';
import {
  compararNaLinhaDoTempo,
  intercalarHistorico,
  linhaDoHistorico,
  tituloDoEvento,
} from './titulos.js';

const ID_A = '00000000-0000-4000-8000-00000000000a';
const ID_B = '00000000-0000-4000-8000-00000000000b';
const ID_C = '00000000-0000-4000-8000-00000000000c';
const INSTANTE_NOVO = '2026-01-05T10:00:00.000001Z';
const INSTANTE_ANTIGO = '2026-01-04T10:00:00.000000Z';
const TRES = 3;
const TAMANHO_EXTRA = 50;
const DOIS = 2;
const CINCO = 5;

describe('linha do tempo da pessoa (E04): títulos e intercalação', () => {
  it('título curto de cada tipo, sem texto de mensagem nem resposta de formulário', () => {
    expect(tituloDoEvento({ tipo: 'conversa', canalTipo: 'instagram' })).toBe(
      'Conversa pelo Instagram',
    );

    expect(tituloDoEvento({ tipo: 'transbordo' })).toBe('Transbordo para a equipe');
    expect(tituloDoEvento({ tipo: 'atividade', titulo: '  ' })).toBe('Atividade');

    expect(
      tituloDoEvento({ tipo: 'agendamento', estado: 'confirmada', servicoNome: 'Consulta' }),
    ).toBe('Agendamento de Consulta (confirmado)');

    expect(tituloDoEvento({ tipo: 'agendamento', estado: 'cancelada', servicoNome: null })).toBe(
      'Agendamento (cancelado)',
    );

    expect(tituloDoEvento({ tipo: 'orcamento', numero: TRES, situacao: 'enviado' })).toBe(
      `Orçamento nº ${TRES} (enviado)`,
    );

    expect(tituloDoEvento({ tipo: 'formulario', formNome: '' })).toBe(
      'Formulário respondido: sem nome',
    );

    expect(tituloDoEvento({ tipo: 'desconhecido' })).toBe('Evento');
  });

  it('título de atividade e de formulário cortado no tamanho máximo', () => {
    const longo = 'x'.repeat(TAMANHO_DO_TITULO + TAMANHO_EXTRA);

    expect(tituloDoEvento({ tipo: 'atividade', titulo: longo })).toHaveLength(TAMANHO_DO_TITULO);

    expect(tituloDoEvento({ tipo: 'formulario', formNome: longo })).toHaveLength(
      'Formulário respondido: '.length + TAMANHO_DO_TITULO,
    );
  });

  it('a linha devolve só tipo, data (ISO em ms), título e id de referência', () => {
    const linha = linhaDoHistorico({
      tipo: 'transbordo',
      id: ID_A,
      instante: INSTANTE_NOVO,
      texto: 'não deve sair',
    });

    expect(linha).toEqual({
      tipo: 'transbordo',
      data: '2026-01-05T10:00:00.000Z',
      titulo: 'Transbordo para a equipe',
      referenciaId: ID_A,
    });
  });

  it('ordem: mais nova primeiro; empate de instante desempata pelo id, em código', () => {
    const a = { instante: INSTANTE_NOVO, id: ID_A };
    const b = { instante: INSTANTE_NOVO, id: ID_B };
    const antigo = { instante: INSTANTE_ANTIGO, id: ID_C };

    expect([antigo, a, b].sort(compararNaLinhaDoTempo)).toEqual([b, a, antigo]);
    expect(compararNaLinhaDoTempo(a, a)).toBe(0);
  });

  it('intercalação: corta a página e avisa se há mais; a ordem vem de todas as fontes', () => {
    const conversas = [{ tipo: 'conversa', id: ID_A, instante: INSTANTE_ANTIGO }];
    const atividades = [
      { tipo: 'atividade', id: ID_B, instante: INSTANTE_NOVO },
      { tipo: 'atividade', id: ID_C, instante: INSTANTE_ANTIGO },
    ];

    const { pagina, temMais } = intercalarHistorico([...conversas, ...atividades], DOIS);

    expect(pagina.map((item) => item.id)).toEqual([ID_B, ID_C]);
    expect(temMais).toBe(true);

    expect(intercalarHistorico(atividades, CINCO)).toEqual({
      pagina: [atividades[0], atividades[1]],
      temMais: false,
    });
  });
});
