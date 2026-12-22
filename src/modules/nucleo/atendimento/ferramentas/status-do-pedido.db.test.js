import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MODULES } from '#api/modules.js';
import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { obterApiPublica, registrarModulos } from '#core/registry/modules.js';
import { invalidarAcessoModulo } from '#core/tenant/module-access.js';
import { buscarUsuarioBot, garantirUsuarioBot } from '#core/tenant/usuario-bot.js';
import { assertModule } from '#core/types/module.js';
import { ROLES } from '#shared/constants/index.js';

import { lerTelefoneDaConversa } from './adapters/ferramentas.repository.js';
import { obterFerramenta } from './catalogo.js';

/**
 * S3-D05 (CRM-09) contra o Postgres (migration 0214): o texto público sai só para o telefone da
 * própria pessoa, só quando os negócios abertos dão uma resposta, e nunca cruza tenant.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com
 * `CRM_DB_TESTS=1`. Exige as migrations até a 0214.
 */

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const WA_ID = '5511987654321';
const TEXTO = 'Seu pedido está em produção.';
const TAMANHO_SUFIXO = 8;
const LIMITE_ALEATORIO = 1_000_000_000;

rodar('Status do pedido no banco (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  let api;
  let pessoa = '';
  let conversa = '';
  let pipelineId = '';
  let etapas = [];

  const consultar = (telefone = `+${WA_ID}`, tenant = tenantA) =>
    api.statusPublicoDaPessoa(tenant, { pessoaId: pessoa, telefone });

  const textoDaEtapa = (key, texto) => prisma.$executeRaw`
    UPDATE modulo_crm.crm_option SET public_status_text = ${texto}
    WHERE tenant_id = ${tenantA}::uuid AND kind = 'status' AND pipeline_id = ${pipelineId}::uuid
      AND key = ${key}`;

  const negocio = async (key) => {
    const [{ id }] = await prisma.$queryRaw`
      INSERT INTO modulo_crm.crm_deal
        (tenant_id, lead_id, pipeline_id, title, status, status_category)
      VALUES (${tenantA}::uuid, ${pessoa}::uuid, ${pipelineId}::uuid, 'Interno: não mostrar', ${key},
              'aberto')
      RETURNING id::text`;

    return id;
  };

  beforeAll(async () => {
    registrarModulos(MODULES.map(assertModule));
    api = obterApiPublica('crm');

    for (const id of [tenantA, tenantB]) {
      await prisma.tenant.create({
        data: { id, nome: 'SMOKE status', subdomain: `smoke-sts-${id.slice(0, TAMANHO_SUFIXO)}` },
      });

      await prisma.tenantModule.createMany({
        data: ['crm', 'atendimento'].map((moduleKey) => ({ tenantId: id, moduleKey })),
      });

      await garantirUsuarioBot(id);
      await invalidarAcessoModulo(id);

      for (const modulo of MODULES) {
        if (modulo.key === 'crm') {
          await modulo.reconciliar?.(id);
        }
      }
    }

    const ator = {
      tenantId: tenantA,
      usuarioId: await buscarUsuarioBot(tenantA),
      papel: ROLES.BOT,
      origem: 'bot',
    };

    ({ pessoaId: pessoa } = await api.identificarOuCriarPessoa(ator, {
      canal: 'whatsapp',
      telefone: `+${WA_ID}`,
    }));

    await prisma.$executeRaw`DELETE FROM modulo_crm.crm_deal WHERE tenant_id = ${tenantA}::uuid`;

    [{ id: pipelineId }] = await prisma.$queryRaw`
      SELECT id::text FROM modulo_crm.crm_pipeline
      WHERE tenant_id = ${tenantA}::uuid AND type = 'sales' LIMIT 1`;

    etapas = (
      await prisma.$queryRaw`
        SELECT key FROM modulo_crm.crm_option
        WHERE tenant_id = ${tenantA}::uuid AND kind = 'status' AND category = 'aberto'
          AND pipeline_id = ${pipelineId}::uuid ORDER BY position`
    ).map((linha) => linha.key);

    const [{ id: canal }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
      VALUES (${tenantA}::uuid, 'whatsapp', 'Canal SMOKE', ${`96${randomInt(LIMITE_ALEATORIO)}`}, 'ativo')
      RETURNING id::text`;
    const [{ id: contato }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.contatos_canal
        (tenant_id, canal_id, identificador_externo, lead_id)
      VALUES (${tenantA}::uuid, ${canal}::uuid, ${WA_ID}, ${pessoa}::uuid) RETURNING id::text`;

    [{ id: conversa }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.conversas (tenant_id, canal_id, contato_id, lead_id)
      VALUES (${tenantA}::uuid, ${canal}::uuid, ${contato}::uuid, ${pessoa}::uuid)
      RETURNING id::text`;
  });

  afterAll(async () => {
    for (const id of [tenantA, tenantB]) {
      await prisma.$executeRaw`DELETE FROM modulo_crm.crm_deal WHERE tenant_id = ${id}::uuid`;
      await prisma.$executeRaw`DELETE FROM modulo_crm.leads WHERE tenant_id = ${id}::uuid`;
      await prisma.$executeRaw`DELETE FROM modulo_crm.crm_event WHERE tenant_id = ${id}::uuid`;
    }

    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
    await encerrarCache();
  });

  it('sem negócio aberto: nada a responder', async () => {
    expect(await consultar()).toEqual({ situacao: 'sem_negocio', texto: null });
  });

  it('nasce vazio: etapa sem texto não responde; com texto responde só o texto', async () => {
    await negocio(etapas[0]);

    expect(await consultar()).toEqual({ situacao: 'sem_texto', texto: null });

    await textoDaEtapa(etapas[0], TEXTO);

    expect(await consultar()).toEqual({ situacao: 'informado', texto: TEXTO });
  });

  it('a ferramenta lê o telefone da conversa e não vaza nada interno', async () => {
    const saida = await obterFerramenta('consultar_status_do_pedido').executar({
      tenantId: tenantA,
      conversaId: conversa,
      pessoaId: pessoa,
      entrada: {},
    });

    expect(saida).toMatchObject({ situacao: 'informado', texto: TEXTO });
    expect(JSON.stringify(saida)).not.toContain('Interno');
    expect(await lerTelefoneDaConversa(tenantB, conversa)).toBeNull();
  });

  it('outro telefone, sem telefone ou outro tenant: como se não houvesse negócio', async () => {
    const vazio = { situacao: 'sem_negocio', texto: null };

    expect(await consultar('+5511911112222')).toEqual(vazio);
    expect(await consultar(null)).toEqual(vazio);
    expect(await consultar(`+${WA_ID}`, tenantB)).toEqual(vazio);
    // Sem o 9º dígito (como o wa_id às vezes chega): é a mesma pessoa.
    expect((await consultar('+551187654321')).situacao).toBe('informado');
  });

  it('dois negócios: responde só se os dois dão o mesmo texto', async () => {
    const segundo = await negocio(etapas[1]);

    expect(await consultar()).toEqual({ situacao: 'varios_negocios', texto: null });

    await textoDaEtapa(etapas[1], 'Outra coisa.');
    expect((await consultar()).situacao).toBe('varios_negocios');

    await textoDaEtapa(etapas[1], TEXTO);
    expect(await consultar()).toEqual({ situacao: 'informado', texto: TEXTO });

    await prisma.$executeRaw`
      UPDATE modulo_crm.crm_deal SET archived_at = now() WHERE id = ${segundo}::uuid`;

    expect((await consultar()).situacao).toBe('informado');
  });

  it('o banco recusa texto em lista que não é etapa e a RLS esconde de outro tenant', async () => {
    await expect(
      prisma.$executeRaw`
        UPDATE modulo_crm.crm_option SET public_status_text = 'x'
        WHERE tenant_id = ${tenantA}::uuid AND kind <> 'status'`,
    ).rejects.toThrow(/chk_crm_option_texto_publico/u);

    const [{ total }] = await getTenantClient(
      tenantB,
      (tx) => tx.$queryRaw`
        SELECT count(*)::int AS total FROM modulo_crm.crm_option
        WHERE public_status_text = ${TEXTO}`,
    );

    expect(total).toBe(0);
  });
});
