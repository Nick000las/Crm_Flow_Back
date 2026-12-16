import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MODULES } from '#api/modules.js';
import { configurarArmazenamento } from '#core/armazenamento/armazenamento.js';
import { criarProvedorFalso } from '#core/armazenamento/testing/s3-falso.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { registrarModulos } from '#core/registry/modules.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import { anonimizarTitular } from '../services/anonimizacao.service.js';
import {
  baixarExportacao,
  consultarExportacao,
  gerarExportacao,
  listarExportacoes,
  solicitarExportacao,
} from './services/exportacao-do-titular.service.js';

/**
 * Testes de banco da exportação do titular (S2-G11): o arquivo com as conversas do titular, o
 * titular sem conversa, o titular anonimizado, a anonimização em andamento (recusa), o limite de um
 * pedido por hora, o isolamento de tenant, quem pode baixar e a auditoria.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com `CRM_DB_TESTS=1`.
 * Rode só em Postgres descartável.
 */
const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 60_000;
const SUFIXO = 8;
const CONCORRENTES = 5;
const TEXTO_DO_TITULAR = 'mensagem-do-titular-A-1f3a';
const TEXTO_DE_OUTRO_TITULAR = 'mensagem-do-titular-B-9c2e';

rodar('Exportação das conversas do titular (S2-G11) no banco', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenants = { a: randomUUID(), b: randomUUID() };
  const usuarios = {
    donoA: randomUUID(),
    donoA2: randomUUID(),
    operadorA: randomUUID(),
    donoB: randomUUID(),
  };
  const ids = {};
  const provedor = criarProvedorFalso();
  /** @type {(() => Promise<unknown>)[]} */
  let tarefas = [];
  const agendar = (tarefa) => {
    tarefas.push(tarefa);
  };

  /** @param {string} tenantId @param {(tx: any) => Promise<unknown>} fn */
  const noTenant = (tenantId, fn) => getTenantClient(tenantId, fn);

  /** Pedido + geração, sincronos para o teste. */
  const exportar = async (tenantId, usuarioId, pessoaId) => {
    tarefas = [];

    const pedido = await solicitarExportacao({ tenantId, usuarioId }, pessoaId, { agendar });

    for (const tarefa of tarefas) {
      await tarefa();
    }

    return pedido;
  };

  /** @param {string} tenantId @param {string} pedidoId @returns {Promise<string>} */
  const conteudoDoArquivo = async (tenantId, pedidoId) => {
    const [linha] = await noTenant(
      tenantId,
      (tx) => tx.$queryRaw`
        SELECT a.chave FROM modulo_atendimento.exportacoes_do_titular e
        JOIN public.arquivos a ON a.tenant_id = e.tenant_id AND a.id = e.arquivo_id
        WHERE e.tenant_id = ${tenantId}::uuid AND e.id = ${pedidoId}::uuid
      `,
    );

    return provedor.objetos.get(linha.chave).corpo.toString('utf8');
  };

  beforeAll(async () => {
    registrarModulos(MODULES);
    configurarArmazenamento({ config: {}, provedor, agora: () => Date.now() });

    for (const [chave, tenantId] of Object.entries(tenants)) {
      await prisma.tenant.create({
        data: {
          id: tenantId,
          nome: `SMOKE exportacao ${chave}`,
          subdomain: `smoke-exp-${tenantId.slice(0, SUFIXO)}`,
        },
      });
    }

    const criarUsuario = (id, tenantId, role, nome) =>
      prisma.usuario.create({
        data: {
          id,
          tenantId,
          nome,
          email: `${id}@smoke.test`,
          role,
          ativo: true,
        },
      });

    await criarUsuario(usuarios.donoA, tenants.a, ROLES.DONO, 'Dono A');
    await criarUsuario(usuarios.donoA2, tenants.a, ROLES.DONO, 'Dono A2');
    await criarUsuario(usuarios.operadorA, tenants.a, ROLES.OPERADOR, 'Operador A');
    await criarUsuario(usuarios.donoB, tenants.b, ROLES.DONO, 'Dono B');

    const canalA = randomUUID();
    const canalB = randomUUID();

    await noTenant(
      tenants.a,
      (tx) => tx.$executeRaw`
      INSERT INTO modulo_atendimento.canais (id, tenant_id, tipo, nome, phone_number_id)
      VALUES (${canalA}::uuid, ${tenants.a}::uuid, 'whatsapp', 'Canal A', ${randomUUID()})
    `,
    );

    await noTenant(
      tenants.b,
      (tx) => tx.$executeRaw`
      INSERT INTO modulo_atendimento.canais (id, tenant_id, tipo, nome, phone_number_id)
      VALUES (${canalB}::uuid, ${tenants.b}::uuid, 'whatsapp', 'Canal B', ${randomUUID()})
    `,
    );

    ids.pessoaA = randomUUID();
    ids.pessoaSemConversa = randomUUID();
    ids.pessoaAnonimizada = randomUUID();
    ids.pessoaB = randomUUID();

    const criarPessoa = (tenantId, id, telefone) =>
      noTenant(
        tenantId,
        (tx) => tx.$executeRaw`
        INSERT INTO modulo_crm.leads (id, tenant_id, nome, telefone)
        VALUES (${id}::uuid, ${tenantId}::uuid, 'Pessoa', ${telefone})
      `,
      );

    await criarPessoa(tenants.a, ids.pessoaA, '11911110001');
    await criarPessoa(tenants.a, ids.pessoaSemConversa, '11911110002');
    await criarPessoa(tenants.a, ids.pessoaAnonimizada, '11911110003');
    await criarPessoa(tenants.b, ids.pessoaB, '11911110004');

    const contato = async (tenantId, canalId, lead, wa) => {
      const id = randomUUID();

      await noTenant(
        tenantId,
        (tx) => tx.$executeRaw`
        INSERT INTO modulo_atendimento.contatos_canal (id, tenant_id, canal_id, identificador_externo, lead_id, nome_perfil)
        VALUES (${id}::uuid, ${tenantId}::uuid, ${canalId}::uuid, ${wa}, ${lead}::uuid, 'Perfil')
      `,
      );

      return id;
    };

    const conversa = async (tenantId, canalId, contatoId, lead) => {
      const id = randomUUID();

      await noTenant(
        tenantId,
        (tx) => tx.$executeRaw`
        INSERT INTO modulo_atendimento.conversas (id, tenant_id, canal_id, contato_id, lead_id)
        VALUES (${id}::uuid, ${tenantId}::uuid, ${canalId}::uuid, ${contatoId}::uuid, ${lead}::uuid)
      `,
      );

      return id;
    };

    const mensagem = (tenantId, canalId, conversaId, direcao, conteudo, arquivoId = null) =>
      noTenant(
        tenantId,
        (tx) => tx.$executeRaw`
        INSERT INTO modulo_atendimento.mensagens (tenant_id, conversa_id, canal_id, direcao, tipo, conteudo, arquivo_id)
        VALUES (${tenantId}::uuid, ${conversaId}::uuid, ${canalId}::uuid, ${direcao}, 'texto', ${conteudo}, ${arquivoId}::uuid)
      `,
      );

    const contatoA = await contato(tenants.a, canalA, ids.pessoaA, 'wa-A');

    ids.conversaA = await conversa(tenants.a, canalA, contatoA, ids.pessoaA);
    await mensagem(tenants.a, canalA, ids.conversaA, 'entrada', TEXTO_DO_TITULAR);

    const contatoAnon = await contato(tenants.a, canalA, ids.pessoaAnonimizada, 'wa-anon');

    ids.conversaAnon = await conversa(tenants.a, canalA, contatoAnon, ids.pessoaAnonimizada);
    await mensagem(tenants.a, canalA, ids.conversaAnon, 'entrada', 'texto que vai sumir');

    const contatoB = await contato(tenants.b, canalB, ids.pessoaB, 'wa-B');
    const conversaB = await conversa(tenants.b, canalB, contatoB, ids.pessoaB);

    await mensagem(tenants.b, canalB, conversaB, 'entrada', TEXTO_DE_OUTRO_TITULAR);

    await noTenant(
      tenants.a,
      (tx) => tx.$executeRaw`
      UPDATE modulo_crm.leads SET anonimizado_em = CURRENT_TIMESTAMP, nome = 'Lead anonimizado', telefone = NULL
      WHERE tenant_id = ${tenants.a}::uuid AND id = ${ids.pessoaAnonimizada}::uuid
    `,
    );
  });

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: { in: Object.values(tenants) } } });
  });

  it('1. exporta as conversas do titular, só as dele, e a auditoria registra quem e quando', async () => {
    const pedido = await exportar(tenants.a, usuarios.donoA, ids.pessoaA);

    expect(pedido.status).toBe('pendente');

    const estado = await consultarExportacao(
      { tenantId: tenants.a, usuarioId: usuarios.donoA, papel: ROLES.DONO },
      ids.pessoaA,
      pedido.id,
    );

    expect(estado.status).toBe('pronta');
    expect(estado.contagens).toMatchObject({ conversas: 1, contatos: 1, mensagens: 1 });

    const texto = await conteudoDoArquivo(tenants.a, pedido.id);
    const arquivo = JSON.parse(texto);

    expect(arquivo.titular.pessoaId).toBe(ids.pessoaA);
    expect(texto).toContain(TEXTO_DO_TITULAR);
    expect(texto).not.toContain(TEXTO_DE_OUTRO_TITULAR);

    const [auditoria] = await noTenant(
      tenants.a,
      (tx) => tx.$queryRaw`
      SELECT usuario_id::text AS usuario_id, acao, entidade_id::text AS entidade_id
      FROM audit_log
      WHERE tenant_id = ${tenants.a}::uuid AND acao = 'exportacao_titular'
        AND entidade_id = ${ids.pessoaA}::uuid
    `,
    );

    expect(auditoria).toMatchObject({ usuario_id: usuarios.donoA, entidade_id: ids.pessoaA });
  });

  it('2. titular sem conversa gera um arquivo válido e vazio', async () => {
    const pedido = await exportar(tenants.a, usuarios.donoA, ids.pessoaSemConversa);
    const estado = await consultarExportacao(
      { tenantId: tenants.a, usuarioId: usuarios.donoA, papel: ROLES.DONO },
      ids.pessoaSemConversa,
      pedido.id,
    );

    expect(estado.status).toBe('pronta');
    expect(estado.contagens).toMatchObject({ conversas: 0, contatos: 0, mensagens: 0 });
    expect(JSON.parse(await conteudoDoArquivo(tenants.a, pedido.id)).conversas).toEqual([]);
  });

  it('3. titular anonimizado: sai marcado, sem o conteúdo que a anonimização apagou', async () => {
    await anonimizarTitular({ tenantId: tenants.a, pessoaId: ids.pessoaAnonimizada });

    // Espera a próxima janela de um titular: o outro pedido é de outro titular, então não limita.
    const pedido = await exportar(tenants.a, usuarios.donoA, ids.pessoaAnonimizada);
    const texto = await conteudoDoArquivo(tenants.a, pedido.id);
    const arquivo = JSON.parse(texto);

    expect(arquivo.titular.anonimizado).toBe(true);
    expect(texto).not.toContain('texto que vai sumir');
    expect(arquivo.conversas[0].mensagens[0].conteudo).toBeNull();
  });

  it('4. anonimização em andamento: o pedido é recusado com 409, sem criar nada', async () => {
    const pessoaPendente = randomUUID();

    await noTenant(
      tenants.a,
      (tx) => tx.$executeRaw`
      INSERT INTO modulo_crm.leads (id, tenant_id, nome, telefone)
      VALUES (${pessoaPendente}::uuid, ${tenants.a}::uuid, 'Pendente', '11911110009')
    `,
    );

    await noTenant(
      tenants.a,
      (tx) => tx.$executeRaw`
      INSERT INTO public.anonimizacao_pendente (tenant_id, pessoa_id, modulo)
      VALUES (${tenants.a}::uuid, ${pessoaPendente}::uuid, 'atendimento')
    `,
    );

    tarefas = [];

    await expect(
      solicitarExportacao({ tenantId: tenants.a, usuarioId: usuarios.donoA }, pessoaPendente, {
        agendar,
      }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.CONFLICT, code: 'RESOURCE_CONFLICT' });

    expect(tarefas).toHaveLength(0);
  });

  it('5. um pedido por titular por hora: o segundo sai com 429 e retry-after', async () => {
    const erro = await solicitarExportacao(
      { tenantId: tenants.a, usuarioId: usuarios.donoA },
      ids.pessoaA,
      {
        agendar,
      },
    ).catch((e) => e);

    expect(erro).toMatchObject({ statusCode: HTTP_STATUS.TOO_MANY_REQUESTS, code: 'RATE_LIMITED' });
    expect(erro.headers['retry-after']).toMatch(/^\d+$/);
  });

  it('5b. falha de infraestrutura não consome o limite; pronto consome; concorrência gera 1 pedido', async () => {
    const quem = { tenantId: tenants.a, usuarioId: usuarios.donoA };
    const pessoa = randomUUID();
    const contar = () =>
      noTenant(
        tenants.a,
        (tx) => tx.$queryRaw`
          SELECT count(*)::int AS total FROM modulo_atendimento.exportacoes_do_titular
          WHERE tenant_id = ${tenants.a}::uuid AND pessoa_id = ${pessoa}::uuid
            AND criada_em > CURRENT_TIMESTAMP - interval '1 hour'
            AND status IN ('pendente', 'pronta')
        `,
      );

    await noTenant(
      tenants.a,
      (tx) => tx.$executeRaw`
        INSERT INTO modulo_crm.leads (id, tenant_id, nome, telefone)
        VALUES (${pessoa}::uuid, ${tenants.a}::uuid, 'Pessoa', '11911110077')
      `,
    );

    // Falha de armazenamento: a nova tentativa passa.
    const falha = await solicitarExportacao(quem, pessoa, { agendar });

    await noTenant(
      tenants.a,
      (tx) => tx.$executeRaw`
        UPDATE modulo_atendimento.exportacoes_do_titular
        SET status = 'falhou', erro_codigo = 'ARMAZENAMENTO_INDISPONIVEL', concluida_em = CURRENT_TIMESTAMP
        WHERE tenant_id = ${tenants.a}::uuid AND id = ${falha.id}::uuid
      `,
    );

    // Concorrência: cinco pedidos juntos, só um passa.
    const juntos = await Promise.allSettled(
      Array.from({ length: CONCORRENTES }, () => solicitarExportacao(quem, pessoa, { agendar })),
    );

    expect(juntos.filter((r) => r.status === 'fulfilled')).toHaveLength(1);

    expect(
      juntos.filter((r) => r.reason?.statusCode === HTTP_STATUS.TOO_MANY_REQUESTS),
    ).toHaveLength(CONCORRENTES - 1);

    expect((await contar())[0].total).toBe(1);

    // Pronto: o próximo pedido leva 429.
    const [{ id }] = await noTenant(
      tenants.a,
      (tx) => tx.$queryRaw`
        SELECT id::text FROM modulo_atendimento.exportacoes_do_titular
        WHERE tenant_id = ${tenants.a}::uuid AND pessoa_id = ${pessoa}::uuid AND status = 'pendente'
      `,
    );

    await noTenant(
      tenants.a,
      (tx) => tx.$executeRaw`
        UPDATE modulo_atendimento.exportacoes_do_titular
        SET status = 'pronta', concluida_em = CURRENT_TIMESTAMP
        WHERE tenant_id = ${tenants.a}::uuid AND id = ${id}::uuid
      `,
    );

    await expect(solicitarExportacao(quem, pessoa, { agendar })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.TOO_MANY_REQUESTS,
    });
  });

  it('6. isolamento de tenant: o tenant B não vê, não pede e não baixa a exportação do tenant A', async () => {
    await expect(
      solicitarExportacao({ tenantId: tenants.b, usuarioId: usuarios.donoB }, ids.pessoaA, {
        agendar,
      }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });

    const [pedido] = await listarExportacoes(
      { tenantId: tenants.a, usuarioId: usuarios.donoA, papel: ROLES.DONO },
      ids.pessoaA,
    );

    await expect(
      baixarExportacao(
        { tenantId: tenants.b, usuarioId: usuarios.donoB, papel: ROLES.DONO },
        ids.pessoaA,
        pedido.id,
      ),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });
  });

  it('7. só quem pediu, sendo DONO, baixa: outro DONO e o OPERADOR da mesma empresa recebem 403', async () => {
    const [pedido] = await listarExportacoes(
      { tenantId: tenants.a, usuarioId: usuarios.donoA, papel: ROLES.DONO },
      ids.pessoaA,
    );

    await expect(
      baixarExportacao(
        { tenantId: tenants.a, usuarioId: usuarios.donoA2, papel: ROLES.DONO },
        ids.pessoaA,
        pedido.id,
      ),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.FORBIDDEN });

    await expect(
      baixarExportacao(
        { tenantId: tenants.a, usuarioId: usuarios.operadorA, papel: ROLES.OPERADOR },
        ids.pessoaA,
        pedido.id,
      ),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.FORBIDDEN });

    const link = await baixarExportacao(
      { tenantId: tenants.a, usuarioId: usuarios.donoA, papel: ROLES.DONO },
      ids.pessoaA,
      pedido.id,
    );

    expect(link.url).toEqual(expect.any(String));
    expect(link.expiraEm).toEqual(expect.any(String));

    const [auditoria] = await noTenant(
      tenants.a,
      (tx) => tx.$queryRaw`
      SELECT count(*)::int AS total FROM audit_log
      WHERE tenant_id = ${tenants.a}::uuid AND acao = 'exportacao_titular_download'
        AND usuario_id = ${usuarios.donoA}::uuid
    `,
    );

    expect(auditoria.total).toBeGreaterThanOrEqual(1);
  });

  it('8. pedido preso em pendente há mais de 30 min vira falhou (interrompido) na leitura', async () => {
    const pedidoId = randomUUID();

    await noTenant(
      tenants.a,
      (tx) => tx.$executeRaw`
      INSERT INTO modulo_atendimento.exportacoes_do_titular (id, tenant_id, pessoa_id, solicitado_por, status, criada_em)
      VALUES (${pedidoId}::uuid, ${tenants.a}::uuid, ${ids.pessoaSemConversa}::uuid, ${usuarios.donoA}::uuid, 'pendente',
        CURRENT_TIMESTAMP - interval '2 hours')
    `,
    );

    const estado = await consultarExportacao(
      { tenantId: tenants.a, usuarioId: usuarios.donoA, papel: ROLES.DONO },
      ids.pessoaSemConversa,
      pedidoId,
    );

    expect(estado.status).toBe('falhou');
    expect(estado.erroCodigo).toBe('INTERROMPIDA');
  });

  it('9. gerarExportacao sem titular devolve falhou sem lançar (não vaza o motivo)', async () => {
    const resultado = await gerarExportacao({
      tenantId: tenants.a,
      pessoaId: randomUUID(),
      pedidoId: randomUUID(),
    });

    expect(resultado).toMatchObject({ status: 'falhou' });
  });
});
