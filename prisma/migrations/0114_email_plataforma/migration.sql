-- M6.1 da sprint de negócio (decisões do dono em 12/12): os e-mails da
-- plataforma (remetente Matiz) passam por uma fila com chave de dedup, o que
-- torna idempotente quem enfileira (job repetido, dois workers). A fila é
-- global, sem `tenant_id` e sem GRANT ao `app_tenant`: só o core escreve,
-- pelo admin. Linha enviada ou falha definitiva é apagada depois de 30 dias
-- (tem e-mail de pessoa).
CREATE TABLE public.emails_plataforma (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  chave VARCHAR(200) NOT NULL UNIQUE,
  para VARCHAR(255) NOT NULL,
  assunto VARCHAR(200) NOT NULL,
  texto TEXT NOT NULL,
  botao_url TEXT,
  botao_rotulo VARCHAR(60),
  rodape TEXT,
  descadastro_url TEXT,
  estado VARCHAR(10) NOT NULL DEFAULT 'pendente',
  tentativas INT NOT NULL DEFAULT 0,
  proxima_tentativa_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  erro VARCHAR(500),
  criado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  enviado_em TIMESTAMPTZ,

  CONSTRAINT chk_emails_plataforma_estado CHECK (estado IN ('pendente', 'enviado', 'falhou')),
  CONSTRAINT chk_emails_plataforma_botao CHECK ((botao_url IS NULL) = (botao_rotulo IS NULL))
);

CREATE INDEX idx_emails_plataforma_pendentes ON public.emails_plataforma (proxima_tentativa_em)
  WHERE estado = 'pendente';

-- Página de status: os links de confirmação e de descadastro passam a ser
-- assinados (HMAC com `EMAIL_TOKEN_KEY`) sobre o id da inscrição. O token
-- aleatório da M4 nunca saiu do servidor (não havia e-mail), então a coluna
-- do hash sai sem quebrar link nenhum.
ALTER TABLE public.status_inscricoes DROP COLUMN token_hash;

-- Trial de 14 dias (decisão do dono): os tenants em trial hoje ganham hoje
-- + 14 dias; os novos, a criação + 14 (padrão da coluna). O status não muda
-- sozinho no fim: só há o aviso ao DONO.
ALTER TABLE public.tenants ADD COLUMN trial_ate TIMESTAMPTZ;

UPDATE public.tenants
SET
  trial_ate = now() + INTERVAL '14 days'
WHERE
  status = 'trial';

ALTER TABLE public.tenants ALTER COLUMN trial_ate SET DEFAULT now() + INTERVAL '14 days';

-- O MASTER muda a data do trial pelo painel, com motivo e histórico (como o
-- status e a origem da cobrança). `de` e `para` guardam a data ISO.
ALTER TABLE public.tenant_alteracoes DROP CONSTRAINT chk_tenant_alteracoes_campo;

ALTER TABLE public.tenant_alteracoes ALTER COLUMN de DROP NOT NULL;

ALTER TABLE public.tenant_alteracoes
  ADD CONSTRAINT chk_tenant_alteracoes_campo
    CHECK (campo IN ('status', 'origem_cobranca', 'trial_ate'));
