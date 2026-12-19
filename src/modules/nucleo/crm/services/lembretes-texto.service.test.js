import { describe, expect, it } from 'vitest';

import {
  formatarDataEHoraNoFuso,
  renderizarEmailLembrete,
  renderizarTextoLembrete,
} from './lembretes-texto.service.js';

describe('M6.2: renderização de texto e e-mail de lembrete', () => {
  it('substitui {nome}, {data}, {hora} e {empresa_tenant} sem dupla substituição', () => {
    const resultado = renderizarTextoLembrete(
      'Olá {nome}, lembrete em {data} às {hora} com {empresa_tenant}.',
      {
        nome: 'Ana {empresa_tenant}',
        data: '20/12/2026',
        hora: '14:30',
        empresaTenant: 'Clínica Sol',
      },
    );

    expect(resultado).toBe(
      'Olá Ana {empresa_tenant}, lembrete em 20/12/2026 às 14:30 com Clínica Sol.',
    );
  });

  it('formata data e hora no fuso do tenant e cai no padrão se o fuso for inválido', () => {
    // 2026-12-20T17:30:00Z = 14:30 em America/Sao_Paulo (-03:00)
    const instante = new Date('2026-12-20T17:30:00.000Z');

    expect(formatarDataEHoraNoFuso(instante, 'America/Sao_Paulo')).toEqual({
      data: '20/12/2026',
      hora: '14:30',
    });

    expect(formatarDataEHoraNoFuso(instante, 'Fuso/Invalido')).toEqual({
      data: '20/12/2026',
      hora: '14:30',
    });
  });

  it('gera texto e HTML escapado com rodapé de descadastro e cabeçalho List-Unsubscribe', () => {
    const email = renderizarEmailLembrete({
      assunto: 'Lembrete <script>alert(1)</script>',
      texto: 'Olá <b>Ana</b>,\n\nSeu horário é amanhã.',
      nomeTenant: 'Clínica & Estética',
      descadastroUrl: 'https://app.matiz.test/lembretes/descadastro?token=abc',
    });

    expect(email.texto).toContain('Olá <b>Ana</b>,');
    expect(email.texto).toContain('https://app.matiz.test/lembretes/descadastro?token=abc');
    expect(email.html).not.toContain('<script>');
    expect(email.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(email.html).toContain('&lt;b&gt;Ana&lt;/b&gt;');
    expect(email.html).toContain('Clínica &amp; Estética');
    expect(email.html).toContain('https://app.matiz.test/lembretes/descadastro?token=abc');

    expect(email.cabecalhos).toEqual({
      'List-Unsubscribe': '<https://app.matiz.test/lembretes/descadastro?token=abc>',
    });
  });
});
