/**
 * @file Fachada da API pública interna do CRM exposta a outros módulos via registro.
 */
import {
  adicionarTags,
  atualizarCamposPessoa,
  buscarPessoasParaVinculo,
  criarOportunidade,
  gerarLinkFormulario,
  identificarOuCriarPessoa,
  identificarPessoa,
  lerContextoPessoa,
  listarCatalogo,
  moverOportunidade,
  podeReceberMarketing,
  registrarAtividade,
  registrarOptOut,
  removerTags,
} from './services/api-publica.service.js';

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
  listarCatalogo,
  atualizarCamposPessoa,
  adicionarTags,
  removerTags,
  criarOportunidade,
  moverOportunidade,
  registrarAtividade,
  gerarLinkFormulario,
  podeReceberMarketing,
  registrarOptOut,
});
