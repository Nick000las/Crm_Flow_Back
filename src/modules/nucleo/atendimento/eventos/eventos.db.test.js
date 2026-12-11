import { randomInt, randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MODULES } from '#api/modules.js';
import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import {
  desregistrarConsumidor,
  processarConsumidor,
  registrarConsumidor,
  sincronizarConsumidores,
} from '#core/eventos/eventos.js';
import { registrarModulos } from '#core/registry/modules.js';

import { anonimizarDadosDoTitular } from '../adapters/anonimizacao.repository.js';
import { gravarMensagemDeEntrada, ligarPessoaAoContato } from '../adapters/entrada.repository.js';
import { encerrarConversaInativa } from '../bot/adapters/avisos-automaticos.repository.js';
import {
  devolverConversaAoBot,
  encerrarPausasVencidas,
  encerrarPausaVencida,
  pausarBotNaConversa,
} from '../bot/adapters/bot-na-conversa.repository.js';
import { gravarIntencaoDaConversa } from '../bot/adapters/intencao.repository.js';
import { inserirPausa } from '../bot/adapters/protecao.repository.js';
import { MODULO_ATENDIMENTO } from '../constants.js';
import { inserirMensagemDeSaida } from '../envio/adapters/envio.repository.js';
import { trocarDono } from '../inbox/adapters/atribuicao.repository.js';
import { gravarVinculo } from '../inbox/adapters/vinculo.repository.js';
import { marcarAguardandoHumano } from '../transbordo/adapters/transbordo.repository.js';
import { lerEventos, publicarEventos } from './adapters/eventos.repository.js';
import { eventoIntencaoDefinida } from './payloads.js';

/**
 * S2-E01 contra o Postgres (migration 0111): cada origem de escrita da conversa publica UM
 * evento do C1 na transação da mudança; a transação desfeita não deixa evento; um tenant não lê
 * nem grava evento do outro; o consumidor com cursor (`#core/eventos`, fonte `atendimento`) lê
 * na ordem e sem duplicar.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com
 * `CRM_DB_TESTS=1`. Exige as migrations até a 0111.
 */

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const LIMITE_ALEATORIO = 1_000_000_000;
const MS_POR_DIA = 86_400_000;
const MINUTOS_DA_PAUSA = 30;
const MS_POR_MINUTO = 60_000;
const TOLERANCIA_MS = 120_000;
const TENTATIVAS_DE_LEITURA = 40;
const INTERVALO_MS = 250;
const LOTE = 100;
const LIMITE_DA_FONTE = 1000;
const TRES = 3;
const DOIS = 2;

rodar('eventos da conversa no outbox (S2-E01, CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const usuario1 = randomUUID();
  const usuario2 = randomUUID();
  const sufixo = randomUUID().slice(0, TAMANHO_SUFIXO);
  let canalA = '';
  let canalB = '';
  let pessoaId = '';

  const tenantSmoke = (id, nome) =>
    prisma.tenant.create({
      data: { id, nome, subdomain: `smoke-e01-${id.slice(0, TAMANHO_SUFIXO)}` },
    });

  const criarCanal = async (tenantId) =>
    (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
        VALUES (${tenantId}::uuid, 'whatsapp', 'Canal E01', ${`96${randomInt(LIMITE_ALEATORIO)}1`}, 'ativo')
        RETURNING id::text
      `
    )[0].id;

  const criarUsuario = (tenantId, id) =>
    prisma.usuario.create({
      data: {
        id,
        tenantId,
        nome: 'Equipe',
        email: `${id}@smoke.test`,
        senhaHash: 'x',
        role: 'DONO',
      },
    });

  /** Mensagem recebida de um contato (novo, se não disser qual). */
  const receber = (tenantId, canalId, waId = `55119${randomInt(LIMITE_ALEATORIO)}`) =>
    gravarMensagemDeEntrada(tenantId, {
      canalId,
      waId,
      nomePerfil: null,
      externalId: `wamid.SMOKE.E01.${randomUUID()}`,
      tipo: 'texto',
      tipoExterno: 'text',
      conteudo: 'Oi, quero um orçamento',
      recebidaEm: new Date(),
      janelaAte: new Date(Date.now() + MS_POR_DIA),
    });

  /** Uma conversa nova no tenant A: o id da conversa e do contato. */
  const novaConversa = async () => {
    const gravada = await receber(tenantA, canalA);

    return { conversaId: gravada.conversa.id, contatoId: gravada.contato.id, gravada };
  };

  /** Os eventos do tenant gravados depois do `seq` dado, em ordem. */
  const lerDepois = (tenantId, seq) =>
    prisma.$queryRaw`
      SELECT
        id::text, tipo, entidade, entidade_id::text AS "entidadeId", payload,
        chave_idempotencia AS chave, seq::text
      FROM modulo_atendimento.atendimento_event
      WHERE tenant_id = ${tenantId}::uuid AND seq > ${seq}::bigint
      ORDER BY txid, seq
    `;

  const ultimoSeq = async () =>
    (
      await prisma.$queryRaw`
        SELECT COALESCE(max(seq), 0)::text AS seq FROM modulo_atendimento.atendimento_event
      `
    )[0].seq;

  /** Roda a ação e devolve os eventos que ela publicou no tenant. */
  const publicadosPor = async (acao, tenantId = tenantA) => {
    const antes = await ultimoSeq();

    await acao();

    return lerDepois(tenantId, antes);
  };

  beforeAll(async () => {
    registrarModulos(MODULES);
    await tenantSmoke(tenantA, 'SMOKE E01 A');
    await tenantSmoke(tenantB, 'SMOKE E01 B');

    for (const tenantId of [tenantA, tenantB]) {
      await prisma.tenantModule.create({ data: { tenantId, moduleKey: MODULO_ATENDIMENTO } });
    }

    await criarUsuario(tenantA, usuario1);
    await criarUsuario(tenantA, usuario2);
    canalA = await criarCanal(tenantA);
    canalB = await criarCanal(tenantB);

    pessoaId = (
      await prisma.$queryRaw`
        INSERT INTO modulo_crm.leads (tenant_id, nome, telefone)
        VALUES (${tenantA}::uuid, 'Pessoa E01', ${`11${randomInt(LIMITE_ALEATORIO)}`})
        RETURNING id::text
      `
    )[0].id;
  });

  afterAll(async () => {
    await prisma.$executeRaw`
      DELETE FROM modulo_crm.leads WHERE tenant_id IN (${tenantA}::uuid, ${tenantB}::uuid)
    `;

    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
    await encerrarCache();
  });

  describe('cobertura: toda origem de mudança publica um evento', () => {
    it('mensagem de contato novo: conversa.aberta e mensagem.recebida, nessa ordem', async () => {
      let gravada;
      const eventos = await publicadosPor(async () => {
        gravada = await receber(tenantA, canalA);
      });

      expect(eventos.map((evento) => evento.tipo)).toEqual([
        'conversa.aberta',
        'mensagem.recebida',
      ]);

      expect(eventos.every((evento) => evento.entidade === 'conversa')).toBe(true);
      expect(eventos.every((evento) => evento.entidadeId === gravada.conversa.id)).toBe(true);

      expect(eventos[0].payload).toEqual({
        versao: '1',
        conversaId: gravada.conversa.id,
        canalId: canalA,
      });

      expect(eventos[1].payload).toEqual({
        versao: '1',
        conversaId: gravada.conversa.id,
        mensagemId: gravada.mensagemId,
        autor: 'cliente',
        tipo: 'texto',
      });

      expect(JSON.stringify(eventos)).not.toContain('orçamento');
    });

    it('segunda mensagem: só mensagem.recebida; o webhook repetido não publica nada', async () => {
      const waId = `55118${randomInt(LIMITE_ALEATORIO)}`;
      const primeira = await receber(tenantA, canalA, waId);
      const eventos = await publicadosPor(() => receber(tenantA, canalA, waId));

      expect(eventos.map((evento) => evento.tipo)).toEqual(['mensagem.recebida']);
      expect(eventos[0].entidadeId).toBe(primeira.conversa.id);

      const externalId = `wamid.SMOKE.E01.REPETIDA.${randomUUID()}`;
      const mensagem = {
        canalId: canalA,
        waId,
        nomePerfil: null,
        externalId,
        tipo: 'texto',
        tipoExterno: 'text',
        conteudo: 'Repetida',
        recebidaEm: new Date(),
        janelaAte: new Date(Date.now() + MS_POR_DIA),
      };

      expect(await publicadosPor(() => gravarMensagemDeEntrada(tenantA, mensagem))).toHaveLength(1);
      expect(await publicadosPor(() => gravarMensagemDeEntrada(tenantA, mensagem))).toEqual([]);
    });

    it('o canal liga a pessoa: conversa.pessoa_vinculada (canal), uma vez', async () => {
      const { conversaId, contatoId } = await novaConversa();
      const ligar = () => ligarPessoaAoContato(tenantA, { contatoId, conversaId, pessoaId });
      const eventos = await publicadosPor(ligar);

      expect(eventos.map((evento) => [evento.tipo, evento.payload.origem])).toEqual([
        ['conversa.pessoa_vinculada', 'canal'],
      ]);

      expect(eventos[0].payload.pessoaId).toBe(pessoaId);
      expect(await publicadosPor(ligar)).toEqual([]);
    });

    it('vínculo manual: conversa.pessoa_vinculada (pessoa) com quem ligou', async () => {
      const { conversaId, contatoId } = await novaConversa();
      const eventos = await publicadosPor(() =>
        gravarVinculo(tenantA, { conversaId, contatoId, pessoaId, usuarioId: usuario1 }),
      );

      expect(eventos).toHaveLength(1);

      expect(eventos[0].payload).toMatchObject({
        origem: 'pessoa',
        usuarioId: usuario1,
        pessoaId,
      });
    });

    it('saída gravada: mensagem.enviada com quem enviou (atendente e bot)', async () => {
      const { conversaId } = await novaConversa();
      const sair = (tipoEnvio, usuarioId) =>
        inserirMensagemDeSaida(tenantA, {
          conversaId,
          canalId: canalA,
          usuarioId,
          tipo: 'texto',
          tipoEnvio,
          conteudo: 'Segue o orçamento',
          conteudoSaida: { tipo: 'texto', texto: 'Segue o orçamento' },
          arquivoId: null,
        });

      const manual = await publicadosPor(() => sair('manual', usuario1));
      const doBot = await publicadosPor(() => sair('ia', null));

      expect(manual.map((evento) => evento.tipo)).toEqual(['mensagem.enviada']);

      expect(manual[0].payload).toMatchObject({
        autor: 'atendente',
        tipoEnvio: 'manual',
        usuarioId: usuario1,
      });

      expect(doBot[0].payload).toMatchObject({ autor: 'bot', tipoEnvio: 'ia' });
      expect(doBot[0].payload).not.toHaveProperty('usuarioId');
      expect(JSON.stringify([...manual, ...doBot])).not.toContain('orçamento');
    });

    it('atribuir e transferir: conversa.atribuida; quem perde a corrida não publica', async () => {
      const { conversaId } = await novaConversa();
      const atribuir = await publicadosPor(() =>
        trocarDono(tenantA, {
          conversaId,
          esperadoId: null,
          paraUsuarioId: usuario1,
          autorId: usuario1,
          tipo: 'atribuicao',
        }),
      );
      const transferir = await publicadosPor(() =>
        trocarDono(tenantA, {
          conversaId,
          esperadoId: usuario1,
          paraUsuarioId: usuario2,
          autorId: usuario1,
          tipo: 'transferencia',
          nota: 'Cliente pediu desconto',
        }),
      );
      const perdeu = await publicadosPor(() =>
        trocarDono(tenantA, {
          conversaId,
          esperadoId: usuario1,
          paraUsuarioId: usuario1,
          autorId: usuario1,
          tipo: 'transferencia',
        }),
      );

      expect(atribuir.map((evento) => evento.payload)).toEqual([
        {
          versao: '1',
          conversaId,
          modo: 'atribuicao',
          responsavelId: usuario1,
          autorId: usuario1,
        },
      ]);

      expect(transferir[0].payload).toMatchObject({
        modo: 'transferencia',
        responsavelId: usuario2,
        responsavelAnteriorId: usuario1,
      });

      expect(JSON.stringify(transferir)).not.toContain('desconto');
      expect(perdeu).toEqual([]);
    });

    it('transbordo: conversa.transbordo com gatilho e motivo, sem o termo; uma vez', async () => {
      const { conversaId } = await novaConversa();
      const transbordar = () =>
        marcarAguardandoHumano(tenantA, {
          conversaId,
          rodadaId: null,
          gatilho: 'palavra_de_risco',
          motivo: 'palavra_de_risco',
          termo: 'procon',
        });

      const eventos = await publicadosPor(transbordar);

      expect(eventos.map((evento) => evento.payload)).toEqual([
        {
          versao: '1',
          conversaId,
          gatilho: 'palavra_de_risco',
          motivo: 'palavra_de_risco',
        },
      ]);

      expect(await publicadosPor(transbordar)).toEqual([]);
    });

    it('pausar e devolver: conversa.bot_pausado (pessoa, com prazo) e conversa.bot_devolvido', async () => {
      const { conversaId } = await novaConversa();
      const pausou = await publicadosPor(() =>
        pausarBotNaConversa(tenantA, {
          conversaId,
          usuarioId: usuario1,
          minutos: MINUTOS_DA_PAUSA,
        }),
      );
      const devolveu = await publicadosPor(() =>
        devolverConversaAoBot(tenantA, { conversaId, usuarioId: usuario2 }),
      );

      expect(pausou.map((evento) => evento.tipo)).toEqual(['conversa.bot_pausado']);
      expect(pausou[0].payload).toMatchObject({ origem: 'pessoa', usuarioId: usuario1 });

      const prazo = new Date(pausou[0].payload.pausadoAte).getTime();

      expect(Math.abs(prazo - (Date.now() + MINUTOS_DA_PAUSA * MS_POR_MINUTO))).toBeLessThan(
        TOLERANCIA_MS,
      );

      expect(devolveu.map((evento) => evento.payload)).toEqual([
        { versao: '1', conversaId, origem: 'pessoa', usuarioId: usuario2 },
      ]);
    });

    it('pausa vencida (na leitura e na varredura): conversa.bot_devolvido (fim_da_pausa)', async () => {
      const conversas = [await novaConversa(), await novaConversa(), await novaConversa()];

      for (const { conversaId } of conversas) {
        await pausarBotNaConversa(tenantA, {
          conversaId,
          usuarioId: usuario1,
          minutos: MINUTOS_DA_PAUSA,
        });

        await prisma.$executeRaw`
          UPDATE modulo_atendimento.conversas
          SET bot_pausado_ate = CURRENT_TIMESTAMP - interval '1 minute'
          WHERE tenant_id = ${tenantA}::uuid AND id = ${conversaId}::uuid
        `;
      }

      const [primeira, ...outras] = conversas;
      const naLeitura = await publicadosPor(() =>
        encerrarPausaVencida(tenantA, primeira.conversaId),
      );
      const naVarredura = await publicadosPor(() => encerrarPausasVencidas(tenantA, LOTE));

      expect(naLeitura.map((evento) => [evento.tipo, evento.payload.origem])).toEqual([
        ['conversa.bot_devolvido', 'fim_da_pausa'],
      ]);

      expect(naVarredura.map((evento) => evento.entidadeId).sort()).toEqual(
        outras.map(({ conversaId }) => conversaId).sort(),
      );

      expect(naVarredura.every((evento) => evento.payload.origem === 'fim_da_pausa')).toBe(true);
      expect(await publicadosPor(() => encerrarPausasVencidas(tenantA, LOTE))).toEqual([]);
    });

    it('anti-loop: conversa.bot_pausado (anti_loop) com o motivo; uma pausa, um evento', async () => {
      const { conversaId } = await novaConversa();
      const pausar = () => inserirPausa(tenantA, { conversaId, mensagemId: null, motivo: 'eco' });
      const eventos = await publicadosPor(pausar);

      expect(eventos.map((evento) => evento.payload)).toEqual([
        { versao: '1', conversaId, origem: 'anti_loop', motivo: 'eco' },
      ]);

      expect(eventos[0].chave).toMatch(/^conversa\.bot_pausado:/);
      expect(await publicadosPor(pausar)).toEqual([]);
    });

    it('intenção: conversa.intencao_definida só quando muda', async () => {
      const { conversaId } = await novaConversa();
      const definir = (intencao) => gravarIntencaoDaConversa(tenantA, { conversaId, intencao });

      expect((await publicadosPor(() => definir('orcamento'))).map((e) => e.payload)).toEqual([
        { versao: '1', conversaId, intencao: 'orcamento' },
      ]);

      expect(await publicadosPor(() => definir('orcamento'))).toEqual([]);
      expect(await publicadosPor(() => definir('compra'))).toHaveLength(1);
    });

    it('encerramento por inatividade: conversa.resolvida (inatividade)', async () => {
      const { conversaId } = await novaConversa();
      const [{ janela }] = await prisma.$queryRaw`
        SELECT janela_24h_expira_em::text AS janela FROM modulo_atendimento.conversas
        WHERE tenant_id = ${tenantA}::uuid AND id = ${conversaId}::uuid
      `;
      const eventos = await publicadosPor(() =>
        encerrarConversaInativa(tenantA, { conversaId, janela }),
      );

      expect(eventos.map((evento) => evento.payload)).toEqual([
        { versao: '1', conversaId, origem: 'inatividade' },
      ]);
    });

    it('anonimização do titular: conversa.resolvida (anonimizacao) das conversas abertas dele', async () => {
      const outraPessoa = (
        await prisma.$queryRaw`
          INSERT INTO modulo_crm.leads (tenant_id, nome, telefone)
          VALUES (${tenantA}::uuid, 'Titular E01', ${`11${randomInt(LIMITE_ALEATORIO)}`})
          RETURNING id::text
        `
      )[0].id;
      const { conversaId, contatoId } = await novaConversa();

      await ligarPessoaAoContato(tenantA, { contatoId, conversaId, pessoaId: outraPessoa });

      const anonimizar = () => anonimizarDadosDoTitular(tenantA, outraPessoa);
      const eventos = await publicadosPor(anonimizar);

      expect(eventos.map((evento) => evento.payload)).toEqual([
        { versao: '1', conversaId, origem: 'anonimizacao' },
      ]);

      expect(await publicadosPor(anonimizar)).toEqual([]);
    });
  });

  describe('atomicidade: a transação que falha não deixa evento', () => {
    it('payload inválido desfaz a mudança e o evento juntos', async () => {
      const { conversaId } = await novaConversa();
      const eventos = await publicadosPor(async () => {
        await expect(
          marcarAguardandoHumano(tenantA, {
            conversaId,
            rodadaId: null,
            gatilho: 'regra',
            motivo: 'Motivo em texto livre',
            termo: null,
          }),
        ).rejects.toThrow();
      });
      const [conversa] = await prisma.$queryRaw`
        SELECT
          aguardando_humano_desde IS NOT NULL AS aguardando,
          (SELECT count(*)::int FROM modulo_atendimento.transbordos t
            WHERE t.tenant_id = v.tenant_id AND t.conversa_id = v.id) AS historico
        FROM modulo_atendimento.conversas v
        WHERE v.tenant_id = ${tenantA}::uuid AND v.id = ${conversaId}::uuid
      `;

      expect(eventos).toEqual([]);
      expect(conversa).toEqual({ aguardando: false, historico: 0 });
    });

    it('evento gravado numa transação desfeita some com ela', async () => {
      const { conversaId } = await novaConversa();
      const eventos = await publicadosPor(async () => {
        await expect(
          getTenantClient(tenantA, async (tx) => {
            await publicarEventos(tx, tenantA, [
              eventoIntencaoDefinida({ conversaId, intencao: 'duvida' }),
            ]);

            throw new Error('desfaz');
          }),
        ).rejects.toThrow('desfaz');
      });

      expect(eventos).toEqual([]);
    });

    it('uma mudança, um evento: três mensagens, três mensagem.recebida distintas', async () => {
      const waId = `55117${randomInt(LIMITE_ALEATORIO)}`;

      await receber(tenantA, canalA, waId);

      const eventos = await publicadosPor(async () => {
        for (let vez = 0; vez < TRES; vez += 1) {
          await receber(tenantA, canalA, waId);
        }
      });

      expect(eventos.map((evento) => evento.tipo)).toEqual(Array(TRES).fill('mensagem.recebida'));
      expect(new Set(eventos.map((evento) => evento.payload.mensagemId)).size).toBe(TRES);
    });
  });

  describe('isolamento entre tenants', () => {
    it('o tenant B não lê os eventos do tenant A, nem pela RLS nem pela fonte', async () => {
      const deA = await publicadosPor(() => receber(tenantA, canalA));
      const deB = await publicadosPor(() => receber(tenantB, canalB), tenantB);
      const vistosPorB = await getTenantClient(
        tenantB,
        (tx) => tx.$queryRaw`
          SELECT id::text FROM modulo_atendimento.atendimento_event
          WHERE id = ANY (${deA.map((evento) => evento.id)}::uuid[])
        `,
      );
      const [{ ate }] = await prisma.$queryRaw`
        SELECT (pg_current_xact_id()::text::bigint + 1)::text AS ate
      `;
      const pelaFonte = await lerEventos({
        tenantId: tenantB,
        depois: { txid: '0', seq: '0' },
        ateTxid: ate,
        limite: LIMITE_DA_FONTE,
      });

      expect(deB).toHaveLength(DOIS);
      expect(vistosPorB).toEqual([]);
      expect(pelaFonte.every((evento) => evento.tenantId === tenantB)).toBe(true);

      expect(pelaFonte.map((evento) => evento.id)).toEqual(
        expect.arrayContaining(deB.map((evento) => evento.id)),
      );
    });

    it('o tenant B não grava evento no tenant A', async () => {
      const { conversaId } = await novaConversa();

      await expect(
        getTenantClient(tenantB, (tx) =>
          publicarEventos(tx, tenantA, [
            eventoIntencaoDefinida({ conversaId, intencao: 'duvida' }),
          ]),
        ),
      ).rejects.toThrow();
    });

    it('o app_tenant não edita nem apaga evento (append-only)', async () => {
      const [evento] = await publicadosPor(() => receber(tenantA, canalA));

      await expect(
        getTenantClient(
          tenantA,
          (tx) => tx.$executeRaw`
            UPDATE modulo_atendimento.atendimento_event SET tipo = 'x' WHERE id = ${evento.id}::uuid
          `,
        ),
      ).rejects.toThrow();

      await expect(
        getTenantClient(
          tenantA,
          (tx) => tx.$executeRaw`
            DELETE FROM modulo_atendimento.atendimento_event WHERE id = ${evento.id}::uuid
          `,
        ),
      ).rejects.toThrow();
    });
  });

  describe('consumidor com cursor (#core/eventos, fonte atendimento)', () => {
    const nome = `teste-e01-${sufixo}`;
    const recebidos = [];
    const interesse = new Set();

    beforeAll(async () => {
      registrarConsumidor({
        nome,
        fonte: MODULO_ATENDIMENTO,
        tipos: ['conversa.*', 'mensagem.*'],
        handler: async (evento, { tenantId }) => {
          if (tenantId === tenantA && interesse.has(evento.entidade.id)) {
            recebidos.push(evento);
          }
        },
      });

      await sincronizarConsumidores();
    });

    afterAll(async () => {
      desregistrarConsumidor(nome);
      await prisma.$executeRaw`DELETE FROM public.evento_consumidor WHERE nome = ${nome}`;
    });

    /** Roda o consumidor até chegarem `total` eventos (o horizonte pode estar um pouco atrás). */
    const processarAte = async (total) => {
      for (let vez = 0; vez < TENTATIVAS_DE_LEITURA && recebidos.length < total; vez += 1) {
        await processarConsumidor(nome);

        if (recebidos.length < total) {
          await setTimeout(INTERVALO_MS);
        }
      }
    };

    it('lê na ordem de gravação e não duplica', async () => {
      const gravados = await publicadosPor(async () => {
        const { conversaId } = await novaConversa();

        interesse.add(conversaId);
        await gravarIntencaoDaConversa(tenantA, { conversaId, intencao: 'agendamento' });

        await pausarBotNaConversa(tenantA, {
          conversaId,
          usuarioId: usuario1,
          minutos: MINUTOS_DA_PAUSA,
        });

        await devolverConversaAoBot(tenantA, { conversaId, usuarioId: usuario1 });
      });

      expect(gravados.map((evento) => evento.tipo)).toEqual([
        'conversa.aberta',
        'mensagem.recebida',
        'conversa.intencao_definida',
        'conversa.bot_pausado',
        'conversa.bot_devolvido',
      ]);

      await processarAte(gravados.length);

      expect(recebidos.map((evento) => evento.id)).toEqual(gravados.map((evento) => evento.id));

      expect(recebidos[0]).toMatchObject({
        tenantId: tenantA,
        tipo: 'conversa.aberta',
        entidade: { tipo: 'conversa', id: gravados[0].entidadeId },
        chaves: { versao: '1', conversaId: gravados[0].entidadeId, canalId: canalA },
      });

      for (let vez = 0; vez < TRES; vez += 1) {
        await processarConsumidor(nome);
      }

      expect(recebidos).toHaveLength(gravados.length);
    });
  });
});
