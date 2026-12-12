/* eslint-disable no-magic-numbers -- timestamps de fixture */
import { describe, expect, it } from 'vitest';

import { WA_ID } from '../__fixtures__/index.js';
import { TIPOS_DA_MENSAGEM } from '../constants.js';
import { mapearMensagem } from '../services/entrada.service.js';

/**
 * S2-B06: o clique nos botões do lembrete volta pelo webhook como texto (o rótulo) e com o id do
 * botão, que é o que liga a resposta ao lembrete. Botão de resposta rápida de TEMPLATE (fora da
 * janela de 24 h) vem como `type: 'button'`, com `payload`.
 */

const SEGUNDOS = 1_765_000_000;
const AGORA = new Date((SEGUNDOS + 60) * 1000);
const ID = '0b7d0a3a-6f4e-4f55-9d1d-8a64d4a0c111';
const nomes = new Map();

const base = { id: 'wamid.b1', from: WA_ID, timestamp: String(SEGUNDOS) };

describe('resposta aos botões do lembrete na entrada', () => {
  it('botão da mensagem interativa: rótulo como texto e o id do botão', () => {
    const mensagem = mapearMensagem(
      {
        ...base,
        type: 'interactive',
        interactive: {
          type: 'button_reply',
          button_reply: { id: `lemb:${ID}:confirmar`, title: 'Confirmo' },
        },
      },
      nomes,
      AGORA,
    );

    expect(mensagem).toMatchObject({
      tipo: TIPOS_DA_MENSAGEM.TEXTO,
      conteudo: 'Confirmo',
      respostaId: `lemb:${ID}:confirmar`,
    });
  });

  it('botão de resposta rápida do template: `button.text` vira o texto e `payload` o id', () => {
    const mensagem = mapearMensagem(
      {
        ...base,
        type: 'button',
        button: { text: 'Quero remarcar', payload: `lemb:${ID}:remarcar` },
      },
      nomes,
      AGORA,
    );

    expect(mensagem).toMatchObject({
      tipo: TIPOS_DA_MENSAGEM.TEXTO,
      tipoExterno: 'button',
      conteudo: 'Quero remarcar',
      respostaId: `lemb:${ID}:remarcar`,
    });
  });

  it('texto digitado "Confirmo" não traz id (o cliente não age por digitar)', () => {
    const mensagem = mapearMensagem(
      { ...base, type: 'text', text: { body: 'Confirmo' } },
      nomes,
      AGORA,
    );

    expect(mensagem).toMatchObject({ conteudo: 'Confirmo', respostaId: null });
  });

  it('botão sem texto ou item de lista sem id: nada de id inventado', () => {
    const semTexto = mapearMensagem(
      { ...base, type: 'button', button: { payload: 'x' } },
      nomes,
      AGORA,
    );
    const lista = mapearMensagem(
      {
        ...base,
        type: 'interactive',
        interactive: { type: 'list_reply', list_reply: { title: 'Preço' } },
      },
      nomes,
      AGORA,
    );

    expect(semTexto?.conteudo).toBeNull();
    expect(lista).toMatchObject({ conteudo: 'Preço', respostaId: null });
  });
});
