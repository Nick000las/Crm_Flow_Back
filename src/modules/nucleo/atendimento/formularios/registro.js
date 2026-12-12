/**
 * @file Registro das rotas de formulário da conversa (S2-E02), chamado pelo `index.js` do módulo.
 */
import { registrarRotasDeFormulariosDaConversa } from './controllers/formularios-da-conversa.controller.js';

/**
 * Enviar a anamnese (formulário do CRM) pela conversa e ver a situação de cada envio.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarFormulariosDaConversa(app) {
  registrarRotasDeFormulariosDaConversa(app);
}
