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
});
