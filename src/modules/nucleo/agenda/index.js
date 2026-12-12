/**
 * @file Registra o módulo `agenda` (S2-B01): recursos, serviços, expediente, bloqueios e a regra
 * de agendamento AG-06, mais o cálculo de horários livres. A reserva é o S2-B02.
 */
import { AGENDA_FEATURES, MODULO_AGENDA } from './constants.js';
import { registrarRotasBloqueios } from './controllers/bloqueios.controller.js';
import { registrarRotasExpediente } from './controllers/expediente.controller.js';
import { registrarRotasHorarios } from './controllers/horarios.controller.js';
import { registrarRotasRecursos } from './controllers/recursos.controller.js';
import { registrarRotasRegras } from './controllers/regras.controller.js';
import { registrarRotasServicos } from './controllers/servicos.controller.js';

/** @type {import('#core/types/module.js').Module} */
export const agendaModule = {
  key: MODULO_AGENDA,
  name: 'Agenda',
  featureFlags: Object.values(AGENDA_FEATURES),
  // Autenticação e módulo contratado já são aplicados por `#api/app.js`.
  async registerRoutes(app) {
    registrarRotasRecursos(app);
    registrarRotasServicos(app);
    registrarRotasExpediente(app);
    registrarRotasBloqueios(app);
    registrarRotasRegras(app);
    registrarRotasHorarios(app);
  },
};
