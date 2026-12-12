import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { garantirUsuarioBot } from '#core/tenant/usuario-bot.js';
import {
  esvaziarCatalogo,
  registrarFerramenta,
  restaurarCatalogo,
} from '#modules/nucleo/atendimento/ferramentas/catalogo.js';
import { definirAutonomiaDaFerramenta } from '#modules/nucleo/atendimento/ferramentas/services/configuracao.service.js';
import { processarPedidosDaRodada } from '#modules/nucleo/atendimento/ferramentas/services/executor.service.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import { LIMITES_DAS_ROTINAS } from './constants.js';
import { registrarRotinaDaRodada, rotinasDaRodada } from './services/rotina-da-rodada.service.js';
import {
  apagarRotinaDoTenant,
  criarRotina,
  definirAtivaDaRotina,
  editarRotina,
  listarRotinasDoTenant,
  listarVersoesDaRotina,
  obterRotina,
} from './services/rotinas.service.js';

/**
 * S2-A02 contra o Postgres (migration 0119): isolamento entre tenants (RLS e filtro), limites por
 * tenant e de ativas, título único, versão e histórico, CHECKs de tamanho, histórico e uso
 * append-only para o `app_tenant`, rotina desativada fora da rodada, rotina em andamento pela
 * auditoria de uso, apagar a rotina preserva o uso e o motor recusa ferramenta fora da rotina
 * (interseção de permissões).
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com
 * `CRM_DB_TESTS=1`. Exige as migrations até a 0119.
 */

const c2 = vi.hoisted(() => ({ pode: true }));

vi.mock('#core/registry/modules.js', () => ({
  obterApiPublica: () => ({ podeExecutar: async () => c2.pode }),
}));

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 180_000;
const TAMANHO_SUFIXO = 8;
const LIMITE_ALEATORIO = 1_000_000_000;
const L = LIMITES_DAS_ROTINAS;
const TAMANHO_DA_ETAPA = 40;
const SEGUNDA_VERSAO = 2;
const DUAS_CHAMADAS = 2;
const CUSTO = 0.25;
const PASSOS_OK = 'p'.repeat(L.PASSOS_MINIMO + 1);

rodar('Rotinas do bot (S2-A02) no banco (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const dona = randomUUID();
  const donoB = randomUUID();
  let canalA = '';
  let contatoA = '';
  let sequencia = 0;

  const conteudo = (titulo, extra = {}) => ({
    titulo,
    quandoUsar: 'quando o cliente pedir orçamento',
    passos: 'Pergunte o nome, o perfil e o prazo do cliente.',
    quandoTermina: null,
    aoTerminar: 'voltar_ao_fluxo',
    ferramentas: [],
    ...extra,
  });

  const criar = (titulo, extra = {}, tenantId = tenantA, usuarioId = dona) =>
    criarRotina(tenantId, { conteudo: conteudo(titulo, extra), usuarioId });

  const conversa = async () =>
    (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.conversas
          (tenant_id, canal_id, contato_id, modo_ia, janela_24h_expira_em, ultima_mensagem_em, status)
        VALUES (${tenantA}::uuid, ${canalA}::uuid, ${contatoA}::uuid, 'shadow',
                now() + interval '1 day', now(), 'resolvida')
        RETURNING id::text
      `
    )[0].id;

  const rodada = async (conversaId) => {
    sequencia += 1;

    const [{ id: mensagemId }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.mensagens
        (tenant_id, conversa_id, canal_id, direcao, tipo, conteudo, external_id)
      VALUES (${tenantA}::uuid, ${conversaId}::uuid, ${canalA}::uuid, 'entrada', 'texto', 'Oi',
              ${`wamid.SMOKE.ROT.${sequencia}.${randomInt(LIMITE_ALEATORIO)}`})
      RETURNING id::text
    `;

    return (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.rodadas_bot
          (tenant_id, conversa_id, mensagem_id, estado, modo_ia, decisao, motivo, entrega)
        VALUES (${tenantA}::uuid, ${conversaId}::uuid, ${mensagemId}::uuid, 'concluida', 'shadow',
                'responder', 'decisao_do_modelo', 'rascunho')
        RETURNING id::text
      `
    )[0].id;
  };

  const limparRotinas = () =>
    prisma.$executeRaw`
      DELETE FROM modulo_atendimento.rotinas WHERE tenant_id IN (${tenantA}::uuid, ${tenantB}::uuid)
    `;

  beforeAll(async () => {
    for (const [tenantId, nome] of [
      [tenantA, 'SMOKE rotinas A'],
      [tenantB, 'SMOKE rotinas B'],
    ]) {
      await prisma.tenant.create({
        data: { id: tenantId, nome, subdomain: `smoke-rot-${tenantId.slice(0, TAMANHO_SUFIXO)}` },
      });
    }

    await prisma.tenantModule.createMany({
      data: [
        { tenantId: tenantA, moduleKey: 'atendimento' },
        { tenantId: tenantB, moduleKey: 'atendimento' },
      ],
    });

    await prisma.usuario.createMany({
      data: [
        {
          id: dona,
          tenantId: tenantA,
          nome: 'Dona',
          email: `${dona}@smoke.test`,
          senhaHash: 't',
          role: ROLES.DONO,
        },
        {
          id: donoB,
          tenantId: tenantB,
          nome: 'Dono B',
          email: `${donoB}@smoke.test`,
          senhaHash: 't',
          role: ROLES.DONO,
        },
      ],
    });

    await garantirUsuarioBot(tenantA);

    canalA = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
        VALUES (${tenantA}::uuid, 'whatsapp', 'Canal SMOKE', ${`96${randomInt(LIMITE_ALEATORIO)}`}, 'ativo')
        RETURNING id::text
      `
    )[0].id;

    contatoA = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo)
        VALUES (${tenantA}::uuid, ${canalA}::uuid, ${`55118${randomInt(LIMITE_ALEATORIO)}`})
        RETURNING id::text
      `
    )[0].id;
  });

  beforeEach(async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
    c2.pode = true;
    esvaziarCatalogo();

    for (const nome of ['mover_etapa_teste', 'outra_teste']) {
      registrarFerramenta({
        nome,
        descricao: `Ferramenta ${nome}.`,
        entrada: z.object({ etapa: z.string().max(TAMANHO_DA_ETAPA).optional() }),
        saida: z.object({ ok: z.boolean() }),
        modulo: 'atendimento',
        executar: async () => ({ ok: true }),
      });
    }

    await limparRotinas();
  });

  afterAll(async () => {
    restaurarCatalogo();
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
    await encerrarCache();
  });

  it('1. isolamento: o tenant B não lê, não edita, não ativa e não apaga a rotina do A', async () => {
    const rotina = await criar('Orçamento de transplante');

    expect((await listarRotinasDoTenant(tenantB)).itens).toEqual([]);

    await expect(obterRotina(tenantB, rotina.id)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });

    await expect(
      editarRotina(tenantB, rotina.id, {
        conteudo: conteudo('Invadida'),
        versao: 1,
        usuarioId: donoB,
      }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });

    await expect(
      definirAtivaDaRotina(tenantB, rotina.id, { ativa: true, usuarioId: donoB }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });

    await expect(apagarRotinaDoTenant(tenantB, rotina.id)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });

    // RLS: mesmo sem filtro, o contexto do B não vê a linha do A.
    const vistas = await getTenantClient(
      tenantB,
      (tx) => tx.$queryRaw`SELECT id FROM modulo_atendimento.rotinas`,
    );

    expect(vistas).toEqual([]);
    expect((await obterRotina(tenantA, rotina.id)).titulo).toBe('Orçamento de transplante');
    // O mesmo título no outro tenant é permitido.
    await expect(criar('Orçamento de transplante', {}, tenantB, donoB)).resolves.toBeTruthy();
  });

  it('2. nasce desativada; título único sem diferenciar maiúsculas; limite por tenant', async () => {
    const primeira = await criar('Orçamento');

    expect(primeira).toMatchObject({ ativa: false, versao: 1 });

    await expect(criar('  orçamento ')).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
      details: { codigo: 'titulo_repetido' },
    });

    for (let i = 1; i < LIMITES_DAS_ROTINAS.ROTINAS; i += 1) {
      await criar(`Rotina ${i}`);
    }

    await expect(criar('Uma a mais')).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
      details: { codigo: 'limite_de_rotinas' },
    });
  });

  it('3. limite de ativas e histórico com criada, editada, ativada, desativada', async () => {
    const rotinas = [];

    for (let i = 0; i <= LIMITES_DAS_ROTINAS.ATIVAS; i += 1) {
      rotinas.push(await criar(`Ativa ${i}`));
    }

    for (const rotina of rotinas.slice(0, LIMITES_DAS_ROTINAS.ATIVAS)) {
      await definirAtivaDaRotina(tenantA, rotina.id, { ativa: true, usuarioId: dona });
    }

    await expect(
      definirAtivaDaRotina(tenantA, rotinas.at(-1).id, { ativa: true, usuarioId: dona }),
    ).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
      details: { codigo: 'limite_de_ativas' },
    });

    const alvo = rotinas[0];
    const editada = await editarRotina(tenantA, alvo.id, {
      conteudo: conteudo('Ativa 0 editada'),
      versao: 1,
      usuarioId: dona,
    });

    expect(editada.versao).toBe(SEGUNDA_VERSAO);
    expect(editada.atualizadoPor).toEqual({ id: dona, nome: 'Dona' });

    await expect(
      editarRotina(tenantA, alvo.id, { conteudo: conteudo('Velha'), versao: 1, usuarioId: dona }),
    ).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
      details: { codigo: 'versao_desatualizada' },
    });

    await definirAtivaDaRotina(tenantA, alvo.id, { ativa: false, usuarioId: dona });

    const { itens } = await listarVersoesDaRotina(tenantA, alvo.id);

    expect(itens.map((item) => [item.acao, item.versao])).toEqual([
      ['desativada', SEGUNDA_VERSAO],
      ['editada', SEGUNDA_VERSAO],
      ['ativada', 1],
      ['criada', 1],
    ]);

    expect(itens[0].por).toEqual({ id: dona, nome: 'Dona' });
  });

  it('4. CHECKs de tamanho no banco (mesmo que o schema falhe)', async () => {
    const inserir = (titulo, passos, ferramentas = '[]') =>
      prisma.$executeRaw`
        INSERT INTO modulo_atendimento.rotinas (tenant_id, titulo, quando_usar, passos, ferramentas)
        VALUES (${tenantA}::uuid, ${titulo}, 'quando pedir orçamento', ${passos}, ${ferramentas}::jsonb)
      `;

    await expect(inserir('x'.repeat(L.TITULO + 1), PASSOS_OK)).rejects.toThrow();
    await expect(inserir('Passos longos', 'p'.repeat(L.PASSOS + 1))).rejects.toThrow();
    await expect(inserir('Passos curtos', 'curto')).rejects.toThrow();

    await expect(
      inserir(
        'Ferramentas demais',
        PASSOS_OK,
        JSON.stringify(Array(L.FERRAMENTAS + 1).fill({ nome: 'a' })),
      ),
    ).rejects.toThrow();
  });

  it('5. histórico e uso são append-only para o app_tenant', async () => {
    const rotina = await criar('Append only');
    const conversaId = await conversa();
    const rodadaId = await rodada(conversaId);

    await registrarRotinaDaRodada({
      tenantId: tenantA,
      conversaId,
      rodadaId,
      rotina: {
        id: rotina.id,
        versao: 1,
        titulo: rotina.titulo,
        situacao: 'entrou',
        chamadas: DUAS_CHAMADAS,
      },
      custoCentavos: CUSTO,
    });

    for (const comando of [
      (tx) => tx.$executeRaw`UPDATE modulo_atendimento.rotinas_versoes SET titulo = 'x'`,
      (tx) => tx.$executeRaw`DELETE FROM modulo_atendimento.rotinas_versoes`,
      (tx) => tx.$executeRaw`UPDATE modulo_atendimento.rotinas_uso SET situacao = 'saiu'`,
      (tx) => tx.$executeRaw`DELETE FROM modulo_atendimento.rotinas_uso`,
    ]) {
      await expect(getTenantClient(tenantA, comando)).rejects.toThrow();
    }
  });

  it('6. rodada: desativada não entra; em andamento pelo uso; apagar mantém o uso', async () => {
    const ativa = await criar('Orçamento de transplante', {
      ferramentas: [{ nome: 'mover_etapa_teste', autonomia: 'sombra' }],
    });
    const desligada = await criar('Rotina desligada');

    await definirAtivaDaRotina(tenantA, ativa.id, { ativa: true, usuarioId: dona });

    const conversaId = await conversa();
    const antes = await rotinasDaRodada(tenantA, conversaId);

    expect(antes.rotinas.map((rotina) => rotina.titulo)).toEqual(['Orçamento de transplante']);
    expect(antes.rotinas.map((rotina) => rotina.id)).not.toContain(desligada.id);
    expect(antes.atual).toBeNull();

    const rodadaId = await rodada(conversaId);
    const uso = {
      tenantId: tenantA,
      conversaId,
      rodadaId,
      rotina: {
        id: ativa.id,
        versao: 1,
        titulo: ativa.titulo,
        situacao: 'entrou',
        chamadas: DUAS_CHAMADAS,
      },
      custoCentavos: CUSTO,
    };

    await registrarRotinaDaRodada(uso);
    // Job repetido: a mesma rodada não grava duas vezes.
    await registrarRotinaDaRodada(uso);

    const depois = await rotinasDaRodada(tenantA, conversaId);

    expect(depois.atual?.id).toBe(ativa.id);
    expect(depois.atual?.ferramentas).toEqual([{ nome: 'mover_etapa_teste', autonomia: 'sombra' }]);

    // Desativada no meio da conversa: sai da rodada.
    await definirAtivaDaRotina(tenantA, ativa.id, { ativa: false, usuarioId: dona });

    expect(await rotinasDaRodada(tenantA, conversaId)).toMatchObject({ rotinas: [], atual: null });

    await apagarRotinaDoTenant(tenantA, ativa.id);

    const linhas = await prisma.$queryRaw`
      SELECT rotina_id, rotina_titulo, situacao, chamadas_ia, custo_centavos::float AS custo
      FROM modulo_atendimento.rotinas_uso
      WHERE tenant_id = ${tenantA}::uuid AND rodada_id = ${rodadaId}::uuid
    `;

    expect(linhas).toEqual([
      {
        rotina_id: null,
        rotina_titulo: 'Orçamento de transplante',
        situacao: 'entrou',
        chamadas_ia: DUAS_CHAMADAS,
        custo: CUSTO,
      },
    ]);
  });

  it('7. interseção: ferramenta liberada fora da rotina é recusada; a rotina não amplia', async () => {
    await definirAutonomiaDaFerramenta(tenantA, 'mover_etapa_teste', {
      autonomia: 'sombra',
      usuarioId: dona,
    });

    await definirAutonomiaDaFerramenta(tenantA, 'outra_teste', {
      autonomia: 'autonomo',
      usuarioId: dona,
    });

    const conversaId = await conversa();
    const resultados = await processarPedidosDaRodada({
      tenantId: tenantA,
      conversa: { id: conversaId, modoIa: 'autopilot', pessoaId: null },
      rodadaId: await rodada(conversaId),
      texto: JSON.stringify({
        decisao: 'responder',
        resposta: 'Ok',
        ferramentas: [
          { nome: 'mover_etapa_teste', entrada: {} },
          { nome: 'outra_teste', entrada: {} },
        ],
      }),
      oferecidas: ['mover_etapa_teste'],
      // A rotina diz "Faz sozinho", mas o tenant liberou só "Pede minha aprovação".
      daRotina: { mover_etapa_teste: 'autonomo' },
    });

    expect(resultados.map((r) => [r.nome, r.situacao, r.codigo ?? null])).toEqual([
      ['mover_etapa_teste', 'sugerida', null],
      ['outra_teste', 'recusada', 'fora_da_rotina'],
    ]);
  });
});
