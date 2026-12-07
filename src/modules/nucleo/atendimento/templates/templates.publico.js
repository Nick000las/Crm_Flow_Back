/**
 * @file Única porta da pasta `templates/` para o envio, o bot, o transbordo e o inbox (C10).
 */
export { listarTemplatesAprovados, prepararEnvioDeTemplate } from './services/preparo.service.js';
export { tratarStatusDeTemplate } from './services/status.service.js';
