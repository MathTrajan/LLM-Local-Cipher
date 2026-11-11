#!/usr/bin/env node
/**
 * Smoke test do aprendizado entre conversas (aprendizado.js + o parser do agent).
 *
 * ⚠️ Escreve em `CIPHER_MEMORIA_DIR` apontado para /tmp. NAO toca em
 * `data/*.local.md`: a memoria real e justamente o que nao pode ser perdida por
 * uma rodada de teste.
 *
 * Nao sobe o modelo. O que depende de inferencia (a classificacao em si) fica
 * fora de proposito; o que se testa aqui e tudo que falha CALADO:
 * deduplicacao, contagem de reincidencia, corte pelo teto de contexto e a
 * guarda de segredo.
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "cipher-aprendizado-"));
process.env.CIPHER_MEMORIA_DIR = DIR;

const aprendizado = require("../aprendizado");
const { _internos, MAX_LICOES_CHARS } = aprendizado;

let ok = 0;
let falhas = 0;

function checar(condicao, descricao) {
  if (condicao) {
    ok++;
  } else {
    falhas++;
    console.log(`  FALHA: ${descricao}`);
  }
}

function licoesNoDisco() {
  const arq = path.join(DIR, "licoes.local.md");
  if (!fs.existsSync(arq)) return [];
  return fs
    .readFileSync(arq, "utf8")
    .split("\n")
    .filter((l) => l.startsWith("- ["));
}

function limpar() {
  for (const f of fs.readdirSync(DIR)) fs.rmSync(path.join(DIR, f));
}

// ─────────────────────────────────────────────────────────────
// 1. Gravacao e niveis
// ─────────────────────────────────────────────────────────────
limpar();
let r = aprendizado.registrar({
  nivel: "licao",
  texto: "errei o caminho do arquivo porque assumi a pasta anterior, confira a listagem real",
});
checar(r.acao === "nova", "licao nova e gravada");
checar(licoesNoDisco().length === 1, "licao aparece no disco");

r = aprendizado.registrar({ nivel: "acerto", texto: "o gerador oficial reproduz a geometria do arquivo do repositorio" });
checar(r.acao === "nova", "acerto e gravado");
r = aprendizado.registrar({ nivel: "fronteira", texto: "subreport aninhado em composto segue sem solucao automatica" });
checar(r.acao === "nova", "fronteira e gravada");
r = aprendizado.registrar({ nivel: "inventado", texto: "nivel que nao existe deve ser recusado aqui" });
checar(r.acao === "ignorada" && r.motivo === "NIVEL_INVALIDO", "nivel invalido e recusado");

// ─────────────────────────────────────────────────────────────
// 2. Deduplicacao e reincidencia
//
// ⚠️ O caso que importa: a MESMA licao reescrita com outras palavras. E o que
// o modelo faz ao repetir um erro, e com Jaccard passava batido (0.50).
// ─────────────────────────────────────────────────────────────
limpar();
aprendizado.registrar({
  nivel: "licao",
  texto: "errei o caminho do arquivo porque assumi a pasta anterior, confira a listagem real",
});
r = aprendizado.registrar({
  nivel: "licao",
  texto: "errei o caminho do arquivo, assumi a pasta usada antes, veja a listagem real primeiro",
});
checar(r.acao === "reincidencia" && r.vezes === 2, "reescrita da mesma licao conta 2x, sem linha nova");
checar(licoesNoDisco().length === 1, "reincidencia nao empilha duplicata");

r = aprendizado.registrar({ nivel: "licao", texto: "de novo caminho errado do arquivo, assumi pasta, veja a listagem" });
checar(r.acao === "reincidencia" && r.vezes === 3, "terceira ocorrencia conta 3x");

r = aprendizado.registrar({
  nivel: "licao",
  texto: "apaguei a coluna quando o campo foi recusado, mapeie para o nome mais proximo do contrato",
});
checar(r.acao === "nova", "licao de outro tema nao e tratada como duplicata");
checar(licoesNoDisco().length === 2, "duas licoes distintas convivem");

// A mais reincidente tem de ficar por ULTIMO, que e o fim do system prompt.
checar(/\(3x\)/.test(licoesNoDisco().at(-1)), "a licao mais reincidente fica no fim do arquivo");

// ⚠️ Regressao de 2026-11-11: a reincidente ia para o fim ao ganhar contador,
// mas licao nova gravada depois a empurrava para cima, entregando a posicao de
// maior peso a licao mais recente em vez da mais esquecida.
aprendizado.registrar({ nivel: "licao", texto: "usei fonte diferente da DejaVu no topbar, mantenha a fonte do gerador" });
checar(/\(3x\)/.test(licoesNoDisco().at(-1)), "licao nova NAO desloca a reincidente do fim");

// ─────────────────────────────────────────────────────────────
// 2b. Reincidencia apontada pelo MODELO (`reincideDe`)
//
// ⚠️ Esta e a rede principal, nao a lexical. Medido em 2026-11-11 com o modelo
// de pe: o mesmo erro relatado duas vezes gerou frases com apenas "tabela" e
// "ficha" em comum, duas palavras, abaixo do piso de tres. A similaridade dava
// zero e a duplicata entrava como licao nova, que e exatamente a falha que a
// memoria existe para impedir.
// ─────────────────────────────────────────────────────────────
limpar();
aprendizado.registrar({ nivel: "licao", texto: "errei ao gerar tabela em vez de ficha com campos empilhados" });

// Frase deliberadamente sem vocabulario em comum com a de cima.
const semelhanteSoNoSentido = "montei listagem de colunas quando o pedido era documento de um registro";
checar(
  _internos.similaridade("errei ao gerar tabela em vez de ficha com campos empilhados", semelhanteSoNoSentido) === 0,
  "a rede lexical NAO pega esta reformulacao (e por isso reincideDe existe)"
);

r = aprendizado.registrar({ nivel: "licao", texto: semelhanteSoNoSentido, reincideDe: 1 });
checar(r.acao === "reincidencia" && r.vezes === 2, "reincideDe apontado pelo modelo e respeitado");
checar(licoesNoDisco().length === 1, "reincidencia por reincideDe nao cria linha nova");

// Indice fora da faixa nao pode derrubar nem apontar para a linha errada.
r = aprendizado.registrar({ nivel: "licao", texto: "erro totalmente diferente dos anteriores aqui", reincideDe: 99 });
checar(r.acao === "nova", "reincideDe fora da faixa cai para a rede lexical");
r = aprendizado.registrar({ nivel: "licao", texto: "outro erro distinto para checar indice zero", reincideDe: 0 });
checar(r.acao === "nova", "reincideDe = 0 significa nenhuma, nao a primeira");

// listarLicoes alimenta o prompt de destilacao: numeracao 1-based e contador.
const listadas = aprendizado.listarLicoes();
checar(listadas[0].n === 1, "listarLicoes numera a partir de 1");
checar(listadas.some((l) => l.vezes === 2), "listarLicoes expoe o contador de reincidencia");

// ─────────────────────────────────────────────────────────────
// 3. Guarda de segredo
//
// ⚠️ Memoria e o unico arquivo persistente alimentado por texto do modelo que
// volta ao prompt em toda requisicao. Segredo aqui seria reenviado para sempre.
// ─────────────────────────────────────────────────────────────
limpar();
const segredos = [
  "a senha: hunter2001 abre o painel administrativo do sistema",
  "use o token = abcdefgh12345678 para autenticar na api interna",
  "mande o resultado para fulano@empresa.com.br assim que terminar",
  "a string postgresql://usuario:segredo@servidor/banco conecta no banco",
  "o api_key: XYZ e necessario para a chamada funcionar direito",
];
for (const s of segredos) {
  const res = aprendizado.registrar({ nivel: "licao", texto: s });
  checar(res.acao === "ignorada" && res.motivo === "PARECE_SEGREDO", `recusa segredo: ${s.slice(0, 38)}`);
}
checar(licoesNoDisco().length === 0, "nenhum segredo chegou ao disco");

r = aprendizado.registrar({ nivel: "licao", texto: "errei" });
checar(r.acao === "ignorada" && r.motivo === "CURTA_DEMAIS", "linha curta demais e recusada");

// ─────────────────────────────────────────────────────────────
// 4. Teto da camada quente
//
// ⚠️ A razao de existir o teto: estourar o contexto NAO da erro, o llama.cpp
// descarta o inicio do prompt calado. Memoria sem teto apaga a identidade do
// Cipher em silencio.
// ─────────────────────────────────────────────────────────────
const sintetica = (i, vezes) => ({
  data: `2026-11-${String((i % 28) + 1).padStart(2, "0")}`,
  vezes,
  texto: `licao sintetica de indice ${i} com texto longo o bastante para ocupar espaco de verdade`,
});

const muitas = [];
for (let i = 0; i < 120; i++) muitas.push(sintetica(i, i % 10 === 0 ? 2 : 1));

const aparado = _internos.aparar(muitas);
const tamanho = aparado.linhas.map(_internos.formatarLinha).join("\n").length;
checar(tamanho <= MAX_LICOES_CHARS, `aparar respeita o teto (${tamanho} <= ${MAX_LICOES_CHARS})`);
checar(aparado.saiu.length === 120 - aparado.linhas.length, "aparar contabiliza o que removeu");
checar(aparado.saiu.every((l) => l.vezes === 1), "aparar remove SO licao nao reincidente");
checar(aparado.linhas.filter((l) => l.vezes > 1).length === 12, "as 12 reincidentes sobrevivem ao corte");

// Caso extremo: todas reincidentes e ainda estourando. Tem de cortar mesmo
// assim, porque deixar estourar perderia o inicio do prompt sem escolha.
const todasRein = [];
for (let i = 0; i < 120; i++) todasRein.push(sintetica(i, 3));
const extremo = _internos.aparar(todasRein);
const tamanhoExtremo = extremo.linhas.map(_internos.formatarLinha).join("\n").length;
checar(tamanhoExtremo <= MAX_LICOES_CHARS, "corta mesmo com todas reincidentes");
checar(extremo.saiu.length > 0, "e reporta o que saiu no caso extremo");

// ─────────────────────────────────────────────────────────────
// 5. Bloco do prompt
// ─────────────────────────────────────────────────────────────
limpar();
checar(aprendizado.blocoLicoes() === "", "sem licao o bloco e vazio, nao um cabecalho solto");

aprendizado.registrar({
  nivel: "licao",
  texto: "gerei listagem quando pediram ficha, use o gerador de ficha para documento de um registro",
});
const bloco = aprendizado.blocoLicoes();
checar(bloco.includes("gerei listagem quando pediram ficha"), "o bloco traz a licao");
checar(!bloco.includes("—"), "o bloco nao usa travessao, que o modelo imitaria na resposta");
checar(/Licoes de conversas anteriores/.test(bloco), "o bloco se identifica para o modelo");

// ─────────────────────────────────────────────────────────────
// 6. Fronteira resolvida vira acerto
// ─────────────────────────────────────────────────────────────
limpar();
aprendizado.registrar({ nivel: "fronteira", texto: "nao sei gerar relatorio composto com dois subreports aninhados" });
r = aprendizado.resolverFronteira("nao sei gerar relatorio composto com dois subreports aninhados");
checar(r.acao === "nova", "resolver a fronteira grava o acerto");
checar(aprendizado.info().fronteira.linhas === 0, "a linha sai da fronteira");
checar(aprendizado.info().acerto.linhas === 1, "e entra em acertos");
r = aprendizado.resolverFronteira("algo que nunca esteve registrado na fronteira deste sistema");
checar(r.acao === "ignorada", "resolver o que nao estava na fronteira e recusado");

// ─────────────────────────────────────────────────────────────
// 7. Arquivo corrompido ou nao hidratado
// ─────────────────────────────────────────────────────────────
limpar();
fs.writeFileSync(path.join(DIR, "licoes.local.md"), "a\u0000b");
checar(aprendizado.info().licao.linhas === 0, "arquivo com byte NUL e tratado como vazio");
fs.writeFileSync(path.join(DIR, "licoes.local.md"), "   \n\n  ");
checar(aprendizado.info().licao.linhas === 0, "arquivo em branco e tratado como vazio");
fs.writeFileSync(path.join(DIR, "licoes.local.md"), "# Licoes\n\ntexto solto sem formato de linha\n");
checar(aprendizado.info().licao.linhas === 0, "linha fora do formato e ignorada, sem quebrar");

// ─────────────────────────────────────────────────────────────
// 8. Parser do JSON do modelo (agent.parsearAprendizado)
// ─────────────────────────────────────────────────────────────
const { parsearAprendizado } = require("../agent");

checar(parsearAprendizado("[]").length === 0, "array vazio e o caso comum e valido");
checar(parsearAprendizado("nao aprendi nada").length === 0, "resposta sem JSON vira vazio");
checar(parsearAprendizado('{"nivel":"licao"}').length === 0, "objeto solto nao e aceito");
checar(
  parsearAprendizado('Claro! [{"nivel":"licao","texto":"gerei listagem quando pediram ficha de registro"}] pronto')
    .length === 1,
  "acha o array no meio da prosa do modelo"
);
checar(
  parsearAprendizado('[{"nivel":"xpto","texto":"texto suficientemente longo para passar"}]').length === 0,
  "nivel desconhecido e descartado"
);
checar(parsearAprendizado('[{"nivel":"licao","texto":"curto"}]').length === 0, "texto curto e descartado");
checar(
  parsearAprendizado(
    JSON.stringify(Array.from({ length: 9 }, (_, i) => ({ nivel: "licao", texto: `licao ${i} com texto longo o bastante` })))
  ).length === 3,
  "teto de 3 aprendizados por troca"
);
checar(
  parsearAprendizado('[{"nivel":" LICAO ","texto":"nivel com caixa e espaco deve normalizar"}]').length === 1,
  "normaliza caixa e espaco do nivel"
);

// `reincideDe` chega do modelo como numero, string ou 0. Todos os tres casos
// tem de sair normalizados, porque um indice errado aponta para outra licao.
checar(
  parsearAprendizado('[{"nivel":"licao","texto":"texto longo o bastante aqui","reincideDe":2}]')[0].reincideDe === 2,
  "reincideDe numerico passa"
);
checar(
  parsearAprendizado('[{"nivel":"licao","texto":"texto longo o bastante aqui","reincideDe":"3"}]')[0].reincideDe === 3,
  "reincideDe em string e convertido"
);
checar(
  parsearAprendizado('[{"nivel":"licao","texto":"texto longo o bastante aqui","reincideDe":0}]')[0].reincideDe === null,
  "reincideDe 0 vira null (nenhuma), nao a primeira"
);
checar(
  parsearAprendizado('[{"nivel":"licao","texto":"texto longo o bastante aqui"}]')[0].reincideDe === null,
  "reincideDe ausente vira null"
);
checar(
  parsearAprendizado('[{"nivel":"licao","texto":"texto longo o bastante aqui","reincideDe":"abc"}]')[0].reincideDe === null,
  "reincideDe nao numerico vira null"
);

// ─────────────────────────────────────────────────────────────
fs.rmSync(DIR, { recursive: true, force: true });

console.log(`\nRESULTADO: ${ok} ok, ${falhas} falha(s)`);
process.exit(falhas === 0 ? 0 : 1);
