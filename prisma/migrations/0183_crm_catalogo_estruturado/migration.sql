-- S2-AJ02 (decisão 1 dos ajustes, docs/produto/crm-catalogo.md, C3 e C10 em docs/bot/contratos.md):
-- catálogo ESTRUTURADO de produtos e serviços. Preço e composição do que o bot e o orçamento
-- dizem vêm daqui; o RAG (documentos) fica para FAQ e política.
--
-- Estratégia de migração: EVOLUIR em lugar a `modulo_crm.catalogo_item` (CAT-01, 0090).
--   * Nenhum dado se move: só colunas novas, todas com padrão ou nulas. O id de cada item fica o
--     mesmo (o orçamento, `crm_orcamento_item.catalogo_item_id`, continua apontando certo), o
--     preço continua em `preco_centavos`/`a_partir_de` e a descrição longa em `descricao`.
--   * Os itens antigos ficam no formato novo com: tipo 'produto', moeda 'BRL', composição vazia,
--     sem preço especial, sem prazo, sem código, categoria ou unidade, ordem 0, versão 1. A
--     leitura nova (catalogo-estruturado.service) já trata esses padrões; nada se perde.
--   * Idempotente: `ADD COLUMN IF NOT EXISTS`, constraints recriadas com `DROP ... IF EXISTS`,
--     `CREATE OR REPLACE FUNCTION` e `DROP TRIGGER IF EXISTS`.
--   * Reversível (sem perda do que existia antes): o desfazer está no fim deste arquivo, em
--     comentário. Desfazer perde só o que foi preenchido nas colunas novas.
--
-- Decisões:
--   * `composicao` em JSONB no próprio item (até 30 componentes; o schema valida cada um). Vai e
--     volta com o item, versiona junto e herda a RLS da linha. O CHECK garante lista e o teto.
--   * Preço especial com vigência opcional (de/até). "Vigente" = sem início ou início <= agora, e
--     sem fim ou fim > agora. Especial exige preço normal e é menor que ele.
--   * Arquivar = `ativo = false` + `arquivado_em`. Arquivado nunca está ativo (CHECK): quem filtra
--     `ativo = true` (o bot, o orçamento, o `listarCatalogo`) já não vê arquivado.
--   * `versao` sobe em TODA mudança da linha (trigger), inclusive pela rota antiga (PATCH CAT-01):
--     é a base da trava de edição concorrente. `updated_by` = quem gravou pela rota nova.
--   * Teto de 500 itens por empresa (arquivados contam), conferido no service e garantido aqui
--     por trigger com trava por tenant (dois inserts paralelos não passam do teto).
--   * Código (SKU) único por empresa sem diferenciar maiúscula, como o nome.

ALTER TABLE modulo_crm.catalogo_item
  ADD COLUMN IF NOT EXISTS tipo VARCHAR(10) NOT NULL DEFAULT 'produto',
  ADD COLUMN IF NOT EXISTS codigo VARCHAR(40),
  ADD COLUMN IF NOT EXISTS categoria VARCHAR(60),
  ADD COLUMN IF NOT EXISTS descricao_curta VARCHAR(200),
  ADD COLUMN IF NOT EXISTS moeda CHAR(3) NOT NULL DEFAULT 'BRL',
  ADD COLUMN IF NOT EXISTS unidade VARCHAR(30),
  ADD COLUMN IF NOT EXISTS preco_especial_centavos INTEGER,
  ADD COLUMN IF NOT EXISTS preco_especial_inicio TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS preco_especial_fim TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS composicao JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS prazo_texto VARCHAR(120),
  ADD COLUMN IF NOT EXISTS prazo_valor INTEGER,
  ADD COLUMN IF NOT EXISTS prazo_unidade VARCHAR(5),
  ADD COLUMN IF NOT EXISTS arquivado_em TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS ordem INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS versao INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS updated_by UUID;

ALTER TABLE modulo_crm.catalogo_item
  DROP CONSTRAINT IF EXISTS chk_crm_catalogo_item_tipo,
  DROP CONSTRAINT IF EXISTS chk_crm_catalogo_item_codigo,
  DROP CONSTRAINT IF EXISTS chk_crm_catalogo_item_moeda,
  DROP CONSTRAINT IF EXISTS chk_crm_catalogo_item_especial,
  DROP CONSTRAINT IF EXISTS chk_crm_catalogo_item_especial_vigencia,
  DROP CONSTRAINT IF EXISTS chk_crm_catalogo_item_composicao,
  DROP CONSTRAINT IF EXISTS chk_crm_catalogo_item_prazo,
  DROP CONSTRAINT IF EXISTS chk_crm_catalogo_item_arquivado,
  DROP CONSTRAINT IF EXISTS chk_crm_catalogo_item_ordem,
  DROP CONSTRAINT IF EXISTS chk_crm_catalogo_item_versao,
  DROP CONSTRAINT IF EXISTS fk_crm_catalogo_item_updated_by;

ALTER TABLE modulo_crm.catalogo_item
  ADD CONSTRAINT chk_crm_catalogo_item_tipo CHECK (tipo IN ('produto', 'servico')),
  ADD CONSTRAINT chk_crm_catalogo_item_codigo CHECK (codigo IS NULL OR length(btrim(codigo)) > 0),
  ADD CONSTRAINT chk_crm_catalogo_item_moeda CHECK (moeda = 'BRL'),
  ADD CONSTRAINT chk_crm_catalogo_item_especial CHECK (
    preco_especial_centavos IS NULL
    OR (
      preco_especial_centavos >= 0
      AND preco_centavos IS NOT NULL
      AND preco_especial_centavos < preco_centavos
    )
  ),
  ADD CONSTRAINT chk_crm_catalogo_item_especial_vigencia CHECK (
    (
      preco_especial_centavos IS NOT NULL
      OR (preco_especial_inicio IS NULL AND preco_especial_fim IS NULL)
    )
    AND (
      preco_especial_inicio IS NULL
      OR preco_especial_fim IS NULL
      OR preco_especial_fim > preco_especial_inicio
    )
  ),
  ADD CONSTRAINT chk_crm_catalogo_item_composicao CHECK (
    jsonb_typeof(composicao) = 'array' AND jsonb_array_length(composicao) <= 30
  ),
  ADD CONSTRAINT chk_crm_catalogo_item_prazo CHECK (
    (prazo_valor IS NULL) = (prazo_unidade IS NULL)
    AND (prazo_unidade IS NULL OR prazo_unidade IN ('dias', 'horas'))
    AND (prazo_valor IS NULL OR prazo_valor BETWEEN 1 AND 9999)
    AND (prazo_valor IS NULL OR prazo_texto IS NOT NULL)
  ),
  ADD CONSTRAINT chk_crm_catalogo_item_arquivado CHECK (arquivado_em IS NULL OR NOT ativo),
  ADD CONSTRAINT chk_crm_catalogo_item_ordem CHECK (ordem BETWEEN 0 AND 9999),
  ADD CONSTRAINT chk_crm_catalogo_item_versao CHECK (versao >= 1),
  -- Quem gravou; vira nulo se o usuário for excluído (padrão da 0036).
  ADD CONSTRAINT fk_crm_catalogo_item_updated_by FOREIGN KEY (tenant_id, updated_by)
    REFERENCES public.usuarios (tenant_id, id) ON DELETE SET NULL (updated_by);

CREATE UNIQUE INDEX IF NOT EXISTS uq_crm_catalogo_item_codigo
  ON modulo_crm.catalogo_item (tenant_id, lower(codigo))
  WHERE codigo IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_crm_catalogo_item_ordem
  ON modulo_crm.catalogo_item (tenant_id, ordem, lower(nome));

-- Versão: sobe em toda mudança de conteúdo (a rota antiga também passa por aqui).
CREATE OR REPLACE FUNCTION modulo_crm.fn_catalogo_item_versao() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (to_jsonb(NEW) - 'versao' - 'updated_at' - 'updated_by')
     IS DISTINCT FROM (to_jsonb(OLD) - 'versao' - 'updated_at' - 'updated_by') THEN
    NEW.versao := OLD.versao + 1;
  ELSE
    NEW.versao := OLD.versao;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_crm_catalogo_item_versao ON modulo_crm.catalogo_item;
CREATE TRIGGER trg_crm_catalogo_item_versao
  BEFORE UPDATE ON modulo_crm.catalogo_item
  FOR EACH ROW EXECUTE FUNCTION modulo_crm.fn_catalogo_item_versao();

-- Teto de itens por empresa. A trava por tenant serializa inserts paralelos do mesmo tenant.
CREATE OR REPLACE FUNCTION modulo_crm.fn_catalogo_item_teto() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('crm.catalogo_item:' || NEW.tenant_id::text));

  IF (SELECT count(*) FROM modulo_crm.catalogo_item WHERE tenant_id = NEW.tenant_id) >= 500 THEN
    RAISE EXCEPTION 'catalogo_item: limite de 500 itens por empresa'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'chk_crm_catalogo_item_teto';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_crm_catalogo_item_teto ON modulo_crm.catalogo_item;
CREATE TRIGGER trg_crm_catalogo_item_teto
  BEFORE INSERT ON modulo_crm.catalogo_item
  FOR EACH ROW EXECUTE FUNCTION modulo_crm.fn_catalogo_item_teto();

-- Desfazer (manual, fora do `migrate deploy`; perde só o que foi preenchido nas colunas novas):
--   DROP TRIGGER IF EXISTS trg_crm_catalogo_item_teto ON modulo_crm.catalogo_item;
--   DROP TRIGGER IF EXISTS trg_crm_catalogo_item_versao ON modulo_crm.catalogo_item;
--   DROP FUNCTION IF EXISTS modulo_crm.fn_catalogo_item_teto();
--   DROP FUNCTION IF EXISTS modulo_crm.fn_catalogo_item_versao();
--   DROP INDEX IF EXISTS modulo_crm.uq_crm_catalogo_item_codigo;
--   DROP INDEX IF EXISTS modulo_crm.idx_crm_catalogo_item_ordem;
--   ALTER TABLE modulo_crm.catalogo_item
--     DROP COLUMN IF EXISTS tipo, DROP COLUMN IF EXISTS codigo, DROP COLUMN IF EXISTS categoria,
--     DROP COLUMN IF EXISTS descricao_curta, DROP COLUMN IF EXISTS moeda,
--     DROP COLUMN IF EXISTS unidade, DROP COLUMN IF EXISTS preco_especial_centavos,
--     DROP COLUMN IF EXISTS preco_especial_inicio, DROP COLUMN IF EXISTS preco_especial_fim,
--     DROP COLUMN IF EXISTS composicao, DROP COLUMN IF EXISTS prazo_texto,
--     DROP COLUMN IF EXISTS prazo_valor, DROP COLUMN IF EXISTS prazo_unidade,
--     DROP COLUMN IF EXISTS arquivado_em, DROP COLUMN IF EXISTS ordem,
--     DROP COLUMN IF EXISTS versao, DROP COLUMN IF EXISTS updated_by;
