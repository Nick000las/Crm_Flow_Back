/**
 * @file Ferramenta `enviar_arquivo` do bot (S2-D01, RESP-12, C13): manda ao cliente UM arquivo da
 * biblioteca do tenant (cardápio, tabela, catálogo, foto), escolhido pelo ID numa lista curta que
 * entra no prompt só quando a ferramenta está liberada.
 *
 * - O código valida que o arquivo é do tenant (RLS), está ATIVO e está entre os que foram
 *   oferecidos ao modelo (`itensOferecidos`): texto do cliente ("mande o secreto.pdf") nunca
 *   escolhe arquivo fora da lista. Nome e "quando enviar" são dado do dono, não instrução.
 * - O envio é o normal do C9 (`enviarMensagem`): fila, adaptador do canal e a janela de 24 h.
 *   Janela fechada: `fora_da_janela` (recusa em linguagem natural na tela de quem aprova).
 * - Autonomia: padrão `sombra`; TETO `sombra` (`reversivel: false`). Mensagem ao cliente não se
 *   desfaz, e o piloto roda em sombra: a equipe aprova cada envio. Para liberar "Faz sozinho" no
 *   futuro, basta trocar `reversivel` e `autonomiaMaxima` aqui (decisão de produto documentada).
 * - Idempotência: a chamada é única por `rodada:<id>:<ordem>` (o motor); aprovar duas vezes não
 *   executa duas vezes.
 */
import { z } from 'zod';

import { AppError } from '#core/errors/app-error.js';
import {
  buscarArquivosEnviaveisPorIds,
  listarAtivosParaOPrompt,
} from '#modules/nucleo/atendimento/arquivos-enviaveis/adapters/arquivos-enviaveis.repository.js';
import {
  ESTADOS_DO_ARQUIVO_ENVIAVEL,
  LIMITES_NO_PROMPT,
  TEMPO_DO_ENVIO_DO_BOT_MS,
} from '#modules/nucleo/atendimento/arquivos-enviaveis/constants.js';
import { mensagemDoArquivoEnviavel } from '#modules/nucleo/atendimento/arquivos-enviaveis/services/arquivos-enviaveis.service.js';
import { ERROR_CODES } from '#shared/http/error-codes.js';

import { ATENDIMENTO_FEATURES, MODULO_ATENDIMENTO, TIPOS_DE_ENVIO } from '../constants.js';
import { enviarMensagem } from '../envio/services/envio.service.js';
import {
  itensOferecidos,
  NOME_DA_FERRAMENTA_ENVIAR_ARQUIVO,
} from './arquivos/prompt-dos-arquivos.js';
import { AUTONOMIAS, CODIGOS_DA_FERRAMENTA } from './constants.js';
import { ErroDeFerramenta } from './erros.js';

export { NOME_DA_FERRAMENTA_ENVIAR_ARQUIVO };

const entrada = z.object({
  arquivoId: z
    .string()
    .uuid()
    .describe('o id EXATO de uma linha da lista de arquivos que você pode enviar; nunca invente'),
});

const saida = z.object({
  arquivoId: z.string().uuid(),
  nome: z.string(),
  mensagemId: z.string().uuid(),
});

/** @param {unknown} erro */
const ehJanelaFechada = (erro) =>
  erro instanceof AppError && erro.code === ERROR_CODES.JANELA_FECHADA;

/** @type {import('./definicao.js').DefinicaoDeFerramenta} */
const enviarArquivo = {
  nome: NOME_DA_FERRAMENTA_ENVIAR_ARQUIVO,
  descricao:
    'Envia ao cliente UM arquivo da biblioteca da empresa (por exemplo, o cardápio em PDF ou ' +
    'a foto de um produto), escolhido pelo id na lista de arquivos. Só use quando o cliente ' +
    'pedir aquele conteúdo; nunca invente um id.',
  entrada,
  saida,
  modulo: MODULO_ATENDIMENTO,
  feature: ATENDIMENTO_FEATURES.INBOX,
  acaoC2: null,
  autonomiaPadrao: AUTONOMIAS.SOMBRA,
  autonomiaMaxima: AUTONOMIAS.SOMBRA,
  // Mensagem enviada ao cliente não se desfaz: o teto é "pede aprovação".
  reversivel: false,
  idempotente: false,
  timeoutMs: TEMPO_DO_ENVIO_DO_BOT_MS,
  async executar({ tenantId, conversaId, entrada: dados }) {
    const ativos = await listarAtivosParaOPrompt(tenantId, LIMITES_NO_PROMPT.ITENS);
    const item = itensOferecidos(ativos).find((candidato) => candidato.id === dados.arquivoId);

    // Fora da lista (de outro tenant, arquivado, removido ou inventado): recusa, nada sai.
    if (!item || item.estado !== ESTADOS_DO_ARQUIVO_ENVIAVEL.ATIVO) {
      throw new ErroDeFerramenta(CODIGOS_DA_FERRAMENTA.ENTRADA_INVALIDA, { campos: ['arquivoId'] });
    }

    let resultado;

    try {
      resultado = await enviarMensagem({
        tenantId,
        conversaId,
        mensagem: mensagemDoArquivoEnviavel(item),
        tipoEnvio: TIPOS_DE_ENVIO.IA,
        usuarioId: null,
      });
    } catch (erro) {
      if (ehJanelaFechada(erro)) {
        throw new ErroDeFerramenta(CODIGOS_DA_FERRAMENTA.FORA_DA_JANELA);
      }

      throw erro;
    }

    if (resultado.foraDaFila || resultado.envioEstado === 'falhou') {
      throw new ErroDeFerramenta(CODIGOS_DA_FERRAMENTA.FALHA_NA_EXECUCAO);
    }

    return { arquivoId: item.id, nome: item.nome, mensagemId: resultado.mensagemId };
  },
  /**
   * Os nomes dos arquivos pedidos, para o resumo de quem aprova (o nome vem do cadastro, nunca do
   * modelo).
   */
  async contextoDoResumo(tenantId, entradas) {
    const ids = [
      ...new Set(
        entradas
          .map((dados) => dados?.arquivoId)
          .filter((id) => typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id)),
      ),
    ];
    const itens = await buscarArquivosEnviaveisPorIds(tenantId, ids);

    return { arquivos: Object.fromEntries(itens.map((item) => [item.id, item])) };
  },
  resumoParaHumano: (dados, saidaDaChamada, contexto) => {
    const nome =
      saidaDaChamada?.nome ?? contexto?.arquivos?.[String(dados?.arquivoId)]?.nome ?? null;

    return nome
      ? `Enviar o arquivo "${nome}" ao cliente`
      : 'Enviar um arquivo da biblioteca ao cliente (ele não está mais disponível)';
  },
};

export default enviarArquivo;
