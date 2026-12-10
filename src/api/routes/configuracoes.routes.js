/**
 * @file Rotas HTTP da configuração por tenant (S2-A18, `#core/configuracao-tenant`). Do core, não
 * de um módulo: cada chave diz o módulo dono, e o service exige esse módulo contratado. O
 * tenant e o autor vêm do token, nunca do corpo.
 */
import { authenticateHook } from '#core/auth/rbac.js';
import {
  chaveParamSchema,
  historicoQuerySchema,
  restaurarVersaoBodySchema,
  salvarConfiguracaoBodySchema,
} from '#core/configuracao-tenant/configuracao-tenant.schema.js';
import {
  exigirPapel,
  listarHistoricoDaEmpresa,
  obterConfiguracaoDaEmpresa,
  restaurarVersaoDaEmpresa,
  salvarConfiguracaoDaEmpresa,
} from '#core/configuracao-tenant/configuracao-tenant.service.js';
import { PAPEIS_DA_CONFIGURACAO } from '#core/configuracao-tenant/constants.js';
import { sendSuccess } from '#shared/http/response.js';

/**
 * Papel conferido antes do corpo: o OPERADOR que tenta editar recebe 403
 * com a explicação, não um erro de validação.
 *
 * @param {readonly string[]} papeis
 */
function exigirPapelDaRota(papeis) {
  /** @param {import('fastify').FastifyRequest} req */
  return async (req) => {
    exigirPapel(req.tenantContext, papeis);
  };
}

/**
 * - `GET /configuracoes/:chave` (DONO e OPERADOR): o valor que vale, com a
 *   fonte (`tenant` ou `padrao`), o segmento e a versão.
 * - `PUT /configuracoes/:chave` (só DONO) `{ valor, versaoAtual? }`: nova versão.
 * - `GET /configuracoes/:chave/historico?limite=` (DONO e OPERADOR).
 * - `POST /configuracoes/:chave/restaurar` (só DONO) `{ versao, versaoAtual? }`:
 *   nova versão com o conteúdo da antiga.
 *
 * @param {import('fastify').FastifyInstance} app
 */
export function registerConfiguracoesRoutes(app) {
  const leitura = {
    preHandler: [authenticateHook, exigirPapelDaRota(PAPEIS_DA_CONFIGURACAO.LER)],
  };
  const edicao = {
    preHandler: [authenticateHook, exigirPapelDaRota(PAPEIS_DA_CONFIGURACAO.EDITAR)],
  };

  app.get('/configuracoes/:chave', leitura, async (req, reply) => {
    const { chave } = chaveParamSchema.parse(req.params);

    reply.header('Cache-Control', 'no-store');

    return sendSuccess(reply, await obterConfiguracaoDaEmpresa(req.tenantContext, chave));
  });

  app.put('/configuracoes/:chave', edicao, async (req, reply) => {
    const { chave } = chaveParamSchema.parse(req.params);
    const corpo = salvarConfiguracaoBodySchema.parse(req.body);
    const salva = await salvarConfiguracaoDaEmpresa(req.tenantContext, chave, corpo);

    // Só a chave e a versão: o valor é configuração do negócio do cliente.
    req.log.info({ chave, versao: salva.versao }, 'Configuração do tenant salva');

    return sendSuccess(reply, salva);
  });

  app.get('/configuracoes/:chave/historico', leitura, async (req, reply) => {
    const { chave } = chaveParamSchema.parse(req.params);
    const consulta = historicoQuerySchema.parse(req.query ?? {});

    reply.header('Cache-Control', 'no-store');

    return sendSuccess(reply, await listarHistoricoDaEmpresa(req.tenantContext, chave, consulta));
  });

  app.post('/configuracoes/:chave/restaurar', edicao, async (req, reply) => {
    const { chave } = chaveParamSchema.parse(req.params);
    const corpo = restaurarVersaoBodySchema.parse(req.body);
    const restaurada = await restaurarVersaoDaEmpresa(req.tenantContext, chave, corpo);

    req.log.info(
      { chave, versao: restaurada.versao, restauradaDe: corpo.versao },
      'Versão de configuração do tenant restaurada',
    );

    return sendSuccess(reply, restaurada);
  });
}
