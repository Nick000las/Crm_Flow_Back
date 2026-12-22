import { describe, expect, it } from 'vitest';

import {
  digitosDoTelefone,
  errosAltos,
  eventosDeQualidade,
  lerEventoDeQualidade,
  liberacaoDepoisDe,
  nivelDosSinais,
  pausaBarra,
  pausaEfetiva,
  qualidadeDaGraph,
} from './regras.js';

const SEGUNDOS = 1_765_000_000;
const MS = 1_000;
const RECEBIDO_MS = 5_000;
const HORA = 2;
const RECEBIDO = 9;
const NUMERO = 5_511_900_000_000;
const LONGO_DEMAIS = 21;
/** Contagens das 24 h: [envios, recusas, bloqueios]. */
const TRES = 3;
const VINTE = 20;
const QUATRO = 4;
const DOIS = 2;
const DEZ = 10;
const NOVE = 9;

describe('leitura tolerante do webhook phone_number_quality_update', () => {
  const valido = {
    wabaId: '102290129340398',
    eventoEm: SEGUNDOS,
    recebidoEm: 0,
    value: { display_phone_number: '+1 555-078-3881', event: 'THROUGHPUT_UPGRADE' },
  };

  it('formato atual: WABA, dígitos do número, evento e hora', () => {
    expect(lerEventoDeQualidade(valido)).toEqual({
      wabaId: '102290129340398',
      telefone: '15550783881',
      evento: 'THROUGHPUT_UPGRADE',
      limite: null,
      qualidadeDoEvento: null,
      eventoEm: new Date(SEGUNDOS * MS),
    });
  });

  it('limite: max_daily_conversations_per_business vale mais que current_limit', () => {
    const lido = lerEventoDeQualidade({
      ...valido,
      value: {
        ...valido.value,
        current_limit: 'TIER_2K',
        max_daily_conversations_per_business: 'TIER_10K',
      },
    });

    expect(lido?.limite).toBe('TIER_10K');
  });

  it('FLAGGED (formato antigo) é queda para vermelho; UNFLAGGED não libera sozinho', () => {
    const flagged = lerEventoDeQualidade({
      ...valido,
      value: { ...valido.value, event: 'FLAGGED' },
    });
    const unflagged = lerEventoDeQualidade({
      ...valido,
      value: { ...valido.value, event: 'UNFLAGGED' },
    });

    expect(flagged?.qualidadeDoEvento).toBe('RED');
    expect(unflagged?.qualidadeDoEvento).toBeNull();
  });

  it('sem WABA, sem número, WABA com letra ou número curto: descartado', () => {
    expect(lerEventoDeQualidade({ ...valido, wabaId: undefined })).toBeNull();
    expect(lerEventoDeQualidade({ ...valido, wabaId: '12a' })).toBeNull();
    expect(lerEventoDeQualidade({ ...valido, value: {} })).toBeNull();
    expect(lerEventoDeQualidade({ ...valido, value: { display_phone_number: '123' } })).toBeNull();
    expect(lerEventoDeQualidade(null)).toBeNull();
    expect(lerEventoDeQualidade({ ...valido, value: null })).toBeNull();
  });

  it('sem time usa a hora do recebimento; sem as duas, descartado', () => {
    expect(
      lerEventoDeQualidade({ ...valido, eventoEm: undefined, recebidoEm: RECEBIDO_MS })?.eventoEm,
    ).toEqual(new Date(RECEBIDO_MS));

    expect(lerEventoDeQualidade({ ...valido, eventoEm: 'x', recebidoEm: 'y' })).toBeNull();
  });

  it('evento e limite fora do formato viram null (texto livre não vai ao banco)', () => {
    const lido = lerEventoDeQualidade({
      ...valido,
      value: {
        display_phone_number: '5511900000000',
        event: 'drop table; --',
        current_limit: { tier: 1 },
      },
    });

    expect(lido?.evento).toBeNull();
    expect(lido?.limite).toBeNull();
  });

  it('só os changes com o field certo e value objeto', () => {
    const lista = eventosDeQualidade(
      {
        entry: [
          {
            id: '1',
            time: HORA,
            changes: [
              { field: 'phone_number_quality_update', value: { a: 1 } },
              { field: 'messages', value: { a: HORA } },
              { field: 'phone_number_quality_update', value: [] },
              null,
            ],
          },
          { id: '3', changes: 'x' },
        ],
      },
      RECEBIDO,
    );

    expect(lista).toEqual([{ wabaId: '1', eventoEm: HORA, recebidoEm: RECEBIDO, value: { a: 1 } }]);
    expect(eventosDeQualidade(null, 0)).toEqual([]);
  });

  it('dígitos do telefone', () => {
    expect(digitosDoTelefone('+55 (11) 90000-0000')).toBe('5511900000000');
    expect(digitosDoTelefone(NUMERO)).toBe('5511900000000');
    expect(digitosDoTelefone('1'.repeat(LONGO_DEMAIS))).toBeNull();
    expect(digitosDoTelefone({})).toBeNull();
  });
});

describe('qualidade, erros e pausa', () => {
  it('quality_rating da Graph: GREEN, YELLOW, RED; o resto é UNKNOWN', () => {
    expect(qualidadeDaGraph('GREEN')).toBe('GREEN');
    expect(qualidadeDaGraph('yellow')).toBe('YELLOW');
    expect(qualidadeDaGraph('NA')).toBe('UNKNOWN');
    expect(qualidadeDaGraph(null)).toBe('UNKNOWN');
  });

  it('erros altos: 3 bloqueios, ou 20 envios com 20% recusados', () => {
    expect(errosAltos({ envios: TRES, recusas: TRES, bloqueios: TRES })).toBe(true);
    expect(errosAltos({ envios: VINTE, recusas: QUATRO, bloqueios: 0 })).toBe(true);
    expect(errosAltos({ envios: VINTE, recusas: TRES, bloqueios: DOIS })).toBe(false);
    expect(errosAltos({ envios: DEZ, recusas: NOVE, bloqueios: 0 })).toBe(false);
    expect(errosAltos({ envios: 0, recusas: 0, bloqueios: 0 })).toBe(false);
  });

  it('nível: vermelho total; amarelo ou erros parcial; verde ou desconhecida nenhuma', () => {
    expect(nivelDosSinais({ qualidade: 'RED', errosAltos: false })).toBe('total');
    expect(nivelDosSinais({ qualidade: 'YELLOW', errosAltos: false })).toBe('parcial');
    expect(nivelDosSinais({ qualidade: 'GREEN', errosAltos: true })).toBe('parcial');
    expect(nivelDosSinais({ qualidade: 'UNKNOWN', errosAltos: false })).toBe('nenhuma');
  });

  it('retomada manual vale até o nível liberado; piorou, pausa de novo', () => {
    expect(pausaEfetiva({ nivel: 'parcial', liberadoAte: null })).toBe('parcial');
    expect(pausaEfetiva({ nivel: 'parcial', liberadoAte: 'parcial' })).toBe('nenhuma');
    expect(pausaEfetiva({ nivel: 'total', liberadoAte: 'parcial' })).toBe('total');
    expect(pausaEfetiva({ nivel: 'total', liberadoAte: 'total' })).toBe('nenhuma');
    expect(liberacaoDepoisDe('nenhuma', 'total')).toBeNull();
    expect(liberacaoDepoisDe('total', 'parcial')).toBe('parcial');
  });

  it('automação para em parcial e total; lembrete só em total e fora da janela', () => {
    expect(pausaBarra('nenhuma', { tipo: 'automacao' })).toBe(false);
    expect(pausaBarra('parcial', { tipo: 'automacao' })).toBe(true);
    expect(pausaBarra('total', { tipo: 'automacao' })).toBe(true);
    expect(pausaBarra('parcial', { tipo: 'lembrete' })).toBe(false);
    expect(pausaBarra('total', { tipo: 'lembrete', janelaAberta: true })).toBe(false);
    expect(pausaBarra('total', { tipo: 'lembrete', janelaAberta: false })).toBe(true);
  });
});
