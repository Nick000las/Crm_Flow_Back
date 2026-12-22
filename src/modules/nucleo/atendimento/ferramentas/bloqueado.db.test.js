import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { MODULES } from '#api/modules.js';
import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { registrarModulos } from '#core/registry/modules.js';
import { invalidarAcessoModulo } from '#core/tenant/module-access.js';
import { garantirUsuarioBot } from '#core/tenant/usuario-bot.js';
import { assertModule } from '#core/types/module.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import { lerAutonomiasDoTenant } from './adapters/ferramentas.repository.js';
import { registrarFerramenta, restaurarCatalogo } from './catalogo.js';
import {
  definirAutonomiaDaFerramenta,
  definirTetoDeDesconto,
  listarConfiguracaoDeFerramentas,
  listarHistoricoDaAutonomia,
} from './services/configuracao.service.js';
import { processarPedidosDaRodada } from './services/executor.service.js';

// Números dos casos (no-magic-numbers).
const VALOR_20 = 20;
const VALOR_5 = 5;
const TETO = 10;

/**
 * S3-A07 (SOM-04) contra o Postgres (migration 0206):
 * - o CHECK aceita `bloqueado` na configuração, nas chamadas e no histórico, e continua recusando
 *   valor fora da lista; RLS isola o nível de cada tenant;
 * - a ação em "Bloqueado": recusada com `acao_bloqueada`, chamada com autonomia `bloqueado`,
 *   passo `recusada` na auditoria (append-only) e nada executa, inclusive no modo observação;
 * - os assuntos "Informar preço" e "Dar desconto" na mesma tabela e no mesmo histórico: padrão
 *   igual ao de antes, níveis permitidos, "Faz sozinho" no desconto só com teto, histórico com
 *   "padrao" na primeira escolha; o orçamento com desconto bloqueado é recusado e auditado.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com
 * `CRM_DB_TESTS=1`. Exige as migrations até a 0206.
 */

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const LIMITE_ALEATORIO = 1_000_000_000;
const ACAO = 'acao_bloqueavel_exemplo';
const ORCAR = 'orcar_exemplo';

rodar('Nível "Bloqueado" e assuntos no banco (CRM_DB_TESTS=1)', () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const dona = randomUUID();
  const donoB = randomUUID();
  const executar = vi.fn();
  let canalA = '';
  let contatoA = '';
  let sequencia = 0;

  const atorDona = () => ({
    tenantId: tenantA,
    usuarioId: dona,
    papel: ROLES.DONO,
    origem: 'usuario',
  });

  const conversa = async (modoIa = 'autopilot') =>
    (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.conversas
          (tenant_id, canal_id, contato_id, modo_ia, janela_24h_expira_em, ultima_mensagem_em, status)
        VALUES (${tenantA}::uuid, ${canalA}::uuid, ${contatoA}::uuid, ${modoIa},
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
              ${`wamid.SMOKE.BLQ.${sequencia}.${randomInt(LIMITE_ALEATORIO)}`})
      RETURNING id::text
    `;
    const [{ id }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.rodadas_bot
        (tenant_id, conversa_id, mensagem_id, estado, modo_ia, decisao, motivo, entrega)
      VALUES (${tenantA}::uuid, ${conversaId}::uuid, ${mensagemId}::uuid, 'concluida', 'autopilot',
              'transbordar', 'acao_bloqueada', 'nenhuma')
      RETURNING id::text
    `;

    return id;
  };

  const pedir = async (nome, entrada, { observacao = false } = {}) => {
    const conversaId = await conversa();
    const [resultado] = await processarPedidosDaRodada({
      tenantId: tenantA,
      conversa: { id: conversaId, modoIa: 'autopilot', pessoaId: null },
      rodadaId: await rodada(conversaId),
      texto: JSON.stringify({
        decisao: 'responder',
        resposta: 'Ok',
        ferramentas: [{ nome, entrada }],
      }),
      oferecidas: [nome],
      observacao,
    });

    return resultado;
  };

  const chamada = async (chamadaId) =>
    (
      await prisma.$queryRaw`
        SELECT c.autonomia, a.tipo, a.codigo
        FROM modulo_atendimento.ferramentas_chamadas c
        JOIN modulo_atendimento.ferramentas_auditoria a ON a.chamada_id = c.id
        WHERE c.id = ${chamadaId}::uuid
      `
    )[0];

  beforeAll(async () => {
    registrarModulos(MODULES.map(assertModule));

    for (const [tenantId, nome] of [
      [tenantA, 'SMOKE bloqueado A'],
      [tenantB, 'SMOKE bloqueado B'],
    ]) {
      await prisma.tenant.create({
        data: { id: tenantId, nome, subdomain: `smoke-blq-${tenantId.slice(0, TAMANHO_SUFIXO)}` },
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
        [dona, tenantA, 'Dona', ROLES.DONO],
        [donoB, tenantB, 'Dono B', ROLES.DONO],
      ].map(([id, tenantId, nome, role]) => ({
        id,
        tenantId,
        nome,
        role,
        email: `${id}@smoke.test`,
        senhaHash: 't',
      })),
    });

    await garantirUsuarioBot(tenantA);
    await invalidarAcessoModulo(tenantA);
    await invalidarAcessoModulo(tenantB);

    canalA = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
        VALUES (${tenantA}::uuid, 'whatsapp', 'Canal SMOKE', ${`97${randomInt(LIMITE_ALEATORIO)}`}, 'ativo')
        RETURNING id::text
      `
    )[0].id;

    contatoA = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo)
        VALUES (${tenantA}::uuid, ${canalA}::uuid, ${`55119${randomInt(LIMITE_ALEATORIO)}`})
        RETURNING id::text
      `
    )[0].id;

    restaurarCatalogo();

    for (const definicao of [
      { nome: ACAO, entrada: z.object({}) },
      {
        nome: ORCAR,
        entrada: z.object({ descontoPercentual: z.number().optional() }),
        assuntos: (dados) => (dados?.descontoPercentual ? ['aplicar_desconto'] : []),
      },
    ]) {
      registrarFerramenta({
        descricao: 'Só nos testes.',
        saida: z.object({ ok: z.boolean() }),
        modulo: 'atendimento',
        autonomiaMaxima: 'autonomo',
        executar,
        ...definicao,
      });
    }
  }, TIMEOUT_MS);

  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
    executar.mockReset();
    executar.mockResolvedValue({ ok: true });
  });

  afterAll(async () => {
    restaurarCatalogo();
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
    await encerrarCache();
  }, TIMEOUT_MS);

  it('1. CHECK: aceita "bloqueado" na configuração; recusa valor fora da lista', async () => {
    await getTenantClient(
      tenantA,
      (tx) => tx.$executeRaw`
        INSERT INTO modulo_atendimento.ferramentas_config (tenant_id, ferramenta, autonomia)
        VALUES (${tenantA}::uuid, 'check_exemplo', 'bloqueado')`,
    );

    await expect(
      getTenantClient(
        tenantA,
        (tx) => tx.$executeRaw`
          INSERT INTO modulo_atendimento.ferramentas_config (tenant_id, ferramenta, autonomia)
          VALUES (${tenantA}::uuid, 'check_invalido', 'trancado')`,
      ),
    ).rejects.toThrow();

    expect((await lerAutonomiasDoTenant(tenantA)).get('check_exemplo')).toBe('bloqueado');
    expect((await lerAutonomiasDoTenant(tenantB)).has('check_exemplo')).toBe(false);
  });

  it('2. a ação em "Bloqueado": lista, histórico e recusa auditada sem executar', async () => {
    const lista = await definirAutonomiaDaFerramenta(tenantA, ACAO, {
      autonomia: 'bloqueado',
      usuarioId: dona,
    });

    expect(lista.itens.find((item) => item.nome === ACAO)).toMatchObject({
      autonomia: 'bloqueado',
      tipo: 'ferramenta',
      niveis: ['autonomo', 'sombra', 'bloqueado', 'desligado'],
    });

    const { itens } = await listarHistoricoDaAutonomia(tenantA, { limite: VALOR_20 });

    expect(itens.find((item) => item.ferramenta === ACAO)).toMatchObject({
      de: 'desligado',
      para: 'bloqueado',
    });

    const resultado = await pedir(ACAO, {});

    expect(resultado).toMatchObject({ situacao: 'recusada', codigo: 'acao_bloqueada' });

    expect(await chamada(resultado.chamadaId)).toEqual({
      autonomia: 'bloqueado',
      tipo: 'recusada',
      codigo: 'acao_bloqueada',
    });

    expect(executar).not.toHaveBeenCalled();

    const observada = await pedir(ACAO, {}, { observacao: true });

    expect(observada).toMatchObject({ situacao: 'recusada', codigo: 'acao_bloqueada' });
    expect(executar).not.toHaveBeenCalled();
  });

  it('3. a auditoria da chamada bloqueada continua append-only', async () => {
    const resultado = await pedir(ACAO, {});

    await expect(
      getTenantClient(
        tenantA,
        (tx) => tx.$executeRaw`
          UPDATE modulo_atendimento.ferramentas_chamadas SET autonomia = 'autonomo'
          WHERE id = ${resultado.chamadaId}::uuid`,
      ),
    ).rejects.toThrow();
  });

  it('4. assuntos: padrão de antes, níveis permitidos e "Faz sozinho" no desconto só com teto', async () => {
    const inicial = await listarConfiguracaoDeFerramentas(tenantB);
    const preco = inicial.itens.find((item) => item.nome === 'informar_preco');
    const desconto = inicial.itens.find((item) => item.nome === 'aplicar_desconto');

    expect(preco).toMatchObject({
      tipo: 'assunto',
      autonomia: 'autonomo',
      padrao: true,
      niveis: ['autonomo', 'bloqueado'],
    });

    // Sem teto, nenhum desconto sai sozinho: a tela mostra o que acontece.
    expect(desconto).toMatchObject({
      tipo: 'assunto',
      autonomia: 'sombra',
      padrao: true,
      semTetoParaFazerSozinho: true,
      niveis: ['autonomo', 'sombra', 'bloqueado', 'desligado'],
    });

    await expect(
      definirAutonomiaDaFerramenta(tenantA, 'informar_preco', {
        autonomia: 'sombra',
        usuarioId: dona,
      }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.BAD_REQUEST });

    await expect(
      definirAutonomiaDaFerramenta(tenantA, 'aplicar_desconto', {
        autonomia: 'autonomo',
        usuarioId: dona,
      }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.BAD_REQUEST });

    await definirTetoDeDesconto(atorDona(), { percentualMaximo: TETO });

    const comTeto = await listarConfiguracaoDeFerramentas(tenantA);

    expect(comTeto.itens.find((item) => item.nome === 'aplicar_desconto')).toMatchObject({
      autonomia: 'autonomo',
      padrao: true,
      semTetoParaFazerSozinho: false,
    });

    const depois = await definirAutonomiaDaFerramenta(tenantA, 'informar_preco', {
      autonomia: 'bloqueado',
      usuarioId: dona,
    });

    expect(depois.itens.find((item) => item.nome === 'informar_preco')).toMatchObject({
      autonomia: 'bloqueado',
      padrao: false,
    });

    // A primeira escolha de um assunto sempre entra no histórico (o "de" é o padrão).
    await definirAutonomiaDaFerramenta(tenantA, 'aplicar_desconto', {
      autonomia: 'desligado',
      usuarioId: dona,
    });

    const { itens } = await listarHistoricoDaAutonomia(tenantA, { limite: VALOR_20 });

    expect(itens.find((item) => item.ferramenta === 'aplicar_desconto')).toMatchObject({
      de: 'padrao',
      para: 'desligado',
    });

    expect(itens.find((item) => item.ferramenta === 'informar_preco')).toMatchObject({
      de: 'padrao',
      para: 'bloqueado',
    });

    // O tenant B não vê nem herda a escolha do A.
    const doB = await listarConfiguracaoDeFerramentas(tenantB);

    expect(doB.itens.find((item) => item.nome === 'informar_preco').autonomia).toBe('autonomo');
  });

  it('5. orçamento com desconto: "Nunca faz" recusa, "Bloqueado" recusa com acao_bloqueada', async () => {
    await definirAutonomiaDaFerramenta(tenantA, ORCAR, { autonomia: 'autonomo', usuarioId: dona });

    await definirAutonomiaDaFerramenta(tenantA, 'aplicar_desconto', {
      autonomia: 'desligado',
      usuarioId: dona,
    });

    expect(await pedir(ORCAR, { descontoPercentual: VALOR_5 })).toMatchObject({
      situacao: 'recusada',
      codigo: 'ferramenta_nao_liberada',
    });

    await definirAutonomiaDaFerramenta(tenantA, 'aplicar_desconto', {
      autonomia: 'bloqueado',
      usuarioId: dona,
    });

    const bloqueada = await pedir(ORCAR, { descontoPercentual: VALOR_5 });

    expect(bloqueada).toMatchObject({ situacao: 'recusada', codigo: 'acao_bloqueada' });
    expect((await chamada(bloqueada.chamadaId)).autonomia).toBe('bloqueado');
    expect(executar).not.toHaveBeenCalled();

    // Sem desconto, o assunto não pesa.
    expect(await pedir(ORCAR, {})).toMatchObject({ situacao: 'executada' });
    expect(executar).toHaveBeenCalledTimes(1);
  });
});
