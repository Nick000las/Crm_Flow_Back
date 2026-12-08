import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { getAdminClient } from '#core/db/tenantClient.js';
import { ROLES } from '#shared/constants/index.js';

import {
  criarRascunho,
  lerRascunhoPendente,
  tomarParaEnvio,
} from '../adapters/rascunhos.repository.js';
import { listarRodadasAuditadas } from '../auditoria/adapters/auditoria.repository.js';
import {
  gravarConfigDoPrazo,
  lerConfigDoPrazo,
  listarRascunhosVencidos,
  marcarVencido,
  tomarParaEnvioPeloPrazo,
} from './adapters/prazo.repository.js';

/**
 * S1-D02 e S1-D09 contra o Postgres (0081 e 0084): prazo vencido, posse única do envio pelo
 * prazo, estado `vencido` em aberto, consulta da auditoria e RLS; o envio pelo prazo respeita
 * humano na conversa e devolução ao bot (S1-D07).
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com
 * `CRM_DB_TESTS=1`. Exige as migrations até 0084.
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const LIMITE_ALEATORIO = 1_000_000_000;
const PARALELAS = 5;
const PRAZO = 30;
const LOTE = 50;
const PERIODO = 86_400;

rodar('Prazo e auditoria do bot no banco (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const dona = randomUUID();
  let canal = '';
  let conversa = '';
  let sequencia = 0;

  /** Uma mensagem do cliente, a rodada em sombra e o rascunho pendente dela. */
  const novoRascunho = async () => {
    sequencia += 1;

    const [mensagem] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.mensagens
        (tenant_id, conversa_id, canal_id, direcao, tipo, conteudo, external_id, created_at)
      VALUES (${tenantA}::uuid, ${conversa}::uuid, ${canal}::uuid, 'entrada', 'texto', 'Oi',
              ${`wamid.SMOKE.PRAZO.${sequencia}.${randomInt(LIMITE_ALEATORIO)}`},
              now() + make_interval(secs => ${sequencia}))
      RETURNING id::text
    `;
    const [rodada] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.rodadas_bot
        (tenant_id, conversa_id, mensagem_id, estado, modo_ia, decisao, motivo, entrega, resposta, fontes)
      VALUES (${tenantA}::uuid, ${conversa}::uuid, ${mensagem.id}::uuid, 'concluida', 'shadow',
              'responder', 'decisao_do_modelo', 'rascunho', 'Das 9h às 18h.',
              ${JSON.stringify({ faq: [] })}::jsonb)
      RETURNING id::text
    `;

    return criarRascunho(tenantA, { conversaId: conversa, rodadaId: rodada.id });
  };

  /** Faz o rascunho e a configuração parecerem antigos. */
  const envelhecer = async (rascunhoId) => {
    await prisma.$executeRaw`
      UPDATE modulo_atendimento.config_prazo_aprovacao
      SET atualizado_em = CURRENT_TIMESTAMP - interval '2 hours'
      WHERE tenant_id = ${tenantA}::uuid
    `;

    await prisma.$executeRaw`
      UPDATE modulo_atendimento.rascunhos_bot
      SET created_at = CURRENT_TIMESTAMP - interval '1 hour'
      WHERE id = ${rascunhoId}::uuid
    `;
  };

  beforeAll(async () => {
    for (const [tenantId, nome] of [
      [tenantA, 'SMOKE prazo A'],
      [tenantB, 'SMOKE prazo B'],
    ]) {
      await prisma.tenant.create({
        data: { id: tenantId, nome, subdomain: `smoke-prz-${tenantId.slice(0, TAMANHO_SUFIXO)}` },
      });
    }

    await prisma.usuario.create({
      data: {
        id: dona,
        tenantId: tenantA,
        nome: 'Dona',
        email: `${dona}@smoke.test`,
        senhaHash: 'test',
        role: ROLES.DONO,
      },
    });

    const [linhaDoCanal] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
      VALUES (${tenantA}::uuid, 'whatsapp', 'Canal SMOKE', ${`95${randomInt(LIMITE_ALEATORIO)}`}, 'ativo')
      RETURNING id::text
    `;

    canal = linhaDoCanal.id;

    const [contato] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo)
      VALUES (${tenantA}::uuid, ${canal}::uuid, ${`55119${randomInt(LIMITE_ALEATORIO)}`})
      RETURNING id::text
    `;
    const [linhaDaConversa] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.conversas
        (tenant_id, canal_id, contato_id, modo_ia, janela_24h_expira_em, ultima_mensagem_em)
      VALUES (${tenantA}::uuid, ${canal}::uuid, ${contato.id}::uuid, 'shadow',
              (now() AT TIME ZONE 'UTC') + interval '1 day', now())
      RETURNING id::text
    `;

    conversa = linhaDaConversa.id;
  });

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
  });

  it('1. configuração: grava, regrava e o CHECK recusa enviar sem prazo', async () => {
    await gravarConfigDoPrazo(tenantA, { prazoMinutos: PRAZO, acao: 'avisar', usuarioId: dona });
    await gravarConfigDoPrazo(tenantA, { prazoMinutos: PRAZO, acao: 'enviar', usuarioId: dona });

    await expect(lerConfigDoPrazo(tenantA)).resolves.toMatchObject({
      prazoMinutos: PRAZO,
      acao: 'enviar',
    });

    await expect(
      gravarConfigDoPrazo(tenantA, { prazoMinutos: null, acao: 'enviar', usuarioId: dona }),
    ).rejects.toThrow();

    await expect(lerConfigDoPrazo(tenantB)).resolves.toBeNull();
  });

  it('2. rascunho anterior à configuração não vence; o novo e velho o bastante vence', async () => {
    const rascunho = await novoRascunho();

    await expect(listarRascunhosVencidos(tenantA, LOTE)).resolves.toEqual([]);
    await envelhecer(rascunho?.id);

    const vencidos = await listarRascunhosVencidos(tenantA, LOTE);

    expect(vencidos.map((r) => r.id)).toEqual([rascunho?.id]);
    await expect(listarRascunhosVencidos(tenantB, LOTE)).resolves.toEqual([]);
  });

  it('3. posse do envio pelo prazo é única e a aprovação humana depois não envia', async () => {
    const pendente = await lerRascunhoPendente(tenantA, conversa);
    const rascunhoId = /** @type {string} */ (pendente?.id);
    const posses = await Promise.all(
      Array.from({ length: PARALELAS }, () =>
        tomarParaEnvioPeloPrazo(tenantA, { rascunhoId, acao: 'enviar' }),
      ),
    );

    expect(posses.filter(Boolean)).toEqual([{ texto: 'Das 9h às 18h.' }]);

    await expect(
      tomarParaEnvio(tenantA, {
        conversaId: conversa,
        rascunhoId,
        usuarioId: dona,
        textoEditado: null,
      }),
    ).resolves.toBeNull();
  });

  it('4. vencido continua em aberto, avisa uma vez por conversa e a pessoa ainda aprova', async () => {
    const primeiro = await novoRascunho();

    await expect(
      marcarVencido(tenantA, {
        rascunhoId: /** @type {string} */ (primeiro?.id),
        avisar: true,
        periodoSegundos: PERIODO,
      }),
    ).resolves.toEqual({ avisar: true });

    expect((await lerRascunhoPendente(tenantA, conversa))?.estado).toBe('vencido');

    // O novo torna obsoleto o vencido (um em aberto por conversa) e não avisa de novo.
    const segundo = await novoRascunho();

    await expect(
      marcarVencido(tenantA, {
        rascunhoId: /** @type {string} */ (segundo?.id),
        avisar: true,
        periodoSegundos: PERIODO,
      }),
    ).resolves.toEqual({ avisar: false });

    await expect(
      tomarParaEnvio(tenantA, {
        conversaId: conversa,
        rascunhoId: /** @type {string} */ (segundo?.id),
        usuarioId: dona,
        textoEditado: null,
      }),
    ).resolves.toEqual({ texto: 'Das 9h às 18h.' });
  });

  it('5. auditoria: da mais nova para a mais antiga, com quem decidiu, cursor e RLS', async () => {
    const filtro = { conversaId: conversa, limite: LOTE, cursor: null };
    const linhas = await listarRodadasAuditadas(tenantA, filtro);

    expect(linhas[0]).toMatchObject({ decididoPorNome: 'Dona', fontes: { faq: [] } });

    const depois = await listarRodadasAuditadas(tenantA, {
      ...filtro,
      cursor: linhas[0].rodadaId,
    });

    expect(depois.map((l) => l.rodadaId)).toEqual(linhas.slice(1).map((l) => l.rodadaId));
    await expect(listarRodadasAuditadas(tenantB, filtro)).resolves.toEqual([]);
  });

  it('6. template de uma pessoa: humano na conversa e rascunho superado; nem a devolução o envia', async () => {
    const rascunho = await novoRascunho();
    const rascunhoId = /** @type {string} */ (rascunho?.id);

    await envelhecer(rascunhoId);

    sequencia += 1;

    await prisma.$executeRaw`
      INSERT INTO modulo_atendimento.mensagens
        (tenant_id, conversa_id, canal_id, direcao, tipo, tipo_envio, usuario_id, conteudo,
         external_id, created_at)
      VALUES (${tenantA}::uuid, ${conversa}::uuid, ${canal}::uuid, 'saida', 'template',
              'template_hsm', ${dona}::uuid, 'Olá',
              ${`wamid.SMOKE.PRAZO.${sequencia}.${randomInt(LIMITE_ALEATORIO)}`},
              now() + make_interval(secs => ${sequencia}))
    `;

    const [vencido] = (await listarRascunhosVencidos(tenantA, LOTE)).filter(
      (r) => r.id === rascunhoId,
    );

    expect(vencido).toMatchObject({ aguardandoHumano: true, motivoSuperado: 'resposta_manual' });

    await expect(
      tomarParaEnvioPeloPrazo(tenantA, { rascunhoId, acao: 'enviar' }),
    ).resolves.toBeNull();

    await prisma.$executeRaw`
      UPDATE modulo_atendimento.conversas
      SET bot_devolvido_em = now() + make_interval(secs => ${sequencia + 1})
      WHERE tenant_id = ${tenantA}::uuid AND id = ${conversa}::uuid
    `;

    // A pessoa já respondeu depois da pergunta (como a resposta manual): o rascunho não sai.
    await expect(
      tomarParaEnvioPeloPrazo(tenantA, { rascunhoId, acao: 'enviar' }),
    ).resolves.toBeNull();
  });
});
