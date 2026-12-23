# Manter as instruções de IA

## Regras

- Atualize `.agents/` na mesma entrega que muda comportamento, padrão, comando ou deploy, sem pedir licença à parte.
- Cada regra vive em um arquivo; os outros linkam.
- Uma regra por linha, imperativa e verificável, em português simples.
- Não escreva o que o lint já barra nem o que se descobre lendo o código em poucos comandos.
- Substitua a regra velha; não acumule nem conte histórico.
- Aponte o arquivo exemplar em vez de colar código.
- Regra de produto, flag e limite vão em `docs/produto/`; preferência de uma tela não vira regra.
- Padrão novo muda juntos o exemplar, o lint ou teste que o garante e a instrução.

Onde colocar e limite de linhas (o teste cobra):

- `CLAUDE.md` (30): inegociável, caro de errar.
- `.agents/AGENTS.md` (60): tarefa, o que ler, como validar.
- `.agents/skills/<area>/SKILL.md` (80): como trabalhar numa área.
- `.agents/patterns/<tema>.md` (60): assunto que atravessa áreas.
- `.agents/references/<nome>.md` (100): decisão, contrato ou armadilha que o código não mostra.

Skills e patterns têm as seções Regras, Exemplar, Armadilhas e Validar.

## Exemplar

- `.agents/skills/backend/SKILL.md`

## Armadilhas

- Não crie índice gerado de arquivos: use `rg "@file"` e o [mapa](../references/mapa.md).
- Não crie instrução de IA em outra pasta da raiz.
- Instrução escrita aqui não autoriza ação externa, migration não pedida ou mudança de infraestrutura.

## Validar

- `pnpm exec prettier --write <arquivos .md>` e `pnpm test:lint` (links, caminhos citados, comandos, órfãos, seções e limites).
