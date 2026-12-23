import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { criarNotificacoes } from '#core/notificacoes/notificacoes.js';

import { MODULO_ATENDIMENTO } from './constants.js';

/**
 * Migration 0221 contra o Postgres: tira o que a anonimização antiga deixou (id da Meta, trecho da
 * nota no sino) só de quem já foi apagado. Executa o próprio SQL da migration.
 *
 * GRAVA no banco de `DATABASE_URL`, em todos os tenants dele: só roda com `CRM_DB_TESTS=1`, num banco
 * descartável.
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 60_000;
const TAMANHO_SUFIXO = 8;
const NOTA = 5;
const SQL = readFileSync(
  new URL(
    '../../../../prisma/migrations/0221_atendimento_residuos_de_titulares/migration.sql',
    import.meta.url,
  ),
  'utf8',
);

rodar('migration 0221: resíduos de titulares (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenants = [randomUUID(), randomUUID()];
  const [tenantId] = tenants;
  /** @type {Record<string, { conversaId: string, mensagemId: string }>} */
  const casos = {};

  /** Conversa com uma mensagem, a pesquisa respondida e um aviso, como o código antigo deixava. */
  const criar = async ({
    tenant = tenantId,
    pessoaApagada = false,
    contatoMarcado = false,
    marcada = false,
    mensagemDepois = false,
    conteudo = null,
  }) => {
    const usuarioId = randomUUID();

    await prisma.usuario.create({
      data: {
        id: usuarioId,
        tenantId: tenant,
        nome: 'Bia',
        email: `${usuarioId}@smoke.test`,
        role: 'DONO',
      },
    });

    const [{ id: canalId }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id)
      VALUES (${tenant}::uuid, 'whatsapp', 'Canal', ${`smoke-${randomUUID()}`}) RETURNING id::text
    `;
    const [{ id: leadId }] = await prisma.$queryRaw`
      INSERT INTO modulo_crm.leads (tenant_id, nome, telefone, anonimizado_em)
      VALUES (${tenant}::uuid, 'Ana SMOKE', '5511988886666',
        CASE WHEN ${pessoaApagada} THEN now() AT TIME ZONE 'UTC' END)
      RETURNING id::text
    `;
    const contatoId = randomUUID();

    await prisma.$executeRaw`
      INSERT INTO modulo_atendimento.contatos_canal
        (id, tenant_id, canal_id, identificador_externo, lead_id)
      VALUES (${contatoId}::uuid, ${tenant}::uuid, ${canalId}::uuid,
        ${contatoMarcado ? `anonimizado:${contatoId}` : `smoke-${contatoId}`}, ${leadId}::uuid)
    `;

    const [{ id: conversaId }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.conversas
        (tenant_id, canal_id, contato_id, anonimizada_em, ultima_mensagem_em)
      VALUES (${tenant}::uuid, ${canalId}::uuid, ${contatoId}::uuid,
        CASE WHEN ${marcada} THEN now() END,
        (now() AT TIME ZONE 'UTC')
          + CASE WHEN ${mensagemDepois} THEN interval '1 hour' ELSE interval '-1 hour' END)
      RETURNING id::text
    `;
    const [{ id: mensagemId }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.mensagens
        (tenant_id, conversa_id, canal_id, direcao, tipo, conteudo, external_id)
      VALUES (${tenant}::uuid, ${conversaId}::uuid, ${canalId}::uuid, 'entrada', 'texto',
        ${conteudo}, ${`wamid.${randomUUID()}`})
      RETURNING id::text
    `;

    await prisma.$executeRaw`
      INSERT INTO modulo_atendimento.pesquisas_de_satisfacao
        (tenant_id, conversa_id, contato_id, situacao, nota, enviada_em, respondida_em, fechada_em,
         resposta_external_id)
      VALUES (${tenant}::uuid, ${conversaId}::uuid, ${contatoId}::uuid, 'respondida',
        ${NOTA}::smallint, now(), now(), now(), 'wamid.pesquisa')
    `;

    await criarNotificacoes(tenant, [
      {
        usuarioId,
        modulo: MODULO_ATENDIMENTO,
        tipo: 'mencao_na_nota',
        titulo: 'Aviso',
        corpo: 'a Ana mora na rua X',
        dados: { conversaId, itens: [{ valor: '1' }] },
        chaveDedup: conversaId,
      },
    ]);

    return { conversaId, mensagemId };
  };

  const estado = async ({ conversaId, mensagemId }) => {
    const [linha] = await prisma.$queryRaw`
      SELECT
        m.external_id IS NOT NULL AS "idDaMeta",
        m.conteudo,
        p.resposta_external_id IS NOT NULL AS "idDaPesquisa",
        n.corpo IS NOT NULL AS "corpo",
        n.dados ? 'itens' AS "itens",
        n.titulo
      FROM modulo_atendimento.mensagens m
      JOIN modulo_atendimento.pesquisas_de_satisfacao p ON p.conversa_id = m.conversa_id
      JOIN public.notificacoes n ON n.chave_dedup = m.conversa_id::text
      WHERE m.id = ${mensagemId}::uuid AND m.conversa_id = ${conversaId}::uuid
    `;

    return linha;
  };

  const LIMPO = {
    idDaMeta: false,
    conteudo: null,
    idDaPesquisa: false,
    corpo: false,
    itens: false,
    titulo: 'Aviso',
  };
  const INTACTO = {
    idDaMeta: true,
    conteudo: null,
    idDaPesquisa: true,
    corpo: true,
    itens: true,
    titulo: 'Aviso',
  };

  beforeAll(async () => {
    for (const id of tenants) {
      await prisma.tenant.create({
        data: {
          id,
          nome: 'SMOKE residuos',
          subdomain: `smoke-res-${id.slice(0, TAMANHO_SUFIXO)}`,
        },
      });
    }

    casos.pessoaApagada = await criar({ pessoaApagada: true });
    casos.contatoMarcado = await criar({ contatoMarcado: true });
    casos.conversaMarcada = await criar({ marcada: true });
    casos.outroTenant = await criar({ tenant: tenants[1], pessoaApagada: true });
    casos.viva = await criar({ conteudo: 'oi' });
    // Figurinha ou reação de quem não foi apagado: sem conteúdo, e o id fica.
    casos.vivaSemConteudo = await criar({});
    casos.voltouAFalar = await criar({ marcada: true, mensagemDepois: true });
  });

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: { in: tenants } } });
    await encerrarCache();
  });

  const conferir = async () => {
    for (const nome of ['pessoaApagada', 'contatoMarcado', 'conversaMarcada', 'outroTenant']) {
      expect(await estado(casos[nome]), nome).toEqual(LIMPO);
    }

    for (const nome of ['vivaSemConteudo', 'voltouAFalar']) {
      expect(await estado(casos[nome]), nome).toEqual(INTACTO);
    }

    expect(await estado(casos.viva)).toEqual({ ...INTACTO, conteudo: 'oi' });
  };

  it('com a RLS valendo para quem executa, limpa todos os tenants (desfeito em seguida)', async () => {
    const desfazer = new Error('desfazer');

    await expect(
      prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe('GRANT SELECT ON public.tenants TO app_tenant');
        await tx.$executeRawUnsafe('SET LOCAL ROLE app_tenant');
        await tx.$executeRawUnsafe(SQL);
        await tx.$executeRawUnsafe('RESET ROLE');

        const [{ sobraram }] = await tx.$queryRaw`
          SELECT count(external_id)::int AS sobraram FROM modulo_atendimento.mensagens
          WHERE id = ANY (${[casos.pessoaApagada.mensagemId, casos.outroTenant.mensagemId]}::uuid[])
        `;

        expect(sobraram).toBe(0);

        throw desfazer;
      }),
    ).rejects.toBe(desfazer);
  });

  it('limpa só quem já foi apagado; de novo, nada muda', async () => {
    for (const [nome, caso] of Object.entries(casos)) {
      expect(await estado(caso), nome).toMatchObject({ idDaMeta: true, corpo: true });
    }

    await prisma.$executeRawUnsafe(SQL);
    await conferir();
    await prisma.$executeRawUnsafe(SQL);
    await conferir();
  });
});
