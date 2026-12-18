// Entrada pelo HUBBI (bi.sebratel.net.br) — 17/12/2026.
//
// O HUBBI abre este painel (num iframe, ou numa aba nova quando o link é http) com
// `?sso_token=<jwt>` na URL do cartão. O JWT é HS256, assinado com o segredo do HUBBI
// (`HUBBI_SSO_SECRET` lá, `HUB_SSO_SECRET` aqui), vale 5 minutos e traz
// `{ sub, email, name, appId, aud, iss: 'hubbi', jti, iat, exp }`.
//
// Aqui o token é CONFERIDO e trocado por uma sessão nossa (`POST /auth/hub`, em
// `servidor.ts`). O token só diz QUEM é: o que a pessoa abre continua vindo do cadastro
// do painel (`permissoes.ts`), pelo e-mail — igual ao login com Google.
//
// **A sessão do HUBBI é da ABA, não do navegador.** Ela não vai para cookie: a tela a
// guarda no `sessionStorage` e a manda no cabeçalho `Authorization`. Colar o endereço
// numa aba nova não leva a sessão junto — e com `HUB_ONLY` o cookie é ignorado, então
// a aba solta cai na tela "Acesse pelo HUBBI".
//
// Mesmo contrato dos outros painéis (referência: `dados_ReactJS_MarketingDashboard`,
// `server/src/auth/hubSso.js`). Diferenças de propósito, por causa desta API:
//   - a sessão é a mesma `Map` de sessões de sempre (`identidade.ts`), marcada
//     `via: 'hub'` — e não um token assinado sem estado. Assim ociosidade, "derrubar
//     sessões" da aba Configurações e o bloqueio da Senior valem para ela sem código novo;
//   - `HUB_APP_ID` aceita LISTA (um painel pode ter vários cartões no HUBBI).

import crypto from 'node:crypto';

export interface ConfigDoHub {
  /** `HUB_SSO_SECRET` — o mesmo valor de `HUBBI_SSO_SECRET` no HUBBI. */
  segredo: string;
  /** `HUB_APP_ID` — os ids dos cartões aceitos, separados por vírgula. */
  appIds: readonly string[];
  /** Entrada pelo HUBBI ligada: só com o segredo E pelo menos um id de cartão. */
  sso: boolean;
  /** `HUB_ONLY=true` com a entrada ligada: nenhum outro login entra. */
  only: boolean;
  /** `HUB_ONLY=true` pedido, mas ignorado por falta de segredo ou de cartão. */
  onlyIgnorado: boolean;
  /** Link do botão "Abrir o HUBBI" na tela de bloqueio. */
  url: string;
}

export const HUB_URL_PADRAO = 'https://bi.sebratel.net.br';

/**
 * Quem pode enquadrar a tela quando o HUBBI está ligado: o próprio site, o HUBBI e o
 * staging do HUBBI (porta 3011). Vai no `frame-ancestors` (`headers-seguranca.ts` e
 * `nginx.web.conf`).
 */
export const QUADROS_DO_HUB = ["'self'", 'https://bi.sebratel.net.br', 'http://186.219.134.246:3011'] as const;

/** Segredo curto demais é adivinhável: abaixo disto a entrada fica desligada. */
export const SEGREDO_MINIMO = 32;

/** O HUBBI emite com 300 s; acima disto o token é recusado mesmo assinado. */
const VALIDADE_MAXIMA_S = 600;
/** Relógios diferentes entre o HUBBI e este servidor. */
const FOLGA_DE_RELOGIO_S = 60;

export const HUB_DESLIGADO: ConfigDoHub = {
  segredo: '',
  appIds: [],
  sso: false,
  only: false,
  onlyIgnorado: false,
  url: HUB_URL_PADRAO,
};

/** Lê as variáveis `HUB_*`. Sem elas, devolve a entrada desligada — nada muda. */
export function leConfigDoHub(env: Record<string, string | undefined>): ConfigDoHub {
  const segredo = (env.HUB_SSO_SECRET ?? '').trim();
  const appIds = (env.HUB_APP_ID ?? '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);
  const sso = segredo.length >= SEGREDO_MINIMO && appIds.length > 0;
  const pedeOnly = (env.HUB_ONLY ?? '').trim().toLowerCase() === 'true';
  return {
    segredo: sso ? segredo : '',
    appIds: sso ? appIds : [],
    sso,
    only: sso && pedeOnly,
    onlyIgnorado: !sso && pedeOnly,
    url: (env.HUB_URL ?? '').trim() || HUB_URL_PADRAO,
  };
}

/** As linhas de log da subida — o que está ligado e o que foi ignorado. */
export function avisosDoHub(env: Record<string, string | undefined>, hub: ConfigDoHub): string[] {
  const avisos: string[] = [];
  const segredo = (env.HUB_SSO_SECRET ?? '').trim();
  if (segredo && segredo.length < SEGREDO_MINIMO) {
    avisos.push(`[auth] HUB_SSO_SECRET com menos de ${SEGREDO_MINIMO} caracteres: entrada pelo HUBBI DESLIGADA.`);
  }
  if (hub.onlyIgnorado) {
    avisos.push('[auth] HUB_ONLY=true IGNORADO: falta HUB_SSO_SECRET ou HUB_APP_ID (o cartão do HUBBI). O login segue como antes.');
  } else if (hub.only) {
    avisos.push(
      `[auth] HUB_ONLY ativo: só entra quem vem do HUBBI (cartões: ${hub.appIds.join(', ')}) — sem exceção de admin. ` +
        'Google/Firebase recusados, sessão antiga cai. Porta de emergência: HUB_ONLY=false + redeploy.',
    );
  } else if (hub.sso) {
    avisos.push(`[auth] entrada pelo HUBBI ligada (cartões: ${hub.appIds.join(', ')}); o login com Google continua valendo.`);
  }
  return avisos;
}

export class ErroHub extends Error {
  readonly motivo: string;
  constructor(motivo: string) {
    super(`token do HUBBI recusado: ${motivo}`);
    this.motivo = motivo;
  }
}

/**
 * Uso único: o hash de cada token aceito, guardado até o `exp` dele. Em memória basta —
 * a troca acontece no processo principal da API, e a stack tem uma API só.
 */
export interface RegistroDeUso {
  /** `true` na primeira vez; `false` se o token já foi usado. */
  marca(token: string, exp: number, agora: number): boolean;
}

export function criaRegistroDeUso(): RegistroDeUso {
  const usados = new Map<string, number>();
  return {
    marca(token, exp, agora) {
      for (const [h, e] of usados) if (e <= agora) usados.delete(h);
      const h = crypto.createHash('sha256').update(token).digest('hex');
      if (usados.has(h)) return false;
      usados.set(h, exp);
      return true;
    },
  };
}

const b64url = (buf: Buffer): string => buf.toString('base64url');

function leJson(parte: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(Buffer.from(parte, 'base64url').toString('utf8'));
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function iguais(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  // `timingSafeEqual` exige o mesmo tamanho; comparar o tamanho antes não vaza o conteúdo.
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

export interface OpcoesDeConferencia {
  segredo: string;
  appIds: readonly string[];
  usados: RegistroDeUso;
  /** O domínio da conta corporativa (`sebratel.com.br`). */
  dominio: string;
  /** Segundos desde a época — injetável no teste. */
  agora?: number;
}

/**
 * Confere o token do HUBBI. Devolve `{ email, nome }` ou lança `ErroHub`.
 *
 * O algoritmo é FIXO: o `alg` do cabeçalho tem de ser exatamente HS256 e nunca escolhe
 * nada — `none`, RS256 ou qualquer outro valor é recusado antes de olhar a assinatura.
 * O uso único é marcado POR ÚLTIMO: um token recusado por outro motivo não queima.
 */
export function confereTokenHub(token: unknown, opts: OpcoesDeConferencia): { email: string; nome: string } {
  const agora = opts.agora ?? Math.floor(Date.now() / 1000);
  if (!opts.segredo || opts.appIds.length === 0) throw new ErroHub('entrada pelo HUBBI desligada');
  if (typeof token !== 'string' || token.length > 4096) throw new ErroHub('formato');
  const partes = token.split('.');
  if (partes.length !== 3) throw new ErroHub('formato');
  const [h, p, s] = partes as [string, string, string];

  const cab = leJson(h);
  if (!cab || cab.alg !== 'HS256') throw new ErroHub('algoritmo');
  if (cab.typ !== undefined && cab.typ !== 'JWT') throw new ErroHub('tipo');

  const esperada = b64url(crypto.createHmac('sha256', opts.segredo).update(`${h}.${p}`).digest());
  if (!iguais(s, esperada)) throw new ErroHub('assinatura');

  const c = leJson(p);
  if (!c) throw new ErroHub('payload');
  const { exp, iat } = c;
  if (typeof exp !== 'number' || typeof iat !== 'number' || !Number.isFinite(exp) || !Number.isFinite(iat)) {
    throw new ErroHub('datas');
  }
  if (exp <= agora) throw new ErroHub('vencido');
  if (iat > agora + FOLGA_DE_RELOGIO_S) throw new ErroHub('emitido no futuro');
  if (exp - iat > VALIDADE_MAXIMA_S) throw new ErroHub('validade longa demais');
  if (!opts.appIds.includes(String(c.appId ?? ''))) throw new ErroHub('cartao fora da lista');

  const email = String(c.email ?? '').trim().toLowerCase();
  const dominio = opts.dominio.trim().toLowerCase();
  // Sufixo com a arroba, e e-mail de UMA arroba: `x@sebratel.com.br.evil.com` e
  // `a@b@sebratel.com.br` não passam.
  if (!/^[^@\s]+@[^@\s]+$/.test(email) || !email.endsWith(`@${dominio}`)) throw new ErroHub('dominio');

  if (!opts.usados.marca(token, exp, agora)) throw new ErroHub('reuso');

  const nome = typeof c.name === 'string' && c.name.trim() ? c.name.trim() : email;
  return { email, nome };
}
