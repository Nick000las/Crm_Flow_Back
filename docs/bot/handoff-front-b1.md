# Handoff para o front: B1 (aviso de evento falho)

Plano: docs/bot/contratos.md (C1). Antes: —

## O que mudou

- Nova notificação no sino quando um evento de automação falha de vez (na 5ª falha seguida). É a única mudança para o front.
- Nenhuma rota nova. A notificação chega pelas rotas de notificações que já existem.
- A notificação não tem rota: o clique não navega. Marcar como lida funciona como nas outras.
- Recebem só os DONOs ativos da empresa. OPERADOR não recebe.
- No máximo um aviso a cada 24 h por empresa e por automação. O texto não diz qual automação falhou, então duas notificações iguais de automações diferentes são esperadas; mostre as duas.

## Campos da notificação

- `modulo`: `core`
- `tipo`: `evento_falho`
- `titulo`: "Falha em uma automação"
- `corpo`: "Um processamento automático não conseguiu concluir. Nossa equipe já foi avisada pelos registros do sistema."
- `dados`: sempre `{}`. Não dependa dele para esse tipo.
- Sem link nem rota.

## Contrato real

`GET /notificacoes`, autenticado. Parâmetros opcionais `pagina` (padrão 1) e `tamanho` (padrão 20, máximo 100). A ordem é a mais recente primeiro.

Resposta (envelope padrão do back):

```json
{
  "statusCode": 200,
  "data": {
    "itens": [
      {
        "id": "uuid",
        "modulo": "core",
        "tipo": "evento_falho",
        "titulo": "Falha em uma automação",
        "corpo": "Um processamento automático não conseguiu concluir. Nossa equipe já foi avisada pelos registros do sistema.",
        "dados": {},
        "lida_em": null,
        "created_at": "2026-11-24T12:00:00.000Z"
      }
    ],
    "total": 1,
    "naoLidas": 1,
    "pagina": 1,
    "tamanho": 20
  }
}
```

- `lida_em` e `created_at` vêm em snake_case, como estão no banco. `naoLidas` vem em camelCase. Use os nomes como vêm.
- `lida_em` é `null` enquanto a notificação não foi lida.

Marcar como lida:

- `POST /notificacoes/:id/lida`: `data` é a própria notificação, já atualizada.
- `POST /notificacoes/lidas`: `data` é `{ "marcadas": n }`.

Quem lê só vê as próprias notificações; o usuário vem do token.

## Como mostrar

- Ícone e estilo de alerta neutro (aviso). Não use vermelho de erro nem verde de sucesso.
- Mostrar `titulo` e `corpo` como vêm do back.
- Filtrar o ícone por `modulo === 'core'` e `tipo === 'evento_falho'`.
- Clique: sem navegação. Só marcar como lida.

## Fora desta entrega

- Tela de eventos falhos e reprocessamento: sem rota por ora. Não criar tela nem chamada para isso.
- Contador de não lidas: o `naoLidas` que já vem em `GET /notificacoes` basta.

## Como dividir o trabalho

- Planejamento: Opus.
- Tela e testes: Sonnet.
- Textos: Haiku.
