import { describe, expect, it } from 'vitest';

import { ALVO_DA_CRIACAO } from '../constants.js';
import {
  alvoDaAutoria,
  camposProtegidos,
  erroDeCampoPreenchido,
  recusaDaGravacao,
} from './campos-pelo-bot.service.js';

/**
 * S2-AJ03 (`protegerPreenchidos`): a extração a cada turno nunca troca o que uma pessoa
 * preencheu; só o vazio e o que o próprio BOT escreveu (o nome do perfil do WhatsApp na criação
 * pelo canal, o dado que o cliente corrigiu) podem ser trocados.
 */

const BOT = '00000000-0000-4000-8000-0000000000b0';
const DONA = '00000000-0000-4000-8000-0000000000a1';
const SCHEMA = /** @type {any} */ ({
  campos: [
    { chave: 'nome', label: 'Nome' },
    { chave: 'cidade', label: 'Cidade' },
    { chave: 'porte', label: 'Porte' },
  ],
  definicoes: [{ id: 'def-porte', chave: 'porte' }],
});
const CAMPOS = {
  nativos: { nome: 'Joana Lima', cidade: 'Itu', email: 'j@ex.com' },
  customFields: { porte: 'grande' },
};

const alvo = (chave) => alvoDaAutoria(SCHEMA, CAMPOS, chave);

describe('camposProtegidos', () => {
  it('vazio grava; igual não grava; preenchido pelo BOT é trocado; por pessoa fica', () => {
    const resultado = camposProtegidos({
      campos: CAMPOS,
      atuais: { nome: '(11) 98765-4321', cidade: 'itu ', email: 'velho@ex.com', porte: null },
      // Nome: nunca mudou desde a criação pelo canal (BOT). E-mail: a dona escreveu.
      autores: new Map([
        [ALVO_DA_CRIACAO, BOT],
        ['email', DONA],
      ]),
      botId: BOT,
      alvo,
    });

    expect(resultado).toEqual({ bloqueados: ['email'], iguais: ['cidade'] });
  });

  it('pessoa criada por uma pessoa: o campo que nunca mudou é dela', () => {
    const resultado = camposProtegidos({
      campos: { nativos: { nome: 'Joana' }, customFields: {} },
      atuais: { nome: 'Jo' },
      autores: new Map([[ALVO_DA_CRIACAO, DONA]]),
      botId: BOT,
      alvo: (chave) => chave,
    });

    expect(resultado.bloqueados).toEqual(['nome']);
  });

  it('autor desconhecido (sistema, import, usuário removido): não troca', () => {
    const resultado = camposProtegidos({
      campos: { nativos: { nome: 'Joana' }, customFields: {} },
      atuais: { nome: 'Jo' },
      autores: new Map([['nome', null]]),
      botId: BOT,
      alvo: (chave) => chave,
    });

    expect(resultado.bloqueados).toEqual(['nome']);
  });

  it('o BOT corrigindo o que ele mesmo gravou antes (o cliente se corrigiu): troca', () => {
    const resultado = camposProtegidos({
      campos: CAMPOS,
      atuais: { porte: 'pequeno' },
      autores: new Map([
        ['customFields:def-porte', BOT],
        [ALVO_DA_CRIACAO, DONA],
      ]),
      botId: BOT,
      alvo,
    });

    expect(resultado).toEqual({ bloqueados: [], iguais: [] });
  });
});

describe('alvoDaAutoria', () => {
  it('nativo pela chave; personalizado pelo id da definição', () => {
    expect(alvo('nome')).toBe('nome');
    expect(alvo('porte')).toBe('customFields:def-porte');
  });
});

describe('recusaDaGravacao: preenchido no meio da gravação', () => {
  it('vira pendência com o rótulo e o valor extraído', () => {
    expect(recusaDaGravacao(erroDeCampoPreenchido(['cidade']), CAMPOS, SCHEMA)).toEqual({
      pendencias: [{ chave: 'cidade', rotulo: 'Cidade', valor: 'Itu', motivo: 'campo_preenchido' }],
      recusados: [],
    });
  });
});
