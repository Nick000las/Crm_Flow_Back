/* eslint-disable no-magic-numbers -- valores de exemplo dos casos de teste */
import { describe, expect, it } from 'vitest';

import { opcoesDitas } from '#core/assistente/citacao.js';

import { ativoDito, canalDito, minutosDitos } from './lembretes-citacao.service.js';

describe('o que o trecho do cliente diz', () => {
  it('lê o tempo em número, por extenso e em expressões comuns', () => {
    const casos = [
      ['1 dia antes', [1440]],
      ['um dia antes', [1440]],
      ['no dia anterior', [1440]],
      ['na vespera', [1440]],
      ['24h', [1440]],
      ['dois dias', [2880]],
      ['uma hora antes', [60]],
      ['2 horas', [120]],
      ['quinze minutos', [15]],
      ['15min', [15]],
      ['de 1 dia para 2 horas', [1440, 120]],
      ['antes da reuniao', []],
      ['no mesmo dia', []],
      ['12 reunioes', []],
    ];

    for (const [trecho, minutos] of casos) {
      expect([trecho, minutosDitos(trecho)]).toEqual([trecho, minutos]);
    }
  });

  it('lê o canal e o ligar ou desligar', () => {
    expect(canalDito('por e-mail')).toBe('email');
    expect(canalDito('manda email')).toBe('email');
    expect(canalDito('pelo zap')).toBe('whatsapp');
    expect(canalDito('whatsapp')).toBe('whatsapp');
    expect(canalDito('avise o cliente')).toBeNull();
    expect(canalDito('e-mail ou whatsapp')).toBeNull();
    expect(ativoDito('desligue')).toBe(false);
    expect(ativoDito('pode desativar')).toBe(false);
    expect(ativoDito('ligue de novo')).toBe(true);
    expect(ativoDito('o lembrete')).toBeNull();
  });

  it('acha a opção pelo nome, no plural e sem acento, e prefere a mais exata', () => {
    const tipos = [
      { key: 'reuniao', label: 'Reunião' },
      { key: 'online', label: 'Reunião online' },
      { key: 'ligacao', label: 'Ligação' },
    ];
    const ditas = (trecho) => opcoesDitas(trecho, tipos, ({ label }) => label).map(({ key }) => key);

    expect(ditas('das minhas reunioes')).toEqual(['reuniao']);
    expect(ditas('reuniao online')).toEqual(['online']);
    expect(ditas('ligacoes')).toEqual(['ligacao']);
    expect(ditas('reuniao e ligacao')).toEqual(['reuniao', 'ligacao']);
    expect(ditas('visita')).toEqual([]);
  });
});
