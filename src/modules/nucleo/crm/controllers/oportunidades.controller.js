/**
 * @file CONTROLLER: aba Oportunidades da ficha (M2.5, F6). HTTP fino. O papel do token vai pro
 * service: campo oculto não sai, e campo "só ver" no payload é 403.
 */
import { HTTP_STATUS } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import { leadIdParamSchema } from '../schemas/leads.schema.js';
import { listarOportunidadesDaListaQuerySchema } from '../schemas/lista-oportunidades.schema.js';
import {
  criarOportunidadeBodySchema,
  editarOportunidadeBodySchema,
  listarOportunidadesQuerySchema,
  moverFunilBodySchema,
  mudarStatusBodySchema,
  oportunidadeParamSchema,
} from '../schemas/oportunidades.schema.js';
import { listarOportunidades } from '../services/lista-oportunidades.service.js';
import {
  criarOportunidade,
  definirArquivamentoDaOportunidade,
  definirLixeiraDaOportunidade,
  editarOportunidade,
  listarOportunidadesDaPessoa,
  moverOportunidadeParaOutroFunil,
  mudarStatusDaOportunidade,
} from '../services/oportunidades.service.js';
import { buscarPainelDaOportunidade } from '../services/painel-oportunidade.service.js';
import { resumirPessoaParaConversa } from '../services/resumo-para-conversa.service.js';

/**
 * CONTROLLER: aba Oportunidades da ficha (M2.5, F6). HTTP fino. O papel do token
 * vai pro service: campo oculto não sai, e campo "só ver" no payload é 403.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasOportunidades(app) {
  // S2-012: a lista de oportunidades (Negócios › Lista). Funil oculto, campo oculto e arquivadas
  // seguem as regras do quadro; ver `lista-oportunidades.service.js`.
  app.get('/crm/oportunidades', async (req, reply) => {
    const { tenantId, role } = req.tenantContext;
    const consulta = listarOportunidadesDaListaQuerySchema.parse(req.query);

    return sendSuccess(reply, await listarOportunidades(tenantId, consulta, { papel: role }));
  });

  // S2-013: o painel do negócio. Funil oculto, lixeira e outro tenant são 404 (hook de visibilidade).
  app.get('/crm/oportunidades/:id', async (req, reply) => {
    const { tenantId, role } = req.tenantContext;
    const { id } = oportunidadeParamSchema.parse(req.params);

    return sendSuccess(reply, await buscarPainelDaOportunidade(tenantId, id, { papel: role }));
  });

  app.get('/crm/leads/:id/oportunidades', async (req, reply) => {
    const { tenantId, role } = req.tenantContext;
    const { id } = leadIdParamSchema.parse(req.params);
    const { situacao } = listarOportunidadesQuerySchema.parse(req.query);

    return sendSuccess(
      reply,
      await listarOportunidadesDaPessoa(tenantId, id, {
        papel: role,
        daLixeira: situacao === 'lixeira',
      }),
    );
  });

  // S2-E03: o resumo do painel da conversa (abertas + orçamento mais recente), numa chamada só.
  // Sob `/crm/leads/:id`, então o hook de visibilidade (D4) já dá 404 para pessoa oculta.
  app.get('/crm/leads/:id/resumo-para-conversa', async (req, reply) => {
    const { tenantId, role } = req.tenantContext;
    const { id } = leadIdParamSchema.parse(req.params);

    return sendSuccess(reply, await resumirPessoaParaConversa(tenantId, id, { papel: role }));
  });

  app.post('/crm/leads/:id/oportunidades', async (req, reply) => {
    const { tenantId, userId, role } = req.tenantContext;
    const { id } = leadIdParamSchema.parse(req.params);
    const dados = criarOportunidadeBodySchema.parse(req.body);

    return sendSuccess(
      reply,
      await criarOportunidade(tenantId, id, dados, userId, { papel: role }),
      HTTP_STATUS.CREATED,
    );
  });

  app.put('/crm/oportunidades/:id', async (req, reply) => {
    const { tenantId, userId, role } = req.tenantContext;
    const { id } = oportunidadeParamSchema.parse(req.params);
    const dados = editarOportunidadeBodySchema.parse(req.body);

    return sendSuccess(
      reply,
      await editarOportunidade(tenantId, id, dados, userId, { papel: role }),
    );
  });

  // Arquivar e lixeira (P9): o card sai do quadro e volta se restaurado.
  const situacoes = [
    ['post', 'arquivar', (t, id, u, a) => definirArquivamentoDaOportunidade(t, id, true, u, a)],
    ['post', 'desarquivar', (t, id, u, a) => definirArquivamentoDaOportunidade(t, id, false, u, a)],
    ['post', 'excluir', (t, id, u, a) => definirLixeiraDaOportunidade(t, id, true, u, a)],
    ['post', 'restaurar', (t, id, u, a) => definirLixeiraDaOportunidade(t, id, false, u, a)],
  ];

  for (const [metodo, acao, executar] of situacoes) {
    app[metodo](`/crm/oportunidades/:id/${acao}`, async (req, reply) => {
      const { tenantId, userId, role } = req.tenantContext;
      const { id } = oportunidadeParamSchema.parse(req.params);

      return sendSuccess(reply, await executar(tenantId, id, userId, { papel: role }));
    });
  }

  app.patch('/crm/oportunidades/:id/status', async (req, reply) => {
    const { tenantId, userId, role } = req.tenantContext;
    const { id } = oportunidadeParamSchema.parse(req.params);
    const dados = mudarStatusBodySchema.parse(req.body);

    return sendSuccess(
      reply,
      await mudarStatusDaOportunidade(tenantId, id, dados, userId, { papel: role }),
    );
  });

  // S2-015: outro funil. A visibilidade da origem é conferida pelo hook (`/crm/oportunidades/:id`).
  app.post('/crm/oportunidades/:id/mover-funil', async (req, reply) => {
    const { tenantId, userId, role } = req.tenantContext;
    const { id } = oportunidadeParamSchema.parse(req.params);
    const dados = moverFunilBodySchema.parse(req.body);

    return sendSuccess(
      reply,
      await moverOportunidadeParaOutroFunil(tenantId, id, dados, userId, { papel: role }),
    );
  });
}
