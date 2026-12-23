/**
 * @file Constantes do link público de autoagendamento (S3-B01, migration 0208): escopos, formato
 * do token, rota, limites de uso por IP, por link e por telefone, e o aviso de privacidade que a
 * página mostra. Ficam fora de `constants.js` da agenda para não misturar com o cadastro.
 */

/** De onde o link oferece horários (CHECK da 0208). */
export const ESCOPOS_DO_LINK = Object.freeze({
  EMPRESA: 'empresa',
  UNIDADE: 'unidade',
  PROFISSIONAL: 'profissional',
});

/** Token: 32 bytes aleatórios em base64url (43 caracteres, sem `=`). */
export const FORMATO_DO_TOKEN_DO_LINK = /^[A-Za-z0-9_-]{43}$/u;

/** Rota pública, sob `/public` (o app põe o prefixo). */
export const ROTA_PUBLICA_DO_AGENDAMENTO = '/agendar/:token';

/** Caminho da página no front (`FRONTEND_URL` + este caminho + o token). */
export const CAMINHO_DA_PAGINA_DE_AGENDAMENTO = '/agendar/';

/**
 * Chaves AES-256 da cópia cifrada do token. A própria da agenda vale primeiro; sem ela, a dos
 * links de formulário do CRM (o ambiente que já tem uma não precisa de outra).
 */
export const CHAVES_DO_TOKEN_DO_LINK = Object.freeze(['AGENDA_LINK_TOKEN_KEY', 'FORMS_TOKEN_KEY']);

/**
 * Limites de uso da página. O app já limita todo `/public` por IP (120 por minuto); aqui entram
 * os de leitura e os de reservar. O de um IP no mesmo link é sempre uma fração pequena do limite do
 * link: um IP sozinho não fecha o link para os outros clientes.
 */
export const LIMITES_DO_LINK = Object.freeze({
  LEITURA_POR_IP_E_LINK: Object.freeze({ MAX: 40, JANELA: '1 minute' }),
  LEITURA_POR_LINK: Object.freeze({ MAX: 400, JANELA: '1 minute' }),
  RESERVAS_POR_IP: Object.freeze({ MAX: 5, JANELA: '15 minutes' }),
  RESERVAS_POR_IP_E_LINK: Object.freeze({ MAX: 6, JANELA: '1 hour' }),
  RESERVAS_POR_LINK: Object.freeze({ MAX: 60, JANELA: '1 hour' }),
  /** Reservas futuras (pendentes ou confirmadas) feitas pela página para o mesmo telefone. */
  RESERVAS_ATIVAS_POR_TELEFONE: 2,
  /** Quanto a vaga de uma reserva em andamento fica presa (ela cai se o processo morrer). */
  VAGA_EM_ANDAMENTO_SEGUNDOS: 120,
  /** A pendente que a página grava antes de confirmar (é confirmada no mesmo pedido). */
  EXPIRACAO_DA_PENDENTE_MINUTOS: 5,
  /** Dias por consulta de horários e horários por resposta. */
  DIAS_POR_CONSULTA: 7,
  HORARIOS_POR_CONSULTA: 200,
  /** Serviços e recursos lidos para montar a página. */
  SERVICOS_LIDOS: 200,
  RECURSOS_LIDOS: 500,
  NOME_MINIMO: 2,
  NOME_MAXIMO: 120,
  TELEFONE_MAXIMO: 25,
  CHAVE_MAXIMA: 64,
  /** O campo-isca (honeypot) aceita texto para não dar erro ao robô, mas só vazio reserva. */
  ISCA_MAXIMA: 500,
  /** Entrar na lista de espera pela página (S3-B02): à parte das reservas. */
  ESPERAS_POR_IP: Object.freeze({ MAX: 5, JANELA: '15 minutes' }),
  ESPERAS_POR_IP_E_LINK: Object.freeze({ MAX: 6, JANELA: '1 hour' }),
  ESPERAS_POR_LINK: Object.freeze({ MAX: 60, JANELA: '1 hour' }),
  /** Entradas ativas na lista de espera feitas pela página para o mesmo telefone. */
  ESPERAS_ATIVAS_POR_TELEFONE: 2,
  /** A trava da pessoa ao entrar na lista pela página (tentar sem bloquear a conexão). */
  TRAVA_DA_ESPERA: Object.freeze({ duracaoMs: 15_000, intervaloMs: 100, tentativas: 50 }),
});

/**
 * O aviso curto de privacidade que a página mostra e o cliente aceita. A versão vai para
 * `reserva_pelo_link.aviso_versao`: mudar o texto sobe a versão.
 */
export const AVISO_DE_PRIVACIDADE = Object.freeze({
  VERSAO: 1,
  TEXTO:
    'Usamos seu nome e telefone só para marcar este horário e falar com você sobre ele pelo ' +
    'WhatsApp (confirmação, lembrete e, se o serviço pedir, uma ficha). Você pode pedir para ' +
    'parar de receber mensagens ou para apagar seus dados quando quiser.',
});

/**
 * O aviso de privacidade da lista de espera da página (S3-B02). A versão vai na chave da entrada
 * (`link:<linkId>:a<versao>:<chave>`): mudar o texto sobe a versão.
 */
export const AVISO_DA_LISTA_DE_ESPERA = Object.freeze({
  VERSAO: 1,
  TEXTO:
    'Usamos seu nome e telefone só para pôr você na lista de espera e, se abrir um horário, ' +
    'avisar pelo WhatsApp. Você pode pedir para sair da lista, parar de receber mensagens ou ' +
    'apagar seus dados quando quiser.',
});

/**
 * Como o aviso da lista de espera chega, sem prometer o que não sai. O aviso só vai para quem já
 * tem conversa com a empresa no WhatsApp (o canal oficial não começa conversa com número que
 * nunca falou com ela) e, fora das 24 h depois da última mensagem do cliente, só com o template
 * aprovado do dono. A página escolhe o texto pelo que o tenant tem, nunca pela pessoa.
 */
export const COMO_FUNCIONA_A_LISTA_DE_ESPERA = Object.freeze({
  COM_TEMPLATE:
    'Se abrir um horário que combine com o seu pedido, podemos avisar pelo WhatsApp, por ordem ' +
    'de chegada e no nosso horário de atendimento. O aviso só chega se este número já tiver conversado ' +
    'com a gente pelo WhatsApp: se nunca conversou, mande uma mensagem para o nosso WhatsApp. ' +
    'Entrar na lista não reserva horário.',
  SEM_TEMPLATE:
    'Se abrir um horário que combine com o seu pedido, podemos avisar pelo WhatsApp, por ordem ' +
    'de chegada e no nosso horário de atendimento. Pelas regras do WhatsApp, o aviso só chega se este ' +
    'número tiver mandado mensagem para a gente nas 24 horas antes dele, então não há garantia ' +
    'de aviso. Entrar na lista não reserva horário.',
});
