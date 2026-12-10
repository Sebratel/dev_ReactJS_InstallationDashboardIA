// As decisões de `npm run worktree:prepara`, sem tocar em disco.
//
// Separado do `index.ts` de propósito: aqui mora o que erra em SILÊNCIO (deixar passar
// uma junção, deixar dois runtimes no mesmo snapshot), e é justamente o que `npm test`
// consegue cobrir. O `index.ts` só lê o disco e obedece ao que estas funções decidem.

/** O que a ferramenta observou no ambiente antes de copiar qualquer coisa. */
export interface EstadoDoAmbiente {
  /** O `snapshot/` do checkout principal existe e tem conteúdo? */
  origemExiste: boolean;
  /** O `snapshot/` do destino já existe? */
  destinoExiste: boolean;
  /**
   * O `snapshot/` do destino é um link (junção do Windows ou symlink)?
   *
   * **É a pergunta mais importante do arquivo.** Uma junção faz TODA escrita cair no
   * diretório do outro lado — ver `motivoParaRecusar`.
   */
  destinoEhLink: boolean;
  /** Já há alguém ouvindo na porta da API? */
  portaOcupada: boolean;
  /** O destino é o próprio checkout principal (origem === destino)? */
  destinoEhAPrincipal: boolean;
}

/**
 * Por que NÃO dá para preparar o ambiente — ou `null` quando dá.
 *
 * Uma mensagem só, a primeira que impedir: quem roda isto quer saber o que consertar
 * agora, não uma lista de tudo que poderia dar errado.
 */
export function motivoParaRecusar(estado: EstadoDoAmbiente): string | null {
  if (!estado.origemExiste) {
    return (
      'o snapshot do checkout principal não existe (ou está vazio). ' +
      'Não há o que copiar: gere um snapshot antes.'
    );
  }

  if (estado.destinoEhAPrincipal) {
    return (
      'o destino É o checkout principal. Esta ferramenta prepara uma WORKTREE; ' +
      'apontá-la para a pasta principal não isola nada.'
    );
  }

  // A armadilha que custou um snapshot em 01/12/2026 (ACHADOS #275).
  //
  // Uma junção `worktree/snapshot -> principal/snapshot` parece isolamento e é o
  // oposto: a API traz o agendador de refresh dentro dela, e em UM MINUTO o
  // agendador regravou quatro `.jsonl.gz` do checkout principal. "A API é somente
  // leitura" vale para os BANCOS, nunca para o snapshot.
  if (estado.destinoEhLink) {
    return (
      'o snapshot do destino é um LINK (junção/symlink), não uma cópia. ' +
      'Tudo que a API escrever vai cair no snapshot do outro lado. ' +
      'Apague o link (cmd /c rmdir, que não segue o link) e rode de novo.'
    );
  }

  // Regra 5 do CLAUDE.md: um runtime só por `snapshot/`.
  if (estado.portaOcupada) {
    return (
      'já há algo ouvindo na porta da API. Derrube o runtime atual antes — ' +
      'dois processos no mesmo snapshot corrompem o estado (ACHADOS #148).'
    );
  }

  return null;
}

/**
 * O que fazer com um destino que já existe: reaproveitar a cópia ou refazê-la.
 *
 * Copiar 52 MB a cada teste é desperdício; reaproveitar uma cópia velha é pior, porque
 * o teste passa a medir um dado que ninguém sabe de quando é. O meio-termo é explícito:
 * reaproveita por padrão e DIZ a idade, e `--refazer` força a cópia nova.
 */
export function decideACopia(
  destinoExiste: boolean,
  pediuRefazer: boolean,
): 'copiar' | 'reaproveitar' | 'apagar-e-copiar' {
  if (!destinoExiste) return 'copiar';
  return pediuRefazer ? 'apagar-e-copiar' : 'reaproveitar';
}

/**
 * Os arquivos que NÃO acompanham a cópia.
 *
 * `.materializando.trava` é o caso que importa: copiada junto, ela chega no destino
 * apontando um PID do outro processo, e a primeira materialização recusa dizendo que
 * outro dono está trabalhando. Os demais são ruído de execução — log e diagnóstico da
 * máquina de origem, que só confundem quem for ler o do destino.
 */
export const NAO_COPIA: readonly string[] = [
  '.materializando.trava',
  'diagnostico',
  'refresh-historico.log',
];

/** Este caminho relativo entra na cópia? */
export function entraNaCopia(nomeRelativo: string): boolean {
  const primeiroSegmento = nomeRelativo.split(/[\\/]/)[0] ?? nomeRelativo;
  return !NAO_COPIA.includes(primeiroSegmento);
}

/**
 * As flags com que a API TEM de subir num ambiente isolado, e o porquê de cada uma.
 *
 * Exportado para o `index.ts` imprimir e para o teste cobrar: esquecer `--sem-refresh`
 * é exatamente o erro que esta ferramenta existe para impedir, e um comando sugerido
 * sem ela devolveria a armadilha pela porta da frente.
 */
export const FLAGS_DO_AMBIENTE_ISOLADO: readonly { flag: string; porque: string }[] = [
  { flag: '--sem-refresh', porque: 'o agendador regrava o snapshot no arranque' },
  { flag: '--sem-poller', porque: 'o poller de tempo real consulta o Voalle' },
  { flag: '--sem-login', porque: 'não há Firebase configurado numa cópia de teste' },
];

/** O comando pronto para subir a API contra a cópia isolada. */
export function comandoParaSubir(): string {
  const flags = FLAGS_DO_AMBIENTE_ISOLADO.map((f) => f.flag).join(' ');
  return `node --max-old-space-size=8192 backend/api/src/index.ts ${flags}`;
}

/**
 * O checkout principal, lido do `.git` de uma worktree — que é um ARQUIVO, não uma
 * pasta, com uma linha assim:
 *
 *     gitdir: C:/.../dev_ReactJS_InstallationDashboardIA/.git/worktrees/pedidos-operacao
 *
 * Devolve `null` quando o texto não é um apontador de worktree.
 *
 * **As barras são POSIX mesmo no Windows.** O git escreve `/` aqui, e procurar por
 * `path.sep` (`\`) não acha nada: a primeira versão desta função devolvia `null` em
 * toda worktree do Windows, e a ferramenta recusava dizendo "esta pasta não é uma
 * worktree" justamente de dentro de uma. Por isso o recorte aceita as duas barras —
 * e por isso esta função é pura, aqui, com teste, em vez de três linhas soltas no CLI.
 */
export function principalDoApontador(conteudoDoGit: string): string | null {
  const alvo = conteudoDoGit.trim().replace(/^gitdir:\s*/, '');
  const corte = alvo.search(/[\\/]\.git[\\/]worktrees[\\/]/);
  return corte > 0 ? alvo.slice(0, corte) : null;
}
