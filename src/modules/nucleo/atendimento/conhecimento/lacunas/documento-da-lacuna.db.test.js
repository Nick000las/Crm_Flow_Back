/**
 * @file Aceite do S3-F08 (responder a pergunta com um documento) no Postgres: o TXT entra na base
 * com a validade, a pergunta é respondida, e a falha no documento a mantém aberta.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com `CRM_DB_TESTS=1`.
 */
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { configurarArmazenamento } from '#core/armazenamento/armazenamento.js';
import { criarProvedorFalso } from '#core/armazenamento/testing/s3-falso.js';
import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { enfileirarDocumento } from '#modules/nucleo/atendimento/conhecimento/documentos/adapters/fila-de-documentos.adapter.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { criarDocumentoDaLacuna, listarLacunas } from './services/lacunas.service.js';

vi.mock(
  '#modules/nucleo/atendimento/conhecimento/documentos/adapters/fila-de-documentos.adapter.js',
  () => ({ enfileirarDocumento: vi.fn(), encerrarFilaDeDocumentos: vi.fn() }),
);

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 60_000;
const SUFIXO = 8;

rodar('Documento a partir da pergunta sem resposta (S3-F08)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenants = { a: randomUUID(), b: randomUUID() };

  const novaLacuna = async (pergunta) => {
    const [linha] = await getTenantClient(tenants.a, (tx) =>
      tx.$queryRawUnsafe(
        `INSERT INTO modulo_atendimento.lacunas_de_conhecimento
           (tenant_id, pergunta, termos, primeira_em, ultima_em)
         VALUES ($1::uuid, $2, ARRAY[$2]::text[], now(), now()) RETURNING id::text`,
        tenants.a,
        pergunta,
      ),
    );

    return linha.id;
  };

  const abertas = async () => (await listarLacunas(tenants.a)).itens.map((item) => item.id);

  beforeAll(async () => {
    configurarArmazenamento({ provedor: criarProvedorFalso() });

    for (const [chave, tenantId] of Object.entries(tenants)) {
      await prisma.tenant.create({
        data: {
          id: tenantId,
          nome: `SMOKE lacuna ${chave}`,
          subdomain: `smoke-lac-${tenantId.slice(0, SUFIXO)}`,
        },
      });
    }
  }, TIMEOUT_MS);

  afterAll(async () => {
    configurarArmazenamento();
    await prisma.tenant.deleteMany({ where: { id: { in: Object.values(tenants) } } });
    await encerrarCache();
  }, TIMEOUT_MS);

  it('gera o TXT com a validade e marca a pergunta como respondida', async () => {
    const id = await novaLacuna('tem estacionamento');

    const resultado = await criarDocumentoDaLacuna(tenants.a, id, {
      titulo: 'Estacionamento',
      texto: 'Sim, temos estacionamento gratuito.',
      validoAte: '2099-01-31',
    });

    expect(resultado.documento).toMatchObject({
      nome: 'Estacionamento.txt',
      tipo: 'txt',
      estado: 'enviado',
      validoAte: '2099-01-31',
    });

    expect(resultado.lacuna).toEqual({ id, situacao: 'resolvida' });
    expect(await abertas()).not.toContain(id);
  });

  it('documento duplicado: 409 e a pergunta segue aberta', async () => {
    const id = await novaLacuna('tem wifi');
    const conteudo = { titulo: 'Wifi', texto: 'Temos wifi.' };
    const outra = await novaLacuna('qual a senha do wifi');

    await criarDocumentoDaLacuna(tenants.a, outra, conteudo);

    await expect(criarDocumentoDaLacuna(tenants.a, id, conteudo)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
    });

    expect(await abertas()).toContain(id);
  });

  it('sem fila para processar: o documento fica com erro e a pergunta aberta', async () => {
    const id = await novaLacuna('aceita cartao');

    vi.mocked(enfileirarDocumento).mockRejectedValueOnce(new Error('redis fora'));
    vi.spyOn(console, 'error').mockImplementationOnce(() => {});

    const resultado = await criarDocumentoDaLacuna(tenants.a, id, {
      titulo: 'Cartão',
      texto: 'Aceitamos cartão.',
    });

    expect(resultado.documento.estado).toBe('erro');
    expect(resultado.lacuna.situacao).toBe('aberta');
    expect(await abertas()).toContain(id);
  });

  it('pergunta de outro tenant é 404, sem criar documento', async () => {
    const id = await novaLacuna('abre domingo');

    await expect(
      criarDocumentoDaLacuna(tenants.b, id, { titulo: 'Domingo', texto: 'Não.' }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });
  });
});
