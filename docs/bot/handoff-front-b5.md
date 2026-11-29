# Handoff para o front: B5 (armazenamento de arquivos)

Plano: docs/bot/contratos.md (C5). Antes: handoff-front-b4 (sem mudança de front).

## O que mudou

- O back agora guarda arquivos (mídia das conversas) num bucket privado. Nenhuma tela do cliente muda neste marco: a mídia das conversas chega com o webhook (B6) e as telas de conversa entram no plano do front (B9).
- Para a equipe da plataforma há uma rota nova, só MASTER: o uso do armazenamento.

## Rota: GET /admin/armazenamento (só MASTER)

DONO e OPERADOR recebem 403; sem token, 401.

```json
{
  "statusCode": 200,
  "data": {
    "usadoBytes": 5370000000,
    "cotaBytes": 10000000000,
    "percentual": 53.7,
    "porTenant": [{ "tenantId": "uuid", "nome": "Empresa X", "bytes": 4000000000, "arquivos": 812 }]
  }
}
```

- `porTenant` vem do maior para o menor uso.
- `cotaBytes` é o teto total da plataforma (padrão 10 GB, decimal: 10.000.000.000 bytes).
- Tudo na base decimal: 1 GB = 1.000.000.000 bytes. No exemplo, `usadoBytes` 5.370.000.000 é "5,37 GB" de "10 GB". Formate os bytes na mesma base.
- `porTenant` traz **só as empresas com algum uso** (bytes ou arquivos acima de zero). Empresa sem arquivo não aparece; não é erro.
- `percentual` vem **cortado** em até 2 casas, nunca arredondado para cima (99,999% vem 99.99). É o mesmo valor que decide o alerta e que aparece no e-mail, então a tela e o e-mail sempre concordam: mostre o número como vem, sem arredondar de novo.
- O aviso de 80% vale com `percentual >= 80`, e o alerta de 100% com `percentual >= 100` (cota estourada: arquivos novos ficam indisponíveis).

## Como mostrar (sugestão)

- No painel do MASTER: uma barra de uso (`percentual`), com aviso a partir de 80% e alerta em 100% ("arquivos novos ficam indisponíveis").
- Tabela por empresa: nome, tamanho em MB/GB (formatar no front) e quantidade de arquivos.
- Os e-mails de alerta aos MASTER já saem do back; a tela é só leitura.

## Fora desta entrega

- Tela de mídia nas conversas e o estado "mídia indisponível" (B6 + plano do front, FB6).
- Ajuste de cota pela tela (a cota vem de variável de ambiente).

## Como dividir o trabalho

- Planejamento: Opus.
- Tela e testes: Sonnet.
- Textos: Haiku.
