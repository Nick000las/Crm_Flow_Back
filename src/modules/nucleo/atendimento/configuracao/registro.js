/**
 * @file Registro das rotas de configuração do atendimento, chamado pelo `index.js` do módulo.
 */
import { registrarRotasDoBot } from './controllers/bot.controller.js';
import { registrarRotasDosCampos } from './controllers/campos.controller.js';
import { registrarRotasDoHorario } from './controllers/horario.controller.js';
import { registrarRotasDasInstrucoes } from './controllers/instrucoes.controller.js';
import { registrarRotasDaPersona } from './controllers/persona.controller.js';
import { registrarRotasDosTextosAutomaticos } from './controllers/textos-automaticos.controller.js';

/**
 * Registra as rotas de configuração do atendimento: chave do bot (CFG-02), horário e feriados
 * (S1-G05), tom e nome do assistente (S1-G04), instruções (CFG-04, S1-G02) e campos que o bot
 * coleta (CFG-05, S1-G03) e as mensagens automáticas (S1-C09).
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarConfiguracao(app) {
  registrarRotasDoBot(app);
  registrarRotasDoHorario(app);
  registrarRotasDaPersona(app);
  registrarRotasDasInstrucoes(app);
  registrarRotasDosCampos(app);
  registrarRotasDosTextosAutomaticos(app);
}
