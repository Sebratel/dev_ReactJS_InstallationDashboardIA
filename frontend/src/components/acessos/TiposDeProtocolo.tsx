// Aba "Tipos de protocolo" dentro de Configurações (`GestaoDeAcessos.tsx`).
// Visível apenas para administradores (`souAdmin`).
//
// Permite pesquisar os tipos de protocolo existentes direto no Voalle (`incident_types`),
// adicioná-los à tabela `DB_InstallationDashboard.protocol_types`, ativar/desativar ou
// remover — eliminando a lista chumbada de IDs nas queries do dashboard e nos scripts
// externos que consultam essa tabela ou o endpoint `/api/tipos-protocolo/ativos`.

import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Database, Power, Search, Trash2 } from 'lucide-react';
import {
  adicionaTipoProtocolo,
  alternaTipoProtocolo,
  CHAVE_CATALOGO_VOALLE,
  CHAVE_TIPOS_PROTOCOLO,
  pegaCatalogoVoalle,
  pegaTiposProtocolo,
  removeTipoProtocolo,
  type RespostaTiposProtocolo,
  type TipoProtocoloSalvo,
  type TipoProtocoloVoalle,
} from '../../services/tiposProtocoloService.ts';
import { Botao } from '../ui/Botao.tsx';
import { Cartao, Erro } from '../ui/Cartao.tsx';
import { MensagemDeEstado } from '../ui/Estado.tsx';
import { BadgeDeStatus } from '../ui/Selo.tsx';
import { SeletorVoalle } from './protocolos/SeletorVoalle.tsx';

function formataDataHora(iso: string): string {
  const data = new Date(iso);
  if (Number.isNaN(data.getTime())) return iso;
  return data.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function tituloDoBotaoAtivo(item: TipoProtocoloSalvo, ehUltimoAtivo: boolean): string {
  if (item.active && ehUltimoAtivo) return 'Mantenha pelo menos 1 tipo ativo';
  return item.active ? 'Desativar este tipo de protocolo' : 'Reativar este tipo de protocolo';
}

function LinhaDeTipo({
  item,
  ehUltimoAtivo,
  ocupado,
  aoAlternar,
  aoRemover,
}: {
  item: TipoProtocoloSalvo;
  ehUltimoAtivo: boolean;
  ocupado: boolean;
  aoAlternar: (item: TipoProtocoloSalvo) => void;
  aoRemover: (item: TipoProtocoloSalvo) => void;
}) {
  return (
    <tr>
      <td className="font-mono text-[0.74rem] text-pbi-muted tabular-nums">#{item.id}</td>
      <td className="font-medium text-pbi-ink">{item.title}</td>
      <td>
        <BadgeDeStatus tom={item.active ? 'sim' : 'nao'}>
          {item.active ? 'Ativo' : 'Inativo'}
        </BadgeDeStatus>
      </td>
      <td className="text-[0.72rem] text-pbi-muted">
        {item.por} · {formataDataHora(item.em)}
      </td>
      <td className="num">
        <span className="inline-flex items-center gap-[6px]">
          <Botao
            variante="secundario"
            disabled={ocupado || (item.active && ehUltimoAtivo)}
            title={tituloDoBotaoAtivo(item, ehUltimoAtivo)}
            onClick={() => aoAlternar(item)}
          >
            <Power size={12} aria-hidden />
            {item.active ? 'Desativar' : 'Ativar'}
          </Botao>
          <Botao
            variante="secundario"
            disabled={ocupado || (item.active && ehUltimoAtivo)}
            title={
              item.active && ehUltimoAtivo
                ? 'Não é possível remover o único tipo ativo'
                : 'Remover da lista configurada'
            }
            onClick={() => aoRemover(item)}
          >
            <Trash2 size={12} aria-hidden />
            Remover
          </Botao>
        </span>
      </td>
    </tr>
  );
}

function PainelTipos({ dados }: { dados: RespostaTiposProtocolo }) {
  const clienteQuery = useQueryClient();
  const [filtroLocal, setFiltroLocal] = useState('');
  const [avisoSucesso, setAvisoSucesso] = useState<string | null>(null);
  const [erroAcao, setErroAcao] = useState<string | null>(null);
  const [atualizandoVoalle, setAtualizandoVoalle] = useState(false);

  const catalogoQ = useQuery({
    queryKey: CHAVE_CATALOGO_VOALLE,
    queryFn: () => pegaCatalogoVoalle(false),
    staleTime: 5 * 60_000,
    retry: false,
  });

  const atualizaLista = (resposta: RespostaTiposProtocolo, mensagem: string) => {
    clienteQuery.setQueryData(CHAVE_TIPOS_PROTOCOLO, resposta);
    setErroAcao(null);
    setAvisoSucesso(mensagem);
  };

  const aoFalhar = (erro: Error) => {
    setAvisoSucesso(null);
    setErroAcao(erro.message);
  };

  const mutAdiciona = useMutation({
    mutationFn: (item: TipoProtocoloVoalle) => adicionaTipoProtocolo(item.id, item.title),
    onSuccess: (resposta, item) =>
      atualizaLista(resposta, `Tipo #${item.id} (${item.title}) adicionado e ativado.`),
    onError: aoFalhar,
  });

  const mutAlterna = useMutation({
    mutationFn: (item: TipoProtocoloSalvo) => alternaTipoProtocolo(item.id, !item.active),
    onSuccess: (resposta, item) =>
      atualizaLista(
        resposta,
        `Tipo #${item.id} (${item.title}) ${item.active ? 'desativado' : 'ativado'}.`,
      ),
    onError: aoFalhar,
  });

  const mutRemove = useMutation({
    mutationFn: (item: TipoProtocoloSalvo) => removeTipoProtocolo(item.id),
    onSuccess: (resposta, item) =>
      atualizaLista(resposta, `Tipo #${item.id} (${item.title}) removido da lista.`),
    onError: aoFalhar,
  });

  const ocupado = mutAdiciona.isPending || mutAlterna.isPending || mutRemove.isPending;

  const salvosPorId = useMemo(
    () => new Map(dados.itens.map((item) => [item.id, item])),
    [dados.itens],
  );

  const filtrados = useMemo(() => {
    const termo = filtroLocal.trim().toLowerCase();
    if (!termo) return dados.itens;
    return dados.itens.filter(
      (item) => String(item.id).includes(termo) || item.title.toLowerCase().includes(termo),
    );
  }, [dados.itens, filtroLocal]);

  const totalAtivos = dados.idsAtivos.length;
  const ehUltimoAtivo = totalAtivos <= 1;

  const recarregaVoalle = async () => {
    setAtualizandoVoalle(true);
    try {
      const novo = await pegaCatalogoVoalle(true);
      clienteQuery.setQueryData(CHAVE_CATALOGO_VOALLE, novo);
      setAvisoSucesso(`Catálogo do Voalle atualizado (${novo.itens.length} tipos disponíveis).`);
      setErroAcao(null);
    } catch (erro) {
      setErroAcao((erro as Error).message);
    } finally {
      setAtualizandoVoalle(false);
    }
  };

  return (
    <div className="flex flex-col gap-[12px]">
      {erroAcao ? <Erro>{erroAcao}</Erro> : null}

      {avisoSucesso ? (
        <div
          role="status"
          className="rounded-[4px] border border-pbi-green bg-pbi-ok-bg px-[10px] py-[7px] text-[0.76rem] font-medium text-pbi-green-texto"
        >
          {avisoSucesso} As alterações já estão salvas em <code>{dados.tabela}</code> e passam a
          valer nos gráficos no próximo refresh do dashboard.
        </div>
      ) : null}

      <div className="flex flex-col gap-[8px] rounded-[6px] border border-pbi-borda bg-pbi-fundo/55 p-[10px]">
        <div className="flex flex-wrap items-center justify-between gap-[8px]">
          <span className="text-[0.76rem] font-bold text-pbi-ink">
            Adicionar tipo de protocolo do Voalle
          </span>
          <span className="inline-flex items-center gap-[5px] text-[0.7rem] text-pbi-muted">
            <Database size={12} aria-hidden />
            Tabela: <code>{dados.tabela}</code> · Endpoint: <code>/api/tipos-protocolo/ativos</code>
          </span>
        </div>

        <SeletorVoalle
          catalogo={catalogoQ.data?.itens ?? []}
          carregando={catalogoQ.isLoading}
          erro={catalogoQ.error ? (catalogoQ.error as Error).message : null}
          salvosPorId={salvosPorId}
          ocupado={ocupado}
          atualizandoCatalogo={atualizandoVoalle}
          aoAtualizarCatalogo={() => void recarregaVoalle()}
          aoAdicionar={(item) => mutAdiciona.mutate(item)}
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-[8px]">
        <div className="text-[0.76rem] text-pbi-muted">
          <strong className="text-pbi-ink">{totalAtivos}</strong> ativo(s) de{' '}
          <strong className="text-pbi-ink">{dados.itens.length}</strong> cadastrado(s)
        </div>

        <div className="relative min-w-[220px]">
          <Search
            size={13}
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-[9px] -translate-y-1/2 text-pbi-muted"
          />
          <input
            type="text"
            aria-label="Filtrar tipos de protocolo cadastrados"
            placeholder="Filtrar lista configurada…"
            value={filtroLocal}
            onChange={(evento) => setFiltroLocal(evento.target.value)}
            className="w-full rounded-[6px] border border-pbi-borda bg-pbi-superficie py-[4px] pr-[8px] pl-[28px] text-[0.75rem]"
          />
        </div>
      </div>

      {filtrados.length === 0 ? (
        <MensagemDeEstado>
          {filtroLocal.trim()
            ? 'Nenhum tipo cadastrado corresponde ao filtro digitado.'
            : 'Nenhum tipo de protocolo cadastrado ainda.'}
        </MensagemDeEstado>
      ) : (
        <div className="rolagem max-h-[420px]">
          <table className="dados">
            <thead>
              <tr>
                <th>ID (Voalle)</th>
                <th>Tipo de protocolo</th>
                <th>Status</th>
                <th>Última atualização</th>
                <th className="num">Ações</th>
              </tr>
            </thead>
            <tbody>
              {filtrados.map((item) => (
                <LinhaDeTipo
                  key={item.id}
                  item={item}
                  ehUltimoAtivo={ehUltimoAtivo}
                  ocupado={ocupado}
                  aoAlternar={(alvo) => mutAlterna.mutate(alvo)}
                  aoRemover={(alvo) => mutRemove.mutate(alvo)}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function ConteudoDaSecao({
  carregando,
  erro,
  dados,
}: {
  carregando: boolean;
  erro: Error | null;
  dados: RespostaTiposProtocolo | undefined;
}) {
  if (carregando) {
    return <MensagemDeEstado>Carregando tipos de protocolo configurados…</MensagemDeEstado>;
  }
  if (erro) {
    return <Erro>{erro.message}</Erro>;
  }
  if (!dados) {
    return <MensagemDeEstado>Sem dados de tipos de protocolo disponíveis.</MensagemDeEstado>;
  }
  return <PainelTipos dados={dados} />;
}

export function TiposDeProtocolo() {
  const consulta = useQuery({
    queryKey: CHAVE_TIPOS_PROTOCOLO,
    queryFn: pegaTiposProtocolo,
    staleTime: 0,
    retry: false,
  });

  return (
    <Cartao
      titulo="Tipos de protocolo monitorados"
      sub="Lista oficial de tipos de protocolo do Voalle usados nas cargas do dashboard e disponíveis para scripts externos no MariaDB."
      largo
    >
      <ConteudoDaSecao
        carregando={consulta.isLoading}
        erro={consulta.error as Error | null}
        dados={consulta.data}
      />
    </Cartao>
  );
}
