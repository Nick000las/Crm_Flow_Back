-- B1, ajuste: ordem dentro da mesma transação. Eventos da mesma transação têm
-- o mesmo `txid`, e o desempate pelo `id` (uuid aleatório) podia inverter um
-- `deal.created` e um `deal.updated` gravados juntos. A posição do cursor
-- passa a ser `(txid, seq)`: `seq` vem de uma identity, crescente dentro da
-- transação. Entre transações, quem ordena continua sendo o `txid`.
--
-- As linhas que já existem recebem `seq` na ordem física da tabela: só o
-- desempate entre eventos antigos da mesma transação fica arbitrário.
ALTER TABLE modulo_crm.crm_event ADD COLUMN seq BIGINT GENERATED ALWAYS AS IDENTITY;

CREATE INDEX idx_crm_event_tenant_txid_seq ON modulo_crm.crm_event (tenant_id, txid, seq);
-- Substituído pelo de cima: nenhuma leitura ordena mais por `(txid, id)`.
DROP INDEX modulo_crm.idx_crm_event_tenant_txid;
-- Ninguém mais preenche `processed_at` desde a 0050: o índice parcial só cresceria.
DROP INDEX modulo_crm.idx_crm_event_pendentes;

CREATE OR REPLACE FUNCTION modulo_crm.bloquear_edicao_crm_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.tenant_id, NEW.tipo, NEW.entidade, NEW.entidade_id, NEW.payload, NEW.occurred_at, NEW.txid, NEW.seq)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.tipo, OLD.entidade, OLD.entidade_id, OLD.payload, OLD.occurred_at, OLD.txid, OLD.seq) THEN
    RAISE EXCEPTION 'crm_event é append-only: só o controle de processamento pode mudar';
  END IF;
  RETURN NEW;
END $$;

-- Cursor: `(ultimo_txid, ultimo_seq)`. `ultimo_seq = 0` marca "tudo antes
-- deste txid já foi visto" (a identity começa em 1). Cursor que já tinha
-- posição volta para o começo do próprio txid: o que era daquele txid pode
-- ser entregue de novo (at-least-once), mas nada é pulado.
ALTER TABLE public.evento_cursor DROP CONSTRAINT chk_evento_cursor_posicao;
ALTER TABLE public.evento_cursor ADD COLUMN ultimo_seq BIGINT;
UPDATE public.evento_cursor SET ultimo_seq = 0 WHERE ultimo_txid IS NOT NULL;
ALTER TABLE public.evento_cursor DROP COLUMN ultimo_id;
ALTER TABLE public.evento_cursor ADD CONSTRAINT chk_evento_cursor_posicao
  CHECK ((ultimo_txid IS NULL) = (ultimo_seq IS NULL) AND (ultimo_seq IS NULL OR ultimo_seq >= 0));

-- Falho: guarda a posição inteira, para reprocessar na ordem.
ALTER TABLE public.evento_falho ADD COLUMN evento_seq BIGINT;
UPDATE public.evento_falho f SET evento_seq = COALESCE(
  (SELECT e.seq FROM modulo_crm.crm_event e WHERE e.id = f.evento_id AND e.tenant_id = f.tenant_id),
  0
);
ALTER TABLE public.evento_falho ALTER COLUMN evento_seq SET NOT NULL;
