import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { MODULES } from '#api/modules.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { registrarModulos } from '#core/registry/modules.js';
import { invalidarFeatures } from '#core/tenant/feature-flags.js';
import { invalidarAcessoModulo } from '#core/tenant/module-access.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import { chamarIA, ErroDaIA, transcreverAudio } from './adapters/ia-openai-compat.provider.js';
import { ATENDIMENTO_FEATURES, MODULO_ATENDIMENTO, PRECOS_IA } from './constants.js';
import { gerarRespostaIA, transcreverAudioIA } from './services/ia.service.js';
import { mesDoInstante } from './services/uso-ia.calculo.js';
import { obterUsoMensal, podeUsarIA, registrarUsoIA } from './services/uso-ia.service.js';

/**
 * Testes de aceite do B7 (C6) contra o Postgres: a medição de uso de IA, o
 * teto mensal, os avisos de 80% e 100%, a RLS e as rotas do MASTER. O provedor
 * de IA é falso (nenhuma chamada de rede).
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda
 * com `CRM_DB_TESTS=1`. Exige as migrations 0073 e 0076.
 */

vi.mock('./adapters/ia-openai-compat.provider.js', async (importOriginal) => ({
  ...(await importOriginal()),
  chamarIA: vi.fn(),
  transcreverAudio: vi.fn(),
}));

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const NENHUMA = 0;
const UMA = 1;
const DUAS = 2;
const TETO_GRANDE = 1_000_000;
const TETO_DE_100_CENTAVOS = 100;
const TETO_DO_AVISO = 1_000;
const USO_DE_80_PORCENTO = 800;
const USO_ACIMA_DE_80 = 50;
const USO_ATE_O_TETO = 150;
const MILHAO_DE_TOKENS = 1_000_000;
const CUSTO_DE_1M_DE_ENTRADA = 90;
const TOKENS_DA_CHAMADA = 1_000;
const CASAS = 4;
const INSTANTE_DA_VIRADA = new Date('2026-11-01T02:30:00Z');
const MES_DE_OUTUBRO = '2026-10';
const MES_DE_NOVEMBRO = '2026-11';
const MES_DO_AVISO = '2026-09';
const MES_SEGUINTE_DO_AVISO = '2026-10';
const MES_DO_SALTO = '2026-08';
const MODELO = 'gpt-4o-mini';
const FRACAO = 0.0001;
const SEGUNDOS_DE_TRES_MINUTOS = 180;
const TRES_MINUTOS = 3;
const CUSTO_DE_TRES_MINUTOS = 10.8;
const MODELO_DE_AUDIO = 'whisper-1';
const CUSTO_QUEBRADO = 1.2345;
const CUSTO_DE_NOVEMBRO = 2.5;
const CUSTO_DE_OUTUBRO = 3;
const TOTAL_DE_OUTUBRO = 4.2345;
const TOTAL_DE_NOVEMBRO = 2.5001;
const CUSTO_DE_UMA_CHAMADA = 25;
const METADE_DO_TETO = 50;
const TRINTA = 30;
const VINTE = 20;
const PROMPT_SECRETO = 'prompt-secreto-do-cliente-987';
const RESPOSTA_SECRETA = 'resposta-secreta-da-ia-654';
const CHAVE_DE_IA = 'chave-secreta-de-ia-321';
const CONFIG = {
  IA_BASE_URL: 'https://ia.teste.invalid/v1',
  IA_API_KEY: CHAVE_DE_IA,
  IA_MODELO: MODELO,
};
const CONFIG_DE_AUDIO = { ...CONFIG, IA_MODELO_TRANSCRICAO: MODELO_DE_AUDIO };
const MENSAGENS = [{ role: 'user', content: PROMPT_SECRETO }];
const COLUNAS_DE_USO = [
  'id',
  'tenant_id',
  'modulo',
  'conversa_id',
  'modelo',
  'tokens_entrada',
  'tokens_saida',
  'tokens_cache',
  'custo_centavos',
  'versao_precos',
  'em',
  'unidade',
  'quantidade',
];

rodar('Uso de IA (B7, C6) no banco (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenants = { a: randomUUID(), b: randomUUID(), semModulo: randomUUID() };
  const donoA = randomUUID();
  const masterA = randomUUID();
  const todosOsTenants = Object.values(tenants);
  let app;
  let tokenMaster;
  let tokenDono;

  /** @param {string} tenantId @param {string} sql @param {...unknown} params */
  const consultar = (tenantId, sql, ...params) =>
    getTenantClient(tenantId, (tx) => tx.$queryRawUnsafe(sql, ...params));

  /** @param {string} tenantId */
  const contarUso = async (tenantId) =>
    Number(
      (await consultar(tenantId, 'SELECT count(*)::int AS total FROM modulo_atendimento.uso_ia'))[0]
        .total,
    );

  /** @param {string} tenantId */
  const somaDasLinhas = async (tenantId, mes) =>
    (
      await consultar(
        tenantId,
        `SELECT COALESCE(SUM(custo_centavos), 0)::text AS total FROM modulo_atendimento.uso_ia
         WHERE to_char(em AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM') = $1`,
        mes,
      )
    )[0].total;

  /** Notificações do dono de A de um tipo, no mês dado. @param {string} tipo @param {string} mes */
  const notificacoes = async (tipo, mes) =>
    Number(
      (
        await consultar(
          tenants.a,
          `SELECT count(*)::int AS total FROM notificacoes
           WHERE usuario_id = $1::uuid AND tipo = $2 AND dados->>'mes' = $3`,
          donoA,
          tipo,
          mes,
        )
      )[0].total,
    );

  /** @param {string} tenantId @param {number | null} teto */
  async function definirTeto(tenantId, teto) {
    await prisma.$executeRaw`
      INSERT INTO modulo_atendimento.config_ia (tenant_id, teto_mensal_centavos)
      VALUES (${tenantId}::uuid, ${teto}::int)
      ON CONFLICT (tenant_id) DO UPDATE SET teto_mensal_centavos = EXCLUDED.teto_mensal_centavos
    `;
  }

  /** @param {string} tenantId @param {string[]} flags */
  async function definirFlags(tenantId, flags) {
    await prisma.tenantModuleFeature.deleteMany({ where: { tenantId } });

    await prisma.tenantModuleFeature.createMany({
      data: flags.map((featureKey) => ({ tenantId, moduleKey: MODULO_ATENDIMENTO, featureKey })),
    });

    await invalidarFeatures(tenantId);
  }

  /** @param {string} tenantId @param {boolean} ativo */
  async function definirModulo(tenantId, ativo) {
    await prisma.tenantModule.updateMany({
      where: { tenantId, moduleKey: MODULO_ATENDIMENTO },
      data: { disabledAt: ativo ? null : new Date() },
    });

    await invalidarAcessoModulo(tenantId);
  }

  /** Zera uso (de A e de B), avisos e notificações de A e põe o estado base (IA ligada, teto grande). */
  async function resetarA(teto = TETO_GRANDE) {
    await prisma.$executeRaw`DELETE FROM modulo_atendimento.uso_ia WHERE tenant_id = ${tenants.a}::uuid`;
    await prisma.$executeRaw`DELETE FROM modulo_atendimento.uso_ia WHERE tenant_id = ${tenants.b}::uuid`;
    await prisma.$executeRaw`DELETE FROM modulo_atendimento.aviso_ia WHERE tenant_id = ${tenants.a}::uuid`;
    await prisma.$executeRaw`DELETE FROM notificacoes WHERE tenant_id = ${tenants.a}::uuid`;
    await definirModulo(tenants.a, true);
    await definirFlags(tenants.a, [ATENDIMENTO_FEATURES.IA]);
    await definirTeto(tenants.a, teto);
  }

  /** Resposta do provedor falso: 1M de tokens de entrada custam 90 centavos. */
  const respostaDoProvedor = (sobra = {}) => ({
    texto: RESPOSTA_SECRETA,
    tokensEntrada: MILHAO_DE_TOKENS,
    tokensSaida: NENHUMA,
    tokensCache: NENHUMA,
    usageAusente: false,
    ...sobra,
  });

  /** @param {string} mes @param {number} custo */
  const registrar = (mes, custo, tenantId = tenants.a) =>
    registrarUsoIA({
      tenantId,
      modelo: MODELO,
      tokensEntrada: TOKENS_DA_CHAMADA,
      tokensSaida: TOKENS_DA_CHAMADA,
      custoEstimadoCentavos: custo,
      em: new Date(`${mes}-15T15:00:00Z`),
    });

  beforeAll(async () => {
    registrarModulos(MODULES);

    for (const [chave, tenantId] of Object.entries(tenants)) {
      await prisma.tenant.create({
        data: {
          id: tenantId,
          nome: `SMOKE uso-ia ${chave}`,
          subdomain: `smoke-ia-${tenantId.slice(0, TAMANHO_SUFIXO)}`,
        },
      });
    }

    for (const tenantId of [tenants.a, tenants.b]) {
      await prisma.tenantModule.create({ data: { tenantId, moduleKey: MODULO_ATENDIMENTO } });
      await invalidarAcessoModulo(tenantId);
      await definirFlags(tenantId, [ATENDIMENTO_FEATURES.IA]);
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

    await prisma.usuario.create({
      data: {
        id: masterA,
        tenantId: tenants.a,
        nome: 'Master smoke',
        email: `${masterA}@smoke.test`,
        role: ROLES.MASTER,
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

    tokenMaster = signAccessToken(app, { tenantId: tenants.a, userId: masterA, role: 'MASTER' });
    tokenDono = signAccessToken(app, { tenantId: tenants.a, userId: donoA, role: 'DONO' });
  });

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: { in: todosOsTenants } } });

    const restantes = await prisma.tenant.count({ where: { id: { in: todosOsTenants } } });

    await app?.close();
    await encerrarCache();
    expect(restantes).toBe(NENHUMA);
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.mocked(chamarIA).mockResolvedValue(respostaDoProvedor());

    vi.mocked(transcreverAudio).mockResolvedValue({
      texto: 'texto-transcrito-fictício',
      duracaoSegundos: SEGUNDOS_DE_TRES_MINUTOS,
    });

    for (const metodo of ['info', 'warn', 'error', 'log']) {
      vi.spyOn(console, metodo).mockImplementation(() => {});
    }

    await resetarA();
  });

  const gerar = (tenantId = tenants.a) =>
    gerarRespostaIA({ tenantId, mensagens: MENSAGENS }, { config: CONFIG });

  describe('C6-1: cada chamada gera uma linha', () => {
    it('duas chamadas, duas linhas, com modelo, tokens, custo e versão da tabela', async () => {
      const primeira = await gerar();

      expect(primeira).toMatchObject({ semIA: false, custoCentavos: CUSTO_DE_1M_DE_ENTRADA });
      await gerar();

      expect(await contarUso(tenants.a)).toBe(DUAS);

      const [linha] = await consultar(
        tenants.a,
        `SELECT modulo, modelo, tokens_entrada, tokens_saida, tokens_cache,
                custo_centavos::text AS custo, versao_precos
         FROM modulo_atendimento.uso_ia LIMIT 1`,
      );

      expect(linha).toMatchObject({
        modulo: MODULO_ATENDIMENTO,
        modelo: MODELO,
        tokens_entrada: MILHAO_DE_TOKENS,
        tokens_saida: NENHUMA,
        tokens_cache: NENHUMA,
        versao_precos: PRECOS_IA.VERSAO,
      });

      expect(Number(linha.custo)).toBe(CUSTO_DE_1M_DE_ENTRADA);
    });

    it('sem tokens de cache no log do provedor, 4 casas guardadas (fração de centavo)', async () => {
      await registrar(MES_DE_OUTUBRO, FRACAO);

      const [linha] = await consultar(
        tenants.a,
        'SELECT custo_centavos::text AS custo FROM modulo_atendimento.uso_ia',
      );

      expect(linha.custo).toBe('0.0001');
      expect(linha.custo.split('.')[UMA]).toHaveLength(CASAS);
    });
  });

  describe('C6-2: a soma mensal confere com as linhas', () => {
    it('inclusive no virar do mês no fuso da empresa (23h30 de 31/10 em SP é outubro)', async () => {
      await registrarUsoIA({
        tenantId: tenants.a,
        modelo: MODELO,
        tokensEntrada: TOKENS_DA_CHAMADA,
        tokensSaida: TOKENS_DA_CHAMADA,
        custoEstimadoCentavos: CUSTO_QUEBRADO,
        em: INSTANTE_DA_VIRADA,
      });

      await registrar(MES_DE_NOVEMBRO, CUSTO_DE_NOVEMBRO);
      await registrar(MES_DE_NOVEMBRO, FRACAO);
      await registrar(MES_DE_OUTUBRO, CUSTO_DE_OUTUBRO);

      const outubro = await obterUsoMensal(tenants.a, MES_DE_OUTUBRO);
      const novembro = await obterUsoMensal(tenants.a, MES_DE_NOVEMBRO);

      expect(outubro.totalCentavos).toBe(TOTAL_DE_OUTUBRO);
      expect(novembro.totalCentavos).toBe(TOTAL_DE_NOVEMBRO);
      expect(outubro.totalCentavos).toBe(Number(await somaDasLinhas(tenants.a, MES_DE_OUTUBRO)));
      expect(novembro.totalCentavos).toBe(Number(await somaDasLinhas(tenants.a, MES_DE_NOVEMBRO)));
      expect(mesDoInstante(INSTANTE_DA_VIRADA, 'UTC')).toBe(MES_DE_NOVEMBRO);
    });

    it('agrupa por modelo e traz teto e percentual', async () => {
      await definirTeto(tenants.a, TETO_DE_100_CENTAVOS);

      await registrarUsoIA({
        tenantId: tenants.a,
        modelo: 'openai/gpt-oss-20b',
        tokensEntrada: TOKENS_DA_CHAMADA,
        tokensSaida: TOKENS_DA_CHAMADA,
        tokensCache: TOKENS_DA_CHAMADA,
        custoEstimadoCentavos: 0,
        em: new Date(`${MES_DE_OUTUBRO}-15T15:00:00Z`),
      });

      await registrar(MES_DE_OUTUBRO, CUSTO_DE_UMA_CHAMADA);
      await registrar(MES_DE_OUTUBRO, CUSTO_DE_UMA_CHAMADA);

      const uso = await obterUsoMensal(tenants.a, MES_DE_OUTUBRO);

      expect(uso).toMatchObject({
        mes: MES_DE_OUTUBRO,
        totalCentavos: METADE_DO_TETO,
        tetoCentavos: TETO_DE_100_CENTAVOS,
        percentual: METADE_DO_TETO,
      });

      expect(uso.porModelo).toEqual([
        {
          modelo: MODELO,
          unidade: 'tokens',
          quantidade: TOKENS_DA_CHAMADA * DUAS * DUAS,
          chamadas: DUAS,
          tokensEntrada: TOKENS_DA_CHAMADA * DUAS,
          tokensSaida: TOKENS_DA_CHAMADA * DUAS,
          tokensCache: NENHUMA,
          totalCentavos: METADE_DO_TETO,
        },
        {
          modelo: 'openai/gpt-oss-20b',
          unidade: 'tokens',
          quantidade: TOKENS_DA_CHAMADA * DUAS,
          chamadas: UMA,
          tokensEntrada: TOKENS_DA_CHAMADA,
          tokensSaida: TOKENS_DA_CHAMADA,
          tokensCache: TOKENS_DA_CHAMADA,
          totalCentavos: 0,
        },
      ]);
    });

    it('mês inválido → 400; empresa inexistente → 404', async () => {
      await expect(obterUsoMensal(tenants.a, '2026-13')).rejects.toMatchObject({
        statusCode: HTTP_STATUS.BAD_REQUEST,
      });

      await expect(obterUsoMensal(randomUUID(), MES_DE_OUTUBRO)).rejects.toMatchObject({
        statusCode: HTTP_STATUS.NOT_FOUND,
      });
    });
  });

  describe('C6 v2: tokens e minutos no mesmo teto', () => {
    const PEDIDO_DE_AUDIO = () => ({
      tenantId: tenants.a,
      mensagemId: randomUUID(),
      audio: {
        buffer: new globalThis.TextEncoder().encode('audio'),
        mime: 'audio/ogg',
        nome: 'a.ogg',
      },
    });

    const transcrever = () => transcreverAudioIA(PEDIDO_DE_AUDIO(), { config: CONFIG_DE_AUDIO });

    it('tokens e minutos do mesmo mês somam no mesmo teto', async () => {
      await definirTeto(tenants.a, TETO_DE_100_CENTAVOS);

      expect(await gerar()).toMatchObject({ semIA: false }); // 90 de 100, em tokens
      expect(await transcrever()).toMatchObject({ semIA: false, minutos: TRES_MINUTOS }); // +10,8

      const uso = await obterUsoMensal(tenants.a);

      expect(uso.totalCentavos).toBeCloseTo(CUSTO_DE_1M_DE_ENTRADA + CUSTO_DE_TRES_MINUTOS, CASAS);

      expect(uso.porModelo).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ modelo: MODELO, unidade: 'tokens' }),
          expect.objectContaining({
            modelo: MODELO_DE_AUDIO,
            unidade: 'minutos',
            quantidade: TRES_MINUTOS,
            chamadas: UMA,
            tokensEntrada: NENHUMA,
            totalCentavos: CUSTO_DE_TRES_MINUTOS,
          }),
        ]),
      );

      expect(await podeUsarIA(tenants.a)).toEqual({ permitido: false, motivo: 'teto_mensal' });
    });

    it('teste 5: acima do teto, nem a conversa nem a transcrição chamam o provedor nem gravam', async () => {
      await definirTeto(tenants.a, TETO_DE_100_CENTAVOS);
      await registrar(mesDoInstante(new Date(), 'America/Sao_Paulo'), TETO_DE_100_CENTAVOS);

      const antes = await contarUso(tenants.a);

      expect(await transcrever()).toEqual({ semIA: true, motivo: 'teto_mensal' });
      expect(await gerar()).toEqual({ semIA: true, motivo: 'teto_mensal' });
      expect(transcreverAudio).not.toHaveBeenCalled();
      expect(chamarIA).not.toHaveBeenCalled();
      expect(await contarUso(tenants.a)).toBe(antes);
    });

    it('falha do provedor na transcrição não registra uso', async () => {
      vi.mocked(transcreverAudio).mockRejectedValue(new ErroDaIA('http_503', true));

      await expect(transcrever()).rejects.toBeInstanceOf(ErroDaIA);
      expect(await contarUso(tenants.a)).toBe(NENHUMA);
    });

    it('a chamada no formato da Sprint 0 grava unidade tokens e quantidade derivada', async () => {
      await registrar(MES_DE_OUTUBRO, CUSTO_DE_UMA_CHAMADA);

      const [linha] = await consultar(
        tenants.a,
        'SELECT unidade, quantidade::float8 AS quantidade FROM modulo_atendimento.uso_ia',
      );

      expect(linha).toEqual({ unidade: 'tokens', quantidade: TOKENS_DA_CHAMADA * DUAS });
    });

    it('o banco recusa minutos com tokens, unidade desconhecida e quantidade negativa (CHECK)', async () => {
      const inserir = (unidade, tokens, quantidade) =>
        consultar(
          tenants.a,
          `INSERT INTO modulo_atendimento.uso_ia
             (tenant_id, modulo, modelo, unidade, quantidade, tokens_entrada, tokens_saida, custo_centavos, versao_precos)
           VALUES ($1::uuid, 'atendimento', 'whisper-1', $2, $3::numeric, $4::int, 0, 1, 'teste')`,
          tenants.a,
          unidade,
          quantidade,
          tokens,
        );

      await expect(inserir('minutos', UMA, UMA)).rejects.toThrow();
      await expect(inserir('horas', NENHUMA, UMA)).rejects.toThrow();
      await expect(inserir('minutos', NENHUMA, -UMA)).rejects.toThrow();
      await expect(inserir('minutos', NENHUMA, UMA)).resolves.toBeDefined();
    });
  });

  describe('C6-3: o teto barra a chamada seguinte', () => {
    it('a que cruza o teto passa; a seguinte é barrada, sem chamar o provedor nem gravar', async () => {
      await definirTeto(tenants.a, TETO_DE_100_CENTAVOS);

      expect(await gerar()).toMatchObject({ semIA: false }); // 90 de 100
      expect(await gerar()).toMatchObject({ semIA: false }); // 180: cruzou, mas passou
      expect(chamarIA).toHaveBeenCalledTimes(DUAS);

      const barrada = await gerar();

      expect(barrada).toEqual({ semIA: true, motivo: 'teto_mensal' });
      expect(chamarIA).toHaveBeenCalledTimes(DUAS);
      expect(await contarUso(tenants.a)).toBe(DUAS);
      expect(await podeUsarIA(tenants.a)).toEqual({ permitido: false, motivo: 'teto_mensal' });
    });

    it('teto 0 bloqueia; subir o teto libera de novo', async () => {
      await definirTeto(tenants.a, NENHUMA);
      expect(await podeUsarIA(tenants.a)).toEqual({ permitido: false, motivo: 'teto_mensal' });
      await definirTeto(tenants.a, TETO_GRANDE);
      expect(await podeUsarIA(tenants.a)).toEqual({ permitido: true });
    });

    it('sem teto definido: bloqueado (teto_nao_definido)', async () => {
      await prisma.$executeRaw`DELETE FROM modulo_atendimento.config_ia WHERE tenant_id = ${tenants.a}::uuid`;

      expect(await podeUsarIA(tenants.a)).toEqual({
        permitido: false,
        motivo: 'teto_nao_definido',
      });

      await definirTeto(tenants.a, null);

      expect(await podeUsarIA(tenants.a)).toEqual({
        permitido: false,
        motivo: 'teto_nao_definido',
      });

      expect(await gerar()).toEqual({ semIA: true, motivo: 'teto_nao_definido' });
      expect(chamarIA).not.toHaveBeenCalled();
    });

    it('flag atendimento.ia desligada ou módulo inativo: ia_desligada', async () => {
      await definirFlags(tenants.a, []);
      expect(await podeUsarIA(tenants.a)).toEqual({ permitido: false, motivo: 'ia_desligada' });
      await definirFlags(tenants.a, [ATENDIMENTO_FEATURES.IA]);
      await definirModulo(tenants.a, false);
      expect(await podeUsarIA(tenants.a)).toEqual({ permitido: false, motivo: 'ia_desligada' });
      expect(await gerar()).toEqual({ semIA: true, motivo: 'ia_desligada' });
    });

    it('o mês que virou zera o uso: a soma do teto é do mês atual no fuso da empresa', async () => {
      await definirTeto(tenants.a, TETO_DE_100_CENTAVOS);
      await registrar(MES_DE_OUTUBRO, TETO_DE_100_CENTAVOS * DUAS);
      expect(await podeUsarIA(tenants.a)).toEqual({ permitido: true });

      expect(
        await podeUsarIA(tenants.a, { agora: new Date(`${MES_DE_OUTUBRO}-20T15:00:00Z`) }),
      ).toEqual({ permitido: false, motivo: 'teto_mensal' });
    });
  });

  describe('C6-4: falha do provedor não registra uso', () => {
    it.each([
      ['transitória', new ErroDaIA('http_503', true)],
      ['definitiva', new ErroDaIA('http_401', false)],
    ])('falha %s: lança e nenhuma linha é gravada', async (_nome, erro) => {
      vi.mocked(chamarIA).mockRejectedValue(erro);
      await expect(gerar()).rejects.toBe(erro);
      expect(await contarUso(tenants.a)).toBe(NENHUMA);
    });

    it('modelo fora da tabela: recusa sem gravar', async () => {
      await expect(
        gerarRespostaIA(
          { tenantId: tenants.a, mensagens: MENSAGENS },
          { config: { ...CONFIG, IA_MODELO: 'gpt-5' } },
        ),
      ).rejects.toMatchObject({ statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE });

      expect(chamarIA).not.toHaveBeenCalled();
      expect(await contarUso(tenants.a)).toBe(NENHUMA);
    });

    it('usage ausente (200 sem usage): grava uma linha com 0', async () => {
      vi.mocked(chamarIA).mockResolvedValue(
        respostaDoProvedor({ tokensEntrada: NENHUMA, usageAusente: true }),
      );

      await gerar();

      const [linha] = await consultar(
        tenants.a,
        'SELECT tokens_entrada, custo_centavos::text AS custo FROM modulo_atendimento.uso_ia',
      );

      expect(linha).toMatchObject({ tokens_entrada: NENHUMA });
      expect(Number(linha.custo)).toBe(NENHUMA);
    });
  });

  describe('avisos de 80% e 100% ao DONO, uma vez por mês e nível', () => {
    it('80% e 100% avisam uma vez; repetir chamadas acima não duplica', async () => {
      await definirTeto(tenants.a, TETO_DO_AVISO);

      await registrar(MES_DO_AVISO, USO_DE_80_PORCENTO - UMA);
      expect(await notificacoes('uso_ia_80', MES_DO_AVISO)).toBe(NENHUMA);

      await registrar(MES_DO_AVISO, UMA); // 800 = 80%
      expect(await notificacoes('uso_ia_80', MES_DO_AVISO)).toBe(UMA);
      await registrar(MES_DO_AVISO, USO_ACIMA_DE_80);
      await registrar(MES_DO_AVISO, UMA);
      expect(await notificacoes('uso_ia_80', MES_DO_AVISO)).toBe(UMA);
      expect(await notificacoes('uso_ia_100', MES_DO_AVISO)).toBe(NENHUMA);

      await registrar(MES_DO_AVISO, USO_ATE_O_TETO); // passa de 1000
      expect(await notificacoes('uso_ia_100', MES_DO_AVISO)).toBe(UMA);
      await registrar(MES_DO_AVISO, UMA);
      await registrar(MES_DO_AVISO, UMA);
      expect(await notificacoes('uso_ia_100', MES_DO_AVISO)).toBe(UMA);
      expect(await notificacoes('uso_ia_80', MES_DO_AVISO)).toBe(UMA);

      const [aviso] = await consultar(
        tenants.a,
        `SELECT titulo, corpo FROM notificacoes WHERE tipo = 'uso_ia_100' AND usuario_id = $1::uuid`,
        donoA,
      );

      expect(aviso.titulo).toBe('Limite de IA do mês atingido');
      expect(aviso.corpo).toContain('passou a funcionar sem IA');
    });

    it('o mês seguinte avisa de novo', async () => {
      await definirTeto(tenants.a, TETO_DO_AVISO);
      await registrar(MES_DO_AVISO, TETO_DO_AVISO);
      await registrar(MES_SEGUINTE_DO_AVISO, TETO_DO_AVISO);
      await registrar(MES_SEGUINTE_DO_AVISO, UMA);

      expect(await notificacoes('uso_ia_100', MES_DO_AVISO)).toBe(UMA);
      expect(await notificacoes('uso_ia_100', MES_SEGUINTE_DO_AVISO)).toBe(UMA);
    });

    it('pular direto para 100% manda só o aviso de 100% (o de 80% não vem depois)', async () => {
      await definirTeto(tenants.a, TETO_DO_AVISO);
      await registrar(MES_DO_SALTO, TETO_DO_AVISO);
      expect(await notificacoes('uso_ia_100', MES_DO_SALTO)).toBe(UMA);
      expect(await notificacoes('uso_ia_80', MES_DO_SALTO)).toBe(NENHUMA);
      await registrar(MES_DO_SALTO, UMA);
      expect(await notificacoes('uso_ia_80', MES_DO_SALTO)).toBe(NENHUMA);
    });

    it('barrar por teto_mensal dispara o aviso de 100% (uma vez)', async () => {
      await definirTeto(tenants.a, TETO_DE_100_CENTAVOS);

      // Uso gravado direto, sem passar pelo registro (o aviso ainda não saiu).
      await prisma.$executeRaw`
        INSERT INTO modulo_atendimento.uso_ia
          (tenant_id, modulo, modelo, tokens_entrada, tokens_saida, custo_centavos, versao_precos)
        VALUES (${tenants.a}::uuid, 'atendimento', ${MODELO}, 1, 1, ${TETO_DE_100_CENTAVOS}::numeric, 'x')
      `;

      const mes = mesDoInstante(new Date(), 'America/Sao_Paulo');

      expect(await podeUsarIA(tenants.a)).toEqual({ permitido: false, motivo: 'teto_mensal' });
      expect(await podeUsarIA(tenants.a)).toEqual({ permitido: false, motivo: 'teto_mensal' });
      expect(await notificacoes('uso_ia_100', mes)).toBe(UMA);
    });

    it('sem teto ou com teto 0, nenhum aviso', async () => {
      await definirTeto(tenants.a, NENHUMA);
      await registrar(MES_DO_AVISO, UMA);
      await definirTeto(tenants.a, null);
      await registrar(MES_DO_AVISO, UMA);
      expect(await notificacoes('uso_ia_80', MES_DO_AVISO)).toBe(NENHUMA);
      expect(await notificacoes('uso_ia_100', MES_DO_AVISO)).toBe(NENHUMA);
    });
  });

  describe('isolamento e privacidade', () => {
    it('RLS: A não vê o uso de B, nem grava como B', async () => {
      await registrar(MES_DE_OUTUBRO, UMA, tenants.b);
      await registrar(MES_DE_OUTUBRO, UMA);

      expect(await contarUso(tenants.a)).toBe(UMA);
      expect(await contarUso(tenants.b)).toBe(UMA);

      const deB = await consultar(
        tenants.a,
        'SELECT 1 FROM modulo_atendimento.uso_ia WHERE tenant_id = $1::uuid',
        tenants.b,
      );

      expect(deB).toHaveLength(NENHUMA);

      await expect(
        consultar(
          tenants.a,
          `INSERT INTO modulo_atendimento.uso_ia
             (tenant_id, modulo, modelo, tokens_entrada, tokens_saida, custo_centavos, versao_precos)
           VALUES ($1::uuid, 'atendimento', 'x', 1, 1, 1, 'x')`,
          tenants.b,
        ),
      ).rejects.toThrow();

      const uso = await obterUsoMensal(tenants.b, MES_DE_OUTUBRO);

      expect(uso.totalCentavos).toBe(UMA);
    });

    it('nada de prompt ou resposta no banco: só ids, modelo, tokens e custo', async () => {
      await gerar();

      const colunas = await prisma.$queryRaw`
        SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'modulo_atendimento' AND table_name = 'uso_ia'
        ORDER BY ordinal_position
      `;

      expect(colunas.map((coluna) => coluna.column_name)).toEqual(COLUNAS_DE_USO);

      const linhas = await consultar(
        tenants.a,
        'SELECT to_jsonb(u)::text AS linha FROM modulo_atendimento.uso_ia u',
      );
      const tudo = JSON.stringify(linhas);

      expect(tudo).not.toContain(PROMPT_SECRETO);
      expect(tudo).not.toContain(RESPOSTA_SECRETA);
    });

    it('nada de prompt ou resposta no log (sucesso, barrado e falha)', async () => {
      await gerar();
      vi.mocked(chamarIA).mockRejectedValueOnce(new ErroDaIA('http_500', true));
      await gerar().catch(() => {});
      await definirTeto(tenants.a, NENHUMA);
      await gerar();

      const log = [console.info, console.warn, console.error, console.log]
        .flatMap((funcao) => vi.mocked(funcao).mock.calls)
        .flat()
        .map(String)
        .join('\n');

      expect(log).not.toContain(PROMPT_SECRETO);
      expect(log).not.toContain(RESPOSTA_SECRETA);
      expect(log).not.toContain(CHAVE_DE_IA);
    });
  });

  describe('rotas', () => {
    const URL_TETO = (tenantId) => `/admin/tenants/${tenantId}/atendimento/teto-ia`;
    const com = (token) => ({ authorization: `Bearer ${token}` });

    it('MASTER define o teto: grava com quem alterou e devolve o uso do mês', async () => {
      const resposta = await app.inject({
        method: 'PUT',
        url: URL_TETO(tenants.a),
        headers: com(tokenMaster),
        payload: { tetoCentavos: TETO_DE_100_CENTAVOS },
      });

      expect(resposta.statusCode).toBe(HTTP_STATUS.OK);

      expect(resposta.json().data).toMatchObject({
        tetoCentavos: TETO_DE_100_CENTAVOS,
        totalCentavos: NENHUMA,
        percentual: NENHUMA,
        permitido: true,
      });

      const [config] = await prisma.$queryRaw`
        SELECT teto_mensal_centavos AS teto, atualizado_por::text AS por
        FROM modulo_atendimento.config_ia WHERE tenant_id = ${tenants.a}::uuid
      `;

      expect(config).toEqual({ teto: TETO_DE_100_CENTAVOS, por: masterA });
    });

    it('teto null tira o teto e bloqueia a IA; 0 também bloqueia', async () => {
      const semTeto = await app.inject({
        method: 'PUT',
        url: URL_TETO(tenants.a),
        headers: com(tokenMaster),
        payload: { tetoCentavos: null },
      });

      expect(semTeto.json().data).toMatchObject({
        tetoCentavos: null,
        percentual: null,
        permitido: false,
        motivo: 'teto_nao_definido',
      });

      const zero = await app.inject({
        method: 'PUT',
        url: URL_TETO(tenants.a),
        headers: com(tokenMaster),
        payload: { tetoCentavos: NENHUMA },
      });

      expect(zero.json().data).toMatchObject({ permitido: false, motivo: 'teto_mensal' });
    });

    it('empresa inexistente → 404; DONO → 403 e nada muda', async () => {
      const inexistente = await app.inject({
        method: 'PUT',
        url: URL_TETO(randomUUID()),
        headers: com(tokenMaster),
        payload: { tetoCentavos: TETO_DE_100_CENTAVOS },
      });

      expect(inexistente.statusCode).toBe(HTTP_STATUS.NOT_FOUND);

      const proibido = await app.inject({
        method: 'PUT',
        url: URL_TETO(tenants.a),
        headers: com(tokenDono),
        payload: { tetoCentavos: UMA },
      });

      expect(proibido.statusCode).toBe(HTTP_STATUS.FORBIDDEN);

      const [config] = await prisma.$queryRaw`
        SELECT teto_mensal_centavos AS teto FROM modulo_atendimento.config_ia
        WHERE tenant_id = ${tenants.a}::uuid
      `;

      expect(config.teto).toBe(TETO_GRANDE);
    });

    it('GET /admin/atendimento/uso-ia lista as empresas com o módulo, do maior uso para o menor', async () => {
      await definirTeto(tenants.a, TETO_DE_100_CENTAVOS);
      await definirTeto(tenants.b, null);
      await registrar(MES_DE_OUTUBRO, TRINTA);
      await registrar(MES_DE_OUTUBRO, VINTE, tenants.b);

      const resposta = await app.inject({
        method: 'GET',
        url: `/admin/atendimento/uso-ia?mes=${MES_DE_OUTUBRO}`,
        headers: com(tokenMaster),
      });

      expect(resposta.statusCode).toBe(HTTP_STATUS.OK);

      const lista = resposta.json().data;
      const nossas = lista.filter((item) => [tenants.a, tenants.b].includes(item.tenantId));

      expect(nossas.map((item) => item.tenantId)).toEqual([tenants.a, tenants.b]);

      expect(nossas[NENHUMA]).toMatchObject({
        totalCentavos: TRINTA,
        tetoCentavos: TETO_DE_100_CENTAVOS,
        percentual: TRINTA,
        permitido: true,
      });

      expect(nossas[UMA]).toMatchObject({
        totalCentavos: VINTE,
        tetoCentavos: null,
        percentual: null,
        permitido: false,
        motivo: 'teto_nao_definido',
      });

      // Quem não tem o módulo não aparece.
      expect(lista.some((item) => item.tenantId === tenants.semModulo)).toBe(false);

      const valores = lista.map((item) => item.totalCentavos);

      expect(valores).toEqual([...valores].sort((x, y) => y - x));
    });

    it('GET /atendimento/uso-ia: o DONO vê o uso da própria empresa e a permissão', async () => {
      await registrar(MES_DE_OUTUBRO, TRINTA);

      const resposta = await app.inject({
        method: 'GET',
        url: `/atendimento/uso-ia?mes=${MES_DE_OUTUBRO}`,
        headers: com(tokenDono),
      });

      expect(resposta.statusCode).toBe(HTTP_STATUS.OK);

      expect(resposta.json().data).toMatchObject({
        mes: MES_DE_OUTUBRO,
        totalCentavos: TRINTA,
        permitido: true,
      });
    });
  });
});
