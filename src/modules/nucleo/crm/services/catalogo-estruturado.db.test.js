import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { listarAtivosParaOPrompt } from '#modules/nucleo/atendimento/arquivos-enviaveis/adapters/arquivos-enviaveis.repository.js';
import { ROLES } from '#shared/constants/index.js';

import { buscarItensDoCatalogoPorIds } from '../adapters/crm-orcamentos.repository.js';
import { LIMITES_CATALOGO_ESTRUTURADO as L } from '../constants.js';
import { listarItensParaOBot } from './catalogo.service.js';
import {
  auditoriaDoItem,
  criarItemEstruturado,
  exportarCatalogo,
  importarCatalogo,
  listarItensDoCatalogoPorTenant,
  listarItensEstruturadosDaTela,
  mudarArquivamento,
  obterItemEstruturado,
  previaDaImportacao,
  salvarItemEstruturado,
} from './catalogo-estruturado.service.js';

/**
 * Catálogo estruturado (S2-AJ02, migrations 0183 e 0184) contra o Postgres de verdade: item
 * antigo lido no formato novo sem perda, RLS e isolamento entre tenants, versão e auditoria,
 * CHECKs do banco, teto de 500 itens, importação tudo-ou-nada e ida e volta do CSV, preço
 * vigente para o bot e para o orçamento.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants "SMOKE catalogo estruturado", apagados no fim): só
 * roda com `CRM_DB_TESTS=1`, num banco descartável.
 */

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TAMANHO_SUFIXO = 8;
const TIMEOUT_MS = 120_000;
const PRECO = 120_000;
const PRECO_LEGADO = 15_000;
const PRAZO_DIAS = 5;
const TERCEIRA_LINHA = 3;
const ESPECIAL = 99_000;
const SUPORTE = 5_000;
const CONFLITO = 409;
const NAO_ENCONTRADO = 404;
const INVALIDO = 400;
const UM_DIA_MS = 86_400_000;
const VERSAO_INICIAL = 1;
const SEGUNDA_VERSAO = 2;
const COMPONENTES_ACIMA_DO_TETO = 31;
const TAMANHO_DO_HASH = 64;
const LIMITE_DO_PROMPT = 20;
const QUASE_CHEIO = L.ITENS_POR_EMPRESA - 1;

const corpo = (mudanca = {}) => ({
  nome: 'Kit Pro',
  tipo: 'produto',
  codigo: 'KIT-PRO',
  categoria: 'Kits',
  descricaoCurta: 'Kit completo',
  descricao: null,
  preco: { centavos: PRECO, aPartirDe: false },
  moeda: 'BRL',
  unidade: 'kit',
  precoEspecial: null,
  composicao: [
    {
      nome: 'Ar-condicionado',
      inclusao: 'incluso',
      precoAdicionalCentavos: null,
      quantidade: null,
    },
    { nome: 'Suporte', inclusao: 'opcional', precoAdicionalCentavos: SUPORTE, quantidade: null },
  ],
  prazo: { texto: '5 dias úteis', valor: PRAZO_DIAS, unidade: 'dias' },
  ativo: true,
  ordem: 0,
  ...mudanca,
});

rodar('catálogo estruturado no banco (CRM_DB_TESTS=1)', () => {
  const prisma = getAdminClient();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const tenantCheio = randomUUID();
  const donoA = randomUUID();
  const quemA = { tenantId: tenantA, usuarioId: donoA };
  const quemB = { tenantId: tenantB, usuarioId: null };
  /** @type {string} */
  let legadoId;

  beforeAll(async () => {
    await prisma.tenant.createMany({
      data: [tenantA, tenantB, tenantCheio].map((id) => ({
        id,
        nome: 'SMOKE catalogo estruturado',
        subdomain: `smoke-cate-${id.slice(0, TAMANHO_SUFIXO)}`,
      })),
    });

    await prisma.usuario.create({
      data: {
        id: donoA,
        tenantId: tenantA,
        nome: 'Dono',
        email: `${donoA}@smoke.test`,
        role: ROLES.DONO,
      },
    });

    // Um item "de antes" da 0183: só as colunas da 0090, como a rota antiga grava.
    const [linha] = await prisma.$queryRaw`
      INSERT INTO modulo_crm.catalogo_item (tenant_id, nome, descricao, preco_centavos, a_partir_de)
      VALUES (${tenantA}::uuid, 'Consultoria', 'Hora técnica', 15000, true)
      RETURNING id::text`;

    legadoId = linha.id;
  }, TIMEOUT_MS);

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: { in: [tenantA, tenantB, tenantCheio] } } });
  }, TIMEOUT_MS);

  it(
    'item antigo é lido no formato novo, sem perda e com os padrões',
    async () => {
      const item = await obterItemEstruturado(tenantA, legadoId);

      expect(item).toMatchObject({
        nome: 'Consultoria',
        descricao: 'Hora técnica',
        preco: { centavos: PRECO_LEGADO, aPartirDe: true },
        tipo: 'produto',
        moeda: 'BRL',
        composicao: [],
        prazo: null,
        precoEspecial: null,
        ativo: true,
        arquivado: false,
        ordem: 0,
        versao: VERSAO_INICIAL,
      });
    },
    TIMEOUT_MS,
  );

  it(
    'cria, salva com versão, audita e recusa versão velha',
    async () => {
      const criado = await criarItemEstruturado(quemA, corpo());

      expect(criado).toMatchObject({ versao: VERSAO_INICIAL, atualizadoPor: donoA });
      expect(criado.composicao).toHaveLength(SEGUNDA_VERSAO);

      const salvo = await salvarItemEstruturado(quemA, criado.id, {
        ...corpo({ descricaoCurta: 'Kit completo, pronto para usar' }),
        versao: criado.versao,
      });

      expect(salvo.versao).toBe(SEGUNDA_VERSAO);

      await expect(
        salvarItemEstruturado(quemA, criado.id, { ...corpo(), versao: criado.versao }),
      ).rejects.toMatchObject({ statusCode: CONFLITO, fields: { versao: expect.any(Array) } });

      const { eventos } = await auditoriaDoItem(tenantA, criado.id);

      expect(eventos.map((e) => [e.acao, e.versao, e.campos])).toEqual([
        ['editado', SEGUNDA_VERSAO, ['descricaoCurta']],
        ['criado', VERSAO_INICIAL, []],
      ]);

      expect(eventos[0].usuarioId).toBe(donoA);
    },
    TIMEOUT_MS,
  );

  it(
    'a rota antiga (UPDATE simples) também sobe a versão; UPDATE sem mudança, não',
    async () => {
      const antes = await obterItemEstruturado(tenantA, legadoId);

      await getTenantClient(
        tenantA,
        (tx) => tx.$executeRaw`
          UPDATE modulo_crm.catalogo_item SET updated_at = now()
          WHERE tenant_id = ${tenantA}::uuid AND id = ${legadoId}::uuid`,
      );

      expect((await obterItemEstruturado(tenantA, legadoId)).versao).toBe(antes.versao);

      await getTenantClient(
        tenantA,
        (tx) => tx.$executeRaw`
          UPDATE modulo_crm.catalogo_item SET descricao = 'Hora técnica sênior'
          WHERE tenant_id = ${tenantA}::uuid AND id = ${legadoId}::uuid`,
      );

      expect((await obterItemEstruturado(tenantA, legadoId)).versao).toBe(antes.versao + 1);
    },
    TIMEOUT_MS,
  );

  it(
    'nome e código únicos sem diferenciar maiúscula; outro tenant pode repetir e não enxerga',
    async () => {
      await expect(criarItemEstruturado(quemA, corpo({ codigo: null }))).rejects.toMatchObject({
        statusCode: CONFLITO,
        fields: { nome: expect.any(Array) },
      });

      await expect(
        criarItemEstruturado(quemA, corpo({ nome: 'Outro', codigo: 'kit-pro' })),
      ).rejects.toMatchObject({ statusCode: CONFLITO, fields: { codigo: expect.any(Array) } });

      const doB = await criarItemEstruturado(quemB, corpo());

      await expect(obterItemEstruturado(tenantA, doB.id)).rejects.toMatchObject({
        statusCode: NAO_ENCONTRADO,
      });

      expect((await listarItensDoCatalogoPorTenant(tenantA, { ids: [doB.id] })).length).toBe(0);
      expect((await auditoriaDoItem(tenantA, doB.id)).eventos).toEqual([]);

      await expect(
        salvarItemEstruturado(quemA, doB.id, { ...corpo(), versao: doB.versao }),
      ).rejects.toMatchObject({ statusCode: NAO_ENCONTRADO });
    },
    TIMEOUT_MS,
  );

  it(
    'RLS: o app_tenant não grava em outro tenant nem altera ou apaga a auditoria',
    async () => {
      await expect(
        getTenantClient(
          tenantA,
          (tx) => tx.$executeRaw`
            INSERT INTO modulo_crm.catalogo_item (tenant_id, nome)
            VALUES (${tenantB}::uuid, 'Vazamento')`,
        ),
      ).rejects.toThrow();

      await expect(
        getTenantClient(
          tenantA,
          (tx) => tx.$executeRaw`
            UPDATE modulo_crm.catalogo_item_auditoria SET acao = 'editado'
            WHERE tenant_id = ${tenantA}::uuid`,
        ),
      ).rejects.toThrow();

      await expect(
        getTenantClient(
          tenantA,
          (tx) => tx.$executeRaw`
            DELETE FROM modulo_crm.catalogo_item_auditoria WHERE tenant_id = ${tenantA}::uuid`,
        ),
      ).rejects.toThrow();

      const lidasPeloA = await getTenantClient(
        tenantA,
        (tx) => tx.$queryRaw`
          SELECT count(*)::int AS n FROM modulo_crm.catalogo_item_auditoria
          WHERE tenant_id = ${tenantB}::uuid`,
      );

      expect(lidasPeloA[0].n).toBe(0);
    },
    TIMEOUT_MS,
  );

  it(
    'o banco recusa composição que não é lista, mais de 30 componentes, especial maior que o preço, prazo pela metade e arquivado ativo',
    async () => {
      const muitos = JSON.stringify(
        Array.from({ length: COMPONENTES_ACIMA_DO_TETO }, (_, i) => ({
          nome: `C${i}`,
          inclusao: 'incluso',
        })),
      );
      const insere = (sql) => expect(getTenantClient(tenantA, sql)).rejects.toThrow();

      await insere(
        (tx) => tx.$executeRaw`
          INSERT INTO modulo_crm.catalogo_item (tenant_id, nome, composicao)
          VALUES (${tenantA}::uuid, 'X1', '{}'::jsonb)`,
      );

      await insere(
        (tx) => tx.$executeRaw`
          INSERT INTO modulo_crm.catalogo_item (tenant_id, nome, composicao)
          VALUES (${tenantA}::uuid, 'X2', ${muitos}::jsonb)`,
      );

      await insere(
        (tx) => tx.$executeRaw`
          INSERT INTO modulo_crm.catalogo_item (tenant_id, nome, preco_centavos, preco_especial_centavos)
          VALUES (${tenantA}::uuid, 'X3', 100, 200)`,
      );

      await insere(
        (tx) => tx.$executeRaw`
          INSERT INTO modulo_crm.catalogo_item (tenant_id, nome, prazo_texto, prazo_valor)
          VALUES (${tenantA}::uuid, 'X4', '5 dias', 5)`,
      );

      await insere(
        (tx) => tx.$executeRaw`
          INSERT INTO modulo_crm.catalogo_item (tenant_id, nome, ativo, arquivado_em)
          VALUES (${tenantA}::uuid, 'X5', true, now())`,
      );

      await insere(
        (tx) => tx.$executeRaw`
          INSERT INTO modulo_crm.catalogo_item (tenant_id, nome, tipo)
          VALUES (${tenantA}::uuid, 'X6', 'variante')`,
      );
    },
    TIMEOUT_MS,
  );

  it(
    'arquivar tira do bot e da lista atual; desarquivar volta inativo; tudo auditado',
    async () => {
      const item = await criarItemEstruturado(quemA, corpo({ nome: 'Arquivável', codigo: null }));
      const arquivado = await mudarArquivamento(quemA, item.id, true);

      expect(arquivado).toMatchObject({ ativo: false, arquivado: true });

      const atuais = await listarItensEstruturadosDaTela(tenantA, {});

      expect(atuais.itens.map((i) => i.id)).not.toContain(item.id);

      expect(
        (await listarItensEstruturadosDaTela(tenantA, { estado: 'arquivados' })).itens.map(
          (i) => i.id,
        ),
      ).toContain(item.id);

      expect(
        (await listarItensParaOBot(tenantA, { ativo: true })).itens.map((i) => i.id),
      ).not.toContain(item.id);

      const volta = await mudarArquivamento(quemA, item.id, false);

      expect(volta).toMatchObject({ ativo: false, arquivado: false });

      expect((await auditoriaDoItem(tenantA, item.id)).eventos.map((e) => e.acao)).toEqual([
        'desarquivado',
        'arquivado',
        'criado',
      ]);
    },
    TIMEOUT_MS,
  );

  it(
    'preço especial vigente: o bot e o orçamento leem o especial; fora da vigência, o normal',
    async () => {
      const ontem = new Date(Date.now() - UM_DIA_MS).toISOString();
      const amanha = new Date(Date.now() + UM_DIA_MS).toISOString();
      const vigente = await criarItemEstruturado(
        quemA,
        corpo({
          nome: 'Promo',
          codigo: 'PROMO',
          precoEspecial: { centavos: ESPECIAL, inicio: ontem, fim: amanha },
        }),
      );
      const vencido = await criarItemEstruturado(
        quemA,
        corpo({
          nome: 'Promo vencida',
          codigo: 'PROMO-V',
          precoEspecial: { centavos: ESPECIAL, inicio: null, fim: ontem },
        }),
      );
      const { itens } = await listarItensParaOBot(tenantA, { ativo: true });
      const doBot = (id) => itens.find((i) => i.id === id);

      expect(doBot(vigente.id)).toMatchObject({
        preco: { centavos: ESPECIAL, aPartirDe: false },
        precoCheio: PRECO,
        composicao: expect.any(Array),
        prazo: { texto: '5 dias úteis', valor: PRAZO_DIAS, unidade: 'dias' },
      });

      expect(doBot(vencido.id).preco).toEqual({ centavos: PRECO, aPartirDe: false });
      expect(doBot(vencido.id)).not.toHaveProperty('precoCheio');
      expect(doBot(legadoId)).not.toHaveProperty('composicao');

      const [orcamento] = await buscarItensDoCatalogoPorIds(tenantA, [vigente.id]);

      expect(orcamento.preco_centavos).toBe(ESPECIAL);
    },
    TIMEOUT_MS,
  );

  it(
    'importação: prévia linha a linha, tudo ou nada, e o CSV exportado reimporta sem perda',
    async () => {
      const comErro = [
        'nome;preço;opcionais;inclusos',
        'Item Novo;100,00;Suporte (+10,00);Cabo',
        'Item Ruim;abc;;',
      ].join('\n');
      const previa = await previaDaImportacao(tenantA, comErro);

      expect(previa.podeImportar).toBe(false);

      expect(previa.linhas[1]).toMatchObject({
        numero: TERCEIRA_LINHA,
        acao: 'erro',
        erros: [expect.objectContaining({ coluna: 'preco' })],
      });

      await expect(importarCatalogo(quemA, comErro)).rejects.toMatchObject({
        statusCode: INVALIDO,
      });

      expect(
        (await listarItensEstruturadosDaTela(tenantA, { busca: 'Item Novo' })).itens,
      ).toHaveLength(0);

      const antes = (await listarItensEstruturadosDaTela(tenantA, {})).itens;
      const { conteudo } = await exportarCatalogo(tenantA);
      const reimportado = await importarCatalogo(quemA, conteudo);

      expect(reimportado).toEqual({ criados: 0, atualizados: antes.length });

      const depois = (await listarItensEstruturadosDaTela(tenantA, {})).itens;
      const semVersao = (lista) =>
        lista.map((item) => {
          const resto = { ...item };

          delete resto.versao;
          delete resto.atualizadoEm;
          delete resto.atualizadoPor;

          return resto;
        });

      expect(semVersao(depois)).toEqual(semVersao(antes));

      const nova = await importarCatalogo(
        quemA,
        comErro.split('\n').slice(0, SEGUNDA_VERSAO).join('\n'),
      );

      expect(nova).toEqual({ criados: 1, atualizados: 0 });
    },
    TIMEOUT_MS,
  );

  it(
    'teto de 500 itens por empresa: o service recusa e o banco garante',
    async () => {
      await prisma.$executeRaw`
        INSERT INTO modulo_crm.catalogo_item (tenant_id, nome)
        SELECT ${tenantCheio}::uuid, 'Item ' || g
        FROM generate_series(1, ${QUASE_CHEIO}::int) AS g`;

      const ultimo = await criarItemEstruturado(
        { tenantId: tenantCheio, usuarioId: null },
        corpo({ codigo: null }),
      );

      expect(ultimo.nome).toBe('Kit Pro');

      await expect(
        criarItemEstruturado(
          { tenantId: tenantCheio, usuarioId: null },
          corpo({ nome: 'Mais um', codigo: null }),
        ),
      ).rejects.toMatchObject({ statusCode: CONFLITO });

      await expect(
        getTenantClient(
          tenantCheio,
          (tx) => tx.$executeRaw`
            INSERT INTO modulo_crm.catalogo_item (tenant_id, nome)
            VALUES (${tenantCheio}::uuid, 'Pelo banco')`,
        ),
      ).rejects.toThrow(/500/u);

      const lista = await listarItensEstruturadosDaTela(tenantCheio, {});

      expect(lista.total).toBe(L.ITENS_POR_EMPRESA);
      expect(lista.itens).toHaveLength(L.LISTA_MAXIMA);
    },
    TIMEOUT_MS,
  );

  it(
    'política de preço e mídias: padrão, gravação, importação que preserva, bot sem o valor e arquivos primeiro',
    async () => {
      // Padrão: o item de antes e o criado sem os campos novos saem "mostrar" e sem mídias.
      const legado = await obterItemEstruturado(tenantA, legadoId);

      expect(legado).toMatchObject({ politicaPreco: 'mostrar', midias: [] });

      // Três arquivos da biblioteca enviável: o mais antigo NÃO é o do item.
      const arquivos = [];

      for (const nome of ['antigo', 'recente', 'foto-do-item']) {
        const [{ id }] = await prisma.$queryRaw`
          INSERT INTO public.arquivos (tenant_id, modulo, mime, tamanho_bytes, chave, estado)
          VALUES (${tenantA}::uuid, 'atendimento', 'image/png', 10, ${`smoke/${randomUUID()}`}, 'disponivel')
          RETURNING id::text`;
        const [{ id: enviavel }] = await prisma.$queryRaw`
          INSERT INTO modulo_atendimento.arquivos_enviaveis
            (tenant_id, arquivo_id, nome, quando_enviar, tipo, mime, tamanho_bytes, hash_sha256, created_at)
          VALUES (${tenantA}::uuid, ${id}::uuid, ${nome}, 'quando pedirem', 'imagem', 'image/png', 10,
            ${randomUUID().replaceAll('-', '').padEnd(TAMANHO_DO_HASH, '0')}, now() + (${arquivos.length} * interval '1 minute'))
          RETURNING id::text`;

        arquivos.push(enviavel);
      }

      const foto = arquivos[2];
      const criado = await criarItemEstruturado(
        quemA,
        corpo({
          nome: 'Kit com foto',
          codigo: 'KIT-FOTO',
          politicaPreco: 'ocultar',
          midias: [foto],
        }),
      );

      expect(criado).toMatchObject({ politicaPreco: 'ocultar', midias: [foto] });

      // Salvar sem os campos novos não mexe neles; mudar a política sobe a versão e audita o campo.
      const semMexer = await salvarItemEstruturado(quemA, criado.id, {
        ...corpo({ nome: 'Kit com foto', codigo: 'KIT-FOTO' }),
        versao: criado.versao,
      });

      expect(semMexer).toMatchObject({ politicaPreco: 'ocultar', midias: [foto] });

      const mudado = await salvarItemEstruturado(quemA, criado.id, {
        ...corpo({ nome: 'Kit com foto', codigo: 'KIT-FOTO', politicaPreco: 'apos_diagnostico' }),
        versao: semMexer.versao,
      });

      expect(mudado.politicaPreco).toBe('apos_diagnostico');
      expect(mudado.versao).toBe(semMexer.versao + 1);

      expect((await auditoriaDoItem(tenantA, criado.id)).eventos[0].campos).toContain(
        'politicaPreco',
      );

      // Banco: política inválida é recusada.
      await expect(
        getTenantClient(
          tenantA,
          (tx) => tx.$executeRaw`
            UPDATE modulo_crm.catalogo_item SET politica_preco = 'esconder' WHERE id = ${criado.id}::uuid`,
        ),
      ).rejects.toThrow(/politica_preco/u);

      // Importação por CSV atualiza o item sem zerar política nem mídias.
      await importarCatalogo(quemA, 'codigo;nome;preco\nKIT-FOTO;Kit com foto;900,00');

      expect(await obterItemEstruturado(tenantA, criado.id)).toMatchObject({
        politicaPreco: 'apos_diagnostico',
        midias: [foto],
      });

      // Bot: "ocultar" não leva valor nenhum; "após o diagnóstico" leva valor e a política.
      await salvarItemEstruturado(quemA, criado.id, {
        ...corpo({ nome: 'Kit com foto', codigo: 'KIT-FOTO', politicaPreco: 'ocultar' }),
        versao: (await obterItemEstruturado(tenantA, criado.id)).versao,
      });

      const { itens } = await listarItensParaOBot(tenantA, { ativo: true });
      const oculto = itens.find((i) => i.id === criado.id);

      expect(oculto).toMatchObject({ politicaPreco: 'ocultar', preco: null, midias: [foto] });
      expect(JSON.stringify(oculto)).not.toContain(String(PRECO));
      expect(JSON.stringify(oculto)).not.toContain(String(SUPORTE));
      expect(oculto.composicao.map((c) => c.nome)).toContain('Ar-condicionado');

      // Orçamento (equipe) continua com o preço do item.
      const [paraOrcamento] = await buscarItensDoCatalogoPorIds(tenantA, [criado.id]);

      expect(paraOrcamento.preco_centavos ?? paraOrcamento.precoCentavos).toBe(PRECO);

      // Arquivos do prompt: o anexado a item ativo vem primeiro, mesmo sendo o mais novo.
      const lista = await listarAtivosParaOPrompt(tenantA, LIMITE_DO_PROMPT);

      expect(lista[0].id).toBe(foto);
      expect(lista.map((a) => a.id).slice(1)).toEqual([arquivos[0], arquivos[1]]);

      // Item arquivado deixa de priorizar o arquivo.
      await mudarArquivamento(quemA, criado.id, true);

      expect((await listarAtivosParaOPrompt(tenantA, LIMITE_DO_PROMPT))[0].id).toBe(arquivos[0]);

      // Outro tenant não vê os arquivos nem prioriza com o item do A.
      expect(await listarAtivosParaOPrompt(tenantB, LIMITE_DO_PROMPT)).toEqual([]);
      expect(quemB.tenantId).toBe(tenantB);
    },
    TIMEOUT_MS,
  );
});
