# S1-X01 · Investigação do WhatsApp Coexistence

Data da pesquisa: 2026-12-06. Insumo para a decisão D-S1-1 (docs/sprint-1.md, seções 4, 8 Bloco H e 10, CAN-02).

## Resumo

1. Coexistence deixa o mesmo número rodar no app WhatsApp Business (celular) e na Cloud API ao mesmo tempo, com histórico dos últimos 6 meses (só conversas 1:1), contatos e mensagens enviadas pelo app sincronizados.
2. Exige Embedded Signup com a feature de onboarding de usuários do app e exige que o parceiro seja Solution Partner ou Tech Provider. Cadastro manual de canal (phone_number_id, WABA, token) não ativa o Coexistence.
3. A documentação oficial da Meta não lista países excluídos nem cita o Brasil. Só fontes de BSPs dizem que o Brasil (+55) é suportado. Isso não está confirmado oficialmente.
4. Limites: 20 mensagens por segundo fixas, sem grupos, sem chamadas, sem mensagens temporárias, e desconexão automática se o app ficar cerca de 14 dias sem abrir.
5. Recomendação: o Coexistence resolve a necessidade de "responder pelo celular sem perder o número" pelo caminho oficial, mas só se a CRMFlow virar Tech Provider com Embedded Signup (CAN-02). Se o motivo da API não oficial era responder sem ser Tech Provider ou sem template/janela de 24 h, o Coexistence não resolve isso.

---

## 1. O que é e o que sincroniza

- **O que é.** O cliente conecta um número que já usa o app WhatsApp Business ao app Cloud API do parceiro. Ele continua usando o app para conversas 1:1, e o WhatsApp mantém o histórico sincronizado nos dois lados. O `waba_id` continua o mesmo após a conversão. [F1]
- **Histórico.** Conversas 1:1 dos últimos 6 meses (180 dias antes do onboarding). Grupos não entram. IDs de mídia só vêm para mídia dos 14 dias posteriores ao onboarding. [F1]
- **Contatos.** Todos os contatos com número de WhatsApp, entregues pelo webhook `smb_app_state_sync`. [F1]
- **Mensagens enviadas pelo app.** Espelhadas no webhook `smb_message_echoes`. [F1]
- **Janela de sincronização.** O parceiro tem 24 horas após o onboarding para pedir o histórico. Contatos e histórico só podem ser pedidos uma vez. Se perder o prazo, o cliente precisa desconectar e refazer o fluxo. [F1]
- **Webhooks novos a assinar:** `account_update`, `history`, `smb_app_state_sync`, `smb_message_echoes`. [F1]

## 2. Vale para número brasileiro (+55)?

- **Fonte oficial (F1):** a página de onboarding de usuários do app não lista países suportados nem excluídos, e não menciona o Brasil. Confirmado por busca no texto. **Lacuna: não há confirmação oficial.**
- **Fontes de BSPs (apoio):**
  - Uma FAQ de BSP (Chakra) cita o Brasil entre os países suportados [F4, resultado de busca, não aberta na íntegra].
  - Nigéria e África do Sul são apontados como não suportados por vários BSPs [F4].
  - Intercom e YCloud listam mais exclusões (por exemplo Austrália, Japão, Filipinas, Turquia, e UE/UK segundo a Intercom), e a Coral diz que quase tudo é suportado [F4]. **As listas se contradizem e algumas parecem desatualizadas.**
  - A respond.io (atualizada em 2026-12-03) cita só restrições de sanções (Crimeia, Cuba, Irã, Coreia do Norte, Síria) e diz que a elegibilidade depende de idade da conta e qualidade das mensagens. O Brasil não aparece. [F2]
- **Conclusão:** o Brasil provavelmente é suportado, mas isso vem de BSPs. Antes de decidir, confirmar com o suporte da Meta ou testando um número real +55 num app de teste.
- **Requisitos do número (F1, F3):** app WhatsApp Business versão 2.24.17 ou superior. A 360dialog diz que contas recém-criadas no app podem não ser elegíveis de imediato (tempo de uso e qualidade). Um blog fala em 7 dias de uso ativo; **não encontrei isso na Meta, trate como não verificado.** Número já ligado à Cloud API não pode ser convertido para Coexistence [F3].

## 3. Embedded Signup e Tech Provider

- **Embedded Signup: sim.** O Coexistence é feito por um fluxo de Embedded Signup com a feature `whatsapp_business_app_onboarding` (em versões v3 e anteriores do Embedded Signup). Na v5 vem ligada por padrão e pode ser desligada. Exige session logging e o evento `FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING`. O registro do número é pulado, pois já está registrado. [F1, F5]
- **Tech Provider/Solution Partner: sim.** O texto da Meta: "You must already be a Solution Partner or Tech Provider." [F1]
- **Aviso de versões.** A página cita a migração para Embedded Signup v4 (v2 e v3 descontinuadas em 15/10/2026) e Graph API v27.0. Conferir a versão vigente na hora de implementar. [F1]
- **O que a CRMFlow precisaria fazer, hoje cadastrando canal à mão:**
  1. Tornar-se Tech Provider (app Meta aprovado, Business Verification, App Review das permissões do WhatsApp). Esse processo de aprovação não foi detalhado nesta pesquisa; veja a documentação de Tech Provider.
  2. Implementar o Embedded Signup no front, com o fluxo de onboarding de usuários do app, e o backend que troca o código por token e guarda WABA e phone_number_id (é o CAN-02 do plano).
  3. Assinar os quatro webhooks novos e tratar `history`, `smb_app_state_sync` e `smb_message_echoes` (dentro das 24 h).
  4. Tratar `account_update` com `PARTNER_REMOVED` (desconexão).
  5. Cada número só pode estar ligado a um parceiro por vez [F2].
- **Consequência para o plano:** o texto do CAN-02 ("só quando a CRMFlow for Tech Provider") se confirma. Sem virar Tech Provider, o Coexistence não é possível.

## 4. Limitações

| Tema                                                            | O que a Meta diz [F1], salvo indicação                                                                                                                                                           |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Throughput                                                      | Número em uso nos dois lados tem throughput fixo de 20 mps.                                                                                                                                      |
| Grupos                                                          | Não suportados nem sincronizados.                                                                                                                                                                |
| Chamadas                                                        | Voz e vídeo não suportados.                                                                                                                                                                      |
| Mensagens temporárias, "ver uma vez", localização em tempo real | Desativadas nos chats 1:1.                                                                                                                                                                       |
| Listas de transmissão                                           | Desativadas: não criam novas, as existentes ficam só leitura.                                                                                                                                    |
| Recursos do app que deixam de funcionar                         | Catálogo, pedidos, status, respostas rápidas, etiquetas, mensagem de ausência, perfil comercial e Canais, conforme a tabela da Meta.                                                             |
| Multi-dispositivo                                               | O onboarding desvincula todos os dispositivos companheiros. Dá para revincular, menos WhatsApp para Windows e WearOS (a 360dialog confirma, e diz que eles não geram `smb_message_echoes`) [F3]. |
| Janela de 24 h                                                  | Vale só para mensagens da Cloud API. Mensagens enviadas pelo app não abrem nem estendem a janela da API. Fora da janela, a API exige template.                                                   |
| Cobrança                                                        | Mensagens enviadas pelo app seguem gratuitas. Mensagens pela Cloud API seguem o preço da Cloud API.                                                                                              |
| Verificação                                                     | Verificação clássica de negócio e selo oficial (conta oficial) não estão disponíveis; alternativas são verificação conduzida pelo parceiro ou Meta Verified [F3].                                |
| Migração                                                        | Número em Coexistence não migra entre WABAs [F3].                                                                                                                                                |

Observação de cobrança: o texto da Meta fala em preço da Cloud API sem detalhar o modelo atual de preços por mensagem/categoria. Consultar a tabela de preços vigente na Meta para estimar custo.

## 5. Riscos e desconexão

- **Desconexão pelo cliente.** O cliente vai em Configurações > Conta > Plataforma Empresarial e escolhe desconectar. O parceiro recebe o webhook `account_update` com evento `PARTNER_REMOVED`, que pode trazer `disconnection_info` (motivo e quem iniciou). A API de deregister não consegue remover um número que está nos dois lados. [F1]
- **Desconexão automática por inatividade.** O app precisa ser aberto periodicamente: a Meta diz cerca de 14 dias para o aparelho principal e 30 dias para dispositivos companheiros [F1]. A respond.io diz 14 dias [F2]; a 360dialog diz 13 dias [F3]. **Contradição: usar o valor conservador de 13 dias** e avisar o cliente.
- **Desinstalar o app** desconecta a conta [F3].
- **Efeito prático.** Ao desconectar, o canal da CRMFlow para de receber e de enviar até o cliente refazer o onboarding. O plano precisa de alerta na tela (canal "desconectado"), tratamento de `PARTNER_REMOVED` e aviso ao cliente para abrir o app.
- **Outros riscos.**
  - Sincronização do histórico em 24 h, uma única vez.
  - Operação em dois lados: duplicidade de atendimento (humano no celular e bot/CRM). Será preciso tratar os ecos do app como mensagens do atendente.
  - Dependência de aprovação da Meta (Tech Provider) e de elegibilidade do número, fora do controle da CRMFlow.
  - Documentação ainda muda (versões do Embedded Signup, listas de países); revalidar antes de implementar.

## 6. Recomendação para a D-S1-1

- **O Coexistence resolve a necessidade de fundo?** A necessidade que motivava a API não oficial, segundo o plano, era responder pelo número sem disparar. O Coexistence atende isso pelo caminho oficial: o cliente mantém o número e o app, e o CRM atende pela Cloud API sem arriscar banimento do número, que é o principal risco de uma API não oficial.
- **Condições para valer:**
  1. A CRMFlow se tornar Tech Provider e implementar o Embedded Signup (CAN-02). Sem isso, nada feito aqui funciona.
  2. Confirmar com a Meta (ou teste real) que o +55 é elegível e que o número do cliente atende aos requisitos (app 2.24.17+, tempo de uso).
  3. Aceitar as perdas: sem grupos, sem chamadas, sem mensagens temporárias, 20 mps, desconexão se o app ficar parado cerca de 14 dias.
- **Onde o Coexistence NÃO resolve:** quem precisa de grupos, de responder fora da janela de 24 h sem template, ou de operar sem ser Tech Provider. Nesses casos só a API não oficial entregaria, com o risco de banimento e de violar os termos do WhatsApp (risco geral conhecido, não pesquisado a fundo aqui).
- **Sugestão:** adiar a API não oficial. Antecipar o CAN-02 para ver se o processo de Tech Provider é viável e confirmar o +55. Se o Tech Provider for inviável no prazo, reavaliar a API não oficial só como exceção, com aceite explícito do risco pelo dono.

---

## Fontes

Datas de acesso: 2026-12-06. A leitura das páginas foi feita por ferramenta que resume o conteúdo; por isso, trechos entre aspas e números devem ser conferidos nas páginas antes de virarem contrato.

| Id  | Título                                                                                                                                                                                                                                                                                                                                                                        | URL                                                                                                      | Tipo                                                      | Acesso     |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | ---------- |
| F1  | Meta for Developers, Onboarding WhatsApp Business app users (Coexistence)                                                                                                                                                                                                                                                                                                     | https://developers.facebook.com/docs/whatsapp/embedded-signup/custom-flows/onboarding-business-app-users | Oficial Meta                                              | 2026-12-06 |
| F5  | Meta, Embedded Signup overview                                                                                                                                                                                                                                                                                                                                                | https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/overview       | Oficial Meta (só vista no resultado de busca, não aberta) | 2026-12-06 |
| F2  | respond.io, WhatsApp Business App Quick Start (WhatsApp Coexistence)                                                                                                                                                                                                                                                                                                          | https://respond.io/help/whatsapp/whatsapp-coexistence                                                    | BSP (apoio), modificada em 2026-12-03                     | 2026-12-06 |
| F3  | 360dialog, WhatsApp Coexistence                                                                                                                                                                                                                                                                                                                                               | https://docs.360dialog.com/partner/onboarding/whatsapp-coexistence                                       | BSP (apoio), sem data                                     | 2026-12-06 |
| F4  | Resultados de busca com FAQs de BSPs: Chakra (https://chakrahq.com/help/chat/faqs/coexistence-faqs), Intercom (https://intercom.help/supportos/en/articles/11025654-whatsapp-coexistence-integration), YCloud (https://www.ycloud.com/blog/whatsapp-business-app-coexistence-meta-update), Coral (https://docs.coralmessaging.com/en/functionality/coexistence-functionality) | BSPs (apoio), só resumo da busca, não abertas                                                            | 2026-12-06                                                |
