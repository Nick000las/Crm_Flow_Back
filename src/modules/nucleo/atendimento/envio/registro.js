/**
 * @file Registro das rotas de envio do atendimento (S1-A02), chamado pelo `index.js` do módulo.
 */
import { registrarRotasDeEnvio } from './controllers/envio.controller.js';
import { registrarRotasDeEnvioDeTemplate } from './controllers/envio-template.controller.js';
import { registrarRotasDaLeitura } from './controllers/leitura.controller.js';
import { registrarRotaDeUpload } from './controllers/upload.controller.js';

/**
 * Registra as rotas de envio (CAN-01: texto, botões, lista e mídia pelo inbox) e de leitura
 * (S1-A06: marcar a conversa como lida ao abrir), mais o template pelo inbox (S1-F04).
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarEnvio(app) {
  registrarRotasDeEnvio(app);
  registrarRotasDaLeitura(app);
  registrarRotaDeUpload(app);
  registrarRotasDeEnvioDeTemplate(app);
}
