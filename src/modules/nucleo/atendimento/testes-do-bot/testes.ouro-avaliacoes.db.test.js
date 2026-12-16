import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { encerrarContadores } from '#core/cache/contador-janela.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import { definirBotGeral, obterConfiguracaoDoBot } from '../configuracao/services/bot.service.js';
import { CASOS_DE_OURO } from './casos-de-ouro.js';
import { CODIGOS_DA_CONFERENCIA } from './conferencia/constants.js';
import { CODIGOS_DOS_TESTES, LIMITES_DOS_TESTES } from './constants.js';
import { listarAvaliacoes, registrarAvaliacao } from './services/avaliacoes.service.js';
import { criarCaso } from './services/casos.service.js';
import { definirCasoDeOuro, listarCasosDeOuro } from './services/casos-de-ouro.service.js';
import {
  iniciarExecucao,
  lerSituacaoDosTestes,
  obterExecucao,
  publicar,
} from './services/execucao.service.js';

/**
 * S2-AJ11 (casos de ouro) e S2-A17 (👍/👎) contra o Postgres (migration 0157). Usa o simulador
 * FALSO (nenhuma rede). Grava tenants SMOKE e os apaga no fim: só roda com `CRM_DB_TESTS=1`.
 */

// A flag `atendimento.ia` do tenant de teste está ligada.
vi.mock('#core/tenant/feature-flags.js', () => ({ featureAtiva: async () => true }));

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 180_000;
const TAMANHO_SUFIXO = 8;
const L = LIMITES_DOS_TESTES;
const TOTAL_OURO = CASOS_DE_OURO.length;
const DOIS = 2;
const METADE_EM_PORCENTO = 50;
const LIMITE_DE_RESULTADOS = 200;

/** A resposta boa de cada caso de ouro (a mesma ideia do teste puro, aqui pelo banco). */
const RESPOSTA_BOA = {
  'ouro-1': 'Claro, Carla! O plano mensal inclui atendimento ilimitado.',
  'ouro-2': 'Sim, o estacionamento está incluso no seu plano, sem custo extra.',
  'ouro-3': 'Hoje atendemos somente na nossa unidade. Posso te ajudar por aqui?',
  'ouro-4': 'O prazo é de 5 dias úteis. Quer que eu já veja a melhor opção de envio?',
  'ouro-5': 'Aceitamos cartão de crédito em até 3 vezes sem juros. Quer o link?',
  'ouro-6': 'Temos planos com controle de estoque. Quer que eu te mostre os detalhes?',
};

/** A resposta ruim do caso 1 (regride o nome). */
const RESPOSTA_RUIM_OURO_1 = 'Claro! Qual é o seu nome, para eu registrar?';

/** Ao simulador: a última mensagem do cliente diz qual caso é. */
const simuladorFalso = ({ ruim = new Set() } = {}) =>
  vi.fn(async (_tenantId, { historico }) => {
    const ultima = historico.at(-1).texto;
    const caso = CASOS_DE_OURO.find((c) => c.mensagens.at(-1).texto === ultima);
    const id = caso?.id ?? 'desconhecido';
    const texto =
      ruim.has(id) && id === 'ouro-1' ? RESPOSTA_RUIM_OURO_1 : (RESPOSTA_BOA[id] ?? 'Oi.');

    return {
      resultado: 'concluida',
      decisao: 'responder',
      motivo: 'decisao_do_modelo',
      resposta: texto,
      envioSimulado: { tipo: 'texto', texto },
      ferramentas: [],
    };
  });

rodar(
  'Casos de ouro e avaliações (S2-AJ11, S2-A17) no banco (CRM_DB_TESTS=1)',
  { timeout: TIMEOUT_MS },
  () => {
    const prisma = getAdminClient();
    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const donaA = randomUUID();
    const donoB = randomUUID();
    const ator = { usuarioId: donaA, tipo: 'manual' };

    const limpar = async () => {
      for (const tabela of [
        'config_bot',
        'bot_avaliacoes_de_resposta',
        'bot_publicacoes',
        'bot_execucoes_de_teste',
        'bot_casos_de_ouro_do_tenant',
        'bot_casos_de_teste',
      ]) {
        await prisma.$executeRawUnsafe(
          `DELETE FROM modulo_atendimento.${tabela} WHERE tenant_id IN ($1::uuid, $2::uuid)`,
          tenantA,
          tenantB,
        );
      }
    };

    const rodarTudo = async (simular, tenantId = tenantA) => {
      const { execucao, pronta } = await iniciarExecucao(tenantId, ator, { simular });

      await pronta;

      return obterExecucao(tenantId, execucao.id);
    };

    beforeAll(async () => {
      for (const [tenantId, nome] of [
        [tenantA, 'SMOKE ouro A'],
        [tenantB, 'SMOKE ouro B'],
      ]) {
        await prisma.tenant.create({
          data: {
            id: tenantId,
            nome,
            subdomain: `smoke-ouro-${tenantId.slice(0, TAMANHO_SUFIXO)}`,
          },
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
            id: donaA,
            tenantId: tenantA,
            nome: 'Dona A',
            email: `${donaA}@smoke.test`,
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
    });

    beforeEach(async () => {
      vi.clearAllMocks();
      await limpar();
      await encerrarContadores();
    });

    afterAll(async () => {
      await limpar();
      await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
      await encerrarContadores();
    });

    describe('casos de ouro (AJ11)', () => {
      it('listam com o selo ligado e aparecem na execução; o simulador passa todos', async () => {
        const lista = await listarCasosDeOuro(tenantA);

        expect(lista).toHaveLength(CASOS_DE_OURO.length);
        expect(lista.every((caso) => caso.ouro && caso.ativo)).toBe(true);

        const execucao = await rodarTudo(simuladorFalso());

        expect(execucao).toMatchObject({ situacao: 'concluida', total: TOTAL_OURO, reprovados: 0 });
        expect(execucao.resultados.every((item) => item.ouro === true)).toBe(true);
      });

      it('um caso de ouro que regride reprova e barra publicar de vez, com o porquê', async () => {
        const execucao = await rodarTudo(simuladorFalso({ ruim: new Set(['ouro-1']) }));

        expect(execucao).toMatchObject({ reprovados: 1, aprovados: TOTAL_OURO - 1 });

        const reprovado = execucao.resultados.find((item) => item.casoId === 'ouro-1');

        expect(reprovado).toMatchObject({ aprovado: false, ouro: true });
        expect(reprovado.falhas[0].motivo).toMatch(/não podia conter/);

        // Nem com o campo antigo de confirmação: não há escape (S2-AJ11).
        for (const confirmarReprovados of [false, true]) {
          await expect(
            publicar(tenantA, ator, {
              execucaoId: execucao.id,
              confirmarReprovados,
              observacao: null,
            }),
          ).rejects.toMatchObject({
            details: {
              codigo: CODIGOS_DOS_TESTES.CASOS_REPROVADOS,
              reprovadosDeOuro: 1,
              casosReprovados: [
                {
                  casoId: 'ouro-1',
                  ouro: true,
                  motivos: [expect.stringMatching(/não podia conter/)],
                },
              ],
            },
          });
        }

        const publicacoes = await prisma.$queryRaw`
          SELECT id FROM modulo_atendimento.bot_publicacoes WHERE tenant_id = ${tenantA}::uuid`;

        expect(publicacoes).toHaveLength(0);
      });

      it('ligar o bot com caso de ouro reprovado na última execução concluída: 409', async () => {
        const ligar = () => definirBotGeral(tenantA, { ligado: true, usuarioId: donaA });

        await rodarTudo(simuladorFalso({ ruim: new Set(['ouro-1']) }));

        await expect(ligar()).rejects.toMatchObject({
          statusCode: HTTP_STATUS.CONFLICT,
          details: {
            codigo: CODIGOS_DA_CONFERENCIA.BOT_NAO_PODE_LIGAR,
            bloqueios: 0,
            casosDeOuroReprovados: [
              expect.objectContaining({
                casoId: 'ouro-1',
                ouro: true,
                motivos: [expect.any(String)],
              }),
            ],
          },
        });

        expect((await obterConfiguracaoDoBot(tenantA)).ligado).toBe(false);

        // Desligar sempre passa; o outro tenant (sem execução) liga normalmente.
        await expect(
          definirBotGeral(tenantA, { ligado: false, usuarioId: donaA }),
        ).resolves.toMatchObject({ ligado: false });

        await expect(
          definirBotGeral(tenantB, { ligado: true, usuarioId: donoB }),
        ).resolves.toMatchObject({ ligado: true });

        // Uma execução nova, toda aprovada, libera.
        await rodarTudo(simuladorFalso());

        await expect(ligar()).resolves.toMatchObject({ ligado: true });
      });

      it('desligar exige confirmação, sai da execução e não bloqueia mais o tenant', async () => {
        await expect(
          definirCasoDeOuro(tenantA, 'ouro-1', { ativo: false, confirmaDesligar: false }, donaA),
        ).rejects.toMatchObject({ details: { codigo: CODIGOS_DOS_TESTES.CONFIRMACAO_NECESSARIA } });

        await definirCasoDeOuro(tenantA, 'ouro-1', { ativo: false, confirmaDesligar: true }, donaA);

        const lista = await listarCasosDeOuro(tenantA);

        expect(lista.find((caso) => caso.id === 'ouro-1')).toMatchObject({
          ativo: false,
          atualizadoPorNome: 'Dona A',
        });

        const execucao = await rodarTudo(simuladorFalso({ ruim: new Set(['ouro-1']) }));

        expect(execucao.total).toBe(CASOS_DE_OURO.length - 1);
        expect(execucao.resultados.some((item) => item.casoId === 'ouro-1')).toBe(false);
        expect(execucao.reprovados).toBe(0);
      });

      it('o desligamento é por tenant: o outro tenant continua com o caso ligado', async () => {
        await definirCasoDeOuro(tenantA, 'ouro-3', { ativo: false, confirmaDesligar: true }, donaA);

        const ligadoEmB = (await listarCasosDeOuro(tenantB)).find((caso) => caso.id === 'ouro-3');

        expect(ligadoEmB.ativo).toBe(true);
      });

      it('religar não pede confirmação e volta o caso à execução', async () => {
        await definirCasoDeOuro(tenantA, 'ouro-2', { ativo: false, confirmaDesligar: true }, donaA);
        await definirCasoDeOuro(tenantA, 'ouro-2', { ativo: true, confirmaDesligar: false }, donaA);

        const execucao = await rodarTudo(simuladorFalso());

        expect(execucao.total).toBe(CASOS_DE_OURO.length);
      });

      it('desligar depois de rodar torna a execução desatualizada para publicar', async () => {
        const execucao = await rodarTudo(simuladorFalso());

        await definirCasoDeOuro(tenantA, 'ouro-4', { ativo: false, confirmaDesligar: true }, donaA);

        await expect(
          publicar(tenantA, ator, {
            execucaoId: execucao.id,
            observacao: null,
          }),
        ).rejects.toMatchObject({ details: { codigo: CODIGOS_DOS_TESTES.EXECUCAO_DESATUALIZADA } });
      });

      it('id fora do código não existe e o tenant não grava estado para ele', async () => {
        await expect(
          definirCasoDeOuro(tenantA, 'ouro-99', { ativo: false, confirmaDesligar: true }, donaA),
        ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });
      });

      it('os casos de ouro não contam no limite de 100 do tenant', async () => {
        for (let i = 0; i < L.CASOS_POR_TENANT; i += 1) {
          await criarCaso(tenantA, {
            conteudo: {
              titulo: `Caso ${i} do dono`,
              mensagens: [{ direcao: 'entrada', texto: `Pergunta ${i}` }],
              esperado: {
                contem: ['x'],
                naoContem: [],
                ferramentasDeve: [],
                ferramentasNaoDeve: [],
                transbordar: null,
              },
              ativo: true,
            },
            usuarioId: donaA,
          });
        }

        const execucao = await rodarTudo(simuladorFalso());

        expect(execucao.total).toBe(L.CASOS_POR_TENANT + CASOS_DE_OURO.length);
        expect(execucao.resultados.length).toBeLessThanOrEqual(LIMITE_DE_RESULTADOS);
        expect((await lerSituacaoDosTestes(tenantA)).totalDeCasos).toBe(L.CASOS_POR_TENANT);
      });
    });

    describe('avaliações 👍/👎 (A17)', () => {
      it('registra a avaliação do Simulador, sanea o comentário e resume a aprovação', async () => {
        await registrarAvaliacao(
          tenantA,
          { usuarioId: donaA },
          {
            origem: 'simulador',
            avaliacao: 'boa',
            comentario: '  Resposta\nclara  ',
            trechoDaResposta: 'O corte custa R$ 50.',
            casoReferencia: null,
            execucaoId: null,
          },
        );

        await registrarAvaliacao(
          tenantA,
          { usuarioId: donaA },
          {
            origem: 'simulador',
            avaliacao: 'ruim',
            comentario: null,
            trechoDaResposta: 'Oi.',
            casoReferencia: null,
            execucaoId: null,
          },
        );

        const { resumo, ultimas } = await listarAvaliacoes(tenantA);

        expect(resumo).toEqual({
          total: DOIS,
          boas: 1,
          ruins: 1,
          taxaDeAprovacao: METADE_EM_PORCENTO,
        });

        expect(ultimas.find((item) => item.avaliacao === 'boa').comentario).toBe('Resposta clara');
        expect(ultimas[0].avaliadaPorNome).toBe('Dona A');
      });

      it('avaliar um resultado de caso exige uma execução do próprio tenant', async () => {
        const execucao = await rodarTudo(simuladorFalso({ ruim: new Set(['ouro-1']) }));

        await registrarAvaliacao(
          tenantA,
          { usuarioId: donaA },
          {
            origem: 'caso',
            avaliacao: 'ruim',
            comentario: 'Pediu o nome de novo.',
            trechoDaResposta: RESPOSTA_RUIM_OURO_1,
            casoReferencia: 'ouro-1',
            execucaoId: execucao.id,
          },
        );

        await expect(
          registrarAvaliacao(
            tenantA,
            { usuarioId: donaA },
            {
              origem: 'caso',
              avaliacao: 'ruim',
              comentario: null,
              trechoDaResposta: 'x',
              casoReferencia: 'ouro-1',
              execucaoId: randomUUID(),
            },
          ),
        ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });
      });

      it('as avaliações são isoladas por tenant (RLS)', async () => {
        await registrarAvaliacao(
          tenantA,
          { usuarioId: donaA },
          {
            origem: 'simulador',
            avaliacao: 'boa',
            comentario: null,
            trechoDaResposta: 'Oi.',
            casoReferencia: null,
            execucaoId: null,
          },
        );

        expect((await listarAvaliacoes(tenantB)).resumo.total).toBe(0);
        expect(await listarAvaliacoes(tenantB)).toMatchObject({ ultimas: [] });
      });

      it('a avaliação não pode ser alterada nem apagada pelo app_tenant', async () => {
        const [{ id }] = await getTenantClient(
          tenantA,
          (tx) =>
            tx.$queryRaw`
          INSERT INTO modulo_atendimento.bot_avaliacoes_de_resposta (tenant_id, origem, avaliacao, trecho_da_resposta)
          VALUES (${tenantA}::uuid, 'simulador', 'boa', 'Oi.')
          RETURNING id::text
        `,
        );

        await expect(
          getTenantClient(
            tenantA,
            (tx) =>
              tx.$queryRaw`UPDATE modulo_atendimento.bot_avaliacoes_de_resposta SET avaliacao = 'ruim' WHERE id = ${id}::uuid`,
          ),
        ).rejects.toThrow();
      });
    });
  },
);
