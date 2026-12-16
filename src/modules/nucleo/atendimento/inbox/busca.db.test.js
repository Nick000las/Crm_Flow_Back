/**
 * @file Aceite da busca nas conversas (S2-G04) contra o Postgres: texto de mensagem (acento e caixa
 * ignorados, prefixo, transcrição de áudio), nome e telefone do contato, pessoa do CRM, etiqueta,
 * visibilidade do OPERADOR, paginação por cursor, isolamento entre tenants, índice GIN usado e
 * caracteres de operador/curinga digitados sem efeito.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com
 * `CRM_DB_TESTS=1`. Exige a migration 0197.
 */
import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { ROLES } from '#shared/constants/index.js';

import { listarConversas } from './services/inbox.service.js';

const crm = vi.hoisted(() => ({ pessoas: [] }));

vi.mock('#core/registry/modules.js', () => ({
  obterApiPublica: () => ({
    buscarPessoasParaVinculo: async () => ({ itens: crm.pessoas }),
  }),
}));

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const LIMITE_ALEATORIO = 1_000_000_000;
const PAGINA_PEQUENA = 2;
const MUITAS = 7;
const PAGINA_GRANDE = 50;

rodar('Busca nas conversas (S2-G04) no banco (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const donoA = randomUUID();
  const operador1 = randomUUID();
  const operador2 = randomUUID();
  const donoB = randomUUID();
  /** @type {Record<string, string>} */
  const conversas = {};
  let leadMaria = '';
  let etiquetaVip = '';
  let canalA = '';
  let canalB = '';

  const leitor = (tenantId, userId, role) => ({ tenantId, userId, role });
  const DONO_A = () => leitor(tenantA, donoA, ROLES.DONO);
  const OP1 = () => leitor(tenantA, operador1, ROLES.OPERADOR);

  /** Os ids encontrados, seguindo todas as páginas. */
  async function achar(quem, filtro) {
    const ids = [];
    let cursor;

    do {
      const pagina = await listarConversas(quem, {
        escopo: 'todas',
        limite: PAGINA_PEQUENA,
        ...filtro,
        cursor,
      });

      ids.push(...pagina.itens.map((item) => item.id));
      cursor = pagina.proximoCursor ?? undefined;
    } while (cursor);

    return ids;
  }

  async function criarConversa(tenantId, canalId, dados) {
    const { nome, telefone, ultima, responsavel = null, lead = null } = dados;
    const [contato] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo, nome_perfil)
      VALUES (${tenantId}::uuid, ${canalId}::uuid, ${telefone ?? `55119${randomInt(LIMITE_ALEATORIO)}`}, ${nome})
      RETURNING id::text
    `;
    const [conversa] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.conversas
        (tenant_id, canal_id, contato_id, usuario_atribuido_id, lead_id, status, ultima_mensagem_em)
      VALUES (${tenantId}::uuid, ${canalId}::uuid, ${contato.id}::uuid, ${responsavel}::uuid,
              ${lead}::uuid, 'aberta', ${ultima}::timestamp)
      RETURNING id::text
    `;

    return conversa.id;
  }

  async function mensagem(tenantId, canalId, conversaId, conteudo, em, extra = {}) {
    await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.mensagens
        (tenant_id, conversa_id, canal_id, direcao, tipo, conteudo, transcricao, created_at)
      VALUES (${tenantId}::uuid, ${conversaId}::uuid, ${canalId}::uuid, 'entrada',
              ${extra.tipo ?? 'texto'}, ${conteudo}, ${extra.transcricao ?? null}, ${em}::timestamp)
    `;
  }

  beforeAll(async () => {
    for (const [tenantId, nome] of [
      [tenantA, 'SMOKE busca A'],
      [tenantB, 'SMOKE busca B'],
    ]) {
      await prisma.tenant.create({
        data: { id: tenantId, nome, subdomain: `smoke-bus-${tenantId.slice(0, TAMANHO_SUFIXO)}` },
      });
    }

    for (const [id, tenantId, nome, role] of [
      [donoA, tenantA, 'Dona A', ROLES.DONO],
      [operador1, tenantA, 'Op Um', ROLES.OPERADOR],
      [operador2, tenantA, 'Op Dois', ROLES.OPERADOR],
      [donoB, tenantB, 'Dono B', ROLES.DONO],
    ]) {
      await prisma.usuario.create({
        data: { id, tenantId, nome, email: `${id}@smoke.test`, senhaHash: 'test', role },
      });
    }

    const canal = async (tenantId) =>
      (
        await prisma.$queryRaw`
          INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
          VALUES (${tenantId}::uuid, 'whatsapp', 'Canal SMOKE', ${`97${randomInt(LIMITE_ALEATORIO)}`}, 'ativo')
          RETURNING id::text
        `
      )[0].id;

    canalA = await canal(tenantA);
    canalB = await canal(tenantB);

    [{ id: leadMaria }] = await prisma.$queryRaw`
      INSERT INTO modulo_crm.leads (tenant_id, nome, email)
      VALUES (${tenantA}::uuid, 'Mariana Teixeira', 'mariana@smoke.test')
      RETURNING id::text
    `;

    // Horários distintos (mais recente primeiro): preco, audio, orcamento, nome, tel, pessoa, op2.
    conversas.preco = await criarConversa(tenantA, canalA, {
      nome: 'Cliente Um',
      ultima: '2026-12-06 12:00:00',
    });

    await mensagem(
      tenantA,
      canalA,
      conversas.preco,
      'Qual o PREÇO do plano?',
      '2026-12-06 12:00:00',
    );

    conversas.audio = await criarConversa(tenantA, canalA, {
      nome: 'Cliente Dois',
      ultima: '2026-12-06 11:00:00',
    });

    await mensagem(tenantA, canalA, conversas.audio, '', '2026-12-06 11:00:00', {
      tipo: 'audio',
      transcricao: 'queria saber o horário de atendimento',
    });

    conversas.orcamento = await criarConversa(tenantA, canalA, {
      nome: 'Cliente Três',
      ultima: '2026-12-06 10:00:00',
    });

    await mensagem(
      tenantA,
      canalA,
      conversas.orcamento,
      'Pode mandar o orçamento?',
      '2026-12-06 09:00:00',
    );

    await mensagem(
      tenantA,
      canalA,
      conversas.orcamento,
      'Ok, orçamentos prontos',
      '2026-12-06 10:00:00',
    );

    conversas.nome = await criarConversa(tenantA, canalA, {
      nome: 'João da Conceição',
      ultima: '2026-12-06 09:00:00',
    });

    conversas.telefone = await criarConversa(tenantA, canalA, {
      nome: 'Sem nome útil',
      telefone: '5511955551234',
      ultima: '2026-12-06 08:00:00',
    });

    conversas.pessoa = await criarConversa(tenantA, canalA, {
      nome: 'Perfil qualquer',
      ultima: '2026-12-06 07:00:00',
      lead: leadMaria,
    });

    // Do OPERADOR 2: o OPERADOR 1 não pode achar nem o texto nem o nome.
    conversas.doOutro = await criarConversa(tenantA, canalA, {
      nome: 'Cliente Secreto',
      ultima: '2026-12-06 06:00:00',
      responsavel: operador2,
    });

    await mensagem(
      tenantA,
      canalA,
      conversas.doOutro,
      'preço combinado em segredo',
      '2026-12-06 06:00:00',
    );

    // Várias para paginar a mesma busca.
    for (let i = 0; i < MUITAS; i += 1) {
      conversas[`pag${i}`] = await criarConversa(tenantA, canalA, {
        nome: `Pagina ${i}`,
        ultima: `2026-12-05 12:0${i}:00`,
      });

      await mensagem(
        tenantA,
        canalA,
        conversas[`pag${i}`],
        'palavra paginada',
        `2026-12-05 12:0${i}:00`,
      );
    }

    [{ id: etiquetaVip }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.etiquetas (tenant_id, nome)
      VALUES (${tenantA}::uuid, 'VIP')
      RETURNING id::text
    `;

    await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.conversa_etiquetas (tenant_id, conversa_id, etiqueta_id)
      VALUES (${tenantA}::uuid, ${conversas.preco}::uuid, ${etiquetaVip}::uuid)
    `;

    const deB = await criarConversa(tenantB, canalB, {
      nome: 'Cliente B',
      ultima: '2026-12-06 12:00:00',
    });

    await mensagem(tenantB, canalB, deB, 'preço do tenant B', '2026-12-06 12:00:00');
  });

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });

    const restantes = await prisma.tenant.count({ where: { id: { in: [tenantA, tenantB] } } });

    await encerrarCache();
    expect(restantes).toBe(0);
  });

  it('1. texto de mensagem: sem acento, sem caixa, prefixo e transcrição de áudio', async () => {
    crm.pessoas = [];

    expect(await achar(DONO_A(), { busca: 'preco' })).toEqual([conversas.preco, conversas.doOutro]);

    expect(await achar(DONO_A(), { busca: 'PREÇ' })).toContain(conversas.preco);
    expect(await achar(DONO_A(), { busca: 'horario' })).toEqual([conversas.audio]);
    expect(await achar(DONO_A(), { busca: 'orcamento' })).toEqual([conversas.orcamento]);
  });

  it('2. o item traz o trecho destacado da mensagem MAIS RECENTE que casa', async () => {
    const { itens } = await listarConversas(DONO_A(), {
      escopo: 'todas',
      limite: PAGINA_GRANDE,
      busca: 'orcamento',
    });

    expect(itens).toHaveLength(1);
    expect(itens[0].busca.origem).toBe('mensagem');

    const destacado = itens[0].busca.segmentos.filter((s) => s.destaque).map((s) => s.texto);

    expect(destacado).toEqual(['orçamento']);
    expect(itens[0].busca.segmentos.map((s) => s.texto).join('')).toBe('Ok, orçamentos prontos');
  });

  it('3. nome do perfil, telefone e pessoa do CRM', async () => {
    crm.pessoas = [];

    expect(await achar(DONO_A(), { busca: 'conceicao' })).toEqual([conversas.nome]);
    expect(await achar(DONO_A(), { busca: '55551' })).toEqual([conversas.telefone]);

    crm.pessoas = [{ pessoaId: leadMaria, nome: 'Mariana Teixeira', situacao: 'ativa' }];

    const { itens } = await listarConversas(DONO_A(), {
      escopo: 'todas',
      limite: PAGINA_GRANDE,
      busca: 'mariana',
    });

    expect(itens.map((item) => item.id)).toEqual([conversas.pessoa]);
    expect(itens[0].busca.origem).toBe('pessoa');
  });

  it('4. etiqueta e status somam-se à busca', async () => {
    crm.pessoas = [];

    expect(
      await achar(DONO_A(), { busca: 'preco', etiquetas: [etiquetaVip], etiquetasModo: 'ou' }),
    ).toEqual([conversas.preco]);

    expect(await achar(DONO_A(), { busca: 'preco', status: ['resolvida'] })).toEqual([]);
  });

  it('5. visibilidade: o OPERADOR não acha a conversa do colega, por texto ou por nome', async () => {
    crm.pessoas = [];

    expect(await achar(OP1(), { busca: 'preco' })).toEqual([conversas.preco]);
    expect(await achar(OP1(), { busca: 'secreto' })).toEqual([]);

    expect(await achar(leitor(tenantA, operador2, ROLES.OPERADOR), { busca: 'secreto' })).toEqual([
      conversas.doOutro,
    ]);

    expect(await achar(OP1(), { busca: 'segredo', escopo: 'minhas' })).toEqual([]);
  });

  it('6. isolamento: o tenant B só acha o que é dele', async () => {
    crm.pessoas = [];

    const doB = await achar(leitor(tenantB, donoB, ROLES.DONO), { busca: 'preco' });

    expect(doB).toHaveLength(1);
    expect(doB).not.toContain(conversas.preco);
    expect(await achar(leitor(tenantB, donoB, ROLES.DONO), { busca: 'horario' })).toEqual([]);
  });

  it('7. paginação por cursor da busca: sem pular nem repetir', async () => {
    crm.pessoas = [];

    const ids = await achar(DONO_A(), { busca: 'paginada' });

    expect(ids).toHaveLength(MUITAS);
    expect(new Set(ids).size).toBe(MUITAS);
  });

  it('8. operadores do tsquery e curingas do LIKE digitados não quebram nem casam tudo', async () => {
    crm.pessoas = [];

    for (const busca of ["preco' | !x", 'a:* & (b)', '%%', '_ _', '\\', 'preco <-> plano', '@@']) {
      await expect(achar(DONO_A(), { busca })).resolves.toBeInstanceOf(Array);
    }

    expect(await achar(DONO_A(), { busca: '%%' })).toEqual([]);
    expect(await achar(DONO_A(), { busca: '@@' })).toEqual([]);
    expect(await achar(DONO_A(), { busca: "x'; DROP TABLE mensagens; --" })).toEqual([]);
  });

  it('9. o índice GIN da migration 0197 existe e atende a consulta', async () => {
    const [indice] = await prisma.$queryRaw`
      SELECT indexdef FROM pg_indexes WHERE indexname = 'idx_atendimento_mensagens_busca'
    `;

    expect(indice.indexdef).toMatch(/USING gin/);

    // Com poucas linhas o planner prefere varrer; desliga o seqscan só para provar que o índice atende.
    const plano = await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('SET LOCAL enable_seqscan = off');

      return tx.$queryRawUnsafe(`
        EXPLAIN SELECT 1 FROM modulo_atendimento.mensagens bm
        WHERE to_tsvector('portuguese'::regconfig, translate(lower(coalesce(bm.conteudo, '') || ' ' || coalesce(bm.transcricao, '')),
          'áàâãäåéèêëíìîïóòôõöúùûüçñ', 'aaaaaaeeeeiiiiooooouuuucn')) @@ to_tsquery('portuguese'::regconfig, 'preco:*')
      `);
    });

    expect(JSON.stringify(plano)).toContain('idx_atendimento_mensagens_busca');
  });
});
