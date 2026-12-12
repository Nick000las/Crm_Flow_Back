/**
 * @file Testes unitários das etiquetas de conversa (S2-A07): o schema do filtro, as regras do
 * service com o repository dublado (visibilidade, erros claros, aviso só quando muda) e a
 * ferramenta `etiquetar` do bot (definição válida, entrada estrita, o bot nunca cria etiqueta).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { AppError } from '#core/errors/app-error.js';
import { HTTP_STATUS } from '#shared/constants/index.js';

import { AUTONOMIAS, CODIGOS_DA_FERRAMENTA } from '../ferramentas/constants.js';
import { definirFerramenta } from '../ferramentas/definicao.js';
import { ErroDeFerramenta } from '../ferramentas/erros.js';
import etiquetar from '../ferramentas/etiquetar.ferramenta.js';
import { buscarResponsavelDaConversa } from '../inbox/adapters/tempo-real.repository.js';
import { avisarConversa } from '../inbox/tempo-real.publico.js';
import {
  aplicarEtiqueta,
  atualizarEtiqueta,
  buscarEtiquetaPeloNome,
  criarEtiqueta,
  removerEtiqueta,
} from './adapters/etiquetas.repository.js';
import {
  LIMITES_DAS_ETIQUETAS,
  MODOS_DO_FILTRO_DE_ETIQUETAS,
  RESULTADOS_DA_ETIQUETA,
} from './constants.js';
import { filtroDeEtiquetasSchema } from './schemas/etiquetas.schema.js';
import {
  criarEtiquetaDoCatalogo,
  editarEtiquetaDoCatalogo,
  etiquetarConversa,
  etiquetarPeloBot,
  tirarEtiquetaDaConversa,
} from './services/etiquetas.service.js';

vi.mock('./adapters/etiquetas.repository.js', () => ({
  aplicarEtiqueta: vi.fn(),
  atualizarEtiqueta: vi.fn(),
  buscarEtiquetaPeloNome: vi.fn(),
  contarConversasPorEtiqueta: vi.fn(async () => new Map()),
  criarEtiqueta: vi.fn(),
  listarEtiquetas: vi.fn(async () => []),
  removerEtiqueta: vi.fn(),
}));

vi.mock('../inbox/adapters/tempo-real.repository.js', () => ({
  buscarResponsavelDaConversa: vi.fn(),
}));

vi.mock('../inbox/tempo-real.publico.js', () => ({
  avisarConversa: vi.fn(),
}));

const TENANT = '00000000-0000-4000-8000-000000000001';
const EU = '00000000-0000-4000-8000-0000000000a1';
const OUTRO = '00000000-0000-4000-8000-0000000000a2';
const CONVERSA = '00000000-0000-4000-8000-0000000000c1';
const ETIQUETA = '00000000-0000-4000-8000-0000000000d1';
const R = RESULTADOS_DA_ETIQUETA;

const operador = { tenantId: TENANT, userId: EU, role: 'OPERADOR' };
const dono = { tenantId: TENANT, userId: EU, role: 'DONO' };

beforeEach(() => {
  vi.clearAllMocks();
  buscarResponsavelDaConversa.mockResolvedValue({ responsavelId: EU });
});

describe('filtro por etiqueta (query da lista)', () => {
  const schema = z.object(filtroDeEtiquetasSchema);

  it('aceita ids separados por vírgula, sem repetir, e o modo e/ou', () => {
    const lido = schema.parse({
      etiquetas: `${ETIQUETA}, ${ETIQUETA},${CONVERSA}`,
      etiquetasModo: 'e',
    });

    expect(lido).toEqual({
      etiquetas: [ETIQUETA, CONVERSA],
      etiquetasModo: MODOS_DO_FILTRO_DE_ETIQUETAS.E,
    });
  });

  it('sem filtro, nada é imposto (nem modo padrão)', () => {
    expect(schema.parse({})).toEqual({ etiquetas: undefined, etiquetasModo: undefined });
  });

  it('recusa id que não é uuid e modo desconhecido', () => {
    expect(schema.safeParse({ etiquetas: 'abc' }).success).toBe(false);
    expect(schema.safeParse({ etiquetasModo: 'xor' }).success).toBe(false);
  });
});

describe('catálogo (service)', () => {
  it('criar: nome repetido vira 409 e catálogo cheio vira 400, com mensagem para a tela', async () => {
    criarEtiqueta.mockResolvedValueOnce({ recusa: 'repetida' });

    await expect(criarEtiquetaDoCatalogo(dono, { nome: 'A', cor: 'azul' })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
      message: 'Já existe uma etiqueta com este nome',
    });

    criarEtiqueta.mockResolvedValueOnce({ recusa: 'limite' });

    await expect(criarEtiquetaDoCatalogo(dono, { nome: 'B', cor: 'azul' })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
    });

    expect(criarEtiqueta).toHaveBeenLastCalledWith(TENANT, {
      nome: 'B',
      cor: 'azul',
      limite: LIMITES_DAS_ETIQUETAS.POR_TENANT,
    });
  });

  it('editar: etiqueta que não é do tenant é 404; nome de outra é 409', async () => {
    atualizarEtiqueta.mockResolvedValueOnce({ recusa: 'inexistente' });

    await expect(editarEtiquetaDoCatalogo(dono, ETIQUETA, { ativa: false })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });

    atualizarEtiqueta.mockResolvedValueOnce({ recusa: 'repetida' });

    await expect(editarEtiquetaDoCatalogo(dono, ETIQUETA, { nome: 'X' })).rejects.toMatchObject({
      statusCode: HTTP_STATUS.CONFLICT,
    });
  });
});

describe('etiquetar e tirar (service)', () => {
  it('OPERADOR não vê a conversa de outro dono: 404 sem tocar no vínculo', async () => {
    buscarResponsavelDaConversa.mockResolvedValue({ responsavelId: OUTRO });

    await expect(etiquetarConversa(operador, CONVERSA, ETIQUETA)).rejects.toBeInstanceOf(AppError);

    await expect(tirarEtiquetaDaConversa(operador, CONVERSA, ETIQUETA)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });

    expect(aplicarEtiqueta).not.toHaveBeenCalled();
    expect(removerEtiqueta).not.toHaveBeenCalled();
  });

  it('conversa que não existe no tenant é 404', async () => {
    buscarResponsavelDaConversa.mockResolvedValue(null);

    await expect(etiquetarConversa(dono, CONVERSA, ETIQUETA)).rejects.toMatchObject({
      statusCode: HTTP_STATUS.NOT_FOUND,
    });
  });

  it('põe a etiqueta como pessoa, com o limite da conversa, e avisa as telas só quando muda', async () => {
    aplicarEtiqueta.mockResolvedValueOnce(R.APLICADA);

    await expect(etiquetarConversa(operador, CONVERSA, ETIQUETA)).resolves.toEqual({
      conversaId: CONVERSA,
      etiquetaId: ETIQUETA,
      alterou: true,
    });

    expect(aplicarEtiqueta).toHaveBeenCalledWith(TENANT, {
      conversaId: CONVERSA,
      etiquetaId: ETIQUETA,
      origem: 'pessoa',
      usuarioId: EU,
      limite: LIMITES_DAS_ETIQUETAS.POR_CONVERSA,
    });

    expect(avisarConversa).toHaveBeenCalledTimes(1);

    aplicarEtiqueta.mockResolvedValueOnce(R.JA_ESTAVA);

    await expect(etiquetarConversa(operador, CONVERSA, ETIQUETA)).resolves.toMatchObject({
      alterou: false,
    });

    expect(avisarConversa).toHaveBeenCalledTimes(1);
  });

  it.each([
    [R.SEM_ETIQUETA, HTTP_STATUS.NOT_FOUND, 'Etiqueta não encontrada'],
    [R.DESATIVADA, HTTP_STATUS.CONFLICT, 'desativada'],
    [R.LIMITE_DA_CONVERSA, HTTP_STATUS.CONFLICT, `até ${LIMITES_DAS_ETIQUETAS.POR_CONVERSA}`],
  ])('recusa %s com erro claro', async (resultado, status, trecho) => {
    aplicarEtiqueta.mockResolvedValueOnce(resultado);

    await expect(etiquetarConversa(dono, CONVERSA, ETIQUETA)).rejects.toMatchObject({
      statusCode: status,
      message: expect.stringContaining(trecho),
    });
  });

  it('tirar é idempotente: sem vínculo, alterou false e nenhum aviso', async () => {
    removerEtiqueta.mockResolvedValueOnce(R.JA_ESTAVA);

    await expect(tirarEtiquetaDaConversa(dono, CONVERSA, ETIQUETA)).resolves.toMatchObject({
      alterou: false,
    });

    expect(avisarConversa).not.toHaveBeenCalled();

    removerEtiqueta.mockResolvedValueOnce(R.REMOVIDA);

    await expect(tirarEtiquetaDaConversa(dono, CONVERSA, ETIQUETA)).resolves.toMatchObject({
      alterou: true,
    });

    expect(avisarConversa).toHaveBeenCalledTimes(1);
  });
});

describe('o bot (service): só etiqueta do catálogo, nunca cria', () => {
  it('nome que não existe: recusa e não grava nada', async () => {
    buscarEtiquetaPeloNome.mockResolvedValue(null);

    await expect(
      etiquetarPeloBot({ tenantId: TENANT, conversaId: CONVERSA, nome: 'Inventada' }),
    ).resolves.toEqual({ resultado: R.SEM_ETIQUETA });

    expect(criarEtiqueta).not.toHaveBeenCalled();
    expect(aplicarEtiqueta).not.toHaveBeenCalled();
  });

  it('etiqueta desativada: recusa sem tentar o vínculo', async () => {
    buscarEtiquetaPeloNome.mockResolvedValue({
      id: ETIQUETA,
      nome: 'Velha',
      cor: 'cinza',
      ativa: false,
    });

    await expect(
      etiquetarPeloBot({ tenantId: TENANT, conversaId: CONVERSA, nome: 'Velha' }),
    ).resolves.toMatchObject({ resultado: R.DESATIVADA });

    expect(aplicarEtiqueta).not.toHaveBeenCalled();
  });

  it('etiqueta ativa: aplica com origem bot e sem usuário', async () => {
    buscarEtiquetaPeloNome.mockResolvedValue({
      id: ETIQUETA,
      nome: 'Dúvida',
      cor: 'azul',
      ativa: true,
    });

    aplicarEtiqueta.mockResolvedValue(R.APLICADA);

    await etiquetarPeloBot({ tenantId: TENANT, conversaId: CONVERSA, nome: 'dúvida' });

    expect(aplicarEtiqueta).toHaveBeenCalledWith(TENANT, {
      conversaId: CONVERSA,
      etiquetaId: ETIQUETA,
      origem: 'bot',
      limite: LIMITES_DAS_ETIQUETAS.POR_CONVERSA,
    });
  });
});

describe('ferramenta etiquetar (C13)', () => {
  const contexto = (etiqueta) => ({
    tenantId: TENANT,
    conversaId: CONVERSA,
    entrada: { etiqueta },
  });

  it('a definição passa pelo contrato: sombra por padrão, autônoma no máximo, reversível', () => {
    const ferramenta = definirFerramenta(etiquetar);

    expect(ferramenta).toMatchObject({
      nome: 'etiquetar',
      modulo: 'atendimento',
      autonomiaPadrao: AUTONOMIAS.SOMBRA,
      autonomiaMaxima: AUTONOMIAS.AUTONOMO,
      reversivel: true,
      idempotente: true,
    });

    expect(ferramenta.resumoParaHumano({ etiqueta: 'Reclamação' })).toBe(
      'Pôr a etiqueta "Reclamação" nesta conversa',
    );
  });

  it('a entrada é estrita: só `etiqueta`, de 1 a 30 caracteres', () => {
    const { entrada } = definirFerramenta(etiquetar);

    expect(entrada.safeParse({ etiqueta: 'Dúvida' }).success).toBe(true);
    expect(entrada.safeParse({ etiqueta: '' }).success).toBe(false);

    expect(
      entrada.safeParse({ etiqueta: 'x'.repeat(LIMITES_DAS_ETIQUETAS.NOME_MAXIMO + 1) }).success,
    ).toBe(false);

    expect(entrada.safeParse({ etiqueta: 'A', cor: 'azul' }).success).toBe(false);
    expect(entrada.safeParse({ nome: 'A' }).success).toBe(false);
  });

  it('etiqueta inexistente ou desativada: entrada_invalida no campo `etiqueta`', async () => {
    for (const resultado of [R.SEM_ETIQUETA, R.DESATIVADA]) {
      buscarEtiquetaPeloNome.mockResolvedValueOnce(
        resultado === R.SEM_ETIQUETA
          ? null
          : { id: ETIQUETA, nome: 'V', cor: 'cinza', ativa: false },
      );

      const erro = await etiquetar.executar(contexto('V')).catch((falha) => falha);

      expect(erro).toBeInstanceOf(ErroDeFerramenta);

      expect(erro).toMatchObject({
        codigo: CODIGOS_DA_FERRAMENTA.ENTRADA_INVALIDA,
        campos: ['etiqueta'],
      });
    }
  });

  it('aplica e devolve a saída; repetir é alterou false', async () => {
    buscarEtiquetaPeloNome.mockResolvedValue({
      id: ETIQUETA,
      nome: 'Dúvida',
      cor: 'azul',
      ativa: true,
    });

    aplicarEtiqueta.mockResolvedValueOnce(R.APLICADA).mockResolvedValueOnce(R.JA_ESTAVA);

    const { saida } = definirFerramenta(etiquetar);

    const primeira = await etiquetar.executar(contexto('Dúvida'));
    const segunda = await etiquetar.executar(contexto('Dúvida'));

    expect(saida.parse(primeira)).toEqual({
      etiquetaId: ETIQUETA,
      etiqueta: 'Dúvida',
      alterou: true,
    });

    expect(saida.parse(segunda).alterou).toBe(false);
  });

  it('conversa no limite de etiquetas: falha na execução, sem efeito', async () => {
    buscarEtiquetaPeloNome.mockResolvedValue({
      id: ETIQUETA,
      nome: 'Dúvida',
      cor: 'azul',
      ativa: true,
    });

    aplicarEtiqueta.mockResolvedValue(R.LIMITE_DA_CONVERSA);

    await expect(etiquetar.executar(contexto('Dúvida'))).rejects.toMatchObject({
      codigo: CODIGOS_DA_FERRAMENTA.FALHA_NA_EXECUCAO,
    });
  });
});
