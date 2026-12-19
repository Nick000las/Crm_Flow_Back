/* eslint-disable no-magic-numbers -- posições das variáveis e minutos de fixture */
import { randomBytes } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HTTP_STATUS } from '#shared/constants/index.js';

import {
  atualizarRegraDeLembrete,
  criarRegraDeLembrete,
  obterConfiguracoesDeLembretes,
  processarLembretesNoTenant,
} from './lembretes.service.js';

/** M6.3: lembretes de tarefa por WhatsApp (regras e job), com o repositório e o atendimento simulados. */

const repoMock = vi.hoisted(() => ({
  buscarConfigLembretes: vi.fn(),
  salvarConfigLembretes: vi.fn(),
  listarRegrasLembretes: vi.fn(),
  buscarRegraLembretePorId: vi.fn(),
  criarRegraLembrete: vi.fn(),
  atualizarRegraLembrete: vi.fn(),
  excluirRegraLembrete: vi.fn(),
  listarEnviosDaAtividade: vi.fn(),
  buscarElegiveisParaEnvio: vi.fn(),
  reservarEnvioLembrete: vi.fn(),
  recuperarEnviosPresos: vi.fn(),
  atualizarEnvioLembrete: vi.fn(),
  registrarOptOutEmailPublico: vi.fn(),
  buscarEnviosParaConferir: vi.fn(),
  registrarFalhaDaEntrega: vi.fn(),
}));

const atendimentoMock = vi.hoisted(() => ({
  listarTemplatesDeLembrete: vi.fn(),
  enviarTemplateDeLembrete: vi.fn(),
  estadoDasMensagens: vi.fn(),
}));

const schemaMock = vi.hoisted(() => ({ obterSchemaCampos: vi.fn() }));
const notificacoesMock = vi.hoisted(() => ({ criarNotificacoes: vi.fn() }));
const usuariosMock = vi.hoisted(() => ({ listarDonosAtivosDoTenant: vi.fn() }));

vi.mock('../adapters/crm-lembretes.repository.js', () => repoMock);
vi.mock('../adapters/atendimento-lembretes.api.js', () => atendimentoMock);
vi.mock('./field-schema.service.js', () => schemaMock);
vi.mock('#core/notificacoes/notificacoes.js', () => notificacoesMock);
vi.mock('../adapters/usuarios.repository.js', () => usuariosMock);

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const REGRA_ID = '22222222-2222-4222-8222-222222222222';
const ATIVIDADE_ID = '33333333-3333-4333-8333-333333333333';
const LEAD_ID = '44444444-4444-4444-8444-444444444444';
const AUTOR_ID = '55555555-5555-4555-8555-555555555555';
const TEMPLATE_ID = '77777777-7777-4777-8777-777777777777';
const TENANT = { tenantId: TENANT_ID, nome: 'Clínica Sol', fusoHorario: 'America/Sao_Paulo' };
const AGORA = new Date('2026-12-20T17:30:00.000Z');

describe('M6.3: regras de lembrete por WhatsApp', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    schemaMock.obterSchemaCampos.mockResolvedValue({
      listas: { tipo_atividade: [{ key: 'reuniao', label: 'Reunião', ativo: true }] },
    });

    atendimentoMock.listarTemplatesDeLembrete.mockResolvedValue([
      {
        id: TEMPLATE_ID,
        canalId: 'canal-1',
        nome: 'lembrete_visita',
        categoria: 'utility',
        corpo: 'Olá {{1}}, sua visita é em {{2}} às {{3}}.',
        posicoes: [1, 2, 3],
        posicoesComCampo: [3],
      },
    ]);

    repoMock.buscarConfigLembretes.mockResolvedValue(undefined);

    repoMock.criarRegraLembrete.mockImplementation(async (_tenant, dados) => ({
      regra: {
        id: REGRA_ID,
        tipo_atividade: dados.tipoAtividade,
        canal: dados.canal,
        antecedencia_minutos: dados.antecedenciaMinutos,
        assunto: dados.assunto,
        texto: dados.texto,
        ativo: dados.ativo,
        template_id: dados.templateId,
        variaveis_template: dados.variaveisTemplate,
        created_at: new Date(),
        updated_at: new Date(),
      },
      limiteAtingido: false,
    }));
  });

  const nova = (extras = {}) => ({
    tipoAtividade: 'reuniao',
    canal: 'whatsapp',
    antecedenciaMinutos: 60,
    templateId: TEMPLATE_ID,
    variaveis: { 1: 'nome', 2: 'data' },
    ativo: true,
    ...extras,
  });

  const regraGravada = (extras = {}) => ({
    id: REGRA_ID,
    tipo_atividade: 'reuniao',
    canal: 'whatsapp',
    antecedencia_minutos: 60,
    ativo: true,
    template_id: TEMPLATE_ID,
    variaveis_template: { 1: 'nome', 2: 'data' },
    ...extras,
  });

  it('cria a regra com o template e o mapeamento, sem exigir e-mail para respostas', async () => {
    const regra = await criarRegraDeLembrete(TENANT_ID, nova());

    expect(repoMock.criarRegraLembrete).toHaveBeenCalledWith(
      TENANT_ID,
      expect.objectContaining({
        canal: 'whatsapp',
        templateId: TEMPLATE_ID,
        variaveisTemplate: { 1: 'nome', 2: 'data' },
        assunto: null,
        texto: null,
      }),
    );

    expect(regra).toMatchObject({
      canal: 'whatsapp',
      templateId: TEMPLATE_ID,
      variaveis: { 1: 'nome', 2: 'data' },
    });
  });

  it.each([
    [
      'template que não serve (não aprovado, outra categoria ou canal inativo)',
      { templateId: '88888888-8888-4888-8888-888888888888' },
    ],
    ['variável sem valor possível (sem mapeamento e sem campo do CRM)', { variaveis: { 1: 'nome' } }],
    [
      'mapeamento de uma posição que o template não tem',
      { variaveis: { 1: 'nome', 2: 'data', 9: 'hora' } },
    ],
  ])('recusa %s (400) e não grava', async (_nome, extras) => {
    await expect(criarRegraDeLembrete(TENANT_ID, nova(extras))).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
    });

    expect(repoMock.criarRegraLembrete).not.toHaveBeenCalled();
  });

  it('a regra de e-mail não aceita template e a de WhatsApp não aceita assunto na edição (400)', async () => {
    repoMock.buscarRegraLembretePorId.mockResolvedValue(regraGravada());

    await expect(
      atualizarRegraDeLembrete(TENANT_ID, REGRA_ID, { assunto: 'Oi' }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.BAD_REQUEST });

    repoMock.buscarRegraLembretePorId.mockResolvedValue(
      regraGravada({ canal: 'email', template_id: null, variaveis_template: {} }),
    );

    await expect(
      atualizarRegraDeLembrete(TENANT_ID, REGRA_ID, { templateId: TEMPLATE_ID }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.BAD_REQUEST });

    expect(repoMock.atualizarRegraLembrete).not.toHaveBeenCalled();
  });

  it('trocar o mapeamento confere com o template atual; ativar de novo também', async () => {
    repoMock.buscarRegraLembretePorId.mockResolvedValue(regraGravada());

    await expect(
      atualizarRegraDeLembrete(TENANT_ID, REGRA_ID, { variaveis: { 1: 'nome' } }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.BAD_REQUEST });

    // O template deixou de servir (pausado, canal caiu): ativar a regra é recusado.
    atendimentoMock.listarTemplatesDeLembrete.mockResolvedValue([]);
    repoMock.buscarRegraLembretePorId.mockResolvedValue(regraGravada({ ativo: false }));

    await expect(
      atualizarRegraDeLembrete(TENANT_ID, REGRA_ID, { ativo: true }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.BAD_REQUEST });

    expect(repoMock.atualizarRegraLembrete).not.toHaveBeenCalled();
  });

  it('o OPERADOR lê a configuração sem a lista de templates', async () => {
    repoMock.listarRegrasLembretes.mockResolvedValue([]);

    const config = await obterConfiguracoesDeLembretes(TENANT_ID, { incluirTemplates: false });

    expect(config.opcoes.templates).toEqual([]);
    expect(atendimentoMock.listarTemplatesDeLembrete).not.toHaveBeenCalled();
  });

  it('a configuração lista os templates e os valores possíveis das variáveis', async () => {
    repoMock.listarRegrasLembretes.mockResolvedValue([]);

    const config = await obterConfiguracoesDeLembretes(TENANT_ID);

    expect(config.opcoes.templates).toEqual([expect.objectContaining({ id: TEMPLATE_ID })]);
    expect(config.opcoes.valoresDeVariavel).toEqual(['nome', 'data', 'hora', 'empresa_tenant']);
    expect(config.opcoes.canais.map(({ key }) => key)).toEqual(['email', 'whatsapp']);
  });
});

describe('M6.3: job dos lembretes por WhatsApp', () => {
  const ambienteAnterior = process.env.EMAIL_TOKEN_KEY;
  const base = {
    regra_id: REGRA_ID,
    canal: 'whatsapp',
    antecedencia_minutos: 60,
    assunto: null,
    texto: null,
    template_id: TEMPLATE_ID,
    variaveis_template: { 1: 'nome', 2: 'data', 3: 'hora', 4: 'empresa_tenant' },
    atividade_id: ATIVIDADE_ID,
    atividade_titulo: 'Consulta',
    agendada_para: new Date('2026-12-20T18:00:00.000Z'),
    autor_ativo_id: AUTOR_ID,
    lead_id: LEAD_ID,
    lead_nome: 'Ana Silva',
    lead_primeiro_nome: 'Ana',
    lead_email: 'ana@cliente.test',
    lead_telefone: '+5511987654321',
    email_opt_out_at: null,
    marketing_opt_out_at: null,
    ja_superada: false,
  };
  const reservaPadrao = {
    id: 'envio-1',
    lead_email: 'ana@cliente.test',
    lead_telefone: '+5511987654321',
    email_opt_out_at: null,
    marketing_opt_out_at: null,
    assunto: null,
    texto: null,
    template_id: TEMPLATE_ID,
    variaveis_template: base.variaveis_template,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.EMAIL_TOKEN_KEY = randomBytes(32).toString('base64');
    process.env.FRONTEND_URL = 'https://app.matiz.test';
    repoMock.recuperarEnviosPresos.mockResolvedValue([]);
    repoMock.buscarEnviosParaConferir.mockResolvedValue([]);
    repoMock.buscarConfigLembretes.mockResolvedValue({ email_resposta: 'contato@clinica.test' });
    repoMock.buscarElegiveisParaEnvio.mockResolvedValue([base]);
    repoMock.reservarEnvioLembrete.mockResolvedValue(reservaPadrao);

    atendimentoMock.enviarTemplateDeLembrete.mockResolvedValue({
      conversaId: 'c-1',
      mensagemId: 'm-1',
    });

    notificacoesMock.criarNotificacoes.mockResolvedValue(undefined);
  });

  afterEach(() => {
    if (ambienteAnterior === undefined) {
      delete process.env.EMAIL_TOKEN_KEY;
    } else {
      process.env.EMAIL_TOKEN_KEY = ambienteAnterior;
    }
  });

  const rodar = (extras = {}) =>
    processarLembretesNoTenant(TENANT, { config: {}, enviar: vi.fn(), agora: AGORA, ...extras });

  const falhaDoAtendimento = (extras) =>
    atendimentoMock.enviarTemplateDeLembrete.mockRejectedValue(
      Object.assign(new Error('recusado'), extras),
    );

  it('envia o template com as variáveis do sistema (data e hora no fuso do tenant) e guarda a mensagem', async () => {
    const res = await rodar();

    expect(atendimentoMock.enviarTemplateDeLembrete).toHaveBeenCalledWith(TENANT_ID, {
      pessoaId: LEAD_ID,
      telefone: '+5511987654321',
      templateId: TEMPLATE_ID,
      valores: { 1: 'Ana', 2: '20/12/2026', 3: '15:00', 4: 'Clínica Sol' },
    });

    expect(repoMock.atualizarEnvioLembrete).toHaveBeenCalledWith(
      TENANT_ID,
      'envio-1',
      expect.objectContaining({ estado: 'enviado', mensagemId: 'm-1' }),
    );

    expect(res).toMatchObject({ enviados: 1, falhas: 0, ignorados: 0 });
  });

  it('não depende da chave dos links de e-mail', async () => {
    delete process.env.EMAIL_TOKEN_KEY;

    expect((await rodar()).enviados).toBe(1);
  });

  it('opt-out de marketing: ignorado, sem enviar e sem sino; o opt-out de e-mail não bloqueia', async () => {
    repoMock.reservarEnvioLembrete.mockResolvedValue({
      ...reservaPadrao,
      marketing_opt_out_at: new Date('2026-12-01T10:00:00.000Z'),
    });

    const bloqueado = await rodar();

    expect(atendimentoMock.enviarTemplateDeLembrete).not.toHaveBeenCalled();
    expect(notificacoesMock.criarNotificacoes).not.toHaveBeenCalled();

    expect(repoMock.atualizarEnvioLembrete).toHaveBeenCalledWith(
      TENANT_ID,
      'envio-1',
      expect.objectContaining({ estado: 'ignorado', motivo: 'opt_out_marketing' }),
    );

    expect(bloqueado.ignorados).toBe(1);

    repoMock.reservarEnvioLembrete.mockResolvedValue({
      ...reservaPadrao,
      email_opt_out_at: new Date('2026-12-01T10:00:00.000Z'),
    });

    expect((await rodar()).enviados).toBe(1);
  });

  it('pessoa sem telefone: falha sem_telefone com sino do autor, sem chamar o atendimento', async () => {
    repoMock.reservarEnvioLembrete.mockResolvedValue({ ...reservaPadrao, lead_telefone: null });

    const res = await rodar();

    expect(atendimentoMock.enviarTemplateDeLembrete).not.toHaveBeenCalled();

    expect(repoMock.atualizarEnvioLembrete).toHaveBeenCalledWith(
      TENANT_ID,
      'envio-1',
      expect.objectContaining({ estado: 'falhou', motivo: 'sem_telefone' }),
    );

    expect(notificacoesMock.criarNotificacoes).toHaveBeenCalledTimes(1);
    expect(res.falhas).toBe(1);
  });

  it.each([
    ['telefone_invalido', 'sem_telefone'],
    ['template_indisponivel', 'template_indisponivel'],
    ['canal_indisponivel', 'canal_indisponivel'],
    ['canal_diferente', 'canal_indisponivel'],
    ['template_nao_aprovado', 'template_indisponivel'],
    ['variavel_sem_valor', 'sem_valor'],
    ['botao_sem_valor', 'sem_valor'],
    ['contato_de_outra_pessoa', 'contato_de_outra_pessoa'],
    [undefined, 'erro_whatsapp'],
  ])('recusa do atendimento (%s) vira a falha %s no histórico e no sino', async (motivo, esperado) => {
    falhaDoAtendimento({ details: motivo ? { motivo } : undefined });

    const res = await rodar();

    expect(repoMock.atualizarEnvioLembrete).toHaveBeenCalledWith(
      TENANT_ID,
      'envio-1',
      expect.objectContaining({ estado: 'falhou', motivo: esperado }),
    );

    expect(notificacoesMock.criarNotificacoes).toHaveBeenCalledTimes(1);
    expect(res.falhas).toBe(1);
  });

  it('template apagado (404 do atendimento): falha template_indisponivel', async () => {
    falhaDoAtendimento({ statusCode: HTTP_STATUS.NOT_FOUND });

    await rodar();

    expect(repoMock.atualizarEnvioLembrete).toHaveBeenCalledWith(
      TENANT_ID,
      'envio-1',
      expect.objectContaining({ estado: 'falhou', motivo: 'template_indisponivel' }),
    );
  });

  it('recusa de marketing pelo atendimento: ignorado sem sino', async () => {
    falhaDoAtendimento({ code: 'MARKETING_RECUSADO', details: { motivo: 'opt_out' } });

    const res = await rodar();

    expect(repoMock.atualizarEnvioLembrete).toHaveBeenCalledWith(
      TENANT_ID,
      'envio-1',
      expect.objectContaining({ estado: 'ignorado', motivo: 'opt_out_marketing' }),
    );

    expect(notificacoesMock.criarNotificacoes).not.toHaveBeenCalled();
    expect(res.ignorados).toBe(1);
  });

  it('recusa de marketing por CRM fora do ar ou sem pessoa não é opt-out: falha com sino', async () => {
    falhaDoAtendimento({ code: 'MARKETING_RECUSADO', details: { motivo: 'crm_indisponivel' } });

    const res = await rodar();

    expect(repoMock.atualizarEnvioLembrete).toHaveBeenCalledWith(
      TENANT_ID,
      'envio-1',
      expect.objectContaining({ estado: 'falhou', motivo: 'erro_whatsapp' }),
    );

    expect(notificacoesMock.criarNotificacoes).toHaveBeenCalledTimes(1);
    expect(res.falhas).toBe(1);
  });

  it('grava o resultado em duas tentativas: um erro passageiro do banco não deixa o envio preso', async () => {
    repoMock.atualizarEnvioLembrete.mockRejectedValueOnce(new Error('timeout'));

    await rodar();

    const gravacoes = repoMock.atualizarEnvioLembrete.mock.calls.filter(
      ([, , dados]) => dados.estado === 'enviado',
    );

    expect(gravacoes).toHaveLength(2);
  });

  it('regra sem template: falha template_indisponivel, sem chamar o atendimento', async () => {
    repoMock.reservarEnvioLembrete.mockResolvedValue({ ...reservaPadrao, template_id: null });

    await rodar();

    expect(atendimentoMock.enviarTemplateDeLembrete).not.toHaveBeenCalled();

    expect(repoMock.atualizarEnvioLembrete).toHaveBeenCalledWith(
      TENANT_ID,
      'envio-1',
      expect.objectContaining({ estado: 'falhou', motivo: 'template_indisponivel' }),
    );
  });

  it('dois canais na mesma tarefa: só a menor antecedência envia, seja qual for o canal', async () => {
    repoMock.buscarElegiveisParaEnvio.mockResolvedValue([
      { ...base, regra_id: 'regra-wa', antecedencia_minutos: 60 },
      {
        ...base,
        regra_id: 'regra-email',
        canal: 'email',
        antecedencia_minutos: 1440,
        assunto: 'Lembrete',
        texto: 'Olá {nome}',
        template_id: null,
      },
    ]);

    repoMock.reservarEnvioLembrete.mockImplementation(async (_tenant, dados) => ({
      ...reservaPadrao,
      id: `envio-${dados.regraId}`,
    }));

    const enviar = vi.fn();
    const res = await rodar({ enviar });

    expect(atendimentoMock.enviarTemplateDeLembrete).toHaveBeenCalledTimes(1);
    expect(enviar).not.toHaveBeenCalled();

    expect(repoMock.atualizarEnvioLembrete).toHaveBeenCalledWith(
      TENANT_ID,
      'envio-regra-email',
      expect.objectContaining({ estado: 'ignorado', motivo: 'superada' }),
    );

    expect(res).toMatchObject({ enviados: 1, ignorados: 1 });
  });

  it('confere a mensagem já aceita: a falha informada pelo atendimento vira falhou com sino, uma vez só', async () => {
    const pendente = {
      envio_id: 'envio-9',
      mensagem_id: 'm-9',
      atividade_id: ATIVIDADE_ID,
      atividade_titulo: 'Consulta',
      lead_id: LEAD_ID,
      lead_nome: 'Ana Silva',
      autor_ativo_id: AUTOR_ID,
    };

    repoMock.buscarElegiveisParaEnvio.mockResolvedValue([]);

    repoMock.buscarEnviosParaConferir.mockResolvedValue([
      pendente,
      { ...pendente, envio_id: 'envio-8', mensagem_id: 'm-8' },
    ]);

    atendimentoMock.estadoDasMensagens.mockResolvedValue([
      { id: 'm-9', estado: 'falhou' },
      { id: 'm-8', estado: 'enviado' },
    ]);

    repoMock.registrarFalhaDaEntrega.mockResolvedValue(true);

    const res = await rodar();

    expect(repoMock.registrarFalhaDaEntrega).toHaveBeenCalledTimes(1);

    expect(repoMock.registrarFalhaDaEntrega).toHaveBeenCalledWith(
      TENANT_ID,
      'envio-9',
      expect.objectContaining({ motivo: 'erro_whatsapp' }),
    );

    expect(notificacoesMock.criarNotificacoes).toHaveBeenCalledTimes(1);
    expect(res.falhas).toBe(1);

    // Outro processo já registrou a mesma falha: nenhum aviso repetido.
    repoMock.registrarFalhaDaEntrega.mockResolvedValue(false);
    notificacoesMock.criarNotificacoes.mockClear();

    await rodar();

    expect(notificacoesMock.criarNotificacoes).not.toHaveBeenCalled();
  });
});
