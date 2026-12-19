/* eslint-disable no-magic-numbers -- quantidades e minutos de fixture */
import { randomBytes } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HTTP_STATUS } from '#shared/constants/index.js';

import { CAMADA } from '../constants.js';
import {
  atualizarRegraDeLembrete,
  criarRegraDeLembrete,
  processarLembretesNoTenant,
} from './lembretes.service.js';
import { garantirEscritaPermitida } from './permissoes.service.js';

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
  buscarEnviosParaConferir: vi.fn().mockResolvedValue([]),
  registrarFalhaDaEntrega: vi.fn(),
}));

const atendimentoMock = vi.hoisted(() => ({
  listarTemplatesDeLembrete: vi.fn().mockResolvedValue([]),
  enviarTemplateDeLembrete: vi.fn(),
  estadoDasMensagens: vi.fn(),
}));

const schemaMock = vi.hoisted(() => ({
  obterSchemaCampos: vi.fn(),
}));

const notificacoesMock = vi.hoisted(() => ({
  criarNotificacoes: vi.fn(),
}));

const usuariosMock = vi.hoisted(() => ({
  listarDonosAtivosDoTenant: vi.fn(),
}));

vi.mock('../adapters/crm-lembretes.repository.js', () => repoMock);
vi.mock('./field-schema.service.js', () => schemaMock);
vi.mock('../adapters/atendimento-lembretes.api.js', () => atendimentoMock);
vi.mock('#core/notificacoes/notificacoes.js', () => notificacoesMock);
vi.mock('../adapters/usuarios.repository.js', () => usuariosMock);

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const REGRA_ID = '22222222-2222-4222-8222-222222222222';
const ATIVIDADE_ID = '33333333-3333-4333-8333-333333333333';
const LEAD_ID = '44444444-4444-4444-8444-444444444444';
const AUTOR_ID = '55555555-5555-4555-8555-555555555555';
const DONO_ID = '66666666-6666-4666-8666-666666666666';

describe('M6.2: regras de negócio de lembretes por e-mail', () => {
  // Servidor configurado (chave dos links e front); o teste de configuração ausente tira.
  const ambienteAnterior = {};

  beforeEach(() => {
    vi.clearAllMocks();

    for (const nome of ['EMAIL_TOKEN_KEY', 'FRONTEND_URL']) {
      ambienteAnterior[nome] = process.env[nome];
    }

    process.env.EMAIL_TOKEN_KEY = randomBytes(32).toString('base64');
    process.env.FRONTEND_URL = 'https://app.matiz.test';

    repoMock.recuperarEnviosPresos.mockResolvedValue([]);
    repoMock.buscarEnviosParaConferir.mockResolvedValue([]);

    schemaMock.obterSchemaCampos.mockResolvedValue({
      listas: {
        tipo_atividade: [
          { key: 'reuniao', label: 'Reunião', ativo: true },
          { key: 'antigo', label: 'Antigo', ativo: false },
        ],
      },
    });
  });

  afterEach(() => {
    for (const [nome, valor] of Object.entries(ambienteAnterior)) {
      if (valor === undefined) {
        delete process.env[nome];
      } else {
        process.env[nome] = valor;
      }
    }
  });

  it('recusa criar regra ativa por e-mail sem e-mail para respostas configurado (400)', async () => {
    repoMock.buscarConfigLembretes.mockResolvedValue(undefined);

    await expect(
      criarRegraDeLembrete(TENANT_ID, {
        tipoAtividade: 'reuniao',
        canal: 'email',
        antecedenciaMinutos: 60,
        assunto: 'Lembrete',
        texto: 'Olá {nome}',
        ativo: true,
      }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.BAD_REQUEST });

    expect(repoMock.criarRegraLembrete).not.toHaveBeenCalled();
  });

  it('permite criar regra inativa sem e-mail para respostas, mas recusa ativar depois sem ele (400)', async () => {
    repoMock.buscarConfigLembretes.mockResolvedValue(undefined);

    repoMock.criarRegraLembrete.mockResolvedValue({
      regra: {
        id: REGRA_ID,
        tipo_atividade: 'reuniao',
        canal: 'email',
        antecedencia_minutos: 60,
        assunto: 'Lembrete',
        texto: 'Olá {nome}',
        ativo: false,
        created_at: new Date(),
        updated_at: new Date(),
      },
      limiteAtingido: false,
    });

    const criada = await criarRegraDeLembrete(TENANT_ID, {
      tipoAtividade: 'reuniao',
      canal: 'email',
      antecedenciaMinutos: 60,
      assunto: 'Lembrete',
      texto: 'Olá {nome}',
      ativo: false,
    });

    expect(criada.ativo).toBe(false);

    repoMock.buscarRegraLembretePorId.mockResolvedValue({
      id: REGRA_ID,
      tipo_atividade: 'reuniao',
      canal: 'email',
      antecedencia_minutos: 60,
      assunto: 'Lembrete',
      texto: 'Olá {nome}',
      ativo: false,
    });

    await expect(
      atualizarRegraDeLembrete(TENANT_ID, REGRA_ID, { ativo: true }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.BAD_REQUEST });
  });

  it('recusa a 4ª regra para o mesmo tipo de tarefa (400)', async () => {
    repoMock.buscarConfigLembretes.mockResolvedValue({ email_resposta: 'contato@clinica.test' });
    repoMock.criarRegraLembrete.mockResolvedValue({ regra: null, limiteAtingido: true });

    await expect(
      criarRegraDeLembrete(TENANT_ID, {
        tipoAtividade: 'reuniao',
        canal: 'email',
        antecedenciaMinutos: 15,
        assunto: 'Lembrete',
        texto: 'Olá {nome}',
        ativo: true,
      }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.BAD_REQUEST });
  });

  it('recusa tipo de atividade inexistente ou desativado (400)', async () => {
    repoMock.buscarConfigLembretes.mockResolvedValue({ email_resposta: 'contato@clinica.test' });

    await expect(
      criarRegraDeLembrete(TENANT_ID, {
        tipoAtividade: 'antigo',
        canal: 'email',
        antecedenciaMinutos: 15,
        assunto: 'Lembrete',
        texto: 'Olá {nome}',
        ativo: true,
      }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.BAD_REQUEST });
  });

  it('opt-out de e-mail grava no histórico como ignorado sem tocar o sino', async () => {
    repoMock.buscarConfigLembretes.mockResolvedValue({ email_resposta: 'contato@clinica.test' });

    repoMock.buscarElegiveisParaEnvio.mockResolvedValue([
      {
        regra_id: REGRA_ID,
        canal: 'email',
        antecedencia_minutos: 60,
        assunto: 'Lembrete',
        texto: 'Olá {nome}',
        atividade_id: ATIVIDADE_ID,
        atividade_titulo: 'Consulta',
        agendada_para: new Date('2026-12-20T18:00:00.000Z'),
        autor_ativo_id: AUTOR_ID,
        lead_id: LEAD_ID,
        lead_nome: 'Ana Silva',
        lead_primeiro_nome: 'Ana',
        lead_email: 'ana@cliente.test',
        email_opt_out_at: new Date('2026-12-10T10:00:00.000Z'),
      },
    ]);

    repoMock.reservarEnvioLembrete.mockResolvedValue({
      id: 'envio-1',
      lead_email: 'ana@cliente.test',
      email_opt_out_at: new Date('2026-12-10T10:00:00.000Z'),
    });

    const enviar = vi.fn();
    const res = await processarLembretesNoTenant(
      { tenantId: TENANT_ID, nome: 'Clínica Sol', fusoHorario: 'America/Sao_Paulo' },
      { config: {}, enviar, agora: new Date('2026-12-20T17:30:00.000Z') },
    );

    expect(enviar).not.toHaveBeenCalled();
    expect(notificacoesMock.criarNotificacoes).not.toHaveBeenCalled();

    expect(repoMock.atualizarEnvioLembrete).toHaveBeenCalledWith(
      TENANT_ID,
      'envio-1',
      expect.objectContaining({ estado: 'ignorado', motivo: 'opt_out_email' }),
    );

    expect(res.ignorados).toBe(1);
  });

  it('falha sem autor ativo envia o sino para os DONOs ativos', async () => {
    repoMock.buscarConfigLembretes.mockResolvedValue({ email_resposta: 'contato@clinica.test' });

    repoMock.buscarElegiveisParaEnvio.mockResolvedValue([
      {
        regra_id: REGRA_ID,
        canal: 'email',
        antecedencia_minutos: 60,
        assunto: 'Lembrete',
        texto: 'Olá {nome}',
        atividade_id: ATIVIDADE_ID,
        atividade_titulo: 'Consulta',
        agendada_para: new Date('2026-12-20T18:00:00.000Z'),
        autor_ativo_id: null,
        lead_id: LEAD_ID,
        lead_nome: 'Ana Silva',
        lead_primeiro_nome: 'Ana',
        lead_email: null,
        email_opt_out_at: null,
      },
    ]);

    repoMock.reservarEnvioLembrete.mockResolvedValue({
      id: 'envio-2',
      lead_email: null,
      email_opt_out_at: null,
    });

    usuariosMock.listarDonosAtivosDoTenant.mockResolvedValue([DONO_ID]);

    const res = await processarLembretesNoTenant(
      { tenantId: TENANT_ID, nome: 'Clínica Sol', fusoHorario: 'America/Sao_Paulo' },
      { config: {}, enviar: vi.fn(), agora: new Date('2026-12-20T17:30:00.000Z') },
    );

    expect(res.falhas).toBe(1);

    expect(notificacoesMock.criarNotificacoes).toHaveBeenCalledWith(TENANT_ID, [
      expect.objectContaining({ usuarioId: DONO_ID }),
    ]);
  });

  it('falha no SMTP grava erro_smtp e toca o sino do autor; falha no banco após envio não vira erro_smtp', async () => {
    const itemBase = {
      regra_id: REGRA_ID,
      canal: 'email',
      antecedencia_minutos: 60,
      assunto: 'Lembrete\r\nBcc: evil@x.test',
      texto: 'Olá {nome}',
      atividade_id: ATIVIDADE_ID,
      atividade_titulo: 'Consulta',
      agendada_para: new Date('2026-12-20T18:00:00.000Z'),
      autor_ativo_id: AUTOR_ID,
      lead_id: LEAD_ID,
      lead_nome: 'Ana Silva',
      lead_primeiro_nome: 'Ana',
      lead_email: 'ana@cliente.test',
      email_opt_out_at: null,
    };

    repoMock.buscarConfigLembretes.mockResolvedValue({ email_resposta: 'contato@clinica.test' });
    repoMock.buscarElegiveisParaEnvio.mockResolvedValue([itemBase]);

    repoMock.reservarEnvioLembrete.mockResolvedValue({
      id: 'envio-smtp',
      lead_email: 'ana@cliente.test',
      email_opt_out_at: null,
      assunto: itemBase.assunto,
      texto: itemBase.texto,
    });

    const enviarComFalha = vi.fn().mockRejectedValue(new Error('550 mailbox unavailable'));
    const resFalha = await processarLembretesNoTenant(
      { tenantId: TENANT_ID, nome: 'Clínica\nSol', fusoHorario: 'America/Sao_Paulo' },
      {
        config: { FRONTEND_URL: 'https://app.matiz.test' },
        enviar: enviarComFalha,
        agora: new Date('2026-12-20T17:30:00.000Z'),
      },
    );

    expect(resFalha.falhas).toBe(1);

    expect(enviarComFalha).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        assunto: 'Lembrete Bcc: evil@x.test',
        remetenteNome: 'Clínica Sol',
      }),
    );

    expect(repoMock.atualizarEnvioLembrete).toHaveBeenCalledWith(
      TENANT_ID,
      'envio-smtp',
      expect.objectContaining({ estado: 'falhou', motivo: 'erro_smtp' }),
    );

    expect(notificacoesMock.criarNotificacoes).toHaveBeenCalledWith(TENANT_ID, [
      expect.objectContaining({ usuarioId: AUTOR_ID }),
    ]);

    vi.clearAllMocks();
    repoMock.recuperarEnviosPresos.mockResolvedValue([]);
    repoMock.buscarConfigLembretes.mockResolvedValue({ email_resposta: 'contato@clinica.test' });
    repoMock.buscarElegiveisParaEnvio.mockResolvedValue([itemBase]);

    repoMock.reservarEnvioLembrete.mockResolvedValue({
      id: 'envio-ok',
      lead_email: 'ana@cliente.test',
      email_opt_out_at: null,
      assunto: itemBase.assunto,
      texto: itemBase.texto,
    });

    repoMock.atualizarEnvioLembrete.mockRejectedValueOnce(new Error('db timeout'));

    const resOk = await processarLembretesNoTenant(
      { tenantId: TENANT_ID, nome: 'Clínica Sol', fusoHorario: 'America/Sao_Paulo' },
      {
        config: { FRONTEND_URL: 'https://app.matiz.test' },
        enviar: vi.fn().mockResolvedValue(undefined),
        agora: new Date('2026-12-20T17:30:00.000Z'),
      },
    );

    expect(resOk.enviados).toBe(1);
    expect(resOk.falhas).toBe(0);
    expect(notificacoesMock.criarNotificacoes).not.toHaveBeenCalled();
  });

  it('sem FRONTEND_URL (configuração do servidor) não reserva nem avisa por tarefa: o lembrete sai depois da correção; recupera envios presos', async () => {
    delete process.env.FRONTEND_URL;

    repoMock.recuperarEnviosPresos.mockResolvedValue([
      {
        envio_id: 'envio-preso',
        atividade_id: ATIVIDADE_ID,
        atividade_titulo: 'Retorno',
        lead_id: LEAD_ID,
        lead_nome: 'João',
        autor_ativo_id: AUTOR_ID,
      },
    ]);

    repoMock.buscarConfigLembretes.mockResolvedValue({ email_resposta: 'contato@clinica.test' });

    repoMock.buscarElegiveisParaEnvio.mockResolvedValue([
      {
        regra_id: REGRA_ID,
        canal: 'email',
        antecedencia_minutos: 60,
        assunto: 'Lembrete',
        texto: 'Olá {nome}',
        atividade_id: ATIVIDADE_ID,
        atividade_titulo: 'Consulta',
        agendada_para: new Date('2026-12-20T18:00:00.000Z'),
        autor_ativo_id: AUTOR_ID,
        lead_id: LEAD_ID,
        lead_nome: 'Ana Silva',
        lead_primeiro_nome: 'Ana',
        lead_email: 'ana@cliente.test',
        email_opt_out_at: null,
      },
    ]);

    repoMock.reservarEnvioLembrete.mockResolvedValue({
      id: 'envio-sem-url',
      lead_email: 'ana@cliente.test',
      email_opt_out_at: null,
    });

    const enviar = vi.fn();
    const res = await processarLembretesNoTenant(
      { tenantId: TENANT_ID, nome: 'Clínica Sol', fusoHorario: 'America/Sao_Paulo' },
      { config: {}, enviar, agora: new Date('2026-12-20T17:30:00.000Z') },
    );

    expect(enviar).not.toHaveBeenCalled();
    // Só o preso conta como falha (e avisa); a tarefa elegível não é reservada.
    expect(res.falhas).toBe(1);
    expect(repoMock.reservarEnvioLembrete).not.toHaveBeenCalled();
    expect(repoMock.atualizarEnvioLembrete).not.toHaveBeenCalled();

    expect(notificacoesMock.criarNotificacoes).toHaveBeenCalledTimes(1);

    expect(notificacoesMock.criarNotificacoes).toHaveBeenCalledWith(TENANT_ID, [
      expect.objectContaining({ dados: expect.objectContaining({ envioId: 'envio-preso' }) }),
    ]);
  });

  it('tarefa dentro da janela de várias regras: só a de menor antecedência envia; as outras ficam como superadas', async () => {
    const base = {
      canal: 'email',
      assunto: 'Lembrete',
      texto: 'Olá {nome}',
      atividade_id: ATIVIDADE_ID,
      atividade_titulo: 'Consulta',
      agendada_para: new Date('2026-12-20T18:00:00.000Z'),
      autor_ativo_id: AUTOR_ID,
      lead_id: LEAD_ID,
      lead_nome: 'Ana Silva',
      lead_primeiro_nome: 'Ana',
      lead_email: 'ana@cliente.test',
      email_opt_out_at: null,
    };

    repoMock.buscarConfigLembretes.mockResolvedValue({ email_resposta: 'contato@clinica.test' });

    repoMock.buscarElegiveisParaEnvio.mockResolvedValue([
      // Na ordem do repositório: por tarefa, da menor antecedência para a maior.
      { ...base, regra_id: 'regra-1d', antecedencia_minutos: 1440 },
      { ...base, regra_id: 'regra-2d', antecedencia_minutos: 2880 },
    ]);

    repoMock.reservarEnvioLembrete.mockImplementation(async (_tenant, dados) => ({
      id: `envio-${dados.regraId}`,
      lead_email: 'ana@cliente.test',
      email_opt_out_at: null,
      assunto: 'Lembrete',
      texto: 'Olá {nome}',
    }));

    const enviar = vi.fn().mockResolvedValue(undefined);
    const res = await processarLembretesNoTenant(
      { tenantId: TENANT_ID, nome: 'Clínica Sol', fusoHorario: 'America/Sao_Paulo' },
      {
        config: { FRONTEND_URL: 'https://app.matiz.test' },
        enviar,
        agora: new Date('2026-12-20T15:00:00.000Z'),
      },
    );

    expect(enviar).toHaveBeenCalledTimes(1);
    expect(res).toMatchObject({ enviados: 1, ignorados: 1, falhas: 0 });

    expect(repoMock.atualizarEnvioLembrete).toHaveBeenCalledWith(
      TENANT_ID,
      'envio-regra-2d',
      expect.objectContaining({ estado: 'ignorado', motivo: 'superada' }),
    );

    expect(repoMock.atualizarEnvioLembrete).toHaveBeenCalledWith(
      TENANT_ID,
      'envio-regra-1d',
      expect.objectContaining({ estado: 'enviado' }),
    );
  });

  it('a regra da vez não conseguiu reservar: as outras da tarefa não viram superadas, ficam para a próxima rodada', async () => {
    const base = {
      canal: 'email',
      assunto: 'Lembrete',
      texto: 'Olá {nome}',
      atividade_id: ATIVIDADE_ID,
      atividade_titulo: 'Consulta',
      agendada_para: new Date('2026-12-20T18:00:00.000Z'),
      autor_ativo_id: AUTOR_ID,
      lead_id: LEAD_ID,
      lead_nome: 'Ana Silva',
      lead_primeiro_nome: 'Ana',
      lead_email: 'ana@cliente.test',
      email_opt_out_at: null,
    };

    repoMock.buscarConfigLembretes.mockResolvedValue({ email_resposta: 'contato@clinica.test' });

    repoMock.buscarElegiveisParaEnvio.mockResolvedValue([
      { ...base, regra_id: 'regra-1h', antecedencia_minutos: 60 },
      { ...base, regra_id: 'regra-2d', antecedencia_minutos: 2880 },
    ]);

    // A regra de 1 h foi editada entre a leitura e a reserva.
    repoMock.reservarEnvioLembrete.mockImplementation(async (_tenant, dados) =>
      dados.regraId === 'regra-1h'
        ? undefined
        : { id: `envio-${dados.regraId}`, lead_email: 'ana@cliente.test', email_opt_out_at: null, assunto: 'L', texto: 'T' },
    );

    const enviar = vi.fn();
    const res = await processarLembretesNoTenant(
      { tenantId: TENANT_ID, nome: 'Clínica Sol', fusoHorario: 'America/Sao_Paulo' },
      { config: {}, enviar, agora: new Date('2026-12-20T17:30:00.000Z') },
    );

    expect(enviar).not.toHaveBeenCalled();
    expect(res).toMatchObject({ enviados: 0, ignorados: 0, falhas: 0 });
    expect(repoMock.reservarEnvioLembrete).toHaveBeenCalledTimes(1);
    expect(repoMock.atualizarEnvioLembrete).not.toHaveBeenCalled();
  });

  it('uma regra menor já tem registro (rodada anterior ou outro processo): esta vira superada, sem enviar', async () => {
    repoMock.buscarConfigLembretes.mockResolvedValue({ email_resposta: 'contato@clinica.test' });

    repoMock.buscarElegiveisParaEnvio.mockResolvedValue([
      {
        regra_id: 'regra-2d',
        canal: 'email',
        antecedencia_minutos: 2880,
        assunto: 'Lembrete',
        texto: 'Olá {nome}',
        atividade_id: ATIVIDADE_ID,
        atividade_titulo: 'Consulta',
        agendada_para: new Date('2026-12-20T18:00:00.000Z'),
        autor_ativo_id: AUTOR_ID,
        lead_id: LEAD_ID,
        lead_nome: 'Ana Silva',
        lead_primeiro_nome: 'Ana',
        lead_email: 'ana@cliente.test',
        email_opt_out_at: null,
        ja_superada: true,
      },
    ]);

    repoMock.reservarEnvioLembrete.mockResolvedValue({
      id: 'envio-2d',
      lead_email: 'ana@cliente.test',
      email_opt_out_at: null,
      assunto: 'L',
      texto: 'T',
    });

    const enviar = vi.fn();
    const res = await processarLembretesNoTenant(
      { tenantId: TENANT_ID, nome: 'Clínica Sol', fusoHorario: 'America/Sao_Paulo' },
      { config: {}, enviar, agora: new Date('2026-12-20T17:30:00.000Z') },
    );

    expect(enviar).not.toHaveBeenCalled();
    expect(res).toMatchObject({ enviados: 0, ignorados: 1 });

    expect(repoMock.atualizarEnvioLembrete).toHaveBeenCalledWith(
      TENANT_ID,
      'envio-2d',
      expect.objectContaining({ estado: 'ignorado', motivo: 'superada' }),
    );
  });

  it('envia o assunto e o texto atuais da regra (lidos na reserva), não os do lote', async () => {
    repoMock.buscarConfigLembretes.mockResolvedValue({ email_resposta: 'contato@clinica.test' });

    repoMock.buscarElegiveisParaEnvio.mockResolvedValue([
      {
        regra_id: REGRA_ID,
        canal: 'email',
        antecedencia_minutos: 60,
        assunto: 'Texto antigo',
        texto: 'Antigo {nome}',
        atividade_id: ATIVIDADE_ID,
        atividade_titulo: 'Consulta',
        agendada_para: new Date('2026-12-20T18:00:00.000Z'),
        autor_ativo_id: AUTOR_ID,
        lead_id: LEAD_ID,
        lead_nome: 'Ana Silva',
        lead_primeiro_nome: 'Ana',
        lead_email: 'ana@cliente.test',
        email_opt_out_at: null,
      },
    ]);

    repoMock.reservarEnvioLembrete.mockResolvedValue({
      id: 'envio-1',
      lead_email: 'ana@cliente.test',
      email_opt_out_at: null,
      assunto: 'Texto novo',
      texto: 'Novo {nome}',
    });

    const enviar = vi.fn().mockResolvedValue(undefined);

    await processarLembretesNoTenant(
      { tenantId: TENANT_ID, nome: 'Clínica Sol', fusoHorario: 'America/Sao_Paulo' },
      {
        config: { FRONTEND_URL: 'https://app.matiz.test' },
        enviar,
        agora: new Date('2026-12-20T17:30:00.000Z'),
      },
    );

    const [, mensagem] = enviar.mock.calls[0];

    expect(mensagem.assunto).toBe('Texto novo');
    expect(mensagem.texto).toContain('Novo Ana');
  });

  it('editar o texto de uma regra já ativa não exige o e-mail para respostas; ativar exige', async () => {
    repoMock.buscarConfigLembretes.mockResolvedValue(undefined);

    repoMock.buscarRegraLembretePorId.mockResolvedValue({
      id: REGRA_ID,
      tipo_atividade: 'reuniao',
      canal: 'email',
      ativo: true,
    });

    repoMock.atualizarRegraLembrete.mockResolvedValue({
      regra: { id: REGRA_ID, tipo_atividade: 'reuniao', canal: 'email', ativo: true },
      limiteAtingido: false,
    });

    await expect(
      atualizarRegraDeLembrete(TENANT_ID, REGRA_ID, { texto: 'Novo texto' }),
    ).resolves.toMatchObject({ id: REGRA_ID });

    repoMock.buscarRegraLembretePorId.mockResolvedValue({
      id: REGRA_ID,
      tipo_atividade: 'reuniao',
      canal: 'email',
      ativo: false,
    });

    await expect(
      atualizarRegraDeLembrete(TENANT_ID, REGRA_ID, { ativo: true }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.BAD_REQUEST });
  });

  it('permissão de campo bloqueia optOutEmail quando optOutEmailEm é restrito ao papel', () => {
    const schema = {
      restritos: new Map([
        ['optOutEmailEm', { label: 'Opt-out de e-mail', nivel: 'view', camada: CAMADA.CAMADA_2 }],
      ]),
    };

    expect(() => garantirEscritaPermitida(schema, { optOutEmail: false })).toThrow();
  });
});
