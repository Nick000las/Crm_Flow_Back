/**
 * @file Valida em runtime o que o `interface Module` garantia em compile time. Chamado ao
 * registrar cada módulo (`#api/server.js`), de modo que um módulo mal formado quebra no boot —
 * e não numa requisição em produção.
 */
/**
 * Contrato que TODO módulo deve implementar. Ver MODULE_CONTRACT.md na raiz.
 *
 * Sem TypeScript, o contrato é documentado por JSDoc (checado pelo editor) e
 * validado em runtime por `assertModule` — nada aqui é apenas decorativo.
 *
 * @typedef {object} Module
 * @property {string} key
 * @property {string} name
 * @property {(app: import('fastify').FastifyInstance) => void | Promise<void>} registerRoutes
 * @property {(app: import('fastify').FastifyInstance) => void | Promise<void>} [registerPublicRoutes]
 *   rotas SEM login, sob `/public` (ex.: a página de um link de formulário).
 *   O escopo não tem `authenticateHook` nem `exigirModuloAtivo`: a rota
 *   descobre o tenant pelo que recebe e confere módulo e flag ela mesma. O
 *   app já põe limite por IP, cabeçalhos de privacidade e tira da URL do log
 *   o que vem depois do recurso (MODULE_CONTRACT.md)
 * @property {(app: import('fastify').FastifyInstance) => void | Promise<void>} [registerWebhooks]
 *   rotas chamadas por um serviço de fora (ex.: a Meta), sob
 *   `/webhooks/<key>`. Sem login e sem `exigirModuloAtivo`: quem chama se
 *   prova pela assinatura do corpo, e o tenant só é conhecido depois. O app
 *   entrega o corpo `application/json` cru (Buffer, até 1 MB) para a
 *   assinatura conferir os bytes exatos, põe limite por IP e tira a query
 *   string da URL do log (MODULE_CONTRACT.md)
 * @property {(app: import('fastify').FastifyInstance) => void | Promise<void>} [registerAdminRoutes]
 *   rotas da equipe da plataforma, sob `/admin`. O app já aplica o login e o
 *   papel MASTER ao escopo (`authenticateHook` + `requireRole(['MASTER'])`),
 *   sem `exigirModuloAtivo`: o MASTER age sobre a empresa que a rota nomeia, e
 *   o tenant do token não é o dela (MODULE_CONTRACT.md)
 * @property {string[]} [requer]  as `key` dos módulos sem os quais este não
 *   funciona (ex.: o financeiro exige o CRM, M7.1). Contratar sem eles, ou
 *   desligá-los com este ativo, é recusado (`#core/registry/modules.js`)
 * @property {boolean} [sensivelNaImpersonacao]  o suporte só entra no módulo
 *   se o pedido de impersonação o trouxer à parte e o DONO o conceder; mesmo
 *   concedido, só lê (decisão do dono, 20/12: o financeiro). O app marca toda
 *   rota do módulo (`#core/impersonacao`, `rotaDeModuloSensivel`)
 * @property {string[]} [featureFlags]  catálogo das flags do módulo, cada uma
 *   prefixada pela `key` (`crm.listas`) — o que o MASTER pode ligar por
 *   tenant (`#core/tenant/feature-flags.js`)
 * @property {(tenantId: string) => Promise<unknown>} [reconciliar]  ajustes
 *   idempotentes do estado do módulo num tenant (ex: semear configuração
 *   padrão). Pode rodar quantas vezes for preciso — `scripts/reconcile.js`
 * @property {(tenantId: string, chaves: string[]) => Promise<unknown>} [aoLigarFeatures]
 *   chamado depois que o MASTER liga flags do módulo num tenant, só com as que
 *   estavam desligadas (ex.: `crm.forecast` liga os campos de que precisa).
 *   Best-effort: erro é logado e a flag continua ligada
 * @property {(pagamento: PagamentoRecebido) => Promise<unknown>} [aoPagamentoRecebido]
 *   chamado depois que o MASTER lança o pagamento manual de um cliente (M7.3; o
 *   financeiro lança no tenant da plataforma). Best-effort: erro é logado e o
 *   pagamento continua gravado; o módulo precisa ser idempotente
 * @property {TipoDeRegra[]} [tiposDeRegra]  tipos de regra que o tenant configura por
 *   `/regras` (M8.1, `#core/regras`): esquema, prévia e o que mexe com dinheiro. Cada `tipo` é
 *   prefixado pela `key` do módulo (`financeiro.comissao`)
 * @property {AlvoDoAssistente[]} [alvosDoAssistente]  configurações do módulo que o assistente
 *   preenche a partir de um texto (M8.2, `#core/assistente`). Quem grava é a rota da tela
 * @property {ProvedorDeQuadro[]} [quadros]  quadros que o módulo publica no
 *   motor do Kanban (`#core/quadros/registro.js`)
 * @property {ProvedorDeEntidade[]} [entidades]  registros que outro módulo
 *   pode referenciar sem copiar dado
 * @property {FonteDeEventos} [fonteDeEventos]  os eventos que o módulo publica,
 *   lidos pelos consumidores de `#core/eventos` (C1, docs/bot/contratos.md)
 * @property {ApiPublica} [apiPublica]  as funções que outro módulo pode chamar,
 *   obtidas por `obterApiPublica(key)` (`#core/registry/modules.js`), nunca por
 *   import de arquivo do módulo (ex.: a API do CRM para o atendimento, C3)
 * @property {AutorizarArquivo} [autorizarArquivo]  decide se o ator pode ler um
 *   arquivo do módulo (C5, `#core/armazenamento`). Sem o gancho, ninguém lê:
 *   `urlAssinada` responde 403
 * @property {AnonimizarTitular} [anonimizarTitular]  apaga o dado pessoal da
 *   pessoa anonimizada no CRM que o módulo guarda (C4, `#core/anonimizacao`).
 *   Chamado por job, uma vez por pessoa; precisa ser idempotente
 */

/**
 * O pagamento manual de um cliente, como o core o entrega ao módulo (M7.3).
 *
 * @typedef {object} PagamentoRecebido
 * @property {string} id  da cobrança
 * @property {string} tenantId  o cliente que pagou
 * @property {string} tenantNome
 * @property {number} valorCentavos
 * @property {string} forma  `FORMA_PAGAMENTO` (`#shared/constants`)
 * @property {string} pagoEm  `AAAA-MM-DD`
 * @property {string} vencimento  `AAAA-MM-DD`
 */

/**
 * Gancho de anonimização do titular (C4): o CRM anonimizou a pessoa e grava,
 * na mesma transação, uma pendência por módulo com este gancho; o job do core
 * chama o gancho até dar certo. Roda mesmo com o módulo desligado no tenant
 * (dado antigo também é dado pessoal). Idempotente: a segunda chamada devolve
 * contagens zeradas, sem erro. `afetados` são só contagens (vão para o
 * `audit_log`); nunca dado pessoal.
 *
 * @callback AnonimizarTitular
 * @param {{ tenantId: string, pessoaId: string }} titular
 * @returns {Promise<{ afetados: Record<string, number> }>}
 */

/**
 * Gancho do módulo dono de um arquivo (C5): o ator pode ler este arquivo? O
 * core só chama o gancho do módulo gravado no arquivo, depois de achar o
 * arquivo no tenant pela RLS. Devolve `true` para liberar; qualquer outra
 * coisa (ou erro) nega com 403.
 *
 * @callback AutorizarArquivo
 * @param {Ator} ator
 * @param {{ arquivoId: string, tenantId: string, modulo: string }} arquivo
 *   `tenantId` e `modulo` são os gravados no arquivo
 * @returns {boolean | Promise<boolean>}
 */

/**
 * Porta de um módulo para os outros: um objeto só de funções. Quem chama passa
 * o `Ator` (C2) e o tenant vem dele; o contrato de cada função é do módulo dono.
 *
 * @typedef {Record<string, (...args: any[]) => unknown>} ApiPublica
 */

/**
 * Evento entregue ao consumidor (contrato C1). Só ids e chaves: nunca dado pessoal.
 *
 * @typedef {object} EventoCRM
 * @property {string} id
 * @property {string} tenantId
 * @property {string} tipo  ex.: `deal.updated`
 * @property {{ tipo: string, id: string }} entidade  `tipo`: `deal`, `pessoa` ou `form`
 * @property {Record<string, string>} chaves  o payload, só com os valores string
 * @property {string} criadoEm  ISO 8601
 */

/**
 * Leitura dos eventos de um módulo pelo core, sem usuário (é job). A posição
 * `{ txid, seq }` ordena os eventos de um tenant: `txid` é o id da transação que
 * gravou (`xid8`) e `seq` a ordem de gravação (`bigint`, começa em 1), os dois
 * em texto. `seq` zerado quer dizer "antes de todo evento deste txid". O core só pede `txid < ateTxid`, um ponto em que toda transação
 * anterior já terminou: assim o cursor nunca pula evento.
 *
 * @typedef {object} FonteDeEventos
 * @property {(consulta: { desdeTxid: string | null, ateTxid: string | null }) => Promise<string[]>} tenantsComEventos
 *   tenants com algum evento de `txid` em `[desdeTxid, ateTxid)` (nulo: sem limite daquele lado)
 * @property {(consulta: { tenantId: string, depois: { txid: string, seq: string }, ateTxid: string, limite: number }) => Promise<(EventoCRM & { txid: string, seq: string })[]>} ler
 *   até `limite` eventos do tenant com `(txid, seq) > depois` e `txid < ateTxid`, em ordem `(txid, seq)`
 * @property {(consulta: { tenantId: string, ids: string[] }) => Promise<(EventoCRM & { txid: string, seq: string })[]>} lerPorIds
 *   os eventos do tenant com esses ids (reprocessar falhos); o apagado não volta
 * @property {(consulta: { tenantId: string, ate: { txid: string, seq: string }, antesDe: Date, preservar: string[] }) => Promise<number>} limpar
 *   apaga os eventos do tenant com `(txid, seq) <= ate` e criados antes de `antesDe`, menos os ids de `preservar`
 */

/**
 * Conteúdo de um quadro que vem de outro módulo. `quadroRef`, `colunaRef` e
 * `entidadeId` são opacos para o motor. Erros de domínio saem como `AppError`
 * (`erroCamposObrigatorios` se faltar campo). Só existe o que está aqui: não
 * há editar coluna nem excluir card.
 *
 * @typedef {object} ProvedorDeQuadro
 * @property {string} boardType
 * @property {string} entidadeTipo  `tipo` do `ProvedorDeEntidade` dos cards
 * @property {(ctx: TenantContext) => Promise<{ quadroRef: string, nome: string }[]>} listarQuadros
 * @property {(ctx: TenantContext, quadroRef: string) => Promise<{ ref: string, nome: string, cor: string | null }[]>} listarColunas
 * @property {(ctx: TenantContext, quadroRef: string, consulta: { colunaRef: string, filtros?: object, ordem?: object, cursor?: string, limite: number }) => Promise<{ itens: { entidadeId: string }[], proximoCursor: string | null }>} listarCards
 * @property {(ctx: TenantContext, quadroRef: string, consulta: { colunaRef: string, filtros?: object }) => Promise<{ total: number, soma: number | null }>} resumoColuna
 * @property {(ctx: TenantContext, entidadeId: string) => Promise<string[]>} acoesPermitidas
 * @property {(ctx: TenantContext, movimento: { quadroRef: string, entidadeId: string, colunaDestino: string, expectedUpdatedAt?: string, filtros?: object, campos?: object }) => Promise<unknown>} mover
 * @property {(ctx: TenantContext, novo: { quadroRef: string, colunaRef: string, dados: object }) => Promise<unknown>} criar
 * @property {(ctx: TenantContext, quadroRef: string, consulta: { ids: string[], filtros?: object }) => Promise<{ entidadeId: string, colunaRef: string }[]>} [buscarCards]
 *   tempo real: relê os cards apontados por um evento; quem falta saiu do quadro ou do filtro
 * @property {(limite: number) => Promise<{ ids: string[], eventos: { tenantId: string, quadroRef: string, entidadeId: string }[] }>} [drenarEventos]
 *   tempo real, sem usuário: reserva até `limite` mudanças. `ids` volta em `confirmarEventos`
 * @property {(ids: string[]) => Promise<unknown>} [confirmarEventos]
 */

/**
 * Referência leve a um registro de outro módulo.
 *
 * @typedef {object} ProvedorDeEntidade
 * @property {string} tipo
 * @property {boolean} [vinculavel]  `false`: é só card de quadro; card nativo não aponta para ele
 * @property {(ctx: TenantContext, ids: string[]) => Promise<{ id: string, idAtual?: string }[]>} descrever  o
 *   que este usuário pode ver; id ausente da resposta sai como restrito.
 *   `idAtual` difere de `id` quando o registro passou para outro (mesclagem)
 * @property {(id: string) => string} rotaFicha
 * @property {(tenantId: string, ids: string[]) => Promise<Record<string, string | null>>} resolverVinculos
 *   id → id atual (lead mesclado aponta para o principal) ou `null` se não
 *   existe mais. Sem usuário: é chamado por job
 */

/** Métodos obrigatórios de cada contrato, conferidos ao subir. */
const METODOS_DO_QUADRO = Object.freeze([
  'listarQuadros',
  'listarColunas',
  'listarCards',
  'resumoColuna',
  'acoesPermitidas',
  'mover',
  'criar',
]);
const METODOS_DO_ALVO = Object.freeze(['contexto', 'instrucoes', 'decisivos', 'conferir']);
const METODOS_DA_ENTIDADE = Object.freeze(['descrever', 'rotaFicha', 'resolverVinculos']);
const METODOS_DA_FONTE_DE_EVENTOS = Object.freeze([
  'tenantsComEventos',
  'ler',
  'lerPorIds',
  'limpar',
]);

/**
 * @param {string} chaveDoModulo
 * @param {string} contrato  nome do campo em `Module`
 * @param {unknown} provedores
 * @param {string[]} identificadores  campos de texto obrigatórios
 * @param {readonly string[]} metodos
 */
function assertProvedores(chaveDoModulo, contrato, provedores, identificadores, metodos) {
  if (provedores === undefined) {
    return;
  }

  if (!Array.isArray(provedores)) {
    throw new Error(`Módulo "${chaveDoModulo}" inválido: \`${contrato}\` deve ser um array.`);
  }

  for (const provedor of provedores) {
    for (const campo of identificadores) {
      if (typeof provedor?.[campo] !== 'string' || provedor[campo].length === 0) {
        throw new Error(
          `Módulo "${chaveDoModulo}" inválido: \`${contrato}\` exige \`${campo}\` (string não vazia).`,
        );
      }
    }

    const faltando = metodos.find((metodo) => typeof provedor[metodo] !== 'function');

    if (faltando) {
      throw new Error(
        `Módulo "${chaveDoModulo}" inválido: \`${contrato}\` exige o método \`${faltando}\`.`,
      );
    }
  }
}

/**
 * Um tipo de regra do módulo (M8.1). `previa` é pura: o texto em português claro e um
 * exemplo numérico de valores fictícios, calculado pelo mesmo código que roda de verdade.
 * `sensivel` é a regra que mexe com dinheiro: só ativa com a confirmação da prévia.
 *
 * @typedef {object} TipoDeRegra
 * @property {string} tipo  prefixado pela `key` do módulo
 * @property {string} titulo
 * @property {boolean} sensivel
 * @property {{ safeParse: (valor: unknown) => { success: boolean, data?: any, error?: any } }} schema
 *   esquema zod dos `dados`
 * @property {unknown} exemplo  `dados` válidos, para a tela e para a conferência na partida
 * @property {(dados: any, contexto?: any) => { texto: string, exemplo: unknown }} previa  sem
 *   `contexto` só na conferência da partida
 * @property {(tx: import('@prisma/client').Prisma.TransactionClient, tenantId: string,
 *   dados: any) => Promise<any>} [contexto]  confere o que os `dados` referenciam no tenant
 *   (`AppError` se não existe) e devolve o que a prévia precisa, como nomes
 * @property {(dados: any, outra: any) => boolean} [conflita]  duas regras do tipo que não podem
 *   ficar ativas juntas (409 ao ativar a segunda)
 */

/**
 * Uma configuração que o assistente preenche a partir do texto do cliente (M8.2). O módulo diz o
 * que ele sabe (`contexto`), como o explica ao modelo (`instrucoes`), o que tem de ter sido dito
 * pelo cliente (`decisivos`: sem citação, vira pergunta) e confere a proposta com as validações
 * da tela (`conferir`: `AppError` ou `ZodError` viram explicação ao cliente). Nada aqui grava.
 *
 * @typedef {{ acao: string, id?: string, dados: Record<string, any> }} PropostaDoAssistente
 * @typedef {{ trecho: string, fala: string, falas: string[] }} Citacao  `trecho` citado, a mensagem
 *   do cliente em que está e todas as dele (sem acento, em minúsculas)
 * @typedef {{ campo: string, pergunta: string, confirma: (citacao: Citacao) => boolean }} CampoDecisivo
 *   `confirma`: o que o cliente escreveu diz mesmo o valor da proposta?
 * @typedef {object} AlvoDoAssistente
 * @property {string} alvo  prefixado pela `key` do módulo
 * @property {string} titulo
 * @property {(tenantId: string) => Promise<any>} contexto
 * @property {(contexto: any) => string} instrucoes
 * @property {(proposta: PropostaDoAssistente, contexto: any) => CampoDecisivo[]} decisivos
 * @property {(tenantId: string, proposta: PropostaDoAssistente, contexto: any,
 *   textoDoCliente: string) => Promise<{
 *     dados: Record<string, any>, sugeridos: string[],
 *     previa: { texto: string, exemplo: unknown, antes: { texto: string, exemplo: unknown } | null },
 *     salvar: { metodo: string, caminho: string },
 *   }>} conferir  `salvar`: a rota da tela que grava `dados`
 */

/**
 * Papel de `usuarios.role` (espelha `ROLES` em `#shared/constants/index.js`).
 * `BOT` é o usuário técnico do Assistente (C2): existe só como `Ator`, nunca
 * num `TenantContext`. Não há JWT de BOT (`ROLES_VALIDOS` não o aceita).
 * `SUPORTE` é o usuário técnico do suporte (M4): também nunca loga; numa
 * impersonação o token leva o id dele com o papel `DONO`.
 *
 * @typedef {'MASTER' | 'DONO' | 'OPERADOR' | 'BOT' | 'SUPORTE'} Role
 *
 * Quem fez a requisição, vindo do JWT. `role` nunca é `BOT` nem `SUPORTE`.
 * `impersonacao` só existe na sessão de suporte aprovada pelo DONO (M4,
 * `#core/impersonacao`): `userId` é o do "Suporte Matiz" e `masterId` quem
 * pediu.
 *
 * @typedef {object} TenantContext
 * @property {string} tenantId
 * @property {string} userId
 * @property {Exclude<Role, 'BOT' | 'SUPORTE'>} role
 * @property {{ id: string, modo: string, masterId: string, expiraEm?: string,
 *   modulosSensiveis?: string[] }} [impersonacao]
 * @property {{ ate: string }} [janelaExportacao]  tenant cancelado há menos de 30 dias (M5):
 *   só o DONO, e só nas rotas `ROTA_DA_JANELA_DE_EXPORTACAO` (`#core/tenant/status-acesso.js`)
 */

/**
 * Quem executa uma ação de negócio (contrato C2, docs/bot/contratos.md). É a
 * entrada de `podeExecutar`/`exigir` (`crm/services/acoes.service.js`) e da
 * API pública do CRM (C3).
 *
 * - `origem: 'usuario'`: pessoa logada; `papel` é o do token.
 * - `origem: 'bot'`: o Assistente; `papel` é `BOT` e `usuarioId` é o do usuário
 *   técnico do tenant, gravado como autor no histórico e nas atividades.
 * - `origem: 'sistema'`: job ou rotina interna, sem pessoa por trás.
 *
 * @typedef {object} Ator
 * @property {string} tenantId
 * @property {string} usuarioId
 * @property {Role} papel
 * @property {'usuario' | 'bot' | 'sistema'} origem
 */

/**
 * Papéis aceitos em `TenantContext.role`, ou seja, num JWT. `BOT` fica de fora
 * de propósito: o usuário técnico não faz login.
 */
export const ROLES_VALIDOS = Object.freeze(['MASTER', 'DONO', 'OPERADOR']);

/**
 * Valida em runtime o que o `interface Module` garantia em compile time.
 * Chamado ao registrar cada módulo (`#api/server.js`), de modo que um módulo
 * mal formado quebra no boot — e não numa requisição em produção.
 *
 * @param {unknown} candidato
 * @returns {Module}
 */
export function assertModule(candidato) {
  const mod = /** @type {Partial<Module>} */ (candidato);

  if (!mod || typeof mod !== 'object') {
    throw new Error('Módulo inválido: esperado um objeto que implemente o contrato Module.');
  }

  if (typeof mod.key !== 'string' || mod.key.length === 0) {
    throw new Error('Módulo inválido: `key` obrigatória (string não vazia).');
  }

  if (typeof mod.name !== 'string' || mod.name.length === 0) {
    throw new Error(`Módulo "${mod.key}" inválido: \`name\` obrigatório (string não vazia).`);
  }

  if (typeof mod.registerRoutes !== 'function') {
    throw new Error(`Módulo "${mod.key}" inválido: \`registerRoutes(app)\` obrigatório.`);
  }

  if (mod.featureFlags !== undefined) {
    if (!Array.isArray(mod.featureFlags)) {
      throw new Error(`Módulo "${mod.key}" inválido: \`featureFlags\` deve ser um array.`);
    }

    const semPrefixo = mod.featureFlags.find(
      (flag) => typeof flag !== 'string' || !flag.startsWith(`${mod.key}.`),
    );

    if (semPrefixo !== undefined) {
      throw new Error(
        `Módulo "${mod.key}" inválido: a flag "${semPrefixo}" deve começar com "${mod.key}.".`,
      );
    }
  }

  if (
    mod.requer !== undefined &&
    (!Array.isArray(mod.requer) ||
      mod.requer.some((chave) => typeof chave !== 'string' || !chave || chave === mod.key))
  ) {
    throw new Error(
      `Módulo "${mod.key}" inválido: \`requer\` deve ser uma lista de chaves de outros módulos.`,
    );
  }

  if (mod.sensivelNaImpersonacao !== undefined && typeof mod.sensivelNaImpersonacao !== 'boolean') {
    throw new Error(`Módulo "${mod.key}" inválido: \`sensivelNaImpersonacao\` deve ser booleano.`);
  }

  if (mod.registerPublicRoutes !== undefined && typeof mod.registerPublicRoutes !== 'function') {
    throw new Error(`Módulo "${mod.key}" inválido: \`registerPublicRoutes(app)\` deve ser função.`);
  }

  if (mod.registerWebhooks !== undefined && typeof mod.registerWebhooks !== 'function') {
    throw new Error(`Módulo "${mod.key}" inválido: \`registerWebhooks(app)\` deve ser função.`);
  }

  if (mod.registerAdminRoutes !== undefined && typeof mod.registerAdminRoutes !== 'function') {
    throw new Error(`Módulo "${mod.key}" inválido: \`registerAdminRoutes(app)\` deve ser função.`);
  }

  if (mod.reconciliar !== undefined && typeof mod.reconciliar !== 'function') {
    throw new Error(`Módulo "${mod.key}" inválido: \`reconciliar(tenantId)\` deve ser função.`);
  }

  if (mod.aoPagamentoRecebido !== undefined && typeof mod.aoPagamentoRecebido !== 'function') {
    throw new Error(`Módulo "${mod.key}" inválido: \`aoPagamentoRecebido(pagamento)\` deve ser função.`);
  }

  if (mod.aoLigarFeatures !== undefined && typeof mod.aoLigarFeatures !== 'function') {
    throw new Error(
      `Módulo "${mod.key}" inválido: \`aoLigarFeatures(tenantId, chaves)\` deve ser função.`,
    );
  }

  assertTiposDeRegra(mod.key, mod.tiposDeRegra);
  assertAlvosDoAssistente(mod.key, mod.alvosDoAssistente);

  assertProvedores(
    mod.key,
    'quadros',
    mod.quadros,
    ['boardType', 'entidadeTipo'],
    METODOS_DO_QUADRO,
  );

  assertProvedores(mod.key, 'entidades', mod.entidades, ['tipo'], METODOS_DA_ENTIDADE);

  if (mod.fonteDeEventos !== undefined) {
    if (!mod.fonteDeEventos || typeof mod.fonteDeEventos !== 'object') {
      throw new Error(`Módulo "${mod.key}" inválido: \`fonteDeEventos\` deve ser um objeto.`);
    }

    const faltando = METODOS_DA_FONTE_DE_EVENTOS.find(
      (metodo) => typeof mod.fonteDeEventos?.[metodo] !== 'function',
    );

    if (faltando) {
      throw new Error(
        `Módulo "${mod.key}" inválido: \`fonteDeEventos\` exige o método \`${faltando}\`.`,
      );
    }
  }

  assertApiPublica(mod.key, mod.apiPublica);

  if (mod.autorizarArquivo !== undefined && typeof mod.autorizarArquivo !== 'function') {
    throw new Error(
      `Módulo "${mod.key}" inválido: \`autorizarArquivo(ator, arquivo)\` deve ser função.`,
    );
  }

  if (mod.anonimizarTitular !== undefined && typeof mod.anonimizarTitular !== 'function') {
    throw new Error(
      `Módulo "${mod.key}" inválido: \`anonimizarTitular({ tenantId, pessoaId })\` deve ser função.`,
    );
  }

  return /** @type {Module} */ (mod);
}

/**
 * Um tipo de regra malformado falha na partida, não na primeira regra do cliente: o exemplo
 * do tipo tem de passar no esquema e na prévia dele.
 *
 * @param {string} chaveDoModulo
 * @param {unknown} tipos
 */
function assertTiposDeRegra(chaveDoModulo, tipos) {
  if (tipos === undefined) {
    return;
  }

  const invalido = (/** @type {string} */ motivo) =>
    new Error(`Módulo "${chaveDoModulo}" inválido: \`tiposDeRegra\` ${motivo}.`);

  if (!Array.isArray(tipos)) {
    throw invalido('deve ser um array');
  }

  for (const tipo of tipos) {
    if (typeof tipo?.tipo !== 'string' || !tipo.tipo.startsWith(`${chaveDoModulo}.`)) {
      throw invalido(`exige \`tipo\` prefixado por "${chaveDoModulo}."`);
    }

    if (typeof tipo.titulo !== 'string' || !tipo.titulo) {
      throw invalido(`"${tipo.tipo}" exige \`titulo\` (string não vazia)`);
    }

    if (typeof tipo.sensivel !== 'boolean') {
      throw invalido(`"${tipo.tipo}" exige \`sensivel\` booleano (mexe com dinheiro)`);
    }

    if (typeof tipo.schema?.safeParse !== 'function') {
      throw invalido(`"${tipo.tipo}" exige \`schema\` (zod)`);
    }

    if (typeof tipo.previa !== 'function') {
      throw invalido(`"${tipo.tipo}" exige a função \`previa(dados)\``);
    }

    for (const gancho of ['contexto', 'conflita']) {
      if (tipo[gancho] !== undefined && typeof tipo[gancho] !== 'function') {
        throw invalido(`"${tipo.tipo}": \`${gancho}\` deve ser função`);
      }
    }

    const conferido = tipo.schema.safeParse(tipo.exemplo);

    if (!conferido.success) {
      throw invalido(`"${tipo.tipo}": o \`exemplo\` não passa no próprio schema`);
    }

    const previa = tipo.previa(conferido.data);

    if (typeof previa?.texto !== 'string' || !previa.texto || previa.exemplo === undefined) {
      throw invalido(`"${tipo.tipo}": \`previa\` deve devolver { texto, exemplo }`);
    }
  }
}

/**
 * @param {string} chaveDoModulo
 * @param {unknown} alvos
 */
function assertAlvosDoAssistente(chaveDoModulo, alvos) {
  assertProvedores(chaveDoModulo, 'alvosDoAssistente', alvos, ['alvo', 'titulo'], METODOS_DO_ALVO);

  const semPrefixo = /** @type {AlvoDoAssistente[]} */ (alvos ?? []).find(
    ({ alvo }) => !alvo.startsWith(`${chaveDoModulo}.`),
  );

  if (semPrefixo) {
    throw new Error(
      `Módulo "${chaveDoModulo}" inválido: \`alvosDoAssistente\` exige \`alvo\` prefixado por "${chaveDoModulo}.".`,
    );
  }
}

/**
 * `apiPublica`, se existir: objeto (não array) com ao menos uma função, e só funções.
 *
 * @param {string} chaveDoModulo
 * @param {unknown} api
 */
function assertApiPublica(chaveDoModulo, api) {
  if (api === undefined) {
    return;
  }

  if (!api || typeof api !== 'object' || Array.isArray(api)) {
    throw new Error(`Módulo "${chaveDoModulo}" inválido: \`apiPublica\` deve ser um objeto.`);
  }

  const nomes = Object.keys(api);

  if (nomes.length === 0) {
    throw new Error(`Módulo "${chaveDoModulo}" inválido: \`apiPublica\` não pode ser vazia.`);
  }

  const naoFuncao = nomes.find((nome) => typeof api[nome] !== 'function');

  if (naoFuncao !== undefined) {
    throw new Error(
      `Módulo "${chaveDoModulo}" inválido: \`apiPublica.${naoFuncao}\` deve ser função.`,
    );
  }
}
