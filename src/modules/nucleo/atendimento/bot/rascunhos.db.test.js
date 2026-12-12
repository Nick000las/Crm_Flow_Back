import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { ROLES } from '#shared/constants/index.js';

import { listarConversas } from '../inbox/services/inbox.service.js';
import {
  concluirEnvioDoRascunho,
  criarRascunho,
  devolverParaPendente,
  lerRascunhoPendente,
  obsoletarSuperados,
  tomarParaEnvio,
} from './adapters/rascunhos.repository.js';

/**
 * S1-D01 contra o Postgres: o rascunho do modo sombra (`rascunhos_bot`, 0080). Um pendente por
 * conversa; aprovar em paralelo toma a posse UMA vez; mensagem nova do cliente torna o
 * rascunho obsoleto (na criação, na conferência e na aprovação); o recorte
 * `aguardando_aprovacao` do inbox; a RLS isola o tenant; o envio recusado depois de nascer
 * outro rascunho não esbarra no índice único (integração da onda 7); template enviado por uma
 * pessoa supera o rascunho como a resposta manual.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com
 * `CRM_DB_TESTS=1`. Exige as migrations 0070 a 0077, 0080, 0082 e 0095.
 */

vi.mock('#core/registry/modules.js', () => ({
  obterApiPublica: () => ({ buscarPessoasParaVinculo: async () => ({ itens: [] }) }),
}));

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const LIMITE_ALEATORIO = 1_000_000_000;
const PARALELAS = 5;
const UMA = 1;
const TUDO = 50;

rodar('Rascunho do modo sombra (S1-D01) no banco (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const dona = randomUUID();
  let canalA = '';
  let conversaA = '';
  let sequencia = 0;

  /** Grava uma mensagem na conversa A (entrada do cliente ou saída manual), com hora crescente. */
  const mensagem = async ({ direcao = 'entrada', tipoEnvio = null, texto = 'Oi' } = {}) =>
    (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.mensagens
          (tenant_id, conversa_id, canal_id, direcao, tipo, tipo_envio, conteudo, external_id, created_at)
        VALUES (${tenantA}::uuid, ${conversaA}::uuid, ${canalA}::uuid, ${direcao}, 'texto',
                ${tipoEnvio}, ${texto}, ${`wamid.SMOKE.RASC.${(sequencia += UMA)}.${randomInt(LIMITE_ALEATORIO)}`},
                now() + make_interval(secs => ${sequencia}))
        RETURNING id::text
      `
    )[0].id;

  /** Rodada já decidida em `shadow` com a resposta, para a mensagem dada. */
  const rodadaSombra = async (mensagemId, resposta = 'Das 9h às 18h.') =>
    (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.rodadas_bot
          (tenant_id, conversa_id, mensagem_id, estado, modo_ia, decisao, motivo, entrega, resposta)
        VALUES (${tenantA}::uuid, ${conversaA}::uuid, ${mensagemId}::uuid, 'concluida', 'shadow',
                'responder', 'decisao_do_modelo', 'rascunho', ${resposta})
        RETURNING id::text
      `
    )[0].id;

  const estadoDe = async (id) =>
    (
      await prisma.$queryRaw`
        SELECT estado, motivo FROM modulo_atendimento.rascunhos_bot WHERE id = ${id}::uuid
      `
    )[0];

  beforeAll(async () => {
    for (const [tenantId, nome] of [
      [tenantA, 'SMOKE rascunho A'],
      [tenantB, 'SMOKE rascunho B'],
    ]) {
      await prisma.tenant.create({
        data: { id: tenantId, nome, subdomain: `smoke-rsc-${tenantId.slice(0, TAMANHO_SUFIXO)}` },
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

    canalA = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
        VALUES (${tenantA}::uuid, 'whatsapp', 'Canal SMOKE', ${`96${randomInt(LIMITE_ALEATORIO)}`}, 'ativo')
        RETURNING id::text
      `
    )[0].id;

    const contato = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo)
        VALUES (${tenantA}::uuid, ${canalA}::uuid, ${`55119${randomInt(LIMITE_ALEATORIO)}`})
        RETURNING id::text
      `
    )[0].id;

    conversaA = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.conversas
          (tenant_id, canal_id, contato_id, modo_ia, janela_24h_expira_em, ultima_mensagem_em)
        VALUES (${tenantA}::uuid, ${canalA}::uuid, ${contato}::uuid, 'shadow',
                now() + interval '1 day', now())
        RETURNING id::text
      `
    )[0].id;
  });

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
    await encerrarCache();
  });

  it('1. cria pendente; o novo torna obsoleto o anterior (um pendente por conversa)', async () => {
    const r1 = await criarRascunho(tenantA, {
      conversaId: conversaA,
      rodadaId: await rodadaSombra(await mensagem()),
    });

    expect(r1?.estado).toBe('pendente');

    // Mensagem nova e a rodada dela: o rascunho da primeira fica obsoleto pelo novo.
    const r2 = await criarRascunho(tenantA, {
      conversaId: conversaA,
      rodadaId: await rodadaSombra(await mensagem()),
    });

    expect(r2?.estado).toBe('pendente');
    expect((await estadoDe(r1?.id)).estado).toBe('obsoleto');
    expect((await lerRascunhoPendente(tenantA, conversaA))?.id).toBe(r2?.id);
  });

  it('2. aprovar em paralelo: só uma chamada toma a posse (envia uma vez)', async () => {
    const pendente = await lerRascunhoPendente(tenantA, conversaA);
    const tentativas = await Promise.all(
      Array.from({ length: PARALELAS }, () =>
        tomarParaEnvio(tenantA, {
          conversaId: conversaA,
          rascunhoId: /** @type {string} */ (pendente?.id),
          usuarioId: dona,
          textoEditado: null,
        }),
      ),
    );

    expect(tentativas.filter(Boolean)).toHaveLength(UMA);
    expect(tentativas.find(Boolean)).toEqual({ texto: 'Das 9h às 18h.' });

    const saida = await mensagem({ direcao: 'saida', tipoEnvio: 'ia', texto: 'Das 9h às 18h.' });

    await expect(
      concluirEnvioDoRascunho(tenantA, {
        rascunhoId: /** @type {string} */ (pendente?.id),
        estado: 'aprovado',
        mensagemId: saida,
      }),
    ).resolves.toBe(true);

    expect((await estadoDe(pendente?.id)).estado).toBe('aprovado');
  });

  it('2b. rascunho com botões (S2-A12): a posse devolve a mensagem do dono e a leitura mostra', async () => {
    const mensagemId = await mensagem();
    const rodada = await rodadaSombra(mensagemId, 'Qual plano?');
    const interativa = {
      id: 'I1',
      tipo: 'botoes',
      corpo: 'Qual plano?',
      rotuloDoBotao: null,
      opcoes: [
        { titulo: 'Básico', descricao: null },
        { titulo: 'Completo', descricao: null },
      ],
    };

    await prisma.$executeRaw`
      UPDATE modulo_atendimento.rodadas_bot
      SET fontes = ${JSON.stringify({ interativa })}::jsonb
      WHERE id = ${rodada}::uuid
    `;

    const criado = await criarRascunho(tenantA, { conversaId: conversaA, rodadaId: rodada });
    const pendente = await lerRascunhoPendente(tenantA, conversaA);

    expect(pendente?.interativa).toMatchObject({ tipo: 'botoes' });

    const posse = await tomarParaEnvio(tenantA, {
      conversaId: conversaA,
      rascunhoId: /** @type {string} */ (criado?.id),
      usuarioId: dona,
      textoEditado: null,
    });

    expect(posse).toMatchObject({ texto: 'Qual plano?', interativa: { id: 'I1', tipo: 'botoes' } });

    // Termina o rascunho para não atrapalhar os próximos testes.
    await concluirEnvioDoRascunho(tenantA, {
      rascunhoId: /** @type {string} */ (criado?.id),
      estado: 'aprovado',
      mensagemId: await mensagem({ direcao: 'saida', tipoEnvio: 'ia', texto: 'Qual plano?' }),
    });
  });

  it('3. cliente escreveu de novo: a aprovação não toma a posse e a conferência marca obsoleto', async () => {
    const rascunho = await criarRascunho(tenantA, {
      conversaId: conversaA,
      rodadaId: await rodadaSombra(await mensagem()),
    });

    await mensagem({ texto: 'Alô?' });

    await expect(
      tomarParaEnvio(tenantA, {
        conversaId: conversaA,
        rascunhoId: /** @type {string} */ (rascunho?.id),
        usuarioId: dona,
        textoEditado: null,
      }),
    ).resolves.toBeNull();

    await expect(obsoletarSuperados(tenantA, conversaA)).resolves.toEqual([rascunho?.id]);
    expect(await estadoDe(rascunho?.id)).toEqual({ estado: 'obsoleto', motivo: 'nova_mensagem' });
  });

  it('4. rascunho criado depois de mensagem mais nova nasce obsoleto; resposta manual também supera', async () => {
    const antiga = await mensagem();
    const rodada = await rodadaSombra(antiga);

    await mensagem({ direcao: 'saida', tipoEnvio: 'manual', texto: 'Já te respondo' });

    const rascunho = await criarRascunho(tenantA, { conversaId: conversaA, rodadaId: rodada });

    expect(rascunho?.estado).toBe('obsoleto');
    expect((await estadoDe(rascunho?.id)).motivo).toBe('resposta_manual');
  });

  it('4b. template enviado por uma pessoa supera o rascunho; template de automação não', async () => {
    /** Saída `template_hsm`, com ou sem quem enviou. */
    const template = async (usuarioId) => {
      const id = await mensagem({ direcao: 'saida', tipoEnvio: 'template_hsm', texto: 'Olá!' });

      await prisma.$executeRaw`
        UPDATE modulo_atendimento.mensagens
        SET tipo = 'template', usuario_id = ${usuarioId}::uuid
        WHERE tenant_id = ${tenantA}::uuid AND id = ${id}::uuid
      `;
    };

    const daAutomacao = await rodadaSombra(await mensagem());

    await template(null);

    const naoSuperado = await criarRascunho(tenantA, {
      conversaId: conversaA,
      rodadaId: daAutomacao,
    });

    expect(naoSuperado?.estado).toBe('pendente');

    const daPessoa = await rodadaSombra(await mensagem());
    const pendente = await criarRascunho(tenantA, { conversaId: conversaA, rodadaId: daPessoa });

    expect(pendente?.estado).toBe('pendente');

    await template(dona);

    await expect(
      tomarParaEnvio(tenantA, {
        conversaId: conversaA,
        rascunhoId: /** @type {string} */ (pendente?.id),
        usuarioId: dona,
        textoEditado: null,
      }),
    ).resolves.toBeNull();

    await expect(obsoletarSuperados(tenantA, conversaA)).resolves.toEqual([pendente?.id]);
    expect(await estadoDe(pendente?.id)).toEqual({ estado: 'obsoleto', motivo: 'resposta_manual' });
  });

  it('5. recorte `aguardando_aprovacao` e contagem seguem o pendente', async () => {
    const leitor = { tenantId: tenantA, userId: dona, role: ROLES.DONO };
    const semPendente = await listarConversas(leitor, {
      escopo: 'todas',
      recorte: 'aguardando_aprovacao',
      limite: TUDO,
    });

    expect(semPendente.itens).toHaveLength(0);

    const rascunho = await criarRascunho(tenantA, {
      conversaId: conversaA,
      rodadaId: await rodadaSombra(await mensagem()),
    });

    const comPendente = await listarConversas(leitor, {
      escopo: 'todas',
      recorte: 'aguardando_aprovacao',
      limite: TUDO,
    });

    expect(comPendente.itens.map((item) => item.id)).toEqual([conversaA]);
    expect(comPendente.itens[0].rascunhoPendenteId).toBe(rascunho?.id);
  });

  it('6. RLS: o tenant B não vê nem cria rascunho da conversa de A', async () => {
    await expect(lerRascunhoPendente(tenantB, conversaA)).resolves.toBeNull();

    const rodada = await rodadaSombra(await mensagem());

    await expect(
      criarRascunho(tenantB, { conversaId: conversaA, rodadaId: rodada }),
    ).resolves.toBeNull();
  });

  it('7. envio recusado: volta a pendente; se nasceu outro rascunho, fica obsoleto (sem erro do índice único)', async () => {
    const tomar = (rascunhoId) =>
      tomarParaEnvio(tenantA, {
        conversaId: conversaA,
        rascunhoId,
        usuarioId: dona,
        textoEditado: null,
      });

    // Sem outro em aberto: volta a `pendente`.
    const sozinho = await criarRascunho(tenantA, {
      conversaId: conversaA,
      rodadaId: await rodadaSombra(await mensagem()),
    });
    const idSozinho = /** @type {string} */ (sozinho?.id);

    expect(await tomar(idSozinho)).not.toBeNull();
    await expect(devolverParaPendente(tenantA, idSozinho)).resolves.toBe(true);
    expect((await estadoDe(idSozinho)).estado).toBe('pendente');

    // Em envio, o cliente escreve e o bot redige outro: o recusado fica obsoleto.
    expect(await tomar(idSozinho)).not.toBeNull();

    const novo = await criarRascunho(tenantA, {
      conversaId: conversaA,
      rodadaId: await rodadaSombra(await mensagem()),
    });

    expect(novo?.estado).toBe('pendente');
    await expect(devolverParaPendente(tenantA, idSozinho)).resolves.toBe(true);
    expect(await estadoDe(idSozinho)).toEqual({ estado: 'obsoleto', motivo: 'substituido' });
    expect((await lerRascunhoPendente(tenantA, conversaA))?.id).toBe(novo?.id);
  });
});
