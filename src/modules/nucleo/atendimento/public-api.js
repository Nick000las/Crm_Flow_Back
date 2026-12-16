/**
 * @file Fachada da API pública interna do atendimento, exposta a outros módulos pelo registro
 * (`obterApiPublica('atendimento')`). Hoje serve ao módulo `automacoes` (S2-F01, C15 v1): os
 * templates que uma automação pode mandar e o envio de um deles para a pessoa.
 */
import {
  enviarTemplateAutomatico,
  listarTemplatesParaAutomacao,
} from './envio/services/envio-automatico.service.js';

/** @type {import('#core/types/module.js').ApiPublica} */
export const apiPublicaDoAtendimento = Object.freeze({
  listarTemplatesParaAutomacao,
  enviarTemplateAutomatico: (ator, pedido) => enviarTemplateAutomatico(ator, pedido),
});
