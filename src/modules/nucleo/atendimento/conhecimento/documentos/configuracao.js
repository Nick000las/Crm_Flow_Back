/**
 * @file Regras puras da configuração de um documento da base (S2-C05): a validade vira o fim do
 * dia certo, a data volta como AAAA-MM-DD para a tela e para a auditoria, e as diferenças entre o
 * atual e o novo viram linhas de auditoria. Sem banco e sem efeito colateral.
 */
import { CATEGORIAS_DO_DOCUMENTO, VALIDADE_DO_DOCUMENTO } from './constants.js';

const FORMATO_DATA = /^(\d{4})-(\d{2})-(\d{2})$/u;

const formatadorDoDia = new Intl.DateTimeFormat('en-CA', {
  timeZone: VALIDADE_DO_DOCUMENTO.FUSO,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/**
 * Data de calendário real no formato AAAA-MM-DD (30/02 não passa) dentro da faixa do produto.
 *
 * @param {unknown} texto
 * @returns {boolean}
 */
export function dataDeCalendarioValida(texto) {
  if (typeof texto !== 'string') {
    return false;
  }

  const partes = FORMATO_DATA.exec(texto);

  if (!partes) {
    return false;
  }

  const [ano, mes, dia] = [Number(partes[1]), Number(partes[2]), Number(partes[3])];
  const data = new Date(Date.UTC(ano, mes - 1, dia));
  const real =
    data.getUTCFullYear() === ano && data.getUTCMonth() === mes - 1 && data.getUTCDate() === dia;

  return real && ano >= VALIDADE_DO_DOCUMENTO.ANO_MINIMO && ano <= VALIDADE_DO_DOCUMENTO.ANO_MAXIMO;
}

/**
 * O instante em que a validade vence: o fim do dia informado, no fuso do produto.
 *
 * @param {string | null} dataTexto  AAAA-MM-DD ou `null` (sem validade)
 * @returns {Date | null}
 */
export function validoAteDaData(dataTexto) {
  if (dataTexto === null) {
    return null;
  }

  return new Date(`${dataTexto}T23:59:59.999${VALIDADE_DO_DOCUMENTO.DESLOCAMENTO_FIM_DO_DIA}`);
}

/**
 * A data de calendário (AAAA-MM-DD) de um instante, no fuso do produto. Vence no fim do dia, então
 * o dia que a tela mostra é o do instante gravado.
 *
 * @param {Date | string | null | undefined} instante
 * @returns {string | null}
 */
export function dataDeCalendario(instante) {
  if (!instante) {
    return null;
  }

  return formatadorDoDia.format(new Date(instante));
}

/**
 * Situação do documento: `vencido` quando a validade já passou (e o documento não está
 * arquivado); `arquivado` ou `vigente` nos demais casos.
 *
 * @param {{ arquivadoEm: Date | string | null, validoAte: Date | string | null }} documento
 * @param {Date} agora
 * @returns {'arquivado' | 'vencido' | 'vigente'}
 */
export function situacaoDeUso(documento, agora) {
  if (documento.arquivadoEm) {
    return 'arquivado';
  }

  if (documento.validoAte && new Date(documento.validoAte) <= agora) {
    return 'vencido';
  }

  return 'vigente';
}

/**
 * As mudanças entre a configuração atual e a pedida, uma linha de auditoria por campo que mudou.
 * Categoria nula conta como `geral`. Sem mudança, lista vazia.
 *
 * @param {{ validoAte: Date | string | null, arquivadoEm: Date | string | null,
 *   categoria: string | null }} atual
 * @param {{ validoAte: string | null, arquivado: boolean, categoria: string }} pedido
 * @returns {{ campo: 'validade' | 'arquivamento' | 'categoria', antes: string | null,
 *   depois: string | null }[]}
 */
export function diferencasDaConfiguracao(atual, pedido) {
  const diferencas = [];
  const validadeAtual = dataDeCalendario(atual.validoAte);
  const arquivadoAtual = Boolean(atual.arquivadoEm);
  const categoriaAtual = atual.categoria ?? CATEGORIAS_DO_DOCUMENTO.GERAL;

  if (validadeAtual !== pedido.validoAte) {
    diferencas.push({ campo: 'validade', antes: validadeAtual, depois: pedido.validoAte });
  }

  if (arquivadoAtual !== pedido.arquivado) {
    diferencas.push({
      campo: 'arquivamento',
      antes: arquivadoAtual ? 'arquivado' : 'ativo',
      depois: pedido.arquivado ? 'arquivado' : 'ativo',
    });
  }

  if (categoriaAtual !== pedido.categoria) {
    diferencas.push({ campo: 'categoria', antes: categoriaAtual, depois: pedido.categoria });
  }

  return diferencas;
}
