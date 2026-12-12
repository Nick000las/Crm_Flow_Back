# Handoff para o front: M3 (guia de configuração com checklist e score)

Plano: docs/negocio/plano-sprint-negocio.md (M3). Documento do dono: docs/Matiz — sprint de negócio marcos, escopo e pontos em aberto (1).md (Marco 3).

## O que mudou

- **Guia de configuração:** cada conta tem um checklist de 8 itens, com um score de 0 a 100.
- **Quem vê:** só o **DONO**. O OPERADOR e o MASTER recebem 403 nas rotas do guia. O MASTER vê o guia de qualquer conta pelo painel.
- **Estado de cada item:** o back calcula o estado a partir dos dados reais da conta. Não existe marcação manual, então a UI **não** tem botão de "marcar como feito". Os estados possíveis:
  - `feito`;
  - `pendente`;
  - `nao_se_aplica`: o módulo do item não foi contratado.
- **Peso efetivo:** quando um item não se aplica, o peso dele é dividido entre os outros na mesma proporção. Por isso o score sempre fecha em 100. Use `pesoEfetivo` (inteiro) para mostrar quanto cada item vale, e não `peso`.
- **Obrigatórios:** são WhatsApp conectado, lead respondido e funil configurado. Um obrigatório que não se aplica não conta como pendente.
- **Dispensar:** o DONO pode esconder o guia, mas só depois de fazer todos os obrigatórios. Antes disso o back responde 409. Depois de dispensado, o guia não aparece mais.
- **Conclusão:** o back grava a conclusão uma única vez, na primeira destas situações: o score chega a 100, ou o DONO dispensa o guia. A conclusão guarda a data, o score daquele momento (por exemplo, "finalizado com 72%") e o motivo.
- **Score em 100 sem dispensa:** o guia continua visível (`oculto: false`) até o DONO dispensar. Decidam na UI se mostram um estado de "tudo pronto".
- **Atraso:** o resumo do `/auth/me` e a listagem do painel podem levar até **30 s** para refletir uma mudança. `GET /onboarding` é sempre calculado na hora. Depois de dispensar, o resumo atualiza na hora.

## Itens (chaves estáveis para o tour do Driver.js)

| `chave` | Peso | Obrigatório | Módulo | Fica `feito` quando | Tela para onde o tour leva |
| --- | --- | --- | --- | --- | --- |
| `whatsapp_conectado` | 25 | sim | atendimento | Existe um canal de WhatsApp **ativo**. | Cadastro de canais (WhatsApp) |
| `lead_respondido` | 20 | sim | atendimento | Uma mensagem de resposta foi **enviada de verdade**, por um humano ou pelo bot. Texto automático (boas-vindas, fora do horário) e template não contam. | Inbox de atendimento |
| `funil_configurado` | 15 | sim | crm | O usuário criou ou editou um pipeline, ou criou, editou, reordenou ou excluiu uma etapa (status). O pipeline padrão, sem mexer, não conta. | Configurações → Pipelines |
| `bot_configurado` | 12 | não | atendimento | O bot está **ligado** (chave geral) **e** a persona (nome e tom do assistente) foi salva. | Configurações do bot |
| `horario_configurado` | 8 | não | atendimento | Existe pelo menos um intervalo de horário de atendimento. | Horário de atendimento |
| `campos_crm` | 8 | não | crm | Existe pelo menos um campo personalizado ativo. Os campos do sistema não contam. | Configurações → Campos |
| `usuario_convidado` | 6 | não | (core) | Existe outro usuário DONO ou OPERADOR na conta. O convite enviado já conta, mesmo antes de a pessoa definir senha. | Usuários |
| `formulario_publicado` | 6 | não | crm | Existe um formulário ativo com uma versão publicada. | Formulários do CRM |

A ordem da tabela é a mesma em que `itens` chega. As chaves não mudam: guardem o mapeamento chave → rota do front num lugar só.

**Contas que já existiam:** o funil começa como "não editado", mesmo que alguém já tenha mexido nele antes do M3. O item passa a `feito` na próxima mudança no funil.

## Formato de erro (o de sempre)

```json
{
  "statusCode": 409,
  "error": {
    "code": "ONBOARDING_OBRIGATORIOS_PENDENTES",
    "message": "Conclua os itens obrigatórios antes de dispensar o guia",
    "details": { "pendentes": ["lead_respondido", "funil_configurado"] }
  }
}
```

| Código | Quando | O que a UI faz |
| --- | --- | --- |
| `ONBOARDING_OBRIGATORIOS_PENDENTES` (409) | `POST /onboarding/dispensar` com algum obrigatório pendente. | Destaque os itens de `details.pendentes`. O ideal é nem habilitar o botão: use `podeDispensar`. |
| `FORBIDDEN` (403) | OPERADOR ou MASTER nas rotas `/onboarding`. | Não mostre o guia para esses papéis. O `/auth/me` deles já vem com `onboarding: null`. |

## `/auth/me`, `/me` e `/auth/session`: campo novo

```json
{
  "user": {
    "tenantId": "uuid",
    "userId": "uuid",
    "role": "DONO",
    "modulosAtivos": ["atendimento", "crm"],
    "featuresAtivas": [],
    "tenantStatus": "active",
    "legal": { "pendentes": [], "aguardandoDono": false },
    "onboarding": { "score": 45, "oculto": false, "obrigatoriosFeitos": false }
  }
}
```

- `onboarding` é `null` para quem não é DONO, e também se o cálculo do guia falhar (o erro fica no log do back). Com `null`, não mostre o guia; a sessão segue normal.
- Use o resumo para decidir se mostra o guia (`oculto: false`) e para pintar o indicador de progresso. Para a lista de itens, chame `GET /onboarding`.

## Tenant (DONO)

### GET /onboarding

Calcula na hora. Resposta `200`:

```json
{
  "data": {
    "itens": [
      {
        "chave": "whatsapp_conectado",
        "modulo": "atendimento",
        "obrigatorio": true,
        "peso": 25,
        "pesoEfetivo": 25,
        "estado": "feito"
      }
    ],
    "score": 45,
    "obrigatoriosFeitos": false,
    "obrigatoriosPendentes": ["lead_respondido"],
    "podeDispensar": false,
    "oculto": false,
    "dispensadoEm": null,
    "conclusao": null
  }
}
```

- `itens` traz sempre os 8, na ordem da tabela acima.
- `conclusao`, quando existe, vem como `{ "concluidoEm": "ISO", "score": 72, "motivo": "dispensa" | "score_100" }`.
- `podeDispensar` é `obrigatoriosFeitos && !oculto`.

### POST /onboarding/dispensar

Sem corpo. Resposta `200` com o mesmo formato de `GET /onboarding`, já com `oculto: true`, `dispensadoEm` preenchido e a `conclusao` gravada. Chamar de novo devolve o mesmo estado sem regravar nada. Se houver obrigatório pendente, responde `409 ONBOARDING_OBRIGATORIOS_PENDENTES`.

## Painel MASTER

### GET /admin/tenants (mudou)

Cada tenant da lista ganha o campo `onboarding`:

```json
{ "id": "uuid", "nome": "Loja X", "status": "active", "onboarding": { "score": 72, "conclusao": { "concluidoEm": "ISO", "score": 72, "motivo": "dispensa" } } }
```

`conclusao` é `null` enquanto a conta não concluiu o guia. O `onboarding` inteiro vem `null` quando o cálculo daquele tenant falhou; mostre "—" e siga com os outros.

### GET /admin/tenants/:id/onboarding

O guia completo da conta, no formato de `GET /onboarding`. Um tenant que não existe dá `404`; um id inválido dá `400`.

## O que a UI precisa

- [ ] Guia visível só para o DONO e só quando `onboarding.oculto` é `false`.
- [ ] Lista dos itens com o estado e o `pesoEfetivo`. Esconda ou deixe em cinza os itens `nao_se_aplica`.
- [ ] Os 3 obrigatórios marcados como tal.
- [ ] Tour do Driver.js por `chave`, levando à tela da tabela acima.
- [ ] Botão "Dispensar guia" habilitado só com `podeDispensar`. Com o 409, destaque `details.pendentes`.
- [ ] Recarregue `GET /onboarding` quando o usuário voltar ao guia, porque os dados podem ter mudado em outra tela.
- [ ] Painel MASTER: coluna de score na lista de tenants, mais a conclusão (data, score e motivo) quando houver.
- [ ] Na tela do tenant no painel, o guia completo, só para leitura.

## Fora deste marco

- **Score de vertical:** está em aberto. Os itens de vertical não entram no score geral.
- **Marcação manual de item:** não existe; o estado é sempre calculado dos dados.
- **Voltar a mostrar o guia depois de dispensado:** não existe rota para isso.
