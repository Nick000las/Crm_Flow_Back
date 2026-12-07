/**
 * @file Testes da decisão sobre o erro da Meta na criação do template (classificação do C9).
 */
import { describe, expect, it } from 'vitest';

import { decidirDoErroDaMeta } from './erro-da-meta.js';

describe('decidirDoErroDaMeta', () => {
  it.each(['mensagem_invalida', 'template_invalido', 'limite_da_meta'])(
    '%s rejeita o template com motivo em português e guarda os códigos',
    (codigo) => {
      const decisao = decidirDoErroDaMeta({ codigo, codigoExterno: 'meta:100' });

      expect(decisao).toMatchObject({
        rejeitar: true,
        erroCodigo: codigo,
        erroExterno: 'meta:100',
      });

      expect(decisao.motivo).toMatch(/Meta/);
    },
  );

  it('subcódigo de nome repetido troca o motivo e nunca vaza texto da Meta', () => {
    const decisao = decidirDoErroDaMeta({
      codigo: 'mensagem_invalida',
      codigoExterno: 'meta:100:2388023',
    });

    expect(decisao.motivo).toBe('Já existe na Meta um template com este nome neste idioma.');
  });

  it.each([
    'rede',
    'indisponivel',
    'limite_taxa',
    'token_invalido',
    'conta_restrita',
    'canal_inativo',
  ])('%s não rejeita: o template segue como está', (codigo) => {
    expect(decidirDoErroDaMeta({ codigo })).toEqual({
      rejeitar: false,
      erroCodigo: codigo,
      erroExterno: null,
    });
  });
});
