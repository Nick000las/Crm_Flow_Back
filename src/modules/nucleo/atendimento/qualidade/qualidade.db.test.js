import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { getAdminClient } from '#core/db/tenantClient.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import {
  canaisDaWaba,
  comQualidadeTravada,
  contarSaidasDoCanal,
  lerPausa,
  listarQualidadeDoTenant,
} from './adapters/qualidade.repository.js';
import { TAXA_DE_ERRO } from './constants.js';

const graph = vi.hoisted(() => ({ buscarQualidadeNaGraph: vi.fn() }));

vi.mock('#modules/nucleo/atendimento/adapters/posse-do-numero.provider.js', () => graph);

vi.mock('#modules/nucleo/atendimento/services/canal-token.service.js', () => ({
  decifrarTokenDoCanal: () => 'token',
}));

vi.mock('#core/tenant/feature-flags.js', () => ({ featureAtiva: async () => true }));
vi.mock('#core/tenant/module-access.js', () => ({ moduloAtivo: async () => true }));

vi.mock('#core/config/env.js', () => ({
  loadEnv: () => ({ WHATSAPP_GRAPH_URL: 'https://graph.exemplo' }),
}));

const {
  avaliarErrosDoEnvio,
  envioAutomaticoPausado,
  retomarEnviosAutomaticos,
  tratarEventoDeQualidade,
  varrerQualidade,
} = await import('./services/qualidade.service.js');

/**
 * Qualidade do número (S3-D04) contra o Postgres: tenant pela WABA e pelo número, RLS, trava da
 * linha, histórico legado, ordem dos eventos, conta das recusas e a retomada.
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com `CRM_DB_TESTS=1`.
 * Exige a 0213. Use SEMPRE um banco descartável.
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const LIMITE_ALEATORIO = 1_000_000_000;
const TAMANHO_SUFIXO = 8;
const MS = 1_000;
const DOIS_MIN = 120_000;
const UMA_HORA_S = 3_600;
const RECUSAS = TAXA_DE_ERRO.BLOQUEIOS_MAX;
const INICIO = '2026-12-17T12:00:00Z';

const idNovo = () => `97${Date.now()}${randomInt(LIMITE_ALEATORIO)}`;

rodar('Qualidade do número (S3-D04) no banco (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const donoA = randomUUID();
  const canalA = randomUUID();
  const canalB = randomUUID();
  const waba = idNovo();
  const telefoneA = '5511912345678';
  const telefoneB = '5511987654321';
  let conversaA;
  let relogio = Date.parse(INICIO);

  /** Cada passo do teste anda 2 min (a Graph não é chamada de novo em menos de 1 min). */
  const agora = () => {
    relogio += DOIS_MIN;

    return new Date(relogio);
  };

  const evento = (value, eventoEm = relogio / MS) => ({
    wabaId: waba,
    eventoEm,
    recebidoEm: relogio,
    value: { display_phone_number: `+${telefoneA}`, ...value },
  });

  const historico = async () =>
    /** @type {{ rating: string }[]} */ (
      await prisma.$queryRaw`
        SELECT rating FROM quality_rating_history
        WHERE tenant_id = ${tenantA}::uuid ORDER BY captured_at, rating
      `
    ).map((linha) => linha.rating);

  beforeAll(async () => {
    for (const id of [tenantA, tenantB]) {
      await prisma.tenant.create({
        data: {
          id,
          nome: 'SMOKE qualidade',
          subdomain: `smoke-qld-${id.slice(0, TAMANHO_SUFIXO)}`,
        },
      });
    }

    await prisma.$executeRaw`
      INSERT INTO usuarios (id, tenant_id, nome, email, role, ativo)
      VALUES (${donoA}::uuid, ${tenantA}::uuid, 'Dono', ${`dono-${donoA}@smoke.test`}, 'DONO', TRUE)
    `;

    // A mesma WABA em dois tenants (D-C10-4): o número decide.
    await prisma.$executeRaw`
      INSERT INTO modulo_atendimento.canais
        (id, tenant_id, tipo, nome, numero_exibicao, phone_number_id, waba_id, estado, token_cifrado)
      VALUES
        (${canalA}::uuid, ${tenantA}::uuid, 'whatsapp', 'Recepção', ${`+55 (11) 91234-5678`},
         ${idNovo()}, ${waba}, 'ativo', 'x'),
        (${canalB}::uuid, ${tenantB}::uuid, 'whatsapp', 'Outro', ${telefoneB}, ${idNovo()},
         ${waba}, 'ativo', 'x')
    `;

    const [{ id: contato }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo)
      VALUES (${tenantA}::uuid, ${canalA}::uuid, '5511900000001')
      RETURNING id::text
    `;

    [{ id: conversaA }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.conversas (tenant_id, canal_id, contato_id)
      VALUES (${tenantA}::uuid, ${canalA}::uuid, ${contato}::uuid)
      RETURNING id::text
    `;
  });

  afterAll(async () => {
    await prisma.$executeRaw`
      DELETE FROM quality_rating_history WHERE tenant_id IN (${tenantA}::uuid, ${tenantB}::uuid)
    `;

    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
  });

  beforeEach(() => {
    graph.buscarQualidadeNaGraph.mockReset();
  });

  it('acha o canal pela WABA e pelos dígitos; o de outro tenant fica de fora', async () => {
    const canais = await canaisDaWaba(waba);

    expect(canais).toEqual(
      expect.arrayContaining([
        { tenantId: tenantA, canalId: canalA, digitos: telefoneA },
        { tenantId: tenantB, canalId: canalB, digitos: telefoneB },
      ]),
    );

    graph.buscarQualidadeNaGraph.mockResolvedValue({ qualityRating: 'RED' });

    expect(
      await tratarEventoDeQualidade(evento({ event: 'THROUGHPUT_UPGRADE' }), { agora: agora() }),
    ).toEqual({ atualizados: 1 });

    expect(await lerPausa(tenantB, { canalId: canalB })).toBeNull();
    expect(await lerPausa(tenantA, { conversaId: conversaA })).toMatchObject({ nivel: 'total' });
    expect(await historico()).toEqual(['RED']);

    const [aviso] = await prisma.$queryRaw`
      SELECT tipo, dados FROM notificacoes WHERE tenant_id = ${tenantA}::uuid
    `;

    expect(aviso).toMatchObject({ tipo: 'qualidade_do_numero', dados: { pausa: 'total' } });
  });

  it('RLS: o tenant B não lê nem trava a linha do A', async () => {
    expect(await lerPausa(tenantB, { canalId: canalA })).toBeNull();
    expect(await comQualidadeTravada(tenantB, canalA, async (_tx, linha) => linha)).toBeNull();

    expect((await listarQualidadeDoTenant(tenantB)).map((linha) => linha.canalId)).toEqual([
      canalB,
    ]);

    await expect(
      retomarEnviosAutomaticos({ tenantId: tenantB, userId: donoA }, canalA),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });
  });

  it('trava: vermelho segura automação e lembrete fora da janela; dentro da janela segue', async () => {
    const pausado = (envio) => envioAutomaticoPausado(tenantA, envio);

    expect(await pausado({ canalId: canalA, tipo: 'automacao' })).toBe(true);
    expect(await pausado({ conversaId: conversaA, tipo: 'lembrete' })).toBe(true);

    expect(await pausado({ conversaId: conversaA, tipo: 'lembrete', janelaAberta: true })).toBe(
      false,
    );

    expect(await envioAutomaticoPausado(tenantB, { canalId: canalB, tipo: 'automacao' })).toBe(
      false,
    );
  });

  it('repetido e fora de ordem não mudam nada', async () => {
    graph.buscarQualidadeNaGraph.mockRejectedValue(new Error('rede'));

    await tratarEventoDeQualidade(evento({ event: 'FLAGGED' }, relogio / MS - UMA_HORA_S), {
      agora: agora(),
    });

    await tratarEventoDeQualidade(evento({ event: 'FLAGGED' }, relogio / MS - UMA_HORA_S), {
      agora: agora(),
    });

    expect(await historico()).toEqual(['RED']);
  });

  it('retomada manual pelo DONO; voltar ao verde limpa e avisa', async () => {
    const retomado = await retomarEnviosAutomaticos({ tenantId: tenantA, userId: donoA }, canalA, {
      agora: agora(),
    });

    expect(retomado).toMatchObject({ pausa: 'nenhuma', liberadoAte: 'total' });

    expect(await envioAutomaticoPausado(tenantA, { canalId: canalA, tipo: 'automacao' })).toBe(
      false,
    );

    graph.buscarQualidadeNaGraph.mockResolvedValue({ qualityRating: 'GREEN' });

    const relatorio = await varrerQualidade({ agora: agora() });

    expect(relatorio.falhas).toBe(0);

    const [linha] = (await listarQualidadeDoTenant(tenantA)).filter(
      (item) => item.canalId === canalA,
    );

    expect(linha).toMatchObject({ qualidade: 'GREEN', nivel: 'nenhuma', liberadoAte: null });
    expect(await historico()).toEqual(['RED', 'GREEN']);
  });

  it('recusas da Meta nas 24 h pausam as automações; erro de outro canal não conta', async () => {
    for (let i = 0; i < RECUSAS; i += 1) {
      await prisma.$executeRaw`
        INSERT INTO modulo_atendimento.mensagens
          (tenant_id, conversa_id, canal_id, direcao, tipo, envio_estado, erro_codigo)
        VALUES (${tenantA}::uuid, ${conversaA}::uuid, ${canalA}::uuid, 'saida', 'template',
                'falhou', 'limite_da_meta')
      `;
    }

    const contagem = await contarSaidasDoCanal(tenantA, canalA, {
      desde: new Date(Date.now() - TAXA_DE_ERRO.JANELA_MS),
      codigosDeRecusa: TAXA_DE_ERRO.CODIGOS_DE_RECUSA,
      codigosDeBloqueio: TAXA_DE_ERRO.CODIGOS_DE_BLOQUEIO,
    });

    expect(contagem).toEqual({ envios: RECUSAS, recusas: RECUSAS, bloqueios: RECUSAS });

    expect(
      await contarSaidasDoCanal(tenantB, canalA, {
        desde: new Date(0),
        codigosDeRecusa: [],
        codigosDeBloqueio: [],
      }),
    ).toEqual({ envios: 0, recusas: 0, bloqueios: 0 });

    await avaliarErrosDoEnvio(tenantA, canalA, 'limite_da_meta');

    expect(await lerPausa(tenantA, { canalId: canalA })).toMatchObject({ nivel: 'parcial' });

    expect(await envioAutomaticoPausado(tenantA, { conversaId: conversaA, tipo: 'lembrete' })).toBe(
      false,
    );
  });

  it('o app_tenant não apaga a linha (REVOKE DELETE)', async () => {
    await expect(
      comQualidadeTravada(
        tenantA,
        canalA,
        (tx) => tx.$executeRaw`DELETE FROM modulo_atendimento.qualidade_do_numero`,
      ),
    ).rejects.toThrow();
  });
});
