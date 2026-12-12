/** @file Rotas da pasta conhecimento do atendimento (Sprint 1). Ligado por `atendimento/index.js`. */
import { registrarRotasDeEdicao } from './controllers/edicao.controller.js';
import { registrarRotasDeDocumentos } from './documentos/controllers/documentos.controller.js';
import { registrarRotasDeImportacao } from './documentos/controllers/importacao.controller.js';
import { registrarLacunas } from './lacunas/registro.js';

/** @param {import('fastify').FastifyInstance} app */
export function registrarConhecimento(app) {
  registrarRotasDeEdicao(app);
  registrarRotasDeDocumentos(app);
  registrarRotasDeImportacao(app);
  registrarLacunas(app);
}
