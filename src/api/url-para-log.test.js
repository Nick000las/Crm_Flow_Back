import { describe, expect, it } from 'vitest';

import { urlParaLog } from './app.js';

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
});
