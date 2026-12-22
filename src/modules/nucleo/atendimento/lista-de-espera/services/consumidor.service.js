/**
 * @file O consumidor do C1 da lista de espera (S3-B02): lê `agenda.reserva_cancelada`, `_remarcada`
 * e `_confirmada` pelo cursor próprio. Cancelada e remarcada liberam um horário (vira vaga, e a vaga
 * já é tratada na hora); confirmada dá como atendidas as entradas da pessoa que pediam aquilo. Roda
 * no worker da agenda.
 * @layer service
 */
import {
  consumidorRegistrado,
  processarConsumidor,
  registrarConsumidor,
} from '#core/eventos/eventos.js';
import { obterApiPublica } from '#core/registry/modules.js';

import {
  CONSUMIDOR_DA_LISTA_DE_ESPERA,
  DEPENDENCIAS_DA_AGENDA,
  PREFIXO_DO_LOG,
} from '../constants.js';
import { processarVaga, registrarVagaLiberada } from './avisos.service.js';

/** @returns {Record<string, (...args: any[]) => Promise<any>>} */
const apiDaAgenda = () => /** @type {any} */ (obterApiPublica(DEPENDENCIAS_DA_AGENDA.MODULO));

/** Código do erro para o log, nunca a mensagem. @param {unknown} erro */
function codigoDoErro(erro) {
  const { name, code } = /** @type {{ name?: unknown, code?: unknown }} */ (erro ?? {});

  return [name, code].filter((parte) => typeof parte === 'string' && parte).join('/') || 'erro';
}

/**
 * O horário que o evento liberou: o da reserva cancelada ou o anterior da remarcada.
 *
 * @param {import('#core/types/module.js').EventoCRM} evento
 */
function horarioLiberado(evento) {
  const chaves = /** @type {Record<string, string | undefined>} */ (evento.chaves ?? {});
  const remarcada = evento.tipo === 'agenda.reserva_remarcada';

  return {
    reservaId: evento.entidade.id,
    recursoId: chaves.recursoId ?? '',
    servicoId: chaves.servicoId ?? null,
    pessoaId: chaves.pessoaId ?? null,
    inicio: (remarcada ? chaves.inicioAnterior : chaves.inicio) ?? '',
    fim: (remarcada ? chaves.fimAnterior : chaves.fim) ?? '',
  };
}

/**
 * O handler do consumidor, com o relógio e o provedor de envio injetáveis (os testes passam os seus).
 * A vaga nova é tratada na hora; se o aviso falhar, a rodada do job tenta de novo (o evento não
 * volta).
 *
 * @param {import('./avisos.service.js').Opcoes} [opcoes]
 * @returns {(evento: import('#core/types/module.js').EventoCRM, ctx: { tenantId: string }) => Promise<void>}
 */
export function criarTratadorDaListaDeEspera(opcoes = {}) {
  return async (evento, { tenantId }) => {
    if (evento.tipo === 'agenda.reserva_confirmada') {
      await apiDaAgenda().concluirEsperaPelaReserva(
        tenantId,
        { reservaId: evento.entidade.id },
        { agora: opcoes.agora },
      );

      return;
    }

    const { vagaId } = await registrarVagaLiberada(tenantId, horarioLiberado(evento), opcoes);

    if (!vagaId) {
      return;
    }

    try {
      await processarVaga(tenantId, vagaId, opcoes);
    } catch (erro) {
      console.warn(`${PREFIXO_DO_LOG} vaga ${vagaId} fica para a rodada: ${codigoDoErro(erro)}`);
    }
  };
}

export const tratarEventoDaListaDeEspera = criarTratadorDaListaDeEspera();

/** Registra o consumidor no processo, uma vez só. Novo começa do "agora" (C1). */
export function registrarConsumidorDaListaDeEspera() {
  if (consumidorRegistrado(CONSUMIDOR_DA_LISTA_DE_ESPERA.NOME)) {
    return;
  }

  registrarConsumidor({
    nome: CONSUMIDOR_DA_LISTA_DE_ESPERA.NOME,
    fonte: CONSUMIDOR_DA_LISTA_DE_ESPERA.FONTE,
    tipos: [...CONSUMIDOR_DA_LISTA_DE_ESPERA.TIPOS],
    handler: tratarEventoDaListaDeEspera,
  });
}

/**
 * Uma rodada do consumidor. O worker chama a cada `INTERVALO_MS`.
 *
 * @returns {Promise<{ falhas: number, falhos: number }>}
 */
export async function processarEventosDaListaDeEspera() {
  registrarConsumidorDaListaDeEspera();

  const { falhas, falhos } = await processarConsumidor(CONSUMIDOR_DA_LISTA_DE_ESPERA.NOME);

  return { falhas, falhos };
}
