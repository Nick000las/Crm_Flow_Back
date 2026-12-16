/**
 * @file Fachada da API pública interna do CRM exposta a outros módulos via registro.
 */
import { podeExecutar } from './services/acoes.service.js';
import {
  adicionarTags,
  aplicarTagsPeloBot,
  atualizarCamposPessoa,
  buscarPessoasParaVinculo,
  criarOportunidade,
  gerarLinkFormulario,
  gravarCamposPeloBot,
  identificarOuCriarPessoa,
  identificarPessoa,
  lerContextoPessoa,
  lerSituacaoDosLinksFormulario,
  listarCamposColetaveis,
  listarCamposDaExtracao,
  listarCamposLegiveis,
  listarCatalogo,
  listarTagsDoBot,
  moverOportunidade,
  obterDestinoOportunidade,
  podeReceberMarketing,
  registrarAtividade,
  registrarOportunidadeDaAcao,
  registrarOptOut,
  registrarResumoDaConversa,
  removerTags,
  resumirOportunidadesAbertas,
} from './services/api-publica.service.js';
import { listarItensDoCatalogo } from './services/api-publica-catalogo.service.js';
import {
  abrirCardDeServico,
  atribuirResponsavel,
  criarTarefa,
  moverEtapaDaOportunidade,
  resolverMovimentoDeEtapa,
} from './services/api-publica-ferramentas.service.js';
import {
  etapasAbertasDaPessoa,
  listarEtapasDosFunis,
} from './services/api-publica-gatilhos.service.js';
import {
  criarOrcamentoRascunho,
  obterOrcamento,
} from './services/api-publica-orcamentos.service.js';
import {
  lerOrcamentoVigenteDaPessoa,
  marcarOrcamentoEnviado,
  montarOrcamentoPeloBot,
  prepararEnvioDoOrcamento,
  previaDoAceiteDoOrcamento,
  previaDoOrcamentoDoBot,
  registrarAceiteDoOrcamento,
} from './services/api-publica-orcamentos-do-bot.service.js';
import { pessoaVisivelParaOPapel } from './services/api-publica-visibilidade.service.js';
import { listarEventosDaPessoaNoCrm } from './services/historico-da-pessoa.service.js';
import {
  gravarScoreDoLead,
  lerScoreDoLead,
  lerScoresDosLeads,
  listarSinaisParaRecalculo,
} from './services/pontuacao-conversa.service.js';

/**
 * A API pública do CRM (C3 e C7, docs/bot/contratos.md): a única porta do CRM
 * para outro módulo. Fica em `Module.apiPublica` e quem usa a obtém por
 * `obterApiPublica('crm')` (`#core/registry/modules.js`), nunca por import.
 *
 * Toda função recebe o `Ator` (C2) e o tenant vem só dele; a exceção é
 * `podeReceberMarketing(tenantId, pessoaId)`. As regras estão em
 * `services/api-publica.service.js`.
 *
 * @type {import('#core/types/module.js').ApiPublica}
 */
export const apiPublicaDoCrm = Object.freeze({
  identificarPessoa,
  buscarPessoasParaVinculo,
  identificarOuCriarPessoa,
  lerContextoPessoa,
  listarCamposColetaveis,
  listarCamposLegiveis,
  listarCatalogo,
  // C3 (S2-AJ02): o catálogo estruturado por id (preço vigente, composição, prazo), para as
  // ferramentas do bot (S2-D04) e o orçamento. Dado do negócio: só a flag `crm.catalogo`.
  listarItensDoCatalogo,
  atualizarCamposPessoa,
  gravarCamposPeloBot,
  listarCamposDaExtracao,
  adicionarTags,
  removerTags,
  aplicarTagsPeloBot,
  listarTagsDoBot,
  criarOportunidade,
  moverOportunidade,
  obterDestinoOportunidade,
  registrarOportunidadeDaAcao,
  registrarAtividade,
  registrarResumoDaConversa,
  gerarLinkFormulario,
  lerSituacaoDosLinksFormulario,
  podeReceberMarketing,
  registrarOptOut,
  resumirOportunidadesAbertas,
  // C2: a pré-checagem do motor de ferramentas do bot (S2-A01, C13). Nunca lança.
  podeExecutar,
  // C3 v3: o que as ferramentas do bot usam (S2-A04 a S2-A06). Escritas do BOT, com o C2.
  resolverMovimentoDeEtapa,
  moverEtapaDaOportunidade,
  criarTarefa,
  atribuirResponsavel,
  abrirCardDeServico,
  // C15 v0 (S2-A09): gatilhos de etapa. Só metadado (funis, etapas, onde estão os negócios
  // abertos): recebem o tenant, como `podeReceberMarketing`.
  listarEtapasDosFunis,
  etapasAbertasDaPessoa,
  // C3 v3 (S2-D02): orçamento do negócio. Só rascunho e leitura; o bot usa na S2-D04.
  criarOrcamentoRascunho,
  obterOrcamento,
  // C3 v3 (S2-D04): orçamento pelo bot. Ler o vigente (dados mínimos), prever, montar o rascunho
  // (itens do catálogo por id; desconto acima do teto só com um DONO aprovando), preparar o envio
  // (PDF do S2-D03) e marcar como enviado. Ator BOT, C2 `orcamento.criar` e `orcamento.enviar`.
  lerOrcamentoVigenteDaPessoa,
  previaDoOrcamentoDoBot,
  montarOrcamentoPeloBot,
  prepararEnvioDoOrcamento,
  marcarOrcamentoEnviado,
  // C3 v3 (S2-D04): o aceite do cliente pela conversa. Passa o orçamento enviado a aceito e move o
  // negócio para a etapa do aceite do funil (configuração `crm.orcamentos.etapa_do_aceite`), com o
  // C2 `orcamento.aceitar` e, para mover, `oportunidade.mover` e a decisão 7.
  previaDoAceiteDoOrcamento,
  registrarAceiteDoOrcamento,
  // C3 v3 (S2-B08): a pessoa existe e o papel a enxerga? Recebe o tenant, como
  // `podeReceberMarketing`: só um booleano, para a agenda conferir antes de ler ou mudar reservas.
  pessoaVisivelParaOPapel,
  // E04: os eventos do CRM (atividades, orçamentos, formulários) na linha do tempo da pessoa.
  listarEventosDaPessoaNoCrm,
  // C3 v3 (S2-E06): pontuação do lead pela conversa. O atendimento calcula e grava; o CRM guarda
  // e entrega a nota, a faixa do tenant, a explicação e a tendência. Só informação.
  lerScoreDoLead,
  lerScoresDosLeads,
  gravarScoreDoLead,
  listarSinaisParaRecalculo,
});
