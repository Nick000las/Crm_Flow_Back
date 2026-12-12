/**
 * @file Modelos de rotina prontos (S2-A11, VEN-03 e VEN-07): "Recomendar produto" e "Responder
 * objeções". São DADOS, não código de execução: o dono os aplica no assistente de rotina ("Usar
 * este exemplo"), que só preenche o formulário; nada é gravado nem ligado até ele salvar e ativar.
 * Depois de aplicado, o texto é do tenant, como qualquer rotina (dado de referência, nunca
 * instrução de sistema: as regras de segurança e os textos fixos do prompt valem por cima).
 *
 * Regras dos modelos: nenhum é de fechamento (não movem negócio nem fecham venda); as ferramentas
 * sugeridas são só do catálogo do motor (C13) e sempre `sombra` (pedem a aprovação do dono); nada
 * amplia permissão.
 */
import { NOME_DA_FERRAMENTA_ETIQUETAR } from '#modules/nucleo/atendimento/ferramentas/etiquetar.ferramenta.js';

import { AO_TERMINAR, AUTONOMIAS_NA_ROTINA } from './constants.js';

/**
 * @typedef {{
 *   chave: string, titulo: string, quandoUsar: string, passos: string,
 *   quandoTermina: string, aoTerminar: string,
 *   ferramentas: { nome: string, autonomia: string }[],
 *   explicacao: string, ajustes: string[],
 * }} ModeloDeRotina
 */

/** Ferramenta que só marca a conversa: segura, e mesmo assim pede aprovação no exemplo. */
const ETIQUETAR_COM_APROVACAO = Object.freeze({
  nome: NOME_DA_FERRAMENTA_ETIQUETAR,
  autonomia: AUTONOMIAS_NA_ROTINA.SOMBRA,
});

/** @type {readonly ModeloDeRotina[]} */
export const MODELOS_DE_ROTINA = Object.freeze([
  Object.freeze({
    chave: 'recomendar_produto',
    titulo: 'Recomendar produto',
    quandoUsar:
      'quando o cliente pedir uma indicação, não souber qual produto ou serviço escolher ou descrever o que precisa',
    passos: [
      '1. Cumprimente e pergunte, em uma pergunta só, qual é a necessidade do cliente (o que ele quer resolver e para quando).',
      '2. Se faltar algo importante para indicar, faça mais uma pergunta curta, nunca mais de uma por mensagem. Exemplos: orçamento aproximado, uso principal, preferência.',
      '3. Recomende de um a três produtos ou serviços do catálogo da empresa que combinem com o que o cliente contou. Diga em uma frase por que cada um serve para ele.',
      '4. Use só o que estiver no catálogo e na base de conhecimento. Se não houver opção adequada, diga com honestidade e ofereça falar com a equipe. Nunca invente produto, preço ou prazo.',
      '5. Pergunte se o cliente quer saber mais de alguma opção, ver preços ou falar com a equipe.',
    ].join('\n'),
    quandoTermina:
      'quando o cliente escolher uma opção, pedir para falar com a equipe ou disser que não quer mais indicação',
    aoTerminar: AO_TERMINAR.VOLTAR_AO_FLUXO,
    ferramentas: [ETIQUETAR_COM_APROVACAO],
    explicacao:
      'O bot descobre a necessidade do cliente com perguntas curtas e indica de um a três produtos do seu catálogo, explicando por que cada um serve. Ele não fecha venda, não promete preço nem prazo fora do catálogo e, se nada servir, oferece a equipe. A etiqueta fica como sugestão: você aprova antes de ela valer.',
    ajustes: [
      'Cadastre seus produtos e serviços no catálogo: é deles que o bot tira as indicações.',
      'Troque as perguntas do passo 2 pelas que você mesmo faz ao cliente (por exemplo, tamanho, prazo ou orçamento).',
      'Confirme se vale para o seu negócio indicar até três opções por vez.',
    ],
  }),
  Object.freeze({
    chave: 'responder_objecoes',
    titulo: 'Responder objeções',
    quandoUsar:
      'quando o cliente disser que está caro, que o prazo é longo, que não confia ou que vai pensar',
    passos: [
      '1. Acolha a dúvida em uma frase, sem discutir e sem pressionar. Mostre que entendeu.',
      '2. Descubra o motivo real com uma pergunta curta. Exemplo: "O que pesou mais para você?".',
      '3. Preço: mostre o valor que o cliente leva, com base no que a empresa informou (benefícios, garantia, formas de pagamento). Nunca dê desconto nem invente condição que não esteja na base.',
      '4. Prazo: diga o prazo real informado pela empresa e o que pode ser feito para adiantar, se a base disser. Sem prazo na base, diga que vai confirmar com a equipe.',
      '5. Confiança: responda com fatos que a empresa informou (tempo de mercado, garantia, avaliações, como funciona). Sem prova na base, ofereça falar com a equipe.',
      '6. "Vou pensar": respeite, ofereça enviar um resumo e combine, com educação, quando voltar a falar. Sem insistir.',
      '7. Se o cliente pedir desconto ou condição especial, ou continuar inseguro, passe para a equipe.',
    ].join('\n'),
    quandoTermina:
      'quando a dúvida do cliente for esclarecida, ele combinar o próximo passo ou pedir para falar com a equipe',
    aoTerminar: AO_TERMINAR.VOLTAR_AO_FLUXO,
    ferramentas: [ETIQUETAR_COM_APROVACAO],
    explicacao:
      'O bot acolhe a objeção do cliente (preço, prazo, confiança ou "vou pensar"), descobre o motivo e responde só com o que a empresa informou. Ele não dá desconto, não inventa prova e, se o cliente pedir condição especial, passa para a equipe. A etiqueta fica como sugestão: você aprova antes de ela valer.',
    ajustes: [
      'Preencha na base de conhecimento o prazo, a garantia, as formas de pagamento e as provas de confiança que você pode citar (tempo de mercado, avaliações).',
      'Ajuste o passo 7 para o que o seu time pode oferecer: o bot nunca dá desconto sozinho.',
      'Se você quer que o bot nunca fale de preço, tire o passo 3.',
    ],
  }),
]);

/**
 * Os modelos como a rota devolve (cópia: quem recebe não altera a lista do código).
 *
 * @returns {ModeloDeRotina[]}
 */
export function listarModelosDeRotina() {
  return MODELOS_DE_ROTINA.map((modelo) => ({
    ...modelo,
    ferramentas: modelo.ferramentas.map((item) => ({ ...item })),
    ajustes: [...modelo.ajustes],
  }));
}
