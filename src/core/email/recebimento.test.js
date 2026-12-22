/* eslint-disable no-magic-numbers -- segredo, tempos e códigos HTTP de fixture */
import { Buffer } from 'node:buffer';
import { createHmac } from 'node:crypto';

import { describe, expect, it, vi } from 'vitest';

import { htmlParaTexto, semCitacao } from './conteudo-recebido.js';
import { assinaturaDoWebhookValida, clienteDeRecebimento } from './recebimento.js';

const CHAVE = Buffer.from('segredo-de-teste-com-32-bytes-ok');
const SEGREDO = `whsec_${CHAVE.toString('base64')}`;
const AGORA = new Date('2026-12-21T12:00:00Z');
const TEMPO = String(AGORA.getTime() / 1000);
const CORPO = Buffer.from('{"type":"email.received"}');

const assinar = (id, tempo, corpo, chave = CHAVE) =>
  `v1,${createHmac('sha256', chave).update(`${id}.${tempo}.`).update(corpo).digest('base64')}`;

const cabecalhos = (extra = {}) => ({
  'svix-id': 'msg_1',
  'svix-timestamp': TEMPO,
  'svix-signature': assinar('msg_1', TEMPO, CORPO),
  ...extra,
});

const valida = (extra, corpo = CORPO, agora = AGORA) =>
  assinaturaDoWebhookValida({ corpo, cabecalhos: cabecalhos(extra), segredo: SEGREDO, agora });

describe('assinaturaDoWebhookValida', () => {
  it('confere com o vetor público da documentação do Svix', () => {
    expect(
      assinaturaDoWebhookValida({
        corpo: Buffer.from('{"test": 2432232314}'),
        cabecalhos: {
          'svix-id': 'msg_p5jXN8AQM9LWM0D4loKWxJek',
          'svix-timestamp': '1614265330',
          'svix-signature': 'v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=',
        },
        segredo: 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw',
        agora: new Date(1_614_265_330_000),
      }),
    ).toBe(true);
  });

  it('aceita a assinatura certa, também entre várias (troca de segredo)', () => {
    expect(valida()).toBe(true);

    expect(valida({ 'svix-signature': `v1,AAAA v2,x ${assinar('msg_1', TEMPO, CORPO)}` })).toBe(
      true,
    );
  });

  it.each([
    ['corpo trocado', {}, Buffer.from('{"type":"outro"}')],
    ['id trocado', { 'svix-id': 'msg_2' }, CORPO],
    ['outra chave', { 'svix-signature': assinar('msg_1', TEMPO, CORPO, Buffer.from('x')) }, CORPO],
    ['sem cabeçalho', { 'svix-signature': undefined }, CORPO],
    ['tempo que não é número', { 'svix-timestamp': 'ontem' }, CORPO],
    ['corpo que não é Buffer', {}, 'texto'],
  ])('recusa: %s', (_nome, extra, corpo) => {
    expect(valida(extra, corpo)).toBe(false);
  });

  it('recusa fora da janela de 5 minutos, para os dois lados', () => {
    expect(valida({}, CORPO, new Date(AGORA.getTime() + 299_000))).toBe(true);
    expect(valida({}, CORPO, new Date(AGORA.getTime() + 301_000))).toBe(false);
    expect(valida({}, CORPO, new Date(AGORA.getTime() - 301_000))).toBe(false);
  });
});

describe('clienteDeRecebimento', () => {
  const resposta = (corpo, status = 200) =>
    new globalThis.Response(JSON.stringify(corpo), { status });

  it('sem a chave da API, não há cliente', () => {
    expect(clienteDeRecebimento({})).toBeNull();
  });

  it('busca o e-mail com as imagens por referência e normaliza os cabeçalhos', async () => {
    const buscar = vi.fn(async () =>
      resposta({
        from: 'joao@cliente.com',
        to: ['a@x.com'],
        subject: 'Oi',
        text: 'Olá',
        message_id: '<1@x>',
        headers: { From: '"João Silva" <joao@cliente.com>', 'In-Reply-To': '<0@x>' },
        authentication: { dmarc: 'pass' },
      }),
    );
    const cliente = clienteDeRecebimento({ RESEND_API_KEY: 'chave' }, buscar);

    expect(await cliente.buscarEmail('id/1')).toMatchObject({
      remetente: 'joao@cliente.com',
      remetenteNome: 'João Silva',
      para: ['a@x.com'],
      cc: [],
      assunto: 'Oi',
      texto: 'Olá',
      messageId: '<1@x>',
      dmarc: 'pass',
      cabecalhos: { 'in-reply-to': '<0@x>' },
    });

    const [url, opcoes] = buscar.mock.calls[0];

    expect(url).toBe('https://api.resend.com/emails/receiving/id%2F1?html_format=cid');
    expect(opcoes.headers.authorization).toBe('Bearer chave');
  });

  it('a chave da API nunca vai no download do anexo, que só aceita https', async () => {
    const buscar = vi.fn(async () => new globalThis.Response('abc'));
    const cliente = clienteDeRecebimento({ RESEND_API_KEY: 'chave' }, buscar);

    expect((await cliente.baixarAnexo('https://cdn.exemplo/a')).toString()).toBe('abc');
    expect(JSON.stringify(buscar.mock.calls[0][1] ?? {})).not.toContain('chave');
    await expect(cliente.baixarAnexo('http://cdn.exemplo/a')).rejects.toThrow();
  });

  it('anexo maior que o teto não é lido até o fim', async () => {
    const buscar = async () => new globalThis.Response(new Uint8Array(20));

    await expect(
      clienteDeRecebimento({ RESEND_API_KEY: 'c' }, buscar).baixarAnexo(
        'https://cdn.exemplo/a',
        10,
      ),
    ).rejects.toMatchObject({ code: 'ANEXO_GRANDE' });
  });

  it('erro da API é erro, com o status', async () => {
    const cliente = clienteDeRecebimento({ RESEND_API_KEY: 'c' }, async () => resposta({}, 500));

    await expect(cliente.buscarEmail('1')).rejects.toThrow('500');
  });
});

describe('htmlParaTexto', () => {
  it('tira tags, script e estilo, mantém as quebras e decodifica entidades', () => {
    expect(
      htmlParaTexto(
        '<style>p{}</style><script>alert(1)</script><p>Ol&aacute;, tudo&nbsp;bem?</p><p>R$ 10 &amp; 5&#37;<br>Fim &#x1F600;</p>',
      ),
    ).toBe('Olá, tudo bem?\nR$ 10 & 5%\nFim 😀');
  });

  it('entidade escapada não vira tag, e código inválido não derruba', () => {
    expect(htmlParaTexto('&lt;b&gt;oi&lt;/b&gt; &#99999999999;')).toBe('<b>oi</b>');
  });
});

describe('semCitacao', () => {
  it.each([
    [
      'Gmail em português',
      'Pode ser às 15h.\n\nEm seg., 21 de dez. de 2026 às 10:00, Clínica <a@b.c>\nescreveu:\n\n> Olá',
      'Pode ser às 15h.',
    ],
    [
      'Gmail em inglês',
      'Ok!\n\nOn Mon, Dec 21, 2026 at 10:00 AM Clinic <a@b.c> wrote:\n> Hi',
      'Ok!',
    ],
    ['Outlook', 'Combinado\n\n-----Mensagem original-----\nDe: Clínica\nPara: João', 'Combinado'],
    [
      'Outlook novo',
      'Combinado\n\n________________________________\nDe: Clínica <a@b.c>\nEnviado: segunda',
      'Combinado',
    ],
    ['só linhas citadas no fim', 'Sim\n\n> pergunta\n> outra', 'Sim'],
  ])('%s', (_nome, texto, esperado) => {
    expect(semCitacao(texto)).toBe(esperado);
  });

  it('resposta entre as citações, ou só citação, volta inteira', () => {
    const intercalada = '> Qual dia?\nSexta\n> Que hora?\n15h';

    expect(semCitacao(intercalada)).toBe(intercalada);
    expect(semCitacao('> só isto')).toBe('> só isto');
  });

  it('"Em ... escreveu" no meio de uma frase comum não corta', () => {
    expect(semCitacao('Em casa ele escreveu: tudo certo')).toBe('Em casa ele escreveu: tudo certo');
  });
});
