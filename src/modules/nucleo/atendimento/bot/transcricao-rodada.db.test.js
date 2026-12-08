import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { invalidarFeatures } from '#core/tenant/feature-flags.js';
import { invalidarAcessoModulo } from '#core/tenant/module-access.js';

import { ATENDIMENTO_FEATURES, MODULO_ATENDIMENTO } from '../constants.js';
import { responderMensagem } from './services/orquestrador.service.js';

/**
 * Áudio contra o Postgres: a rodada pedida na entrada é ignorada enquanto não há texto; a
 * pedida pela conclusão da transcrição responde uma vez, e não responde se o cliente já
 * escreveu depois. A IA e o envio são dublês.
 *
 * GRAVA no banco de `DATABASE_URL` (tenant SMOKE, apagado no fim): só roda com `CRM_DB_TESTS=1`.
 */

const dubles = vi.hoisted(() => ({ gerarRespostaIA: null, enviarMensagem: null }));

vi.mock('../services/ia.service.js', () => ({
  gerarRespostaIA: (...args) => dubles.gerarRespostaIA(...args),
}));

vi.mock('../envio/services/envio.service.js', () => ({
  enviarMensagem: (...args) => dubles.enviarMensagem(...args),
}));

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const LIMITE_ALEATORIO = 1_000_000_000;

rodar('Rodada do áudio transcrito no banco (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantId = randomUUID();
  let canalId = '';
  let conversaId = '';

  const inserir = async ({ direcao = 'entrada', tipo = 'texto', texto = null }) =>
    (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.mensagens
          (tenant_id, conversa_id, canal_id, direcao, tipo, tipo_envio, conteudo, external_id,
           created_at)
        VALUES (${tenantId}::uuid, ${conversaId}::uuid, ${canalId}::uuid, ${direcao}, ${tipo},
                ${direcao === 'saida' ? 'ia' : null}, ${texto},
                ${`wamid.SMOKE.AUDIO.${randomUUID()}`}, clock_timestamp())
        RETURNING id::text
      `
    )[0].id;

  /** A transcrição só grava em áudio com arquivo; aqui o texto entra direto. */
  const transcrever = (mensagemId) => prisma.$executeRaw`
    UPDATE modulo_atendimento.mensagens SET transcricao = 'Qual o horário?'
    WHERE id = ${mensagemId}::uuid
  `;

  const responder = (mensagemId) => responderMensagem({ tenantId, mensagemId });

  beforeAll(async () => {
    await prisma.tenant.create({
      data: {
        id: tenantId,
        nome: 'SMOKE audio',
        subdomain: `smoke-audio-${tenantId.slice(0, TAMANHO_SUFIXO)}`,
      },
    });

    await prisma.tenantModule.create({ data: { tenantId, moduleKey: MODULO_ATENDIMENTO } });

    for (const featureKey of [ATENDIMENTO_FEATURES.CANAL_WHATSAPP, ATENDIMENTO_FEATURES.IA]) {
      await prisma.tenantModuleFeature.create({
        data: { tenantId, moduleKey: MODULO_ATENDIMENTO, featureKey },
      });
    }

    await invalidarFeatures(tenantId);
    await invalidarAcessoModulo(tenantId);

    await prisma.$executeRaw`
      INSERT INTO modulo_atendimento.config_bot (tenant_id, ligado) VALUES (${tenantId}::uuid, TRUE)
    `;

    canalId = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
        VALUES (${tenantId}::uuid, 'whatsapp', 'Canal', ${`94${randomInt(LIMITE_ALEATORIO)}1`},
                'ativo')
        RETURNING id::text
      `
    )[0].id;
  });

  beforeEach(async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    // Conversa nova por teste.
    const contato = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo)
        VALUES (${tenantId}::uuid, ${canalId}::uuid, ${randomUUID()})
        RETURNING id::text
      `
    )[0].id;

    conversaId = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.conversas
          (tenant_id, canal_id, contato_id, modo_ia, janela_24h_expira_em)
        VALUES (${tenantId}::uuid, ${canalId}::uuid, ${contato}::uuid, 'autopilot',
                now() + interval '24 hours')
        RETURNING id::text
      `
    )[0].id;

    dubles.gerarRespostaIA = vi.fn(async () => ({
      semIA: false,
      texto: '{"decisao":"responder","resposta":"Das 9h às 18h."}',
      modelo: 'gpt-4o-mini',
      tokens: { entrada: 1, saida: 1, cache: 0 },
      custoCentavos: 0,
    }));

    dubles.enviarMensagem = vi.fn(async () => ({
      mensagemId: await inserir({ direcao: 'saida', texto: 'x' }),
    }));
  });

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: tenantId } });
    vi.restoreAllMocks();
    await encerrarCache();
  });

  it('sem texto é ignorada; transcrita, responde uma vez só', async () => {
    const audio = await inserir({ tipo: 'audio' });

    await expect(responder(audio)).resolves.toMatchObject({ motivo: 'sem_texto' });
    await transcrever(audio);

    const [primeira, segunda] = [await responder(audio), await responder(audio)];

    expect(primeira).toMatchObject({ resultado: 'concluida' });
    expect(segunda).toMatchObject({ motivo: 'rodada_ja_feita' });
    expect(dubles.enviarMensagem).toHaveBeenCalledTimes(1);
  });

  it('transcrição que chega depois de uma mensagem mais nova não responde', async () => {
    const audio = await inserir({ tipo: 'audio' });
    const texto = await inserir({ texto: 'Deixa, me diz o endereço' });

    await expect(responder(texto)).resolves.toMatchObject({ resultado: 'concluida' });
    await transcrever(audio);

    await expect(responder(audio)).resolves.toMatchObject({ motivo: 'mensagem_superada' });
    expect(dubles.enviarMensagem).toHaveBeenCalledTimes(1);
  });
});
