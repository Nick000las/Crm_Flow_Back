-- S2-A12 (RESP-13): a rotina pode mandar mensagens com botões ou lista (WhatsApp Cloud API).
--
-- Decisões:
--   * `rotinas.interativas`: lista JSON de até 5 mensagens `[{ tipo, corpo, rotuloDoBotao, opcoes }]`
--     (`tipo` = `botoes` até 3 opções ou `lista` até 10; texto e limites da Meta conferidos pelo
--     Zod do service). O código `I1`, `I2`... vem da posição. Coluna nova com padrão `[]`: rotina
--     existente continua válida e sem mensagem interativa. Só o tipo e o tamanho da lista ficam
--     no CHECK; o formato é do service.
--   * `rotinas_versoes.interativas`: o retrato no histórico (nulo nas versões anteriores).
--   * Nada aqui guarda texto do cliente.

ALTER TABLE modulo_atendimento.rotinas
  ADD COLUMN interativas JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD CONSTRAINT chk_atendimento_rotinas_interativas
    CHECK (jsonb_typeof(interativas) = 'array' AND jsonb_array_length(interativas) <= 5);

ALTER TABLE modulo_atendimento.rotinas_versoes
  ADD COLUMN interativas JSONB,
  ADD CONSTRAINT chk_atendimento_rotinas_versoes_interativas
    CHECK (interativas IS NULL OR jsonb_typeof(interativas) = 'array');
