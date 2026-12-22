/**
 * @file Fachada da API pública da agenda (C14, S2-B02) exposta a outros módulos pelo registro:
 * disponibilidade e reserva com trava contra duplo agendamento. O contrato está em
 * docs/bot/contratos.md (C14 v1).
 */
import {
  consultarDisponibilidade,
  encontrarRecursoEServico,
} from './services/disponibilidade.service.js';
import { resolverEscolhaDaAgenda } from './services/escolha-da-agenda.service.js';
import { listarEventosDeReservasDaPessoa } from './services/historico-da-pessoa.service.js';
import {
  confirmarPeloCliente,
  reservasDaPessoaParaLembrar,
  reservasParaLembrar,
  reservasPorId,
  tenantsComReservaParaLembrar,
} from './services/lembretes-da-agenda.service.js';
import {
  concluirEsperaPelaReserva,
  entrarNaListaDeEspera,
  expirarListaDeEspera,
  interessadosNaVaga,
  registrarAvisoDaListaDeEspera,
} from './services/lista-de-espera.service.js';
import {
  cancelarReserva,
  confirmarReserva,
  expirarReservasPendentes,
  obterReserva,
  remarcarReserva,
  reservarHorario,
} from './services/reservas.service.js';
import { reservasAtivasDaPessoa } from './services/reservas-da-pessoa.service.js';
import { listarServicosParaRotina } from './services/servicos.service.js';

/**
 * A API pública da agenda (C14): a única porta da agenda para outro módulo (o atendimento, as
 * automações). Fica em `Module.apiPublica` e quem usa a obtém por `obterApiPublica('agenda')`
 * (`#core/registry/modules.js`), nunca por import.
 *
 * Toda função recebe o `tenantId` explícito (vem do motor ou do token, nunca do modelo) e roda
 * em `getTenantClient` (RLS). Quem chama confere o módulo contratado e a própria permissão; a
 * agenda confere o resto (recurso, serviço, expediente, bloqueio, regra, fuso e a trava).
 *
 * @type {import('#core/types/module.js').ApiPublica}
 */
export const apiPublicaDaAgenda = Object.freeze({
  consultarDisponibilidade,
  encontrarRecursoEServico,
  // S3-A05 (C14 v1.4): serviço, unidade e profissional pelo nome, ou o pedido de escolha.
  resolverEscolhaDaAgenda,
  reservarHorario,
  confirmarReserva,
  cancelarReserva,
  remarcarReserva,
  obterReserva,
  expirarReservasPendentes,
  // S2-B05: as próximas reservas ativas de uma pessoa (o bot só mexe nas da pessoa da conversa).
  reservasAtivasDaPessoa,
  // S2-B06 (C14 v1.3): leituras e o carimbo para os lembretes. Quem envia é o atendimento.
  reservasParaLembrar,
  reservasPorId,
  reservasDaPessoaParaLembrar,
  tenantsComReservaParaLembrar,
  confirmarPeloCliente,
  // E04: as reservas da pessoa na linha do tempo (keyset, com a visibilidade do C3).
  listarEventosDeReservasDaPessoa,
  // S3-B02 (C14 v1.5): a lista de espera. O bot põe a pessoa; o atendimento avisa da vaga.
  entrarNaListaDeEspera,
  interessadosNaVaga,
  registrarAvisoDaListaDeEspera,
  concluirEsperaPelaReserva,
  expirarListaDeEspera,
  // S3-E01: os serviços ativos (id e nome) para o fluxo visual da rotina do bot.
  listarServicosParaRotina,
});
