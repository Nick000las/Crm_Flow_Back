import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { MODULES } from '#api/modules.js';
import { registrarModulos } from '#core/registry/modules.js';
import { assertModule } from '#core/types/module.js';

import {
  acharChaveDeConfiguracao,
  assertChavesDeConfiguracao,
  listarChavesDeConfiguracao,
} from './registro.js';

const VERSAO_2 = 2;

const valida = () => ({
  id: 'mod.assunto.item',
  descricao: 'Uma chave',
  esquema: z.number().int(),
  versaoEsquema: 1,
  padroes: { generico: 1 },
});

describe('contrato das chaves de configuração', () => {
  it('aceita chave válida e módulo sem chaves', () => {
    expect(() => assertChavesDeConfiguracao('mod', [valida()])).not.toThrow();
    expect(() => assertChavesDeConfiguracao('mod', undefined)).not.toThrow();
  });

  it.each([
    ['não é array', {}, /deve ser um array/],
    ['id sem o prefixo do módulo', [{ ...valida(), id: 'outro.item' }], /começar com "mod\."/],
    ['id com maiúscula', [{ ...valida(), id: 'mod.Item' }], /minúsculas/],
    ['sem descrição', [{ ...valida(), descricao: '' }], /descricao/],
    ['sem esquema Zod', [{ ...valida(), esquema: {} }], /esquema/],
    ['versão do esquema 0', [{ ...valida(), versaoEsquema: 0 }], /versaoEsquema/],
    ['versão 2 sem migrar', [{ ...valida(), versaoEsquema: VERSAO_2 }], /migrar/],
    ['sem padrão genérico', [{ ...valida(), padroes: { clinica: 1 } }], /padroes\.generico/],
    [
      'segmento desconhecido',
      [{ ...valida(), padroes: { generico: 1, padaria: 1 } }],
      /segmento desconhecido/,
    ],
    [
      'padrão fora do esquema',
      [{ ...valida(), padroes: { generico: 'um' } }],
      /não passa no próprio esquema/,
    ],
    ['chave repetida', [valida(), valida()], /repetida/],
  ])('recusa %s', (_caso, chaves, erro) => {
    expect(() => assertChavesDeConfiguracao('mod', chaves)).toThrow(erro);
  });

  it('assertModule confere as chaves do módulo no boot', () => {
    const modulo = {
      key: 'mod',
      name: 'Mod',
      registerRoutes() {},
      configuracoes: [{ ...valida(), padroes: { generico: 'x' } }],
    };

    expect(() => assertModule(modulo)).toThrow(/não passa no próprio esquema/);
  });

  it('acha as chaves reais do CRM pelo id, com o módulo dono', () => {
    registrarModulos(MODULES.map(assertModule));

    const ids = listarChavesDeConfiguracao().map((chave) => chave.id);

    expect(ids).toEqual(expect.arrayContaining(['crm.funis.limite', 'crm.funis.modelos']));
    expect(acharChaveDeConfiguracao('crm.funis.limite')).toMatchObject({ modulo: 'crm' });
    expect(acharChaveDeConfiguracao('crm.nao_existe')).toBeNull();
  });
});
