-- S3-A03 (AG-03): a confirmação e o lembrete levam o endereço, o pin do mapa e o preparo.
--
-- Só acrescenta colunas; nenhum dado muda.
--   * `recurso.endereco` e `recurso.link_do_mapa`: só na unidade (CHECK), o link só em https.
--   * `servico.instrucoes_preparo`: o que o cliente precisa fazer antes.
--   * `tenants.confirmacao_agenda_padrao`: o padrão da confirmação imediata de quem nunca salvou a
--     configuração dos lembretes. A coluna nasce FALSE (quem já existe continua desligado) e só
--     depois o padrão vira TRUE (tenant novo nasce ligado). Quem já salvou segue o que salvou.

ALTER TABLE modulo_agenda.recurso
  ADD COLUMN endereco VARCHAR(300),
  ADD COLUMN link_do_mapa VARCHAR(500),
  ADD CONSTRAINT chk_agenda_recurso_endereco_so_na_unidade CHECK (
    tipo = 'unidade' OR (endereco IS NULL AND link_do_mapa IS NULL)
  ),
  ADD CONSTRAINT chk_agenda_recurso_link_https CHECK (
    link_do_mapa IS NULL OR link_do_mapa LIKE 'https://%'
  );

ALTER TABLE modulo_agenda.servico
  ADD COLUMN instrucoes_preparo VARCHAR(1000);

ALTER TABLE public.tenants
  ADD COLUMN confirmacao_agenda_padrao BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE public.tenants
  ALTER COLUMN confirmacao_agenda_padrao SET DEFAULT TRUE;
