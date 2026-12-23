-- Papéis, extensões e dono do banco, antes das migrations. Idempotente: rodar de novo troca
-- as senhas pelas do ambiente. Precisa de superusuário (a extensão `vector` exige).
--
-- - `neondb_owner`: dono do banco e das tabelas. O nome é o do Neon porque as migrations fazem
--   `ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner`. Aqui NÃO é superusuário.
-- - `app_tenant`: preso ao RLS. Criado aqui, a migration 0004 não cria com a senha fixa dela.
\set ON_ERROR_STOP on
\getenv senha_dono DB_OWNER_PASSWORD
\getenv senha_tenant APP_TENANT_PASSWORD

-- Senha não vai para o log do servidor se um comando falhar.
SET log_min_error_statement = panic;
SET log_statement = 'none';

SELECT 'CREATE ROLE neondb_owner'
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'neondb_owner') \gexec
SELECT 'CREATE ROLE app_tenant'
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'app_tenant') \gexec

ALTER ROLE neondb_owner LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION
  PASSWORD :'senha_dono';
ALTER ROLE app_tenant LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION
  PASSWORD :'senha_tenant';

ALTER DATABASE :"DBNAME" OWNER TO neondb_owner;
ALTER DATABASE :"DBNAME" SET timezone TO 'UTC';
REVOKE ALL ON DATABASE :"DBNAME" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"DBNAME" TO app_tenant;

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- `app_tenant` dentro de outro papel poderia herdar acesso que ignora o RLS.
DO $$
BEGIN
  IF EXISTS (
    SELECT FROM pg_auth_members WHERE member = 'app_tenant'::regrole
  ) THEN
    RAISE EXCEPTION 'app_tenant é membro de outro papel; remova com REVOKE antes de seguir';
  END IF;
END
$$;
