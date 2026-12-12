import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { MODULES } from '#api/modules.js';
import { configurarArmazenamento } from '#core/armazenamento/armazenamento.js';
import { criarProvedorFalso } from '#core/armazenamento/testing/s3-falso.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { registrarModulos } from '#core/registry/modules.js';
import { invalidarFeatures } from '#core/tenant/feature-flags.js';
import { invalidarAcessoModulo } from '#core/tenant/module-access.js';
import { ATENDIMENTO_FEATURES, MODULO_ATENDIMENTO } from '#modules/nucleo/atendimento/constants.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import { enfileirarDocumento } from './adapters/fila-de-documentos.adapter.js';
import { buscarPorPergunta, buscarTrechosSimilares } from './busca.publico.js';
import { EMBEDDINGS, MOTIVOS_DE_ERRO } from './constants.js';
import {
  enviarDocumento,
  excluirDocumentoDaBase,
  obterDocumento,
  reprocessarDocumento,
} from './services/documentos.service.js';
import { processarDocumento } from './services/processamento.service.js';
import { docxDeTeste, pdfCifrado, pdfDeTeste } from './testing/amostras.js';
import { criarProvedorDeEmbeddingsFalso, vetorFalso } from './testing/embeddings-falso.js';

const DOIS = 2;
const TRES = 3;
const VINTE = 20;

/**
 * Testes de banco do S2-C01 (documentos e trechos da base de conhecimento): envio, job,
 * reprocessamento sem duplicar, custo no C6, exclusão, busca vetorial e isolamento de tenant
 * (teste 9 da sprint). Armazenamento (S3 falso), fila e provedor de embeddings (falso e
 * determinístico) não tocam a rede.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com
 * `CRM_DB_TESTS=1`. Exige a migration 0121 e a extensão `vector` 0.8+.
 */

vi.mock('./adapters/fila-de-documentos.adapter.js', () => ({
  enfileirarDocumento: vi.fn(),
  encerrarFilaDeDocumentos: vi.fn(),
}));

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const TETO_GRANDE = 1_000_000;
const CONFIG = {
  IA_BASE_URL: 'https://ia.teste.invalid/v1',
  IA_API_KEY: 'chave-de-teste',
  IA_MODELO_EMBEDDINGS: 'text-embedding-3-small',
};
const HORARIO = 'Abrimos de segunda a sexta das 9h às 18h. Aos sábados abrimos das 9h ao meio-dia.';
const PRECOS = 'A consulta custa 150 reais e o retorno em até 30 dias é gratuito.';
const ENTREGA =
  'Entregamos em toda a cidade em até dois dias úteis, com frete grátis acima de 200 reais.';
const PARAGRAFOS_GRANDES = 30;

rodar('Documentos da base de conhecimento (S2-C01) no banco', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenants = { a: randomUUID(), b: randomUUID(), vazio: randomUUID() };
  const donoA = randomUUID();
  const s3 = criarProvedorFalso();
  let provedor = criarProvedorDeEmbeddingsFalso();
  let app;

  /** @param {string} tenantId @param {string} sql @param {...unknown} params */
  const consultar = (tenantId, sql, ...params) =>
    getTenantClient(tenantId, (tx) => tx.$queryRawUnsafe(sql, ...params));

  /** @param {string} tenantId @param {string} documentoId */
  const contarTrechos = async (tenantId, documentoId) =>
    (
      await consultar(
        tenantId,
        'SELECT count(*)::int AS total FROM modulo_atendimento.trechos_conhecimento WHERE documento_id = $1::uuid',
        documentoId,
      )
    )[0].total;

  /** @param {string} tenantId */
  const usoDeEmbeddings = async (tenantId) =>
    (
      await consultar(
        tenantId,
        `SELECT count(*)::int AS total, COALESCE(sum(tokens_entrada), 0)::int AS tokens
         FROM modulo_atendimento.uso_ia WHERE modelo = 'text-embedding-3-small'`,
      )
    )[0];

  /** @param {string} tenantId @param {number | null} teto */
  const definirTeto = (tenantId, teto) => prisma.$executeRaw`
    INSERT INTO modulo_atendimento.config_ia (tenant_id, teto_mensal_centavos)
    VALUES (${tenantId}::uuid, ${teto}::int)
    ON CONFLICT (tenant_id) DO UPDATE SET teto_mensal_centavos = EXCLUDED.teto_mensal_centavos
  `;

  /** @param {string} tenantId @param {Buffer | string} conteudo @param {string} nome */
  const enviar = (tenantId, conteudo, nome) =>
    enviarDocumento({
      tenantId,
      usuarioId: tenantId === tenants.a ? donoA : null,
      arquivo: { buffer: Buffer.from(conteudo), nome },
    });

  /** @param {{ id: string, versao: number }} documento @param {string} tenantId */
  const processar = (documento, tenantId, opcoes = {}) =>
    processarDocumento(
      { tenantId, documentoId: documento.id, versao: documento.versao },
      { config: CONFIG, provedor, dormir: async () => {}, ...opcoes },
    );

  beforeAll(async () => {
    registrarModulos(MODULES);

    // O job lê o original pela URL assinada do C5: o S3 falso responde.
    vi.stubGlobal('fetch', async (url) => {
      const lido = s3.ler(String(url));

      return lido
        ? { ok: true, status: HTTP_STATUS.OK, arrayBuffer: async () => lido.corpo }
        : { ok: false, status: HTTP_STATUS.NOT_FOUND };
    });

    for (const [chave, tenantId] of Object.entries(tenants)) {
      await prisma.tenant.create({
        data: {
          id: tenantId,
          nome: `SMOKE conhecimento ${chave}`,
          subdomain: `smoke-kb-${tenantId.slice(0, TAMANHO_SUFIXO)}`,
        },
      });

      await prisma.tenantModule.create({ data: { tenantId, moduleKey: MODULO_ATENDIMENTO } });

      await prisma.tenantModuleFeature.create({
        data: { tenantId, moduleKey: MODULO_ATENDIMENTO, featureKey: ATENDIMENTO_FEATURES.IA },
      });

      await invalidarAcessoModulo(tenantId);
      await invalidarFeatures(tenantId);
      await definirTeto(tenantId, TETO_GRANDE);
    }

    await prisma.usuario.create({
      data: {
        id: donoA,
        tenantId: tenants.a,
        nome: 'Dono A',
        email: `${donoA}@smoke.test`,
        role: ROLES.DONO,
      },
    });

    app = await buildApp({
      config: loadEnv({
        NODE_ENV: 'test',
        JWT_SECRET: 'access-secret-with-at-least-32-characters',
        JWT_REFRESH_SECRET: 'refresh-secret-with-at-least-32-characters',
      }),
      logger: false,
    });

    // Depois do `buildApp`, que configura o armazenamento pelo ambiente.
    configurarArmazenamento({ config: {}, provedor: s3 });
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    await prisma.tenant.deleteMany({ where: { id: { in: Object.values(tenants) } } });
    await app?.close();
    await encerrarCache();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(enfileirarDocumento).mockResolvedValue(undefined);
    provedor = criarProvedorDeEmbeddingsFalso();
  });

  it('pelo HTTP: DONO envia TXT (201, enviado, na fila); C5 guarda text/plain', async () => {
    const token = signAccessToken(app, { tenantId: tenants.a, userId: donoA, role: 'DONO' });
    const fronteira = 'xKBx';
    const corpo = Buffer.from(
      `--${fronteira}\r\nContent-Disposition: form-data; name="arquivo"; filename="../horario.txt"\r\nContent-Type: text/plain\r\n\r\n${HORARIO}\r\n--${fronteira}--\r\n`,
    );
    const resposta = await app.inject({
      method: 'POST',
      url: '/atendimento/conhecimento/documentos',
      payload: corpo,
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': `multipart/form-data; boundary=${fronteira}`,
      },
    });

    expect(resposta.statusCode).toBe(HTTP_STATUS.CREATED);

    const documento = resposta.json().data;

    expect(documento).toMatchObject({
      nome: 'horario.txt',
      tipo: 'txt',
      estado: 'enviado',
      versao: 1,
    });

    expect(enfileirarDocumento).toHaveBeenCalledWith({
      tenantId: tenants.a,
      documentoId: documento.id,
      versao: 1,
    });

    const [arquivo] = await consultar(
      tenants.a,
      `SELECT a.mime, a.estado FROM public.arquivos a
       JOIN modulo_atendimento.documentos_conhecimento d ON d.arquivo_id = a.id
       WHERE d.id = $1::uuid`,
      documento.id,
    );

    expect(arquivo).toEqual({ mime: 'text/plain', estado: 'disponivel' });

    // O job: pronto, trechos com vetor de 1.536 e custo no C6 do tenant.
    await expect(processar(documento, tenants.a)).resolves.toMatchObject({ resultado: 'pronto' });

    const pronto = await obterDocumento(tenants.a, documento.id);
    const [{ dimensoes }] = await consultar(
      tenants.a,
      'SELECT DISTINCT vector_dims(embedding) AS dimensoes FROM modulo_atendimento.trechos_conhecimento WHERE documento_id = $1::uuid',
      documento.id,
    );

    expect(pronto).toMatchObject({ estado: 'pronto', totalTrechos: 1, motivoErro: null });
    expect(dimensoes).toBe(EMBEDDINGS.DIMENSOES);
    expect(await contarTrechos(tenants.a, documento.id)).toBe(1);
    expect((await usoDeEmbeddings(tenants.a)).total).toBe(1);
    expect((await usoDeEmbeddings(tenants.a)).tokens).toBe(pronto.totalTokens);
  });

  it('mesmo conteúdo de novo no tenant: 409 com o id; em outro tenant entra', async () => {
    const primeiro = await enviar(tenants.a, PRECOS, 'precos.txt');

    await processar(primeiro, tenants.a);

    await expect(enviar(tenants.a, PRECOS, 'outro-nome.txt')).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
      details: { documentoId: primeiro.id },
    });

    await expect(enviar(tenants.b, PRECOS, 'precos.txt')).resolves.toMatchObject({
      estado: 'enviado',
    });
  });

  it('reprocessar não duplica: nova versão troca os trechos inteiros', async () => {
    const texto = Array.from(
      { length: PARAGRAFOS_GRANDES },
      (_, indice) => `${indice}. ${ENTREGA} ${'Detalhe da entrega. '.repeat(VINTE)}`,
    ).join('\n\n');
    const documento = await enviar(tenants.a, texto, 'entrega.txt');

    await processar(documento, tenants.a);

    const primeira = await obterDocumento(tenants.a, documento.id);

    expect(primeira.totalTrechos).toBeGreaterThan(1);

    // Pronto: pode reprocessar. Job antigo repetido depois: obsoleto, sem gravar.
    const segunda = await reprocessarDocumento(tenants.a, documento.id);

    expect(segunda).toMatchObject({ versao: DOIS, estado: 'enviado' });
    await expect(processar(documento, tenants.a)).resolves.toEqual({ resultado: 'obsoleto' });

    // Recém-enfileirado: 409 (não paga duas vezes).
    await expect(reprocessarDocumento(tenants.a, documento.id)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
    });

    await processar(segunda, tenants.a);
    await processar(segunda, tenants.a);

    expect(await contarTrechos(tenants.a, documento.id)).toBe(primeira.totalTrechos);

    expect(await obterDocumento(tenants.a, documento.id)).toMatchObject({
      estado: 'pronto',
      versao: DOIS,
      totalTrechos: primeira.totalTrechos,
    });

    const posicoes = await consultar(
      tenants.a,
      'SELECT posicao FROM modulo_atendimento.trechos_conhecimento WHERE documento_id = $1::uuid ORDER BY posicao',
      documento.id,
    );

    expect(posicoes.map(({ posicao }) => posicao)).toEqual(
      Array.from({ length: primeira.totalTrechos }, (_, indice) => indice),
    );
  });

  it('DOCX e PDF viram trechos; o PDF guarda a página', async () => {
    const docx = await enviar(
      tenants.a,
      docxDeTeste(['Política de troca', 'Trocas em até 7 dias']),
      'troca.docx',
    );
    const pdf = await enviar(tenants.a, pdfDeTeste(['Capa', 'Garantia de um ano']), 'garantia.pdf');

    await expect(processar(docx, tenants.a)).resolves.toMatchObject({ resultado: 'pronto' });
    await expect(processar(pdf, tenants.a)).resolves.toMatchObject({ resultado: 'pronto' });

    expect(await obterDocumento(tenants.a, pdf.id)).toMatchObject({ tipo: 'pdf', paginas: DOIS });

    const [trecho] = await buscarTrechosSimilares({
      tenantId: tenants.a,
      vetor: vetorFalso('Garantia de um ano'),
      limite: 1,
    });

    expect(trecho).toMatchObject({ documentoId: pdf.id, documento: 'garantia.pdf', pagina: 1 });
  });

  it('PDF protegido por senha: erro protegido_por_senha, sem trechos, sem uso de IA', async () => {
    const antes = (await usoDeEmbeddings(tenants.a)).total;
    const documento = await enviar(tenants.a, pdfCifrado(), 'cofre.pdf');

    await expect(processar(documento, tenants.a)).resolves.toEqual({
      resultado: 'erro',
      motivo: MOTIVOS_DE_ERRO.PROTEGIDO_POR_SENHA,
    });

    expect(await obterDocumento(tenants.a, documento.id)).toMatchObject({
      estado: 'erro',
      motivoErro: MOTIVOS_DE_ERRO.PROTEGIDO_POR_SENHA,
    });

    expect(await contarTrechos(tenants.a, documento.id)).toBe(0);
    expect((await usoDeEmbeddings(tenants.a)).total).toBe(antes);
  });

  it('sem chave de IA: erro ia_nao_configurada; teto zerado: ia_bloqueada; o provedor não é chamado', async () => {
    const semChave = await enviar(tenants.b, 'Texto sem chave de IA.', 'a.txt');

    await expect(
      processar(semChave, tenants.b, { config: { ...CONFIG, IA_API_KEY: undefined } }),
    ).resolves.toEqual({ resultado: 'erro', motivo: MOTIVOS_DE_ERRO.IA_NAO_CONFIGURADA });

    await definirTeto(tenants.b, 0);

    const semSaldo = await enviar(tenants.b, 'Texto sem saldo de IA.', 'b.txt');

    await expect(processar(semSaldo, tenants.b)).resolves.toEqual({
      resultado: 'erro',
      motivo: MOTIVOS_DE_ERRO.IA_BLOQUEADA,
    });

    expect(provedor.chamadas).toEqual([]);

    await definirTeto(tenants.b, TETO_GRANDE);
  });

  it('teste 9: a busca nunca devolve trecho de outro tenant', async () => {
    const deA = await enviar(tenants.a, `${HORARIO}\n\nSegredo comercial do tenant A.`, 'a.txt');
    const deB = await enviar(tenants.b, `${HORARIO}\n\nSegredo comercial do tenant B.`, 'b.txt');

    await processar(deA, tenants.a);
    await processar(deB, tenants.b);

    const vetor = vetorFalso(HORARIO);
    const emA = await buscarTrechosSimilares({ tenantId: tenants.a, vetor, limite: VINTE });
    const emB = await buscarTrechosSimilares({ tenantId: tenants.b, vetor, limite: VINTE });
    const documentosDeB = await consultar(
      tenants.b,
      'SELECT id::text AS id FROM modulo_atendimento.documentos_conhecimento',
    );
    const idsDeB = new Set(documentosDeB.map(({ id }) => id));

    expect(emA.length).toBeGreaterThan(0);
    expect(emA.some(({ documentoId }) => documentoId === deA.id)).toBe(true);
    expect(emA.some(({ documentoId }) => idsDeB.has(documentoId))).toBe(false);
    expect(emA.some(({ texto }) => texto.includes('tenant B'))).toBe(false);
    expect(emB.some(({ texto }) => texto.includes('tenant A'))).toBe(false);
    expect(emB.every(({ documentoId }) => idsDeB.has(documentoId))).toBe(true);

    // Ordenado pela pontuação (cosseno), a melhor primeiro.
    const pontuacoes = emA.map(({ pontuacao }) => pontuacao);

    expect(pontuacoes).toEqual([...pontuacoes].sort((x, y) => y - x));
    expect(pontuacoes[0]).toBeGreaterThan(0);

    // Tenant sem documento: vazio. Pela RLS, B não lê trecho de A nem pelo id.
    await expect(
      buscarTrechosSimilares({ tenantId: tenants.vazio, vetor, limite: VINTE }),
    ).resolves.toEqual([]);

    expect(await contarTrechos(tenants.b, deA.id)).toBe(0);

    await expect(obterDocumento(tenants.b, deA.id)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });
  });

  it('buscarPorPergunta: embedding da pergunta com custo no C6 e top-k do tenant', async () => {
    const antes = (await usoDeEmbeddings(tenants.a)).total;
    const resposta = await buscarPorPergunta(
      { tenantId: tenants.a, pergunta: 'Quanto custa a consulta?', limite: TRES },
      { config: CONFIG, provedor },
    );

    expect(resposta.semIA).toBe(false);
    expect(resposta.trechos.length).toBeLessThanOrEqual(TRES);
    expect(resposta.trechos[0].texto).toContain('consulta');
    expect((await usoDeEmbeddings(tenants.a)).total).toBe(antes + 1);
  });

  it('excluir apaga documento e trechos e o original no C5; some da busca', async () => {
    const documento = await enviar(tenants.a, ENTREGA, 'apagar.txt');

    await processar(documento, tenants.a);

    const [{ chave }] = await consultar(
      tenants.a,
      `SELECT a.chave FROM public.arquivos a
       JOIN modulo_atendimento.documentos_conhecimento d ON d.arquivo_id = a.id
       WHERE d.id = $1::uuid`,
      documento.id,
    );

    expect(s3.objetos.has(chave)).toBe(true);

    await expect(excluirDocumentoDaBase(tenants.a, documento.id)).resolves.toEqual({
      id: documento.id,
    });

    expect(await contarTrechos(tenants.a, documento.id)).toBe(0);
    expect(s3.objetos.has(chave)).toBe(false);

    const achados = await buscarTrechosSimilares({
      tenantId: tenants.a,
      vetor: vetorFalso(ENTREGA),
      limite: VINTE,
    });

    expect(achados.some(({ documentoId }) => documentoId === documento.id)).toBe(false);

    await expect(excluirDocumentoDaBase(tenants.a, documento.id)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });
  });
});
