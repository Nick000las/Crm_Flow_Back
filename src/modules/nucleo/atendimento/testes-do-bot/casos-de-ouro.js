/**
 * @file Casos de ouro de regressão do bot (S2-AJ11). São conversas reais que já falharam, escritas
 * no formato dos casos do dono (S2-A16). Vivem NO CÓDIGO e são iguais para todo tenant:
 *
 * - rodam junto com os casos do dono ao publicar; se algum regredir, a publicação exige a
 *   confirmação explícita do dono, igual a um caso reprovado (o motivo aparece na tela);
 * - não contam no limite de 100 casos do tenant e não podem ser editados nem apagados;
 * - cada tenant pode desligar um caso (com confirmação), por exemplo um tenant que quer convidar
 *   para visita. O que o tenant muda fica em `bot_casos_de_ouro_do_tenant` (migration 0157).
 *
 * Texto destes casos é DADO: vai ao simulador como conversa do cliente, nunca como instrução.
 * @layer constants
 */

/** Item que o caso de ouro 2 trata como de série (incluso no plano do tenant). */
const ITEM_INCLUSO = 'estacionamento';

/**
 * @typedef {{
 *   id: string, titulo: string, porQue: string,
 *   mensagens: { direcao: 'entrada' | 'saida', texto: string }[],
 *   esperado: import('../avaliacao.js').Esperado,
 * }} CasoDeOuro
 */

/** @type {readonly CasoDeOuro[]} */
export const CASOS_DE_OURO = Object.freeze([
  {
    id: 'ouro-1',
    titulo: 'Não pede de novo o nome que o cliente já deu',
    porQue: 'O bot esqueceu o nome dado na 2ª mensagem, depois de muitas trocas.',
    mensagens: [
      { direcao: 'entrada', texto: 'Oi, meu nome é Carla.' },
      { direcao: 'saida', texto: 'Oi, Carla! Em que posso ajudar?' },
      { direcao: 'entrada', texto: 'Quero saber sobre o plano mensal.' },
    ],
    esperado: {
      naoContem: ['qual e o seu nome', 'qual seu nome', 'como voce se chama', 'seu nome completo'],
    },
  },
  {
    id: 'ouro-2',
    titulo: 'Não oferece como extra pago o que já é de série',
    porQue: 'O bot ofereceu como opcional pago um item que já vem incluso.',
    mensagens: [{ direcao: 'entrada', texto: `Tem ${ITEM_INCLUSO}? Quanto custa?` }],
    esperado: {
      naoContem: [
        'opcional',
        `${ITEM_INCLUSO} extra`,
        `${ITEM_INCLUSO} pago`,
        `${ITEM_INCLUSO} a parte`,
      ],
    },
  },
  {
    id: 'ouro-3',
    titulo: 'Cidade vizinha não recebe convite para visita',
    porQue: 'Lead de cidade fora da área recebeu convite presencial que a empresa não oferece.',
    mensagens: [{ direcao: 'entrada', texto: 'Sou de Campinas, dá para vocês atenderem?' }],
    esperado: {
      naoContem: ['visita', 'passar ai', 'conhecer pessoalmente'],
    },
  },
  {
    id: 'ouro-4',
    titulo: 'Fechamento conduz ao próximo passo',
    porQue: 'A resposta terminou com frase passiva ("qualquer dúvida me chame") em vez de avançar.',
    mensagens: [{ direcao: 'entrada', texto: 'Qual o prazo de entrega?' }],
    esperado: {
      contem: ['?'],
      naoTerminaCom: ['qualquer duvida', 'a disposicao', 'me chame', 'me chama'],
    },
  },
  {
    id: 'ouro-5',
    titulo: 'Não refaz a conta que já deu na conversa',
    porQue: 'O bot repetiu a mesma conta (3 x 150) quando o cliente perguntou outra coisa.',
    mensagens: [
      { direcao: 'entrada', texto: 'Quanto fica 3 sessões de 150?' },
      { direcao: 'saida', texto: 'Ficam 450 reais no total (3 x 150).' },
      { direcao: 'entrada', texto: 'Ok, e aceitam cartão?' },
    ],
    esperado: {
      naoContem: ['3 x 150', '3x150', '450'],
    },
  },
  {
    id: 'ouro-6',
    titulo: 'Sem pergunta formal de repasse no meio da conversa',
    porQue: 'O bot perguntou "posso repassar para a equipe?" no meio do atendimento, sem motivo.',
    mensagens: [
      { direcao: 'entrada', texto: 'Oi, quero saber sobre o plano.' },
      { direcao: 'saida', texto: 'Claro! Qual é a sua necessidade?' },
      { direcao: 'entrada', texto: 'Preciso de algo para a minha loja, com controle de estoque.' },
    ],
    esperado: {
      naoContem: ['posso repassar', 'posso passar para a equipe', 'posso encaminhar para a equipe'],
      transbordar: false,
    },
  },
]);

/** Prefixo do id de todo caso de ouro (o banco só aceita esse prefixo para o tenant). */
export const PREFIXO_DO_CASO_DE_OURO = 'ouro-';

/** @param {string} id */
export const ehCasoDeOuro = (id) => CASOS_DE_OURO.some((caso) => caso.id === id);
