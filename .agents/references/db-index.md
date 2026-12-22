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
- `public.tenant_alteracoes` (Prisma: `TenantAlteracao`) — id, alvoTenantId, campo, de, para, motivo, autorUsuarioId, autorEmail, …
- `public.cobrancas_arquivadas` (Prisma: `CobrancaArquivada`) — id, alvoTenantId, tenantNome, valorCentavos, status, origem, forma, gatewayChargeId, …
- `public.documentos_legais` (Prisma: `DocumentoLegal`) — id, tipo, versao, conteudo, conteudoSha256, vigenteDesde, publicadoPor, publicadoPorEmail, …
- `public.aceites_legais` (Prisma: `AceiteLegal`) — id, documentoId, tipo, alvoTenantId, tenantNome, usuarioId, usuarioEmail, papel, …
- `public.onboarding_tenant` (Prisma: `OnboardingTenant`) — tenantId, concluidoEm, scoreConclusao, motivoConclusao, dispensadoEm, criadoEm
- `public.impersonacoes` (Prisma: `Impersonacao`) — id, tenantId, solicitanteUsuarioId, solicitanteEmail, motivo, modoPedido, duracaoPedidaMinutos, estado, …
- `public.impersonacao_acoes` (Prisma: `ImpersonacaoAcao`) — id, tenantId, impersonacaoId, metodo, rota, parametros, statusCode, criadoEm
- `public.log_acessos` (Prisma: `LogAcesso`) — id, alvoTenantId, usuarioId, evento, escopo, motivo, ip, dispositivo, …
- `public.status_checagens` (Prisma: `StatusChecagem`) — componente, minuto, estado, latenciaMs, detalhe
- `public.status_incidentes` (Prisma: `StatusIncidente`) — id, tipo, titulo, impacto, estado, componentes, inicioPrevisto, fimPrevisto, …
- `public.status_atualizacoes` (Prisma: `StatusAtualizacao`) — id, incidenteId, estado, mensagem, criadoPor, criadoEm
- `public.status_inscricoes` (Prisma: `StatusInscricao`) — id, email, confirmadoEm, canceladoEm, criadoEm
- `public.emails_plataforma` (Prisma: `EmailPlataforma`) — id, chave, para, assunto, texto, botaoUrl, botaoRotulo, rodape, …
- `public.payment_webhook_events` (Prisma: `PaymentWebhookEvent`) — id, gateway, eventId, eventType, payload, processado, processadoEm, createdAt
- `public.wallets` (Prisma: `Wallet`) — id, tenantId, saldoCentavos, autoRecarga, autoRecargaValorCentavos, limiteAlertaPct, createdAt, updatedAt
- `public.wallet_ledger` (Prisma: `WalletLedger`) — id, tenantId, walletId, tipo, valorCentavos, descricao, referenciaExterna, createdAt
- `public.quality_rating_history` (Prisma: `QualityRatingHistory`) — id, tenantId, phoneNumberId, rating, messagingTier, capturedAt
- `public.audit_log` (Prisma: `AuditLog`) — id, tenantId, usuarioId, acao, entidade, entidadeId, detalhes, ipOrigem, …

## Tabelas Ativas por Schema (`prisma/migrations/`)

### `public` (37)

- `public.aceites_legais` — origem: `0107_documentos_legais`
- `public.anonimizacao_pendente` — origem: `0055_core_anonimizacao_pendente`
- `public.armazenamento_alerta` — origem: `0054_core_arquivos`
- `public.armazenamento_uso` — origem: `0054_core_arquivos`
- `public.arquivos` — origem: `0054_core_arquivos`
- `public.assinaturas` — origem: `0001_init`
- `public.assistente_demanda` — origem: `0127_assistente`
- `public.audit_log` — origem: `0001_init`
- `public.cobrancas` — origem: `0001_init`
- `public.cobrancas_arquivadas` — origem: `0106_cobrancas_arquivadas`
- `public.codigos_verificacao` — origem: `0002_invited_user_activation`
- `public.documentos_legais` — origem: `0107_documentos_legais`
- `public.emails_entrada` — origem: `0130_crm_email`
- `public.emails_plataforma` — origem: `0114_email_plataforma`
- `public.evento_consumidor` — origem: `0050_core_eventos_cursor`
- `public.evento_cursor` — origem: `0050_core_eventos_cursor`
- `public.evento_falho` — origem: `0050_core_eventos_cursor`
- `public.impersonacao_acoes` — origem: `0110_impersonacao`
- `public.impersonacoes` — origem: `0110_impersonacao`
- `public.log_acessos` — origem: `0111_log_acessos`
- `public.notificacoes` — origem: `0023_crm_inatividade`
- `public.onboarding_tenant` — origem: `0108_onboarding_tenant`
- `public.payment_webhook_events` — origem: `0001_init`
- `public.quality_rating_history` — origem: `0001_init`
- `public.regra_tenant` — origem: `0126_regras_tenant`
- `public.regra_tenant_versao` — origem: `0126_regras_tenant`
- `public.status_atualizacoes` — origem: `0112_status_plataforma`
- `public.status_checagens` — origem: `0112_status_plataforma`
- `public.status_incidentes` — origem: `0112_status_plataforma`
- `public.status_inscricoes` — origem: `0112_status_plataforma`
- `public.tenant_alteracoes` — origem: `0105_tenant_cobranca`
- `public.tenant_module_features` — origem: `0001_init`
- `public.tenant_modules` — origem: `0001_init`
- `public.tenants` — origem: `0001_init`
- `public.usuarios` — origem: `0001_init`
- `public.wallet_ledger` — origem: `0001_init`
- `public.wallets` — origem: `0001_init`

### `modulo_crm` (44)

- `modulo_crm.catalogo_item` — origem: `0090_crm_catalogo`
- `modulo_crm.crm_acao_permissao` — origem: `0052_crm_ator_bot`
- `modulo_crm.crm_activity` — origem: `0019_crm_atividades_eventos`
- `modulo_crm.crm_assignment_rule` — origem: `0026_crm_distribuicao`
- `modulo_crm.crm_cnpj_cache` — origem: `0025_crm_cnpj`
- `modulo_crm.crm_cnpj_config` — origem: `0025_crm_cnpj`
- `modulo_crm.crm_deal` — origem: `0037_crm_oportunidades`
- `modulo_crm.crm_destino_oportunidade` — origem: `0094_crm_destino_oportunidade`
- `modulo_crm.crm_distribuicao_config` — origem: `0026_crm_distribuicao`
- `modulo_crm.crm_duplicate_rule` — origem: `0020_crm_duplicidade`
- `modulo_crm.crm_email` — origem: `0130_crm_email`
- `modulo_crm.crm_email_anexo` — origem: `0130_crm_email`
- `modulo_crm.crm_email_endereco` — origem: `0130_crm_email`
- `modulo_crm.crm_event` — origem: `0037_crm_oportunidades`
- `modulo_crm.crm_exportacao_permissao` — origem: `0113_crm_exportacao`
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
- `modulo_crm.crm_lembrete_config` — origem: `0115_crm_lembretes`
- `modulo_crm.crm_lembrete_envio` — origem: `0115_crm_lembretes`
- `modulo_crm.crm_lembrete_regra` — origem: `0115_crm_lembretes`
- `modulo_crm.crm_lgpd_config` — origem: `0028_crm_lgpd`
- `modulo_crm.crm_option` — origem: `0016_crm_option`
- `modulo_crm.crm_pipeline` — origem: `0036_crm_pipeline`
- `modulo_crm.crm_rodizio_ponteiro` — origem: `0026_crm_distribuicao`
- `modulo_crm.crm_score_band` — origem: `0027_crm_score`
- `modulo_crm.crm_score_config` — origem: `0027_crm_score`
- `modulo_crm.crm_score_rule` — origem: `0027_crm_score`
- `modulo_crm.crm_user_group` — origem: `0026_crm_distribuicao`
- `modulo_crm.crm_user_group_member` — origem: `0026_crm_distribuicao`
- `modulo_crm.crm_user_layout_override` — origem: `0017_crm_layout`
- `modulo_crm.import_jobs` — origem: `0010_crm_filtros_import`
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

### `modulo_agendamento` (3)

- `modulo_agendamento.agendamentos` — origem: `0001_init`
- `modulo_agendamento.disponibilidades` — origem: `0001_init`
- `modulo_agendamento.links_uso_unico` — origem: `0001_init`

### `modulo_assessor` (1)

- `modulo_assessor.base_conhecimento_global` — origem: `0001_init`

### `modulo_atendimento` (27)

- `modulo_atendimento.aviso_ia` — origem: `0073_atendimento_uso_ia`
- `modulo_atendimento.avisos_automaticos` — origem: `0085_atendimento_textos_automaticos`
- `modulo_atendimento.campos_coletados` — origem: `0100_atendimento_campos_coletados`
- `modulo_atendimento.canais` — origem: `0070_atendimento_base`
- `modulo_atendimento.config_bot` — origem: `0092_atendimento_config_bot`
- `modulo_atendimento.config_bot_canal` — origem: `0092_atendimento_config_bot`
- `modulo_atendimento.config_ia` — origem: `0073_atendimento_uso_ia`
- `modulo_atendimento.config_prazo_aprovacao` — origem: `0081_atendimento_prazo_aprovacao`
- `modulo_atendimento.config_transbordo` — origem: `0082_atendimento_transbordo`
- `modulo_atendimento.contatos_canal` — origem: `0070_atendimento_base`
- `modulo_atendimento.conversa_eventos` — origem: `0095_atendimento_conversa_eventos`
- `modulo_atendimento.conversas` — origem: `0070_atendimento_base`
- `modulo_atendimento.dados_fixos` — origem: `0091_atendimento_conhecimento`
- `modulo_atendimento.faq` — origem: `0091_atendimento_conhecimento`
- `modulo_atendimento.feriados` — origem: `0099_atendimento_horario`
- `modulo_atendimento.horario_atendimento` — origem: `0099_atendimento_horario`
- `modulo_atendimento.mensagens` — origem: `0070_atendimento_base`
- `modulo_atendimento.pausas_bot` — origem: `0086_atendimento_pausas_bot`
- `modulo_atendimento.persona` — origem: `0098_atendimento_persona`
- `modulo_atendimento.promessas_proibidas` — origem: `0103_atendimento_espera_e_promessas`
- `modulo_atendimento.rascunhos_bot` — origem: `0080_atendimento_rascunhos_bot`
- `modulo_atendimento.rodadas_bot` — origem: `0077_atendimento_rodadas_bot`
- `modulo_atendimento.templates_canal` — origem: `0096_atendimento_templates_canal`
- `modulo_atendimento.templates_hsm` — origem: `0070_atendimento_base`
- `modulo_atendimento.textos_automaticos` — origem: `0085_atendimento_textos_automaticos`
- `modulo_atendimento.transbordos` — origem: `0082_atendimento_transbordo`
- `modulo_atendimento.uso_ia` — origem: `0073_atendimento_uso_ia`

### `modulo_estetica_capilar` (2)

- `modulo_estetica_capilar.fotos_evolucao` — origem: `0001_init`
- `modulo_estetica_capilar.pacientes` — origem: `0001_init`

### `modulo_financeiro` (10)

- `modulo_financeiro.fin_baixa` — origem: `0120_financeiro`
- `modulo_financeiro.fin_categoria` — origem: `0120_financeiro`
- `modulo_financeiro.fin_classificacao` — origem: `0128_financeiro_comissao`
- `modulo_financeiro.fin_comissao` — origem: `0128_financeiro_comissao`
- `modulo_financeiro.fin_conta` — origem: `0120_financeiro`
- `modulo_financeiro.fin_extrato_linha` — origem: `0124_financeiro_extrato`
- `modulo_financeiro.fin_lancamento` — origem: `0120_financeiro`
- `modulo_financeiro.fin_profissional` — origem: `0128_financeiro_comissao`
- `modulo_financeiro.fin_serie` — origem: `0120_financeiro`
- `modulo_financeiro.fin_transferencia` — origem: `0120_financeiro`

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
