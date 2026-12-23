/**
 * @file Redação e monitoramento: nada pessoal ou secreto sai no log nem no evento enviado.
 */
import { createServer } from 'node:http';
import { performance } from 'node:perf_hooks';
import { Writable } from 'node:stream';

import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { opcoesDeLogSeguras } from './logger.js';
import { capturarErro, encerrarMonitoramento, iniciarMonitoramento } from './monitoramento.js';
import { protegerConsole, relatarFalha } from './processo.js';
import { redigirErro, redigirTexto, redigirValor, textoDoErro } from './redacao.js';

const UUID = '0b6f1d2e-1111-4222-8333-123456789012';
const TELEFONE_EM_NUMERO = 11_987_654_321;
const TOKENS = 12;
const TAMANHO_ENORME = 1_000_000;
const LIMITE_MS = 1_000;
const OK = 200;
const ERRO_E_CAUSA = 2;
const PRISMA = `
Invalid \`prisma.lead.create()\` invocation in
/app/src/x.js:10:5

  data: {
    nome: "Maria Souza",
    observacao: "texto da conversa"
  }

Unique constraint failed on the fields: (\`email\`)`;

/** Erro com tudo que não pode vazar. */
function erroPerigoso() {
  const erro = new Error('Falha com maria@exemplo.com, telefone +55 11 98765-4321', {
    cause: new Error(PRISMA),
  });

  return Object.assign(erro, {
    code: 'E_TESTE',
    command: { name: 'set', args: ['segredo-do-redis'] },
    headers: { authorization: 'Bearer abc.def' },
  });
}

const PROIBIDOS = /maria|98765|Souza|texto da conversa|segredo-do-redis|abc\.def/i;

afterEach(async () => {
  await encerrarMonitoramento();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('redigirTexto', () => {
  it.each([
    ['ana.lima+x@exemplo.com.br'],
    ['ana%40exemplo.com'],
    ['+5511987654321'],
    ['%2B5511987654321'],
    ['5511987654321'],
    ['(11) 98765-4321'],
    ['11 3456-7890'],
    ['123.456.789-09'],
    ['11.222.333/0001-81'],
    ['11222333000181'],
    ['wamid.HBgNNTUxMTk4NzY1NDMyMRUCABIYFDNB'],
    ['eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.assinatura'],
    ['EAAGm0PX4ZCpsBAKZCZBexemploexemplo'],
  ])('some com %s', (dado) => {
    expect(redigirTexto(`antes ${dado} depois`)).toBe('antes [oculto] depois');
  });

  it('some com token em URL, cabeçalho e conexão', () => {
    expect(redigirTexto('GET /public/agendar/AbC-123/horarios')).toBe(
      'GET /public/agendar/[oculto]',
    );

    expect(redigirTexto('/webhooks/x?hub.verify_token=abc&hub.mode=subscribe')).toBe(
      '/webhooks/x?hub.verify_token=[oculto]&hub.mode=subscribe',
    );

    expect(redigirTexto('/crm/oportunidades?filtros=%7B%22busca%22%3A%22Ana%22%7D&pagina=2')).toBe(
      '/crm/oportunidades?filtros=[oculto]&pagina=2',
    );

    expect(redigirTexto('Authorization: Bearer abc.def-1')).toBe('Authorization: Bearer [oculto]');
    expect(redigirTexto('redis://:senha@redis:6379')).toBe('redis://[oculto]@redis:6379');
  });

  it('some com os valores que Prisma e Postgres põem na mensagem', () => {
    expect(redigirTexto(PRISMA).trim()).toBe(
      'Chamada do Prisma falhou: Unique constraint failed on the fields: (`email`)',
    );

    expect(redigirTexto('Key (nome)=(Maria (filha)) already exists.')).toBe(
      'Key (nome)=([oculto]) already exists.',
    );

    expect(redigirTexto('Failing row contains (1, Maria, oi).')).toBe(
      'Failing row contains ([oculto]).',
    );

    expect(redigirTexto('invalid input syntax for type uuid: "Maria"')).toBe(
      'invalid input syntax for type uuid: [oculto]',
    );
  });

  it('mantém o que serve para investigar', () => {
    const util = `[crm] tenant ${UUID} falhou (P2002), tentativa 3, waba=102290129340398, 2026-12-22T10:00:00.000Z`;

    expect(redigirTexto(util)).toBe(util);
  });

  it('texto enorme não prende o processo', () => {
    const inicio = performance.now();

    redigirTexto('a'.repeat(TAMANHO_ENORME));
    redigirTexto('1'.repeat(TAMANHO_ENORME));
    redigirTexto('Key (a)=('.repeat(TAMANHO_ENORME));
    expect(performance.now() - inicio).toBeLessThan(LIMITE_MS);
  });
});

describe('redigirValor e redigirErro', () => {
  it('esconde pelo nome do campo, em qualquer nível, sem perder contagens', () => {
    const circular = { id: UUID };

    circular.eu = circular;

    expect(
      redigirValor({
        nome: 'Maria',
        telefone: TELEFONE_EM_NUMERO,
        dados: [{ conteudo: 'oi', accessToken: 'x', tokensEntrada: TOKENS }],
        headers: { cookie: 'a=b' },
        id: UUID,
      }),
    ).toEqual({
      nome: '[oculto]',
      telefone: '[oculto]',
      dados: [{ conteudo: '[oculto]', accessToken: '[oculto]', tokensEntrada: TOKENS }],
      headers: '[oculto]',
      id: UUID,
    });

    expect(() => JSON.stringify(redigirValor(circular))).not.toThrow();
  });

  it('do erro ficam tipo, código, pilha e causa', () => {
    const redigido = redigirErro(erroPerigoso());

    expect(redigido).toMatchObject({ type: 'Error', code: 'E_TESTE' });
    expect(redigido.stack).toMatch(/observabilidade\.test\.js/);
    expect(JSON.stringify(redigido)).not.toMatch(PROIBIDOS);
    expect(textoDoErro(erroPerigoso())).toMatch(/Causa: .*Unique constraint/s);
    expect(textoDoErro(erroPerigoso())).not.toMatch(PROIBIDOS);
  });
});

describe('log da API', () => {
  it('sai redigido no objeto, no texto e no erro, também no log da requisição', async () => {
    const linhas = [];
    const stream = new Writable({
      write(pedaco, _codificacao, pronto) {
        linhas.push(String(pedaco));
        pronto();
      },
    });
    const app = Fastify({ logger: opcoesDeLogSeguras({ stream }) });

    app.get('/x', async (req) => {
      req.log.error(erroPerigoso());
      req.log.error({ err: erroPerigoso(), email: 'maria@exemplo.com', id: UUID }, 'com objeto');
      req.log.warn('ligar para %s', '11987654321');

      return {};
    });

    await app.inject('/x');
    await app.close();

    const tudo = linhas.join('');
    const registros = linhas.map((linha) => JSON.parse(linha));

    expect(tudo).not.toMatch(PROIBIDOS);

    expect(registros.find(({ msg }) => msg === 'com objeto')).toMatchObject({
      id: UUID,
      email: '[oculto]',
      err: { type: 'Error', code: 'E_TESTE' },
    });

    expect(registros.some(({ msg }) => msg === 'ligar para [oculto]')).toBe(true);
    expect(registros.some(({ res }) => res?.statusCode === OK)).toBe(true);
  });
});

describe('monitoramento', () => {
  /** Sentry falso: guarda os envelopes recebidos. */
  async function servidorFalso() {
    const recebidos = [];
    const servidor = createServer((req, res) => {
      let corpo = '';

      req.on('data', (parte) => (corpo += parte));

      req.on('end', () => {
        recebidos.push(corpo);
        res.end('{}');
      });
    });

    await new Promise((pronto) => servidor.listen(0, '127.0.0.1', () => pronto()));

    const { port } = /** @type {import('node:net').AddressInfo} */ (servidor.address());

    return { recebidos, servidor, dsn: `http://chave@127.0.0.1:${port}/1` };
  }

  it('sem DSN não liga nem chama a rede', async () => {
    const rede = vi.fn();

    vi.stubGlobal('fetch', rede);
    expect(await iniciarMonitoramento({ servico: 'api' })).toBe(false);
    capturarErro(new Error('x'));
    expect(rede).not.toHaveBeenCalled();
  });

  it('manda o erro redigido, uma vez por minuto, sem dado pessoal', async () => {
    const { recebidos, servidor, dsn } = await servidorFalso();

    try {
      await iniciarMonitoramento({ dsn, ambiente: 'test', servico: 'worker-agenda' });
      vi.spyOn(console, 'error').mockImplementation(() => {});
      relatarFalha(`[agenda] job 1 de ${UUID} falhou: E_TESTE`, erroPerigoso());
      relatarFalha(`[agenda] job 2 de ${UUID} falhou: E_TESTE`, erroPerigoso());
      await encerrarMonitoramento();
    } finally {
      servidor.close();
    }

    expect(recebidos).toHaveLength(1);
    expect(recebidos[0]).not.toMatch(PROIBIDOS);

    const linhas = recebidos[0]
      .trim()
      .split('\n')
      .map((linha) => JSON.parse(linha));
    const evento = linhas.at(-1);

    expect(evento.exception.values).toHaveLength(ERRO_E_CAUSA);
    expect(evento.exception.values.at(-1).stacktrace.frames.at(-1).function).toBe('erroPerigoso');
    expect(evento).toMatchObject({ environment: 'test', tags: { servico: 'worker-agenda' } });

    for (const campo of ['request', 'user', 'server_name', 'breadcrumbs', 'contexts', 'extra']) {
      expect(evento).not.toHaveProperty(campo);
    }

    expect(evento.sdk?.settings?.infer_ip ?? 'never').toBe('never');
  });

  it('console.error do processo sai redigido e é enviado', async () => {
    const { recebidos, servidor, dsn } = await servidorFalso();
    const erro = vi.fn();

    vi.stubGlobal('console', { ...console, error: erro });

    try {
      protegerConsole();
      await iniciarMonitoramento({ dsn, servico: 'worker-crm' });
      console.error('[crm-import] job falhou:', erroPerigoso());
      await encerrarMonitoramento();
    } finally {
      servidor.close();
    }

    expect(erro).toHaveBeenCalledOnce();
    expect(JSON.stringify(erro.mock.calls)).not.toMatch(PROIBIDOS);
    expect(recebidos).toHaveLength(1);
    expect(recebidos[0]).toContain('[crm-import] job falhou:');
    expect(recebidos[0]).not.toMatch(PROIBIDOS);
  });
});
