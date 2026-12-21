/* eslint-disable no-magic-numbers -- valores de exemplo dos casos de teste */
import { randomInt, randomUUID } from 'node:crypto';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildApp } from '#api/app.js';
import { signAccessToken } from '#core/auth/jwt.js';
import { encerrarCache } from '#core/cache/cache.js';
import { loadEnv } from '#core/config/env.js';
import { getAdminClient, getTenantClient } from '#core/db/tenantClient.js';
import { invalidarFeatures } from '#core/tenant/feature-flags.js';
import { invalidarAcessoModulo } from '#core/tenant/module-access.js';
import { ATENDIMENTO_FEATURES, MODULO_ATENDIMENTO } from '#modules/nucleo/atendimento/constants.js';
import { MODULO_CRM } from '#modules/nucleo/crm/constants.js';
import { reconciliarTenant } from '#modules/nucleo/crm/services/reconcile.service.js';
import { HTTP_STATUS, ROLES } from '#shared/constants/index.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

/**
 * M8.2 contra o Postgres (decisões do dono, 21/12): o DONO descreve o lembrete em português, o
 * assistente pergunta o que falta, mostra a prévia e devolve o corpo pronto para a rota que a
 * tela já usa; ele mesmo não grava configuração. Cria e altera; usa o teto de IA do atendimento.
 *
 * O provedor de IA é um `fetch` falso. GRAVA no banco de `DATABASE_URL`: tenants SMOKE, apagados
 * no fim. Só roda com `CRM_DB_TESTS=1`. Exige a migration 0127.
 */

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const SUFIXO = 8;
const ALVO = 'crm.lembretes';
const URL = '/assistente/propostas';
const URL_REGRAS = '/crm/configuracoes/lembretes/regras';
const PEDIDO = 'Mande um e-mail ao cliente 1 dia antes de cada reunião';

const PROPOSTA = {
  situacao: 'proposta',
  acao: 'criar',
  dados: {
    tipoAtividade: 'reuniao',
    canal: 'email',
    antecedenciaMinutos: 1440,
    assunto: 'Sua reunião é amanhã',
    texto: 'Olá, {nome}! Sua reunião é em {data}, às {hora}.',
  },
  citacoes: { tipoAtividade: 'reunião', canal: 'e-mail', antecedenciaMinutos: '1 dia antes' },
};

rodar('M8.2: assistente de configuração no banco', { timeout: TIMEOUT_MS }, () => {
  const prisma = getAdminClient();
  const tenantsCriados = [];
  let app;
  let t;
  let outro;
  let soCrm;
  let master;
  let respostas = [];
  let pedidosAoModelo = [];

  async function criarUsuario(tenantId, role) {
    const usuario = await prisma.usuario.create({
      data: {
        tenantId,
        nome: `Usuário ${role}`,
        email: `${role.toLowerCase()}-${randomUUID()}@smoke.invalid`,
        role,
      },
    });

    return { tenantId, userId: usuario.id, role };
  }

  async function criarTenant(rotulo, modulos, tetoCentavos) {
    const id = randomUUID();

    tenantsCriados.push(id);

    await prisma.tenant.create({
      data: {
        id,
        nome: `SMOKE m82 ${rotulo}`,
        subdomain: `smoke-m82-${id.slice(0, SUFIXO)}`,
        modulosAtivos: { create: modulos.map((moduleKey) => ({ moduleKey })) },
      },
    });

    if (modulos.includes(MODULO_ATENDIMENTO)) {
      await prisma.tenantModuleFeature.create({
        data: {
          tenantId: id,
          moduleKey: MODULO_ATENDIMENTO,
          featureKey: ATENDIMENTO_FEATURES.IA,
        },
      });

      await prisma.$executeRaw`
        INSERT INTO modulo_atendimento.config_ia (tenant_id, teto_mensal_centavos)
        VALUES (${id}::uuid, ${tetoCentavos}::int)
      `;
    }

    await invalidarFeatures(id);
    await invalidarAcessoModulo(id);

    if (modulos.includes(MODULO_CRM)) {
      await reconciliarTenant(id);
    }

    return {
      id,
      dono: await criarUsuario(id, ROLES.DONO),
      operador: await criarUsuario(id, ROLES.OPERADOR),
    };
  }

  const chamar = (usuario, method, url, payload) =>
    app.inject({
      method,
      url,
      headers: { authorization: `Bearer ${signAccessToken(app, usuario)}` },
      ...(payload && { payload }),
    });

  /** Uma conversa: textos alternados, começando pelo cliente. */
  const conversar = (usuario, ...textos) =>
    chamar(usuario, 'POST', URL, {
      alvo: ALVO,
      mensagens: textos.map((texto, i) => ({ autor: i % 2 ? 'assistente' : 'cliente', texto })),
    });

  /** O que o modelo devolve, na ordem das chamadas; objeto vira JSON. */
  const modeloResponde = (...itens) => {
    respostas = itens.map((item) => (typeof item === 'string' ? item : JSON.stringify(item)));
  };

  const regrasDoBanco = (tenantId) =>
    prisma.$queryRaw`
      SELECT id::text, tipo_atividade, canal, antecedencia_minutos, origem, texto_original
      FROM modulo_crm.crm_lembrete_regra WHERE tenant_id = ${tenantId}::uuid
    `;

  const demandasDe = (tenantId) =>
    prisma.$queryRaw`
      SELECT alvo, pedido, criada_por::text FROM public.assistente_demanda
      WHERE tenant_id = ${tenantId}::uuid
    `;

  const usoDeIa = (tenantId) =>
    prisma.$queryRaw`
      SELECT modulo FROM modulo_atendimento.uso_ia WHERE tenant_id = ${tenantId}::uuid
    `;

  const criarRegra = async (extras = {}) => {
    const res = await chamar(t.dono, 'POST', URL_REGRAS, { ...PROPOSTA.dados, ...extras });

    expect(res.statusCode, res.body).toBe(HTTP_STATUS.CREATED);

    return res.json().data;
  };

  beforeAll(async () => {
    vi.stubEnv('IA_BASE_URL', 'https://ia.smoke.invalid/v1');
    vi.stubEnv('IA_API_KEY', 'chave-de-teste');
    vi.stubEnv('IA_MODELO', 'gpt-4o-mini');

    app = await buildApp({ config: loadEnv() });
    t = await criarTenant('a', [MODULO_CRM, MODULO_ATENDIMENTO], 10_000);
    outro = await criarTenant('b', [MODULO_CRM, MODULO_ATENDIMENTO], 0);
    soCrm = await criarTenant('c', [MODULO_CRM]);
    master = await criarUsuario(t.id, ROLES.MASTER);
  }, TIMEOUT_MS);

  beforeEach(async () => {
    respostas = [];
    pedidosAoModelo = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, { body }) => {
      pedidosAoModelo.push(JSON.parse(body));

      const texto = respostas.shift();

      if (texto === undefined) {
        return new globalThis.Response('{}', { status: 500 });
      }

      return globalThis.Response.json({
        choices: [{ message: { content: texto } }],
        usage: { prompt_tokens: 100, completion_tokens: 50 },
      });
    });

    await prisma.$executeRaw`DELETE FROM modulo_crm.crm_lembrete_regra WHERE tenant_id = ${t.id}::uuid`;
    await prisma.$executeRaw`DELETE FROM public.assistente_demanda WHERE tenant_id = ${t.id}::uuid`;
    await chamar(t.dono, 'PUT', '/crm/configuracoes/lembretes', { emailResposta: 'oi@smoke.test' });
  });

  afterEach(() => vi.restoreAllMocks());

  afterAll(async () => {
    vi.unstubAllEnvs();

    if (tenantsCriados.length > 0) {
      await prisma.tenant.deleteMany({ where: { id: { in: tenantsCriados } } });
    }

    await app?.close();
    await encerrarCache();
  }, TIMEOUT_MS);

  it('propõe sem gravar, e a rota da tela grava o que foi confirmado, com origem e texto', async () => {
    modeloResponde(PROPOSTA);

    const res = await conversar(t.dono, PEDIDO);
    const { data } = res.json();

    expect(res.statusCode, res.body).toBe(HTTP_STATUS.OK);

    expect(data).toMatchObject({
      situacao: 'proposta',
      acao: 'criar',
      dados: { ...PROPOSTA.dados, ativo: true },
      sugeridos: ['assunto', 'texto'],
      salvar: { metodo: 'POST', caminho: URL_REGRAS },
    });

    expect(data.previa.texto).toMatch(/e-mail.*1 dia antes.*Reunião/iu);
    expect(data.previa.exemplo.texto).not.toMatch(/\{(nome|data|hora)\}/u);
    expect(await regrasDoBanco(t.id)).toEqual([]);

    const salva = await chamar(t.dono, data.salvar.metodo, data.salvar.caminho, {
      ...data.dados,
      textoOriginal: data.textoOriginal,
    });

    expect(salva.statusCode, salva.body).toBe(HTTP_STATUS.CREATED);

    expect(await regrasDoBanco(t.id)).toEqual([
      expect.objectContaining({
        tipo_atividade: 'reuniao',
        antecedencia_minutos: 1440,
        origem: 'assistente',
        texto_original: PEDIDO,
      }),
    ]);
  });

  it('regra criada pelo formulário fica com origem do dono e sem texto original', async () => {
    await criarRegra();

    expect(await regrasDoBanco(t.id)).toEqual([
      expect.objectContaining({ origem: 'dono', texto_original: null }),
    ]);
  });

  it('o modelo recebe os tipos de tarefa e os lembretes da empresa, e o uso é medido', async () => {
    const regra = await criarRegra();

    modeloResponde({ situacao: 'pergunta', texto: 'Quanto tempo antes?' });

    const antes = (await usoDeIa(t.id)).length;
    const res = await conversar(t.dono, 'quero avisar o cliente da reunião por e-mail');

    expect(res.json().data).toEqual({ situacao: 'pergunta', texto: 'Quanto tempo antes?' });

    const sistema = pedidosAoModelo[0].messages[0].content;

    expect(sistema).toContain('reuniao');
    expect(sistema).toContain(regra.id);

    const uso = await usoDeIa(t.id);

    expect(uso).toHaveLength(antes + 1);
    expect(uso.at(-1).modulo).toBe('assistente');
  });

  it('dado que o cliente não disse vira pergunta, mesmo que o modelo o preencha', async () => {
    modeloResponde({
      ...PROPOSTA,
      citacoes: { ...PROPOSTA.citacoes, antecedenciaMinutos: '1 dia antes' },
    });

    const pedido = 'mande um e-mail ao cliente antes da reunião';
    const res = await conversar(t.dono, pedido);

    expect(res.json().data).toMatchObject({ situacao: 'pergunta', campo: 'antecedenciaMinutos' });

    // O trecho existe, mas não diz o valor: também não vale.
    for (const [campo, trecho] of [
      ['antecedenciaMinutos', 'antes da reunião'],
      ['canal', 'cliente'],
      ['tipoAtividade', 'mande'],
    ]) {
      modeloResponde({ ...PROPOSTA, citacoes: { ...PROPOSTA.citacoes, [campo]: trecho } });

      const { data } = (await conversar(t.dono, `${pedido}, 1 dia antes`)).json();

      expect(data).toMatchObject({ situacao: 'pergunta', campo });
    }
  });

  it('a resposta à pergunta vale como dito pelo cliente; o que o assistente escreveu, não', async () => {
    modeloResponde(PROPOSTA, PROPOSTA);

    const completa = await conversar(
      t.dono,
      'mande um e-mail ao cliente antes da reunião',
      'Quanto tempo antes?',
      '1 dia antes',
    );

    expect(completa.json().data.situacao).toBe('proposta');

    const inventada = await conversar(
      t.dono,
      'mande um e-mail ao cliente antes da reunião',
      'Pode ser 1 dia antes?',
      'não sei',
    );

    expect(inventada.json().data).toMatchObject({ campo: 'antecedenciaMinutos' });
  });

  it('lembrete novo só nasce desligado se o cliente pediu', async () => {
    const desligado = { ...PROPOSTA, dados: { ...PROPOSTA.dados, ativo: false } };

    modeloResponde(desligado, {
      ...desligado,
      citacoes: { ...desligado.citacoes, ativo: 'deixe desligado' },
    });

    expect((await conversar(t.dono, PEDIDO)).json().data.campo).toBe('ativo');

    expect((await conversar(t.dono, `${PEDIDO}, mas deixe desligado`)).json().data).toMatchObject({
      situacao: 'proposta',
      dados: { ativo: false },
    });
  });

  it('assunto e texto ditados pelo cliente não aparecem como sugestão', async () => {
    modeloResponde({
      ...PROPOSTA,
      dados: { ...PROPOSTA.dados, assunto: 'Até amanhã', texto: 'Esperamos você' },
    });

    const res = await conversar(t.dono, `${PEDIDO}. Assunto: até amanhã. Texto: Esperamos você`);

    expect(res.json().data.sugeridos).toEqual([]);
  });

  it('valor inventado ou fora das opções não vira erro 500: o assistente explica', async () => {
    const responder = async (dados, citacoes, pedido) => {
      modeloResponde({
        ...PROPOSTA,
        dados: { ...PROPOSTA.dados, ...dados },
        citacoes: { ...PROPOSTA.citacoes, ...citacoes },
      });

      const res = await conversar(t.dono, pedido);

      expect(res.statusCode, res.body).toBe(HTTP_STATUS.OK);

      return res.json().data;
    };

    expect(await responder({ tipoAtividade: 'inventado' }, {}, PEDIDO)).toMatchObject({
      situacao: 'pergunta',
      campo: 'tipoAtividade',
      texto: expect.stringContaining('Reunião'),
    });

    expect(await responder({ canal: undefined }, {}, PEDIDO)).toMatchObject({
      situacao: 'pergunta',
      campo: 'canal',
    });

    // O cliente pediu mesmo 3 horas, que não é uma opção.
    expect(
      await responder(
        { antecedenciaMinutos: 180 },
        { antecedenciaMinutos: '3 horas' },
        'e-mail ao cliente 3 horas antes da reunião',
      ),
    ).toMatchObject({
      situacao: 'impedida',
      campo: 'antecedenciaMinutos',
      texto: expect.stringContaining('1 h'),
    });
  });

  it('sem e-mail para respostas ou sem vaga no tipo, diz o que falta', async () => {
    await chamar(t.dono, 'PUT', '/crm/configuracoes/lembretes', { emailResposta: null });
    modeloResponde(PROPOSTA);

    expect((await conversar(t.dono, PEDIDO)).json().data).toMatchObject({
      situacao: 'impedida',
      texto: expect.stringMatching(/e-mail para respostas/iu),
    });

    await chamar(t.dono, 'PUT', '/crm/configuracoes/lembretes', { emailResposta: 'oi@smoke.test' });

    for (const antecedenciaMinutos of [15, 60, 120]) {
      await criarRegra({ antecedenciaMinutos });
    }

    modeloResponde(PROPOSTA);

    expect((await conversar(t.dono, PEDIDO)).json().data).toMatchObject({
      situacao: 'impedida',
      texto: expect.stringMatching(/no máximo 3/iu),
    });
  });

  it('altera a regra existente mostrando o antes, só com os campos pedidos', async () => {
    const regra = await criarRegra();

    modeloResponde({
      situacao: 'proposta',
      acao: 'alterar',
      id: regra.id,
      dados: { antecedenciaMinutos: 120 },
      citacoes: { id: 'lembrete de reunião', antecedenciaMinutos: '2 horas' },
    });

    const pedido = 'mude o lembrete de reunião para 2 horas antes';
    const { data } = (await conversar(t.dono, pedido)).json();

    expect(data).toMatchObject({
      situacao: 'proposta',
      acao: 'alterar',
      dados: { antecedenciaMinutos: 120 },
      sugeridos: [],
      salvar: { metodo: 'PUT', caminho: `${URL_REGRAS}/${regra.id}` },
    });

    expect(data.previa.antes.texto).toMatch(/1 dia antes/iu);
    expect(data.previa.antes.exemplo.texto).toMatch(/^Olá, Maria/u);
    expect(data.previa.texto).toMatch(/2 horas antes/iu);

    const salva = await chamar(t.dono, 'PUT', data.salvar.caminho, {
      ...data.dados,
      textoOriginal: data.textoOriginal,
    });

    expect(salva.statusCode, salva.body).toBe(HTTP_STATUS.OK);

    // Quem criou não muda; o texto guardado é o do último pedido.
    expect(await regrasDoBanco(t.id)).toEqual([
      expect.objectContaining({
        antecedencia_minutos: 120,
        origem: 'dono',
        texto_original: pedido,
      }),
    ]);
  });

  it('com mais de um lembrete do tipo, pergunta qual antes de alterar', async () => {
    const regra = await criarRegra();

    await criarRegra({ antecedenciaMinutos: 60 });

    const proposta = {
      situacao: 'proposta',
      acao: 'alterar',
      id: regra.id,
      dados: { antecedenciaMinutos: 120 },
      // Diz o tipo, mas há dois dele.
      citacoes: { id: 'lembrete de reunião', antecedenciaMinutos: '2 horas' },
    };

    modeloResponde(proposta, { ...proposta, citacoes: { ...proposta.citacoes, id: 'o de 1 dia' } });

    const pedido = 'mude o lembrete de reunião para 2 horas';
    const { data } = (await conversar(t.dono, pedido)).json();

    expect(data).toMatchObject({ situacao: 'pergunta', campo: 'id' });
    expect(data.texto).toMatch(/1 dia antes/iu);
    expect(data.texto).toMatch(/1 hora antes/iu);

    const segunda = await conversar(t.dono, pedido, data.texto, 'o de 1 dia');

    expect(segunda.json().data).toMatchObject({ situacao: 'proposta', acao: 'alterar' });
  });

  it('WhatsApp: sem template explica; com template pergunta qual e mostra a mensagem pronta', async () => {
    const pedido = 'mande um WhatsApp ao cliente 1 hora antes da reunião';
    const proposta = (templateId, citacoes = {}) => ({
      situacao: 'proposta',
      acao: 'criar',
      dados: {
        tipoAtividade: 'reuniao',
        canal: 'whatsapp',
        antecedenciaMinutos: 60,
        templateId,
        variaveis: { 1: 'nome', 2: 'data' },
      },
      citacoes: {
        tipoAtividade: 'reunião',
        canal: 'WhatsApp',
        antecedenciaMinutos: '1 hora',
        ...citacoes,
      },
    });

    modeloResponde(proposta(randomUUID()));

    expect((await conversar(t.dono, pedido)).json().data).toMatchObject({
      situacao: 'impedida',
      campo: 'templateId',
    });

    const [canal] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.canais (tenant_id, tipo, nome, phone_number_id, estado)
      VALUES (${t.id}::uuid, 'whatsapp', 'Canal m82', ${`98${randomInt(1_000_000_000)}`}, 'ativo')
      RETURNING id::text
    `;
    const [template] = await prisma.$queryRaw`
      INSERT INTO modulo_atendimento.templates_canal
        (tenant_id, canal_id, nome, idioma, categoria, corpo, variaveis, estado)
      VALUES
        (${t.id}::uuid, ${canal.id}::uuid, 'lembrete_visita', 'pt_BR', 'utility',
         'Olá {{1}}, sua reunião é em {{2}}.',
         '[{"posicao":1,"exemplo":"Nome","campo":null},{"posicao":2,"exemplo":"Data","campo":null}]'::jsonb,
         'aprovado')
      RETURNING id::text
    `;

    modeloResponde(proposta(template.id), proposta(template.id, { templateId: 'lembrete_visita' }));

    const { data: pergunta } = (await conversar(t.dono, pedido)).json();

    expect(pergunta).toMatchObject({ situacao: 'pergunta', campo: 'templateId' });
    expect(pergunta.texto).toContain('lembrete_visita');

    const { data } = (
      await conversar(t.dono, pedido, pergunta.texto, 'use o lembrete_visita')
    ).json();

    expect(data).toMatchObject({ situacao: 'proposta', sugeridos: ['variaveis'] });
    expect(data.previa.exemplo.texto).toBe('Olá Maria, sua reunião é em 15/03/2027.');

    const salva = await chamar(t.dono, 'POST', data.salvar.caminho, {
      ...data.dados,
      textoOriginal: data.textoOriginal,
    });

    expect(salva.statusCode, salva.body).toBe(HTTP_STATUS.CREATED);

    // A rota troca o mapa inteiro: a posição que não mudou vai junto.
    modeloResponde({
      situacao: 'proposta',
      acao: 'alterar',
      id: salva.json().data.id,
      dados: { variaveis: { 2: 'hora' }, textoOriginal: 'inventado pelo modelo' },
      citacoes: { id: 'de reunião' },
    });

    const { data: troca } = (
      await conversar(t.dono, 'no de reunião, ponha a hora no lugar da data')
    ).json();

    expect(troca.dados).toEqual({ variaveis: { 1: 'nome', 2: 'hora' } });
    expect(troca.previa.exemplo.texto).toBe('Olá Maria, sua reunião é em 14:30.');
    expect(troca.previa.antes.exemplo.texto).toBe('Olá Maria, sua reunião é em 15/03/2027.');
  });

  it('não troca o canal de uma regra nem altera a de outra empresa', async () => {
    const regra = await criarRegra();

    modeloResponde({
      situacao: 'proposta',
      acao: 'alterar',
      id: regra.id,
      dados: { canal: 'whatsapp' },
      citacoes: { id: 'o de reunião', canal: 'WhatsApp' },
    });

    expect((await conversar(t.dono, 'mude o de reunião para WhatsApp')).json().data).toMatchObject({
      situacao: 'impedida',
      campo: 'canal',
    });

    // O id real de um lembrete de outra empresa.
    const [alheia] = await prisma.$queryRaw`
      INSERT INTO modulo_crm.crm_lembrete_regra
        (tenant_id, tipo_atividade, canal, antecedencia_minutos, assunto, texto)
      VALUES (${outro.id}::uuid, 'reuniao', 'email', 1440, 'Assunto', 'Texto')
      RETURNING id::text
    `;

    modeloResponde({
      situacao: 'proposta',
      acao: 'alterar',
      id: alheia.id,
      dados: { antecedenciaMinutos: 60 },
      citacoes: { id: 'reunião', antecedenciaMinutos: '1 hora' },
    });

    expect((await conversar(t.dono, 'mude o de reunião para 1 hora')).json().data).toMatchObject({
      situacao: 'pergunta',
      campo: 'id',
    });
  });

  it('não altera o lembrete de outro tipo do que o cliente disse', async () => {
    const reuniao = await criarRegra();
    const alterar = (id, citado) => ({
      situacao: 'proposta',
      acao: 'alterar',
      id,
      dados: { antecedenciaMinutos: 120 },
      citacoes: { id: citado, antecedenciaMinutos: '2 horas' },
    });

    // Só existe o de reunião, e o pedido é do de ligação.
    modeloResponde(alterar(reuniao.id, 'o de ligação'));
    expect((await conversar(t.dono, 'mude o de ligação para 2 horas')).json().data.campo).toBe('id');

    const ligacao = await criarRegra({ tipoAtividade: 'ligacao' });

    // Dois tipos e o cliente não disse qual.
    modeloResponde(alterar(reuniao.id, 'o lembrete'));
    expect((await conversar(t.dono, 'mude o lembrete para 2 horas')).json().data.campo).toBe('id');

    // O modelo escolheu o errado; depois, o certo.
    modeloResponde(alterar(reuniao.id, 'o de ligação'), alterar(ligacao.id, 'o de ligação'));
    expect((await conversar(t.dono, 'mude o de ligação para 2 horas')).json().data.campo).toBe('id');

    expect((await conversar(t.dono, 'mude o de ligação para 2 horas')).json().data).toMatchObject({
      situacao: 'proposta',
      salvar: { caminho: `${URL_REGRAS}/${ligacao.id}` },
    });
  });

  it('texto do lembrete existente só muda se o cliente pediu; id em maiúsculas serve', async () => {
    const regra = await criarRegra();
    const proposta = (citacoes) => ({
      situacao: 'proposta',
      acao: 'alterar',
      id: regra.id.toUpperCase(),
      dados: { antecedenciaMinutos: 120, texto: 'Outro texto' },
      citacoes: { id: 'o de reunião', antecedenciaMinutos: '2 horas', ...citacoes },
    });
    const pedido = 'mude o de reunião para 2 horas';

    modeloResponde(proposta({}), proposta({ texto: 'troque o texto' }));

    expect((await conversar(t.dono, pedido)).json().data).toMatchObject({
      situacao: 'pergunta',
      campo: 'texto',
    });

    const { data } = (await conversar(t.dono, `${pedido} e troque o texto`)).json();

    expect(data).toMatchObject({ situacao: 'proposta', sugeridos: ['texto'] });
    expect(data.previa.exemplo.texto).toBe('Outro texto');
    expect(data.previa.antes.exemplo.texto).not.toBe('Outro texto');
  });

  it('o que ele não configura vira demanda, que só o MASTER lista', async () => {
    const pedido = 'me avise 1 hora antes das minhas reuniões';

    modeloResponde({ situacao: 'nao_suportada', texto: 'Ainda não aviso você, só o contato.' });

    const res = await conversar(t.dono, pedido);

    expect(res.json().data).toEqual({
      situacao: 'nao_suportada',
      texto: 'Ainda não aviso você, só o contato.',
    });


    // O mesmo pedido de novo não vira outra demanda.
    modeloResponde({ situacao: 'nao_suportada', texto: 'Ainda não aviso você, só o contato.' });
    await conversar(t.dono, pedido);

    expect(await demandasDe(t.id)).toEqual([
      { alvo: ALVO, pedido, criada_por: t.dono.userId },
    ]);

    const lista = await chamar(master, 'GET', '/admin/assistente/demandas');

    expect(lista.statusCode, lista.body).toBe(HTTP_STATUS.OK);

    expect(lista.json().data.itens).toContainEqual(
      expect.objectContaining({ tenantId: t.id, alvo: ALVO, pedido }),
    );

    expect((await chamar(t.dono, 'GET', '/admin/assistente/demandas')).statusCode).toBe(
      HTTP_STATUS.FORBIDDEN,
    );

    const vistas = await getTenantClient(
      outro.id,
      (tx) => tx.$queryRaw`SELECT id FROM public.assistente_demanda`,
    );

    expect(vistas).toEqual([]);
  });

  it('resposta quebrada do modelo: tenta de novo uma vez e, se persistir, pede para reformular', async () => {
    modeloResponde('isto não é JSON', PROPOSTA);
    expect((await conversar(t.dono, PEDIDO)).json().data.situacao).toBe('proposta');
    expect(pedidosAoModelo).toHaveLength(2);

    modeloResponde('nada', '{"situacao":"outra"}');

    const res = await conversar(t.dono, PEDIDO);

    expect(res.statusCode).toBe(HTTP_STATUS.OK);
    expect(res.json().data).toMatchObject({ situacao: 'pergunta' });
    expect(pedidosAoModelo).toHaveLength(4);
  });

  it('sem IA (só CRM, teto zerado) dá erro próprio sem chamar o provedor; provedor fora dá 503', async () => {
    for (const [tenant, motivo] of [
      [soCrm, 'ia_desligada'],
      [outro, 'teto_mensal'],
    ]) {
      const res = await conversar(tenant.dono, PEDIDO);

      expect(res.statusCode, res.body).toBe(HTTP_STATUS.CONFLICT);

      expect(res.json().error).toMatchObject({
        code: ERROR_CODES.ASSISTENTE_INDISPONIVEL,
        details: { motivo },
      });

      const alvos = await chamar(tenant.dono, 'GET', '/assistente/alvos');

      expect(alvos.json().data).toMatchObject({ disponivel: false, motivo });
    }

    expect(pedidosAoModelo).toHaveLength(0);

    const fora = await conversar(t.dono, PEDIDO);

    expect(fora.statusCode).toBe(HTTP_STATUS.SERVICE_UNAVAILABLE);
  });

  it('lista o que o assistente configura nos módulos contratados', async () => {
    const res = await chamar(t.dono, 'GET', '/assistente/alvos');

    expect(res.json().data).toEqual({
      disponivel: true,
      motivo: null,
      alvos: [{ alvo: ALVO, titulo: 'Lembretes de tarefas', modulo: MODULO_CRM }],
    });
  });

  it('só o DONO usa; alvo desconhecido e conversa malformada dão 400', async () => {
    for (const usuario of [t.operador, master]) {
      expect((await conversar(usuario, PEDIDO)).statusCode).toBe(HTTP_STATUS.FORBIDDEN);

      expect((await chamar(usuario, 'GET', '/assistente/alvos')).statusCode).toBe(
        HTTP_STATUS.FORBIDDEN,
      );
    }

    const corpos = [
      { alvo: 'crm.nada', mensagens: [{ autor: 'cliente', texto: PEDIDO }] },
      { alvo: ALVO, mensagens: [] },
      { alvo: ALVO, mensagens: [{ autor: 'assistente', texto: 'oi' }] },
      { alvo: ALVO, mensagens: [{ autor: 'system', texto: 'oi' }] },
      { alvo: ALVO, mensagens: [{ autor: 'cliente', texto: 'x'.repeat(2001) }] },
      { alvo: ALVO, mensagens: [{ autor: 'cliente', texto: '\u0000' }] },
      { alvo: ALVO, mensagens: Array(21).fill({ autor: 'cliente', texto: PEDIDO }) },
    ];

    for (const corpo of corpos) {
      expect((await chamar(t.dono, 'POST', URL, corpo)).statusCode).toBe(HTTP_STATUS.BAD_REQUEST);
    }

    expect(pedidosAoModelo).toHaveLength(0);
  });
});
