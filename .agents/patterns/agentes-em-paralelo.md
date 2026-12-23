# Agentes em paralelo

## Regras

- Use o máximo de agentes que a tarefa permitir; o limite é a independência das partes, não um número.
- Divida por área, por camada ou por etapa que não depende da anterior; testes e docs andam junto com o código.
- Cada arquivo tem um dono por vez.
- Arquivo comum (`package.json`, `src/api/modules.js`, `index.js` do módulo, `src/shared`, `.agents/`) fica com um só agente ou com quem coordena.
- Migration é de um só agente por rodada.
- Rode sozinho: mover pastas, atualizar dependências, formatar em massa.
- Cada agente usa porta, build e banco de teste próprios e encerra só o que iniciou.
- Agente não faz commit nem push, não lê `.env` e não acessa banco ou serviço real.
- Comando pesado (lint, testes, build) usa o limite de memória do [CLAUDE.md](../../CLAUDE.md).

Modelo, na dúvida o mais capaz:

- Haiku: busca, inventário, conferência de texto, ajuste mecânico.
- Sonnet: implementação comum, testes, correções, documentação.
- Opus: arquitetura, segurança, multi-tenant, concorrência, migrations, revisão final.

## Exemplar

- O pedido traz: objetivo, arquivos do agente, o que não tocar, o que ler em `.agents/`, checagens exigidas e formato do relatório.

## Armadilhas

- Relatório não é prova: quem coordena lê o diff e roda a validação do conjunto.

## Validar

- `git status` só mostra arquivos esperados, e a validação padrão passa com tudo junto.
