# Isolamento entre empresas (RLS)

Por que é assim, para não "consertar" o que é de propósito.

- `getTenantClient` conecta como `app_tenant`, que não é dono das tabelas: o RLS é garantia do Postgres, não convenção do código.
- `DATABASE_URL` conecta como dono, que ignora o RLS. Por isso não existe fallback: sem `TENANT_DATABASE_URL`, a operação falha.
- O `WHERE tenant_id = ...` explícito continua obrigatório: é a segunda barreira e ajuda o índice.
- `getTenantClient` abre uma transação e define `app.current_tenant` só nela: consulta fora do callback não tem empresa.
- Importar um service não exige banco configurado: a conexão nasce no primeiro uso.

## Onde `getAdminClient` pode

- Provisionamento e painel MASTER.
- Metadado de plataforma em `public.tenants`, com `tenantId` explícito (ex.: fuso). Não dê acesso a essa tabela ao `app_tenant`.
- Descobrir empresas ativas em worker; o trabalho de cada uma volta para `getTenantClient`.
- Achar a empresa em rota pública ou webhook, devolvendo só o `tenant_id`.
- Consumo de eventos entre empresas em `#core/eventos` e nas fontes de eventos, só com ids.

Qualquer outro uso com dado de negócio é falha de segurança.

## Exemplar

- Gateway: `src/core/db/tenantClient.js`
- Repository: `src/modules/nucleo/crm/adapters/crm-catalogo.repository.js`

Como criar tabela com RLS: [banco](../skills/banco/SKILL.md).
