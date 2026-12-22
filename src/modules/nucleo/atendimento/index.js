/**
 * @file Definição e registro público do módulo de atendimento (rotas, webhooks, reconcile e anonimização).
 */
import { registrarArquivosEnviaveis } from './arquivos-enviaveis/registro.js';
import { registrarAssinatura } from './assinatura/registro.js';
import { CONFIGURACAO_DO_COMPORTAMENTO } from './bot/comportamento/configuracao.js';
import { registrarRotasDasPoliticas } from './bot/politicas/controllers/politicas.controller.js';
import { CONFIGURACAO_DAS_POLITICAS } from './bot/politicas/politicas.js';
import { registrarBot } from './bot/registro.js';
import { registrarCanais, registrarWebhooksDeCanais } from './canais/registro.js';
import { registrarConfiguracao } from './configuracao/registro.js';
import { registrarConhecimento } from './conhecimento/registro.js';
import { ATENDIMENTO_FEATURES, MODULO_ATENDIMENTO } from './constants.js';
import {
  registrarRotasAdminDeUsoIA,
  registrarRotasDeUsoIA,
} from './controllers/uso-ia.controller.js';
import { registrarCopiloto } from './copiloto/registro.js';
import { CONFIGURACAO_DOS_CUSTOS_DA_META } from './custos/configuracao.js';
import { registrarRotasDeCustos } from './custos/controllers/custos.controller.js';
import { registrarEnvio } from './envio/registro.js';
import { registrarEtiquetas } from './etiquetas/registro.js';
import { fonteDeEventosDoAtendimento } from './eventos/services/eventos-fonte.service.js';
import { registrarExportacaoDoTitular } from './exportacao-do-titular/registro.js';
import { registrarExpurgo } from './expurgo/registro.js';
import { CONFIGURACOES_DO_MOTOR } from './ferramentas/configuracoes.js';
import { registrarFerramentas } from './ferramentas/registro.js';
import { registrarFormulariosDaConversa } from './formularios/registro.js';
import { CONFIGURACAO_DOS_GATILHOS } from './gatilhos-de-etapa/gatilhos.js';
import { registrarGatilhosDeEtapa } from './gatilhos-de-etapa/registro.js';
import { registrarHistoricoDaPessoa } from './historico-da-pessoa/registro.js';
import { registrarInbox, registrarTempoRealDoInbox } from './inbox/registro.js';
import { registrarLembretes } from './lembretes/registro.js';
import { registrarListaDeEspera } from './lista-de-espera/registro.js';
import { registrarMetricas } from './metricas/registro.js';
import { registrarModeracao } from './moderacao/registro.js';
import { registrarNotasInternas } from './notas-internas/registro.js';
import { CONFIGURACAO_DA_PESQUISA } from './pesquisa-de-satisfacao/configuracao.js';
import { registrarPesquisaDeSatisfacao } from './pesquisa-de-satisfacao/registro.js';
import { CONFIGURACAO_DA_PONTUACAO } from './pontuacao/configuracao.js';
import { registrarPontuacao } from './pontuacao/registro.js';
import { apiPublicaDoAtendimento } from './public-api.js';
import { registrarQualidade } from './qualidade/registro.js';
import { registrarRespostasRapidas } from './respostas-rapidas/registro.js';
import { registrarRoteamento } from './roteamento/registro.js';
import { registrarRotinas } from './rotinas/registro.js';
import { anonimizarTitular } from './services/anonimizacao.service.js';
import { autorizarArquivo } from './services/arquivos.service.js';
import { reconciliarTenant } from './services/reconcile.service.js';
import { registrarSla } from './sla/registro.js';
import { registrarTemplates } from './templates/registro.js';
import { registrarTestesDoBot } from './testes-do-bot/registro.js';
import { registrarTransbordo } from './transbordo/registro.js';

/**
 * Atendimento (S0-09): conversas e mensagens do canal WhatsApp. Tem as tabelas
 * (0070 a 0072), as flags, a reconciliação, o gancho de leitura da mídia (C5,
 * B5) e o webhook do WhatsApp (C8, B6), que só enfileira: o processamento é
 * do `src/workers/atendimento.worker.js`. O uso de IA (C6, B7, migration 0073)
 * tem a medição, o teto mensal e as rotas de gestão e de MASTER. A
 * anonimização do titular (C4, B8) é o gancho `anonimizarTitular`.
 * A conversa publica os eventos dela no outbox do C1 (S2-E01, `fonteDeEventos`).
 *
 * As rotas de cada pasta entram pelo `registro.js` dela. O uso de IA e os ganchos
 * (`reconciliar`, `autorizarArquivo`, `anonimizarTitular`) são código da raiz do
 * módulo, sem pasta dona: continuam importados direto aqui.
 *
 * @type {import('#core/types/module.js').Module}
 */
export const atendimentoModule = {
  key: MODULO_ATENDIMENTO,
  name: 'Atendimento',
  featureFlags: Object.values(ATENDIMENTO_FEATURES),
  // Configuração por tenant (S2-A18): modo observação (S2-A08), teto de desconto (S2-A10) e
  // políticas do bot (S2-AJ05: fechamento de turno e regra geográfica).
  configuracoes: [
    ...CONFIGURACOES_DO_MOTOR,
    CONFIGURACAO_DAS_POLITICAS,
    // S2-A09 (C15 v0): parar o bot e rotina preferida por etapa do funil.
    CONFIGURACAO_DOS_GATILHOS,
    // S2-E06: pesos e faixas da pontuação do lead pela conversa (padrão por segmento).
    CONFIGURACAO_DA_PONTUACAO,
    // S2-H03: valor por mensagem de template da Meta, informado pelo dono (vazio por padrão).
    CONFIGURACAO_DOS_CUSTOS_DA_META,
    // S2-F04: pesquisa de satisfação após o atendimento (opt-in, desligada por padrão).
    CONFIGURACAO_DA_PESQUISA,
    // S2-G09: irritação vira transbordo, resposta citada, dividir resposta longa e "ainda está
    // aí?" (tudo desligado por padrão).
    CONFIGURACAO_DO_COMPORTAMENTO,
  ],
  reconciliar: reconciliarTenant,
  // S2-F01: o que o módulo `automacoes` chama (templates aprovados e o envio automático).
  apiPublica: apiPublicaDoAtendimento,
  // O outbox `atendimento_event` (S2-E01), lido pelos consumidores de `#core/eventos` (C1).
  fonteDeEventos: fonteDeEventosDoAtendimento,
  // Quem lê a mídia da conversa (`#core/armazenamento`, `urlAssinada`).
  autorizarArquivo,
  // C4 (B8): apaga conteúdo, mídia e identificação do contato da pessoa
  // anonimizada no CRM, chamado pelo job do core (`#core/anonimizacao`).
  anonimizarTitular,
  // Autenticação e módulo contratado já são aplicados por `#api/app.js` a todo
  // módulo, antes destas rotas. O cadastro de canais é DONO/MASTER e exige a
  // flag `atendimento.canal_whatsapp`; o uso de IA, a `atendimento.ia`. O
  // socket `/atendimento` (C12) faz a própria checagem na conexão.
  async registerRoutes(app) {
    registrarTempoRealDoInbox(app);
    registrarCanais(app);
    registrarRotasDeUsoIA(app);
    registrarRotasDeCustos(app);
    registrarInbox(app);
    registrarEtiquetas(app);
    registrarTemplates(app);
    registrarConfiguracao(app);
    registrarConhecimento(app);
    registrarEnvio(app);
    registrarArquivosEnviaveis(app);
    registrarFormulariosDaConversa(app);
    registrarLembretes(app);
    registrarListaDeEspera(app);
    registrarBot(app);
    registrarCopiloto(app);
    registrarTransbordo(app);
    registrarFerramentas(app);
    registrarRotasDasPoliticas(app);
    registrarRotinas(app);
    registrarGatilhosDeEtapa(app);
    registrarPontuacao(app);
    registrarTestesDoBot(app);
    registrarHistoricoDaPessoa(app);
    registrarExportacaoDoTitular(app);
    registrarMetricas(app);
    registrarPesquisaDeSatisfacao(app);
    registrarRespostasRapidas(app);
    registrarNotasInternas(app);
    registrarModeracao(app);
    registrarAssinatura(app);
    // S3-C01 a S3-C03: filas, presença, limite e a chave do roteamento por carteira.
    registrarRoteamento(app);
    // S3-C04 e S3-C05: prazo de primeira resposta e reencaminhamento.
    registrarSla(app);
    registrarQualidade(app);
    // S3-F03: expurgo (anonimização) das conversas antigas, desligado por padrão.
    registrarExpurgo(app);
  },
  // Rotas da equipe da plataforma (MASTER), sob `/admin`: uso de IA e teto.
  async registerAdminRoutes(app) {
    registrarRotasAdminDeUsoIA(app);
  },
  // Sem login: a Meta se prova pela assinatura (`/webhooks/atendimento/whatsapp`).
  async registerWebhooks(app) {
    registrarWebhooksDeCanais(app);
  },
};
