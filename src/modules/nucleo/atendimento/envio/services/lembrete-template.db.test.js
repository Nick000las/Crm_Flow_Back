/* eslint-disable no-magic-numbers -- fixtures de telefone e quantidades */
import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { invalidarFeatures } from '#core/tenant/feature-flags.js';
import { invalidarAcessoModulo } from '#core/tenant/module-access.js';

import { ATENDIMENTO_FEATURES, MODULO_ATENDIMENTO } from '../../constants.js';
import {
  enviarTemplateDeLembrete,
  estadoDasMensagens,
  listarTemplatesParaLembrete,
} from './lembrete-template.service.js';

/**
 * M6.3 da sprint de negócio contra o Postgres: o lembrete de tarefa por WhatsApp sai por um
 * template aprovado, abrindo o contato e a conversa de saída da pessoa quando não existem, e
 * reaproveitando os que existem. A fila (Redis) e a Meta não entram: só a gravação.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim). Só roda com
 * `CRM_DB_TESTS=1`. Exige as migrations até a 0118.
 */

vi.mock('../../adapters/filas.repository.js', async (original) => ({
  ...(await original()),
  enfileirarEnvio: vi.fn(),
}));

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const LIMITE_ALEATORIO = 1_000_000_000;

rodar('M6.3: envio de template do lembrete no banco', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const numeroA = `98${randomInt(LIMITE_ALEATORIO)}1`;
  let canalA = '';
  let templateA = '';

  /** @param {string} tenantId @param {string} sql */
  const lerComoTenant = (tenantId, consulta) => getTenantClient(tenantId, (tx) => consulta(tx));

  async function criarPessoa(tenantId, nome, telefone) {
    const [{ id }] = await prisma.$queryRaw`
      INSERT INTO modulo_crm.leads (tenant_id, nome, telefone)
      VALUES (${tenantId}::uuid, ${nome}, ${telefone})
      RETURNING id::text
    `;

    return id;
  }

  const contagens = (tenantId) =>
    lerComoTenant(tenantId, async (tx) => ({
      contatos: (
        await tx.$queryRaw`SELECT count(*)::int AS n FROM modulo_atendimento.contatos_canal WHERE tenant_id = ${tenantId}::uuid`
      )[0].n,
      conversas: (
        await tx.$queryRaw`SELECT count(*)::int AS n FROM modulo_atendimento.conversas WHERE tenant_id = ${tenantId}::uuid`
      )[0].n,
    }));

  const pedido = (pessoaId, telefone, extras = {}) => ({
    pessoaId,
    telefone,
    templateId: templateA,
    valores: { 1: 'Ana', 2: '20/12/2026' },
    ...extras,
  });

  /** @param {Promise<unknown>} promessa */
  const motivoDaRecusa = (promessa) =>
    promessa.then(
      () => null,
      (erro) => erro.details?.motivo ?? erro.message,
    );

  beforeAll(async () => {
    for (const [tenantId, nome] of [
      [tenantA, 'SMOKE m63 A'],
      [tenantB, 'SMOKE m63 B'],
    ]) {
      await prisma.tenant.create({
        data: { id: tenantId, nome, subdomain: `smoke-m63-${tenantId.slice(0, TAMANHO_SUFIXO)}` },
      });

      await prisma.tenantModule.create({ data: { tenantId, moduleKey: MODULO_ATENDIMENTO } });

      await prisma.tenantModuleFeature.create({
        data: {
          tenantId,
          moduleKey: MODULO_ATENDIMENTO,
          featureKey: ATENDIMENTO_FEATURES.CANAL_WHATSAPP,
        },
      });

      await invalidarFeatures(tenantId);
      await invalidarAcessoModulo(tenantId);
    }

    canalA = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
        VALUES (${tenantA}::uuid, 'whatsapp', 'Canal m63', ${numeroA}, 'ativo')
        RETURNING id::text
      `
    )[0].id;

    templateA = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.templates_canal
          (tenant_id, canal_id, nome, idioma, categoria, corpo, variaveis, estado)
        VALUES
          (${tenantA}::uuid, ${canalA}::uuid, 'lembrete_visita', 'pt_BR', 'utility',
           'Olá {{1}}, sua visita é em {{2}}.',
           '[{"posicao":1,"exemplo":"Nome","campo":null},{"posicao":2,"exemplo":"Data","campo":null}]'::jsonb,
           'aprovado')
        RETURNING id::text
      `
    )[0].id;
  });

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
    await encerrarCache();
  });

  it('sem conversa: abre o contato e a conversa da pessoa e grava a mensagem do template', async () => {
    const pessoa = await criarPessoa(tenantA, 'Ana Souza', '+5511987654321');
    const antes = await contagens(tenantA);
    const resultado = await enviarTemplateDeLembrete(tenantA, pedido(pessoa, '+5511987654321'));

    expect(resultado).toMatchObject({ conversaAberta: true });

    expect(await contagens(tenantA)).toEqual({
      contatos: antes.contatos + 1,
      conversas: antes.conversas + 1,
    });

    const [contato] = await lerComoTenant(
      tenantA,
      (tx) => tx.$queryRaw`
        SELECT c.identificador_externo, c.lead_id::text AS "leadId", v.status, v.lead_id::text AS "conversaLeadId"
        FROM modulo_atendimento.conversas v
        JOIN modulo_atendimento.contatos_canal c ON c.id = v.contato_id
        WHERE v.id = ${resultado.conversaId}::uuid
      `,
    );

    expect(contato).toEqual({
      identificador_externo: '5511987654321',
      leadId: pessoa,
      status: 'aberta',
      conversaLeadId: pessoa,
    });

    const [mensagem] = await lerComoTenant(
      tenantA,
      (tx) => tx.$queryRaw`
        SELECT direcao, tipo_envio, usuario_id, conteudo, conteudo_saida, envio_estado
        FROM modulo_atendimento.mensagens WHERE id = ${resultado.mensagemId}::uuid
      `,
    );

    expect(mensagem).toMatchObject({
      direcao: 'saida',
      tipo_envio: 'automacao',
      usuario_id: null,
      conteudo: 'Olá Ana, sua visita é em 20/12/2026.',
      envio_estado: 'pendente',
    });

    expect(mensagem.conteudo_saida).toMatchObject({
      tipo: 'template',
      nome: 'lembrete_visita',
      componentes: { corpo: ['Ana', '20/12/2026'] },
    });
  });

  it('com conversa não resolvida da pessoa no canal: reaproveita, sem abrir outra', async () => {
    const pessoa = await criarPessoa(tenantA, 'Bia Lima', '+5511976543210');
    const primeira = await enviarTemplateDeLembrete(tenantA, pedido(pessoa, '+5511976543210'));
    const antes = await contagens(tenantA);
    const segunda = await enviarTemplateDeLembrete(tenantA, pedido(pessoa, '+5511976543210'));

    expect(segunda).toMatchObject({ conversaAberta: false, conversaId: primeira.conversaId });
    expect(segunda.mensagemId).not.toBe(primeira.mensagemId);
    expect(await contagens(tenantA)).toEqual(antes);
  });

  it('contato do canal sem pessoa e com a mesma chave de telefone (com ou sem o nono dígito): reaproveita e liga', async () => {
    const pessoa = await criarPessoa(tenantA, 'Caio Reis', '+5511965432109');
    const [{ id: contatoId }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo, chave_telefone)
      VALUES (${tenantA}::uuid, ${canalA}::uuid, '551165432109', modulo_crm.chave_telefone('+551165432109'))
      RETURNING id::text
    `;
    const antes = await contagens(tenantA);
    const resultado = await enviarTemplateDeLembrete(tenantA, pedido(pessoa, '+5511965432109'));
    const depois = await contagens(tenantA);

    expect(depois.contatos).toBe(antes.contatos);
    expect(depois.conversas).toBe(antes.conversas + 1);

    const [ligado] = await lerComoTenant(
      tenantA,
      (tx) => tx.$queryRaw`
        SELECT v.contato_id::text AS "contatoId", c.lead_id::text AS "leadId"
        FROM modulo_atendimento.conversas v
        JOIN modulo_atendimento.contatos_canal c ON c.id = v.contato_id
        WHERE v.id = ${resultado.conversaId}::uuid
      `,
    );

    expect(ligado).toEqual({ contatoId, leadId: pessoa });
  });

  it('contato do canal que já é de outra pessoa: recusa com contato_de_outra_pessoa e não envia', async () => {
    const dona = await criarPessoa(tenantA, 'Dona do Número', '+5511954321098');
    const outra = await criarPessoa(tenantA, 'Mesmo Número', '+5511954321098');

    await prisma.$executeRaw`
      INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo, lead_id)
      VALUES (${tenantA}::uuid, ${canalA}::uuid, '5511954321098', ${dona}::uuid)
    `;

    const antes = await contagens(tenantA);

    expect(await motivoDaRecusa(enviarTemplateDeLembrete(tenantA, pedido(outra, '+5511954321098')))).toBe(
      'contato_de_outra_pessoa',
    );

    expect(await contagens(tenantA)).toEqual(antes);
  });

  it('recusa sem criar contato nem conversa: template, canal, telefone e variável', async () => {
    const pessoa = await criarPessoa(tenantA, 'Davi Melo', '+5511943210987');
    const antes = await contagens(tenantA);

    // Template de outro tenant não existe para este.
    expect(await motivoDaRecusa(enviarTemplateDeLembrete(tenantB, pedido(pessoa, '+5511943210987')))).toBe(
      'template_indisponivel',
    );

    expect(await motivoDaRecusa(enviarTemplateDeLembrete(tenantA, pedido(pessoa, 'abc')))).toBe(
      'telefone_invalido',
    );

    expect(
      await motivoDaRecusa(
        enviarTemplateDeLembrete(tenantA, pedido(pessoa, '+5511943210987', { valores: { 1: 'Davi' } })),
      ),
    ).toBe('variavel_sem_valor');

    await prisma.$executeRaw`UPDATE modulo_atendimento.templates_canal SET estado = 'pausado' WHERE id = ${templateA}::uuid`;

    expect(await motivoDaRecusa(enviarTemplateDeLembrete(tenantA, pedido(pessoa, '+5511943210987')))).toBe(
      'template_indisponivel',
    );

    await prisma.$executeRaw`UPDATE modulo_atendimento.templates_canal SET estado = 'aprovado' WHERE id = ${templateA}::uuid`;
    await prisma.$executeRaw`UPDATE modulo_atendimento.canais SET estado = 'inativo' WHERE id = ${canalA}::uuid`;

    expect(await motivoDaRecusa(enviarTemplateDeLembrete(tenantA, pedido(pessoa, '+5511943210987')))).toBe(
      'canal_indisponivel',
    );

    await prisma.$executeRaw`UPDATE modulo_atendimento.canais SET estado = 'ativo' WHERE id = ${canalA}::uuid`;

    expect(await contagens(tenantA)).toEqual(antes);
  });

  it('telefone estrangeiro com + vai para o número dele; conversa de outro número da pessoa não é reaproveitada; botão de link dinâmico não serve', async () => {
    const pessoa = await criarPessoa(tenantA, 'Fred Gringo', '+14155552671');
    const gringo = await enviarTemplateDeLembrete(tenantA, pedido(pessoa, '+14155552671'));
    const [contato] = await lerComoTenant(
      tenantA,
      (tx) => tx.$queryRaw`
        SELECT c.identificador_externo FROM modulo_atendimento.conversas v
        JOIN modulo_atendimento.contatos_canal c ON c.id = v.contato_id
        WHERE v.id = ${gringo.conversaId}::uuid
      `,
    );

    expect(contato.identificador_externo).toBe('14155552671');

    // O CRM passa a ter outro número: a conversa do número antigo não recebe o lembrete.
    const trocou = await enviarTemplateDeLembrete(tenantA, pedido(pessoa, '+5511921098765'));

    expect(trocou.conversaAberta).toBe(true);
    expect(trocou.conversaId).not.toBe(gringo.conversaId);

    const [{ id: comLink }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.templates_canal
        (tenant_id, canal_id, nome, idioma, categoria, corpo, variaveis, botoes, estado)
      VALUES
        (${tenantA}::uuid, ${canalA}::uuid, 'com_link', 'pt_BR', 'utility', 'Oi {{1}}',
         '[{"posicao":1,"exemplo":"Nome","campo":null}]'::jsonb,
         '[{"tipo":"url","texto":"Ver","url":"https://x.test/{{1}}"}]'::jsonb, 'aprovado')
      RETURNING id::text
    `;

    expect(
      await motivoDaRecusa(
        enviarTemplateDeLembrete(tenantA, pedido(pessoa, '+5511921098765', { templateId: comLink })),
      ),
    ).toBe('template_indisponivel');
  });

  it('lista os templates que servem ao lembrete e confere o estado das mensagens', async () => {
    const templates = await listarTemplatesParaLembrete(tenantA);

    expect(templates).toContainEqual(
      expect.objectContaining({
        id: templateA,
        canalId: canalA,
        categoria: 'utility',
        posicoes: [1, 2],
        posicoesComCampo: [],
      }),
    );

    expect(await listarTemplatesParaLembrete(tenantB)).toEqual([]);

    const pessoa = await criarPessoa(tenantA, 'Eva Dias', '+5511932109876');
    const { mensagemId } = await enviarTemplateDeLembrete(tenantA, pedido(pessoa, '+5511932109876'));

    expect(await estadoDasMensagens(tenantA, [mensagemId])).toEqual([
      { id: mensagemId, estado: 'pendente' },
    ]);

    await prisma.$executeRaw`
      UPDATE modulo_atendimento.mensagens SET envio_estado = 'falhou', erro_codigo = 'numero_invalido'
      WHERE id = ${mensagemId}::uuid
    `;

    expect(await estadoDasMensagens(tenantA, [mensagemId])).toEqual([
      { id: mensagemId, estado: 'falhou' },
    ]);

    // Outro tenant não enxerga a mensagem.
    expect(await estadoDasMensagens(tenantB, [mensagemId])).toEqual([]);
  });
});
