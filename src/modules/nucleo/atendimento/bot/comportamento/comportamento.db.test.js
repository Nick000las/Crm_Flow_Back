import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient } from '#core/db/tenantClient.js';

import { MODULO_ATENDIMENTO } from '../../constants.js';
import {
  contarMensagensDoBot,
  lerIdExternoDaMensagem,
  listarConversasParadasNaRotina,
  reservarAindaEstaAi,
  soltarAindaEstaAi,
} from './adapters/comportamento.repository.js';

/**
 * S2-G09 contra o Postgres (0201): o "ainda está aí?" é listado só para quem parou no meio de uma
 * rotina com o bot sozinho; a marca é idempotente (uma por conversa, nunca repete, mesmo com
 * execuções em paralelo), para se o cliente voltar e respeita bloqueio, humano e modo sombra; a
 * auditoria fica em `rodadas_bot.fontes`. Também o id da Meta da mensagem citada e a contagem do
 * bot usada pela resposta dividida.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com
 * `CRM_DB_TESTS=1`. Exige as migrations até a 0201.
 */

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const LIMITE_ALEATORIO = 1_000_000_000;
const PARALELAS = 6;
const MINUTOS = 30;
const MINUTOS_DEMAIS = 60;
const ENTRADA_HA = 50;
const SAIDA_HA = 40;
const LOTE = 10;
const JANELA_CURTA = 300;
const JANELA_LONGA = 3_600;
const DIA = 86_400;
const DUAS = 2;

rodar('"Ainda está aí?" e comportamento do bot (S2-G09) no banco', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  let canal = '';
  let contato = '';
  let conversa = '';

  const mensagem = async ({ direcao = 'entrada', tipoEnvio = null, minutosAtras = 0 } = {}) =>
    (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.mensagens
          (tenant_id, conversa_id, canal_id, direcao, tipo, tipo_envio, conteudo, external_id,
           created_at)
        VALUES (${tenantA}::uuid, ${conversa}::uuid, ${canal}::uuid, ${direcao}, 'texto',
                ${tipoEnvio}, 'Oi', ${`wamid.SMOKE.G09.${randomUUID()}`},
                (now() AT TIME ZONE 'UTC') - make_interval(mins => ${minutosAtras}::int))
        RETURNING id::text
      `
    )[0].id;

  /** Cliente escreveu, o bot respondeu dentro de uma rotina na situação dada. */
  const paradaNaRotina = async (situacao = 'seguindo') => {
    const entrada = await mensagem({ minutosAtras: ENTRADA_HA });
    const saida = await mensagem({ direcao: 'saida', tipoEnvio: 'ia', minutosAtras: SAIDA_HA });
    const [{ id: rodadaId }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.rodadas_bot
        (tenant_id, conversa_id, mensagem_id, estado, decisao, tentativa_em, resposta_mensagem_id)
      VALUES (${tenantA}::uuid, ${conversa}::uuid, ${entrada}::uuid, 'concluida', 'responder',
              CURRENT_TIMESTAMP, ${saida}::uuid)
      RETURNING id::text
    `;

    await prisma.$executeRaw`
      INSERT INTO modulo_atendimento.rotinas_uso
        (tenant_id, conversa_id, rodada_id, rotina_versao, rotina_titulo, situacao)
      VALUES (${tenantA}::uuid, ${conversa}::uuid, ${rodadaId}::uuid, 1, 'Orçamento', ${situacao})
    `;

    return { entrada, saida, rodadaId };
  };

  const listar = (minutos = MINUTOS) =>
    listarConversasParadasNaRotina(tenantA, { minutos, agora: new Date(), limite: LOTE });

  const fontesDaRodada = async (rodadaId) =>
    (
      await prisma.$queryRaw`
        SELECT fontes FROM modulo_atendimento.rodadas_bot
        WHERE tenant_id = ${tenantA}::uuid AND id = ${rodadaId}::uuid
      `
    )[0].fontes;

  beforeAll(async () => {
    for (const tenantId of [tenantA, tenantB]) {
      await prisma.tenant.create({
        data: {
          id: tenantId,
          nome: 'SMOKE G09',
          subdomain: `smoke-g09-${tenantId.slice(0, TAMANHO_SUFIXO)}`,
        },
      });

      await prisma.tenantModule.create({ data: { tenantId, moduleKey: MODULO_ATENDIMENTO } });
    }

    canal = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
        VALUES (${tenantA}::uuid, 'whatsapp', 'Canal G09',
                ${`96${randomInt(LIMITE_ALEATORIO)}1`}, 'ativo')
        RETURNING id::text
      `
    )[0].id;

    contato = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo)
        VALUES (${tenantA}::uuid, ${canal}::uuid, '5511911119090')
        RETURNING id::text
      `
    )[0].id;
  });

  beforeEach(async () => {
    await prisma.$executeRaw`
      UPDATE modulo_atendimento.conversas SET status = 'resolvida'
      WHERE tenant_id = ${tenantA}::uuid
    `;

    await prisma.$executeRaw`
      UPDATE modulo_atendimento.contatos_canal SET bloqueado_em = NULL
      WHERE tenant_id = ${tenantA}::uuid
    `;

    conversa = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.conversas
          (tenant_id, canal_id, contato_id, modo_ia, janela_24h_expira_em)
        VALUES (${tenantA}::uuid, ${canal}::uuid, ${contato}::uuid, 'autopilot',
                (now() AT TIME ZONE 'UTC') + interval '20 hours')
        RETURNING id::text
      `
    )[0].id;
  });

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
    await encerrarCache();
  });

  it('lista quem parou no meio da rotina, só depois dos minutos', async () => {
    const { saida, rodadaId } = await paradaNaRotina();

    expect(await listar()).toEqual([
      expect.objectContaining({ conversaId: conversa, ultimaMensagemId: saida, rodadaId }),
    ]);

    expect(await listar(MINUTOS_DEMAIS)).toEqual([]);

    // Outro tenant não vê nada (RLS e tenant explícito).
    expect(
      await listarConversasParadasNaRotina(tenantB, {
        minutos: MINUTOS,
        agora: new Date(),
        limite: LOTE,
      }),
    ).toEqual([]);
  });

  it('rotina concluída ou fora: não lista', async () => {
    await paradaNaRotina('concluida');

    expect(await listar()).toEqual([]);
  });

  it('idempotente: execuções em paralelo marcam uma vez só, e a auditoria vai à rodada', async () => {
    const { saida, rodadaId } = await paradaNaRotina();
    const pedido = { conversaId: conversa, chave: saida, rodadaId };
    const resultados = await Promise.all(
      Array.from({ length: PARALELAS }, () => reservarAindaEstaAi(tenantA, pedido)),
    );

    expect(resultados.filter(Boolean)).toHaveLength(1);
    expect(await reservarAindaEstaAi(tenantA, pedido)).toBe(false);
    expect(await listar()).toEqual([]);

    expect(await fontesDaRodada(rodadaId)).toMatchObject({
      aindaEstaAi: { avisoId: expect.any(String) },
    });

    // Envio recusado: solta a marca e a auditoria; pode tentar de novo.
    await soltarAindaEstaAi(tenantA, pedido);

    expect(await fontesDaRodada(rodadaId)).not.toHaveProperty('aindaEstaAi');
    expect(await listar()).toHaveLength(1);
    expect(await reservarAindaEstaAi(tenantA, pedido)).toBe(true);
  });

  it('nunca repete na conversa: o próprio "ainda está aí?" não abre outro', async () => {
    const { saida, rodadaId } = await paradaNaRotina();

    expect(
      await reservarAindaEstaAi(tenantA, { conversaId: conversa, chave: saida, rodadaId }),
    ).toBe(true);

    // O "ainda está aí?" saiu (bot, há 40 min) e o cliente não respondeu.
    const lembrete = await mensagem({ direcao: 'saida', tipoEnvio: 'ia', minutosAtras: MINUTOS });

    expect(await listar(1)).toEqual([]);

    expect(
      await reservarAindaEstaAi(tenantA, { conversaId: conversa, chave: lembrete, rodadaId: null }),
    ).toBe(false);
  });

  it('o cliente voltou entre a listagem e a reserva: não marca', async () => {
    const { saida, rodadaId } = await paradaNaRotina();

    await mensagem();

    expect(
      await reservarAindaEstaAi(tenantA, { conversaId: conversa, chave: saida, rodadaId }),
    ).toBe(false);

    expect(await listar()).toEqual([]);
  });

  it('contato bloqueado, humano, transbordo ou modo sombra: nem lista nem marca', async () => {
    const { saida, rodadaId } = await paradaNaRotina();
    const pedido = { conversaId: conversa, chave: saida, rodadaId };

    await prisma.$executeRaw`
      UPDATE modulo_atendimento.contatos_canal SET bloqueado_em = CURRENT_TIMESTAMP
      WHERE tenant_id = ${tenantA}::uuid AND id = ${contato}::uuid
    `;

    expect(await listar()).toEqual([]);
    expect(await reservarAindaEstaAi(tenantA, pedido)).toBe(false);

    await prisma.$executeRaw`
      UPDATE modulo_atendimento.contatos_canal SET bloqueado_em = NULL
      WHERE tenant_id = ${tenantA}::uuid AND id = ${contato}::uuid
    `;

    await prisma.$executeRaw`
      UPDATE modulo_atendimento.conversas
      SET aguardando_humano_desde = CURRENT_TIMESTAMP, transbordo_gatilho = 'regra',
          transbordo_motivo = 'irritacao_do_cliente'
      WHERE tenant_id = ${tenantA}::uuid AND id = ${conversa}::uuid
    `;

    expect(await listar()).toEqual([]);
    expect(await reservarAindaEstaAi(tenantA, pedido)).toBe(false);

    await prisma.$executeRaw`
      UPDATE modulo_atendimento.conversas
      SET aguardando_humano_desde = NULL, modo_ia = 'shadow'
      WHERE tenant_id = ${tenantA}::uuid AND id = ${conversa}::uuid
    `;

    expect(await listar()).toEqual([]);
    expect(await reservarAindaEstaAi(tenantA, pedido)).toBe(false);
  });

  it('id da Meta só da mensagem recebida da conversa; contagem do bot nas janelas', async () => {
    const { entrada, saida } = await paradaNaRotina();

    expect(
      await lerIdExternoDaMensagem(tenantA, { conversaId: conversa, mensagemId: entrada }),
    ).toMatch(/^wamid\.SMOKE\.G09\./u);

    expect(
      await lerIdExternoDaMensagem(tenantA, { conversaId: conversa, mensagemId: saida }),
    ).toBeNull();

    expect(
      await lerIdExternoDaMensagem(tenantB, { conversaId: conversa, mensagemId: entrada }),
    ).toBeNull();

    await mensagem({ direcao: 'saida', tipoEnvio: 'ia' });

    expect(
      await contarMensagensDoBot(tenantA, {
        conversaId: conversa,
        curtaSegundos: JANELA_CURTA,
        longaSegundos: JANELA_LONGA,
        diaSegundos: DIA,
      }),
    ).toEqual({ curta: 1, longa: DUAS, dia: DUAS });
  });
});
