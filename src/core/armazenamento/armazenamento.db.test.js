import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { MODULES } from '#api/modules.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { sendPlatformEmail } from '#core/email/smtp.js';
import { registrarModulos } from '#core/registry/modules.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import {
  configurarArmazenamento,
  excluirArquivo,
  excluirArquivosDoTenant,
  excluirPorIds,
  guardarArquivo,
  reprocessarExclusoesPendentes,
  resumoDoArmazenamento,
  urlAssinada,
  verificarAlertaDeCota,
} from './armazenamento.js';
import { totalUsado } from './armazenamento.repository.js';
import {
  ALERTA_DE_COTA,
  ESTADOS_DO_ARQUIVO,
  MOTIVOS_DE_INDISPONIVEL,
  TETO_POR_ARQUIVO_BYTES,
} from './constants.js';
import { amostra } from './testing/amostras.js';
import { criarProvedorFalso } from './testing/s3-falso.js';

/**
 * Testes de aceite do B5 (C5) contra o Postgres, com o S3 falso: RLS da
 * tabela de arquivos, URL assinada, recusas, exclusão com desconto do uso,
 * indisponível por cota/provedor, alerta de cota (SMTP falso) e a FK da 0071.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim; o
 * controle global do alerta é salvo e restaurado): só roda com
 * `CRM_DB_TESTS=1`. Exige a 0054 e a 0071.
 */
vi.mock('#core/email/smtp.js', async (importOriginal) => ({
  ...(await importOriginal()),
  sendPlatformEmail: vi.fn(),
}));

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const MS_POR_SEGUNDO = 1000;
const TTL_CURTO = 2;
const OITENTA_E_CINCO = 0.85;
const PORTA_SMTP = 587;
const TEMPO_SMTP_MS = 1000;
const RETENCAO_DIAS = 30;
const DOIS = 2;
const TRES = 3;
const { AVISO, ESGOTADA } = ALERTA_DE_COTA.NIVEIS;
const SMTP_FALSO = {
  SMTP_HOST: 'smtp.falso.test',
  SMTP_USER: 'alerta@falso.test',
  SMTP_PASS: 'x',
  SMTP_PORT: PORTA_SMTP,
  SMTP_SECURE: false,
  SMTP_TIMEOUT_MS: TEMPO_SMTP_MS,
};

rodar('Armazenamento (B5) no banco (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const donoA = randomUUID();
  const masterSmoke = randomUUID();
  let agora = new Date('2026-11-29T12:00:00Z').getTime();
  const provedor = criarProvedorFalso({ agora: () => agora });
  /** @type {{ nivel: number, ultimo_envio_em: Date }[]} */
  let alertasSalvos = [];

  const ator = (tenantId, usuarioId, papel = ROLES.DONO) => ({
    tenantId,
    usuarioId,
    papel,
    origem: 'usuario',
  });

  /** @param {string} tenantId @param {object} [dados] */
  const guardarPng = (tenantId, dados = {}) =>
    guardarArquivo({
      tenantId,
      modulo: 'atendimento',
      mime: 'image/png',
      nome: 'foto.png',
      buffer: amostra('image/png'),
      ...dados,
    });

  /** @param {string} tenantId */
  const usoDoTenant = async (tenantId) => {
    const linhas = await prisma.$queryRaw`
      SELECT bytes::text, arquivos FROM public.armazenamento_uso WHERE tenant_id = ${tenantId}::uuid
    `;

    return linhas.length === 0
      ? { bytes: 0, arquivos: 0 }
      : { bytes: Number(linhas[0].bytes), arquivos: Number(linhas[0].arquivos) };
  };

  /** @param {string} tenantId @param {string} id */
  const linhaDoArquivo = async (tenantId, id) =>
    (
      await prisma.$queryRaw`
        SELECT estado, motivo, exclusao_pendente, excluido_em, chave, tamanho_bytes::text, retencao_ate
        FROM public.arquivos WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid
      `
    )[0];

  /** @param {string} tenantId */
  const contarArquivos = async (tenantId) =>
    Number(
      (
        await prisma.$queryRaw`
          SELECT count(*)::int AS total FROM public.arquivos WHERE tenant_id = ${tenantId}::uuid
        `
      )[0].total,
    );

  beforeAll(async () => {
    registrarModulos(MODULES);

    for (const [id, nome] of [
      [tenantA, 'SMOKE arquivos A'],
      [tenantB, 'SMOKE arquivos B'],
    ]) {
      await prisma.tenant.create({
        data: { id, nome, subdomain: `smoke-arq-${id.slice(0, TAMANHO_SUFIXO)}` },
      });
    }

    await prisma.usuario.create({
      data: {
        id: donoA,
        tenantId: tenantA,
        nome: 'Dono',
        email: `${donoA}@smoke.test`,
        role: ROLES.DONO,
      },
    });

    await prisma.usuario.create({
      data: {
        id: masterSmoke,
        tenantId: tenantA,
        nome: 'Master smoke',
        email: `${masterSmoke}@smoke.test`,
        role: ROLES.MASTER,
      },
    });

    alertasSalvos = await prisma.$queryRaw`
      SELECT nivel, ultimo_envio_em FROM public.armazenamento_alerta
    `;
  });

  afterAll(async () => {
    await prisma.$executeRaw`DELETE FROM public.armazenamento_alerta`;

    for (const { nivel, ultimo_envio_em: ultimo } of alertasSalvos) {
      await prisma.$executeRaw`
        INSERT INTO public.armazenamento_alerta (nivel, ultimo_envio_em)
        VALUES (${nivel}::smallint, ${ultimo}::timestamptz)
      `;
    }

    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
  });

  beforeEach(() => {
    provedor.falharCom(null);
    configurarArmazenamento({ config: {}, provedor, agora: () => agora });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });

  it('guarda: linha disponível, objeto com a chave tenant/modulo/id e uso somado', async () => {
    const antes = await usoDoTenant(tenantA);
    const { arquivoId, estado } = await guardarPng(tenantA, { retencaoDias: RETENCAO_DIAS });

    expect(estado).toBe(ESTADOS_DO_ARQUIVO.DISPONIVEL);

    const linha = await linhaDoArquivo(tenantA, arquivoId);

    expect(linha.chave).toBe(`${tenantA}/atendimento/${arquivoId}`);
    expect(linha.retencao_ate).not.toBeNull();
    expect(provedor.objetos.has(linha.chave)).toBe(true);

    expect(await usoDoTenant(tenantA)).toEqual({
      bytes: antes.bytes + amostra('image/png').length,
      arquivos: antes.arquivos + 1,
    });
  });

  it('1. o tenant A não obtém URL de um arquivo do tenant B', async () => {
    const { arquivoId: deB } = await guardarPng(tenantB);
    const atorA = ator(tenantA, donoA);

    await expect(
      urlAssinada({ tenantId: tenantA, arquivoId: deB, ator: atorA }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });

    await expect(
      urlAssinada({ tenantId: tenantB, arquivoId: deB, ator: atorA }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });

    // A RLS esconde a linha de B no contexto de A.
    const visiveis = await getTenantClient(
      tenantA,
      (tx) => tx.$queryRaw`SELECT id FROM public.arquivos WHERE id = ${deB}::uuid`,
    );

    expect(visiveis).toHaveLength(0);

    const { arquivoId: deA } = await guardarPng(tenantA);
    const { url } = await urlAssinada({ tenantId: tenantA, arquivoId: deA, ator: atorA });

    expect(provedor.ler(url)).toMatchObject({ contentType: 'image/png' });
  });

  it('o BOT não lê mídia do atendimento (403)', async () => {
    const { arquivoId } = await guardarPng(tenantA);
    const bot = { tenantId: tenantA, usuarioId: randomUUID(), papel: ROLES.BOT, origem: 'bot' };

    await expect(urlAssinada({ tenantId: tenantA, arquivoId, ator: bot })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.FORBIDDEN,
    });
  });

  it('retenção vencida: urlAssinada dá 404 antes do job do B8 apagar', async () => {
    const { arquivoId } = await guardarPng(tenantA, { retencaoDias: RETENCAO_DIAS });
    const { retencao_ate: retencaoAte } = await linhaDoArquivo(tenantA, arquivoId);
    const atorA = ator(tenantA, donoA);

    agora = new Date(retencaoAte).getTime() - MS_POR_SEGUNDO;

    await expect(
      urlAssinada({ tenantId: tenantA, arquivoId, ator: atorA }),
    ).resolves.toHaveProperty('url');

    agora = new Date(retencaoAte).getTime();

    await expect(urlAssinada({ tenantId: tenantA, arquivoId, ator: atorA })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });

    expect((await linhaDoArquivo(tenantA, arquivoId)).estado).toBe(ESTADOS_DO_ARQUIVO.DISPONIVEL);
  });

  it('2. a URL expira com TTL curto', async () => {
    const { arquivoId } = await guardarPng(tenantA);
    const { url } = await urlAssinada({
      tenantId: tenantA,
      arquivoId,
      ator: ator(tenantA, donoA),
      ttlSegundos: TTL_CURTO,
    });

    expect(provedor.ler(url)).not.toBeNull();
    agora += TTL_CURTO * MS_POR_SEGUNDO;
    expect(provedor.expirou(url)).toBe(true);
    expect(provedor.ler(url)).toBeNull();
  });

  it('3. MIME fora da lista, acima do teto e assinatura que não bate são recusados', async () => {
    const antes = await contarArquivos(tenantA);

    await expect(guardarPng(tenantA, { mime: 'image/gif' })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
    });

    await expect(
      guardarPng(tenantA, { buffer: Buffer.alloc(TETO_POR_ARQUIVO_BYTES + 1) }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.BAD_REQUEST });

    await expect(guardarPng(tenantA, { buffer: amostra('application/pdf') })).rejects.toMatchObject(
      { statusCode: HTTP_STATUS.BAD_REQUEST },
    );

    expect(await contarArquivos(tenantA)).toBe(antes);
  });

  it('4. excluirArquivo e o lote apagam no provedor e descontam o uso', async () => {
    const tamanho = amostra('image/png').length;
    const { arquivoId: um } = await guardarPng(tenantA);
    const { arquivoId: dois } = await guardarPng(tenantA);
    const { arquivoId: tres } = await guardarPng(tenantA);
    const chave = (id) => `${tenantA}/atendimento/${id}`;

    const antes = await usoDoTenant(tenantA);

    await excluirArquivo({ tenantId: tenantA, arquivoId: um });
    expect(provedor.objetos.has(chave(um))).toBe(false);
    expect((await linhaDoArquivo(tenantA, um)).estado).toBe(ESTADOS_DO_ARQUIVO.EXCLUIDO);
    expect((await linhaDoArquivo(tenantA, um)).excluido_em).not.toBeNull();

    expect(await usoDoTenant(tenantA)).toEqual({
      bytes: antes.bytes - tamanho,
      arquivos: antes.arquivos - 1,
    });

    // Idempotente: de novo não desconta outra vez.
    await excluirArquivo({ tenantId: tenantA, arquivoId: um });
    expect((await usoDoTenant(tenantA)).arquivos).toBe(antes.arquivos - 1);

    const relatorio = await excluirPorIds({ tenantId: tenantA, ids: [dois, tres, randomUUID()] });

    expect(relatorio).toEqual({ excluidos: DOIS, pendentes: 0, naoEncontrados: 1 });
    expect(provedor.objetos.has(chave(dois))).toBe(false);
    expect(provedor.objetos.has(chave(tres))).toBe(false);
    expect((await usoDoTenant(tenantA)).arquivos).toBe(antes.arquivos - TRES);

    // A URL de arquivo excluído dá 404.
    await expect(
      urlAssinada({ tenantId: tenantA, arquivoId: dois, ator: ator(tenantA, donoA) }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });
  });

  it('excluirArquivosDoTenant zera o uso; falha do provedor deixa pendência e o reprocesso conclui', async () => {
    await guardarPng(tenantB);
    provedor.falharCom(new Error('rede'));

    const relatorio = await excluirArquivosDoTenant({ tenantId: tenantB, modulo: 'atendimento' });

    expect(relatorio.excluidos).toBeGreaterThan(0);
    expect(relatorio.pendentes).toBe(relatorio.excluidos);
    expect(await usoDoTenant(tenantB)).toEqual({ bytes: 0, arquivos: 0 });

    provedor.falharCom(null);
    await reprocessarExclusoesPendentes();

    const pendentes = await prisma.$queryRaw`
      SELECT count(*)::int AS total FROM public.arquivos
      WHERE tenant_id = ${tenantB}::uuid AND exclusao_pendente
    `;

    expect(pendentes[0].total).toBe(0);

    const restantes = [...provedor.objetos.keys()].filter((chave) => chave.startsWith(tenantB));

    expect(restantes).toEqual([]);
  });

  it('6. cota estourada, sem provedor e provedor falhando: indisponível com o motivo, sem lançar', async () => {
    await guardarPng(tenantA);
    configurarArmazenamento({ config: { STORAGE_COTA_BYTES: 1 }, provedor });

    const cota = await guardarPng(tenantA);

    expect(cota.estado).toBe(ESTADOS_DO_ARQUIVO.INDISPONIVEL);

    expect((await linhaDoArquivo(tenantA, cota.arquivoId)).motivo).toBe(
      MOTIVOS_DE_INDISPONIVEL.COTA_ESTOURADA,
    );

    configurarArmazenamento({ config: {}, provedor: null });

    const semProvedor = await guardarPng(tenantA);

    expect((await linhaDoArquivo(tenantA, semProvedor.arquivoId)).motivo).toBe(
      MOTIVOS_DE_INDISPONIVEL.SEM_PROVEDOR,
    );

    configurarArmazenamento({ config: {}, provedor });

    provedor.falharCom(
      Object.assign(new Error('503'), {
        $metadata: { httpStatusCode: HTTP_STATUS.SERVICE_UNAVAILABLE },
      }),
    );

    const falha = await guardarPng(tenantA);

    expect((await linhaDoArquivo(tenantA, falha.arquivoId)).motivo).toBe(
      MOTIVOS_DE_INDISPONIVEL.FALHA_PROVEDOR,
    );

    // Indisponível não soma uso e a URL dá 404.
    provedor.falharCom(null);

    await expect(
      urlAssinada({ tenantId: tenantA, arquivoId: falha.arquivoId, ator: ator(tenantA, donoA) }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });
  });

  it('o alerta de 80% manda um e-mail só por dia, a cada MASTER ativo (SMTP falso)', async () => {
    await prisma.$executeRaw`DELETE FROM public.armazenamento_alerta`;

    const masters = await prisma.usuario.count({ where: { role: ROLES.MASTER, ativo: true } });
    const usado = await totalUsado();

    configurarArmazenamento({
      config: { ...SMTP_FALSO, STORAGE_COTA_BYTES: Math.ceil(usado / OITENTA_E_CINCO) },
      provedor,
    });

    vi.mocked(sendPlatformEmail).mockClear();

    const dia1 = new Date('2026-11-29T13:00:00Z');
    const dia1MaisTarde = new Date('2026-11-29T23:00:00Z');
    const dia2 = new Date('2026-11-30T13:00:00Z');

    expect(await verificarAlertaDeCota({ usado, agora: dia1 })).toEqual({
      nivel: AVISO,
      enviados: masters,
    });

    expect(await verificarAlertaDeCota({ usado, agora: dia1MaisTarde })).toEqual({
      nivel: AVISO,
      enviados: 0,
    });

    expect(sendPlatformEmail).toHaveBeenCalledTimes(masters);

    expect(sendPlatformEmail).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        to: `${masterSmoke}@smoke.test`,
        subject: 'CRMFlow: armazenamento em 80% da cota',
      }),
    );

    await verificarAlertaDeCota({ usado, agora: dia2 });
    expect(sendPlatformEmail).toHaveBeenCalledTimes(masters * DOIS);

    // O de 100% é outro nível: no mesmo dia, sai mesmo já tendo saído o de 80%.
    configurarArmazenamento({ config: { ...SMTP_FALSO, STORAGE_COTA_BYTES: usado }, provedor });
    expect((await verificarAlertaDeCota({ usado, agora: dia2 })).nivel).toBe(ESGOTADA);

    expect(sendPlatformEmail).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ subject: 'CRMFlow: armazenamento em 100% da cota' }),
    );
  });

  it('resumo do MASTER: lista por tenant do maior para o menor, com nome', async () => {
    const resumo = await resumoDoArmazenamento();
    const bytes = resumo.porTenant.map((linha) => linha.bytes);

    expect(bytes).toEqual([...bytes].sort((a, b) => b - a));

    expect(resumo.porTenant).toContainEqual(
      expect.objectContaining({ tenantId: tenantA, nome: 'SMOKE arquivos A' }),
    );

    expect(resumo.usadoBytes).toBe(await totalUsado());
  });

  it('0071: a mensagem aponta para arquivo do mesmo tenant; de outro tenant é recusado', async () => {
    const { arquivoId: deA } = await guardarPng(tenantA);
    const { arquivoId: deB } = await guardarPng(tenantB);
    const [canal] = await getTenantClient(
      tenantA,
      (tx) => tx.$queryRaw`
        INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id)
        VALUES (${tenantA}::uuid, 'whatsapp', 'Canal', ${`smoke-${randomUUID()}`})
        RETURNING id::text
      `,
    );
    const [contato] = await getTenantClient(
      tenantA,
      (tx) => tx.$queryRaw`
        INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo)
        VALUES (${tenantA}::uuid, ${canal.id}::uuid, '5511900000000')
        RETURNING id::text
      `,
    );
    const [conversa] = await getTenantClient(
      tenantA,
      (tx) => tx.$queryRaw`
        INSERT INTO modulo_atendimento.conversas (tenant_id, canal_id, contato_id)
        VALUES (${tenantA}::uuid, ${canal.id}::uuid, ${contato.id}::uuid)
        RETURNING id::text
      `,
    );
    /** @param {string} arquivoId */
    const inserirMensagem = (arquivoId) =>
      getTenantClient(
        tenantA,
        (tx) => tx.$executeRaw`
          INSERT INTO modulo_atendimento.mensagens
            (tenant_id, conversa_id, canal_id, direcao, tipo, arquivo_id)
          VALUES (${tenantA}::uuid, ${conversa.id}::uuid, ${canal.id}::uuid, 'entrada', 'imagem',
            ${arquivoId}::uuid)
        `,
      );

    await expect(inserirMensagem(deA)).resolves.toBe(1);
    await expect(inserirMensagem(deB)).rejects.toThrow();
  });
});
