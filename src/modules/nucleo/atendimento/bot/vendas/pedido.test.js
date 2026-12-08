import { describe, expect, it } from 'vitest';

import { interpretarExtras, separarProposta } from './extracao.js';
import { blocoDeVendas, comPedidoDeVendas, conferirVendas } from './pedido.js';

const CAMPOS = [
  { chave: 'email', rotulo: 'E-mail', tipo: 'email', opcoes: null },
  { chave: 'telefone', rotulo: 'Telefone', tipo: 'telefone', opcoes: null },
  {
    chave: 'porte',
    rotulo: 'Porte',
    tipo: 'selecao',
    opcoes: [
      { chave: 'pequeno', rotulo: 'Pequeno' },
      { chave: 'grande', rotulo: 'Grande' },
    ],
  },
];
const CONTEXTO = { instrucoes: '', faq: [], dadosFixos: [] };
const PLANO = 9990;
const CATALOGO = [{ nome: 'Plano', descricao: null, preco: { centavos: PLANO, aPartirDe: false } }];

describe('blocoDeVendas: o pedido ao modelo (ENT-14, VEN-01, VEN-04)', () => {
  it('lista só os campos dados (os liberados ao BOT), com a situação e as opções', () => {
    const bloco = blocoDeVendas({ campos: CAMPOS, pessoa: { campos: { email: 'a@b.com' } } });

    expect(bloco).toContain('- email: E-mail (email; preenchido)');
    expect(bloco).toContain('- telefone: Telefone (telefone; vazio)');
    expect(bloco).toContain('opções: pequeno (Pequeno), grande (Grande)');
    expect(bloco).toContain('"dados"');
    expect(bloco).toContain('"leadQuente"');
    expect(bloco).toContain('qualifique');
    expect(bloco).toContain('Nunca calcule total');
    expect(bloco).not.toContain('cpf');
  });

  it('sem campo liberado: não pede `dados` nem lista campo', () => {
    const bloco = blocoDeVendas({ campos: [], pessoa: null });

    expect(bloco).not.toContain('"dados"');
    expect(bloco).not.toContain('Campos do cadastro');
    expect(bloco).toContain('"leadQuente"');
  });

  it('acrescenta o bloco só na mensagem de sistema', () => {
    const mensagens = comPedidoDeVendas(
      [
        { role: 'system', content: 'Base' },
        { role: 'user', content: 'Oi' },
      ],
      { campos: CAMPOS, pessoa: null },
    );

    expect(mensagens[0].content.startsWith('Base\n\nVendas:')).toBe(true);
    expect(mensagens[1]).toEqual({ role: 'user', content: 'Oi' });
  });
});

describe('interpretarExtras', () => {
  it('descarta chave fora da lista e valor vazio; seleção vira a chave da opção', () => {
    const texto = JSON.stringify({
      decisao: 'responder',
      resposta: 'ok',
      dados: { email: ' a@b.com ', cpf: '123', telefone: '', porte: 'Grande' },
      leadQuente: true,
      resumoDoLead: ' Quer o plano para já. ',
    });

    expect(interpretarExtras(texto, CAMPOS)).toEqual({
      dados: { email: 'a@b.com', porte: 'grande' },
      leadQuente: true,
      resumoDoLead: 'Quer o plano para já.',
      tags: [],
    });
  });

  it('JSON sem extras ou ilegível: nada', () => {
    expect(interpretarExtras('{"decisao":"responder","resposta":"x"}', CAMPOS)).toEqual({
      dados: {},
      leadQuente: false,
      resumoDoLead: null,
      tags: [],
    });

    expect(interpretarExtras('não é json', CAMPOS).dados).toEqual({});
  });
});

describe('separarProposta: o bot só preenche campo vazio', () => {
  it('vazio grava; igual descarta; diferente vai ao atendente', () => {
    const pessoa = { campos: { email: 'x@y.com', telefone: '11987654321', porte: null } };
    const { aGravar, pendencias } = separarProposta(
      { email: 'novo@y.com', telefone: '(11) 98765-4321', porte: 'grande' },
      CAMPOS,
      pessoa,
    );

    expect(aGravar).toEqual({ porte: 'grande' });

    expect(pendencias).toEqual([
      {
        chave: 'email',
        rotulo: 'E-mail',
        valor: 'novo@y.com',
        motivo: 'valor_diferente_do_cadastro',
      },
    ]);
  });
});

describe('conferirVendas', () => {
  const entrada = (texto) => ({
    texto,
    contexto: CONTEXTO,
    catalogo: CATALOGO,
    historico: [],
    campos: CAMPOS,
    pessoa: null,
  });

  it('resposta com preço fora do catálogo vira transbordo e não sai', () => {
    const texto = JSON.stringify({ decisao: 'responder', resposta: 'Sai por R$ 79,90' });
    const conferida = conferirVendas(
      { decisao: 'responder', resposta: 'Sai por R$ 79,90' },
      entrada(texto),
    );

    expect(conferida).toMatchObject({
      decisao: 'transbordar',
      resposta: null,
      motivo: 'preco_fora_do_catalogo',
    });
  });

  it('preço do catálogo segue; extras vêm junto', () => {
    const texto = JSON.stringify({
      decisao: 'responder',
      resposta: 'O plano é R$ 99,90',
      dados: { email: 'a@b.com' },
    });
    const conferida = conferirVendas(
      { decisao: 'responder', resposta: 'O plano é R$ 99,90' },
      entrada(texto),
    );

    expect(conferida.decisao).toBe('responder');
    expect(conferida.resposta).toBe('O plano é R$ 99,90');
    expect(conferida).not.toHaveProperty('motivo');
    expect(conferida.vendas.dados).toEqual({ email: 'a@b.com' });
  });
});
