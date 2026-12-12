/**
 * @file A porta das perguntas sem resposta (S2-C06) para o orquestrador do bot e para o worker:
 * import direto deste arquivo, nunca do repository nem do service.
 */
export { lerSemConteudo } from './detectar.js';
export { aplicarRetencaoDasLacunas, registrarLacunaSemFalhar } from './services/lacunas.service.js';
