# Handoff para o front: B6 (webhook do WhatsApp e cadastro de canais)

Plano: docs/bot/contratos.md (C8). Antes: handoff-front-b5.

## O que mudou

- O back recebe as mensagens do WhatsApp pela Meta (`/webhooks/atendimento/whatsapp`). Essa rota é chamada só pela Meta; o front nunca a usa.
- Para a gestão da empresa há rotas novas: o cadastro dos números de WhatsApp (canais). É a base da tela FB3 do plano do front.
- As conversas e mensagens já são gravadas, mas ainda não há rota de leitura nem envio: a caixa de entrada entra no plano do front (B9) e no envio (Sprint 1).

## Rotas: /atendimento/canais

Quem pode: DONO e MASTER. OPERADOR recebe 403 (`FORBIDDEN`); sem a flag `atendimento.canal_whatsapp`, 403 `FEATURE_NOT_ENABLED` (`details.featureKey`); sem token, 401. O módulo `atendimento` precisa estar contratado (403 `MODULE_NOT_ENABLED`).

### GET /atendimento/canais

```json
{
  "statusCode": 200,
  "data": [
    {
      "id": "uuid",
      "tipo": "whatsapp",
      "nome": "Recepção",
      "numeroExibicao": "+55 11 99999-0000",
      "phoneNumberId": "123456789012345",
      "wabaId": "987654321",
      "estado": "inativo",
      "tokenConfigurado": true,
      "criadoEm": "2026-11-29T12:00:00.000Z",
      "atualizadoEm": "2026-11-29T12:00:00.000Z"
    }
  ]
}
```

Lista do mais antigo ao mais novo. O token nunca volta, nem cifrado: `tokenConfigurado` diz se existe.

### POST /atendimento/canais (201)

| Campo            | Regra                                             |
| ---------------- | ------------------------------------------------- |
| `nome`           | obrigatório, 1 a 100                              |
| `phoneNumberId`  | obrigatório, só dígitos, 5 a 30                   |
| `numeroExibicao` | opcional, até 30 (só exibição)                    |
| `wabaId`         | opcional, só dígitos, até 30                      |
| `token`          | opcional, 20 a 1000 (token de acesso da Meta)     |
| `estado`         | opcional, `ativo` ou `inativo` (padrão `inativo`) |

Campo desconhecido: 400.

### PUT /atendimento/canais/:id

Os mesmos campos, parcial (ao menos um; corpo vazio dá 400). `numeroExibicao`, `wabaId` e `token` aceitam `null` para limpar. Sem `token` no corpo, o token gravado fica como está.

### Erros que a tela trata

| Situação                                            | Resposta                                                                           |
| --------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Ativar sem token gravado nem enviado                | 400, `fields.estado`                                                               |
| Apagar o token (`null`) de canal ativo              | 400, `fields.token`: "Desative o canal antes de remover o token."                  |
| `estado: 'erro'` enviado                            | 400, `fields.estado`                                                               |
| `phoneNumberId` já cadastrado (em qualquer empresa) | 409 `RESOURCE_CONFLICT`, `fields.phoneNumberId`: "Este número já está cadastrado." |
| Canal inexistente ou de outra empresa               | 404                                                                                |
| Id que não é UUID                                   | 400                                                                                |
| Servidor sem a chave de cifra (`CANAL_TOKEN_KEY`)   | 503 ao enviar token                                                                |

### Estados

- `inativo`: o número está cadastrado, mas mensagens recebidas são descartadas.
- `ativo`: mensagens recebidas são gravadas.
- `erro`: só o sistema grava (ainda ninguém grava; entra com o envio, Sprint 1). Sai com um PUT de `ativo` ou `inativo`.

Não há exclusão de canal: desative pelo estado.

## Como mostrar (sugestão)

- Tela de configuração "Canais do WhatsApp", visível para DONO e MASTER e só com `atendimento.canal_whatsapp` ligada.
- Lista com nome, número de exibição, estado (selo) e "Token configurado: sim/não".
- Formulário: o token é um campo de senha, sempre vazio ao abrir; preencher troca o token, deixar vazio mantém. "Remover token" manda `token: null` (só com o canal inativo).
- Ligar/desligar: PUT com `estado`. Ao ativar sem token, mostre o erro de `fields.estado`.
- O `phoneNumberId` e o `wabaId` vêm do painel da Meta: um texto de ajuda curto ao lado dos campos.

## Fora desta entrega

- Caixa de entrada, leitura de conversas e mensagens, mídia na conversa (B9, plano do front).
- Envio de mensagens e confirmação do "PARAR" ao cliente (Sprint 1).
- Excluir canal.

## Como dividir o trabalho

- Planejamento: Opus.
- Regras de exibição e permissão: Opus em esforço médio.
- Tela e testes: Sonnet.
- Textos: Haiku.
