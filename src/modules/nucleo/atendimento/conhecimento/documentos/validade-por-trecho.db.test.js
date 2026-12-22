/**
 * @file Aceite do S3-F07 no Postgres: a validade por trecho tira o trecho da busca, a trilha é
 * paginada sem pular linhas e um tenant não vê nem altera os trechos e a trilha do outro (RLS).
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com `CRM_DB_TESTS=1`.
 */
import { randomBytes, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { buscarCandidatos } from '#modules/nucleo/atendimento/conhecimento/busca-hibrida/adapters/busca-hibrida.repository.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { PAGINA_DA_TRILHA } from './constants.js';
import {
  editarValidadeDoTrecho,
  listarAuditoriaDosDocumentos,
  listarTrechosDoDocumento,
} from './services/trechos.service.js';
import { vetorFalso } from './testing/embeddings-falso.js';

vi.mock('#modules/nucleo/atendimento/conhecimento/busca-hibrida/busca-hibrida.publico.js', () => ({
  invalidarConhecimentoDoTenant: vi.fn(async () => {}),
}));

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 60_000;
const SUFIXO = 8;
const BYTES_DO_HASH = 32;
const LINHAS_EXTRAS = 45;
const LIMITE_DA_BUSCA = 10;
const EF_SEARCH = 40;

rodar('Validade por trecho e trilha (S3-F07) no banco', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenants = { a: randomUUID(), b: randomUUID() };
  const documentoId = randomUUID();
  const trechos = [randomUUID(), randomUUID()];

  const buscar = async () => {
    const { porTexto } = await buscarCandidatos(tenants.a, {
      vetor: null,
      consulta: 'promocao',
      limite: LIMITE_DA_BUSCA,
      efSearch: EF_SEARCH,
      agora: new Date(),
    });

    return porTexto.map((linha) => linha.trechoId).sort();
  };

  beforeAll(async () => {
    for (const [chave, tenantId] of Object.entries(tenants)) {
      await prisma.tenant.create({
        data: {
          id: tenantId,
          nome: `SMOKE trechos ${chave}`,
          subdomain: `smoke-tre-${tenantId.slice(0, SUFIXO)}`,
        },
      });
    }

    await getTenantClient(tenants.a, async (tx) => {
      await tx.$executeRawUnsafe(
        `INSERT INTO modulo_atendimento.documentos_conhecimento
           (id, tenant_id, nome, tipo, tamanho_bytes, hash_sha256, estado)
         VALUES ($1::uuid, $2::uuid, 'Promos.txt', 'txt', 120, $3, 'pronto')`,
        documentoId,
        tenants.a,
        randomBytes(BYTES_DO_HASH).toString('hex'),
      );

      for (const [posicao, id] of trechos.entries()) {
        const texto = `promocao numero ${posicao}`;

        await tx.$executeRawUnsafe(
          `INSERT INTO modulo_atendimento.trechos_conhecimento
             (id, tenant_id, documento_id, posicao, texto, tokens, embedding)
           VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, 5, $6::vector)`,
          id,
          tenants.a,
          documentoId,
          posicao,
          texto,
          `[${vetorFalso(texto).join(',')}]`,
        );
      }
    });
  }, TIMEOUT_MS);

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: { in: Object.values(tenants) } } });
  }, TIMEOUT_MS);

  it('trecho vencido sai da busca e volta quando a validade é retirada', async () => {
    expect(await buscar()).toEqual([...trechos].sort());

    const vencido = await editarValidadeDoTrecho(tenants.a, null, {
      documentoId,
      trechoId: trechos[0],
      validoAte: '2020-01-01',
    });

    expect(vencido).toMatchObject({ validoAte: '2020-01-01', situacao: 'vencido' });
    expect(await buscar()).toEqual([trechos[1]]);

    await editarValidadeDoTrecho(tenants.a, null, {
      documentoId,
      trechoId: trechos[0],
      validoAte: null,
    });

    expect(await buscar()).toEqual([...trechos].sort());

    const { itens } = await listarAuditoriaDosDocumentos(tenants.a);

    expect(itens.map((item) => [item.trechoId, item.posicaoDoTrecho, item.depois])).toEqual([
      [trechos[0], 0, null],
      [trechos[0], 0, '2020-01-01'],
    ]);
  });

  it('a trilha pagina sem pular nem repetir, mesmo com o mesmo instante', async () => {
    // Uma transação só: todas as linhas têm o mesmo `created_at`.
    await getTenantClient(tenants.a, (tx) =>
      tx.$executeRawUnsafe(
        `INSERT INTO modulo_atendimento.documentos_conhecimento_auditoria
           (tenant_id, documento_id, nome, campo, depois)
         SELECT $1::uuid, $2::uuid, 'Promos.txt', 'categoria', 'faq' FROM generate_series(1, $3::int)`,
        tenants.a,
        documentoId,
        LINHAS_EXTRAS,
      ),
    );

    const primeira = await listarAuditoriaDosDocumentos(tenants.a);
    const segunda = await listarAuditoriaDosDocumentos(tenants.a, {
      cursor: primeira.proximoCursor,
    });
    const ids = [...primeira.itens, ...segunda.itens].map((item) => item.id);

    expect(primeira.itens).toHaveLength(PAGINA_DA_TRILHA);
    expect(segunda.proximoCursor).toBeNull();
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(LINHAS_EXTRAS + trechos.length);
  });

  it('cursor inválido é 400', async () => {
    await expect(listarAuditoriaDosDocumentos(tenants.a, { cursor: 'abc' })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
    });
  });

  it('outro tenant não vê trechos nem trilha, e não altera', async () => {
    const naoAchou = { statusCode: HTTP_STATUS.NOT_FOUND };

    await expect(listarTrechosDoDocumento(tenants.b, documentoId)).rejects.toMatchObject(naoAchou);

    await expect(
      editarValidadeDoTrecho(tenants.b, null, {
        documentoId,
        trechoId: trechos[0],
        validoAte: '2020-01-01',
      }),
    ).rejects.toMatchObject(naoAchou);

    expect((await listarAuditoriaDosDocumentos(tenants.b)).itens).toEqual([]);

    expect((await listarTrechosDoDocumento(tenants.a, documentoId)).itens).toHaveLength(
      trechos.length,
    );
  });
});
