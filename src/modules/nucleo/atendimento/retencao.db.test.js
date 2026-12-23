import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  configurarArmazenamento,
  guardarArquivo,
  reprocessarExclusoesPendentes,
} from '#core/armazenamento/armazenamento.js';
import { ESTADOS_DO_ARQUIVO } from '#core/armazenamento/constants.js';
import { amostra } from '#core/armazenamento/testing/amostras.js';
import { criarProvedorFalso } from '#core/armazenamento/testing/s3-falso.js';
import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { criarNotificacoes } from '#core/notificacoes/notificacoes.js';

import { gravarMensagemDeEntrada } from './adapters/entrada.repository.js';
import { anonimizarConversasVencidas, simularExpurgo } from './adapters/retencao.repository.js';
import { ANONIMIZACAO_DO_CONTATO, MODULO_ATENDIMENTO } from './constants.js';
import { listarExecucoes } from './expurgo/adapters/expurgo.repository.js';
import { anonimizarTitular } from './services/anonimizacao.service.js';
import { aplicarRetencao, LOTE_DA_RETENCAO } from './services/retencao.service.js';

/**
 * Aceite do expurgo por prazo (S0-12, S3-F03) contra o Postgres e o S3 falso: anonimiza, não apaga.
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
const CONTEUDO = 'conteudo de teste';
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
const NOTA_DA_PESQUISA = 5;
const AGORA = new Date('2026-11-30T12:00:00.000Z');

/** Há `meses` meses de `AGORA` (aproximado em dias; as folgas dos casos são largas). @param {number} meses */
const haMeses = (meses) => new Date(AGORA.getTime() - meses * DIAS_POR_MES * MS_POR_DIA);

rodar('Expurgo de conversas (S3-F03) no banco (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const provedor = criarProvedorFalso();
  const tenants = {
    padrao: randomUUID(),
    curto: randomUUID(),
    vazio: randomUUID(),
    desligado: randomUUID(),
    semConfig: randomUUID(),
    semModulo: randomUUID(),
  };
  const todos = Object.values(tenants);
  /** @type {Record<string, string>} */
  const canais = {};

  /**
   * Contato + conversa (+ mensagens). `ultima` nula: a conversa nunca teve
   * mensagem e vale a criação.
   *
   * @param {string} tenantId
   * @param {{ ultima: Date | null, criada?: Date, mensagens?: number, arquivoId?: string }} dados
   */
  const criarConversa = (
    tenantId,
    {
      ultima,
      criada = ultima ?? AGORA,
      mensagens = 0,
      arquivoId,
      contatoId,
      waId = `smoke-${randomUUID()}`,
      status = 'aberta',
    },
  ) =>
    getTenantClient(tenantId, async (tx) => {
      const [contato] = contatoId
        ? [{ id: contatoId }]
        : await tx.$queryRaw`
            INSERT INTO modulo_atendimento.contatos_canal
              (tenant_id, canal_id, identificador_externo, nome_perfil)
            VALUES (${tenantId}::uuid, ${canais[tenantId]}::uuid, ${waId}, 'Perfil de teste')
            RETURNING id::text AS id
          `;
      const [conversa] = await tx.$queryRaw`
        INSERT INTO modulo_atendimento.conversas
          (tenant_id, canal_id, contato_id, status, ultima_mensagem_em, created_at)
        VALUES (${tenantId}::uuid, ${canais[tenantId]}::uuid, ${contato.id}::uuid, ${status},
          ${ultima?.toISOString() ?? null}::timestamptz AT TIME ZONE 'UTC',
          ${criada.toISOString()}::timestamptz AT TIME ZONE 'UTC')
        RETURNING id::text AS id
      `;

      for (let i = 0; i < mensagens; i += 1) {
        await tx.$executeRaw`
          INSERT INTO modulo_atendimento.mensagens
            (tenant_id, conversa_id, canal_id, direcao, tipo, conteudo, external_id, arquivo_id)
          VALUES (${tenantId}::uuid, ${conversa.id}::uuid, ${canais[tenantId]}::uuid,
            'entrada', ${arquivoId && i === 0 ? 'imagem' : 'texto'}, ${CONTEUDO},
            ${`wamid.${randomUUID()}`},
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

  /** O que restou da conversa e do contato dela. @param {string} tenantId @param {string} id */
  const estadoDa = async (tenantId, id) => {
    const [linha] = await getTenantClient(
      tenantId,
      (tx) => tx.$queryRaw`
        SELECT v.status, v.anonimizada_em AS "anonimizadaEm", c.nome_perfil AS nome,
          c.identificador_externo AS "waId",
          count(m.id)::int AS mensagens,
          count(m.conteudo)::int AS "comTexto",
          count(m.external_id)::int AS "comIdDaMeta",
          count(m.arquivo_id)::int AS "comMidia"
        FROM modulo_atendimento.conversas v
        JOIN modulo_atendimento.contatos_canal c ON c.tenant_id = v.tenant_id AND c.id = v.contato_id
        LEFT JOIN modulo_atendimento.mensagens m ON m.tenant_id = v.tenant_id AND m.conversa_id = v.id
        WHERE v.tenant_id = ${tenantId}::uuid AND v.id = ${id}::uuid
        GROUP BY v.id, c.id
      `,
    );

    return linha;
  };

  /** @param {string} tenantId @param {string} id */
  const anonimizada = async (tenantId, id) => (await estadoDa(tenantId, id)).anonimizadaEm !== null;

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

    /** Conversa e mídia; `semConfig` não tem linha (empresa nova). */
    const prazos = {
      [tenants.padrao]: { ligado: true, conversa: PRAZO_PADRAO, midia: PRAZO_PADRAO },
      [tenants.curto]: { ligado: true, conversa: PRAZO_CURTO, midia: TRES_MENSAGENS },
      [tenants.vazio]: { ligado: true, conversa: PRAZO_PADRAO, midia: PRAZO_PADRAO },
      [tenants.desligado]: { ligado: false, conversa: 1, midia: 1 },
      [tenants.semModulo]: { ligado: true, conversa: PRAZO_CURTO, midia: PRAZO_CURTO },
    };

    for (const tenantId of todos) {
      await prisma.tenant.create({
        data: {
          id: tenantId,
          nome: 'SMOKE retencao',
          subdomain: `smoke-ret-${tenantId.slice(0, TAMANHO_SUFIXO)}`,
        },
      });

      if (tenantId !== tenants.semModulo) {
        await prisma.tenantModule.create({ data: { tenantId, moduleKey: MODULO_ATENDIMENTO } });
      }

      const prazo = prazos[tenantId];

      if (prazo) {
        await prisma.$executeRaw`
          INSERT INTO modulo_atendimento.config_expurgo (tenant_id, ligado, meses_conversa, meses_midia)
          VALUES (${tenantId}::uuid, ${prazo.ligado}, ${prazo.conversa}, ${prazo.midia})
        `;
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

  it('prazo 18: a de 19 meses perde o conteúdo e continua lá; a de 17 fica inteira', async () => {
    const velha = await criarConversa(tenants.padrao, {
      ultima: haMeses(VENCIDA),
      mensagens: TRES_MENSAGENS,
    });
    const nova = await criarConversa(tenants.padrao, { ultima: haMeses(VIVA), mensagens: DUAS });

    const relatorio = await aplicarRetencao({ agora: AGORA });

    expect(relatorio.falhas).toEqual([]);
    expect(relatorio.conversas).toBeGreaterThanOrEqual(UMA);

    expect(await estadoDa(tenants.padrao, velha.conversaId)).toEqual({
      status: 'resolvida',
      anonimizadaEm: AGORA,
      nome: null,
      waId: `${ANONIMIZACAO_DO_CONTATO.PREFIXO}${velha.contatoId}`,
      mensagens: TRES_MENSAGENS,
      comTexto: NENHUMA,
      comIdDaMeta: NENHUMA,
      comMidia: NENHUMA,
    });

    expect(await estadoDa(tenants.padrao, nova.conversaId)).toMatchObject({
      status: 'aberta',
      anonimizadaEm: null,
      nome: 'Perfil de teste',
      comTexto: DUAS,
      comIdDaMeta: DUAS,
    });
  });

  it('o prazo do tenant vale; conversa sem mensagem vale pela criação; a última mensagem manda', async () => {
    const sete = await criarConversa(tenants.curto, { ultima: haMeses(SETE_MESES) });
    const cinco = await criarConversa(tenants.curto, { ultima: haMeses(CINCO_MESES) });
    const seteNoPadrao = await criarConversa(tenants.padrao, { ultima: haMeses(SETE_MESES) });
    const semMensagem = await criarConversa(tenants.vazio, {
      ultima: null,
      criada: haMeses(VENCIDA),
    });
    const semMensagemNova = await criarConversa(tenants.vazio, {
      ultima: null,
      criada: haMeses(DOIS_MESES),
    });
    const criadaHaMuito = await criarConversa(tenants.vazio, {
      ultima: haMeses(ONTEM),
      criada: haMeses(TRINTA_MESES),
    });

    await aplicarRetencao({ agora: AGORA });

    expect(await anonimizada(tenants.curto, sete.conversaId)).toBe(true);
    expect(await anonimizada(tenants.curto, cinco.conversaId)).toBe(false);
    expect(await anonimizada(tenants.padrao, seteNoPadrao.conversaId)).toBe(false);
    expect(await anonimizada(tenants.vazio, semMensagem.conversaId)).toBe(true);
    expect(await anonimizada(tenants.vazio, semMensagemNova.conversaId)).toBe(false);
    expect(await anonimizada(tenants.vazio, criadaHaMuito.conversaId)).toBe(false);
  });

  it('desligado, sem configuração ou sem o módulo: não toca em nada nem registra rodada', async () => {
    const intocados = [tenants.desligado, tenants.semConfig, tenants.semModulo];
    const conversas = [];

    for (const tenantId of intocados) {
      const arquivoId = await guardarMidia(tenantId);

      conversas.push([
        tenantId,
        await criarConversa(tenantId, { ultima: haMeses(DOIS_ANOS), mensagens: DUAS, arquivoId }),
        arquivoId,
      ]);
    }

    const relatorio = await aplicarRetencao({ agora: AGORA });

    expect(relatorio.tenants).toBe(todos.length - intocados.length);

    for (const [tenantId, { conversaId }, arquivoId] of conversas) {
      expect(await estadoDa(tenantId, conversaId)).toMatchObject({
        status: 'aberta',
        anonimizadaEm: null,
        nome: 'Perfil de teste',
        comTexto: DUAS,
        comMidia: UMA,
      });

      expect(await estadoDoArquivo(arquivoId)).toBe(ESTADOS_DO_ARQUIVO.DISPONIVEL);
      expect(await listarExecucoes(tenantId)).toEqual([]);
    }
  });

  it('prazo da mídia menor: a foto sai antes, com o que o bot leu nela; o texto fica', async () => {
    const arquivoId = await guardarMidia(tenants.curto);
    const conversa = await criarConversa(tenants.curto, {
      ultima: haMeses(CINCO_MESES),
      mensagens: DUAS,
      arquivoId,
    });

    await prisma.$executeRaw`
      INSERT INTO modulo_atendimento.leituras_de_imagem
        (tenant_id, conversa_id, mensagem_id, tipo, texto_do_bot, nota, modelo)
      SELECT tenant_id, conversa_id, id, 'outro', 'x', 'x', 'm' FROM modulo_atendimento.mensagens
      WHERE arquivo_id = ${arquivoId}::uuid
    `;

    await aplicarRetencao({ agora: AGORA });

    expect(await estadoDoArquivo(arquivoId)).toBe(ESTADOS_DO_ARQUIVO.EXCLUIDO);

    expect(await estadoDa(tenants.curto, conversa.conversaId)).toMatchObject({
      status: 'aberta',
      anonimizadaEm: null,
      nome: 'Perfil de teste',
      comTexto: DUAS,
      comMidia: NENHUMA,
    });

    const [{ leituras, indisponiveis }] = await prisma.$queryRaw`
      SELECT
        (SELECT count(*) FROM modulo_atendimento.leituras_de_imagem
          WHERE conversa_id = ${conversa.conversaId}::uuid)::int AS leituras,
        (SELECT count(*) FROM modulo_atendimento.mensagens
          WHERE conversa_id = ${conversa.conversaId}::uuid
            AND erro_codigo = 'midia_indisponivel')::int AS indisponiveis
    `;

    expect(leituras).toBe(NENHUMA);
    expect(indisponiveis).toBe(UMA);
  });

  it('arquivo do catálogo da empresa e arquivo usado em conversa viva não são apagados', async () => {
    const doCatalogo = await guardarMidia(tenants.padrao);
    const compartilhado = await guardarMidia(tenants.padrao);

    await prisma.$executeRaw`
      INSERT INTO modulo_atendimento.arquivos_enviaveis
        (tenant_id, arquivo_id, nome, quando_enviar, tipo, mime, tamanho_bytes, hash_sha256)
      VALUES (${tenants.padrao}::uuid, ${doCatalogo}::uuid, 'Tabela', 'Se pedir preços', 'imagem',
        'image/png', 40, ${randomUUID().replaceAll('-', '').repeat(DUAS)})
    `;

    const velhas = [];

    for (const arquivoId of [doCatalogo, compartilhado]) {
      velhas.push(
        await criarConversa(tenants.padrao, {
          ultima: haMeses(VENCIDA),
          mensagens: UMA,
          arquivoId,
        }),
      );
    }

    await criarConversa(tenants.padrao, {
      ultima: haMeses(UMA),
      mensagens: UMA,
      arquivoId: compartilhado,
    });

    await aplicarRetencao({ agora: AGORA });

    for (const { conversaId } of velhas) {
      expect((await estadoDa(tenants.padrao, conversaId)).comMidia).toBe(NENHUMA);
    }

    expect(await estadoDoArquivo(doCatalogo)).toBe(ESTADOS_DO_ARQUIVO.DISPONIVEL);
    expect(await estadoDoArquivo(compartilhado)).toBe(ESTADOS_DO_ARQUIVO.DISPONIVEL);
  });

  it('contato com outra conversa no prazo mantém a identificação; quando todas vencem, perde', async () => {
    const velha = await criarConversa(tenants.padrao, {
      ultima: haMeses(MUITO_VENCIDA),
      status: 'resolvida',
      mensagens: UMA,
    });
    const viva = await criarConversa(tenants.padrao, {
      ultima: haMeses(UMA),
      contatoId: velha.contatoId,
      mensagens: UMA,
    });

    await aplicarRetencao({ agora: AGORA });

    expect(await estadoDa(tenants.padrao, velha.conversaId)).toMatchObject({
      comTexto: NENHUMA,
      nome: 'Perfil de teste',
    });

    expect((await estadoDa(tenants.padrao, viva.conversaId)).comTexto).toBe(UMA);

    // Dois anos depois a outra também venceu.
    const depois = new Date(AGORA.getTime() + DOIS_ANOS * DIAS_POR_MES * MS_POR_DIA);

    await aplicarRetencao({ agora: depois });

    expect(await estadoDa(tenants.padrao, viva.conversaId)).toMatchObject({
      comTexto: NENHUMA,
      nome: null,
    });
  });

  it('a pessoa do CRM fica como está', async () => {
    const [{ id: leadId }] = await prisma.$queryRaw`
      INSERT INTO modulo_crm.leads (tenant_id, nome, telefone)
      VALUES (${tenants.padrao}::uuid, 'Pessoa SMOKE', '5511988887777') RETURNING id::text
    `;
    const velha = await criarConversa(tenants.padrao, { ultima: haMeses(VENCIDA), mensagens: UMA });

    await prisma.$executeRaw`
      UPDATE modulo_atendimento.conversas SET lead_id = ${leadId}::uuid
      WHERE id = ${velha.conversaId}::uuid
    `;

    await aplicarRetencao({ agora: AGORA });

    const [lead] = await prisma.$queryRaw`
      SELECT nome, telefone, anonimizado_em FROM modulo_crm.leads WHERE id = ${leadId}::uuid
    `;

    expect(lead).toEqual({
      nome: 'Pessoa SMOKE',
      telefone: '5511988887777',
      anonimizado_em: null,
    });

    expect(await anonimizada(tenants.padrao, velha.conversaId)).toBe(true);
  });

  it('o texto livre em volta da conversa também sai; o uso de IA fica', async () => {
    const tenantId = tenants.padrao;
    const { conversaId } = await criarConversa(tenantId, {
      ultima: haMeses(MUITO_VENCIDA),
      mensagens: UMA,
    });

    await registrarUsoIA(tenantId, conversaId);

    await prisma.$executeRaw`
      INSERT INTO modulo_atendimento.conversa_eventos (tenant_id, conversa_id, tipo, nota)
      VALUES (${tenantId}::uuid, ${conversaId}::uuid, 'transferencia', 'cliente bravo')
    `;

    await prisma.$executeRaw`
      INSERT INTO modulo_atendimento.notas_internas (tenant_id, conversa_id, texto)
      VALUES (${tenantId}::uuid, ${conversaId}::uuid, 'mora na rua X')
    `;

    await prisma.$executeRaw`
      WITH chamada AS (
        INSERT INTO modulo_atendimento.ferramentas_chamadas
          (tenant_id, conversa_id, ferramenta, autonomia, modo_ia, entrada, chave_idempotencia)
        VALUES (${tenantId}::uuid, ${conversaId}::uuid, 'consultar_horarios', 'sombra', 'shadow',
          '{"nome":"Ana"}'::jsonb, ${randomUUID()})
        RETURNING id
      )
      INSERT INTO modulo_atendimento.ferramentas_auditoria
        (tenant_id, chamada_id, tipo, motivo, motivo_texto)
      SELECT ${tenantId}::uuid, id, 'rejeitada', 'outro', 'a Ana não pediu isso' FROM chamada
    `;

    await prisma.$executeRaw`
      INSERT INTO modulo_atendimento.bot_avaliacoes_de_resposta
        (tenant_id, origem, avaliacao, comentario, trecho_da_resposta, mensagem_id)
      SELECT tenant_id, 'whatsapp', 'ruim', 'errou o nome da Ana', 'Oi Ana', id
      FROM modulo_atendimento.mensagens WHERE conversa_id = ${conversaId}::uuid
    `;

    const relatorio = await aplicarRetencao({ agora: AGORA });

    expect(relatorio.falhas).toEqual([]);

    const [restou] = await prisma.$queryRaw`
      SELECT
        (SELECT nota FROM modulo_atendimento.conversa_eventos
          WHERE conversa_id = ${conversaId}::uuid) AS nota,
        (SELECT count(*)::int FROM modulo_atendimento.notas_internas
          WHERE conversa_id = ${conversaId}::uuid) AS notas,
        (SELECT entrada FROM modulo_atendimento.ferramentas_chamadas
          WHERE conversa_id = ${conversaId}::uuid) AS entrada,
        (SELECT a.motivo_texto FROM modulo_atendimento.ferramentas_auditoria a
          JOIN modulo_atendimento.ferramentas_chamadas f ON f.id = a.chamada_id
          WHERE f.conversa_id = ${conversaId}::uuid) AS motivo,
        (SELECT b.comentario FROM modulo_atendimento.bot_avaliacoes_de_resposta b
          JOIN modulo_atendimento.mensagens m ON m.id = b.mensagem_id
          WHERE m.conversa_id = ${conversaId}::uuid) AS comentario,
        (SELECT b.trecho_da_resposta FROM modulo_atendimento.bot_avaliacoes_de_resposta b
          JOIN modulo_atendimento.mensagens m ON m.id = b.mensagem_id
          WHERE m.conversa_id = ${conversaId}::uuid) AS trecho,
        (SELECT count(*)::int FROM modulo_atendimento.uso_ia
          WHERE conversa_id = ${conversaId}::uuid) AS usos
    `;

    expect(restou).toEqual({
      nota: null,
      notas: NENHUMA,
      entrada: null,
      motivo: null,
      comentario: null,
      trecho: '[removido]',
      usos: UMA,
    });
  });

  /** O sino da equipe e a pesquisa respondida, com cópia do que é do cliente. */
  const copiasNoSino = async (tenantId, { conversaId, contatoId }) => {
    const usuarioId = randomUUID();

    await prisma.usuario.create({
      data: {
        id: usuarioId,
        tenantId,
        nome: 'Bia',
        email: `${usuarioId}@smoke.test`,
        role: 'DONO',
      },
    });

    await criarNotificacoes(
      tenantId,
      [
        { tipo: 'mencao_na_nota', corpo: 'a Ana mora na rua X', dados: { conversaId } },
        {
          tipo: 'dados_para_revisar',
          corpo: 'CPF: 1',
          dados: { conversaId, itens: [{ valor: '1' }] },
        },
        { tipo: 'mencao_na_nota', corpo: 'outra conversa', dados: { conversaId: randomUUID() } },
      ].map((item, i) => ({
        ...item,
        usuarioId,
        modulo: MODULO_ATENDIMENTO,
        titulo: 'Aviso',
        chaveDedup: `${conversaId}:${i}`,
      })),
    );

    await prisma.$executeRaw`
      INSERT INTO modulo_atendimento.pesquisas_de_satisfacao
        (tenant_id, conversa_id, contato_id, situacao, nota, enviada_em, respondida_em, fechada_em,
         resposta_external_id)
      VALUES (${tenantId}::uuid, ${conversaId}::uuid, ${contatoId}::uuid, 'respondida', ${NOTA_DA_PESQUISA}::smallint, now(),
        now(), now(), ${`wamid.${randomUUID()}`})
    `;

    return async () => {
      const avisos = await prisma.$queryRaw`
        SELECT corpo, dados FROM public.notificacoes
        WHERE usuario_id = ${usuarioId}::uuid ORDER BY chave_dedup
      `;
      const [pesquisa] = await prisma.$queryRaw`
        SELECT nota, resposta_external_id AS "idDaMeta"
        FROM modulo_atendimento.pesquisas_de_satisfacao WHERE conversa_id = ${conversaId}::uuid
      `;

      return { avisos, pesquisa };
    };
  };

  /** O que deve restar em `copiasNoSino`. */
  const semCopias = (conversaId) => ({
    avisos: [
      { corpo: null, dados: { conversaId } },
      { corpo: null, dados: { conversaId } },
      { corpo: 'outra conversa', dados: { conversaId: expect.any(String) } },
    ],
    pesquisa: { nota: NOTA_DA_PESQUISA, idDaMeta: null },
  });

  it('expurgo: o trecho da nota no sino e o id da Meta na pesquisa também saem', async () => {
    const criada = await criarConversa(tenants.padrao, {
      ultima: haMeses(MUITO_VENCIDA),
      mensagens: UMA,
    });
    const ler = await copiasNoSino(tenants.padrao, criada);

    await aplicarRetencao({ agora: AGORA });
    expect(await ler()).toEqual(semCopias(criada.conversaId));

    expect(await estadoDa(tenants.padrao, criada.conversaId)).toMatchObject({
      comIdDaMeta: NENHUMA,
    });
  });

  it('apagar o titular: o id da Meta das mensagens e o trecho da nota no sino saem', async () => {
    const tenantId = tenants.vazio;
    const [{ id: pessoaId }] = await prisma.$queryRaw`
      INSERT INTO modulo_crm.leads (tenant_id, nome, telefone)
      VALUES (${tenantId}::uuid, 'Ana SMOKE', '5511988886666') RETURNING id::text
    `;
    const criada = await criarConversa(tenantId, { ultima: AGORA, mensagens: DUAS });

    await prisma.$executeRaw`
      UPDATE modulo_atendimento.conversas SET lead_id = ${pessoaId}::uuid
      WHERE id = ${criada.conversaId}::uuid
    `;

    const ler = await copiasNoSino(tenantId, criada);

    // Mensagem já sem texto (anonimizada antes desta regra): o id que ficou também sai.
    await prisma.$executeRaw`
      UPDATE modulo_atendimento.mensagens SET conteudo = NULL
      WHERE id = (SELECT id FROM modulo_atendimento.mensagens
        WHERE conversa_id = ${criada.conversaId}::uuid LIMIT 1)
    `;

    await expect(anonimizarTitular({ tenantId, pessoaId })).resolves.toMatchObject({
      afetados: { mensagens: DUAS },
    });

    expect(await estadoDa(tenantId, criada.conversaId)).toMatchObject({
      mensagens: DUAS,
      comTexto: NENHUMA,
      comIdDaMeta: NENHUMA,
    });

    expect(await ler()).toEqual(semCopias(criada.conversaId));

    await expect(anonimizarTitular({ tenantId, pessoaId })).resolves.toMatchObject({
      afetados: { mensagens: NENHUMA },
    });
  });

  it('a simulação conta exatamente o que a execução faz, sem mudar nada; a segunda rodada zera', async () => {
    const tenantId = tenants.curto;

    // Zera o que os outros casos deixaram.
    await aplicarRetencao({ agora: AGORA });

    const a = await criarConversa(tenantId, {
      ultima: haMeses(MUITO_VENCIDA),
      mensagens: TRES_MENSAGENS,
      arquivoId: await guardarMidia(tenantId),
      status: 'resolvida',
    });

    // Mesmo contato, também vencida: um contato só.
    await criarConversa(tenantId, {
      ultima: haMeses(SETE_MESES),
      mensagens: UMA,
      contatoId: a.contatoId,
    });

    // Só a mídia venceu.
    await criarConversa(tenantId, {
      ultima: haMeses(CINCO_MESES),
      mensagens: DUAS,
      arquivoId: await guardarMidia(tenantId),
    });

    // Vencida, com o contato ainda em uso.
    const b = await criarConversa(tenantId, { ultima: haMeses(SETE_MESES), status: 'resolvida' });

    await criarConversa(tenantId, { ultima: haMeses(UMA), contatoId: b.contatoId });

    const filtro = { agora: AGORA, mesesConversa: PRAZO_CURTO, mesesMidia: TRES_MENSAGENS };
    const simulacao = await simularExpurgo(tenantId, filtro);

    expect(simulacao).toEqual({
      conversas: TRES_MENSAGENS,
      mensagens: TRES_MENSAGENS + UMA,
      midias: DUAS,
      contatos: UMA,
      maisAntigaEm: haMeses(MUITO_VENCIDA),
    });

    // Simular de novo dá o mesmo: nada mudou.
    expect(await simularExpurgo(tenantId, filtro)).toEqual(simulacao);

    const { conversas, mensagens, midias, contatos } = simulacao;

    await aplicarRetencao({ agora: AGORA });

    expect((await listarExecucoes(tenantId))[0]).toMatchObject({
      conversas,
      mensagens,
      midias,
      contatos,
      erroCodigo: null,
    });

    await aplicarRetencao({ agora: AGORA });

    expect((await listarExecucoes(tenantId))[0]).toMatchObject({
      conversas: NENHUMA,
      mensagens: NENHUMA,
      midias: NENHUMA,
      contatos: NENHUMA,
    });

    expect(await simularExpurgo(tenantId, filtro)).toMatchObject({
      conversas: NENHUMA,
      maisAntigaEm: null,
    });
  });

  it('mensagem nova entre a lista e a limpeza: a conversa fica com o texto e o contato', async () => {
    const waId = `smoke-${randomUUID()}`;
    const conversa = await criarConversa(tenants.padrao, {
      ultima: haMeses(MUITO_VENCIDA),
      mensagens: UMA,
      waId,
    });

    await gravarMensagemDeEntrada(tenants.padrao, {
      canalId: canais[tenants.padrao],
      waId,
      nomePerfil: null,
      externalId: `wamid.${randomUUID()}`,
      tipo: 'texto',
      tipoExterno: 'text',
      conteudo: 'voltei',
      recebidaEm: AGORA,
      janelaAte: AGORA,
    });

    const limpas = await anonimizarConversasVencidas(
      tenants.padrao,
      [{ id: conversa.conversaId, contatoId: conversa.contatoId }],
      { agora: AGORA, mesesConversa: PRAZO_PADRAO, mesesMidia: PRAZO_PADRAO },
    );

    expect(limpas).toEqual({ conversas: NENHUMA, mensagens: NENHUMA, contatos: NENHUMA });

    expect(await estadoDa(tenants.padrao, conversa.conversaId)).toMatchObject({
      status: 'aberta',
      anonimizadaEm: null,
      comTexto: DUAS,
      waId,
    });
  });

  it('mensagem que chega com a limpeza em curso espera e cai em contato e conversa novos', async () => {
    const waId = `smoke-${randomUUID()}`;
    const conversa = await criarConversa(tenants.padrao, {
      ultima: haMeses(MUITO_VENCIDA),
      mensagens: UMA,
      waId,
    });

    const [limpas, gravada] = await Promise.all([
      anonimizarConversasVencidas(
        tenants.padrao,
        [{ id: conversa.conversaId, contatoId: conversa.contatoId }],
        { agora: AGORA, mesesConversa: PRAZO_PADRAO, mesesMidia: PRAZO_PADRAO },
      ),
      gravarMensagemDeEntrada(tenants.padrao, {
        canalId: canais[tenants.padrao],
        waId,
        nomePerfil: 'Voltou',
        externalId: `wamid.${randomUUID()}`,
        tipo: 'texto',
        tipoExterno: 'text',
        conteudo: 'voltei',
        recebidaEm: AGORA,
        janelaAte: AGORA,
      }),
    ]);
    const antiga = await estadoDa(tenants.padrao, conversa.conversaId);

    // Quem ganha a trava decide, mas a mensagem nova nunca se perde nem fica numa conversa limpa.
    if (limpas.conversas === UMA) {
      expect(gravada.conversa.id).not.toBe(conversa.conversaId);
      expect(gravada.contato.id).not.toBe(conversa.contatoId);
      expect(antiga.comTexto).toBe(NENHUMA);
    } else {
      expect(gravada.conversa.id).toBe(conversa.conversaId);
      expect(antiga.comTexto).toBe(DUAS);
    }

    expect((await estadoDa(tenants.padrao, gravada.conversa.id)).comTexto).toBeGreaterThanOrEqual(
      UMA,
    );
  });

  it('provedor de armazenamento fora: a conversa é limpa e o arquivo fica com exclusão pendente', async () => {
    const arquivoId = await guardarMidia(tenants.padrao);
    const conversa = await criarConversa(tenants.padrao, {
      ultima: haMeses(MUITO_VENCIDA),
      mensagens: UMA,
      arquivoId,
    });

    provedor.falharCom(new Error('S3 fora'));

    const relatorio = await aplicarRetencao({ agora: AGORA });

    provedor.falharCom(null);

    expect(relatorio.falhas).toEqual([]);
    expect((await estadoDa(tenants.padrao, conversa.conversaId)).comMidia).toBe(NENHUMA);
    // A leitura já não abre; o reprocesso do worker termina no provedor.
    expect(await estadoDoArquivo(arquivoId)).toBe(ESTADOS_DO_ARQUIVO.EXCLUIDO);

    const pendente = () => prisma.$queryRaw`
      SELECT 1 FROM public.arquivos WHERE id = ${arquivoId}::uuid AND exclusao_pendente
    `;

    expect(await pendente()).toHaveLength(UMA);

    await reprocessarExclusoesPendentes();
    expect(await pendente()).toHaveLength(NENHUMA);
  });

  it('um lote cheio e mais um: limpa tudo', async () => {
    const total = LOTE_DA_RETENCAO + UMA;
    const ids = [];

    for (let i = 0; i < total; i += 1) {
      ids.push((await criarConversa(tenants.vazio, { ultima: haMeses(DOIS_ANOS) })).conversaId);
    }

    const relatorio = await aplicarRetencao({ agora: AGORA });

    expect(relatorio.conversas).toBeGreaterThanOrEqual(total);

    for (const id of [ids[NENHUMA], ids.at(-UMA)]) {
      expect(await anonimizada(tenants.vazio, id)).toBe(true);
    }
  });

  it('log só com ids e contagens', async () => {
    await criarConversa(tenants.padrao, { ultima: haMeses(MUITO_VENCIDA), mensagens: DUAS });
    await aplicarRetencao({ agora: AGORA });

    const logado = JSON.stringify(vi.mocked(console.info).mock.calls);

    expect(logado).toContain(tenants.padrao);
    expect(logado).not.toContain(CONTEUDO);
    expect(logado).not.toContain('Perfil de teste');
  });
});
