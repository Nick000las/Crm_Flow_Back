# Trabalho com agentes em paralelo

Regra do projeto: use **o máximo de agentes que a tarefa permitir** para acelerar, sem perder
qualidade. O limite é a independência entre as partes, não um número fixo.

## Quando e como dividir

- Divida por área ou módulo, por camada (back, front, testes, documentação) ou por etapa que não
  depende da anterior. Revisão, testes e documentação costumam rodar junto com a implementação.
- Cada arquivo tem **um dono** por vez. Arquivos compartilhados (componentes de UI, shell, estilos
  globais, `package.json`, `.agents/`) ficam com um só agente, ou com quem coordena.
- Migration é criada por **um único agente** por rodada, para não repetir a numeração.
- Não paralelize o que se atrapalha: mover ou renomear pastas, atualizar dependências e formatação
  em massa rodam sozinhos.
- Cada agente usa porta, build e banco de teste próprios, e encerra só o que iniciou.

## Qual modelo usar

| Modelo | Use para                                                                       |
| ------ | ------------------------------------------------------------------------------ |
| Haiku  | Buscas, inventários, conferência de textos, ajustes mecânicos e repetitivos    |
| Sonnet | Implementação comum, telas, testes, correções e documentação                   |
| Opus   | Arquitetura, segurança, multi-tenant, concorrência, migrations e revisão final |

Na dúvida entre dois, use o mais capaz.

## Qualidade

- O pedido a cada agente traz o objetivo, os arquivos que são dele, o que não tocar, as checagens
  exigidas e o formato do relatório.
- Agente não faz commit nem push; não lê `.env` nem acessa banco ou serviços reais.
- Quem coordena **não aceita o relatório como prova**: confere o diff, roda lint, testes e build do
  conjunto e, em mudança visual, olha os prints antes do commit.
- Depois de uma rodada paralela, regenere os índices de `.agents/`.
