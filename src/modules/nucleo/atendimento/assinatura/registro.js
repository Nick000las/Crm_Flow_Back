/** @file Rotas da assinatura do atendente (S2-G08). Ligado por `atendimento/index.js`. */
import { registrarRotasDaAssinatura } from './controllers/assinatura.controller.js';

/**
 * Nome do atendente na mensagem enviada à mão: padrão do tenant e preferência por usuário.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarAssinatura(app) {
  registrarRotasDaAssinatura(app);
}
