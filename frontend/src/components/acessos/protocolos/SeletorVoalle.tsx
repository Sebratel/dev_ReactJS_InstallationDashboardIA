// Combobox pesquisável conectado ao catálogo de `incident_types` do Voalle.
// O administrador digita parte do nome ou o ID do tipo de protocolo, vê as opções reais
// existentes no Voalle e clica (ou pressiona Enter) para adicionar — sem risco de erro
// de digitação nem necessidade de decorar IDs.

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Check, Plus, RefreshCw, Search, X } from 'lucide-react';
import type {
  TipoProtocoloSalvo,
  TipoProtocoloVoalle,
} from '../../../services/tiposProtocoloService.ts';
import { juntarClasses } from '../../../utils/cn.ts';
import { Botao } from '../../ui/Botao.tsx';

const LIMITE_VISIVEL = 60;

/** Remove acentos e coloca em minúsculas para busca tolerante a grafia. */
function normalizaTexto(texto: string): string {
  return texto
    .normalize('NFD')
    .replaceAll(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

/** Filtra o catálogo do Voalle por nome (sem acento) ou por ID numérico. */
export function filtraCatalogoVoalle(
  itens: readonly TipoProtocoloVoalle[],
  termo: string,
): TipoProtocoloVoalle[] {
  const limpo = normalizaTexto(termo.trim());
  if (!limpo) return itens.slice(0, LIMITE_VISIVEL);
  const palavras = limpo.split(/\s+/).filter(Boolean);
  const filtrados: TipoProtocoloVoalle[] = [];
  for (const item of itens) {
    const alvo = `${item.id} ${normalizaTexto(item.title)}`;
    if (palavras.every((palavra) => alvo.includes(palavra))) {
      filtrados.push(item);
      if (filtrados.length >= LIMITE_VISIVEL) break;
    }
  }
  return filtrados;
}

function OpcaoVoalle({
  item,
  salvo,
  destacado,
  desabilitado,
  aoEscolher,
}: {
  item: TipoProtocoloVoalle;
  salvo: TipoProtocoloSalvo | undefined;
  destacado: boolean;
  desabilitado: boolean;
  aoEscolher: (item: TipoProtocoloVoalle) => void;
}) {
  const jaAtivo = salvo?.active === true;
  const jaInativo = salvo?.active === false;

  return (
    <li role="option" aria-selected={destacado}>
      <button
        type="button"
        disabled={desabilitado || jaAtivo}
        onMouseDown={(evento) => evento.preventDefault()}
        onClick={() => aoEscolher(item)}
        className={juntarClasses(
          'flex w-full items-center justify-between gap-[10px] rounded-none border-0 border-b border-pbi-borda/60 px-[10px] py-[7px] text-left text-[0.76rem]',
          destacado && !jaAtivo ? 'bg-pbi-hover' : 'bg-transparent',
          jaAtivo ? 'cursor-default opacity-65' : 'cursor-pointer hover:bg-pbi-hover',
        )}
      >
        <span className="flex min-w-0 items-center gap-[8px]">
          <span className="flex-none rounded-[4px] bg-pbi-fundo px-[6px] py-[1px] font-mono text-[0.7rem] font-semibold text-pbi-muted tabular-nums">
            #{item.id}
          </span>
          <span className="truncate font-medium text-pbi-ink" title={item.title}>
            {item.title}
          </span>
          {!item.active ? (
            <span className="flex-none rounded-full border border-pbi-borda bg-pbi-fundo px-[6px] py-[1px] text-[0.64rem] font-semibold text-pbi-muted">
              Inativo no Voalle
            </span>
          ) : null}
        </span>

        <span className="flex flex-none items-center gap-[4px] text-[0.7rem] font-semibold">
          {jaAtivo ? (
            <span className="inline-flex items-center gap-[3px] text-pbi-green-texto">
              <Check size={12} aria-hidden /> Já ativo
            </span>
          ) : (
            <span className="inline-flex items-center gap-[3px] text-pbi-primary-texto">
              <Plus size={12} aria-hidden /> {jaInativo ? 'Reativar' : 'Adicionar'}
            </span>
          )}
        </span>
      </button>
    </li>
  );
}

function ConteudoDaLista({
  carregando,
  erro,
  opcoes,
  termo,
  salvosPorId,
  indiceAtivo,
  ocupado,
  aoEscolher,
}: {
  carregando: boolean;
  erro: string | null;
  opcoes: readonly TipoProtocoloVoalle[];
  termo: string;
  salvosPorId: ReadonlyMap<number, TipoProtocoloSalvo>;
  indiceAtivo: number;
  ocupado: boolean;
  aoEscolher: (item: TipoProtocoloVoalle) => void;
}) {
  if (carregando) {
    return (
      <div className="px-[10px] py-[12px] text-[0.74rem] text-pbi-muted">
        Consultando tipos de protocolo no Voalle…
      </div>
    );
  }
  if (erro) {
    return (
      <div className="px-[10px] py-[12px] text-[0.74rem] text-pbi-critico-texto">
        {erro}
      </div>
    );
  }
  if (opcoes.length === 0) {
    return (
      <div className="px-[10px] py-[12px] text-[0.74rem] text-pbi-muted">
        {termo.trim()
          ? `Nenhum tipo de protocolo encontrado no Voalle para "${termo.trim()}".`
          : 'Nenhum tipo de protocolo retornado pelo Voalle.'}
      </div>
    );
  }
  return (
    <ul
      role="listbox"
      aria-label="Tipos de protocolo disponíveis no Voalle"
      className="m-0 max-h-[260px] list-none overflow-y-auto p-0"
    >
      {opcoes.map((item, indice) => (
        <OpcaoVoalle
          key={item.id}
          item={item}
          salvo={salvosPorId.get(item.id)}
          destacado={indice === indiceAtivo}
          desabilitado={ocupado}
          aoEscolher={aoEscolher}
        />
      ))}
    </ul>
  );
}

export function SeletorVoalle({
  catalogo,
  carregando,
  erro,
  salvosPorId,
  ocupado,
  atualizandoCatalogo,
  aoAtualizarCatalogo,
  aoAdicionar,
}: {
  catalogo: readonly TipoProtocoloVoalle[];
  carregando: boolean;
  erro: string | null;
  salvosPorId: ReadonlyMap<number, TipoProtocoloSalvo>;
  ocupado: boolean;
  atualizandoCatalogo: boolean;
  aoAtualizarCatalogo: () => void;
  aoAdicionar: (item: TipoProtocoloVoalle) => void;
}) {
  const [termo, setTermo] = useState('');
  const [aberto, setAberto] = useState(false);
  const [indiceAtivo, setIndiceAtivo] = useState(0);
  const raizRef = useRef<HTMLDivElement>(null);

  const opcoes = useMemo(() => filtraCatalogoVoalle(catalogo, termo), [catalogo, termo]);

  useEffect(() => {
    const aoClicarFora = (evento: MouseEvent) => {
      if (raizRef.current && !raizRef.current.contains(evento.target as Node)) {
        setAberto(false);
      }
    };
    document.addEventListener('mousedown', aoClicarFora);
    return () => document.removeEventListener('mousedown', aoClicarFora);
  }, []);

  const escolhe = (item: TipoProtocoloVoalle) => {
    if (salvosPorId.get(item.id)?.active) return;
    aoAdicionar(item);
    setTermo('');
    setIndiceAtivo(0);
    setAberto(false);
  };

  const aoTeclar = (evento: KeyboardEvent<HTMLInputElement>) => {
    if (!aberto && (evento.key === 'ArrowDown' || evento.key === 'Enter')) {
      setAberto(true);
      return;
    }
    if (evento.key === 'Escape') {
      setAberto(false);
      return;
    }
    if (evento.key === 'ArrowDown') {
      evento.preventDefault();
      setIndiceAtivo((atual) => Math.min(atual + 1, Math.max(0, opcoes.length - 1)));
      return;
    }
    if (evento.key === 'ArrowUp') {
      evento.preventDefault();
      setIndiceAtivo((atual) => Math.max(0, atual - 1));
      return;
    }
    if (evento.key === 'Enter' && opcoes[indiceAtivo]) {
      evento.preventDefault();
      escolhe(opcoes[indiceAtivo]);
    }
  };

  return (
    <div ref={raizRef} className="flex flex-col gap-[6px]">
      <div className="flex flex-wrap items-center gap-[8px]">
        <div className="relative min-w-[280px] flex-1">
          <Search
            size={14}
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-[10px] -translate-y-1/2 text-pbi-muted"
          />
          <input
            type="text"
            role="combobox"
            aria-expanded={aberto}
            aria-autocomplete="list"
            aria-label="Pesquisar tipo de protocolo no Voalle"
            placeholder="Digite o nome ou ID do tipo de protocolo no Voalle para adicionar…"
            value={termo}
            onFocus={() => setAberto(true)}
            onChange={(evento) => {
              setTermo(evento.target.value);
              setIndiceAtivo(0);
              setAberto(true);
            }}
            onKeyDown={aoTeclar}
            className="w-full rounded-[6px] border border-pbi-borda bg-pbi-superficie py-[6px] pr-[30px] pl-[30px] text-[0.78rem] text-pbi-ink"
          />
          {termo ? (
            <button
              type="button"
              aria-label="Limpar busca do Voalle"
              onClick={() => {
                setTermo('');
                setIndiceAtivo(0);
              }}
              className="absolute top-1/2 right-[6px] -translate-y-1/2 cursor-pointer border-0 bg-transparent p-[3px] text-pbi-muted hover:text-pbi-ink"
            >
              <X size={13} aria-hidden />
            </button>
          ) : null}

          {aberto ? (
            <div className="absolute right-0 left-0 z-40 mt-[4px] overflow-hidden rounded-[6px] border border-pbi-borda bg-pbi-superficie shadow-[var(--card-shadow-hover)]">
              <ConteudoDaLista
                carregando={carregando}
                erro={erro}
                opcoes={opcoes}
                termo={termo}
                salvosPorId={salvosPorId}
                indiceAtivo={indiceAtivo}
                ocupado={ocupado}
                aoEscolher={escolhe}
              />
              {catalogo.length > 0 && opcoes.length === LIMITE_VISIVEL ? (
                <div className="border-t border-pbi-borda bg-pbi-fundo px-[10px] py-[5px] text-[0.68rem] text-pbi-muted">
                  Mostrando os {LIMITE_VISIVEL} primeiros resultados — digite mais palavras para
                  refinar (total no Voalle: {catalogo.length}).
                </div>
              ) : null}
            </div>
          ) : null}
        </div>

        <Botao
          variante="secundario"
          onClick={aoAtualizarCatalogo}
          disabled={carregando || atualizandoCatalogo}
          title="Recarrega a lista de tipos de protocolo direto do banco do Voalle"
        >
          <RefreshCw
            size={12}
            aria-hidden
            className={carregando || atualizandoCatalogo ? 'animate-spin' : ''}
          />
          {atualizandoCatalogo ? 'Atualizando Voalle…' : 'Atualizar lista do Voalle'}
        </Botao>
      </div>
    </div>
  );
}
