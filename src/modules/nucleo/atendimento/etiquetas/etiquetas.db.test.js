/**
 * @file S2-A07 (INB-20) contra o Postgres (migrations 0125 e 0126): catálogo (nome único sem
 * diferenciar maiúscula, limite, desativar), vínculo idempotente com evento no outbox (C1) só
 * quando muda, limite por conversa mesmo em paralelo, isolamento entre tenants (etiqueta de outro
 * tenant recusada e barrada pela FK composta), RLS, filtro da lista por etiqueta (e/ou) com a
 * contagem no recorte de quem vê, e a ferramenta do bot, que nunca cria etiqueta.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com
 * `CRM_DB_TESTS=1`. Exige as migrations até a 0126.
 */
import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import etiquetar from '../ferramentas/etiquetar.ferramenta.js';
import { listarConversas } from '../inbox/services/inbox.service.js';
import {
  aplicarEtiqueta,
  atualizarEtiqueta,
  criarEtiqueta,
  removerEtiqueta,
} from './adapters/etiquetas.repository.js';
import { LIMITES_DAS_ETIQUETAS } from './constants.js';
import {
  criarEtiquetaDoCatalogo,
  editarEtiquetaDoCatalogo,
  etiquetarConversa,
  listarCatalogoDeEtiquetas,
  tirarEtiquetaDaConversa,
} from './services/etiquetas.service.js';

vi.mock('#core/registry/modules.js', () => ({
  obterApiPublica: () => ({ buscarPessoasParaVinculo: async () => ({ itens: [] }) }),
}));

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const LIMITE_ALEATORIO = 1_000_000_000;
const LIMITE_PEQUENO = 2;
const PARALELAS = 6;
const TUDO = 50;
const VISIVEIS_DA_GESTAO = 3;
const VISIVEIS_DO_OPERADOR = 2;

rodar('Etiquetas de conversa (S2-A07) no banco (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const donoA = randomUUID();
  const operador1 = randomUUID();
  const operador2 = randomUUID();
  const donoB = randomUUID();
  let canalA = '';
  let canalB = '';

  const dono = { tenantId: tenantA, userId: donoA, role: ROLES.DONO };
  const op1 = { tenantId: tenantA, userId: operador1, role: ROLES.OPERADOR };
  const donoDeB = { tenantId: tenantB, userId: donoB, role: ROLES.DONO };

  /** Conversa nova com contato próprio (há índice de uma conversa aberta por contato). */
  const conversa = async (tenantId, canalId, responsavel = null, status = 'aberta') => {
    const [contato] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo)
      VALUES (${tenantId}::uuid, ${canalId}::uuid, ${`55119${randomInt(LIMITE_ALEATORIO)}`})
      RETURNING id::text
    `;
    const [linha] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.conversas
        (tenant_id, canal_id, contato_id, usuario_atribuido_id, status, ultima_mensagem_em)
      VALUES (${tenantId}::uuid, ${canalId}::uuid, ${contato.id}::uuid, ${responsavel}::uuid,
              ${status}, now())
      RETURNING id::text
    `;

    return linha.id;
  };

  const etiqueta = async (leitor, nome, cor = 'azul') =>
    criarEtiquetaDoCatalogo(leitor, { nome, cor });

  const eventos = (tenantId, tipo, conversaId) =>
    prisma.$queryRaw`
      SELECT payload
      FROM modulo_atendimento.atendimento_event
      WHERE tenant_id = ${tenantId}::uuid AND tipo = ${tipo} AND entidade_id = ${conversaId}::uuid
    `;

  const vinculos = async (tenantId, conversaId) =>
    (
      await prisma.$queryRaw`
        SELECT COUNT(*)::int AS total FROM modulo_atendimento.conversa_etiquetas
        WHERE tenant_id = ${tenantId}::uuid AND conversa_id = ${conversaId}::uuid
      `
    )[0].total;

  beforeAll(async () => {
    for (const [tenantId, nome] of [
      [tenantA, 'SMOKE etiquetas A'],
      [tenantB, 'SMOKE etiquetas B'],
    ]) {
      await prisma.tenant.create({
        data: { id: tenantId, nome, subdomain: `smoke-etq-${tenantId.slice(0, TAMANHO_SUFIXO)}` },
      });
    }

    await prisma.usuario.createMany({
      data: [
        [donoA, tenantA, 'Dona A', ROLES.DONO],
        [operador1, tenantA, 'Op Um', ROLES.OPERADOR],
        [operador2, tenantA, 'Op Dois', ROLES.OPERADOR],
        [donoB, tenantB, 'Dono B', ROLES.DONO],
      ].map(([id, tenantId, nome, role]) => ({
        id,
        tenantId,
        nome,
        email: `${id}@smoke.test`,
        senhaHash: 't',
        role,
      })),
    });

    const canais = [];

    for (const tenantId of [tenantA, tenantB]) {
      const [canal] = await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
        VALUES (${tenantId}::uuid, 'whatsapp', 'Canal SMOKE', ${`97${randomInt(LIMITE_ALEATORIO)}`}, 'ativo')
        RETURNING id::text
      `;

      canais.push(canal.id);
    }

    [canalA, canalB] = canais;
  });

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB] } } });
    await encerrarCache();
  });

  it('catálogo: nome único sem diferenciar maiúscula, mesmo nome em outro tenant, renomear e desativar', async () => {
    const reclamacao = await etiqueta(dono, 'Reclamação', 'vermelho');

    await expect(etiqueta(dono, 'reclamação')).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
    });

    await expect(etiqueta(donoDeB, 'Reclamação')).resolves.toMatchObject({ nome: 'Reclamação' });

    const duvida = await etiqueta(dono, 'Dúvida');

    await expect(
      editarEtiquetaDoCatalogo(dono, duvida.id, { nome: 'RECLAMAÇÃO' }),
    ).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
    });

    await expect(
      editarEtiquetaDoCatalogo(dono, duvida.id, { nome: 'Pergunta', cor: 'verde' }),
    ).resolves.toMatchObject({ nome: 'Pergunta', cor: 'verde', ativa: true });

    await editarEtiquetaDoCatalogo(dono, reclamacao.id, { ativa: false });

    const ativas = await listarCatalogoDeEtiquetas(dono, { incluirDesativadas: false });
    const todas = await listarCatalogoDeEtiquetas(dono, { incluirDesativadas: true });

    expect(ativas.itens.map((item) => item.nome)).toEqual(['Pergunta']);
    expect(todas.itens.map((item) => item.nome)).toEqual(['Pergunta', 'Reclamação']);
    expect(todas.limite).toBe(LIMITES_DAS_ETIQUETAS.POR_TENANT);
  });

  it('catálogo: limite por tenant conta as desativadas e vale em paralelo', async () => {
    const tenant = randomUUID();

    await prisma.tenant.create({
      data: {
        id: tenant,
        nome: 'SMOKE etiquetas limite',
        subdomain: `smoke-lim-${tenant.slice(0, TAMANHO_SUFIXO)}`,
      },
    });

    try {
      const resultados = await Promise.all(
        Array.from({ length: PARALELAS }, (_, indice) =>
          criarEtiqueta(tenant, { nome: `E${indice}`, cor: 'cinza', limite: LIMITE_PEQUENO }),
        ),
      );

      expect(resultados.filter((r) => 'etiqueta' in r)).toHaveLength(LIMITE_PEQUENO);

      expect(resultados.filter((r) => r.recusa === 'limite')).toHaveLength(
        PARALELAS - LIMITE_PEQUENO,
      );

      const [primeira] = resultados.filter((r) => 'etiqueta' in r);

      await atualizarEtiqueta(tenant, primeira.etiqueta.id, { ativa: false });

      await expect(
        criarEtiqueta(tenant, { nome: 'Nova', cor: 'cinza', limite: LIMITE_PEQUENO }),
      ).resolves.toEqual({
        recusa: 'limite',
      });
    } finally {
      await prisma.tenant.delete({ where: { id: tenant } });
    }
  });

  it('o app_tenant não apaga etiqueta (só desativa) nem edita o vínculo', async () => {
    const { id } = await etiqueta(dono, 'Sem apagar');

    await expect(
      getTenantClient(
        tenantA,
        (tx) => tx.$executeRaw`DELETE FROM modulo_atendimento.etiquetas WHERE id = ${id}::uuid`,
      ),
    ).rejects.toThrow();

    await expect(
      getTenantClient(
        tenantA,
        (tx) => tx.$executeRaw`UPDATE modulo_atendimento.conversa_etiquetas SET origem = 'bot'`,
      ),
    ).rejects.toThrow();
  });

  it('etiquetar é idempotente, grava origem e usuário e publica o evento uma vez; tirar também', async () => {
    const conversaId = await conversa(tenantA, canalA);
    const { id } = await etiqueta(dono, 'Aguardando pagamento', 'amarelo');

    expect(await etiquetarConversa(dono, conversaId, id)).toMatchObject({ alterou: true });
    expect(await etiquetarConversa(op1, conversaId, id)).toMatchObject({ alterou: false });
    expect(await vinculos(tenantA, conversaId)).toBe(1);

    const [{ origem, aplicadaPor }] = await prisma.$queryRaw`
      SELECT origem, aplicada_por::text AS "aplicadaPor" FROM modulo_atendimento.conversa_etiquetas
      WHERE conversa_id = ${conversaId}::uuid
    `;

    expect({ origem, aplicadaPor }).toEqual({ origem: 'pessoa', aplicadaPor: donoA });

    const postados = await eventos(tenantA, 'conversa.etiquetada', conversaId);

    expect(postados).toHaveLength(1);

    expect(postados[0].payload).toEqual({
      versao: '1',
      conversaId,
      etiquetaId: id,
      origem: 'pessoa',
      usuarioId: donoA,
    });

    expect(await tirarEtiquetaDaConversa(op1, conversaId, id)).toMatchObject({ alterou: true });
    expect(await tirarEtiquetaDaConversa(op1, conversaId, id)).toMatchObject({ alterou: false });
    expect(await eventos(tenantA, 'conversa.etiqueta_removida', conversaId)).toHaveLength(1);
    expect(await vinculos(tenantA, conversaId)).toBe(0);
  });

  it('etiqueta desativada não entra de novo, mas sai da conversa que já a tem', async () => {
    const conversaId = await conversa(tenantA, canalA);
    const { id } = await etiqueta(dono, 'Vai desativar');

    await etiquetarConversa(dono, conversaId, id);
    await editarEtiquetaDoCatalogo(dono, id, { ativa: false });

    await expect(
      etiquetarConversa(dono, await conversa(tenantA, canalA), id),
    ).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
      message: expect.stringContaining('desativada'),
    });

    // Quem já a tem continua com ela (e repetir é idempotente, não erro).
    expect(await etiquetarConversa(dono, conversaId, id)).toMatchObject({ alterou: false });
    expect(await tirarEtiquetaDaConversa(dono, conversaId, id)).toMatchObject({ alterou: true });
  });

  it('isolamento: etiqueta de outro tenant é recusada, e a FK composta barra até o admin', async () => {
    const conversaId = await conversa(tenantA, canalA);
    const deB = await etiqueta(donoDeB, 'Só do B');

    await expect(etiquetarConversa(dono, conversaId, deB.id)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });

    await expect(editarEtiquetaDoCatalogo(dono, deB.id, { ativa: false })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });

    // Mesmo contornando o service e a RLS (admin), o par (tenant, etiqueta) tem de existir.
    await expect(
      prisma.$executeRaw`
        INSERT INTO modulo_atendimento.conversa_etiquetas (tenant_id, conversa_id, etiqueta_id)
        VALUES (${tenantA}::uuid, ${conversaId}::uuid, ${deB.id}::uuid)
      `,
    ).rejects.toThrow();

    // Conversa de B com etiqueta de A: o mesmo.
    const conversaB = await conversa(tenantB, canalB);
    const deA = await etiqueta(dono, 'Só do A');

    await expect(
      prisma.$executeRaw`
        INSERT INTO modulo_atendimento.conversa_etiquetas (tenant_id, conversa_id, etiqueta_id)
        VALUES (${tenantB}::uuid, ${conversaB}::uuid, ${deA.id}::uuid)
      `,
    ).rejects.toThrow();

    // O vínculo e a conversa de B não aparecem para o tenant A.
    await expect(etiquetarConversa(dono, conversaB, deA.id)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });

    expect(await vinculos(tenantB, conversaB)).toBe(0);
  });

  it('RLS: o tenant B não enxerga as etiquetas nem os vínculos do A', async () => {
    const conversaId = await conversa(tenantA, canalA);
    const { id } = await etiqueta(dono, 'Visível só no A');

    await etiquetarConversa(dono, conversaId, id);

    const [etiquetas, ligacoes] = await getTenantClient(tenantB, async (tx) => [
      await tx.$queryRaw`SELECT id FROM modulo_atendimento.etiquetas WHERE id = ${id}::uuid`,
      await tx.$queryRaw`SELECT 1 FROM modulo_atendimento.conversa_etiquetas WHERE conversa_id = ${conversaId}::uuid`,
    ]);

    expect(etiquetas).toHaveLength(0);
    expect(ligacoes).toHaveLength(0);
  });

  it('OPERADOR não etiqueta a conversa de outro operador (404), a sem dono sim', async () => {
    const doOutro = await conversa(tenantA, canalA, operador2);
    const semDono = await conversa(tenantA, canalA, null);
    const { id } = await etiqueta(dono, 'Permissão');

    await expect(etiquetarConversa(op1, doOutro, id)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });

    expect(await vinculos(tenantA, doOutro)).toBe(0);
    await expect(etiquetarConversa(op1, semDono, id)).resolves.toMatchObject({ alterou: true });
  });

  it('limite por conversa: o excedente é recusado, mesmo em paralelo', async () => {
    const conversaId = await conversa(tenantA, canalA);
    const ids = [];

    for (let indice = 0; indice < PARALELAS; indice += 1) {
      ids.push((await etiqueta(dono, `Lim ${indice}`)).id);
    }

    const resultados = await Promise.all(
      ids.map((etiquetaId) =>
        aplicarEtiqueta(tenantA, {
          conversaId,
          etiquetaId,
          origem: 'pessoa',
          usuarioId: donoA,
          limite: LIMITE_PEQUENO,
        }),
      ),
    );

    expect(resultados.filter((r) => r === 'aplicada')).toHaveLength(LIMITE_PEQUENO);

    expect(resultados.filter((r) => r === 'limite_da_conversa')).toHaveLength(
      PARALELAS - LIMITE_PEQUENO,
    );

    expect(await vinculos(tenantA, conversaId)).toBe(LIMITE_PEQUENO);
    expect(await eventos(tenantA, 'conversa.etiquetada', conversaId)).toHaveLength(LIMITE_PEQUENO);
  });

  it('a mesma etiqueta posta em paralelo vale uma vez e publica um evento', async () => {
    const conversaId = await conversa(tenantA, canalA);
    const { id } = await etiqueta(dono, 'Paralela');

    const resultados = await Promise.all(
      Array.from({ length: PARALELAS }, () =>
        aplicarEtiqueta(tenantA, {
          conversaId,
          etiquetaId: id,
          origem: 'pessoa',
          limite: LIMITES_DAS_ETIQUETAS.POR_CONVERSA,
        }),
      ),
    );

    expect(resultados.filter((r) => r === 'aplicada')).toHaveLength(1);
    expect(await eventos(tenantA, 'conversa.etiquetada', conversaId)).toHaveLength(1);
  });

  it('conversa apagada leva os vínculos; etiqueta de conversa inexistente é "sem_conversa"', async () => {
    const conversaId = await conversa(tenantA, canalA);
    const { id } = await etiqueta(dono, 'Cascata');

    await etiquetarConversa(dono, conversaId, id);
    await prisma.$executeRaw`DELETE FROM modulo_atendimento.conversas WHERE id = ${conversaId}::uuid`;

    expect(await vinculos(tenantA, conversaId)).toBe(0);

    expect(
      await aplicarEtiqueta(tenantA, { conversaId, etiquetaId: id, origem: 'pessoa', limite: 1 }),
    ).toBe('sem_conversa');

    expect(await removerEtiqueta(tenantA, { conversaId, etiquetaId: id, origem: 'pessoa' })).toBe(
      'sem_conversa',
    );
  });

  it('filtro da lista: uma etiqueta, várias com OU, várias com E, com a etiqueta no item', async () => {
    const x = await etiqueta(dono, 'Filtro X');
    const y = await etiqueta(dono, 'Filtro Y');
    const soX = await conversa(tenantA, canalA);
    const soY = await conversa(tenantA, canalA);
    const ambas = await conversa(tenantA, canalA);
    const nenhuma = await conversa(tenantA, canalA);

    await etiquetarConversa(dono, soX, x.id);
    await etiquetarConversa(dono, soY, y.id);
    await etiquetarConversa(dono, ambas, x.id);
    await etiquetarConversa(dono, ambas, y.id);

    const ids = async (filtro) =>
      (await listarConversas(dono, { escopo: 'todas', limite: TUDO, ...filtro })).itens
        .map((i) => i.id)
        .sort();

    expect(await ids({ etiquetas: [x.id] })).toEqual([soX, ambas].sort());

    expect(await ids({ etiquetas: [x.id, y.id], etiquetasModo: 'ou' })).toEqual(
      [soX, soY, ambas].sort(),
    );

    expect(await ids({ etiquetas: [x.id, y.id], etiquetasModo: 'e' })).toEqual([ambas]);
    expect(await ids({ etiquetas: [randomUUID()] })).toEqual([]);
    expect(await ids({ etiquetas: [x.id, randomUUID()], etiquetasModo: 'e' })).toEqual([]);
    expect(await ids({})).toEqual(expect.arrayContaining([soX, soY, ambas, nenhuma]));

    const lista = await listarConversas(dono, {
      escopo: 'todas',
      limite: TUDO,
      etiquetas: [x.id, y.id],
      etiquetasModo: 'e',
    });

    expect(lista.itens[0].etiquetas.map((e) => e.nome)).toEqual(['Filtro X', 'Filtro Y']);

    expect(lista.itens[0].etiquetas[0]).toEqual({
      id: x.id,
      nome: 'Filtro X',
      cor: 'azul',
      ativa: true,
    });
  });

  it('contagem por etiqueta: só as não resolvidas e só as que o papel vê', async () => {
    const { id } = await etiqueta(dono, 'Contagem');
    const minha = await conversa(tenantA, canalA, operador1);
    const semDono = await conversa(tenantA, canalA, null);
    const doOutro = await conversa(tenantA, canalA, operador2);
    const resolvida = await conversa(tenantA, canalA, null, 'resolvida');

    for (const conversaId of [minha, semDono, doOutro, resolvida]) {
      await etiquetarConversa(dono, conversaId, id);
    }

    const total = (catalogo) => catalogo.itens.find((item) => item.id === id).conversas;

    expect(total(await listarCatalogoDeEtiquetas(dono, { incluirDesativadas: false }))).toBe(
      VISIVEIS_DA_GESTAO,
    );

    expect(total(await listarCatalogoDeEtiquetas(op1, { incluirDesativadas: false }))).toBe(
      VISIVEIS_DO_OPERADOR,
    );
  });

  it('o bot: etiqueta do catálogo entra (origem bot, sem usuário); nome novo ou desativado é recusado e nada é criado', async () => {
    const conversaId = await conversa(tenantA, canalA);
    const { id } = await etiqueta(dono, 'Dúvida do bot');
    const antes = (await listarCatalogoDeEtiquetas(dono, { incluirDesativadas: true })).itens
      .length;
    const executar = (nome) =>
      etiquetar.executar({ tenantId: tenantA, conversaId, entrada: { etiqueta: nome } });

    await expect(executar('dúvida do BOT')).resolves.toEqual({
      etiquetaId: id,
      etiqueta: 'Dúvida do bot',
      alterou: true,
    });

    await expect(executar('Dúvida do bot')).resolves.toMatchObject({ alterou: false });

    await expect(executar('Etiqueta inventada')).rejects.toMatchObject({
      codigo: 'entrada_invalida',
      campos: ['etiqueta'],
    });

    await editarEtiquetaDoCatalogo(dono, id, { ativa: false });
    await expect(executar('Dúvida do bot')).rejects.toMatchObject({ codigo: 'entrada_invalida' });
    await expect(executar('Etiqueta inventada')).rejects.toBeTruthy();

    const depois = (await listarCatalogoDeEtiquetas(dono, { incluirDesativadas: true })).itens
      .length;

    expect(depois).toBe(antes);

    const [{ origem, aplicadaPor }] = await prisma.$queryRaw`
      SELECT origem, aplicada_por::text AS "aplicadaPor" FROM modulo_atendimento.conversa_etiquetas
      WHERE conversa_id = ${conversaId}::uuid
    `;

    expect({ origem, aplicadaPor }).toEqual({ origem: 'bot', aplicadaPor: null });

    const postados = await eventos(tenantA, 'conversa.etiquetada', conversaId);

    expect(postados).toHaveLength(1);
    expect(postados[0].payload).toMatchObject({ origem: 'bot', etiquetaId: id });
    expect(postados[0].payload).not.toHaveProperty('usuarioId');
  });
});
