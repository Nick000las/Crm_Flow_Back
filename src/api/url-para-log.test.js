import { describe, expect, it } from 'vitest';

import { comUrlSegura, urlParaLog } from './app.js';

describe('urlParaLog', () => {
  it('rota pública guarda só o recurso: o resto pode ser segredo', () => {
    expect(urlParaLog('/public/f/AbC123_-tokenSecreto')).toBe('/public/f/[oculto]');
    expect(urlParaLog('/public/f/AbC123/aberto?x=1')).toBe('/public/f/[oculto]');
    expect(urlParaLog('/public/f')).toBe('/public/f');
  });

  it('webhooks guardam só o caminho: a query leva o token de verificação', () => {
    expect(
      urlParaLog(
        '/webhooks/atendimento/whatsapp?hub.mode=subscribe&hub.verify_token=segredo&hub.challenge=1',
      ),
    ).toBe('/webhooks/atendimento/whatsapp');

    expect(urlParaLog('/webhooks/atendimento/whatsapp')).toBe('/webhooks/atendimento/whatsapp');
    expect(urlParaLog('/webhooks?x=1')).toBe('/webhooks');
    expect(urlParaLog('/webhooksx?x=1')).toBe('/webhooksx?x=1');
  });

  it('nas outras rotas some o dado de cliente e fica o resto', () => {
    expect(urlParaLog('/crm/leads?busca=ana&pagina=2')).toBe('/crm/leads?busca=[oculto]&pagina=2');
    expect(urlParaLog('/crm/cnpj/11222333000181')).toBe('/crm/cnpj/[oculto]');

    expect(urlParaLog('/crm/leads/0b6f1d2e-1111-4222-8333-123456789012')).toBe(
      '/crm/leads/0b6f1d2e-1111-4222-8333-123456789012',
    );

    expect(urlParaLog('/publicar')).toBe('/publicar');
  });

  it('esconde o texto da busca nas conversas e mantém os demais filtros', () => {
    expect(urlParaLog('/atendimento/conversas?escopo=todas&busca=Maria%20Silva&limite=20')).toBe(
      '/atendimento/conversas?escopo=todas&busca=[oculto]&limite=20',
    );

    expect(urlParaLog('/atendimento/conversas?busca=123')).toBe(
      '/atendimento/conversas?busca=[oculto]',
    );

    expect(urlParaLog('/atendimento/conversas?escopo=minhas')).toBe(
      '/atendimento/conversas?escopo=minhas',
    );
  });

  it('e-mail na query ou no caminho não apaga o resto da URL nem lança', () => {
    expect(urlParaLog('/atendimento/conversas?x=a%40b.co')).toBe(
      '/atendimento/conversas?x=[oculto]',
    );

    expect(urlParaLog('/atendimento/conversas?a%40b.co')).toBe('/atendimento/conversas?[oculto]');

    expect(urlParaLog('/crm/leads?pagina=2&x=ana@exemplo.com&tamanho=20')).toBe(
      '/crm/leads?pagina=2&x=[oculto]&tamanho=20',
    );

    expect(urlParaLog('/crm/x/ana%40exemplo.com/y')).toBe('/crm/x/[oculto]/y');
  });

  it('esconde o JSON de `filtros` das oportunidades e mantém os demais parâmetros', () => {
    const filtros = encodeURIComponent(
      JSON.stringify({ busca: "Joana D'Ávila", telefone: '(11) 98765-4321' }),
    );

    expect(urlParaLog(`/crm/oportunidades?pagina=2&filtros=${filtros}&ordem=nome`)).toBe(
      '/crm/oportunidades?pagina=2&filtros=[oculto]&ordem=nome',
    );
  });

  it('esconde o valor inteiro com aspas, nome codificado ou telefone codificado', () => {
    expect(urlParaLog("/crm/leads?busca=D'Avila&pagina=2")).toBe(
      '/crm/leads?busca=[oculto]&pagina=2',
    );

    expect(urlParaLog('/crm/leads?bus%63a=ana')).toBe('/crm/leads?bus%63a=[oculto]');
    expect(urlParaLog('/crm/leads?x=(11)%2098765-4321')).toBe('/crm/leads?x=[oculto]');
  });

  it('URL malformada não lança e o que serve para investigar fica', () => {
    for (const url of ['', '?', '/x?', '/x?%', '/x?a=%E0%A4%A', '/%zz?&&==', '/x?a=1?b=2']) {
      expect(urlParaLog(url)).toBe(url);
    }

    const util = '/agenda/quadro?de=2026-12-22T10:00:00.000Z&ate=2026-12-23T10%3A00%3A00-03%3A00';

    expect(urlParaLog(util)).toBe(util);
  });
});

describe('serializador de requisição do log', () => {
  /** @param {unknown} url */
  const serializar = (url) => {
    const { serializers } = /** @type {any} */ (comUrlSegura({ level: 'info' }));

    return serializers.req({ method: 'GET', url, host: 'x', ip: '127.0.0.1' }).url;
  };

  it('nunca lança: sem conseguir redigir, a URL sai oculta', () => {
    expect(serializar(undefined)).toBe('[oculto]');

    expect(serializar('/atendimento/conversas?x=a%40b.co')).toBe(
      '/atendimento/conversas?x=[oculto]',
    );
  });
});
