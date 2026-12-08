// A aba METAS: os números de negócio mensais que a operação define e o painel lê.
//
// Cada competência (`AAAA-MM`) tem sua própria linha em `business_goals_monthly`,
// preservando o histórico dos meses passados e permitindo cadastrar o mês seguinte
// com antecedência. Quando um mês não tem meta cadastrada, o painel mostra
// "Sem meta cadastrada" — nunca reaproveita a meta de outro mês.
//
// A aba nasce SEM NINGUÉM: é liberada pessoa a pessoa na tela "Acessos", como qualquer
// outra. Esconder o campo é conforto; quem barra é o 403 de `/api/admin/metas`.

import { useRef, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CHAVE_METAS,
  pegaMetas,
  salvaMeta,
  type MetaDeNegocio,
  type MetaMensalSalva,
} from '../../services/metasService.ts';
import { juntarClasses } from '../../utils/cn.ts';
import { Botao } from '../ui/Botao.tsx';
import { Aviso, Cartao, Erro } from '../ui/Cartao.tsx';
import { MensagemDeEstado } from '../ui/Estado.tsx';
import {
  ehMesValido,
  formataQuando,
  formataValorDaMeta,
  leMetaDigitada,
  proximoMes,
  rotuloDoMes,
  situacaoDoMes,
  textoDaMeta,
  type SituacaoDoMes,
} from './formatoMetas.ts';

const ROTULO_SITUACAO: Record<SituacaoDoMes, string> = {
  passado: 'Passado',
  atual: 'Mês atual',
  futuro: 'Próximo / Futuro',
};

const CLASSE_SITUACAO: Record<SituacaoDoMes, string> = {
  passado: 'border-pbi-borda bg-pbi-fundo text-pbi-muted',
  atual: 'border-pbi-primary bg-pbi-primary/10 text-pbi-primary-texto',
  futuro: 'border-pbi-gold-200 bg-pbi-aviso-bg text-pbi-gold-600',
};

function SeloDeSituacao({ mes, mesAtual }: { mes: string; mesAtual: string }) {
  const situacao = situacaoDoMes(mes, mesAtual);
  return (
    <span
      className={juntarClasses(
        'inline-flex items-center rounded-[4px] border px-[6px] py-[1px] text-[10px] font-semibold tracking-[0.2px] uppercase',
        CLASSE_SITUACAO[situacao],
      )}
    >
      {ROTULO_SITUACAO[situacao]}
    </span>
  );
}

function TabelaDeMetasSalvas({
  meta,
  mesAtual,
  mesSelecionado,
  aoSelecionarMes,
}: {
  meta: MetaDeNegocio;
  mesAtual: string;
  mesSelecionado: string;
  aoSelecionarMes: (mes: string, valor: number) => void;
}) {
  if (meta.mensal.length === 0) {
    return (
      <div className="rounded-[6px] border border-pbi-borda bg-pbi-fundo px-[12px] py-[14px] text-[12px] text-pbi-muted">
        Nenhuma meta mensal cadastrada ainda. Selecione um mês acima para registrar a primeira.
      </div>
    );
  }

  return (
    <div className="overflow-x-auto rounded-[6px] border border-pbi-borda">
      <table className="w-full border-collapse text-left text-[12.5px]">
        <thead>
          <tr className="bg-pbi-primary text-[11px] font-semibold tracking-[0.3px] text-pbi-sobre-primary uppercase">
            <th className="px-[10px] py-[7px]">Mês</th>
            <th className="px-[10px] py-[7px] text-right">Valor</th>
            <th className="px-[10px] py-[7px]">Salvo por</th>
            <th className="px-[10px] py-[7px]">Quando</th>
            <th className="px-[10px] py-[7px] text-right">Ação</th>
          </tr>
        </thead>
        <tbody>
          {meta.mensal.map((registro) => {
            const ativo = registro.mes === mesSelecionado;
            return (
              <tr
                key={registro.mes}
                className={juntarClasses(
                  'border-t border-pbi-grid transition-colors',
                  ativo ? 'bg-pbi-primary/5' : 'bg-pbi-superficie hover:bg-pbi-fundo',
                )}
              >
                <td className="px-[10px] py-[8px] font-medium text-pbi-ink">
                  <div className="flex flex-wrap items-center gap-[6px]">
                    <span>{rotuloDoMes(registro.mes)}</span>
                    <span className="font-mono text-[11px] text-pbi-muted">({registro.mes})</span>
                    <SeloDeSituacao mes={registro.mes} mesAtual={mesAtual} />
                  </div>
                </td>
                <td className="px-[10px] py-[8px] text-right font-semibold text-pbi-ink tabular-nums">
                  {formataValorDaMeta(registro.valor, meta.casas)}
                </td>
                <td className="px-[10px] py-[8px] text-pbi-muted">{registro.por}</td>
                <td className="px-[10px] py-[8px] text-pbi-muted tabular-nums">
                  {formataQuando(registro.em) ?? '—'}
                </td>
                <td className="px-[10px] py-[8px] text-right">
                  <Botao
                    variante={ativo ? 'primario' : 'secundario'}
                    onClick={() => aoSelecionarMes(registro.mes, registro.valor)}
                  >
                    {ativo ? 'Selecionado' : 'Editar'}
                  </Botao>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Linha informativa sobre a competência escolhida no formulário. */
function resumoDoMesSelecionado(
  mes: string,
  registroAtual: MetaMensalSalva | undefined,
  casas: number,
): string {
  if (!ehMesValido(mes)) return 'Escolha um mês válido (AAAA-MM).';
  if (!registroAtual) {
    return `${rotuloDoMes(mes)}: sem meta cadastrada ainda.`;
  }
  const data = formataQuando(registroAtual.em);
  const valor = formataValorDaMeta(registroAtual.valor, casas);
  const quando = data ? ` em ${data}` : '';
  return `${rotuloDoMes(mes)}: valor atual ${valor}, salvo por ${registroAtual.por}${quando}.`;
}

function rotuloBotaoSalvar(salvando: boolean, valorGravado: number | null): string {
  if (salvando) return 'Salvando…';
  return valorGravado === null ? 'Cadastrar meta' : 'Salvar alteração';
}

function AvisosDaMeta({
  mesValido,
  erroValor,
  erroGravacao,
  ehPassado,
  mesSelecionado,
  salvoAgora,
}: {
  mesValido: boolean;
  erroValor: string | null;
  erroGravacao: string | null;
  ehPassado: boolean;
  mesSelecionado: string;
  salvoAgora: boolean;
}) {
  return (
    <>
      {!mesValido ? <Erro>Informe um mês válido no formato AAAA-MM.</Erro> : null}
      {erroValor ? <Erro>{erroValor}</Erro> : null}
      {erroGravacao ? <Erro>{erroGravacao}</Erro> : null}
      {ehPassado ? (
        <Aviso>
          Você está editando uma competência passada ({rotuloDoMes(mesSelecionado)}). A alteração
          será registrada com seu usuário e data no histórico de auditoria.
        </Aviso>
      ) : null}
      {salvoAgora ? (
        // A promessa tem de ser a verdadeira: a gravação é imediata, o KPI não.
        <Aviso>
          Meta de {rotuloDoMes(mesSelecionado)} salva. O painel passa a mostrá-la na próxima carga,
          em até 15 minutos.
        </Aviso>
      ) : null}
    </>
  );
}

function UmaMeta({ meta, mesAtual }: { meta: MetaDeNegocio; mesAtual: string }) {
  const queryClient = useQueryClient();
  const inputValorRef = useRef<HTMLInputElement | null>(null);

  const registroDoMes = (mes: string): MetaMensalSalva | undefined =>
    meta.mensal.find((item) => item.mes === mes);

  const [mesSelecionado, setMesSelecionado] = useState(mesAtual);
  const [texto, setTexto] = useState(textoDaMeta(registroDoMes(mesAtual)?.valor ?? null));
  const [ultimoSalvo, setUltimoSalvo] = useState<string | null>(null);

  const mesSeguinte = proximoMes(mesAtual);
  const registroAtual = registroDoMes(mesSelecionado);
  const valorGravado = registroAtual?.valor ?? null;

  const selecionaMes = (novoMes: string, valorInicial?: number) => {
    setMesSelecionado(novoMes);
    const gravado = valorInicial ?? registroDoMes(novoMes)?.valor ?? null;
    setTexto(textoDaMeta(gravado));
    setUltimoSalvo(null);
  };

  const editaDaLista = (mesDaLinha: string, valorDaLinha: number) => {
    selecionaMes(mesDaLinha, valorDaLinha);
    inputValorRef.current?.focus();
  };

  const gravacao = useMutation({
    mutationFn: (entrada: { mes: string; valor: number }) =>
      salvaMeta(meta.id, entrada.mes, entrada.valor),
    onSuccess: (resposta, variaveis) => {
      queryClient.setQueryData(CHAVE_METAS, resposta);
      const atualizada = resposta.metas.find((metaAtual) => metaAtual.id === meta.id);
      const salvo = atualizada?.mensal.find((item) => item.mes === variaveis.mes);
      setTexto(textoDaMeta(salvo?.valor ?? null));
      setUltimoSalvo(variaveis.mes);
    },
  });

  const mesValido = ehMesValido(mesSelecionado);
  const digitado = leMetaDigitada(texto, valorGravado, {
    casas: meta.casas,
    minimo: meta.minimo,
    maximo: meta.maximo,
  });
  const podeSalvar = mesValido && digitado.mudou && digitado.valor !== null && !gravacao.isPending;
  const ehPassado = mesValido && situacaoDoMes(mesSelecionado, mesAtual) === 'passado';

  const envia = (evento: FormEvent) => {
    evento.preventDefault();
    if (!podeSalvar || digitado.valor === null) return;
    gravacao.mutate({ mes: mesSelecionado, valor: digitado.valor });
  };

  return (
    <Cartao titulo={meta.nome} sub={meta.descricao} largo>
      <div className="flex flex-col gap-[16px] p-[12px]">
        <form className="flex flex-col gap-[12px]" onSubmit={envia}>
          <div className="flex flex-wrap items-end gap-[12px]">
            <label className="flex flex-col gap-[4px]">
              <span className="text-[11px] font-semibold tracking-[0.3px] text-pbi-muted uppercase">
                Mês de referência
              </span>
              <input
                className="h-[34px] rounded-[4px] border border-pbi-borda bg-pbi-superficie px-[8px] text-[13.5px] font-medium text-pbi-ink"
                type="month"
                value={mesSelecionado}
                aria-label={`${meta.nome} — mês`}
                onChange={(evento) => selecionaMes(evento.target.value)}
              />
            </label>

            <label className="flex flex-col gap-[4px]">
              <span className="text-[11px] font-semibold tracking-[0.3px] text-pbi-muted uppercase">
                Valor
              </span>
              <input
                ref={inputValorRef}
                className="h-[34px] w-[148px] rounded-[4px] border border-pbi-borda bg-pbi-superficie px-[8px] text-right text-[15px] font-semibold text-pbi-ink tabular-nums"
                type="number"
                min={meta.minimo}
                max={meta.maximo}
                step={meta.casas === 0 ? 1 : 'any'}
                inputMode={meta.casas === 0 ? 'numeric' : 'decimal'}
                value={texto}
                placeholder="Ex.: 2566"
                aria-label={`${meta.nome} — valor`}
                onChange={(evento) => {
                  setTexto(evento.target.value);
                  setUltimoSalvo(null);
                }}
              />
            </label>

            <div className="flex flex-wrap items-center gap-[8px]">
              <Botao variante="primario" type="submit" disabled={!podeSalvar}>
                {rotuloBotaoSalvar(gravacao.isPending, valorGravado)}
              </Botao>
              {digitado.mudou ? (
                <Botao variante="secundario" onClick={() => setTexto(textoDaMeta(valorGravado))}>
                  Desfazer
                </Botao>
              ) : null}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-[6px]">
            <span className="text-[11px] text-pbi-muted">Atalhos:</span>
            <Botao
              variante={mesSelecionado === mesAtual ? 'primario' : 'secundario'}
              onClick={() => selecionaMes(mesAtual)}
            >
              Mês atual ({rotuloDoMes(mesAtual)})
            </Botao>
            <Botao
              variante={mesSelecionado === mesSeguinte ? 'primario' : 'secundario'}
              onClick={() => selecionaMes(mesSeguinte)}
            >
              Próximo mês ({rotuloDoMes(mesSeguinte)})
            </Botao>
          </div>

          <AvisosDaMeta
            mesValido={mesValido}
            erroValor={digitado.erro}
            erroGravacao={gravacao.isError ? (gravacao.error as Error).message : null}
            ehPassado={ehPassado}
            mesSelecionado={mesSelecionado}
            salvoAgora={ultimoSalvo === mesSelecionado && !digitado.mudou}
          />

          <div className="flex flex-col gap-[2px] text-[11.5px] text-pbi-muted">
            <p className="m-0">{resumoDoMesSelecionado(mesSelecionado, registroAtual, meta.casas)}</p>
            <p className="m-0">
              Cada mês guarda sua própria meta sem alterar meses anteriores. Quando um mês não tem
              meta cadastrada, o painel exibe “Sem meta cadastrada”.
            </p>
          </div>
        </form>

        <div className="flex flex-col gap-[8px]">
          <h3 className="m-0 text-[11px] font-semibold tracking-[0.4px] text-pbi-muted uppercase">
            Metas salvas por mês ({meta.mensal.length})
          </h3>
          <TabelaDeMetasSalvas
            meta={meta}
            mesAtual={mesAtual}
            mesSelecionado={mesSelecionado}
            aoSelecionarMes={editaDaLista}
          />
        </div>
      </div>
    </Cartao>
  );
}

export function Metas() {
  // Como a matriz de acessos, não há aviso do servidor quando muda: outro gestor pode ter
  // salvado numa outra aba. Reler ao abrir e ao voltar o foco é barato — é uma linha.
  const metasQ = useQuery({
    queryKey: CHAVE_METAS,
    queryFn: pegaMetas,
    refetchOnWindowFocus: true,
  });

  if (metasQ.isPending) return <MensagemDeEstado>Lendo as metas…</MensagemDeEstado>;
  if (metasQ.isError) return <Erro>{(metasQ.error as Error).message}</Erro>;

  const metas = metasQ.data?.metas ?? [];
  const mesAtual = metasQ.data?.mesAtual ?? new Date().toISOString().slice(0, 7);
  if (metas.length === 0) return <MensagemDeEstado>Nenhuma meta cadastrada.</MensagemDeEstado>;

  return (
    <div className="flex flex-col gap-[var(--gap)]">
      {metas.map((metaAtual) => (
        <UmaMeta key={metaAtual.id} meta={metaAtual} mesAtual={mesAtual} />
      ))}
    </div>
  );
}
