/**
 * @file Constantes do módulo CRM, separadas por assunto — este arquivo só reexporta, pra todo
 * `import ...
 */
/**
 * Constantes do módulo CRM, separadas por assunto — este arquivo só
 * reexporta, pra todo `import ... from '../constants.js'` seguir valendo:
 *
 * - `constants/campos.js`: tipos, camadas, campos do sistema, contextos de
 *   visibilidade, valores fechados e operadores de filtro;
 * - `constants/listas.js`: listas configuráveis (status, origem, motivo de
 *   perda, tipo de atividade, tag) e os padrões semeados;
 * - `constants/layout.js`: layout do lead (identificador, destaques, seções);
 * - `constants/lista-oportunidades.js`: lista de oportunidades (situações, ordens, tamanhos);
 * - `constants/planilha.js`: importação e exportação;
 * - `constants/arquivo.js`: arquivo, lixeira e a purga agendada;
 * - `constants/historico.js`: atividades e eventos do lead;
 * - `constants/duplicidade.js`: regras de duplicidade e mesclagem;
 * - `constants/regras.js`: obrigatoriedade por status e condicional;
 * - `constants/inatividade.js`: lead esfriando e o resumo diário;
 * - `constants/acesso.js`: papéis de gestão e feature flags;
 * - `constants/cnpj.js`: enriquecimento por CNPJ (fila, cache, mapeamento);
 * - `constants/distribuicao.js`: distribuição automática (regras, rodízio);
 * - `constants/permissoes.js`: permissão por campo (acessos, papéis);
 * - `constants/score.js`: pontuação de leads (faixas padrão, limites);
 * - `constants/pontuacao-conversa.js`: pontuação do lead pela conversa (S2-E06);
 * - `constants/lgpd.js`: base legal, origem do registro e anonimização;
 * - `constants/formularios.js`: campos elegíveis, política de escrita e limites;
 * - `constants/forecast.js`: o que o forecast precisa e os limites dele;
 * - `constants/acoes.js`: permissões por ação e o ator BOT (C2);
 * - `constants/api-publica.js`: a API pública para o atendimento (C3, C7);
 * - `constants/catalogo.js`: limites do catálogo de produtos e serviços (CAT-01);
 * - `constants/destino-oportunidade.js`: destino da oportunidade do Assistente e segunda venda (S1-B07);
 * - `constants/orcamentos.js`: orçamentos do negócio, teto de desconto e eventos (S2-D02).
 */
export * from './constants/acesso.js';
export * from './constants/acoes.js';
export * from './constants/api-publica.js';
export * from './constants/arquivo.js';
export * from './constants/campos.js';
export * from './constants/catalogo.js';
export * from './constants/cnpj.js';
export * from './constants/destino-oportunidade.js';
export * from './constants/distribuicao.js';
export * from './constants/duplicidade.js';
export * from './constants/ferramentas-do-bot.js';
export * from './constants/forecast.js';
export * from './constants/formularios.js';
export * from './constants/funis-modelos.js';
export * from './constants/historico.js';
export * from './constants/inatividade.js';
export * from './constants/layout.js';
export * from './constants/lgpd.js';
export * from './constants/lista-oportunidades.js';
export * from './constants/listas.js';
export * from './constants/oportunidades.js';
export * from './constants/orcamentos.js';
export * from './constants/permissoes.js';
export * from './constants/pipelines.js';
export * from './constants/planilha.js';
export * from './constants/pontuacao-conversa.js';
export * from './constants/regras.js';
export * from './constants/score.js';
