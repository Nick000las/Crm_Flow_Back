# Handoff para o front: B8 (anonimização em todos os módulos e retenção)

Plano: docs/bot/contratos.md (C4). Antes: handoff-front-b7.

## O que mudou

- Anonimizar uma pessoa no CRM (a ação de sempre, sem mudança de tela) agora limpa também o atendimento: as mensagens ficam sem texto e sem mídia, o contato perde nome e telefone, e as conversas abertas dela viram `resolvida`. Datas, contagens e métricas ficam.
- Se um módulo falhar nisso, o CRM anonimiza assim mesmo e fica uma **pendência**, que o sistema tenta de novo sozinho. A gestão pode ver as pendências (base da FB6).
- As conversas do atendimento vencem pelo prazo de retenção da empresa (`retencaoConversaMeses`, padrão 18 meses, já editável pelo MASTER na tela de empresa): um job diário apaga a conversa inteira, com a mídia. Sem tela nova.
- Excluir empresa (MASTER) apaga antes os arquivos dela; se o armazenamento recusar, a empresa não é excluída.

## Rota: GET /anonimizacoes/pendentes

DONO e MASTER da empresa do token. OPERADOR: 403. MASTER sem empresa escolhida: 403. Sem token: 401. Só leitura.

```json
{
  "statusCode": 200,
  "data": [
    {
      "id": "uuid",
      "pessoaId": "uuid",
      "modulo": "atendimento",
      "tentativas": 5,
      "ultimoErro": "P1001",
      "proximaTentativaEm": "2026-11-30T18:00:00.000Z",
      "criadaEm": "2026-11-30T12:00:00.000Z"
    }
  ]
}
```

- Só as não concluídas; lista vazia é o normal.
- `pessoaId` aponta para a pessoa já anonimizada (o nome dela no CRM é "Lead anonimizado"; não há dado pessoal aqui).
- `ultimoErro` é só um código técnico: mostre como "Erro técnico (código X)", não traduza.
- As tentativas seguem sozinhas (1, 5, 15, 60 e 240 min; depois a cada 6 h). Não há botão de reprocessar.

## Notificação nova (sino)

Tipo `anonimizacao_pendente`, enviada aos DONOs uma vez por pendência, na 5ª falha:

- Título: "Anonimização pendente".
- Corpo: "Os dados de uma pessoa anonimizada ainda não foram apagados de todos os módulos. O sistema segue tentando automaticamente; se o aviso persistir, fale com o suporte."
- `dados.pendenciaId`: o `id` da pendência. O clique leva à lista de pendências.

## Mudança: DELETE /admin/tenants/:id

Pode responder **503** `EXTERNAL_SERVICE_UNAVAILABLE` com "Não foi possível apagar os arquivos da empresa. Tente de novo." A empresa continua existindo: mostre a mensagem e deixe tentar de novo.

## Como mostrar (sugestão)

- Na área de LGPD/configurações da gestão: um cartão "Pendências de anonimização" que só aparece quando a lista não está vazia, com módulo, desde quando, tentativas e próxima tentativa.
- Na confirmação de anonimizar (tela já existente), nenhum texto muda; se quiser, acrescente "As conversas e a mídia do atendimento também são apagadas."
- Esse texto novo precisa da aprovação do dono do produto antes de entrar.

## Fora desta entrega

- Telas do atendimento (inbox): o contato anonimizado aparecerá como "anonimizado" quando houver inbox (B9).
- Reprocessar pendência pela tela.

## Como dividir o trabalho

- Planejamento: Opus.
- Regras de exibição e permissão: Opus em esforço médio.
- Telas e testes: Sonnet.
- Textos: Haiku.
