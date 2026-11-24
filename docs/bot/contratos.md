# Contratos da Sprint 0 — interfaces entre núcleo e atendimento

> Versão 0.1 — rascunho para assinatura. **Nada aqui está implementado.** As assinaturas são propostas em JavaScript/JSDoc; os caminhos de arquivo e nomes devem ser conferidos contra o código antes de assinar (marcados com _verificar_).
> Regra: depois de assinado, mudar um contrato exige PR que altera este arquivo e é aprovado pelos dois desenvolvedores.
> Papéis: **Dono** = quem implementa e mantém. **Consumidor** = quem usa.

Convenções comuns a todos os contratos:

- Todas as funções recebem `tenantId` explícito e rodam em `getTenantClient`.
- Ids em string (uuid). Nada de dado pessoal em evento, log ou erro.
- Erro de domínio usa os códigos existentes (`CAMPOS_OBRIGATORIOS`, 403, 404, 409).
- Cada contrato tem **testes de aceite**: são o critério para marcar o contrato como "entregue".

---

## C1 — Consumo de eventos (outbox com cursor por consumidor)

**Dono:** Dev A. **Consumidor:** Dev B (`atendimento`) e o quadro comercial (migrado para o mesmo mecanismo).

**Problema:** hoje `crm_event` tem um único consumidor, sem cursor por consumidor, e nunca é limpo.

**Interface proposta** (_verificar_ local: `src/core/eventos/`):

```js
/**
 * Registra um consumidor. Chamado no boot do worker do módulo.
 * @param {{
 *   nome: string,                       // único: 'quadro' | 'atendimento'
 *   tipos: string[],                    // aceita curinga: 'deal.*', 'person.*', 'form.submitted'
 *   lote?: number,                      // padrão 100
 *   handler: (evento: EventoCRM, ctx: { tenantId: string }) => Promise<void>
 * }} cfg
 */
registrarConsumidor(cfg);

/** @typedef {{ id: string, tenantId: string, tipo: string,
 *   entidade: { tipo: 'deal'|'pessoa'|'form', id: string },
 *   chaves: Record<string,string>,      // ex.: statusAnterior, statusNovo (chaves, não nomes)
 *   criadoEm: string }} EventoCRM */
```

**Regras:**

- Cursor por `(consumidor, tenant)`. Entrega **at-least-once**, ordem garantida **por tenant**.
- Handler **idempotente** (a entrega pode repetir).
- Falha: retentativa com espera crescente; após N tentativas, vai para estado `falho` e gera notificação. Não bloqueia os outros tenants.
- Consumidor novo começa do **"agora"** (não reprocessa histórico).
- **Limpeza:** apagar eventos processados por **todos** os consumidores registrados e mais antigos que X dias (proposta: 7). Job diário.
- O quadro comercial mantém o descarte de aviso com mais de 5 minutos **dentro do handler dele**, não no mecanismo.

**Testes de aceite:** (1) dois consumidores recebem o mesmo evento independentemente; (2) falha de um não atrasa o outro; (3) reprocessar o mesmo evento não duplica efeito; (4) limpeza não apaga evento pendente de consumidor lento; (5) tenant A não recebe evento do tenant B.

---

## C2 — Ator, papel BOT e permissões por ação

**Dono:** Dev A. **Consumidor:** Dev B.

**Problema:** só existem MASTER, DONO e OPERADOR; só o OPERADOR tem permissão por campo; autoria no histórico é "usuário do token ou sistema". Hoje qualquer papel arquiva, exclui e apaga atividade.

**Proposta** (decisão **D-S0-1** em `sprint-0.md`: papel `BOT` novo vs. usuário `tipo=bot` com papel OPERADOR):

```js
/** @typedef {{ tenantId: string, usuarioId: string,
 *   papel: 'MASTER'|'DONO'|'OPERADOR'|'BOT',
 *   origem: 'usuario'|'bot'|'sistema' }} Ator */

/** Matriz por ação, lida do banco (configurável pelo dono para o BOT). */
podeExecutar(ator, acao, contexto?) // -> boolean (nunca lança)
exigir(ator, acao, contexto?)       // -> lança 403 com a ação negada
```

**Ações (nomes estáveis):**
`pessoa.ler`, `pessoa.criar`, `pessoa.editar`, `oportunidade.criar`, `oportunidade.mover`, `oportunidade.ganhar`, `oportunidade.perder`, `atividade.criar`, `tag.alterar`, `formulario.gerar_link`, `responsavel.atribuir`, e as **proibidas ao BOT sempre**: `pessoa.arquivar`, `pessoa.excluir`, `pessoa.mesclar`, `pessoa.anonimizar`, `importar`, `exportar`, `configurar.*`.

**Regras:**

- **Default-deny para o BOT:** nasce sem nenhuma ação e sem nenhum campo legível. O dono libera. (O OPERADOR continua com o comportamento atual: tudo liberado, exceto o que o dono ocultar.)
- Permissão por campo do BOT é **lista de permitidos** (`bot pode ler`, `bot pode editar`). Campo sensível nunca vem liberado por padrão e exige liberação explícita.
- `ganhar`/`perder` pelo BOT só se o dono habilitar (decisão já tomada).
- A permissão por campo atual é indexada por papel ("a API já usa o papel como chave"), então adicionar `BOT` como chave deve ser pequeno (_verificar_ `crm_field_permission` e `permissoes.service.js`).
- **Autoria:** histórico, atividades e eventos gravam o ator do BOT com identidade própria, exibida como "Assistente" (ou nome configurado). Proposta: um registro de usuário técnico por tenant, sem senha e sem login, excluído do rodízio de distribuição, de limites de plano e de listas de responsáveis, a menos que o dono o escolha como responsável. _(verificar impacto em `usuarios`: e-mail único na plataforma, FK de autor.)_
- Restringir `arquivar/excluir/atividades` para **OPERADOR** é decisão aberta (**D-S0-5**); este contrato só garante que o BOT não tem essas ações.

**Testes de aceite:** (1) BOT sem permissão recebe 403 listando a ação; (2) BOT lê só os campos liberados; (3) campo sensível nunca aparece sem liberação; (4) BOT não aparece no rodízio nem na lista de responsáveis possíveis por padrão; (5) autoria do histórico mostra o Assistente; (6) nenhum teste existente do OPERADOR quebra.

---

## C3 — API pública do CRM para o atendimento

**Dono:** Dev A. **Consumidor:** Dev B.

**Problema:** `atendimento` não pode tocar adapters nem tabelas do CRM. Precisa de uma porta estável que reaproveita os services atuais (e portanto as regras, o histórico e o outbox).

**Local proposto:** `src/modules/nucleo/crm/public-api.js` (único arquivo que `atendimento` pode importar do CRM). _Verificar_ se o contrato de provedores em `src/core/types/module.js` / `src/core/quadros/registro.js` é o caminho preferido em vez de import direto.

```js
// Todas recebem `ator` (C2) e aplicam podeExecutar/permissão por campo.

identificarOuCriarPessoa(ator, { canal: 'whatsapp'|'instagram', telefone?, handle?, nome? })
  // -> { pessoaId, criada: boolean, duplicidade?: { acao: 'avisar'|'bloquear', candidatos: string[] } }
  // normaliza telefone (dígitos, sem 55; tratar o 9º dígito), grava origem do registro = canal,
  // passa por duplicidade e distribuição automática. Bloqueio => devolve a existente.

lerContextoPessoa(ator, pessoaId, { campos?: string[] })
  // -> { campos: Record<chave,valor>, cicloDeVida, oportunidades: Resumo[] }  // só o que o BOT pode ler

atualizarCamposPessoa(ator, pessoaId, patch, { expectedUpdatedAt })
adicionarTags(ator, pessoaId, tags[]) / removerTags(...)

criarOportunidade(ator, pessoaId, { pipelineId, statusId?, titulo?, valor? })
moverOportunidade(ator, oportunidadeId, { statusId, campos?, expectedUpdatedAt? })
  // -> { ok, conflito?: boolean, avisos?: string[] } | lança CAMPOS_OBRIGATORIOS

registrarAtividade(ator, pessoaId, { tipoId, titulo, notas?, agendadaPara?, concluida? })

gerarLinkFormulario(ator, pessoaId, formId, { oportunidadeId? })
  // -> { url, expiraEm }   // o atendimento envia a URL pela conversa

// Opt-out (ver C7)
podeReceberMarketing(tenantId, pessoaId) // -> { permitido: boolean, motivo?: 'opt_out'|'anonimizada'|'arquivada' }
registrarOptOut(ator, pessoaId, { origem: 'whatsapp'|'instagram' })
```

**Regras:**

- Nenhuma função aceita `tenantId` vindo do corpo de requisição: sempre do contexto do ator.
- Escrita comercial **sempre** via `oportunidades.service` (já é a única porta).
- Regra de segunda venda (**D-S0-4**): `criarOportunidade` não decide sozinha; o atendimento consulta o resumo em `lerContextoPessoa` e escolhe entre atualizar e criar, conforme a regra decidida.
- Pessoa anonimizada, arquivada ou na lixeira: erro 409/404 consistente com o CRM.

**Testes de aceite:** (1) criar por telefone com e sem máscara/DDI resolve a mesma pessoa; (2) duplicidade `bloquear` devolve a existente; (3) BOT sem permissão no campo recebe 403 listando campos; (4) mover para Perdido sem motivo devolve `CAMPOS_OBRIGATORIOS`; (5) tudo gera histórico e evento com autoria do Assistente; (6) pessoa anonimizada trava a escrita.

---

## C4 — Anonimização do titular em todos os módulos

**Dono:** Dev A (mecanismo no core). **Consumidor:** Dev B (handler do `atendimento`); outros módulos no futuro.

**Problema:** hoje a anonimização limpa só o CRM. Conversas e mídia ficariam com dado pessoal, o que é passivo de LGPD.

```js
// core: emitido pela anonimização do CRM, na mesma transação
emit('titular.anonimizado', { tenantId, pessoaId, em: ISODate });

// cada módulo registra o seu handler no boot
registrarAnonimizador({
  modulo: 'atendimento',
  handler: async ({ tenantId, pessoaId }) => ({
    afetados: { mensagens: n, midias: n, conversas: n },
  }),
});
```

**Regras:**

- Handler **idempotente**; resultado (só **contagens**) entra na linha de auditoria da plataforma, sem dado pessoal.
- `atendimento` apaga **conteúdo** de mensagens, nomes e identificadores de contato do canal, mídia (via C5) e rascunhos; **mantém** metadados estatísticos (timestamps, canal, duração, quem atendeu, contagens) para métricas, como o CRM mantém status e valor.
- Falha de um módulo **não** impede o CRM de anonimizar; fica pendente com retentativa e alerta para a gestão. (Decisão alinhada com a doc: o registro precisa convergir, não pode ficar meio anonimizado em silêncio.)
- Após anonimizar, o canal não deve reidentificar a pessoa: mensagem nova do mesmo número cria **nova** pessoa.

**Testes de aceite:** (1) anonimizar pessoa com conversa apaga conteúdo e mídia; (2) métricas agregadas continuam; (3) rodar duas vezes não falha nem duplica auditoria; (4) módulo fora do ar deixa pendência visível e reprocessa.

---

## C5 — Armazenamento privado de arquivos

**Dono:** Dev B (provedor e implementação); Dev A só consome se quiser no futuro (FM7, anexos do Kanban). **Consumidor:** `atendimento` (mídia recebida/enviada).

_Decisões fechadas: a mídia entra na Sprint 0 (D-S0-3) e o provedor é o **Backblaze B2**, plano gratuito sem cartão (D-S0-7)._

```js
guardarArquivo({ tenantId, modulo: 'atendimento', mime, tamanho, stream, retencaoDias? })
  // -> { arquivoId }
urlAssinada({ tenantId, arquivoId, ator, ttlSegundos: 300 })
  // -> { url }   // só depois de o módulo dono autorizar o ator para aquele arquivo
excluirArquivo({ tenantId, arquivoId })
```

**Regras:**

- Bucket **privado**, chave por `tenantId/modulo/arquivoId`; nunca URL pública permanente.
- Autorização por callback do **módulo dono** (a conversa decide quem pode ver a mídia, respeitando permissões e visibilidade).
- Lista de MIME permitidos, teto de tamanho, e varredura simples (extensão×MIME); tratar arquivo como não confiável.
- Excluir em cascata na anonimização (C4) e na retenção de conversa do tenant.
- **Provedor: Backblaze B2** pela API **S3-compatível** (plano gratuito: 10 GB de armazenamento e egress grátis até 3x o armazenado no mês; acima disso exige forma de pagamento). Não há região no Brasil: o termo e a política de privacidade precisam citar o armazenamento no exterior (trilha jurídica).
- **Configuração só por variáveis de ambiente** (nunca no repositório): `STORAGE_ENDPOINT`, `STORAGE_REGION`, `STORAGE_BUCKET`, `STORAGE_KEY_ID`, `STORAGE_APP_KEY`. O adapter fala só a API S3 (SDK S3 padrão), sem nada específico do B2, para trocar de provedor mudando apenas essas variáveis.
- **Chave de aplicação restrita ao bucket** (application key do B2 com acesso só àquele bucket), nunca a chave mestra. Bucket **privado**; leitura somente por URL assinada. _(Verificar: formato do endpoint S3 da região escolhida, suporte a URL pré-assinada e regras de ciclo de vida do bucket.)_
- **Cota:** registrar o espaço usado por tenant e alertar a gestão da plataforma ao chegar a 80% dos 10 GB. Ao estourar a cota gratuita, o upload falha de forma controlada: a conversa segue em texto e a mídia fica marcada como "indisponível" (nunca derruba o webhook).

**Testes de aceite:** (1) tenant A não obtém URL de arquivo do tenant B; (2) URL expira; (3) MIME/tamanho fora da lista é recusado; (4) excluir em cascata funciona; (5) com `STORAGE_*` apontando para um S3 local de teste (ex.: MinIO no CI), a suíte passa sem mudança de código; (6) cota estourada não derruba o webhook e marca a mídia como indisponível.

---

## C6 — Medição de uso de IA por tenant

**Dono:** Dev B. **Consumidor:** futura cobrança (franquia + crédito); painel MASTER.

**Objetivo:** contar o consumo para o amigo "pagar só a IA" e proteger a margem, **sem** construir a carteira agora.

```js
registrarUsoIA({ tenantId, modulo: 'atendimento', conversaId?, modelo,
  tokensEntrada, tokensSaida, tokensCache?, custoEstimadoCentavos, em })

obterUsoMensal(tenantId, 'AAAA-MM') // -> { totalCentavos, porModelo: [...] }

podeUsarIA(tenantId) // -> { permitido: boolean, motivo?: 'teto_mensal' }
```

**Regras:**

- Unidade interna: **centavos de real** (1 crédito = R$ 0,01). O custo é calculado na hora com a tabela de preços do modelo guardada em **constante versionada**, não buscada na rede.
- **Teto mensal por tenant** (kill switch): ao estourar, o bot cai para modo sem IA (transbordo ou mensagem fixa) e avisa a gestão. Padrão conservador para o piloto.
- Toda chamada ao provedor de IA passa por **um só adapter** que registra o uso. Nenhum outro código chama o provedor.
- Não registrar prompt nem resposta.

**Testes de aceite:** (1) cada chamada gera uma linha; (2) soma mensal confere com os registros; (3) teto bloqueia a chamada seguinte; (4) falha do provedor não registra uso fantasma.

---

## C7 — Opt-out e canais proativos

**Dono:** Dev A (consulta no CRM). **Consumidor:** Dev B (qualquer envio proativo).

- `podeReceberMarketing(tenantId, pessoaId)` está em C3. Hoje o opt-out é **só registro**; este contrato o torna **obrigatório** antes de enviar marketing.
- Mensagem recebida com palavra de saída (ex.: "PARAR", "SAIR") grava opt-out via `registrarOptOut` e confirma ao cliente (padrão de mercado).
- Mensagem de **serviço/utilidade** (resposta ao cliente, lembrete de algo contratado) segue as regras da Meta e do negócio; opt-out de _marketing_ não impede resposta a quem escreveu primeiro.
- Origem do registro: ao criar pessoa pelo canal, gravar `whatsapp`/`instagram`.

**Testes de aceite:** (1) pessoa em opt-out nunca entra em lista de envio de marketing; (2) "PARAR" grava opt-out e confirma; (3) ligar de novo mantém a data da primeira vez (comportamento atual do CRM).

---

## C8 — Webhook de canal (Meta)

**Dono:** Dev B. **Consumidor:** interno.

- Endpoint público, **sem login**, com: validação do token de verificação, **verificação da assinatura** (`X-Hub-Signature-256` com o segredo do app), resposta 2xx imediata e processamento em fila.
- **Idempotência** pelo id da mensagem da Meta. Evento duplicado ou fora de ordem não duplica mensagem.
- Política de rate limit **própria** (a de `/public` é 120/min por IP e o volume virá de poucos IPs da Meta). Depende de `trustProxy` (S0-01).
- Mapeamento número/página → tenant por tabela de canais; payload nunca decide o tenant sozinho.
- Segredos fora do repositório (ambiente/KMS).

**Testes de aceite:** (1) assinatura inválida => 401/403 sem processar; (2) mesmo evento duas vezes => uma mensagem; (3) número desconhecido => descartado e registrado só com ids; (4) pico de eventos não derruba a resposta.

---

## Assinatura

| Contrato                 | Dev A | Dev B | Data |
| ------------------------ | ----- | ----- | ---- |
| C1 Eventos com cursor    | ☐     | ☐     |      |
| C2 Ator BOT e permissões | ☐     | ☐     |      |
| C3 API pública do CRM    | ☐     | ☐     |      |
| C4 Anonimização          | ☐     | ☐     |      |
| C5 Armazenamento         | ☐     | ☐     |      |
| C6 Uso de IA             | ☐     | ☐     |      |
| C7 Opt-out               | ☐     | ☐     |      |
| C8 Webhook               | ☐     | ☐     |      |

**Regra de assinatura:** cada dev lê, marca dúvidas como comentário no PR e só assina quando a interface não deixa nenhuma pergunta aberta. Contrato assinado é a única base que as IAs dos dois usam para gerar código em paralelo.
