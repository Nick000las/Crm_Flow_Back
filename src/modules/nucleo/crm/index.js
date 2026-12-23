/**
 * @file Registra e expõe as integrações de CRM definidas nesta pasta, preservando o contrato
 * público do módulo.
 */
import { CRM_FEATURES, MODULO_CRM } from './constants.js';
import { registrarRotasAssistente } from './controllers/assistente.controller.js';
import { registrarRotasAtividades } from './controllers/atividades.controller.js';
import { registrarRotasCatalogo } from './controllers/catalogo.controller.js';
import { registrarRotasCnpj } from './controllers/cnpj.controller.js';
import { registrarRotasConfiguracoes } from './controllers/configuracoes.controller.js';
import { registrarRotasDestinoOportunidade } from './controllers/destino-oportunidade.controller.js';
import { registrarRotasDistribuicao } from './controllers/distribuicao.controller.js';
import { registrarRotasDuplicidade } from './controllers/duplicidade.controller.js';
import { registrarRotasDefinicoes } from './controllers/field-definitions.controller.js';
import { registrarRotasViews } from './controllers/filter-views.controller.js';
import { registrarRotasForecast } from './controllers/forecast.controller.js';
import { registrarRotasPublicasFormularios } from './controllers/formulario-publico.controller.js';
import { registrarRotasFormularios } from './controllers/formularios.controller.js';
import { registrarRotasImportExport } from './controllers/import-export.controller.js';
import { registrarRotasInatividade } from './controllers/inatividade.controller.js';
import { registrarRotasLayout } from './controllers/layout.controller.js';
import { registrarRotasLeads } from './controllers/leads.controller.js';
import { registrarRotasLgpd } from './controllers/lgpd.controller.js';
import { registrarRotasListas } from './controllers/listas.controller.js';
import { registrarRotasOportunidades } from './controllers/oportunidades.controller.js';
import { registrarRotasOrcamentos } from './controllers/orcamentos.controller.js';
import { registrarRotasPermissoes } from './controllers/permissoes.controller.js';
import { registrarRotasPipelines } from './controllers/pipelines.controller.js';
import { registrarRotasPontuacaoDaConversa } from './controllers/pontuacao-conversa.controller.js';
import { registrarRotasRegras } from './controllers/regras.controller.js';
import { registrarRotasScore } from './controllers/score.controller.js';
import { registrarRotasUsuarios } from './controllers/usuarios.controller.js';
import { exigirVisibilidade } from './controllers/visibilidade.hook.js';
import { apiPublicaDoCrm } from './public-api.js';
import { CONFIGURACOES_DO_CRM } from './schemas/configuracoes-tenant.schema.js';
import { aoCriarTenantNoCrm, aoLigarFeaturesDoCrm } from './services/assistente.service.js';
import { fonteDeEventosDoCrm } from './services/eventos-fonte.service.js';
import { provedorDePessoa } from './services/pessoa-entidade.service.js';
import { provedorComercial, provedorDeOportunidade } from './services/quadro-comercial.service.js';
import { registrarConsumidorDoQuadro } from './services/quadro-eventos.service.js';
import { reconciliarTenant } from './services/reconcile.service.js';

/** @type {import('#core/types/module.js').Module} */
export const crmModule = {
  key: MODULO_CRM,
  name: 'CRM de Vendas',
  featureFlags: Object.values(CRM_FEATURES),
  reconciliar: reconciliarTenant,
  // Só empresa nova: o Assistente nasce podendo ler leads.
  aoCriarTenant: aoCriarTenantNoCrm,
  // Ligar `crm.forecast` liga os campos de que o forecast precisa (FC1);
  // ligar `crm.assistente` cria o usuário técnico do Assistente (C2).
  aoLigarFeatures: aoLigarFeaturesDoCrm,
  entidades: [provedorDePessoa, provedorDeOportunidade],
  quadros: [provedorComercial],
  // O outbox `crm_event`, lido pelos consumidores de `#core/eventos` (C1).
  fonteDeEventos: fonteDeEventosDoCrm,
  // A porta do CRM para o atendimento (C3), por `obterApiPublica('crm')`.
  apiPublica: apiPublicaDoCrm,
  // Chaves de configuração por tenant (S2-A18), lidas e gravadas por
  // `#core/configuracao-tenant`: limite de funis e modelos de funil.
  configuracoes: CONFIGURACOES_DO_CRM,
  // Sem login, sob `/public`: a página do link de formulário (FM3). Cada rota
  // descobre o tenant pelo token e confere módulo e flag.
  registerPublicRoutes(app) {
    registrarRotasPublicasFormularios(app);
  },
  // Autenticação e módulo contratado já são aplicados por `#api/app.js`
  // a todo módulo, antes destas rotas.
  async registerRoutes(app) {
    // O tempo real do quadro consome o outbox pelo cursor `quadro` (B1). O
    // despacho roda no servidor HTTP, então o consumidor nasce aqui.
    registrarConsumidorDoQuadro();
    // Antes das rotas: hook só vale para as registradas depois dele.
    app.addHook('preHandler', exigirVisibilidade);
    registrarRotasLeads(app);
    registrarRotasDefinicoes(app);
    registrarRotasViews(app);
    registrarRotasUsuarios(app);
    registrarRotasConfiguracoes(app);
    registrarRotasListas(app);
    registrarRotasPipelines(app);
    registrarRotasOportunidades(app);
    registrarRotasOrcamentos(app);
    registrarRotasLayout(app);
    registrarRotasAtividades(app);
    registrarRotasDuplicidade(app);
    registrarRotasRegras(app);
    registrarRotasInatividade(app);
    registrarRotasCnpj(app);
    registrarRotasDistribuicao(app);
    registrarRotasPermissoes(app);
    registrarRotasScore(app);
    registrarRotasPontuacaoDaConversa(app);
    registrarRotasLgpd(app);
    registrarRotasFormularios(app);
    registrarRotasForecast(app);
    registrarRotasAssistente(app);
    registrarRotasDestinoOportunidade(app);
    registrarRotasCatalogo(app);
    await registrarRotasImportExport(app);
  },
};
