/**
 * @file Testes puros dos atalhos de adiamento (S2-G05, INB-15): a data sai no fuso do tenant, às
 * 09:00 no "amanhã" e na "próxima segunda", e 1 hora a partir de agora no "1h".
 */
import { describe, expect, it } from 'vitest';

import { instanteDoAtalho } from './situacao.js';

const SAO_PAULO = 'America/Sao_Paulo';
const NOVA_YORK = 'America/New_York';

describe('instanteDoAtalho (S2-G05)', () => {
  it('"1h" é uma hora a partir de agora, sem olhar o fuso', () => {
    const agora = new Date('2026-12-16T12:00:00Z');

    expect(instanteDoAtalho('1h', agora, SAO_PAULO).toISOString()).toBe('2026-12-16T13:00:00.000Z');
  });

  it('"amanha" é o dia seguinte às 09:00 do fuso (São Paulo, UTC-3)', () => {
    // Quarta, 09:00 em São Paulo.
    const agora = new Date('2026-12-16T12:00:00Z');

    expect(instanteDoAtalho('amanha', agora, SAO_PAULO).toISOString()).toBe(
      '2026-12-17T12:00:00.000Z',
    );
  });

  it('"amanha" usa o fuso do tenant: em Nova York (UTC-5 no inverno) o mesmo instante cai no dia 17 às 09:00 local', () => {
    // Quarta, 10:00 em Nova York.
    const agora = new Date('2026-12-16T15:00:00Z');

    expect(instanteDoAtalho('amanha', agora, NOVA_YORK).toISOString()).toBe(
      '2026-12-17T14:00:00.000Z',
    );
  });

  it('"proxima_semana" a partir de uma quarta é a segunda seguinte às 09:00 local', () => {
    const agora = new Date('2026-12-16T12:00:00Z');

    expect(instanteDoAtalho('proxima_semana', agora, SAO_PAULO).toISOString()).toBe(
      '2026-12-21T12:00:00.000Z',
    );
  });

  it('"proxima_semana" num domingo ou numa segunda vai à segunda seguinte, sem cair no mesmo dia', () => {
    // Segunda, 10:00 em São Paulo: a próxima segunda é em 7 dias, não hoje.
    const segunda = new Date('2026-12-14T13:00:00Z');

    expect(instanteDoAtalho('proxima_semana', segunda, SAO_PAULO).toISOString()).toBe(
      '2026-12-21T12:00:00.000Z',
    );
  });

  it('o horário do atalho é o das 09:00 locais mesmo quando o instante de agora é de madrugada no fuso', () => {
    // Quarta, 01:00 em São Paulo (04:00Z): "amanhã" ainda é quinta às 09:00 locais.
    const agora = new Date('2026-12-16T04:00:00Z');

    expect(instanteDoAtalho('amanha', agora, SAO_PAULO).toISOString()).toBe(
      '2026-12-17T12:00:00.000Z',
    );
  });
});
