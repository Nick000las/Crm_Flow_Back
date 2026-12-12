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
import { SEGMENTOS } from '#core/configuracao-tenant/constants.js';
import { NOME_DA_FERRAMENTA_ETIQUETAR } from '#modules/nucleo/atendimento/ferramentas/etiquetar.ferramenta.js';
import { FERRAMENTA_DE_TRANSFERENCIA } from '#modules/nucleo/atendimento/transbordo/constants.js';

import { AO_TERMINAR, AUTONOMIAS_NA_ROTINA } from './constants.js';

/**
 * @typedef {{
 *   chave: string, segmento: string, titulo: string, quandoUsar: string, passos: string,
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

/** Passa a conversa para a equipe: não fecha nada e, no exemplo, pede a aprovação do dono. */
const TRANSFERIR_COM_APROVACAO = Object.freeze({
  nome: FERRAMENTA_DE_TRANSFERENCIA,
  autonomia: AUTONOMIAS_NA_ROTINA.SOMBRA,
});

/** Segmentos dos modelos (S2-A13): os mesmos da configuração por tenant (S2-A18). */
export const SEGMENTOS_DOS_MODELOS = Object.freeze(Object.values(SEGMENTOS));

/** @type {readonly ModeloDeRotina[]} */
export const MODELOS_DE_ROTINA = Object.freeze([
  Object.freeze({
    chave: 'recomendar_produto',
    segmento: SEGMENTOS.GENERICO,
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
    segmento: SEGMENTOS.GENERICO,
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
  Object.freeze({
    chave: 'duvidas_frequentes',
    segmento: SEGMENTOS.GENERICO,
    titulo: 'Tirar dúvidas frequentes',
    quandoUsar:
      'quando o cliente perguntar sobre horário, endereço, formas de pagamento, prazos ou como a empresa funciona',
    passos: [
      '1. Responda a pergunta do cliente em poucas frases, usando só a base de conhecimento da empresa.',
      '2. Se a base não tiver a resposta, diga com honestidade que vai confirmar com a equipe. Nunca invente horário, preço, prazo ou regra.',
      '3. Pergunte se o cliente ficou com mais alguma dúvida.',
      '4. Se o cliente pedir algo que só a equipe resolve (reclamação, exceção, negociação), passe para a equipe.',
    ].join('\n'),
    quandoTermina:
      'quando o cliente disser que a dúvida foi resolvida ou pedir para falar com a equipe',
    aoTerminar: AO_TERMINAR.VOLTAR_AO_FLUXO,
    ferramentas: [],
    explicacao:
      'O bot responde perguntas comuns só com o que está na sua base de conhecimento e, se não souber, diz que vai confirmar com a equipe. Ele não age no CRM, não agenda e não fecha venda: é só informação.',
    ajustes: [
      'Preencha a base de conhecimento com horários, endereço, formas de pagamento e prazos: é dela que o bot responde.',
      'Acrescente as perguntas que mais chegam no seu atendimento.',
    ],
  }),
  Object.freeze({
    chave: 'clinica_primeira_consulta',
    segmento: SEGMENTOS.CLINICA,
    titulo: 'Clínica: primeira consulta',
    quandoUsar:
      'quando uma pessoa nova perguntar sobre consulta, avaliação, valores ou como é o primeiro atendimento na clínica',
    passos: [
      '1. Cumprimente com cuidado e pergunte, em uma pergunta só, o que a pessoa quer tratar ou avaliar.',
      '2. Explique como funciona a primeira consulta (duração, o que levar, valor) usando só o que a clínica informou na base de conhecimento.',
      '3. Pergunte o nome completo e o melhor dia e período para ser atendida. Só registre o que a pessoa disser, sem marcar horário sozinho.',
      '4. Nunca dê diagnóstico, indicação de medicamento nem promessa de resultado. Para qualquer dúvida de saúde, diga que o profissional avalia na consulta.',
      '5. Se faltar informação na base, diga que vai confirmar com a equipe. Nunca invente preço, prazo ou disponibilidade.',
      '6. Ao reunir o nome e a preferência de horário, avise que a equipe vai confirmar o agendamento e passe a conversa para ela.',
    ].join('\n'),
    quandoTermina:
      'quando a pessoa informar o nome e o melhor dia e período, ou pedir para falar com a equipe',
    aoTerminar: AO_TERMINAR.TRANSBORDAR,
    ferramentas: [TRANSFERIR_COM_APROVACAO],
    explicacao:
      'O bot acolhe quem pergunta sobre a primeira consulta, explica como ela funciona com o que a clínica informou, anota o nome e a preferência de horário e passa para a equipe confirmar. Ele não marca horário, não dá orientação de saúde e não promete resultado. A passagem para a equipe fica como sugestão: você aprova antes.',
    ajustes: [
      'Cadastre na base de conhecimento a duração e o valor da primeira consulta e o que a pessoa deve levar.',
      'Troque o passo 3 pelas informações que a sua recepção pede.',
      'O bot nunca agenda sozinho: a equipe confirma o horário.',
    ],
  }),
  Object.freeze({
    chave: 'clinica_cuidados_pos',
    segmento: SEGMENTOS.CLINICA,
    titulo: 'Clínica: cuidados depois do procedimento',
    quandoUsar:
      'quando o paciente perguntar sobre cuidados, retorno ou o que sentir depois de um procedimento já feito',
    passos: [
      '1. Acolha a pergunta e confirme qual procedimento a pessoa fez e há quanto tempo.',
      '2. Repita apenas as orientações de cuidado que a clínica registrou na base de conhecimento para esse procedimento.',
      '3. Se a pessoa relatar dor forte, sangramento, febre, inchaço que piora ou qualquer sinal de alerta, peça para procurar a clínica ou um serviço de urgência agora e passe para a equipe.',
      '4. Nunca dê diagnóstico nem mude a orientação do profissional. Sem orientação na base, diga que vai confirmar com a equipe.',
      '5. Pergunte se o paciente quer falar com a equipe sobre o retorno.',
    ].join('\n'),
    quandoTermina:
      'quando a dúvida for esclarecida, o paciente pedir o retorno ou for passado para a equipe',
    aoTerminar: AO_TERMINAR.VOLTAR_AO_FLUXO,
    ferramentas: [TRANSFERIR_COM_APROVACAO],
    explicacao:
      'O bot repete só as orientações de cuidado que a clínica cadastrou e, diante de qualquer sinal de alerta, manda procurar a clínica e passa para a equipe. Ele não faz diagnóstico nem muda a orientação do profissional. A passagem para a equipe fica como sugestão: você aprova antes.',
    ajustes: [
      'Cadastre na base de conhecimento os cuidados de cada procedimento, escritos pelo profissional.',
      'Liste os sinais de alerta que a sua clínica considera urgentes no passo 3.',
    ],
  }),
  Object.freeze({
    chave: 'tatuagem_orcamento',
    segmento: SEGMENTOS.TATUAGEM,
    titulo: 'Tatuagem: pedido de orçamento',
    quandoUsar:
      'quando o cliente quiser saber o valor de uma tatuagem, descrever uma ideia ou mandar uma referência',
    passos: [
      '1. Pergunte, uma coisa por mensagem: o que o cliente quer tatuar, em que parte do corpo e o tamanho aproximado.',
      '2. Peça uma imagem de referência, se tiver, e pergunte se é a primeira tatuagem ou um retoque.',
      '3. Explique que o valor depende do desenho, do tamanho e do local, e que o tatuador confirma o orçamento. Nunca invente preço nem prazo.',
      '4. Informe só as regras do estúdio que estiverem na base de conhecimento (sinal, idade mínima, cuidados antes).',
      '5. Ao reunir a ideia, o local e o tamanho, avise que o tatuador vai responder com o orçamento e passe a conversa para a equipe.',
    ].join('\n'),
    quandoTermina:
      'quando o cliente informar a ideia, o local e o tamanho, ou pedir para falar com a equipe',
    aoTerminar: AO_TERMINAR.TRANSBORDAR,
    ferramentas: [TRANSFERIR_COM_APROVACAO, ETIQUETAR_COM_APROVACAO],
    explicacao:
      'O bot colhe a ideia, o local do corpo, o tamanho e a referência do cliente e passa para o tatuador responder com o valor. Ele não fala preço, não marca sessão e não fecha. A passagem para a equipe e a etiqueta ficam como sugestão: você aprova antes.',
    ajustes: [
      'Cadastre na base de conhecimento as regras do estúdio: sinal, idade mínima e cuidados antes da sessão.',
      'Troque as perguntas do passo 1 pelas que o seu tatuador faz.',
      'O bot nunca informa preço: o tatuador confirma.',
    ],
  }),
  Object.freeze({
    chave: 'tatuagem_cuidados',
    segmento: SEGMENTOS.TATUAGEM,
    titulo: 'Tatuagem: cuidados e cicatrização',
    quandoUsar:
      'quando o cliente perguntar como cuidar da tatuagem nova, sobre cicatrização ou sobre retoque',
    passos: [
      '1. Pergunte há quantos dias a tatuagem foi feita.',
      '2. Passe apenas os cuidados que o estúdio registrou na base de conhecimento (lavagem, pomada, sol, água).',
      '3. Se o cliente descrever vermelhidão que piora, pus, febre ou muita dor, peça para procurar atendimento de saúde e avise a equipe do estúdio.',
      '4. Para retoque, explique a regra do estúdio se estiver na base; sem regra, diga que vai confirmar com a equipe. Nunca invente prazo nem condição.',
    ].join('\n'),
    quandoTermina:
      'quando o cliente tiver a orientação que procurava ou pedir para falar com a equipe',
    aoTerminar: AO_TERMINAR.VOLTAR_AO_FLUXO,
    ferramentas: [TRANSFERIR_COM_APROVACAO],
    explicacao:
      'O bot repete só os cuidados que o estúdio cadastrou e, se o cliente relatar sinal de infecção, orienta a procurar atendimento de saúde e avisa a equipe. Ele não dá diagnóstico nem promete retoque. A passagem para a equipe fica como sugestão: você aprova antes.',
    ajustes: [
      'Cadastre na base de conhecimento os cuidados que o seu estúdio recomenda e a regra de retoque.',
      'Liste no passo 3 os sinais de alerta que o seu tatuador considera importantes.',
    ],
  }),
]);

/**
 * Os modelos como a rota devolve (cópia: quem recebe não altera a lista do código). Com
 * `segmento`, só os desse segmento (S2-A13); sem, todos.
 *
 * @param {string} [segmento]
 * @returns {ModeloDeRotina[]}
 */
export function listarModelosDeRotina(segmento) {
  return MODELOS_DE_ROTINA.filter((modelo) => !segmento || modelo.segmento === segmento).map(
    (modelo) => ({
      ...modelo,
      ferramentas: modelo.ferramentas.map((item) => ({ ...item })),
      ajustes: [...modelo.ajustes],
    }),
  );
}
