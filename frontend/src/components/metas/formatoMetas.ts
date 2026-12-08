// Funções puras de formatação, competência e validação da página Metas.
// Separadas do componente React para testar limites sem precisar montar DOM.

const NOMES_DOS_MESES = [
  'Janeiro',
  'Fevereiro',
  'Março',
  'Abril',
  'Maio',
  'Junho',
  'Julho',
  'Agosto',
  'Setembro',
  'Outubro',
  'Novembro',
  'Dezembro',
] as const;

const PADRAO_MES = /^(\d{4})-(0[1-9]|1[0-2])$/;

export type SituacaoDoMes = 'passado' | 'atual' | 'futuro';

/** Retorna `true` se o texto for uma competência válida no formato `AAAA-MM`. */
export function ehMesValido(mes: string): boolean {
  const match = PADRAO_MES.exec(mes.trim());
  if (!match) return false;
  const ano = Number(match[1]);
  return ano >= 2000 && ano <= 2100;
}

/** Calcula o mês seguinte ao informado (`2026-12` -> `2027-01`). */
export function proximoMes(mesAtual: string): string {
  const match = PADRAO_MES.exec(mesAtual.trim());
  if (!match) return mesAtual;
  const ano = Number(match[1]);
  const mesNumero = Number(match[2]);
  if (mesNumero === 12) return `${ano + 1}-01`;
  return `${ano}-${String(mesNumero + 1).padStart(2, '0')}`;
}

/** Rótulo legível da competência (`2026-11` -> `Novembro / 2026`). */
export function rotuloDoMes(mes: string): string {
  const match = PADRAO_MES.exec(mes.trim());
  if (!match) return mes;
  const indice = Number(match[2]) - 1;
  const nomeMes = NOMES_DOS_MESES[indice] ?? match[2];
  return `${nomeMes} / ${match[1]}`;
}

/** Classifica um mês `AAAA-MM` em relação ao mês corrente do servidor. */
export function situacaoDoMes(mes: string, mesAtual: string): SituacaoDoMes {
  if (mes < mesAtual) return 'passado';
  if (mes > mesAtual) return 'futuro';
  return 'atual';
}

/** "12/11/2026, 14:32", ou `null`. O fuso é o do navegador — o mesmo das outras telas. */
export function formataQuando(iso: string | null): string | null {
  if (!iso) return null;
  const data = new Date(iso);
  if (Number.isNaN(data.getTime())) return null;
  return data.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
}

/** Formata o valor salvo respeitando as casas decimais da meta. */
export function formataValorDaMeta(valor: number, casas: number): string {
  return valor.toLocaleString('pt-BR', {
    minimumFractionDigits: casas > 0 ? Math.min(casas, 2) : 0,
    maximumFractionDigits: Math.min(casas, 4),
  });
}

/** Converte um número gravado para o texto inicial do input (ou vazio se não há valor). */
export function textoDaMeta(valor: number | null): string {
  return valor === null ? '' : String(valor);
}

/**
 * Valida o texto digitado no campo de valor frente às regras da meta e ao valor já gravado
 * para o mês selecionado. Texto vazio não é erro — apenas impede salvar.
 */
export function leMetaDigitada(
  texto: string,
  gravado: number | null,
  regras: { casas: number; minimo: number; maximo: number },
): { valor: number | null; erro: string | null; mudou: boolean } {
  const limpo = texto.trim();
  if (limpo === '') return { valor: null, erro: null, mudou: false };

  const numero = Number(limpo.replace(',', '.'));
  if (!Number.isFinite(numero)) {
    return { valor: null, erro: 'Informe um número válido para a meta.', mudou: false };
  }
  if (regras.casas === 0 && !Number.isInteger(numero)) {
    return { valor: null, erro: 'A meta tem de ser um número inteiro, sem casas decimais.', mudou: false };
  }
  if (regras.casas > 0) {
    const escala = 10 ** Math.min(regras.casas, 4);
    if (Math.abs(numero * escala - Math.round(numero * escala)) > 1e-6) {
      return {
        valor: null,
        erro: `A meta aceita no máximo ${regras.casas} casas decimais.`,
        mudou: false,
      };
    }
  }
  if (numero < regras.minimo || numero > regras.maximo) {
    return {
      valor: null,
      erro: `A meta tem de estar entre ${regras.minimo.toLocaleString('pt-BR')} e ${regras.maximo.toLocaleString('pt-BR')}.`,
      mudou: false,
    };
  }
  return {
    valor: numero,
    erro: null,
    mudou: numero !== gravado,
  };
}
