/**
 * @file Constantes do assistente de configuração (M8.2 da sprint de negócio).
 */

/** `uso_ia.modulo` das chamadas do assistente. */
export const MODULO_DO_USO = 'assistente';

export const LIMITES_DO_ASSISTENTE = Object.freeze({
  ALVO: 80,
  MENSAGENS: 20,
  /** Uma mensagem, o `textoOriginal` da configuração e o `pedido` da demanda. */
  TEXTO: 2000,
  TOKENS_DA_RESPOSTA: 2500,
  /** Resposta que não é o JSON combinado: uma segunda chance, e só. */
  TENTATIVAS: 2,
});

/** Como ler o nome ou o número de uma opção no que o cliente escreveu (`citacao.js`). */
export const LEITURA_DE_OPCOES = Object.freeze({
  /** O começo da palavra que precisa bater ("reunioes" e "reuniao"). */
  PREFIXO_MIN: 4,
  SUFIXO_SOLTO: 3,
  PALAVRAS_VAZIAS: Object.freeze(
    'a o e as os um uma de da do das dos em no na para por com'.split(' '),
  ),
  /** Aparecem em qualquer pedido: sozinhas não escolhem um template pelo nome. */
  PALAVRAS_GENERICAS: Object.freeze(['lembrete', 'template', 'mensagem', 'aviso']),
  /** Vêm antes do nome da pessoa e não a identificam. */
  TITULOS: Object.freeze('dr dra doutor doutora sr sra senhor senhora prof profa'.split(' ')),
  ORDINAIS: Object.freeze({
    primeiro: 1,
    segundo: 2,
    terceiro: 3,
    quarto: 4,
    quinto: 5,
    sexto: 6,
    setimo: 7,
    oitavo: 8,
    nono: 9,
    decimo: 10,
  }),
});

export const AUTOR = Object.freeze({ CLIENTE: 'cliente', ASSISTENTE: 'assistente' });

export const SITUACAO = Object.freeze({
  PERGUNTA: 'pergunta',
  PROPOSTA: 'proposta',
  /** O pedido foi entendido, mas não pode ser salvo assim (o texto diz por quê). */
  IMPEDIDA: 'impedida',
  NAO_SUPORTADA: 'nao_suportada',
});

export const ACAO = Object.freeze({ CRIAR: 'criar', ALTERAR: 'alterar' });

/** Quem criou a configuração. */
export const ORIGEM_DA_CONFIGURACAO = Object.freeze({ DONO: 'dono', ASSISTENTE: 'assistente' });

/** Nenhum módulo registrado oferece IA: para quem usa, é o mesmo que ela estar desligada. */
export const MOTIVO_SEM_PROVEDOR = 'ia_desligada';

export const MENSAGENS_DO_ASSISTENTE = Object.freeze({
  ALVO_DESCONHECIDO: 'O assistente não configura isto',
  INDISPONIVEL: 'O assistente não está disponível: a IA está desligada ou chegou ao teto do mês',
  FORA_DO_AR: 'O assistente está fora do ar agora. Tente de novo em instantes.',
  NAO_ENTENDI: 'Não consegui entender o pedido. Pode escrever de outro jeito?',
  FORMATO: 'A sua resposta não seguiu o formato. Responda de novo só com o JSON combinado.',
});
