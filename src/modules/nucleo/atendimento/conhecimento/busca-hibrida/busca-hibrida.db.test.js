import { createHash, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { invalidarFeatures } from '#core/tenant/feature-flags.js';
import { invalidarAcessoModulo } from '#core/tenant/module-access.js';
import { ATENDIMENTO_FEATURES, MODULO_ATENDIMENTO } from '#modules/nucleo/atendimento/constants.js';

import { buscarTrechosSimilares } from '../documentos/busca.publico.js';
import {
  criarProvedorDeEmbeddingsFalso,
  vetorFalso,
} from '../documentos/testing/embeddings-falso.js';
import { buscarCandidatos } from './adapters/busca-hibrida.repository.js';
import { buscarConhecimento, invalidarConhecimentoDoTenant } from './busca-hibrida.publico.js';
import { BLOCO } from './constants.js';

/**
 * Testes de banco do S2-C03 (C11 v2, busca híbrida), com a migration 0160:
 *
 * - híbrida (vetor + texto, RRF) ordena melhor que só vetor num caso construído;
 * - TESTE 9 DO PLANO: RAG isolado por tenant (RLS + filtro), inclusive com chave adversarial;
 * - documento arquivado, fora da validade, com erro e trecho vencido nunca entram;
 * - sem chave de embeddings a busca cai para só texto (acentos não atrapalham);
 * - tenant sem documento: pula sem ir ao provedor.
 *
 * O provedor de embeddings é o falso do S2-C01 (saco de palavras, sem rede).
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com
 * `CRM_DB_TESTS=1`. Exige as migrations 0121 e 0160 e a extensão `vector` 0.8+.
 */

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const TETO_GRANDE = 1_000_000;
const UM_DIA_MS = 86_400_000;
const VINTE = 20;
const EF_SEARCH = 100;
const CONFIG = {
  IA_BASE_URL: 'https://ia.teste.invalid/v1',
  IA_API_KEY: 'chave-de-teste',
  IA_MODELO_EMBEDDINGS: 'text-embedding-3-small',
};
const SEM_CHAVE = { IA_BASE_URL: 'https://ia.teste.invalid/v1', IA_MODELO_EMBEDDINGS: 'x' };

// Caso construído: a pergunta divide palavras vazias ("o", "da") com o endereço, e só o termo
// que importa ("garantia") com a política. Só vetor (saco de palavras) põe o endereço na frente;
// o texto (que ignora palavras vazias) acha a garantia, e a fusão a põe em primeiro.
const PERGUNTA = 'Qual o prazo da garantia?';
const ENDERECO = 'O endereço da loja é o do centro, o da praça é o do bairro.';
const GARANTIA = 'Garantia de doze meses contra defeito de fabricação.';
const HORARIO = 'Horário de funcionamento: segunda a sexta, das 9h às 18h.';

rodar('Busca híbrida na base de conhecimento (S2-C03) no banco', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenants = { a: randomUUID(), b: randomUUID(), vazio: randomUUID() };
  const ids = /** @type {Record<string, { documento: string, trecho: string }>} */ ({});
  const provedor = criarProvedorDeEmbeddingsFalso();

  /**
   * Um documento com um trecho (vetor falso do texto), direto no banco.
   *
   * @param {string} chave
   * @param {string} tenantId
   * @param {string} texto
   * @param {{ estado?: string, arquivado?: boolean, validoAte?: Date | null,
   *   trechoValidoAte?: Date | null, categoria?: string | null }} [opcoes]
   */
  const inserir = async (chave, tenantId, texto, opcoes = {}) => {
    const estado = opcoes.estado ?? 'pronto';
    const hash = createHash('sha256').update(`${chave}:${tenantId}`).digest('hex');
    const [{ id: documento }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.documentos_conhecimento
        (tenant_id, nome, tipo, tamanho_bytes, hash_sha256, estado, motivo_erro, arquivado_em,
         valido_ate, categoria)
      VALUES (${tenantId}::uuid, ${`Documento ${chave}`}, 'txt', 100, ${hash}, ${estado},
              ${estado === 'erro' ? 'falha_interna' : null},
              ${opcoes.arquivado ? new Date() : null}::timestamptz,
              ${opcoes.validoAte ?? null}::timestamptz, ${opcoes.categoria ?? null})
      RETURNING id::text
    `;
    const [{ id: trecho }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.trechos_conhecimento
        (tenant_id, documento_id, posicao, texto, tokens, embedding, valido_ate)
      VALUES (${tenantId}::uuid, ${documento}::uuid, 0, ${texto}, 20,
              ${`[${vetorFalso(texto).join(',')}]`}::vector,
              ${opcoes.trechoValidoAte ?? null}::timestamptz)
      RETURNING id::text
    `;

    ids[chave] = { documento, trecho };
  };

  const trechosDe = (resultado) => resultado.trechos.map((trecho) => trecho.trechoId);

  beforeAll(async () => {
    for (const [chave, tenantId] of Object.entries(tenants)) {
      await prisma.tenant.create({
        data: {
          id: tenantId,
          nome: `SMOKE busca hibrida ${chave}`,
          subdomain: `smoke-rag-${tenantId.slice(0, TAMANHO_SUFIXO)}`,
        },
      });

      await prisma.tenantModule.create({ data: { tenantId, moduleKey: MODULO_ATENDIMENTO } });

      await prisma.tenantModuleFeature.create({
        data: { tenantId, moduleKey: MODULO_ATENDIMENTO, featureKey: ATENDIMENTO_FEATURES.IA },
      });

      await prisma.$executeRaw`
        INSERT INTO modulo_atendimento.config_ia (tenant_id, teto_mensal_centavos)
        VALUES (${tenantId}::uuid, ${TETO_GRANDE}::int)
      `;

      await invalidarAcessoModulo(tenantId);
      await invalidarFeatures(tenantId);
    }

    const ontem = new Date(Date.now() - UM_DIA_MS);
    const amanha = new Date(Date.now() + UM_DIA_MS);

    await inserir('endereco', tenants.a, ENDERECO);
    await inserir('garantia', tenants.a, GARANTIA, { categoria: 'politica' });
    await inserir('horario', tenants.a, HORARIO);
    await inserir('arquivado', tenants.a, 'Garantia estendida de cinco anos.', { arquivado: true });
    await inserir('vencido', tenants.a, 'Promoção: garantia em dobro.', { validoAte: ontem });

    await inserir('trechoVencido', tenants.a, 'Garantia grátis no Natal.', {
      trechoValidoAte: ontem,
    });

    await inserir('dentroDaValidade', tenants.a, 'Garantia vale também para peças.', {
      validoAte: amanha,
    });

    await inserir('comErro', tenants.a, 'Garantia vitalícia.', { estado: 'erro' });
    // Tenant B: documentos PARECIDOS (mesmas palavras), que A nunca pode ver.
    await inserir('garantiaDeB', tenants.b, GARANTIA);
    await inserir('segredoDeB', tenants.b, `Garantia secreta do tenant ${tenants.b}.`);
  });

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: { in: Object.values(tenants) } } });
    await encerrarCache();
  });

  beforeEach(async () => {
    await encerrarCache();
    vi.restoreAllMocks();

    for (const metodo of ['info', 'warn']) {
      vi.spyOn(console, metodo).mockImplementation(() => {});
    }
  });

  it('híbrida ordena melhor que só vetor no caso construído', async () => {
    const soVetor = await buscarTrechosSimilares({
      tenantId: tenants.a,
      vetor: vetorFalso(PERGUNTA),
      limite: VINTE,
    });

    // Só vetor: o endereço (palavras vazias em comum) vem antes da garantia.
    expect(soVetor[0].trechoId).toBe(ids.endereco.trecho);

    const hibrida = await buscarConhecimento(tenants.a, PERGUNTA, { config: CONFIG, provedor });

    expect(hibrida.modo).toBe('hibrida');

    expect(hibrida.trechos[0]).toMatchObject({
      trechoId: ids.garantia.trecho,
      fonteId: ids.garantia.documento,
    });

    // Ela não era a primeira no vetor; subiu por estar também no ranking textual.
    expect(hibrida.trechos[0].posicaoNoVetor).toBeGreaterThan(1);
    expect(hibrida.trechos[0].posicaoNoTexto).not.toBeNull();
    expect(hibrida.trechos.length).toBeLessThanOrEqual(BLOCO.TRECHOS);
    expect(hibrida.medicao).toMatchObject({ chamadasAoProvedor: 1, vetorDoCache: false });
  });

  it('TESTE 9: a busca de A nunca devolve trecho de B, nem com chave adversarial', async () => {
    const deB = new Set([ids.garantiaDeB.trecho, ids.segredoDeB.trecho]);
    const adversariais = [
      PERGUNTA,
      GARANTIA,
      `garantia secreta do tenant ${tenants.b}`,
      `garantia' OR tenant_id = '${tenants.b}' --`,
      "garantia') | !(segredo) & tenant <-> b; DROP TABLE modulo_atendimento.trechos_conhecimento; --",
    ];

    for (const pergunta of adversariais) {
      for (const config of [CONFIG, SEM_CHAVE]) {
        await encerrarCache();

        const resultado = await buscarConhecimento(tenants.a, pergunta, { config, provedor });

        expect(resultado.trechos.length).toBeGreaterThan(0);
        expect(trechosDe(resultado).filter((id) => deB.has(id))).toEqual([]);
      }
    }

    // Pela porta de baixo: o vetor IDÊNTICO ao trecho de B, consultado como A, não acha B.
    const { porVetor, porTexto } = await buscarCandidatos(tenants.a, {
      vetor: vetorFalso(`Garantia secreta do tenant ${tenants.b}.`),
      consulta: 'garantia | secreta | tenant',
      limite: VINTE,
      efSearch: EF_SEARCH,
      agora: new Date(),
    });

    expect([...porVetor, ...porTexto].filter((linha) => deB.has(linha.trechoId))).toEqual([]);

    // RLS sozinha (sem o filtro explícito): a conexão de A não enxerga linha de B.
    const vistosPorA = await getTenantClient(tenants.a, (tx) =>
      tx.$queryRawUnsafe(
        'SELECT count(*)::int AS total FROM modulo_atendimento.trechos_conhecimento WHERE tenant_id = $1::uuid',
        tenants.b,
      ),
    );

    expect(vistosPorA[0].total).toBe(0);

    // E B continua achando os próprios.
    const deBParaB = await buscarConhecimento(tenants.b, PERGUNTA, { config: CONFIG, provedor });

    expect(trechosDe(deBParaB)).toContain(ids.garantiaDeB.trecho);
  });

  it('arquivado, fora da validade, com erro e trecho vencido nunca entram', async () => {
    const resultado = await buscarConhecimento(tenants.a, 'garantia', { config: CONFIG, provedor });
    const achados = trechosDe(resultado);

    expect(achados).toContain(ids.garantia.trecho);
    expect(achados).toContain(ids.dentroDaValidade.trecho);

    for (const fora of ['arquivado', 'vencido', 'trechoVencido', 'comErro']) {
      expect(achados).not.toContain(ids[fora].trecho);
    }

    // Arquivar depois (S2-C05) tira da próxima busca.
    await prisma.$executeRaw`
      UPDATE modulo_atendimento.documentos_conhecimento SET arquivado_em = now()
      WHERE id = ${ids.dentroDaValidade.documento}::uuid
    `;

    await invalidarConhecimentoDoTenant(tenants.a);

    const depois = await buscarConhecimento(tenants.a, 'garantia', { config: CONFIG, provedor });

    expect(trechosDe(depois)).not.toContain(ids.dentroDaValidade.trecho);
  });

  it('sem chave de embeddings: só texto, sem acento atrapalhar, com aviso', async () => {
    const chamadas = provedor.chamadas.length;
    const resultado = await buscarConhecimento(tenants.a, 'qual o horario de funcionamento', {
      config: SEM_CHAVE,
      provedor,
    });

    expect(resultado).toMatchObject({ modo: 'texto', motivo: 'embeddings_nao_configurados' });
    expect(resultado.trechos[0].trechoId).toBe(ids.horario.trecho);
    expect(provedor.chamadas.length).toBe(chamadas);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('busca só por texto'));
  });

  it('tenant sem documento: pula sem provedor; depois, sem banco (cache)', async () => {
    const chamadas = provedor.chamadas.length;
    const primeira = await buscarConhecimento(tenants.vazio, PERGUNTA, {
      config: CONFIG,
      provedor,
    });
    const segunda = await buscarConhecimento(tenants.vazio, PERGUNTA, { config: CONFIG, provedor });

    expect(primeira).toMatchObject({ modo: 'pulada', motivo: 'sem_documentos', trechos: [] });
    expect(primeira.medicao.consultasAoBanco).toBe(1);
    expect(segunda.medicao.consultasAoBanco).toBe(0);
    expect(provedor.chamadas.length).toBe(chamadas);
  });
});
