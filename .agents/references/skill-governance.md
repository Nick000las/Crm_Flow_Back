# Referência: Governança e Evolução das Skills por IAs

## Organização dos arquivos de IA

- Centralize instruções, skills, regras e referências de agentes em `.agents/` na raiz do projeto (pasta que contém `package.json`).
- O ponto de entrada único é [.agents/AGENTS.md](../AGENTS.md). Não mantenha arquivos de instrução de IA na raiz do repositório nem crie pastas duplicadas por ferramenta.
- Use `.agents/skills/<nome>/SKILL.md` para fluxos e domínios coesos, e `.agents/references/<nome>.md` para checklists técnicos profundos.
- Documentação de produto (`docs/produto/`), contratos (`MODULE_CONTRACT.md`) e código executável continuam em seus diretórios próprios — **nunca duplique** regras de negócio ou contratos de rota dentro de skills; apenas linke para a fonte de verdade.

## Quando e como evoluir uma skill

- Regra do dono: skills e padrões acompanham o código. Toda mudança de comportamento, padrão, comando ou deploy atualiza `.agents/` na mesma entrega.
- As skills são documentos versionados e evolutivos. Quando o usuário definir um padrão novo ou um padrão reutilizável for incorporado ao código, atualize o código de referência, o enforcement (ESLint/testes) e a skill correspondente **na mesma tarefa**, sem pedir autorização separada apenas para manter a documentação.
- Diferencie requisitos de produto (vão em `docs/produto/`), regras de arquitetura/engenharia (vão na skill ou reference) e preferências pontuais de uma tela (não viram regra global).
- **Substitua, não acumule**: ao atualizar um padrão, remova ou corrija orientações antigas que conflitem com o novo padrão.
- **Descreva o estado atual, não histórico**: evite transformar skills em changelog de migrations (`0010`, `0031`, `0050`). Registre apenas a invariante vigente.
- **Não repita o que o ESLint já impõe**: se uma regra já é garantida por `eslint.rules.js` ou `tooling/eslint/`, cite o comando (`pnpm lint:fix` / `pnpm check`) em vez de duplicar a lista em prosa.

## Orçamento de tamanho e higiene

- `.agents/AGENTS.md`: manter enxuto (< 100 linhas), funcionando como índice e roteador.
- Cada `SKILL.md`: manter focado (idealmente 80–160 linhas). Se crescer além disso, extraia detalhes para `.agents/references/` ou crie uma nova skill apenas se houver um domínio/fluxo claramente distinto.
- Todo `SKILL.md` deve ter `name` e `description` no frontmatter com gatilhos claros ("Usar quando..." / "Não usar para...") e links relativos válidos.
- Ao criar, mover ou renomear uma skill ou referência, atualize a tabela de roteamento em [.agents/AGENTS.md](../AGENTS.md).
- Antes de concluir: confira links relativos, formate os Markdown alterados (`pnpm exec prettier --write <arquivos>`) e informe no resumo final quais padrões foram criados ou atualizados.

Editar skills ou referências nunca concede autorização para ações externas, migrations não solicitadas ou mudanças de infraestrutura fora da tarefa do usuário.
