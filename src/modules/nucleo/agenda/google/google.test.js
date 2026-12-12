/* eslint-disable no-magic-numbers -- casos usam instantes, tentativas e tamanhos literais para ler como o contrato */
import { Buffer } from 'node:buffer';
import { createHash, randomBytes } from 'node:crypto';

import { afterEach, describe, expect, it } from 'vitest';

import { ocupadoDoItem } from './adapters/google-calendar.provider.js';
import { ESCOPOS_DO_GOOGLE, MOTIVOS_DO_RETORNO, TEMPOS_DO_GOOGLE } from './constants.js';
import { ErroDoGoogle } from './erro-do-google.js';
import { configuracaoDoGoogle, definirProvedorDoGoogle } from './provedor.js';
import { enderecoDeRetorno } from './services/conexao.service.js';
import { cacheFresco, intervaloDoOcupado } from './services/ocupacao.service.js';
import {
  assinarEstado,
  cifrarToken,
  decifrarToken,
  lerEstado,
  precisaRecifrar,
  urlDeAutorizacao,
} from './services/segredos.js';
import {
  destinoDaReserva,
  esperaDaTentativa,
  idDoEvento,
} from './services/sincronizacao.service.js';

/**
 * Integração da agenda com o Google Calendar (S2-B04), sem banco e sem rede: segredos (cifra
 * com versão de chave, `state` anti-CSRF, PKCE), configuração desligada, leitura de ocupado,
 * cache, espera crescente e decisão de onde o evento deve estar.
 */

const chave = () => randomBytes(32).toString('base64');
const AMBIENTE = {
  GOOGLE_CLIENT_ID: 'cliente.apps.googleusercontent.com',
  GOOGLE_CLIENT_SECRET: 'segredo-do-cliente',
  GOOGLE_REDIRECT_URI: 'https://api.exemplo.com/public/agenda/google/callback',
  GOOGLE_TOKEN_KEY: chave(),
};
const DONO = {
  tenantId: '11111111-1111-4111-8111-111111111111',
  usuarioId: '22222222-2222-4222-8222-222222222222',
};
const AGORA = new Date('2026-03-02T12:00:00Z');

afterEach(() => definirProvedorDoGoogle(null));

describe('configuração pelo ambiente', () => {
  it('sem credenciais (ou sem a chave), a integração está desligada', () => {
    expect(configuracaoDoGoogle({})).toBeNull();
    expect(configuracaoDoGoogle({ ...AMBIENTE, GOOGLE_TOKEN_KEY: undefined })).toBeNull();
    expect(configuracaoDoGoogle({ ...AMBIENTE, GOOGLE_CLIENT_SECRET: '  ' })).toBeNull();

    expect(
      configuracaoDoGoogle({
        ...AMBIENTE,
        GOOGLE_TOKEN_KEY: Buffer.from('curta').toString('base64'),
      }),
    ).toBeNull();
  });

  it('com tudo, devolve as credenciais', () => {
    expect(configuracaoDoGoogle(AMBIENTE)).toEqual({
      clientId: AMBIENTE.GOOGLE_CLIENT_ID,
      clientSecret: AMBIENTE.GOOGLE_CLIENT_SECRET,
      redirectUri: AMBIENTE.GOOGLE_REDIRECT_URI,
    });
  });
});

describe('cifra dos tokens (com versão da chave)', () => {
  const TOKEN = 'ya29.token-de-acesso-secreto';

  it('ida e volta; o guardado não contém o token', () => {
    const { cifrado, versao } = cifrarToken(TOKEN, AMBIENTE);

    expect(versao).toBe(1);
    expect(cifrado).not.toContain(TOKEN);
    expect(Buffer.from(cifrado, 'base64').toString('utf8')).not.toContain(TOKEN);
    expect(decifrarToken(cifrado, versao, AMBIENTE)).toBe(TOKEN);
  });

  it('rotação: a versão anterior decifra pela chave anterior e pede recifrar', () => {
    const antigo = cifrarToken(TOKEN, AMBIENTE);
    const rotacionado = {
      ...AMBIENTE,
      GOOGLE_TOKEN_KEY: chave(),
      GOOGLE_TOKEN_KEY_VERSAO: '2',
      GOOGLE_TOKEN_KEY_ANTERIOR: AMBIENTE.GOOGLE_TOKEN_KEY,
    };

    expect(decifrarToken(antigo.cifrado, 1, rotacionado)).toBe(TOKEN);
    expect(precisaRecifrar(1, rotacionado)).toBe(true);
    expect(cifrarToken(TOKEN, rotacionado).versao).toBe(2);
  });

  it('chave errada ou versão sem chave falha', () => {
    const { cifrado } = cifrarToken(TOKEN, AMBIENTE);

    expect(() => decifrarToken(cifrado, 1, { ...AMBIENTE, GOOGLE_TOKEN_KEY: chave() })).toThrow();
    expect(() => decifrarToken(cifrado, 7, AMBIENTE)).toThrow();
  });
});

describe('state do OAuth (anti-CSRF) e PKCE', () => {
  it('válido: devolve tenant, usuário e o mesmo verificador do PKCE', () => {
    const { estado, verificador } = assinarEstado(DONO, { agora: AGORA, ambiente: AMBIENTE });
    const lido = lerEstado(estado, { agora: AGORA, ambiente: AMBIENTE });

    expect(lido).toEqual({ ok: true, ...DONO, verificador });
    expect(verificador).toMatch(/^[A-Za-z0-9_-]{43}$/u);
  });

  it('expirado depois de 10 minutos', () => {
    const { estado } = assinarEstado(DONO, { agora: AGORA, ambiente: AMBIENTE });
    const depois = new Date(AGORA.getTime() + TEMPOS_DO_GOOGLE.ESTADO_VALIDO_MS + 1);

    expect(lerEstado(estado, { agora: depois, ambiente: AMBIENTE })).toEqual({
      ok: false,
      motivo: MOTIVOS_DO_RETORNO.ESTADO_EXPIRADO,
    });
  });

  it('adulterado (outro tenant), sem assinatura, de outra chave ou lixo: inválido', () => {
    const { estado } = assinarEstado(DONO, { agora: AGORA, ambiente: AMBIENTE });
    const [payload, assinatura] = estado.split('.');
    const lido = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    const trocado = Buffer.from(
      JSON.stringify({ ...lido, t: randomBytes(16).toString('hex') }),
    ).toString('base64url');
    const invalido = { ok: false, motivo: MOTIVOS_DO_RETORNO.ESTADO_INVALIDO };
    const ler = (valor, ambiente = AMBIENTE) => lerEstado(valor, { agora: AGORA, ambiente });

    expect(ler(`${trocado}.${assinatura}`)).toEqual(invalido);
    expect(ler(payload)).toEqual(invalido);
    expect(ler(estado, { ...AMBIENTE, GOOGLE_TOKEN_KEY: chave() })).toEqual(invalido);
    expect(ler('nada.disso')).toEqual(invalido);
    expect(ler(undefined)).toEqual(invalido);
  });

  it('URL de autorização: escopo mínimo, offline, state e PKCE S256', () => {
    const config = /** @type {NonNullable<ReturnType<typeof configuracaoDoGoogle>>} */ (
      configuracaoDoGoogle(AMBIENTE)
    );
    const { estado, verificador } = assinarEstado(DONO, { agora: AGORA, ambiente: AMBIENTE });
    const url = new URL(urlDeAutorizacao(config, { estado, verificador }));
    const p = url.searchParams;

    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(p.get('scope')).toBe(ESCOPOS_DO_GOOGLE.join(' '));
    expect(p.get('scope')).not.toMatch(/contacts|gmail|userinfo|drive/u);
    expect(p.get('access_type')).toBe('offline');
    expect(p.get('state')).toBe(estado);
    expect(p.get('code_challenge_method')).toBe('S256');

    expect(p.get('code_challenge')).toBe(
      createHash('sha256').update(verificador).digest('base64url'),
    );

    expect(p.get('redirect_uri')).toBe(AMBIENTE.GOOGLE_REDIRECT_URI);
    expect(url.toString()).not.toContain(verificador);
    expect(url.toString()).not.toContain(AMBIENTE.GOOGLE_CLIENT_SECRET);
  });
});

describe('leitura de ocupado (só intervalos)', () => {
  it('ignora cancelado, "livre" e sem hora; dia inteiro vira data', () => {
    const base = {
      id: 'abc',
      start: { dateTime: '2026-03-03T14:00:00-03:00' },
      end: { dateTime: '2026-03-03T15:00:00-03:00' },
    };

    expect(ocupadoDoItem(base)).toEqual({
      eventoId: 'abc',
      inicio: '2026-03-03T14:00:00-03:00',
      fim: '2026-03-03T15:00:00-03:00',
      diaInteiro: false,
    });

    expect(ocupadoDoItem({ ...base, status: 'cancelled' })).toBeNull();
    expect(ocupadoDoItem({ ...base, transparency: 'transparent' })).toBeNull();
    expect(ocupadoDoItem({ id: 'x' })).toBeNull();

    expect(
      ocupadoDoItem({ id: 'd', start: { date: '2026-03-04' }, end: { date: '2026-03-05' } }),
    ).toMatchObject({ diaInteiro: true, inicio: '2026-03-04' });
  });

  it('dia inteiro no fuso do tenant; evento da própria Matiz sai', () => {
    const diaInteiro = intervaloDoOcupado(
      { eventoId: 'feriado', inicio: '2026-03-04', fim: '2026-03-05', diaInteiro: true },
      'America/Sao_Paulo',
    );

    expect(diaInteiro).toEqual({
      eventoId: 'feriado',
      inicio: new Date('2026-03-04T03:00:00Z'),
      fim: new Date('2026-03-05T03:00:00Z'),
    });

    const proprio = idDoEvento('a1b2c3d4-0000-4000-8000-0000000000ff');

    expect(
      intervaloDoOcupado(
        {
          eventoId: proprio,
          inicio: '2026-03-04T10:00:00Z',
          fim: '2026-03-04T11:00:00Z',
          diaInteiro: false,
        },
        'UTC',
      ),
    ).toBeNull();
  });

  it('cache fresco só dentro do TTL e cobrindo a janela', () => {
    const agora = AGORA.getTime();
    const vinculo = {
      leitura_estado: 'ok',
      ocupado_lido_em: new Date(agora - 1000),
      ocupado_de: new Date('2026-03-01T00:00:00Z'),
      ocupado_ate: new Date('2026-03-10T00:00:00Z'),
    };
    const janela = { de: new Date('2026-03-02T00:00:00Z'), ate: new Date('2026-03-05T00:00:00Z') };

    expect(cacheFresco(/** @type {any} */ (vinculo), janela, agora)).toBe(true);

    expect(
      cacheFresco(
        /** @type {any} */ ({
          ...vinculo,
          ocupado_lido_em: new Date(agora - TEMPOS_DO_GOOGLE.CACHE_DE_OCUPADO_MS),
        }),
        janela,
        agora,
      ),
    ).toBe(false);

    expect(
      cacheFresco(
        /** @type {any} */ ({ ...vinculo, leitura_estado: 'google_indisponivel' }),
        janela,
        agora,
      ),
    ).toBe(false);

    expect(
      cacheFresco(
        /** @type {any} */ (vinculo),
        { ...janela, ate: new Date('2026-03-20T00:00:00Z') },
        agora,
      ),
    ).toBe(false);
  });
});

describe('sincronização de escrita', () => {
  it('id do evento: base32hex (a-v, 0-9), derivado da reserva', () => {
    const id = idDoEvento('A1B2C3D4-0000-4000-8000-0000000000FF');

    expect(id).toBe('reservaa1b2c3d40000400080000000000000ff');
    expect(id).toMatch(/^[a-v0-9]{5,1024}$/u);
  });

  it('espera crescente com teto', () => {
    expect(esperaDaTentativa(1)).toBe(30_000);
    expect(esperaDaTentativa(2)).toBe(60_000);
    expect(esperaDaTentativa(3)).toBe(120_000);
    expect(esperaDaTentativa(30)).toBe(6 * 60 * 60_000);
  });

  it('só a confirmada com vínculo ativo tem destino', () => {
    const vinculo = { conexao_id: 'c', calendario_id: 'cal', conexao_estado: 'conectada' };

    expect(destinoDaReserva({ estado: 'confirmada' }, vinculo)).toEqual({
      destino: { conexaoId: 'c', calendarioId: 'cal' },
      bloqueado: false,
    });

    expect(destinoDaReserva({ estado: 'pendente_confirmacao' }, vinculo).destino).toBeNull();
    expect(destinoDaReserva({ estado: 'cancelada' }, vinculo).destino).toBeNull();
    expect(destinoDaReserva({ estado: 'confirmada' }, undefined).destino).toBeNull();

    expect(
      destinoDaReserva({ estado: 'confirmada' }, { ...vinculo, conexao_estado: 'reautorizar' }),
    ).toEqual({ destino: null, bloqueado: true });
  });

  it('o erro do Google não leva token nem corpo na mensagem', () => {
    const erro = new ErroDoGoogle('token_invalido', { status: 400, codigo: 'invalid_grant' });

    expect(erro.message).toBe('Google: token_invalido');
  });
});

describe('retorno do callback para o front', () => {
  it('conectado e erro com motivo; sem FRONTEND_URL, null', () => {
    const ambiente = { FRONTEND_URL: 'https://app.exemplo.com' };

    expect(enderecoDeRetorno({ ok: true }, ambiente)).toBe(
      'https://app.exemplo.com/configuracoes?google=conectado',
    );

    expect(enderecoDeRetorno({ ok: false, motivo: 'negado' }, ambiente)).toBe(
      'https://app.exemplo.com/configuracoes?google=erro&motivo=negado',
    );

    expect(enderecoDeRetorno({ ok: true }, {})).toBeNull();
  });
});
