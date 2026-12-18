// A tela: o portão de login e a rota única do dashboard.
//
// Até a fase 2 este arquivo era a tela inteira (~660 linhas: estado da URL, dados,
// tempo real, pré-carregamentos e a barra de filtros). Na fase 3
// (`docs/PLANO-PADROES-FRONTEND.md`) a página foi para `pages/dashboard/DashboardPage.tsx`
// e a lógica para hooks; aqui fica só o que decide QUAL tela aparece.

import { useEffect, useState } from 'react';
import { Route, Routes } from 'react-router';
import { perguntaSessao, useSessaoStore } from './store/sessaoStore.ts';
import { Login } from './components/auth/Login.tsx';
import { AcessePeloHubbi } from './components/auth/AcessePeloHubbi.tsx';
import {
  limpaSessaoHub,
  pegaConfigDeEntrada,
  retiraTokenDaUrl,
  trocaTokenDoHub,
  type ConfigDeEntrada,
} from './services/sessaoHub.ts';
import { DashboardPage } from './pages/dashboard/DashboardPage.tsx';
import { guardaDestino, retiraDestino } from './utils/destinoDoLogin.ts';

export function App() {
  // Primeiro pergunta se há sessão (`GET /auth/sessao`, sempre 200): a tela de login não
  // dispara pedido nenhum que falhe. Depois, um 401 em QUALQUER consulta vira login — quem
  // fica sabendo é o `QueryCache` (`services/queryClient.ts`).
  const logado = useSessaoStore((serie) => serie.logado);
  const define = useSessaoStore((serie) => serie.define);
  // A entrada pelo HUBBI (`services/sessaoHub.ts`): veio `?sso_token=` na URL? Troca pela
  // sessão da aba ANTES de perguntar se há sessão. E a config diz se o login com Google
  // existe (`hubOnly` = só o HUBBI).
  const [entrada, defineEntrada] = useState<{
    config: ConfigDeEntrada;
    erroHub: string | null;
  } | null>(null);
  useEffect(() => {
    const token = retiraTokenDaUrl();
    void Promise.all([
      pegaConfigDeEntrada(),
      token ? trocaTokenDoHub(token) : Promise.resolve(null),
    ])
      .then(([config, erroHub]) => {
        defineEntrada({ config, erroHub });
        return perguntaSessao();
      })
      .then(define);
  }, [define]);

  // O login não mostra `?pagina=` na barra: o destino espera guardado e volta depois
  // de logar (`utils/destinoDoLogin.ts`).
  useEffect(() => {
    if (logado === false) guardaDestino();
  }, [logado]);

  // Sem sessão, a da aba (se houver) já não vale: fora, para o próximo pedido não levá-la.
  useEffect(() => {
    if (logado === false) limpaSessaoHub();
  }, [logado]);

  // A resposta leva milissegundos; até lá, fundo vazio em vez de piscar o login.
  if (logado === null || entrada === null) return null;

  // Sem sessão válida, a tela inteira vira o login — nenhum outro estado (esqueleto,
  // erro, dashboard) faz sentido enquanto isso for verdade, e recarregar depois de
  // logar é de propósito: mais simples e mais confiável do que tentar reencaixar cada
  // efeito que já falhou.
  // HUB_ONLY: nada de login com Google — a aba solta, a sessão vencida e o token recusado
  // caem aqui.
  if (!logado && entrada.config.hubOnly) {
    return <AcessePeloHubbi hubUrl={entrada.config.hubUrl} motivo={entrada.erroHub} />;
  }

  if (!logado) {
    return <Login aoLogar={() => window.location.replace(retiraDestino())} />;
  }

  // Uma rota só, e o `*` é de propósito: onde o servidor entrega a tela num caminho
  // (`/visao-geral` no Vite; o estático da API responde 404 nele, e sempre respondeu),
  // `leRota` lê a página do caminho, e a navegação seguinte volta para `/` com a página
  // no parâmetro (`useEstadoDaTela`).
  return (
    <Routes>
      <Route path="*" element={<DashboardPage />} />
    </Routes>
  );
}
