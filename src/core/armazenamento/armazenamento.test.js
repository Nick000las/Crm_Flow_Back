import { Buffer } from 'node:buffer';
import { Readable } from 'node:stream';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HTTP_STATUS } from '#shared/constants/index.js';

import {
  configurarArmazenamento,
  excluirArquivo,
  excluirArquivosDoTenant,
  excluirPorIds,
  guardarArquivo,
  reprocessarExclusoesPendentes,
  resumoDoArmazenamento,
  urlAssinada,
  verificarAlertaDeCota,
} from './armazenamento.js';
import {
  ALERTA_DE_COTA,
  BYTES_POR_GB,
  COTA_PADRAO_BYTES,
  ESTADOS_DO_ARQUIVO,
  MOTIVOS_DE_INDISPONIVEL,
  RECUSAS,
  TETO_POR_ARQUIVO_BYTES,
  TTL_URL,
} from './constants.js';
import { amostra } from './testing/amostras.js';
import { criarProvedorFalso } from './testing/s3-falso.js';

const repo = vi.hoisted(() => ({
  buscarArquivo: vi.fn(),
  concluirExclusao: vi.fn(),
  emailsDosMasterAtivos: vi.fn(),
  inserirArquivo: vi.fn(),
  listarExclusoesPendentes: vi.fn(),
  listarIdsAtivos: vi.fn(),
  marcarExcluido: vi.fn(),
  reservarAlerta: vi.fn(),
  totalUsado: vi.fn(),
  usoPorTenant: vi.fn(),
}));
const smtp = vi.hoisted(() => ({ sendPlatformEmail: vi.fn() }));
const registro = vi.hoisted(() => ({ autorizadorDeArquivo: vi.fn() }));

vi.mock('./armazenamento.repository.js', () => repo);

vi.mock('#core/email/smtp.js', async (importOriginal) => ({
  ...(await importOriginal()),
  sendPlatformEmail: smtp.sendPlatformEmail,
}));

vi.mock('#core/registry/modules.js', () => registro);

const TENANT_A = '00000000-0000-4000-8000-00000000000a';
const TENANT_B = '00000000-0000-4000-8000-00000000000b';
const ARQUIVO = '00000000-0000-4000-8000-0000000000f1';
const USUARIO = '00000000-0000-4000-8000-0000000000c1';
const ATOR_A = { tenantId: TENANT_A, usuarioId: USUARIO, papel: 'DONO', origem: 'usuario' };
const PORTA_SMTP = 587;
const TEMPO_SMTP_MS = 1000;
const SMTP = {
  SMTP_HOST: 'smtp.teste',
  SMTP_USER: 'user',
  SMTP_PASS: 'pass',
  SMTP_PORT: PORTA_SMTP,
  SMTP_SECURE: false,
  SMTP_TIMEOUT_MS: TEMPO_SMTP_MS,
};
const TAMANHO_PNG = amostra('image/png').length;
const INICIO_DO_TESTE = new Date('2026-11-29T12:00:00Z').getTime();
const { AVISO, ESGOTADA } = ALERTA_DE_COTA.NIVEIS;
const MS_POR_SEGUNDO = 1000;
const TTL_CURTO = 5;
const OITENTA_E_CINCO_POR_CENTO = 0.85;
const DOIS_MASTER = 2;

/** @type {ReturnType<typeof criarProvedorFalso>} */
let provedor;
let agora = 0;

/** @param {Partial<import('./armazenamento.repository.js').ArquivoSalvo>} [dados] */
const arquivoSalvo = (dados = {}) => ({
  id: ARQUIVO,
  tenantId: TENANT_A,
  modulo: 'atendimento',
  mime: 'image/png',
  tamanhoBytes: TAMANHO_PNG,
  chave: `${TENANT_A}/atendimento/${ARQUIVO}`,
  estado: ESTADOS_DO_ARQUIVO.DISPONIVEL,
  motivo: null,
  exclusaoPendente: false,
  retencaoAte: null,
  ...dados,
});

const entradaPng = (dados = {}) => ({
  tenantId: TENANT_A,
  modulo: 'atendimento',
  mime: 'image/png',
  nome: 'foto.png',
  buffer: amostra('image/png'),
  ...dados,
});

beforeEach(() => {
  vi.clearAllMocks();
  agora = INICIO_DO_TESTE;
  provedor = criarProvedorFalso({ agora: () => agora });
  configurarArmazenamento({ config: {}, provedor, agora: () => agora });
  repo.totalUsado.mockResolvedValue(0);
  repo.inserirArquivo.mockResolvedValue(undefined);
  repo.marcarExcluido.mockResolvedValue(true);
  repo.reservarAlerta.mockResolvedValue(true);
  repo.emailsDosMasterAtivos.mockResolvedValue([]);
  registro.autorizadorDeArquivo.mockReturnValue(() => true);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
});

afterEach(() => vi.restoreAllMocks());

describe('guardarArquivo', () => {
  it('envia com a chave tenant/modulo/id, sem nome, e grava disponível com o tamanho real', async () => {
    const conteudo = amostra('image/png');
    const { arquivoId, estado } = await guardarArquivo(
      entradaPng({ tamanho: 1, buffer: undefined, stream: Readable.from([conteudo]) }),
    );

    expect(estado).toBe(ESTADOS_DO_ARQUIVO.DISPONIVEL);

    const chave = `${TENANT_A}/atendimento/${arquivoId}`;

    expect([...provedor.objetos.keys()]).toEqual([chave]);
    expect(provedor.objetos.get(chave)?.mime).toBe('image/png');

    expect(repo.inserirArquivo).toHaveBeenCalledWith(
      expect.objectContaining({
        id: arquivoId,
        chave,
        estado: ESTADOS_DO_ARQUIVO.DISPONIVEL,
        motivo: null,
        tamanhoBytes: conteudo.length,
      }),
    );
  });

  it('grava o MIME sem parâmetros', async () => {
    await guardarArquivo(
      entradaPng({ mime: 'audio/ogg; codecs=opus', nome: 'voz.ogg', buffer: amostra('audio/ogg') }),
    );

    expect(repo.inserirArquivo).toHaveBeenCalledWith(
      expect.objectContaining({ mime: 'audio/ogg' }),
    );
  });

  it.each([
    ['MIME fora da lista', { mime: 'image/gif' }, RECUSAS.TIPO_NAO_ACEITO],
    [
      'tamanho informado acima do teto',
      { tamanho: TETO_POR_ARQUIVO_BYTES + 1 },
      RECUSAS.ACIMA_DO_TETO,
    ],
    [
      'conteúdo real acima do teto',
      { buffer: Buffer.alloc(TETO_POR_ARQUIVO_BYTES + 1) },
      RECUSAS.ACIMA_DO_TETO,
    ],
    [
      'assinatura que não bate',
      { buffer: amostra('application/pdf') },
      RECUSAS.ASSINATURA_NAO_BATE,
    ],
    ['extensão que não bate', { nome: 'foto.pdf' }, RECUSAS.EXTENSAO_NAO_BATE],
  ])('%s: lança 400 e não envia nem grava', async (_caso, dados, motivo) => {
    await expect(guardarArquivo(entradaPng(dados))).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      code: 'VALIDATION_ERROR',
      details: { motivo },
    });

    expect(provedor.chamadas.enviar).toBe(0);
    expect(repo.inserirArquivo).not.toHaveBeenCalled();
  });

  it('TXT só entra com tiposSobPedido; com ele, guarda como documento', async () => {
    const texto = { mime: 'text/plain', nome: 'faq.txt', buffer: Buffer.from('Preços e prazos') };

    await expect(guardarArquivo(entradaPng(texto))).rejects.toMatchObject({
      details: { motivo: RECUSAS.TIPO_NAO_ACEITO },
    });

    const { estado } = await guardarArquivo(
      entradaPng({ ...texto, tiposSobPedido: ['text/plain'] }),
    );

    expect(estado).toBe(ESTADOS_DO_ARQUIVO.DISPONIVEL);

    expect(repo.inserirArquivo).toHaveBeenCalledWith(
      expect.objectContaining({ mime: 'text/plain' }),
    );
  });

  it('sem provedor: indisponível com sem_provedor, sem lançar', async () => {
    configurarArmazenamento({ config: {}, provedor: null });

    const resultado = await guardarArquivo(entradaPng());

    expect(resultado.estado).toBe(ESTADOS_DO_ARQUIVO.INDISPONIVEL);

    expect(repo.inserirArquivo).toHaveBeenCalledWith(
      expect.objectContaining({ motivo: MOTIVOS_DE_INDISPONIVEL.SEM_PROVEDOR }),
    );
  });

  it('sem STORAGE_* no ambiente, o provedor do ambiente é nenhum', async () => {
    configurarArmazenamento({ config: { STORAGE_COTA_BYTES: undefined } });

    const resultado = await guardarArquivo(entradaPng());

    expect(resultado.estado).toBe(ESTADOS_DO_ARQUIVO.INDISPONIVEL);
  });

  it('cota estourada: indisponível com cota_estourada, não envia e não lança', async () => {
    repo.totalUsado.mockResolvedValue(COTA_PADRAO_BYTES);

    const resultado = await guardarArquivo(entradaPng());

    expect(resultado.estado).toBe(ESTADOS_DO_ARQUIVO.INDISPONIVEL);
    expect(provedor.chamadas.enviar).toBe(0);

    expect(repo.inserirArquivo).toHaveBeenCalledWith(
      expect.objectContaining({ motivo: MOTIVOS_DE_INDISPONIVEL.COTA_ESTOURADA }),
    );
  });

  it('a cota vem de STORAGE_COTA_BYTES', async () => {
    const COTA = 1000;

    configurarArmazenamento({ config: { STORAGE_COTA_BYTES: COTA }, provedor });
    repo.totalUsado.mockResolvedValue(COTA);
    expect((await guardarArquivo(entradaPng())).estado).toBe(ESTADOS_DO_ARQUIVO.INDISPONIVEL);
  });

  it('provedor falhando (rede ou 5xx): indisponível com falha_provedor, sem lançar', async () => {
    const erro = Object.assign(new Error('Service Unavailable'), {
      name: 'ServiceUnavailable',
      $metadata: { httpStatusCode: HTTP_STATUS.SERVICE_UNAVAILABLE },
    });

    provedor.falharCom(erro);

    const resultado = await guardarArquivo(entradaPng());

    expect(resultado.estado).toBe(ESTADOS_DO_ARQUIVO.INDISPONIVEL);

    expect(repo.inserirArquivo).toHaveBeenCalledWith(
      expect.objectContaining({ motivo: MOTIVOS_DE_INDISPONIVEL.FALHA_PROVEDOR }),
    );

    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('ServiceUnavailable/503'));
  });

  it('se a linha não grava, apaga o objeto enviado e repassa o erro', async () => {
    repo.inserirArquivo.mockRejectedValue(new Error('banco fora'));
    await expect(guardarArquivo(entradaPng())).rejects.toThrow('banco fora');
    expect(provedor.objetos.size).toBe(0);
  });

  it('retencaoDias inválida lança 400', async () => {
    await expect(guardarArquivo(entradaPng({ retencaoDias: 0 }))).rejects.toMatchObject({
      statusCode: HTTP_STATUS.BAD_REQUEST,
    });
  });
});

describe('urlAssinada', () => {
  beforeEach(async () => {
    await provedor.enviar({
      chave: arquivoSalvo().chave,
      mime: 'image/png',
      corpo: amostra('image/png'),
      tamanho: TAMANHO_PNG,
    });

    repo.buscarArquivo.mockResolvedValue(arquivoSalvo());
  });

  it('o tenant A não obtém URL de arquivo do tenant B (404)', async () => {
    repo.buscarArquivo.mockResolvedValue(null);

    await expect(
      urlAssinada({ tenantId: TENANT_A, arquivoId: ARQUIVO, ator: ATOR_A }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });
  });

  it('ator de outro tenant que o pedido: 404 sem nem procurar', async () => {
    await expect(
      urlAssinada({ tenantId: TENANT_B, arquivoId: ARQUIVO, ator: ATOR_A }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });

    expect(repo.buscarArquivo).not.toHaveBeenCalled();
  });

  it('o gancho do módulo dono recebe o ator e o arquivo', async () => {
    const gancho = vi.fn().mockResolvedValue(true);

    registro.autorizadorDeArquivo.mockReturnValue(gancho);
    await urlAssinada({ tenantId: TENANT_A, arquivoId: ARQUIVO, ator: ATOR_A });
    expect(registro.autorizadorDeArquivo).toHaveBeenCalledWith('atendimento');

    expect(gancho).toHaveBeenCalledWith(ATOR_A, {
      arquivoId: ARQUIVO,
      tenantId: TENANT_A,
      modulo: 'atendimento',
    });
  });

  it.each([
    ['módulo sem gancho', null],
    ['gancho que nega', () => false],
    ['gancho que devolve algo que não é true', () => 'sim'],
    [
      'gancho que lança',
      () => {
        throw new Error('x');
      },
    ],
  ])('%s: 403', async (_caso, gancho) => {
    registro.autorizadorDeArquivo.mockReturnValue(gancho);

    await expect(
      urlAssinada({ tenantId: TENANT_A, arquivoId: ARQUIVO, ator: ATOR_A }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.FORBIDDEN, code: 'FORBIDDEN' });

    expect(provedor.chamadas.urlDeLeitura).toBe(0);
  });

  it('arquivo indisponível ou excluído: 404', async () => {
    repo.buscarArquivo.mockResolvedValue(
      arquivoSalvo({ estado: ESTADOS_DO_ARQUIVO.INDISPONIVEL, motivo: 'sem_provedor' }),
    );

    await expect(
      urlAssinada({ tenantId: TENANT_A, arquivoId: ARQUIVO, ator: ATOR_A }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });

    repo.buscarArquivo.mockResolvedValue(arquivoSalvo({ estado: ESTADOS_DO_ARQUIVO.EXCLUIDO }));

    await expect(
      urlAssinada({ tenantId: TENANT_A, arquivoId: ARQUIVO, ator: ATOR_A }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });
  });

  it('a URL expira: com TTL curto, o fake a dá como vencida depois do prazo', async () => {
    const { url, expiraEm } = await urlAssinada({
      tenantId: TENANT_A,
      arquivoId: ARQUIVO,
      ator: ATOR_A,
      ttlSegundos: TTL_CURTO,
    });

    expect(provedor.expirou(url)).toBe(false);
    expect(provedor.ler(url)?.corpo.length).toBeGreaterThan(0);
    expect(new Date(expiraEm).getTime()).toBe(agora + TTL_CURTO * MS_POR_SEGUNDO);

    agora += TTL_CURTO * MS_POR_SEGUNDO;
    expect(provedor.expirou(url)).toBe(true);
    expect(provedor.ler(url)).toBeNull();
  });

  it('TTL acima do máximo é limitado a 300 s; o padrão é 300 s', async () => {
    const MUITO = 3600;
    const { url } = await urlAssinada({
      tenantId: TENANT_A,
      arquivoId: ARQUIVO,
      ator: ATOR_A,
      ttlSegundos: MUITO,
    });
    const expira = Number(new URL(url).searchParams.get('expira'));

    expect(expira - agora).toBe(TTL_URL.MAXIMO_SEGUNDOS * MS_POR_SEGUNDO);

    const padrao = await urlAssinada({ tenantId: TENANT_A, arquivoId: ARQUIVO, ator: ATOR_A });
    const expiraPadrao = Number(new URL(padrao.url).searchParams.get('expira'));

    expect(expiraPadrao - agora).toBe(TTL_URL.PADRAO_SEGUNDOS * MS_POR_SEGUNDO);
  });

  it('retenção vencida: 404 na hora, pelo relógio injetado; dentro do prazo abre', async () => {
    const UM_MINUTO_MS = 60_000;
    const vence = new Date(agora + UM_MINUTO_MS);

    repo.buscarArquivo.mockResolvedValue(arquivoSalvo({ retencaoAte: vence }));

    const { url } = await urlAssinada({ tenantId: TENANT_A, arquivoId: ARQUIVO, ator: ATOR_A });

    expect(provedor.ler(url)).not.toBeNull();

    agora = vence.getTime();

    await expect(
      urlAssinada({ tenantId: TENANT_A, arquivoId: ARQUIVO, ator: ATOR_A }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.NOT_FOUND });

    expect(provedor.chamadas.urlDeLeitura).toBe(1);
  });

  it('TTL inválido: 400', async () => {
    await expect(
      urlAssinada({ tenantId: TENANT_A, arquivoId: ARQUIVO, ator: ATOR_A, ttlSegundos: 0 }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.BAD_REQUEST });
  });

  it('Content-Type é o MIME gravado; imagem inline e PDF como anexo de nome neutro', async () => {
    const imagem = provedor.ler(
      (await urlAssinada({ tenantId: TENANT_A, arquivoId: ARQUIVO, ator: ATOR_A })).url,
    );

    expect(imagem).toMatchObject({ contentType: 'image/png', contentDisposition: 'inline' });

    repo.buscarArquivo.mockResolvedValue(arquivoSalvo({ mime: 'application/pdf' }));

    const pdf = provedor.ler(
      (await urlAssinada({ tenantId: TENANT_A, arquivoId: ARQUIVO, ator: ATOR_A })).url,
    );

    expect(pdf).toMatchObject({
      contentType: 'application/pdf',
      contentDisposition: `attachment; filename="${ARQUIVO}.pdf"`,
    });
  });

  it('sem provedor, arquivo disponível: 503', async () => {
    configurarArmazenamento({ config: {}, provedor: null });

    await expect(
      urlAssinada({ tenantId: TENANT_A, arquivoId: ARQUIVO, ator: ATOR_A }),
    ).rejects.toMatchObject({ statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE });
  });
});

describe('excluirArquivo e lote', () => {
  beforeEach(async () => {
    await provedor.enviar({
      chave: arquivoSalvo().chave,
      mime: 'image/png',
      corpo: amostra('image/png'),
      tamanho: TAMANHO_PNG,
    });
  });

  it('apaga no provedor e marca excluído (o desconto do uso vai junto na marcação)', async () => {
    repo.buscarArquivo.mockResolvedValue(arquivoSalvo());

    const resultado = await excluirArquivo({ tenantId: TENANT_A, arquivoId: ARQUIVO });

    expect(resultado).toEqual({
      arquivoId: ARQUIVO,
      estado: ESTADOS_DO_ARQUIVO.EXCLUIDO,
      exclusaoPendente: false,
    });

    expect(provedor.objetos.size).toBe(0);
    expect(repo.marcarExcluido).toHaveBeenCalledWith(TENANT_A, ARQUIVO, { pendente: false });
  });

  it('idempotente: já excluído ou inexistente não chama o provedor nem lança', async () => {
    repo.buscarArquivo.mockResolvedValue(arquivoSalvo({ estado: ESTADOS_DO_ARQUIVO.EXCLUIDO }));
    await excluirArquivo({ tenantId: TENANT_A, arquivoId: ARQUIVO });
    repo.buscarArquivo.mockResolvedValue(null);

    const inexistente = await excluirArquivo({ tenantId: TENANT_A, arquivoId: ARQUIVO });

    expect(inexistente.estado).toBeNull();
    expect(provedor.chamadas.apagar).toBe(0);
    expect(repo.marcarExcluido).not.toHaveBeenCalled();
  });

  it('provedor falhando: marca excluído com pendência', async () => {
    repo.buscarArquivo.mockResolvedValue(arquivoSalvo());
    provedor.falharCom(new Error('rede'));

    const resultado = await excluirArquivo({ tenantId: TENANT_A, arquivoId: ARQUIVO });

    expect(resultado.exclusaoPendente).toBe(true);
    expect(repo.marcarExcluido).toHaveBeenCalledWith(TENANT_A, ARQUIVO, { pendente: true });
  });

  it('indisponível: não há objeto, só marca', async () => {
    repo.buscarArquivo.mockResolvedValue(
      arquivoSalvo({ estado: ESTADOS_DO_ARQUIVO.INDISPONIVEL, motivo: 'cota_estourada' }),
    );

    await excluirArquivo({ tenantId: TENANT_A, arquivoId: ARQUIVO });
    expect(provedor.chamadas.apagar).toBe(0);
    expect(repo.marcarExcluido).toHaveBeenCalledWith(TENANT_A, ARQUIVO, { pendente: false });
  });

  it('excluirPorIds conta excluídos, pendentes e não encontrados, sem repetir id', async () => {
    const OUTRO = '00000000-0000-4000-8000-0000000000f2';

    repo.buscarArquivo.mockImplementation(async (_t, id) =>
      id === ARQUIVO ? arquivoSalvo() : null,
    );

    const relatorio = await excluirPorIds({ tenantId: TENANT_A, ids: [ARQUIVO, ARQUIVO, OUTRO] });

    expect(relatorio).toEqual({ excluidos: 1, pendentes: 0, naoEncontrados: 1 });
    expect(provedor.chamadas.apagar).toBe(1);
  });

  it('excluirArquivosDoTenant percorre as páginas até o fim', async () => {
    repo.listarIdsAtivos.mockResolvedValueOnce([ARQUIVO]).mockResolvedValueOnce([]);
    repo.buscarArquivo.mockResolvedValue(arquivoSalvo());

    const relatorio = await excluirArquivosDoTenant({ tenantId: TENANT_A, modulo: 'atendimento' });

    expect(relatorio.excluidos).toBe(1);

    expect(repo.listarIdsAtivos).toHaveBeenLastCalledWith(
      expect.objectContaining({ tenantId: TENANT_A, modulo: 'atendimento', depoisDe: ARQUIVO }),
    );
  });

  it('reprocessa as pendências: apaga e conclui só o que o provedor aceitou', async () => {
    repo.listarExclusoesPendentes.mockResolvedValue([
      { id: ARQUIVO, tenantId: TENANT_A, chave: arquivoSalvo().chave },
    ]);

    expect(await reprocessarExclusoesPendentes()).toEqual({ tentados: 1, concluidos: 1 });
    expect(repo.concluirExclusao).toHaveBeenCalledWith(TENANT_A, ARQUIVO);

    vi.clearAllMocks();
    provedor.falharCom(new Error('rede'));
    expect(await reprocessarExclusoesPendentes()).toEqual({ tentados: 1, concluidos: 0 });
    expect(repo.concluirExclusao).not.toHaveBeenCalled();
  });
});

describe('alerta de cota', () => {
  const usado80 = COTA_PADRAO_BYTES * OITENTA_E_CINCO_POR_CENTO;

  it('abaixo de 80%: nada', async () => {
    expect(await verificarAlertaDeCota({ usado: 1 })).toEqual({ nivel: null, enviados: 0 });
    expect(repo.reservarAlerta).not.toHaveBeenCalled();
  });

  it('aos 80%, com SMTP: e-mail a cada MASTER ativo, com o assunto e o corpo do dono', async () => {
    configurarArmazenamento({ config: SMTP, provedor });
    repo.emailsDosMasterAtivos.mockResolvedValue(['m1@plataforma.test', 'm2@plataforma.test']);

    const resultado = await verificarAlertaDeCota({ usado: usado80 });

    expect(resultado).toEqual({ nivel: AVISO, enviados: DOIS_MASTER });

    expect(smtp.sendPlatformEmail).toHaveBeenCalledWith(SMTP, {
      to: 'm1@plataforma.test',
      subject: 'CRMFlow: armazenamento em 80% da cota',
      text: 'O armazenamento de arquivos está em 85% da cota (8,5 GB de 10 GB). Ao chegar a 100%, arquivos novos ficam indisponíveis e as conversas seguem só em texto.',
    });
  });

  it('já avisado hoje (reserva negada): não manda', async () => {
    configurarArmazenamento({ config: SMTP, provedor });
    repo.reservarAlerta.mockResolvedValue(false);
    repo.emailsDosMasterAtivos.mockResolvedValue(['m1@plataforma.test']);
    expect((await verificarAlertaDeCota({ usado: usado80 })).enviados).toBe(0);
    expect(smtp.sendPlatformEmail).not.toHaveBeenCalled();
  });

  it('aos 100%: nível 100 e assunto com 100%', async () => {
    configurarArmazenamento({ config: SMTP, provedor });
    repo.emailsDosMasterAtivos.mockResolvedValue(['m1@plataforma.test']);
    await verificarAlertaDeCota({ usado: COTA_PADRAO_BYTES });
    expect(repo.reservarAlerta).toHaveBeenCalledWith(ESGOTADA, undefined);

    expect(smtp.sendPlatformEmail).toHaveBeenCalledWith(
      SMTP,
      expect.objectContaining({ subject: 'CRMFlow: armazenamento em 100% da cota' }),
    );
  });

  it('sem SMTP: só log, sem dado pessoal', async () => {
    repo.emailsDosMasterAtivos.mockResolvedValue(['m1@plataforma.test']);
    await verificarAlertaDeCota({ usado: usado80 });
    expect(smtp.sendPlatformEmail).not.toHaveBeenCalled();
    expect(repo.emailsDosMasterAtivos).not.toHaveBeenCalled();
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('85%'));
  });

  it('guardarArquivo dispara a verificação com o uso novo, e falha no alerta não derruba', async () => {
    repo.totalUsado.mockResolvedValue(usado80);
    repo.reservarAlerta.mockRejectedValue(new Error('banco'));

    const resultado = await guardarArquivo(entradaPng());

    expect(resultado.estado).toBe(ESTADOS_DO_ARQUIVO.DISPONIVEL);
    expect(repo.reservarAlerta).toHaveBeenCalledWith(AVISO, undefined);
  });
});

describe('um percentual só: tela, nível e e-mail cortam igual', () => {
  /** Um byte abaixo do limite: a tela não pode mostrar o limite sem o alerta. */
  const UM_BYTE = 1;
  const OITENTA_POR_CENTO = 0.8;
  const ABAIXO_DE_80 = COTA_PADRAO_BYTES * OITENTA_POR_CENTO - UM_BYTE;
  const ABAIXO_DE_100 = COTA_PADRAO_BYTES - UM_BYTE;
  const PERCENTUAL_CORTADO_80 = 79.99;
  const PERCENTUAL_CORTADO_100 = 99.99;

  it('logo abaixo de 80%: a tela mostra 79,99 e não há alerta', async () => {
    repo.totalUsado.mockResolvedValue(ABAIXO_DE_80);
    repo.usoPorTenant.mockResolvedValue([]);
    expect((await resumoDoArmazenamento()).percentual).toBe(PERCENTUAL_CORTADO_80);

    expect(await verificarAlertaDeCota({ usado: ABAIXO_DE_80 })).toEqual({
      nivel: null,
      enviados: 0,
    });
  });

  it('logo abaixo de 100%: a tela mostra 99,99 e o nível é 80, não 100', async () => {
    repo.totalUsado.mockResolvedValue(ABAIXO_DE_100);
    repo.usoPorTenant.mockResolvedValue([]);
    expect((await resumoDoArmazenamento()).percentual).toBe(PERCENTUAL_CORTADO_100);
    expect((await verificarAlertaDeCota({ usado: ABAIXO_DE_100 })).nivel).toBe(AVISO);
  });

  it('o e-mail mostra o mesmo valor cortado, com vírgula', async () => {
    configurarArmazenamento({ config: SMTP, provedor });
    repo.emailsDosMasterAtivos.mockResolvedValue(['m1@plataforma.test']);
    await verificarAlertaDeCota({ usado: ABAIXO_DE_100 });

    expect(smtp.sendPlatformEmail).toHaveBeenCalledWith(
      SMTP,
      expect.objectContaining({ text: expect.stringContaining('está em 99,99% da cota') }),
    );
  });
});

describe('resumo do MASTER', () => {
  it('soma, cota, percentual e a lista por tenant', async () => {
    const USADO = BYTES_POR_GB;
    const porTenant = [{ tenantId: TENANT_A, nome: 'A', bytes: USADO, arquivos: 1 }];

    repo.totalUsado.mockResolvedValue(USADO);
    repo.usoPorTenant.mockResolvedValue(porTenant);

    const DEZ_POR_CENTO = 10;

    expect(await resumoDoArmazenamento()).toEqual({
      usadoBytes: USADO,
      cotaBytes: COTA_PADRAO_BYTES,
      percentual: DEZ_POR_CENTO,
      porTenant,
    });
  });
});
