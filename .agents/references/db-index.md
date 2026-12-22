# Índice de Banco de Dados — Flow CRM Backend

> Gerado automaticamente a partir de `prisma/schema.prisma` e `prisma/migrations/` (`pnpm index:agents`).
> Consulte este mapa antes de abrir o schema completo ou procurar nomes de tabelas/schemas em queries SQL.

## Modelos Prisma do Núcleo (`public`)

- `public.tenants` (Prisma: `Tenant`) — id, nome, subdomain, dominioCustomizado, status, temaJson, byok, dataRegion, …
- `public.usuarios` (Prisma: `Usuario`) — id, tenantId, nome, email, senhaHash, role, mfaAtivo, presenca, …
- `public.codigos_verificacao` (Prisma: `CodigoVerificacao`) — id, tenantId, usuarioId, proposito, codigoHash, expiraEm, usadoEm, tentativas, …
- `public.tenant_modules` (Prisma: `TenantModule`) — id, tenantId, moduleKey, precoMensalCentavos, configJson, enabledAt, disabledAt
- `public.tenant_module_features` (Prisma: `TenantModuleFeature`) — id, tenantId, moduleKey, featureKey, enabledAt
- `public.assinaturas` (Prisma: `Assinatura`) — id, tenantId, gateway, gatewaySubscriptionId, metodo, valorMensalCentavos, diaCobranca, ativa, …
- `public.cobrancas` (Prisma: `Cobranca`) — id, tenantId, assinaturaId, valorCentavos, status, gatewayChargeId, vencimento, pagoEm, …
- `public.payment_webhook_events` (Prisma: `PaymentWebhookEvent`) — id, gateway, eventId, eventType, payload, processado, processadoEm, createdAt
- `public.wallets` (Prisma: `Wallet`) — id, tenantId, saldoCentavos, autoRecarga, autoRecargaValorCentavos, limiteAlertaPct, createdAt, updatedAt
- `public.wallet_ledger` (Prisma: `WalletLedger`) — id, tenantId, walletId, tipo, valorCentavos, descricao, referenciaExterna, createdAt
- `public.quality_rating_history` (Prisma: `QualityRatingHistory`) — id, tenantId, phoneNumberId, rating, messagingTier, capturedAt
- `public.audit_log` (Prisma: `AuditLog`) — id, tenantId, usuarioId, acao, entidade, entidadeId, detalhes, ipOrigem, …

## Tabelas Ativas por Schema (`prisma/migrations/`)

### `public` (22)

- `public.anonimizacao_pendente` — origem: `0055_core_anonimizacao_pendente`
- `public.armazenamento_alerta` — origem: `0054_core_arquivos`
- `public.armazenamento_uso` — origem: `0054_core_arquivos`
- `public.arquivos` — origem: `0054_core_arquivos`
- `public.assinaturas` — origem: `0001_init`
- `public.audit_log` — origem: `0001_init`
- `public.cobrancas` — origem: `0001_init`
- `public.codigos_verificacao` — origem: `0002_invited_user_activation`
- `public.configuracao_tenant` — origem: `0106_core_configuracao_tenant`
- `public.configuracao_tenant_versao` — origem: `0106_core_configuracao_tenant`
- `public.evento_consumidor` — origem: `0050_core_eventos_cursor`
- `public.evento_cursor` — origem: `0050_core_eventos_cursor`
- `public.evento_falho` — origem: `0050_core_eventos_cursor`
- `public.notificacoes` — origem: `0023_crm_inatividade`
- `public.payment_webhook_events` — origem: `0001_init`
- `public.quality_rating_history` — origem: `0001_init`
- `public.tenant_module_features` — origem: `0001_init`
- `public.tenant_modules` — origem: `0001_init`
- `public.tenants` — origem: `0001_init`
- `public.usuarios` — origem: `0001_init`
- `public.wallet_ledger` — origem: `0001_init`
- `public.wallets` — origem: `0001_init`

### `modulo_crm` (42)

- `modulo_crm.catalogo_item` — origem: `0090_crm_catalogo`
- `modulo_crm.catalogo_item_auditoria` — origem: `0184_crm_catalogo_auditoria`
- `modulo_crm.crm_acao_permissao` — origem: `0052_crm_ator_bot`
- `modulo_crm.crm_activity` — origem: `0019_crm_atividades_eventos`
- `modulo_crm.crm_assignment_rule` — origem: `0026_crm_distribuicao`
- `modulo_crm.crm_cnpj_cache` — origem: `0025_crm_cnpj`
- `modulo_crm.crm_cnpj_config` — origem: `0025_crm_cnpj`
- `modulo_crm.crm_deal` — origem: `0037_crm_oportunidades`
- `modulo_crm.crm_destino_oportunidade` — origem: `0094_crm_destino_oportunidade`
- `modulo_crm.crm_distribuicao_config` — origem: `0026_crm_distribuicao`
- `modulo_crm.crm_duplicate_rule` — origem: `0020_crm_duplicidade`
- `modulo_crm.crm_event` — origem: `0037_crm_oportunidades`
- `modulo_crm.crm_field` — origem: `0012_crm_field`
- `modulo_crm.crm_field_permission` — origem: `0012_crm_field`
- `modulo_crm.crm_field_rule` — origem: `0012_crm_field`
- `modulo_crm.crm_field_visibility` — origem: `0012_crm_field`
- `modulo_crm.crm_filter_views` — origem: `0010_crm_filtros_import`
- `modulo_crm.crm_forecast_snapshot` — origem: `0049_crm_forecast_snapshot`
- `modulo_crm.crm_form` — origem: `0043_crm_formularios`
- `modulo_crm.crm_form_alert` — origem: `0046_crm_form_alertas`
- `modulo_crm.crm_form_alert_seen` — origem: `0046_crm_form_alertas`
- `modulo_crm.crm_form_link` — origem: `0044_crm_form_link`
- `modulo_crm.crm_form_submission` — origem: `0045_crm_form_submission`
- `modulo_crm.crm_form_version` — origem: `0043_crm_formularios`
- `modulo_crm.crm_layout_config` — origem: `0017_crm_layout`
- `modulo_crm.crm_lead_event` — origem: `0019_crm_atividades_eventos`
- `modulo_crm.crm_lgpd_config` — origem: `0028_crm_lgpd`
- `modulo_crm.crm_option` — origem: `0016_crm_option`
- `modulo_crm.crm_orcamento` — origem: `0145_crm_orcamentos`
- `modulo_crm.crm_orcamento_historico` — origem: `0145_crm_orcamentos`
- `modulo_crm.crm_orcamento_item` — origem: `0145_crm_orcamentos`
- `modulo_crm.crm_pipeline` — origem: `0036_crm_pipeline`
- `modulo_crm.crm_rodizio_ponteiro` — origem: `0026_crm_distribuicao`
- `modulo_crm.crm_score_band` — origem: `0027_crm_score`
- `modulo_crm.crm_score_config` — origem: `0027_crm_score`
- `modulo_crm.crm_score_rule` — origem: `0027_crm_score`
- `modulo_crm.crm_user_group` — origem: `0026_crm_distribuicao`
- `modulo_crm.crm_user_group_member` — origem: `0026_crm_distribuicao`
- `modulo_crm.crm_user_layout_override` — origem: `0017_crm_layout`
- `modulo_crm.import_jobs` — origem: `0010_crm_filtros_import`
- `modulo_crm.lead_pontuacao_conversa` — origem: `0176_crm_pontuacao_da_conversa`
- `modulo_crm.leads` — origem: `0001_init`

### `modulo_kanban_universal` (8)

- `modulo_kanban_universal.activities` — origem: `0010_kanban_professional`
- `modulo_kanban_universal.board_members` — origem: `0009_kanban_board_members`
- `modulo_kanban_universal.boards` — origem: `0001_init`
- `modulo_kanban_universal.card_comments` — origem: `0001_init`
- `modulo_kanban_universal.cards` — origem: `0001_init`
- `modulo_kanban_universal.colunas` — origem: `0001_init`
- `modulo_kanban_universal.email_outbox` — origem: `0010_kanban_professional`
- `modulo_kanban_universal.email_preferences` — origem: `0010_kanban_professional`

### `modulo_agenda` (15)

- `modulo_agenda.agenda_event` — origem: `0144_agenda_eventos`
- `modulo_agenda.bloqueio` — origem: `0117_agenda_expediente_bloqueio`
- `modulo_agenda.expediente` — origem: `0117_agenda_expediente_bloqueio`
- `modulo_agenda.google_conexao` — origem: `0150_agenda_google_conexao`
- `modulo_agenda.google_ocupado` — origem: `0151_agenda_google_ocupado_e_sincronizacao`
- `modulo_agenda.google_sincronizacao` — origem: `0151_agenda_google_ocupado_e_sincronizacao`
- `modulo_agenda.google_vinculo` — origem: `0150_agenda_google_conexao`
- `modulo_agenda.link_de_agendamento` — origem: `0208_agenda_link_de_agendamento`
- `modulo_agenda.lista_de_espera` — origem: `0209_agenda_lista_de_espera`
- `modulo_agenda.recurso` — origem: `0116_agenda_base`
- `modulo_agenda.regra` — origem: `0118_agenda_regra`
- `modulo_agenda.reserva` — origem: `0143_agenda_reserva`
- `modulo_agenda.reserva_pelo_link` — origem: `0208_agenda_link_de_agendamento`
- `modulo_agenda.servico` — origem: `0116_agenda_base`
- `modulo_agenda.servico_recurso` — origem: `0116_agenda_base`

### `modulo_agendamento` (3)

- `modulo_agendamento.agendamentos` — origem: `0001_init`
- `modulo_agendamento.disponibilidades` — origem: `0001_init`
- `modulo_agendamento.links_uso_unico` — origem: `0001_init`

### `modulo_assessor` (1)

- `modulo_assessor.base_conhecimento_global` — origem: `0001_init`

### `modulo_atendimento` (80)

- `modulo_atendimento.agendamentos_do_bot` — origem: `0153_atendimento_agendamentos_do_bot`
- `modulo_atendimento.arquivos_enviaveis` — origem: `0164_atendimento_arquivos_enviaveis`
- `modulo_atendimento.arquivos_enviaveis_auditoria` — origem: `0165_atendimento_arquivos_enviaveis_auditoria`
- `modulo_atendimento.assinatura_do_atendente` — origem: `0200_atendimento_bloqueio_assinatura_ofensiva`
- `modulo_atendimento.atendentes` — origem: `0210_atendimento_equipes_e_roteamento`
- `modulo_atendimento.atendimento_event` — origem: `0111_atendimento_eventos`
- `modulo_atendimento.aviso_ia` — origem: `0073_atendimento_uso_ia`
- `modulo_atendimento.avisos_automaticos` — origem: `0085_atendimento_textos_automaticos`
- `modulo_atendimento.bot_avaliacoes_de_resposta` — origem: `0157_atendimento_testes_do_bot_ouro_e_avaliacoes`
- `modulo_atendimento.bot_casos_de_ouro_do_tenant` — origem: `0157_atendimento_testes_do_bot_ouro_e_avaliacoes`
- `modulo_atendimento.bot_casos_de_teste` — origem: `0141_atendimento_testes_do_bot`
- `modulo_atendimento.bot_execucoes_de_teste` — origem: `0141_atendimento_testes_do_bot`
- `modulo_atendimento.bot_publicacoes` — origem: `0141_atendimento_testes_do_bot`
- `modulo_atendimento.bot_whatsapp_de_teste` — origem: `0185_atendimento_whatsapp_de_teste`
- `modulo_atendimento.campos_coletados` — origem: `0100_atendimento_campos_coletados`
- `modulo_atendimento.canais` — origem: `0070_atendimento_base`
- `modulo_atendimento.config_assinatura_atendente` — origem: `0200_atendimento_bloqueio_assinatura_ofensiva`
- `modulo_atendimento.config_bot` — origem: `0092_atendimento_config_bot`
- `modulo_atendimento.config_bot_canal` — origem: `0092_atendimento_config_bot`
- `modulo_atendimento.config_expurgo` — origem: `0216_atendimento_expurgo`
- `modulo_atendimento.config_ia` — origem: `0073_atendimento_uso_ia`
- `modulo_atendimento.config_prazo_aprovacao` — origem: `0081_atendimento_prazo_aprovacao`
- `modulo_atendimento.config_transbordo` — origem: `0082_atendimento_transbordo`
- `modulo_atendimento.contatos_bloqueio_auditoria` — origem: `0200_atendimento_bloqueio_assinatura_ofensiva`
- `modulo_atendimento.contatos_canal` — origem: `0070_atendimento_base`
- `modulo_atendimento.conversa_etiquetas` — origem: `0126_atendimento_conversa_etiquetas`
- `modulo_atendimento.conversa_eventos` — origem: `0095_atendimento_conversa_eventos`
- `modulo_atendimento.conversa_formularios` — origem: `0156_atendimento_envio_formularios`
- `modulo_atendimento.conversas` — origem: `0070_atendimento_base`
- `modulo_atendimento.dados_fixos` — origem: `0091_atendimento_conhecimento`
- `modulo_atendimento.documentos_conhecimento` — origem: `0121_atendimento_documentos_conhecimento`
- `modulo_atendimento.documentos_conhecimento_auditoria` — origem: `0172_atendimento_documentos_conhecimento_auditoria`
- `modulo_atendimento.etiquetas` — origem: `0125_atendimento_etiquetas`
- `modulo_atendimento.exportacoes_do_titular` — origem: `0202_atendimento_exportacao_do_titular`
- `modulo_atendimento.expurgo_execucoes` — origem: `0216_atendimento_expurgo`
- `modulo_atendimento.faq` — origem: `0091_atendimento_conhecimento`
- `modulo_atendimento.feriados` — origem: `0099_atendimento_horario`
- `modulo_atendimento.ferramentas_auditoria` — origem: `0113_atendimento_ferramentas`
- `modulo_atendimento.ferramentas_chamadas` — origem: `0113_atendimento_ferramentas`
- `modulo_atendimento.ferramentas_config` — origem: `0113_atendimento_ferramentas`
- `modulo_atendimento.ferramentas_config_historico` — origem: `0127_atendimento_autonomia_e_observacao`
- `modulo_atendimento.fila_membros` — origem: `0210_atendimento_equipes_e_roteamento`
- `modulo_atendimento.filas` — origem: `0210_atendimento_equipes_e_roteamento`
- `modulo_atendimento.gatilhos_rascunhos` — origem: `0215_atendimento_fluxos_e_rascunhos`
- `modulo_atendimento.horario_atendimento` — origem: `0099_atendimento_horario`
- `modulo_atendimento.importacoes_url_conhecimento` — origem: `0162_atendimento_importacao_de_pagina_por_url`
- `modulo_atendimento.lacunas_de_conhecimento` — origem: `0178_atendimento_lacunas_de_conhecimento`
- `modulo_atendimento.lacunas_de_conhecimento_ocorrencias` — origem: `0178_atendimento_lacunas_de_conhecimento`
- `modulo_atendimento.leituras_de_imagem` — origem: `0167_atendimento_leituras_de_imagem`
- `modulo_atendimento.lembretes_anamnese_servico` — origem: `0171_atendimento_lembretes_da_agenda`
- `modulo_atendimento.lembretes_config` — origem: `0171_atendimento_lembretes_da_agenda`
- `modulo_atendimento.lembretes_enviados` — origem: `0171_atendimento_lembretes_da_agenda`
- `modulo_atendimento.lista_de_espera_avisos` — origem: `0209_agenda_lista_de_espera`
- `modulo_atendimento.lista_de_espera_config` — origem: `0209_agenda_lista_de_espera`
- `modulo_atendimento.lista_de_espera_vagas` — origem: `0209_agenda_lista_de_espera`
- `modulo_atendimento.mensagens` — origem: `0070_atendimento_base`
- `modulo_atendimento.notas_internas` — origem: `0196_atendimento_respostas_rapidas_e_notas_internas`
- `modulo_atendimento.notas_internas_versoes` — origem: `0219_atendimento_edicao_de_nota_interna`
- `modulo_atendimento.ofertas_de_retencao` — origem: `0220_atendimento_ofertas_de_retencao`
- `modulo_atendimento.orcamentos_do_bot` — origem: `0181_atendimento_orcamentos_do_bot`
- `modulo_atendimento.pausas_bot` — origem: `0086_atendimento_pausas_bot`
- `modulo_atendimento.persona` — origem: `0098_atendimento_persona`
- `modulo_atendimento.pesquisas_de_satisfacao` — origem: `0192_atendimento_pesquisa_de_satisfacao`
- `modulo_atendimento.promessas_proibidas` — origem: `0103_atendimento_espera_e_promessas`
- `modulo_atendimento.qualidade_do_numero` — origem: `0213_atendimento_qualidade_do_numero`
- `modulo_atendimento.rascunhos_bot` — origem: `0080_atendimento_rascunhos_bot`
- `modulo_atendimento.respostas_rapidas` — origem: `0196_atendimento_respostas_rapidas_e_notas_internas`
- `modulo_atendimento.rodadas_bot` — origem: `0077_atendimento_rodadas_bot`
- `modulo_atendimento.roteamento_config` — origem: `0210_atendimento_equipes_e_roteamento`
- `modulo_atendimento.rotinas` — origem: `0119_atendimento_rotinas`
- `modulo_atendimento.rotinas_rascunhos` — origem: `0215_atendimento_fluxos_e_rascunhos`
- `modulo_atendimento.rotinas_uso` — origem: `0119_atendimento_rotinas`
- `modulo_atendimento.rotinas_versoes` — origem: `0119_atendimento_rotinas`
- `modulo_atendimento.sla_config` — origem: `0211_atendimento_sla`
- `modulo_atendimento.templates_canal` — origem: `0096_atendimento_templates_canal`
- `modulo_atendimento.templates_hsm` — origem: `0070_atendimento_base`
- `modulo_atendimento.textos_automaticos` — origem: `0085_atendimento_textos_automaticos`
- `modulo_atendimento.transbordos` — origem: `0082_atendimento_transbordo`
- `modulo_atendimento.trechos_conhecimento` — origem: `0121_atendimento_documentos_conhecimento`
- `modulo_atendimento.uso_ia` — origem: `0073_atendimento_uso_ia`

### `modulo_automacoes` (1)

- `modulo_automacoes.execucoes` — origem: `0188_automacoes_execucoes`

### `modulo_estetica_capilar` (2)

- `modulo_estetica_capilar.fotos_evolucao` — origem: `0001_init`
- `modulo_estetica_capilar.pacientes` — origem: `0001_init`

### `modulo_ia` (5)

- `modulo_ia.customer_summary` — origem: `0001_init`
- `modulo_ia.dataset_harvesting` — origem: `0001_init`
- `modulo_ia.documentos_vetores` — origem: `0001_init`
- `modulo_ia.llm_usage` — origem: `0001_init`
- `modulo_ia.manipulation_flags` — origem: `0001_init`

### `modulo_pagamento_inchat` (1)

- `modulo_pagamento_inchat.cobrancas_inchat` — origem: `0001_init`

### `modulo_tatuagem` (2)

- `modulo_tatuagem.anamnese` — origem: `0001_init`
- `modulo_tatuagem.projetos` — origem: `0001_init`
