/* eslint-disable no-magic-numbers -- tentativas e tempos de fixture */
import { randomUUID } from 'node:crypto';
import { setTimeout as esperar } from 'node:timers/promises';

import nodemailer from 'nodemailer';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { getAdminClient } from '#core/db/tenantClient.js';

import { FILA_EMAIL } from './constants.js';
import { enfileirarEmails, processarFilaDeEmails, purgarEmailsAntigos } from './fila.js';

vi.mock('nodemailer', () => ({ default: { createTransport: vi.fn() } }));

/**
 * M6.1 da sprint de negócio contra o Postgres: a fila dos e-mails da
 * plataforma deduplica pela chave, envia uma vez só (dois processadores ao
 * mesmo tempo não duplicam), tenta de novo com espera e desiste depois do
 * máximo; sem SMTP, nada é consumido.
 *
 * GRAVA no banco de `DATABASE_URL`: linhas com chave `smoke-m6-fila:*`,
 * apagadas no fim. Só roda com `CRM_DB_TESTS=1`. Exige a migration 0114.
 */

const rodar =
  process.env.CRM_DB_TESTS === '1' && process.env.DATABASE_URL ? describe : describe.skip;

const PREFIXO = 'smoke-m6-fila:';
const CONFIG = {
  SMTP_HOST: 'smtp.example.invalid',
  SMTP_USER: 'no-reply@example.invalid',
  SMTP_PASS: 'test-only',
  SMTP_PORT: 587,
  SMTP_SECURE: false,
  SMTP_TIMEOUT_MS: 1000,
  EMAIL_REMETENTE: 'avisos@matiz.example.invalid',
};
const MS_POR_MINUTO = 60_000;

let transporte;

const prisma = () => getAdminClient();
const chave = () => `${PREFIXO}${randomUUID()}`;
const email = (dados = {}) => ({
  chave: chave(),
  para: 'dono@smoke-m6.invalid',
  assunto: 'Assunto',
  texto: 'Corpo do aviso',
  ...dados,
});
const linha = async (valor) =>
  (
    await prisma().$queryRaw`
      SELECT estado, tentativas, proxima_tentativa_em, erro, enviado_em
      FROM public.emails_plataforma WHERE chave = ${valor}
    `
  )[0];
/** Só as linhas deste teste: as outras do banco não entram no lote. */
const processar = (opcoes) =>
  processarFilaDeEmails({ config: CONFIG, prefixoDaChave: PREFIXO, ...opcoes });

rodar('M6.1: fila de e-mails da plataforma no banco', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    transporte = { sendMail: vi.fn().mockResolvedValue({}), close: vi.fn() };
    vi.mocked(nodemailer.createTransport).mockReturnValue(transporte);

    await prisma().$executeRaw`
      DELETE FROM public.emails_plataforma WHERE chave LIKE ${`${PREFIXO}%`}
    `;
  });

  afterAll(async () => {
    await prisma().$executeRaw`
      DELETE FROM public.emails_plataforma WHERE chave LIKE ${`${PREFIXO}%`}
    `;
  });

  // Global, sem RLS (tem e-mail de pessoa): o papel do tenant não toca nela.
  it('o app_tenant não tem privilégio em public.emails_plataforma', async () => {
    const [{ tem }] = await prisma().$queryRaw`
      SELECT has_table_privilege(
        'app_tenant', 'public.emails_plataforma', 'SELECT, INSERT, UPDATE, DELETE'
      ) AS tem
    `;

    expect(tem).toBe(false);
  });

  it('a mesma chave enfileira uma vez só', async () => {
    const um = email();

    expect(await enfileirarEmails([um, { ...um, assunto: 'Outro' }])).toBe(1);
    expect(await enfileirarEmails([um])).toBe(0);
  });

  it('envia com o remetente configurado, botão e descadastro, e marca enviado', async () => {
    const um = email({
      botao: { url: 'https://app.example.invalid/x', rotulo: 'Confirmar' },
      rodape: 'Você recebe porque se inscreveu.',
      descadastroUrl: 'https://app.example.invalid/descadastro?token=t',
    });

    await enfileirarEmails([um]);

    expect(await processar()).toMatchObject({ enviados: 1, falhas: 0 });

    const enviado = transporte.sendMail.mock.calls[0][0];

    expect(enviado.from).toEqual({ name: 'Matiz', address: CONFIG.EMAIL_REMETENTE });
    expect(enviado.to).toBe(um.para);
    expect(enviado.text).toContain('https://app.example.invalid/x');
    expect(enviado.text).toContain('Você recebe porque se inscreveu.');
    expect(enviado.html).toContain('href="https://app.example.invalid/x"');

    expect(enviado.headers['List-Unsubscribe']).toBe(
      '<https://app.example.invalid/descadastro?token=t>',
    );

    expect(await linha(um.chave)).toMatchObject({ estado: 'enviado', tentativas: 1 });

    // Rodar de novo não reenvia.
    await processar();

    expect(transporte.sendMail).toHaveBeenCalledTimes(1);
  });

  it('dois processadores ao mesmo tempo não enviam o mesmo e-mail duas vezes', async () => {
    const lote = Array.from({ length: 6 }, (_, indice) => email({ para: `p${indice}@smoke-m6.invalid` }));

    // Envio lento e lote pequeno: os processadores se sobrepõem de verdade.
    transporte.sendMail.mockImplementation(
      () => esperar(20, {}),
    );

    await enfileirarEmails(lote);

    const rodadas = await Promise.all([
      processar({ lote: 2 }),
      processar({ lote: 2 }),
      processar({ lote: 2 }),
    ]);
    const destinatarios = transporte.sendMail.mock.calls.map(([mensagem]) => mensagem.to);

    expect(rodadas.reduce((soma, rodada) => soma + rodada.enviados, 0)).toBe(lote.length);
    expect(new Set(destinatarios).size).toBe(lote.length);
    expect(destinatarios).toHaveLength(lote.length);
  });

  it('destinatário recusado (5xx no RCPT TO) não tenta de novo', async () => {
    const um = email();

    transporte.sendMail.mockRejectedValue(
      Object.assign(new Error('550 mailbox unavailable'), { responseCode: 550, command: 'RCPT TO' }),
    );

    await enfileirarEmails([um]);

    expect(await processar()).toMatchObject({ enviados: 0, falhas: 1 });
    expect(await linha(um.chave)).toMatchObject({ estado: 'falhou', tentativas: 1 });
  });

  it('5xx de configuração (credencial, remetente) volta a tentar', async () => {
    const credencial = email();
    const remetente = email();

    transporte.sendMail
      .mockRejectedValueOnce(Object.assign(new Error('535 auth failed'), { responseCode: 535, command: 'AUTH PLAIN' }))
      .mockRejectedValueOnce(Object.assign(new Error('553 sender rejected'), { responseCode: 553, command: 'MAIL FROM' }));

    await enfileirarEmails([credencial, remetente]);

    expect(await processar()).toMatchObject({ enviados: 0, falhas: 2 });
    expect(await linha(credencial.chave)).toMatchObject({ estado: 'pendente', tentativas: 1 });
    expect(await linha(remetente.chave)).toMatchObject({ estado: 'pendente', tentativas: 1 });
  });

  it('mais de 500 e-mails entram todos (lotes numa transação)', async () => {
    const muitos = Array.from({ length: FILA_EMAIL.LINHAS_POR_INSERT + 3 }, () => email());

    expect(await enfileirarEmails(muitos)).toBe(muitos.length);
  });

  it('texto maior que a coluna é cortado, não derruba o enfileiramento', async () => {
    const um = email({
      assunto: 'a'.repeat(FILA_EMAIL.ASSUNTO_MAX + 50),
      botao: { url: 'https://app.example.invalid/x', rotulo: 'r'.repeat(FILA_EMAIL.ROTULO_MAX + 5) },
    });

    expect(await enfileirarEmails([um])).toBe(1);

    const [gravado] = await prisma().$queryRaw`
      SELECT assunto, botao_rotulo FROM public.emails_plataforma WHERE chave = ${um.chave}
    `;

    expect(gravado.assunto).toHaveLength(FILA_EMAIL.ASSUNTO_MAX);
    expect(gravado.botao_rotulo).toHaveLength(FILA_EMAIL.ROTULO_MAX);
  });

  it('falha tenta de novo com espera; depois do máximo, desiste', async () => {
    const um = email();
    const agora = new Date();

    transporte.sendMail.mockRejectedValue(new Error('SMTP fora'));
    await enfileirarEmails([um]);

    expect(await processar({ agora })).toMatchObject({ enviados: 0, falhas: 1 });

    const primeira = await linha(um.chave);

    expect(primeira).toMatchObject({ estado: 'pendente', tentativas: 1 });
    expect(primeira.proxima_tentativa_em.getTime()).toBeGreaterThan(agora.getTime());
    expect(primeira.erro).toContain('indisponível');

    // Antes da espera, não tenta.
    await processar({ agora });

    expect(transporte.sendMail).toHaveBeenCalledTimes(1);

    let quando = agora;

    for (let tentativa = 2; tentativa <= FILA_EMAIL.MAX_TENTATIVAS; tentativa += 1) {
      quando = new Date((await linha(um.chave)).proxima_tentativa_em.getTime() + 1);
      await processar({ agora: quando });
    }

    expect(await linha(um.chave)).toMatchObject({
      estado: 'falhou',
      tentativas: FILA_EMAIL.MAX_TENTATIVAS,
    });

    expect(transporte.sendMail).toHaveBeenCalledTimes(FILA_EMAIL.MAX_TENTATIVAS);
  });

  it('sem SMTP configurado, nada é consumido', async () => {
    const um = email();

    await enfileirarEmails([um]);

    expect(
      await processarFilaDeEmails({ config: { ...CONFIG, SMTP_HOST: undefined }, prefixoDaChave: PREFIXO }),
    ).toMatchObject({ enviados: 0, falhas: 0 });

    expect(await linha(um.chave)).toMatchObject({ estado: 'pendente', tentativas: 0 });
  });

  it('a purga apaga enviado ou falho com mais de 30 dias e mantém o pendente', async () => {
    const velho = email();
    const falho = email();
    const recente = email();
    const pendente = email();

    await enfileirarEmails([velho, falho, recente, pendente]);

    await prisma().$executeRaw`
      UPDATE public.emails_plataforma
      SET estado = 'enviado', enviado_em = now() - INTERVAL '31 days',
        criado_em = now() - INTERVAL '31 days'
      WHERE chave = ${velho.chave}
    `;

    await prisma().$executeRaw`
      UPDATE public.emails_plataforma
      SET estado = 'falhou', criado_em = now() - INTERVAL '31 days'
      WHERE chave = ${falho.chave}
    `;

    await prisma().$executeRaw`
      UPDATE public.emails_plataforma
      SET estado = 'enviado', enviado_em = now() - INTERVAL '29 days'
      WHERE chave = ${recente.chave}
    `;

    await prisma().$executeRaw`
      UPDATE public.emails_plataforma SET criado_em = now() - INTERVAL '31 days'
      WHERE chave = ${pendente.chave}
    `;

    expect(await purgarEmailsAntigos(new Date(Date.now() + MS_POR_MINUTO))).toBeGreaterThanOrEqual(2);
    expect(await linha(velho.chave)).toBeUndefined();
    expect(await linha(falho.chave)).toBeUndefined();
    expect(await linha(recente.chave)).toMatchObject({ estado: 'enviado' });
    expect(await linha(pendente.chave)).toMatchObject({ estado: 'pendente' });
  });
});
