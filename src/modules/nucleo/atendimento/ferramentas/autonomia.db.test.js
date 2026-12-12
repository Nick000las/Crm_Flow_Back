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
import { lerSituacaoDaRodada } from '#modules/nucleo/atendimento/bot/adapters/rodadas.repository.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import { registrarFerramenta, restaurarCatalogo } from './catalogo.js';
import { aprovarChamada } from './services/aprovacao.service.js';
import {
  definirAutonomiaDaFerramenta,
  definirModoObservacao,
  definirTetoDeDesconto,
  listarConfiguracaoDeFerramentas,
  listarHistoricoDaAutonomia,
  modoObservacaoLigado,
} from './services/configuracao.service.js';
import { processarPedidosDaRodada } from './services/executor.service.js';

// Números dos casos (no-magic-numbers).
const VALOR_10 = 10;
const VALOR_10_123 = 10.123;
const VALOR_2 = 2;

/**
 * S2-A08 e S2-A10 contra o Postgres (migration 0127):
 * - histórico append-only de quem mudou o nível de cada ação, isolado por tenant;
 * - modo observação e teto de desconto na configuração por tenant (versão, autor, só o DONO);
 * - teste 11: uma ferramenta de desconto registrada só aqui nunca passa do teto (recusa
 *   auditada), não libera sem teto e a sugestão aprovada depois de o teto baixar é recusada;
 * - modo observação no motor (`observada`, sem aprovação) e na rodada (`entrega: observacao`,
 *   que não conta como transbordo pendente nem como "o bot já falou").
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com
 * `CRM_DB_TESTS=1`. Exige as migrations até a 0127.
 */

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const LIMITE_ALEATORIO = 1_000_000_000;
const CEM_REAIS = 10_000;
const TETO = 10;
const TETO_BAIXO = 5;
const ACIMA_DO_TETO = 30;
const FORA_DA_FAIXA = 150;
const ACAO = 'etiquetar';
const DESCONTO = 'dar_desconto_exemplo';

rodar('Autonomia por ação, observação e teto de desconto no banco (CRM_DB_TESTS=1)', () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const dona = randomUUID();
  const operador = randomUUID();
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

  const mensagem = async (conversaId) => {
    sequencia += 1;

    return (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.mensagens
          (tenant_id, conversa_id, canal_id, direcao, tipo, conteudo, external_id)
        VALUES (${tenantA}::uuid, ${conversaId}::uuid, ${canalA}::uuid, 'entrada', 'texto', 'Oi',
                ${`wamid.SMOKE.AUT.${sequencia}.${randomInt(LIMITE_ALEATORIO)}`})
        RETURNING id::text
      `
    )[0].id;
  };

  const rodada = async (conversaId, { decisao = 'responder', entrega = 'envio' } = {}) => {
    const mensagemId = await mensagem(conversaId);
    const [{ id }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.rodadas_bot
        (tenant_id, conversa_id, mensagem_id, estado, modo_ia, decisao, motivo, entrega)
      VALUES (${tenantA}::uuid, ${conversaId}::uuid, ${mensagemId}::uuid, 'concluida', 'autopilot',
              ${decisao}, 'decisao_do_modelo', ${entrega})
      RETURNING id::text
    `;

    return { rodadaId: id, mensagemId };
  };

  const pedirDesconto = async (percentual, { modoIa = 'autopilot', observacao = false } = {}) => {
    const conversaId = await conversa(modoIa);
    const [resultado] = await processarPedidosDaRodada({
      tenantId: tenantA,
      conversa: { id: conversaId, modoIa, pessoaId: null },
      rodadaId: (await rodada(conversaId)).rodadaId,
      texto: JSON.stringify({
        decisao: 'responder',
        resposta: 'Ok',
        ferramentas: [{ nome: DESCONTO, entrada: { precoCheioCentavos: CEM_REAIS, percentual } }],
      }),
      oferecidas: [DESCONTO],
      observacao,
    });

    return { ...resultado, conversaId };
  };

  const passos = async (chamadaId) =>
    prisma.$queryRaw`
      SELECT tipo, codigo
      FROM modulo_atendimento.ferramentas_auditoria
      WHERE chamada_id = ${chamadaId}::uuid
      ORDER BY created_at
    `;

  beforeAll(async () => {
    registrarModulos(MODULES.map(assertModule));

    for (const [tenantId, nome] of [
      [tenantA, 'SMOKE autonomia A'],
      [tenantB, 'SMOKE autonomia B'],
    ]) {
      await prisma.tenant.create({
        data: { id: tenantId, nome, subdomain: `smoke-aut-${tenantId.slice(0, TAMANHO_SUFIXO)}` },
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
        [operador, tenantA, 'Operador', ROLES.OPERADOR],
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

    restaurarCatalogo();

    registrarFerramenta({
      nome: DESCONTO,
      descricao: 'Dá desconto (só nos testes).',
      entrada: z.object({ precoCheioCentavos: z.number(), percentual: z.number() }),
      saida: z.object({ ok: z.boolean() }),
      modulo: 'atendimento',
      autonomiaMaxima: 'autonomo',
      concedeDesconto: true,
      valores: (entrada) => [
        {
          tipo: 'desconto',
          campo: 'percentual',
          precoCheioCentavos: entrada.precoCheioCentavos,
          percentual: entrada.percentual,
        },
      ],
      executar,
    });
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

  it('1. histórico de quem mudou o nível: de → para, sem linha quando nada muda', async () => {
    await definirAutonomiaDaFerramenta(tenantA, ACAO, { autonomia: 'sombra', usuarioId: dona });
    await definirAutonomiaDaFerramenta(tenantA, ACAO, { autonomia: 'sombra', usuarioId: dona });

    const lista = await definirAutonomiaDaFerramenta(tenantA, ACAO, {
      autonomia: 'autonomo',
      usuarioId: dona,
    });
    const { itens } = await listarHistoricoDaAutonomia(tenantA, { limite: VALOR_10 });

    expect(lista.itens.find((item) => item.nome === ACAO)).toMatchObject({
      autonomia: 'autonomo',
      titulo: 'Pôr etiqueta na conversa',
      limite: null,
    });

    expect(itens.filter((item) => item.ferramenta === ACAO)).toEqual([
      expect.objectContaining({ de: 'sombra', para: 'autonomo', por: { id: dona, nome: 'Dona' } }),
      expect.objectContaining({ de: 'desligado', para: 'sombra', por: { id: dona, nome: 'Dona' } }),
    ]);
  });

  it('2. histórico append-only e isolado por tenant', async () => {
    const comoTenant = (tenantId, consulta) => getTenantClient(tenantId, consulta);

    await expect(
      comoTenant(
        tenantA,
        (tx) => tx.$executeRaw`
          UPDATE modulo_atendimento.ferramentas_config_historico SET autonomia = 'desligado'
          WHERE tenant_id = ${tenantA}::uuid`,
      ),
    ).rejects.toThrow();

    await expect(
      comoTenant(
        tenantA,
        (tx) => tx.$executeRaw`
          DELETE FROM modulo_atendimento.ferramentas_config_historico
          WHERE tenant_id = ${tenantA}::uuid`,
      ),
    ).rejects.toThrow();

    const vistasPeloB = await comoTenant(
      tenantB,
      (tx) => tx.$queryRaw`
        SELECT id FROM modulo_atendimento.ferramentas_config_historico
        WHERE tenant_id = ${tenantA}::uuid`,
    );

    expect(vistasPeloB).toEqual([]);
    expect((await listarHistoricoDaAutonomia(tenantB, { limite: VALOR_10 })).itens).toEqual([]);
  });

  it('3. modo observação: só o DONO liga; versão com autor; padrão desligado', async () => {
    expect(await modoObservacaoLigado(tenantA)).toBe(false);

    await expect(
      definirModoObservacao(
        { tenantId: tenantA, usuarioId: operador, papel: ROLES.OPERADOR, origem: 'usuario' },
        { ligado: true },
      ),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.FORBIDDEN });

    const lista = await definirModoObservacao(atorDona(), { ligado: true });

    expect(lista.observacao).toMatchObject({ ligado: true, atualizadoPor: dona });
    expect(await modoObservacaoLigado(tenantA)).toBe(true);
    expect(await modoObservacaoLigado(tenantB)).toBe(false);

    await definirModoObservacao(atorDona(), { ligado: false });

    const versoes = await prisma.$queryRaw`
      SELECT versao, usuario_id::text AS "usuarioId"
      FROM public.configuracao_tenant_versao
      WHERE tenant_id = ${tenantA}::uuid AND chave = 'atendimento.bot.modo_observacao'
      ORDER BY versao
    `;

    expect(versoes).toEqual([
      { versao: 1, usuarioId: dona },
      { versao: VALOR_2, usuarioId: dona },
    ]);
  });

  it('4. teste 11: sem teto a ação de desconto não libera; o teto é validado', async () => {
    const lista = await listarConfiguracaoDeFerramentas(tenantA);

    expect(lista.itens.find((item) => item.nome === DESCONTO)).toMatchObject({
      concedeDesconto: true,
      bloqueio: 'sem_teto_de_desconto',
    });

    await expect(
      definirAutonomiaDaFerramenta(tenantA, DESCONTO, { autonomia: 'sombra', usuarioId: dona }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.BAD_REQUEST });

    await expect(
      definirTetoDeDesconto(atorDona(), { percentualMaximo: FORA_DA_FAIXA }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.BAD_REQUEST });

    await expect(
      definirTetoDeDesconto(atorDona(), { percentualMaximo: VALOR_10_123 }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.BAD_REQUEST });

    const comTeto = await definirTetoDeDesconto(atorDona(), { percentualMaximo: TETO });

    expect(comTeto.tetoDeDesconto).toMatchObject({ percentualMaximo: TETO, porProduto: [] });
    expect(comTeto.itens.find((item) => item.nome === DESCONTO).bloqueio).toBeNull();

    await definirAutonomiaDaFerramenta(tenantA, DESCONTO, {
      autonomia: 'autonomo',
      usuarioId: dona,
    });
  });

  it('5. teste 11: acima do teto é recusado e auditado; dentro do teto executa', async () => {
    const acima = await pedirDesconto(ACIMA_DO_TETO);

    expect(acima).toMatchObject({ situacao: 'recusada', codigo: 'desconto_acima_do_teto' });

    expect(await passos(acima.chamadaId)).toEqual([
      { tipo: 'recusada', codigo: 'desconto_acima_do_teto' },
    ]);

    expect(executar).not.toHaveBeenCalled();

    const dentro = await pedirDesconto(TETO);

    expect(dentro.situacao).toBe('executada');
    expect(executar).toHaveBeenCalledTimes(1);
  });

  it('6. teste 11: o teto baixou depois da sugestão; a aprovação é recusada', async () => {
    const sugerida = await pedirDesconto(TETO, { modoIa: 'shadow' });

    expect(sugerida.situacao).toBe('sugerida');

    await definirTetoDeDesconto(atorDona(), { percentualMaximo: TETO_BAIXO });

    const item = await aprovarChamada(
      { tenantId: tenantA, userId: dona, role: ROLES.DONO },
      sugerida.conversaId,
      sugerida.chamadaId,
    );

    expect(item).toMatchObject({ situacao: 'recusada', codigo: 'desconto_acima_do_teto' });
    expect(executar).not.toHaveBeenCalled();

    await definirTetoDeDesconto(atorDona(), { percentualMaximo: TETO });
  });

  it('7. observação no motor: "observada", nada executa e não aceita aprovação', async () => {
    const observada = await pedirDesconto(TETO, { observacao: true });

    expect(observada.situacao).toBe('observada');
    expect(await passos(observada.chamadaId)).toEqual([{ tipo: 'observada', codigo: null }]);
    expect(executar).not.toHaveBeenCalled();

    await expect(
      aprovarChamada(
        { tenantId: tenantA, userId: dona, role: ROLES.DONO },
        observada.conversaId,
        observada.chamadaId,
      ),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.CONFLICT });

    expect(executar).not.toHaveBeenCalled();
  });

  it('8. rodada observada: não conta como transbordo pendente nem como "o bot já falou"', async () => {
    const conversaId = await conversa();

    await rodada(conversaId, { decisao: 'transbordar', entrega: 'observacao' });

    const { mensagemId } = await rodada(conversaId, { entrega: 'observacao' });
    const proxima = await mensagem(conversaId);
    const situacao = await lerSituacaoDaRodada(tenantA, proxima);

    expect(mensagemId).toBeTruthy();
    expect(situacao).toMatchObject({ ultimaDecisao: null });
    expect(situacao.transbordoPendente).toBe(false);
  });
});
