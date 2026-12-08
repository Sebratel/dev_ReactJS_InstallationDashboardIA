// @vitest-environment jsdom
// Testes das metas mensais no frontend: funções puras, estados da página Metas e
// exibição de "Sem meta cadastrada" no KpiCard quando `# META` devolve vazio.

import { describe, expect, it, vi, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.hoisted(() => {
  if (typeof window !== 'undefined' && !window.matchMedia) {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: () => ({
        matches: false,
        media: '',
        onchange: null,
        addListener: () => undefined,
        removeListener: () => undefined,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        dispatchEvent: () => false,
      }),
    });
  }
});

import {
  ehMesValido,
  formataValorDaMeta,
  leMetaDigitada,
  proximoMes,
  rotuloDoMes,
  situacaoDoMes,
} from '../src/components/metas/formatoMetas.ts';
import { Metas } from '../src/components/metas/Metas.tsx';
import { KpiCard } from '../src/components/visuais/KpiCard.tsx';
import { ProvedorModo } from '../src/context/ModoContext.tsx';
import { TEXTO_SEM_META, textoDoValorPrincipal } from '../src/components/visuais/kpi/dadosDoKpi.ts';
import type { VisualCalculado } from '../src/services/dashboardService.ts';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderComQuery(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

describe('formatoMetas (lógica pura)', () => {
  it('valida mês, calcula próximo mês na virada do ano e rotula corretamente', () => {
    expect(ehMesValido('2026-11')).toBe(true);
    expect(ehMesValido('2026-13')).toBe(false);
    expect(ehMesValido('')).toBe(false);

    expect(proximoMes('2026-11')).toBe('2026-12');
    expect(proximoMes('2026-12')).toBe('2027-01');
    expect(rotuloDoMes('2026-11')).toBe('Novembro / 2026');
    expect(rotuloDoMes('2027-01')).toBe('Janeiro / 2027');

    expect(situacaoDoMes('2026-11', '2026-12')).toBe('passado');
    expect(situacaoDoMes('2026-12', '2026-12')).toBe('atual');
    expect(situacaoDoMes('2027-01', '2026-12')).toBe('futuro');
  });

  it('valida valor inteiro e decimal (futuro) nos limites', () => {
    const regraInteiro = { casas: 0, minimo: 0, maximo: 1_000_000 };
    expect(leMetaDigitada('', null, regraInteiro)).toEqual({ valor: null, erro: null, mudou: false });
    expect(leMetaDigitada('2566', 2566, regraInteiro)).toEqual({
      valor: 2566,
      erro: null,
      mudou: false,
    });
    expect(leMetaDigitada('2700', 2566, regraInteiro)).toEqual({
      valor: 2700,
      erro: null,
      mudou: true,
    });
    expect(leMetaDigitada('2566.5', null, regraInteiro).erro).toMatch(/inteiro/i);
    expect(leMetaDigitada('-5', null, regraInteiro).erro).toMatch(/entre/i);

    const regraPct = { casas: 2, minimo: 0, maximo: 100 };
    expect(leMetaDigitada('92,5', null, regraPct)).toEqual({
      valor: 92.5,
      erro: null,
      mudou: true,
    });
    expect(formataValorDaMeta(2566, 0)).toBe('2.566');
  });
});

describe('KpiCard — Sem meta cadastrada', () => {
  it('mostra "Sem meta cadastrada" quando # META vem vazia e omite Bullet falso', () => {
    const kpiMetaVazia: VisualCalculado = {
      id: '28b2fed3696b956b1a98',
      tipo: 'card',
      conteudo: 'card',
      posicao: { x: 0, y: 0, width: 100, height: 100 },
      ms: 1,
      dados: {
        nome: 'META DO MÊS',
        valor: null,
        tipoDoValor: null,
        origem: { kind: 'measure', measure: '# META' },
      },
    };
    const kpiRealizado: VisualCalculado = {
      id: '35c35445066c73fc984d',
      tipo: 'card',
      conteudo: 'card',
      posicao: { x: 0, y: 0, width: 100, height: 100 },
      ms: 1,
      dados: {
        nome: 'TOTAL MÊS ATIVO FIBRA',
        valor: 1200,
        tipoDoValor: 'number',
        origem: { kind: 'measure', measure: '# TOTAL MÊS ATIVO' },
      },
    };

    expect(
      textoDoValorPrincipal(
        {
          nome: 'META DO MÊS',
          valor: null,
          tipoDoValor: null,
          origem: { kind: 'measure', measure: '# META' },
        },
        false,
      ),
    ).toEqual({ texto: TEXTO_SEM_META, vazio: true, textual: true });

    render(
      <ProvedorModo>
        <KpiCard visual={kpiMetaVazia} />
        <KpiCard visual={kpiRealizado} meta={kpiMetaVazia} />
      </ProvedorModo>,
    );

    expect(screen.getAllByText('Sem meta cadastrada')).toHaveLength(2);
    expect(screen.getByText('1.200')).toBeTruthy();
  });
});

describe('Página Metas (mensal)', () => {
  it('mostra erro quando a API falha', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ erro: 'Banco de metas indisponível' }), { status: 503 }),
    );
    renderComQuery(<Metas />);
    expect(screen.getByText(/Lendo as metas/i)).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByText(/Banco de metas indisponível/i)).toBeTruthy();
    });
  });

  it('lista metas salvas, permite cadastrar próximo mês e avisa ao editar mês passado', async () => {
    const respostaInicial = {
      eu: { usuario: 'fabricio@sebratel.com.br' },
      mesAtual: '2026-12',
      metas: [
        {
          id: 'meta_mes',
          nome: 'Meta do mês',
          descricao: 'Instalações mensais.',
          casas: 0,
          minimo: 0,
          maximo: 1_000_000,
          valor: null,
          em: null,
          por: null,
          mensal: [
            {
              mes: '2026-11',
              valor: 2566,
              em: '2026-11-12T15:00:00.000Z',
              por: 'schema.sql',
            },
          ],
        },
      ],
    };

    const respostaPosCadastro = {
      ...respostaInicial,
      metas: [
        {
          ...respostaInicial.metas[0]!,
          mensal: [
            {
              mes: '2027-01',
              valor: 2800,
              em: '2026-12-07T15:00:00.000Z',
              por: 'fabricio@sebratel.com.br',
            },
            ...respostaInicial.metas[0]!.mensal,
          ],
        },
      ],
    };

    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify(respostaInicial), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(respostaPosCadastro), { status: 200 }));

    renderComQuery(<Metas />);

    await waitFor(() => {
      expect(screen.getByText('Novembro / 2026')).toBeTruthy();
    });
    expect(screen.getByText('2.566')).toBeTruthy();
    expect(screen.getByText('schema.sql')).toBeTruthy();

    // Clicar em Editar no mês passado mostra aviso de competência passada
    fireEvent.click(screen.getByRole('button', { name: 'Editar' }));
    expect(screen.getByText(/competência passada/i)).toBeTruthy();

    // Clicar no atalho Próximo mês (Janeiro / 2027) e cadastrar com antecedência
    fireEvent.click(screen.getByRole('button', { name: /Próximo mês/i }));
    const campoValor = screen.getByLabelText(/Meta do mês — valor/i);
    fireEvent.change(campoValor, { target: { value: '2800' } });
    fireEvent.click(screen.getByRole('button', { name: /Cadastrar meta/i }));

    await waitFor(() => {
      expect(screen.getByText('Janeiro / 2027')).toBeTruthy();
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const corpoEnviado = JSON.parse(String(fetchMock.mock.calls[1]![1]!.body));
    expect(corpoEnviado).toEqual({ id: 'meta_mes', mes: '2027-01', valor: 2800 });
  });
});
