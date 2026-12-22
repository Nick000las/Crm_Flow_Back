/**
 * @file O que a API pública do CRM (C3 v3) entrega ao roteamento do atendimento (S3-C01, TRA-08):
 * quem é o responsável do cliente (a carteira). Só metadado: o id de um usuário e de onde ele veio,
 * nenhum dado da pessoa. Recebe o tenant, como `podeReceberMarketing`.
 * @layer service
 */
import { moduloAtivo } from '#core/tenant/module-access.js';

import { lerResponsaveisDaPessoa } from '../adapters/crm-carteira.repository.js';
import { MODULO_CRM } from '../constants/acesso.js';
import { idDaPessoaSchema } from '../schemas/api-publica.schema.js';
import { validar } from './api-publica.service.js';

/** De onde veio o responsável. */
export const ORIGENS_DA_CARTEIRA = Object.freeze({
  /** O dono do negócio aberto mais recente da pessoa. */
  NEGOCIO: 'negocio',
  /** O responsável da pessoa (sem negócio aberto com dono). */
  PESSOA: 'pessoa',
});

/**
 * O responsável do cliente no CRM: o dono do negócio aberto mais recente (não arquivado, fora da
 * lixeira) e, sem ele, o responsável da pessoa. Pessoa inexistente, na lixeira, anonimizada, de
 * outro tenant ou sem responsável, ou CRM não contratado: `null`. Não confere se o usuário está
 * ativo nem o papel: quem chama decide se ele pode receber.
 *
 * @param {string} tenantId
 * @param {string} pessoaId
 * @returns {Promise<{ usuarioId: string, origem: 'negocio' | 'pessoa' } | null>}
 */
export async function responsavelDaCarteira(tenantId, pessoaId) {
  const id = validar(idDaPessoaSchema, pessoaId);

  if (!(await moduloAtivo(tenantId, MODULO_CRM))) {
    return null;
  }

  const { donoDoNegocioId, responsavelDaPessoaId } = await lerResponsaveisDaPessoa(tenantId, id);

  if (donoDoNegocioId) {
    return { usuarioId: donoDoNegocioId, origem: ORIGENS_DA_CARTEIRA.NEGOCIO };
  }

  return responsavelDaPessoaId
    ? { usuarioId: responsavelDaPessoaId, origem: ORIGENS_DA_CARTEIRA.PESSOA }
    : null;
}
