import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { MODULES } from '#api/modules.js';
import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { registrarModulos } from '#core/registry/modules.js';
import { invalidarFeatures } from '#core/tenant/feature-flags.js';
import { TenantManagement } from '#core/tenant/management.js';
import { invalidarAcessoModulo } from '#core/tenant/module-access.js';
import { garantirUsuarioBot } from '#core/tenant/usuario-bot.js';
import { definirExpediente } from '#modules/nucleo/agenda/services/expediente.service.js';
import { criarRecurso } from '#modules/nucleo/agenda/services/recursos.service.js';
import { definirRegraPadrao } from '#modules/nucleo/agenda/services/regras.service.js';
import {
  criarServico,
  definirRecursosDoServico,
} from '#modules/nucleo/agenda/services/servicos.service.js';
import { ROLES } from '#shared/constants/index.js';

import { responderMensagem } from '../bot/services/orquestrador.service.js';
import { aprovarChamada } from './services/aprovacao.service.js';
import { definirAutonomiaDaFerramenta } from './services/configuracao.service.js';
import { processarPedidosDaRodada } from './services/executor.service.js';

/**
 * S2-B05 contra o Postgres. (1) A conversa inteira pelo orquestrador de verdade (só a IA e o envio
 * são dublês): oferecer pelo laço de leitura → o cliente escolhe → "posso confirmar?" com a reserva
 * pendente → "sim" → confirmada, em 3 mensagens do cliente; trocas a mais não quebram; decisão 7
 * (a conversa não muda). (2) Pelo motor: duas confirmações simultâneas confirmam UMA vez; pedir
 * para confirmar na mesma rodada da reserva não confirma; pendente vencida não confirma; outra
 * pessoa (outra conversa) não confirma, não remarca nem cancela; isolamento por tenant e a tabela
 * `agendamentos_do_bot` (0153) só de inserção.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com
 * `CRM_DB_TESTS=1`. Exige as migrations 0113 (C13), 0116 a 0118, 0143 e 0144 (agenda) e 0153.
 */

const dubles = vi.hoisted(() => ({ gerarRespostaIA: null, enviarMensagem: null }));

vi.mock('../services/ia.service.js', () => ({
  gerarRespostaIA: (...args) => dubles.gerarRespostaIA(...args),
}));

vi.mock('../envio/services/envio.service.js', () => ({
  enviarMensagem: (...args) => dubles.enviarMensagem(...args),
}));

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const AGENDAR = 'agendar_horario';
const CONSULTAR = 'consultar_disponibilidade';
const CONFIRMAR = 'confirmar_agendamento';
const REMARCAR = 'remarcar_agendamento';
const CANCELAR = 'cancelar_agendamento';
const TELEFONE_MIN = 10_000_000;
const TELEFONE_MAX = 99_999_999;
const LIMITE_ALEATORIO = 1_000_000_000;
const TAMANHO_SUFIXO = 8;
const DURACAO_MIN = 30;
// Segunda (1) a sexta (5).
const DIAS_UTEIS_NA_SEMANA = 5;
const DIAS_UTEIS = Array.from({ length: DIAS_UTEIS_NA_SEMANA }, (_, i) => i + 1);
// Expediente das 9h às 18h, em minutos do dia.
const ABRE_MIN = 540;
const FECHA_MIN = 1080;
const CUSTO = 0.01;
const OFERTAS = 3;
// Chamadas à IA acumuladas: a troca 1 tem o laço (2), a 2 soma 1, e as trocas 3 a 5 somam 1 cada.
const CHAMADAS_NA_TROCA_1 = 2;
const CHAMADAS_ATE_A_TROCA_2 = 3;
const CHAMADAS_NO_FIM = 6;
// Um dia útil bem no futuro (quarta-feira), para o relógio real não atrapalhar.
const DIA = '2030-03-06';

rodar('agendamento pelo bot (S2-B05) no banco', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const dona = randomUUID();
  const donoB = randomUUID();
  let canalA = '';
  let bot = '';

  const conversa = async (tenantId = tenantA, { modoIa = 'autopilot', pessoaId = null } = {}) => {
    const pessoa =
      pessoaId ??
      (
        await prisma.$queryRaw`
          INSERT INTO modulo_crm.leads (tenant_id, nome, telefone)
          VALUES (${tenantId}::uuid, 'Cliente SMOKE', ${`+55119${randomInt(TELEFONE_MIN, TELEFONE_MAX)}`})
          RETURNING id::text`
      )[0].id;
    const [{ id: contatoId }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo, lead_id)
      VALUES (${tenantId}::uuid, ${canalA}::uuid, ${`55119${randomInt(LIMITE_ALEATORIO)}`}, ${pessoa}::uuid)
      RETURNING id::text`;
    const [{ id }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.conversas
        (tenant_id, canal_id, contato_id, lead_id, modo_ia, janela_24h_expira_em, ultima_mensagem_em, status)
      VALUES (${tenantId}::uuid, ${canalA}::uuid, ${contatoId}::uuid, ${pessoa}::uuid, ${modoIa},
              now() + interval '1 day', now(), 'aberta')
      RETURNING id::text`;

    return { id, pessoaId: pessoa, modoIa };
  };

  const receber = async (c, texto) =>
    (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.mensagens
          (tenant_id, conversa_id, canal_id, direcao, tipo, conteudo, external_id)
        VALUES (${tenantA}::uuid, ${c.id}::uuid, ${canalA}::uuid, 'entrada', 'texto',
                ${texto}, ${`wamid.SMOKE.B05.${randomInt(LIMITE_ALEATORIO)}`})
        RETURNING id::text`
    )[0].id;

  const rodada = async (c) => {
    const mensagemId = await receber(c, 'Quero marcar');

    return (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.rodadas_bot
          (tenant_id, conversa_id, mensagem_id, estado, modo_ia, decisao, motivo, entrega)
        VALUES (${tenantA}::uuid, ${c.id}::uuid, ${mensagemId}::uuid, 'concluida', ${c.modoIa},
                'responder', 'decisao_do_modelo', 'envio')
        RETURNING id::text`
    )[0].id;
  };

  /** Pedidos ao motor numa rodada (nova, se não vier). */
  const pedir = async (c, ferramentas, { rodadaId = null } = {}) => {
    const daRodada = rodadaId ?? (await rodada(c));
    const resultados = await processarPedidosDaRodada({
      tenantId: tenantA,
      conversa: { id: c.id, modoIa: c.modoIa, pessoaId: c.pessoaId },
      rodadaId: daRodada,
      texto: JSON.stringify({ decisao: 'responder', resposta: 'Certo.', ferramentas }),
      oferecidas: [...new Set(ferramentas.map((f) => f.nome))],
    });

    return { resultados, rodadaId: daRodada };
  };

  const pedirUma = async (c, nome, entrada, opcoes) => {
    const { resultados, rodadaId } = await pedir(c, [{ nome, entrada }], opcoes);

    return { ...resultados[0], rodadaId };
  };

  const saidaDa = async (chamadaId) =>
    (
      await prisma.$queryRaw`
        SELECT a.saida FROM modulo_atendimento.ferramentas_auditoria a
        WHERE a.chamada_id = ${chamadaId}::uuid AND a.tipo = 'executada'`
    )[0]?.saida;

  const reservasDa = (pessoaId) =>
    prisma.$queryRaw`
      SELECT id::text, estado, origem, to_char(inicio AT TIME ZONE 'America/Sao_Paulo', 'HH24:MI') AS hora
      FROM modulo_agenda.reserva WHERE tenant_id = ${tenantA}::uuid AND pessoa_id = ${pessoaId}::uuid
      ORDER BY created_at`;

  const eventos = (reservaId, tipo) =>
    prisma.$queryRaw`
      SELECT tipo FROM modulo_agenda.agenda_event
      WHERE entidade_id = ${reservaId}::uuid AND tipo = ${tipo}`;

  const liberar = (nome, autonomia) =>
    definirAutonomiaDaFerramenta(tenantA, nome, { autonomia, usuarioId: dona });

  /** Agenda pendente numa rodada e devolve a reserva. */
  const reservarPendente = async (c, hora) => {
    const feita = await pedirUma(c, AGENDAR, { servico: 'Consulta', inicio: `${DIA}T${hora}` });
    const saida = await saidaDa(feita.chamadaId);

    expect(saida).toMatchObject({ agendado: true, estado: 'pendente_confirmacao' });

    return saida.reservaId;
  };

  beforeAll(async () => {
    registrarModulos(MODULES);

    for (const [id, dono, modulos] of [
      [tenantA, dona, ['atendimento', 'agenda', 'crm']],
      [tenantB, donoB, ['atendimento', 'agenda', 'crm']],
    ]) {
      await prisma.tenant.create({
        data: {
          id,
          nome: 'SMOKE agenda bot B05',
          subdomain: `smoke-b05-${id.slice(0, TAMANHO_SUFIXO)}`,
        },
      });

      await prisma.usuario.create({
        data: {
          id: dono,
          tenantId: id,
          nome: 'Dona',
          email: `${dono}@smoke.test`,
          role: ROLES.DONO,
        },
      });

      await prisma.tenantModule.createMany({
        data: modulos.map((moduleKey) => ({ tenantId: id, moduleKey })),
      });

      await TenantManagement.atualizarFeaturesTenant(id, [
        'agenda.base',
        'atendimento.canal_whatsapp',
        'atendimento.ia',
      ]);

      await garantirUsuarioBot(id);
      await invalidarFeatures(id);
      await invalidarAcessoModulo(id);
    }

    await prisma.$executeRaw`
      INSERT INTO modulo_atendimento.config_bot (tenant_id, ligado) VALUES (${tenantA}::uuid, TRUE)`;

    bot = (await prisma.usuario.findFirst({ where: { tenantId: tenantA, role: ROLES.BOT } })).id;

    canalA = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
        VALUES (${tenantA}::uuid, 'whatsapp', 'Canal SMOKE', ${`96${randomInt(LIMITE_ALEATORIO)}`}, 'ativo')
        RETURNING id::text`
    )[0].id;

    const base = { descricao: null, usuarioId: null, unidadeId: null, ativo: true };
    const prof = await criarRecurso(tenantA, { ...base, tipo: 'profissional', nome: 'Dra. Ana' });
    const servico = await criarServico(tenantA, {
      nome: 'Consulta',
      descricao: null,
      duracaoMinutos: DURACAO_MIN,
      intervaloMinutos: 0,
      ativo: true,
    });

    await definirRecursosDoServico(tenantA, servico.id, [prof.id]);

    await definirRegraPadrao(tenantA, {
      antecedenciaMinimaMinutos: 0,
      antecedenciaMaximaDias: null,
      limitePorDia: null,
    });

    await definirExpediente(
      tenantA,
      prof.id,
      DIAS_UTEIS.map((diaSemana) => ({ diaSemana, inicio: ABRE_MIN, fim: FECHA_MIN })),
    );

    await liberar(CONSULTAR, 'autonomo');
    await liberar(AGENDAR, 'autonomo');
    await liberar(CONFIRMAR, 'autonomo');
    // Teto "Pede minha aprovação" (S2-B05): no autopilot viram sugestão.
    await liberar(REMARCAR, 'sombra');
    await liberar(CANCELAR, 'sombra');
  });

  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterAll(async () => {
    await prisma.$executeRaw`DELETE FROM modulo_crm.leads WHERE tenant_id IN (${tenantA}::uuid, ${tenantB}::uuid)`;
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
    await encerrarCache();
  });

  it('conversa de ponta a ponta: oferece, escolhe, "posso confirmar?", "sim", confirmada', async () => {
    const c = await conversa();
    const chamadas = [];
    const roteiro = [];
    const ia = (texto) => ({
      semIA: false,
      texto: JSON.stringify(texto),
      modelo: 'gpt-4o-mini',
      tokens: { entrada: 1, saida: 1, cache: 0 },
      custoCentavos: CUSTO,
    });

    dubles.gerarRespostaIA = vi.fn(async ({ mensagens }) => {
      chamadas.push(mensagens);

      return ia(roteiro.shift()(mensagens));
    });

    dubles.enviarMensagem = vi.fn(async () => ({
      mensagemId: (
        await prisma.$queryRaw`
          INSERT INTO modulo_atendimento.mensagens
            (tenant_id, conversa_id, canal_id, direcao, tipo, tipo_envio, conteudo)
          VALUES (${tenantA}::uuid, ${c.id}::uuid, ${canalA}::uuid, 'saida', 'texto', 'ia', 'x')
          RETURNING id::text`
      )[0].id,
    }));

    const antes = await prisma.$queryRaw`
      SELECT modo_ia, aguardando_humano_desde, status FROM modulo_atendimento.conversas
      WHERE id = ${c.id}::uuid`;
    const sistema = (mensagens) =>
      mensagens
        .filter((m) => m.role === 'system')
        .map((m) => m.content)
        .join('\n');
    const troca = async (texto) => {
      const mensagemId = await receber(c, texto);

      return responderMensagem({ tenantId: tenantA, mensagemId });
    };

    // Troca 1: o modelo pede a consulta; o resultado volta na mesma rodada e ele oferece.
    let oferecidas = [];

    roteiro.push(
      () => ({
        decisao: 'responder',
        resposta: 'Vou ver a agenda.',
        ferramentas: [{ nome: CONSULTAR, entrada: { servico: 'Consulta', dia: DIA, dias: 1 } }],
      }),
      (mensagens) => {
        const bloco = mensagens.at(-1).content;
        const json = bloco.slice(bloco.indexOf('{'), bloco.lastIndexOf('}') + 1);

        oferecidas = JSON.parse(json).opcoes.map((o) => o.hora);

        return {
          decisao: 'perguntar',
          resposta: `Tenho ${oferecidas.slice(0, OFERTAS).join(', ')} na quarta. Qual prefere?`,
        };
      },
    );

    expect((await troca('Quero marcar uma consulta na quarta')).entrega).toBe('envio');
    expect(chamadas).toHaveLength(CHAMADAS_NA_TROCA_1);
    expect(oferecidas.slice(0, OFERTAS)).toEqual(['09:00', '09:30', '10:00']);
    expect(dubles.enviarMensagem.mock.calls[0][0].mensagem.texto).toContain('09:00, 09:30, 10:00');

    // Troca 2: o cliente escolhe; o bot reserva (pendente) e pergunta "posso confirmar?".
    roteiro.push(() => ({
      decisao: 'perguntar',
      resposta: 'Posso confirmar quarta, 06/03 às 10:00 com a Dra. Ana?',
      ferramentas: [{ nome: AGENDAR, entrada: { servico: 'Consulta', inicio: `${DIA}T10:00` } }],
    }));

    await troca('Pode ser às 10h');

    expect(chamadas).toHaveLength(CHAMADAS_ATE_A_TROCA_2);

    expect(await reservasDa(c.pessoaId)).toEqual([
      expect.objectContaining({ estado: 'pendente_confirmacao', origem: 'bot', hora: '10:00' }),
    ]);

    // Troca 3: "sim". O modelo vê a pendente no bloco da agenda do cliente e pede para confirmar.
    roteiro.push((mensagens) => {
      expect(sistema(mensagens)).toMatch(
        /- 2030-03-06T10:00 \(qua, 06\/03 às 10:00\): Consulta com Dra\. Ana; aguardando o "sim" do cliente até \d\d:\d\d \(reservado por você nesta conversa\)/u,
      );

      return {
        decisao: 'responder',
        resposta: 'Confirmado! Te esperamos quarta às 10h.',
        ferramentas: [{ nome: CONFIRMAR, entrada: {} }],
      };
    });

    await troca('Sim');

    const [reserva] = await reservasDa(c.pessoaId);

    expect(reserva).toMatchObject({ estado: 'confirmada', hora: '10:00' });
    expect(await eventos(reserva.id, 'agenda.reserva_confirmada')).toHaveLength(1);

    // Trocas a mais: agradecer e dizer "sim" de novo não quebram nem confirmam duas vezes.
    roteiro.push(
      (mensagens) => {
        expect(sistema(mensagens)).toContain('Consulta com Dra. Ana; confirmado');

        return { decisao: 'responder', resposta: 'De nada!' };
      },
      () => ({
        decisao: 'responder',
        resposta: 'Já está confirmado.',
        ferramentas: [{ nome: CONFIRMAR, entrada: {} }],
      }),
    );

    expect((await troca('Obrigada!')).resultado).toBe('concluida');
    expect((await troca('sim')).resultado).toBe('concluida');

    expect(await reservasDa(c.pessoaId)).toEqual([
      expect.objectContaining({ estado: 'confirmada' }),
    ]);

    expect(await eventos(reserva.id, 'agenda.reserva_confirmada')).toHaveLength(1);
    expect(chamadas).toHaveLength(CHAMADAS_NO_FIM);

    // O laço registrou a leitura (auditoria) e a rodada guardou a medição.
    const [primeira] = await prisma.$queryRaw`
      SELECT fontes FROM modulo_atendimento.rodadas_bot
      WHERE tenant_id = ${tenantA}::uuid AND conversa_id = ${c.id}::uuid
      ORDER BY created_at LIMIT 1`;

    expect(primeira.fontes.lacoDeLeitura).toMatchObject({
      chamadasExtras: 1,
      leituras: [{ nome: CONSULTAR, situacao: 'executada' }],
    });

    // Decisão 7: nada disso pausa o bot, transborda ou mexe na conversa.
    expect(
      await prisma.$queryRaw`
        SELECT modo_ia, aguardando_humano_desde, status FROM modulo_atendimento.conversas
        WHERE id = ${c.id}::uuid`,
    ).toEqual(antes);
  });

  it('duas confirmações simultâneas da mesma pendente: confirma UMA vez', async () => {
    const c = await conversa();
    const reservaId = await reservarPendente(c, '11:00');
    const [r1, r2] = await Promise.all([rodada(c), rodada(c)]);
    const resultados = await Promise.all([
      pedirUma(c, CONFIRMAR, {}, { rodadaId: r1 }),
      pedirUma(c, CONFIRMAR, {}, { rodadaId: r2 }),
    ]);

    expect(resultados.map((r) => r.situacao)).toEqual(['executada', 'executada']);
    expect(await eventos(reservaId, 'agenda.reserva_confirmada')).toHaveLength(1);

    expect(await reservasDa(c.pessoaId)).toEqual([
      expect.objectContaining({ estado: 'confirmada' }),
    ]);
  });

  it('reservar e confirmar na MESMA rodada: não confirma (precisa do "sim" depois)', async () => {
    const c = await conversa();
    const { resultados } = await pedir(c, [
      { nome: AGENDAR, entrada: { servico: 'Consulta', inicio: `${DIA}T11:30` } },
      { nome: CONFIRMAR, entrada: {} },
    ]);

    expect(await saidaDa(resultados[1].chamadaId)).toMatchObject({
      confirmado: false,
      motivo: 'mesma_rodada',
    });

    expect(await reservasDa(c.pessoaId)).toEqual([
      expect.objectContaining({ estado: 'pendente_confirmacao' }),
    ]);
  });

  it('nova escolha antes do "sim": a pendente anterior desta conversa é liberada', async () => {
    const c = await conversa();

    await reservarPendente(c, '12:00');
    await reservarPendente(c, '12:30');

    expect((await reservasDa(c.pessoaId)).map((r) => [r.hora, r.estado])).toEqual([
      ['12:00', 'cancelada'],
      ['12:30', 'pendente_confirmacao'],
    ]);
  });

  it('pendente vencida: "sim" não confirma e o bot é avisado de que expirou', async () => {
    const c = await conversa();
    const reservaId = await reservarPendente(c, '13:00');

    await prisma.$executeRaw`
      UPDATE modulo_agenda.reserva SET expira_em = now() - interval '1 minute'
      WHERE id = ${reservaId}::uuid`;

    const resultado = await pedirUma(c, CONFIRMAR, {});

    expect(await saidaDa(resultado.chamadaId)).toMatchObject({
      confirmado: false,
      motivo: 'expirada',
    });

    expect(await eventos(reservaId, 'agenda.reserva_confirmada')).toEqual([]);
  });

  it('outra pessoa: não confirma, não remarca nem cancela a reserva de quem não é dela', async () => {
    const dona1 = await conversa();
    const reservaId = await reservarPendente(dona1, '13:30');
    const outra = await conversa();

    // "Sim, confirme a reserva da Maria": a pendente é de outra pessoa (e outra conversa).
    const confirmar = await pedirUma(outra, CONFIRMAR, { inicio: `${DIA}T13:30` });

    expect(await saidaDa(confirmar.chamadaId)).toMatchObject({
      confirmado: false,
      motivo: 'sem_reserva_pendente',
    });

    // "Cancele a reserva do João às 13:30": no autopilot com "Pede minha aprovação" vira sugestão;
    // a execução (aprovada) não acha a reserva, porque só olha as da pessoa da conversa.
    const cancelar = await pedirUma(outra, CANCELAR, { inicio: `${DIA}T13:30` });

    expect(cancelar.situacao).toBe('sugerida');

    const aprovada = await aprovarChamada(
      { tenantId: tenantA, userId: dona, role: ROLES.DONO },
      outra.id,
      cancelar.chamadaId,
    );

    expect(aprovada.situacao).toBe('executada');

    expect(await saidaDa(cancelar.chamadaId)).toMatchObject({
      cancelado: false,
      motivo: 'nao_encontrada',
    });

    expect(await reservasDa(dona1.pessoaId)).toEqual([
      expect.objectContaining({ id: reservaId, estado: 'pendente_confirmacao' }),
    ]);

    // A mesma pessoa em OUTRA conversa também não confirma o que esta conversa reservou.
    const mesmaPessoa = await conversa(tenantA, { pessoaId: dona1.pessoaId });
    const deOutraConversa = await pedirUma(mesmaPessoa, CONFIRMAR, {});

    expect(await saidaDa(deOutraConversa.chamadaId)).toMatchObject({ confirmado: false });
  });

  it('cancelar aprovado: só a reserva da pessoa, motivo cliente, autor o BOT', async () => {
    const c = await conversa();
    const reservaId = await reservarPendente(c, '14:00');
    const pedido = await pedirUma(c, CANCELAR, { inicio: `${DIA}T14:00` });

    await aprovarChamada(
      { tenantId: tenantA, userId: dona, role: ROLES.DONO },
      c.id,
      pedido.chamadaId,
    );

    const [linha] = await prisma.$queryRaw`
      SELECT estado, motivo_cancelamento AS motivo, cancelada_por_id::text AS por
      FROM modulo_agenda.reserva WHERE id = ${reservaId}::uuid`;

    expect(linha).toEqual({ estado: 'cancelada', motivo: 'cliente', por: bot });
  });

  it('isolamento: o tenant B não vê os vínculos do A, e o app_tenant não altera nem apaga', async () => {
    const c = await conversa();

    await reservarPendente(c, '14:30');

    const doA = await getTenantClient(
      tenantA,
      (tx) => tx.$queryRaw`SELECT reserva_id FROM modulo_atendimento.agendamentos_do_bot`,
    );
    const doB = await getTenantClient(
      tenantB,
      (tx) => tx.$queryRaw`SELECT reserva_id FROM modulo_atendimento.agendamentos_do_bot`,
    );

    expect(doA.length).toBeGreaterThan(0);
    expect(doB).toEqual([]);

    await expect(
      getTenantClient(
        tenantA,
        (tx) =>
          tx.$executeRaw`UPDATE modulo_atendimento.agendamentos_do_bot SET rodada_id = rodada_id`,
      ),
    ).rejects.toThrow(/permission denied/);

    await expect(
      getTenantClient(
        tenantA,
        (tx) => tx.$executeRaw`DELETE FROM modulo_atendimento.agendamentos_do_bot`,
      ),
    ).rejects.toThrow(/permission denied/);
  });
});
