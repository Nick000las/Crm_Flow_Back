import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { configurarArmazenamento, guardarArquivo } from '#core/armazenamento/armazenamento.js';
import { ESTADOS_DO_ARQUIVO } from '#core/armazenamento/constants.js';
import { amostra } from '#core/armazenamento/testing/amostras.js';
import { criarProvedorFalso } from '#core/armazenamento/testing/s3-falso.js';
import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';

import { excluirConversas } from './adapters/retencao.repository.js';
import { MODULO_ATENDIMENTO } from './constants.js';
import { aplicarRetencao, LOTE_DA_RETENCAO } from './services/retencao.service.js';

/**
 * Aceite da retenção (S0-12, B8) contra o Postgres e o S3 falso.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda
 * com `CRM_DB_TESTS=1`. O job lê os tenants do módulo no banco inteiro; aqui
 * `listarTenantsDoModulo` é filtrado para os tenants deste teste, para não
 * apagar conversa vencida de dado real do ambiente.
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const { escopo } = vi.hoisted(() => ({ escopo: new Set() }));

vi.mock('#core/tenant/module-access.js', async (importarOriginal) => {
  const original = await importarOriginal();

  return {
    ...original,
    listarTenantsDoModulo: async (/** @type {string} */ modulo) =>
      (await original.listarTenantsDoModulo(modulo)).filter((id) => escopo.has(id)),
  };
});

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const NENHUMA = 0;
const UMA = 1;
const DUAS = 2;
const PRAZO_CURTO = 6;
const PRAZO_PADRAO = 18;
const MS_POR_DIA = 86_400_000;
const DIAS_POR_MES = 30.4;
const VENCIDA = 19;
const VIVA = 17;
const MUITO_VENCIDA = 20;
const SETE_MESES = 7;
const CINCO_MESES = 5;
const TRES_MENSAGENS = 3;
const ONTEM = 0.03;
const TRINTA_MESES = 30;
const DOIS_MESES = 2;
const DOIS_ANOS = 24;
const AGORA = new Date('2026-11-30T12:00:00.000Z');

/** Há `meses` meses de `AGORA` (aproximado em dias; as folgas dos casos são largas). @param {number} meses */
const haMeses = (meses) => new Date(AGORA.getTime() - meses * DIAS_POR_MES * MS_POR_DIA);

rodar('Retenção de conversas (B8) no banco (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const provedor = criarProvedorFalso();
  const tenants = {
    padrao: randomUUID(),
    curto: randomUUID(),
    vazio: randomUUID(),
    semModulo: randomUUID(),
  };
  const todos = Object.values(tenants);
  /** @type {Record<string, string>} */
  const canais = {};

  /** @param {string} tenantId @param {string} tabela */
  const contar = (tenantId, tabela) =>
    getTenantClient(tenantId, (tx) =>
      tx
        .$queryRawUnsafe(`SELECT count(*)::int AS total FROM modulo_atendimento.${tabela}`)
        .then((linhas) => /** @type {number} */ (linhas[0].total)),
    );

  /**
   * Contato + conversa (+ mensagens). `ultima` nula: a conversa nunca teve
   * mensagem e vale a criação.
   *
   * @param {string} tenantId
   * @param {{ ultima: Date | null, criada?: Date, mensagens?: number, arquivoId?: string }} dados
   */
  const criarConversa = (
    tenantId,
    { ultima, criada = ultima ?? AGORA, mensagens = 0, arquivoId },
  ) =>
    getTenantClient(tenantId, async (tx) => {
      const [contato] = await tx.$queryRaw`
        INSERT INTO modulo_atendimento.contatos_canal
          (tenant_id, canal_id, identificador_externo, nome_perfil)
        VALUES (${tenantId}::uuid, ${canais[tenantId]}::uuid, ${`smoke-${randomUUID()}`}, 'Perfil de teste')
        RETURNING id::text AS id
      `;
      const [conversa] = await tx.$queryRaw`
        INSERT INTO modulo_atendimento.conversas
          (tenant_id, canal_id, contato_id, ultima_mensagem_em, created_at)
        VALUES (${tenantId}::uuid, ${canais[tenantId]}::uuid, ${contato.id}::uuid,
          ${ultima?.toISOString() ?? null}::timestamptz AT TIME ZONE 'UTC',
          ${criada.toISOString()}::timestamptz AT TIME ZONE 'UTC')
        RETURNING id::text AS id
      `;

      for (let i = 0; i < mensagens; i += 1) {
        await tx.$executeRaw`
          INSERT INTO modulo_atendimento.mensagens
            (tenant_id, conversa_id, canal_id, direcao, tipo, conteudo, arquivo_id)
          VALUES (${tenantId}::uuid, ${conversa.id}::uuid, ${canais[tenantId]}::uuid,
            'entrada', ${arquivoId && i === 0 ? 'imagem' : 'texto'}, 'conteudo de teste',
            ${i === 0 ? (arquivoId ?? null) : null}::uuid)
        `;
      }

      return { contatoId: /** @type {string} */ (contato.id), conversaId: conversa.id };
    });

  /** @param {string} tenantId @param {string} conversaId */
  const registrarUsoIA = (tenantId, conversaId) =>
    getTenantClient(
      tenantId,
      (tx) => tx.$executeRaw`
        INSERT INTO modulo_atendimento.uso_ia
          (tenant_id, modulo, conversa_id, modelo, tokens_entrada, tokens_saida, custo_centavos, versao_precos)
        VALUES (${tenantId}::uuid, 'atendimento', ${conversaId}::uuid, 'modelo-teste', 10, 5, 1, 'v-teste')
      `,
    );

  /** @param {string} tenantId @param {string} id */
  const conversaExiste = (tenantId, id) =>
    getTenantClient(tenantId, async (tx) => {
      const linhas = await tx.$queryRaw`
        SELECT 1 FROM modulo_atendimento.conversas WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid
      `;

      return linhas.length > NENHUMA;
    });

  /** @param {string} tenantId @param {string} id */
  const contatoExiste = (tenantId, id) =>
    getTenantClient(tenantId, async (tx) => {
      const linhas = await tx.$queryRaw`
        SELECT 1 FROM modulo_atendimento.contatos_canal WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid
      `;

      return linhas.length > NENHUMA;
    });

  /** @param {string} tenantId */
  const guardarMidia = async (tenantId) => {
    const { arquivoId } = await guardarArquivo({
      tenantId,
      modulo: MODULO_ATENDIMENTO,
      mime: 'image/png',
      nome: 'foto.png',
      buffer: amostra('image/png'),
    });

    return arquivoId;
  };

  /** @param {string} arquivoId */
  const estadoDoArquivo = async (arquivoId) =>
    (await prisma.$queryRaw`SELECT estado FROM public.arquivos WHERE id = ${arquivoId}::uuid`)[0]
      ?.estado;

  beforeAll(async () => {
    for (const tenantId of todos) {
      escopo.add(tenantId);
    }

    escopo.delete(tenants.semModulo);

    const prazos = {
      [tenants.padrao]: PRAZO_PADRAO,
      [tenants.curto]: PRAZO_CURTO,
      [tenants.vazio]: null,
      [tenants.semModulo]: PRAZO_CURTO,
    };

    for (const tenantId of todos) {
      await prisma.tenant.create({
        data: {
          id: tenantId,
          nome: 'SMOKE retencao',
          subdomain: `smoke-ret-${tenantId.slice(0, TAMANHO_SUFIXO)}`,
          retencaoConversaMeses: prazos[tenantId],
        },
      });

      if (tenantId !== tenants.semModulo) {
        await prisma.tenantModule.create({ data: { tenantId, moduleKey: MODULO_ATENDIMENTO } });
      }

      canais[tenantId] = await getTenantClient(tenantId, (tx) =>
        tx.$queryRaw`
          INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id)
          VALUES (${tenantId}::uuid, 'whatsapp', 'Canal de teste', ${`smoke-${randomUUID()}`})
          RETURNING id::text AS id
        `.then((linhas) => linhas[0].id),
      );
    }
  });

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: { in: todos } } });

    const restantes = await prisma.tenant.count({ where: { id: { in: todos } } });

    await encerrarCache();
    expect(restantes).toBe(NENHUMA);
  });

  beforeEach(() => {
    configurarArmazenamento({ config: {}, provedor });

    for (const metodo of ['info', 'warn', 'error']) {
      vi.spyOn(console, metodo).mockImplementation(() => {});
    }
  });

  it('prazo 18: conversa de 19 meses sai com as mensagens; a de 17 fica', async () => {
    const velha = await criarConversa(tenants.padrao, {
      ultima: haMeses(VENCIDA),
      mensagens: TRES_MENSAGENS,
    });
    const nova = await criarConversa(tenants.padrao, { ultima: haMeses(VIVA), mensagens: DUAS });
    const mensagensAntes = await contar(tenants.padrao, 'mensagens');

    const relatorio = await aplicarRetencao({ agora: AGORA });

    expect(relatorio.falhas).toEqual([]);
    expect(await conversaExiste(tenants.padrao, velha.conversaId)).toBe(false);
    expect(await conversaExiste(tenants.padrao, nova.conversaId)).toBe(true);
    expect(await contar(tenants.padrao, 'mensagens')).toBe(mensagensAntes - TRES_MENSAGENS);
    expect(relatorio.conversas).toBeGreaterThanOrEqual(UMA);
  });

  it('prazo do tenant vale: com 6 meses, a de 7 sai e a de 5 fica; a de 7 no prazo 18 fica', async () => {
    const sete = await criarConversa(tenants.curto, { ultima: haMeses(SETE_MESES) });
    const cinco = await criarConversa(tenants.curto, { ultima: haMeses(CINCO_MESES) });
    const seteNoPadrao = await criarConversa(tenants.padrao, { ultima: haMeses(SETE_MESES) });

    await aplicarRetencao({ agora: AGORA });

    expect(await conversaExiste(tenants.curto, sete.conversaId)).toBe(false);
    expect(await conversaExiste(tenants.curto, cinco.conversaId)).toBe(true);
    expect(await conversaExiste(tenants.padrao, seteNoPadrao.conversaId)).toBe(true);
  });

  it('prazo vazio vale 18 meses', async () => {
    const velha = await criarConversa(tenants.vazio, { ultima: haMeses(VENCIDA) });
    const nova = await criarConversa(tenants.vazio, { ultima: haMeses(VIVA) });

    await aplicarRetencao({ agora: AGORA });

    expect(await conversaExiste(tenants.vazio, velha.conversaId)).toBe(false);
    expect(await conversaExiste(tenants.vazio, nova.conversaId)).toBe(true);
  });

  it('conversa sem mensagem vale pela criação', async () => {
    const velha = await criarConversa(tenants.vazio, { ultima: null, criada: haMeses(VENCIDA) });
    const nova = await criarConversa(tenants.vazio, { ultima: null, criada: haMeses(DOIS_MESES) });

    await aplicarRetencao({ agora: AGORA });

    expect(await conversaExiste(tenants.vazio, velha.conversaId)).toBe(false);
    expect(await conversaExiste(tenants.vazio, nova.conversaId)).toBe(true);
  });

  it('a última mensagem manda, não a criação: criada há 30 meses, mensagem de ontem, fica', async () => {
    const viva = await criarConversa(tenants.vazio, {
      ultima: haMeses(ONTEM),
      criada: haMeses(TRINTA_MESES),
    });

    await aplicarRetencao({ agora: AGORA });
    expect(await conversaExiste(tenants.vazio, viva.conversaId)).toBe(true);
  });

  it('mídia vencida sai do provedor e da tabela; a de conversa viva fica', async () => {
    const velhoArquivo = await guardarMidia(tenants.padrao);
    const novoArquivo = await guardarMidia(tenants.padrao);
    const velha = await criarConversa(tenants.padrao, {
      ultima: haMeses(MUITO_VENCIDA),
      mensagens: DUAS,
      arquivoId: velhoArquivo,
    });
    const nova = await criarConversa(tenants.padrao, {
      ultima: haMeses(1),
      mensagens: 1,
      arquivoId: novoArquivo,
    });
    const objetosAntes = provedor.objetos.size;

    const relatorio = await aplicarRetencao({ agora: AGORA });

    expect(relatorio.midias).toBeGreaterThanOrEqual(UMA);
    expect(provedor.objetos.size).toBe(objetosAntes - UMA);
    expect(await estadoDoArquivo(velhoArquivo)).toBe(ESTADOS_DO_ARQUIVO.EXCLUIDO);
    expect(await estadoDoArquivo(novoArquivo)).toBe(ESTADOS_DO_ARQUIVO.DISPONIVEL);
    expect(await conversaExiste(tenants.padrao, velha.conversaId)).toBe(false);
    expect(await conversaExiste(tenants.padrao, nova.conversaId)).toBe(true);
  });

  it('contato sem conversa sai; contato com conversa viva fica', async () => {
    const velha = await criarConversa(tenants.padrao, { ultima: haMeses(MUITO_VENCIDA) });
    const viva = await criarConversa(tenants.padrao, { ultima: haMeses(1) });

    await aplicarRetencao({ agora: AGORA });

    expect(await contatoExiste(tenants.padrao, velha.contatoId)).toBe(false);
    expect(await contatoExiste(tenants.padrao, viva.contatoId)).toBe(true);
  });

  it('contato com uma conversa vencida e outra viva fica', async () => {
    const velha = await criarConversa(tenants.padrao, { ultima: haMeses(MUITO_VENCIDA) });

    // Conversa antiga já resolvida libera a unicidade da conversa não resolvida do contato.
    await getTenantClient(
      tenants.padrao,
      (tx) => tx.$executeRaw`
        UPDATE modulo_atendimento.conversas SET status = 'resolvida'
        WHERE tenant_id = ${tenants.padrao}::uuid AND id = ${velha.conversaId}::uuid
      `,
    );

    const viva = await getTenantClient(tenants.padrao, async (tx) => {
      const [conversa] = await tx.$queryRaw`
        INSERT INTO modulo_atendimento.conversas
          (tenant_id, canal_id, contato_id, ultima_mensagem_em)
        VALUES (${tenants.padrao}::uuid, ${canais[tenants.padrao]}::uuid, ${velha.contatoId}::uuid,
          ${haMeses(1).toISOString()}::timestamptz AT TIME ZONE 'UTC')
        RETURNING id::text AS id
      `;

      return conversa.id;
    });

    const relatorio = await aplicarRetencao({ agora: AGORA });

    expect(relatorio.falhas).toEqual([]);
    expect(await conversaExiste(tenants.padrao, velha.conversaId)).toBe(false);
    expect(await conversaExiste(tenants.padrao, viva)).toBe(true);
    expect(await contatoExiste(tenants.padrao, velha.contatoId)).toBe(true);
  });

  it('a exclusão reconfere o vencimento: conversa que recebeu mensagem depois da lista fica', async () => {
    const conversa = await criarConversa(tenants.padrao, { ultima: haMeses(MUITO_VENCIDA) });

    // Mensagem nova entre listar as vencidas e excluir.
    await getTenantClient(
      tenants.padrao,
      (tx) => tx.$executeRaw`
        UPDATE modulo_atendimento.conversas
        SET ultima_mensagem_em = ${AGORA.toISOString()}::timestamptz AT TIME ZONE 'UTC'
        WHERE tenant_id = ${tenants.padrao}::uuid AND id = ${conversa.conversaId}::uuid
      `,
    );

    const { conversas } = await excluirConversas(tenants.padrao, [conversa.conversaId], {
      agora: AGORA,
      meses: PRAZO_PADRAO,
    });

    expect(conversas).toBe(NENHUMA);
    expect(await conversaExiste(tenants.padrao, conversa.conversaId)).toBe(true);
  });

  it('o uso de IA fica, sem a conversa', async () => {
    const velha = await criarConversa(tenants.padrao, {
      ultima: haMeses(MUITO_VENCIDA),
      mensagens: 1,
    });

    await registrarUsoIA(tenants.padrao, velha.conversaId);

    const antes = await contar(tenants.padrao, 'uso_ia');

    await aplicarRetencao({ agora: AGORA });

    expect(await contar(tenants.padrao, 'uso_ia')).toBe(antes);

    const orfaos = await getTenantClient(
      tenants.padrao,
      (tx) => tx.$queryRaw`
        SELECT count(*)::int AS total FROM modulo_atendimento.uso_ia
        WHERE tenant_id = ${tenants.padrao}::uuid AND conversa_id = ${velha.conversaId}::uuid
      `,
    );

    expect(orfaos[0].total).toBe(NENHUMA);
  });

  it('tenant sem o módulo não é afetado, mesmo com conversa vencida', async () => {
    const velha = await criarConversa(tenants.semModulo, { ultima: haMeses(MUITO_VENCIDA) });
    const relatorio = await aplicarRetencao({ agora: AGORA });

    expect(relatorio.tenants).toBe(todos.length - UMA);
    expect(await conversaExiste(tenants.semModulo, velha.conversaId)).toBe(true);
  });

  it('um lote cheio e mais um: apaga tudo e é idempotente', async () => {
    const total = LOTE_DA_RETENCAO + UMA;
    const ids = [];

    for (let i = 0; i < total; i += 1) {
      ids.push((await criarConversa(tenants.vazio, { ultima: haMeses(DOIS_ANOS) })).conversaId);
    }

    const relatorio = await aplicarRetencao({ agora: AGORA });

    expect(relatorio.conversas).toBeGreaterThanOrEqual(total);

    for (const id of [ids[NENHUMA], ids.at(-UMA)]) {
      expect(await conversaExiste(tenants.vazio, id)).toBe(false);
    }

    const segunda = await aplicarRetencao({ agora: AGORA });

    expect(segunda).toMatchObject({ conversas: NENHUMA, mensagens: NENHUMA, midias: NENHUMA });
    expect(segunda.falhas).toEqual([]);
  });

  it('log só com ids e contagens', async () => {
    await criarConversa(tenants.padrao, { ultima: haMeses(MUITO_VENCIDA), mensagens: DUAS });
    await aplicarRetencao({ agora: AGORA });

    const logado = JSON.stringify(vi.mocked(console.info).mock.calls);

    expect(logado).not.toContain('conteudo de teste');
    expect(logado).not.toContain('Perfil de teste');
  });
});
