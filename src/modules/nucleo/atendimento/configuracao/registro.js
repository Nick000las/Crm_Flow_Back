/**
 * @file Registro das rotas de configuração do atendimento, chamado pelo `index.js` do módulo.
 */
import { registrarRotasDeEntenderDocumentos } from '../documentos-do-cliente/controllers/entender-documentos.controller.js';
import { registrarRotasDeEntenderImagens } from '../imagens/controllers/entender-imagens.controller.js';
import { registrarRotasDoBot } from './controllers/bot.controller.js';
import { registrarRotasDosCampos } from './controllers/campos.controller.js';
import { registrarRotasDaEspera } from './controllers/espera.controller.js';
import { registrarRotasDoHorario } from './controllers/horario.controller.js';
import { registrarRotasDasInstrucoes } from './controllers/instrucoes.controller.js';
import { registrarRotasDaPersona } from './controllers/persona.controller.js';
import { registrarRotasDasPromessas } from './controllers/promessas.controller.js';
import { registrarRotasDosTextosAutomaticos } from './controllers/textos-automaticos.controller.js';

/**
 * Registra as rotas de configuração do atendimento: chave do bot (CFG-02), horário e feriados
 * (S1-G05), tom e nome do assistente (S1-G04), instruções (CFG-04, S1-G02) e campos que o bot
 * coleta (CFG-05, S1-G03), as mensagens automáticas (S1-C09), a espera para juntar as mensagens
 * picadas (S1-C02) e as promessas proibidas do dono (S1-C07).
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
  registrarRotasDaEspera(app);
  registrarRotasDasPromessas(app);
  // Entender imagens (S2-D05): a chave por tenant, só o DONO liga.
  registrarRotasDeEntenderImagens(app);
  // Entender documentos (S3-F04): o PDF do cliente, também desligado por padrão.
  registrarRotasDeEntenderDocumentos(app);
}
