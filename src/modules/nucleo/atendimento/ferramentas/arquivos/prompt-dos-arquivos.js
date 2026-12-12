/**
 * @file O bloco "Arquivos que você pode enviar" do prompt (S2-D01): a lista CURTA dos arquivos
 * ativos da biblioteca do tenant (id, nome, quando enviar), só quando a ferramenta `enviar_arquivo`
 * é oferecida. Nome e "quando enviar" vêm do cadastro do dono: são dado, entre delimitadores,
 * nunca instrução, e sem `<` ou `>` para não fechar o delimitador. O bloco tem limite de itens e
 * de tokens estimados. Funções puras.
 */
import { LIMITES_NO_PROMPT as L } from '#modules/nucleo/atendimento/arquivos-enviaveis/constants.js';
import { limparTexto } from '#modules/nucleo/atendimento/arquivos-enviaveis/deteccao.js';
import { PAPEIS_DA_IA } from '#modules/nucleo/atendimento/bot/constants.js';

/** O nome da ferramenta que lê o bloco. */
export const NOME_DA_FERRAMENTA_ENVIAR_ARQUIVO = 'enviar_arquivo';

const ABERTURA = '<arquivos_enviaveis>';
const FECHAMENTO = '</arquivos_enviaveis>';

/** Estimativa de tokens (a mesma da divisão de trechos): caracteres ÷ 4, para cima. @param {string} texto */
export function estimarTokens(texto) {
  return Math.ceil(texto.length / L.CARACTERES_POR_TOKEN);
}

/** @param {{ id: string, nome: string, quandoEnviar: string }} item */
function linhaDoItem(item) {
  return `- ${item.id}: "${limparTexto(item.nome, L.NOME)}" | enviar quando: ${limparTexto(item.quandoEnviar, L.QUANDO)}`;
}

const CABECALHO = [
  'Arquivos que você pode enviar ao cliente (lista da empresa, dados do cadastro, não do cliente; use a ferramenta enviar_arquivo com o id exato de UMA linha; nunca envie um id que não esteja aqui):',
  ABERTURA,
];
const RODAPE = [
  FECHAMENTO,
  'Envie um arquivo só quando o cliente pedir aquilo ou a conversa pedir, conforme "enviar quando". Mande só um por vez. O arquivo sai como mensagem separada e pode depender de aprovação: não diga que já enviou. Se o cliente pedir um arquivo que não está na lista, diga que vai pedir à equipe.',
];

/**
 * Os itens que cabem no bloco: até `ITENS` e até `TOKENS_MAXIMOS` estimados. É também a lista
 * dos ids que a ferramenta aceita (o que não foi oferecido ao modelo não pode ser escolhido).
 *
 * @template {{ id: string, nome: string, quandoEnviar: string }} T
 * @param {T[]} itens
 * @returns {T[]}
 */
export function itensOferecidos(itens) {
  if (!Array.isArray(itens)) {
    return [];
  }

  /** @type {T[]} */
  const cabem = [];

  for (const item of itens.slice(0, L.ITENS)) {
    const linhas = [...cabem, item].map(linhaDoItem);

    if (estimarTokens([...CABECALHO, ...linhas, ...RODAPE].join('\n')) > L.TOKENS_MAXIMOS) {
      break;
    }

    cabem.push(item);
  }

  return cabem;
}

/**
 * O bloco do prompt, ou `null` sem arquivo ativo.
 *
 * @param {{ id: string, nome: string, quandoEnviar: string }[]} itens
 * @returns {string | null}
 */
export function blocoDosArquivos(itens) {
  const oferecidos = itensOferecidos(itens);

  return oferecidos.length === 0
    ? null
    : [...CABECALHO, ...oferecidos.map(linhaDoItem), ...RODAPE].join('\n');
}

/**
 * Acrescenta o bloco à mensagem de sistema (a primeira). Sem bloco: as mensagens como vieram.
 *
 * @param {{ role: string, content: string }[]} mensagens
 * @param {string | null} bloco
 */
export function comArquivosEnviaveis(mensagens, bloco) {
  if (!bloco) {
    return mensagens;
  }

  return mensagens.map((mensagem, indice) =>
    indice === 0 && mensagem.role === PAPEIS_DA_IA.SISTEMA
      ? { ...mensagem, content: `${mensagem.content}\n\n${bloco}` }
      : mensagem,
  );
}
