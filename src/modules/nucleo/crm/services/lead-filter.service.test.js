import { describe, expect, it } from 'vitest';

import { HTTP_STATUS } from '#shared/constants/index.js';

import { CAMADA } from '../constants.js';
import {
  condicaoDaSituacao,
  dataDaPurga,
  inicioDaLixeira,
  montarCondicoes,
} from './lead-filter.service.js';

const CAMPOS = [
  { chave: 'nome', label: 'Nome', tipo: 'texto', camada: CAMADA.CAMADA_1 },
  {
    chave: 'status',
    label: 'Status',
    tipo: 'selecao',
    camada: CAMADA.CAMADA_1,
    opcoes: ['novo', 'ganho'],
  },
  { chave: 'tags', label: 'Tags', tipo: 'selecao_multipla', camada: CAMADA.CAMADA_1, opcoes: null },
  { chave: 'leadScore', label: 'Lead score', tipo: 'numero', camada: CAMADA.CAMADA_2 },
  {
    chave: 'segmento',
    label: 'Segmento',
    tipo: 'selecao',
    camada: CAMADA.CAMADA_3,
    opcoes: ['varejo', 'industria'],
  },
  { chave: 'renda', label: 'Renda', tipo: 'numero', camada: CAMADA.CAMADA_3 },
  { chave: 'aniversario', label: 'Aniversário', tipo: 'data', camada: CAMADA.CAMADA_3 },
];

const SCORE_MINIMO = 50;
const SCORE_MAXIMO = 90;

/** Junta o texto SQL de todas as condições, pra inspecionar o que foi gerado. */
function sqlDe(condicoes) {
  return condicoes.map((condicao) => condicao.sql).join(' AND ');
}

function valoresDe(condicoes) {
  return condicoes.flatMap((condicao) => condicao.values);
}

describe('montarCondicoes', () => {
  it('sem filtro nenhum, só a situação (ativos: fora da lixeira e do arquivo)', () => {
    const condicoes = montarCondicoes({}, CAMPOS);

    expect(condicoes).toHaveLength(1);
    expect(sqlDe(condicoes)).toBe('l.deleted_at IS NULL AND l.archived_at IS NULL');
  });

  it('busca textual vira ILIKE parametrizado com % e _ escapados', () => {
    const condicoes = montarCondicoes({ busca: '50%_off' }, CAMPOS);

    expect(sqlDe(condicoes)).toContain('l.nome ILIKE');
    expect(valoresDe(condicoes)).toContain('%50\\%\\_off%');
  });

  it('Camada 1/2 usa a coluna real do mapa fechado, nunca o texto do cliente', () => {
    const condicoes = montarCondicoes(
      {
        filtros: [
          { chave: 'status', operador: 'igual', valor: 'ganho' },
          { chave: 'leadScore', operador: 'entre', valor: { de: SCORE_MINIMO, ate: SCORE_MAXIMO } },
        ],
      },
      CAMPOS,
    );
    const sql = sqlDe(condicoes);

    expect(sql).toContain('l.status =');
    expect(sql).toContain('l.lead_score >=');
    expect(sql).toContain('l.lead_score <=');
    expect(valoresDe(condicoes)).toEqual(['ganho', SCORE_MINIMO, SCORE_MAXIMO]);
  });

  it('semResponsavel: sem responsável ou com responsável desativado', () => {
    const sql = sqlDe(montarCondicoes({ semResponsavel: true }, CAMPOS));

    expect(sql).toContain(
      'NOT EXISTS (SELECT 1 FROM usuarios u WHERE u.tenant_id = l.tenant_id AND u.id = l.usuario_responsavel_id AND u.ativo)',
    );
  });

  it('semResponsavel junto com usuarioResponsavelId é 400', () => {
    expect(() =>
      montarCondicoes(
        { semResponsavel: true, usuarioResponsavelId: '00000000-0000-0000-0000-000000000001' },
        CAMPOS,
      ),
    ).toThrow(
      expect.objectContaining({
        statusCode: HTTP_STATUS.BAD_REQUEST,
        fields: { semResponsavel: [expect.any(String)] },
      }),
    );
  });

  it('valor malicioso continua sendo parâmetro, nunca SQL', () => {
    const ataque = "x'; DROP TABLE leads; --";
    const condicoes = montarCondicoes(
      { filtros: [{ chave: 'nome', operador: 'contem', valor: ataque }] },
      CAMPOS,
    );

    expect(sqlDe(condicoes)).not.toContain('DROP');
    expect(valoresDe(condicoes)).toContain(`%${ataque}%`);
  });

  it('Camada 3 de seleção usa containment (@>) pra aproveitar o GIN', () => {
    const condicoes = montarCondicoes(
      { filtros: [{ chave: 'segmento', operador: 'igual', valor: 'varejo' }] },
      CAMPOS,
    );

    expect(sqlDe(condicoes)).toContain('l.custom_fields @>');
    expect(valoresDe(condicoes)).toContain(JSON.stringify({ segmento: 'varejo' }));
  });

  it('Camada 3 numérica usa cast protegido por jsonb_typeof', () => {
    const condicoes = montarCondicoes(
      { filtros: [{ chave: 'renda', operador: 'entre', valor: { de: SCORE_MINIMO } }] },
      CAMPOS,
    );

    expect(sqlDe(condicoes)).toContain('jsonb_typeof');
  });

  it('tags (array nativo) usa ANY / && em vez de igualdade', () => {
    const contem = montarCondicoes(
      { filtros: [{ chave: 'tags', operador: 'contem', valor: 'vip' }] },
      CAMPOS,
    );

    expect(sqlDe(contem)).toContain('= ANY(l.tags)');

    const algum = montarCondicoes(
      { filtros: [{ chave: 'tags', operador: 'e_um_dos', valor: ['vip', 'b2b'] }] },
      CAMPOS,
    );

    expect(sqlDe(algum)).toContain('l.tags &&');
  });

  it('rejeita campo que não está entre os ativos (ex: Camada 2 desligada)', () => {
    expect(() =>
      montarCondicoes({ filtros: [{ chave: 'cpf', operador: 'igual', valor: '123' }] }, CAMPOS),
    ).toThrow('"cpf" não é um campo ativo para filtro');
  });

  it('rejeita operador incompatível com o tipo', () => {
    expect(() =>
      montarCondicoes(
        { filtros: [{ chave: 'leadScore', operador: 'contem', valor: 'x' }] },
        CAMPOS,
      ),
    ).toThrow('Operador "contem" não se aplica');
  });

  it('rejeita valor de tipo errado', () => {
    expect(() =>
      montarCondicoes(
        { filtros: [{ chave: 'leadScore', operador: 'igual', valor: 'alto' }] },
        CAMPOS,
      ),
    ).toThrow('Informe um número');

    expect(() =>
      montarCondicoes(
        { filtros: [{ chave: 'aniversario', operador: 'igual', valor: 'ontem' }] },
        CAMPOS,
      ),
    ).toThrow('Informe uma data válida');
  });

  it('entre sem "de" nem "ate" é rejeitado', () => {
    expect(() =>
      montarCondicoes({ filtros: [{ chave: 'leadScore', operador: 'entre', valor: {} }] }, CAMPOS),
    ).toThrow('Informe "de" e/ou "ate"');
  });

  it('vazio/nao_vazio não exigem valor', () => {
    const condicoes = montarCondicoes(
      {
        filtros: [
          { chave: 'nome', operador: 'nao_vazio' },
          { chave: 'segmento', operador: 'vazio' },
        ],
      },
      CAMPOS,
    );

    expect(condicoes).toHaveLength(['situacao', 'nome', 'segmento'].length);
  });
});

describe('personalizado lido pelo id do campo', () => {
  const ID_SEGMENTO = '11111111-1111-1111-1111-111111111111';
  const CAMPOS_POR_ID = CAMPOS.map((campo) =>
    campo.chave === 'segmento' ? { ...campo, chaveArmazenamento: ID_SEGMENTO } : campo,
  );

  it('lê o JSONB pelo id, mas o cliente continua filtrando pela chave', () => {
    const condicoes = montarCondicoes(
      { filtros: [{ chave: 'segmento', operador: 'igual', valor: 'varejo' }] },
      CAMPOS_POR_ID,
    );

    expect(valoresDe(condicoes)).toContain(JSON.stringify({ [ID_SEGMENTO]: 'varejo' }));
    expect(valoresDe(condicoes)).not.toContain(JSON.stringify({ segmento: 'varejo' }));
  });

  it('operadores de texto/vazio também usam o id como caminho', () => {
    const condicoes = montarCondicoes(
      { filtros: [{ chave: 'segmento', operador: 'vazio' }] },
      CAMPOS_POR_ID,
    );

    expect(valoresDe(condicoes)).toContain(ID_SEGMENTO);
  });
});

describe('tipos MVP do M2 no filtro', () => {
  const VALOR_MIN = 100;
  const CAMPOS_M2 = [
    { chave: 'celular', label: 'Celular', tipo: 'telefone', camada: CAMADA.CAMADA_3 },
    { chave: 'contrato', label: 'Contrato', tipo: 'monetario', camada: CAMADA.CAMADA_3 },
    { chave: 'contato', label: 'Contato', tipo: 'email', camada: CAMADA.CAMADA_3 },
    { chave: 'notas', label: 'Notas', tipo: 'texto_longo', camada: CAMADA.CAMADA_3 },
  ];

  it('telefone com máscara casa com o valor gravado só em dígitos', () => {
    const condicoes = montarCondicoes(
      { filtros: [{ chave: 'celular', operador: 'igual', valor: '(11) 99999-0000' }] },
      CAMPOS_M2,
    );

    expect(valoresDe(condicoes)).toContain(JSON.stringify({ celular: '11999990000' }));
  });

  it('monetário aceita faixa numérica com cast protegido', () => {
    const condicoes = montarCondicoes(
      { filtros: [{ chave: 'contrato', operador: 'entre', valor: { de: VALOR_MIN } }] },
      CAMPOS_M2,
    );

    expect(sqlDe(condicoes)).toContain('jsonb_typeof');
    expect(valoresDe(condicoes)).toContain(VALOR_MIN);
  });

  it('e-mail compara em minúsculas', () => {
    const condicoes = montarCondicoes(
      { filtros: [{ chave: 'contato', operador: 'igual', valor: 'Ana@X.COM' }] },
      CAMPOS_M2,
    );

    expect(valoresDe(condicoes)).toContain(JSON.stringify({ contato: 'ana@x.com' }));
  });

  it('texto longo não aceita igualdade (só contém/vazio)', () => {
    expect(() =>
      montarCondicoes({ filtros: [{ chave: 'notas', operador: 'igual', valor: 'x' }] }, CAMPOS_M2),
    ).toThrow(/não se aplica/);
  });
});

describe('e-mail e telefone nativos (tipos email/telefone)', () => {
  const NATIVOS = [
    { chave: 'email', label: 'E-mail', tipo: 'email', camada: CAMADA.CAMADA_1 },
    { chave: 'telefone', label: 'Telefone', tipo: 'telefone', camada: CAMADA.CAMADA_1 },
  ];

  it('telefone compara sem máscara dos dois lados (cobre linha antiga com máscara)', () => {
    const condicoes = montarCondicoes(
      { filtros: [{ chave: 'telefone', operador: 'contem', valor: '(11) 9888' }] },
      NATIVOS,
    );

    expect(sqlDe(condicoes)).toContain("regexp_replace(l.telefone, '[^0-9]', '', 'g') ILIKE");
    expect(valoresDe(condicoes)).toEqual(['%119888%']);
  });

  it('e-mail compara em minúsculas', () => {
    const condicoes = montarCondicoes(
      { filtros: [{ chave: 'email', operador: 'igual', valor: ' Ana@X.com ' }] },
      NATIVOS,
    );

    expect(sqlDe(condicoes)).toContain('lower(l.email) =');
    expect(valoresDe(condicoes)).toEqual(['ana@x.com']);
  });

  it('busca com cara de telefone procura pelos dígitos; busca com letra, não', () => {
    const porTelefone = montarCondicoes({ busca: '(11) 9888-7' }, NATIVOS);

    expect(sqlDe(porTelefone)).toContain("regexp_replace(l.telefone, '[^0-9]', '', 'g') LIKE");
    expect(valoresDe(porTelefone)).toContain('%1198887%');

    const porNome = montarCondicoes({ busca: 'Ana 2' }, NATIVOS);

    expect(sqlDe(porNome)).toContain('l.telefone ILIKE');
  });
});

describe('busca pelo identificador do layout (M4)', () => {
  const CNPJ = { chave: 'cnpj', camada: CAMADA.CAMADA_2, id: 'id-cnpj' };

  it('CNPJ com e sem pontuação geram a mesma condição (chave dedup_cnpj, prefixo)', () => {
    const comMascara = montarCondicoes({ busca: '12.345.678/0001-90' }, CAMPOS, {
      identificador: CNPJ,
    });
    const semMascara = montarCondicoes({ busca: '12345678000190' }, CAMPOS, {
      identificador: CNPJ,
    });

    expect(sqlDe(comMascara)).toContain('l.dedup_cnpj LIKE');
    expect(valoresDe(comMascara)).toContain('12345678000190%');
    expect(valoresDe(semMascara)).toContain('12345678000190%');
  });

  it('CNPJ alfanumérico (M7): letras viram maiúsculas na chave; identificador de texto vira ILIKE', () => {
    expect(
      valoresDe(montarCondicoes({ busca: '12.abc.345/01de' }, CAMPOS, { identificador: CNPJ })),
    ).toContain('12ABC34501DE%');

    expect(sqlDe(montarCondicoes({ busca: '---' }, CAMPOS, { identificador: CNPJ }))).not.toContain(
      'dedup_cnpj',
    );

    const empresa = montarCondicoes({ busca: 'Acme' }, CAMPOS, {
      identificador: { chave: 'empresa', camada: CAMADA.CAMADA_2 },
    });

    expect(sqlDe(empresa)).toContain('l.empresa ILIKE');

    const personalizado = montarCondicoes({ busca: 'Acme' }, CAMPOS, {
      identificador: { chave: 'razao', camada: CAMADA.CAMADA_3, id: 'id-razao' },
    });

    expect(sqlDe(personalizado)).toContain('l.custom_fields->>');
    expect(valoresDe(personalizado)).toContain('id-razao');
  });

  it('sem identificador (Nome), a busca segue igual', () => {
    expect(sqlDe(montarCondicoes({ busca: '123' }, CAMPOS))).not.toContain('cnpj');
  });
});

describe('situação do lead (M5)', () => {
  const AGORA = new Date('2026-10-16T12:00:00Z');

  it('toda consulta exclui a lixeira, a menos que ela seja pedida', () => {
    for (const situacao of [undefined, 'ativos', 'arquivados']) {
      expect(sqlDe(montarCondicoes({ situacao, busca: 'ana' }, CAMPOS))).toContain(
        'l.deleted_at IS NULL',
      );
    }
  });

  it('arquivados: fora da lixeira e com archived_at', () => {
    expect(condicaoDaSituacao('arquivados').sql).toBe(
      'l.deleted_at IS NULL AND l.archived_at IS NOT NULL',
    );
  });

  it('lixeira: só o que foi excluído dentro do prazo de 30 dias', () => {
    const condicao = condicaoDaSituacao('lixeira', { agora: AGORA });

    expect(condicao.sql).toBe('l.deleted_at >= ?');
    expect(condicao.values).toEqual([new Date('2026-09-16T12:00:00Z')]);
  });

  it('sem a feature crm.arquivo, "ativos" inclui os arquivados (kill switch não esconde lead)', () => {
    expect(condicaoDaSituacao('ativos', { comArquivo: false }).sql).toBe('l.deleted_at IS NULL');
  });

  it('prazo e purga são o mesmo intervalo', () => {
    const excluidoEm = new Date('2026-10-01T00:00:00Z');

    expect(dataDaPurga(excluidoEm)).toEqual(new Date('2026-10-31T00:00:00Z'));
    expect(inicioDaLixeira(dataDaPurga(excluidoEm))).toEqual(excluidoEm);
  });
});

describe('tipos do M11 no filtro', () => {
  const CAMPOS_M11 = [
    { chave: 'cpf', label: 'CPF', tipo: 'cpf', camada: CAMADA.CAMADA_2 },
    { chave: 'cnpj', label: 'CNPJ', tipo: 'cnpj', camada: CAMADA.CAMADA_2 },
    { chave: 'cep', label: 'CEP', tipo: 'cep', camada: CAMADA.CAMADA_2 },
    { chave: 'horario', label: 'Horário', tipo: 'hora', camada: CAMADA.CAMADA_3 },
    { chave: 'viagem', label: 'Viagem', tipo: 'intervalo_datas', camada: CAMADA.CAMADA_3 },
    { chave: 'entrega', label: 'Entrega', tipo: 'endereco', camada: CAMADA.CAMADA_3 },
    { chave: 'consultor', label: 'Consultor', tipo: 'usuario', camada: CAMADA.CAMADA_3 },
  ];

  it('CPF/CNPJ nativos usam a coluna de duplicidade (já sem máscara); CEP, só os dígitos', () => {
    const condicoes = montarCondicoes(
      {
        filtros: [
          { chave: 'cpf', operador: 'igual', valor: '529.982.247-25' },
          { chave: 'cnpj', operador: 'contem', valor: '12.abc' },
          { chave: 'cep', operador: 'igual', valor: '01310-100' },
        ],
      },
      CAMPOS_M11,
    );
    const sql = sqlDe(condicoes);

    expect(sql).toContain('l.dedup_cpf =');
    expect(sql).toContain('l.dedup_cnpj ILIKE');
    expect(sql).toContain("regexp_replace(l.cep, '[^0-9]', '', 'g') =");
    expect(valoresDe(condicoes)).toEqual(['52998224725', '%12ABC%', '01310100']);
  });

  it('hora: faixa com cast pra time; igualdade normaliza 9:05 → 09:05', () => {
    const faixa = montarCondicoes(
      { filtros: [{ chave: 'horario', operador: 'entre', valor: { de: '8:00', ate: '12:00' } }] },
      CAMPOS_M11,
    );

    expect(sqlDe(faixa)).toContain('::time');
    expect(valoresDe(faixa)).toEqual(expect.arrayContaining(['08:00', '12:00']));

    const igual = montarCondicoes(
      { filtros: [{ chave: 'horario', operador: 'igual', valor: '9:05' }] },
      CAMPOS_M11,
    );

    expect(valoresDe(igual)).toContain(JSON.stringify({ horario: '09:05' }));

    expect(() =>
      montarCondicoes(
        { filtros: [{ chave: 'horario', operador: 'entre', valor: { de: 'meio-dia' } }] },
        CAMPOS_M11,
      ),
    ).toThrow(/hora/);
  });

  it('intervalo: "entre" é sobreposição (começa até o fim do filtro e termina depois do início)', () => {
    const condicoes = montarCondicoes(
      {
        filtros: [
          { chave: 'viagem', operador: 'entre', valor: { de: '2026-02-01', ate: '2026-02-28' } },
        ],
      },
      CAMPOS_M11,
    );
    const sql = sqlDe(condicoes);

    expect(sql).toContain("->>'de'");
    expect(sql).toContain("->>'ate'");
    expect(sql).toMatch(/<=.*>=/s);
  });

  it('endereço: "contém" procura nos valores das partes, não nos nomes das chaves', () => {
    const condicoes = montarCondicoes(
      { filtros: [{ chave: 'entrega', operador: 'contem', valor: 'Recife' }] },
      CAMPOS_M11,
    );

    expect(sqlDe(condicoes)).toContain('jsonb_each_text');
    expect(valoresDe(condicoes)).toContain('%Recife%');
  });

  it('objeto vazio conta como vazio', () => {
    const condicoes = montarCondicoes(
      { filtros: [{ chave: 'entrega', operador: 'vazio' }] },
      CAMPOS_M11,
    );

    expect(sqlDe(condicoes)).toContain("'{}'::jsonb");
  });

  it('usuário compara em minúsculas; endereço não aceita igualdade', () => {
    const condicoes = montarCondicoes(
      {
        filtros: [
          { chave: 'consultor', operador: 'igual', valor: '00000000-0000-0000-0000-0000000000AA' },
        ],
      },
      CAMPOS_M11,
    );

    expect(valoresDe(condicoes)).toContain(
      JSON.stringify({ consultor: '00000000-0000-0000-0000-0000000000aa' }),
    );

    expect(() =>
      montarCondicoes(
        { filtros: [{ chave: 'entrega', operador: 'igual', valor: 'x' }] },
        CAMPOS_M11,
      ),
    ).toThrow(/não se aplica/);
  });
});

describe('filtros do ciclo de vida (FC4)', () => {
  const OCULTO = '00000000-0000-0000-0000-0000000000aa';
  const FUSO = 'America/Recife';
  const DUAS_ABERTAS = 2;
  const CINCO_ABERTAS = 5;
  const QUATRO_LIMITES = 4;
  const DE_E_ATE = 2;
  const COM_PESSOA_VISIVEL = 3;

  /** Condições além da situação. */
  const doCiclo = (filtro, opcoes) => montarCondicoes(filtro, CAMPOS, opcoes).slice(1);

  it('cicloDeVida vira "é um dos" sobre o ciclo calculado', () => {
    const condicoes = doCiclo({ cicloDeVida: ['cliente', 'lead'] });

    expect(condicoes).toHaveLength(1);
    expect(sqlDe(condicoes)).toContain('= ANY(?::text[])');
    expect(sqlDe(condicoes)).toContain('bool_or');
    expect(valoresDe(condicoes)).toContainEqual(['cliente', 'lead']);
  });

  it('ciclo inválido ou lista vazia é 400 no cicloDeVida', () => {
    for (const cicloDeVida of [['prospect'], [], 'cliente']) {
      expect(() => montarCondicoes({ cicloDeVida }, CAMPOS)).toThrow(
        expect.objectContaining({
          statusCode: HTTP_STATUS.BAD_REQUEST,
          fields: { cicloDeVida: [expect.stringContaining('Ciclo de vida deve ser um de')] },
        }),
      );
    }
  });

  it('datas comparam o dia no fuso do tenant, inclusivas nas duas pontas', () => {
    const condicoes = doCiclo(
      {
        clienteDesdeDe: '2026-10-01',
        clienteDesdeAte: '2026-10-31',
        ultimaCompraDe: '2026-11-01',
        ultimaCompraAte: '2026-11-30',
      },
      { fuso: FUSO },
    );

    expect(condicoes).toHaveLength(QUATRO_LIMITES);

    const [desdeDe, desdeAte, ultimaDe, ultimaAte] = condicoes;

    expect(desdeDe.sql).toContain('min(d.won_at)');
    expect(desdeDe.sql).toMatch(/AT TIME ZONE 'UTC'\) AT TIME ZONE \?\)::date >= \?::date$/);
    expect(desdeAte.sql).toMatch(/::date <= \?::date$/);
    expect(ultimaDe.sql).toContain('max(d.won_at)');
    expect(ultimaAte.sql).toMatch(/::date <= \?::date$/);
    expect(desdeDe.values).toContain(FUSO);
    expect(desdeDe.values.at(-1)).toBe('2026-10-01');
    expect(ultimaAte.values.at(-1)).toBe('2026-11-30');
  });

  it('sem fuso informado, o padrão', () => {
    const [condicao] = doCiclo({ ultimaCompraAte: '2026-10-31' });

    expect(condicao.values).toContain('America/Sao_Paulo');
  });

  it('De depois do Ate é 400 no De', () => {
    for (const [de, ate] of [
      ['clienteDesdeDe', 'clienteDesdeAte'],
      ['ultimaCompraDe', 'ultimaCompraAte'],
    ]) {
      expect(() => montarCondicoes({ [de]: '2026-11-02', [ate]: '2026-11-01' }, CAMPOS)).toThrow(
        expect.objectContaining({
          statusCode: HTTP_STATUS.BAD_REQUEST,
          fields: { [de]: ['A data inicial não pode ser depois da final'] },
        }),
      );
    }

    // O mesmo dia nas duas pontas vale.
    expect(doCiclo({ clienteDesdeDe: '2026-11-01', clienteDesdeAte: '2026-11-01' })).toHaveLength(
      DE_E_ATE,
    );
  });

  it('abertas: mínimo e máximo inclusivos; Min > Max é 400 no Min', () => {
    const condicoes = doCiclo({
      oportunidadesAbertasMin: DUAS_ABERTAS,
      oportunidadesAbertasMax: CINCO_ABERTAS,
    });

    expect(condicoes).toHaveLength(DE_E_ATE);
    expect(condicoes[0].sql).toMatch(/>= \?::int$/);
    expect(condicoes[1].sql).toMatch(/<= \?::int$/);
    expect(condicoes[0].sql).toContain('d.archived_at IS NULL');
    expect(condicoes[0].values.at(-1)).toBe(DUAS_ABERTAS);

    expect(() =>
      montarCondicoes(
        { oportunidadesAbertasMin: CINCO_ABERTAS, oportunidadesAbertasMax: DUAS_ABERTAS },
        CAMPOS,
      ),
    ).toThrow(
      expect.objectContaining({
        fields: { oportunidadesAbertasMin: ['O mínimo não pode ser maior que o máximo'] },
      }),
    );

    // Zero é um filtro de verdade (quem não tem nenhuma aberta).
    expect(doCiclo({ oportunidadesAbertasMax: 0 })).toHaveLength(1);
  });

  it('conta sem os pipelines ocultos do papel (D4)', () => {
    const condicoes = montarCondicoes({ cicloDeVida: ['cliente'] }, CAMPOS, {
      pipelinesOcultos: [OCULTO],
    });

    // Situação, pessoa visível e o ciclo.
    expect(condicoes).toHaveLength(COM_PESSOA_VISIVEL);
    expect(condicoes[2].sql).toContain('d.pipeline_id <> ALL(?::uuid[])');
    expect(condicoes[2].values).toContainEqual([OCULTO]);
  });

  it('no quadro: ocultos só no ciclo, sem filtrar a pessoa', () => {
    const condicoes = montarCondicoes({ oportunidadesAbertasMin: 1 }, CAMPOS, {
      ocultosDoCiclo: [OCULTO],
    });

    // Situação e o ciclo.
    expect(condicoes).toHaveLength(DE_E_ATE);
    expect(condicoes[1].values).toContainEqual([OCULTO]);
  });
});
