/**
 * @file Testes de banco do copiloto do atendente (S2-G01, S2-G02): visibilidade por papel, RLS
 * entre tenants (o prompt nunca leva mensagem de outro tenant), custo em `uso_ia`, teto e flag de
 * IA, falha do provedor sem custo e nada enviado nem gravado na conversa. O provedor de IA e o
 * CRM são dublês: nenhuma chamada de rede.
 *
 * GRAVA no banco de `DATABASE_URL` (tenants SMOKE, apagados no fim): só roda com `CRM_DB_TESTS=1`.
 */
import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { encerrarCache } from '#core/cache/cache.js';
import { getAdminClient } from '#core/db/tenantClient.js';
import { invalidarFeatures } from '#core/tenant/feature-flags.js';
import { invalidarAcessoModulo } from '#core/tenant/module-access.js';

import { chamarIA } from '../adapters/ia-openai-compat.provider.js';
import { ATENDIMENTO_FEATURES, MODULO_ATENDIMENTO } from '../constants.js';
import { melhorarTexto, resumirConversa, sugerirResposta } from './services/copiloto.service.js';

const PRECO_DO_KIT = 120_000;

vi.mock('../adapters/ia-openai-compat.provider.js', async (importOriginal) => ({
  ...(await importOriginal()),
  chamarIA: vi.fn(),
}));

vi.mock('#core/registry/modules.js', () => ({
  obterApiPublica: () => ({
    lerContextoPessoa: async () => ({ campos: {}, situacao: 'ativa' }),
    listarCatalogo: async () => ({
      itens: [
        {
          id: 'p1',
          nome: 'Kit Pro',
          descricao: 'Instalação inclusa.',
          preco: { centavos: PRECO_DO_KIT, aPartirDe: false },
        },
      ],
    }),
  }),
}));

vi.mock('#core/tenant/usuario-bot.js', () => ({
  buscarUsuarioBot: async () => '00000000-0000-4000-8000-0000000000b0',
}));

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const TAMANHO_SUFIXO = 8;
const LIMITE_ALEATORIO = 1_000_000_000;
const TETO_DE_IA = 100_000;
const TOKENS_ENTRADA = 800;
const TOKENS_SAIDA = 60;
const NAO_ENCONTRADA = 404;
const SEGREDO_DO_OUTRO = 'SEGREDO-DO-TENANT-B';
const AMBIENTE = {
  IA_BASE_URL: 'https://ia.teste.invalid/v1',
  IA_API_KEY: 'chave-de-teste',
  IA_MODELO: 'gpt-4o-mini',
};

/** @param {string} texto */
const resposta = (texto) => ({
  texto,
  tokensEntrada: TOKENS_ENTRADA,
  tokensSaida: TOKENS_SAIDA,
  tokensCache: 0,
  usageAusente: false,
});

rodar('Copiloto do atendente no banco (CRM_DB_TESTS=1)', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const A = {
    id: randomUUID(),
    canalId: '',
    dono: randomUUID(),
    op1: randomUUID(),
    op2: randomUUID(),
  };
  const B = { id: randomUUID(), canalId: '', dono: randomUUID() };
  const conversas = { doOp1: '', doOp2: '', semDono: '', deB: '' };
  const original = {};

  const criarTenant = async (t, { ia }) => {
    await prisma.tenant.create({
      data: {
        id: t.id,
        nome: 'SMOKE copiloto',
        subdomain: `smoke-cop-${t.id.slice(0, TAMANHO_SUFIXO)}`,
      },
    });

    await prisma.tenantModule.create({ data: { tenantId: t.id, moduleKey: MODULO_ATENDIMENTO } });

    const features = [ATENDIMENTO_FEATURES.CANAL_WHATSAPP, ATENDIMENTO_FEATURES.INBOX];

    for (const featureKey of ia ? [...features, ATENDIMENTO_FEATURES.IA] : features) {
      await prisma.tenantModuleFeature.create({
        data: { tenantId: t.id, moduleKey: MODULO_ATENDIMENTO, featureKey },
      });
    }

    await invalidarFeatures(t.id);
    await invalidarAcessoModulo(t.id);

    await prisma.$executeRaw`
      INSERT INTO modulo_atendimento.config_ia (tenant_id, teto_mensal_centavos)
      VALUES (${t.id}::uuid, ${TETO_DE_IA})
    `;

    for (const [id, role] of Object.entries(t)
      .filter(([chave]) => ['dono', 'op1', 'op2'].includes(chave))
      .map(([chave, id]) => [id, chave === 'dono' ? 'DONO' : 'OPERADOR'])) {
      await prisma.usuario.create({
        data: {
          id,
          tenantId: t.id,
          nome: `U ${id.slice(0, TAMANHO_SUFIXO)}`,
          email: `${id}@smoke.test`,
          senhaHash: 'test',
          role,
          ativo: true,
        },
      });
    }

    t.canalId = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
        VALUES (${t.id}::uuid, 'whatsapp', 'Canal', ${`94${randomInt(LIMITE_ALEATORIO)}1`}, 'ativo')
        RETURNING id::text
      `
    )[0].id;
  };

  const novaConversa = async (t, responsavelId) => {
    const contato = (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.contatos_canal (tenant_id, canal_id, identificador_externo)
        VALUES (${t.id}::uuid, ${t.canalId}::uuid, ${randomUUID()})
        RETURNING id::text
      `
    )[0].id;

    return (
      await prisma.$queryRaw`
        INSERT INTO modulo_atendimento.conversas
          (tenant_id, canal_id, contato_id, usuario_atribuido_id, modo_ia, janela_24h_expira_em)
        VALUES (${t.id}::uuid, ${t.canalId}::uuid, ${contato}::uuid, ${responsavelId}::uuid,
                'desativado', now() + interval '24 hours')
        RETURNING id::text
      `
    )[0].id;
  };

  const mensagem = (t, conversaId, direcao, texto) =>
    prisma.$executeRaw`
      INSERT INTO modulo_atendimento.mensagens
        (tenant_id, conversa_id, canal_id, direcao, tipo, conteudo, external_id)
      VALUES (${t.id}::uuid, ${conversaId}::uuid, ${t.canalId}::uuid, ${direcao}, 'texto', ${texto},
              ${`wamid.SMOKE.COP.${randomUUID()}`})
    `;

  const usoDeIa = (t) => prisma.$queryRaw`
    SELECT modelo, unidade, tokens_entrada, tokens_saida, custo_centavos::float AS custo
    FROM modulo_atendimento.uso_ia WHERE tenant_id = ${t.id}::uuid
  `;

  const totalDeMensagens = async (t) =>
    Number(
      (
        await prisma.$queryRaw`
          SELECT count(*)::int AS n FROM modulo_atendimento.mensagens WHERE tenant_id = ${t.id}::uuid
        `
      )[0].n,
    );

  const leitor = (t, userId, role) => ({ tenantId: t.id, userId, role });
  const op1 = () => leitor(A, A.op1, 'OPERADOR');

  beforeAll(async () => {
    for (const [chave, valor] of Object.entries(AMBIENTE)) {
      original[chave] = process.env[chave];
      process.env[chave] = valor;
    }

    await criarTenant(A, { ia: true });
    await criarTenant(B, { ia: false });
    conversas.doOp1 = await novaConversa(A, A.op1);
    conversas.doOp2 = await novaConversa(A, A.op2);
    conversas.semDono = await novaConversa(A, null);
    conversas.deB = await novaConversa(B, null);
    await mensagem(A, conversas.doOp1, 'entrada', 'Quanto custa o Kit Pro?');
    await mensagem(A, conversas.doOp1, 'saida', 'Já te respondo!');
    await mensagem(A, conversas.doOp2, 'entrada', 'Oi, quero ajuda');
    await mensagem(B, conversas.deB, 'entrada', SEGREDO_DO_OUTRO);
  });

  beforeEach(async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(chamarIA).mockReset();
    await prisma.$executeRaw`DELETE FROM modulo_atendimento.uso_ia WHERE tenant_id = ${A.id}::uuid`;
  });

  afterAll(async () => {
    await prisma.tenant.deleteMany({ where: { id: { in: [A.id, B.id] } } });

    for (const [chave, valor] of Object.entries(original)) {
      if (valor === undefined) {
        delete process.env[chave];
      } else {
        process.env[chave] = valor;
      }
    }

    vi.restoreAllMocks();
    await encerrarCache();
  });

  it('sugestão: rascunho com o preço do catálogo, custo em uso_ia e nada gravado na conversa', async () => {
    vi.mocked(chamarIA).mockResolvedValue(
      resposta('{"decisao":"responder","resposta":"O Kit Pro custa R$ 1.200,00."}'),
    );

    const antes = await totalDeMensagens(A);
    const r = await sugerirResposta(op1(), conversas.doOp1);

    expect(r).toMatchObject({ disponivel: true, texto: 'O Kit Pro custa R$ 1.200,00.' });

    const [uso] = await usoDeIa(A);

    expect(uso).toMatchObject({
      modelo: 'gpt-4o-mini',
      unidade: 'tokens',
      tokens_entrada: TOKENS_ENTRADA,
    });

    expect(uso.custo).toBeGreaterThan(0);
    expect(await totalDeMensagens(A)).toBe(antes);

    const prompt = JSON.stringify(vi.mocked(chamarIA).mock.calls[0][0].mensagens);

    expect(prompt).toContain('Quanto custa o Kit Pro?');
    expect(prompt).not.toContain(SEGREDO_DO_OUTRO);
  });

  it('sugestão: preço inventado não vira rascunho', async () => {
    vi.mocked(chamarIA).mockResolvedValue(
      resposta('{"decisao":"responder","resposta":"O Kit Pro custa R$ 50,00."}'),
    );

    expect(await sugerirResposta(op1(), conversas.doOp1)).toMatchObject({
      disponivel: false,
      motivo: 'sem_sugestao',
    });
  });

  it('operador só usa a conversa dele ou a sem dono; DONO usa todas', async () => {
    vi.mocked(chamarIA).mockResolvedValue(resposta('Olá! Posso ajudar?'));

    await expect(melhorarTexto(op1(), conversas.doOp2, 'ola')).rejects.toMatchObject({
      statusCode: NAO_ENCONTRADA,
    });

    await expect(resumirConversa(op1(), conversas.doOp2)).rejects.toMatchObject({
      statusCode: NAO_ENCONTRADA,
    });

    expect((await melhorarTexto(op1(), conversas.semDono, 'ola')).disponivel).toBe(true);

    expect(
      (await melhorarTexto(leitor(A, A.dono, 'DONO'), conversas.doOp2, 'ola')).disponivel,
    ).toBe(true);
  });

  it('isolamento: conversa de outro tenant é 404, nem com o id certo', async () => {
    await expect(sugerirResposta(leitor(A, A.dono, 'DONO'), conversas.deB)).rejects.toMatchObject({
      statusCode: NAO_ENCONTRADA,
    });

    await expect(resumirConversa(leitor(B, B.dono, 'DONO'), conversas.doOp1)).rejects.toMatchObject(
      { statusCode: NAO_ENCONTRADA },
    );

    expect(chamarIA).not.toHaveBeenCalled();
  });

  it('resumo da conversa: só as mensagens dela, sem gravar na ficha, com custo medido', async () => {
    vi.mocked(chamarIA).mockResolvedValue(resposta('O cliente perguntou o preço do Kit Pro.'));

    const r = await resumirConversa(op1(), conversas.doOp1);

    expect(r).toMatchObject({
      disponivel: true,
      resumo: 'O cliente perguntou o preço do Kit Pro.',
    });

    const prompt = JSON.stringify(vi.mocked(chamarIA).mock.calls[0][0].mensagens);

    expect(prompt).toContain('Kit Pro');
    expect(prompt).not.toContain('Oi, quero ajuda');
    expect(prompt).not.toContain(SEGREDO_DO_OUTRO);
    expect(await usoDeIa(A)).toHaveLength(1);

    const [{ resumo_ate: marca }] = await prisma.$queryRaw`
      SELECT resumo_ate FROM modulo_atendimento.conversas WHERE id = ${conversas.doOp1}::uuid
    `;

    expect(marca).toBeNull();
  });

  it('falha do provedor: disponivel false, sem custo e sem lançar', async () => {
    vi.mocked(chamarIA).mockRejectedValue(Object.assign(new Error('fora'), { codigo: 'http_500' }));

    expect(await sugerirResposta(op1(), conversas.doOp1)).toEqual({
      disponivel: false,
      motivo: 'falhou',
    });

    expect(await usoDeIa(A)).toEqual([]);
  });

  it('teto do mês atingido: sem_ia e o provedor nem é chamado', async () => {
    await prisma.$executeRaw`
      UPDATE modulo_atendimento.config_ia SET teto_mensal_centavos = 1 WHERE tenant_id = ${A.id}::uuid
    `;

    await prisma.$executeRaw`
      INSERT INTO modulo_atendimento.uso_ia
        (tenant_id, modulo, modelo, tokens_entrada, tokens_saida, custo_centavos, versao_precos)
      VALUES (${A.id}::uuid, 'atendimento', 'gpt-4o-mini', 1, 1, 50, 'teste')
    `;

    try {
      expect(await melhorarTexto(op1(), conversas.doOp1, 'ola')).toEqual({
        disponivel: false,
        motivo: 'sem_ia',
      });

      expect(chamarIA).not.toHaveBeenCalled();
    } finally {
      await prisma.$executeRaw`
        UPDATE modulo_atendimento.config_ia SET teto_mensal_centavos = ${TETO_DE_IA} WHERE tenant_id = ${A.id}::uuid
      `;
    }
  });

  it('tenant sem a flag de IA: sem_ia', async () => {
    const dono = leitor(B, B.dono, 'DONO');

    expect(await melhorarTexto(dono, conversas.deB, 'ola')).toEqual({
      disponivel: false,
      motivo: 'sem_ia',
    });

    expect(chamarIA).not.toHaveBeenCalled();
  });
});
