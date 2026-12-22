# Handoff para o front: M8 (assistente de configuração)

> **Mudança de rumo (21/12/2026): não construa uma página de regras.** A versão anterior deste documento sugeria lista, formulário e histórico de regras. O dono confirmou outro fluxo. Se a página já foi feita, tire-a do menu.

## O fluxo confirmado

O assistente fica **dentro das telas de configuração que já existem**, como campo de texto ou painel lateral. O primeiro lugar será a tela de lembretes do CRM.

1. O DONO escreve em português. Exemplo: "mande um e-mail ao cliente 1 dia antes de cada reunião".
2. Se faltar um dado, o assistente pergunta.
3. Com tudo preenchido, ele mostra a prévia da configuração.
4. O DONO confirma, e o item aparece na lista daquela tela, editável no formulário de sempre.

## O que construir (M8.2)

Um campo "Descreva o que você quer" na tela de lembretes do CRM (`/crm/configuracoes/lembretes`), só para o **DONO**. A tela guarda a conversa e a envia **inteira** a cada turno; o back não a guarda.

### `GET /assistente/alvos`

`{ disponivel, motivo, alvos: [{ alvo, titulo, modulo }] }`. Mostre o campo só se `disponivel` for `true` e houver `alvo: "crm.lembretes"`.

`motivo`, quando indisponível:
- `ia_desligada`: a empresa não tem o atendimento com IA;
- `teto_nao_definido`: a equipe Matiz ainda não definiu o teto de IA;
- `teto_mensal`: o teto do mês acabou.

### `POST /assistente/propostas`

```json
{
  "alvo": "crm.lembretes",
  "mensagens": [
    { "autor": "cliente", "texto": "Mande um e-mail ao cliente antes da reunião" },
    { "autor": "assistente", "texto": "Quanto tempo antes da tarefa?" },
    { "autor": "cliente", "texto": "1 dia antes" }
  ]
}
```

São de 1 a 20 mensagens, com até 2000 caracteres cada, e a última é sempre do `cliente`. A resposta é sempre `200`, com uma destas `situacao`:

| `situacao` | Campos | O que a tela faz |
| --- | --- | --- |
| `pergunta` | `texto`, `campo?` | Mostra o texto e espera a resposta do cliente. |
| `impedida` | `texto`, `campo` (ou `null`) | Mostra o motivo; a conversa continua. Exemplo: falta o e-mail para respostas. |
| `nao_suportada` | `texto` | Mostra o texto. O pedido já ficou registrado para a equipe Matiz. |
| `proposta` | ver abaixo | Mostra a prévia com "Confirmar" e "Ajustar". |

A proposta:

```json
{
  "situacao": "proposta",
  "acao": "criar",
  "dados": { "canal": "email", "tipoAtividade": "reuniao", "antecedenciaMinutos": 1440, "assunto": "...", "texto": "...", "ativo": true },
  "sugeridos": ["assunto", "texto"],
  "previa": {
    "texto": "E-mail ao contato 1 dia antes de cada tarefa do tipo Reunião",
    "exemplo": { "assunto": "...", "texto": "Olá, Maria! ..." },
    "antes": null
  },
  "salvar": { "metodo": "POST", "caminho": "/crm/configuracoes/lembretes/regras" },
  "textoOriginal": "Mande um e-mail ao cliente antes da reunião\n1 dia antes"
}
```

- **Nada foi salvo ainda.** "Confirmar" chama `salvar.metodo` em `salvar.caminho`, com o corpo `{ ...dados, textoOriginal }`. É a mesma rota do formulário, com os mesmos erros.
- **"Ajustar"** abre o formulário de sempre preenchido com `dados`. Se o cliente salvar por ali, mande também o `textoOriginal`.
- **`sugeridos`** são os campos que o assistente escreveu sozinho. Marque-os como "sugestão".
- **`acao: "alterar"`** traz só os campos que mudam em `dados`, e `previa.antes` (`{ texto, exemplo }`) mostra o lembrete de hoje. Mostre o antes e o depois, inclusive a mensagem.
- **No WhatsApp**, `previa.exemplo` só tem `texto`, que é o template preenchido.
- **Depois de salvar, comece uma conversa nova.** O que foi dito para um lembrete não pode valer para o próximo.
- **Ao chegar a 20 mensagens**, encerre com "Vamos começar de novo?"; a 21ª dá `400`.
- **Para continuar a conversa** depois de uma proposta, use `previa.texto` como o texto do `assistente`.

### Erros

| Código | Quando | O que a tela faz |
| --- | --- | --- |
| `ASSISTENTE_INDISPONIVEL` (409) | IA desligada ou teto atingido (`details.motivo`, como acima). | Esconde o campo e mantém o formulário. |
| `EXTERNAL_SERVICE_UNAVAILABLE` (503) | O provedor de IA está fora. | "Tente de novo em instantes"; não perca a conversa. |
| `VALIDATION_ERROR` (400) | Conversa malformada ou `alvo` desconhecido. | Erro de integração. |
| `MODULE_NOT_ENABLED` / `FORBIDDEN` (403) | Sem o CRM, ou quem chamou não é o DONO. | Esconde o campo. |
| `IMPERSONACAO_ACAO_BLOQUEADA` (403) | Sessão de suporte. | Esconde o campo. |

A resposta pode levar alguns segundos (no pior caso, cerca de um minuto): mostre o carregamento e bloqueie o envio duplo.

### O que mudou nas rotas de lembretes

- A regra traz `origem` (`dono` ou `assistente`) e `textoOriginal` (o último pedido em português, ou `null`).
- `POST` e `PUT` aceitam `textoOriginal` opcional, com até 2000 caracteres. Só mande quando vier do assistente.

### Painel do MASTER

`GET /admin/assistente/demandas?page=&perPage=` → `{ itens: [{ id, tenantId, tenantNome, alvo, pedido, criadaEm }], total, page, perPage }`. São os pedidos que o assistente ainda não atende, do mais novo para o mais antigo.

---

# Referência: rotas de regras versionadas (M8.1)

Estas rotas existem no back, mas **nenhuma tela deve usá-las ainda**. Elas servirão às regras que não têm lugar próprio, a começar pela comissão (M7.4), dentro das telas do financeiro.

Plano: docs/negocio/plano-sprint-negocio.md (M8). Documento do dono: docs/Matiz — sprint de negócio marcos, escopo e pontos em aberto (1).md (Marco 8).

## O que é

Uma camada genérica de **regras configuráveis por empresa**, com rascunho, prévia, versões e restauração. Cada módulo registra os seus **tipos** de regra (o primeiro é a comissão do financeiro, `financeiro.comissao`; ver M7.4 em `handoff-front-m7.md`). `GET /regras/tipos` traz só os tipos dos módulos contratados.

- **Só o DONO** usa. OPERADOR e MASTER recebem `403 FORBIDDEN` em todas as rotas. A sessão de suporte (impersonação) pode ler, mas não escreve (`403`). Regra de módulo sensível (o financeiro) ela só lê se o DONO concedeu o módulo; senão, some das listas e dá `403 IMPERSONACAO_MODULO_NEGADO` pelo id.
- Cada tipo pertence a um módulo; sem o módulo contratado, criar regra do tipo dá `403 MODULE_NOT_ENABLED`.

## Ciclo da regra

1. **Criar** → nasce como **rascunho**, sem efeito.
2. **Ver a prévia** (`GET .../previa`) → texto em português, exemplo numérico com valores fictícios e um `previaHash`.
3. **Ativar** → vira a próxima versão (1, 2, 3...) e passa a valer **dali em diante** (o passado não é recalculado).
   - Tipo com `sensivel: true` (**mexe com dinheiro**): a ativação exige o `previaHash` da prévia que o DONO acabou de ver.
4. **Editar** uma regra ativa só muda o rascunho; a versão ativa segue valendo até o DONO ativar de novo.
5. **Restaurar** uma versão antiga:
   - tipo comum: vira uma versão nova, já ativa;
   - tipo `sensivel`: só cria o **rascunho**; o DONO vê a prévia e confirma, como em qualquer ativação.
6. **Arquivar** (DELETE) tira a regra de uso e libera a vaga; as versões ficam guardadas.

## Rotas (todas só DONO)

| Método e caminho | Corpo | Resposta |
| --- | --- | --- |
| `GET /regras/tipos` | | `[{ tipo, titulo, sensivel, exemplo, modulo }]` dos módulos contratados. `exemplo` serve de ponto de partida do formulário. |
| `GET /regras?tipo=` | | Lista de regras (sem as arquivadas), por nome. |
| `POST /regras` | `{ tipo, nome, dados, textoOriginal? }` | `201` com a regra (rascunho). `nome` 1 a 80 caracteres; `textoOriginal` até 2000. |
| `GET /regras/:id` | | A regra. |
| `PUT /regras/:id/rascunho` | `{ nome?, dados, textoOriginal? }` | A regra com o rascunho novo. |
| `GET /regras/:id/previa` | | `{ sensivel, texto, exemplo, previaHash }` do rascunho. |
| `POST /regras/:id/ativar` | `{ previaHash? }` | A regra com `versaoAtiva` nova e `rascunho: null`. |
| `GET /regras/:id/versoes` | | Da mais nova para a mais antiga: `{ versao, dados, textoOriginal, origem, restauradaDe, criadaPor, confirmadaPor, criadaEm }`. |
| `POST /regras/:id/restaurar` | `{ versao }` | A regra (ativa nova versão, ou só com rascunho se `sensivel`). |
| `DELETE /regras/:id` | | `{ id }`. |

A regra vem como `{ id, tipo, nome, rascunho, textoOriginal, origem, versaoAtiva, criadaPor, createdAt, updatedAt }`. `versaoAtiva: null` = ainda não ativada (ou arquivada); `rascunho: null` = nada pendente. `origem` é `dono` (o `assistente` vem no M8.2).

`dados` tem a forma que o **tipo** define, em JSON de até 32 KB e 8 níveis (acima disso, `400`). O que a regra guarda é o dado **já validado** pelo tipo, que pode ser diferente do que o front enviou (ex.: porcentagem enviada, fração guardada): ao editar, a tela deve usar o `exemplo`/formulário do tipo, não reenviar o `rascunho` cru. O front não conhece o formato: monte o formulário a partir do `exemplo` do tipo e do que o módulo dono documentar.

## Erros

| Código | Quando | O que a UI faz |
| --- | --- | --- |
| `VALIDATION_ERROR` (400) | Tipo desconhecido, ou `dados` inválidos (o campo vem em `fields`, como `dados.percentual`). | Mostre a mensagem junto do campo. |
| `REGRA_CONFIRMACAO_OBRIGATORIA` (400) | Ativar regra de dinheiro sem `previaHash`. | Abra a tela de prévia e peça a confirmação. |
| `REGRA_PREVIA_DESATUALIZADA` (409) | O rascunho mudou depois da prévia. | Recarregue a prévia e peça a confirmação de novo. |
| `REGRA_SEM_RASCUNHO` (409) | Ativar ou ver a prévia sem alteração pendente. | Esconda o botão quando `rascunho` for `null`. |
| `REGRA_NOME_DUPLICADO` (409) | Nome já usado por outra regra (sem diferenciar maiúscula). | Mensagem no campo nome. |
| `REGRA_RASCUNHO_PENDENTE` (409) | Restaurar com alteração pendente (não descarta o rascunho). | Peça para ativar ou editar o rascunho antes. |
| `REGRA_LIMITE` (409) | 100 regras por empresa ou 50 versões por regra. | Mostre a mensagem; oriente a arquivar regras antigas. |
| `RESOURCE_NOT_FOUND` (404) | Regra ou versão inexistente (ou de outro tenant). | Volte para a lista. |
| `MODULE_NOT_ENABLED` (403) | O módulo dono do tipo não está contratado. | Esconda o tipo. |

## Comportamento esperado quando uma tela usar estas rotas

- **Estado da regra:** ativa (versão N), com alteração pendente (rascunho) ou sem ativação.
- **Edição** pelo `exemplo` do tipo. O botão "Ativar" abre a **prévia** (texto + exemplo numérico). Para tipo `sensivel`, o botão de confirmar da prévia é o que envia o `previaHash`.
- **Histórico de versões** com "Restaurar". Em tipo `sensivel`, avise que a restauração só prepara o rascunho.
