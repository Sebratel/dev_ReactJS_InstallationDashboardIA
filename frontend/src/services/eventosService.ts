// ACHADOS #89/#90 — poller de quase-realtime: o servidor empurra por SSE quando
// detecta mudança no Voalle. Nenhum dado chega pelo evento em si (só o id das
// páginas afetadas) — quem assina decide o que revalidar.
//
// Com a sessão do HUBBI (`sessaoHub.ts`), que não anda em cookie, o `EventSource` abre
// com um bilhete de uso único na URL, pedido a cada (re)conexão.

import { enderecoDosEventos, tokenDaSessaoHub } from './sessaoHub.ts';

const ATRASO_BASE_RECONEXAO_MS = 1_000;
const ATRASO_MAXIMO_RECONEXAO_MS = 30_000;

/** Assina `/api/eventos` e devolve a função que fecha a conexão. */
export function assinaEventos(
  aoMudar: (dashboards: string[]) => void,
  /** O servidor avisou que os acessos mudaram (evento `acessos`): refazer o menu. */
  aoMudarAcesso?: () => void,
  /** Chamado quando a conexão SSE volta após uma queda, para revalidar a tela. */
  aoReconectar?: () => void,
): () => void {
  let esAtual: EventSource | null = null;
  let timerReconexao: ReturnType<typeof setTimeout> | null = null;
  let encerrado = false;
  let tentativas = 0;
  let jaAbriuAntes = false;
  let caiuAposAbrir = false;

  const limpaTimer = (): void => {
    if (timerReconexao !== null) {
      clearTimeout(timerReconexao);
      timerReconexao = null;
    }
  };

  const agendaReconexao = (): void => {
    if (encerrado || timerReconexao !== null) return;
    const atraso = Math.min(ATRASO_BASE_RECONEXAO_MS * 2 ** tentativas, ATRASO_MAXIMO_RECONEXAO_MS);
    tentativas++;
    timerReconexao = setTimeout(() => {
      timerReconexao = null;
      conecta();
    }, atraso);
  };

  const conecta = (): void => {
    if (encerrado) return;
    limpaTimer();
    // Sem sessão do HUBBI: o caminho de sempre, síncrono, com o cookie.
    if (!tokenDaSessaoHub()) {
      abre('/api/eventos');
      return;
    }
    void enderecoDosEventos().then(
      (endereco) => {
        if (!encerrado) abre(endereco);
      },
      () => agendaReconexao(),
    );
  };

  const abre = (endereco: string): void => {
    const fonteEventos = new EventSource(endereco);
    esAtual = fonteEventos;

    if (aoMudarAcesso) fonteEventos.addEventListener('acessos', () => aoMudarAcesso());

    fonteEventos.onopen = () => {
      tentativas = 0;
      if (jaAbriuAntes && caiuAposAbrir) {
        caiuAposAbrir = false;
        aoReconectar?.();
      }
      jaAbriuAntes = true;
    };

    fonteEventos.onmessage = (evento) => {
      let corpo: { dashboards?: unknown };
      try {
        corpo = JSON.parse(evento.data as string);
      } catch {
        return; // linha de comentário SSE (`: conectado`) não chega aqui — só `data:`.
      }
      const afetados = Array.isArray(corpo.dashboards) ? (corpo.dashboards as string[]) : [];
      if (afetados.length > 0) aoMudar(afetados);
    };

    fonteEventos.onerror = () => {
      if (encerrado) return;
      if (jaAbriuAntes) caiuAposAbrir = true;
      // Pela especificação HTML5 do EventSource, respostas HTTP não-200 (como 502/503/504
      // do Nginx durante um restart do contêiner da API) mudam readyState para CLOSED (2)
      // e o navegador NUNCA mais tenta reconectar sozinho. Reabrimos com backoff exponencial.
      // Com bilhete (sessão do HUBBI), o navegador reconectaria sozinho com o MESMO
      // bilhete, que já foi usado: fecha e reabre por aqui, com bilhete novo.
      const comBilhete = endereco !== '/api/eventos';
      if (fonteEventos.readyState === (EventSource.CLOSED ?? 2) || comBilhete) {
        fonteEventos.close();
        agendaReconexao();
      }
    };
  };

  conecta();

  return () => {
    encerrado = true;
    limpaTimer();
    esAtual?.close();
  };
}
