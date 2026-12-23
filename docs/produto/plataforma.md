# Plataforma

> Estado em 10/12/2026. Fonte: código do back (`src/core/`, `src/api/`, `src/workers/`, `scripts/`).

## O que é

A plataforma é a base que todos os módulos (CRM, Kanban e os demais) usam: entrar no sistema, saber quem é cada pessoa e o que ela pode fazer, separar os dados de cada empresa cliente e decidir quais módulos e novidades cada empresa enxerga. A equipe da plataforma (papel MASTER) cria as empresas, liga os módulos e libera funcionalidades novas aos poucos pelo painel de administração. A empresa cliente tem um dono (DONO) e usuários comuns (OPERADOR). Ainda não há cobrança automática: o status da empresa (teste, ativa, em atraso, suspensa, cancelada) existe como registro, mas quase não muda o que a empresa consegue fazer.

## Features

### Login por e-mail e convite

O acesso nasce de um convite: o usuário é criado sem senha, informa o e-mail e recebe um código de 6 dígitos por e-mail para criar a senha. Depois disso o login é e-mail e senha.

- O código de ativação vale 10 minutos, aceita 5 tentativas e só pode ser reenviado depois de 1 minuto.
- A senha tem no mínimo 8 caracteres.
- Recuperação de senha: a resposta é a mesma com ou sem conta e não espera o envio. Falha do e-mail só aparece no log do servidor, com o id do usuário; o código é invalidado e a pessoa pode pedir outro.
- O e-mail é único em toda a plataforma, sem diferenciar maiúsculas de minúsculas.
- Usuário inativo ou sem convite recebe a resposta "convite não encontrado".

### Limite de tentativas no login

Protege o login contra força bruta, nas duas etapas: identificar o e-mail e digitar a senha.

- Senha (`POST /auth/login/password`): 5 senhas erradas para o mesmo e-mail e IP em 15 minutos bloqueiam esse par até a janela passar. Há também um teto só por IP: 30 falhas em 15 minutos. Bloqueado, o pedido nem confere a senha. Um acerto (inclusive o que segue para MFA) zera só o par.
- Identificação (`POST /auth/login`): cada "e-mail não encontrado" conta para o IP; da 21ª em 15 minutos, o IP recebe 429. E-mail existente nunca é barrado por aqui, e outros erros (ex.: usuário inativo) não contam.
- Toda resposta "credenciais inválidas" conta, inclusive para e-mail que não existe ou usuário inativo, para não revelar se a conta existe.
- Bloqueado, a resposta é 429 `RATE_LIMITED`, com cabeçalho `Retry-After` em segundos. É a mesma para e-mail existente e inexistente.
- MFA e ativação não entram aqui: já limitam 5 tentativas por código.
- O contador fica no Redis, com chaves de hash SHA-256 do e-mail e do IP. Se o Redis cair, cada instância usa um contador em memória: o login segue funcionando, limitado por instância. O log registra só contagens, nunca o e-mail.

### IP real atrás de proxy (`TRUST_PROXY`)

Com a API atrás de um proxy (Nginx, Caddy), o IP do cliente vem do cabeçalho do proxy, mas só se a variável `TRUST_PROXY` disser quem é o proxy.

- Vazio ou ausente: desligado.
- Aceita só uma lista de IPs ou CIDRs do proxy, separada por vírgula (ex.: `127.0.0.1`, se o proxy roda na mesma máquina).
- Número de saltos e `true` são recusados no boot: o Fastify 5 não confia em contagem de saltos, por segurança.
- Com ela ligada, `request.ip` é o IP real do cliente. Isso vale para o limite do login e para o limite de `/public`.

### Segunda etapa (MFA) por código de e-mail

O usuário pode ligar a verificação em duas etapas nas suas configurações. Com ela ligada, depois da senha chega um código de 6 dígitos por e-mail.

- O código vale 5 minutos e aceita 5 tentativas.
- Para desligar, o usuário precisa informar a senha.
- Não existe aplicativo autenticador (TOTP): só e-mail.
- Se o e-mail falhar, o login não avança (não há caminho alternativo).

### Sessão e renovação

O token de acesso dura 15 minutos. A renovação usa um cookie protegido (`httpOnly`) de 7 dias, o que mantém a pessoa logada ao atualizar a página. A área de administração (MASTER) tem cookie próprio, então a sessão de uma empresa e a do administrador convivem no mesmo navegador sem se sobrescrever.

- O cookie só exige HTTPS em produção.
- Rotas de login, ativação, MFA, renovação, sessão, sair, "quem sou eu" e configurações da conta estão no mapa técnico.

### Papéis e permissões (RBAC)

Há três papéis de pessoa e um papel técnico. O papel vem do token e é conferido em cada rota.

| Papel    | Quem é                              | Alcance                                                               |
| -------- | ----------------------------------- | --------------------------------------------------------------------- |
| MASTER   | Equipe da plataforma                | Rotas `/admin/*`; também entra nos módulos como gestão                |
| DONO     | Dono do negócio do cliente          | Configura o módulo; gestão dos quadros e do CRM                       |
| OPERADOR | Usuário comum                       | Trabalho do dia a dia dentro do que lhe é liberado                    |
| BOT      | Usuário técnico do Assistente (CRM) | Sem login e sem token. Age só no que o dono libera (`crm.assistente`) |

Nos módulos, "gestão" é DONO e MASTER. Em geral, a escrita de configuração é só da gestão, a leitura é de todos e o papel é conferido antes da flag.

O BOT não tem senha, login nem token: `ROLES_VALIDOS` e `isTenantContext` não o aceitam, então nenhum JWT de BOT é válido. No login, o e-mail do bot responde como convite não encontrado, em `POST /auth/login` e em `/auth/login/password`. A migration `0052_crm_ator_bot` aceita o papel em `usuarios.role` e cria a tabela das ações liberadas ao BOT (`modulo_crm.crm_acao_permissao`).

### Isolamento entre empresas (multi-tenant e RLS)

Cada empresa só enxerga os próprios dados. A garantia é do banco de dados (segurança por linha, RLS), não só do código: o acesso de negócio usa um perfil de banco restrito (`app_tenant`) e cada consulta roda dentro de uma transação marcada com a empresa. Três testes bloqueiam o CI: toda tabela com empresa tem RLS, uma empresa não lê a outra, e toda chave estrangeira respeita a empresa.

### Módulos por empresa

A empresa só usa os módulos contratados. A checagem acontece no servidor a cada requisição de módulo (esconder o menu na tela não basta); sem o módulo, a resposta é 403 `MODULE_NOT_ENABLED`. Os módulos registrados hoje são: CRM, Kanban Universal, Atendimento, Agendamento, Pagamento in-chat, Estética capilar e Tatuagem. O catálogo de módulos é o código (`src/api/modules.js`), não uma tabela.

- Desligar um módulo preserva o histórico (a linha fica marcada como desligada) e o módulo volta se for contratado de novo.
- Contratar ou reativar um módulo roda o ajuste inicial dele (por exemplo, os campos padrão do CRM).
- Criar a empresa também grava os padrões que valem só para empresa nova (o CRM libera "Ler leads" ao Assistente).

### Feature flags por empresa

Cada módulo declara suas flags (por exemplo `crm.forecast`) e a equipe da plataforma liga ou desliga por empresa. Servem para liberar novidades aos poucos e para desligar rápido se algo der errado; não são cobrança. A flag sai do código uma ou duas versões depois de estabilizar.

- Flag desligada devolve 403 `FEATURE_NOT_ENABLED`.
- Ligar uma flag de módulo ainda não contratado é permitido: dá para preparar a liberação antes da contratação.
- Ao ligar uma flag, o módulo pode ajustar o que ela precisa (o forecast liga os campos de que depende). Se esse ajuste falhar, a flag continua ligada.
- Com Redis, desligar vale na hora em todas as instâncias. O cache de flags e de módulos dura 30 segundos.

### Administração da plataforma (MASTER)

O painel permite criar e acompanhar empresas.

- Criar empresa cria, de uma vez só, a empresa, o dono (DONO, sem senha, em estado de convite) e os módulos contratados. Se algo falhar, nada é gravado.
- Editar dados da empresa (nome, domínio, região dos dados, retenção de conversa, fuso), trocar o status, trocar a lista de módulos, ligar flags e desligar um módulo.
- Status possíveis: `trial`, `active`, `past_due`, `suspenso`, `cancelado`. Não há automação de cobrança.
- Excluir empresa apaga tudo de forma permanente e imediata; o prazo depois do cancelamento ainda não tem job. Antes de apagar, todo arquivo da empresa sai do provedor (de todos os módulos, inclusive as exclusões que o provedor tinha recusado). Se algum não sair (provedor fora do ar, ou sem provedor configurado e com arquivo guardado), a empresa não é excluída: 503 `EXTERNAL_SERVICE_UNAVAILABLE`, "Não foi possível apagar os arquivos da empresa. Tente de novo." Sem provedor e sem arquivo, segue (B8).
- Um módulo pode ter rotas só do MASTER sob `/admin` (`Module.registerAdminRoutes`): o app aplica login e papel MASTER e não exige o módulo contratado no tenant do token. O Atendimento usa isso para o teto mensal de IA (ver Uso de IA por empresa).

### Notificações dentro do sistema (sino)

Qualquer módulo pode avisar um usuário. O usuário lista as próprias notificações (paginado), marca uma ou todas como lidas e não vê as dos outros. Repetições são evitadas por uma chave: um job que roda de hora em hora gera a mesma notificação uma vez só. Hoje o CRM usa isso no resumo de leads esfriando. O core também avisa os DONOs quando um evento de automação falha de vez (ver Eventos entre módulos, abaixo) e quando uma anonimização segue pendente num módulo (ver Anonimização em todos os módulos, abaixo).

### Páginas públicas sem login

Módulos podem expor páginas sem login sob `/public` (hoje, o link de formulário do CRM). Tudo ali tem limite de 120 requisições por minuto por IP, resposta que não fica em cache, não vai para buscador e não envia o endereço a outro site. A URL com o token do link não vai para o log. Se o Redis cair, o limite deixa de valer e a página continua no ar.

### Tempo real

Há um servidor de tempo real (Socket.IO, só WebSocket) com namespaces autenticados dos módulos; hoje o Kanban usa. Fora de testes, exige Redis: sem `REDIS_URL` o servidor não sobe. Detalhes em [Kanban](kanban.md).

### Cache com Redis

Um cache simples guarda módulos e flags por 30 segundos e outras leituras caras. Cache nunca é a fonte da verdade: se o Redis cair, a leitura volta ao banco. Em testes, sem Redis, usa memória do processo.

`REDIS_URL` é obrigatória fora dos testes (development e production). Sem ela, o servidor e os workers não sobem ("REDIS_URL é obrigatória fora dos testes"). O modo de desenvolvimento sem Redis foi removido: para rodar localmente, use o Redis do `compose.yaml`.

### Filas e workers

Tarefas demoradas ou agendadas rodam em processos separados do servidor, com filas BullMQ no Redis.

- O `compose.yaml` sobe `redis`, `worker-crm`, `worker-kanban` e `worker-atendimento` (Node 20, `pnpm install` na subida, `pnpm@11.8.0` fixado em `packageManager`). A API segue por `pnpm dev`.

- `worker:crm`: importação de planilha, purga da lixeira, resumo de esfriando, snapshot semanal do forecast, enriquecimento por CNPJ e limpeza diária de eventos entre módulos (03:30).
- `worker:kanban`: varredura diária dos vínculos de card com pessoa.
- `worker:atendimento`: consome as filas `atendimento-entrada` e `atendimento-midia` (B6), reprocessa as exclusões de arquivo a cada 15 min (B5) e roda a retenção de conversas uma vez por dia (B8). Ver [Atendimento](atendimento.md).
- Os e-mails do Kanban não usam worker: rodam dentro do servidor HTTP.

### Fuso horário da empresa

Cada empresa tem um fuso (padrão `America/Sao_Paulo`). Jobs que falam com o usuário no horário local usam esse fuso (por exemplo, o resumo diário do CRM e o lembrete de prazo do Kanban). A varredura de vínculos do Kanban é a exceção: usa o horário de Brasília fixo.

### Scripts de operação

| Comando              | Para que serve                                                                       |
| -------------------- | ------------------------------------------------------------------------------------ |
| `pnpm create:master` | Cria o primeiro MASTER (não dá para criar pela API). Nasce em convite, sem senha.    |
| `pnpm create:tenant` | Cria empresa, dono e módulos (a mesma operação do painel). Para desenvolvimento.     |
| `pnpm create:user`   | Acrescenta DONO ou OPERADOR a uma empresa existente (ainda não há tela de convite).  |
| `pnpm reconcile`     | Leva cada empresa ao estado que o código atual espera. Idempotente. Passo de deploy. |
| `pnpm crm:reconcile` | O mesmo, só para o CRM.                                                              |

## Eventos entre módulos (C1)

Os módulos gravam eventos na própria transação (o `crm_event`, no CRM) e os consumidores do core os leem com cursor próprio, por tenant. Código em `src/core/eventos/`; contrato em [contratos do bot](../bot/contratos.md) (C1). Hoje há um consumidor, o `quadro` do quadro comercial, que não retém eventos.

**Estado**

- Consumo com cursor por consumidor e por tenant, entrega at-least-once e ordem por tenant: pronto.
- Lista de falhos, aviso aos DONOs e limpeza diária: pronto.
- Quadro comercial migrado para o mecanismo, como consumidor `quadro`: pronto. O Kanban não mudou.
- Migrations `0050_core_eventos_cursor` (cursor e falhos) e `0051_core_eventos_ordem` (`seq` em `crm_event`). Tabelas: `evento_consumidor`, `evento_cursor` e `evento_falho`. `processed_at`, `attempts` e `locked_until` do `crm_event` não são mais usados.

**Regras e limites**

- Cada consumidor recebe todo evento dos tipos dele, independente dos outros. Tipo com curinga: `deal.*` casa todo tipo que começa com `deal.`; `*` casa tudo.
- Entrega at-least-once: o handler precisa ser idempotente, porque o evento pode repetir.
- Ordem por tenant pela posição `(txid, seq)`: `txid` é o id da transação do Postgres e `seq` a ordem de gravação dentro dela. O cursor só lê transações já encerradas, então nunca pula evento de transação longa. Uma transação aberta muito tempo, em qualquer lugar do banco, segura todos os consumidores, por design.
- Consumidor novo começa do "agora" e não reprocessa o histórico. Quem já existe mantém a posição.
- Falha: nova tentativa com espera de 30 s, dobrando a cada falha seguida, até o teto de 15 min. Um tenant com falha não segura os outros.
- Na 5ª falha seguida, o evento vai para `evento_falho`, que guarda só o id do evento e o código do erro (nunca a mensagem), e o cursor segue.
- Aviso aos DONOs ativos do tenant, no máximo uma vez a cada 24 h por consumidor e tenant: módulo `core`, tipo `evento_falho`, título "Falha em uma automação", corpo "Um processamento automático não conseguiu concluir. Nossa equipe já foi avisada pelos registros do sistema.", sem link. O aviso é best-effort: se falhar, o cursor não trava.
- Reprocessamento: função `reprocessarFalhos` do core, sem rota.
- Limpeza diária às 03:30 (São Paulo), job `limpeza-eventos` na fila `crm-manutencao` do `worker:crm`: apaga eventos com mais de 7 dias que todos os consumidores que retêm eventos já passaram. Falhos não reprocessados ficam.
- Quadro comercial (`quadro`): não retém eventos, então a limpeza não espera por ele; aviso com mais de 5 min é descartado; até 1.000 eventos por rodada; reserva de 30 s.

**Fica de fora**

- Tela ou rota de eventos falhos e reprocessamento manual: hoje só a função do core. Sem data.
- Consumidor `atendimento` do bot: entra nos marcos B4 e B6.

## Armazenamento de arquivos (C5)

Armazenamento privado de arquivos do core, para qualquer módulo; o primeiro é o atendimento (mídia da conversa). Código em `src/core/armazenamento/`; contrato em [contratos do bot](../bot/contratos.md) (C5). Provedor: Backblaze B2 pela API S3, configurado só por variável de ambiente.

**Estado**

- `guardarArquivo`, `urlAssinada`, `excluirArquivo`, `excluirPorIds` e `excluirArquivosDoTenant`: pronto (B5).
- Uso por tenant, alerta de cota por e-mail aos MASTER e `GET /admin/armazenamento`: pronto.
- Reprocesso das exclusões que o provedor recusou: job simples no `worker:atendimento`, a cada 15 min.
- Migration `0054_core_arquivos`: tabelas `arquivos`, `armazenamento_uso` e `armazenamento_alerta`. A `0071_atendimento_arquivo_fk` liga `mensagens.arquivo_id` a `arquivos`.
- Fumaça contra o B2 de verdade: teste manual (`STORAGE_SMOKE=1`), ainda não rodado.

**Regras e limites**

- Bucket privado. A chave do objeto é `tenantId/modulo/arquivoId`, sem o nome original. Leitura só por URL assinada, de no máximo 300 s (padrão 300 s; pedido acima disso é limitado a 300 s).
- Tipos aceitos (decisão do dono, 29/11/2026): `image/jpeg` (jpg, jpeg), `image/png` (png), `image/webp` (webp), `audio/ogg` (ogg, opus), `audio/mpeg` (mp3), `audio/mp4` (m4a, mp4), `audio/aac` (aac), `audio/amr` (amr), `video/mp4` (mp4), `video/3gpp` (3gp) e `application/pdf` (pdf). O MIME vale sem os parâmetros (`audio/ogg; codecs=opus` é `audio/ogg`).
- Teto de 16 MB por arquivo (16 × 1024 × 1024 bytes), contado na leitura do conteúdo; o tamanho informado não é confiado.
- Varredura simples: se vier nome com extensão, ela tem de ser uma das do MIME; os bytes iniciais têm de bater com a assinatura do tipo (JPEG, PNG, RIFF....WEBP, OggS, %PDF, `ftyp` no byte 4 para MP4, M4A e 3GP, ID3 ou sync 0xFFE para MP3, #!AMR para AMR; para AAC, sync ADTS 0xFFF ou ADIF).
- Recusa: 400 `VALIDATION_ERROR`, com o campo (`mime`, `nome`, `tamanho` ou `conteudo`) e o motivo em `details.motivo`: `tipo_nao_aceito`, `extensao_nao_bate`, `acima_do_teto`, `assinatura_nao_bate` ou `sem_conteudo`. Nada é gravado.
- Sem provedor (`STORAGE_*` ausentes), com a cota no teto ou acima, ou com o provedor falhando (rede, 5xx): o arquivo é registrado como `indisponivel`, com `motivo` `sem_provedor`, `cota_estourada` ou `falha_provedor`, e nada é lançado. A conversa segue só em texto.
- Quem lê: o módulo dono decide (`autorizarArquivo`). Arquivo de outro tenant ou inexistente: 404. Módulo sem gancho ou que nega: 403. Arquivo indisponível, excluído ou com a retenção vencida (`retencao_ate`): 404, na hora, mesmo antes de o job do B8 apagar. O `Content-Type` da resposta é o MIME gravado; imagem, áudio e vídeo abrem `inline`, PDF vem como anexo com nome neutro (`<id>.pdf`).
- Excluir apaga no provedor, marca `excluido` com a data e desconta o uso; é idempotente. Se o provedor falha, a linha fica `excluido` com pendência e o worker tenta de novo. O uso é descontado na hora da marcação.
- Cota total da plataforma: `STORAGE_COTA_BYTES`, padrão 10 GB (10⁹ bytes por GB). Uso registrado por tenant (bytes e quantidade dos arquivos disponíveis).
- Alerta aos MASTER ativos pelo SMTP do projeto. Aos 80%: assunto "CRMFlow: armazenamento em 80% da cota", corpo "O armazenamento de arquivos está em X% da cota (Y GB de Z GB). Ao chegar a 100%, arquivos novos ficam indisponíveis e as conversas seguem só em texto." No máximo um e-mail por nível e por dia (dia de São Paulo), controlado no banco. Aos 100%, o mesmo e-mail com "100%" no assunto, também um por dia enquanto estiver estourado (decisão do dono, 29/11/2026). Sem SMTP, só log. O log não leva dado pessoal.
- `GET /admin/armazenamento` (só MASTER): `{ usadoBytes, cotaBytes, percentual, porTenant: [{ tenantId, nome, bytes, arquivos }] }`, do maior para o menor uso. Só entram empresas com algum uso (bytes ou arquivos acima de zero). Bytes e GB na base decimal (1 GB = 1.000.000.000 bytes). `percentual` é **cortado** em 2 casas, nunca arredondado para cima, e é o mesmo valor que decide o nível do alerta e que aparece no e-mail (com vírgula, ex.: "99,99%"): a tela, o alerta e o e-mail sempre concordam, e 100% coincide com o momento em que arquivo novo fica indisponível.
- Excluir a empresa (B8): antes das linhas (CASCADE), `apagarObjetosDoTenant` exclui os arquivos ainda não excluídos e tenta de novo as exclusões pendentes da empresa. Sobrou objeto no provedor: a empresa não é excluída (503), para nenhum objeto ficar órfão no bucket. Sem provedor, nada é mexido; só conta se a empresa tem arquivo guardado.

**Fica de fora**

- A exclusão de arquivo na anonimização (C4) e na retenção de conversa é chamada pelo atendimento (`excluirPorIds`), não por um job do armazenamento.
- Tela do uso de armazenamento: só a rota do MASTER. Sem data.

## Anonimização em todos os módulos (C4)

Quando o CRM anonimiza uma pessoa, os outros módulos apagam o que guardam dela. Código em `src/core/anonimizacao/`; contrato em [contratos do bot](../bot/contratos.md) (C4). Visão do CRM em [Histórico, arquivo e LGPD](crm-historico-arquivo-e-lgpd.md); o que sai do atendimento, em [Atendimento](atendimento.md).

**Como funciona**

- O módulo que guarda dado pessoal implementa o gancho `anonimizarTitular({ tenantId, pessoaId })`, que devolve `{ afetados }` só com contagens. Hoje só o Atendimento tem o gancho; o CRM fica de fora, porque ele mesmo já anonimizou.
- Na mesma transação da anonimização, o CRM grava uma pendência por pessoa da cadeia mesclada e por módulo com o gancho (`registrarPendencias`, tabela `anonimizacao_pendente`, migration 0055). Falhar ao gravar desfaz a anonimização inteira. Não há evento `titular.anonimizado` à parte: a pendência é o evento. O aviso `person.anonymized` do outbox (C1) continua para o Kanban e o quadro.
- A pendência é gravada para todo módulo com o gancho, ativo ou não na empresa: dado antigo de módulo desligado também é dado pessoal, e o gancho roda do mesmo jeito.
- Um job no `worker:crm`, a cada minuto (e ao subir), pega até 50 pendências vencidas de todas as empresas e chama o gancho de cada uma, uma rodada por vez. Duas instâncias não pegam a mesma pendência: a vez é reservada por 15 min, e se o processo cair, outra pega depois disso sem contar falha.
- Sucesso: a pendência é concluída e ganha uma linha no `audit_log` (`acao = anonimizacao_modulo`, `entidade` = o módulo, `entidade_id` = a pessoa, `detalhes` = o id da pendência e as contagens), uma vez só. Rodar de novo uma concluída não duplica.
- Falha: soma a tentativa, guarda só o código do erro e marca a próxima com espera crescente: 1, 5, 15, 60 e 240 min depois da 1ª à 5ª falha. Na 5ª, os DONOs ativos recebem no sino "Anonimização pendente": "Os dados de uma pessoa anonimizada ainda não foram apagados de todos os módulos. O sistema segue tentando automaticamente; se o aviso persistir, fale com o suporte." Uma vez por pendência, sem o nome da pessoa, com o id da pendência em `dados` para o link. Dali em diante, uma tentativa a cada 6 h até dar certo.

**Rota da gestão**

- `GET /anonimizacoes/pendentes` (DONO e MASTER da empresa do token, só leitura; OPERADOR: 403; MASTER sem empresa no token: 403): `[{ id, pessoaId, modulo, tentativas, ultimoErro, proximaTentativaEm, criadaEm }]`, só as não concluídas, da mais antiga para a mais nova. `ultimoErro` é só o código.

**Regras e limites**

- O módulo dono da pessoa pode conferir se ela ainda tem pendência pela condição SQL `semAnonimizacaoPendente(tenantId, coluna)` do core: a purga da lixeira do CRM usa isso para só apagar o lead depois que todo módulo concluiu.
- Nada de dado pessoal na pendência, na auditoria, no aviso nem no log: só ids, contagens e códigos.
- A pendência tem RLS: a empresa só vê as suas. O job acha as vencidas com o cliente administrativo (só ids) e processa cada uma pela RLS da empresa. Sem exclusão da linha: ela sai com a empresa.
- Uma pendência por (empresa, pessoa, módulo): anonimizar de novo não duplica.

**Fica de fora**

- Tela das pendências e reprocesso manual: só a rota de leitura. Sem data.

## Uso de IA por empresa (C6)

A medição do uso de IA é do módulo Atendimento (detalhes em [Atendimento](atendimento.md), seção Uso de IA); aqui ficam as regras que dependem da plataforma.

- **Teto mensal por empresa**, definido pelo MASTER no painel: `PUT /admin/tenants/:tenantId/atendimento/teto-ia` com `{ tetoCentavos }` (inteiro em centavos de real, maior ou igual a 0, ou `null`). Sem teto definido, a IA da empresa fica **bloqueada**; teto 0 também bloqueia.
- `GET /admin/atendimento/uso-ia?mes=AAAA-MM` (só MASTER): todas as empresas com o módulo, do maior uso para o menor, com total do mês, teto, percentual e se a IA está liberada (`permitido`, `motivo`).
- **Aviso ao DONO** (notificação no sino, ver Notificações) aos 80% e aos 100% do teto, uma vez por mês e nível. O mês é o do fuso da empresa.
- **Provedor:** `IA_BASE_URL`, `IA_API_KEY` e `IA_MODELO` (opcionais no ambiente; sem elas, usar a IA responde 503). Tabela de preços versionada no código, câmbio fixo de R$ 6,00 por US$. O custo é guardado com 4 casas de centavo.
- Fica de fora: embeddings e RAG e carteira recarregável (hoje só o teto). As respostas da IA e os modos ficam no módulo Atendimento.

## Configuração por tenant (S2-A18)

Camada do core para nenhuma regra do negócio ficar fixa no código: limites, modelos, textos e prazos que o dono pode mudar viram chaves de configuração da empresa, com padrão por segmento, histórico e "restaurar versão anterior". Código em `src/core/configuracao-tenant/`; cada módulo declara as próprias chaves em `Module.configuracoes` ([MODULE_CONTRACT](../../MODULE_CONTRACT.md)).

**Estado**

- Leitura com cache, gravação versionada, histórico e restauração: pronto. Migration `0106_core_configuracao_tenant` (tabelas `configuracao_tenant` e `configuracao_tenant_versao`).
- Chaves registradas: `crm.funis.limite` e `crm.funis.modelos`. Por enquanto só declaradas: o CRM ainda usa a constante de 5 funis (troca no S2-017) e a criação de funil ainda não usa os modelos (S2-008).
- Sem tela: o front de cada configuração usa as rotas abaixo.

**Regras e limites**

- Sem nada gravado, vale o padrão do segmento da empresa. O segmento sai do módulo vertical contratado (Tatuagem → `tatuagem`, Estética capilar → `clinica`), senão `generico`. Segmento sem padrão próprio usa o `generico`. Hoje só o `generico` está preenchido.
- Cada chave tem esquema Zod com versão. Valor gravado numa versão antiga é migrado na leitura; valor que não passa mais no esquema cai no padrão (a tela não quebra).
- Gravar valida pelo esquema (400 `VALIDATION_ERROR`, com o campo em `fields`, como `valor.0.etapas`) e cria uma versão nova (1, 2, 3...) no histórico, com o autor e a data, na mesma transação da linha atual. Gravações simultâneas viram versões seguidas.
- `versaoAtual` (opcional) no corpo evita sobrescrever quem salvou antes: diferente da versão em vigor, 409 `RESOURCE_CONFLICT` "Outra pessoa salvou esta configuração enquanto você editava. Recarregue para ver a versão atual e refaça a sua mudança.", com `details.versaoAtual`.
- Restaurar cria uma versão nova com o conteúdo da escolhida (`origem: restauracao`, `restauradaDe`). O histórico nunca é apagado nem alterado (o banco nem deixa o `app_tenant` fazer UPDATE ou DELETE nele). Versão que não existe: 404; que não vale mais com o esquema atual: 400 que pede uma mais recente.
- Permissão: DONO e OPERADOR leem valor e histórico; só o DONO grava e restaura (OPERADOR: 403 "Só o dono da empresa altera esta configuração. Peça ao dono para fazer a mudança."). MASTER e token sem empresa: 403. O bot nunca grava; jobs gravam como `sistema` (sem autor).
- O módulo dono da chave precisa estar contratado: senão 403 `MODULE_NOT_ENABLED`. Chave desconhecida: 404 `RESOURCE_NOT_FOUND`.
- Cache de 30 s por empresa e chave (`#core/cache`), apagado a cada gravação.

**Rotas**

- `GET /configuracoes/:chave` (DONO e OPERADOR) → `{ chave, valor, fonte: 'tenant' | 'padrao', segmento, versao, versaoEsquema, atualizadoEm, atualizadoPor }`. `versao` 0 = nunca gravou.
- `PUT /configuracoes/:chave` (só DONO), corpo `{ valor, versaoAtual? }` → o mesmo formato, já com a versão nova.
- `GET /configuracoes/:chave/historico?limite=` (DONO e OPERADOR; padrão 50, até 100) → `[{ versao, versaoEsquema, valor, origem, restauradaDe, autor: { id, nome } | null, criadoEm }]`, da mais nova para a mais antiga. O valor sai como foi gravado.
- `POST /configuracoes/:chave/restaurar` (só DONO), corpo `{ versao, versaoAtual? }` → o mesmo formato do GET.

**Chaves registradas**

| Chave               | Valor                                                                                                                                                                                                          | Padrão (`generico`)                                                                                |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `crm.funis.limite`  | inteiro de 1 a 100                                                                                                                                                                                             | 5 (a constante atual do CRM)                                                                       |
| `crm.funis.modelos` | 1 a 20 modelos `{ id, nome, tipo: 'vendas' \| 'atendimento', efeito, etapas }`; até 20 etapas `{ nome, cor, categoria, probabilidade, diasParaEsfriar }`, com ao menos uma aberta, uma de ganho e uma de perda | Vendas simples, Clínica com agendamento, Serviço com orçamento, Pós-venda e Em branco (ver S2-008) |

Etapa de ganho tem sempre 100% e de perda 0%; só etapa aberta tem dias para esfriar (1 a 365).

**Fica de fora**

- Campo de segmento na empresa (hoje vem do módulo vertical). Sem data.
- Tela geral de Configurações reunindo as chaves: cada tela usa a sua chave (seção 9 do plano da Sprint 2).

## Estado

| Feature                               | Back    | Front                                                                  | Flag                                                     | Origem          |
| ------------------------------------- | ------- | ---------------------------------------------------------------------- | -------------------------------------------------------- | --------------- |
| Login, convite, senha                 | pronto  | sem handoff (contrato no código)                                       | sempre ligado                                            | Fundação        |
| MFA por e-mail                        | pronto  | sem handoff (contrato no código)                                       | sempre ligado                                            | Fundação        |
| Sessão e renovação                    | pronto  | sem handoff (contrato no código)                                       | sempre ligado                                            | Fundação        |
| Papéis e RBAC                         | pronto  | sem handoff (contrato no código)                                       | sempre ligado                                            | Fundação        |
| Papel BOT (usuário técnico)           | pronto  | sem handoff (não aparece no login)                                     | sempre ligado (o usuário só existe com `crm.assistente`) | B2              |
| Isolamento e RLS                      | pronto  | não se aplica                                                          | sempre ligado                                            | Fundação        |
| Módulos por empresa                   | pronto  | sem handoff (contrato no código)                                       | sempre ligado                                            | Fundação        |
| Feature flags                         | pronto  | sem handoff (contrato no código)                                       | sempre ligado                                            | Configurações   |
| Administração MASTER                  | parcial | sem handoff (contrato no código)                                       | sempre ligado                                            | Fundação        |
| Limite de login                       | pronto  | sem handoff (contrato no código)                                       | sempre ligado                                            | S0-01           |
| Proxy confiável                       | pronto  | não se aplica                                                          | sempre ligado                                            | S0-01           |
| Notificações (sino)                   | pronto  | sem handoff (contrato no código)                                       | sempre ligado                                            | M9              |
| Páginas públicas                      | pronto  | handoff entregue (FM3)                                                 | sempre ligado                                            | FM3             |
| Tempo real                            | pronto  | handoff entregue (Kanban, M5)                                          | sempre ligado                                            | Kanban          |
| Cache                                 | pronto  | não se aplica                                                          | sempre ligado                                            | Fundação        |
| Filas e workers                       | parcial | não se aplica                                                          | sempre ligado                                            | Fundação, S0-01 |
| Fuso da empresa                       | pronto  | sem handoff (contrato no código)                                       | sempre ligado                                            | M9              |
| Scripts de operação                   | pronto  | não se aplica                                                          | sempre ligado                                            | Fundação        |
| Eventos entre módulos (C1)            | pronto  | sem tela (aviso no sino)                                               | sempre ligado                                            | B1              |
| Armazenamento de arquivos             | pronto  | sem tela (rota do MASTER)                                              | sempre ligado (sem `STORAGE_*`, arquivo indisponível)    | B5              |
| Uso de IA e teto mensal               | pronto  | tela Uso de IA (`/atendimento/uso-ia`, DONO e MASTER); rotas do MASTER | `atendimento.ia` (sem `IA_*`, a IA responde 503)         | B7              |
| Anonimização nos módulos (C4)         | pronto  | sem tela (rota da gestão e aviso no sino)                              | sempre ligado (a anonimização do CRM exige `crm.lgpd`)   | B8              |
| Exclusão de empresa sem arquivo órfão | pronto  | sem handoff (503 novo no `DELETE /admin/tenants/:id`)                  | sempre ligado                                            | B8              |
| Configuração por tenant               | pronto  | sem tela (rotas `/configuracoes/:chave`)                               | sempre ligado                                            | S2-A18          |

Administração MASTER é parcial: faltam cobrança automática e exclusão com prazo. Filas e workers são parciais: os workers já estão no `compose.yaml`, mas ainda não no deploy de produção nem no CI.

Resolvidos no S0-01 (Sprint 0 do bot): o limite de tentativas no login e o `trustProxy`, agora `TRUST_PROXY`, que ainda precisa ser configurado no deploy.

## Regras e limites

**Login e sessão**

- Token de acesso: 15 minutos. Renovação: 7 dias, em cookie `httpOnly`, `sameSite=lax`.
- Código de ativação: 6 dígitos, 10 minutos, 5 tentativas, reenvio após 1 minuto.
- Código de MFA: 6 dígitos, 5 minutos, 5 tentativas, reenvio após 1 minuto.
- Senha com no mínimo 8 caracteres.

**Limite de tentativas no login**

- Senha: 5 falhas por e-mail e IP em 15 minutos bloqueiam o par; 30 falhas por IP em 15 minutos bloqueiam o IP.
- Identificação de e-mail: da 21ª falha "e-mail não encontrado" por IP em 15 minutos, 429.
- Bloqueio: 429 `RATE_LIMITED`, mensagem "Muitas tentativas. Tente de novo em alguns minutos.", `Retry-After` sempre em segundos inteiros (1 a 900), nunca data. Mesma resposta para e-mail existente e inexistente.
- CORS expõe `Retry-After` e `Content-Disposition` (`exposedHeaders`), para o front em outra origem ler o tempo de espera e o nome do arquivo exportado.
- MFA e ativação não entram (já limitam 5 tentativas por código).

**Infraestrutura**

- `TRUST_PROXY`: vazio desliga; aceita só lista de IPs e CIDRs do proxy. Número de saltos e `true` são recusados no boot.
- `REDIS_URL` é obrigatória fora dos testes; sem ela o servidor e os workers não sobem.

**Papéis**

- MASTER é a equipe da plataforma (`/admin/*`). O token aceita MASTER sem empresa, mas o script `create:master` cria o MASTER dentro de uma empresa "guarda-chuva" da plataforma, porque todo usuário pertence a uma empresa.
- A criação de empresa sempre cria o dono como DONO, nunca como MASTER.
- Ninguém cria MASTER pela API.

**Módulos e flags**

- Flag desligada: 403 `FEATURE_NOT_ENABLED`. Módulo não contratado: 403 `MODULE_NOT_ENABLED`.
- Troca de módulos e de flags é por substituição: a lista enviada vira o conjunto inteiro. Lista vazia de flags desliga todas.
- Só entram no catálogo as flags que o módulo declara; qualquer outra é recusada.

**Status da empresa**

- O status não bloqueia login nem API. O único efeito no código é que a página pública de formulário some para empresa suspensa ou cancelada.
- Jobs por empresa pulam quem tem `cancelado_em` preenchido, exceto a purga da lixeira do CRM, que roda também em empresa cancelada (prazo de retenção).

**Páginas públicas**

- 120 requisições por minuto por IP em todo `/public`; cada rota pode somar o limite dela (por link).

## Fica de fora

| Item                                                   | Motivo                                                    | Quando volta                           |
| ------------------------------------------------------ | --------------------------------------------------------- | -------------------------------------- |
| Cobrança automática e efeito do status na conta        | Há tabelas de assinatura e cobrança, sem rotina nem regra | Sem data; depende de decisão comercial |
| Tela de eventos falhos e reprocessamento manual        | Hoje só a função `reprocessarFalhos` do core              | Sem data                               |
| Consumidor `atendimento` do bot (eventos)              | Só faz sentido com o envio de mensagens                   | Sprint 1                               |
| Exclusão de empresa só depois do prazo de cancelamento | Falta o job agendado                                      | Sem data                               |
| Tela de convite de usuários                            | Hoje só o script `create:user`                            | Sem data                               |
| MFA por aplicativo autenticador (TOTP)                 | Decisão: só código por e-mail                             | Sem data                               |
| Catálogo de módulos em tabela (`module_catalog`)       | O catálogo é o código                                     | Sem data                               |
| Envio em massa e automático de links, WhatsApp e NPS   | Pertence ao plano do bot                                  | Plano do bot                           |

## Ideias de expansão e refinamento

> Sugestões para decidir, não decisões.

| Ideia                                                         | Valor para o cliente                                 | Depende de                             | Esforço (P/M/G) |
| ------------------------------------------------------------- | ---------------------------------------------------- | -------------------------------------- | --------------- |
| Status da empresa passa a limitar o acesso (suspensa, atraso) | Dá consequência real ao status e evita uso sem pagar | Decisão comercial; regra por status    | M               |
| Cobrança e assinatura automáticas                             | Reduz trabalho manual da equipe                      | Provedor de pagamento; regra de status | G               |
| Prazo automático antes de apagar empresa cancelada            | Evita perda acidental de dados                       | Job agendado                           | P               |
| Tela de convite e gestão de usuários                          | O dono convida a equipe sem acionar a plataforma     | Rota de convite; limite por plano      | M               |
| Bloqueio crescente no login (espera que aumenta a cada falha) | Dificulta ataque lento sem punir quem erra pouco     | Decisão de produto sobre o tempo       | P               |
| Workers no CI                                                 | Jobs entram no teste a cada PR; menos esquecimento   | CI rodar num PR real                   | P               |
| MFA por aplicativo autenticador                               | Segurança maior que e-mail                           | Biblioteca TOTP; recuperação de acesso | M               |
| Papel intermediário (gerente) ou permissões por módulo        | Acesso mais fino que DONO e OPERADOR                 | Decisão de produto sobre papéis        | G               |
| Mover o e-mail do Kanban para o worker                        | Envio não depende do servidor HTTP estar de pé       | Worker no deploy                       | M               |

## Pendências para produção

- `TRUST_PROXY` precisa ser configurado no deploy com o IP ou CIDR do proxy. Vazio, fica desligado.
- Workers (`worker-crm` e `worker-kanban`) já estão no `compose.yaml`; falta subi-los no deploy de produção.
- `pnpm crm:reconcile` precisa rodar a cada deploy.
- O CI (`pr-checks.yml`) nunca rodou num PR real; o dono precisa abrir o PR.
- `REDIS_URL` é obrigatória fora dos testes. `FORMS_TOKEN_KEY` é necessária para gerar links de formulário. O webhook do WhatsApp usa `WHATSAPP_APP_SECRET` (sem ela, 503) e `WHATSAPP_VERIFY_TOKEN` (sem ela, a verificação dá 403); o token do canal, `CANAL_TOKEN_KEY`.
- `docker compose config` não foi validado nesta máquina (sem Docker).
- Armazenamento: criar o bucket privado no B2 e uma application key restrita a ele, preencher as cinco `STORAGE_*` no deploy (servidor e `worker-atendimento`) e rodar a fumaça com `STORAGE_SMOKE=1`. Conferir no B2 a URL pré-assinada com `response-content-type` e `response-content-disposition`.
- O termo e a política de privacidade precisam citar o armazenamento no exterior (B2 não tem região no Brasil).
- IA: preencher `IA_BASE_URL`, `IA_API_KEY` e `IA_MODELO` (produção: OpenAI, `gpt-4o-mini`) no deploy; o MASTER precisa definir o teto de cada empresa, senão a IA fica bloqueada. Conferir a tabela de preços (`PRECOS_IA`) e o câmbio de tempos em tempos: mudou, nova versão. O termo e a política de privacidade precisam citar o envio de mensagens ao provedor de IA.

## Mapa técnico

**Rotas principais**

| Área              | Rotas                                                                                                                                                                                                                                                                                                                                                                   |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Auth              | `POST /auth/login`, `POST /auth/login/password`, `POST /auth/activation/verify`, `POST /auth/activation/password`, `POST /auth/mfa/verify`, `POST /auth/refresh`, `POST /auth/logout`                                                                                                                                                                                   |
| Conta             | `GET /auth/session`, `GET /auth/me`, `GET /auth/settings`, `PUT /auth/mfa`, `DELETE /auth/mfa`                                                                                                                                                                                                                                                                          |
| Admin (MASTER)    | `POST` e `GET /admin/tenants`, `GET`, `PUT` e `DELETE /admin/tenants/:id`, `PUT /admin/tenants/:id/status`, `PUT /admin/tenants/:id/modules`, `DELETE /admin/tenants/:id/modules/:moduleKey`, `GET /admin/features`, `PUT /admin/tenants/:id/features`, `GET /admin/armazenamento`, `GET /admin/atendimento/uso-ia`, `PUT /admin/tenants/:tenantId/atendimento/teto-ia` |
| Anonimização      | `GET /anonimizacoes/pendentes` (DONO e MASTER)                                                                                                                                                                                                                                                                                                                          |
| Notificações      | `GET /notificacoes`, `POST /notificacoes/:id/lida`, `POST /notificacoes/lidas`                                                                                                                                                                                                                                                                                          |
| Configurações     | `GET` e `PUT /configuracoes/:chave`, `GET /configuracoes/:chave/historico`, `POST /configuracoes/:chave/restaurar`                                                                                                                                                                                                                                                      |
| Saúde             | `GET /health`                                                                                                                                                                                                                                                                                                                                                           |
| Públicas          | `/public/*`, registradas por cada módulo (`registerPublicRoutes`)                                                                                                                                                                                                                                                                                                       |
| Admin dos módulos | `/admin/*`, registradas por cada módulo (`registerAdminRoutes`): login e MASTER já aplicados pelo app (ex.: `/admin/atendimento/uso-ia`)                                                                                                                                                                                                                                |
| Webhooks          | `/webhooks/<key>/*`, registradas por cada módulo (`registerWebhooks`): corpo JSON cru até 1 MB, 1200/min por IP, log sem query (ex.: `/webhooks/atendimento/whatsapp`)                                                                                                                                                                                                  |

O contrato de cada rota vive nos controllers e nos schemas Zod, não neste documento.

**Tabelas do núcleo:** `tenants`, `usuarios`, `codigos_verificacao`, `tenant_modules`, `tenant_module_features`, `notificacoes`, `evento_consumidor`, `evento_cursor`, `evento_falho`, `arquivos`, `armazenamento_uso`, `armazenamento_alerta`, `anonimizacao_pendente`, `configuracao_tenant`, `configuracao_tenant_versao`, `audit_log`, mais tabelas de assinatura e cobrança sem uso ativo (`assinaturas`, `cobrancas`, `wallets`).

**Flags:** `tenant_module_features` (uma linha por flag ligada). O catálogo vem do `featureFlags` de cada módulo. Funções centrais: `exigirFeature`, `garantirFeature` e `featureAtiva` em `src/core/tenant/feature-flags.js`; `aoLigarFeatures` e `reconciliar` em `src/core/tenant/reconcile.js`.

**Módulos:** `exigirModuloAtivo` em `src/core/tenant/module-access.js`, aplicado a todo módulo por `src/api/app.js`. Contrato do módulo em [MODULE_CONTRACT](../../MODULE_CONTRACT.md); visão geral em [MASTER_DOCUMENT](../MASTER_DOCUMENT.md); padrões em [padrão de código](../padrao-de-codigo.md).

**Banco:** `getTenantClient(tenantId, cb)` (transação com `app.current_tenant`, perfil `app_tenant`, `TENANT_DATABASE_URL`) e `getAdminClient()` (perfil dono, só para administração e jobs). Gates: `test:rls-coverage`, `test:tenant-isolation`, `test:fk-coverage`.

**Jobs e filas:** BullMQ sobre `REDIS_URL` (`src/core/queue/connection.js`); entrypoints em `src/workers/crm.worker.js`, `src/workers/kanban.worker.js` e `src/workers/atendimento.worker.js`. Cifra simétrica (AES-256-GCM) para segredos guardados no banco: `src/core/crypto/cifra.js` (link de formulário do CRM, token do canal do atendimento). Eventos: consumo em `src/core/eventos/`; fonte e limpeza do CRM em `src/modules/nucleo/crm/services/eventos-fonte.service.js`; quadro em `quadro-eventos.service.js`.

**Limite de login:** `src/core/auth/login/services/limite-tentativas.service.js` (regras e resposta 429), `src/core/cache/contador-janela.js` (contador em Redis, com fallback em memória por instância), constante `LOGIN_RATE_LIMIT` em `src/core/auth/constants.js`. Chaves `auth:falhas:` com hash SHA-256 do e-mail e do IP.

**Proxy:** `TRUST_PROXY` validado em `src/core/config/env.js` (testes em `env.test.js`) e aplicado em `src/api/app.js`.

**Compose:** `compose.yaml` sobe `redis`, `worker-crm`, `worker-kanban` e `worker-atendimento`.

**Variáveis de ambiente relevantes:** `JWT_SECRET`, `JWT_REFRESH_SECRET`, `DATABASE_URL`, `TENANT_DATABASE_URL`, `REDIS_URL` (obrigatória fora dos testes), `TRUST_PROXY`, `CORS_ORIGIN`, `FRONTEND_URL`, `SMTP_*`, `FORMS_TOKEN_KEY`, `KANBAN_EMAIL_ENABLED`, `STORAGE_ENDPOINT`, `STORAGE_REGION`, `STORAGE_BUCKET`, `STORAGE_KEY_ID`, `STORAGE_APP_KEY` (as cinco juntas ou nenhuma), `STORAGE_FORCE_PATH_STYLE`, `STORAGE_COTA_BYTES`, `CANAL_TOKEN_KEY`, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_GRAPH_URL` (padrão `https://graph.facebook.com/v23.0`).

**Armazenamento:** `src/core/armazenamento/armazenamento.js` (funções públicas e alerta), `armazenamento.repository.js` (SQL), `tipos.js` (varredura), `provedores/s3.js` (SDK S3 `@aws-sdk/client-s3` e `@aws-sdk/s3-request-presigner` 3.1169.0), `testing/s3-falso.js` (fake para testes), `constants.js`. Rota em `src/api/routes/admin-armazenamento.routes.js`. Testes: `armazenamento.test.js`, `tipos.test.js`, `provedores/s3.test.js`, `armazenamento.db.test.js` (`CRM_DB_TESTS=1`) e `armazenamento.smoke.test.js` (`STORAGE_SMOKE=1`).

**Anonimização (C4):** `src/core/anonimizacao/anonimizacao.js` (`registrarPendencias`, `processarPendencias`, `listarPendencias`), `anonimizacao.repository.js` (SQL), `regras.js` (esperas, aviso e códigos, funções puras), `constants.js` (prazos e texto do aviso). Gancho no contrato do módulo (`anonimizarTitular`, `src/core/types/module.js`; `anonimizadoresDeTitular` em `src/core/registry/modules.js`). Rota em `src/api/routes/anonimizacoes.routes.js`; job em `src/workers/crm.worker.js`. Testes: `regras.test.js`, `anonimizacao.test.js`, `src/api/routes/anonimizacoes.routes.test.js` e `anonimizacao.db.test.js` (`CRM_DB_TESTS=1`); a exclusão de empresa com arquivos, em `src/core/tenant/exclusao-tenant.db.test.js`.

**Configuração por tenant (S2-A18):** `src/core/configuracao-tenant/configuracao-tenant.service.js` (`lerConfiguracao`, `obterConfiguracao`, `salvarConfiguracao`, `listarHistorico`, `restaurarVersao` e as variantes `*DaEmpresa` da tela), `configuracao-tenant.repository.js` (SQL e trava por chave), `registro.js` (contrato das chaves, conferido por `assertModule`), `configuracao-tenant.schema.js` (envelope HTTP), `constants.js` (papéis, segmentos, cache e mensagens). Rota em `src/api/routes/configuracoes.routes.js`. Chaves do CRM em `src/modules/nucleo/crm/schemas/configuracoes-tenant.schema.js` e padrões em `constants/funis-modelos.js`. Testes: `registro.test.js`, `configuracao-tenant.service.test.js`, `configuracoes.routes.test.js`, `configuracoes-tenant.schema.test.js` e `configuracao-tenant.db.test.js` (`CRM_DB_TESTS=1`).
