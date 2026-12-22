/**
 * @file Fachada da API pública interna do atendimento, exposta a outros módulos pelo registro
 * (`obterApiPublica('atendimento')`). Hoje serve ao módulo `automacoes` (S2-F01, C15 v1): os
 * templates que uma automação pode mandar e o envio de um deles para a pessoa. Serve também à
 * agenda (S3-B01 com S3-B02): se a página pública do link pode oferecer a lista de espera.
 */
import {
  enviarTemplateAutomatico,
  impedimentoDoTemplateAutomatico,
  listarTemplatesParaAutomacao,
  pessoaComContatoBloqueado,
} from './envio/services/envio-automatico.service.js';
import { proximaAberturaDoAtendimento } from './envio/services/horario-do-envio.service.js';
import {
  listarConversasSemResposta,
  listarPessoasSemInteracao,
  situacaoDaConversaSemResposta,
  ultimasMensagensDoCliente,
} from './envio/services/sem-resposta.service.js';
import { situacaoDaListaDeEsperaParaOLink } from './lista-de-espera/services/configuracao.service.js';

/** @type {import('#core/types/module.js').ApiPublica} */
export const apiPublicaDoAtendimento = Object.freeze({
  listarTemplatesParaAutomacao,
  enviarTemplateAutomatico: (ator, pedido) => enviarTemplateAutomatico(ator, pedido),
  // S3-D03: a reativação confere o que impede o envio antes de reservar.
  impedimentoDoTemplateAutomatico,
  // S2-H03: o bloqueio do contato (S2-G08) segura as ações de automação, criar tarefa inclusive.
  pessoaComContatoBloqueado,
  // S2-F03 (C15 v2): o silêncio do cliente, para o follow-up.
  listarConversasSemResposta,
  situacaoDaConversaSemResposta,
  // S3-D01 e S3-D03 (C15 v3): a resposta que para a régua, o horário do envio e a reativação.
  ultimasMensagensDoCliente,
  proximaAberturaDoAtendimento,
  listarPessoasSemInteracao,
  // S3-B01 com S3-B02 (C14 v1.5): a página pública só oferece a lista de espera se o aviso pode sair.
  situacaoDaListaDeEsperaParaOLink,
});
