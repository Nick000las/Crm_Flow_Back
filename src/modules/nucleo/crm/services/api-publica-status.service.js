/**
 * @file O status público do pedido ou serviço que o CRM entrega ao bot (S3-D05, CRM-09). Recebe o
 * tenant, como `responsavelDaCarteira`, e devolve só o texto que o dono escreveu para a etapa.
 * @layer service
 */
import { moduloAtivo } from '#core/tenant/module-access.js';

import { buscarPessoasPorChaveDeTelefone } from '../adapters/crm-api-publica.repository.js';
import { lerTextosDosNegociosAbertos } from '../adapters/crm-status-publico.repository.js';
import { MODULO_CRM } from '../constants/acesso.js';
import { SITUACOES_DO_STATUS_PUBLICO as SITUACOES } from '../constants/api-publica.js';
import { idDaPessoaSchema } from '../schemas/api-publica.schema.js';
import { validar } from './api-publica.service.js';
import { chaveTelefone, normalizarTelefone } from './tipos-campo.service.js';

const sem = (situacao) => ({ situacao, texto: null });

/**
 * Regras:
 *
 * - só a pessoa da conversa: o telefone de quem escreveu tem de ser o telefone dela no CRM. Outro
 *   telefone (ou nenhum), lixeira, anonimizada, outro tenant ou CRM não contratado: `sem_negocio`;
 * - conta todo negócio aberto (não arquivado, fora da lixeira), de qualquer funil;
 * - `informado` só quando TODOS têm texto e é o mesmo texto. Um só sem texto: `sem_texto`. Vários
 *   que não dão a mesma resposta: `varios_negocios` (não há como decidir sem dado interno).
 *
 * @param {string} tenantId
 * @param {{ pessoaId: string, telefone: string | null }} pedido
 * @returns {Promise<{ situacao: string, texto: string | null }>}
 */
export async function statusPublicoDaPessoa(tenantId, { pessoaId, telefone }) {
  const id = validar(idDaPessoaSchema, pessoaId);
  const normalizado = telefone ? normalizarTelefone(telefone) : null;

  if (!normalizado || !(await moduloAtivo(tenantId, MODULO_CRM))) {
    return sem(SITUACOES.SEM_NEGOCIO);
  }

  const donos = await buscarPessoasPorChaveDeTelefone(
    tenantId,
    /** @type {string} */ (chaveTelefone(normalizado)),
  );

  if (!donos.includes(id)) {
    return sem(SITUACOES.SEM_NEGOCIO);
  }

  const textos = (await lerTextosDosNegociosAbertos(tenantId, id)).map((linha) =>
    String(linha.texto ?? '').trim(),
  );

  if (textos.length === 0) {
    return sem(SITUACOES.SEM_NEGOCIO);
  }

  const [primeiro] = textos;

  if (textos.every((texto) => texto && texto === primeiro)) {
    return { situacao: SITUACOES.INFORMADO, texto: primeiro };
  }

  return sem(textos.length > 1 ? SITUACOES.VARIOS_NEGOCIOS : SITUACOES.SEM_TEXTO);
}
