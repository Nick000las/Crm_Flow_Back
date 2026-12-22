/**
 * @file Porta do roteamento para o resto do atendimento (S3-C01, contrato C16 em
 * `docs/bot/contratos.md`): a entrada e o transbordo pedem o roteamento; a atribuição manual pede
 * o aviso de limite; o SLA (S3-C04, S3-C05) e os números por fila (S3-C06) usam a disponibilidade,
 * o horário e o reencaminhamento sem importar o resto da pasta.
 */
export {
  IGNORADOS_DO_ROTEAMENTO,
  MOTIVOS_DO_ROTEAMENTO,
  ORIGENS_DO_ROTEAMENTO,
} from './constants.js';
// S3-C06: o cadastro do canal confere se a fila é do tenant.
// S3-E01: o catálogo do fluxo da rotina lista as filas do tenant (`listarFilasParaFiltro`).
export { buscarFila, listarFilasParaFiltro } from './adapters/roteamento.repository.js';
export { decidirDestino, disponivelAgora, limiteEfetivo, temVaga } from './regras.js';
export { avisoDeLimite, situacaoDosAtendentes } from './services/equipes.service.js';
export {
  dentroDoHorarioDeAtendimento,
  roteamentoLigado,
  rotearAposTransbordo,
  rotearConversa,
  rotearConversaNova,
  rotearSemFalhar,
} from './services/roteamento.service.js';
