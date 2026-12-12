import { describe, expect, it } from 'vitest';

import { robotsPermite } from './robots.js';

const TOKEN = 'flowcrm-importador';

describe('robotsPermite', () => {
  it('sem regra para o caminho, permite', () => {
    expect(robotsPermite('', '/servicos', TOKEN)).toBe(true);
    expect(robotsPermite('User-agent: *\nDisallow:', '/x', TOKEN)).toBe(true);
  });

  it('Disallow no grupo * bloqueia o prefixo', () => {
    const texto = 'User-agent: *\nDisallow: /privado\n';

    expect(robotsPermite(texto, '/privado/a', TOKEN)).toBe(false);
    expect(robotsPermite(texto, '/publico', TOKEN)).toBe(true);
  });

  it('a regra mais longa vence e, no empate, Allow', () => {
    const texto = 'User-agent: *\nDisallow: /a\nAllow: /a/b\n';

    expect(robotsPermite(texto, '/a/b/c', TOKEN)).toBe(true);
    expect(robotsPermite(texto, '/a/x', TOKEN)).toBe(false);
    expect(robotsPermite('User-agent: *\nDisallow: /a\nAllow: /a\n', '/a', TOKEN)).toBe(true);
  });

  it('o grupo do próprio robô tem prioridade sobre o *', () => {
    const texto = 'User-agent: *\nDisallow: /\n\nUser-agent: FlowCRM\nAllow: /\n';

    expect(robotsPermite(texto, '/qualquer', TOKEN)).toBe(true);
  });

  it('Disallow: / para todos bloqueia tudo', () => {
    expect(robotsPermite('User-agent: *\nDisallow: /\n', '/', TOKEN)).toBe(false);
  });

  it('entende * e $ e ignora comentários e linhas de vários agentes', () => {
    const texto = '# robôs\nUser-agent: bingbot\nUser-agent: *\nDisallow: /*.pdf$ # pdfs\n';

    expect(robotsPermite(texto, '/a/b.pdf', TOKEN)).toBe(false);
    expect(robotsPermite(texto, '/a/b.pdf?x=1', TOKEN)).toBe(true);
  });
});
