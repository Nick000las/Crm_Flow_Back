-- M8.1 da sprint de negócio (docs/negocio/plano-sprint-negocio.md): regra de negócio
-- configurável por tenant, versionada (a camada "S2-A18" que o dono pediu em 21/12/2026).
--
-- A regra tem um rascunho em edição e versões imutáveis (padrão `crm_form` +
-- `crm_form_version`). Ativar copia o rascunho para uma versão nova; o que uma regra faz
-- lê-se sempre da versão ativa, então editar só vale dali em diante. O `tipo` é o do
-- registro dos módulos (`Module.tiposDeRegra`); o esquema de `dados` é do tipo, não do banco.
CREATE TABLE public.regra_tenant (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  tipo TEXT NOT NULL,
  nome VARCHAR(80) NOT NULL,
  -- O que o DONO está editando; some ao ativar. Nulo = nada pendente.
  rascunho JSONB,
  -- O que o cliente escreveu em português, se a regra nasceu de um texto (M8.2).
  texto_original TEXT,
  -- Quem criou o rascunho: o próprio DONO ou o assistente (M8.2).
  origem TEXT NOT NULL DEFAULT 'dono',
  versao_ativa INTEGER,
  criada_por UUID,
  arquivada_em TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT chk_regra_tenant_tipo CHECK (char_length(tipo) BETWEEN 1 AND 80),
  CONSTRAINT chk_regra_tenant_nome CHECK (char_length(btrim(nome)) BETWEEN 1 AND 80),
  CONSTRAINT chk_regra_tenant_texto CHECK (texto_original IS NULL OR char_length(texto_original) <= 2000),
  CONSTRAINT chk_regra_tenant_origem CHECK (origem IN ('dono', 'assistente')),
  CONSTRAINT chk_regra_tenant_ativa CHECK (versao_ativa IS NULL OR versao_ativa >= 1),
  CONSTRAINT chk_regra_tenant_arquivada_sem_ativa CHECK (arquivada_em IS NULL OR versao_ativa IS NULL),
  CONSTRAINT fk_regra_tenant_criada_por FOREIGN KEY (tenant_id, criada_por)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (criada_por)
);

-- O nome vale entre as regras que não foram arquivadas.
CREATE UNIQUE INDEX uq_regra_tenant_nome ON public.regra_tenant (tenant_id, lower(nome))
  WHERE arquivada_em IS NULL;
CREATE INDEX idx_regra_tenant_tipo ON public.regra_tenant (tenant_id, tipo)
  WHERE arquivada_em IS NULL;

CREATE TRIGGER trg_regra_tenant_updated_at BEFORE UPDATE ON public.regra_tenant
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

ALTER TABLE public.regra_tenant ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.regra_tenant
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
-- Sem DELETE: arquivar é `arquivada_em`; as versões ficam para quem as usou.
GRANT SELECT, INSERT, UPDATE ON public.regra_tenant TO app_tenant;

CREATE TABLE public.regra_tenant_versao (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  regra_id UUID NOT NULL,
  versao INTEGER NOT NULL,
  dados JSONB NOT NULL,
  texto_original TEXT,
  origem TEXT NOT NULL,
  -- Se a versão veio de "restaurar", de qual número.
  restaurada_de INTEGER,
  criada_por UUID,
  confirmada_por UUID,
  criada_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, regra_id, versao),
  CONSTRAINT chk_regra_tenant_versao_numero CHECK (versao >= 1),
  CONSTRAINT chk_regra_tenant_versao_origem CHECK (origem IN ('dono', 'assistente')),
  CONSTRAINT fk_regra_tenant_versao_regra FOREIGN KEY (tenant_id, regra_id)
    REFERENCES public.regra_tenant (tenant_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_regra_tenant_versao_criada_por FOREIGN KEY (tenant_id, criada_por)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (criada_por),
  CONSTRAINT fk_regra_tenant_versao_confirmada_por FOREIGN KEY (tenant_id, confirmada_por)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (confirmada_por)
);

-- Versão é imutável depois de gravada. Só a exclusão em cascata (tenant ou regra) a remove.
CREATE FUNCTION public.regra_tenant_versao_imutavel() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  -- O SET NULL do FK de usuário (usuário excluído) é a única mudança permitida.
  IF NEW.dados IS DISTINCT FROM OLD.dados
    OR NEW.versao IS DISTINCT FROM OLD.versao
    OR NEW.regra_id IS DISTINCT FROM OLD.regra_id
    OR NEW.texto_original IS DISTINCT FROM OLD.texto_original
    OR NEW.origem IS DISTINCT FROM OLD.origem
    OR NEW.restaurada_de IS DISTINCT FROM OLD.restaurada_de THEN
    RAISE EXCEPTION 'regra_tenant_versao é imutável depois de gravada';
  END IF;

  RETURN NEW;
END;
$$;
CREATE TRIGGER trg_regra_tenant_versao_imutavel BEFORE UPDATE ON public.regra_tenant_versao
  FOR EACH ROW EXECUTE FUNCTION public.regra_tenant_versao_imutavel();

ALTER TABLE public.regra_tenant_versao ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.regra_tenant_versao
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT ON public.regra_tenant_versao TO app_tenant;

-- A versão ativa tem de existir (FK composto; nulo é livre).
ALTER TABLE public.regra_tenant
  ADD CONSTRAINT fk_regra_tenant_versao_ativa FOREIGN KEY (tenant_id, id, versao_ativa)
    REFERENCES public.regra_tenant_versao (tenant_id, regra_id, versao);
