import { randomBytes, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MODULES } from '#api/modules.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { registrarModulos } from '#core/registry/modules.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import { consultarHistoricoDaPessoa } from './services/historico-da-pessoa.service.js';

/**
 * Testes de banco do E04 (linha do tempo da pessoa): a ordem cronológica das fontes, o cursor que
 * atravessa as páginas sem repetir nem pular, o filtro por tipo, a visibilidade da conversa (o
 * operador não vê a de outro), o orçamento de funil oculto ao operador, a pessoa oculta (404) e o
 * isolamento de tenant. A linha devolvida traz só tipo, data, título e id de referência.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com `CRM_DB_TESTS=1`.
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 60_000;
const SUFIXO = 8;
const PAGINA_PEQUENA = 3;
const PAGINA_GRANDE = 50;
const TODAS_AS_LINHAS = 7;
const LINHAS_DO_OPERADOR = 4;
const CHAVES_DA_LINHA = ['data', 'referenciaId', 'tipo', 'titulo'];
const BYTES_DO_TELEFONE = 4;
const NUMERO_DO_ORCAMENTO_VISIVEL = 2;

rodar('Linha do tempo da pessoa (E04) no banco', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenants = { a: randomUUID(), b: randomUUID() };
  const usuarios = { dono: randomUUID(), op1: randomUUID(), op2: randomUUID() };
  const ids = {};

  /** @param {string} tenantId @param {string} sql @param {...unknown} params */
  const executar = (tenantId, sql, ...params) =>
    getTenantClient(tenantId, (tx) => tx.$queryRawUnsafe(sql, ...params));

  /** @param {string} tenantId @param {string} sql @param {...unknown} params */
  const primeiroId = async (tenantId, sql, ...params) =>
    (await executar(tenantId, `${sql} RETURNING id::text AS id`, ...params))[0].id;

  const ler = (papel, userId, pessoaId, consulta = {}) =>
    consultarHistoricoDaPessoa({ tenantId: tenants.a, userId, role: papel }, pessoaId, consulta);

  beforeAll(async () => {
    registrarModulos(MODULES);

    for (const [chave, tenantId] of Object.entries(tenants)) {
      await prisma.tenant.create({
        data: {
          id: tenantId,
          nome: `SMOKE historico ${chave}`,
          subdomain: `smoke-hist-${tenantId.slice(0, SUFIXO)}`,
        },
      });
    }

    await prisma.usuario.create({
      data: {
        id: usuarios.dono,
        tenantId: tenants.a,
        nome: 'Dono',
        email: `${usuarios.dono}@smoke.test`,
        role: ROLES.DONO,
        ativo: true,
      },
    });

    for (const [chave, nome] of [
      ['op1', 'Operador um'],
      ['op2', 'Operador dois'],
    ]) {
      await prisma.usuario.create({
        data: {
          id: usuarios[chave],
          tenantId: tenants.a,
          nome,
          email: `${usuarios[chave]}@smoke.test`,
          role: ROLES.OPERADOR,
          ativo: true,
        },
      });
    }

    ids.canal = await primeiroId(
      tenants.a,
      `INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id)
       VALUES ($1::uuid, 'whatsapp', 'Canal de teste', $2)`,
      tenants.a,
      randomUUID(),
    );

    const pessoa = await primeiroId(
      tenants.a,
      `INSERT INTO modulo_crm.leads (tenant_id, nome, telefone) VALUES ($1::uuid, 'Pessoa', $2)`,
      tenants.a,
      `11${randomBytes(BYTES_DO_TELEFONE).readUInt32BE(0)}`,
    );

    ids.pessoa = pessoa;

    ids.pessoaOculta = await primeiroId(
      tenants.a,
      `INSERT INTO modulo_crm.leads (tenant_id, nome, telefone) VALUES ($1::uuid, 'Só em funil oculto', $2)`,
      tenants.a,
      `12${randomBytes(BYTES_DO_TELEFONE).readUInt32BE(0)}`,
    );

    const funilVisivel = await primeiroId(
      tenants.a,
      `INSERT INTO modulo_crm.crm_pipeline (tenant_id, name, type, operator_visible)
       VALUES ($1::uuid, 'Vendas', 'sales', true)`,
      tenants.a,
    );
    const funilOculto = await primeiroId(
      tenants.a,
      `INSERT INTO modulo_crm.crm_pipeline (tenant_id, name, type, operator_visible)
       VALUES ($1::uuid, 'Diretoria', 'sales', false)`,
      tenants.a,
    );

    const negocio = (lead, pipeline) =>
      primeiroId(
        tenants.a,
        `INSERT INTO modulo_crm.crm_deal (tenant_id, lead_id, pipeline_id, status, status_category)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'novo', 'aberto')`,
        tenants.a,
        lead,
        pipeline,
      );

    const negocioVisivel = await negocio(pessoa, funilVisivel);
    const negocioOculto = await negocio(pessoa, funilOculto);

    await negocio(ids.pessoaOculta, funilOculto);

    const orcamento = (negocioId, numero, quando) =>
      executar(
        tenants.a,
        `INSERT INTO modulo_crm.crm_orcamento (tenant_id, deal_id, numero, validade, created_at)
         VALUES ($1::uuid, $2::uuid, $3, CURRENT_DATE + 30, $4::timestamptz)`,
        tenants.a,
        negocioId,
        numero,
        quando,
      );

    await orcamento(negocioOculto, 1, '2026-01-06T10:00:00Z');
    await orcamento(negocioVisivel, NUMERO_DO_ORCAMENTO_VISIVEL, '2026-01-07T10:00:00Z');

    const atividade = (titulo, quando) =>
      executar(
        tenants.a,
        `INSERT INTO modulo_crm.crm_activity (tenant_id, lead_id, tipo, titulo, created_at)
         VALUES ($1::uuid, $2::uuid, 'ligacao', $3, $4::timestamp)`,
        tenants.a,
        pessoa,
        titulo,
        quando,
      );

    await atividade('Retornar ligação', '2026-01-04 10:00:00');
    await atividade('Enviar proposta', '2026-01-05 10:00:00');

    const contatoNovo = () =>
      primeiroId(
        tenants.a,
        `INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo)
         VALUES ($1::uuid, $2::uuid, $3)`,
        tenants.a,
        ids.canal,
        randomUUID(),
      );

    const conversa = async (usuarioId, quando) =>
      primeiroId(
        tenants.a,
        `INSERT INTO modulo_atendimento.conversas (tenant_id, canal_id, contato_id, lead_id, usuario_atribuido_id, created_at)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::timestamp)`,
        tenants.a,
        ids.canal,
        await contatoNovo(),
        pessoa,
        usuarioId,
        quando,
      );

    ids.conversa1 = await conversa(usuarios.op1, '2026-01-01 10:00:00');
    ids.conversa2 = await conversa(usuarios.op2, '2026-01-02 10:00:00');

    await executar(
      tenants.a,
      `INSERT INTO modulo_atendimento.transbordos (tenant_id, conversa_id, gatilho, motivo, created_at)
       VALUES ($1::uuid, $2::uuid, 'pedido_do_cliente', 'pediu_humano', '2026-01-03T10:00:00Z'::timestamptz)`,
      tenants.a,
      ids.conversa1,
    );
  }, TIMEOUT_MS);

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: { in: Object.values(tenants) } } });
  }, TIMEOUT_MS);

  it('o dono vê as fontes em ordem, com página e cursor sem repetir nem pular', async () => {
    const primeira = await ler(ROLES.DONO, usuarios.dono, ids.pessoa, { limite: PAGINA_PEQUENA });

    expect(primeira.itens.map((item) => item.titulo)).toEqual([
      'Orçamento nº 2 (rascunho)',
      'Orçamento nº 1 (rascunho)',
      'Enviar proposta',
    ]);

    expect(primeira.proximoCursor).not.toBeNull();

    const segunda = await ler(ROLES.DONO, usuarios.dono, ids.pessoa, {
      limite: PAGINA_PEQUENA,
      cursor: primeira.proximoCursor,
    });
    const terceira = await ler(ROLES.DONO, usuarios.dono, ids.pessoa, {
      limite: PAGINA_PEQUENA,
      cursor: segunda.proximoCursor,
    });
    const todas = [...primeira.itens, ...segunda.itens, ...terceira.itens];

    expect(todas).toHaveLength(TODAS_AS_LINHAS);
    expect(new Set(todas.map((item) => item.referenciaId)).size).toBe(TODAS_AS_LINHAS);
    expect(terceira.proximoCursor).toBeNull();

    const tudo = await ler(ROLES.DONO, usuarios.dono, ids.pessoa, { limite: PAGINA_GRANDE });

    expect(todas.map((item) => item.referenciaId)).toEqual(
      tudo.itens.map((item) => item.referenciaId),
    );
  });

  it('a linha traz só tipo, data, título e id de referência', async () => {
    const { itens } = await ler(ROLES.DONO, usuarios.dono, ids.pessoa, { limite: PAGINA_GRANDE });

    for (const item of itens) {
      expect(Object.keys(item).sort()).toEqual(CHAVES_DA_LINHA);
    }

    expect(itens.find((item) => item.tipo === 'transbordo').titulo).toBe(
      'Transbordo para a equipe',
    );
  });

  it('filtro por tipo: só o tipo pedido; cursor de outro filtro é recusado (400)', async () => {
    const atividades = await ler(ROLES.DONO, usuarios.dono, ids.pessoa, {
      tipo: 'atividade',
      limite: 1,
    });

    expect(atividades.itens.every((item) => item.tipo === 'atividade')).toBe(true);
    expect(atividades.proximoCursor).not.toBeNull();

    await expect(
      ler(ROLES.DONO, usuarios.dono, ids.pessoa, {
        tipo: 'orcamento',
        cursor: atividades.proximoCursor,
      }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.BAD_REQUEST });
  });

  it('operador: vê só as conversas dele ou sem dono, e não o orçamento de funil oculto', async () => {
    const { itens } = await ler(ROLES.OPERADOR, usuarios.op2, ids.pessoa, {
      limite: PAGINA_GRANDE,
    });

    expect(itens).toHaveLength(LINHAS_DO_OPERADOR);
    expect(itens.some((item) => item.referenciaId === ids.conversa1)).toBe(false);
    expect(itens.some((item) => item.titulo === 'Orçamento nº 1 (rascunho)')).toBe(false);
    expect(itens.some((item) => item.referenciaId === ids.conversa2)).toBe(true);
  });

  it('pessoa só em funil oculto: operador recebe 404; o dono enxerga', async () => {
    await expect(
      ler(ROLES.OPERADOR, usuarios.op2, ids.pessoaOculta, { limite: PAGINA_PEQUENA }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });

    const dono = await ler(ROLES.DONO, usuarios.dono, ids.pessoaOculta, {
      limite: PAGINA_PEQUENA,
    });

    expect(Array.isArray(dono.itens)).toBe(true);
  });

  it('pessoa de outro tenant (ou inexistente): 404', async () => {
    await expect(
      consultarHistoricoDaPessoa(
        { tenantId: tenants.b, userId: usuarios.dono, role: ROLES.DONO },
        ids.pessoa,
        { limite: PAGINA_PEQUENA },
      ),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });
  });
});
