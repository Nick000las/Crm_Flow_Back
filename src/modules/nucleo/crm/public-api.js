/**
 * @file Fachada da API pública interna do CRM exposta a outros módulos via registro.
 */
import { lerSinaisDeOnboarding } from './adapters/crm-onboarding.repository.js';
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

/**
 * A API pública do CRM (C3 e C7, docs/bot/contratos.md): a única porta do CRM
 * para outro módulo. Fica em `Module.apiPublica` e quem usa a obtém por
 * `obterApiPublica('crm')` (`#core/registry/modules.js`), nunca por import.
 *
 * Toda função recebe o `Ator` (C2) e o tenant vem só dele; a exceção é
 * `podeReceberMarketing(tenantId, pessoaId)` e `sinaisDeOnboarding(tenantId)`
 * (os itens do guia, M3, lidos pelo core). As regras estão em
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
  sinaisDeOnboarding: lerSinaisDeOnboarding,
});
