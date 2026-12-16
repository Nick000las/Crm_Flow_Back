import { createHash, randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { invalidarFeatures } from '#core/tenant/feature-flags.js';
import { invalidarAcessoModulo } from '#core/tenant/module-access.js';

import { invalidarConhecimentoDoTenant } from '../../conhecimento/busca-hibrida/busca-hibrida.publico.js';
import { vetorFalso } from '../../conhecimento/documentos/testing/embeddings-falso.js';
import { ATENDIMENTO_FEATURES, MODULO_ATENDIMENTO } from '../../constants.js';
import { responderMensagem } from '../services/orquestrador.service.js';

/**
 * S2-AJ08 contra o Postgres: a rodada real (orquestrador inteiro; só a IA e o envio são dublês)
 * com a regra do dono (FAQ) e os documentos da base de conhecimento de verdade (busca textual).
 *
 * - Dono diz 5 dias e o documento 15, e o cliente pergunta do prazo: prazo não envolve preço,
 *   então a rodada PERGUNTA (decisão 3): a IA é chamada sem o trecho e com a linha de "não
 *   afirme", nenhum transbordo, e a auditoria em `rodadas_bot.fontes.precedencia` (fontes,
 *   vencedora, motivo, tipo; sem texto do documento nem do cliente). O transbordo por preço
 *   (dono × catálogo) é testado no orquestrador (`orquestrador.precedencia.test.js`).
 * - Dono diz R$ 1.200 e o documento R$ 900: vale o dono (o documento só informa preço); a IA é
 *   chamada sem o trecho e com a linha de autoridade; a auditoria registra.
 * - Isolamento: o tenant B tem o mesmo documento e nenhuma regra do dono: nada diverge (a regra
 *   do A não vaza), e a RLS esconde do B a auditoria do A.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com
 * `CRM_DB_TESTS=1`. Exige as migrations até a 0160 (busca híbrida).
 */

const dubles = vi.hoisted(() => ({ gerarRespostaIA: null, enviarMensagem: null }));

vi.mock('../../services/ia.service.js', () => ({
  gerarRespostaIA: (...args) => dubles.gerarRespostaIA(...args),
  // Sem embeddings: a busca cai para só texto (como hoje sem `IA_MODELO_EMBEDDINGS`).
  gerarEmbeddingsIA: async () => ({ semIA: true }),
}));

vi.mock('../../envio/services/envio.service.js', () => ({
  enviarMensagem: (...args) => dubles.enviarMensagem(...args),
}));

const descrever =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const LIMITE_ALEATORIO = 1_000_000_000;
const UMA = 1;
const CUSTO = 0.25;

descrever(
  'Precedência entre fontes (S2-AJ08) no banco (CRM_DB_TESTS=1)',
  { timeout: TIMEOUT_MS },
  () => {
    const prisma = getAdminClient();
    const tenants = { a: randomUUID(), b: randomUUID() };
    /** @type {Record<string, { canal: string, conversa: string }>} */
    const conversas = {};
    /** @type {Record<string, string>} */
    const trechos = {};
    let sequencia = 0;

    /** @param {'a' | 'b'} chave @param {string} texto */
    const receber = async (chave, texto) =>
      (
        await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.mensagens
          (tenant_id, conversa_id, canal_id, direcao, tipo, conteudo, external_id)
        VALUES (${tenants[chave]}::uuid, ${conversas[chave].conversa}::uuid,
                ${conversas[chave].canal}::uuid, 'entrada', 'texto', ${texto},
                ${`wamid.SMOKE.AJ08.${(sequencia += UMA)}.${randomInt(LIMITE_ALEATORIO)}`})
        RETURNING id::text
      `
      )[0].id;

    /** @param {'a' | 'b'} chave */
    const receberSaida = async (chave) =>
      (
        await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.mensagens
          (tenant_id, conversa_id, canal_id, direcao, tipo, tipo_envio, conteudo)
        VALUES (${tenants[chave]}::uuid, ${conversas[chave].conversa}::uuid,
                ${conversas[chave].canal}::uuid, 'saida', 'texto', 'ia', 'x')
        RETURNING id::text
      `
      )[0].id;

    /** @param {string} resposta */
    const ia = (resposta) => ({
      semIA: false,
      texto: JSON.stringify({ decisao: 'responder', resposta }),
      modelo: 'gpt-4o-mini',
      tokens: { entrada: 1, saida: 1, cache: 0 },
      custoCentavos: CUSTO,
    });

    /** @param {'a' | 'b'} chave @param {string} mensagemId */
    const rodadaDe = async (chave, mensagemId) =>
      (
        await prisma.$queryRaw`
        SELECT decisao, motivo, entrega, resposta, custo_centavos::float AS custo, fontes
        FROM modulo_atendimento.rodadas_bot
        WHERE tenant_id = ${tenants[chave]}::uuid AND mensagem_id = ${mensagemId}::uuid
      `
      )[0];

    /** Um documento pronto com um trecho, direto no banco (a busca textual o acha). */
    const inserirDocumento = async (chave, tenantId, texto) => {
      const hash = createHash('sha256').update(`${chave}:${tenantId}`).digest('hex');
      const [{ id: documento }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.documentos_conhecimento
        (tenant_id, nome, tipo, tamanho_bytes, hash_sha256, estado)
      VALUES (${tenantId}::uuid, ${`Documento ${chave}`}, 'txt', 100, ${hash}, 'pronto')
      RETURNING id::text
    `;
      const [{ id: trecho }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.trechos_conhecimento
        (tenant_id, documento_id, posicao, texto, tokens, embedding)
      VALUES (${tenantId}::uuid, ${documento}::uuid, 0, ${texto}, 20,
              ${`[${vetorFalso(texto).join(',')}]`}::vector)
      RETURNING id::text
    `;

      trechos[`${chave}:${tenantId}`] = `${documento}#${trecho}`;
    };

    beforeAll(async () => {
      for (const [chave, tenantId] of Object.entries(tenants)) {
        await prisma.tenant.create({
          data: {
            id: tenantId,
            nome: `SMOKE aj08 ${chave}`,
            subdomain: `smoke-aj08-${tenantId.slice(0, TAMANHO_SUFIXO)}`,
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

        const canal = (
          await prisma.$queryRaw`
          INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
          VALUES (${tenantId}::uuid, 'whatsapp', 'Canal da precedência',
                  ${`93${randomInt(LIMITE_ALEATORIO)}`}, 'ativo')
          RETURNING id::text
        `
        )[0].id;
        const contato = (
          await prisma.$queryRaw`
          INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo)
          VALUES (${tenantId}::uuid, ${canal}::uuid, ${`55119${randomInt(LIMITE_ALEATORIO)}`})
          RETURNING id::text
        `
        )[0].id;
        const conversa = (
          await prisma.$queryRaw`
          INSERT INTO modulo_atendimento.conversas
            (tenant_id, canal_id, contato_id, modo_ia, janela_24h_expira_em)
          VALUES (${tenantId}::uuid, ${canal}::uuid, ${contato}::uuid, 'autopilot',
                  now() + interval '24 hours')
          RETURNING id::text
        `
        )[0].id;

        conversas[chave] = { canal, conversa };

        // Os mesmos documentos nos dois tenants: só a regra do dono do A diverge deles.
        await inserirDocumento('prazo', tenantId, 'A entrega do pedido é feita em 15 dias úteis.');
        await inserirDocumento('preco', tenantId, 'Tabela antiga: o kit completo custa R$ 900.');
        await invalidarConhecimentoDoTenant(tenantId);
      }

      // A regra do dono, só no tenant A.
      await prisma.$executeRaw`
      INSERT INTO modulo_atendimento.faq (tenant_id, pergunta, resposta)
      VALUES (${tenants.a}::uuid, 'Qual o prazo de entrega?', 'Entregamos em 5 dias úteis.'),
             (${tenants.a}::uuid, 'Quanto custa o kit completo?', 'O kit completo custa R$ 1.200.')
    `;
    });

    beforeEach(async () => {
      vi.spyOn(console, 'info').mockImplementation(() => {});
      vi.spyOn(console, 'warn').mockImplementation(() => {});

      await prisma.$executeRaw`
      DELETE FROM modulo_atendimento.pausas_bot
      WHERE tenant_id IN (${tenants.a}::uuid, ${tenants.b}::uuid)
    `;

      await prisma.$executeRaw`
      UPDATE modulo_atendimento.conversas
      SET aguardando_humano_desde = NULL, transbordo_gatilho = NULL, transbordo_motivo = NULL,
          transbordo_termo = NULL, status = 'aberta', modo_ia = 'autopilot',
          bot_devolvido_em = CURRENT_TIMESTAMP
      WHERE tenant_id IN (${tenants.a}::uuid, ${tenants.b}::uuid)
    `;

      dubles.gerarRespostaIA = vi.fn(async () => ia('Posso ajudar com mais alguma coisa?'));

      dubles.enviarMensagem = vi.fn(async ({ tenantId }) => ({
        mensagemId: await receberSaida(tenantId === tenants.a ? 'a' : 'b'),
      }));
    });

    afterAll(async () => {
      await prisma.tenant.deleteMany({ where: { id: { in: Object.values(tenants) } } });

      const restantes = await prisma.tenant.count({
        where: { id: { in: Object.values(tenants) } },
      });

      vi.restoreAllMocks();
      await encerrarCache();
      expect(restantes).toBe(0);
    });

    it('dono × documento no prazo perguntado: pergunta (sem transbordo), auditado', async () => {
      const mensagemId = await receber('a', 'Qual o prazo de entrega do pedido?');

      await expect(responderMensagem({ tenantId: tenants.a, mensagemId })).resolves.toMatchObject({
        resultado: 'concluida',
        decisao: 'responder',
      });

      expect(dubles.gerarRespostaIA).toHaveBeenCalledTimes(UMA);

      const sistema = dubles.gerarRespostaIA.mock.calls[0][0].mensagens[0].content;

      expect(sistema).toContain('- As fontes divergem sobre prazo: não afirme;');
      expect(sistema).not.toContain('feita em 15');

      const rodada = await rodadaDe('a', mensagemId);

      expect(rodada).toMatchObject({ decisao: 'responder' });
      expect(rodada.motivo).not.toBe('divergencia_de_fontes');

      expect(rodada.fontes.precedencia).toMatchObject({
        resultado: 'perguntar',
        vencedoras: {},
        trechosRetirados: [trechos[`prazo:${tenants.a}`]],
        divergencias: [
          {
            tipo: 'prazo',
            superior: { fonte: 'dono' },
            inferior: {
              fonte: 'documento',
              ref: `documento:${trechos[`prazo:${tenants.a}`]}`,
            },
            vencedora: null,
            acao: 'perguntar',
            motivo: 'autoridades_divergem',
            relevante: true,
            valores: { superior: ['5 dia(s)'], inferior: '15 dia(s)' },
          },
        ],
      });

      // Sem texto do documento nem do cliente na auditoria.
      expect(JSON.stringify(rodada.fontes.precedencia)).not.toMatch(/feita em|do pedido\?/u);

      const transbordos = await prisma.$queryRaw`
      SELECT id FROM modulo_atendimento.transbordos
      WHERE tenant_id = ${tenants.a}::uuid AND conversa_id = ${conversas.a.conversa}::uuid
    `;

      expect(transbordos).toHaveLength(0);
    });

    it('dono × documento no preço: vale o dono, a IA vê só a linha de autoridade', async () => {
      const mensagemId = await receber('a', 'Quanto custa o kit completo?');

      await expect(responderMensagem({ tenantId: tenants.a, mensagemId })).resolves.toMatchObject({
        decisao: 'responder',
        entrega: 'envio',
      });

      const [{ mensagens }] = dubles.gerarRespostaIA.mock.calls[0];
      const sistema = mensagens[0].content;

      expect(sistema).toContain('- Fonte de autoridade para preço: regras do dono.');
      expect(sistema).not.toContain('Tabela antiga');

      const rodada = await rodadaDe('a', mensagemId);

      expect(rodada.fontes.precedencia).toMatchObject({
        resultado: 'vale_superior',
        vencedoras: { preco: 'dono' },
        trechosRetirados: [trechos[`preco:${tenants.a}`]],
      });

      expect(rodada.custo).toBe(CUSTO);
    });

    it('isolamento: no tenant B (sem regra do dono) nada diverge; a regra do A não vaza', async () => {
      const mensagemId = await receber('b', 'Qual o prazo de entrega do pedido?');

      await expect(responderMensagem({ tenantId: tenants.b, mensagemId })).resolves.toMatchObject({
        decisao: 'responder',
      });

      expect(dubles.gerarRespostaIA).toHaveBeenCalledTimes(UMA);

      const rodada = await rodadaDe('b', mensagemId);

      expect(rodada.fontes).not.toHaveProperty('precedencia');

      expect(JSON.stringify(dubles.gerarRespostaIA.mock.calls[0][0].mensagens)).not.toContain(
        'Entregamos em 5',
      );
    });

    it('RLS: o tenant B não vê a auditoria da precedência do tenant A', async () => {
      const consulta = (tx) => tx.$queryRaw`
      SELECT id FROM modulo_atendimento.rodadas_bot WHERE fontes ? 'precedencia'
    `;
      const doB = await getTenantClient(tenants.b, consulta);
      const doA = await getTenantClient(tenants.a, consulta);

      expect(doB).toHaveLength(0);
      expect(doA.length).toBeGreaterThanOrEqual(UMA + UMA);
    });
  },
);
