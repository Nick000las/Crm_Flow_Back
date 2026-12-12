/**
 * @file Namespace `/atendimento` do socket (C12): autentica pelo access token do handshake,
 * põe cada socket nas salas do usuário e do papel, e entrega aos sockets DESTA instância os
 * avisos que chegam pelo canal Redis. Só ids: a tela relê pela API do inbox.
 */
import { clearTimeout, setTimeout } from 'node:timers';

import { exigirAceitesLegais } from '#core/legal/portao-legal.js';
import { recusarJanelaDeExportacao } from '#core/tenant/status-acesso.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { ERROS_DO_SOCKET, SOCKET_DO_ATENDIMENTO } from '../constants.js';
import { identidadeDoSocketSchema } from '../schemas/tempo-real.schema.js';
import {
  assinarAvisos,
  criarAgrupadorDeStatus,
  encerrarAvisos,
  planejarEntrega,
  salasDaConexao,
} from '../services/avisos.service.js';
import { autenticarConexao } from '../services/conexao.service.js';

const MS_POR_SEGUNDO = 1000;

function erroDoSocket(code, message) {
  const error = new Error(message);

  error.data = { code };

  return error;
}

/**
 * @param {import('fastify').FastifyInstance} app
 * @param {import('socket.io').Namespace} namespace
 */
function autenticarSockets(app, namespace) {
  namespace.use(async (socket, next) => {
    if (!app.realtime.isReady()) {
      return next(erroDoSocket(ERROS_DO_SOCKET.INDISPONIVEL, 'Tempo real indisponível.'));
    }

    let identidade;

    try {
      const verificado = app.jwt.access.verify(socket.handshake.auth?.accessToken);

      recusarJanelaDeExportacao(verificado);
      identidade = identidadeDoSocketSchema.parse(verificado);
    } catch (error) {
      if (error.code === ERROR_CODES.TENANT_CANCELADO) {
        return next(erroDoSocket(error.code, error.message));
      }

      return next(erroDoSocket(ERROS_DO_SOCKET.TOKEN_INVALIDO, 'Sessão inválida ou expirada.'));
    }

    try {
      // Bloqueio total do M2: com aceite legal pendente, o socket também não conecta.
      await exigirAceitesLegais(identidade);
      socket.data.context = await autenticarConexao(identidade);
      next();
    } catch (error) {
      if (error.code === ERROR_CODES.ACEITE_LEGAL_PENDENTE) {
        return next(erroDoSocket(error.code, error.message));
      }

      next(
        erroDoSocket(
          error.code === ERROS_DO_SOCKET.PROIBIDO
            ? ERROS_DO_SOCKET.PROIBIDO
            : ERROS_DO_SOCKET.INDISPONIVEL,
          'Acesso ao atendimento indisponível.',
        ),
      );
    }
  });

  namespace.on('connection', (socket) => {
    const context = socket.data.context;

    socket.join(salasDaConexao(context));

    // A sessão do socket acaba junto com o access token.
    const expiracao = setTimeout(
      () => {
        socket.emit(SOCKET_DO_ATENDIMENTO.EVENTO_SESSAO_EXPIRADA);
        socket.disconnect(true);
      },
      Math.max(0, context.exp * MS_POR_SEGUNDO - Date.now()),
    );

    expiracao.unref();
    socket.on('disconnect', () => clearTimeout(expiracao));
  });
}

/**
 * Registra o namespace e o assinante dos avisos desta instância. Emite só
 * para os sockets locais (`namespace.local`): cada instância recebe o aviso
 * pelo canal, então o adapter não pode repetir a entrega.
 *
 * @param {import('fastify').FastifyInstance} app
 * @param {{ janelaDeStatusMs?: number }} [opcoes]
 */
export function registrarSocketsAtendimento(app, { janelaDeStatusMs } = {}) {
  const namespace = app.realtime.io.of(SOCKET_DO_ATENDIMENTO.NAMESPACE);

  autenticarSockets(app, namespace);

  const entregar = (envelope) => {
    // Sem socket nesta instância, nada a fazer (e nada é consultado).
    if (namespace.sockets.size === 0) {
      return;
    }

    try {
      const { salas, revogar } = planejarEntrega(envelope);

      namespace.local.to(salas).emit(SOCKET_DO_ATENDIMENTO.EVENTO_CONVERSA, envelope.aviso);

      if (revogar) {
        namespace.local
          .to(revogar.sala)
          .except(revogar.exceto)
          .emit(SOCKET_DO_ATENDIMENTO.EVENTO_ACESSO_REVOGADO, {
            conversaId: envelope.aviso.conversaId,
          });
      }
    } catch (error) {
      app.log.error({ err: error }, 'Falha ao entregar aviso do atendimento.');
    }
  };
  const agrupador = criarAgrupadorDeStatus({ janelaMs: janelaDeStatusMs, entregar });
  const assinatura = assinarAvisos((envelope) => agrupador.receber(envelope), {
    redisUrl: app.config.REDIS_URL,
    prefixo: app.config.SOCKET_REDIS_PREFIX,
    aoFalhar: () => app.log.error('Canal de avisos do atendimento indisponível.'),
  });

  app.addHook('onClose', async () => {
    agrupador.encerrar();
    await assinatura.encerrar();
    await encerrarAvisos();
  });
}
