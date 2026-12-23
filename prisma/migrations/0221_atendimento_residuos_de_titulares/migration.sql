-- LGPD: limpa o que a anonimização antiga deixava para trás nas conversas JÁ anonimizadas.
--
-- Até aqui, apagar o titular mantinha o id da Meta das mensagens (`external_id`, que traz o telefone
-- codificado) e o da resposta à pesquisa; e nem o titular nem o expurgo tiravam das notificações o
-- trecho da nota interna e os dados informados pelo cliente. O código novo já limpa; isto é só a carga.
--
-- Decisões:
--   * Só entra conversa de quem já foi apagado: a pessoa do CRM anonimizada (dona da conversa ou do
--     contato), o contato já com o marcador `anonimizado:<id>`, ou a conversa marcada em
--     `anonimizada_em` (0216) sem mensagem depois da marca.
--   * Nas mensagens, só a que já perdeu todo o conteúdo: nenhum conteúdo é apagado aqui.
--   * Um tenant por vez, com `app.current_tenant`: vale também se o dono das tabelas estiver sujeito à
--     RLS (FORCE ROW LEVEL SECURITY). Idempotente: a segunda vez não muda nada.

DO $$
DECLARE
  tenant_antes TEXT := COALESCE(current_setting('app.current_tenant', true), '');
  tenant UUID;
  alvo UUID[];
BEGIN
  FOR tenant IN SELECT id FROM public.tenants ORDER BY id LOOP
    PERFORM set_config('app.current_tenant', tenant::text, true);

    SELECT array_agg(v.id) INTO alvo
    FROM modulo_atendimento.conversas v
    JOIN modulo_atendimento.contatos_canal c ON c.tenant_id = v.tenant_id AND c.id = v.contato_id
    WHERE v.tenant_id = tenant
      AND (
        c.identificador_externo = 'anonimizado:' || c.id::text
        OR EXISTS (
          SELECT 1 FROM modulo_crm.leads l
          WHERE l.tenant_id = v.tenant_id
            AND l.id IN (v.lead_id, c.lead_id)
            AND l.anonimizado_em IS NOT NULL
        )
        OR (
          v.anonimizada_em IS NOT NULL
          AND (
            v.ultima_mensagem_em IS NULL
            OR v.ultima_mensagem_em <= v.anonimizada_em AT TIME ZONE 'UTC'
          )
        )
      );

    CONTINUE WHEN alvo IS NULL;

    UPDATE modulo_atendimento.mensagens m
    SET external_id = NULL
    WHERE m.tenant_id = tenant
      AND m.conversa_id = ANY (alvo)
      AND m.external_id IS NOT NULL
      AND m.conteudo IS NULL
      AND m.conteudo_saida IS NULL
      AND m.transcricao IS NULL
      AND m.arquivo_id IS NULL;

    UPDATE modulo_atendimento.pesquisas_de_satisfacao p
    SET resposta_external_id = NULL
    WHERE p.tenant_id = tenant
      AND p.conversa_id = ANY (alvo)
      AND p.resposta_external_id IS NOT NULL;

    UPDATE public.notificacoes n
    SET corpo = NULL, dados = n.dados - 'itens'
    WHERE n.tenant_id = tenant
      AND n.modulo = 'atendimento'
      AND n.dados ->> 'conversaId' = ANY (alvo::text[])
      AND (n.corpo IS NOT NULL OR n.dados ? 'itens');
  END LOOP;

  PERFORM set_config('app.current_tenant', tenant_antes, true);
END
$$;
