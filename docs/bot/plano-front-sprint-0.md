# Plano do front: Sprint 0 do bot

> Estado em 30/11/2026. O back da Sprint 0 está pronto (marcos B0 a B9, contratos C1 a C8 em [contratos.md](contratos.md)). Este plano junta, em marcos de front, tudo o que os handoffs `handoff-front-b0.md` a `handoff-front-b8.md` pediram. O contrato exato de cada rota está no handoff indicado: em caso de dúvida, vale o handoff, e acima dele o back.

## Como usar este plano

- Cada marco tem a base (qual handoff), o que fazer, os critérios de aceite e a divisão por agente.
- Alguns marcos já foram pedidos ao front por prompt ao fim do marco do back. Antes de começar um marco, confira no código do front o que já existe e faça só o que falta; registre o que encontrou no fechamento do marco.
- Um marco por vez, com parada para revisão no fim. Nada aqui muda o back: se o contrato não bastar, anote e pergunte.
- Toda tela nova esconde a entrada de menu quando a flag ou o papel não permitem. Isso é só experiência: o back responde 403 de qualquer jeito, e a tela trata o 403 sem quebrar.

## Orquestração (vale para todos os marcos)

| Tarefa                                                     | Quem                |
| ---------------------------------------------------------- | ------------------- |
| Plano do marco, revisão e fechamento                       | Opus                |
| Regras de exibição, permissão, contagens e estados de erro | Opus, esforço médio |
| Telas, componentes e testes                                | Sonnet              |
| Tipos, textos, rótulos e mensagens                         | Haiku               |

## Ordem sugerida

FB0 → FB7 → FB2 → FB1 → FB5 → FB3 → FB4 → FB8 → FB6. A FB0 vem antes porque as outras usam o que ela cria. As demais vão da mais simples e mais usada (login, autoria) para as que dependem de configuração da plataforma (canais, IA, armazenamento, pendências).

---

## FB0. Base comum

**Base:** handoffs B2 (flags em `/auth/me`), B5 e B7 (valores), B1 (notificações).

**O que fazer:**

- Um único ponto para saber se uma flag está ligada: `GET /auth/me` → `data.user.featuresAtivas` (lista de strings). O back guarda as flags em cache por 30 s: recarregue `/auth/me` ao abrir uma tela de configuração.
- Tratamento padrão dos erros: 401 (sessão), 403 `FORBIDDEN` (papel), 403 `FEATURE_NOT_ENABLED` com `details.featureKey` (flag), 403 `MODULE_NOT_ENABLED` com `details.moduleKey` (módulo), 400 com `error.fields` (campo a campo), 409 `RESOURCE_CONFLICT`, 429 com `Retry-After`, 503 (serviço indisponível, tentar de novo).
- Formatadores:
  - bytes na **base decimal** (1 GB = 1.000.000.000 bytes);
  - dinheiro em **centavos de real** com até 4 casas, arredondado só na exibição para 2 casas em reais;
  - percentual: mostrar **como vem** (o back já corta em 2 casas);
  - mês `AAAA-MM` como "novembro de 2026".
- Ícones e estilos do sino para os tipos novos de notificação: `evento_falho` (B1), `uso_ia_80` e `uso_ia_100` (B7), `anonimizacao_pendente` (B8). Título e corpo vêm do back e são mostrados como vêm.

**Critérios de aceite:**

- Uma tela que depende de flag some do menu quando a flag sai de `featuresAtivas`, e mostra um estado neutro se o back responder 403.
- Os formatadores têm testes com os exemplos dos handoffs (5.370.000.000 bytes → "5,37 GB"; 1234,5678 centavos → "R$ 12,35"; 99.99 → "99,99%").
- As quatro notificações novas aparecem no sino com o título e o corpo do back. Só `anonimizacao_pendente` navega, para a lista de pendências.

**Agentes:** regras de erro e flag com Opus médio; formatadores, testes e componentes com Sonnet; rótulos com Haiku.

---

## FB7. Login: tratamento do 429

**Base:** [handoff-front-b0.md](handoff-front-b0.md).

**O que fazer:** nas telas de identificação do e-mail e de senha, o 429 mostra `error.message`, desabilita o envio e mostra uma contagem regressiva a partir do `Retry-After` (segundos inteiros, entre 1 e 900). Ao zerar, o botão volta.

**Critérios de aceite:**

- A 6ª senha errada mostra a mensagem e a contagem, e o botão só volta ao zerar.
- O `Retry-After` é lido de uma API em outra origem (o CORS já o expõe).
- A tela nunca diz se o e-mail existe.

**Agentes:** regra da contagem com Opus médio; tela e testes com Sonnet.

---

## FB2. Autoria "Assistente" e o Assistente fora dos seletores

**Base:** [handoff-front-b2.md](handoff-front-b2.md).

**O que fazer:**

- Histórico e atividades mostram o autor "Assistente" com ícone próprio (não avatar de pessoa) quando o autor é o usuário técnico.
- `GET /crm/usuarios` já não traz o Assistente: confira que nenhum seletor de responsável do CRM monta a lista por outra fonte.
- O seletor de membros do **Kanban** é de outro dev: só registre se o Assistente aparecer lá.

**Critérios de aceite:**

- Uma atividade registrada pelo Assistente (por exemplo, no teste de ponta a ponta do back) aparece com "Assistente" e o ícone próprio.
- Nenhum seletor de responsável do CRM oferece o Assistente.

**Agentes:** Sonnet; texto e ícone com Haiku.

---

## FB1. Permissões do Assistente

**Base:** [handoff-front-b2.md](handoff-front-b2.md) (FB1).

**O que fazer:**

- Tela Configurações → Assistente (DONO e MASTER, flag `crm.assistente`): `GET/PUT /crm/configuracoes/assistente/acoes`, com duas seções, "Pode fazer" (as liberáveis, com chave liga e desliga) e "Nunca pode fazer" (as proibidas, só leitura). Use os rótulos que vêm na resposta. Salve só o que mudou.
- Coluna "Assistente" (papel `BOT`) na tela de permissões por campo, quando `papeis` da resposta trouxer `BOT`.

**Critérios de aceite:**

- Com a flag desligada, a tela não aparece. OPERADOR não vê a tela.
- Ligar uma ação e recarregar mostra a ação ligada. As proibidas nunca são enviadas.
- A coluna BOT aparece só com `crm.assistente`, e um campo sensível nasce oculto para ela.

**Agentes:** regras de exibição com Opus médio; tela e testes com Sonnet; textos com Haiku.

---

## FB5. Dias de esfriar por pipeline

**Base:** [handoff-front-b3.md](handoff-front-b3.md) (FB5).

**O que fazer:**

- Seletor de pipeline na tela de inatividade, com `GET/PUT /crm/configuracoes/inatividade?pipelineId=`. Só os status `aberto` são editáveis; ganho e perdido aparecem só para leitura.
- No editor de status do pipeline e na criação de status, o campo de dias (`staleDays`, de 1 a 365 ou vazio) só aparece com a flag `crm.inatividade` e para a categoria `aberto`. Trocar a categoria para ganho ou perdido manda `staleDays: null`.
- Depois de salvar o status, releia os dias pelo GET de inatividade, porque a resposta do PUT do status não os traz.

**Critérios de aceite:**

- Trocar de pipeline mostra os dias daquele pipeline; sem pipeline, vale o padrão (Vendas).
- Um erro 400 de um status mantém o que foi digitado e mostra o erro no campo dele.
- Sem `crm.inatividade`, o campo de dias não aparece e o resto do status salva normalmente.

**Agentes:** regras com Opus médio; telas e testes com Sonnet.

---

## FB3. Canais do WhatsApp

**Base:** [handoff-front-b6.md](handoff-front-b6.md).

**O que fazer:**

- Tela "Canais do WhatsApp" (DONO e MASTER, módulo `atendimento` e flag `atendimento.canal_whatsapp`): lista, criar e editar com `GET`, `POST` e `PUT /atendimento/canais`.
- O token é um campo de senha, sempre vazio ao abrir; vazio mantém o atual; "Remover token" manda `token: null` e só funciona com o canal inativo. A lista mostra "Token configurado: sim/não".
- Selo de estado (`ativo`, `inativo`, `erro`) e o liga e desliga pelo `estado`. Texto de ajuda para `phoneNumberId` e `wabaId`, que vêm do painel da Meta.

**Critérios de aceite:**

- O token nunca aparece na tela nem no estado da aplicação depois de salvo.
- Ativar sem token mostra o erro de `fields.estado`; número repetido mostra o 409 em `fields.phoneNumberId`; um 503 mostra um erro genérico de configuração.
- Não há botão de excluir canal.

**Agentes:** regras de token e estado com Opus médio; tela e testes com Sonnet; textos com Haiku.

---

## FB4. Uso de IA

**Base:** [handoff-front-b7.md](handoff-front-b7.md).

**O que fazer:**

- Cartão "Uso de IA do mês" para a gestão (DONO e MASTER, flag `atendimento.ia`): `GET /atendimento/uso-ia?mes=`, com total, teto, barra pelo percentual (aviso a partir de 80, alerta em 100), seletor de mês e tabela por modelo. Bloqueada: faixa com o texto do `motivo`.
- Painel do MASTER: `GET /admin/atendimento/uso-ia?mes=` (todas as empresas) e edição do teto por `PUT /admin/tenants/:tenantId/atendimento/teto-ia`, em reais na tela e em centavos inteiros no envio; "Sem teto" manda `null` e bloqueia a IA.

**Critérios de aceite:**

- Os valores batem com a API, arredondados só na exibição.
- Empresa sem teto mostra "A IA ainda não foi liberada pela plataforma" e esconde a barra. Teto 0 também bloqueia.
- Subir o teto acima do gasto no painel do MASTER libera a empresa (o GET seguinte traz `permitido: true`).
- Os textos dos motivos são os sugeridos no handoff, ou os que o dono aprovar.

**Agentes:** regras de valores e motivos com Opus médio; telas e testes com Sonnet; textos com Haiku.

---

## FB8. Armazenamento no painel do MASTER

**Base:** [handoff-front-b5.md](handoff-front-b5.md).

**O que fazer:** no painel do MASTER, `GET /admin/armazenamento`: barra de uso (`percentual`), aviso a partir de 80 e alerta em 100 ("arquivos novos ficam indisponíveis"), e a tabela por empresa (nome, tamanho em base decimal, quantidade de arquivos), só com as empresas que têm uso.

**Critérios de aceite:**

- O percentual aparece como vem, igual ao do e-mail de alerta.
- 5.370.000.000 bytes aparecem como "5,37 GB".
- DONO e OPERADOR não veem o painel.

**Agentes:** Sonnet; textos com Haiku.

---

## FB6. Pendências de anonimização e erros novos

**Base:** [handoff-front-b8.md](handoff-front-b8.md) e [handoff-front-b1.md](handoff-front-b1.md).

**O que fazer:**

- Cartão "Pendências de anonimização" na área de LGPD ou de configurações da gestão (DONO e MASTER): `GET /anonimizacoes/pendentes`. Aparece só quando a lista não está vazia, com módulo, desde quando, tentativas e próxima tentativa. `ultimoErro` aparece como "Erro técnico (código X)". Sem botão de reprocessar.
- A notificação `anonimizacao_pendente` leva a esse cartão (`dados.pendenciaId`). A `evento_falho` não navega.
- `DELETE /admin/tenants/:id` pode responder 503 "Não foi possível apagar os arquivos da empresa. Tente de novo.": a empresa continua existindo, mostre a mensagem e deixe tentar de novo.
- Na confirmação de anonimizar, nenhum texto muda sem aprovação do dono (a frase sugerida está no handoff B8).

**Critérios de aceite:**

- Com a lista vazia, o cartão não aparece; com uma pendência, aparece com os dados do back.
- Clicar na notificação abre o cartão.
- O 503 da exclusão não some com a empresa da lista.

**Agentes:** regras com Opus médio; telas e testes com Sonnet; textos com Haiku.

---

## Fora deste plano

- **Caixa de entrada do atendimento** (conversas, mensagens, mídia na conversa e o estado "mídia indisponível", contato anonimizado): o back ainda não tem rotas de leitura de conversa. Entra com a Sprint 1, junto com o envio de mensagens.
- Confirmação do "PARAR" ao cliente, respostas da IA, modo sombra e autopilot: Sprint 1.
- Tela de eventos falhos e reprocessamento, reprocessar pendência de anonimização, excluir canal e carteira de créditos de IA: sem rota no back.

## Fechamento do plano

O front termina a Sprint 0 quando:

- os marcos FB0 a FB8 estiverem fechados com os critérios acima;
- cada marco tiver os seus testes no front;
- o build e os testes do front passarem;
- um roteiro manual tiver sido percorrido contra o back de dev: login com 429, ações do Assistente, dias por pipeline, canal cadastrado, uso de IA com teto, armazenamento e uma pendência de anonimização.
