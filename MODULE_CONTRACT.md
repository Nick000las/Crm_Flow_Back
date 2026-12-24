# MODULE_CONTRACT.md

Este documento é o contrato único de como um módulo (`src/modules/nucleo/*` ou
`src/modules/verticais/*`) é construído neste repositório. O objetivo é que
duas pessoas trabalhando em módulos diferentes nunca precisem se perguntar
nada uma à outra sobre arquitetura — as respostas estão todas aqui.

Backend em **JavaScript puro (ESM, Node `^20.19.0 || ^22.13.0 || >=24`)** — sem TypeScript, sem
build step. Tipagem é documental via JSDoc; garantias reais são impostas em
runtime (`assertModule`, Zod na borda HTTP) e estaticamente pelo
`eslint.config.js` (`eslint-plugin-boundaries` + `no-restricted-imports`).

## 1. O que é (e o que não é) um módulo

Um módulo é uma feature de **produto**, isolada, que um tenant contrata e que
pode ser ligada/desligada independente das demais (`TenantModule` no schema).
CRM, kanban, agendamento, pagamento in-chat e os módulos verticais
(estética capilar, tatuagem) são módulos.

O que **não** é módulo — mesmo sendo backend, mesmo tendo rota HTTP:

- **Infraestrutura de plataforma**, sem `tenant_id` para escopar, sem
  toggle por tenant. Exemplos já existentes: `/health` (`src/api/routes/health.routes.js`)
  e `/admin/tenants` (`src/api/routes/admin-tenants.routes.js`, da equipe da
  plataforma, cria empresa sem tenant existente ainda). Isso mora em
  `src/api/routes/`.
- **Infraestrutura compartilhada** que mais de um módulo usa (auth, gateway de
  banco, config, error handling). Isso mora em `src/core/`.

Se está em dúvida se algo é módulo: pergunte "isso faz sentido _desligado_
para um tenant específico, enquanto outro tenant continua usando?". Se sim,
é módulo. Se não, é `core/` ou `api/`.

## 2. Estrutura de pastas obrigatória

```
src/modules/<categoria>/<nome-do-modulo>/
├── index.js                    # exporta o objeto Module (contrato, seção 7)
├── constants.js ou constants/  # constantes do módulo
├── public-api.js               # opcional — funções de `apiPublica` (seção 7)
├── controllers/
│   └── <recurso>.controller.js # HTTP fino — ver seção 3
├── services/
│   ├── <recurso>.service.js    # lógica de negócio — ver seção 3
│   └── <recurso>.service.test.js
├── adapters/
│   └── <recurso>.repository.js # único ponto de acesso a dado — ver seção 4
├── schemas/                    # opcional — ver critério abaixo
│   └── <recurso>.schema.js
├── types/                      # opcional
│   └── index.js                # @typedef do módulo (JSDoc)
├── testing/                    # opcional — dublês e fixtures de teste
└── <assunto>/                  # opcional — módulo grande dividido por assunto
```

`<categoria>` é `nucleo` ou `verticais`. Um módulo omite a pasta que não usa.
Módulo grande divide por assunto (`atendimento/sla/`, `agenda/google/`), e cada
subpasta repete as camadas de que precisa (`controllers/`, `services/`,
`adapters/`, `schemas/`); as regras da seção 3 valem lá do mesmo jeito.

`agendamento`, `pagamento-inchat` e os verticais são stubs, só com `index.js`.
A pasta `prisma/schema.prisma.part` que sobrou em `crm` e `kanban-universal`
não é usada: o schema é o das migrations (seção 5). Não crie outra.

`schemas/` concentra contratos Zod complexos, reutilizáveis ou com testes
próprios. Validações pequenas e locais podem continuar inline no controller.
O Kanban já utiliza essa pasta para contratos de cards e eventos em tempo real.

Exemplo real: `src/modules/nucleo/crm/` segue essa estrutura — vale usar como
referência sempre que tiver dúvida de onde algo vai.

## 3. Camadas: direção de dependência

```
controller → service → adapter
```

Uma seta é uma direção **permitida**. O inverso nunca é permitido, e pular
uma camada também não (`controller` nunca chama `adapter` direto).

- **`controllers/`** — HTTP fino. Recebe `(app)`, registra rotas Fastify,
  valida body/params com Zod, chama `services/`, formata a resposta. Nunca
  contém regra de negócio. Nunca importa nada de `adapters/`.
- **`services/`** — lógica de negócio pura. Nunca importa `fastify`. Nunca
  chama `getTenantClient()` diretamente — isso é trabalho do `adapter`.
  Chama funções de `adapters/` do **próprio** módulo.
- **`adapters/`** — única camada que toca dado. Nunca importa `fastify`. Repositories ficam restritos à persistência: SQL/ORM, serialização e resultados. Autorização, regras e erros de aplicação pertencem aos services. Adapters de fila/transporte usam `.adapter.js`, não `.repository.js`. Repositories nunca importam services/controllers.

O `eslint.config.js` aplica isso automaticamente: `controllers/` não pode
importar `#core/db/tenantClient.js` nem nada de `**/adapters/*`; `services/`
não pode importar `#core/db/tenantClient.js` nem `fastify`; `adapters/` não
pode importar `fastify` nem regras/services. As regras locais em `tooling/eslint/` também bloqueiam erros de aplicação em repositories e execução direta de SQL/Prisma nos services. A formatação SQL é verificada pelo lint. Consulte [o padrão de código](docs/padrao-de-codigo.md) para detalhes e exemplos. Rodar `pnpm lint` verifica essas fronteiras.

Exemplo real (`crm`): [`leads.controller.js`](src/modules/nucleo/crm/controllers/leads.controller.js)
chama [`leads.service.js`](src/modules/nucleo/crm/services/leads.service.js),
que chama [`leads.repository.js`](src/modules/nucleo/crm/adapters/leads.repository.js).

## 4. Acesso a dado multi-tenant

Toda query de negócio que toca uma tabela com `tenant_id` passa por
`getTenantClient(tenantId, callback)` (`#core/db/tenantClient.js`), chamado
**só** de dentro de um arquivo em `adapters/`.

```js
// adapters/leads.repository.js
import { getTenantClient } from '#core/db/tenantClient.js';

export function buscarLeadsPorTenant(tenantId) {
  return getTenantClient(
    tenantId,
    (tx) => tx.$queryRaw`
    SELECT id, nome, telefone FROM modulo_crm.leads
    WHERE tenant_id = ${tenantId}::uuid
    ORDER BY created_at DESC
  `,
  );
}
```

Duas regras não-negociáveis aqui:

1. **Sempre filtre `WHERE tenant_id = ...` explicitamente na query**, mesmo
   sabendo que a RLS do Postgres já vai bloquear por trás. É defesa em
   profundidade de propósito — não é redundância acidental, é não confiar
   numa única camada de proteção.
2. **`$queryRaw`/`$executeRaw` sempre como tagged template**, nunca
   concatenando string. É isso que faz o Prisma parametrizar o valor
   automaticamente e evitar SQL injection. Nunca use `$queryRawUnsafe`.

Tabelas de módulo (`modulo_crm.*`, `modulo_kanban_universal.*`, etc.) não são
`model` do Prisma — são SQL cru, acessado via `$queryRaw`/`$executeRaw`
dentro do `adapter`. Isso é proposital: RLS, triggers e alguns `CHECK` não
são representáveis em Prisma Schema Language (ver comentário em
`prisma/schema.prisma`).

`getAdminClient()` ignora a RLS e é de uso restrito ao que não tem contexto de
tenant: provisionamento, resolver um token de link público e jobs que varrem
várias empresas (eventos, filas, expurgo). No trabalho de uma empresa, o
conteúdo do módulo continua em `getTenantClient()`.

## 5. Toda tabela nova precisa de `tenant_id` + RLS + policy

A mudança de schema é uma migration SQL escrita à mão em
`prisma/migrations/NNNN_area_descricao/migration.sql`. As regras de numeração,
grants e aplicação estão na [skill de banco](.agents/skills/banco/SKILL.md).
Toda `CREATE TABLE` de um módulo segue este modelo:

```sql
CREATE TABLE modulo_<nome>.<tabela> (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  <pai>_id UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, <pai>_id)
    REFERENCES modulo_<nome>.<pai> (tenant_id, id) ON DELETE CASCADE
);

CREATE INDEX idx_<tabela>_<pai> ON modulo_<nome>.<tabela> (tenant_id, <pai>_id);

ALTER TABLE modulo_<nome>.<tabela> ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_<nome>.<tabela>
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
```

FK só dentro do próprio módulo ou para o núcleo (`public`), sempre composta com
`tenant_id`. Referência a outro módulo é id solto, sem FK. Schema `modulo_*`
novo também precisa de grants para o `app_tenant` (exemplar:
`prisma/migrations/0116_agenda_base/migration.sql`).

Aplique com `pnpm db:migrate:deploy`; `pnpm db:migrate`, `prisma migrate dev`,
`migrate reset` e `db push` são proibidos. Depois, **em banco de teste**
([testes](.agents/patterns/testes.md)):

```bash
pnpm test:rls-coverage       # bloqueador de merge — varre TODO o banco
pnpm test:fk-coverage        # bloqueador de merge — FK para tenants
pnpm test:tenant-isolation   # bloqueador de merge — tenta vazar dado ativamente
```

Todos têm que passar antes de considerar a mudança pronta.
`test:rls-coverage` só confere `ENABLE ROW LEVEL SECURITY`; quem testa o
comportamento de verdade, com o role `app_tenant`, é `test:tenant-isolation`.

## 6. Imports

- Sempre por subpath import do Node (`#core/*`, `#shared/*`, `#modules/*`,
  `#api/*`, declarados no campo `imports` do `package.json`) — nunca
  caminho relativo saindo da pasta do módulo (`../../outro-modulo/...`).
  Dentro do próprio módulo, relativo é permitido e preferido
  (`../services/leads.service.js`).
- Toda importação ESM leva extensão `.js` explícita — inclusive as por
  alias (`#core/db/tenantClient.js`) e as de `index` (`#modules/nucleo/crm/index.js`).
- **Nenhum módulo importa de outro módulo.** Se `crm` e `kanban-universal`
  precisarem compartilhar algo, isso pertence a `#core` ou `#shared`, nunca
  um importando o outro direto. `eslint-plugin-boundaries` aplica isso.
  Para **chamar** outro módulo (não compartilhar código), o dono expõe
  `apiPublica` e quem chama a obtém pelo registro do core (seção 7).

## 7. O contrato do objeto `Module`

Todo módulo exporta, do seu `index.js`, um objeto que satisfaz:

```js
/**
 * @typedef {object} Module
 * @property {string} key                    // identificador único, snake_case
 * @property {string} name                   // nome legível
 * @property {(app: FastifyInstance) => void | Promise<void>} registerRoutes
 * @property {(app: FastifyInstance) => void | Promise<void>} [registerPublicRoutes]  // sem login, sob /public
 * @property {(app: FastifyInstance) => void | Promise<void>} [registerWebhooks]  // serviço de fora, sob /webhooks/<key>
 * @property {(app: FastifyInstance) => void | Promise<void>} [registerAdminRoutes]  // equipe da plataforma (MASTER), sob /admin
 * @property {string[]} [featureFlags]     // catálogo de flags, prefixadas pela key
 * @property {(tenantId: string) => Promise<unknown>} [reconciliar]
 * @property {(tenantId: string) => Promise<unknown>} [aoCriarTenant]  // só empresa nova
 * @property {(tenantId: string, chaves: string[]) => Promise<unknown>} [aoLigarFeatures]
 * @property {FonteDeEventos} [fonteDeEventos]  // eventos lidos por #core/eventos
 * @property {ApiPublica} [apiPublica]      // funções que outro módulo chama, por obterApiPublica(key)
 * @property {AutorizarArquivo} [autorizarArquivo]  // quem lê os arquivos do módulo (C5)
 * @property {AnonimizarTitular} [anonimizarTitular]  // apaga o dado pessoal da pessoa anonimizada (C4)
 * @property {ChaveDeConfiguracao[]} [configuracoes]  // chaves de configuração por tenant (S2-A18)
 */
```

- **`featureFlags`** — as flags de rollout que o módulo declara (`crm.listas`).
  `assertModule` exige o prefixo `<key>.`. É o catálogo que o MASTER liga por
  tenant (`GET /admin/features`, `PUT /admin/tenants/:id/features`); a rota
  usa `exigirFeature(flag)` e o service usa `featureAtiva(tenantId, flag)`
  (`#core/tenant/feature-flags.js`). `/auth/me` devolve `featuresAtivas` pro
  front. Flag é rollout/kill switch, **não cobrança**, e sai do código 1-2
  releases depois de estabilizar.
- **`reconciliar(tenantId)`** — passos **idempotentes** que levam o estado do
  módulo num tenant ao que o código atual espera (ex: semear configuração
  padrão). Roda no deploy por `pnpm reconcile` (ou `pnpm crm:reconcile`) e
  pode rodar de novo sem efeito colateral. Dado de configuração por tenant
  entra por aqui, nunca como migration de dado.
- **`aoCriarTenant(tenantId)`** — chamado uma vez, na criação da empresa
  (`avisarTenantCriado`, `#core/tenant/reconcile.js`), em todo módulo que o
  declara, contratado ou não. É o lugar do padrão que vale só para empresa
  nova; o `reconciliar` roda também nas existentes. Ex.: o CRM libera
  `pessoa.ler` ao BOT. Best-effort: um erro é logado e não é refeito.
- **`aoLigarFeatures(tenantId, chaves)`** — chamado por
  `PUT /admin/tenants/:id/features` depois do commit, só com as flags do
  módulo que **acabaram** de ligar (`avisarFeaturesLigadas`,
  `#core/tenant/reconcile.js`). Serve para preparar o que a flag precisa (ex.:
  `crm.forecast` liga os campos Data prevista e Probabilidade). Best-effort:
  um erro é logado e a flag continua ligada. Desligar a flag não chama nada.

Validado em runtime por `assertModule()` (`#core/types/module.js`) — um
módulo mal formado quebra o **boot** do servidor, não uma requisição em
produção. `registerRoutes(app)` é chamado dentro de um `app.register(...)`
próprio (escopo isolado do Fastify), então hooks (`app.addHook('preHandler', ...)`)
registrados dentro dele não vazam para outros módulos.

**Autenticação e módulo contratado são aplicados por `#api/app.js`**, no
escopo de cada módulo, antes de `registerRoutes`: todo módulo de `MODULES`
recebe `authenticateHook` + `exigirModuloAtivo(module.key)`
(`#core/tenant/module-access.js`, confere `tenant_modules` do tenant do
token — MASTER_DOCUMENT §1.1.2). Um tenant sem o módulo contratado (ou com
`disabled_at` preenchido) recebe 403 `MODULE_NOT_ENABLED` em qualquer rota
do módulo. O módulo não registra nenhum dos dois por conta própria;
restrição por papel continua sendo por rota, com `requireRole`
(`#core/auth/rbac.js`). Os stubs ainda registram `authenticateHook` por conta
própria; não copie.

Forma mínima (o `crm/index.js` real tem bem mais campos):

```js
// modules/nucleo/crm/index.js
import { registrarRotasLeads } from './controllers/leads.controller.js';

export const crmModule = {
  key: 'crm',
  name: 'CRM de Vendas',
  async registerRoutes(app) {
    registrarRotasLeads(app);
  },
};
```

### Rotas sem login: `registerPublicRoutes`

Para o que alguém de fora do sistema abre, sem conta (ex.: a página do link
de formulário do CRM, `GET /public/f/:token`). `#api/app.js` chama
`registerPublicRoutes(app)` num escopo **separado**, com prefixo `/public`:

- **Sem `authenticateHook` nem `exigirModuloAtivo`.** A rota descobre o
  tenant pelo que recebe (no formulário, o `token_hash`, buscado pelo cliente
  admin, que devolve só o `tenant_id`) e daí em diante usa `getTenantClient`.
  Ela mesma confere módulo contratado (`moduloAtivo`), flag (`featureAtiva`)
  e status do tenant.
- **Limite por IP** em todo `/public` (`LIMITE_PUBLICO`, `@fastify/rate-limit`,
  com Redis quando há `REDIS_URL`). Limite próprio da rota (ex.: por link) usa
  `app.createRateLimit()` com checagem manual: o `app.rateLimit()` de rota é
  pulado, porque o plugin marca o pedido depois do primeiro limitador.
- **Cabeçalhos** em toda resposta: `Cache-Control: no-store`,
  `Referrer-Policy: no-referrer`, `X-Robots-Tag: noindex, nofollow`.
- **Log:** a URL sai como `/public/<recurso>/[oculto]` (`urlParaLog`), porque o
  resto do caminho pode ser segredo. A rota loga só ids, nunca o que a pessoa
  digitou.
- **Erro que não ensina:** tudo que não abre responde o mesmo 404.

### Chamadas de serviço de fora: `registerWebhooks`

Para o que um serviço externo chama (ex.: o webhook do WhatsApp da Meta,
`/webhooks/atendimento/whatsapp`). `#api/app.js` chama
`registerWebhooks(app)` num escopo **separado**, com prefixo
`/webhooks/<key>`:

- **Sem `authenticateHook` nem `exigirModuloAtivo`.** Quem chama se prova
  pela assinatura do corpo; o tenant só é conhecido depois (no atendimento,
  pelo `phone_number_id`, no worker). A rota responde rápido e põe o trabalho
  em fila.
- **Corpo cru:** `application/json` chega como `Buffer` (até 1 MB; acima,
  413), para a assinatura conferir os bytes exatos; o módulo faz o
  `JSON.parse` depois. Outro tipo de corpo: 415. O parser vale só neste
  escopo.
- **Limite por IP** em todo `/webhooks` (`LIMITE_WEBHOOKS`, 1200/min, Redis
  como o `/public`, `skipOnError`).
- **Cabeçalhos:** `Cache-Control: no-store`, `X-Robots-Tag: noindex, nofollow`.
- **Log:** a URL sai sem a query string (`urlParaLog`), que pode levar o token
  de verificação. A rota loga só ids.

### Rotas da equipe da plataforma: `registerAdminRoutes`

Para o que só o MASTER faz sobre uma empresa de um módulo (ex.: o teto mensal
de IA do atendimento). `#api/app.js` chama `registerAdminRoutes(app)` num
escopo **separado**, com prefixo `/admin`:

- **`authenticateHook` e `requireRole(['MASTER'])` já aplicados** a toda rota
  do escopo: sem token, 401; DONO e OPERADOR, 403. O módulo não repete.
- **Sem `exigirModuloAtivo`.** O tenant do token é o da plataforma, não o da
  empresa de que a rota fala: a rota recebe o `tenantId` na URL, confere que
  ele existe (404 se não) e usa o client admin ou `getTenantClient(tenantId)`.
- O caminho é livre sob `/admin` (ex.: `/admin/atendimento/uso-ia`,
  `/admin/tenants/:tenantId/atendimento/teto-ia`): use o nome do módulo para
  não colidir com as rotas de `api/routes/admin-*.routes.js`.

### Publicar conteúdo em outro módulo

Módulos não se importam, mas um módulo pode publicar conteúdo no motor do
Kanban por dois campos opcionais de `Module`:

- `quadros`: um quadro cujo conteúdo vem do módulo (`ProvedorDeQuadro`);
- `entidades`: um registro que outro módulo pode referenciar sem copiar dado
  (`ProvedorDeEntidade`).

Os contratos estão em `src/core/types/module.js` e o registro em
`src/core/quadros/registro.js`. `assertModule` confere cada provedor ao subir,
e `assertProvedoresValidos` recusa tipo repetido e quadro sem provedor da sua
entidade. O exemplo de referência é
`src/modules/nucleo/kanban-universal/testing/provedor-falso.js`.

Regras de `ProvedorDeEntidade`:

- `descrever` responde só pelo que o usuário pode ver. Id ausente aparece como
  "Registro restrito", sem nenhum dado;
- `idAtual` informa que o registro passou para outro (mesclagem). A tela já
  mostra e abre o atual, antes de a varredura trocar o id gravado;
- `resolverVinculos` roda sem usuário, no `pnpm worker:kanban`: id → id atual,
  ou `null` para remover o vínculo. Id que não voltar fica como está;
- `vinculavel: false` tira o tipo do vínculo de card de projeto. O registro
  continua descrito no quadro dele, mas `card.link` recusa esse tipo.

Tempo real em `ProvedorDeQuadro`, opcional:

- `drenarEventos(limite)` roda sem usuário e reserva as mudanças. Devolve `ids`,
  para `confirmarEventos`, e `eventos` com `tenantId`, `quadroRef` e `entidadeId`.
  Nunca dado pessoal: o motor publica só ids;
- o motor emite antes de confirmar. Se a emissão falhar, o provedor deve devolver
  o evento depois de um prazo, e entregar o mesmo evento duas vezes é aceitável;
- `buscarCards(ctx, quadroRef, { ids, filtros })` relê os cards apontados, com as
  permissões de quem pede. Quem faltar sai da tela.

### Ser chamado por outro módulo: `apiPublica`

Um módulo que outro precisa chamar (ex.: o atendimento criando pessoa e
oportunidade no CRM, C3 em `docs/bot/contratos.md`) expõe um objeto só de
funções no campo opcional `apiPublica`. Quem chama nunca importa arquivo do
dono: pede a API ao registro do core, depois de `registrarModulos`:

```js
import { obterApiPublica } from '#core/registry/modules.js';

const crm = obterApiPublica('crm');
await crm.identificarOuCriarPessoa(ator, { canal: 'whatsapp', telefone });
```

- `assertModule` confere ao subir: objeto (não array), não vazio, e todo valor
  é função. O typedef é `ApiPublica` em `src/core/types/module.js`.
- `obterApiPublica(key)` lança se o módulo não está registrado ou não expõe API.
- Cada função recebe o `Ator` (C2) e o tenant vem **só** dele, nunca de um
  argumento solto. A função confere a ação (`exigir`) e chama os services do
  próprio módulo, para que regras, histórico, outbox e autoria sejam os mesmos
  das rotas. Ela confere também o módulo ativo no tenant do ator, porque não
  passa pelo `exigirModuloAtivo` do HTTP.
- Erros saem como `AppError` (400 de validação, 403, 404, 409), como nas rotas.
- O exemplo de referência é `src/modules/nucleo/crm/public-api.js`, com a lógica
  em `services/api-publica.service.js`.

### Autorizar leitura de arquivo: `autorizarArquivo`

Um módulo que guarda arquivo no armazenamento privado do core
(`#core/armazenamento/armazenamento.js`, C5 em `docs/bot/contratos.md`) decide
quem pode ler o arquivo pelo campo opcional `autorizarArquivo`:

```js
autorizarArquivo(ator, { arquivoId, tenantId, modulo }); // -> boolean | Promise<boolean>
```

- `urlAssinada` acha o arquivo no tenant pela RLS (outro tenant ou inexistente
  dá 404) e só então chama o gancho do módulo gravado no arquivo (`modulo`).
  `tenantId` e `modulo` são os do arquivo.
- Só `true` libera. Módulo sem o gancho, gancho que devolve outra coisa ou que
  lança: 403.
- `assertModule` exige função, se o campo vier. O typedef é `AutorizarArquivo`
  em `src/core/types/module.js`; o core acha o gancho por
  `autorizadorDeArquivo(key)` (`#core/registry/modules.js`).
- O exemplo é o do atendimento (`services/arquivos.service.js`): por enquanto
  libera só pessoa do tenant, nunca o BOT.

### Anonimizar o titular: `anonimizarTitular`

Um módulo que guarda dado pessoal de uma pessoa do CRM (C4 em
`docs/bot/contratos.md`) apaga esse dado quando o CRM anonimiza a pessoa, pelo
campo opcional `anonimizarTitular`:

```js
anonimizarTitular({ tenantId, pessoaId }); // -> Promise<{ afetados: Record<string, number> }>
```

- Não há evento `titular.anonimizado` à parte: na mesma transação em que
  anonimiza, o CRM chama `registrarPendencias(tx, { tenantId, pessoaIds })`
  (`#core/anonimizacao/anonimizacao.js`), que grava uma pendência por pessoa
  (cada uma da cadeia mesclada) e por módulo com o gancho
  (`anonimizacao_pendente`, migration 0055). Se a pendência não grava, a
  anonimização é desfeita. O `person.anonymized` do outbox (C1) segue para
  quem só precisa do aviso (Kanban, quadro).
- O job do core (`processarPendencias`, no `worker:crm`, a cada minuto) chama
  o gancho até dar certo: 1, 5, 15, 60 e 240 min de espera depois de cada
  falha; na 5ª, aviso único aos DONOs; depois, a cada 6 h. A gestão vê o que
  falta em `GET /anonimizacoes/pendentes`.
- O gancho é **idempotente**: a segunda chamada devolve contagens zeradas, sem
  erro. Roda mesmo com o módulo desligado no tenant. Mídia sai pelo
  armazenamento do core (C5), fora da transação do banco.
- `afetados` são **só contagens** (inteiros >= 0): vão para o `audit_log` do
  core (`acao = anonimizacao_modulo`), uma vez por pendência; outra coisa é
  descartada. Erro lançado vira o código guardado na pendência (`code` ou
  `name`, nunca a mensagem).
- `assertModule` exige função, se o campo vier. O typedef é
  `AnonimizarTitular` em `src/core/types/module.js`; o core lista os ganchos
  por `anonimizadoresDeTitular()` (`#core/registry/modules.js`). Todo processo
  que anonimiza ou roda o job registra os módulos (`registrarModulos`).
- O exemplo é o do atendimento (`services/anonimizacao.service.js`). O CRM
  não tem o gancho: ele mesmo já anonimizou.

### Configuração por tenant: `configuracoes`

Regra do negócio que o dono pode mudar (limites, modelos, textos, prazos) não
fica fixa no código: vira uma **chave de configuração** por tenant (S2-A18),
declarada no campo opcional `configuracoes` e lida e gravada por
`#core/configuracao-tenant`:

```js
{
  id: 'crm.funis.limite',          // estável, prefixado pela key; é o que fica no banco
  descricao: 'Quantos funis a empresa pode ter',
  esquema: z.number().int().min(1), // Zod do valor na versão atual
  versaoEsquema: 1,                 // sobe quando o formato muda
  padroes: { generico: 5 },         // por segmento: generico (obrigatório), clinica, tatuagem
  migrar: (valor, deVersao) => valor, // obrigatória a partir da versão 2
}
```

- O módulo lê com `lerConfiguracao(tenantId, id)`: o valor do tenant (migrado
  ao esquema atual) ou o padrão do segmento. Cache de 30 s, invalidado na
  gravação. Valor gravado que não passa mais no esquema cai no padrão.
- Gravar é `salvarConfiguracao(tenantId, id, valor, ator)`: valida pelo
  esquema e grava nova versão no histórico e na linha atual, na mesma
  transação. Só DONO (ou ator `sistema`); o bot nunca. Restaurar cria versão
  nova com o conteúdo da antiga; o histórico nunca é apagado.
- A tela usa as rotas do core `/configuracoes/:chave` (DONO e OPERADOR leem; só
  DONO grava e restaura); o módulo dono da chave precisa estar contratado.
- `assertModule` confere no boot: prefixo, esquema, versão, `migrar` e que todo
  padrão passa no próprio esquema. Exemplo: `crm/schemas/configuracoes-tenant.schema.js`.

### Publicar eventos: `fonteDeEventos`

Um módulo que grava eventos (outbox na própria transação, como o
`modulo_crm.crm_event`) os expõe aos consumidores de `#core/eventos` (C1,
`docs/bot/contratos.md`) pelo campo opcional `fonteDeEventos`. O core não lê
tabela de módulo: lê por aqui, e acha a fonte pela `key` do módulo
(`fonteDeEventos(key)`, `#core/registry/modules.js`). O contrato está em
`src/core/types/module.js` (`FonteDeEventos`, `EventoCRM`) e `assertModule`
exige as quatro funções:

- `tenantsComEventos({ desdeTxid, ateTxid })`: tenants com evento de `txid`
  em `[desdeTxid, ateTxid)` (nulo: sem limite daquele lado);
- `ler({ tenantId, depois, ateTxid, limite })`: até `limite` eventos do
  tenant com `(txid, seq) > depois` e `txid < ateTxid`, em ordem `(txid, seq)`;
- `lerPorIds({ tenantId, ids })`: para reprocessar a lista de falhos;
- `limpar({ tenantId, ate, antesDe, preservar })`: apaga `(txid, seq) <= ate`
  criados antes de `antesDe`, menos os ids de `preservar`. Devolve quantos.

Regras:

- **Posição é `(txid, seq)`**, nunca a hora: `txid` é o id da transação que
  gravou (`xid8`, `DEFAULT pg_current_xact_id()`) e `seq` a ordem de gravação
  (`bigint` identity, desempata eventos da mesma transação). Os dois trafegam
  como texto. O core só pede `txid` abaixo do xmin do banco, ponto em que toda
  transação anterior já terminou. `seq` zerado numa posição quer dizer "antes
  de todo evento deste txid";
- cada evento sai como `EventoCRM`:
  `{ id, tenantId, tipo, entidade: { tipo, id }, chaves, criadoEm }`, mais o
  `txid` e o `seq`. `chaves` são só valores string e
  nunca dado pessoal;
- é leitura de job, sem usuário, entre tenants: o adapter usa o cliente
  administrativo e filtra `tenant_id` sempre que o assunto é um tenant.

Quem consome registra um consumidor no processo
(`registrarConsumidor({ nome, fonte, tipos, lote, handler, retemEventos })`,
`#core/eventos/eventos.js`). A entrega é at-least-once e em ordem por tenant:
o handler precisa ser idempotente. Depois de 5 falhas seguidas, o evento vai
para `evento_falho`, o cursor segue e os DONOs ativos recebem um aviso (no
máximo um a cada 24 h por consumidor e tenant). O quadro comercial do CRM é o
consumidor `quadro`, que entrega fora do handler (`reservarLote` /
`confirmarLote`).

## 8. Testes esperados

No mínimo, todo `service` tem teste unitário mockando o próprio `adapter`
(nunca o banco real) — ver [`leads.service.test.js`](src/modules/nucleo/crm/services/leads.service.test.js)
como referência: `vi.mock('../adapters/xxx.repository.js', () => ({ ... }))`.

Módulo novo não precisa de teste de RLS próprio — os bloqueadores de CI
(seção 5) já cobrem **qualquer** tabela de **qualquer** schema
automaticamente, contanto que a tabela siga o modelo de RLS obrigatório.
Testes que usam banco se chamam `*.db.test.js`.

## 9. Registrando um módulo novo

Único lugar do repositório onde módulos são listados:
`src/api/modules.js`, array `MODULES`. Adicionar um módulo = adicionar uma
linha:

```js
import { meuModuloNovoModule } from '#modules/nucleo/meu-modulo-novo/index.js';

export const MODULES = [
  crmModule,
  kanbanUniversalModule,
  // ...
  meuModuloNovoModule, // <- nova linha
];
```

Nada em `src/api/app.js` precisa mudar — o loop que registra módulos já itera
`MODULES` genericamente, chamando `assertModule` e `registerRoutes` para
cada um. `assertUniqueModuleKeys` garante que duas `key` iguais quebram o
boot, não silenciosamente sobrescrevem uma rota.

O `core` não importa `#api/modules.js` (core só depende de core/shared). Quem
precisa da lista no core (provisionamento, catálogo de flags, reconcile) lê
de `#core/registry/modules.js`, que `buildApp` preenche com
`registrarModulos(modules)`. Script que usa o core fora do servidor (ex:
`scripts/create-tenant.js`) chama `registrarModulos(MODULES)` antes.

## 10. Checklist antes de considerar um módulo pronto

- [ ] Estrutura de pastas segue a seção 2
- [ ] Nenhuma camada importa fora da direção da seção 3
- [ ] `getTenantClient()` só aparece em `adapters/`, sempre com
      `WHERE tenant_id = ...` explícito e `$queryRaw`/`$executeRaw` como
      tagged template
- [ ] Toda tabela nova tem RLS + policy (seção 5) e `pnpm test:rls-coverage`,
      `pnpm test:fk-coverage` e `pnpm test:tenant-isolation` passam em banco de
      teste
- [ ] Nenhum import relativo sai da pasta do módulo; nenhum import de outro
      módulo
- [ ] `index.js` exporta um objeto `Module` válido e está listado em
      `api/modules.js`
- [ ] `service` tem teste unitário mockando o `adapter`
- [ ] `pnpm lint` passa sem erro
