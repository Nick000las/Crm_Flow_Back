import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { HTTP_STATUS } from '#shared/constants/index.js';

import { AUTONOMIAS, LIMITES_DAS_FERRAMENTAS } from './constants.js';
import { definirFerramenta, descreverEntrada, menorAutonomia } from './definicao.js';
import { ErroDeFerramenta, erroHttpDaFerramenta } from './erros.js';
import { blocoDasFerramentas, comFerramentas, lerPedidosDeFerramenta } from './pedidos.js';
import { bytesDoJson, nomeParaAuditoria, sanearParaAuditoria } from './saneamento.js';

/** S2-A01 (C13): as partes puras do motor de ferramentas. */

const MOTIVO_MAXIMO = 200;
const QUATRO = 4;
const SOBRA = 10;
const NUMERO = 42;

const base = () => ({
  nome: 'mover_oportunidade',
  descricao: 'Move a oportunidade aberta para outra etapa.',
  entrada: z.object({
    etapaId: z.string().uuid().describe('a etapa de destino'),
    motivo: z.string().max(MOTIVO_MAXIMO).optional(),
  }),
  saida: z.object({ ok: z.boolean() }),
  modulo: 'crm',
  acaoC2: 'oportunidade.mover',
  executar: async () => ({ ok: true }),
});

describe('definirFerramenta', () => {
  it('aplica os padrões: BOT, sombra, reversível, 10 s e entrada strict', () => {
    const ferramenta = definirFerramenta(base());

    expect(ferramenta).toMatchObject({
      papel: 'BOT',
      autonomiaPadrao: AUTONOMIAS.SOMBRA,
      autonomiaMaxima: AUTONOMIAS.AUTONOMO,
      reversivel: true,
      idempotente: false,
      timeoutMs: LIMITES_DAS_FERRAMENTAS.TIMEOUT_PADRAO_MS,
      feature: null,
    });

    expect(ferramenta.entrada.safeParse({ etapaId: randomUUID(), extra: 1 }).success).toBe(false);
  });

  it('irreversível nunca passa de sombra', () => {
    const ferramenta = definirFerramenta({
      ...base(),
      reversivel: false,
      autonomiaPadrao: AUTONOMIAS.AUTONOMO,
    });

    expect(ferramenta.autonomiaMaxima).toBe(AUTONOMIAS.SOMBRA);
    expect(ferramenta.autonomiaPadrao).toBe(AUTONOMIAS.SOMBRA);
  });

  it.each([
    ['nome fora do formato', { nome: 'Mover Etapa' }],
    ['timeout acima do teto', { timeoutMs: LIMITES_DAS_FERRAMENTAS.TIMEOUT_MAXIMO_MS + 1 }],
    ['sem executar', { executar: undefined }],
    ['entrada que não é objeto', { entrada: z.string() }],
    ['chave desconhecida', { sql: 'DROP TABLE' }],
  ])('recusa definição com %s', (_, troca) => {
    expect(() => definirFerramenta({ ...base(), ...troca })).toThrow(TypeError);
  });

  it('descreve a entrada para o modelo', () => {
    expect(descreverEntrada(definirFerramenta(base()).entrada)).toEqual([
      '  - etapaId: id (uuid) — a etapa de destino',
      '  - motivo: texto (opcional)',
    ]);
  });

  it('menorAutonomia escolhe a mais restrita', () => {
    expect(menorAutonomia(AUTONOMIAS.AUTONOMO, AUTONOMIAS.SOMBRA)).toBe(AUTONOMIAS.SOMBRA);
    expect(menorAutonomia(AUTONOMIAS.DESLIGADO, AUTONOMIAS.AUTONOMO)).toBe(AUTONOMIAS.DESLIGADO);
  });
});

describe('pedidos do modelo', () => {
  it('lê os pedidos do JSON (com cerca) e separa os excedentes', () => {
    const texto = `\`\`\`json\n${JSON.stringify({
      decisao: 'responder',
      resposta: 'Ok',
      ferramentas: Array.from({ length: QUATRO }, (_, i) => i + 1).map((n) => ({
        nome: `f${n}`,
        entrada: { n },
      })),
    })}\n\`\`\``;
    const { pedidos, excedentes } = lerPedidosDeFerramenta(texto);

    expect(pedidos.map((p) => p.nome)).toEqual(['f1', 'f2', 'f3']);
    expect(excedentes.map((p) => p.nome)).toEqual(['f4']);
  });

  it.each([
    ['sem a chave', '{"decisao":"responder","resposta":"Oi"}'],
    ['JSON inválido', 'não é json'],
    ['ferramentas não é lista', '{"ferramentas":{"nome":"x"}}'],
    ['vazio', ''],
  ])('%s: nenhum pedido', (_, texto) => {
    expect(lerPedidosDeFerramenta(texto)).toEqual({ pedidos: [], excedentes: [] });
  });

  it('sem ferramentas, o prompt fica igual', () => {
    const mensagens = [{ role: 'system', content: 'S' }];

    expect(comFerramentas(mensagens, [])).toBe(mensagens);
  });

  it('com ferramentas, acrescenta o bloco só na mensagem de sistema', () => {
    const ferramenta = definirFerramenta(base());
    const mensagens = comFerramentas(
      [
        { role: 'system', content: 'S' },
        { role: 'user', content: 'U' },
      ],
      [ferramenta],
    );

    expect(mensagens[0].content).toContain(blocoDasFerramentas([ferramenta]));
    expect(mensagens[0].content).toContain('mover_oportunidade');
    expect(mensagens[1]).toEqual({ role: 'user', content: 'U' });
  });
});

describe('saneamento da auditoria', () => {
  it('mascara documento, corta texto e limita profundidade', () => {
    const longo = 'a'.repeat(LIMITES_DAS_FERRAMENTAS.TEXTO_NA_AUDITORIA + SOBRA);
    const saneado = /** @type {any} */ (
      sanearParaAuditoria({ cpf: 'CPF 529.982.247-25', longo, a: { b: { c: { d: { e: 1 } } } } })
    );

    expect(saneado.cpf).not.toContain('529.982.247-25');
    expect(saneado.longo).toHaveLength(LIMITES_DAS_FERRAMENTAS.TEXTO_NA_AUDITORIA + 1);
    expect(saneado.a.b.c.d).toBeNull();
  });

  it('mede bytes e nunca quebra com ciclo', () => {
    const ciclo = /** @type {any} */ ({});

    ciclo.eu = ciclo;

    expect(bytesDoJson({ a: 'é' })).toBe(Buffer.byteLength('{"a":"é"}'));
    expect(bytesDoJson(ciclo)).toBe(Number.POSITIVE_INFINITY);
  });

  it('nome do modelo vira código', () => {
    expect(nomeParaAuditoria("x'; DROP TABLE--")).toMatch(/^[a-z][a-z0-9_]*$/);
    expect(nomeParaAuditoria(NUMERO)).toBe('x_');
  });
});

describe('erros', () => {
  it('ErroDeFerramenta tem código e mensagem pública fixa', () => {
    const erro = new ErroDeFerramenta('sem_permissao');

    expect(erro.codigo).toBe('sem_permissao');
    expect(erro.message).toBe('O Assistente não tem permissão para esta ação');
  });

  it('erroHttpDaFerramenta mapeia para o contrato HTTP', () => {
    expect(erroHttpDaFerramenta('ja_decidida', { chamadaId: 'c1' })).toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
      code: 'RESOURCE_CONFLICT',
      details: { codigo: 'ja_decidida', chamadaId: 'c1' },
    });

    expect(erroHttpDaFerramenta('modulo_nao_contratado')).toMatchObject({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: 'MODULE_NOT_ENABLED',
    });
  });
});
