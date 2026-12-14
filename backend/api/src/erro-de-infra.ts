// Erro de INFRAESTRUTURA (banco, Voalle, disco) que precisa chegar à tela sem levar junto o
// que a mensagem crua carrega.
//
// Os `ErroDe*` das lojas são `publico` — passam pela produção sem a troca por texto
// genérico de `corpoPublico`. Montá-los com `${err.message}` entregava ao navegador o que
// o driver escreveu: `Access denied for user 'installation_access'@'10.…'`,
// `connect ECONNREFUSED 10.…:3306`, `password authentication failed for user "…"`,
// caminho de disco. É o defeito de 13/10 (`/api/saude` publicando IP e porta do Voalle)
// por outra porta, achado na varredura de 14/12/2026.
//
// Regra: a tela recebe a frase escrita para ela e uma `ref`; o detalhe vai só para o log,
// com a mesma `ref`, para quem investiga achar a linha. O teste
// `erro-de-infra.test.ts` reprova se um `ErroDe*` voltar a ser montado com `.message`.

import crypto from 'node:crypto';

export function mensagemDeInfra(
  paraATela: string,
  err: unknown,
  contexto: string,
  log: (linha: string) => void = (linha) => console.error(linha),
): string {
  const ref = crypto.randomBytes(4).toString('hex');
  const detalhe = err instanceof Error ? err.message : String(err);
  log(`[${contexto}] ${paraATela} (ref ${ref}): ${detalhe}`);
  return `${paraATela} Tente de novo em instantes (ref ${ref}).`;
}
