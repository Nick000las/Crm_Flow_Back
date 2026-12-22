/**
 * @file CONTROLLER: área Configurações → Campos (M2). HTTP fino. Sem feature flag: é a única
 * tela de configuração de campos (a antiga foi removida). Leitura liberada a qualquer papel do
 * tenant; escrita só DONO/MASTER.
 */
import { requireRole } from '#core/auth/rbac.js';
import { ROLES } from '#shared/constants/index.js';
import { sendSuccess } from '#shared/http/response.js';

import { PAPEIS_GESTAO } from '../constants.js';
import {
  atualizarCampoBodySchema,
  campoIdParamSchema,
  reordenarCamposBodySchema,
} from '../schemas/configuracoes.schema.js';
import {
  atualizarConfiguracaoCampo,
  listarConfiguracaoCampos,
  reordenarCampos,
  restaurarOrdemPadrao,
} from '../services/configuracoes-campos.service.js';
import {
  MARCA_LOGO,
  obterLogoDaMarca,
  removerLogoDaMarca,
  salvarLogoDaMarca,
} from '../services/marca-logo.service.js';

/**
 * CONTROLLER: área Configurações → Campos (M2). HTTP fino.
 *
 * Sem feature flag: é a única tela de configuração de campos (a antiga foi
 * removida). Leitura liberada a qualquer papel do tenant; escrita só
 * DONO/MASTER.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registrarRotasConfiguracoes(app) {
  const escrita = { preHandler: requireRole(PAPEIS_GESTAO) };

  app.get('/crm/configuracoes/campos', async (req, reply) => {
    const { tenantId } = req.tenantContext;

    return sendSuccess(reply, await listarConfiguracaoCampos(tenantId));
  });

  app.put('/crm/configuracoes/campos/ordem', escrita, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const { ids } = reordenarCamposBodySchema.parse(req.body);

    return sendSuccess(reply, await reordenarCampos(tenantId, ids));
  });

  app.post('/crm/configuracoes/campos/ordem/padrao', escrita, async (req, reply) => {
    const { tenantId } = req.tenantContext;

    return sendSuccess(reply, await restaurarOrdemPadrao(tenantId));
  });

  app.put('/crm/configuracoes/campos/:id', escrita, async (req, reply) => {
    const { tenantId } = req.tenantContext;
    const { id } = campoIdParamSchema.parse(req.params);
    const mudancas = atualizarCampoBodySchema.parse(req.body);

    return sendSuccess(reply, await atualizarConfiguracaoCampo(tenantId, id, mudancas));
  });

  // Logo do PDF do orçamento (VEN-05): só o DONO, tenant vindo do token, nunca do corpo.
  const soDono = { preHandler: requireRole([ROLES.DONO]) };

  app.get('/crm/configuracoes/marca', soDono, async (req, reply) => {
    const { tenantId } = req.tenantContext;

    return sendSuccess(reply, await obterLogoDaMarca(tenantId));
  });

  app.put(
    '/crm/configuracoes/marca/logo',
    { ...soDono, bodyLimit: MARCA_LOGO.CORPO_MAXIMO_BYTES },
    async (req, reply) => {
      const { tenantId } = req.tenantContext;
      const { logo } = req.body ?? {};

      return sendSuccess(reply, await salvarLogoDaMarca(tenantId, logo));
    },
  );

  app.delete('/crm/configuracoes/marca/logo', soDono, async (req, reply) => {
    const { tenantId } = req.tenantContext;

    return sendSuccess(reply, await removerLogoDaMarca(tenantId));
  });
}
