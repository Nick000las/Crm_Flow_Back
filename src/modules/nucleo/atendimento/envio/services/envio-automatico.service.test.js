/* eslint-disable no-magic-numbers -- valores literais nos casos */
/**
 * @file Testes do envio automático de template (S2-F01/S3-D04) com tudo que é de fora simulado:
 * só sai template aprovado, pela conversa da pessoa, e cada impedimento volta com seu motivo.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { featureAtiva } from '#core/tenant/feature-flags.js';
import { moduloAtivo } from '#core/tenant/module-access.js';

import { TIPOS_DE_ENVIO } from '../../constants.js';
import { envioAutomaticoPausado } from '../../qualidade/services/qualidade.service.js';
import {
  listarTemplatesAprovados,
  prepararEnvioDeTemplate,
} from '../../templates/templates.publico.js';
import {
  buscarConversaDaPessoaNoCanal,
  pessoaTemContatoBloqueado,
} from '../adapters/envio-automatico.repository.js';
import { ESTADOS_DO_ENVIO } from '../constants.js';
import { enviarMensagem } from './envio.service.js';
import {
  enviarTemplateAutomatico,
  impedimentoDoTemplateAutomatico,
  listarTemplatesParaAutomacao,
  MOTIVOS_DO_ENVIO_AUTOMATICO as MOTIVOS,
  pessoaComContatoBloqueado,
} from './envio-automatico.service.js';

vi.mock('#core/tenant/feature-flags.js', () => ({ featureAtiva: vi.fn() }));
vi.mock('#core/tenant/module-access.js', () => ({ moduloAtivo: vi.fn() }));

vi.mock('../../qualidade/services/qualidade.service.js', () => ({
  envioAutomaticoPausado: vi.fn(),
}));

vi.mock('../../templates/templates.publico.js', () => ({
  listarTemplatesAprovados: vi.fn(),
  prepararEnvioDeTemplate: vi.fn(),
}));

vi.mock('../adapters/envio-automatico.repository.js', () => ({
  buscarConversaDaPessoaNoCanal: vi.fn(),
  pessoaTemContatoBloqueado: vi.fn(),
}));

vi.mock('./envio.service.js', () => ({ enviarMensagem: vi.fn() }));

vi.mock('./janela.service.js', async () => {
  const { janelaAbertaAte } = await vi.importActual('../janela.js');

  return {
    janelaDaConversaGravada: (expira) =>
      expira ? janelaAbertaAte(new Date(new Date(expira).getTime() - 86_400_000)) : null,
  };
});

const ATOR = { tenantId: 't-1', usuarioId: 'u-dono', papel: 'DONO', origem: 'usuario' };
const PEDIDO = { pessoaId: 'p-1', templateId: 'tpl-1' };
const AGORA = new Date('2030-01-10T12:00:00Z');
const TEMPLATE = {
  id: 'tpl-1',
  canalId: 'c-1',
  nome: 'retorno',
  idioma: 'pt_BR',
  categoria: 'UTILITY',
  corpo: 'Oi',
};

beforeEach(async () => {
  vi.resetAllMocks();

  const { CATEGORIAS_ACEITAS } = await import('../../templates/constants.js');

  moduloAtivo.mockResolvedValue(true);
  featureAtiva.mockResolvedValue(true);

  listarTemplatesAprovados.mockResolvedValue([
    { ...TEMPLATE, categoria: CATEGORIAS_ACEITAS[0], segredo: 'não sai' },
    { ...TEMPLATE, id: 'tpl-auth', categoria: 'categoria-nao-aceita' },
  ]);

  envioAutomaticoPausado.mockResolvedValue(false);

  buscarConversaDaPessoaNoCanal.mockResolvedValue({
    id: 'conv-1',
    janelaExpiraEm: new Date('2030-01-10T13:00:00Z'),
  });

  prepararEnvioDeTemplate.mockResolvedValue({
    mensagem: { tipo: 'template' },
    textoRenderizado: 'Oi',
  });

  enviarMensagem.mockResolvedValue({ mensagemId: 'm-1', envioEstado: ESTADOS_DO_ENVIO.ENVIADO });
});

describe('listarTemplatesParaAutomacao', () => {
  it('só as categorias aceitas e só os campos do contrato', async () => {
    const lista = await listarTemplatesParaAutomacao('t-1');

    expect(lista).toHaveLength(1);
    expect(lista[0]).not.toHaveProperty('segredo');
    expect(lista[0]).toMatchObject({ id: 'tpl-1', canalId: 'c-1' });
  });

  it.each([
    ['sem o módulo', () => moduloAtivo.mockResolvedValue(false)],
    ['sem o WhatsApp', () => featureAtiva.mockResolvedValue(false)],
  ])('%s: nenhum, sem ler o banco', async (_, desligar) => {
    desligar();

    await expect(listarTemplatesParaAutomacao('t-1')).resolves.toEqual([]);
    expect(listarTemplatesAprovados).not.toHaveBeenCalled();
  });
});

describe('impedimentoDoTemplateAutomatico', () => {
  it('pode sair: null', async () => {
    await expect(impedimentoDoTemplateAutomatico('t-1', 'tpl-1')).resolves.toBeNull();
  });

  it.each([
    [MOTIVOS.MODULO_DESLIGADO, 'tpl-1', () => moduloAtivo.mockResolvedValue(false)],
    [MOTIVOS.TEMPLATE_NAO_APROVADO, 'tpl-auth', () => {}],
    [MOTIVOS.NUMERO_PAUSADO, 'tpl-1', () => envioAutomaticoPausado.mockResolvedValue(true)],
  ])('%s', async (motivo, templateId, preparar) => {
    preparar();

    await expect(impedimentoDoTemplateAutomatico('t-1', templateId)).resolves.toBe(motivo);
  });
});

describe('enviarTemplateAutomatico', () => {
  it('manda pela conversa do canal, como automação e sem usuário', async () => {
    const resultado = await enviarTemplateAutomatico(ATOR, PEDIDO, { agora: AGORA });

    expect(resultado).toEqual({
      enviado: true,
      motivo: null,
      conversaId: 'conv-1',
      mensagemId: 'm-1',
      janelaAberta: true,
    });

    expect(buscarConversaDaPessoaNoCanal).toHaveBeenCalledWith('t-1', {
      pessoaId: 'p-1',
      canalId: 'c-1',
    });

    expect(enviarMensagem).toHaveBeenCalledWith(
      expect.objectContaining({
        conversaId: 'conv-1',
        tipoEnvio: TIPOS_DE_ENVIO.AUTOMACAO,
        usuarioId: null,
      }),
    );
  });

  it('janela vencida continua saindo (é template), com janelaAberta false', async () => {
    const resultado = await enviarTemplateAutomatico(ATOR, PEDIDO, {
      agora: new Date('2030-01-12T00:00:00Z'),
    });

    expect(resultado).toMatchObject({ enviado: true, janelaAberta: false });
  });

  it('número pausado: nada é preparado nem enviado', async () => {
    envioAutomaticoPausado.mockResolvedValue(true);

    const resultado = await enviarTemplateAutomatico(ATOR, PEDIDO);

    expect(resultado).toMatchObject({ enviado: false, motivo: MOTIVOS.NUMERO_PAUSADO });
    expect(prepararEnvioDeTemplate).not.toHaveBeenCalled();
    expect(enviarMensagem).not.toHaveBeenCalled();
  });

  it('pessoa sem conversa no canal', async () => {
    buscarConversaDaPessoaNoCanal.mockResolvedValue(null);

    const resultado = await enviarTemplateAutomatico(ATOR, PEDIDO);

    expect(resultado).toMatchObject({ enviado: false, motivo: MOTIVOS.SEM_CONVERSA });
    expect(enviarMensagem).not.toHaveBeenCalled();
  });

  it.each([
    ['falhou no adaptador', { mensagemId: 'm-1', envioEstado: ESTADOS_DO_ENVIO.FALHOU }],
    ['ficou fora da fila', { mensagemId: 'm-1', foraDaFila: true }],
  ])('%s: envio_falhou, guardando a mensagem', async (_, retorno) => {
    enviarMensagem.mockResolvedValue(retorno);

    const resultado = await enviarTemplateAutomatico(ATOR, PEDIDO, { agora: AGORA });

    expect(resultado).toMatchObject({
      enviado: false,
      motivo: MOTIVOS.ENVIO_FALHOU,
      mensagemId: 'm-1',
    });
  });

  it('recusa do preparo (opt-out, variável) sobe e nada é enviado', async () => {
    prepararEnvioDeTemplate.mockRejectedValue(new Error('recusado'));

    await expect(enviarTemplateAutomatico(ATOR, PEDIDO)).rejects.toThrow('recusado');
    expect(enviarMensagem).not.toHaveBeenCalled();
  });
});

describe('pessoaComContatoBloqueado', () => {
  it('pergunta ao repository com o tenant', async () => {
    pessoaTemContatoBloqueado.mockResolvedValue(true);

    await expect(pessoaComContatoBloqueado('t-1', 'p-1')).resolves.toBe(true);
    expect(pessoaTemContatoBloqueado).toHaveBeenCalledWith('t-1', 'p-1');
  });
});
