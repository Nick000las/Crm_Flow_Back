/**
 * @file Montagem pura do arquivo de exportação do titular (S2-G11): sem banco e sem relógio, só a forma do JSON.
 */
import {
  DIRECAO_NO_ARQUIVO,
  ESCOPO_DA_EXPORTACAO,
  FORMATO_DA_EXPORTACAO,
  VERSAO_DO_FORMATO,
} from '../constants.js';

/** @param {Date | string | null | undefined} valor */
const instante = (valor) => {
  if (valor === null || valor === undefined) {
    return null;
  }

  return valor instanceof Date ? valor.toISOString() : new Date(valor).toISOString();
};

/**
 * Monta o arquivo. Recebe as linhas já filtradas pelo alcance do titular (o adapter cuida disso) e
 * só escolhe os campos do escopo, então nada além dele sai, mesmo que a consulta traga mais.
 *
 * @param {{
 *   pessoa: { id: string, anonimizada: boolean },
 *   contatos: Array<{ id: string, canal: string, identificador_externo: string, nome_perfil: string | null, chave_telefone: string | null, bloqueado: boolean }>,
 *   conversas: Array<{ id: string, canal: string, status: string, created_at: Date | string, ultima_mensagem_em: Date | string | null, }>,
 *   mensagens: Array<{ id: string, conversa_id: string, direcao: string, tipo: string, conteudo: string | null, transcricao: string | null, created_at: Date | string, arquivo_mime: string | null, arquivo_tamanho_bytes: number | string | null }>,
 *   geradoEm: Date,
 * }} entrada
 * @returns {{ arquivo: object, contagens: { conversas: number, contatos: number, mensagens: number, midias: number } }}
 */
export function montarArquivoDoTitular({ pessoa, contatos, conversas, mensagens, geradoEm }) {
  /** @type {Map<string, object[]>} */
  const porConversa = new Map();
  let midias = 0;

  for (const mensagem of mensagens) {
    const temMidia = mensagem.arquivo_mime !== null && mensagem.arquivo_mime !== undefined;

    if (temMidia) {
      midias += 1;
    }

    const linha = {
      id: mensagem.id,
      direcao: DIRECAO_NO_ARQUIVO[mensagem.direcao] ?? mensagem.direcao,
      tipo: mensagem.tipo,
      criadaEm: instante(mensagem.created_at),
      conteudo: mensagem.conteudo,
      transcricao: mensagem.transcricao,
      midia: temMidia
        ? {
            mime: mensagem.arquivo_mime,
            tamanhoBytes:
              mensagem.arquivo_tamanho_bytes === null ||
              mensagem.arquivo_tamanho_bytes === undefined
                ? null
                : Number(mensagem.arquivo_tamanho_bytes),
          }
        : null,
    };

    const grupo = porConversa.get(mensagem.conversa_id) ?? [];

    grupo.push(linha);
    porConversa.set(mensagem.conversa_id, grupo);
  }

  const arquivo = {
    formato: FORMATO_DA_EXPORTACAO,
    versao: VERSAO_DO_FORMATO,
    geradoEm: instante(geradoEm),
    escopo: {
      inclui: [...ESCOPO_DA_EXPORTACAO.ENTRA],
      deixaDeFora: [...ESCOPO_DA_EXPORTACAO.FICA_DE_FORA],
    },
    titular: {
      pessoaId: pessoa.id,
      anonimizado: pessoa.anonimizada === true,
    },
    contatos: contatos.map((contato) => ({
      canal: contato.canal,
      identificadorExterno: contato.identificador_externo,
      nomePerfil: contato.nome_perfil,
      telefone: contato.chave_telefone,
      bloqueado: contato.bloqueado === true,
    })),
    conversas: conversas.map((conversa) => ({
      id: conversa.id,
      canal: conversa.canal,
      status: conversa.status,
      criadaEm: instante(conversa.created_at),
      ultimaMensagemEm: instante(conversa.ultima_mensagem_em),
      mensagens: porConversa.get(conversa.id) ?? [],
    })),
  };

  return {
    arquivo,
    contagens: {
      conversas: conversas.length,
      contatos: contatos.length,
      mensagens: mensagens.length,
      midias,
    },
  };
}
