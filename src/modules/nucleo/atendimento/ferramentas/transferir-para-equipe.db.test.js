import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { MODULES } from '#api/modules.js';
import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { obterApiPublica, registrarModulos } from '#core/registry/modules.js';
import { TenantManagement } from '#core/tenant/management.js';
import { buscarUsuarioBot } from '#core/tenant/usuario-bot.js';
import { transferenciaDoTransbordo } from '#modules/nucleo/atendimento/transbordo/services/transferencia.service.js';
import { ACOES_CRM, CRM_FEATURES, MODULO_CRM } from '#modules/nucleo/crm/constants.js';
import { salvarAcoesDoAssistente } from '#modules/nucleo/crm/services/acoes.service.js';
import { listarConfiguracaoCampos } from '#modules/nucleo/crm/services/configuracoes-campos.service.js';
import { salvarPermissoes } from '#modules/nucleo/crm/services/permissoes.service.js';
import { reconciliarTenant } from '#modules/nucleo/crm/services/reconcile.service.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import { aprovarChamada } from './services/aprovacao.service.js';
import { definirAutonomiaDaFerramenta } from './services/configuracao.service.js';
import { ferramentasParaOModelo, processarPedidosDaRodada } from './services/executor.service.js';

/**
 * S2-AJ03 (b) contra o Postgres: a ferramenta `transferir_para_equipe` pelo motor do C13, com a
 * API do CRM de verdade. Cobre: liberação desligada por padrão, transbordo com o evento
 * `conversa.transbordo` do C1 e o resumo na conversa e na auditoria, sem `etapaDestino` (a etapa
 * não muda), com etapa aberta (move), ganho/perdido (nunca), etapa que para o bot (só com uma
 * pessoa aprovando), modo sombra da conversa, idempotência da rodada e isolamento de tenant.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com
 * `CRM_DB_TESTS=1`. Exige as migrations do atendimento (0082, 0113).
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

/** Etapas que o teste finge serem "para o bot ao entrar" (a configuração é do S2-A09). */
const etapasQueParamOBot = vi.hoisted(() => new Set());

vi.mock('#modules/nucleo/crm/adapters/crm-options.repository.js', async (importOriginal) => {
  const original = await importOriginal();

  return {
    ...original,
    buscarStatusDoPipeline: async (tenantId, pipelineId) =>
      (await original.buscarStatusDoPipeline(tenantId, pipelineId)).map((opcao) =>
        etapasQueParamOBot.has(opcao.key) ? { ...opcao, pararBotAoEntrar: true } : opcao,
      ),
  };
});

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const LIMITE_ALEATORIO = 1_000_000_000;
const DIGITOS_DO_NUMERO = 8;
const FERRAMENTA = 'transferir_para_equipe';
const RESUMO =
  'Joana, de Itu, quer 3 kits pro para a loja nova e precisa receber em 10 dias; já pediu proposta.';

rodar('transferir_para_equipe (S2-AJ03 b) no banco', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const dona = randomUUID();
  const donoB = randomUUID();
  let canalA = '';
  /** @type {Record<string, (...args: any[]) => Promise<any>>} */
  let api;
  /** @type {import('#core/types/module.js').Ator} */
  let ator;

  const leitorA = () => ({ tenantId: tenantA, userId: dona, role: ROLES.DONO });

  /** Pessoa do CRM (nasce com o negócio aberto no funil padrão) e a conversa ligada a ela. */
  const conversaComPessoa = async (modoIa = 'autopilot') => {
    const { pessoaId } = await api.identificarOuCriarPessoa(ator, {
      canal: 'whatsapp',
      telefone: `+55119${String(randomInt(LIMITE_ALEATORIO)).slice(0, DIGITOS_DO_NUMERO).padStart(DIGITOS_DO_NUMERO, '0')}`,
      nome: 'Joana',
    });
    const [{ id: contatoId }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo)
      VALUES (${tenantA}::uuid, ${canalA}::uuid, ${`55119${randomInt(LIMITE_ALEATORIO)}`})
      RETURNING id::text`;
    const [{ id: conversaId }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.conversas
        (tenant_id, canal_id, contato_id, lead_id, modo_ia, janela_24h_expira_em, ultima_mensagem_em, status)
      VALUES (${tenantA}::uuid, ${canalA}::uuid, ${contatoId}::uuid, ${pessoaId}::uuid, ${modoIa},
              now() + interval '1 day', now(), 'aberta')
      RETURNING id::text`;

    return { conversaId, pessoaId, modoIa };
  };

  /** Uma rodada decidida na conversa (a chave da chamada é a rodada). */
  const rodada = async (conversaId, modoIa) => {
    const [{ id: mensagemId }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.mensagens
        (tenant_id, conversa_id, canal_id, direcao, tipo, conteudo, external_id)
      VALUES (${tenantA}::uuid, ${conversaId}::uuid, ${canalA}::uuid, 'entrada', 'texto',
              'Quero fechar', ${`wamid.SMOKE.TRANSF.${randomInt(LIMITE_ALEATORIO)}`})
      RETURNING id::text`;

    return (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.rodadas_bot
          (tenant_id, conversa_id, mensagem_id, estado, modo_ia, decisao, motivo, entrega)
        VALUES (${tenantA}::uuid, ${conversaId}::uuid, ${mensagemId}::uuid, 'concluida', ${modoIa},
                'responder', 'decisao_do_modelo', 'envio')
        RETURNING id::text`
    )[0].id;
  };

  /** O modelo pede a ferramenta no JSON da decisão de uma rodada nova da conversa. */
  const pedir = async ({ conversaId, pessoaId, modoIa }, entrada, rodadaId = null) => {
    const daRodada = rodadaId ?? (await rodada(conversaId, modoIa));
    const [resultado] = await processarPedidosDaRodada({
      tenantId: tenantA,
      conversa: { id: conversaId, modoIa, pessoaId },
      rodadaId: daRodada,
      texto: JSON.stringify({
        decisao: 'responder',
        resposta: 'Vou chamar a equipe para seguir com você.',
        ferramentas: [{ nome: FERRAMENTA, entrada: { resumo: RESUMO, ...entrada } }],
      }),
      oferecidas: [FERRAMENTA],
    });

    return { ...resultado, rodadaId: daRodada };
  };

  const liberar = (autonomia) =>
    definirAutonomiaDaFerramenta(tenantA, FERRAMENTA, { autonomia, usuarioId: dona });

  const estadoDa = async (conversaId) =>
    (
      await prisma.$queryRaw`
        SELECT aguardando_humano_desde IS NOT NULL AS aguardando, transbordo_gatilho AS gatilho,
          transbordo_motivo AS motivo
        FROM modulo_atendimento.conversas WHERE id = ${conversaId}::uuid`
    )[0];

  const transbordos = (conversaId) =>
    prisma.$queryRaw`
      SELECT motivo, gatilho, rodada_id::text AS "rodadaId"
      FROM modulo_atendimento.transbordos WHERE conversa_id = ${conversaId}::uuid`;

  const eventosDeTransbordo = (conversaId) =>
    prisma.$queryRaw`
      SELECT payload FROM modulo_atendimento.atendimento_event
      WHERE tenant_id = ${tenantA}::uuid AND tipo = 'conversa.transbordo'
        AND payload->>'conversaId' = ${conversaId}`;

  const negocioDe = async (pessoaId) =>
    (
      await prisma.$queryRaw`
        SELECT id::text, status, status_category AS categoria, pipeline_id::text AS pipeline
        FROM modulo_crm.crm_deal
        WHERE tenant_id = ${tenantA}::uuid AND lead_id = ${pessoaId}::uuid
        ORDER BY created_at LIMIT 1`
    )[0];

  /** Uma etapa do funil do negócio, pela categoria, diferente da atual. */
  const etapaDo = async (negocio, categoria) =>
    (
      await prisma.$queryRaw`
        SELECT key, label FROM modulo_crm.crm_option
        WHERE tenant_id = ${tenantA}::uuid AND kind = 'status'
          AND pipeline_id = ${negocio.pipeline}::uuid AND category = ${categoria} AND is_active
          AND key <> ${negocio.status}
        ORDER BY position LIMIT 1`
    )[0];

  beforeAll(async () => {
    registrarModulos(MODULES);
    api = /** @type {any} */ (obterApiPublica(MODULO_CRM));

    for (const [id, dono] of [
      [tenantA, dona],
      [tenantB, donoB],
    ]) {
      await prisma.tenant.create({
        data: {
          id,
          nome: 'SMOKE transferir',
          subdomain: `smoke-trf-${id.slice(0, TAMANHO_SUFIXO)}`,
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
    }

    ator = {
      tenantId: tenantA,
      usuarioId: /** @type {string} */ (await buscarUsuarioBot(tenantA)),
      papel: ROLES.BOT,
      origem: 'bot',
    };

    canalA = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
        VALUES (${tenantA}::uuid, 'whatsapp', 'Canal SMOKE', ${`96${randomInt(LIMITE_ALEATORIO)}`}, 'ativo')
        RETURNING id::text`
    )[0].id;
  });

  /** O CRM do tenant: reconciliado, flag do assistente, as ações de ler e mover e a Etapa. */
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

  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    etapasQueParamOBot.clear();
  });

  afterAll(async () => {
    for (const id of [tenantA, tenantB]) {
      await prisma.$executeRaw`DELETE FROM modulo_crm.crm_deal WHERE tenant_id = ${id}::uuid`;
      await prisma.$executeRaw`DELETE FROM modulo_crm.leads WHERE tenant_id = ${id}::uuid`;
      await prisma.$executeRaw`DELETE FROM modulo_crm.crm_event WHERE tenant_id = ${id}::uuid`;
    }

    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
    await encerrarCache();
  });

  it('desligada por padrão: o modelo não a vê e o pedido é recusado sem transbordo', async () => {
    expect((await ferramentasParaOModelo(tenantA)).map((f) => f.nome)).not.toContain(FERRAMENTA);

    const conversa = await conversaComPessoa();
    const resultado = await pedir(conversa, { motivo: 'quer_fechar' });

    expect(resultado).toMatchObject({ situacao: 'recusada', codigo: 'ferramenta_nao_liberada' });
    expect((await estadoDa(conversa.conversaId)).aguardando).toBe(false);
  });

  it('sem etapaDestino ("Faz sozinho", autopilot): transborda com o evento do C1; a etapa não muda', async () => {
    await liberar('autonomo');

    const conversa = await conversaComPessoa();
    const antes = await negocioDe(conversa.pessoaId);
    const resultado = await pedir(conversa, { motivo: 'quer_fechar' });

    expect(resultado.situacao).toBe('executada');

    expect(await estadoDa(conversa.conversaId)).toEqual({
      aguardando: true,
      gatilho: 'regra',
      motivo: 'quer_fechar',
    });

    expect(await transbordos(conversa.conversaId)).toEqual([
      { motivo: 'quer_fechar', gatilho: 'regra', rodadaId: resultado.rodadaId },
    ]);

    const [evento] = await eventosDeTransbordo(conversa.conversaId);

    expect(evento.payload).toMatchObject({ motivo: 'quer_fechar', rodadaId: resultado.rodadaId });
    expect((await negocioDe(conversa.pessoaId)).status).toBe(antes.status);

    // O resumo natural, o motivo e a etapa ficam para o atendente e na auditoria (C13).
    expect(await transferenciaDoTransbordo(tenantA, conversa.conversaId)).toMatchObject({
      resumo: RESUMO,
      motivo: 'quer_fechar',
      rotuloDoMotivo: 'quer fechar',
      etapaDestino: null,
      etapa: 'nao_pedida',
    });

    const [auditoria] = await prisma.$queryRaw`
      SELECT c.entrada, a.saida FROM modulo_atendimento.ferramentas_chamadas c
      JOIN modulo_atendimento.ferramentas_auditoria a ON a.chamada_id = c.id AND a.tipo = 'executada'
      WHERE c.id = ${resultado.chamadaId}::uuid`;

    expect(auditoria.entrada).toEqual({ resumo: RESUMO, motivo: 'quer_fechar' });
    expect(auditoria.saida).toMatchObject({ transferida: true, etapa: { situacao: 'nao_pedida' } });
  });

  it('idempotente por rodada: o mesmo pedido de novo não cria outra chamada nem outro transbordo', async () => {
    await liberar('autonomo');

    const conversa = await conversaComPessoa();
    const primeira = await pedir(conversa, { motivo: 'pediu_orcamento' });
    const repetida = await pedir(conversa, { motivo: 'pediu_orcamento' }, primeira.rodadaId);

    expect(repetida.chamadaId).toBe(primeira.chamadaId);
    expect(await transbordos(conversa.conversaId)).toHaveLength(1);
    expect(await eventosDeTransbordo(conversa.conversaId)).toHaveLength(1);
  });

  it('com etapaDestino aberta: transborda e move o negócio pela regra do mover_etapa', async () => {
    await liberar('autonomo');

    const conversa = await conversaComPessoa();
    const destino = await etapaDo(await negocioDe(conversa.pessoaId), 'aberto');
    const resultado = await pedir(conversa, {
      motivo: 'lead_qualificado',
      etapaDestino: destino.label,
    });

    expect(resultado.situacao).toBe('executada');
    expect((await estadoDa(conversa.conversaId)).aguardando).toBe(true);
    expect((await negocioDe(conversa.pessoaId)).status).toBe(destino.key);

    expect(await transferenciaDoTransbordo(tenantA, conversa.conversaId)).toMatchObject({
      etapaDestino: destino.label,
      etapa: 'movida',
    });
  });

  it('decisão 7: ganho e perdido nunca por aqui (a etapa é recusada, a transferência segue)', async () => {
    await liberar('autonomo');

    for (const categoria of ['ganho', 'perdido']) {
      const conversa = await conversaComPessoa();
      const antes = await negocioDe(conversa.pessoaId);
      const destino = await etapaDo(antes, categoria);
      const resultado = await pedir(conversa, { motivo: 'quer_fechar', etapaDestino: destino.key });

      expect(resultado.situacao).toBe('executada');
      expect((await estadoDa(conversa.conversaId)).aguardando).toBe(true);
      expect(await negocioDe(conversa.pessoaId)).toMatchObject({ status: antes.status });

      // Perdido sem motivo nem chega a resolver (`nao_movida`); com motivo seria `recusada`.
      expect(['recusada', 'nao_movida']).toContain(
        (await transferenciaDoTransbordo(tenantA, conversa.conversaId))?.etapa,
      );
    }
  });

  it('decisão 7: etapa que para o bot vira sugestão mesmo em "Faz sozinho"; só anda com uma pessoa aprovando', async () => {
    await liberar('autonomo');

    const conversa = await conversaComPessoa();
    const destino = await etapaDo(await negocioDe(conversa.pessoaId), 'aberto');

    etapasQueParamOBot.add(destino.key);

    const sugerida = await pedir(conversa, {
      motivo: 'lead_qualificado',
      etapaDestino: destino.key,
    });

    expect(sugerida.situacao).toBe('sugerida');
    // Nada aconteceu ainda: nem transbordo, nem etapa (o bot nunca se cala sozinho).
    expect((await estadoDa(conversa.conversaId)).aguardando).toBe(false);
    expect((await negocioDe(conversa.pessoaId)).status).not.toBe(destino.key);

    const item = await aprovarChamada(leitorA(), conversa.conversaId, sugerida.chamadaId);

    expect(item).toMatchObject({ situacao: 'executada', decisao: { por: { id: dona } } });
    expect((await estadoDa(conversa.conversaId)).aguardando).toBe(true);
    expect((await negocioDe(conversa.pessoaId)).status).toBe(destino.key);
  });

  it('conversa em modo sombra (piloto): sugestão; aprovada, transborda', async () => {
    await liberar('autonomo');

    const conversa = await conversaComPessoa('shadow');
    const sugerida = await pedir(conversa, { motivo: 'precisa_de_especialista' });

    expect(sugerida.situacao).toBe('sugerida');
    expect((await estadoDa(conversa.conversaId)).aguardando).toBe(false);

    await aprovarChamada(leitorA(), conversa.conversaId, sugerida.chamadaId);

    expect(await estadoDa(conversa.conversaId)).toMatchObject({
      aguardando: true,
      motivo: 'precisa_de_especialista',
    });
  });

  it('pedido_do_cliente mantém o gatilho de mesmo nome (TRA-01)', async () => {
    await liberar('autonomo');

    const conversa = await conversaComPessoa();

    await pedir(conversa, { motivo: 'pedido_do_cliente' });

    expect(await estadoDa(conversa.conversaId)).toMatchObject({
      gatilho: 'pedido_do_cliente',
      motivo: 'pedido_do_cliente',
    });
  });

  it('isolamento de tenant: o outro tenant não lê a transferência nem aprova a chamada', async () => {
    await liberar('sombra');

    const conversa = await conversaComPessoa('shadow');
    const sugerida = await pedir(conversa, { motivo: 'outro' });

    expect(await transferenciaDoTransbordo(tenantB, conversa.conversaId)).toBeNull();

    await expect(
      aprovarChamada(
        { tenantId: tenantB, userId: donoB, role: ROLES.DONO },
        conversa.conversaId,
        sugerida.chamadaId,
      ),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });

    expect((await estadoDa(conversa.conversaId)).aguardando).toBe(false);
  });
});
