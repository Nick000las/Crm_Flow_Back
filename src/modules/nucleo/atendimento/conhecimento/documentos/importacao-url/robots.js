/**
 * @file Leitura simples do robots.txt (S2-C02): grupos por `User-agent`, `Allow` e `Disallow`
 * com `*` e `$`, a regra mais longa vence e, no empate, `Allow`. Fica de fora: `Crawl-delay`,
 * `Sitemap` e a meta `robots` da página. Funções puras.
 */

const LINHAS_MAXIMAS = 5_000;

/** @param {string} padrao  caminho do robots.txt com `*` e `$` */
function padraoParaRegex(padrao) {
  const fim = padrao.endsWith('$');
  const corpo = (fim ? padrao.slice(0, -1) : padrao)
    .split('*')
    .map((parte) => parte.replace(/[.+?^${}()|[\]\\]/gu, '\\$&'))
    .join('.*');

  return new RegExp(`^${corpo}${fim ? '$' : ''}`, 'u');
}

/**
 * @param {string} texto
 * @returns {{ agentes: string[], regras: { permite: boolean, padrao: string }[] }[]}
 */
function grupos(texto) {
  /** @type {{ agentes: string[], regras: { permite: boolean, padrao: string }[] }[]} */
  const todos = [];
  let atual = null;
  let lendoAgentes = false;

  for (const linha of texto.split(/\r?\n/u).slice(0, LINHAS_MAXIMAS)) {
    const [campo, ...resto] = linha.replace(/#.*$/u, '').split(':');
    const valor = resto.join(':').trim();
    const chave = campo.trim().toLowerCase();

    if (chave === 'user-agent') {
      if (!lendoAgentes || !atual) {
        atual = { agentes: [], regras: [] };
        todos.push(atual);
      }

      atual.agentes.push(valor.toLowerCase());
      lendoAgentes = true;
    } else if ((chave === 'allow' || chave === 'disallow') && atual) {
      lendoAgentes = false;

      if (valor) {
        atual.regras.push({ permite: chave === 'allow', padrao: valor });
      }
    } else if (chave) {
      lendoAgentes = false;
    }
  }

  return todos;
}

/**
 * O robô de `token` pode ler `caminho` (com a query)? Grupo do token (por conter o nome) antes
 * do `*`; sem grupo aplicável ou sem regra casando: pode.
 *
 * @param {string} texto  o robots.txt
 * @param {string} caminho  `/servicos?x=1`
 * @param {string} token  nome do robô, minúsculo
 */
export function robotsPermite(texto, caminho, token) {
  const todos = grupos(texto);
  const doRobo = todos.filter((g) => g.agentes.some((a) => a !== '*' && token.includes(a) && a));
  const escolhidos = doRobo.length > 0 ? doRobo : todos.filter((g) => g.agentes.includes('*'));
  let melhor = { tamanho: -1, permite: true };

  for (const { padrao, permite } of escolhidos.flatMap((g) => g.regras)) {
    if (padraoParaRegex(padrao).test(caminho)) {
      const tamanho = padrao.length;

      if (tamanho > melhor.tamanho || (tamanho === melhor.tamanho && permite)) {
        melhor = { tamanho, permite };
      }
    }
  }

  return melhor.permite;
}
