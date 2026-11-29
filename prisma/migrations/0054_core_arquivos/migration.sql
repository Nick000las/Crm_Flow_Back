-- B5 (docs/bot/contratos.md, C5; S0-07): armazenamento privado de arquivos.
-- Tabelas do core em `public`, usadas por qualquer módulo (o primeiro é o
-- atendimento, que põe a FK de `mensagens.arquivo_id` na 0071).
--
-- Decisões:
--   * O objeto no provedor tem a chave `tenantId/modulo/arquivoId`, sem nome
--     original. A linha existe mesmo quando o envio não aconteceu
--     (`indisponivel`, com `motivo`), para a conversa saber que houve mídia.
--   * Nada é apagado de verdade: excluir marca `excluido` e a data. Se o
--     provedor falhou ao apagar, `exclusao_pendente` fica ligado e o worker
--     do atendimento tenta de novo. A exclusão do tenant leva as linhas
--     (CASCADE), mas não os objetos no provedor: o B8 apaga antes.
--   * O uso por tenant é uma tabela (`armazenamento_uso`), atualizada na
--     mesma transação que grava ou exclui o arquivo, e não um SUM: a cota é
--     conferida a cada arquivo novo e a soma por tenant é lida pelo admin;
--     com a tabela, as duas leituras custam uma linha por tenant, não uma
--     por arquivo.
--   * O controle "já avisei hoje" do alerta de cota é uma tabela de
--     plataforma, sem tenant: mais de uma instância pode disparar o alerta.

CREATE TABLE public.arquivos (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  -- `key` do módulo dono (ex.: `atendimento`); é ele quem autoriza a leitura.
  modulo VARCHAR(64) NOT NULL,
  -- MIME sem parâmetros, da lista aceita.
  mime VARCHAR(100) NOT NULL,
  -- Contado na leitura do conteúdo, nunca o informado por quem envia.
  tamanho_bytes BIGINT NOT NULL,
  chave TEXT NOT NULL,
  estado VARCHAR(20) NOT NULL,
  motivo VARCHAR(30),
  retencao_ate TIMESTAMPTZ,
  exclusao_pendente BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  excluido_em TIMESTAMPTZ,

  UNIQUE (tenant_id, id),
  CONSTRAINT uq_arquivos_chave UNIQUE (chave),
  CONSTRAINT chk_arquivos_tamanho CHECK (tamanho_bytes >= 0),
  CONSTRAINT chk_arquivos_estado CHECK (estado IN ('disponivel', 'indisponivel', 'excluido')),
  CONSTRAINT chk_arquivos_motivo
    CHECK (motivo IS NULL OR motivo IN ('sem_provedor', 'cota_estourada', 'falha_provedor')),
  -- Indisponível sempre diz o porquê; disponível nunca tem motivo. O excluído
  -- guarda o motivo que tinha.
  CONSTRAINT chk_arquivos_motivo_estado CHECK (
    (estado = 'indisponivel' AND motivo IS NOT NULL)
    OR (estado = 'disponivel' AND motivo IS NULL)
    OR estado = 'excluido'
  ),
  CONSTRAINT chk_arquivos_excluido_em CHECK ((estado = 'excluido') = (excluido_em IS NOT NULL)),
  CONSTRAINT chk_arquivos_exclusao_pendente CHECK (NOT exclusao_pendente OR estado = 'excluido')
);
-- Lote por tenant e módulo (C4, retenção do B8).
CREATE INDEX idx_arquivos_tenant_modulo ON public.arquivos (tenant_id, modulo)
  WHERE estado <> 'excluido';
CREATE INDEX idx_arquivos_retencao ON public.arquivos (retencao_ate)
  WHERE retencao_ate IS NOT NULL AND estado <> 'excluido';
-- Reprocessamento das exclusões que o provedor recusou.
CREATE INDEX idx_arquivos_exclusao_pendente ON public.arquivos (excluido_em)
  WHERE exclusao_pendente;

ALTER TABLE public.arquivos ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.arquivos
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
-- `public` não tem default privileges pro app_tenant (migration 0004). Sem
-- DELETE: a linha só sai com o tenant.
GRANT SELECT, INSERT, UPDATE ON public.arquivos TO app_tenant;

-- Uso por tenant: bytes e quantidade dos arquivos disponíveis no provedor.
CREATE TABLE public.armazenamento_uso (
  tenant_id UUID PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  bytes BIGINT NOT NULL DEFAULT 0,
  arquivos INTEGER NOT NULL DEFAULT 0,
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT chk_armazenamento_uso_bytes CHECK (bytes >= 0),
  CONSTRAINT chk_armazenamento_uso_arquivos CHECK (arquivos >= 0)
);

ALTER TABLE public.armazenamento_uso ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.armazenamento_uso
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT, INSERT, UPDATE ON public.armazenamento_uso TO app_tenant;

-- Alerta de cota aos MASTER: o último envio de cada nível (80 e 100, em
-- porcentagem). Tabela de plataforma, sem tenant: só o admin escreve, e o
-- `app_tenant` não recebe nada.
CREATE TABLE public.armazenamento_alerta (
  nivel SMALLINT PRIMARY KEY,
  ultimo_envio_em TIMESTAMPTZ NOT NULL,

  CONSTRAINT chk_armazenamento_alerta_nivel CHECK (nivel IN (80, 100))
);
