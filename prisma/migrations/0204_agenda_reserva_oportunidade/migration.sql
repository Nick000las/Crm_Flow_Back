-- S3-A02 (AG-02): a reserva pode guardar a oportunidade (negócio) do CRM a que se refere.
--
-- Só o id, sem FK: o CRM é outro módulo (mesma decisão de `pessoa_id` na 0143). O vínculo serve
-- só para consulta: agendar não move o negócio (decisão 7). Aditiva: reservas antigas ficam nulas.

ALTER TABLE modulo_agenda.reserva ADD COLUMN oportunidade_id UUID;

CREATE INDEX idx_agenda_reserva_oportunidade
  ON modulo_agenda.reserva (tenant_id, oportunidade_id, inicio) WHERE oportunidade_id IS NOT NULL;
