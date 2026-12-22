/**
 * @file Testes de banco da consulta à base (S3-D06): só o tenant e só documento vigente, custo em
 * `uso_ia`, sem fonte não há resposta, limite de pedidos e conversa invisível é 404. O provedor de
 * IA é dublê: nenhuma chamada de rede.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com `CRM_DB_TESTS=1`.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { encerrarCache } from '#core/cache/cache.js';
import { encerrarContadores } from '#core/cache/contador-janela.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { invalidarFeatures } from '#core/tenant/feature-flags.js';
import { invalidarAcessoModulo } from '#core/tenant/module-access.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import { chamarIA } from '../adapters/ia-openai-compat.provider.js';
import { ATENDIMENTO_FEATURES, MODULO_ATENDIMENTO } from '../constants.js';
import { consultarBase } from './services/consulta.service.js';

vi.mock('../adapters/ia-openai-compat.provider.js', async (importOriginal) => ({
  ...(await importOriginal()),
  chamarIA: vi.fn(),
  gerarEmbeddings: vi.fn(async () => {
    throw new Error('sem embeddings no teste');
  }),
}));

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const SUFIXO = 8;
const AMBIENTE = {
  IA_BASE_URL: 'https://ia.teste.invalid/v1',
  IA_API_KEY: 'chave-de-teste',
  IA_MODELO: 'gpt-4o-mini',
};
const DIMENSOES = 1536;
const VETOR = `[${Array(DIMENSOES).fill('0.1').join(',')}]`;
const METADES_DO_HASH = 2;
const TOKENS_ENTRADA = 500;
const TOKENS_SAIDA = 40;
const MAXIMO_POR_MINUTO = 10;
const PERGUNTA = 'Qual o prazo da garantia?';

rodar('Consulta à base no banco (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const A = { id: randomUUID(), dono: randomUUID(), op: randomUUID(), outro: randomUUID() };
  const B = { id: randomUUID(), dono: randomUUID() };
  const original = {};
  const conversas = {};
  const ids = {};

  const documento = async (t, chave, texto, validoAte = null) => {
    const [{ id }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.documentos_conhecimento
        (tenant_id, nome, tipo, tamanho_bytes, hash_sha256, estado, valido_ate)
      VALUES (${t.id}::uuid, ${chave}, 'txt', 100, ${randomUUID().replaceAll('-', '').repeat(METADES_DO_HASH)},
              'pronto', ${validoAte}::timestamptz)
      RETURNING id::text
    `;

    const [{ id: trecho }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.trechos_conhecimento
        (tenant_id, documento_id, posicao, texto, tokens, embedding)
      VALUES (${t.id}::uuid, ${id}::uuid, 0, ${texto}, 20, ${VETOR}::vector)
      RETURNING id::text
    `;

    return `${id}#${trecho}`;
  };

  const criarTenant = async (t) => {
    await prisma.tenant.create({
      data: { id: t.id, nome: 'SMOKE consulta', subdomain: `smoke-con-${t.id.slice(0, SUFIXO)}` },
    });

    await prisma.tenantModule.create({ data: { tenantId: t.id, moduleKey: MODULO_ATENDIMENTO } });

    for (const featureKey of [ATENDIMENTO_FEATURES.INBOX, ATENDIMENTO_FEATURES.IA]) {
      await prisma.tenantModuleFeature.create({
        data: { tenantId: t.id, moduleKey: MODULO_ATENDIMENTO, featureKey },
      });
    }

    await invalidarFeatures(t.id);
    await invalidarAcessoModulo(t.id);

    await prisma.$executeRaw`
      INSERT INTO modulo_atendimento.config_ia (tenant_id, teto_mensal_centavos)
      VALUES (${t.id}::uuid, 100000)
    `;

    for (const [chave, id] of Object.entries(t).filter(([chave]) => chave !== 'id')) {
      await prisma.usuario.create({
        data: {
          id,
          tenantId: t.id,
          nome: chave,
          email: `${id}@smoke.test`,
          senhaHash: 'test',
          role: chave === 'dono' ? ROLES.DONO : ROLES.OPERADOR,
          ativo: true,
        },
      });
    }

    const [{ id: canal }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
      VALUES (${t.id}::uuid, 'whatsapp', 'Canal', ${randomUUID()}, 'ativo')
      RETURNING id::text
    `;

    const [{ id: contato }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo)
      VALUES (${t.id}::uuid, ${canal}::uuid, ${randomUUID()})
      RETURNING id::text
    `;

    const [{ id }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.conversas (tenant_id, canal_id, contato_id, usuario_atribuido_id)
      VALUES (${t.id}::uuid, ${canal}::uuid, ${contato}::uuid, ${t.op ?? null}::uuid)
      RETURNING id::text
    `;

    return id;
  };

  const leitorA = () => ({ tenantId: A.id, userId: A.op, role: ROLES.OPERADOR });

  /** O modelo dublê cita todos os trechos que recebeu. */
  const citandoTudo = (resposta) => async (pedido) => ({
    texto: JSON.stringify({
      coberta: true,
      resposta,
      fontes: [...pedido.mensagens[0].content.matchAll(/fonte="([^"]+)"/gu)].map((m) => m[1]),
    }),
    tokensEntrada: TOKENS_ENTRADA,
    tokensSaida: TOKENS_SAIDA,
    tokensCache: 0,
    usageAusente: false,
  });

  beforeAll(async () => {
    for (const [chave, valor] of Object.entries(AMBIENTE)) {
      original[chave] = process.env[chave];
      process.env[chave] = valor;
    }

    conversas.a = await criarTenant(A);
    conversas.b = await criarTenant(B);
    ids.vigente = await documento(A, 'Garantia atual', 'O prazo da garantia é de 90 dias.');
    await documento(A, 'Garantia vencida', 'O prazo da garantia é de 30 dias.', new Date(0));
    await documento(B, 'Garantia do B', 'SEGREDO-B: o prazo da garantia é de 7 dias.');
  });

  beforeEach(async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(chamarIA).mockReset();
    await encerrarContadores();
    await prisma.$executeRaw`DELETE FROM modulo_atendimento.uso_ia WHERE tenant_id = ${A.id}::uuid`;
  });

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: { in: [A.id, B.id] } } });

    for (const [chave, valor] of Object.entries(original)) {
      if (valor === undefined) {
        delete process.env[chave];
      } else {
        process.env[chave] = valor;
      }
    }

    vi.restoreAllMocks();
    await encerrarCache();
  });

  it('responde com a fonte vigente do tenant e audita o uso', async () => {
    vi.mocked(chamarIA).mockImplementation(citandoTudo('A garantia é de 90 dias.'));

    const r = await consultarBase(leitorA(), conversas.a, PERGUNTA);

    expect(r).toMatchObject({ disponivel: true, resposta: 'A garantia é de 90 dias.' });
    expect(r.fonte.documentos.map((d) => d.titulo)).toEqual(['Garantia atual']);

    const prompt = JSON.stringify(vi.mocked(chamarIA).mock.calls[0][0].mensagens);

    expect(prompt).toContain(ids.vigente);
    expect(prompt).not.toContain('SEGREDO-B');
    expect(prompt).not.toContain('30 dias');

    const uso = await prisma.$queryRaw`
      SELECT modulo, conversa_id::text AS conversa FROM modulo_atendimento.uso_ia
      WHERE tenant_id = ${A.id}::uuid
    `;

    expect(uso).toEqual([{ modulo: 'atendimento.consulta_base', conversa: conversas.a }]);
  });

  it('sem trecho que case, não chama o modelo', async () => {
    const r = await consultarBase(leitorA(), conversas.a, 'Vocês vendem bicicletas elétricas?');

    expect(r).toEqual({ disponivel: false, motivo: 'base_nao_cobre' });
    expect(chamarIA).not.toHaveBeenCalled();
  });

  it('conversa de outro atendente ou de outro tenant é 404', async () => {
    for (const [leitor, conversa] of [
      [{ ...leitorA(), userId: A.outro }, conversas.a],
      [leitorA(), conversas.b],
    ]) {
      await expect(consultarBase(leitor, conversa, PERGUNTA)).rejects.toMatchObject({
        statusCode: HTTP_STATUS.NOT_FOUND,
      });
    }

    expect(chamarIA).not.toHaveBeenCalled();
  });

  it('a 11ª consulta no minuto é 429', async () => {
    vi.mocked(chamarIA).mockImplementation(citandoTudo('A garantia é de 90 dias.'));

    for (let i = 0; i < MAXIMO_POR_MINUTO; i += 1) {
      await consultarBase(leitorA(), conversas.a, PERGUNTA);
    }

    await expect(consultarBase(leitorA(), conversas.a, PERGUNTA)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.TOO_MANY_REQUESTS,
    });
  });
});
