/**
 * @file Executa os casos de uso de notifications, na área de Kanban; coordena validação, regras
 * e operações dos adapters.
 */
import { randomUUID } from 'node:crypto';
import { clearTimeout, setTimeout } from 'node:timers';

import { sendKanbanNotification } from '#core/email/smtp.js';

import {
  carregarEmailAutorizado,
  concluirEmail,
  listarEmpresasParaEmail,
  listarLembretesInApp,
  prepararEmails,
} from '../adapters/notifications.repository.js';
import {
  enviarNotificacoesKanban,
  montarNotificacoesLembretes,
} from './kanban-notifications.service.js';

const INTERVAL_MS = 60_000;
const IN_APP_REMINDER_INTERVAL_MS = 300_000;

export async function processarEmails(config, logger, isStopping = () => false) {
  let after = null;

  do {
    const tenants = await listarEmpresasParaEmail(after);

    if (!tenants.length) {
      break;
    }

    for (const tenant of tenants) {
      if (isStopping()) {
        return;
      }

      let pending;

      try {
        pending = await prepararEmails(tenant.id, tenant.fuso_horario, randomUUID());
      } catch {
        // Fuso inválido ou falha pontual num tenant não trava os demais.
        logger.warn({ tenantId: tenant.id }, 'Falha ao preparar e-mails Kanban do tenant.');
        continue;
      }

      for (const item of pending) {
        if (isStopping()) {
          return;
        }

        try {
          const recipient = await carregarEmailAutorizado(tenant.id, item);

          if (!recipient) {
            await concluirEmail(tenant.id, item, 'cancelled');
            continue;
          }

          await sendKanbanNotification(config, {
            ...recipient,
            kind: item.kind,
            id: item.id,
            boardId: item.board_id,
            cardId: item.card_id,
          });

          await concluirEmail(tenant.id, item, 'sent');
        } catch {
          logger.warn(
            { notificationId: item.id, tenantId: tenant.id },
            'Falha no e-mail Kanban; reenvio agendado.',
          );

          await concluirEmail(tenant.id, item, 'retry');
        }
      }
    }

    after = tenants.at(-1).id;
  } while (after);
}

export function registrarEmailsKanban(app) {
  const config = app.config;

  if (config.NODE_ENV === 'test' || !config.KANBAN_EMAIL_ENABLED) {
    return;
  }

  if (!config.SMTP_HOST || !config.SMTP_USER || !config.SMTP_PASS || !config.FRONTEND_URL) {
    app.log.warn('E-mails Kanban aguardam SMTP e FRONTEND_URL configurados.');

    return;
  }

  let timer;
  let stopped = false;
  let running;
  const tick = () => {
    running = processarEmails(config, app.log, () => stopped)
      .catch(() => app.log.error('Falha ao processar fila de e-mails Kanban.'))
      .finally(() => {
        if (!stopped) {
          timer = setTimeout(tick, INTERVAL_MS);
          timer.unref();
        }
      });
  };

  app.addHook('onReady', async () => {
    timer = setTimeout(tick, INTERVAL_MS);
    timer.unref();
  });

  app.addHook('onClose', async () => {
    stopped = true;
    clearTimeout(timer);
    await running;
  });
}

/** Varre prazos do dia e próximas ações pendentes e grava no sino (independente de SMTP). */
export async function processarLembretesNoSino(logger, isStopping = () => false) {
  let after = null;

  do {
    const tenants = await listarEmpresasParaEmail(after);

    if (!tenants.length) {
      break;
    }

    for (const tenant of tenants) {
      if (isStopping()) {
        return;
      }

      try {
        const lembretes = await listarLembretesInApp(
          tenant.id,
          tenant.fuso_horario ?? 'America/Sao_Paulo',
        );
        const itens = montarNotificacoesLembretes(lembretes);

        if (itens.length > 0) {
          await enviarNotificacoesKanban(tenant.id, itens);
        }
      } catch {
        logger.warn({ tenantId: tenant.id }, 'Falha ao gerar lembretes in-app do Kanban.');
      }
    }

    after = tenants.at(-1).id;
  } while (after);
}

/** Registra a varredura periódica de prazos e próximas ações no modal de notificações. */
export function registrarLembretesNoSinoKanban(app) {
  if (app.config.NODE_ENV === 'test') {
    return;
  }

  let timer;
  let stopped = false;
  let running;
  const tick = () => {
    running = processarLembretesNoSino(app.log, () => stopped)
      .catch(() => app.log.error('Falha ao processar lembretes no sino do Kanban.'))
      .finally(() => {
        if (!stopped) {
          timer = setTimeout(tick, IN_APP_REMINDER_INTERVAL_MS);
          timer.unref();
        }
      });
  };

  app.addHook('onReady', async () => {
    timer = setTimeout(tick, INTERVAL_MS);
    timer.unref();
  });

  app.addHook('onClose', async () => {
    stopped = true;
    clearTimeout(timer);
    await running;
  });
}
