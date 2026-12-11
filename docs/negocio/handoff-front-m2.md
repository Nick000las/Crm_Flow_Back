# Handoff para o front: M2 (documentos legais e aceite)

Plano: docs/negocio/plano-sprint-negocio.md (M2). Documento do dono: docs/Matiz — sprint de negócio marcos, escopo e pontos em aberto (1).md (Marco 2).

## O que mudou

- **Documentos:** existem quatro tipos de documento legal: `termos_uso`, `privacidade`, `dpa` (a lista de subprocessadores é anexo do DPA) e `termos_ia`.
- **Versões:** o MASTER publica cada versão pelo painel, com o texto em Markdown. Uma versão publicada nunca muda.
- **Vigência:** a publicação escolhe quando a versão passa a valer: na hora ou numa data futura. De cada tipo, vale a versão mais recente cuja data já chegou.
- **Quem aceita:**
  - a **privacidade** cada usuário aceita por si, seja DONO ou OPERADOR;
  - os **contratos** (termos de uso, DPA e termos de IA) um DONO aceita pela conta inteira: o aceite de um DONO vale para todos os usuários.
- **Bloqueio total até aceitar:** com algum documento vigente sem aceite, **toda rota autenticada responde 403 `ACEITE_LEGAL_PENDENTE`**. Ficam fora do bloqueio:
  - `GET /me`;
  - `GET /auth/me`;
  - `GET /auth/session`;
  - `POST /auth/logout`;
  - as rotas `/legal/*` abaixo.
- **OPERADOR:** fica bloqueado até um DONO aceitar os contratos. Enquanto isso, ele pode aceitar a própria privacidade.
- **Clientes existentes:** os tenants que já existem também precisam aceitar, no próximo acesso.
- **Antes da primeira publicação:** enquanto o MASTER não publica nada, ninguém é bloqueado.
- **MASTER:** nunca é bloqueado.
- **O que continua rodando:** o bot, o webhook do WhatsApp e os jobs seguem normalmente; o bloqueio é só para as pessoas.
- **Tempo de efeito:**
  - uma versão que passa a valer (publicada agora ou chegando a data) começa a bloquear em **até 30 s**;
  - o aceite libera **na hora**.
- **Tempo real:** com pendência, os sockets `/atendimento` e `/kanban` recusam a conexão com `ACEITE_LEGAL_PENDENTE` (em `err.data.code`). Um socket que já estava conectado quando uma versão nova passou a valer segue até o access token expirar (até 15 min), como no M1.

## Formato de erro (o de sempre)

```json
{
  "statusCode": 403,
  "error": {
    "code": "ACEITE_LEGAL_PENDENTE",
    "message": "Os termos da conta aguardam o aceite do dono",
    "details": {
      "pendentes": [
        {
          "documentoId": "uuid",
          "tipo": "termos_uso",
          "versao": 2,
          "vigenteDesde": "2026-12-11T03:00:00.000Z",
          "quemAceita": "dono",
          "podeAceitar": false
        }
      ],
      "aguardandoDono": true
    }
  }
}
```

| Código | Quando | O que a UI faz |
| --- | --- | --- |
| `ACEITE_LEGAL_PENDENTE` (403) | Qualquer rota autenticada fora da lista acima, com aceite pendente. | Vá para a tela de aceite. Não é erro de permissão comum: não mostre "sem acesso". |

O interceptor global deve tratar esse código: ao recebê-lo, recarregar `/auth/me` (ou `GET /legal/pendencias`) e abrir a tela de aceite.

## `/auth/me`, `/me` e `/auth/session`: campo novo

O `user` passa a ter `legal`:

```json
{
  "tenantId": "uuid",
  "userId": "uuid",
  "role": "OPERADOR",
  "tenantStatus": "active",
  "legal": {
    "pendentes": [
      { "documentoId": "uuid", "tipo": "termos_uso", "versao": 2, "vigenteDesde": "2026-12-11T03:00:00.000Z", "quemAceita": "dono", "podeAceitar": false },
      { "documentoId": "uuid", "tipo": "privacidade", "versao": 1, "vigenteDesde": "2026-12-11T03:00:00.000Z", "quemAceita": "usuario", "podeAceitar": true }
    ],
    "aguardandoDono": true
  }
}
```

- `pendentes` vazio: o usuário segue normalmente.
- `pendentes` com itens: mostre **só** a tela de aceite. No resto da aplicação, todas as chamadas dariam 403.
- `quemAceita`:
  - `"usuario"`: o próprio usuário aceita (a privacidade);
  - `"dono"`: um DONO aceita pela conta (os contratos).
- `podeAceitar: false`: o usuário não pode aceitar esse item, porque é um OPERADOR diante de um contrato.
- `aguardandoDono: true`: falta o aceite de um DONO. Mostre "Os termos da conta aguardam o aceite do responsável", junto com os itens que o próprio usuário pode aceitar.
- O MASTER sempre recebe `{ "pendentes": [], "aguardandoDono": false }`.

## Tenant (usuário logado)

Exigem um token válido e respondem mesmo com aceite pendente.

### GET /legal/pendencias

```json
{
  "pendentes": [ { "documentoId": "uuid", "tipo": "privacidade", "versao": 3, "vigenteDesde": "…", "quemAceita": "usuario", "podeAceitar": true } ],
  "aguardandoDono": false,
  "agendados": [ { "documentoId": "uuid", "tipo": "termos_uso", "versao": 4, "vigenteDesde": "2027-01-10T03:00:00.000Z" } ]
}
```

`agendados` lista as versões publicadas com vigência futura, de todos os tipos. Uso sugerido: um aviso "Novos termos a partir de 10/01/2027", com link para o texto. **Uma versão agendada ainda não pode ser aceita** (409); o aceite fica disponível a partir da data.

### GET /legal/documentos/:id

Devolve uma versão com o texto em Markdown:

```json
{ "id": "uuid", "tipo": "termos_uso", "versao": 2, "conteudo": "# Termos de uso\n…", "conteudoSha256": "hex", "vigenteDesde": "…", "vigente": true, "publicadoPor": "uuid", "publicadoPorEmail": "…", "criadoEm": "…" }
```

Respostas de erro:
- id inválido: 400;
- id inexistente: 404.

Renderize o Markdown com sanitização (sem HTML cru).

### POST /legal/aceites

```json
{ "documentoId": "uuid" }
```

O back grava o aceite com o IP e o user-agent da requisição. (Deploy: atrás de proxy ou balanceador, `TRUST_PROXY` precisa estar configurado; sem ele, o IP gravado é o do proxy.)

| Resposta | Quando |
| --- | --- |
| **201** | Aceite novo: `{ "documentoId", "tipo", "versao", "aceitoEm" }`. |
| **200** | Já estava aceito, pelo usuário (privacidade) ou por outro DONO (contrato). Mesmo corpo do 201, com o `aceitoEm` do aceite que já existia. O clique duplo é seguro. |
| 400 | `documentoId` ausente ou inválido. |
| 403 `FORBIDDEN` | Um OPERADOR tentou aceitar um contrato, ou quem tentou é o MASTER. |
| 404 | O documento não existe. |
| 409 `RESOURCE_CONFLICT` | Não é a versão vigente: uma versão antiga, ou uma agendada que ainda não vale. Recarregue as pendências. |

Depois de aceitar tudo, recarregue `/auth/me`: `pendentes` volta vazio, e as rotas são liberadas na hora.

## Painel MASTER

Todas as rotas abaixo exigem um token MASTER. Outro papel recebe 403, e um body inválido recebe 400 com `error.fields`.

### POST /admin/documentos-legais

```json
{ "tipo": "termos_uso", "conteudo": "# Termos de uso\n…", "vigenteDesde": "2027-01-10T00:00:00-03:00" }
```

- `tipo`: `termos_uso`, `privacidade`, `dpa` ou `termos_ia`.
- `conteudo`: Markdown de 1 a 200.000 caracteres, contados sem os espaços das pontas.
- `vigenteDesde`: opcional.
  - **Sem o campo**, a versão vale na hora.
  - Com o campo, é uma data e hora ISO 8601 **com fuso** (`-03:00` ou `Z`), no futuro. Data no passado ou sem fuso: 400.
- O número da versão é automático (a última do tipo + 1).
- **201**: a versão publicada, sem o texto: `{ id, tipo, versao, conteudoSha256, vigenteDesde, publicadoPor, publicadoPorEmail, criadoEm }`.
- **409 `RESOURCE_CONFLICT`**: a vigência é anterior à da última versão do mesmo tipo. `details` traz `{ versao, vigenteDesde }` dessa versão.
- **Não há edição nem exclusão:** para corrigir um texto, publique uma versão nova. A UI deve deixar claro, antes de confirmar, que a publicação vai pedir o aceite de todos os usuários (ou DONOs) de todas as contas a partir da vigência.

### GET /admin/documentos-legais

Lista todas as versões, sem o texto, por tipo e da versão mais nova para a mais antiga. Cada item tem os campos do 201 mais:
- `vigente`: é a versão que vale hoje no tipo;
- `agendada`: a vigência ainda não chegou.

### GET /admin/documentos-legais/:id

A versão com o texto. Mesmo formato de `GET /legal/documentos/:id`.

### GET /admin/tenants/:id/aceites-legais

Os aceites de um tenant, do mais recente ao mais antigo:

```json
[
  { "id": "uuid", "documentoId": "uuid", "tipo": "dpa", "versao": 1, "tenantNome": "Clínica X", "usuarioId": "uuid", "usuarioEmail": "dono@x.com", "papel": "DONO", "ip": "203.0.113.7", "userAgent": "Mozilla/5.0 …", "aceitoEm": "…" }
]
```

O aceite é a prova jurídica e **continua existindo depois da exclusão do tenant**. Por isso a rota não devolve 404 para um tenant apagado: ela devolve os aceites guardados.

## O que a UI precisa

- [ ] Ao montar a sessão, ler `user.legal`. Com `pendentes` não vazio, mostrar só a tela de aceite, sem menu e sem conectar o socket de tempo real.
- [ ] Na tela de aceite:
  - listar cada pendente com o nome do tipo (Termos de uso, Política de privacidade, Acordo de tratamento de dados (DPA) e Termos de IA) e a versão;
  - deixar abrir o texto (`GET /legal/documentos/:id`);
  - pedir um checkbox de aceite por item.
- [ ] Item com `podeAceitar: false`: mostrar sem checkbox, com o aviso de que o responsável pela conta precisa aceitar.
- [ ] `aguardandoDono: true`: depois que o usuário aceitar o que pode, mostrar a espera, com um botão "Verificar de novo" que recarrega `/auth/me`, e o botão de sair.
- [ ] Interceptor global: um 403 `ACEITE_LEGAL_PENDENTE` em qualquer chamada recarrega `/auth/me` e leva para a tela de aceite.
- [ ] Versões agendadas (`agendados`): mostrar um aviso com a data e o link para o texto.
- [ ] Painel MASTER:
  - tela de documentos legais com a lista de versões e os selos vigente e agendada;
  - formulário de publicação com o tipo, o editor de Markdown com pré-visualização, e "vale a partir de" (agora ou data e hora);
  - confirmação antes de publicar.
- [ ] Painel MASTER, no detalhe do tenant: a aba "Aceites legais" com documento, versão, quem aceitou, papel, data, IP e user-agent.

## Fora deste marco

- **Os textos:** a redação e a revisão por advogado são do dono. Os prazos do rascunho legal (5, 15 e 60 dias) precisam seguir a régua decidida para o M9 antes da publicação: carência de 3 dias, avisos no vencimento e nos dias 3 e 7, suspensão no 15º dia, e "exclusão" como cancelamento da assinatura, sem apagar dados. O back guarda o texto que o MASTER publicar.
- **Página pública dos termos**, para quem ainda não tem login: não entrou.
- **Leitura pelo DONO do histórico de aceites da própria conta:** não entrou. Hoje só o MASTER vê os aceites.
