import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { MODULES } from '#api/modules.js';
import { encerrarCache } from '#core/cache/cache.js';
import { listarHistorico } from '#core/configuracao-tenant/configuracao-tenant.service.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { desregistrarConsumidor } from '#core/eventos/eventos.js';
import { obterApiPublica, registrarModulos } from '#core/registry/modules.js';
import { TenantManagement } from '#core/tenant/management.js';
import { buscarUsuarioBot } from '#core/tenant/usuario-bot.js';
import { devolverAoBot } from '#modules/nucleo/atendimento/bot/services/bot-na-conversa.service.js';
import { aprovarChamada } from '#modules/nucleo/atendimento/ferramentas/services/aprovacao.service.js';
import { definirAutonomiaDaFerramenta } from '#modules/nucleo/atendimento/ferramentas/services/configuracao.service.js';
import { processarPedidosDaRodada } from '#modules/nucleo/atendimento/ferramentas/services/executor.service.js';
import { rotinasDaRodada } from '#modules/nucleo/atendimento/rotinas/services/rotina-da-rodada.service.js';
import { ACOES_CRM, CRM_FEATURES, MODULO_CRM } from '#modules/nucleo/crm/constants.js';
import { salvarAcoesDoAssistente } from '#modules/nucleo/crm/services/acoes.service.js';
import { listarConfiguracaoCampos } from '#modules/nucleo/crm/services/configuracoes-campos.service.js';
import { mudarStatusDaOportunidade } from '#modules/nucleo/crm/services/oportunidades.service.js';
import { salvarPermissoes } from '#modules/nucleo/crm/services/permissoes.service.js';
import { reconciliarTenant } from '#modules/nucleo/crm/services/reconcile.service.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import { CHAVE_DOS_GATILHOS_DE_ETAPA, CONSUMIDOR_DAS_ETAPAS } from './constants.js';
import { ligarGanchoDasEtapas } from './registro.js';
import {
  processarEventosDasEtapas,
  registrarConsumidorDasEtapas,
} from './services/consumidor.service.js';
import {
  obterGatilhosDeEtapa,
  rotinaPreferidaDaConversa,
  salvarGatilhosDeEtapa,
} from './services/gatilhos.service.js';

/**
 * S2-A09 (C15 v0) contra o Postgres: a configuração por etapa (versionada no S2-A18, conferida ao
 * gravar e ao ler), o consumidor do C1 que para o bot quando uma PESSOA move o card, a decisão 7
 * (o bot nunca se cala sozinho; o movimento pedido pelo bot só anda e só para o bot com uma pessoa
 * aprovando), sair da etapa não devolve o bot, Ganho e Perdido, "Devolver ao bot", a rotina
 * preferida (inválida, de outro tenant, inativa) e o isolamento entre tenants.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com
 * `CRM_DB_TESTS=1`. Exige as migrations até a 0135.
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 180_000;
const TAMANHO_SUFIXO = 8;
const LIMITE_ALEATORIO = 1_000_000_000;
const DIGITOS_DO_NUMERO = 8;
/** Entrou, saiu (devolvido) e entrou de novo: dois transbordos. */
const DUAS_ENTRADAS = 2;

rodar('gatilhos de etapa (S2-A09, C15 v0) no banco', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const dona = randomUUID();
  const donoB = randomUUID();
  /** @type {Record<string, string>} */
  const canais = {};
  /** @type {Record<string, (...args: any[]) => Promise<any>>} */
  let api;
  /** @type {Record<string, import('#core/types/module.js').Ator>} */
  const bots = {};
  let rotinaAtiva = '';
  let rotinaInativa = '';
  let rotinaDoB = '';

  const donaA = () => ({
    tenantId: tenantA,
    usuarioId: dona,
    papel: ROLES.DONO,
    origem: 'usuario',
  });
  const donoDoB = () => ({
    tenantId: tenantB,
    usuarioId: donoB,
    papel: ROLES.DONO,
    origem: 'usuario',
  });

  const telefone = () =>
    `+55119${String(randomInt(LIMITE_ALEATORIO)).slice(0, DIGITOS_DO_NUMERO).padStart(DIGITOS_DO_NUMERO, '0')}`;

  /** Pessoa do CRM (nasce com o negócio aberto no funil padrão, pelo BOT) e uma conversa dela. */
  const conversaComPessoa = async (tenantId = tenantA) => {
    const { pessoaId } = await api.identificarOuCriarPessoa(bots[tenantId], {
      canal: 'whatsapp',
      telefone: telefone(),
      nome: 'Joana',
    });

    return { pessoaId, conversaId: await novaConversa(tenantId, pessoaId) };
  };

  const novaConversa = async (tenantId, pessoaId) => {
    const [{ id: contatoId }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo)
      VALUES (${tenantId}::uuid, ${canais[tenantId]}::uuid, ${`55119${randomInt(LIMITE_ALEATORIO)}`})
      RETURNING id::text`;
    const [{ id }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.conversas
        (tenant_id, canal_id, contato_id, lead_id, modo_ia, janela_24h_expira_em, ultima_mensagem_em, status)
      VALUES (${tenantId}::uuid, ${canais[tenantId]}::uuid, ${contatoId}::uuid, ${pessoaId}::uuid,
              'autopilot', now() + interval '1 day', now(), 'aberta')
      RETURNING id::text`;

    return id;
  };

  const negocioDe = async (tenantId, pessoaId) =>
    (
      await prisma.$queryRaw`
        SELECT id::text, status, pipeline_id::text AS pipeline
        FROM modulo_crm.crm_deal
        WHERE tenant_id = ${tenantId}::uuid AND lead_id = ${pessoaId}::uuid
        ORDER BY created_at LIMIT 1`
    )[0];

  /** As etapas ativas do funil do negócio, por categoria, na ordem. */
  const etapasDo = async (tenantId, negocio, categoria) =>
    prisma.$queryRaw`
      SELECT key, label FROM modulo_crm.crm_option
      WHERE tenant_id = ${tenantId}::uuid AND kind = 'status'
        AND pipeline_id = ${negocio.pipeline}::uuid AND category = ${categoria} AND is_active
      ORDER BY position`;

  const motivoDePerda = async (tenantId) =>
    (
      await prisma.$queryRaw`
        SELECT key FROM modulo_crm.crm_option
        WHERE tenant_id = ${tenantId}::uuid AND kind = 'motivo_perda' AND is_active
        ORDER BY position LIMIT 1`
    )[0].key;

  /** Uma pessoa da equipe move o card (o caminho do quadro e da ficha). */
  const moverComoPessoa = (tenantId, negocio, status, usuarioId, extra = {}) =>
    mudarStatusDaOportunidade(tenantId, negocio.id, { status, ...extra }, usuarioId, {
      papel: ROLES.DONO,
    });

  const estadoDa = async (conversaId) =>
    (
      await prisma.$queryRaw`
        SELECT aguardando_humano_desde IS NOT NULL AS aguardando, transbordo_gatilho AS gatilho,
          transbordo_motivo AS motivo, transbordo_termo AS termo
        FROM modulo_atendimento.conversas WHERE id = ${conversaId}::uuid`
    )[0];

  const eventosDeTransbordo = (tenantId, conversaId) =>
    prisma.$queryRaw`
      SELECT payload FROM modulo_atendimento.atendimento_event
      WHERE tenant_id = ${tenantId}::uuid AND tipo = 'conversa.transbordo'
        AND payload->>'conversaId' = ${conversaId}`;

  const novaRotina = async (tenantId, titulo, ativa) =>
    (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.rotinas (tenant_id, titulo, quando_usar, passos, ativa)
        VALUES (${tenantId}::uuid, ${titulo}, 'quando o cliente pedir proposta',
                'Confirme os itens, o prazo e mande a proposta pelo canal.', ${ativa})
        RETURNING id::text`
    )[0].id;

  const salvar = (etapas, ator = donaA(), extra = {}) =>
    salvarGatilhosDeEtapa(ator, { etapas, ...extra });

  const item = (negocio, etapa, extra = {}) => ({
    pipelineId: negocio.pipeline,
    etapa,
    pararBot: true,
    rotinaId: null,
    ...extra,
  });

  /** Uma rodada decidida na conversa (a chave da chamada da ferramenta é a rodada). */
  const rodada = async (conversaId) => {
    const [{ id: mensagemId }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.mensagens
        (tenant_id, conversa_id, canal_id, direcao, tipo, conteudo, external_id)
      VALUES (${tenantA}::uuid, ${conversaId}::uuid, ${canais[tenantA]}::uuid, 'entrada', 'texto',
              'Quero fechar', ${`wamid.SMOKE.ETAPA.${randomInt(LIMITE_ALEATORIO)}`})
      RETURNING id::text`;

    return (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.rodadas_bot
          (tenant_id, conversa_id, mensagem_id, estado, modo_ia, decisao, motivo, entrega)
        VALUES (${tenantA}::uuid, ${conversaId}::uuid, ${mensagemId}::uuid, 'concluida',
                'autopilot', 'responder', 'decisao_do_modelo', 'envio')
        RETURNING id::text`
    )[0].id;
  };

  /** O CRM do tenant: reconciliado, flag do assistente, as ações do BOT e os campos de mover. */
  async function reconciliarCrm(id) {
    await reconciliarTenant(id);
    await TenantManagement.atualizarFeaturesTenant(id, [CRM_FEATURES.ASSISTENTE]);

    await salvarAcoesDoAssistente(id, {
      [ACOES_CRM.PESSOA_LER]: true,
      [ACOES_CRM.OPORTUNIDADE_MOVER]: true,
      [ACOES_CRM.OPORTUNIDADE_GANHAR]: true,
      [ACOES_CRM.OPORTUNIDADE_PERDER]: true,
    });

    const campos = await listarConfiguracaoCampos(id);
    const porId = Object.fromEntries(
      campos
        .filter((campo) => ['nome', 'status', 'motivoPerda'].includes(campo.chave))
        .map((campo) => [campo.id, 'edit']),
    );

    await salvarPermissoes(id, { BOT: porId });
  }

  beforeAll(async () => {
    registrarModulos(MODULES);
    ligarGanchoDasEtapas();
    api = /** @type {any} */ (obterApiPublica(MODULO_CRM));

    for (const [id, dono] of [
      [tenantA, dona],
      [tenantB, donoB],
    ]) {
      await prisma.tenant.create({
        data: {
          id,
          nome: 'SMOKE etapas',
          subdomain: `smoke-etp-${id.slice(0, TAMANHO_SUFIXO)}`,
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
        data: [
          { tenantId: id, moduleKey: 'atendimento' },
          { tenantId: id, moduleKey: MODULO_CRM },
        ],
      });

      await reconciliarCrm(id);

      bots[id] = {
        tenantId: id,
        usuarioId: /** @type {string} */ (await buscarUsuarioBot(id)),
        papel: ROLES.BOT,
        origem: 'bot',
      };

      canais[id] = (
        await prisma.$queryRaw`
          INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
          VALUES (${id}::uuid, 'whatsapp', 'Canal SMOKE', ${`97${randomInt(LIMITE_ALEATORIO)}`}, 'ativo')
          RETURNING id::text`
      )[0].id;
    }

    rotinaAtiva = await novaRotina(tenantA, 'Fechar proposta', true);
    rotinaInativa = await novaRotina(tenantA, 'Rotina desligada', false);
    rotinaDoB = await novaRotina(tenantB, 'Rotina do outro tenant', true);

    // O consumidor nasce do "agora" (C1): registrado antes dos movimentos do teste.
    // Só o consumidor das etapas é gravado (na primeira rodada, no beforeEach): sincronizar todos
    // gravaria também o do quadro, que ninguém roda no teste, e seguraria a limpeza do C1.
    registrarConsumidorDasEtapas();
  });

  beforeEach(async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    // Cada teste parte sem gatilhos (uma versão nova, vazia) e com o cursor em dia.
    await salvar([]);
    await processarEventosDasEtapas();
  });

  afterAll(async () => {
    desregistrarConsumidor(CONSUMIDOR_DAS_ETAPAS.NOME);

    await prisma.$executeRaw`
      DELETE FROM public.evento_consumidor WHERE nome = ${CONSUMIDOR_DAS_ETAPAS.NOME}`;

    for (const id of [tenantA, tenantB]) {
      await prisma.$executeRaw`DELETE FROM modulo_crm.crm_deal WHERE tenant_id = ${id}::uuid`;
      await prisma.$executeRaw`DELETE FROM modulo_crm.leads WHERE tenant_id = ${id}::uuid`;
      await prisma.$executeRaw`DELETE FROM modulo_crm.crm_event WHERE tenant_id = ${id}::uuid`;
    }

    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
    await encerrarCache();
  });

  it('a tela: funis e etapas do tenant, rotinas ativas e nada marcado', async () => {
    const visao = await obterGatilhosDeEtapa(tenantA);

    expect(visao.versao).toBeGreaterThan(0);
    expect(visao.ignorados).toBe(0);
    expect(visao.funis.length).toBeGreaterThan(0);
    expect(visao.rotinas).toEqual([{ id: rotinaAtiva, titulo: 'Fechar proposta' }]);

    expect(visao.funis.flatMap((funil) => funil.etapas).every((etapa) => !etapa.pararBot)).toBe(
      true,
    );
  });

  it('gravar versiona (autor e data) e recusa rotina inativa, de outro tenant, etapa inexistente e versão velha', async () => {
    const { pessoaId } = await conversaComPessoa();
    const negocio = await negocioDe(tenantA, pessoaId);
    const [, negociacao] = await etapasDo(tenantA, negocio, 'aberto');

    const antes = (await obterGatilhosDeEtapa(tenantA)).versao;
    const historicoAntes = (await listarHistorico(tenantA, CHAVE_DOS_GATILHOS_DE_ETAPA)).length;
    const salvo = await salvar(
      [item(negocio, negociacao.key, { rotinaId: rotinaAtiva })],
      donaA(),
      {
        versaoAtual: antes,
      },
    );

    expect(salvo.versao).toBe(antes + 1);
    expect(salvo.atualizadoPor).toBe(dona);

    const etapa = salvo.funis
      .find((funil) => funil.id === negocio.pipeline)
      .etapas.find((linha) => linha.chave === negociacao.key);

    expect(etapa).toMatchObject({ pararBot: true, rotinaId: rotinaAtiva });

    for (const [rotinaId, campo] of [
      [rotinaInativa, 'etapas.0.rotinaId'],
      [rotinaDoB, 'etapas.0.rotinaId'],
    ]) {
      await expect(salvar([item(negocio, negociacao.key, { rotinaId })])).rejects.toMatchObject({
        statusCode: HTTP_STATUS.BAD_REQUEST,
        fields: { [campo]: [expect.stringContaining('rotina ativa')] },
      });
    }

    await expect(salvar([item(negocio, 'nao_existe')])).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      fields: { 'etapas.0.etapa': [expect.any(String)] },
    });

    await expect(
      salvar([item(negocio, negociacao.key)], donaA(), { versaoAtual: antes }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.CONFLICT });

    // Nada mais passou: uma versão nova só, no histórico do S2-A18, com a autora.
    expect((await obterGatilhosDeEtapa(tenantA)).versao).toBe(antes + 1);

    const historico = await listarHistorico(tenantA, CHAVE_DOS_GATILHOS_DE_ETAPA);

    expect(historico).toHaveLength(historicoAntes + 1);
    expect(historico[0]).toMatchObject({ versao: antes + 1, autor: { id: dona } });
  });

  it('isolamento: o tenant B não vê nem usa o funil, a etapa ou a rotina do A', async () => {
    const { pessoaId } = await conversaComPessoa();
    const negocioA = await negocioDe(tenantA, pessoaId);
    const [, etapaA] = await etapasDo(tenantA, negocioA, 'aberto');

    await salvar([item(negocioA, etapaA.key, { rotinaId: rotinaAtiva })]);

    // O B tentando gravar o funil do A: o funil não existe para ele.
    await expect(salvar([item(negocioA, etapaA.key)], donoDoB())).rejects.toMatchObject({
      fields: { 'etapas.0.pipelineId': [expect.any(String)] },
    });

    const visaoB = await obterGatilhosDeEtapa(tenantB);

    expect(visaoB.versao).toBe(0);
    expect(visaoB.funis.map((funil) => funil.id)).not.toContain(negocioA.pipeline);
    expect(visaoB.rotinas.map((rotina) => rotina.id)).toEqual([rotinaDoB]);

    // O card do B entrando numa etapa de mesmo nome não para o bot do B.
    const doB = await conversaComPessoa(tenantB);
    const negocioB = await negocioDe(tenantB, doB.pessoaId);
    const [, etapaB] = await etapasDo(tenantB, negocioB, 'aberto');

    await moverComoPessoa(tenantB, negocioB, etapaB.key, donoB);
    await processarEventosDasEtapas();

    expect((await estadoDa(doB.conversaId)).aguardando).toBe(false);
  });

  it('uma PESSOA move o card para a etapa: o bot para em todas as conversas abertas dela, com evento e auditoria', async () => {
    const { pessoaId, conversaId } = await conversaComPessoa();
    const outraConversa = await novaConversa(tenantA, pessoaId);
    const negocio = await negocioDe(tenantA, pessoaId);
    const [, negociacao] = await etapasDo(tenantA, negocio, 'aberto');

    await salvar([item(negocio, negociacao.key)]);
    await moverComoPessoa(tenantA, negocio, negociacao.key, dona);
    await processarEventosDasEtapas();

    for (const id of [conversaId, outraConversa]) {
      expect(await estadoDa(id)).toEqual({
        aguardando: true,
        gatilho: 'etapa',
        motivo: 'etapa_parar_bot',
        termo: negociacao.label,
      });

      const [evento] = await eventosDeTransbordo(tenantA, id);

      expect(evento.payload).toMatchObject({ gatilho: 'etapa', motivo: 'etapa_parar_bot' });
    }

    const historico = await prisma.$queryRaw`
      SELECT gatilho, motivo, termo FROM modulo_atendimento.transbordos
      WHERE conversa_id = ${conversaId}::uuid`;

    expect(historico).toEqual([
      { gatilho: 'etapa', motivo: 'etapa_parar_bot', termo: negociacao.label },
    ]);

    // Reprocessar (at-least-once) não duplica.
    await processarEventosDasEtapas();
    expect(await eventosDeTransbordo(tenantA, conversaId)).toHaveLength(1);
  });

  it('sair da etapa não devolve o bot; "Devolver ao bot" devolve; entrar de novo para de novo', async () => {
    const { pessoaId, conversaId } = await conversaComPessoa();
    const negocio = await negocioDe(tenantA, pessoaId);
    const [primeira, negociacao] = await etapasDo(tenantA, negocio, 'aberto');

    await salvar([item(negocio, negociacao.key)]);
    await moverComoPessoa(tenantA, negocio, negociacao.key, dona);
    await processarEventosDasEtapas();

    expect((await estadoDa(conversaId)).aguardando).toBe(true);

    // Sai da etapa: a conversa continua com a equipe (decisão 7).
    await moverComoPessoa(tenantA, negocio, primeira.key, dona);
    await processarEventosDasEtapas();

    expect((await estadoDa(conversaId)).aguardando).toBe(true);

    // A pessoa devolve ao bot (reversível).
    await devolverAoBot({ tenantId: tenantA, userId: dona, role: ROLES.DONO }, conversaId);

    expect((await estadoDa(conversaId)).aguardando).toBe(false);

    // Card parado fora da etapa: nada muda.
    await processarEventosDasEtapas();
    expect((await estadoDa(conversaId)).aguardando).toBe(false);

    // Entrar de novo é outra entrada: para de novo.
    await moverComoPessoa(tenantA, negocio, negociacao.key, dona);
    await processarEventosDasEtapas();

    expect((await estadoDa(conversaId)).aguardando).toBe(true);
    expect(await eventosDeTransbordo(tenantA, conversaId)).toHaveLength(DUAS_ENTRADAS);
  });

  it('etapa sem "parar o bot" e movimento do sistema não param nada', async () => {
    const { pessoaId, conversaId } = await conversaComPessoa();
    const negocio = await negocioDe(tenantA, pessoaId);
    const [, negociacao, terceira] = await etapasDo(tenantA, negocio, 'aberto');

    await salvar([item(negocio, terceira.key, { pararBot: false, rotinaId: rotinaAtiva })]);
    await moverComoPessoa(tenantA, negocio, negociacao.key, dona);
    await processarEventosDasEtapas();
    await moverComoPessoa(tenantA, negocio, terceira.key, dona);
    await processarEventosDasEtapas();

    expect((await estadoDa(conversaId)).aguardando).toBe(false);

    // Sistema (sem autor) entrando numa etapa que para o bot: não para (só pessoa para).
    await salvar([item(negocio, negociacao.key)]);
    await moverComoPessoa(tenantA, negocio, negociacao.key, null);
    await processarEventosDasEtapas();

    expect((await estadoDa(conversaId)).aguardando).toBe(false);
  });

  it('Ganho e Perdido com "parar o bot": a pessoa que ganha ou perde para o bot', async () => {
    const ganhou = await conversaComPessoa();
    const perdeu = await conversaComPessoa();
    const negocioGanho = await negocioDe(tenantA, ganhou.pessoaId);
    const negocioPerdido = await negocioDe(tenantA, perdeu.pessoaId);
    const [ganho] = await etapasDo(tenantA, negocioGanho, 'ganho');
    const [perdido] = await etapasDo(tenantA, negocioPerdido, 'perdido');

    await salvar([item(negocioGanho, ganho.key), item(negocioPerdido, perdido.key)]);
    await moverComoPessoa(tenantA, negocioGanho, ganho.key, dona);

    await moverComoPessoa(tenantA, negocioPerdido, perdido.key, dona, {
      motivoPerda: await motivoDePerda(tenantA),
    });

    await processarEventosDasEtapas();

    expect(await estadoDa(ganhou.conversaId)).toMatchObject({ aguardando: true, gatilho: 'etapa' });
    expect(await estadoDa(perdeu.conversaId)).toMatchObject({ aguardando: true, gatilho: 'etapa' });
  });

  it('decisão 7: o BOT nunca para o bot sozinho; o pedido vira sugestão e só a aprovação de uma pessoa move e para', async () => {
    const { pessoaId, conversaId } = await conversaComPessoa();
    const negocio = await negocioDe(tenantA, pessoaId);
    const [, negociacao, terceira] = await etapasDo(tenantA, negocio, 'aberto');

    await salvar([item(negocio, negociacao.key)]);

    // O "parar o bot" acende de verdade na leitura do movimento (gancho do C13).
    expect(
      await api.resolverMovimentoDeEtapa(bots[tenantA], { pessoaId, etapa: negociacao.key }),
    ).toMatchObject({ pararBotAoEntrar: true, exigeConfirmacaoHumana: true });

    expect(
      await api.resolverMovimentoDeEtapa(bots[tenantA], { pessoaId, etapa: terceira.key }),
    ).toMatchObject({ pararBotAoEntrar: false, exigeConfirmacaoHumana: false });

    // Sem aprovação, o CRM recusa e nada grava.
    await expect(
      api.moverEtapaDaOportunidade(bots[tenantA], { pessoaId, etapa: negociacao.key }),
    ).rejects.toMatchObject({ details: { motivo: 'confirmacao_humana_obrigatoria' } });

    // Pelo motor, mesmo em "Faz sozinho" no autopilot: vira sugestão.
    await definirAutonomiaDaFerramenta(tenantA, 'mover_etapa', {
      autonomia: 'autonomo',
      usuarioId: dona,
    });

    const [pedido] = await processarPedidosDaRodada({
      tenantId: tenantA,
      conversa: { id: conversaId, modoIa: 'autopilot', pessoaId },
      rodadaId: await rodada(conversaId),
      texto: JSON.stringify({
        decisao: 'responder',
        resposta: 'Vou seguir com a proposta.',
        ferramentas: [{ nome: 'mover_etapa', entrada: { etapa: negociacao.key } }],
      }),
      oferecidas: ['mover_etapa'],
    });

    expect(pedido.situacao).toBe('sugerida');
    expect((await negocioDe(tenantA, pessoaId)).status).toBe(negocio.status);
    expect((await estadoDa(conversaId)).aguardando).toBe(false);

    // A pessoa aprova: move como dela e o bot para (gancho), com o gatilho da etapa.
    const aprovada = await aprovarChamada(
      { tenantId: tenantA, userId: dona, role: ROLES.DONO },
      conversaId,
      pedido.chamadaId,
    );

    expect(aprovada.situacao).toBe('executada');
    expect(aprovada.saida).toMatchObject({ botPausado: true });
    expect((await negocioDe(tenantA, pessoaId)).status).toBe(negociacao.key);
    expect(await estadoDa(conversaId)).toMatchObject({ aguardando: true, gatilho: 'etapa' });

    // O evento do CRM (autor BOT) não para nada de novo: só um transbordo.
    await processarEventosDasEtapas();
    expect(await eventosDeTransbordo(tenantA, conversaId)).toHaveLength(1);
  });

  it('o BOT movendo (autônomo) para etapa sem a marca não cala o bot, e o evento dele é ignorado', async () => {
    const { pessoaId, conversaId } = await conversaComPessoa();
    const negocio = await negocioDe(tenantA, pessoaId);
    const [, negociacao] = await etapasDo(tenantA, negocio, 'aberto');

    await api.moverEtapaDaOportunidade(bots[tenantA], { pessoaId, etapa: negociacao.key });

    // O dono marca a etapa DEPOIS do movimento do bot: o evento do bot continua não parando.
    await salvar([item(negocio, negociacao.key)]);
    await processarEventosDasEtapas();

    expect((await estadoDa(conversaId)).aguardando).toBe(false);
  });

  it('rotina preferida: a da etapa do negócio aberto; inativa, apagada ou sem negócio, nenhuma', async () => {
    const { pessoaId, conversaId } = await conversaComPessoa();
    const negocio = await negocioDe(tenantA, pessoaId);

    expect(await rotinaPreferidaDaConversa(tenantA, conversaId)).toBeNull();

    await salvar([item(negocio, negocio.status, { pararBot: false, rotinaId: rotinaAtiva })]);

    expect(await rotinaPreferidaDaConversa(tenantA, conversaId)).toBe(rotinaAtiva);

    // Na rodada: entra na lista curta marcada como sugestão (o modelo ainda decide).
    const preparo = await rotinasDaRodada(tenantA, conversaId);

    expect(preparo.rotinas.find((rotina) => rotina.id === rotinaAtiva)).toMatchObject({
      preferidaNaEtapa: true,
    });

    // Desativada depois de escolhida: a leitura ignora e a tela avisa.
    await prisma.$executeRaw`
      UPDATE modulo_atendimento.rotinas SET ativa = false WHERE id = ${rotinaAtiva}::uuid`;

    expect(await rotinaPreferidaDaConversa(tenantA, conversaId)).toBeNull();

    const etapa = (await obterGatilhosDeEtapa(tenantA)).funis
      .find((funil) => funil.id === negocio.pipeline)
      .etapas.find((linha) => linha.chave === negocio.status);

    expect(etapa).toMatchObject({ rotinaId: null, rotinaIndisponivel: true });

    await prisma.$executeRaw`
      UPDATE modulo_atendimento.rotinas SET ativa = true WHERE id = ${rotinaAtiva}::uuid`;

    // Conversa de outro tenant ou sem pessoa: nenhuma.
    expect(await rotinaPreferidaDaConversa(tenantB, conversaId)).toBeNull();
  });
});
