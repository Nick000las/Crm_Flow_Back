/**
 * @file O que a API pública do CRM (C3 v3) entrega de orçamento ao atendimento (S2-D02): montar
 * um rascunho e ler um orçamento, para a ferramenta do bot da onda seguinte (S2-D04). Só leitura
 * e rascunho: enviar, aceitar e passar do teto ficam com as pessoas. Reaproveita o
 * `orcamentos.service.js` (mesma conta, mesmo teto, mesmo histórico e evento), com o papel e o
 * usuário do ator; o tenant vem só do ator.
 * @layer service
 */
import { garantirFeature } from '#core/tenant/feature-flags.js';
import { ROLES } from '#shared/constants/index.js';

import { ACOES_CRM, CRM_FEATURES, LIMITES_ORCAMENTO } from '../constants.js';
import { idDaOportunidadeSchema } from '../schemas/api-publica.schema.js';
import { idDoOrcamentoSchema, rascunhoDaApiSchema } from '../schemas/orcamentos.schema.js';
import { exigir } from './acoes.service.js';
import { validar, validarAtor } from './api-publica.service.js';
import { somarDias } from './orcamento-calculo.service.js';
import {
  criarOrcamento,
  hojeDoTenant,
  obterOrcamento as obterDoBanco,
} from './orcamentos.service.js';
import { garantirOportunidadeVisivel } from './visibilidade-pipeline.service.js';

/**
 * Monta um orçamento em RASCUNHO no negócio. Exige a ação `orcamento.criar` (C2: o BOT nasce sem
 * ela) e a flag `crm.orcamentos`. O desconto passa pelo teto do tenant sem exceção possível
 * (`desconto_acima_do_teto`, 400). Sem `validade`, hoje + 15 dias. Negócio oculto ao papel do
 * ator, na lixeira ou de outro tenant: 404; arquivado: 409.
 *
 * @param {import('#core/types/module.js').Ator} ator
 * @param {string} oportunidadeId
 * @param {unknown} entrada  `{ itens, descontoGeralPercentual?, validade?, observacoes? }`
 */
export async function criarOrcamentoRascunho(ator, oportunidadeId, entrada) {
  const valido = await validarAtor(ator);
  const dealId = validar(idDaOportunidadeSchema, oportunidadeId);
  const dados = validar(rascunhoDaApiSchema, entrada);

  await garantirFeature(valido.tenantId, CRM_FEATURES.ORCAMENTOS);
  await exigir(valido, ACOES_CRM.ORCAMENTO_CRIAR);
  await garantirOportunidadeVisivel(valido.tenantId, dealId, valido.papel);

  const validade =
    dados.validade ??
    somarDias(await hojeDoTenant(valido.tenantId), LIMITES_ORCAMENTO.VALIDADE_PADRAO_DIAS);

  return criarOrcamento(
    valido.tenantId,
    dealId,
    { ...dados, validade, excederTeto: false },
    { usuarioId: valido.usuarioId, papel: valido.papel },
  );
}

/**
 * Um orçamento pelo id, no mesmo formato da tela (situação efetiva, com `expirado`, totais
 * calculados no back e itens). O BOT precisa de `pessoa.ler` (C2). Negócio oculto ao papel do
 * ator ou orçamento de outro tenant: 404.
 *
 * @param {import('#core/types/module.js').Ator} ator
 * @param {string} orcamentoId
 */
export async function obterOrcamento(ator, orcamentoId) {
  const valido = await validarAtor(ator);
  const id = validar(idDoOrcamentoSchema, orcamentoId);

  await garantirFeature(valido.tenantId, CRM_FEATURES.ORCAMENTOS);

  if (valido.papel === ROLES.BOT) {
    await exigir(valido, ACOES_CRM.PESSOA_LER);
  }

  const orcamento = await obterDoBanco(valido.tenantId, { orcamentoId: id });

  await garantirOportunidadeVisivel(valido.tenantId, orcamento.oportunidadeId, valido.papel);

  return orcamento;
}
