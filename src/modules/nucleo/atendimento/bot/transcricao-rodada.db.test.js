import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { invalidarFeatures } from '#core/tenant/feature-flags.js';
import { invalidarAcessoModulo } from '#core/tenant/module-access.js';

import { ATENDIMENTO_FEATURES, MODULO_ATENDIMENTO } from '../constants.js';
import { tomarRodada } from './adapters/rodadas.repository.js';
import { ESPERA_DA_TRANSCRICAO, LIMITES_DA_RODADA } from './constants.js';
import { responderMensagem } from './services/orquestrador.service.js';

/**
 * Áudio contra o Postgres: a rodada pedida na entrada é ignorada enquanto não há texto; a
 * pedida pela conclusão da transcrição responde uma vez, e não responde se o cliente já
 * escreveu depois. Texto e áudio na mesma rajada (R-27): o texto espera a transcrição (a rodada
 * se adia), a rajada tem uma resposta só, com os dois, em `autopilot` e em `shadow`; falha ou
 * teto da espera não travam. A IA, o envio e o adiamento (fila) são dublês.
 *
 * GRAVA no banco de `DATABASE_URL` (tenant SMOKE, apagado no fim): só roda com `CRM_DB_TESTS=1`.
 */

const dubles = vi.hoisted(() => ({
  gerarRespostaIA: null,
  enviarMensagem: null,
  adiarRespostaDoBot: null,
}));

vi.mock('../services/ia.service.js', () => ({
  gerarRespostaIA: (...args) => dubles.gerarRespostaIA(...args),
}));

vi.mock('../envio/services/envio.service.js', () => ({
  enviarMensagem: (...args) => dubles.enviarMensagem(...args),
}));

vi.mock('./services/pedido.service.js', () => ({
  adiarRespostaDoBot: (...args) => dubles.adiarRespostaDoBot(...args),
  pedirRespostaDoBot: vi.fn(async () => true),
}));

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const UMA = 1;
const PARALELAS = 2;
const MARGEM_SEGUNDOS = 30;
/** Idade do áudio que já passou do teto da espera. */
const ALEM_DO_TETO = ESPERA_DA_TRANSCRICAO.TETO_SEGUNDOS + MARGEM_SEGUNDOS;
const TAMANHO_SUFIXO = 8;
const LIMITE_ALEATORIO = 1_000_000_000;

rodar('Rodada do áudio transcrito no banco (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantId = randomUUID();
  let canalId = '';
  let conversaId = '';

  const inserir = async ({
    direcao = 'entrada',
    tipo = 'texto',
    texto = null,
    segundosAtras = 0,
  }) =>
    (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.mensagens
          (tenant_id, conversa_id, canal_id, direcao, tipo, tipo_envio, conteudo, external_id,
           created_at)
        VALUES (${tenantId}::uuid, ${conversaId}::uuid, ${canalId}::uuid, ${direcao}, ${tipo},
                ${direcao === 'saida' ? 'ia' : null}, ${texto},
                ${`wamid.SMOKE.AUDIO.${randomUUID()}`},
                clock_timestamp() - make_interval(secs => ${segundosAtras}))
        RETURNING id::text
      `
    )[0].id;

  /** O job de transcrição desistiu (falha definitiva ou última tentativa). */
  const falharTranscricao = (mensagemId) => prisma.$executeRaw`
    UPDATE modulo_atendimento.mensagens SET erro_codigo = 'transcricao_falhou'
    WHERE id = ${mensagemId}::uuid
  `;

  const modo = (modoIa) => prisma.$executeRaw`
    UPDATE modulo_atendimento.conversas SET modo_ia = ${modoIa} WHERE id = ${conversaId}::uuid
  `;

  /** O que foi ao modelo na chamada `n` (só o texto das mensagens). */
  const enviadoAoModelo = (n = 0) =>
    JSON.stringify(dubles.gerarRespostaIA.mock.calls[n][0].mensagens);

  const rodadasDaConversa = async () =>
    (
      await prisma.$queryRaw`
        SELECT count(*)::int AS n FROM modulo_atendimento.rodadas_bot
        WHERE conversa_id = ${conversaId}::uuid
      `
    )[0].n;

  const rascunhosDaConversa = () => prisma.$queryRaw`
    SELECT estado FROM modulo_atendimento.rascunhos_bot WHERE conversa_id = ${conversaId}::uuid
  `;

  /** A transcrição só grava em áudio com arquivo; aqui o texto entra direto. */
  const transcrever = (mensagemId) => prisma.$executeRaw`
    UPDATE modulo_atendimento.mensagens SET transcricao = 'Qual o horário?'
    WHERE id = ${mensagemId}::uuid
  `;

  const responder = (mensagemId, adiamento) =>
    responderMensagem(adiamento ? { tenantId, mensagemId, adiamento } : { tenantId, mensagemId });

  beforeAll(async () => {
    await prisma.tenant.create({
      data: {
        id: tenantId,
        nome: 'SMOKE audio',
        subdomain: `smoke-audio-${tenantId.slice(0, TAMANHO_SUFIXO)}`,
      },
    });

    await prisma.tenantModule.create({ data: { tenantId, moduleKey: MODULO_ATENDIMENTO } });

    for (const featureKey of [ATENDIMENTO_FEATURES.CANAL_WHATSAPP, ATENDIMENTO_FEATURES.IA]) {
      await prisma.tenantModuleFeature.create({
        data: { tenantId, moduleKey: MODULO_ATENDIMENTO, featureKey },
      });
    }

    await invalidarFeatures(tenantId);
    await invalidarAcessoModulo(tenantId);

    await prisma.$executeRaw`
      INSERT INTO modulo_atendimento.config_bot (tenant_id, ligado) VALUES (${tenantId}::uuid, TRUE)
    `;

    canalId = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
        VALUES (${tenantId}::uuid, 'whatsapp', 'Canal', ${`94${randomInt(LIMITE_ALEATORIO)}1`},
                'ativo')
        RETURNING id::text
      `
    )[0].id;
  });

  beforeEach(async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    // Conversa nova por teste.
    const contato = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo)
        VALUES (${tenantId}::uuid, ${canalId}::uuid, ${randomUUID()})
        RETURNING id::text
      `
    )[0].id;

    conversaId = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.conversas
          (tenant_id, canal_id, contato_id, modo_ia, janela_24h_expira_em)
        VALUES (${tenantId}::uuid, ${canalId}::uuid, ${contato}::uuid, 'autopilot',
                now() + interval '24 hours')
        RETURNING id::text
      `
    )[0].id;

    dubles.gerarRespostaIA = vi.fn(async () => ({
      semIA: false,
      texto: '{"decisao":"responder","resposta":"Das 9h às 18h."}',
      modelo: 'gpt-4o-mini',
      tokens: { entrada: 1, saida: 1, cache: 0 },
      custoCentavos: 0,
    }));

    dubles.enviarMensagem = vi.fn(async () => ({
      mensagemId: await inserir({ direcao: 'saida', texto: 'x' }),
    }));

    dubles.adiarRespostaDoBot = vi.fn(async () => true);
  });

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: tenantId } });
    vi.restoreAllMocks();
    await encerrarCache();
  });

  it('sem texto é ignorada; transcrita, responde uma vez só', async () => {
    const audio = await inserir({ tipo: 'audio' });

    await expect(responder(audio)).resolves.toMatchObject({ motivo: 'sem_texto' });
    await transcrever(audio);

    const [primeira, segunda] = [await responder(audio), await responder(audio)];

    expect(primeira).toMatchObject({ resultado: 'concluida' });
    expect(segunda).toMatchObject({ motivo: 'rodada_ja_feita' });
    expect(dubles.enviarMensagem).toHaveBeenCalledTimes(1);
  });

  it('transcrição que chega depois de uma mensagem mais nova não responde', async () => {
    const audio = await inserir({ tipo: 'audio' });
    const texto = await inserir({ texto: 'Deixa, me diz o endereço' });

    // R-27: o texto espera o áudio da rajada.
    await expect(responder(texto)).resolves.toMatchObject({ motivo: 'aguardando_transcricao' });
    await transcrever(audio);

    await expect(responder(audio)).resolves.toMatchObject({ motivo: 'mensagem_superada' });
    await expect(responder(texto, UMA)).resolves.toMatchObject({ resultado: 'concluida' });
    expect(dubles.enviarMensagem).toHaveBeenCalledTimes(1);
  });

  describe('R-27: texto seguido de áudio na mesma rajada', () => {
    it.each(['autopilot', 'shadow'])(
      '%s: uma rodada só, que considera o texto e a transcrição',
      async (modoIa) => {
        await modo(modoIa);

        const texto = await inserir({ texto: 'Quero saber do pedido' });
        const audio = await inserir({ tipo: 'audio' });

        // A rodada do texto se adia (não chama a IA, não abre rodada); a do áudio sem texto é ignorada.
        await expect(responder(texto)).resolves.toMatchObject({ motivo: 'aguardando_transcricao' });

        expect(dubles.adiarRespostaDoBot).toHaveBeenCalledWith({
          tenantId,
          mensagemId: texto,
          adiamento: UMA,
        });

        await expect(responder(audio)).resolves.toMatchObject({ motivo: 'sem_texto' });
        expect(dubles.gerarRespostaIA).not.toHaveBeenCalled();

        // A transcrição fica pronta: o áudio responde com o histórico todo.
        await transcrever(audio);
        await expect(responder(audio)).resolves.toMatchObject({ resultado: 'concluida' });

        // O texto adiado volta e já está superado pelo áudio transcrito.
        await expect(responder(texto, UMA)).resolves.toMatchObject({
          motivo: 'mensagem_superada',
        });

        expect(dubles.gerarRespostaIA).toHaveBeenCalledTimes(1);
        expect(enviadoAoModelo()).toContain('Quero saber do pedido');
        expect(enviadoAoModelo()).toContain('Qual o horário?');
        await expect(rodadasDaConversa()).resolves.toBe(UMA);

        if (modoIa === 'autopilot') {
          expect(dubles.enviarMensagem).toHaveBeenCalledTimes(1);
        } else {
          expect(dubles.enviarMensagem).not.toHaveBeenCalled();
          await expect(rascunhosDaConversa()).resolves.toEqual([{ estado: 'pendente' }]);
        }
      },
    );

    it.each(['autopilot', 'shadow'])(
      '%s: áudio com a transcrição falha não trava; o texto responde sozinho',
      async (modoIa) => {
        await modo(modoIa);

        const texto = await inserir({ texto: 'Quero saber do pedido' });
        const audio = await inserir({ tipo: 'audio' });

        await expect(responder(texto)).resolves.toMatchObject({ motivo: 'aguardando_transcricao' });
        await falharTranscricao(audio);

        await expect(responder(texto, UMA)).resolves.toMatchObject({ resultado: 'concluida' });
        expect(dubles.gerarRespostaIA).toHaveBeenCalledTimes(1);
        expect(enviadoAoModelo()).toContain('Quero saber do pedido');

        if (modoIa === 'autopilot') {
          expect(dubles.enviarMensagem).toHaveBeenCalledTimes(1);
        } else {
          // O áudio chegou antes de a rodada abrir: estava no histórico e não supera o rascunho.
          await expect(rascunhosDaConversa()).resolves.toEqual([{ estado: 'pendente' }]);
        }
      },
    );

    it('passado o teto da espera, o texto responde; a transcrição atrasada não responde de novo', async () => {
      const texto = await inserir({
        texto: 'Quero saber do pedido',
        segundosAtras: ALEM_DO_TETO + 1,
      });
      const audio = await inserir({ tipo: 'audio', segundosAtras: ALEM_DO_TETO });

      await expect(responder(texto, UMA)).resolves.toMatchObject({ resultado: 'concluida' });
      expect(dubles.adiarRespostaDoBot).not.toHaveBeenCalled();

      await transcrever(audio);

      await expect(responder(audio)).resolves.toMatchObject({ motivo: 'rajada_ja_respondida' });
      expect(dubles.enviarMensagem).toHaveBeenCalledTimes(1);
    });

    it('adiamentos esgotados: responde com o que tem texto', async () => {
      const texto = await inserir({ texto: 'Quero saber do pedido' });

      await inserir({ tipo: 'audio' });

      await expect(responder(texto, ESPERA_DA_TRANSCRICAO.MAX_ADIAMENTOS)).resolves.toMatchObject({
        resultado: 'concluida',
      });

      expect(dubles.adiarRespostaDoBot).not.toHaveBeenCalled();
      expect(dubles.enviarMensagem).toHaveBeenCalledTimes(1);
    });

    it('o texto que cansou de esperar e o áudio recém-transcrito, juntos: uma rodada só', async () => {
      const texto = await inserir({ texto: 'Quero saber do pedido' });
      const audio = await inserir({ tipo: 'audio' });

      await transcrever(audio);

      const posses = await Promise.all(
        [texto, audio].map((mensagemId) =>
          tomarRodada(tenantId, {
            conversaId,
            mensagemId,
            posseSegundos: LIMITES_DA_RODADA.POSSE_SEGUNDOS,
          }),
        ),
      );

      expect(posses.filter(Boolean)).toHaveLength(UMA);
      await expect(rodadasDaConversa()).resolves.toBe(UMA);
    });
  });

  it('duas mensagens rápidas: a rodada aberta depois da segunda é a resposta das duas', async () => {
    const primeira = await inserir({ texto: 'Oi, tudo bem?' });
    const segunda = await inserir({ texto: 'Quero saber do pedido' });

    // A rodada da primeira foi aberta (a leitura da situação veio antes de a segunda chegar).
    await expect(
      tomarRodada(tenantId, {
        conversaId,
        mensagemId: primeira,
        posseSegundos: LIMITES_DA_RODADA.POSSE_SEGUNDOS,
      }),
    ).resolves.not.toBeNull();

    // A segunda não abre outra: nem pela leitura, nem pela tomada em paralelo.
    await expect(responder(segunda)).resolves.toMatchObject({ motivo: 'rajada_ja_respondida' });

    const tomadas = await Promise.all(
      Array.from({ length: PARALELAS }, () =>
        tomarRodada(tenantId, {
          conversaId,
          mensagemId: segunda,
          posseSegundos: LIMITES_DA_RODADA.POSSE_SEGUNDOS,
        }),
      ),
    );

    expect(tomadas).toEqual([null, null]);
    expect(dubles.gerarRespostaIA).not.toHaveBeenCalled();
    await expect(rodadasDaConversa()).resolves.toBe(UMA);
  });
});
