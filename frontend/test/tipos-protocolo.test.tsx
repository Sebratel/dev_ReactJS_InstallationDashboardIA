// @vitest-environment jsdom
//
// Aba "Tipos de protocolo" em Configurações: lista configurada, combobox pesquisável
// direto no catálogo do Voalle e proteção contra desativar/remover o único tipo ativo.

import { afterEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TiposDeProtocolo } from '../src/components/acessos/TiposDeProtocolo.tsx';
import { abasVisiveis } from '../src/components/acessos/AbasDeConfiguracao.tsx';
import { filtraCatalogoVoalle } from '../src/components/acessos/protocolos/SeletorVoalle.tsx';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function monta() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <TiposDeProtocolo />
    </QueryClientProvider>,
  );
}

test('aba Tipos de protocolo aparece somente para administrador e Metas aparece conforme acesso', () => {
  expect(abasVisiveis(true).some((aba) => aba.id === 'protocolos')).toBe(true);
  expect(abasVisiveis(false).some((aba) => aba.id === 'protocolos')).toBe(false);
  expect(abasVisiveis(true).some((aba) => aba.id === 'metas')).toBe(true);
  expect(abasVisiveis(false, true).some((aba) => aba.id === 'metas')).toBe(true);
  expect(abasVisiveis(false, false).some((aba) => aba.id === 'metas')).toBe(false);
});

test('filtraCatalogoVoalle pesquisa por nome sem acento e por ID', () => {
  const itens = [
    { id: 12, title: 'TEC - Instalação de Fibra', active: true },
    { id: 1297, title: 'TEC-CORP-ATIVACAO', active: true },
    { id: 1500, title: 'TEC - Fibra Especial', active: false },
  ];
  expect(filtraCatalogoVoalle(itens, 'instalacao fibra').map((item) => item.id)).toEqual([12]);
  expect(filtraCatalogoVoalle(itens, '1297').map((item) => item.id)).toEqual([1297]);
  expect(filtraCatalogoVoalle(itens, 'especial').map((item) => item.id)).toEqual([1500]);
});

test('pesquisa no combobox do Voalle e adiciona novo tipo de protocolo', async () => {
  let estado = {
    eu: { usuario: 'admin@sebratel.com.br' },
    tabela: 'DB_InstallationDashboard.protocol_types',
    itens: [
      {
        id: 12,
        title: 'TEC - Instalação de Fibra',
        active: true,
        em: '2026-12-08T12:00:00.000Z',
        por: 'migration-002',
      },
    ],
    idsAtivos: [12],
  };

  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/api/admin/tipos-protocolo' && !init?.method) {
        return new Response(JSON.stringify(estado), { status: 200 });
      }
      if (url.startsWith('/api/admin/tipos-protocolo/voalle')) {
        return new Response(
          JSON.stringify({
            atualizadoEm: '2026-12-08T12:00:00.000Z',
            itens: [
              { id: 12, title: 'TEC - Instalação de Fibra', active: true },
              { id: 1500, title: 'TEC - Instalação Fibra Express', active: true },
            ],
          }),
          { status: 200 },
        );
      }
      if (url === '/api/admin/tipos-protocolo' && init?.method === 'POST') {
        const corpo = JSON.parse(String(init.body)) as { id: number; title: string };
        estado = {
          ...estado,
          itens: [
            ...estado.itens,
            {
              id: corpo.id,
              title: corpo.title,
              active: true,
              em: '2026-12-08T14:00:00.000Z',
              por: 'admin@sebratel.com.br',
            },
          ],
          idsAtivos: [...estado.idsAtivos, corpo.id],
        };
        return new Response(JSON.stringify(estado), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    }),
  );

  monta();

  await waitFor(() => {
    expect(screen.getByText('TEC - Instalação de Fibra')).toBeTruthy();
  });

  // Único tipo ativo: botão Desativar fica desabilitado
  const botaoDesativar = screen.getByRole('button', { name: /Desativar/i });
  expect((botaoDesativar as HTMLButtonElement).disabled).toBe(true);

  const campoBusca = screen.getByRole('combobox', {
    name: /Pesquisar tipo de protocolo no Voalle/i,
  });
  fireEvent.focus(campoBusca);
  fireEvent.change(campoBusca, { target: { value: 'Express' } });

  const opcaoNova = await screen.findByText('TEC - Instalação Fibra Express');
  fireEvent.click(opcaoNova);

  await waitFor(() => {
    expect(screen.getByRole('status').textContent).toContain('#1500');
  });
  expect(screen.getByText('#1500')).toBeTruthy();
});
