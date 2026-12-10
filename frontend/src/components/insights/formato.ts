// Formato e cores das abas de insights. As cores são `var(--ins-*)`, definidas em
// `insights.css` a partir dos tokens `--pbi-*`: o Recharts e o Leaflet pintam SVG por
// atributo, e `fill="var(--x)"` acompanha o `.dark` sem nenhum hexadecimal aqui.

import type { Categoria, Desfecho, Situacao } from '../../services/insightsService.ts';

type Talvez = number | null | undefined;

export const int = (valor: Talvez): string =>
  valor === null || valor === undefined ? '—' : Math.round(valor).toLocaleString('pt-BR');

export const dec = (valor: Talvez, casas = 1): string =>
  valor === null || valor === undefined
    ? '—'
    : valor.toLocaleString('pt-BR', { minimumFractionDigits: casas, maximumFractionDigits: casas });

export const pct = (valor: Talvez, casas = 0): string =>
  valor === null || valor === undefined
    ? '—'
    : `${emPorCento(valor, { minimumFractionDigits: casas, maximumFractionDigits: casas })}%`;

/** O valor vezes 100, escrito no padrão pt-BR. */
const emPorCento = (valor: number, opcoes: Intl.NumberFormatOptions): string =>
  (valor * 100).toLocaleString('pt-BR', opcoes);

/** O mesmo que `pct`, mas com o `+` na frente quando sobe. */
export const sinal = (valor: Talvez, casas = 0): string => {
  if (valor === null || valor === undefined) return '—';
  const maisOuNada = valor > 0 ? '+' : '';
  return `${maisOuNada}${emPorCento(valor, { maximumFractionDigits: casas })}%`;
};

const DIAS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
/** "ter 18/11". A data chega como `AAAA-MM-DD`; meio-dia evita o fuso virar o dia. */
export const diaCurto = (iso: string | undefined): string => {
  if (!iso) return '';
  const diaDaSemana = DIAS[new Date(`${iso}T12:00:00`).getDay()] ?? '';
  return `${diaDaSemana} ${dataCurta(iso)}`;
};
export const dataCurta = (iso: string | undefined): string =>
  iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}` : '';
const MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
export const mesNome = (aaaamm: string | undefined): string =>
  aaaamm ? `${MESES[Number(aaaamm.slice(5, 7)) - 1] ?? ''}/${aaaamm.slice(2, 4)}` : '';

/** Cores oficiais das faixas da premiação (padrão do BI anterior, tokens em estilo.css). */
export const FAIXA_COR: Record<Desfecho, string> = {
  sem: 'var(--ins-f-sem)',
  F1: 'var(--ins-f1)',
  F2: 'var(--ins-f2)',
  F3: 'var(--ins-f3)',
  F4: 'var(--ins-f4)',
  F5: 'var(--ins-f5)',
  F6: 'var(--ins-f6)',
  OUTROS: 'var(--pbi-critico)',
};
/** Letra sobre cada faixa: escura nas claras/médias (sem/F1–F5), branca nas escuras (F6/OUTROS). */
export const FAIXA_TEXTO: Record<Desfecho, string> = {
  sem: 'var(--ins-tinta-fixa)',
  F1: 'var(--ins-tinta-fixa)',
  F2: 'var(--ins-tinta-fixa)',
  F3: 'var(--ins-tinta-fixa)',
  F4: 'var(--ins-tinta-fixa)',
  F5: 'var(--ins-tinta-fixa)',
  F6: 'var(--ins-tinta-escuro)',
  OUTROS: 'var(--pbi-sobre-primary)',
};
export const FAIXA_NOME: Record<Desfecho, string> = {
  sem: 'Sem faixa',
  F1: 'Faixa 1',
  F2: 'Faixa 2',
  F3: 'Faixa 3',
  F4: 'Faixa 4',
  F5: 'Faixa 5',
  F6: 'Faixa 6',
  OUTROS: 'Fora da régua (136)',
};
export const ORDEM_FAIXAS = ['sem', 'F1', 'F2', 'F3', 'F4', 'F5', 'F6'] as const;

/**
 * O NOME que a operação usa, por situação.
 *
 * O rótulo é só exibição: quem decide é a CHAVE (`execucao`, `aCaminho`…), que vem do
 * cálculo e não muda. Por isso renomear aqui é seguro — nenhum filtro, agrupamento ou
 * medida lê este texto.
 *
 * Os nomes são os da Liathiele (planilha da operação, 01/12/2026, item 8 — "Agenda De
 * Hoje Por Base"): «Padronizar as legendas de status para: Produtiva, Improdutiva, Em
 * atendimento, Em Deslocamento e Sem Ação». São as palavras que a operação usa, e as
 * cinco caem uma a uma sobre as cinco categorias que já existiam — ver `CATEGORIAS`.
 */
export const SITUACAO: Record<Situacao, { rotulo: string; cor: string }> = {
  execucao: { rotulo: 'Em atendimento', cor: 'var(--pbi-green)' },
  aCaminho: { rotulo: 'Em deslocamento', cor: 'var(--ins-ouro-escuro)' },
  aguardando: { rotulo: 'Aguardando próximo', cor: 'var(--pbi-muted)' },
  agendaConcluida: { rotulo: 'Agenda concluída', cor: 'var(--ins-concluido)' },
  semAgenda: { rotulo: 'Sem agenda hoje', cor: 'var(--pbi-neutro)' },
};

/**
 * As cinco categorias de atendimento, com o nome que a operação usa (item 8).
 *
 * **O mapeamento não foi suposto, foi lido em `backend/api/src/insights/operacao.ts`**,
 * onde `categoriaDoAtendimento` decide cada uma. A dúvida real era se "Concluído" queria
 * dizer "deu certo" ou só "acabou"; a resposta está em `STATUS_SEM_SUCESSO`, a regex que
 * manda para `semSucesso` e cujo primeiro termo é literalmente `improdutivo`. Logo:
 *
 *   concluido   estado 6, ou "A Faturar/Fechado/Encerrado"   → **Produtiva**
 *   execucao    estado 5 "em execução" ou 7 "chegou"         → **Em atendimento**
 *   aCaminho    estado 4                                     → **Em deslocamento**
 *   aguardando  nenhum dos acima; nem começou                → **Sem Ação**
 *   semSucesso  estado 8, ou improdutivo/pendência/desist…   → **Improdutiva**
 *
 * Trocar o texto não mexe em nada: a chave é que classifica, agrupa e colore.
 */
export const CATEGORIAS: readonly { k: Categoria; rotulo: string; cor: string }[] = [
  { k: 'concluido', rotulo: 'Produtiva', cor: 'var(--ins-concluido)' },
  { k: 'execucao', rotulo: SITUACAO.execucao.rotulo, cor: SITUACAO.execucao.cor },
  { k: 'aCaminho', rotulo: SITUACAO.aCaminho.rotulo, cor: SITUACAO.aCaminho.cor },
  { k: 'aguardando', rotulo: 'Sem Ação', cor: SITUACAO.aguardando.cor },
  { k: 'semSucesso', rotulo: 'Improdutiva', cor: 'var(--pbi-critico)' },
];

/** Os papéis de cor dos gráficos, todos tokens. */
export const COR = {
  vinho: 'var(--pbi-primary)',
  serie: 'var(--ins-serie)',
  ouro: 'var(--ins-ouro-escuro)',
  faixa: 'var(--ins-faixa-ouro)',
  faixaNeutra: 'var(--ins-faixa-neutra)',
  projecao: 'var(--ins-projecao)',
  tinta: 'var(--pbi-ink)',
  cinza: 'var(--pbi-muted)',
  neutro: 'var(--pbi-neutro)',
  grade: 'var(--pbi-grid)',
  linha: 'var(--pbi-borda)',
  bom: 'var(--pbi-green)',
  critico: 'var(--pbi-critico)',
  cursor: 'var(--ins-cursor)',
  chuvaForte: 'var(--ins-chuva-forte)',
  chuvaMedia: 'var(--ins-chuva-media)',
  chuvaFraca: 'var(--pbi-neutro)',
} as const;

export const EIXO = { fontSize: 11, fill: COR.cinza } as const;
export const EIXO_NOME = { fontSize: 11, fill: COR.tinta } as const;
