-- B1 (docs/bot/contratos.md, C1): consumo de eventos com cursor por
-- consumidor. Aditiva: `processed_at`, `locked_until` e `attempts` do
-- `crm_event` deixam de ser usados, mas ficam.
--
-- Ordem pelo id de transação (`xid8`), não por `occurred_at`: `occurred_at` é
-- a hora em que a transação começou, então uma transação longa (ex.: uma
-- importação) grava evento com hora anterior a um cursor que já passou, e ele
-- seria pulado. O consumidor só lê `txid < pg_snapshot_xmin(...)`: todo xid
-- abaixo do xmin já terminou, então o cursor `(txid, id)` nunca pula nada.
--
-- As linhas antigas recebem o xid desta migration e ficam todas antes do
-- início de qualquer consumidor.
ALTER TABLE modulo_crm.crm_event ADD COLUMN txid xid8 NOT NULL DEFAULT pg_current_xact_id();

-- Leitura do consumidor: os eventos de um tenant depois da posição dele.
CREATE INDEX idx_crm_event_tenant_txid ON modulo_crm.crm_event (tenant_id, txid, id);
-- Descoberta dos tenants com evento novo, entre todos os tenants.
CREATE INDEX idx_crm_event_txid ON modulo_crm.crm_event (txid, tenant_id);

CREATE OR REPLACE FUNCTION modulo_crm.bloquear_edicao_crm_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.tenant_id, NEW.tipo, NEW.entidade, NEW.entidade_id, NEW.payload, NEW.occurred_at, NEW.txid)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.tipo, OLD.entidade, OLD.entidade_id, OLD.payload, OLD.occurred_at, OLD.txid) THEN
    RAISE EXCEPTION 'crm_event é append-only: só o controle de processamento pode mudar';
  END IF;
  RETURN NEW;
END $$;

-- Consumidor registrado (`#core/eventos`). Tabela de plataforma, sem tenant:
-- só o admin escreve, e o `app_tenant` não recebe nada.
--
-- `inicio_txid`: o consumidor novo começa do "agora" (o xmin de quando foi
-- criado). `varrido_ate`: todo tenant SEM linha de cursor não tem evento entre
-- `inicio_txid` e este ponto, então a descoberta de tenants começa daqui (ou
-- do cursor mais atrasado), e não do início do consumidor.
CREATE TABLE public.evento_consumidor (
  nome TEXT PRIMARY KEY,
  -- `key` do módulo dono dos eventos (ex.: `crm`).
  fonte TEXT NOT NULL,
  inicio_txid xid8 NOT NULL,
  varrido_ate xid8 NOT NULL,
  -- `false`: a limpeza não espera por ele (ex.: o quadro, aviso velho não vale nada).
  retem_eventos BOOLEAN NOT NULL DEFAULT true,
  ativo BOOLEAN NOT NULL DEFAULT true,
  criado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Posição de cada consumidor em cada tenant: o último `(txid, id)` entregue.
-- Sem posição (`ultimo_txid` nulo), vale o `inicio_txid` do consumidor.
-- `ultimo_id` nulo com `ultimo_txid` preenchido não acontece; o id zerado
-- (`00000000-...`) marca "tudo antes deste txid já foi visto".
CREATE TABLE public.evento_cursor (
  consumidor TEXT NOT NULL REFERENCES public.evento_consumidor (nome) ON DELETE CASCADE,
  tenant_id UUID NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  ultimo_txid xid8,
  ultimo_id UUID,
  -- Falhas seguidas do evento da vez; zera quando o cursor anda.
  tentativas INTEGER NOT NULL DEFAULT 0,
  -- Espera crescente depois de uma falha.
  proxima_em TIMESTAMPTZ,
  -- Uma instância por vez em cada (consumidor, tenant).
  reservado_ate TIMESTAMPTZ,
  -- Aviso aos DONOs de evento falho: no máximo um a cada 24 h.
  ultimo_aviso_em TIMESTAMPTZ,
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  PRIMARY KEY (consumidor, tenant_id),
  CONSTRAINT chk_evento_cursor_tentativas CHECK (tentativas >= 0),
  CONSTRAINT chk_evento_cursor_posicao CHECK ((ultimo_txid IS NULL) = (ultimo_id IS NULL))
);
CREATE INDEX idx_evento_cursor_tenant ON public.evento_cursor (tenant_id);

ALTER TABLE public.evento_cursor ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.evento_cursor
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
-- `public` não tem default privileges pro app_tenant (migration 0004). Quem
-- move o cursor é o job, com o admin; o tenant no máximo lê.
GRANT SELECT ON public.evento_cursor TO app_tenant;

-- Evento que esgotou as tentativas: o cursor seguiu em frente e ele fica aqui
-- para reprocessar depois. Guarda o id e o código do erro, nunca a mensagem
-- nem dado pessoal.
CREATE TABLE public.evento_falho (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  consumidor TEXT NOT NULL REFERENCES public.evento_consumidor (nome) ON DELETE CASCADE,
  tenant_id UUID NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  fonte TEXT NOT NULL,
  evento_id UUID NOT NULL,
  evento_txid xid8 NOT NULL,
  tipo VARCHAR NOT NULL,
  erro_codigo VARCHAR(100) NOT NULL,
  tentativas INTEGER NOT NULL,
  falhou_em TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  reprocessado_em TIMESTAMPTZ,

  CONSTRAINT uq_evento_falho UNIQUE (consumidor, tenant_id, evento_id)
);
CREATE INDEX idx_evento_falho_tenant ON public.evento_falho (tenant_id, fonte);

ALTER TABLE public.evento_falho ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.evento_falho
  USING (tenant_id = current_setting('app.current_tenant', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.current_tenant', true)::uuid);
GRANT SELECT ON public.evento_falho TO app_tenant;
