/**
 * @file Montagem do resumo da conversa para a ficha (S1-B10): pedido mascarado e delimitado,
 * leitura da resposta e alternativa sem IA.
 */
import { describe, expect, it } from 'vitest';

import { LIMITES_DO_RESUMO_DA_CONVERSA as LIMITES } from './constants.js';
import {
  pedidoDoResumoDaConversa,
  resumoDaIA,
  resumoSemIA,
  temFalaDoCliente,
  textoParaAFicha,
} from './resumo.js';

const SOBRA = 2;
const CPF_VALIDO = '529.982.247-25';

/** @param {string} direcao @param {string | null} conteudo */
const msg = (direcao, conteudo, transcricao = null) => ({ direcao, conteudo, transcricao });

describe('pedidoDoResumoDaConversa', () => {
  it('mascara o CPF, delimita a fala do cliente e não leva nada além da conversa', () => {
    const [sistema, usuario] = pedidoDoResumoDaConversa([
      msg('entrada', `Meu CPF é ${CPF_VALIDO}, quero o plano`),
      msg('saida', 'Certo, o plano custa R$ 99,90.'),
    ]);

    expect(sistema.role).toBe('system');
    expect(sistema.content).toContain('ficha do cliente');
    expect(usuario.content).not.toContain(CPF_VALIDO);
    expect(usuario.content).toContain('<mensagem_do_cliente>');
    expect(usuario.content).toContain('Empresa: Certo, o plano custa R$ 99,90.');
  });

  it('usa a transcrição do áudio e pula mensagem sem texto', () => {
    const [, usuario] = pedidoDoResumoDaConversa([
      msg('entrada', null, 'quero orçamento'),
      msg('entrada', null),
    ]);

    expect(usuario.content).toContain('quero orçamento');
    expect(usuario.content.match(/Cliente:/gu)).toHaveLength(1);
  });
});

describe('temFalaDoCliente', () => {
  it('só mensagens da empresa ou sem texto: não há o que resumir', () => {
    expect(temFalaDoCliente([msg('saida', 'Até logo!')])).toBe(false);
    expect(temFalaDoCliente([msg('entrada', '  ')])).toBe(false);
    expect(temFalaDoCliente([msg('entrada', 'oi')])).toBe(true);
  });
});

describe('resumoDaIA', () => {
  it('tira marcadores, mascara de novo e limita as linhas', () => {
    const linhas = Array.from({ length: LIMITES.LINHAS_DA_IA + SOBRA }, (_, i) => `- linha ${i}`);
    const texto = resumoDaIA([`- CPF ${CPF_VALIDO}`, ...linhas].join('\n'));

    expect(texto).not.toContain(CPF_VALIDO);
    expect(texto.startsWith('CPF ')).toBe(true);
    expect(texto.split('\n')).toHaveLength(LIMITES.LINHAS_DA_IA);
  });

  it('vazio: null', () => {
    expect(resumoDaIA('  \n - ')).toBeNull();
  });
});

describe('alternativa sem IA', () => {
  it('as últimas falas do cliente, mascaradas, dentro do limite do CRM', () => {
    const mensagens = [
      ...Array.from({ length: LIMITES.FALAS_SEM_IA + 1 }, (_, i) => msg('entrada', `fala ${i}`)),
      msg('entrada', `CPF ${CPF_VALIDO}`),
      msg('saida', 'resposta'),
    ];
    const texto = resumoSemIA(mensagens);

    expect(texto).not.toContain('fala 0');
    expect(texto).not.toContain('fala 1');
    expect(texto).not.toContain(CPF_VALIDO);
    expect(texto).not.toContain('resposta');
    expect(texto.length).toBeLessThanOrEqual(LIMITES.CARACTERES_DO_RESUMO);
  });

  it('textoParaAFicha: com IA, o da IA; sem, a alternativa', () => {
    const mensagens = [msg('entrada', 'quero o plano')];

    expect(textoParaAFicha(mensagens, 'Quer o plano.')).toEqual({
      origem: 'ia',
      resumo: 'Quer o plano.',
    });

    expect(textoParaAFicha(mensagens, null).origem).toBe('mensagens');
    expect(textoParaAFicha(mensagens, null).resumo).toContain('quero o plano');
  });
});
