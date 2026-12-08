/**
 * @file Funções puras do envio (S1-A02): a mensagem de saída do C9 vira a linha de `mensagens`
 * (tipo, texto legível, arquivo e a cópia fiel guardada em `conteudo_saida`).
 */
import { TIPOS_DE_SAIDA } from '../canais/constants.js';
import { TIPO_GRAVADO_DA_MIDIA, TIPO_GRAVADO_DA_SAIDA } from './constants.js';

/**
 * Quem chama já passou a mensagem pelo `validar` do adaptador: aqui só se
 * copia o que o contrato prevê, para nenhum campo a mais (vindo do corpo da
 * requisição) ser guardado no banco ou mandado à Meta.
 *
 * @typedef {import('../canais/mensagem-de-saida.js').MensagemDeSaida} MensagemDeSaida
 */

/**
 * O objeto sem as chaves de valor `undefined`.
 *
 * @template {Record<string, unknown>} T
 * @param {T} objeto
 * @returns {T}
 */
function semIndefinidos(objeto) {
  return /** @type {T} */ (
    Object.fromEntries(Object.entries(objeto).filter(([, valor]) => valor !== undefined))
  );
}

/** @param {any} m */
const partesInterativas = (m) => ({ texto: m.texto, cabecalho: m.cabecalho, rodape: m.rodape });

/** @type {Record<string, (m: any) => Record<string, unknown>>} */
const CAMPOS_POR_TIPO = Object.freeze({
  [TIPOS_DE_SAIDA.TEXTO]: (m) => ({ texto: m.texto, previaDeLink: m.previaDeLink }),
  [TIPOS_DE_SAIDA.BOTOES]: (m) => ({
    ...partesInterativas(m),
    botoes: m.botoes.map(({ id, titulo }) => ({ id, titulo })),
  }),
  [TIPOS_DE_SAIDA.LISTA]: (m) => ({
    ...partesInterativas(m),
    rotuloDoBotao: m.rotuloDoBotao,
    secoes: m.secoes.map((secao) =>
      semIndefinidos({
        titulo: secao.titulo,
        itens: secao.itens.map(({ id, titulo, descricao }) =>
          semIndefinidos({ id, titulo, descricao }),
        ),
      }),
    ),
  }),
  [TIPOS_DE_SAIDA.MIDIA]: (m) => ({
    midia: m.midia,
    arquivoId: m.arquivoId,
    legenda: m.legenda,
    nomeDoArquivo: m.nomeDoArquivo,
  }),
  [TIPOS_DE_SAIDA.TEMPLATE]: (m) => ({
    nome: m.nome,
    idioma: m.idioma,
    componentes: semIndefinidos({
      cabecalho: m.componentes.cabecalho
        ? semIndefinidos({
            tipo: m.componentes.cabecalho.tipo,
            valor: m.componentes.cabecalho.valor,
            midia: m.componentes.cabecalho.midia,
            arquivoId: m.componentes.cabecalho.arquivoId,
          })
        : undefined,
      corpo: m.componentes.corpo ? [...m.componentes.corpo] : undefined,
      botoes: m.componentes.botoes?.map(({ indice, valor, subType }) =>
        semIndefinidos({ indice, valor, subType }),
      ),
    }),
  }),
});

/**
 * Cópia da mensagem (já validada) só com os campos do C9.
 *
 * @param {MensagemDeSaida} mensagem
 * @returns {MensagemDeSaida}
 */
export function normalizarMensagem(mensagem) {
  const campos = CAMPOS_POR_TIPO[mensagem.tipo](mensagem);

  return /** @type {MensagemDeSaida} */ (
    semIndefinidos({ tipo: mensagem.tipo, ...campos, respondendoA: mensagem.respondendoA })
  );
}

/**
 * `mensagens.tipo` da mensagem de saída.
 *
 * @param {MensagemDeSaida} mensagem
 * @returns {string}
 */
export function tipoGravado(mensagem) {
  if (mensagem.tipo === TIPOS_DE_SAIDA.MIDIA) {
    return TIPO_GRAVADO_DA_MIDIA[mensagem.midia];
  }

  return TIPO_GRAVADO_DA_SAIDA[mensagem.tipo];
}

/**
 * O texto que o inbox mostra (`mensagens.conteudo`): o texto, o corpo dos
 * botões e da lista ou a legenda. Template não tem: o texto vem pronto do C10 (`textoRenderizado`).
 *
 * @param {MensagemDeSaida} mensagem
 * @returns {string | null}
 */
export function conteudoLegivel(mensagem) {
  if (mensagem.tipo === TIPOS_DE_SAIDA.MIDIA) {
    return mensagem.legenda ?? null;
  }

  if (mensagem.tipo === TIPOS_DE_SAIDA.TEMPLATE) {
    return null;
  }

  return mensagem.texto;
}

/**
 * Os arquivos do C5 que a mensagem leva, com o tipo de mídia de cada um.
 *
 * @param {MensagemDeSaida} mensagem
 * @returns {{ midia: import('../canais/mensagem-de-saida.js').TipoDeMidia, arquivoId: string }[]}
 */
export function arquivosDaMensagem(mensagem) {
  if (mensagem.tipo === TIPOS_DE_SAIDA.MIDIA) {
    return [{ midia: mensagem.midia, arquivoId: mensagem.arquivoId }];
  }

  const cabecalho =
    mensagem.tipo === TIPOS_DE_SAIDA.TEMPLATE ? mensagem.componentes.cabecalho : undefined;

  return cabecalho?.tipo === 'midia'
    ? [{ midia: cabecalho.midia, arquivoId: cabecalho.arquivoId }]
    : [];
}
