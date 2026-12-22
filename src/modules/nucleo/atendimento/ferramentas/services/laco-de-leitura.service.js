/**
 * @file Laço de leitura do motor (S2-B05, extensão do C13): quais leituras entram no laço da
 * rodada e a execução de uma delas, com as mesmas checagens do motor e auditoria.
 * @layer service
 */
import { lerAutonomiasDoTenant, registrarChamada } from '../adapters/ferramentas.repository.js';
import { obterFerramenta } from '../catalogo.js';
import {
  AUTONOMIAS,
  CODIGOS_DA_FERRAMENTA as C,
  LIMITES_DAS_FERRAMENTAS,
  LIMITES_DO_LACO_DE_LEITURA,
  PASSOS_DA_CHAMADA,
  PREFIXO_DO_LOG,
} from '../constants.js';
import { menorAutonomia } from '../definicao.js';
import { codigoDoErroDeFerramenta, ErroDeFerramenta } from '../erros.js';
import { mensagensDoLaco, pedidosDoLaco } from '../laco-de-leitura.js';
import { bytesDoJson, nomeParaAuditoria, sanearParaAuditoria } from '../saneamento.js';
import {
  conferirLiberacao,
  executarChamada,
  rodarComTimeout,
  validarEntrada,
} from './executor.service.js';

/**
 * Regras (extensão do C13):
 *
 * - Só entra no laço ferramenta marcada `leitura` (sem efeito nenhum: não grava, não envia, não
 *   segura nada), liberada pelo dono em "Faz sozinho" (a de "Pede minha aprovação" continua
 *   virando sugestão pelo motor, sem laço) e, com rotina em andamento, permitida por ela em
 *   "Faz sozinho". As de escrita nunca entram: seguem pelo motor, com autonomia e aprovação.
 * - O modo da conversa não tira a leitura do laço: ela não age, só alimenta a resposta, que no
 *   modo sombra continua rascunho para a equipe aprovar. O modo observação não roda o laço.
 * - Mesmas checagens do motor (schema `strict`, módulo, flag, liberação, BOT, C2). Recusa e
 *   execução ficam na auditoria (`ferramentas_chamadas`, chave `rodada:<id>:leitura:<tentativa>:<ordem>`,
 *   sem colidir com a dos pedidos da resposta final). Modo teste: executa e não grava.
 * - Nunca lança: o erro vira `{ situacao, codigo }` e o modelo recebe só o código.
 *
 * @typedef {import('./executor.service.js').ConversaDaChamada} ConversaDaChamada
 * @typedef {import('../laco-de-leitura.js').ResultadoDaLeitura} ResultadoDaLeitura
 */

/**
 * Os nomes das leituras que entram no laço desta rodada, entre as oferecidas ao modelo. Sem
 * leitura oferecida, nem lê o banco. Erro: nenhuma (a rodada segue como antes).
 *
 * @param {string} tenantId
 * @param {{ nome: string, leitura?: boolean, autonomiaMaxima: string }[]} oferecidas
 * @param {Record<string, string> | null} [daRotina]  nome → autonomia da rotina em andamento
 * @returns {Promise<string[]>}
 */
export async function leiturasDoLaco(tenantId, oferecidas, daRotina = null) {
  const leituras = (oferecidas ?? []).filter((ferramenta) => ferramenta.leitura === true);

  if (leituras.length === 0) {
    return [];
  }

  try {
    const autonomias = await lerAutonomiasDoTenant(tenantId);

    return leituras
      .filter((ferramenta) => {
        const doTenant = autonomias.get(ferramenta.nome) ?? AUTONOMIAS.DESLIGADO;
        const efetiva = menorAutonomia(doTenant, ferramenta.autonomiaMaxima);
        const daVez = daRotina
          ? menorAutonomia(efetiva, daRotina[ferramenta.nome] ?? AUTONOMIAS.DESLIGADO)
          : efetiva;

        return daVez === AUTONOMIAS.AUTONOMO;
      })
      .map((ferramenta) => ferramenta.nome);
  } catch (erro) {
    console.warn(
      `${PREFIXO_DO_LOG} laço de leitura desligado nesta rodada (tenant ${tenantId}): ${codigoDoErroDeFerramenta(erro)}`,
    );

    return [];
  }
}

/** @param {unknown} saida */
function saidaValida(ferramenta, saida) {
  const lida = ferramenta.saida.safeParse(saida);

  if (!lida.success || bytesDoJson(lida.data) > LIMITES_DAS_FERRAMENTAS.SAIDA_BYTES) {
    throw new ErroDeFerramenta(C.SAIDA_INVALIDA);
  }

  return lida.data;
}

/**
 * Uma leitura do laço: confere, executa como o BOT e devolve a saída para voltar ao modelo.
 *
 * @param {{
 *   tenantId: string, conversa: ConversaDaChamada, rodadaId: string | null, tentativa: number,
 *   pedido: import('../pedidos.js').PedidoDeFerramenta, teste?: boolean,
 * }} entrada
 * @returns {Promise<ResultadoDaLeitura & { chamadaId?: string }>}
 */
export async function executarLeitura({
  tenantId,
  conversa,
  rodadaId,
  tentativa,
  pedido,
  teste = false,
}) {
  const ferramenta = obterFerramenta(pedido.nome);
  const nome = ferramenta?.nome ?? nomeParaAuditoria(pedido.nome);
  const chave = `rodada:${rodadaId ?? conversa.id}:leitura:${tentativa}:${pedido.ordem}`.slice(
    0,
    LIMITES_DAS_FERRAMENTAS.CHAVE_MAXIMA,
  );
  const base = { tenantId, conversaId: conversa.id, rodadaId, ferramenta: nome, chave };
  let avaliado;

  try {
    if (!ferramenta || ferramenta.leitura !== true) {
      throw new ErroDeFerramenta(C.DESCONHECIDA);
    }

    const entrada = validarEntrada(ferramenta, pedido.entrada);
    const { ator, doTenant } = await conferirLiberacao(tenantId, ferramenta);

    // S3-A07: leitura em "Bloqueado" nunca roda no laço (o laço já só leva as de "Faz sozinho").
    if (doTenant === AUTONOMIAS.BLOQUEADO) {
      throw new ErroDeFerramenta(C.ACAO_BLOQUEADA);
    }

    avaliado = { entrada, ator };
  } catch (erro) {
    const codigo = codigoDoErroDeFerramenta(erro);

    if (!teste) {
      try {
        await registrarChamada(tenantId, {
          ...base,
          autonomia: codigo === C.ACAO_BLOQUEADA ? AUTONOMIAS.BLOQUEADO : AUTONOMIAS.DESLIGADO,
          modoIa: conversa.modoIa,
          entrada:
            bytesDoJson(pedido.entrada) <= LIMITES_DAS_FERRAMENTAS.ENTRADA_BYTES
              ? sanearParaAuditoria(pedido.entrada)
              : null,
          passo: { tipo: PASSOS_DA_CHAMADA.RECUSADA, codigo },
        });
      } catch {
        // A recusa sem auditoria não muda nada: o modelo recebe o código.
      }
    }

    return { nome, situacao: PASSOS_DA_CHAMADA.RECUSADA, codigo };
  }

  const tipada = /** @type {NonNullable<typeof ferramenta>} */ (ferramenta);

  try {
    if (teste) {
      const { saida } = await rodarComTimeout(tipada, {
        tenantId,
        conversaId: conversa.id,
        pessoaId: conversa.pessoaId,
        ator: avaliado.ator,
        entrada: avaliado.entrada,
        chaveIdempotencia: chave,
        aprovadaPor: null,
      });

      return { nome, situacao: PASSOS_DA_CHAMADA.EXECUTADA, saida: saidaValida(tipada, saida) };
    }

    const registrada = await registrarChamada(tenantId, {
      ...base,
      autonomia: AUTONOMIAS.AUTONOMO,
      modoIa: conversa.modoIa,
      entrada: avaliado.entrada,
      passo: null,
    });

    if (!registrada.nova) {
      // A mesma tentativa da rodada de novo: não relê (o modelo fica sem o dado).
      return {
        nome,
        situacao: registrada.situacao ?? PASSOS_DA_CHAMADA.FALHOU,
        chamadaId: registrada.chamadaId,
      };
    }

    const resultado = await executarChamada({
      tenantId,
      chamadaId: registrada.chamadaId,
      conversa,
      ferramenta: tipada,
      entrada: avaliado.entrada,
      ator: avaliado.ator,
    });

    return {
      nome,
      situacao: resultado.situacao,
      codigo: resultado.codigo,
      ...(resultado.saida !== null ? { saida: resultado.saida } : {}),
      chamadaId: registrada.chamadaId,
    };
  } catch (erro) {
    const codigo = codigoDoErroDeFerramenta(erro);

    console.warn(
      `${PREFIXO_DO_LOG} leitura do laço falhou: rodada ${rodadaId} (tenant ${tenantId}): ${codigo}`,
    );

    return { nome, situacao: PASSOS_DA_CHAMADA.FALHOU, codigo };
  }
}

/**
 * O laço da rodada: a primeira resposta pediu leituras elegíveis? Executa (até
 * `LEITURAS_POR_RODADA`, em sequência), manda o resultado ao modelo numa SEGUNDA e última chamada
 * e devolve a resposta final, com o custo somado (cada chamada já foi medida no C6 por quem
 * pede). Sem pedido de leitura elegível: a primeira resposta, sem chamada a mais (rodada sem
 * ferramenta não paga nada). A segunda barrada pelo teto (`semIA`): fica a primeira. Erro
 * transitório na segunda chamada sobe (a rodada se repete, como na primeira).
 *
 * @param {{
 *   resposta: any, elegiveis: string[], mensagens: { role: string, content: string }[],
 *   executar: (pedido: import('../pedidos.js').PedidoDeFerramenta) => Promise<ResultadoDaLeitura>,
 *   pedir: (mensagens: { role: string, content: string }[]) => Promise<any>,
 * }} rodada
 * @returns {Promise<{ resposta: any, laco: null | { leituras: { nome: string, situacao: string,
 *   codigo: string | null }[], chamadasExtras: number, tokens: unknown }, jaLidas: string[] }>}
 */
export async function lacoDaRodada({ resposta, elegiveis, mensagens, executar, pedir }) {
  const pedidos = resposta?.semIA ? [] : pedidosDoLaco(resposta?.texto, elegiveis);

  if (pedidos.length === 0) {
    return { resposta, laco: null, jaLidas: [] };
  }

  /** @type {ResultadoDaLeitura[]} */
  const resultados = [];

  for (const pedido of pedidos) {
    resultados.push(await executar(pedido));
  }

  const segunda = await pedir(mensagensDoLaco(mensagens, resposta.texto, resultados));
  const leituras = resultados.map((resultado) => ({
    nome: resultado.nome,
    situacao: resultado.situacao,
    codigo: resultado.codigo ?? null,
  }));
  const jaLidas = [...new Set(pedidos.map((pedido) => /** @type {string} */ (pedido.nome)))];

  if (segunda?.semIA) {
    return {
      resposta,
      laco: { leituras, chamadasExtras: 0, tokens: null },
      jaLidas,
    };
  }

  const custo =
    resposta.custoCentavos === null || segunda.custoCentavos === null
      ? (segunda.custoCentavos ?? null)
      : Number(resposta.custoCentavos ?? 0) + Number(segunda.custoCentavos ?? 0);

  return {
    resposta: { ...segunda, custoCentavos: custo },
    laco: {
      leituras,
      chamadasExtras: LIMITES_DO_LACO_DE_LEITURA.CHAMADAS_EXTRAS,
      tokens: segunda.tokens ?? null,
    },
    jaLidas,
  };
}
