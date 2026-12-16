import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { MODULES } from '#api/modules.js';
import { encerrarContadores } from '#core/cache/contador-janela.js';
import { salvarConfiguracao } from '#core/configuracao-tenant/configuracao-tenant.service.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { registrarModulos } from '#core/registry/modules.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import { definirBotGeral, obterConfiguracaoDoBot } from '../configuracao/services/bot.service.js';
import { gravarAutonomiaDoTenant } from '../ferramentas/adapters/ferramentas.repository.js';
import { definirModoObservacao } from '../ferramentas/services/configuracao.service.js';
import { CHAVE_DOS_GATILHOS_DE_ETAPA } from '../gatilhos-de-etapa/constants.js';
import { CASOS_DE_OURO } from './casos-de-ouro.js';
import { CODIGOS_DA_CONFERENCIA } from './conferencia/constants.js';
import { definirCasoDeOuro } from './services/casos-de-ouro.service.js';
import { conferirTenant } from './services/conferencia.service.js';
import { iniciarExecucao, obterExecucao, publicar } from './services/execucao.service.js';

/**
 * S2-AJ10 contra o Postgres (migration 0175): a conferência lê a configuração REAL do tenant,
 * isola um tenant do outro, o Publicar recusa bloqueio e exige a confirmação dos avisos, e o
 * resumo fica na publicação (com os CHECKs do banco). Ligar o bot passa pela mesma conferência
 * (bloqueio recusa; desligar sempre passa). Simulador FALSO (nenhuma rede). Grava
 * tenants SMOKE e os apaga: só roda com `CRM_DB_TESTS=1`.
 */

vi.mock('#core/tenant/feature-flags.js', async (importarOriginal) => ({
  ...(await importarOriginal()),
  featureAtiva: async () => true,
}));

/** O CRM de mentira: só as etapas que o teste quer ver (por tenant). */
const funisDoTenant = new Map();

vi.mock('#core/registry/modules.js', async (importarOriginal) => ({
  ...(await importarOriginal()),
  obterApiPublica: () => ({
    listarEtapasDosFunis: async (tenantId) => ({ funis: funisDoTenant.get(tenantId) ?? [] }),
  }),
}));

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 180_000;
const TAMANHO_SUFIXO = 8;
const DOIS_AVISOS = 2;

const simuladorFalso = () =>
  vi.fn(async () => ({
    resultado: 'concluida',
    decisao: 'responder',
    motivo: 'decisao_do_modelo',
    resposta: 'Claro! Posso ajudar com o que precisar?',
    envioSimulado: { tipo: 'texto', texto: 'Claro! Posso ajudar com o que precisar?' },
    ferramentas: [],
  }));

rodar(
  'Conferência da configuração (S2-AJ10) no banco (CRM_DB_TESTS=1)',
  { timeout: TIMEOUT_MS },
  () => {
    const prisma = getAdminClient();
    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const donaA = randomUUID();
    const donoB = randomUUID();
    const pipelineA = randomUUID();
    const atorA = { tenantId: tenantA, usuarioId: donaA, papel: ROLES.DONO, origem: 'usuario' };
    const ator = { usuarioId: donaA, tipo: 'publicacao' };

    const limpar = async () => {
      for (const tabela of [
        'config_bot',
        'bot_publicacoes',
        'bot_execucoes_de_teste',
        'bot_casos_de_ouro_do_tenant',
        'bot_casos_de_teste',
        'rotinas',
        'ferramentas_config_historico',
        'ferramentas_config',
      ]) {
        await prisma.$executeRawUnsafe(
          `DELETE FROM modulo_atendimento.${tabela} WHERE tenant_id IN ($1::uuid, $2::uuid)`,
          tenantA,
          tenantB,
        );
      }

      for (const tabela of ['configuracao_tenant_versao', 'configuracao_tenant']) {
        await prisma.$executeRawUnsafe(
          `DELETE FROM public.${tabela} WHERE tenant_id IN ($1::uuid, $2::uuid)`,
          tenantA,
          tenantB,
        );
      }
    };

    /** A leitura da configuração é cacheada: gravar de novo derruba o cache das chaves do teste. */
    const zerarConfiguracao = async () => {
      for (const [tenantId, usuarioId] of [
        [tenantA, donaA],
        [tenantB, donoB],
      ]) {
        const ator = { tenantId, usuarioId, papel: ROLES.DONO, origem: 'usuario' };

        await salvarConfiguracao(
          tenantId,
          'atendimento.bot.modo_observacao',
          { ligado: false },
          ator,
        );

        await salvarConfiguracao(tenantId, CHAVE_DOS_GATILHOS_DE_ETAPA, { etapas: [] }, ator);
      }
    };

    const novaRotina = (tenantId, titulo, extra = {}) =>
      prisma.$queryRaw`
      INSERT INTO modulo_atendimento.rotinas
        (tenant_id, titulo, quando_usar, passos, ativa, ao_terminar, ferramentas)
      VALUES (${tenantId}::uuid, ${titulo}, ${extra.quandoUsar ?? `quando o cliente falar de ${titulo}`},
              'Pergunte o que o cliente precisa e explique o próximo passo com calma.',
              ${extra.ativa ?? true}, ${extra.aoTerminar ?? 'voltar_ao_fluxo'},
              ${JSON.stringify(extra.ferramentas ?? [])}::jsonb)
      RETURNING id::text`;

    // Aqui o foco é a conferência: os casos de ouro (que o simulador falso não passa) ficam
    // desligados, porque caso reprovado barra publicar de vez (S2-AJ11).
    const publicarComCasos = async (dados) => {
      for (const caso of CASOS_DE_OURO) {
        await definirCasoDeOuro(tenantA, caso.id, { ativo: false, confirmaDesligar: true }, donaA);
      }

      const { execucao, pronta } = await iniciarExecucao(tenantA, ator, {
        simular: simuladorFalso(),
      });

      await pronta;

      return publicar(
        tenantA,
        { usuarioId: donaA },
        {
          execucaoId: (await obterExecucao(tenantA, execucao.id)).id,
          observacao: null,
          ...dados,
        },
      );
    };

    const publicacoesDoA = () =>
      prisma.$queryRaw`
      SELECT conferencia, confirmou_avisos AS "confirmouAvisos"
      FROM modulo_atendimento.bot_publicacoes WHERE tenant_id = ${tenantA}::uuid`;

    beforeAll(async () => {
      registrarModulos(MODULES);

      for (const [tenantId, nome] of [
        [tenantA, 'SMOKE conf A'],
        [tenantB, 'SMOKE conf B'],
      ]) {
        await prisma.tenant.create({
          data: {
            id: tenantId,
            nome,
            subdomain: `smoke-conf-${tenantId.slice(0, TAMANHO_SUFIXO)}`,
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
      funisDoTenant.clear();
      await limpar();
      await zerarConfiguracao();
      await encerrarContadores();
    });

    afterAll(async () => {
      await limpar();
      await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
      await encerrarContadores();
    });

    it('tenant sem configuração não tem inconsistência', async () => {
      expect(await conferirTenant(tenantA)).toMatchObject({
        tudoCerto: true,
        bloqueios: 0,
        avisos: 0,
      });
    });

    it('lê a configuração real do tenant e não vaza para o outro', async () => {
      await novaRotina(tenantA, 'Agendar visita', {
        ferramentas: [{ nome: 'agendar_horario', autonomia: 'sombra' }],
      });

      await definirModoObservacao(atorA, { ligado: true });

      const doA = await conferirTenant(tenantA);

      expect(doA.inconsistencias.map((item) => item.regra)).toEqual([
        'rotina_usa_ferramenta_desligada',
        'modo_observacao_ligado',
      ]);

      expect(doA.inconsistencias[0].onde).toMatchObject({
        tela: 'rotinas',
        itemNome: 'Agendar visita',
      });

      expect(await conferirTenant(tenantB)).toMatchObject({ tudoCerto: true });
    });

    it('liberar a ação (e o módulo estar ativo) resolve o bloqueio', async () => {
      await novaRotina(tenantA, 'Agendar visita', {
        ferramentas: [{ nome: 'agendar_horario', autonomia: 'sombra' }],
      });

      expect((await conferirTenant(tenantA)).bloqueios).toBe(1);

      await gravarAutonomiaDoTenant(tenantA, {
        ferramenta: 'agendar_horario',
        autonomia: 'sombra',
        usuarioId: donaA,
      });

      // O módulo agenda não está contratado neste tenant: o bloqueio vira "sem módulo".
      expect((await conferirTenant(tenantA)).inconsistencias.map((item) => item.regra)).toEqual([
        'rotina_usa_acao_sem_modulo',
      ]);
    });

    it('etapas e rotina preferida lidas da chave por tenant', async () => {
      funisDoTenant.set(tenantA, [
        { id: pipelineA, nome: 'Vendas', etapas: [{ chave: 'fechado', nome: 'Fechado' }] },
      ]);

      const inativa = (await novaRotina(tenantA, 'Proposta', { ativa: false }))[0].id;

      await salvarConfiguracao(
        tenantA,
        CHAVE_DOS_GATILHOS_DE_ETAPA,
        {
          etapas: [{ pipelineId: pipelineA, etapa: 'fechado', pararBot: true, rotinaId: inativa }],
        },
        atorA,
      );

      const regras = (await conferirTenant(tenantA)).inconsistencias.map((item) => item.regra);

      expect(regras).toEqual(
        expect.arrayContaining([
          'etapa_com_rotina_preferida_indisponivel',
          'etapa_para_bot_sem_quem_assuma',
        ]),
      );

      expect(await conferirTenant(tenantB)).toMatchObject({ tudoCerto: true });
    });

    it('publicar com bloqueio é recusado e nada é gravado', async () => {
      await novaRotina(tenantA, 'Agendar visita', {
        ferramentas: [{ nome: 'agendar_horario', autonomia: 'sombra' }],
      });

      await expect(publicarComCasos({ confirmarAvisos: true })).rejects.toMatchObject({
        statusCode: HTTP_STATUS.CONFLICT,
        details: { codigo: CODIGOS_DA_CONFERENCIA.CONFERENCIA_BLOQUEIA, bloqueios: 1 },
      });

      expect(await publicacoesDoA()).toEqual([]);
    });

    it('publicar com aviso exige "li os avisos" e registra o resumo', async () => {
      await definirModoObservacao(atorA, { ligado: true });

      await expect(publicarComCasos({})).rejects.toMatchObject({
        details: { codigo: CODIGOS_DA_CONFERENCIA.AVISOS_NAO_CONFIRMADOS, avisos: 1 },
      });

      expect(await publicacoesDoA()).toEqual([]);

      const feita = await publicarComCasos({ confirmarAvisos: true });

      expect(feita.conferencia).toEqual({
        bloqueios: 0,
        avisos: 1,
        confirmouAvisos: true,
        regras: ['modo_observacao_ligado'],
      });

      const [linha] = await publicacoesDoA();

      expect(linha).toMatchObject({
        confirmouAvisos: true,
        conferencia: { avisos: 1, bloqueios: 0, regras: ['modo_observacao_ligado'] },
      });
    });

    it('tudo certo publica sem confirmar e grava o resumo zerado', async () => {
      const feita = await publicarComCasos({});

      expect(feita.conferencia).toEqual({
        bloqueios: 0,
        avisos: 0,
        confirmouAvisos: false,
        regras: [],
      });
    });

    it('ligar o bot com bloqueio é recusado (geral) e nada muda; desligar sempre passa', async () => {
      await novaRotina(tenantA, 'Agendar visita', {
        ferramentas: [{ nome: 'agendar_horario', autonomia: 'sombra' }],
      });

      await expect(
        definirBotGeral(tenantA, { ligado: true, usuarioId: donaA }),
      ).rejects.toMatchObject({
        statusCode: HTTP_STATUS.CONFLICT,
        details: {
          codigo: CODIGOS_DA_CONFERENCIA.BOT_NAO_PODE_LIGAR,
          bloqueios: 1,
          inconsistencias: [expect.objectContaining({ regra: 'rotina_usa_ferramenta_desligada' })],
          casosDeOuroReprovados: [],
        },
      });

      expect((await obterConfiguracaoDoBot(tenantA)).ligado).toBe(false);

      await expect(
        definirBotGeral(tenantA, { ligado: false, usuarioId: donaA }),
      ).resolves.toMatchObject({ ligado: false });

      // O outro tenant, sem bloqueio, liga normalmente.
      await expect(
        definirBotGeral(tenantB, { ligado: true, usuarioId: donoB }),
      ).resolves.toMatchObject({ ligado: true });
    });

    it('aviso não barra ligar (a tela pede a leitura)', async () => {
      await definirModoObservacao(atorA, { ligado: true });

      await expect(
        definirBotGeral(tenantA, { ligado: true, usuarioId: donaA }),
      ).resolves.toMatchObject({ ligado: true });
    });

    it('o banco recusa publicação com bloqueio ou com aviso sem confirmação', async () => {
      const { execucao, pronta } = await iniciarExecucao(tenantA, ator, {
        simular: simuladorFalso(),
      });

      await pronta;

      const inserir = (conferencia, confirmou) =>
        prisma.$executeRaw`
        INSERT INTO modulo_atendimento.bot_publicacoes
          (tenant_id, execucao_id, total, aprovados, reprovados, conferencia, confirmou_avisos)
        VALUES (${tenantA}::uuid, ${execucao.id}::uuid, 1, 1, 0, ${JSON.stringify(conferencia)}::jsonb, ${confirmou})`;

      await expect(inserir({ bloqueios: 1, avisos: 0 }, true)).rejects.toThrow(/sem_bloqueio/);

      await expect(inserir({ bloqueios: 0, avisos: DOIS_AVISOS }, false)).rejects.toThrow(
        /avisos_confirmados/,
      );

      await expect(inserir({ bloqueios: 0, avisos: DOIS_AVISOS }, true)).resolves.toBe(1);
    });
  },
);
