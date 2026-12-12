/**
 * @file Constantes do guia de configuração (M3 da sprint de negócio): estados, motivos de
 * conclusão e os itens com peso (decisão do dono, 11/12).
 */

/** Estado de cada item, sempre calculado dos dados (sem marcação manual). */
export const ESTADO_ITEM = Object.freeze({
  FEITO: 'feito',
  PENDENTE: 'pendente',
  NAO_SE_APLICA: 'nao_se_aplica',
});

/** Por que o guia foi concluído (`onboarding_tenant.motivo_conclusao`). */
export const MOTIVO_CONCLUSAO = Object.freeze({
  SCORE_100: 'score_100',
  DISPENSA: 'dispensa',
});

export const SCORE_MAXIMO = 100;

/**
 * Os itens do guia, na ordem da tela. A `chave` é estável: o front (tour do
 * Driver.js) e os módulos (`sinaisDeOnboarding`) a usam. `modulo` é a `key`
 * do módulo que calcula o item; `null` é do core. Os obrigatórios (60 pontos)
 * formam o "primeiro valor". Itens de vertical não entram aqui: um score de
 * vertical, se vier, é outro registro.
 *
 * @typedef {{ chave: string, peso: number, obrigatorio: boolean, modulo: string | null }} ItemOnboarding
 * @type {readonly ItemOnboarding[]}
 */
export const ITENS = Object.freeze([
  { chave: 'whatsapp_conectado', peso: 25, obrigatorio: true, modulo: 'atendimento' },
  { chave: 'lead_respondido', peso: 20, obrigatorio: true, modulo: 'atendimento' },
  { chave: 'funil_configurado', peso: 15, obrigatorio: true, modulo: 'crm' },
  { chave: 'bot_configurado', peso: 12, obrigatorio: false, modulo: 'atendimento' },
  { chave: 'horario_configurado', peso: 8, obrigatorio: false, modulo: 'atendimento' },
  { chave: 'campos_crm', peso: 8, obrigatorio: false, modulo: 'crm' },
  { chave: 'usuario_convidado', peso: 6, obrigatorio: false, modulo: null },
  { chave: 'formulario_publicado', peso: 6, obrigatorio: false, modulo: 'crm' },
]);
