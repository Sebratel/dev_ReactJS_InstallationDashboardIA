// A tela de bloqueio com `HUB_ONLY` (`backend/api/src/hub-sso.ts`): o painel só abre
// pelo HUBBI. Aparece para a aba solta (endereço colado, favorito, link antigo), para a
// sessão vencida e para o token do HUBBI recusado. Mesma casca do `Login.tsx`, sem botão
// de login nenhum — o servidor recusaria de qualquer jeito.

import { ExternalLink, Lock } from 'lucide-react';
import { Erro } from '../ui/Cartao.tsx';

type AcessePeloHubbiProps = {
  hubUrl: string;
  /** Por que não entrou (token recusado, sessão vencida). Sem ele, só a orientação. */
  motivo?: string | null;
};

export function AcessePeloHubbi({ hubUrl, motivo }: AcessePeloHubbiProps) {
  return (
    <div className="login">
      <div className="login-arte" aria-hidden="true">
        <div className="login-brilho um" />
        <div className="login-brilho dois" />
      </div>

      <div className="login-conteudo">
        <section className="login-marca">
          <div className="login-marca-topo">
            <img src="/logo-circular-sebratel.png" alt="" width={46} height={46} />
            <span>Operação Sebratel</span>
          </div>
          <h2>
            A instalação <span>em tempo real.</span>
          </h2>
          <p>Este painel abre dentro do HUBBI, o portal de indicadores da Sebratel.</p>
        </section>

        <section className="flex justify-center">
          <div className="login-card">
            <header className="grid gap-[7px]">
              <span className="justify-self-start rounded-full border border-pbi-gold bg-pbi-aviso-bg px-[11px] py-[5px] text-[10px] font-extrabold tracking-[0.18em] text-pbi-gold-600 uppercase">
                INST · Relatório Instalação
              </span>
              <h1 className="m-0 text-[25px] tracking-[-0.3px] text-pbi-ink">Acesse pelo HUBBI</h1>
              <p className="m-0 text-[13.5px] leading-[1.6] text-pbi-muted">
                O acesso a este painel é feito somente pelo HUBBI. Abra o HUBBI e clique no cartão
                do painel de instalação.
              </p>
            </header>

            {motivo ? <Erro>{motivo}</Erro> : null}

            {/* `_top`: dentro do iframe do HUBBI, o link troca a página inteira, não o quadro. */}
            <a className="botao-google no-underline" href={hubUrl} target="_top" rel="noopener">
              <span className="marca">
                <ExternalLink size={16} aria-hidden="true" />
              </span>
              Abrir o HUBBI
            </a>

            <p className="m-0 text-center text-[11.5px] text-pbi-muted">
              Problemas para acessar? Fale com{' '}
              <a
                className="font-semibold text-pbi-primary-texto"
                href="mailto:intel@sebratel.com.br"
              >
                intel@sebratel.com.br
              </a>
            </p>
          </div>
        </section>
      </div>

      <footer className="login-barra">
        <Lock size={13} aria-hidden="true" /> Ambiente seguro e monitorado · Inteligência de Dados
        Sebratel
      </footer>
    </div>
  );
}
