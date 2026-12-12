/**
 * @file Os textos de template de utilidade que sugerimos ao dono para aprovar na Meta (S2-B06 e
 * S2-B07): o nome, o corpo com {{1}}, {{2}}..., as variáveis na ordem, os botões do lembrete e um
 * exemplo para o formulário da Meta. É só sugestão: o dono cadastra e a Meta aprova (pendência
 * humana). Categoria sempre UTILIDADE (nunca marketing).
 */
import { TIPOS_DE_LEMBRETE, VARIAVEIS_DO_TEMPLATE as V } from './constants.js';

export const TEMPLATES_SUGERIDOS = Object.freeze({
  [TIPOS_DE_LEMBRETE.CONFIRMACAO]: Object.freeze({
    nome: 'confirmacao_de_agendamento',
    idioma: 'pt_BR',
    categoria: 'utility',
    corpo:
      'Olá, {{1}}! Seu agendamento de {{2}} está confirmado para {{3}} às {{4}}. ' +
      'Se precisar remarcar ou cancelar, responda esta mensagem.',
    variaveis: [V.NOME, V.SERVICO, V.DATA, V.HORA],
    botoes: [],
    exemplo: ['Maria', 'Consulta', 'qua, 04/03/2026', '14:00'],
  }),
  [TIPOS_DE_LEMBRETE.LEMBRETE]: Object.freeze({
    nome: 'lembrete_de_agendamento',
    idioma: 'pt_BR',
    categoria: 'utility',
    corpo:
      'Olá, {{1}}! Lembrete do seu agendamento de {{2}}: {{3}} às {{4}}. ' +
      'Você confirma a sua presença?',
    variaveis: [V.NOME, V.SERVICO, V.DATA, V.HORA],
    botoes: ['Confirmo', 'Quero remarcar'],
    exemplo: ['Maria', 'Consulta', 'qua, 04/03/2026', '14:00'],
  }),
  [TIPOS_DE_LEMBRETE.ANAMNESE]: Object.freeze({
    nome: 'anamnese_antes_da_consulta',
    idioma: 'pt_BR',
    categoria: 'utility',
    corpo:
      'Olá, {{1}}! Para agilizar o seu atendimento de {{2}} em {{3}} às {{4}}, ' +
      'preencha o formulário pelo seu link pessoal: {{5}} Obrigado!',
    variaveis: [V.NOME, V.SERVICO, V.DATA, V.HORA, V.LINK],
    botoes: [],
    exemplo: [
      'Maria',
      'Consulta',
      'qua, 04/03/2026',
      '14:00',
      'https://app.exemplo.com.br/f/abc123',
    ],
  }),
});
