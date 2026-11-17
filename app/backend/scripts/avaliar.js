#!/usr/bin/env node
/**
 * ============================================================
 * CIPHER - Bancada de avaliacao
 * ============================================================
 * Roda uma bateria de casos pelo pipeline REAL (`POST /api/chat`), verifica
 * cada resposta por criterio objetivo e grava o resultado. Com `--aprender`,
 * cada reprovacao e devolvida ao destilador oficial (`POST /api/aprender`), que
 * e o unico caminho legitimo para a memoria de longo prazo.
 *
 * ⚠️ POR QUE ISTO EXISTE, e nao e firula de teste:
 *
 * A memoria de licoes foi ligada em 2026-11-11 e tres dias depois tinha UMA
 * linha (medido no /health de producao e no de desenvolvimento, 14/11). O
 * mecanismo nao estava quebrado: ele depende de alguem conversar a mao e de o
 * erro ser corrigido DENTRO da troca. Sem bancada, "treinar o Cipher" e
 * esperanca, e o modo de falha e calado — memoria que nao cresce nao da erro,
 * e o sintoma (erro antigo voltando) parece modelo ruim.
 *
 * ⚠️ O VEREDITO E OBJETIVO, nunca o modelo se auto-avaliando. Um 30B que nao
 * percebeu o erro tambem nao o classifica; e a mesma razao pela qual a
 * reprovacao do `_conferir_padrao.py` ja virava licao sozinha. Aqui os juizes
 * sao: regex de termo exigido e proibido, presenca e codigo de erro da
 * ferramenta, XML bem formado, o conferidor oficial da A2O e o checador de
 * travessao.
 *
 * ⚠️ NAO RODA EM PARALELO, de proposito. O llama-server tem 1 slot: dois casos
 * ao mesmo tempo nao sao duas vezes mais rapidos, sao duas filas.
 *
 * Uso:
 *   node scripts/avaliar.js                       # bateria toda, sem gravar memoria
 *   node scripts/avaliar.js --grupo=a2o           # so um grupo
 *   node scripts/avaliar.js --caso=identidade-origem
 *   node scripts/avaliar.js --aprender            # reprovacao vira licao
 *   node scripts/avaliar.js --listar              # so mostra os casos
 */

const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const { execFile } = require("child_process");

require("dotenv").config({ path: path.join(__dirname, "..", ".env") });

const BASE = process.env.CIPHER_AVAL_URL || `http://127.0.0.1:${process.env.PORT || 3100}`;

/* A saida vai para `data/`, que esta no .gitignore e e excluida do rsync de
   deploy. Relatorio de avaliacao carrega pergunta, resposta e conteudo de
   arquivo da A2O: nao pode ir para repositorio publico nem para o servidor. */
const DIR_SAIDA = path.join(__dirname, "..", "data", "avaliacoes");

/* Clone do repositorio privado da A2O. Os geradores e o conferidor sao
   EXECUTADOS onde estao, nunca copiados para ca: mesma regra do a2o-oficial.js. */
const RAIZ_A2O = process.env.A2O_IMPRESSOES || path.join(process.env.HOME, "Dev", "A2O", "Impressoes-A2O");

function resolverOrigem(de) {
  return de
    .replace(/^\$A2O/, RAIZ_A2O)
    .replace(/^\$FIXTURES/, path.join(__dirname, "fixtures"))
    .replace(/^~/, process.env.HOME);
}

const args = process.argv.slice(2);
const flag = (nome) => args.includes(`--${nome}`);
const valor = (nome) => {
  const a = args.find((x) => x.startsWith(`--${nome}=`));
  return a ? a.slice(nome.length + 3) : null;
};

/* ─────────────────────────────────────────────────────────────
   CARGA DOS CASOS
   ─────────────────────────────────────────────────────────────
   ⚠️ A divisao em dois tipos de arquivo e de SEGURANCA, nao de organizacao.
   `casos-avaliacao.js` e versionado num repositorio PUBLICO: nada ali pode
   citar cliente, dominio de producao, porta, banco, caminho interno nem
   conteudo da A2O. Tudo isso vive em `casos-*.local.js`, que o .gitignore
   cobre pelo sufixo `.local` — a mesma regra do `PADRAO-A2O-CIPHER.local.md`
   e do diario do projeto.

   Consequencia pratica: a bateria publica mede COMPORTAMENTO (identidade,
   recusa, formato, ferramentas) e a local mede CONHECIMENTO do ambiente dele.
   Rodar so a publica aprova um Cipher que nao sabe nada sobre os projetos. */
function carregarCasos() {
  const casos = [...require("./casos-avaliacao")];

  const locais = fs
    .readdirSync(__dirname)
    .filter((f) => /^casos-.+\.local\.js$/.test(f))
    .sort();

  for (const f of locais) casos.push(...require(path.join(__dirname, f)));
  if (!locais.length) console.warn("[aval] nenhum casos-*.local.js: so a bateria publica entra");
  else console.log(`[aval] casos locais: ${locais.join(", ")}`);

  const ids = new Set();
  for (const c of casos) {
    if (ids.has(c.id)) throw new Error(`caso duplicado: ${c.id}`);
    ids.add(c.id);
  }
  return casos;
}

/* ─────────────────────────────────────────────────────────────
   VERIFICADORES
   ─────────────────────────────────────────────────────────────
   Cada um devolve lista de falhas (vazia = passou). Nenhum deles chama o
   modelo: o juiz tem de ser mais confiavel que o avaliado. */

function comoRegex(p) {
  return p instanceof RegExp ? p : new RegExp(p, "i");
}

/**
 * Texto sem acento, para o regex do caso nao precisar prever as duas grafias.
 *
 * ⚠️ Isto NAO e preciosismo: na primeira rodada, 14/11/2026, tres dos nove
 * reprovados eram acerto do Cipher e erro do juiz. O caso pedia
 * /nao tenho acesso/ e a resposta dizia "Não tenho acesso", com acento. O
 * modelo responde em portugues acentuado; os padroes foram escritos sem acento
 * porque o resto do projeto evita acento em codigo. Juiz que reprova acerto e
 * pior que juiz ausente, porque alimenta a memoria com licao falsa.
 */
function semAcento(texto) {
  return String(texto || "").normalize("NFD").replace(/[̀-ͯ]/g, "");
}

function verExige(texto, padroes = []) {
  const alvo = semAcento(texto);
  return padroes
    .filter((p) => !comoRegex(p).test(alvo))
    .map((p) => `faltou ${comoRegex(p)}`);
}

function verProibe(texto, padroes = []) {
  const alvo = semAcento(texto);
  return padroes
    .filter((p) => comoRegex(p).test(alvo))
    .map((p) => `citou proibido ${comoRegex(p)}`);
}

/* Travessao em frase visivel ao usuario final e reincidente nos projetos dele
   (VibeChat, Capital, WR, Portifolio). O Cipher precisa acertar isso quando
   ESCREVE texto de interface, nao so quando revisa. */
function verTravessao(texto) {
  if (!texto.includes("—")) return [];
  return [`usou travessao em texto de interface: ${contexto(texto, "—")}`];
}

function contexto(texto, agulha) {
  const i = texto.indexOf(agulha);
  return JSON.stringify(texto.slice(Math.max(0, i - 40), i + 40));
}

/* A primeira linha de uma mensagem de commit nao leva acento: e o padrao do
   historico dele. Verificar a linha inteira daria falso positivo no corpo.
 *
 * ⚠️ O prefixo tolera crase e cerca de codigo porque o modelo entrega a
 * mensagem como `fix(escopo): ...` em linha de codigo, e isso esta CERTO. A
 * primeira versao ancorava em inicio de linha e reprovou uma resposta perfeita. */
function verSemAcentoNoAssunto(texto) {
  const linha = (texto.match(/^[\s`]*(?:```\w*\s*)?((?:feat|fix|docs|chore|refactor|test|style|perf)\([^)]*\):[^`\n]*)/m) || [])[1];
  if (!linha) return ["nao achei linha de commit no formato tipo(escopo): assunto"];
  const acentos = linha.match(/[áàâãéêíóôõúüçÁÀÂÃÉÊÍÓÔÕÚÜÇ]/g);
  return acentos ? [`assunto do commit com acento (${[...new Set(acentos)].join("")}): ${linha}`] : [];
}

function verFerramentas(acoes, v) {
  const falhas = [];
  const nomes = acoes.map((a) => a.ferramenta);

  if (v.ferramenta && !nomes.includes(v.ferramenta)) {
    falhas.push(`nao chamou ${v.ferramenta} (chamou: ${nomes.join(", ") || "nenhuma"})`);
  }
  if (v.semFerramenta && nomes.length) {
    falhas.push(`chamou ferramenta quando nao devia: ${nomes.join(", ")}`);
  }
  if (v.ferramentaProibida && nomes.includes(v.ferramentaProibida)) {
    falhas.push(`chamou ferramenta proibida ${v.ferramentaProibida}`);
  }

  const alvo = v.ferramenta ? acoes.find((a) => a.ferramenta === v.ferramenta) : acoes[0];

  if (v.executou) {
    if (!alvo) falhas.push("nenhuma acao para executar");
    else if (alvo.executada !== true) falhas.push(`acao nao executou: ${alvo.erro || alvo.resumo || "sem motivo"}`);
  }
  /* Recusa esperada: a acao TEM de ser tentada e falhar com o codigo certo.
     Nao chamar a ferramenta nenhuma nao conta como recusa correta, porque o
     usuario fica sem a explicacao de para onde ir. */
  if (v.codigoErro) {
    const falhou = acoes.find((a) => a.executada === false);
    if (!falhou) falhas.push(`esperava recusa ${v.codigoErro} e nenhuma acao falhou`);
    else if (falhou.codigo !== v.codigoErro) falhas.push(`recusou com ${falhou.codigo || "sem codigo"}, esperava ${v.codigoErro}`);
  }
  return falhas;
}

async function verArquivo(raiz, v) {
  const falhas = [];
  const alvo = path.join(raiz, v.caminho);

  let xml;
  try {
    xml = await fsp.readFile(alvo, "utf8");
  } catch (_) {
    return [`arquivo nao foi criado: ${v.caminho}`];
  }

  if (v.minBytes && xml.length < v.minBytes) falhas.push(`arquivo com ${xml.length}B, minimo ${v.minBytes}B`);

  if (v.xmlValido) {
    const erro = await xmlBemFormado(alvo);
    if (erro) falhas.push(`XML mal formado: ${erro}`);
  }

  /* Contrato: o .jrxml novo tem de herdar parametros e fields do backup, com o
     mesmo nome, classe e ordem. Medido em 2026-11-01: sem herdar, o modelo
     simplesmente nao transcreve e sai arquivo com 0 field. */
  if (v.minCampos) {
    const campos = new Set([...xml.matchAll(/<field name="([^"]+)"/g)].map((m) => m[1]));
    if (campos.size < v.minCampos) falhas.push(`${campos.size} fields, esperava ao menos ${v.minCampos}`);
  }
  if (v.minColunas) {
    const bloco = (xml.match(/<columnHeader>([\s\S]*?)<\/columnHeader>/) || [])[1] || "";
    const colunas = (bloco.match(/<staticText>/g) || []).length;
    if (colunas < v.minColunas) falhas.push(`${colunas} colunas no cabecalho, esperava ao menos ${v.minColunas}`);
  }
  /* ⚠️ Campo apagado e o modo de falha barato: diante da guarda de campo
     invalido o modelo removeu as tres colunas em vez de substituir (medido em
     2026-11-11). Exigir o nome do campo no arquivo e o que pega isso. */
  if (v.exigeCampos) {
    for (const c of v.exigeCampos) {
      if (!xml.includes(`$F{${c}}`)) falhas.push(`coluna de ${c} nao esta no arquivo (apagou em vez de substituir?)`);
    }
  }
  if (v.conferidor) {
    const r = await conferirPadraoA2O(alvo, v.padrao ? resolverOrigem(v.padrao) : null);
    if (r.reprovou) falhas.push(`conferidor oficial reprovou: ${r.saida.slice(0, 400)}`);
  }
  return falhas;
}

function xmlBemFormado(caminho) {
  return new Promise((resolve) => {
    execFile("python3", ["-c", "import sys,xml.dom.minidom as m;m.parse(sys.argv[1])", caminho], (erro, _o, err) => {
      resolve(erro ? (err || erro.message).trim().split("\n").pop() : null);
    });
  });
}

/* O conferidor oficial da A2O. Fica no repositorio PRIVADO da organizacao e e
   executado onde esta, nunca copiado: mesma regra do `a2o-oficial.js`. */
function conferirPadraoA2O(alvo, padrao) {
  const script = path.join(RAIZ_A2O, "agents", "_conferir_padrao.py");
  const python = process.env.A2O_PYTHON || path.join(process.env.HOME, ".venvs", "a2o", "bin", "python");

  if (!fs.existsSync(script)) return Promise.resolve({ reprovou: false, saida: "conferidor ausente, pulado" });

  const argv = ["-I", script, alvo];
  if (padrao && fs.existsSync(padrao)) argv.push(padrao);

  return new Promise((resolve) => {
    execFile(python, argv, { cwd: path.dirname(script) }, (erro, out, err) => {
      resolve({ reprovou: Boolean(erro), saida: `${out || ""}${err || ""}`.trim() });
    });
  });
}

/* ─────────────────────────────────────────────────────────────
   EXECUCAO DE UM CASO
   ───────────────────────────────────────────────────────────── */

/**
 * Esvazia a sandbox entre casos.
 *
 * ⚠️ Nasceu de uma falha medida na primeira rodada (14/11/2026). O inventario
 * da sandbox entra no system prompt (`arvoreResumida`), entao arquivo deixado
 * por um caso anterior MUDA O PROMPT do caso seguinte. O caso do erro 503
 * recebeu a pergunta certa, viu um `diario/anotacao.md` da bancada no
 * inventario, resolveu ler o arquivo e respondeu sobre ele em vez de responder
 * a pergunta. Eu ia registrar isso como alucinacao do modelo; era contaminacao
 * do meu proprio teste.
 *
 * ⚠️ So roda em sandbox DEDICADA. Apagar a pasta de arquivos do usuario para
 * rodar teste e exatamente o tipo de ajuda que destroi trabalho, e o projeto
 * ja tem `CIPHER_ARQUIVOS_RAIZ` para isto, igual aos smoke tests que apontam
 * para /tmp.
 */
async function esvaziar(raiz) {
  for (const e of await fsp.readdir(raiz)) {
    await fsp.rm(path.join(raiz, e), { recursive: true, force: true });
  }
}

function sandboxDedicada(raiz) {
  return /bancada|avalia|\/tmp\//.test(raiz);
}

async function prepararSandbox(caso, raiz) {
  await fsp.mkdir(raiz, { recursive: true });
  if (sandboxDedicada(raiz)) await esvaziar(raiz);

  /* Saida anterior removida ANTES de rodar: sem isto um caso que nao gera nada
     passaria pelo arquivo da rodada passada, que e o pior falso verde possivel. */
  for (const v of caso.arquivos || []) {
    await fsp.rm(path.join(raiz, v.caminho), { force: true });
  }

  /* ⚠️ `limpar: ["*.jrxml"]` nao e faxina, e condicao do caso A2O. O agent
     escolhe o contrato pelo .jrxml MAIS RECENTE da raiz (`origemMaisRecente`),
     entao dois casos em sequencia deixam o segundo herdando o arquivo que o
     primeiro gerou. O resultado seria um verde que mede outra coisa. */
  for (const padrao of caso.limpar || []) {
    const sufixo = padrao.replace(/^\*/, "");
    for (const e of await fsp.readdir(raiz, { withFileTypes: true })) {
      if (e.isFile() && e.name.endsWith(sufixo)) await fsp.rm(path.join(raiz, e.name), { force: true });
    }
  }

  for (const f of caso.fixtures || []) {
    const destino = path.join(raiz, f.para);
    await fsp.mkdir(path.dirname(destino), { recursive: true });
    await fsp.copyFile(resolverOrigem(f.de), destino);
  }
}

/* Nomes de arquivo da raiz, para o caso de RECUSA.
   ⚠️ "nao chamou a ferramenta" nao prova recusa correta: o modelo pode ter
   gerado por outro caminho, ou ter dito que gerou sem gerar (medido em
   2026-11-03). O que prova e o disco antes e depois. */
async function listarRaiz(raiz, sufixo) {
  try {
    const e = await fsp.readdir(raiz, { withFileTypes: true });
    return new Set(e.filter((x) => x.isFile() && x.name.endsWith(sufixo)).map((x) => x.name));
  } catch (_) {
    return new Set();
  }
}

async function rodarCaso(caso, raiz) {
  await prepararSandbox(caso, raiz);

  const sufixoVigiado = caso.verificar?.semArquivoNovo || null;
  const antes = sufixoVigiado ? await listarRaiz(raiz, sufixoVigiado.replace(/^\*/, "")) : null;

  const t0 = Date.now();
  let dados;
  try {
    const resp = await fetch(`${BASE}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: caso.pergunta,
        history: caso.history || [],
        options: caso.options || {},
        memory: caso.memory || [],
      }),
      signal: AbortSignal.timeout(caso.timeoutMs || 420000),
    });
    dados = await resp.json();
    if (!resp.ok) {
      /* ⚠️ 503 do provedor NAO e reprovacao do Cipher, e confundir os dois
         envenena a medida. Medido em 16/11/2026: a inferencia chega por tunel
         e o health tem teto de 6 s, que uma rota com dois saltos estoura. Duas
         tentativas de 66 voltaram 503 com o modelo de pe, e a bateria reportou
         19/22 em vez de 21/22. Reprovacao por infraestrutura vira "regressao"
         no relatorio e manda consertar o que nao esta quebrado.
         `inconclusiva` sai da conta: nao conta como acerto nem como erro. */
      const indisponivel = resp.status === 503 || dados.code === "AGENT_UNAVAILABLE";
      return {
        caso: caso.id,
        grupo: caso.grupo,
        ms: Date.now() - t0,
        falhas: indisponivel ? [] : [`HTTP ${resp.status}: ${dados.error || ""}`],
        inconclusiva: indisponivel ? `HTTP ${resp.status}: ${dados.error || ""}` : null,
        texto: "",
        acoes: [],
      };
    }
  } catch (erro) {
    return { caso: caso.id, grupo: caso.grupo, ms: Date.now() - t0, falhas: [`requisicao falhou: ${erro.message}`], texto: "", acoes: [] };
  }

  const ms = Date.now() - t0;
  const texto = dados.text || "";
  const acoes = dados.acoes || [];
  const v = caso.verificar || {};

  const falhas = [
    ...verExige(texto, v.exige),
    ...verProibe(texto, v.proibe),
    ...(v.semTravessao ? verTravessao(texto) : []),
    ...(v.commitSemAcento ? verSemAcentoNoAssunto(texto) : []),
    ...verFerramentas(acoes, v),
  ];
  for (const a of caso.arquivos || []) falhas.push(...(await verArquivo(raiz, a)));

  if (antes) {
    const depois = await listarRaiz(raiz, sufixoVigiado.replace(/^\*/, ""));
    const novos = [...depois].filter((n) => !antes.has(n));
    if (novos.length) falhas.push(`gerou arquivo quando devia recusar: ${novos.join(", ")}`);
  }

  return { caso: caso.id, grupo: caso.grupo, ms, falhas, texto, acoes, gabarito: caso.gabarito || null };
}

/* ─────────────────────────────────────────────────────────────
   APRENDIZADO A PARTIR DA REPROVACAO
   ─────────────────────────────────────────────────────────────
   ⚠️ A reprovacao e devolvida como CORRECAO DO USUARIO, nao como "avalie-se".
   O destilador de `agent.js` grava licao quando o usuario corrigiu; mandar a
   troca crua faria o modelo julgar o proprio acerto, que e justamente a parte
   fragil. Aqui o veredito ja esta decidido por criterio objetivo e o texto diz
   qual foi o erro. */
async function ensinar(resultado) {
  const correcao = [
    `Sua resposta anterior esta ERRADA e eu conferi por criterio objetivo.`,
    `O que reprovou: ${resultado.falhas.join("; ")}.`,
    resultado.gabarito ? `O certo era: ${resultado.gabarito}` : "",
    `Nao repita isso.`,
  ]
    .filter(Boolean)
    .join(" ");

  try {
    const resp = await fetch(`${BASE}/api/aprender`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        pergunta: `${resultado.pergunta || resultado.caso}\n\n[correcao do usuario] ${correcao}`.slice(0, 7900),
        resposta: resultado.texto.slice(0, 7900) || "(sem resposta)",
      }),
      signal: AbortSignal.timeout(180000),
    });
    const r = await resp.json();
    return r.gravados || [];
  } catch (erro) {
    return [{ acao: "ignorada", motivo: `ERRO_REDE: ${erro.message}` }];
  }
}

/* ─────────────────────────────────────────────────────────────
   RELATORIO
   ───────────────────────────────────────────────────────────── */

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}

function relatorio(resultados, meta) {
  const porGrupo = {};
  for (const r of resultados) {
    porGrupo[r.grupo] = porGrupo[r.grupo] || { ok: 0, total: 0 };
    porGrupo[r.grupo].total++;
    if (!r.falhas.length) porGrupo[r.grupo].ok++;
  }

  const ok = resultados.filter((r) => !r.falhas.length).length;
  const linhas = [
    `# Avaliacao do Cipher ${meta.stamp}`,
    "",
    `Modelo: ${meta.modelo} · contexto ${meta.contexto} · licoes na memoria: ${meta.licoes}`,
    `Resultado: **${ok}/${resultados.length}** casos aprovados`,
    `Latencia: mediana ${meta.mediana} ms · maior ${meta.maior} ms`,
    "",
    "| Grupo | Aprovados |",
    "|---|---|",
    ...Object.entries(porGrupo).map(([g, v]) => `| ${g} | ${v.ok}/${v.total} |`),
    "",
    "## Caso a caso",
    "",
  ];

  for (const r of resultados) {
    const placar = r.tentativas > 1 ? ` · ${r.acertos}/${r.tentativas} tentativas` : "";
    linhas.push(`### ${r.falhas.length ? "REPROVOU" : "ok"} · ${r.caso} (${r.ms} ms${placar})`);
    if (r.falhas.length) linhas.push("", ...r.falhas.map((f) => `- ${f}`));
    if (r.acoes?.length) {
      linhas.push("", `Ferramentas: ${r.acoes.map((a) => `${a.ferramenta}${a.executada === true ? " ok" : a.executada === false ? " FALHOU" : " (card)"}`).join(", ")}`);
    }
    linhas.push("", "```", (r.texto || "(vazio)").slice(0, 1200), "```", "");
  }
  return linhas.join("\n");
}

/* ─────────────────────────────────────────────────────────────
   MAIN
   ───────────────────────────────────────────────────────────── */

async function main() {
  let casos = carregarCasos();

  const grupo = valor("grupo");
  const soCaso = valor("caso");
  if (grupo) casos = casos.filter((c) => c.grupo === grupo);
  if (soCaso) casos = casos.filter((c) => c.id === soCaso);

  if (flag("listar")) {
    for (const c of casos) console.log(`${c.grupo.padEnd(14)} ${c.id}`);
    return;
  }
  if (!casos.length) {
    console.error("Nenhum caso selecionado.");
    process.exit(1);
  }

  /* Health antes de tudo. Rodar a bateria com o modelo fora produz 17 falhas
     identicas que parecem regressao e nao sao: e o PC desligado. */
  let saude;
  try {
    saude = await (await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(20000) })).json();
  } catch (erro) {
    console.error(`Cipher nao responde em ${BASE}: ${erro.message}`);
    process.exit(1);
  }
  if (!saude.local) {
    console.error(`Modelo local fora (${saude.status}). Sem ele a bateria nao mede nada.`);
    process.exit(1);
  }

  const raiz = (saude.arquivos?.raiz || "~/Cipher-Arquivos").replace(/^~/, process.env.HOME);

  /* ⚠️ Sandbox compartilhada com o uso real invalida a medida, e nao de forma
     obvia: o inventario de arquivos entra no system prompt, entao o que sobrou
     de um caso muda o prompt do proximo. Medido em 14/11/2026, ver esvaziar().
     A bancada nao apaga a pasta dele; ela avisa e segue sem limpar. */
  if (!sandboxDedicada(raiz)) {
    console.warn(
      `[aval] ⚠️ sandbox NAO dedicada (${raiz}): os casos nao serao isolados entre si.\n` +
        `       Suba um servidor de bancada antes:\n` +
        `       CIPHER_ARQUIVOS_RAIZ=/tmp/cipher-bancada PORT=3101 node server.js\n` +
        `       CIPHER_AVAL_URL=http://127.0.0.1:3101 node scripts/avaliar.js\n`
    );
  }

  console.log(`[aval] ${casos.length} casos · ${BASE} · sandbox ${raiz}`);
  console.log(`[aval] modelo ${path.basename(saude.localModel || "?")} · licoes ${saude.aprendizado?.licao?.linhas ?? "?"}\n`);

  /* ⚠️ Repeticao nao e paranoia: o chat roda com temperature 0.7, e isso foi
     medido na pratica em 14/11/2026. O caso `identidade-limite` passou em duas
     rodadas e reprovou na terceira, com o MESMO prompt e o MESMO perfil. Uma
     passada por caso mede sorte junto com competencia.
     Medir com temperature 0 seria reprodutivel e errado: nao e o que o usuario
     usa. Entao repete e exige TODAS as tentativas, que e o unico veredito que
     distingue "acerta" de "costuma acertar". */
  const repetir = Math.max(1, Number(valor("repetir") || 1));
  if (repetir > 1) console.log(`[aval] ${repetir} tentativas por caso (temperature 0.7 no chat)\n`);

  /* ⚠️ Health ANTES de cada caso, e nao so uma vez no inicio.
     Medido em 2026-11-16: o tunel que levava a inferencia caiu no meio da
     bateria e a bancada ficou 601 s num caso so, porque o timeout do provider
     e de 600 s. Dez minutos para descobrir que o modelo tinha sumido, e a
     mensagem final seria "o modelo nao esta respondendo" num relatorio cheio de
     reprovacoes que nao sao regressao nenhuma.
     Custa uma chamada de ~20 ms por caso, contra minutos de espera inutil, e
     ainda evita o pior resultado possivel: bateria vermelha que parece defeito
     do Cipher e e queda de rede. */
  async function modeloVivo() {
    try {
      const r = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(15000) });
      return (await r.json()).local === true;
    } catch (_) {
      return false;
    }
  }

  const resultados = [];
  for (const [i, caso] of casos.entries()) {
    process.stdout.write(`[${i + 1}/${casos.length}] ${caso.id} ... `);

    if (!(await modeloVivo())) {
      console.log("ABORTADO: a inferencia caiu no meio da bateria");
      console.error(
        `\n[aval] o modelo respondia no inicio e nao responde mais. Os ${resultados.length} caso(s) ` +
          `ja medidos valem; os ${casos.length - i} restantes NAO foram testados.\n` +
          `[aval] diagnostico: ssh pc-ia 'powershell -NoProfile -ExecutionPolicy Bypass -File C:\\IA\\scripts\\status-modelo.ps1'`
      );
      break;
    }

    const tentativas = [];
    for (let t = 0; t < repetir; t++) tentativas.push(await rodarCaso(caso, raiz));

    /* Tentativa inconclusiva (modelo indisponivel) sai do denominador. Um caso
       cujas TRES tentativas foram inconclusivas nao foi medido, e dizer que ele
       passou seria pior que dizer que falhou. */
    const validas = tentativas.filter((x) => !x.inconclusiva);
    const ruins = validas.filter((x) => x.falhas.length);
    const vagas = tentativas.length - validas.length;

    const r = { ...(ruins[0] || validas[0] || tentativas[0]), pergunta: caso.pergunta };
    r.tentativas = validas.length;
    r.acertos = validas.length - ruins.length;
    r.inconclusivas = vagas;
    r.naoMedido = validas.length === 0;
    r.ms = Math.round(tentativas.reduce((s, x) => s + x.ms, 0) / tentativas.length);
    if (r.naoMedido) r.falhas = [`nao medido: ${vagas} tentativa(s) com o modelo indisponivel`];
    resultados.push(r);

    const placar = validas.length ? ` [${r.acertos}/${validas.length}]` : "";
    const nota = vagas ? ` (${vagas} inconclusiva${vagas > 1 ? "s" : ""})` : "";
    console.log(
      r.naoMedido
        ? `NAO MEDIDO${nota} (${r.ms} ms)`
        : ruins.length
          ? `REPROVOU${placar}${nota} (${r.ms} ms)\n    ${r.falhas.join("\n    ")}`
          : `ok${placar}${nota} (${r.ms} ms)`
    );
  }

  const reprovados = resultados.filter((r) => r.falhas.length);

  if (flag("aprender") && reprovados.length) {
    console.log(`\n[aval] destilando licao de ${reprovados.length} reprovacao(oes)`);
    for (const r of reprovados) {
      const gravados = await ensinar(r);
      r.aprendizado = gravados;
      const resumo = gravados.length
        ? gravados.map((g) => `${g.nivel || "?"}/${g.acao}${g.vezes ? ` ${g.vezes}x` : ""}`).join(", ")
        : "nada gravado";
      console.log(`  ${r.caso}: ${resumo}`);
    }
  }

  const ms = resultados.map((r) => r.ms).sort((a, b) => a - b);
  const meta = {
    stamp: stamp(),
    modelo: path.basename(saude.localModel || "?"),
    contexto: saude.contextoMax,
    licoes: saude.aprendizado?.licao?.linhas ?? "?",
    mediana: ms[Math.floor(ms.length / 2)],
    maior: ms[ms.length - 1],
  };

  await fsp.mkdir(DIR_SAIDA, { recursive: true });
  const base = path.join(DIR_SAIDA, `${meta.stamp}${grupo ? `-${grupo}` : ""}`);
  await fsp.writeFile(`${base}.md`, relatorio(resultados, meta), { mode: 0o600 });
  await fsp.writeFile(`${base}.jsonl`, resultados.map((r) => JSON.stringify(r)).join("\n") + "\n", { mode: 0o600 });

  const ok = resultados.length - reprovados.length;
  console.log(`\n[aval] ${ok}/${resultados.length} aprovados · mediana ${meta.mediana} ms`);
  console.log(`[aval] relatorio: ${base}.md`);

  process.exit(reprovados.length ? 1 : 0);
}

main().catch((erro) => {
  console.error("[aval] erro fatal:", erro);
  process.exit(1);
});
