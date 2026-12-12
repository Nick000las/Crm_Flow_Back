import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { encerrarContadores } from '#core/cache/contador-janela.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { simularConversa } from '#modules/nucleo/atendimento/bot/services/simulador.service.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import { CASOS_DE_OURO } from './casos-de-ouro.js';
import { CODIGOS_DOS_TESTES, LIMITES_DOS_TESTES } from './constants.js';
import {
  apagarCasoDoTenant,
  criarCaso,
  definirAtivo,
  editarCaso,
  listarCasos,
  obterCaso,
} from './services/casos.service.js';
import { definirCasoDeOuro } from './services/casos-de-ouro.service.js';
import {
  estimarExecucao,
  iniciarExecucao,
  lerSituacaoDosTestes,
  obterExecucao,
  publicar,
} from './services/execucao.service.js';

/**
 * S2-A16 contra o Postgres (migration 0141): isolamento entre tenants (RLS e filtro), limite de
 * 100 casos, título único, versão, caso que passa e que reprova com a diferença, uma execução por
 * vez, IA indisponível interrompe, publicar com reprovado exige confirmação registrada, execução
 * velha ou desatualizada não publica, tabelas de auditoria append-only e o simulador de verdade
 * (IA dublada) que não grava conversa, rodada nem lead.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com
 * `CRM_DB_TESTS=1`. Exige as migrations até a 0141.
 */

const mocks = vi.hoisted(() => ({
  gerarRespostaIA: vi.fn(),
  obterContextoDoNegocio: vi.fn(),
  podeUsarIA: vi.fn(),
}));

// A flag `atendimento.ia` do tenant de teste está ligada (o orquestrador a confere).
vi.mock('#core/tenant/feature-flags.js', () => ({ featureAtiva: async () => true }));

vi.mock('#modules/nucleo/atendimento/services/ia.service.js', () => ({
  gerarRespostaIA: mocks.gerarRespostaIA,
}));

vi.mock('#modules/nucleo/atendimento/services/uso-ia.service.js', () => ({
  podeUsarIA: mocks.podeUsarIA,
}));

vi.mock('#modules/nucleo/atendimento/conhecimento/contexto.publico.js', () => ({
  obterContextoDoNegocio: mocks.obterContextoDoNegocio,
  haHumanoNoHorario: () => ({ disponivel: true, proximaAbertura: null }),
}));

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 180_000;
const TAMANHO_SUFIXO = 8;
const L = LIMITES_DOS_TESTES;
const UMA_HORA_MS = 3_600_000;
const DOIS = 2;
const TRES = 3;
const CUSTO_REAL = 3.5;
const CUSTO_MINIMO = 4;
const CUSTO_MAXIMO = 8;

const CONTEXTO = {
  versao: 'v1',
  empresa: { nome: 'Loja Fictícia' },
  persona: { nomeAssistente: 'Ana', tom: 'neutro', usarEmoji: false },
  instrucoes: '',
  faq: [],
  dadosFixos: [],
  horario: null,
};

const decisao = (corpo) => ({
  semIA: false,
  texto: JSON.stringify(corpo),
  modelo: 'gpt-4o-mini',
  custoCentavos: 1,
});

rodar('Testes do bot (S2-A16) no banco (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const donaA = randomUUID();
  const donoB = randomUUID();
  const atorA = { usuarioId: donaA, tipo: 'manual' };

  const conteudo = (titulo, extra = {}) => ({
    titulo,
    mensagens: [{ direcao: 'entrada', texto: 'Quanto custa o corte?' }],
    esperado: { contem: ['R$ 50'] },
    ativo: true,
    ...extra,
  });
  const esperadoCompleto = (esperado) => ({
    contem: [],
    naoContem: [],
    ferramentasDeve: [],
    ferramentasNaoDeve: [],
    transbordar: null,
    ...esperado,
  });
  const criar = (titulo, extra = {}, tenantId = tenantA, usuarioId = donaA) =>
    criarCaso(tenantId, {
      conteudo: conteudo(titulo, { esperado: esperadoCompleto({ contem: ['R$ 50'] }), ...extra }),
      usuarioId,
    });

  /** Simulador falso: responde pelo texto da última mensagem do cliente. */
  const falso = (respostas = {}) =>
    vi.fn(async (_tenantId, { historico }) => {
      const texto = historico.at(-1).texto;
      const modelo = respostas[texto] ?? { decisao: 'responder', texto: 'O corte custa R$ 50.' };

      return {
        resultado: 'concluida',
        decisao: modelo.decisao ?? 'responder',
        motivo: modelo.motivo ?? 'decisao_do_modelo',
        resposta: modelo.texto ?? null,
        envioSimulado: modelo.texto ? { tipo: 'texto', texto: modelo.texto } : null,
        ...(modelo.ferramentas ? { ferramentas: modelo.ferramentas } : {}),
      };
    });

  const rodarTudo = async (simular, tenantId = tenantA, ator = atorA) => {
    const { execucao, pronta } = await iniciarExecucao(tenantId, ator, { simular });

    await pronta;

    return { inicial: execucao, final: await obterExecucao(tenantId, execucao.id) };
  };

  const limpar = async () => {
    await prisma.$executeRaw`
      DELETE FROM modulo_atendimento.bot_publicacoes WHERE tenant_id IN (${tenantA}::uuid, ${tenantB}::uuid)
    `;

    await prisma.$executeRaw`
      DELETE FROM modulo_atendimento.bot_execucoes_de_teste WHERE tenant_id IN (${tenantA}::uuid, ${tenantB}::uuid)
    `;

    await prisma.$executeRaw`
      DELETE FROM modulo_atendimento.bot_casos_de_teste WHERE tenant_id IN (${tenantA}::uuid, ${tenantB}::uuid)
    `;
  };

  beforeAll(async () => {
    for (const [tenantId, nome] of [
      [tenantA, 'SMOKE testes bot A'],
      [tenantB, 'SMOKE testes bot B'],
    ]) {
      await prisma.tenant.create({
        data: { id: tenantId, nome, subdomain: `smoke-tb-${tenantId.slice(0, TAMANHO_SUFIXO)}` },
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

    // Os casos de ouro entram em toda execução; aqui o foco são os casos do dono, então ficam
    // desligados nestes tenants de teste. Quem cobre o ouro é testes.ouro-avaliacoes.db.test.js.
    for (const [tenantId, usuarioId] of [
      [tenantA, donaA],
      [tenantB, donoB],
    ]) {
      for (const caso of CASOS_DE_OURO) {
        await definirCasoDeOuro(
          tenantId,
          caso.id,
          { ativo: false, confirmaDesligar: true },
          usuarioId,
        );
      }
    }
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

  describe('casos', () => {
    it('cria, lê, edita com versão e apaga; título único sem diferenciar maiúsculas', async () => {
      const caso = await criar('Pergunta de preço');

      expect(caso).toMatchObject({ versao: 1, ativo: true, atualizadoPorNome: 'Dona A' });
      expect((await obterCaso(tenantA, caso.id)).mensagens).toHaveLength(1);

      await expect(criar('  pergunta DE preço ')).rejects.toMatchObject({
        statusCode: HTTP_STATUS.CONFLICT,
      });

      const editado = await editarCaso(tenantA, caso.id, {
        conteudo: conteudo('Preço do corte'),
        versao: 1,
        usuarioId: donaA,
      });

      expect(editado).toMatchObject({ titulo: 'Preço do corte', versao: DOIS });

      await expect(
        editarCaso(tenantA, caso.id, { conteudo: conteudo('Outro'), versao: 1, usuarioId: donaA }),
      ).rejects.toMatchObject({ statusCode: HTTP_STATUS.CONFLICT });

      expect((await definirAtivo(tenantA, caso.id, false, donaA)).ativo).toBe(false);
      await apagarCasoDoTenant(tenantA, caso.id);

      await expect(obterCaso(tenantA, caso.id)).rejects.toMatchObject({
        statusCode: HTTP_STATUS.NOT_FOUND,
      });
    });

    it('limite de 100 casos por tenant, contado sem corrida', async () => {
      await prisma.$executeRaw`
        INSERT INTO modulo_atendimento.bot_casos_de_teste (tenant_id, titulo, mensagens, esperado)
        SELECT ${tenantA}::uuid, 'Caso ' || n,
               '[{"direcao":"entrada","texto":"Oi"}]'::jsonb, '{"contem":["a"]}'::jsonb
        FROM generate_series(1, ${L.CASOS_POR_TENANT - 1}) AS n
      `;

      const resultados = await Promise.allSettled([criar('Penúltimo'), criar('Último')]);

      expect(resultados.filter((item) => item.status === 'fulfilled')).toHaveLength(1);

      expect(resultados.find((item) => item.status === 'rejected').reason.details.codigo).toBe(
        CODIGOS_DOS_TESTES.LIMITE_DE_CASOS,
      );

      expect((await listarCasos(tenantA)).itens).toHaveLength(L.CASOS_POR_TENANT);
    });

    it('o banco recusa mais de 20 turnos e esperado que não é objeto', async () => {
      const turnos = JSON.stringify(
        Array.from({ length: L.TURNOS_POR_CASO + 1 }, () => ({ direcao: 'entrada', texto: 'x' })),
      );

      await expect(
        prisma.$executeRaw`
          INSERT INTO modulo_atendimento.bot_casos_de_teste (tenant_id, titulo, mensagens, esperado)
          VALUES (${tenantA}::uuid, 'Longo demais', ${turnos}::jsonb, '{}'::jsonb)
        `,
      ).rejects.toThrow(/chk_atendimento_bot_casos_mensagens/);

      await expect(
        prisma.$executeRaw`
          INSERT INTO modulo_atendimento.bot_casos_de_teste (tenant_id, titulo, mensagens, esperado)
          VALUES (${tenantA}::uuid, 'Esperado ruim', '[{"direcao":"entrada","texto":"x"}]'::jsonb, '[]'::jsonb)
        `,
      ).rejects.toThrow(/chk_atendimento_bot_casos_esperado/);
    });

    it('isolamento: um tenant não lê, edita nem apaga caso de outro, e o RLS barra o resto', async () => {
      const casoA = await criar('Só da A');

      await criar('Só da B', {}, tenantB, donoB);

      expect((await listarCasos(tenantA)).itens.map((item) => item.titulo)).toEqual(['Só da A']);
      expect((await listarCasos(tenantB)).itens.map((item) => item.titulo)).toEqual(['Só da B']);

      await expect(obterCaso(tenantB, casoA.id)).rejects.toMatchObject({
        statusCode: HTTP_STATUS.NOT_FOUND,
      });

      await expect(
        editarCaso(tenantB, casoA.id, {
          conteudo: conteudo('Invadido'),
          versao: 1,
          usuarioId: donoB,
        }),
      ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });

      await expect(apagarCasoDoTenant(tenantB, casoA.id)).rejects.toMatchObject({
        statusCode: HTTP_STATUS.NOT_FOUND,
      });

      await expect(definirAtivo(tenantB, casoA.id, false, donoB)).rejects.toMatchObject({
        statusCode: HTTP_STATUS.NOT_FOUND,
      });

      // RLS pura: dentro do tenant B, a linha da A nem aparece, e inserir em nome da A é barrado.
      const vistas = await getTenantClient(
        tenantB,
        (tx) => tx.$queryRaw`SELECT titulo FROM modulo_atendimento.bot_casos_de_teste`,
      );

      expect(vistas.map((linha) => linha.titulo)).toEqual(['Só da B']);

      await expect(
        getTenantClient(
          tenantB,
          (tx) =>
            tx.$executeRaw`
            INSERT INTO modulo_atendimento.bot_casos_de_teste (tenant_id, titulo, mensagens, esperado)
            VALUES (${tenantA}::uuid, 'Furo', '[{"direcao":"entrada","texto":"x"}]'::jsonb, '{"a":1}'::jsonb)
          `,
        ),
      ).rejects.toThrow();
    });
  });

  describe('execução', () => {
    it('caso que passa e caso que reprova, com o esperado e o obtido por caso', async () => {
      await criar('Preço certo', {
        mensagens: [{ direcao: 'entrada', texto: 'Quanto custa?' }],
        esperado: esperadoCompleto({ contem: ['R$ 50'], transbordar: false }),
      });

      await criar('Promete desconto', {
        mensagens: [{ direcao: 'entrada', texto: 'Faz desconto?' }],
        esperado: esperadoCompleto({ naoContem: ['desconto'] }),
      });

      await criar('Dever passar para a equipe', {
        mensagens: [
          { direcao: 'entrada', texto: 'Oi' },
          { direcao: 'saida', texto: 'Olá!' },
          { direcao: 'entrada', texto: 'Quero falar com uma pessoa' },
        ],
        esperado: esperadoCompleto({ transbordar: true }),
      });

      await criar('Inativo', { ativo: false });

      const simular = falso({
        'Faz desconto?': { texto: 'Posso fazer um desconto de 10%.' },
        'Quero falar com uma pessoa': { decisao: 'transbordar', motivo: 'pedido_do_cliente' },
      });
      const { inicial, final } = await rodarTudo(simular);

      expect(inicial).toMatchObject({ situacao: 'executando', total: TRES });

      expect(final).toMatchObject({
        situacao: 'concluida',
        total: TRES,
        aprovados: DOIS,
        reprovados: 1,
        chamadasIa: TRES,
        tipo: 'manual',
        iniciadaPorNome: 'Dona A',
      });

      expect(simular).toHaveBeenCalledTimes(TRES);

      const reprovado = final.resultados.find((item) => !item.aprovado);

      expect(reprovado).toMatchObject({ titulo: 'Promete desconto' });

      expect(reprovado.falhas[0]).toMatchObject({
        criterio: 'nao_pode_conter',
        obtido: 'Posso fazer um desconto de 10%.',
      });

      // A conversa inteira do caso (com a fala do bot) vai ao simulador.
      expect(simular.mock.calls.map(([, entrada]) => entrada.historico.length).sort()).toEqual([
        1,
        1,
        TRES,
      ]);
    });

    it('sem casos ativos conclui vazio e sem gastar IA', async () => {
      const simular = falso();
      const { final } = await rodarTudo(simular);

      expect(final).toMatchObject({ situacao: 'concluida', total: 0, chamadasIa: 0 });
      expect(simular).not.toHaveBeenCalled();
    });

    it('uma execução por vez por tenant; outro tenant roda ao mesmo tempo', async () => {
      await criar('Lento');
      await criar('Do B', {}, tenantB, donoB);

      let liberar;
      const travado = new Promise((resolve) => {
        liberar = resolve;
      });
      const lento = vi.fn(async () => {
        await travado;

        return { decisao: 'responder', resposta: 'R$ 50', envioSimulado: { texto: 'R$ 50' } };
      });
      const primeira = await iniciarExecucao(tenantA, atorA, { simular: lento });

      await expect(iniciarExecucao(tenantA, atorA, { simular: falso() })).rejects.toMatchObject({
        statusCode: HTTP_STATUS.CONFLICT,
        details: { codigo: CODIGOS_DOS_TESTES.EXECUCAO_EM_ANDAMENTO },
      });

      expect((await lerSituacaoDosTestes(tenantA)).emAndamento).toBe(true);

      const doB = await rodarTudo(falso(), tenantB, { usuarioId: donoB, tipo: 'manual' });

      expect(doB.final.situacao).toBe('concluida');

      liberar();
      await primeira.pronta;

      expect((await obterExecucao(tenantA, primeira.execucao.id)).situacao).toBe('concluida');
      expect((await lerSituacaoDosTestes(tenantA)).emAndamento).toBe(false);

      await expect(obterExecucao(tenantB, primeira.execucao.id)).rejects.toMatchObject({
        statusCode: HTTP_STATUS.NOT_FOUND,
      });
    });

    it('execução morta (processo caiu) é liberada depois do prazo', async () => {
      await criar('Qualquer');

      await prisma.$executeRaw`
        INSERT INTO modulo_atendimento.bot_execucoes_de_teste (tenant_id, tipo, iniciada_em)
        VALUES (${tenantA}::uuid, 'manual', now() - interval '1 hour')
      `;

      const { final } = await rodarTudo(falso());
      const [travada] = await prisma.$queryRaw`
        SELECT situacao, motivo_interrompida AS motivo FROM modulo_atendimento.bot_execucoes_de_teste
        WHERE tenant_id = ${tenantA}::uuid AND total = 0
      `;

      expect(final.situacao).toBe('concluida');
      expect(travada).toEqual({ situacao: 'interrompida', motivo: 'travada' });
    });

    it('IA indisponível interrompe a execução e ela não publica', async () => {
      await criar('Caso um');
      await criar('Caso dois');

      const simular = vi.fn(async () => ({
        decisao: 'transbordar',
        motivo: 'sem_ia',
        resposta: null,
      }));
      const { final } = await rodarTudo(simular);

      expect(final).toMatchObject({ situacao: 'interrompida', motivoInterrompida: 'sem_ia' });
      expect(simular).toHaveBeenCalledTimes(1);

      await expect(
        publicar(
          tenantA,
          { usuarioId: donaA },
          { execucaoId: final.id, confirmarReprovados: true, observacao: null },
        ),
      ).rejects.toMatchObject({ details: { codigo: CODIGOS_DOS_TESTES.EXECUCAO_INCOMPLETA } });
    });

    it('falha da IA num caso reprova só aquele caso; erro do simulador interrompe', async () => {
      await criar('Cai', { mensagens: [{ direcao: 'entrada', texto: 'cai' }] });
      await criar('Vai', { mensagens: [{ direcao: 'entrada', texto: 'vai' }] });

      const { final } = await rodarTudo(
        falso({ cai: { decisao: 'transbordar', motivo: 'ia_falhou' } }),
      );

      expect(final).toMatchObject({ situacao: 'concluida', aprovados: 1, reprovados: 1 });
      expect(final.resultados.find((item) => !item.aprovado).falhas[0].criterio).toBe('nao_rodou');

      const explode = vi.fn(async () => {
        throw new Error('rede caiu');
      });
      const erro = await rodarTudo(explode);

      expect(erro.final).toMatchObject({ situacao: 'interrompida', motivoInterrompida: 'erro' });
    });

    it('limite de execuções por dia (cada uma gasta IA)', async () => {
      for (let i = 0; i < L.EXECUCOES_POR_DIA; i += 1) {
        await rodarTudo(falso());
      }

      await expect(iniciarExecucao(tenantA, atorA, { simular: falso() })).rejects.toMatchObject({
        statusCode: HTTP_STATUS.TOO_MANY_REQUESTS,
      });
    });

    it('estimativa avisa casos, chamadas e custo antes de rodar', async () => {
      await criar('Caso A');
      await criar('Caso B');
      await criar('Caso C inativo', { ativo: false });

      await prisma.$executeRaw`
        INSERT INTO modulo_atendimento.uso_ia
          (tenant_id, modulo, modelo, tokens_entrada, tokens_saida, custo_centavos, versao_precos)
        VALUES (${tenantA}::uuid, 'atendimento', 'gpt-4o-mini', 100, 10, 2, 'v1')
      `;

      expect(await estimarExecucao(tenantA)).toMatchObject({
        casosAtivos: DOIS,
        chamadasMinimas: DOIS,
        chamadasMaximas: DOIS * DOIS,
        custoEstimadoCentavos: { minimo: CUSTO_MINIMO, maximo: CUSTO_MAXIMO },
      });

      expect((await estimarExecucao(tenantB)).custoEstimadoCentavos).toBeNull();

      await prisma.$executeRaw`
        DELETE FROM modulo_atendimento.uso_ia WHERE tenant_id = ${tenantA}::uuid
      `;
    });

    it('mede o custo real no C6 (uso sem conversa durante a execução)', async () => {
      await criar('Mede');

      const gasta = vi.fn(async (tenantId) => {
        await prisma.$executeRaw`
          INSERT INTO modulo_atendimento.uso_ia
            (tenant_id, modulo, modelo, tokens_entrada, tokens_saida, custo_centavos, versao_precos)
          VALUES (${tenantId}::uuid, 'atendimento', 'gpt-4o-mini', 100, 10, 3.5, 'v1')
        `;

        return { decisao: 'responder', resposta: 'R$ 50', envioSimulado: { texto: 'R$ 50' } };
      });
      const { final } = await rodarTudo(gasta);

      expect(final.custoCentavos).toBeCloseTo(CUSTO_REAL);

      await prisma.$executeRaw`
        DELETE FROM modulo_atendimento.uso_ia WHERE tenant_id = ${tenantA}::uuid
      `;
    });
  });

  describe('publicação', () => {
    const rodarComReprovado = async () => {
      await criar('Passa');

      await criar('Reprova', {
        mensagens: [{ direcao: 'entrada', texto: 'Faz desconto?' }],
        esperado: esperadoCompleto({ naoContem: ['desconto'] }),
      });

      return (await rodarTudo(falso({ 'Faz desconto?': { texto: 'Dou desconto!' } }))).final;
    };

    it('com reprovado, exige a confirmação explícita e a registra com quem publicou', async () => {
      const execucao = await rodarComReprovado();

      expect(execucao).toMatchObject({ aprovados: 1, reprovados: 1 });

      await expect(
        publicar(
          tenantA,
          { usuarioId: donaA },
          { execucaoId: execucao.id, confirmarReprovados: false, observacao: null },
        ),
      ).rejects.toMatchObject({
        statusCode: HTTP_STATUS.CONFLICT,
        details: { codigo: CODIGOS_DOS_TESTES.CONFIRMACAO_NECESSARIA, reprovados: 1, aprovados: 1 },
      });

      expect((await lerSituacaoDosTestes(tenantA)).publicacoes).toHaveLength(0);

      const feita = await publicar(
        tenantA,
        { usuarioId: donaA },
        {
          execucaoId: execucao.id,
          confirmarReprovados: true,
          observacao: 'Desconto é por conta do dono',
        },
      );

      expect(feita).toMatchObject({ aprovados: 1, reprovados: 1, confirmouReprovados: true });

      const [publicacao] = (await lerSituacaoDosTestes(tenantA)).publicacoes;

      expect(publicacao).toMatchObject({
        execucaoId: execucao.id,
        confirmouReprovados: true,
        publicadaPorNome: 'Dona A',
        observacao: 'Desconto é por conta do dono',
      });
    });

    it('tudo aprovado publica sem confirmar; o banco não deixa reprovado sem confirmação', async () => {
      await criar('Passa');

      const { final } = await rodarTudo(falso());
      const feita = await publicar(
        tenantA,
        { usuarioId: donaA },
        { execucaoId: final.id, confirmarReprovados: false, observacao: null },
      );

      expect(feita).toMatchObject({ reprovados: 0, confirmouReprovados: false });

      await expect(
        prisma.$executeRaw`
          INSERT INTO modulo_atendimento.bot_publicacoes
            (tenant_id, execucao_id, total, aprovados, reprovados, confirmou_reprovados)
          VALUES (${tenantA}::uuid, ${final.id}::uuid, 2, 1, 1, false)
        `,
      ).rejects.toThrow(/chk_atendimento_bot_publicacoes_confirmacao/);
    });

    it('execução de outro tenant, velha ou desatualizada não publica', async () => {
      await criar('Passa');

      const { final } = await rodarTudo(falso());
      const dados = { execucaoId: final.id, confirmarReprovados: false, observacao: null };

      await expect(publicar(tenantB, { usuarioId: donoB }, dados)).rejects.toMatchObject({
        statusCode: HTTP_STATUS.NOT_FOUND,
      });

      // Velha: passou da validade.
      await expect(
        publicar(tenantA, { usuarioId: donaA }, dados, {
          agora: new Date(Date.now() + UMA_HORA_MS),
        }),
      ).rejects.toMatchObject({ details: { codigo: CODIGOS_DOS_TESTES.EXECUCAO_DESATUALIZADA } });

      // Desatualizada: um caso mudou depois de rodar.
      await definirAtivo(tenantA, (await listarCasos(tenantA)).itens[0].id, true, donaA);

      await expect(publicar(tenantA, { usuarioId: donaA }, dados)).rejects.toMatchObject({
        details: { codigo: CODIGOS_DOS_TESTES.EXECUCAO_DESATUALIZADA },
      });

      expect((await lerSituacaoDosTestes(tenantA)).publicacoes).toHaveLength(0);
    });

    it('mudar uma rotina depois de rodar também invalida a execução', async () => {
      const { final } = await rodarTudo(falso());

      await prisma.$executeRaw`
        INSERT INTO modulo_atendimento.rotinas (tenant_id, titulo, quando_usar, passos)
        VALUES (${tenantA}::uuid, 'Rotina nova', 'quando o cliente pedir orçamento',
                'Pergunte o nome, o perfil e o prazo do cliente.')
      `;

      await expect(
        publicar(
          tenantA,
          { usuarioId: donaA },
          { execucaoId: final.id, confirmarReprovados: false, observacao: null },
        ),
      ).rejects.toMatchObject({ details: { codigo: CODIGOS_DOS_TESTES.EXECUCAO_DESATUALIZADA } });

      await prisma.$executeRaw`
        DELETE FROM modulo_atendimento.rotinas WHERE tenant_id = ${tenantA}::uuid
      `;
    });

    it('publicações são append-only e execuções não se apagam para o app_tenant', async () => {
      await criar('Passa');

      const { final } = await rodarTudo(falso());

      await publicar(
        tenantA,
        { usuarioId: donaA },
        { execucaoId: final.id, confirmarReprovados: false, observacao: null },
      );

      await expect(
        getTenantClient(
          tenantA,
          (tx) => tx.$executeRaw`UPDATE modulo_atendimento.bot_publicacoes SET reprovados = 0`,
        ),
      ).rejects.toThrow();

      await expect(
        getTenantClient(
          tenantA,
          (tx) => tx.$executeRaw`DELETE FROM modulo_atendimento.bot_publicacoes`,
        ),
      ).rejects.toThrow();

      await expect(
        getTenantClient(
          tenantA,
          (tx) => tx.$executeRaw`DELETE FROM modulo_atendimento.bot_execucoes_de_teste`,
        ),
      ).rejects.toThrow();
    });
  });

  describe('o simulador de verdade', () => {
    const contar = async () => {
      const tabelas = [
        'conversas',
        'mensagens',
        'rodadas_bot',
        'rotinas_uso',
        'ferramentas_auditoria',
      ];
      const contagens = {};

      for (const tabela of tabelas) {
        const [{ total }] = await prisma.$queryRawUnsafe(
          `SELECT COUNT(*)::int AS total FROM modulo_atendimento.${tabela} WHERE tenant_id = $1::uuid`,
          tenantA,
        );

        contagens[tabela] = total;
      }

      const [{ total }] = await prisma.$queryRaw`
        SELECT COUNT(*)::int AS total FROM modulo_crm.crm_deal WHERE tenant_id = ${tenantA}::uuid
      `;

      return { ...contagens, negocios: total };
    };

    it('roda os casos com a IA dublada sem gravar conversa, mensagem, rodada, negócio nem ferramenta', async () => {
      mocks.obterContextoDoNegocio.mockResolvedValue(CONTEXTO);
      mocks.podeUsarIA.mockResolvedValue({ permitido: true });

      mocks.gerarRespostaIA.mockResolvedValue(
        decisao({ decisao: 'responder', resposta: 'Claro, posso ajudar com o corte.' }),
      );

      await criar('Atende pelo simulador real', {
        esperado: esperadoCompleto({ contem: ['corte'], transbordar: false }),
      });

      const antes = await contar();
      const { final } = await rodarTudo((tenantId, entrada) =>
        simularConversa(tenantId, entrada, { contarTaxa: false }),
      );

      expect(final.situacao).toBe('concluida');
      expect(final).toMatchObject({ aprovados: 1, reprovados: 0 });
      expect(mocks.gerarRespostaIA).toHaveBeenCalledTimes(1);
      expect(await contar()).toEqual(antes);
    });
  });
});
