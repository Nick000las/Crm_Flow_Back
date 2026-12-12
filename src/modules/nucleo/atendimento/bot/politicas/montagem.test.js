/**
 * Prova (S2-AJ05) que a injeção das políticas no prompt é cirúrgica: com tudo desligado o prompt
 * é idêntico ao de antes; ligada uma política, entra só a sua linha, depois das regras e antes do
 * formato JSON.
 */
import { describe, expect, it } from 'vitest';

import { montarMensagensParaIA } from '../decisao.js';
import { CABECALHO_DAS_POLITICAS, LINHA_DE_FECHAMENTO } from './prompt.js';

const CONTEXTO = {
  versao: 'v1',
  geradoEm: '2026-12-06T12:00:00.000Z',
  empresa: { nome: 'Clínica Fictícia', fuso: 'America/Sao_Paulo' },
  persona: { nomeAssistente: 'Ana', tom: 'neutro', usarEmoji: false, avisoAssistenteVirtual: '' },
  instrucoes: '',
  faq: [],
  dadosFixos: [],
  horario: null,
  mensagens: { boasVindas: null, foraDoHorario: null, encerramento: null },
};

const PRIMEIRA_MENSAGEM = 0;
const INICIO_DO_FORMATO = 'Responda SOMENTE com um objeto JSON';
const INICIO_DAS_REGRAS = 'Regras de resposta:';

const montar = (politicas) =>
  montarMensagensParaIA({
    contexto: CONTEXTO,
    humano: { disponivel: true, proximaAbertura: null },
    pessoa: null,
    catalogo: [],
    historico: [{ direcao: 'entrada', tipo: 'texto', texto: 'Oi' }],
    politicas,
  });

const DESLIGADAS = {
  fechamento: { conduzirProximoPasso: false },
  geografia: { ligada: false, convitePresencial: true, cidades: ['Campinas'] },
};

describe('políticas no prompt do bot (S2-AJ05)', () => {
  it('desligadas, o prompt é idêntico ao que sai sem o parâmetro (teste de regressão)', () => {
    const antes = montarMensagensParaIA({
      contexto: CONTEXTO,
      humano: { disponivel: true, proximaAbertura: null },
      pessoa: null,
      catalogo: [],
      historico: [{ direcao: 'entrada', tipo: 'texto', texto: 'Oi' }],
    });

    expect(montar(DESLIGADAS)).toEqual(antes);
    expect(montar(null)).toEqual(antes);
  });

  it('ligada uma política, o sistema ganha só o cabeçalho e a linha dela, antes do formato', () => {
    const desligado = montar(DESLIGADAS)[PRIMEIRA_MENSAGEM].content;
    const ligadoComFechamento = { ...DESLIGADAS, fechamento: { conduzirProximoPasso: true } };
    const ligado = montar(ligadoComFechamento)[PRIMEIRA_MENSAGEM].content;
    const bloco = `\n\n${CABECALHO_DAS_POLITICAS}\n${LINHA_DE_FECHAMENTO}`;

    expect(ligado).toContain(`${CABECALHO_DAS_POLITICAS}\n${LINHA_DE_FECHAMENTO}`);
    expect(ligado.replace(bloco, '')).toBe(desligado);
    expect(ligado.indexOf(INICIO_DAS_REGRAS)).toBeLessThan(ligado.indexOf(CABECALHO_DAS_POLITICAS));
    expect(ligado.indexOf(LINHA_DE_FECHAMENTO)).toBeLessThan(ligado.indexOf(INICIO_DO_FORMATO));
  });

  it('a regra geográfica entra com as cidades, e o histórico segue igual', () => {
    const politicas = {
      ...DESLIGADAS,
      geografia: { ligada: true, convitePresencial: true, cidades: ['Valinhos', 'Vinhedo'] },
    };
    const mensagens = montar(politicas);

    expect(mensagens[PRIMEIRA_MENSAGEM].content).toContain('"Valinhos", "Vinhedo"');
    expect(mensagens.slice(1)).toEqual(montar(DESLIGADAS).slice(1));
  });
});
