import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { garantirUsuarioBot } from '#core/tenant/usuario-bot.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import { esvaziarCatalogo, registrarFerramenta, restaurarCatalogo } from './catalogo.js';
import {
  aprovarChamada,
  listarChamadas,
  metricasDeAprovacaoPorAcao,
  rejeitarChamada,
} from './services/aprovacao.service.js';
import { definirAutonomiaDaFerramenta } from './services/configuracao.service.js';
import { processarPedidosDaRodada } from './services/executor.service.js';

/**
 * S2-A01 (C13) contra o Postgres (migration 0113): teste 7 (só roda liberada, sombra só com
 * aprovação), aprovação concorrente executa uma vez, rejeição, módulo não contratado, timeout,
 * idempotência da rodada, evento no outbox (C1), isolamento entre tenants e auditoria
 * append-only para o `app_tenant`.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com
 * `CRM_DB_TESTS=1`. Exige as migrations até a 0113.
 */

const c2 = vi.hoisted(() => ({ pode: true }));

vi.mock('#core/registry/modules.js', () => ({
  obterApiPublica: () => ({ podeExecutar: async () => c2.pode }),
}));

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const LIMITE_ALEATORIO = 1_000_000_000;
const PARALELAS = 5;
const TAMANHO_DA_ETAPA = 40;
const TIMEOUT_DA_FERRAMENTA_MS = 200;
const JANELA_PADRAO_DIAS = 30;
const NOVAS_SUGESTOES = 3;
const PRECISAO = 5;
const DIAS_FORA_DA_JANELA = 40;
const MS_POR_DIA = 86_400_000;

rodar(
  'Motor de ferramentas (S2-A01, C13) no banco (CRM_DB_TESTS=1)',
  { timeout: TIMEOUT_MS },
  () => {
    const prisma = getAdminClient();
    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const dona = randomUUID();
    const donoB = randomUUID();
    const master = randomUUID();
    const executar = vi.fn();
    let canalA = '';
    let contatoA = '';
    let sequencia = 0;

    const leitorA = () => ({ tenantId: tenantA, userId: dona, role: ROLES.DONO });

    /** Conversa nova no tenant A, no modo dado. */
    const conversa = async (modoIa = 'shadow') =>
      (
        await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.conversas
          (tenant_id, canal_id, contato_id, modo_ia, janela_24h_expira_em, ultima_mensagem_em, status)
        VALUES (${tenantA}::uuid, ${canalA}::uuid, ${contatoA}::uuid, ${modoIa},
                now() + interval '1 day', now(), 'resolvida')
        RETURNING id::text
      `
      )[0].id;

    /** Uma rodada decidida na conversa (a chave da chamada é a rodada). */
    const rodada = async (conversaId) => {
      sequencia += 1;

      const [{ id: mensagemId }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.mensagens
        (tenant_id, conversa_id, canal_id, direcao, tipo, conteudo, external_id)
      VALUES (${tenantA}::uuid, ${conversaId}::uuid, ${canalA}::uuid, 'entrada', 'texto', 'Oi',
              ${`wamid.SMOKE.FERR.${sequencia}.${randomInt(LIMITE_ALEATORIO)}`})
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

    const texto = (entrada = { etapa: 'orcamento' }) =>
      JSON.stringify({
        decisao: 'responder',
        resposta: 'Ok',
        ferramentas: [{ nome: 'mover_etapa_teste', entrada }],
      });

    /** Um pedido do modelo numa rodada nova da conversa. */
    const pedir = async (conversaId, modoIa = 'shadow', entrada = undefined) => {
      const [resultado] = await processarPedidosDaRodada({
        tenantId: tenantA,
        conversa: { id: conversaId, modoIa, pessoaId: null },
        rodadaId: await rodada(conversaId),
        texto: texto(entrada),
        oferecidas: ['mover_etapa_teste'],
      });

      return resultado;
    };

    const liberar = (autonomia) =>
      definirAutonomiaDaFerramenta(tenantA, 'mover_etapa_teste', { autonomia, usuarioId: dona });

    const passos = async (chamadaId) =>
      (
        await prisma.$queryRaw`
        SELECT tipo, codigo, usuario_id::text AS "usuarioId"
        FROM modulo_atendimento.ferramentas_auditoria
        WHERE chamada_id = ${chamadaId}::uuid
        ORDER BY created_at
      `
      ).map((p) => p.tipo);

    const eventos = async (chamadaId) =>
      prisma.$queryRaw`
      SELECT tipo, payload
      FROM modulo_atendimento.atendimento_event
      WHERE tenant_id = ${tenantA}::uuid AND payload->>'chamadaId' = ${chamadaId}
    `;

    beforeAll(async () => {
      for (const [tenantId, nome] of [
        [tenantA, 'SMOKE ferramentas A'],
        [tenantB, 'SMOKE ferramentas B'],
      ]) {
        await prisma.tenant.create({
          data: { id: tenantId, nome, subdomain: `smoke-fer-${tenantId.slice(0, TAMANHO_SUFIXO)}` },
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
            id: master,
            tenantId: tenantA,
            nome: 'Master',
            email: `${master}@smoke.test`,
            senhaHash: 't',
            role: ROLES.MASTER,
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
      await garantirUsuarioBot(tenantB);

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
    });

    beforeEach(async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      vi.spyOn(console, 'info').mockImplementation(() => {});
      c2.pode = true;
      executar.mockReset();
      executar.mockResolvedValue({ movida: true });
      esvaziarCatalogo();

      registrarFerramenta({
        nome: 'mover_etapa_teste',
        descricao: 'Move a oportunidade para a etapa.',
        entrada: z.object({ etapa: z.string().max(TAMANHO_DA_ETAPA) }),
        saida: z.object({ movida: z.boolean() }),
        modulo: 'atendimento',
        acaoC2: 'oportunidade.mover',
        timeoutMs: TIMEOUT_DA_FERRAMENTA_MS,
        executar,
      });
    });

    afterAll(async () => {
      restaurarCatalogo();
      await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
      await encerrarCache();
    });

    it('1. não liberada: recusa auditada e nada executa', async () => {
      const resultado = await pedir(await conversa());

      expect(resultado).toMatchObject({ situacao: 'recusada', codigo: 'ferramenta_nao_liberada' });
      expect(await passos(resultado.chamadaId)).toEqual(['recusada']);
      expect(executar).not.toHaveBeenCalled();
    });

    it('2. sombra: sugestão; aprovar executa uma vez como o BOT e publica no outbox', async () => {
      await liberar('sombra');

      const conversaId = await conversa('shadow');
      const sugerida = await pedir(conversaId);

      expect(sugerida.situacao).toBe('sugerida');
      expect(executar).not.toHaveBeenCalled();

      const { itens } = await listarChamadas(leitorA(), conversaId);

      expect(itens[0]).toMatchObject({
        id: sugerida.chamadaId,
        situacao: 'sugerida',
        entrada: { etapa: 'orcamento' },
      });

      const item = await aprovarChamada(leitorA(), conversaId, sugerida.chamadaId);

      expect(item).toMatchObject({
        situacao: 'executada',
        saida: { movida: true },
        decisao: { por: { id: dona } },
      });

      expect(executar).toHaveBeenCalledTimes(1);
      expect(executar.mock.calls[0][0].ator).toMatchObject({ tenantId: tenantA, papel: 'BOT' });
      expect(await passos(sugerida.chamadaId)).toEqual(['sugerida', 'aprovada', 'executada']);

      expect(await eventos(sugerida.chamadaId)).toEqual([
        {
          tipo: 'conversa.ferramenta_executada',
          payload: expect.objectContaining({ chamadaId: sugerida.chamadaId, aprovadaPor: dona }),
        },
      ]);

      await expect(aprovarChamada(leitorA(), conversaId, sugerida.chamadaId)).rejects.toMatchObject(
        {
          statusCode: HTTP_STATUS.CONFLICT,
          details: { codigo: 'ja_decidida' },
        },
      );
    });

    it('3. aprovações em paralelo: uma executa, as outras recebem 409', async () => {
      await liberar('sombra');

      const conversaId = await conversa('shadow');
      const { chamadaId } = await pedir(conversaId);
      const resultados = await Promise.allSettled(
        Array.from({ length: PARALELAS }, () => aprovarChamada(leitorA(), conversaId, chamadaId)),
      );

      expect(resultados.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(executar).toHaveBeenCalledTimes(1);
    });

    it('4. rejeitar: nada executa; MASTER não decide', async () => {
      await liberar('sombra');

      const conversaId = await conversa('shadow');
      const { chamadaId } = await pedir(conversaId);

      await expect(
        aprovarChamada(
          { tenantId: tenantA, userId: master, role: ROLES.MASTER },
          conversaId,
          chamadaId,
        ),
      ).rejects.toMatchObject({ statusCode: HTTP_STATUS.FORBIDDEN });

      expect((await rejeitarChamada(leitorA(), conversaId, chamadaId)).situacao).toBe('rejeitada');
      expect(executar).not.toHaveBeenCalled();
    });

    it('4b. rejeitar com motivo (S2-A15): motivo e texto ficam na auditoria, saneados', async () => {
      await liberar('sombra');

      const conversaId = await conversa('shadow');
      const { chamadaId } = await pedir(conversaId);
      const item = await rejeitarChamada(leitorA(), conversaId, chamadaId, {
        motivo: 'dados_incorretos',
        texto: '  CPF 123.456.789-09\n errado  ',
      });

      expect(item.situacao).toBe('rejeitada');
      expect(item.decisao).toMatchObject({ motivo: 'dados_incorretos' });
      expect(item.decisao.motivoTexto).not.toContain('123.456.789-09');
      expect(item.decisao.motivoTexto).not.toContain('\n');

      const [linha] = await prisma.$queryRaw`
        SELECT motivo, motivo_texto AS "motivoTexto"
        FROM modulo_atendimento.ferramentas_auditoria
        WHERE chamada_id = ${chamadaId}::uuid AND tipo = 'rejeitada'
      `;

      expect(linha.motivo).toBe('dados_incorretos');
      expect(linha.motivoTexto).toBeTruthy();
    });

    it('4c. motivo fora da lista ou fora da rejeição: o banco recusa; sem motivo continua valendo', async () => {
      await liberar('sombra');

      const conversaId = await conversa('shadow');
      const { chamadaId } = await pedir(conversaId);

      await expect(
        prisma.$executeRaw`
          UPDATE modulo_atendimento.ferramentas_auditoria SET motivo = 'x'
          WHERE chamada_id = ${chamadaId}::uuid`,
      ).rejects.toThrow();

      await expect(
        prisma.$executeRaw`
          INSERT INTO modulo_atendimento.ferramentas_auditoria (tenant_id, chamada_id, tipo, motivo)
          VALUES (${tenantA}::uuid, ${chamadaId}::uuid, 'aprovada', 'outro')`,
      ).rejects.toThrow();

      await expect(
        prisma.$executeRaw`
          INSERT INTO modulo_atendimento.ferramentas_auditoria (tenant_id, chamada_id, tipo, motivo)
          VALUES (${tenantA}::uuid, ${chamadaId}::uuid, 'rejeitada', 'inventado')`,
      ).rejects.toThrow();

      const item = await rejeitarChamada(leitorA(), conversaId, chamadaId);

      expect(item.decisao).toMatchObject({ motivo: null, motivoTexto: null });
    });

    it('4d. taxa de aprovação sem edição por ação (30 dias) com isolamento de tenant', async () => {
      await liberar('sombra');

      const achar = async () =>
        (await metricasDeAprovacaoPorAcao(tenantA)).itens.find(
          (linha) => linha.ferramenta === 'mover_etapa_teste',
        );
      const antes = await achar();
      const aprovada = await pedir(await conversa('shadow'));
      const rejeitada = await pedir(await conversa('shadow'));
      const semDecisao = await pedir(await conversa('shadow'));

      expect(semDecisao.situacao).toBe('sugerida');

      const conversaDe = async (chamadaId) =>
        (
          await prisma.$queryRaw`
            SELECT conversa_id::text AS id FROM modulo_atendimento.ferramentas_chamadas
            WHERE id = ${chamadaId}::uuid`
        )[0].id;

      await aprovarChamada(leitorA(), await conversaDe(aprovada.chamadaId), aprovada.chamadaId);

      await rejeitarChamada(leitorA(), await conversaDe(rejeitada.chamadaId), rejeitada.chamadaId, {
        motivo: 'outro',
      });

      const { janelaDias } = await metricasDeAprovacaoPorAcao(tenantA);
      const item = await achar();

      expect(janelaDias).toBe(JANELA_PADRAO_DIAS);
      expect(item.sugeridas - antes.sugeridas).toBe(NOVAS_SUGESTOES);
      expect(item.aprovadasSemEdicao - antes.aprovadasSemEdicao).toBe(1);
      expect(item.rejeitadas - antes.rejeitadas).toBe(1);
      expect(item.semDecisao - antes.semDecisao).toBe(1);
      expect(item.motivosDaRejeicao.outro - (antes.motivosDaRejeicao.outro ?? 0)).toBe(1);

      expect(item.taxaAprovacaoSemEdicao).toBeCloseTo(
        item.aprovadasSemEdicao / item.sugeridas,
        PRECISAO,
      );

      // Fora da janela: sugestão antiga não conta.
      const futuro = new Date(Date.now() + DIAS_FORA_DA_JANELA * MS_POR_DIA);
      const fora = await metricasDeAprovacaoPorAcao(tenantA, { agora: futuro });

      expect(fora.itens.find((linha) => linha.ferramenta === 'mover_etapa_teste')).toMatchObject({
        sugeridas: 0,
        taxaAprovacaoSemEdicao: null,
      });

      // Outro tenant não enxerga nada do A.
      const doB = await metricasDeAprovacaoPorAcao(tenantB);

      expect(doB.itens.every((linha) => linha.sugeridas === 0)).toBe(true);
    });

    it('5. C2 retirado depois da sugestão: a aprovação recusa e nada executa', async () => {
      await liberar('sombra');

      const conversaId = await conversa('shadow');
      const { chamadaId } = await pedir(conversaId);

      c2.pode = false;

      const item = await aprovarChamada(leitorA(), conversaId, chamadaId);

      expect(item).toMatchObject({ situacao: 'recusada', codigo: 'sem_permissao' });
      expect(executar).not.toHaveBeenCalled();
    });

    it('6. autopilot e "Faz sozinho": executa; a mesma rodada não executa de novo', async () => {
      await liberar('autonomo');

      const conversaId = await conversa('autopilot');
      const rodadaId = await rodada(conversaId);
      const pedido = {
        tenantId: tenantA,
        conversa: { id: conversaId, modoIa: 'autopilot', pessoaId: null },
        rodadaId,
        texto: texto(),
        oferecidas: ['mover_etapa_teste'],
      };

      const [primeira] = await processarPedidosDaRodada(pedido);
      const [segunda] = await processarPedidosDaRodada(pedido);

      expect(primeira.situacao).toBe('executada');
      expect(segunda).toMatchObject({ situacao: 'executada', chamadaId: primeira.chamadaId });
      expect(executar).toHaveBeenCalledTimes(1);
    });

    it('7. conversa em modo sombra: "Faz sozinho" vira sugestão (piloto sem autopilot)', async () => {
      await liberar('autonomo');

      expect((await pedir(await conversa('shadow'))).situacao).toBe('sugerida');
      expect(executar).not.toHaveBeenCalled();
    });

    it(
      '8. timeout: falhou com `tempo_esgotado`',
      async () => {
        await liberar('autonomo');
        executar.mockImplementation(() => new Promise(() => {}));

        const resultado = await pedir(await conversa('autopilot'), 'autopilot');

        expect(resultado).toMatchObject({ situacao: 'falhou', codigo: 'tempo_esgotado' });
        expect(await passos(resultado.chamadaId)).toEqual(['falhou']);
      },
      TIMEOUT_MS,
    );

    it('9. módulo não contratado: recusa', async () => {
      esvaziarCatalogo();

      registrarFerramenta({
        nome: 'mover_etapa_teste',
        descricao: 'Da agenda.',
        entrada: z.object({ etapa: z.string() }),
        saida: z.unknown(),
        modulo: 'agenda',
        executar,
      });

      await liberar('autonomo');

      const resultado = await pedir(await conversa('autopilot'), 'autopilot');

      expect(resultado).toMatchObject({ situacao: 'recusada', codigo: 'modulo_nao_contratado' });
      expect(executar).not.toHaveBeenCalled();
    });

    it('10. isolamento: o tenant B não vê nem decide a chamada do A', async () => {
      await liberar('sombra');

      const conversaId = await conversa('shadow');
      const { chamadaId } = await pedir(conversaId);
      const leitorB = { tenantId: tenantB, userId: donoB, role: ROLES.DONO };

      await expect(listarChamadas(leitorB, conversaId)).rejects.toMatchObject({
        statusCode: HTTP_STATUS.NOT_FOUND,
      });

      await expect(aprovarChamada(leitorB, conversaId, chamadaId)).rejects.toMatchObject({
        statusCode: HTTP_STATUS.NOT_FOUND,
      });

      const vistasPeloB = await getTenantClient(
        tenantB,
        (tx) => tx.$queryRaw`SELECT id FROM modulo_atendimento.ferramentas_chamadas`,
      );

      expect(vistasPeloB).toEqual([]);
      expect(executar).not.toHaveBeenCalled();
    });

    it('11. auditoria append-only: só apagar o conteúdo (C4) passa', async () => {
      await liberar('sombra');

      const { chamadaId } = await pedir(await conversa('shadow'));
      const comoTenant = (consulta) => getTenantClient(tenantA, consulta);

      await expect(
        comoTenant(
          (tx) => tx.$executeRaw`
        UPDATE modulo_atendimento.ferramentas_auditoria SET tipo = 'executada'
        WHERE chamada_id = ${chamadaId}::uuid`,
        ),
      ).rejects.toThrow();

      await expect(
        comoTenant(
          (tx) => tx.$executeRaw`
        DELETE FROM modulo_atendimento.ferramentas_auditoria WHERE chamada_id = ${chamadaId}::uuid`,
        ),
      ).rejects.toThrow();

      await expect(
        comoTenant(
          (tx) => tx.$executeRaw`
        UPDATE modulo_atendimento.ferramentas_chamadas SET entrada = '{"etapa":"outra"}'::jsonb
        WHERE id = ${chamadaId}::uuid`,
        ),
      ).rejects.toThrow();

      const apagadas = await comoTenant(
        (tx) => tx.$executeRaw`
      UPDATE modulo_atendimento.ferramentas_chamadas SET entrada = NULL
      WHERE id = ${chamadaId}::uuid`,
      );

      expect(apagadas).toBe(1);
      expect(await passos(chamadaId)).toEqual(['sugerida']);
    });
  },
);
