-- De onde veio a atividade. Só `agenda` por enquanto: o registro que o agendamento, o
-- cancelamento e a remarcação deixam na linha do tempo, que a ficha não repete na aba
-- Atividades. NULL = registrada à mão, pelo bot, ou anterior a esta migration (sem backfill:
-- o título é texto livre e não prova a origem).
ALTER TABLE modulo_crm.crm_activity
  ADD COLUMN origem VARCHAR,
  ADD CONSTRAINT crm_activity_origem_check CHECK (origem IN ('agenda'));
