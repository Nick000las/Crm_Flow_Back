---
name: backend
description: Camadas, rotas, validação, autorização e erros do backend. Usar ao criar ou alterar controller, service, repository ou schema em src/; combine com a skill da área (crm, kanban, atendimento, agenda).
---

# Backend: rota, service e repository

## Regras

O lint cobre: direção das camadas, import entre módulos, SQL fora do repository, `*Unsafe`, `@file`, ordem de imports e número mágico.

Camadas:

- Controller só faz `schema.parse`, chama o service e responde com `sendSuccess`.
- Service decide permissão e regra, coordena e lança `AppError`.
- Repository só lê e grava; devolve dado ou resultado, nunca decide.
- Dê nome de domínio a cada operação do repository.
- Nomeie pelo papel: `*.repository.js` (banco), `*.adapter.js` (fila, integração), `*.provider.js` (serviço externo), `*.sql.js` (fragmento SQL).
- Rota de plataforma fica em `src/api/routes`; infraestrutura em `src/core`; utilitário sem regra de produto em `src/shared`.
- Olhe um recurso vizinho antes de criar abstração, pasta ou helper.

Entrada e saída:

- Valide body, params e query com Zod, com limite de tamanho em todo texto e lista.
- Tire o teto de `TEXT_LIMITS` e `LIST_LIMITS` (`src/shared/constants/index.js`); coluna ou tela com limite menor manda no do campo, e nunca recuse dado já gravado.
- Escreva a mensagem de validação por campo e em português: o front mostra `error.fields` junto do campo.
- Use código de `src/shared/http/error-codes.js`; código novo entra lá, código existente não muda.
- Limite e texto de negócio que o dono pode mudar viram chave em `Module.configuracoes`, não constante.

Autorização:

- Use `requireRole` antes de `exigirFeature`; login e módulo contratado já vêm de `src/api/app.js`.
- Libere por lista de papéis (`PAPEIS_GESTAO`), nunca por exclusão.
- Revalide o acesso ao recurso real, inclusive em recurso indireto (comentário, anexo, vínculo).
- Valide acesso e dependências da exclusão na mesma transação; não crie campo `confirmed` na API.

Entrega:

- Relate o que mudou, o que passou e o que não foi executado.
- Mudou regra, flag ou limite de produto: atualize o arquivo da área em `docs/produto/`.

## Exemplar

Recurso completo a copiar (catálogo do CRM); registre a rota no `index.js` do módulo:

- Rota: `src/modules/nucleo/crm/controllers/catalogo.controller.js`
- Schema: `src/modules/nucleo/crm/schemas/catalogo.schema.js`
- Service: `src/modules/nucleo/crm/services/catalogo.service.js`
- Repository: `src/modules/nucleo/crm/adapters/crm-catalogo.repository.js`
- Testes: `src/modules/nucleo/crm/services/catalogo.service.test.js` e `src/modules/nucleo/crm/controllers/catalogo.routes.test.js`

## Armadilhas

- `pnpm lint:fix` reescreve o repositório inteiro, inclusive o que outra pessoa está editando. Use `pnpm exec eslint --fix <arquivos>` e `pnpm exec prettier --write <arquivos>`.
- Flag antes do papel faz o OPERADOR receber `FEATURE_NOT_ENABLED` em vez de `FORBIDDEN` em rota de gestão.
- `Prisma.raw` não parametriza: só com texto fixo do código.
- Arquivo solto fora de `services/`, `controllers/` e `adapters/` escapa das regras de camada do lint: mantenha-o puro, sem banco nem HTTP.
- Não desligue regra de lint nem reformate arquivo sem relação com a tarefa.
- Vai abrir transação, usar `Promise.all` ou publicar evento: leia [transações](../../patterns/transacoes.md).

## Validar

- Testes da pasta alterada e a validação padrão do [AGENTS.md](../../AGENTS.md).
