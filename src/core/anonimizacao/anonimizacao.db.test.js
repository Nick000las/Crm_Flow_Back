import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { MODULES } from '#api/modules.js';
import { configurarArmazenamento, guardarArquivo } from '#core/armazenamento/armazenamento.js';
import { ESTADOS_DO_ARQUIVO } from '#core/armazenamento/constants.js';
import { amostra } from '#core/armazenamento/testing/amostras.js';
import { criarProvedorFalso } from '#core/armazenamento/testing/s3-falso.js';
import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { registrarModulos } from '#core/registry/modules.js';
import { TenantManagement } from '#core/tenant/management.js';
import { invalidarAcessoModulo } from '#core/tenant/module-access.js';
import {
  PHONE_NUMBER_ID,
  valueDaFixture,
  WA_ID,
} from '#modules/nucleo/atendimento/__fixtures__/index.js';
import { gravarArquivoDaMensagem } from '#modules/nucleo/atendimento/adapters/midia.repository.js';
import {
  ANONIMIZACAO_DO_CONTATO,
  ATENDIMENTO_FEATURES,
  DEPENDENCIAS_DO_CRM,
  ERROS_DA_MENSAGEM,
  MODULO_ATENDIMENTO,
  STATUS_DA_CONVERSA,
} from '#modules/nucleo/atendimento/constants.js';
import { anonimizarTitular } from '#modules/nucleo/atendimento/services/anonimizacao.service.js';
import { processarEntrada } from '#modules/nucleo/atendimento/services/entrada.service.js';
import { purgarLixeira } from '#modules/nucleo/crm/adapters/leads.repository.js';
import { CRM_FEATURES, MODULO_CRM } from '#modules/nucleo/crm/constants.js';
import { excluirLead } from '#modules/nucleo/crm/services/arquivo.service.js';
import { registrarNovoLead } from '#modules/nucleo/crm/services/leads.service.js';
import { anonimizarLeadDoTitular } from '#modules/nucleo/crm/services/lgpd.service.js';
import { mesclarLeads } from '#modules/nucleo/crm/services/mesclagem.service.js';
import { HTTP_STATUS, TIME_UNITS } from '#shared/constants/index.js';

import { listarPendencias, processarPendencias, registrarPendencias } from './anonimizacao.js';
import { concluirPendencia } from './anonimizacao.repository.js';
import {
  ANONIMIZACAO_PENDENTE,
  AUDITORIA_DA_ANONIMIZACAO,
  AVISO_DE_ANONIMIZACAO_PENDENTE,
} from './constants.js';

/**
 * Testes de aceite do C4 (B8) contra o Postgres: o CRM anonimiza a pessoa,
 * grava a pendência na mesma transação e o job do core chama o gancho do
 * atendimento, que apaga conteúdo, mídia (S3 falso do B5) e a identificação
 * do contato. Os quatro do contrato, mais: o mesmo número escrevendo de novo
 * não reidentifica; a cadeia de mesclagem entra; nada de dado pessoal em
 * pendência, auditoria ou log; RLS da pendência; o rollback do CRM.
 *
 * O texto chega por `processarEntrada` (o webhook, sem Redis: a fila está
 * mockada); a mídia, a transcrição e o uso de IA entram direto no banco.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda
 * com `CRM_DB_TESTS=1`. Exige as migrations 0054, 0055 e 0070 a 0073.
 */

vi.mock('#modules/nucleo/atendimento/adapters/filas.repository.js', () => ({
  enfileirarEntradas: vi.fn(),
  enfileirarMidia: vi.fn(),
  encerrarFilas: vi.fn(),
}));

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const LIMITE_ALEATORIO = 1_000_000_000;
const TAMANHO_DO_NUMERO_LOCAL = 5;
const MS_POR_DIA = 86_400_000;
const NENHUMA = 0;
const UMA = 1;
const DUAS = 2;
const TRES = 3;
const QUATRO = 4;
const TOKENS = 120;
const CUSTO = 1.25;
/** Uma chave de módulo maior que `anonimizacao_pendente.modulo` (varchar 64). */
const TAMANHO_CHAVE_INVALIDA = 70;

rodar('Anonimização do titular em todos os módulos (C4) no banco', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const provedor = criarProvedorFalso();
  const tenantId = randomUUID();
  const outroTenant = randomUUID();
  const todosOsTenants = [tenantId, outroTenant];
  const donoId = randomUUID();
  const numero = `97${randomInt(LIMITE_ALEATORIO)}1`;
  const atendimento = MODULES.find((modulo) => modulo.key === MODULO_ATENDIMENTO);
  let canalId;
  let sequencia = 0;
  let pessoaSeguinte = 0;
  /** Todo texto pessoal que os testes gravam: nenhum pode aparecer em log, pendência ou auditoria. */
  const dadosPessoais = [];
  const logs = [];

  const telefoneDe = (n) => `119222${String(n).padStart(TAMANHO_DO_NUMERO_LOCAL, '0')}`;
  const waIdDe = (n) => `55${telefoneDe(n)}`;

  /** @param {string} sql @param {...unknown} params */
  const consultar = (sql, ...params) =>
    getTenantClient(tenantId, (tx) => tx.$queryRawUnsafe(sql, ...params));

  /** O `value` da fixture de texto, do `waId`, com ids novos da Meta. */
  function textoDe(waId, corpo, nomePerfil) {
    const sufixo = `ANON${(sequencia += UMA)}`;
    const texto = JSON.stringify(valueDaFixture('texto'))
      .replaceAll(PHONE_NUMBER_ID, numero)
      .replaceAll(WA_ID, waId)
      .replaceAll('FICTICIO', sufixo);
    const value = JSON.parse(texto);

    value.messages[0].text.body = corpo;
    value.contacts[0].profile.name = nomePerfil;
    dadosPessoais.push(corpo, nomePerfil, waId);

    return value;
  }

  /**
   * Uma pessoa do CRM com telefone, que escreve pelo canal (contato e conversa
   * ligados a ela), mais uma imagem guardada no S3 falso, um áudio transcrito,
   * uma resposta do atendente e um uso de IA na conversa.
   */
  async function pessoaComConversa(nome) {
    const n = (pessoaSeguinte += UMA);
    const telefone = telefoneDe(n);

    dadosPessoais.push(nome, telefone);

    const { id: pessoaId } = await registrarNovoLead(tenantId, { nome, telefone }, donoId);
    const waId = waIdDe(n);

    await processarEntrada(textoDe(waId, `Oi, aqui é ${nome}`, `Perfil ${nome}`));

    const [contato] = await consultar(
      `SELECT id::text, lead_id::text AS "leadId" FROM modulo_atendimento.contatos_canal
       WHERE identificador_externo = $1`,
      waId,
    );

    expect(contato.leadId).toBe(pessoaId);

    await consultar(
      `UPDATE modulo_atendimento.contatos_canal SET chave_telefone = $1 WHERE id = $2::uuid`,
      telefone,
      contato.id,
    );

    const [conversa] = await consultar(
      `SELECT id::text FROM modulo_atendimento.conversas WHERE contato_id = $1::uuid`,
      contato.id,
    );
    const { arquivoId } = await guardarArquivo({
      tenantId,
      modulo: MODULO_ATENDIMENTO,
      mime: 'image/jpeg',
      buffer: amostra('image/jpeg'),
    });
    const transcricao = `Transcrição do áudio de ${nome}`;
    const resposta = `Olá ${nome}, tudo bem?`;

    dadosPessoais.push(transcricao, resposta);

    await consultar(
      `INSERT INTO modulo_atendimento.mensagens
         (tenant_id, conversa_id, canal_id, direcao, tipo, arquivo_id, external_id)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'entrada', 'imagem', $4::uuid, $5)`,
      tenantId,
      conversa.id,
      canalId,
      arquivoId,
      `wamid.IMG.${randomUUID()}`,
    );

    await consultar(
      `INSERT INTO modulo_atendimento.mensagens
         (tenant_id, conversa_id, canal_id, direcao, tipo, transcricao, erro_codigo, external_id)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'entrada', 'audio', $4, $5, $6)`,
      tenantId,
      conversa.id,
      canalId,
      transcricao,
      ERROS_DA_MENSAGEM.MIDIA_INDISPONIVEL,
      `wamid.AUD.${randomUUID()}`,
    );

    await consultar(
      `INSERT INTO modulo_atendimento.mensagens
         (tenant_id, conversa_id, canal_id, usuario_id, direcao, tipo, tipo_envio, conteudo,
          status_entrega, external_id)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, 'saida', 'texto', 'manual', $5, 'lido', $6)`,
      tenantId,
      conversa.id,
      canalId,
      donoId,
      resposta,
      `wamid.OUT.${randomUUID()}`,
    );

    // Bot (onda 6): rodada com o texto redigido, rascunho editado e transbordo com termo.
    const [entrada] = await consultar(
      `SELECT id::text FROM modulo_atendimento.mensagens
       WHERE conversa_id = $1::uuid AND direcao = 'entrada' ORDER BY created_at LIMIT 1`,
      conversa.id,
    );
    const [rodadaDoBot] = await consultar(
      `INSERT INTO modulo_atendimento.rodadas_bot
         (tenant_id, conversa_id, mensagem_id, estado, modo_ia, decisao, motivo, entrega, resposta)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'concluida', 'shadow', 'responder',
               'decisao_do_modelo', 'rascunho', $4)
       RETURNING id::text`,
      tenantId,
      conversa.id,
      entrada.id,
      `Rascunho para ${nome}`,
    );

    await consultar(
      `INSERT INTO modulo_atendimento.rascunhos_bot
         (tenant_id, conversa_id, rodada_id, estado, texto_editado, decidido_em)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'editado', $4, CURRENT_TIMESTAMP)`,
      tenantId,
      conversa.id,
      rodadaDoBot.id,
      `Editado para ${nome}`,
    );

    await consultar(
      `INSERT INTO modulo_atendimento.transbordos (tenant_id, conversa_id, gatilho, motivo, termo)
       VALUES ($1::uuid, $2::uuid, 'palavra_de_risco', 'palavra_de_risco', 'advogado')`,
      tenantId,
      conversa.id,
    );

    await consultar(
      `UPDATE modulo_atendimento.conversas
       SET aguardando_humano_desde = CURRENT_TIMESTAMP, transbordo_gatilho = 'palavra_de_risco',
           transbordo_motivo = 'palavra_de_risco', transbordo_termo = 'advogado'
       WHERE id = $1::uuid`,
      conversa.id,
    );

    await consultar(
      `INSERT INTO modulo_atendimento.uso_ia
         (tenant_id, modulo, conversa_id, modelo, tokens_entrada, tokens_saida, custo_centavos, versao_precos)
       VALUES ($1::uuid, 'atendimento', $2::uuid, 'gpt-4o-mini', $3, $3, $4, 'teste')`,
      tenantId,
      conversa.id,
      TOKENS,
      CUSTO,
    );

    return { pessoaId, waId, contatoId: contato.id, conversaId: conversa.id, arquivoId };
  }

  /** As métricas que a anonimização não pode mudar, da conversa. */
  const metricasDa = (conversaId) =>
    consultar(
      `SELECT m.id::text, m.direcao, m.tipo, m.tipo_envio, m.status_entrega, m.usuario_id::text,
              m.canal_id::text, m.created_at, v.usuario_atribuido_id::text,
              v.ultima_mensagem_em, v.created_at AS conversa_criada_em
       FROM modulo_atendimento.mensagens m
       JOIN modulo_atendimento.conversas v ON v.id = m.conversa_id
       WHERE m.conversa_id = $1::uuid ORDER BY m.id`,
      conversaId,
    );

  const pendenciasDa = (pessoaId) =>
    prisma.$queryRaw`
      SELECT * FROM public.anonimizacao_pendente
      WHERE tenant_id = ${tenantId}::uuid AND pessoa_id = ${pessoaId}::uuid
    `;

  const auditoriaDa = (pessoaId) =>
    prisma.$queryRaw`
      SELECT usuario_id, entidade, entidade_id::text, detalhes FROM audit_log
      WHERE tenant_id = ${tenantId}::uuid AND acao = ${AUDITORIA_DA_ANONIMIZACAO.ACAO}
        AND entidade_id = ${pessoaId}::uuid
    `;

  /** Uma rodada do job só nos tenants deste teste. */
  const rodada = (opcoes = {}) => processarPendencias({ tenantIds: todosOsTenants, ...opcoes });

  /** O atendimento com o gancho trocado (módulo "fora do ar"), ou o real. */
  const comGancho = (gancho) =>
    registrarModulos(
      MODULES.map((modulo) =>
        modulo.key === MODULO_ATENDIMENTO ? { ...modulo, anonimizarTitular: gancho } : modulo,
      ),
    );

  beforeAll(async () => {
    for (const nivel of ['info', 'warn', 'error']) {
      vi.spyOn(console, nivel).mockImplementation((...partes) => logs.push(partes.join(' ')));
    }

    registrarModulos(MODULES);
    configurarArmazenamento({ config: {}, provedor });

    for (const [indice, id] of todosOsTenants.entries()) {
      await prisma.tenant.create({
        data: {
          id,
          nome: `SMOKE anonimizacao ${indice}`,
          subdomain: `smoke-anon-${id.slice(0, TAMANHO_SUFIXO)}`,
        },
      });
    }

    await prisma.usuario.create({
      data: {
        id: donoId,
        tenantId,
        nome: 'Dono',
        email: `smoke-${donoId}@smoke.test`,
        role: 'DONO',
        ativo: true,
      },
    });

    await prisma.tenantModule.createMany({
      data: [
        { tenantId, moduleKey: MODULO_CRM },
        { tenantId, moduleKey: MODULO_ATENDIMENTO },
        { tenantId: outroTenant, moduleKey: MODULO_ATENDIMENTO },
      ],
    });

    await invalidarAcessoModulo(tenantId);
    await invalidarAcessoModulo(outroTenant);

    // O Assistente liga a pessoa do telefone ao contato; o bot nasce pela flag.
    await TenantManagement.atualizarFeaturesTenant(tenantId, [
      CRM_FEATURES.LGPD,
      ATENDIMENTO_FEATURES.CANAL_WHATSAPP,
      DEPENDENCIAS_DO_CRM.FEATURE_ASSISTENTE,
    ]);

    for (const modulo of MODULES.filter((item) => typeof item.reconciliar === 'function')) {
      await modulo.reconciliar?.(tenantId);
    }

    canalId = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
        VALUES (${tenantId}::uuid, 'whatsapp', 'Canal de teste', ${numero}, 'ativo')
        RETURNING id::text
      `
    )[0].id;
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    registrarModulos(MODULES);
    // Os leads do CRM têm FK composta com o tenant: saem antes dele.
    await prisma.$executeRaw`DELETE FROM modulo_atendimento.uso_ia WHERE tenant_id = ${tenantId}::uuid`;
    await prisma.$executeRaw`DELETE FROM modulo_atendimento.mensagens WHERE tenant_id = ${tenantId}::uuid`;
    await prisma.$executeRaw`DELETE FROM modulo_atendimento.conversas WHERE tenant_id = ${tenantId}::uuid`;
    await prisma.$executeRaw`DELETE FROM modulo_atendimento.contatos_canal WHERE tenant_id = ${tenantId}::uuid`;
    await prisma.$executeRaw`DELETE FROM modulo_crm.leads WHERE tenant_id = ${tenantId}::uuid`;
    await prisma.tenant.deleteMany({ where: { id: { in: todosOsTenants } } });

    const restantes = await prisma.tenant.count({ where: { id: { in: todosOsTenants } } });

    await encerrarCache();
    expect(restantes).toBe(NENHUMA);
  });

  describe('o caminho feliz', () => {
    let ana;
    let metricasAntes;

    beforeAll(async () => {
      ana = await pessoaComConversa('Ana Titular');
      metricasAntes = await metricasDa(ana.conversaId);
      expect(provedor.objetos.has(`${tenantId}/${MODULO_ATENDIMENTO}/${ana.arquivoId}`)).toBe(true);

      await anonimizarLeadDoTitular(tenantId, ana.pessoaId, donoId);
    });

    it('o CRM grava a pendência do atendimento na mesma transação, visível para a gestão', async () => {
      const [pendencia] = await pendenciasDa(ana.pessoaId);

      expect(pendencia).toMatchObject({ modulo: MODULO_ATENDIMENTO, tentativas: NENHUMA });
      expect(pendencia.concluida_em).toBeNull();

      const visiveis = await listarPendencias(tenantId);

      expect(visiveis.map((item) => item.pessoaId)).toContain(ana.pessoaId);
    });

    it('(1) o job apaga conteúdo, transcrição e mídia (do provedor e da mensagem)', async () => {
      const relatorio = await rodada();

      expect(relatorio).toMatchObject({ concluidas: UMA, falhas: [] });

      const mensagens = await consultar(
        `SELECT tipo, conteudo, transcricao, arquivo_id, erro_codigo FROM modulo_atendimento.mensagens
         WHERE conversa_id = $1::uuid`,
        ana.conversaId,
      );

      expect(mensagens).toHaveLength(QUATRO);

      for (const mensagem of mensagens) {
        expect(mensagem).toMatchObject({ conteudo: null, transcricao: null, arquivo_id: null });
      }

      // A imagem e o áudio ficam como mídia indisponível: o job de mídia não baixa de novo.
      const midias = mensagens.filter((mensagem) => ['imagem', 'audio'].includes(mensagem.tipo));

      expect(midias.map((mensagem) => mensagem.erro_codigo)).toEqual([
        ERROS_DA_MENSAGEM.MIDIA_INDISPONIVEL,
        ERROS_DA_MENSAGEM.MIDIA_INDISPONIVEL,
      ]);

      const [arquivo] = await prisma.$queryRaw`
        SELECT estado, exclusao_pendente FROM public.arquivos WHERE id = ${ana.arquivoId}::uuid
      `;

      expect(arquivo).toEqual({ estado: ESTADOS_DO_ARQUIVO.EXCLUIDO, exclusao_pendente: false });

      expect(provedor.objetos.has(`${tenantId}/${MODULO_ATENDIMENTO}/${ana.arquivoId}`)).toBe(
        false,
      );

      // Bot (onda 6): texto da rodada, texto editado do rascunho e termo do transbordo saem;
      // estado, decisão, gatilho e motivo ficam.
      const [rodadaDoBot] = await consultar(
        `SELECT resposta, decisao FROM modulo_atendimento.rodadas_bot WHERE conversa_id = $1::uuid`,
        ana.conversaId,
      );
      const [rascunho] = await consultar(
        `SELECT texto_editado, estado FROM modulo_atendimento.rascunhos_bot
         WHERE conversa_id = $1::uuid`,
        ana.conversaId,
      );
      const [transbordo] = await consultar(
        `SELECT termo, gatilho, motivo FROM modulo_atendimento.transbordos
         WHERE conversa_id = $1::uuid`,
        ana.conversaId,
      );
      const [daConversa] = await consultar(
        `SELECT transbordo_termo, transbordo_gatilho FROM modulo_atendimento.conversas
         WHERE id = $1::uuid`,
        ana.conversaId,
      );

      expect(rodadaDoBot).toEqual({ resposta: null, decisao: 'responder' });
      expect(rascunho).toEqual({ texto_editado: null, estado: 'editado' });

      expect(transbordo).toEqual({
        termo: null,
        gatilho: 'palavra_de_risco',
        motivo: 'palavra_de_risco',
      });

      expect(daConversa).toEqual({
        transbordo_termo: null,
        transbordo_gatilho: 'palavra_de_risco',
      });

      const [contato] = await consultar(
        `SELECT identificador_externo, nome_perfil, chave_telefone, lead_id::text
         FROM modulo_atendimento.contatos_canal WHERE id = $1::uuid`,
        ana.contatoId,
      );

      expect(contato).toEqual({
        identificador_externo: `${ANONIMIZACAO_DO_CONTATO.PREFIXO}${ana.contatoId}`,
        nome_perfil: null,
        chave_telefone: null,
        lead_id: ana.pessoaId,
      });

      const [auditoria] = await auditoriaDa(ana.pessoaId);

      expect(auditoria).toMatchObject({ usuario_id: null, entidade: MODULO_ATENDIMENTO });

      expect(auditoria.detalhes.afetados).toEqual({
        conversas: UMA,
        conversasResolvidas: UMA,
        mensagens: QUATRO,
        midias: UMA,
        contatos: UMA,
      });

      expect(await listarPendencias(tenantId)).not.toContainEqual(
        expect.objectContaining({ pessoaId: ana.pessoaId }),
      );
    });

    it('a conversa aberta da pessoa vira resolvida, sem mexer nas datas', async () => {
      const [conversa] = await consultar(
        `SELECT status, ultima_mensagem_em, created_at FROM modulo_atendimento.conversas
         WHERE id = $1::uuid`,
        ana.conversaId,
      );

      expect(conversa.status).toBe(STATUS_DA_CONVERSA.RESOLVIDA);
      expect(conversa.ultima_mensagem_em).toEqual(metricasAntes[0].ultima_mensagem_em);
      expect(conversa.created_at).toEqual(metricasAntes[0].conversa_criada_em);
    });

    it('(2) as métricas ficam: mensagens, tipos, direção, datas, canal, quem atendeu, entrega e IA', async () => {
      expect(await metricasDa(ana.conversaId)).toEqual(metricasAntes);

      const [porCanal] = await consultar(
        `SELECT count(*)::int AS mensagens, count(DISTINCT conversa_id)::int AS conversas
         FROM modulo_atendimento.mensagens WHERE canal_id = $1::uuid AND conversa_id = $2::uuid`,
        canalId,
        ana.conversaId,
      );

      expect(porCanal).toEqual({ mensagens: QUATRO, conversas: UMA });

      const [uso] = await consultar(
        `SELECT conversa_id::text, tokens_entrada FROM modulo_atendimento.uso_ia
         WHERE conversa_id = $1::uuid`,
        ana.conversaId,
      );

      expect(uso).toEqual({ conversa_id: ana.conversaId, tokens_entrada: TOKENS });
    });

    it('(3) rodar duas vezes não falha nem duplica a auditoria', async () => {
      expect(await rodada()).toMatchObject({ tentadas: NENHUMA });

      // O gancho chamado de novo, direto: tudo zerado, sem erro.
      expect(await anonimizarTitular({ tenantId, pessoaId: ana.pessoaId })).toEqual({
        afetados: {
          conversas: NENHUMA,
          conversasResolvidas: NENHUMA,
          mensagens: NENHUMA,
          midias: NENHUMA,
          contatos: NENHUMA,
        },
      });

      expect(await auditoriaDa(ana.pessoaId)).toHaveLength(UMA);

      // Concluir de novo a mesma pendência (corrida entre instâncias) não grava outra auditoria.
      const [pendencia] = await pendenciasDa(ana.pessoaId);

      expect(
        await concluirPendencia(tenantId, {
          id: pendencia.id,
          pessoaId: ana.pessoaId,
          modulo: MODULO_ATENDIMENTO,
          afetados: {},
          agora: new Date(),
        }),
      ).toBe(false);

      expect(await auditoriaDa(ana.pessoaId)).toHaveLength(UMA);
    });

    it('download em andamento não religa mídia à mensagem já anonimizada', async () => {
      const [imagem] = await consultar(
        `SELECT id::text FROM modulo_atendimento.mensagens
         WHERE conversa_id = $1::uuid AND tipo = 'imagem'`,
        ana.conversaId,
      );
      const { arquivoId } = await guardarArquivo({
        tenantId,
        modulo: MODULO_ATENDIMENTO,
        mime: 'image/jpeg',
        buffer: amostra('image/jpeg'),
      });

      expect(await gravarArquivoDaMensagem(tenantId, imagem.id, arquivoId)).toBe(false);

      const [depois] = await consultar(
        `SELECT arquivo_id FROM modulo_atendimento.mensagens WHERE id = $1::uuid`,
        imagem.id,
      );

      expect(depois.arquivo_id).toBeNull();
    });

    it('anonimizar de novo: 409 no CRM e a pendência não duplica', async () => {
      await expect(anonimizarLeadDoTitular(tenantId, ana.pessoaId, donoId)).rejects.toMatchObject({
        statusCode: HTTP_STATUS.CONFLICT,
      });

      const repetidas = await getTenantClient(tenantId, (tx) =>
        registrarPendencias(tx, { tenantId, pessoaIds: [ana.pessoaId] }),
      );

      expect(repetidas).toBe(NENHUMA);
      expect(await pendenciasDa(ana.pessoaId)).toHaveLength(UMA);
    });

    it('o mesmo número escrevendo de novo cria contato e conversa novos, sem a pessoa anonimizada', async () => {
      await processarEntrada(textoDe(ana.waId, 'Voltei, sou eu de novo', 'Perfil Ana Titular'));

      const novos = await consultar(
        `SELECT c.id::text, c.lead_id::text AS "leadId", v.id::text AS "conversaId"
         FROM modulo_atendimento.contatos_canal c
         JOIN modulo_atendimento.conversas v ON v.contato_id = c.id
         WHERE c.identificador_externo = $1`,
        ana.waId,
      );

      expect(novos).toHaveLength(UMA);
      expect(novos[0].id).not.toBe(ana.contatoId);
      expect(novos[0].conversaId).not.toBe(ana.conversaId);
      expect(novos[0].leadId).not.toBe(ana.pessoaId);

      const [antigo] = await consultar(
        `SELECT count(*)::int AS total FROM modulo_atendimento.mensagens WHERE conversa_id = $1::uuid`,
        ana.conversaId,
      );

      expect(antigo.total).toBe(QUATRO);
    });
  });

  it('pessoas mescladas: a cadeia inteira tem pendência e o contato do mesclado também é limpo', async () => {
    const principal = await pessoaComConversa('Bruno Principal');
    const mesclado = await pessoaComConversa('Otávio Segundo');

    await mesclarLeads(
      tenantId,
      { principalId: principal.pessoaId, secundarioId: mesclado.pessoaId },
      donoId,
    );

    await anonimizarLeadDoTitular(tenantId, principal.pessoaId, donoId);
    expect(await pendenciasDa(mesclado.pessoaId)).toHaveLength(UMA);
    expect(await rodada()).toMatchObject({ concluidas: DUAS, falhas: [] });

    const contatos = await consultar(
      `SELECT id::text, identificador_externo, nome_perfil FROM modulo_atendimento.contatos_canal
       WHERE id = ANY($1::uuid[])`,
      [principal.contatoId, mesclado.contatoId],
    );

    expect(contatos).toHaveLength(DUAS);

    for (const contato of contatos) {
      expect(contato.identificador_externo).toBe(`${ANONIMIZACAO_DO_CONTATO.PREFIXO}${contato.id}`);
      expect(contato.nome_perfil).toBeNull();
    }

    const [restante] = await consultar(
      `SELECT count(*)::int AS total FROM modulo_atendimento.mensagens
       WHERE conversa_id = ANY($1::uuid[]) AND (conteudo IS NOT NULL OR transcricao IS NOT NULL)`,
      [principal.conversaId, mesclado.conversaId],
    );

    expect(restante.total).toBe(NENHUMA);
  });

  it('(4) módulo fora do ar: pendência visível com o código, aviso na 5ª falha (uma vez) e reprocesso limpa', async () => {
    const carla = await pessoaComConversa('Carla Pendente');

    await anonimizarLeadDoTitular(tenantId, carla.pessoaId, donoId);

    comGancho(async () => {
      throw Object.assign(new Error(`fora do ar para ${carla.waId}`), { code: 'ATENDIMENTO_FORA' });
    });

    const inicio = Date.now();
    const emDias = (dias) => new Date(inicio + dias * MS_POR_DIA);
    const limite = ANONIMIZACAO_PENDENTE.FALHAS_ATE_O_AVISO;

    for (let falha = 1; falha <= limite + UMA; falha += UMA) {
      const relatorio = await rodada({ agora: emDias(falha) });

      expect(relatorio.falhas).toEqual([{ tenantId, erro: 'atendimento/ATENDIMENTO_FORA' }]);

      if (falha === UMA) {
        const [visivel] = (await listarPendencias(tenantId)).filter(
          (item) => item.pessoaId === carla.pessoaId,
        );

        expect(visivel).toMatchObject({
          modulo: MODULO_ATENDIMENTO,
          tentativas: UMA,
          ultimoErro: 'ATENDIMENTO_FORA',
        });

        expect(Object.keys(visivel).sort()).toEqual(
          [
            'criadaEm',
            'id',
            'modulo',
            'pessoaId',
            'proximaTentativaEm',
            'tentativas',
            'ultimoErro',
          ].sort(),
        );
      }
    }

    const [pendencia] = await pendenciasDa(carla.pessoaId);

    expect(pendencia).toMatchObject({ tentativas: limite + UMA, ultimo_erro: 'ATENDIMENTO_FORA' });
    expect(pendencia.avisada_em).not.toBeNull();

    // Depois do aviso, a próxima é dali a 6 h.
    expect(pendencia.proxima_tentativa_em.getTime() - emDias(limite + UMA).getTime()).toBe(
      ANONIMIZACAO_PENDENTE.ESPERA_DEPOIS_DO_AVISO_SEGUNDOS * TIME_UNITS.MILLISECONDS_PER_SECOND,
    );

    const avisos = await prisma.$queryRaw`
      SELECT usuario_id::text, titulo, corpo, dados FROM notificacoes
      WHERE tenant_id = ${tenantId}::uuid AND tipo = ${AVISO_DE_ANONIMIZACAO_PENDENTE.TIPO}
    `;

    expect(avisos).toEqual([
      {
        usuario_id: donoId,
        titulo: AVISO_DE_ANONIMIZACAO_PENDENTE.TITULO,
        corpo: AVISO_DE_ANONIMIZACAO_PENDENTE.CORPO,
        dados: { pendenciaId: pendencia.id },
      },
    ]);

    // O módulo volta: o reprocesso conclui e a pendência some da lista.
    comGancho(atendimento?.anonimizarTitular);
    expect(await rodada({ agora: emDias(limite + TRES) })).toMatchObject({ concluidas: UMA });

    expect(await listarPendencias(tenantId)).not.toContainEqual(
      expect.objectContaining({ pessoaId: carla.pessoaId }),
    );

    const [mensagem] = await consultar(
      `SELECT count(*)::int AS total FROM modulo_atendimento.mensagens
       WHERE conversa_id = $1::uuid AND conteudo IS NOT NULL`,
      carla.conversaId,
    );

    expect(mensagem.total).toBe(NENHUMA);
    expect(await auditoriaDa(carla.pessoaId)).toHaveLength(UMA);
  });

  it('purga da lixeira: lead com anonimização pendente fica; concluída, sai na rodada seguinte', async () => {
    const depoisDoPrazo = new Date(Date.now() + MS_POR_DIA);

    // A lixeira começa vazia (o mesclado de um teste anterior, já concluído, sai aqui).
    await purgarLixeira(tenantId, depoisDoPrazo);

    const eli = await pessoaComConversa('Eli Lixeira');

    await excluirLead(tenantId, eli.pessoaId, donoId);
    await anonimizarLeadDoTitular(tenantId, eli.pessoaId, donoId);

    const leadExiste = async () =>
      (
        await prisma.$queryRaw`
          SELECT count(*)::int AS total FROM modulo_crm.leads WHERE id = ${eli.pessoaId}::uuid
        `
      )[0].total;

    // Módulo fora do ar: a pendência segue aberta e a purga pula o lead.
    comGancho(async () => {
      throw Object.assign(new Error('fora'), { code: 'ATENDIMENTO_FORA' });
    });

    await rodada();
    expect(await purgarLixeira(tenantId, depoisDoPrazo)).toBe(NENHUMA);
    expect(await leadExiste()).toBe(UMA);

    // O módulo volta e conclui: a rodada seguinte da purga apaga o lead.
    comGancho(atendimento?.anonimizarTitular);

    expect(await rodada({ agora: new Date(Date.now() + MS_POR_DIA) })).toMatchObject({
      concluidas: UMA,
    });

    const [contato] = await consultar(
      `SELECT identificador_externo FROM modulo_atendimento.contatos_canal WHERE id = $1::uuid`,
      eli.contatoId,
    );

    expect(contato.identificador_externo).toBe(
      `${ANONIMIZACAO_DO_CONTATO.PREFIXO}${eli.contatoId}`,
    );

    expect(await purgarLixeira(tenantId, depoisDoPrazo)).toBe(UMA);
    expect(await leadExiste()).toBe(NENHUMA);
  });

  it('falha ao gravar a pendência desfaz a anonimização do CRM (mesma transação)', async () => {
    const dani = await pessoaComConversa('Dani Rollback');
    const chaveInvalida = 'x'.repeat(TAMANHO_CHAVE_INVALIDA);

    registrarModulos([
      ...MODULES,
      {
        key: chaveInvalida,
        name: 'Módulo com chave longa demais',
        registerRoutes: () => {},
        anonimizarTitular: async () => ({ afetados: {} }),
      },
    ]);

    try {
      await expect(anonimizarLeadDoTitular(tenantId, dani.pessoaId, donoId)).rejects.toThrow();
    } finally {
      registrarModulos(MODULES);
    }

    const [lead] = await prisma.$queryRaw`
      SELECT nome, telefone, anonimizado_em FROM modulo_crm.leads WHERE id = ${dani.pessoaId}::uuid
    `;

    expect(lead).toMatchObject({ nome: 'Dani Rollback', anonimizado_em: null });
    expect(lead.telefone).not.toBeNull();
    expect(await pendenciasDa(dani.pessoaId)).toHaveLength(NENHUMA);
  });

  it('nada de dado pessoal na pendência, na auditoria nem no log', async () => {
    const pendencias = await prisma.$queryRaw`
      SELECT * FROM public.anonimizacao_pendente WHERE tenant_id = ${tenantId}::uuid
    `;
    const auditorias = await prisma.$queryRaw`
      SELECT acao, entidade, entidade_id::text, detalhes FROM audit_log
      WHERE tenant_id = ${tenantId}::uuid AND acao = ${AUDITORIA_DA_ANONIMIZACAO.ACAO}
    `;

    expect(pendencias.length).toBeGreaterThan(NENHUMA);
    expect(auditorias.length).toBeGreaterThan(NENHUMA);

    const texto = JSON.stringify({ pendencias, auditorias, logs });

    for (const dado of dadosPessoais) {
      expect(texto).not.toContain(dado);
    }

    for (const { detalhes } of auditorias) {
      expect(Object.keys(detalhes).sort()).toEqual(['afetados', 'pendenciaId']);
      expect(Object.values(detalhes.afetados).every(Number.isInteger)).toBe(true);
    }
  });

  it('RLS: o outro tenant não vê nem grava pendência deste', async () => {
    const vistas = await getTenantClient(
      outroTenant,
      (tx) => tx.$queryRaw`SELECT id FROM public.anonimizacao_pendente`,
    );

    expect(vistas).toHaveLength(NENHUMA);
    expect(await listarPendencias(outroTenant)).toEqual([]);

    await expect(
      getTenantClient(
        outroTenant,
        (tx) => tx.$executeRaw`
          INSERT INTO public.anonimizacao_pendente (tenant_id, pessoa_id, modulo)
          VALUES (${tenantId}::uuid, ${randomUUID()}::uuid, 'atendimento')
        `,
      ),
    ).rejects.toThrow();
  });
});
