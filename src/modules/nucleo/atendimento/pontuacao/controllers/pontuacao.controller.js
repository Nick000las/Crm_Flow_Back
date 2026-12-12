/**
 * @file Controller HTTP da configuração da pontuação do lead (S2-E06): a tela "O que mais conta"
 * em Atendimento → Configurações (pesos, faixas, liga/desliga e a prévia do efeito).
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import { sendSuccess } from '#shared/http/response.js';

import { PAPEIS_DA_PONTUACAO } from '../constants.js';
import {
  previaDaPontuacaoBodySchema,
  salvarPontuacaoBodySchema,
} from '../schemas/pontuacao.schema.js';
import {
  obterConfiguracaoDaPontuacao,
  preverConfiguracaoDaPontuacao,
  salvarConfiguracaoDaPontuacao,
} from '../services/pontuacao.service.js';

const ROTA = '/atendimento/configuracoes/pontuacao';

/**
 * CONTROLLER (papel conferido antes da flag `atendimento.ia`):
 *
 * - `GET ${ROTA}` (DONO e OPERADOR): pesos, faixas, liga/desliga, versão, catálogo dos sinais e o
 *   padrão do segmento.
 * - `PUT ${ROTA}` (só DONO) `{ ativo, pesos, faixas, versaoAtual? }`: grava versão nova e recalcula
 *   as notas existentes em segundo plano.
 * - `POST ${ROTA}/previa` (só DONO): `{ ativo?, pesos, faixas }` → quantas pessoas ficam em cada
 *   faixa hoje e com a mudança. Não grava.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDaPontuacao(app) {
  const leitura = {
    preHandler: [requireRole([...PAPEIS_DA_PONTUACAO.LER]), exigirFeature(ATENDIMENTO_FEATURES.IA)],
  };
  const escrita = {
    preHandler: [
      requireRole([...PAPEIS_DA_PONTUACAO.GRAVAR]),
      exigirFeature(ATENDIMENTO_FEATURES.IA),
    ],
  };

  app.get(ROTA, leitura, async (req, reply) => {
    reply.header('Cache-Control', 'no-store');

    return sendSuccess(reply, await obterConfiguracaoDaPontuacao(req.tenantContext.tenantId));
  });

  app.put(ROTA, escrita, async (req, reply) => {
    const { versaoAtual, ...corpo } = salvarPontuacaoBodySchema.parse(req.body);
    const { tenantId, userId, role } = req.tenantContext;
    const salvo = await salvarConfiguracaoDaPontuacao(
      { tenantId, usuarioId: userId, papel: role, origem: 'usuario' },
      { ...corpo, versaoAtual },
    );

    // Só a versão: os pesos são configuração do negócio do cliente.
    req.log.info({ versao: salvo.versao }, 'Pontuação da conversa salva');

    return sendSuccess(reply, salvo);
  });

  app.post(`${ROTA}/previa`, escrita, async (req, reply) => {
    const corpo = previaDaPontuacaoBodySchema.parse(req.body);

    reply.header('Cache-Control', 'no-store');

    return sendSuccess(
      reply,
      await preverConfiguracaoDaPontuacao(req.tenantContext.tenantId, corpo),
    );
  });
}
