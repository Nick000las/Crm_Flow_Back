# Oportunidades e pipelines

> Estado em 10/12/2026. Fonte: código do back (`src/modules/nucleo/crm/`).

## O que é

A oportunidade é a venda (ou o atendimento) de uma pessoa: tem status, valor, previsão de fechamento, responsável e histórico. Uma pessoa pode ter várias oportunidades, cada uma em um pipeline. O pipeline é o funil: uma lista de status em ordem, que o dono edita. Todo negócio nasce com **Vendas** e **Pós-venda**, e o dono pode criar outros, até 5 no total. O que a pessoa "é" para o negócio (lead, em negociação ou cliente) sai das oportunidades dela.

## Features

### Oportunidades da pessoa

Cada pessoa tem uma aba de oportunidades na ficha. Dá para criar, editar, mudar o status, arquivar, excluir (lixeira) e restaurar. Criar sem pipeline cai no padrão (Vendas) e, sem status, no primeiro status aberto. Tudo passa por um único service de escrita, o mesmo da ficha, da importação, da edição em massa e do quadro, então as regras são iguais em todo lugar.

- Campos: título (até 200 caracteres), valor, probabilidade própria, data prevista de fechamento, motivo da perda e responsável.
- Campo desligado ou oculto para o papel some da resposta (valor, probabilidade, status, etc.). Campo "só ver" no payload é 403.
- Editar exige a versão que a pessoa estava vendo (`expectedUpdatedAt`): versão antiga é 409, com o estado atual na resposta.
- Arquivar e excluir não têm regra de negócio: o card sai do quadro e volta se for restaurado. Não existe excluir de vez por aqui. Oportunidade arquivada ou excluída não aceita edição.
- Pessoa anonimizada não tem oportunidade editável.
- Os dados comerciais que o cadastro de pessoas sempre teve (status, valor, probabilidade, data prevista, motivo da perda, data de conversão) continuam aceitos e devolvidos por `/crm/leads`, mas moram na oportunidade principal.

### Lista de oportunidades (S2-012)

`GET /crm/oportunidades` é a tabela de Negócios › Lista: uma linha por oportunidade, com a pessoa, o funil e a etapa. Lê a mesma fonte do quadro comercial (`FONTE_CARDS`), então o filtro de pessoas (busca, responsável da oportunidade) vale igual nos dois.

- Paginada por página (`pagina`, `tamanho`; padrão 25, máximo 100), no formato `{ itens, total, pagina, tamanho }` das listas do módulo. O total vem do banco, sobre o filtro inteiro. A ordem sempre fecha com o id da oportunidade, então a paginação é estável.
- Filtros (todos opcionais, em branco vale como ausente): `pipelineId`, `etapa` (chave do status), `categoria` (`aberto`, `ganho`, `perdido`), `responsavelId` e `busca` (nome, e-mail, telefone e identificador da pessoa, mais o título da oportunidade; `%` e `_` valem como texto).
- Ordem: `ordem` entre `atualizadoEm` (padrão), `criadoEm`, `nome`, `titulo`, `valor`, `dataPrevistaFechamento`, `probabilidadeFechamento` e `ultimaInteracao`; `direcao` `asc` ou `desc` (padrão). Quem não vê o campo (valor, data prevista, probabilidade) não ordena por ele (400).
- Situação: `situacao=ativas` (padrão), `arquivadas` ou `lixeira`. As duas últimas exigem a flag `crm.arquivo`. Por padrão a lista não traz arquivadas nem a lixeira, nem as de pessoa arquivada ou excluída.
- Visibilidade: o OPERADOR não vê as oportunidades de funil oculto, e pedir um `pipelineId` oculto (ou de outra empresa) é 404. Campo oculto para o papel some da resposta, como na ficha. Sem flag própria: não depende de `crm.quadro_comercial`.

### Painel do negócio (S2-013)

`GET /crm/oportunidades/:id` é o que a tela abre ao clicar no card do quadro ou numa linha da lista (o painel lateral, sem sair do quadro). Mesmos papéis e mesma visibilidade das rotas vizinhas (o hook por id): oportunidade de funil oculto para o OPERADOR, de outra empresa, inexistente ou na lixeira é 404; arquivada ainda abre (`arquivadaEm` preenchido). Id mal formado é 400.

Resposta (`data`):

- `oportunidade`: o formato da ficha (`GET /crm/leads/:id/oportunidades`; campo oculto para o papel some) mais `pessoaNome`, `funilNome`, `etapaNome` (some junto com `status`) e `ultimaInteracaoEm`.
- `pessoa`: a pessoa no formato de `GET /crm/leads/:id` (nome, telefone, e-mail, responsável, origem, última interação etc., com campo oculto fora), a mesma que a ficha edita.
- `proximaTarefa`: a atividade em aberto mais próxima da **pessoa** (`{ id, tipo, titulo, agendadaPara, autor }`) ou `null`. Atividade não é ligada a uma oportunidade, então não há tarefa "do negócio".
- `historico`: `{ vinculado, itens }` com as 5 últimas entradas, no formato de `GET /crm/leads/:id/historico`. `vinculado: true` são só os eventos ligados a esta oportunidade (`detalhes.oportunidadeId`); sem nenhum, `vinculado: false` e são os eventos da **pessoa**. Eventos de funil oculto e de campo oculto seguem fora para o papel.
- `proximaTarefa` e `historico` dependem da flag `crm.atividades`, como as rotas deles: sem ela vêm `null` e `{ vinculado: false, itens: [] }`.

A `rotaFicha` do card do quadro (`/crm/oportunidades/:id`) é a rota profunda do painel no front.

- Cada item é a oportunidade no formato da ficha (`id`, `leadId`, `pipelineId`, `titulo`, `status`, `categoria`, `valor`, `probabilidadeFechamento`, `probabilidadeEfetiva`, `responsavelId`, `ganhaEm`, `perdidaEm`, `motivoPerda`, `criadaEm`, `atualizadaEm`...) mais `pessoaNome`, `funilNome`, `etapaNome` (some junto com `status`), `ultimaInteracaoEm` e `excluidaEm`.
- Índices: usa os de `crm_deal` (`idx_crm_deal_quadro_status`, `idx_crm_deal_lead`) e `leads (tenant_id, ...)`; nenhum índice novo foi criado. Se o volume por tenant crescer a ponto de a ordenação por `ultimaInteracao` ou `titulo` pesar, o próximo passo é um índice por `(tenant_id, pipeline_id, updated_at)`.

### Oportunidade principal

A pessoa mostra, nas telas de lead, os dados comerciais da sua oportunidade principal. A principal é calculada, nunca escolhida: a aberta mais recente em um pipeline de Vendas; sem aberta, a última ganha; senão, a mais recente. Arquivada só é principal se não houver outra. Sem principal, os campos comerciais da pessoa vêm vazios, e a leitura nunca soma negócios diferentes.

### Ciclo de vida da pessoa

Lead, oportunidade (na tela, "Em negociação") ou cliente.

- Cliente: tem ao menos uma venda ganha em pipeline de Vendas (arquivada também conta).
- Em negociação: sem venda ganha, mas com oportunidade aberta e não arquivada, de qualquer pipeline.
- Lead: o resto.

A tabela de leads traz quatro colunas opcionais calculadas a cada leitura, sem gravar nada: ciclo de vida, "Cliente desde" (primeira venda ganha), "Última compra" (última venda ganha) e quantidade de oportunidades abertas. Há filtros por ciclo, por intervalo de datas das duas datas e por mínimo e máximo de abertas. Os filtros valem também em views salvas e no export. O cálculo só considera os pipelines que o papel enxerga. "Cliente desde" e "Última compra" seguem a permissão do campo "Data de conversão" (que nasce desligado): sem ela, as chaves nem vêm e os filtros dão 400.

### Pipelines

Configurações → Pipelines. Cada pipeline tem nome, tipo (Vendas ou Atendimento; o funil de fábrica do tipo Atendimento se chama Pós-venda), ativo e visibilidade para o operador. Leitura para qualquer papel; escrita só da gestão.

- Limite de 5 por negócio, contando Vendas e Pós-venda.
- O pipeline padrão (Vendas) não pode ser desativado nem excluído.
- Pipeline com oportunidades não pode ser excluído: desative. Desativar não mexe nas oportunidades que já estão nele, só impede criar novas.
- Pipeline que é origem da automação de outro não pode ser excluído.
- Pipeline novo de Vendas nasce com Novo, Ganho e Perdido. Pós-venda nasce com Aguardando início, Em atendimento, Concluído e Cancelado.

### Duplicar funil

`POST /crm/configuracoes/pipelines/:id/duplicar` (só DONO e MASTER, sem corpo) cria um funil novo a partir de um existente e responde `201` com o funil no mesmo formato de `POST /crm/configuracoes/pipelines`. A cópia é ativa e leva o `tipo` do original.

- **Leva:** as etapas ativas (nome, cor, categoria, probabilidade, dias para esfriar e ordem), a visibilidade para o operador, a etapa Entrada (se estiver ligada) e, no Pós-venda, a automação (origem, etapa inicial, regra de dono e usuário fixo).
- **Não leva:** regras de campo obrigatório e layout do cartão. Valem por chave de etapa e são do tenant, e a cópia nasce com chaves novas.
- **Nome:** "X (cópia)"; se já existir, "X (cópia 2)", "X (cópia 3)"...
- **Chaves de etapa:** a mesma regra do funil novo por modelo: nunca repetem a de outro funil do tenant (`novo` vira `novo_2`).
- **Automação desligada:** a cópia de um Pós-venda nasce com a automação desligada, mesmo que a do original esteja ligada. Ligada nos dois, cada venda ganha criaria dois cards (ver Atendimento automático). O dono liga quando decidir qual dos dois deve receber.
- **Limite:** o mesmo de criar funil (`crm.funis.limite`, desativados contam), com a mesma trava em corrida; acima dele, 400 com o número lido. Funil inexistente: 404.

### Etapa Entrada

Opcional por funil (S2-016). `PUT /crm/configuracoes/pipelines/:id` aceita `entradaAtiva` (booleano, aditivo), e o funil responde `entrada: { ativa, key }` (`key` é a chave da etapa; fica gravada depois de desligar).

- **Ligar:** cria a etapa "Entrada" (categoria aberta, sempre a primeira). Religar reativa a mesma etapa, sem criar outra. A chave nunca repete a de outro funil (`entrada`, `entrada_2`...).
- **Onde nasce:** pessoa criada por WhatsApp ou Instagram (`identificarOuCriarPessoa`), `criarOportunidade` da API pública sem `statusKey`, e a oportunidade do Assistente (`registrarOportunidadeDaAcao`). No Assistente, a Entrada vale **em vez** da etapa gravada no destino da ação, enquanto estiver ligada; a gravada volta a valer ao desligar. Quem informa a etapa (`statusKey`, quadro) cai onde pediu. Criado à mão e importação, no funil padrão com Entrada, nascem na primeira etapa **comum** (a Entrada é de triagem). `POST /crm/oportunidades` sem etapa cai na primeira etapa aberta, que é a Entrada, se ligada.
- **Aceitar e descartar** são ações do quadro: aceitar move o negócio para a próxima etapa aberta; descartar **arquiva** o negócio (não marca perdido; decisão do desenvolvimento, aberta para o dono confirmar).
- **Desligar:** leva os negócios **ativos** da Entrada para a próxima etapa aberta e ativa do funil (pelo mesmo caminho do "Mover negócios", com histórico e eventos) e desativa a etapa. Sem outra etapa aberta ativa, `409` ensinando a criar uma. Se algum negócio não puder sair (campo obrigatório da próxima etapa), `409` e a Entrada continua ligada; os que já saíram ficam onde estão. Arquivados e na lixeira ficam na etapa desativada e voltam a ela se restaurados.
- **Proteções:** a Entrada não é desativada, excluída nem muda de categoria pelas rotas de etapa (`409`); renomear, cor e dias continuam livres. Reordenar mantém a Entrada na frente.

### Status e categorias

Os status são por pipeline, cada um com nome, cor, ordem e uma categoria: `aberto`, `ganho` ou `perdido`. Regras e relatórios usam a categoria, não o nome, e por isso o dono pode renomear "Perdido". A chave do status é imutável. Status em uso é desativado, não excluído. O dono ainda pode reordenar, criar e editar status, e a probabilidade padrão de cada um (ver [Forecast](crm-forecast.md)).

Na listagem, `usos` conta só as oportunidades **ativas** da etapa (as do quadro); as arquivadas e as que estão na lixeira vêm à parte em `usosForaDoQuadro`. Até a S2-009, `usos` somava as duas. Excluir a etapa continua bloqueado se houver qualquer uma das duas: a arquivada pode voltar e precisa da etapa.

A listagem de pipelines (`GET /crm/configuracoes/pipelines`) traz, em cada etapa, `staleDays`: os dias para esfriar, inteiro de 1 a 365, ou `null` quando estão desligados ou a categoria não esfria. Vem junto de `probabilidadePadrao` e `usos`, e os campos que já existiam não mudaram. Assim o editor de funil lê etapa, probabilidade e dias numa chamada só. As respostas de escrita de status não trazem `staleDays`.

### Dias para esfriar e probabilidade num lugar só (S2-010)

Os dois valores são uma coluna cada da etapa (`crm_option.stale_days` e `default_probability`) e, depois que a etapa existe, só um service os grava: `etapa-parametros.service.js` (`definirParametrosDaEtapa`). As rotas antigas continuam com o mesmo contrato e passam por ele: `PUT /crm/configuracoes/pipelines/:id/status/:opcaoId` (e `PUT /crm/configuracoes/listas/status/:id`, do funil padrão) e `PUT /crm/configuracoes/inatividade?pipelineId=`. No front, o editor de funil é o único lugar que edita os dois; Configurações → Inatividade só mostra o resumo e liga ou desliga.

- Valida: dias de 1 a 365, só em etapa aberta (`null` desliga em qualquer uma); probabilidade de 0 a 100, com ganho sempre 100 e perdido sempre 0. Erro é 400 antes de gravar qualquer etapa.
- Campo ausente não mexe na coluna: salvar só o nome não zera os dias nem a probabilidade. `staleDays: null` desliga os dias. Na inatividade, etapa que já tem os mesmos dias não é regravada.
- Gravar dias (inclusive `null`) exige a flag `crm.inatividade`, conferida uma vez por chamada (403 `FEATURE_NOT_ENABLED`); sem dias no corpo, a flag não é consultada e a probabilidade continua editável.
- Tudo num UPDATE só, com `updated_at = now()`, que é a marca do cache do forecast; o schema de campos é invalidado em seguida.
- Etapa que deixa de ser aberta (vira ganho ou perdido) tem os dias limpos na mesma gravação, sem exigir a flag: etapa fechada não esfria e o valor ficaria órfão. Mandar dias junto com a categoria fechada é 400. A probabilidade vira 100 ou 0 pelo trigger da migration 0048.
- Criar etapa (`POST .../status`) continua aceitando `staleDays` e `probabilidadePadrao` com as mesmas regras.
- Não houve migração de dados: as colunas já eram únicas.

### Texto público da etapa (S3-D05, CRM-09)

Cada etapa de funil pode ter um texto público de até 500 caracteres, que o bot usa quando o cliente pergunta o status do pedido ou serviço (ver [Atendimento](atendimento.md)). O texto nasce vazio: sem texto, o bot não informa status e passa a conversa para a equipe. Só etapas têm texto. Grava-se por `PUT /crm/configuracoes/pipelines/:id/status/:opcaoId` com `textoPublico` (vazio ou `null` apaga), e a listagem de funis devolve o texto de cada etapa. Duplicar o funil não copia o texto.

### Mover negócios para outra etapa

No editor de funil, ao desativar uma etapa em uso, o dono pode esvaziá-la: "Mover negócios para…" leva todos os negócios **ativos** da etapa para outra etapa **ativa do mesmo funil**. Só DONO e MASTER.

- Cada negócio passa pelo mesmo caminho do quadro (o service único), na sua própria transação: regras de obrigatoriedade do destino, histórico ("Movido de X para Y"), eventos do outbox, atendimento automático (ao mover para ganho) e avisos ao responsável valem igual.
- Arquivados e os que estão na lixeira ficam fora: não são movidos nem geram evento, e voltam para a etapa onde estavam se forem restaurados.
- Destino perdido pede o motivo da perda uma vez, e ele vai para todos os movidos. Sem ele, 400 antes de mexer em qualquer negócio.
- Um negócio que falha (campo obrigatório ausente, pessoa anonimizada, alguém o moveu no meio do caminho) não para os outros: vai para o relatório com o motivo. Rodar de novo só move o que sobrou na etapa.
- O trabalho é feito em pedaços de 100, todos na mesma chamada. Cada negócio leva dezenas de milissegundos, então uma etapa com milhares de negócios demora (cerca de 1 minuto para mil).

### Mover o negócio para outro funil

No card do quadro, "Mover para outro funil…" leva **um** negócio para outro funil, já na etapa escolhida (S2-015). Qualquer papel que veja o negócio e possa mudar o status. É o mesmo service único, numa transação só: troca o funil e a etapa juntos.

- Destino: funil do mesmo tenant, ativo e diferente do atual. Funil de outro tenant (ou que não existe) é 404; oculto para o OPERADOR é 403; desativado, o mesmo funil ou etapa que não é dele (ou desativada) é 400. Negócio em funil oculto para o OPERADOR é 404, como em toda rota por id.
- Arquivado (409) e na lixeira (404) ficam fora, como no "Mover negócios para…". Pessoa anonimizada é 409.
- Versão antiga é **409**, com o estado atual em `details.atual` (diferente do mover de etapa, em que a última vence): levar o negócio para outro quadro por cima da mudança de outra pessoa a esconderia.
- Valem as regras de obrigatoriedade da etapa de destino, inclusive o motivo da perda se ela for perdida (400 `CAMPOS_OBRIGATORIOS`).
- Datas e probabilidade seguem a troca de etapa: ganho → ganho mantém a data do ganho; a probabilidade própria volta à padrão da etapa de destino, com o aviso `PROBABILIDADE_REDEFINIDA`, mesmo que a chave da etapa se repita entre os funis.
- Histórico na pessoa: `oportunidade_movida_de_funil`, com "Movido de Vendas para Pós-venda" em `detalhes.resumo` (nomes do momento) e os ids e chaves de origem e destino; entra na categoria Ciclo de vida.
- Outbox: `deal.pipeline_changed`, com `pipelineId` e `status` (destino), `pipelineAnteriorId` e `statusAnterior` (origem), `categoria` e `categoriaAnterior`. O despacho do quadro avisa os **dois** quadros: o de origem relê e não acha mais o card.
- Oportunidade principal, ciclo de vida e score são recalculados. Cliente é venda ganha em funil de **Vendas**: levar a venda ganha para o Pós-venda muda o ciclo da pessoa (e trazê-la de volta para a etapa ganha de Vendas a faz cliente de novo). O forecast lê a própria oportunidade, no funil novo.
- Pós-venda automático é um por venda de origem: se a venda já gerou o seu (em qualquer funil, até arquivado ou na lixeira), ganhar de novo ao trocar de funil não cria outro. Levar a venda ganha para uma etapa aberta do Pós-venda não marca os atendimentos dela com "origem reaberta"; só voltar a ser venda aberta num funil de Vendas marca.
- Um atendimento não vai para um funil que já tem outro atendimento da mesma venda (409).

### Mudar status, ganhar, perder e reabrir

São a mesma ação: quem decide é a categoria do status de destino.

- Ganhar grava a data do ganho; perder grava a data da perda e o motivo; reabrir limpa as duas.
- Trocar de um status de ganho para outro de ganho não troca a data do ganho.
- Mudar o status volta a probabilidade própria ao padrão do novo status, com aviso. Probabilidade enviada junto vence.
- Regras de obrigatoriedade (por exemplo, motivo no Perdido) são conferidas aqui com o status e o pipeline de destino. Falta de campo é 400 `CAMPOS_OBRIGATORIOS`, com a lista do que falta.
- Mover sem versão, ou com versão antiga, grava e devolve `conflito: true` ("a última gravação vence, com aviso"). Editar os dados, ao contrário, dá 409.

### Ganhou e Perdeu em um gesto (S2-014)

No quadro de Negócios, ao arrastar um card aparecem as faixas "Ganhou" e "Perdeu". Soltar em "Ganhou" é o mesmo mover do quadro para a etapa de ganho; soltar em "Perdeu" abre o motivo da perda e confirma. Cada funil tem uma etapa fixa de ganho e uma de perda, mas funis antigos podem ter várias: a faixa usa a primeira ativa da categoria, por ordem, e o menu do card segue permitindo as demais. As etapas finais saem do quadro como colunas e o filtro "Ganhos / Perdidos" mostra os fechados, pela chave `categoriaDaEtapa` do filtro do quadro (ver `crm-quadro-comercial.md`). Arquivados e lixeira ficam fora. Não há mudança de API de escrita: vale o `mover` de sempre, com `campos.motivoPerda`.

### Motivo da perda

O campo "Motivo da perda" nasce ligado em todo negócio, e a regra do sistema "motivo obrigatório em Perdido" vem junto. Se o dono desligar o campo, a regra some e o Perdido aceita oportunidade sem motivo. A regra só vale com `crm.regras` ligada.

### Atendimento automático

O pipeline de Pós-venda (tipo Atendimento) pode nascer sozinho de uma venda ganha. O dono liga a automação e escolhe: de qual pipeline de Vendas vem, em qual status aberto o card nasce e quem assume (o responsável da pessoa, um usuário fixo ou ninguém). Repetir o ganho não duplica o card. Se o status escolhido foi desativado, vale o primeiro aberto do pipeline. Reabrir a venda marca os atendimentos que nasceram dela com "origem reaberta".

Um funil de Vendas só tem **um** Pós-venda ativo e ligado (S2-011): como cada venda ganha cria um card em cada funil que a tem como origem, dois ligados criariam dois cards. Ligar a automação ou reativar um Pós-venda com a mesma origem de outro já ligado dá 400 dizendo qual funil já cria o card e o que fazer (desligar o outro ou escolher outra origem). Um mesmo Pós-venda recebe de uma origem só: trocar a origem substitui a anterior. A conferência só roda quando a automação ou o `ativo` mudam, então configuração antiga não trava edições que não a tocam.

### Régua D+0, D+3 e D+7 e gatilho por data do cliente (S3-D01 a S3-D03)

- **Régua:** um atalho da tela de Automações cria três gatilhos "ganho" (D+0, D+3 e D+7), todos desligados. O motor não tem tipo novo: cada passo é um gatilho por tempo comum.
- **Resposta do cliente cancela:** qualquer mensagem do cliente descarta os passos pendentes (agendados ou aguardando aprovação) criados antes dela, inclusive os do pós-venda (`descartada: cliente_respondeu`). Na hora de sair ou de ser aprovado, o passo confere de novo e é pulado se o cliente respondeu (`pulada: cliente_respondeu`). Gatilho de entrada na etapa não é passo de régua e não entra.
- **Horário de atendimento:** envio por tempo que vence fora do horário volta a agendado para a próxima abertura; nada é descartado por horário. Sem horário cadastrado, sai a qualquer hora.
- **Gatilho por data (`data_do_campo`):** dispara por uma data do cliente (próximo follow-up, data de conversão ou campo personalizado do tipo data), `antes` ou `depois`, com espera de 0 a 365 dias. A varredura começa às 9 h no fuso da empresa e compara a data de calendário, sem repetição anual. Cada pessoa sai uma vez por campo e data. Se a data mudar antes do envio, o passo é pulado (`data_mudou`). Um dia em que o worker ficou parado perde as datas daquele dia.
- Gatilhos novos nascem **desligados**.

Contrato em `docs/bot/contratos.md` (C15 v3).

### Oportunidade criada pelo Assistente

O dono escolhe, por ação do bot, o pipeline e a etapa onde o Assistente cria a oportunidade. Se a pessoa já tem oportunidade aberta naquele pipeline, o Assistente atualiza essa em vez de criar outra (segunda venda): preenche título e valor vazios e só avança a etapa, nunca recua. Pipeline apagado ou etapa apagada desfazem a escolha; desativados a suspendem. Detalhes em [crm-assistente.md](crm-assistente.md) (S1-B07).

### Visibilidade por pipeline

O dono decide quais pipelines o OPERADOR enxerga; DONO e MASTER veem tudo. Vale em todo o CRM: quadro, tabela, ficha, busca, totais e forecast.

- A pessoa aparece para o operador se tiver ao menos uma oportunidade visível, ou nenhuma. Só com oportunidades ocultas, dá 404.
- Se a principal estiver oculta, os campos comerciais saem vazios. Editar campo comercial pela pessoa nesse caso dá 409; o contato continua editável.
- Ocultar o pipeline padrão faz o que o operador cria nele sumir para ele, se a pessoa não tiver outra oportunidade visível.

### Eventos para o tempo real

Toda mudança grava um evento no mesmo instante da mudança (outbox `crm_event`), só com ids e chaves de status, sem dado pessoal. Quem consome é o [quadro comercial](crm-quadro-comercial.md), pelo consumidor `quadro` de `#core/eventos`, com cursor próprio. A limpeza diária apaga eventos com mais de 7 dias já lidos por todos os consumidores que retêm eventos.

| Entidade   | Eventos                                                                                                                                     |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Deal       | `deal.created`, `updated`, `status_changed`, `won`, `lost`, `reopened`, `archived`, `unarchived`, `deleted`, `restored`, `pipeline_changed` |
| Pessoa     | `person.updated`, `archived`, `unarchived`, `merged`, `anonymized`                                                                          |
| Formulário | `form.link_created`, `link_revoked`, `submitted` (ver [Formulários](crm-formularios.md)), confirmados sem aviso pelo despacho do quadro     |

## Estado

| Feature                           | Back   | Front            | Flag                     | Origem   |
| --------------------------------- | ------ | ---------------- | ------------------------ | -------- |
| Oportunidades da pessoa           | pronto | handoff entregue | sempre ligado            | M2.5     |
| Oportunidade principal            | pronto | handoff entregue | sempre ligado            | M2.5     |
| Ciclo de vida e colunas do ciclo  | pronto | handoff entregue | sempre ligado            | FC4      |
| Pipelines (CRUD e limite)         | pronto | handoff entregue | sempre ligado            | M2.5     |
| Status e categorias por pipeline  | pronto | handoff entregue | sempre ligado            | M2.5     |
| Mudar status, ganhar, perder      | pronto | handoff entregue | sempre ligado            | M2.5     |
| Motivo da perda ligado por padrão | pronto | handoff entregue | `crm.regras` (a regra)   | P0       |
| Atendimento automático            | pronto | handoff entregue | sempre ligado            | M2.5     |
| Visibilidade por pipeline         | pronto | handoff entregue | sempre ligado            | M3       |
| Eventos (outbox)                  | pronto | não se aplica    | sempre ligado            | M2.5, M5 |
| Mover negócios para outra etapa   | pronto | a fazer (T10)    | sempre ligado            | S2-009   |
| Mover negócio para outro funil    | pronto | pronto (card)    | sempre ligado            | S2-015   |
| Lista de oportunidades (Negócios) | pronto | pronto           | sempre ligado            | S2-012   |
| Duplicar funil                    | pronto | a fazer          | sempre ligado            | S2-018   |
| Etapa Entrada por funil           | pronto | a fazer          | sempre ligado            | S2-016   |
| Dias e probabilidade num service  | pronto | editor de funil  | `crm.inatividade` (dias) | S2-010   |

## Regras e limites

**Pipelines**

- O limite de funis vem da configuração do tenant (`crm.funis.limite`, padrão 5, Vendas e Pós-venda e desativados incluídos) e muda sem deploy. A trava em corrida continua: dois pedidos simultâneos não passam juntos da última vaga. A mensagem de limite diz o número lido e que o plano permite mudar.
- Criar funil aceita `{ nome, modeloId }` (modelo da chave `crm.funis.modelos`) ou, por compatibilidade, `{ nome, tipo }`; os dois juntos ou nenhum dão 400, e `modeloId` desconhecido dá 400 listando os modelos existentes. Pelo modelo, o funil nasce com as etapas na ordem do modelo, com cor, categoria, probabilidade (ganho 100, perdido 0) e dias para esfriar (só etapa aberta); o `tipo` vem do modelo. A chave de cada etapa é o nome sem acento e nunca repete uma chave já usada em qualquer funil do tenant (vira `novo_2`, `ganho_2`...), para não herdar regra de campo obrigatório de outro funil.
- Só DONO e MASTER criam, editam e excluem pipelines e status. Todos os papéis leem (a ficha precisa deles).
- Cada pipeline tem de manter ao menos um status ativo nas categorias aberto, ganho e perdido (regra das listas, valendo por pipeline). Status com oportunidades não muda de categoria até elas serem movidas.
- Automação só existe em pipeline do tipo Atendimento. Para ligá-la: origem de Vendas ativa, status inicial aberto e ativo, e, com usuário fixo, um usuário ativo.

**Oportunidade**

- Valor entre zero e 999.999.999.999,99.
- Probabilidade própria: inteiro de 0 a 100. Vazia significa "usar a do status".
- A data de conversão só vale para oportunidade ganha; limpá-la não apaga o ganho (isso é reabrir).
- Concorrência por `expectedUpdatedAt`, sem coluna de versão. Obrigatório na edição, opcional no mover.
- Arquivar, desarquivar, excluir e restaurar valem para qualquer papel que veja a oportunidade (não há restrição por papel).

**Ciclo de vida**

- Calculado na leitura: o ciclo gravado na pessoa (`lifecycle_stage`) existe, mas as colunas da tabela não o usam, porque com pipeline oculto ele revelaria uma venda escondida.
- Os rótulos do ciclo são fixos no código.

**Motivo da perda**

- Decisão do dono (P0): ligado de fábrica, inclusive nos negócios que já existiam.

## Fica de fora

| Item                                                               | Motivo                                                                | Quando volta           |
| ------------------------------------------------------------------ | --------------------------------------------------------------------- | ---------------------- |
| Segunda venda (D6): juntar ao card de pós-venda ou criar outro     | Depende de decisão de produto                                         | Depois do M5, sem data |
| Export de oportunidades                                            | A lista existe (S2-012); só falta exportar                            | Sem marco              |
| Campos personalizados na oportunidade (`custom_fields`, `entity`)  | Os campos personalizados são da pessoa                                | Sem marco              |
| Campo por pipeline                                                 | O conjunto de campos é único para o CRM                               | Sem marco              |
| Rótulos do ciclo de vida configuráveis                             | Fixos no código                                                       | Sem marco              |
| Ordenar pelas colunas do ciclo                                     | Só filtro                                                             | Sem marco              |
| Colunas do ciclo nos cards do quadro e no export                   | Só existem na tabela de leads                                         | Sem marco              |
| Evento `person.lifecycle_changed`                                  | Não foi preciso: as colunas são calculadas na leitura                 | Sem marco              |
| Contadores guardados na pessoa                                     | Substituídos pelo cálculo na leitura                                  | Sem marco              |
| Restrição por papel de arquivar e excluir                          | Hoje qualquer papel faz                                               | Sem marco              |
| D4 em `POST /crm/leads/duplicados` e no resumo diário de esfriando | Limitação assumida: o resumo conta também pipeline que o papel não vê | Sem marco              |

## Ideias de expansão e refinamento

> Sugestões para decidir, não decisões.

| Ideia                                                  | Valor para o cliente                                        | Depende de                         | Esforço (P/M/G) |
| ------------------------------------------------------ | ----------------------------------------------------------- | ---------------------------------- | --------------- |
| Segunda venda: avisar "nova venda: juntar ou separar?" | Evita card duplicado de pós-venda na recompra               | Decisão do dono sobre o fluxo      | M               |
| Lista e export de oportunidades                        | Relatório de vendas sem passar pela pessoa                  | Nada técnico                       | M               |
| Ordenar a tabela pelas colunas do ciclo                | Achar "cliente mais antigo" ou "última compra mais recente" | Índice ou cálculo em ordem         | M               |
| Colunas do ciclo no card e no export                   | Mesma visão na tabela, no quadro e na planilha              | Nada técnico                       | P               |
| Rótulos do ciclo editáveis                             | Vocabulário do negócio ("Paciente", "Aluno")                | Lista configurável                 | P               |
| Campos próprios por pipeline                           | Atendimento pede dados que a venda não pede                 | Modelo de campos por entidade      | G               |
| Subir o limite de 5 pipelines                          | Negócios com mais de duas esteiras                          | Teste de carga do quadro           | P               |
| D4 também nos duplicados e no resumo de esfriando      | Sem vazar pessoa de pipeline oculto                         | Ajuste de consulta                 | P               |
| Restringir arquivar e excluir por papel                | Operador não esconde negócio por engano                     | Decisão do dono sobre quais papéis | P               |

## Mapa técnico

**Rotas**

| Método e caminho                                                                                            | Uso                                                                 |
| ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `GET`, `POST /crm/leads/:id/oportunidades`                                                                  | Listar (`?situacao=lixeira`) e criar                                |
| `GET /crm/oportunidades`                                                                                    | Lista paginada de Negócios (S2-012)                                 |
| `GET /crm/oportunidades/:id`                                                                                | Painel do negócio: oportunidade, pessoa, tarefa, histórico (S2-013) |
| `PUT /crm/oportunidades/:id`                                                                                | Editar dados                                                        |
| `PATCH /crm/oportunidades/:id/status`                                                                       | Mudar status, ganhar, perder, reabrir                               |
| `POST /crm/oportunidades/:id/arquivar`, `desarquivar`, `excluir`, `restaurar`                               | Situação                                                            |
| `POST /crm/oportunidades/:id/mover-funil`                                                                   | Mover para outro funil, já na etapa escolhida (S2-015)              |
| `GET`, `POST /crm/configuracoes/pipelines`                                                                  | Listar e criar pipelines                                            |
| `GET /crm/configuracoes/pipelines/modelos`                                                                  | Limite, funis usados e modelos de funil (todos os papéis leem)      |
| `PUT`, `DELETE /crm/configuracoes/pipelines/:id`                                                            | Editar (nome, ativo, visibilidade, automação) e excluir             |
| `POST /crm/configuracoes/pipelines/:id/status`, `PUT .../status/ordem`, `PUT`, `DELETE .../status/:opcaoId` | Status do pipeline                                                  |
| `POST /crm/configuracoes/pipelines/:id/status/:opcaoId/mover-negocios`                                      | Mover os negócios ativos da etapa para outra                        |

Contrato do mover (`mover-negocios.service.js`): corpo `{ destinoOpcaoId, campos?: { motivoPerda } }`; resposta `{ movidos, ignorados, falhas: [{ oportunidadeId, motivo, codigo, campos? }] }`, em que `ignorados` são os arquivados e na lixeira da etapa. Funil ou etapa de origem inexistente é 404; destino de outro funil, desativado ou igual à origem, ou perdido sem motivo, é 400.

Contrato do mover para outro funil (`moverOportunidadeParaOutroFunil` em `oportunidades.service.js`): corpo `{ pipelineId, status, motivoPerda?, probabilidadeFechamento?, expectedUpdatedAt? }` (`status` é a chave da etapa no funil de destino); resposta é a oportunidade, como no `PATCH .../status`, mais `pipelineAnteriorId` e `avisos`. Erros: 404 negócio ou funil inexistente (inclusive de outro tenant) e negócio na lixeira; 403 funil oculto para o papel; 400 funil desativado, o mesmo funil, etapa inválida ou `CAMPOS_OBRIGATORIOS`; 409 versão antiga (`details.atual`), negócio arquivado ou pessoa anonimizada.

Contrato dos modelos: `GET /crm/configuracoes/pipelines/modelos` responde `{ limite, usados, modelos: [{ id, nome, efeito, tipo, etapas: [{ nome, cor, categoria, probabilidade, diasParaEsfriar }] }] }`; `usados` conta todos os funis do tenant.

Contrato da lista (`lista-oportunidades.service.js`): query `pipelineId`, `etapa`, `categoria`, `responsavelId`, `busca`, `situacao`, `ordem`, `direcao`, `pagina`, `tamanho` (schema em `schemas/lista-oportunidades.schema.js`); resposta `{ itens, total, pagina, tamanho }`. Erros: 400 parâmetro inválido ou ordem por campo que o papel não vê; 404 funil inexistente, de outra empresa ou oculto para o papel; 403 arquivadas e lixeira sem `crm.arquivo`.

Contratos (corpos e respostas) vivem no código: `controllers/oportunidades.controller.js`, `controllers/pipelines.controller.js` e os schemas Zod em `schemas/oportunidades.schema.js` e `schemas/pipelines.schema.js`.

**Tabelas** (schema `modulo_crm`): `crm_pipeline` (migrations 0036 e 0040), `crm_deal` (0037), `crm_event` (0037), `crm_option` com `kind = 'status'` e `pipeline_id` (0038), `leads.principal_deal_id` e `leads.lifecycle_stage` (0037). O modelo comercial antigo foi apagado na 0039.

**Flags**: nenhuma própria. O motivo da perda depende de `crm.regras`.

**Services centrais**: `oportunidades.service.js` (única porta de escrita), `oportunidade-transicao.service.js` (regras puras de status), `pipelines.service.js`, `etapa-parametros.service.js` (única escrita de dias e probabilidade da etapa, S2-010), `visibilidade-pipeline.service.js` (D4), `lista-oportunidades.service.js` (lista de Negócios, S2-012; adapter `crm-oportunidades-lista.repository.js` sobre `FONTE_CARDS`). Adapters: `crm-oportunidades.repository.js` (transação com oportunidade, pessoa, histórico e outbox; recalcula principal e ciclo), `crm-lead-read-model.js` e `crm-lead-ciclo.sql.js`.

**Como a leitura do lead usa a principal** (regras de `crm-lead-read-model.js`, `FONTE_LEADS`):

- O contato vem de `leads`. O contexto comercial vem só da oportunidade principal (`leads.principal_deal_id`), com os nomes que a API sempre usou.
- Mapa dos campos: `valor` = `amount`; `status` = `status`; `funil_estagio_id` e `estagio_nome` = id e rótulo da opção de status do pipeline da oportunidade; `data_conversao` = `won_at`; `probabilidade_fechamento` = `probability_override`; `data_prevista_fechamento` = `expected_close_date`; `motivo_perda` = `lost_reason`.
- Sem principal, tudo isso é nulo. A leitura não escolhe uma oportunidade arbitrária nem soma valores de negócios diferentes.
- Lead na lixeira continua mostrando a principal, que foi para a lixeira junto com ele (o join não filtra `deleted_at`).
- Os joins exigem o mesmo tenant, o vínculo ao contato e o mesmo pipeline para resolver o status (a mesma chave pode existir em quadros diferentes).
- Contagem, paginação e filtros usam a mesma fonte; a lista segue a data de criação, e o id desempata para estabilizar páginas.
- Com pipeline oculto para o papel (D4), `fonteLeadsVisivel(ocultos)` devolve os campos comerciais nulos já na leitura, e `condicaoPessoaVisivel` decide se a pessoa aparece.
- A inatividade (lead esfriando) resolve o status levando em conta o pipeline, e os dias são configurados por pipeline (`?pipelineId=`; ver [qualidade e produtividade](crm-qualidade-e-produtividade.md)). Pipeline novo nasce com dias sugeridos nos status em aberto.
- Listas de status e de motivos de perda contam usos em todas as oportunidades do tenant, inclusive as não principais, arquivadas e na lixeira, para proteger contra excluir opção em uso. Só o `usos` da listagem de pipelines separa as ativas (`contarOportunidadesPorEtapa`).
- Toda escrita comercial passa pelo service único de oportunidade, inclusive a que chega por `/crm/leads`. Campos comerciais não voltam a ser colunas do contato.
- No quadro e no forecast a leitura é diferente de propósito: lê a própria oportunidade, não a principal.

Operação: `pnpm crm:reconcile` cria Vendas e Pós-venda, o campo Valor e demais itens de base, e precisa rodar no deploy. Ver [Quadro comercial](crm-quadro-comercial.md) para o que consome os eventos, e [Forecast](crm-forecast.md) para probabilidade.
