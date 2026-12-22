/* eslint-disable no-magic-numbers -- posições, limites e contagens de fixture */
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { nosDoGatilhoEmDiante } from './grafo.schema.js';
import { validarGrafo } from './validador.js';

const ler = (nome) =>
  JSON.parse(readFileSync(new URL(`../../__fixtures__/${nome}`, import.meta.url), 'utf8'));
const CATALOGO = ler('fluxo-exemplo.catalogo.json');
const OUTRO_ID = '99999999-9999-4999-8999-999999999999';

/** O exemplo com uma mudança; `no(id)` acha o nó na cópia. */
function com(mudar) {
  const grafo = ler('fluxo-exemplo.json');

  mudar(grafo, (id) => grafo.nos.find((item) => item.id === id));

  return validarGrafo(grafo, CATALOGO);
}

const codigos = (itens) => itens.map((item) => item.codigo);

describe('validarGrafo', () => {
  it('aceita o exemplo com os sete tipos, inclusive com ciclo', () => {
    const resultado = com(() => {});

    expect(resultado).toMatchObject({
      valido: true,
      publicavel: true,
      erros: [],
      pendencias: [],
      avisos: [],
    });

    expect(new Set(resultado.grafo.nos.map((no) => no.tipo)).size).toBe(7);
    expect(resultado.grafo).toEqual(ler('fluxo-exemplo.json'));
  });

  it.each([
    [null],
    ['texto'],
    [[]],
    [{}],
    [{ esquema: 2, nos: [], arestas: [], fim: {} }],
    [{ esquema: 1, nos: [null], arestas: 'x', fim: null }],
  ])('formato que nem é fluxo (%j) é erro, sem lançar', (valor) => {
    const resultado = validarGrafo(valor, CATALOGO);

    expect(resultado).toMatchObject({ valido: false, publicavel: false, grafo: null });
    expect(new Set(codigos(resultado.erros))).toEqual(new Set(['formato_invalido']));
  });

  it.each([
    ['chave a mais no nó', (_, no) => (no('cidade').extra = 1), 'cidade', null],
    ['chave a mais nos dados', (_, no) => (no('cidade').dados.extra = 1), 'cidade', null],
    ['tipo desconhecido', (_, no) => (no('cidade').tipo = 'outro'), 'cidade', 'tipo'],
    [
      'botão longo demais',
      (_, no) => (no('assunto').dados.resposta.opcoes[0].titulo = 'x'.repeat(21)),
      'assunto',
      'resposta.opcoes.0.titulo',
    ],
    [
      'opção com o id da saída padrão',
      (_, no) => (no('assunto').dados.resposta.opcoes[0].id = 'padrao'),
      'assunto',
      'resposta.opcoes.0.id',
    ],
    [
      'opções na resposta livre',
      (_, no) => (no('assunto').dados.resposta.tipo = 'livre'),
      'assunto',
      'resposta.opcoes',
    ],
    ['condição sem ramos', (_, no) => (no('interesse').dados.ramos = []), 'interesse', 'ramos'],
    [
      'parâmetro da agenda na ação do CRM',
      (_, no) => (no('etiqueta').dados.parametros = { servicoId: OUTRO_ID }),
      'etiqueta',
      'parametros',
    ],
  ])('%s é erro de formato no nó', (_, mudar, noId, campo) => {
    const { erros, valido } = com(mudar);

    expect(valido).toBe(false);
    expect(erros[0]).toMatchObject({ codigo: 'formato_invalido', noId, campo, arestaId: null });
    expect(erros[0].mensagem).not.toMatch(/invalid|required|unrecognized/iu);
  });

  it('cobra os limites de 40 nós e 80 arestas', () => {
    const nos = (grafo) => {
      const modelo = grafo.nos.at(-1);

      while (grafo.nos.length < 41) {
        grafo.nos.push({ ...modelo, id: `n${grafo.nos.length}` });
      }
    };
    const arestas = (grafo) => {
      while (grafo.arestas.length < 81) {
        grafo.arestas.push({ ...grafo.arestas[0], id: `a${grafo.arestas.length}` });
      }
    };

    expect(com(nos).erros[0]).toMatchObject({ codigo: 'formato_invalido', campo: 'nos' });
    expect(com(arestas).erros[0]).toMatchObject({ codigo: 'formato_invalido', campo: 'arestas' });
  });

  it.each([
    ['sem início', (grafo) => grafo.nos.shift(), 'gatilho_unico'],
    [
      'dois inícios',
      (grafo) => grafo.nos.push({ ...grafo.nos[0], id: 'inicio-2' }),
      'gatilho_unico',
    ],
    ['nó repetido', (grafo) => grafo.nos.push(grafo.nos.at(-1)), 'no_repetido'],
    ['aresta repetida', (grafo) => (grafo.arestas[1].id = 'ligacao-1'), 'aresta_repetida'],
    ['destino inexistente', (grafo) => (grafo.arestas[1].para = 'nada'), 'aresta_sem_no'],
    ['volta ao início', (grafo) => (grafo.arestas[7].para = 'inicio'), 'aresta_para_o_gatilho'],
    ['saída inexistente', (grafo) => (grafo.arestas[2].saida = 'x'), 'saida_inexistente'],
    ['saída repetida', (grafo) => (grafo.arestas[3].saida = 'orcamento'), 'saida_repetida'],
    [
      'transbordo com saída',
      (grafo) => grafo.arestas.push({ id: 'z', de: 'equipe', saida: 'padrao', para: 'despedida' }),
      'saida_inexistente',
    ],
  ])('ligação errada: %s', (_, mudar, codigo) => {
    const resultado = com(mudar);

    expect(resultado.valido).toBe(false);
    expect(codigos(resultado.erros)).toContain(codigo);
  });

  it.each([
    [(_, no) => (no('cidade').dados.campo = 'cpf'), 'campo_inexistente', 'campo'],
    [
      (_, no) => (no('etiqueta').dados.ferramenta = 'nada'),
      'ferramenta_indisponivel',
      'ferramenta',
    ],
    [
      (_, no) => (no('horarios').dados.ferramenta = 'etiquetar'),
      'ferramenta_de_outro_tipo',
      'ferramenta',
    ],
    [
      (_, no) => (no('etiqueta').dados.parametros.etiquetaId = OUTRO_ID),
      'etiqueta_inexistente',
      'parametros.etiquetaId',
    ],
    [
      (_, no) => (no('negocio').dados.parametros.pipelineId = OUTRO_ID),
      'funil_inexistente',
      'parametros.pipelineId',
    ],
    [
      (_, no) => (no('negocio').dados.parametros.etapa = 'x'),
      'etapa_inexistente',
      'parametros.etapa',
    ],
    [
      (_, no) => (no('horarios').dados.parametros.servicoId = OUTRO_ID),
      'servico_inexistente',
      'parametros.servicoId',
    ],
    [(_, no) => (no('equipe').dados.filaId = OUTRO_ID), 'fila_inexistente', 'filaId'],
  ])('referência fora do catálogo é erro (%#)', (mudar, codigo, campo) => {
    const { erros } = com(mudar);

    expect(erros).toHaveLength(1);
    expect(erros[0]).toMatchObject({ codigo, campo });
  });

  it('módulo desligado: com a lista vazia, a referência é erro', () => {
    const semAgenda = {
      ...CATALOGO,
      ferramentas: CATALOGO.ferramentas.filter((item) => item.tipoDeNo !== 'schedule_action'),
      servicos: [],
    };

    expect(codigos(validarGrafo(ler('fluxo-exemplo.json'), semAgenda).erros)).toEqual([
      'servico_inexistente',
      'ferramenta_indisponivel',
    ]);
  });

  it.each([
    ['bloco solto', (grafo) => grafo.arestas.splice(10, 1), 'no_solto', 'equipe', null],
    [
      'ramo sem destino',
      (grafo) => grafo.arestas.splice(9, 1),
      'saida_sem_destino',
      'interesse',
      'senao',
    ],
    [
      'opção sem destino',
      (grafo) => grafo.arestas.splice(3, 1),
      'saida_sem_destino',
      'assunto',
      'avaliacao',
    ],
    [
      'início sem destino',
      (grafo) => grafo.arestas.splice(0, 1),
      'saida_sem_destino',
      'inicio',
      'padrao',
    ],
    [
      'pergunta em branco',
      (_, no) => (no('cidade').dados.texto = ' '),
      'texto_vazio',
      'cidade',
      'texto',
    ],
    [
      'ação sem ferramenta',
      (_, no) => (no('etiqueta').dados.ferramenta = ''),
      'sem_ferramenta',
      'etiqueta',
      'ferramenta',
    ],
    [
      'etapa sem funil',
      (_, no) => delete no('negocio').dados.parametros.pipelineId,
      'etapa_sem_funil',
      'negocio',
      'parametros.pipelineId',
    ],
    [
      'opções iguais',
      (_, no) => (no('assunto').dados.resposta.opcoes[1].titulo = 'orçamento'),
      'opcoes_repetidas',
      'assunto',
      'resposta.opcoes',
    ],
    [
      'quando usar curto',
      (_, no) => (no('inicio').dados.quandoUsar = 'oi'),
      'quando_usar_curto',
      null,
      'quandoUsar',
    ],
  ])('incompleto é pendência, não erro: %s', (_, mudar, codigo, noId, campo) => {
    const resultado = com(mudar);

    expect(resultado).toMatchObject({ valido: true, publicavel: false, erros: [] });

    expect(resultado.pendencias).toContainEqual(
      expect.objectContaining({ codigo, noId, campo, arestaId: null }),
    );
  });

  it('nó sem a saída padrão ligada termina a rotina, sem pendência', () => {
    // Pergunta com opções e nenhuma ligação também é um fim.
    const resultado = com((grafo) => {
      grafo.nos = grafo.nos.slice(0, 3);
      grafo.arestas = grafo.arestas.slice(0, 2);
    });

    expect(resultado).toMatchObject({ publicavel: true });
  });

  it('limita a autonomia ao teto da ferramenta e avisa', () => {
    const resultado = com((_, no) => {
      no('duvidas').dados.ferramentas = [{ nome: 'atribuir_responsavel', autonomia: 'autonomo' }];
    });

    expect(codigos(resultado.avisos)).toEqual(['ferramenta_nao_liberada', 'autonomia_reduzida']);
    expect(resultado.publicavel).toBe(true);

    expect(resultado.grafo.nos.find((no) => no.id === 'duvidas').dados.ferramentas).toEqual([
      { nome: 'atribuir_responsavel', autonomia: 'sombra' },
    ]);
  });

  it('a fila escolhida gera só aviso', () => {
    const resultado = com((_, no) => (no('equipe').dados.filaId = CATALOGO.filas[0].id));

    expect(resultado.publicavel).toBe(true);

    expect(resultado.avisos).toEqual([
      expect.objectContaining({ codigo: 'fila_sem_efeito', noId: 'equipe', campo: 'filaId' }),
    ]);
  });
});

describe('nosDoGatilhoEmDiante', () => {
  it('visita cada nó uma vez, na ordem das saídas', () => {
    expect(nosDoGatilhoEmDiante(ler('fluxo-exemplo.json')).map((no) => no.id)).toEqual([
      'inicio',
      'cidade',
      'assunto',
      'etiqueta',
      'interesse',
      'negocio',
      'equipe',
      'despedida',
      'horarios',
      'duvidas',
    ]);
  });
});
