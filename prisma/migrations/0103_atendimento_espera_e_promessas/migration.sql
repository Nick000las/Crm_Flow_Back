-- S1-C02 (ENT-03) e S1-C07 (BC-05, SEG-04): configurações do bot por tenant.
--
-- Decisões:
--   * Espera para juntar as mensagens picadas: coluna em `config_bot` (0092), como
--     as instruções (0102). Em segundos, padrão 8 (o valor fixo de antes), de 2 a
--     30: abaixo de 2 s o cliente que escreve picado recebe resposta no meio da
--     frase; acima de 30 s o bot parece fora do ar. Sem linha em `config_bot` =
--     8 s. Gravar a espera cria a linha com `ligado = FALSE` (não liga o bot).
--     GRANT e RLS de `config_bot` já existem (0092); a coluna herda os dois.
--   * Promessas proibidas do dono: tabela própria, uma linha por termo, somada à
--     lista padrão do código (`PROMESSAS_PROIBIDAS_PADRAO`) e aos termos que o
--     dono ainda escreve nas instruções ("Não prometa: ..."), que continuam
--     valendo. Gravar a tela substitui a lista inteira do tenant (como 0100).
--   * `ordem` é a posição na lista (0 a 29); o limite de 30 termos e o de 3 a 80
--     caracteres são do service (400 com o campo); os CHECKs são a rede de
--     segurança. Repetidos (sem diferenciar maiúscula e acento) são recusados no
--     service, porque a comparação sem acento não cabe num índice simples.
--   * `atualizado_por` é do mesmo tenant (FK composta); zera se o usuário sair.

ALTER TABLE modulo_atendimento.config_bot
  ADD COLUMN espera_agrupar_segundos SMALLINT NOT NULL DEFAULT 8;

ALTER TABLE modulo_atendimento.config_bot
  ADD CONSTRAINT chk_atendimento_config_bot_espera
  CHECK (espera_agrupar_segundos BETWEEN 2 AND 30);

CREATE TABLE modulo_atendimento.promessas_proibidas (
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  ordem SMALLINT NOT NULL,
  texto VARCHAR(80) NOT NULL,
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  atualizado_por UUID,

  PRIMARY KEY (tenant_id, ordem),
  CONSTRAINT chk_atendimento_promessas_proibidas_ordem CHECK (ordem BETWEEN 0 AND 29),
  CONSTRAINT chk_atendimento_promessas_proibidas_texto CHECK (length(btrim(texto)) BETWEEN 3 AND 80),
  CONSTRAINT fk_atendimento_promessas_proibidas_usuario FOREIGN KEY (tenant_id, atualizado_por)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (atualizado_por)
);

-- RLS e GRANT.
ALTER TABLE modulo_atendimento.promessas_proibidas ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON modulo_atendimento.promessas_proibidas
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE, DELETE ON modulo_atendimento.promessas_proibidas TO app_tenant;
