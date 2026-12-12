/**
 * @file Quais endereços IP a importação de página pode alcançar (defesa contra SSRF): só IP
 * público e roteável. Funções puras. Bloqueia loopback, rede privada, link-local (inclui o
 * metadado de nuvem 169.254.169.254), CGNAT, multicast, reservados e documentação; em IPv6,
 * loopback, não especificado, ULA, link-local, site-local, multicast, documentação, descarte,
 * e as formas que embutem um IPv4 (mapeado `::ffff:a.b.c.d`, NAT64, 6to4, compatível), que são
 * julgadas pelo IPv4 embutido.
 */
import { isIP } from 'node:net';

const FAMILIA_V4 = 4;
const FAMILIA_V6 = 6;
const BITS_DO_OCTETO = 8;
const BITS_DO_GRUPO = 16;
const OCTETOS = 4;
const GRUPOS = 8;
const BASE_DO_OCTETO = 256;
const BASE_HEXA = 16;
const OCTETO_MAXIMO = 255;
const GRUPO_TODO_UM = 0xffff;
const GRUPOS_DO_PREFIXO_MAPEADO = 5;
const GRUPOS_DO_PREFIXO_NAT64 = 6;
const GRUPOS_DO_V4 = 2;
const BASE_BINARIA = 2;

/** Prefixos IPv4 bloqueados (CIDR). */
const V4_BLOQUEADOS = [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.88.99.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/4',
  '240.0.0.0/4',
].map((cidr) => {
  const [base, bits] = cidr.split('/');

  return { grupos: v4ParaOctetos(base) ?? [], bits: Number(bits) };
});

/** Prefixos IPv6 bloqueados (CIDR). */
const V6_BLOQUEADOS = [
  '::/128',
  '::1/128',
  '100::/64',
  '2001::/32',
  '2001:db8::/32',
  'fc00::/7',
  'fe80::/10',
  'fec0::/10',
  'ff00::/8',
].map((cidr) => {
  const [base, bits] = cidr.split('/');

  return { grupos: v6ParaGrupos(base) ?? [], bits: Number(bits) };
});

/** NAT64 (`64:ff9b::/96`) e 6to4 (`2002::/16`): o IPv4 vem embutido. */
const PREFIXO_NAT64 = v6ParaGrupos('64:ff9b::')?.slice(0, GRUPOS_DO_PREFIXO_NAT64) ?? [];
const PREFIXO_6TO4 = v6ParaGrupos('2002::')?.[0];

/**
 * @param {string} texto  IPv4 em decimal pontuado
 * @returns {number[] | null}
 */
function v4ParaOctetos(texto) {
  const partes = texto.split('.');

  if (partes.length !== OCTETOS) {
    return null;
  }

  const octetos = partes.map((parte) => (/^\d{1,3}$/u.test(parte) ? Number(parte) : Number.NaN));

  return octetos.every((octeto) => octeto <= OCTETO_MAXIMO) ? octetos : null;
}

/**
 * IPv6 (já validado por `isIP`) em 8 grupos de 16 bits. Aceita `::`, o final em IPv4 e a zona
 * (`%eth0`).
 *
 * @param {string} texto
 * @returns {number[] | null}
 */
function v6ParaGrupos(texto) {
  let limpo = texto.split('%')[0].toLowerCase();
  const ultimo = limpo.split(':').at(-1) ?? '';

  if (ultimo.includes('.')) {
    const octetos = v4ParaOctetos(ultimo);

    if (!octetos) {
      return null;
    }

    const alto = octetos[0] * BASE_DO_OCTETO + octetos[1];
    const baixo = octetos[2] * BASE_DO_OCTETO + octetos[3];

    limpo = `${limpo.slice(0, limpo.length - ultimo.length)}${alto.toString(BASE_HEXA)}:${baixo.toString(BASE_HEXA)}`;
  }

  const [inicio, fim, sobra] = limpo.split('::');

  if (sobra !== undefined) {
    return null;
  }

  const antes = inicio ? inicio.split(':') : [];
  const depois = fim ? fim.split(':') : [];
  const faltam = GRUPOS - antes.length - depois.length;

  if ((fim === undefined && faltam !== 0) || faltam < 0) {
    return null;
  }

  const grupos = [...antes, ...Array(fim === undefined ? 0 : faltam).fill('0'), ...depois];

  return grupos.every((grupo) => /^[0-9a-f]{1,4}$/u.test(grupo))
    ? grupos.map((grupo) => Number.parseInt(grupo, BASE_HEXA))
    : null;
}

/**
 * O endereço (lista de octetos ou grupos) está dentro do prefixo de `bits` bits?
 *
 * @param {number[]} valor
 * @param {{ grupos: number[], bits: number }} prefixo
 * @param {number} largura  bits de cada elemento (8 no IPv4, 16 no IPv6)
 */
function dentro(valor, { grupos, bits }, largura) {
  const inteiros = Math.floor(bits / largura);
  const resto = bits % largura;

  for (let i = 0; i < inteiros; i += 1) {
    if (valor[i] !== grupos[i]) {
      return false;
    }
  }

  if (resto === 0) {
    return true;
  }

  const tamanho = BASE_BINARIA ** (largura - resto);

  return Math.floor(valor[inteiros] / tamanho) === Math.floor(grupos[inteiros] / tamanho);
}

/** @param {number[]} octetos */
const v4Publico = (octetos) =>
  !V4_BLOQUEADOS.some((regra) => dentro(octetos, regra, BITS_DO_OCTETO));

/** Os dois grupos de 16 bits como 4 octetos de um IPv4. @param {number[]} dois */
const octetosDe = ([alto, baixo]) => [
  Math.floor(alto / BASE_DO_OCTETO),
  alto % BASE_DO_OCTETO,
  Math.floor(baixo / BASE_DO_OCTETO),
  baixo % BASE_DO_OCTETO,
];

/** @param {number[]} grupos */
function v6Publico(grupos) {
  const prefixoZero = grupos.slice(0, GRUPOS_DO_PREFIXO_MAPEADO).every((g) => g === 0);

  // ::ffff:a.b.c.d (mapeado) e ::a.b.c.d (compatível): julga o IPv4 embutido.
  if (
    prefixoZero &&
    (grupos[GRUPOS_DO_PREFIXO_MAPEADO] === GRUPO_TODO_UM || grupos[GRUPOS_DO_PREFIXO_MAPEADO] === 0)
  ) {
    return v4Publico(octetosDe(grupos.slice(GRUPOS - GRUPOS_DO_V4)));
  }

  // 64:ff9b::a.b.c.d (NAT64): julga o IPv4 embutido.
  if (PREFIXO_NAT64.every((g, i) => grupos[i] === g)) {
    return v4Publico(octetosDe(grupos.slice(GRUPOS - GRUPOS_DO_V4)));
  }

  // 2002:AABB:CCDD::/48 (6to4): julga o IPv4 embutido.
  if (grupos[0] === PREFIXO_6TO4) {
    return v4Publico(octetosDe(grupos.slice(1, 1 + GRUPOS_DO_V4)));
  }

  return !V6_BLOQUEADOS.some((regra) => dentro(grupos, regra, BITS_DO_GRUPO));
}

/**
 * O IP (texto, v4 ou v6) é público e pode ser alcançado? Texto que não é IP: `false`.
 *
 * @param {string} ip
 * @returns {boolean}
 */
export function ipPublico(ip) {
  const familia = isIP(ip);

  if (familia === FAMILIA_V4) {
    const octetos = v4ParaOctetos(ip);

    return octetos !== null && v4Publico(octetos);
  }

  if (familia === FAMILIA_V6) {
    const grupos = v6ParaGrupos(ip);

    return grupos !== null && v6Publico(grupos);
  }

  return false;
}
