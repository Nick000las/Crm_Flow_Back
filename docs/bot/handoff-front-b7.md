# Handoff para o front: B7 (uso de IA)

Plano: docs/bot/contratos.md (C6). Antes: handoff-front-b6.

## O que mudou

- O back mede cada chamada à IA (tokens e custo em centavos de real) e aplica um teto mensal por empresa. A IA ainda não responde clientes (isso vem depois); este marco entrega a medição, o teto e os avisos.
- Duas telas usam isso (FB4 do plano): o uso do mês para a gestão da empresa e, no painel do MASTER, a lista de empresas com o teto editável.
- Os avisos de 80% e 100% do teto chegam pelo sino (notificações já existentes), tipos `uso_ia_80` e `uso_ia_100`. Nada novo a fazer na tela de notificações.

## Valores

- Todo valor em dinheiro vem em **centavos de real**, como número com até 4 casas (fração de centavo): `totalCentavos: 1234.5678` é R$ 12,35 na tela. Só a exibição arredonda (2 casas em reais).
- `tetoCentavos` é inteiro (centavos) ou `null`.
- `percentual` vem cortado em 2 casas, nunca arredondado para cima; mostre como vem. É `null` sem teto ou com teto 0.
- Mês no formato `AAAA-MM`, contado no fuso da empresa.

## Rota da empresa: GET /atendimento/uso-ia?mes=AAAA-MM

DONO e MASTER. OPERADOR: 403. Módulo `atendimento` contratado e flag `atendimento.ia` ligada; sem a flag, 403 `FEATURE_NOT_ENABLED`. Sem `mes`, o mês atual. Mês inválido: 400.

```json
{
  "statusCode": 200,
  "data": {
    "mes": "2026-11",
    "totalCentavos": 1234.5678,
    "tetoCentavos": 5000,
    "percentual": 24.69,
    "porModelo": [
      {
        "modelo": "gpt-4o-mini",
        "chamadas": 812,
        "tokensEntrada": 410000,
        "tokensSaida": 95000,
        "tokensCache": 120000,
        "totalCentavos": 1234.5678
      }
    ],
    "permitido": true
  }
}
```

Bloqueada: `"permitido": false, "motivo": "..."`. `permitido` e `motivo` dizem o estado de agora, mesmo pedindo um mês passado.

| `motivo`            | Texto sugerido para a empresa                                      |
| ------------------- | ------------------------------------------------------------------ |
| `ia_desligada`      | "A IA não está ativa para a sua conta."                            |
| `teto_nao_definido` | "A IA ainda não foi liberada pela plataforma."                     |
| `teto_mensal`       | "O limite de IA deste mês foi atingido. Ela volta no próximo mês." |

## Rotas do MASTER

DONO e OPERADOR: 403; sem token, 401.

### GET /admin/atendimento/uso-ia?mes=AAAA-MM

Todas as empresas com o módulo `atendimento`, do maior uso para o menor. Sem `mes`, o mês atual de cada empresa.

```json
{
  "statusCode": 200,
  "data": [
    {
      "tenantId": "uuid",
      "nome": "Empresa X",
      "totalCentavos": 4980.1,
      "tetoCentavos": 5000,
      "percentual": 99.6,
      "permitido": true
    }
  ]
}
```

Aqui `permitido` e `motivo` seguem o **mês listado** (diferente da rota da empresa).

### PUT /admin/tenants/:tenantId/atendimento/teto-ia

Corpo: `{ "tetoCentavos": 5000 }`, inteiro maior ou igual a 0, ou `null`. Devolve o uso do mês da empresa, no formato da rota da empresa. Empresa inexistente: 404; valor inválido: 400.

- `null` = sem teto = **IA bloqueada** (`teto_nao_definido`). Toda empresa começa assim.
- `0` também bloqueia (`teto_mensal`).
- Subir o teto acima do gasto do mês libera a IA na hora.

## Como mostrar (sugestão)

- **Empresa:** cartão "Uso de IA do mês" com o total em reais, o teto, uma barra (`percentual`, aviso a partir de 80, alerta em 100), o seletor de mês e a tabela por modelo. Bloqueada: faixa com o texto do `motivo`. Sem teto: esconda a barra.
- **MASTER:** tabela das empresas (nome, gasto, teto, percentual, situação) com edição do teto em reais (converta para centavos inteiros ao enviar). Opção "Sem teto (bloqueia a IA)" manda `null`.

## Fora desta entrega

- Respostas da IA nas conversas, modo sombra e autopilot.
- Carteira recarregável (quando existir, o aviso de 100% vai oferecer a recarga).
- Embeddings e RAG.

## Como dividir o trabalho

- Planejamento: Opus.
- Regras de exibição e permissão: Opus em esforço médio.
- Telas e testes: Sonnet.
- Textos: Haiku.
