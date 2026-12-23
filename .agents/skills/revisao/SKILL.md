---
name: revisao
description: Roteiro de revisão antes do merge (segurança, isolamento entre empresas, contratos, transações). Usar quando pedirem revisão de diff, PR ou auditoria; não usar para implementar.
---

# Revisão de diff ou PR

## Regras

Confira só o que o diff toca. A regra completa vive no link.

1. Isolamento: alguma consulta escapa do `getTenantClient` ou do `tenant_id` explícito, ou usa `getAdminClient` com dado de negócio? [multi-tenant](../../references/multi-tenant.md)
2. Identidade: algum `tenantId`, `userId`, papel ou autor vem do cliente?
3. Autorização: papel antes da flag, recurso indireto revalidado, exclusão protegida? [backend](../backend/SKILL.md)
4. CRM: pipeline oculto (D4) ou campo oculto vaza em lista, total, busca, exportação ou evento? [crm](../crm/SKILL.md)
5. Kanban: `leitor` consegue alterar algo? [kanban](../kanban/SKILL.md)
6. Sessão: os cookies de empresa e MASTER seguem separados? [plataforma](../plataforma/SKILL.md)
7. Transação: há chamada externa dentro dela, evento antes do commit, ou validação e gravação separadas? [transações](../../patterns/transacoes.md)
8. Vazamento: log, erro, e-mail ou evento leva dado pessoal, token ou SQL? [logs](../../patterns/logs-e-dado-pessoal.md)
9. Contrato: resposta, código de erro ou evento mudou sem alinhar com o front? [contratos](../../references/contratos-com-o-front.md)
10. Migration: nova, compatível com o código anterior, com RLS, FK e grants? [banco](../banco/SKILL.md)
11. Rota pública, webhook ou upload: tem limite, assinatura e resposta que não revela nada?
12. Testes cobrem o caso negado (outra empresa, papel errado, conflito)?
13. `.agents/` e `docs/produto/` acompanham a mudança?

## Exemplar

- Achado: arquivo e linha, cenário que quebra, consequência e correção, do mais grave ao menos.

## Armadilhas

- Confirme cada achado no código; separe fato de suspeita.
- Não aponte estilo que o lint cobre nem problema antigo fora do diff.
- `/security-review` é obrigatório em autenticação, tenant, upload, webhook e rota pública (`.github/pull_request_template.md`).

## Validar

- Rode a validação padrão do [AGENTS.md](../../AGENTS.md) e diga o que não pôde ser executado.
