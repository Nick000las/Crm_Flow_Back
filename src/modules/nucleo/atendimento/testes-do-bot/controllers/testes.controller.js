/**
 * @file Controller HTTP dos testes do bot (S2-A16): casos, estimativa de custo, execução e
 * publicação. Só o DONO, com a flag `atendimento.ia` (papel conferido antes da flag).
 */
import { requireRole } from '#core/auth/rbac.js';
import { exigirFeature } from '#core/tenant/feature-flags.js';
import { ATENDIMENTO_FEATURES } from '#modules/nucleo/atendimento/constants.js';
import { HTTP_STATUS } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import { PAPEIS_DOS_TESTES, TIPOS_DE_EXECUCAO, URL_BASE_DOS_TESTES } from '../constants.js';
import {
  ativoSchema,
  avaliacaoSchema,
  casoDeOuroParamSchema,
  casoParamSchema,
  casoSchema,
  desligarOuroSchema,
  editarCasoSchema,
  execucaoParamSchema,
  executarSchema,
  numeroDeTesteSchema,
  publicarSchema,
} from '../schemas/testes.schema.js';
import { listarAvaliacoes, registrarAvaliacao } from '../services/avaliacoes.service.js';
import {
  apagarCasoDoTenant,
  criarCaso,
  definirAtivo,
  editarCaso,
  listarCasos,
  obterCaso,
} from '../services/casos.service.js';
import { definirCasoDeOuro, listarCasosDeOuro } from '../services/casos-de-ouro.service.js';
import { conferirTenant, exigirConferenciaLimpa } from '../services/conferencia.service.js';
import {
  estimarExecucao,
  iniciarExecucao,
  lerSituacaoDosTestes,
  obterExecucao,
  publicar,
} from '../services/execucao.service.js';
import {
  definirNumeroDeTeste,
  listarRespostasDoWhatsappDeTeste,
  obterNumeroDeTeste,
  removerNumeroDeTeste,
} from '../services/whatsapp-de-teste.service.js';

/**
 * CONTROLLER (base `/atendimento/configuracao/testes-do-bot`):
 *
 * - `GET /conferencia` a conferência da configuração (S2-AJ10, "verificar agora")
 * - `GET /casos`, `POST /casos` (201), `GET|PUT|DELETE /casos/:id`, `PUT /casos/:id/ativo`
 * - `GET /` a situação (última execução, histórico, publicações), `GET /estimativa` o aviso de custo
 * - `POST /execucoes` roda os casos em segundo plano (`confirmaCusto: true`), `GET /execucoes/:id`
 * - `GET|PUT|DELETE /whatsapp-de-teste` o número de teste do dono, `GET /whatsapp-de-teste/respostas`
 *   as respostas do bot nele para o 👍/👎 (S2-A17)
 * - `POST /publicacoes` publica em cima de uma execução (`confirmarReprovados` se reprovou)
 * - `GET /casos-de-ouro`, `PUT /casos-de-ouro/:id/ativo` (desligar pede `confirmaDesligar`)
 * - `GET /avaliacoes` o resumo 👍/👎 e os mais recentes, `POST /avaliacoes` registra uma avaliação
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasDosTestes(app) {
  const doDono = {
    preHandler: [requireRole([...PAPEIS_DOS_TESTES]), exigirFeature(ATENDIMENTO_FEATURES.IA)],
  };
  const base = URL_BASE_DOS_TESTES;

  app.get(base, doDono, async (req, reply) =>
    sendSuccess(reply, await lerSituacaoDosTestes(req.tenantContext.tenantId)),
  );

  app.get(`${base}/estimativa`, doDono, async (req, reply) =>
    sendSuccess(reply, await estimarExecucao(req.tenantContext.tenantId)),
  );

  app.get(`${base}/conferencia`, doDono, async (req, reply) =>
    sendSuccess(reply, await conferirTenant(req.tenantContext.tenantId)),
  );

  app.get(`${base}/casos`, doDono, async (req, reply) =>
    sendSuccess(reply, await listarCasos(req.tenantContext.tenantId)),
  );

  app.post(`${base}/casos`, doDono, async (req, reply) => {
    const { tenantId, userId } = req.tenantContext;
    const conteudo = casoSchema.parse(req.body);

    return sendSuccess(
      reply,
      await criarCaso(tenantId, { conteudo, usuarioId: userId }),
      HTTP_STATUS.CREATED,
    );
  });

  app.get(`${base}/casos/:id`, doDono, async (req, reply) => {
    const { id } = casoParamSchema.parse(req.params);

    return sendSuccess(reply, await obterCaso(req.tenantContext.tenantId, id));
  });

  app.put(`${base}/casos/:id`, doDono, async (req, reply) => {
    const { tenantId, userId } = req.tenantContext;
    const { id } = casoParamSchema.parse(req.params);
    const { versao, ...conteudo } = editarCasoSchema.parse(req.body);

    return sendSuccess(
      reply,
      await editarCaso(tenantId, id, { conteudo, versao, usuarioId: userId }),
    );
  });

  app.put(`${base}/casos/:id/ativo`, doDono, async (req, reply) => {
    const { tenantId, userId } = req.tenantContext;
    const { id } = casoParamSchema.parse(req.params);
    const { ativo } = ativoSchema.parse(req.body);

    return sendSuccess(reply, await definirAtivo(tenantId, id, ativo, userId));
  });

  app.delete(`${base}/casos/:id`, doDono, async (req, reply) => {
    const { id } = casoParamSchema.parse(req.params);

    return sendSuccess(reply, await apagarCasoDoTenant(req.tenantContext.tenantId, id));
  });

  app.post(`${base}/execucoes`, doDono, async (req, reply) => {
    const { tenantId, userId } = req.tenantContext;
    const { tipo } = executarSchema.parse(req.body);

    // S2-AJ10: publicar com bloqueio não gasta IA: a conferência vem antes dos casos.
    if (tipo === TIPOS_DE_EXECUCAO.PUBLICACAO) {
      exigirConferenciaLimpa(await conferirTenant(tenantId), { confirmarAvisos: true });
    }

    // Roda em segundo plano: responde com a execução `executando` e a tela acompanha.
    const { execucao } = await iniciarExecucao(tenantId, { usuarioId: userId, tipo });

    return sendSuccess(reply, execucao);
  });

  app.get(`${base}/execucoes/:id`, doDono, async (req, reply) => {
    const { id } = execucaoParamSchema.parse(req.params);

    return sendSuccess(reply, await obterExecucao(req.tenantContext.tenantId, id));
  });

  app.get(`${base}/casos-de-ouro`, doDono, async (req, reply) =>
    sendSuccess(reply, await listarCasosDeOuro(req.tenantContext.tenantId)),
  );

  app.put(`${base}/casos-de-ouro/:id/ativo`, doDono, async (req, reply) => {
    const { tenantId, userId } = req.tenantContext;
    const { id } = casoDeOuroParamSchema.parse(req.params);
    const { ativo, confirmaDesligar } = desligarOuroSchema.parse(req.body);

    return sendSuccess(
      reply,
      await definirCasoDeOuro(tenantId, id, { ativo, confirmaDesligar }, userId),
    );
  });

  app.get(`${base}/avaliacoes`, doDono, async (req, reply) =>
    sendSuccess(reply, await listarAvaliacoes(req.tenantContext.tenantId)),
  );

  app.post(`${base}/avaliacoes`, doDono, async (req, reply) => {
    const { tenantId, userId } = req.tenantContext;
    const dados = avaliacaoSchema.parse(req.body);

    return sendSuccess(
      reply,
      await registrarAvaliacao(tenantId, { usuarioId: userId }, dados),
      HTTP_STATUS.CREATED,
    );
  });

  app.get(`${base}/whatsapp-de-teste`, doDono, async (req, reply) =>
    sendSuccess(reply, await obterNumeroDeTeste(req.tenantContext.tenantId)),
  );

  app.put(`${base}/whatsapp-de-teste`, doDono, async (req, reply) => {
    const { tenantId, userId } = req.tenantContext;
    const { numero } = numeroDeTesteSchema.parse(req.body);

    return sendSuccess(reply, await definirNumeroDeTeste(tenantId, { usuarioId: userId }, numero));
  });

  app.delete(`${base}/whatsapp-de-teste`, doDono, async (req, reply) =>
    sendSuccess(reply, await removerNumeroDeTeste(req.tenantContext.tenantId)),
  );

  app.get(`${base}/whatsapp-de-teste/respostas`, doDono, async (req, reply) =>
    sendSuccess(reply, await listarRespostasDoWhatsappDeTeste(req.tenantContext.tenantId)),
  );

  app.post(`${base}/publicacoes`, doDono, async (req, reply) => {
    const { tenantId, userId } = req.tenantContext;
    const dados = publicarSchema.parse(req.body);

    return sendSuccess(
      reply,
      await publicar(tenantId, { usuarioId: userId }, dados),
      HTTP_STATUS.CREATED,
    );
  });
}
