-- S2-A18 (docs/sprint-2_1.md, seção 9): configuração por tenant, para nenhuma
-- regra do negócio ficar fixa no código. Código em `src/core/configuracao-tenant/`.
--
-- Decisões:
--   * Duas tabelas no `public` (é do core, não de um módulo):
--     - `configuracao_tenant`: o valor que vale hoje, uma linha por
--       (tenant, chave). Sem linha, vale o padrão do segmento, que mora no
--       código da chave (não é gravado aqui).
--     - `configuracao_tenant_versao`: o histórico, uma linha por gravação, com
--       quem (`usuario_id`; nulo = sistema) e quando (`criado_em`). Restaurar
--       cria uma versão NOVA com o conteúdo da antiga (`origem = restauracao`,
--       `restaurada_de`): o histórico nunca é apagado nem reescrito.
--   * A versão atual (`configuracao_tenant.versao`) é o número da última linha
--     do histórico; as duas mudam na mesma transação, sob uma trava por
--     (tenant, chave) (`pg_advisory_xact_lock`), então duas gravações
--     simultâneas viram versões seguidas, nunca a mesma.
--   * `versao_esquema`: a versão do esquema Zod em que o valor foi gravado. O
--     código migra na leitura o que estiver numa versão antiga.
--   * `chave` é o id estável da chave (`crm.funis.modelos`); quem valida que a
--     chave existe e o formato do valor é o código. O banco só garante o
--     formato do id e que o valor é JSON.
--   * RLS por `tenant_id`, com WITH CHECK. O `app_tenant` lê e grava a atual
--     (SELECT, INSERT, UPDATE) e só lê e acrescenta o histórico (SELECT,
--     INSERT): nem UPDATE nem DELETE no histórico. As linhas saem com o tenant
--     (CASCADE).
--   * FK composta para `usuarios (tenant_id, id)` (UNIQUE da 0008): o autor é
--     sempre do mesmo tenant. Excluir o usuário só zera o autor
--     (`SET NULL (coluna)`, Postgres 15+): o histórico fica.
--
-- Número 0106: o próximo livre depois da 0105.

CREATE TABLE public.configuracao_tenant (
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  chave VARCHAR(100) NOT NULL,
  versao INTEGER NOT NULL,
  versao_esquema INTEGER NOT NULL,
  valor JSONB NOT NULL,
  atualizado_por UUID,
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  PRIMARY KEY (tenant_id, chave),
  CONSTRAINT fk_configuracao_tenant_autor FOREIGN KEY (tenant_id, atualizado_por)
    REFERENCES usuarios (tenant_id, id) ON DELETE SET NULL (atualizado_por),
  CONSTRAINT chk_configuracao_tenant_chave
    CHECK (chave ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$'),
  CONSTRAINT chk_configuracao_tenant_versao CHECK (versao >= 1),
  CONSTRAINT chk_configuracao_tenant_versao_esquema CHECK (versao_esquema >= 1)
);

CREATE TABLE public.configuracao_tenant_versao (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  chave VARCHAR(100) NOT NULL,
  versao INTEGER NOT NULL,
  versao_esquema INTEGER NOT NULL,
  valor JSONB NOT NULL,
  -- Quem gravou; nulo = sistema (job, reconcile).
  usuario_id UUID,
  origem VARCHAR(20) NOT NULL DEFAULT 'edicao',
  -- Na restauração, a versão cujo conteúdo foi copiado.
  restaurada_de INTEGER,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT uq_configuracao_tenant_versao UNIQUE (tenant_id, chave, versao),
  CONSTRAINT fk_configuracao_tenant_versao_autor FOREIGN KEY (tenant_id, usuario_id)
    REFERENCES usuarios (tenant_id, id) ON DELETE SET NULL (usuario_id),
  CONSTRAINT chk_configuracao_tenant_versao_chave
    CHECK (chave ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$'),
  CONSTRAINT chk_configuracao_tenant_versao_numero CHECK (versao >= 1),
  CONSTRAINT chk_configuracao_tenant_versao_esquema CHECK (versao_esquema >= 1),
  CONSTRAINT chk_configuracao_tenant_versao_origem
    CHECK (origem IN ('edicao', 'restauracao')),
  CONSTRAINT chk_configuracao_tenant_versao_restaurada
    CHECK ((origem = 'restauracao') = (restaurada_de IS NOT NULL))
);

ALTER TABLE public.configuracao_tenant ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.configuracao_tenant
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);

ALTER TABLE public.configuracao_tenant_versao ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.configuracao_tenant_versao
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);

-- `public` não tem default privileges pro app_tenant (migration 0004).
GRANT SELECT, INSERT, UPDATE ON public.configuracao_tenant TO app_tenant;
GRANT SELECT, INSERT ON public.configuracao_tenant_versao TO app_tenant;
