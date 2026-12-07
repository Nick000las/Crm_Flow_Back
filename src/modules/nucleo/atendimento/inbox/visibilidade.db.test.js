/**
 * @file Aceite de quem vê conversa e mídia (S1-E05, EQP-06) contra o Postgres: o filtro da lista
 * por papel e o 404 cruzado entre OPERADORes em todos os pontos (cabeçalho, mensagens, mídia,
 * vínculo, leitura, upload, gancho `autorizarArquivo` e reenvio do arquivo), mais o 410 da
 * retenção.
 *
 * GRAVA no banco de `DATABASE_URL` (tenant SMOKE, apagado no fim): só roda com
 * `CRM_DB_TESTS=1`. Exige as migrations 0054 e 0070 a 0074. A API do CRM e a URL assinada do C5
 * são dubladas (sem provedor de arquivos aqui).
 */
import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { marcarConversaComoLida } from '#modules/nucleo/atendimento/envio/services/leitura.service.js';
import { subirArquivoDoAtendente } from '#modules/nucleo/atendimento/envio/services/upload.service.js';
import { autorizarArquivo } from '#modules/nucleo/atendimento/services/arquivos.service.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';

import { listarConversas, listarMensagens, obterConversa } from './services/inbox.service.js';
import {
  obterMidiaDaMensagem,
  podeUsarArquivoNoEnvio,
  podeVerArquivo,
} from './services/midia.service.js';
import { buscarPessoasDaConversa } from './services/vinculo.service.js';

const URL_FALSA = 'https://armazenamento.test/assinada';

vi.mock('#core/registry/modules.js', () => ({
  obterApiPublica: () => ({ buscarPessoasParaVinculo: async () => ({ itens: [] }) }),
}));

vi.mock('#core/armazenamento/armazenamento.js', () => ({
  urlAssinada: vi.fn(async () => ({ url: URL_FALSA, expiraEm: new Date().toISOString() })),
  guardarArquivo: vi.fn(),
}));

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const LIMITE_ALEATORIO = 1_000_000_000;
const PAGINA = 50;
const DIA_MS = 86_400_000;
/** O `tamanho_bytes` gravado em `criarArquivo`. */
const TAMANHO_DO_AUDIO = 10;

rodar(
  'Quem vê conversa e mídia (S1-E05) no banco (CRM_DB_TESTS=1)',
  { timeout: TIMEOUT_MS },
  () => {
    const prisma = getAdminClient();
    const tenant = randomUUID();
    const dono = randomUUID();
    const op1 = randomUUID();
    const op2 = randomUUID();
    /** @type {Record<string, string>} */
    const conversas = {};
    /** @type {Record<string, string>} */
    const mensagens = {};
    /** @type {Record<string, string>} */
    const arquivos = {};

    const leitor = (userId, role) => ({ tenantId: tenant, userId, role });
    const ator = (usuarioId, papel) => ({ tenantId: tenant, usuarioId, papel, origem: 'usuario' });

    /** @param {string} canalId @param {string | null} responsavel */
    async function criarConversa(canalId, responsavel) {
      const [contato] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo)
      VALUES (${tenant}::uuid, ${canalId}::uuid, ${`55119${randomInt(LIMITE_ALEATORIO)}`})
      RETURNING id::text
    `;
      const [conversa] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.conversas (tenant_id, canal_id, contato_id, usuario_atribuido_id)
      VALUES (${tenant}::uuid, ${canalId}::uuid, ${contato.id}::uuid, ${responsavel}::uuid)
      RETURNING id::text
    `;

      return conversa.id;
    }

    /** @param {Date | null} retencaoAte */
    async function criarArquivo(retencaoAte = null) {
      const [arquivo] = await prisma.$queryRaw`
      INSERT INTO public.arquivos (tenant_id, modulo, mime, tamanho_bytes, chave, estado, retencao_ate)
      VALUES (${tenant}::uuid, 'atendimento', 'audio/ogg', ${TAMANHO_DO_AUDIO},
              ${`smoke/visibilidade/${randomUUID()}`}, 'disponivel', ${retencaoAte})
      RETURNING id::text
    `;

      return arquivo.id;
    }

    /** @param {string} canalId @param {string} conversaId @param {string} arquivoId */
    async function criarAudio(canalId, conversaId, arquivoId) {
      const [mensagem] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.mensagens (tenant_id, conversa_id, canal_id, direcao, tipo, arquivo_id)
      VALUES (${tenant}::uuid, ${conversaId}::uuid, ${canalId}::uuid, 'entrada', 'audio', ${arquivoId}::uuid)
      RETURNING id::text
    `;

      return mensagem.id;
    }

    beforeAll(async () => {
      await prisma.tenant.create({
        data: {
          id: tenant,
          nome: 'SMOKE visibilidade',
          subdomain: `smoke-vis-${tenant.slice(0, TAMANHO_SUFIXO)}`,
        },
      });

      for (const [id, nome, role] of [
        [dono, 'Dona', ROLES.DONO],
        [op1, 'Op Um', ROLES.OPERADOR],
        [op2, 'Op Dois', ROLES.OPERADOR],
      ]) {
        await prisma.usuario.create({
          data: { id, tenantId: tenant, nome, email: `${id}@smoke.test`, senhaHash: 'test', role },
        });
      }

      const [{ id: canal }] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
      VALUES (${tenant}::uuid, 'whatsapp', 'Canal SMOKE', ${`97${randomInt(LIMITE_ALEATORIO)}`}, 'ativo')
      RETURNING id::text
    `;

      conversas.doOp1 = await criarConversa(canal, op1);
      conversas.doOp2 = await criarConversa(canal, op2);
      conversas.semDono = await criarConversa(canal, null);

      arquivos.doOp1 = await criarArquivo();
      arquivos.doOp2 = await criarArquivo();
      arquivos.vencido = await criarArquivo(new Date(Date.now() - DIA_MS));
      arquivos.solto = await criarArquivo();

      mensagens.doOp1 = await criarAudio(canal, conversas.doOp1, arquivos.doOp1);
      mensagens.doOp2 = await criarAudio(canal, conversas.doOp2, arquivos.doOp2);
      mensagens.vencida = await criarAudio(canal, conversas.semDono, arquivos.vencido);
    });

    afterAll(async () => {
      await prisma.tenant.deleteMany({ where: { id: tenant } });

      const restantes = await prisma.tenant.count({ where: { id: tenant } });

      await encerrarCache();
      expect(restantes).toBe(0);
    });

    it('1. lista: DONO e MASTER veem tudo; cada OPERADOR, as suas e as sem dono', async () => {
      const ids = async (quem) =>
        new Set(
          (await listarConversas(quem, { escopo: 'todas', limite: PAGINA })).itens.map((i) => i.id),
        );
      const todas = new Set(Object.values(conversas));

      expect(await ids(leitor(dono, ROLES.DONO))).toEqual(todas);
      expect(await ids(leitor(randomUUID(), ROLES.MASTER))).toEqual(todas);

      expect(await ids(leitor(op1, ROLES.OPERADOR))).toEqual(
        new Set([conversas.doOp1, conversas.semDono]),
      );

      expect(await ids(leitor(op2, ROLES.OPERADOR))).toEqual(
        new Set([conversas.doOp2, conversas.semDono]),
      );
    });

    it('2. 404 cruzado: o OPERADOR 1 não alcança a conversa do 2 por nenhuma rota', async () => {
      const eu = leitor(op1, ROLES.OPERADOR);
      const alheia = conversas.doOp2;
      const naoEncontrado = { statusCode: HTTP_STATUS.NOT_FOUND };

      await expect(obterConversa(eu, alheia)).rejects.toMatchObject(naoEncontrado);

      await expect(listarMensagens(eu, alheia, { limite: PAGINA })).rejects.toMatchObject(
        naoEncontrado,
      );

      await expect(obterMidiaDaMensagem(eu, alheia, mensagens.doOp2)).rejects.toMatchObject(
        naoEncontrado,
      );

      await expect(buscarPessoasDaConversa(eu, alheia, { busca: 'Ana' })).rejects.toMatchObject(
        naoEncontrado,
      );

      await expect(
        marcarConversaComoLida({
          tenantId: tenant,
          conversaId: alheia,
          ator: { usuarioId: op1, papel: ROLES.OPERADOR },
        }),
      ).rejects.toMatchObject(naoEncontrado);

      await expect(
        subirArquivoDoAtendente({
          tenantId: tenant,
          conversaId: alheia,
          leitor: { usuarioId: op1, papel: ROLES.OPERADOR },
          arquivo: { buffer: new Uint8Array(1), mime: 'image/png', nome: 'a.png' },
        }),
      ).rejects.toMatchObject(naoEncontrado);

      // A mensagem do 2 pedida pela conversa do 1 também não abre.
      await expect(
        obterMidiaDaMensagem(eu, conversas.doOp1, mensagens.doOp2),
      ).rejects.toMatchObject(naoEncontrado);
    });

    it('3. a própria conversa e a sem dono abrem; a mídia sai com a URL do C5', async () => {
      const eu = leitor(op1, ROLES.OPERADOR);

      await expect(obterConversa(eu, conversas.doOp1)).resolves.toMatchObject({
        id: conversas.doOp1,
      });

      await expect(obterConversa(eu, conversas.semDono)).resolves.toMatchObject({
        id: conversas.semDono,
      });

      await expect(
        obterMidiaDaMensagem(eu, conversas.doOp1, mensagens.doOp1),
      ).resolves.toMatchObject({ url: URL_FALSA, mime: 'audio/ogg', tamanho: TAMANHO_DO_AUDIO });

      await expect(
        obterMidiaDaMensagem(leitor(dono, ROLES.DONO), conversas.doOp2, mensagens.doOp2),
      ).resolves.toMatchObject({ url: URL_FALSA });
    });

    it('4. retenção vencida: 410', async () => {
      await expect(
        obterMidiaDaMensagem(leitor(op1, ROLES.OPERADOR), conversas.semDono, mensagens.vencida),
      ).rejects.toMatchObject({ statusCode: HTTP_STATUS.GONE });
    });

    it('5. gancho autorizarArquivo e reenvio: o arquivo vale o que vale a conversa', async () => {
      const arquivo = (arquivoId) => ({ arquivoId, tenantId: tenant, modulo: 'atendimento' });

      expect(await autorizarArquivo(ator(op1, ROLES.OPERADOR), arquivo(arquivos.doOp1))).toBe(true);

      expect(await autorizarArquivo(ator(op1, ROLES.OPERADOR), arquivo(arquivos.doOp2))).toBe(
        false,
      );

      expect(await autorizarArquivo(ator(op2, ROLES.OPERADOR), arquivo(arquivos.doOp2))).toBe(true);
      expect(await autorizarArquivo(ator(dono, ROLES.DONO), arquivo(arquivos.doOp2))).toBe(true);

      expect(await autorizarArquivo(ator(op1, ROLES.OPERADOR), arquivo(arquivos.solto))).toBe(
        false,
      );

      expect(await autorizarArquivo(ator(dono, ROLES.DONO), arquivo(arquivos.solto))).toBe(true);

      const op1Leitor = { usuarioId: op1, papel: ROLES.OPERADOR };

      expect(
        await podeUsarArquivoNoEnvio(op1Leitor, { tenantId: tenant, arquivoId: arquivos.doOp2 }),
      ).toBe(false);

      expect(
        await podeUsarArquivoNoEnvio(op1Leitor, { tenantId: tenant, arquivoId: arquivos.solto }),
      ).toBe(true);

      expect(
        await podeVerArquivo(op1Leitor, { tenantId: randomUUID(), arquivoId: arquivos.doOp1 }),
      ).toBe(false);
    });
  },
);
