/**
 * @file Testes das regras puras da assinatura do atendente (S2-G08): o nome limpo, a precedência
 * entre a preferência do usuário e o padrão do tenant, e o formato "*Nome:* texto".
 */
import { describe, expect, it } from 'vitest';

import {
  aplicarAssinatura,
  assinaturaAtiva,
  LIMITE_DO_NOME_NA_ASSINATURA,
  nomeParaAssinatura,
} from './assinatura.js';

const EXCESSO = 20;

describe('nomeParaAssinatura', () => {
  it('devolve o nome como está quando é simples', () => {
    expect(nomeParaAssinatura('Ana Souza')).toBe('Ana Souza');
  });

  it('tira formatação do WhatsApp e quebras de linha, sem deixar espaço duplo', () => {
    expect(nomeParaAssinatura('  *Ana*\n_Souza_ ~x~ `y`  ')).toBe('Ana Souza x y');
  });

  it('corta no limite', () => {
    const longo = 'A'.repeat(LIMITE_DO_NOME_NA_ASSINATURA + EXCESSO);

    expect(nomeParaAssinatura(longo)).toHaveLength(LIMITE_DO_NOME_NA_ASSINATURA);
  });

  it('sem nome útil, não assina (null)', () => {
    expect(nomeParaAssinatura(null)).toBeNull();
    expect(nomeParaAssinatura(undefined)).toBeNull();
    expect(nomeParaAssinatura('   ')).toBeNull();
    expect(nomeParaAssinatura('***')).toBeNull();
  });
});

describe('assinaturaAtiva (preferência do usuário ganha do padrão do tenant)', () => {
  it('sem preferência, vale o padrão do tenant', () => {
    expect(assinaturaAtiva({ doUsuario: null, doTenant: true })).toBe(true);
    expect(assinaturaAtiva({ doUsuario: undefined, doTenant: false })).toBe(false);
  });

  it('a preferência do usuário vence o padrão nos dois sentidos', () => {
    expect(assinaturaAtiva({ doUsuario: false, doTenant: true })).toBe(false);
    expect(assinaturaAtiva({ doUsuario: true, doTenant: false })).toBe(true);
  });

  it('sem nenhum dos dois (padrão ausente), fica desligada', () => {
    expect(assinaturaAtiva({})).toBe(false);
    expect(assinaturaAtiva({ doUsuario: null, doTenant: null })).toBe(false);
  });
});

describe('aplicarAssinatura', () => {
  it('põe o nome em negrito com dois pontos, antes do texto', () => {
    expect(aplicarAssinatura('Bom dia! Posso ajudar?', 'Ana')).toBe(
      '*Ana:* Bom dia! Posso ajudar?',
    );
  });
});
