// A entrada pelo HUBBI (bi.sebratel.net.br) — 17/12/2026. O lado do servidor e o porquê
// estão em `backend/api/src/hub-sso.ts`.
//
// O HUBBI abre a tela com `?sso_token=<jwt>`. Aqui: o token sai da URL na hora
// (`history.replaceState`, para não ficar no histórico nem ir junto num link copiado), é
// trocado por uma sessão nossa (`POST /auth/hub`) e a sessão fica no `sessionStorage` —
// que é DA ABA. Ela vai no cabeçalho `Authorization` de todo pedido a `/api/*` e
// `/auth/*` (o `fetch` é embrulhado uma vez, em `main.tsx`), e o tempo real pede um
// bilhete antes de abrir o `EventSource`, que não sabe mandar cabeçalho.
//
// Sem token na URL e sem sessão na aba, nada disto age: o cookie de sempre segue valendo.

const CHAVE = 'inst.sessao-hubbi';
const PARAMETRO = 'sso_token';

export type ConfigDeEntrada = { hub: boolean; hubOnly: boolean; hubUrl: string };

type SessaoGuardada = { token: string; expiraEm: number };

function armazenamento(): Storage | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    // Navegador que recusa armazenamento (modo restrito): sem sessão do HUBBI.
    return null;
  }
}

/** O token da sessão do HUBBI desta aba, se houver e não tiver vencido. */
export function tokenDaSessaoHub(agora = Date.now()): string | null {
  const bruto = armazenamento()?.getItem(CHAVE);
  if (!bruto) return null;
  try {
    const guardada = JSON.parse(bruto) as Partial<SessaoGuardada>;
    if (
      typeof guardada.token === 'string' &&
      typeof guardada.expiraEm === 'number' &&
      guardada.expiraEm > agora
    )
      return guardada.token;
  } catch {
    /* lixo no armazenamento: vale como sem sessão */
  }
  armazenamento()?.removeItem(CHAVE);
  return null;
}

export function limpaSessaoHub(): void {
  armazenamento()?.removeItem(CHAVE);
}

/**
 * Tira `sso_token` da URL e o devolve. O resto da URL (caminho, `?pagina=`, filtros)
 * fica como estava — é o cartão do HUBBI que escolhe a tela.
 */
export function retiraTokenDaUrl(): string | null {
  if (typeof window === 'undefined') return null;
  const url = new URL(window.location.href);
  const token = url.searchParams.get(PARAMETRO);
  if (token === null) return null;
  url.searchParams.delete(PARAMETRO);
  window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
  return token || null;
}

/** Mensagem legível de uma resposta de erro da API, com reserva. */
async function erroDe(resposta: Response, reserva: string): Promise<string> {
  const corpo: unknown = await resposta.json().catch(() => null);
  if (corpo && typeof corpo === 'object' && 'erro' in corpo)
    return String((corpo as { erro: unknown }).erro);
  return reserva;
}

/** Troca o token do HUBBI pela sessão da aba. `null` quando entrou; senão, o motivo. */
export async function trocaTokenDoHub(token: string): Promise<string | null> {
  const reserva = 'Não foi possível entrar pelo HUBBI. Abra o painel de novo pelo HUBBI.';
  try {
    const resposta = await fetch('/auth/hub', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    if (!resposta.ok) return await erroDe(resposta, reserva);
    const corpo = (await resposta.json()) as { token?: unknown; expiraEm?: unknown };
    const expiraEm = typeof corpo.expiraEm === 'string' ? Date.parse(corpo.expiraEm) : NaN;
    if (typeof corpo.token !== 'string' || !Number.isFinite(expiraEm)) return reserva;
    armazenamento()?.setItem(
      CHAVE,
      JSON.stringify({ token: corpo.token, expiraEm } satisfies SessaoGuardada),
    );
    return null;
  } catch {
    return reserva;
  }
}

/** `GET /auth/config` — público. Falha de rede vale como "HUBBI desligado". */
export async function pegaConfigDeEntrada(): Promise<ConfigDeEntrada> {
  try {
    const resposta = await fetch('/auth/config', { cache: 'no-store' });
    const config = (await resposta.json()) as Partial<ConfigDeEntrada>;
    return {
      hub: config.hub === true,
      hubOnly: config.hubOnly === true,
      hubUrl:
        typeof config.hubUrl === 'string' && config.hubUrl
          ? config.hubUrl
          : 'https://bi.sebratel.net.br',
    };
  } catch {
    return { hub: false, hubOnly: false, hubUrl: 'https://bi.sebratel.net.br' };
  }
}

/** Só pedido à própria API leva a sessão: nunca a outro site (Firebase, Google, mapa). */
export function levaSessaoHub(url: string, origem: string): boolean {
  let alvo: URL;
  try {
    alvo = new URL(url, origem);
  } catch {
    return false;
  }
  return (
    alvo.origin === origem &&
    (alvo.pathname.startsWith('/api/') || alvo.pathname.startsWith('/auth/'))
  );
}

function enderecoDe(entrada: RequestInfo | URL): string {
  if (typeof entrada === 'string') return entrada;
  if (entrada instanceof URL) return entrada.href;
  return entrada.url;
}

/**
 * Embrulha o `fetch` global uma vez: com sessão do HUBBI na aba, o pedido à própria API
 * ganha `Authorization: Bearer`. Sem sessão, o pedido sai exatamente como antes.
 */
export function instalaCabecalhoDoHub(
  alvo: { fetch: typeof fetch; location: { origin: string } } = window,
): void {
  const original = alvo.fetch.bind(alvo);
  const embrulhado: typeof fetch = (entrada, init) => {
    const token = tokenDaSessaoHub();
    if (!token) return original(entrada, init);
    const url = enderecoDe(entrada);
    if (!levaSessaoHub(url, alvo.location.origin)) return original(entrada, init);
    const cabecalhos = new Headers(
      init?.headers ?? (entrada instanceof Request ? entrada.headers : undefined),
    );
    if (!cabecalhos.has('authorization')) cabecalhos.set('authorization', `Bearer ${token}`);
    return original(entrada, { ...init, headers: cabecalhos });
  };
  alvo.fetch = embrulhado;
}

/**
 * O endereço do tempo real. Com sessão do HUBBI, pede antes um bilhete de uso único
 * (`GET /api/eventos/bilhete`, que leva o cabeçalho); sem ela, o de sempre (cookie).
 */
export async function enderecoDosEventos(): Promise<string> {
  if (!tokenDaSessaoHub()) return '/api/eventos';
  const resposta = await fetch('/api/eventos/bilhete', { cache: 'no-store' });
  if (!resposta.ok) throw new Error(`bilhete do tempo real recusado (${resposta.status})`);
  const { bilhete } = (await resposta.json()) as { bilhete?: unknown };
  if (typeof bilhete !== 'string') throw new Error('bilhete do tempo real ilegível');
  return `/api/eventos?bilhete=${encodeURIComponent(bilhete)}`;
}
