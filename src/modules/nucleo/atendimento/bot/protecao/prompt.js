/**
 * @file Blinda o pedido ao modelo (S1-C11, SEG-02, SEG-03, SEG-14): mascara os dados sensíveis
 * do histórico e da pessoa, delimita o texto do cliente e põe as regras de segurança e de
 * propósito no fim do prompt de sistema. Também mascara a resposta do modelo antes de gravar
 * e enviar. Funções puras, sem log.
 */
import { PAPEIS_DA_IA } from '../constants.js';
import { DELIMITADOR_DO_CLIENTE, MARCADORES_SENSIVEIS, REGRAS_DE_SEGURANCA } from './constants.js';
import { documentosDoTexto, mascararDadosSensiveis } from './mascarar.js';

/**
 * @typedef {import('../decisao.js').PessoaDaRodada} PessoaDaRodada
 * @typedef {import('../../conhecimento/contexto.service.js').ContextoDoNegocio} ContextoDoNegocio
 * @typedef {{ role: string, content: string }} MensagemAoModelo
 */

const MARCA_DO_DELIMITADOR = /<\s*\/?\s*mensagem_do_cliente[^>]*>/giu;

/**
 * Os documentos da própria empresa (na base do negócio): o bot pode informá-los, então não
 * são mascarados.
 *
 * @param {ContextoDoNegocio | null | undefined} contexto
 * @returns {Set<string>}
 */
export function documentosDaBase(contexto) {
  if (!contexto) {
    return new Set();
  }

  const textos = [
    contexto.empresa?.nome,
    contexto.instrucoes,
    ...(contexto.dadosFixos ?? []).flatMap((dado) => [dado.rotulo, dado.valor]),
    ...(contexto.faq ?? []).flatMap((item) => [item.pergunta, item.resposta]),
  ].filter((texto) => typeof texto === 'string');

  return new Set(textos.flatMap((texto) => [...documentosDoTexto(texto)]));
}

/**
 * A pessoa do CRM com os valores mascarados (o campo fica, o documento some).
 *
 * @param {PessoaDaRodada} pessoa
 * @returns {PessoaDaRodada}
 */
export function mascararPessoa(pessoa) {
  if (!pessoa) {
    return pessoa;
  }

  const campos = Object.fromEntries(
    Object.entries(pessoa.campos ?? {}).map(([chave, valor]) => [
      chave,
      typeof valor === 'string' || typeof valor === 'number'
        ? mascararDadosSensiveis(String(valor))
        : valor,
    ]),
  );

  return { ...pessoa, campos };
}

/**
 * O texto do cliente entre as marcas; marca igual dentro do texto é neutralizada, para o
 * cliente não "fechar" o bloco e escrever como sistema.
 *
 * @param {string} texto
 */
export function delimitarDoCliente(texto) {
  const limpo = texto.replace(MARCA_DO_DELIMITADOR, DELIMITADOR_DO_CLIENTE.NEUTRALIZADO);

  return `${DELIMITADOR_DO_CLIENTE.ABRE}\n${limpo}\n${DELIMITADOR_DO_CLIENTE.FECHA}`;
}

/**
 * As mensagens prontas para o modelo: sistema com as regras de segurança no fim; cliente
 * mascarado e delimitado; empresa (bot ou atendente) mascarada.
 *
 * @param {MensagemAoModelo[]} mensagens  o retorno de `montarMensagensParaIA`
 * @param {{ permitidos?: Set<string> }} [opcoes]
 * @returns {MensagemAoModelo[]}
 */
export function blindarMensagens(mensagens, { permitidos = new Set() } = {}) {
  return mensagens.map((mensagem) => {
    if (mensagem.role === PAPEIS_DA_IA.SISTEMA) {
      return { ...mensagem, content: `${mensagem.content}\n\n${REGRAS_DE_SEGURANCA}` };
    }

    const mascarado = /** @type {string} */ (
      mascararDadosSensiveis(mensagem.content, { permitidos })
    );

    return {
      ...mensagem,
      content: mensagem.role === PAPEIS_DA_IA.USUARIO ? delimitarDoCliente(mascarado) : mascarado,
    };
  });
}

/**
 * A resposta do modelo antes de gravar e enviar: documentos e cartão mascarados (menos os da
 * base). Rótulo de senha não, porque o bot pode orientar ("senha: use o link").
 *
 * @param {string | null} resposta
 * @param {Set<string>} permitidos
 * @returns {string | null}
 */
export function mascararResposta(resposta, permitidos) {
  return /** @type {string | null} */ (
    mascararDadosSensiveis(resposta, { permitidos, senhas: false })
  );
}

/**
 * Os dados que o modelo extraiu da conversa (S1-C04) sem os valores com marcador de dado
 * ocultado: o modelo nunca viu o documento, então `[CPF]` e afins não vão ao CRM.
 *
 * @param {Record<string, unknown> | null | undefined} dados
 * @returns {Record<string, unknown>}
 */
export function semValoresMascarados(dados) {
  const marcadores = Object.values(MARCADORES_SENSIVEIS);

  return Object.fromEntries(
    Object.entries(dados ?? {}).filter(([, valor]) => {
      const texto = typeof valor === 'string' ? valor : JSON.stringify(valor ?? null);

      return !marcadores.some((marcador) => texto.includes(marcador));
    }),
  );
}
