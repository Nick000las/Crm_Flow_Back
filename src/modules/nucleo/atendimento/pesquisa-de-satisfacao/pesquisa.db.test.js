/**
 * @file S2-F04 contra o Postgres (migration 0192): pesquisa de satisfação após o atendimento.
 * Cobre o opt-in (desligada não envia), a pergunta só dentro da janela de 24 h (fora: registra
 * `janela_fechada`, sem template), uma pesquisa por conversa (evento repetido não reenvia), a nota
 * captada na entrada (com a entrega repetida da Meta), duas respostas simultâneas = uma nota,
 * outra mensagem fecha sem nota, o prazo de 24 h, o resumo do período, as CHECKs e o isolamento
 * entre tenants (RLS).
 *
 * O envio (C9) é dublado (grava uma mensagem real, para a FK). GRAVA no banco de `DATABASE_URL`
 * (tenants SMOKE, apagados no fim): só roda com `CRM_DB_TESTS=1`.
 */
import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { MODULES } from '#api/modules.js';
import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { registrarModulos } from '#core/registry/modules.js';
import { ROLES } from '#shared/constants/index.js';

import { PRAZOS_DA_PESQUISA } from './constants.js';
import { NOTA, TESTE } from './testes/constants.js';

const dublas = vi.hoisted(() => ({ envio: null }));

vi.mock('#modules/nucleo/atendimento/envio/services/envio.service.js', async (original) => {
  const real = await original();

  return { ...real, enviarMensagem: (pedido) => dublas.envio(pedido) };
});

const {
  enviarPesquisaDaConversa,
  obterPesquisaDaConversa,
  responderPesquisa,
  resumoDaPesquisa,
  salvarConfiguracaoDaPesquisa,
} = await import('./services/pesquisa.service.js');

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const LIMITE_ALEATORIO = 1_000_000_000;
const UMA_HORA = TESTE.UMA_HORA_MS;
const TEXTO = 'De 1 a 5, como foi o atendimento hoje?';

rodar('Pesquisa de satisfação (S2-F04) no banco (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const donoA = randomUUID();
  const donoB = randomUUID();
  /** @type {Record<string, string>} */
  const canal = {};
  let enviadas = 0;

  const ator = (tenantId, usuarioId) => ({
    tenantId,
    usuarioId,
    papel: ROLES.DONO,
    origem: /** @type {'usuario'} */ ('usuario'),
  });

  /** Conversa resolvida de um contato novo; janela aberta por padrão. */
  const conversaResolvida = async ({ tenantId = tenantA, janelaAberta = true } = {}) => {
    const waId = `55119${randomInt(LIMITE_ALEATORIO)}`;
    const [contato] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo)
      VALUES (${tenantId}::uuid, ${canal[tenantId]}::uuid, ${waId})
      RETURNING id::text
    `;
    const janela = new Date(Date.now() + (janelaAberta ? 1 : -1) * UMA_HORA);
    const [conversa] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.conversas
        (tenant_id, canal_id, contato_id, status, ultima_mensagem_em, janela_24h_expira_em)
      VALUES (${tenantId}::uuid, ${canal[tenantId]}::uuid, ${contato.id}::uuid, 'resolvida',
              now(), ${janela})
      RETURNING id::text
    `;

    return { conversaId: conversa.id, contatoId: contato.id, waId };
  };

  const linha = async (tenantId, conversaId) => {
    const [pesquisa] = await prisma.$queryRaw`
      SELECT situacao, nota::int AS nota, mensagem_id::text AS "mensagemId",
             resposta_external_id AS "respostaId"
      FROM modulo_atendimento.pesquisas_de_satisfacao
      WHERE tenant_id = ${tenantId}::uuid AND conversa_id = ${conversaId}::uuid
    `;

    return pesquisa ?? null;
  };

  const resposta = (tenantId, waId, conteudo, extra = {}) =>
    responderPesquisa(tenantId, {
      canalId: canal[tenantId],
      waId,
      externalId: `wamid.${randomUUID()}`,
      tipo: 'texto',
      conteudo,
      recebidaEm: new Date(),
      ...extra,
    });

  /** Conversa resolvida já com a pesquisa aberta (a pergunta saiu). */
  const pesquisaAberta = async (tenantId = tenantA) => {
    const conversa = await conversaResolvida({ tenantId });
    const r = await enviarPesquisaDaConversa(tenantId, { conversaId: conversa.conversaId });

    expect(r.resultado).toBe('aberta');

    return conversa;
  };

  beforeAll(async () => {
    registrarModulos(MODULES);

    for (const [tenantId, nome, dono] of [
      [tenantA, 'SMOKE pesquisa A', donoA],
      [tenantB, 'SMOKE pesquisa B', donoB],
    ]) {
      await prisma.tenant.create({
        data: { id: tenantId, nome, subdomain: `smoke-pesq-${tenantId.slice(0, TAMANHO_SUFIXO)}` },
      });

      await prisma.usuario.create({
        data: {
          id: dono,
          tenantId,
          nome: 'Dono',
          email: `${dono}@smoke.test`,
          senhaHash: 't',
          role: ROLES.DONO,
        },
      });

      const [linhaDoCanal] = await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
        VALUES (${tenantId}::uuid, 'whatsapp', 'Canal SMOKE',
                ${`96${randomInt(LIMITE_ALEATORIO)}`}, 'ativo')
        RETURNING id::text
      `;

      canal[tenantId] = linhaDoCanal.id;
    }

    dublas.envio = async ({ tenantId, conversaId }) => {
      enviadas += 1;

      const [mensagem] = await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.mensagens
          (tenant_id, conversa_id, canal_id, direcao, tipo, status_entrega, tipo_envio)
        VALUES (${tenantId}::uuid, ${conversaId}::uuid, ${canal[tenantId]}::uuid, 'saida',
                'texto', 'enviado', 'automacao')
        RETURNING id::text
      `;

      return { mensagemId: mensagem.id, conversaId, envioEstado: 'pendente' };
    };
  });

  afterAll(async () => {
    for (const tenantId of [tenantA, tenantB]) {
      await prisma.tenant.delete({ where: { id: tenantId } }).catch(() => {});
    }

    await encerrarCache();
  });

  it('desligada por padrão: a conversa resolvida não recebe pergunta', async () => {
    const { conversaId } = await conversaResolvida();
    const antes = enviadas;

    expect((await enviarPesquisaDaConversa(tenantA, { conversaId })).resultado).toBe('desligada');
    expect(enviadas).toBe(antes);
    expect(await linha(tenantA, conversaId)).toBeNull();
  });

  it('o DONO liga com o texto; a pergunta sai uma vez só por conversa', async () => {
    const salvo = await salvarConfiguracaoDaPesquisa(ator(tenantA, donoA), {
      ativo: true,
      texto: TEXTO,
    });

    expect(salvo).toMatchObject({ ativo: true, texto: TEXTO, fonte: 'tenant' });

    const { conversaId } = await conversaResolvida();
    const antes = enviadas;

    expect((await enviarPesquisaDaConversa(tenantA, { conversaId })).resultado).toBe('aberta');
    expect((await enviarPesquisaDaConversa(tenantA, { conversaId })).resultado).toBe('repetida');
    expect(enviadas).toBe(antes + 1);
    expect(await linha(tenantA, conversaId)).toMatchObject({ situacao: 'aberta', nota: null });
  });

  it('dois consumidores ao mesmo tempo: uma pesquisa e uma pergunta', async () => {
    const { conversaId } = await conversaResolvida();
    const antes = enviadas;

    const resultados = await Promise.all([
      enviarPesquisaDaConversa(tenantA, { conversaId }),
      enviarPesquisaDaConversa(tenantA, { conversaId }),
    ]);

    expect(resultados.map((r) => r.resultado).sort()).toEqual(['aberta', 'repetida']);
    expect(enviadas).toBe(antes + 1);
  });

  it('janela de 24 h fechada: não envia e registra janela_fechada', async () => {
    const { conversaId } = await conversaResolvida({ janelaAberta: false });
    const antes = enviadas;

    expect((await enviarPesquisaDaConversa(tenantA, { conversaId })).resultado).toBe(
      'janela_fechada',
    );

    expect(enviadas).toBe(antes);
    expect(await linha(tenantA, conversaId)).toMatchObject({ situacao: 'janela_fechada' });
  });

  it('a nota grava e fecha; a entrega repetida da mesma mensagem não vira nada', async () => {
    const { conversaId, waId } = await pesquisaAberta();
    const externalId = `wamid.${randomUUID()}`;

    expect(await resposta(tenantA, waId, 'nota 4', { externalId })).toBe('nota');

    expect(await linha(tenantA, conversaId)).toMatchObject({
      situacao: 'respondida',
      nota: NOTA.QUATRO,
      respostaId: externalId,
    });

    expect(await resposta(tenantA, waId, 'nota 4', { externalId })).toBe('repetida');

    const pesquisa = await obterPesquisaDaConversa({
      tenantId: tenantA,
      conversaId,
      leitor: { usuarioId: donoA, papel: ROLES.DONO },
    });

    expect(pesquisa).toMatchObject({ situacao: 'respondida', nota: NOTA.QUATRO });
  });

  it('duas respostas simultâneas = uma nota (a outra não segue para o bot)', async () => {
    const { conversaId, waId } = await pesquisaAberta();

    const resultados = await Promise.all([
      resposta(tenantA, waId, '4'),
      resposta(tenantA, waId, '5'),
    ]);

    expect(resultados.sort()).toEqual(['nota', 'repetida']);

    const gravada = await linha(tenantA, conversaId);

    expect(gravada.situacao).toBe('respondida');
    expect([NOTA.QUATRO, NOTA.CINCO]).toContain(gravada.nota);
  });

  it('outra mensagem fecha sem nota e segue; a nota depois disso já não vale', async () => {
    const { conversaId, waId } = await pesquisaAberta();

    expect(await resposta(tenantA, waId, 'ainda tenho uma dúvida')).toBeNull();

    expect(await linha(tenantA, conversaId)).toMatchObject({
      situacao: 'sem_resposta',
      nota: null,
    });

    expect(await resposta(tenantA, waId, '5')).toBeNull();
  });

  it('nota depois de 24 h não vale (segue o fluxo) e fecha a pesquisa', async () => {
    const { conversaId, waId } = await pesquisaAberta();
    const depois = new Date(Date.now() + PRAZOS_DA_PESQUISA.RESPOSTA_MS + UMA_HORA);

    expect(await resposta(tenantA, waId, '5', { recebidaEm: depois })).toBeNull();
    expect(await linha(tenantA, conversaId)).toMatchObject({ situacao: 'sem_resposta' });
  });

  it('contato sem pesquisa e tenant desligado: nada muda', async () => {
    expect(await resposta(tenantA, '5511000000000', '5')).toBeNull();
    expect(await resposta(tenantB, '5511000000000', '5')).toBeNull();
  });

  it('resumo do período: enviadas, respondidas e média', async () => {
    const r = await resumoDaPesquisa(tenantA, { dias: TESTE.DIAS_DO_RESUMO });

    expect(r.enviadas).toBeGreaterThanOrEqual(TESTE.ENVIADAS_NO_BANCO);
    expect(r.respondidas).toBe(TESTE.RESPONDIDAS_NO_BANCO);
    expect(r.media).toBeGreaterThanOrEqual(NOTA.QUATRO);
    expect(r.distribuicao[NOTA.QUATRO]).toBeGreaterThanOrEqual(1);
  });

  it('RLS: o tenant B não vê as pesquisas do A', async () => {
    const linhas = await getTenantClient(
      tenantB,
      (tx) => tx.$queryRaw`
        SELECT id FROM modulo_atendimento.pesquisas_de_satisfacao
        WHERE tenant_id = ${tenantA}::uuid
      `,
    );

    expect(linhas).toHaveLength(0);

    await expect(
      getTenantClient(
        tenantB,
        (tx) => tx.$executeRaw`
          UPDATE modulo_atendimento.pesquisas_de_satisfacao SET situacao = 'falhou'
          WHERE tenant_id = ${tenantA}::uuid
        `,
      ),
    ).resolves.toBe(0);
  });

  it('CHECK: nota fora de 1 a 5 e nota sem respondida são recusadas', async () => {
    const { conversaId, contatoId } = await conversaResolvida();

    await expect(
      prisma.$executeRaw`
        INSERT INTO modulo_atendimento.pesquisas_de_satisfacao
          (tenant_id, conversa_id, contato_id, situacao, nota, enviada_em, respondida_em)
        VALUES (${tenantA}::uuid, ${conversaId}::uuid, ${contatoId}::uuid, 'respondida', 6,
                now(), now())
      `,
    ).rejects.toThrow();

    await expect(
      prisma.$executeRaw`
        INSERT INTO modulo_atendimento.pesquisas_de_satisfacao
          (tenant_id, conversa_id, contato_id, situacao, nota)
        VALUES (${tenantA}::uuid, ${conversaId}::uuid, ${contatoId}::uuid, 'pendente', 3)
      `,
    ).rejects.toThrow();
  });
});
