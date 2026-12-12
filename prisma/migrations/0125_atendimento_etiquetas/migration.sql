-- S2-A07 (INB-20): catálogo de etiquetas de CONVERSA do atendimento.
--
-- Não é a tag da PESSOA do CRM (`modulo_crm`, fonte `crm`): a etiqueta da conversa organiza o
-- inbox ("Reclamação", "Aguardando pagamento"), é do atendimento e vale só para aquela conversa.
--
-- Decisões:
--   * O catálogo é do tenant: o dono cria, renomeia, troca a cor e desativa. Nunca se apaga
--     (o vínculo histórico continua legível); desativada não se aplica de novo.
--   * Nome único por tenant sem diferenciar maiúscula, acento fica (o dono vê o que digitou).
--     O bot só aplica etiqueta que existe aqui: nunca cria.
--   * A cor é a CHAVE de uma paleta fixa (a tela mapeia para o tema); texto livre de cor não
--     entra no banco.
--   * O limite de etiquetas por tenant (50) é do service, sob lock por tenant (advisory), para
--     duas criações ao mesmo tempo não passarem do teto.

CREATE TABLE modulo_atendimento.etiquetas (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  nome VARCHAR(30) NOT NULL,
  cor VARCHAR(20) NOT NULL DEFAULT 'cinza',
  ativa BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  UNIQUE (tenant_id, id),
  CONSTRAINT chk_atendimento_etiquetas_nome
    CHECK (nome = btrim(nome) AND char_length(nome) BETWEEN 1 AND 30),
  CONSTRAINT chk_atendimento_etiquetas_cor
    CHECK (cor IN ('cinza', 'vermelho', 'laranja', 'amarelo', 'verde', 'azul', 'roxo', 'rosa'))
);
CREATE UNIQUE INDEX uq_atendimento_etiquetas_nome
  ON modulo_atendimento.etiquetas (tenant_id, lower(nome));

CREATE TRIGGER trg_atendimento_etiquetas_updated_at
  BEFORE UPDATE ON modulo_atendimento.etiquetas
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

-- RLS e GRANT. Sem DELETE: etiqueta não se apaga, desativa.
ALTER TABLE modulo_atendimento.etiquetas ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.etiquetas
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE ON modulo_atendimento.etiquetas TO app_tenant;
REVOKE DELETE ON modulo_atendimento.etiquetas FROM app_tenant;
