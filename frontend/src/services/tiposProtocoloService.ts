// Gestão dos tipos de protocolo configuráveis (`/api/admin/tipos-protocolo`) e catálogo
// ao vivo do Voalle (`/api/admin/tipos-protocolo/voalle`). Restrita a administradores.

export interface TipoProtocoloSalvo {
  id: number;
  title: string;
  active: boolean;
  /** ISO da última gravação. */
  em: string;
  por: string;
}

export interface TipoProtocoloVoalle {
  id: number;
  title: string;
  active: boolean;
}

export interface RespostaTiposProtocolo {
  eu: { usuario: string };
  tabela: string;
  itens: TipoProtocoloSalvo[];
  idsAtivos: number[];
}

export interface RespostaCatalogoVoalle {
  itens: TipoProtocoloVoalle[];
  atualizadoEm: string;
}

export const CHAVE_TIPOS_PROTOCOLO = ['admin', 'tipos-protocolo'] as const;
export const CHAVE_CATALOGO_VOALLE = ['admin', 'tipos-protocolo', 'voalle'] as const;

async function chamaJson<T>(url: string, corpo?: unknown): Promise<T> {
  const resposta = await fetch(
    url,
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
        : 'Não foi possível concluir a operação agora. Tente novamente.';
    throw Object.assign(new Error(erro), { status: resposta.status });
  }
  return json as T;
}

export const pegaTiposProtocolo = (): Promise<RespostaTiposProtocolo> =>
  chamaJson<RespostaTiposProtocolo>('/api/admin/tipos-protocolo');

export const pegaCatalogoVoalle = (forcar = false): Promise<RespostaCatalogoVoalle> =>
  chamaJson<RespostaCatalogoVoalle>(
    forcar ? '/api/admin/tipos-protocolo/voalle?atualizar=1' : '/api/admin/tipos-protocolo/voalle',
  );

export const adicionaTipoProtocolo = (
  id: number,
  title: string,
): Promise<RespostaTiposProtocolo> =>
  chamaJson<RespostaTiposProtocolo>('/api/admin/tipos-protocolo', { id, title });

export const alternaTipoProtocolo = (
  id: number,
  active: boolean,
): Promise<RespostaTiposProtocolo> =>
  chamaJson<RespostaTiposProtocolo>('/api/admin/tipos-protocolo/ativo', { id, active });

export const removeTipoProtocolo = (id: number): Promise<RespostaTiposProtocolo> =>
  chamaJson<RespostaTiposProtocolo>('/api/admin/tipos-protocolo/remover', { id });
