// As metas de negócio (`/api/admin/metas`). A segunda escrita da tela fora do login, e a
// primeira que não é de permissão: o gestor edita o número mensal que a medida `# META` lê.
//
// Quem chega aqui tem a aba `metas` liberada na tela "Acessos" — o servidor confere em
// todo pedido (403), e esconder o campo seria só conforto. O POST no mesmo site manda
// `Origin` sozinho, que é o que a proteção de CSRF da API exige.

export interface MetaMensalSalva {
  /** Competência no formato `AAAA-MM`. */
  mes: string;
  valor: number;
  /** ISO da última gravação. */
  em: string;
  por: string;
}

export interface MetaDeNegocio {
  id: string;
  nome: string;
  descricao: string;
  /** Casas decimais aceitas (0 = inteiro; até 4 = decimal, ex.: % no futuro). */
  casas: number;
  minimo: number;
  maximo: number;
  /** Valor do mês atual (`null` se não houver meta cadastrada para ele — nunca herda outro mês). */
  valor: number | null;
  /** ISO da última gravação do mês atual, ou `null`. */
  em: string | null;
  por: string | null;
  /** Metas salvas por mês, ordenadas do mês mais recente ao mais antigo. */
  mensal: MetaMensalSalva[];
}

export interface RespostaDeMetas {
  eu: { usuario: string };
  /** Mês corrente no relógio do servidor (`AAAA-MM`). */
  mesAtual: string;
  metas: MetaDeNegocio[];
}

/** A chave do React Query. */
export const CHAVE_METAS = ['metas'] as const;

async function chama(corpo?: unknown): Promise<RespostaDeMetas> {
  const resposta = await fetch(
    '/api/admin/metas',
    corpo === undefined
      ? undefined
      : {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(corpo),
      },
  );
  const json: unknown = await resposta.json().catch(() => null);
  if (!resposta.ok) {
    const erro =
      json && typeof json === 'object' && 'erro' in json
        ? String(json.erro)
        : 'Não foi possível concluir agora. Tente novamente.';
    throw Object.assign(new Error(erro), { status: resposta.status });
  }
  return json as RespostaDeMetas;
}

export const pegaMetas = (): Promise<RespostaDeMetas> => chama();

export const salvaMeta = (id: string, mes: string, valor: number): Promise<RespostaDeMetas> =>
  chama({ id, mes, valor });
