/**
 * @file Registra o módulo `agenda` (S2-B01): recursos, serviços, expediente, bloqueios e a regra
 * de agendamento AG-06, mais o cálculo de horários livres. Do S2-B02: a API pública C14
 * (disponibilidade e reserva) e a fonte de eventos `agenda` do C1. Do S2-B04: a integração com o
 * Google Calendar (rotas autenticadas e o callback público do OAuth).
 */
import { AGENDA_FEATURES, MODULO_AGENDA } from './constants.js';
import { registrarRotasPublicasDoAgendamento } from './controllers/agendamento-publico.controller.js';
import { registrarRotasBloqueios } from './controllers/bloqueios.controller.js';
import { registrarRotasExpediente } from './controllers/expediente.controller.js';
import { registrarRotasHorarios } from './controllers/horarios.controller.js';
import { registrarRotasLinksDeAgendamento } from './controllers/links-de-agendamento.controller.js';
import { registrarRotasDaListaDeEspera } from './controllers/lista-de-espera.controller.js';
import { registrarRotasDoQuadro } from './controllers/quadro.controller.js';
import { registrarRotasRecursos } from './controllers/recursos.controller.js';
import { registrarRotasRegras } from './controllers/regras.controller.js';
import { registrarRotasReservas } from './controllers/reservas.controller.js';
import { registrarRotasServicos } from './controllers/servicos.controller.js';
import {
  registrarRotasDoGoogle,
  registrarRotasPublicasDoGoogle,
} from './google/controllers/google.controller.js';
import { apiPublicaDaAgenda } from './public-api.js';
import { fonteDeEventosDaAgenda } from './services/eventos-fonte.service.js';

/** @type {import('#core/types/module.js').Module} */
export const agendaModule = {
  key: MODULO_AGENDA,
  name: 'Agenda',
  featureFlags: Object.values(AGENDA_FEATURES),
  apiPublica: apiPublicaDaAgenda,
  fonteDeEventos: fonteDeEventosDaAgenda,
  // Autenticação e módulo contratado já são aplicados por `#api/app.js`.
  async registerRoutes(app) {
    registrarRotasRecursos(app);
    registrarRotasServicos(app);
    registrarRotasExpediente(app);
    registrarRotasBloqueios(app);
    registrarRotasRegras(app);
    registrarRotasHorarios(app);
    registrarRotasReservas(app);
    registrarRotasDoQuadro(app);
    registrarRotasDaListaDeEspera(app);
    registrarRotasLinksDeAgendamento(app);
    registrarRotasDoGoogle(app);
  },
  // Sem login, sob `/public` (S2-B04): o retorno do Google, autenticado pelo `state` assinado.
  // S3-B01: a página do link de autoagendamento, autenticada só pelo token do link.
  async registerPublicRoutes(app) {
    registrarRotasPublicasDoGoogle(app);
    registrarRotasPublicasDoAgendamento(app);
  },
};
