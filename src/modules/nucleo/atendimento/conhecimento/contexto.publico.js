/**
 * @file Única porta da pasta `conhecimento/` para o orquestrador, o simulador e as telas de edição.
 */
export { camposQueOBotColeta, lerCamposLiberadosAoBot } from './campos-do-crm.js';
export { DIAS_DA_SEMANA, LIMITES_DO_CONTEXTO, MOTIVOS_SEM_CAMPOS } from './constants.js';
export {
  chaveDoContexto,
  invalidarContextoDoNegocio,
  obterContextoDoNegocio,
  PERSONA_PADRAO,
  TTL_DO_CONTEXTO_SEGUNDOS,
} from './contexto.service.js';
export { haHumanoDisponivel } from './disponibilidade.js';
export { expandirFeriados } from './feriados.js';
export { haHumanoDisponivel as haHumanoNoHorario } from './horario.js';
export {
  validarDadoFixo,
  validarInstrucoes,
  validarItemDaFaq,
  validarNomeDoAssistente,
  validarQuantidadeDaFaq,
  validarQuantidadeDeDadosFixos,
  validarQuantidadeDeFeriados,
  validarTamanhoDoContexto,
} from './limites.validacao.js';
