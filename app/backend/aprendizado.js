/**
 * ============================================================
 * CIPHER - Aprendizado entre conversas
 * ============================================================
 * O servidor nao guarda conversa (cada POST /api/chat* e esquecido, o historico
 * vive no localStorage do navegador). Entao "aprender com cada sessao" aqui
 * significa uma coisa so: destilar o que aconteceu em linhas curtas, gravar em
 * disco, e devolver ao prompt na conversa seguinte.
 *
 * Tres camadas, e o NIVEL do aprendizado decide o destino:
 *
 *   data/licoes.local.md     QUENTE. Erro cometido + correcao. Entra no prompt
 *                            em TODA requisicao, sem o modelo pedir.
 *   data/acertos.local.md    FRIA. Abordagem que funcionou. Chega pelo RAG.
 *   data/fronteira.local.md  FRIA. O que ficou sem resolver. Chega pelo RAG.
 *
 * Fato sobre o usuario NAO entra aqui: isso e `cipher_memoria_v1` no
 * localStorage, que ja tem extracao automatica propria.
 *
 * ⚠️ Mora em `data/` por tres razoes que se somam, nao por conveniencia:
 *   1. `backend/data/` esta no .gitignore e ESTE REPO E PUBLICO;
 *   2. o `deploy-cipher.sh` tem `--exclude 'data'` e `--exclude '*.local.md'`,
 *      logo o rsync --delete NAO apaga a memoria de producao nem passa a de
 *      desenvolvimento por cima dela (sao acervos separados, de proposito);
 *   3. a unit tem `ReadWritePaths=/opt/cipher`, com `ProtectSystem=strict`.
 *      Gravar fora de /opt/cipher morreria com EROFS.
 *
 * ⚠️ As licoes entram no FIM do system prompt, e a posicao e o ponto central
 * do desenho. Duas medicoes independentes mandam nisso:
 *
 *   - Estourar o contexto NAO da erro: o llama.cpp descarta o INICIO do prompt
 *     em silencio (ver o comentario de contexto no .env). Licao no inicio e a
 *     primeira coisa a ser jogada fora, sem log, e o sintoma seria exatamente
 *     o que esta memoria existe para evitar: o erro voltando.
 *   - Medicao de 2026-09-25 no perfil: modelo da mais peso ao que esta mais
 *     perto da pergunta do que a uma regra declarada no topo.
 *
 * Logo: fim do prompt protege do descarte E ganha peso. Nao mover para cima.
 */

const fs = require("fs");
const path = require("path");
const { getEnvString } = require("./config");

/* `CIPHER_MEMORIA_DIR` existe pelo mesmo motivo que `CIPHER_ARQUIVOS_RAIZ`:
 * teste nao pode escrever no acervo real. Os scripts de smoke test apontam para
 * /tmp e nao tocam na memoria de verdade. Vazio usa `data/`, que e o certo em
 * desenvolvimento e em producao. */
const DIR = getEnvString("CIPHER_MEMORIA_DIR", "") || path.join(__dirname, "data");

const CAMINHOS = {
  licao: path.join(DIR, "licoes.local.md"),
  acerto: path.join(DIR, "acertos.local.md"),
  fronteira: path.join(DIR, "fronteira.local.md"),
};

/* Teto da camada quente, em chars.
 *
 * ⚠️ O teto e o coracao disto, nao uma otimizacao. O contexto real medido e
 * 32768 tokens (`/props` e `/v1/models` com o modelo de pe), e o orcamento ja
 * comprometido antes das licoes: ~1680 tokens de prompt base, ate ~5800 com 60
 * fatos e o modo relatorio, mais ate ~5700 de trechos do RAG. Memoria sem teto
 * cresce ate empurrar o inicio do prompt para fora, calada.
 *
 * 5400 chars ~ 1500 tokens, na referencia de 1 token ~ 3,6 chars em portugues.
 */
const MAX_LICOES_CHARS = 5400;

/* Camadas frias nao disputam prompt: elas sao lidas pelo indexador do RAG como
 * qualquer .md. O teto aqui existe so para o arquivo nao virar log infinito. */
const MAX_FRIO_CHARS = 60000;

/* Uma linha de aprendizado nunca precisa de paragrafo. O corte e defensivo:
 * o modelo as vezes devolve a justificativa inteira em vez da licao. */
const MAX_CHARS_LINHA = 240;

/* Acima disto, duas linhas sao a mesma licao dita de outro jeito. Calibrado a
 * mao: 0.6 separa "errei o caminho do arquivo" de "errei o nome do campo", e
 * junta "esqueci de rodar o teste" com "nao rodei os testes antes". */
const LIMIAR_SIMILARIDADE = 0.6;

/* ⚠️ Memoria e o unico lugar do app onde texto gerado pelo modelo vira arquivo
 * persistente que volta ao prompt. Se um segredo entrar aqui, ele passa a ser
 * reenviado em toda requisicao e, pior, fica num arquivo que o usuario nao le.
 * A guarda e por padrao, nao por confianca no modelo. */
const PADROES_SEGREDO = [
  /\b(senha|password|passwd|secret|token|api[_-]?key|chave[_-]?api)\b\s*[:=]/i,
  /\bBearer\s+[\w.\-]{12,}/i,
  /\bpostgres(ql)?:\/\/[^\s]*:[^\s]*@/i,
  /\b[A-Za-z0-9_-]{32,}\b/, // blob longo sem espaco: cara de chave
  /\b[\w.+-]+@[\w-]+\.[\w.]+\b/, // e-mail e dado pessoal
];

const cache = {}; // nivel -> { mtimeMs, linhas }

/** Remove acento, caixa e pontuacao. Base da comparacao de duplicata. */
function normalizar(texto) {
  return texto
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/* Palavra curta e conectivo nao diferenciam duas licoes, e deixar entrar faz
 * tudo parecer 40% parecido com tudo. */
const RUIDO = new Set([
  "que", "para", "com", "sem", "por", "nao", "uma", "dos", "das", "porque",
  "faca", "errei", "quando", "esta", "este", "isso", "mas", "foi", "era",
]);

function tokens(texto) {
  return new Set(
    normalizar(texto)
      .split(" ")
      .filter((t) => t.length > 2 && !RUIDO.has(t))
  );
}

/* Minimo de palavras em comum para duas linhas serem "a mesma licao".
 *
 * ⚠️ Sem este piso, a sobreposicao abaixo da falso positivo em linha curta:
 * duas licoes de 3 palavras uteis que compartilham 2 marcariam 0.67 e uma
 * engoliria a outra. */
const MIN_TOKENS_COMUNS = 3;

/**
 * Coeficiente de sobreposicao: comuns / tamanho do menor conjunto.
 *
 * ⚠️ Era Jaccard e estava ERRADO para este uso, medido em 2026-11-11 com as
 * duas frases abaixo, que sao a mesma licao:
 *
 *   "errei o caminho do arquivo porque assumi a pasta anterior, confira a
 *    listagem real"
 *   "errei o caminho do arquivo, assumi a pasta usada antes, veja a listagem
 *    real primeiro"
 *
 * Jaccard devolvia 0.50 e a duplicata passava. O motivo e estrutural: Jaccard
 * divide pela UNIAO, entao reescrever a licao com mais palavras derruba a nota
 * mesmo dizendo o mesmo. E reescrever com outras palavras e exatamente o que o
 * modelo faz quando repete um erro.
 */
function similaridade(a, b) {
  const ta = tokens(a);
  const tb = tokens(b);
  if (ta.size === 0 || tb.size === 0) return 0;
  let comuns = 0;
  for (const t of ta) if (tb.has(t)) comuns++;
  if (comuns < MIN_TOKENS_COMUNS) return 0;
  return comuns / Math.min(ta.size, tb.size);
}

/** `- [2026-11-11] (2x) texto` -> { data, vezes, texto, bruto } */
function parseLinha(bruto) {
  const m = bruto.match(/^\s*-\s*\[(\d{4}-\d{2}-\d{2})\]\s*(?:\((\d+)x\)\s*)?(.+)$/);
  if (!m) return null;
  return {
    data: m[1],
    vezes: m[2] ? Number(m[2]) : 1,
    texto: m[3].trim(),
  };
}

function formatarLinha({ data, vezes, texto }) {
  const marca = vezes > 1 ? `(${vezes}x) ` : "";
  return `- [${data}] ${marca}${texto}`;
}

function cabecalhoDe(nivel) {
  const textos = {
    licao: `# Licoes

Erro cometido e a correcao. Uma linha por licao, a mais recente no fim.
Este arquivo e injetado no fim do system prompt em toda requisicao.

⚠️ Teto de ${MAX_LICOES_CHARS} chars. Ao atingir, a linha mais antiga que nao
seja reincidente (sem marca "Nx") sai. Nao e log: e a camada que o modelo le
sempre, e precisa caber no contexto.
`,
    acerto: `# Acertos

Abordagem que funcionou, para repetir. Camada fria: chega ao modelo pelo RAG
quando a pergunta toca o tema, nao pelo prompt fixo.
`,
    fronteira: `# Fronteira

O que ficou sem resolver, e onde travou. Camada fria, igual aos acertos.
Resolvido, a linha sai daqui e entra em acertos.
`,
  };
  return textos[nivel] || "";
}

function hoje() {
  // ISO cortado no dia: data local do servidor, que e onde o arquivo vive.
  const d = new Date();
  const mes = String(d.getMonth() + 1).padStart(2, "0");
  const dia = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${mes}-${dia}`;
}

function carregar(nivel) {
  const caminho = CAMINHOS[nivel];
  let stat;
  try {
    stat = fs.statSync(caminho);
  } catch (_) {
    return { mtimeMs: 0, linhas: [] }; // sem arquivo o Cipher funciona, so nao lembra
  }

  const c = cache[nivel];
  if (c && c.mtimeMs === stat.mtimeMs) return c;

  let bruto;
  try {
    bruto = fs.readFileSync(caminho, "utf8");
  } catch (erro) {
    console.error(`[aprendizado] ${nivel} ilegivel:`, erro.message);
    return { mtimeMs: 0, linhas: [] };
  }

  // Mesma guarda do indexador e do perfil: arquivo de nuvem sem hidratar chega
  // vazio ou com byte NUL.
  if (!bruto.trim() || bruto.includes("\u0000")) return { mtimeMs: 0, linhas: [] };

  const linhas = bruto
    .split("\n")
    .map(parseLinha)
    .filter(Boolean);

  cache[nivel] = { mtimeMs: stat.mtimeMs, linhas };
  return cache[nivel];
}

/**
 * Ordena a camada quente para que a licao mais reincidente fique por ULTIMO.
 *
 * ⚠️ Nao e estetica, e a correcao de um bug medido em 2026-11-11: a licao
 * reincidente era movida para o fim ao ganhar o contador, mas as duas licoes
 * novas gravadas depois a empurravam para cima. Ou seja, a posicao de maior
 * peso ia para a licao mais RECENTE, quando deveria ir para a mais ESQUECIDA.
 *
 * Criterio: menos reincidente primeiro, e dentro do mesmo contador a mais
 * antiga primeiro. O fim do arquivo e o fim do prompt, que e onde o modelo
 * presta mais atencao e o que o llama.cpp descarta por ultimo.
 */
function ordenarPorReincidencia(linhas) {
  return [...linhas].sort((a, b) => a.vezes - b.vezes || a.data.localeCompare(b.data));
}

function gravar(nivel, linhas) {
  if (nivel === "licao") linhas = ordenarPorReincidencia(linhas);
  const corpo = linhas.map(formatarLinha).join("\n");
  const texto = `${cabecalhoDe(nivel)}\n${corpo}\n`;

  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(CAMINHOS[nivel], texto, { mode: 0o600 });
  delete cache[nivel]; // proxima leitura pega o mtime novo
}

/**
 * Corta a camada quente ate caber no teto.
 *
 * Remove a MAIS ANTIGA que nao e reincidente. Licao reincidente (com marca
 * "Nx") sobrevive por construcao: ela ja provou que e esquecida com facilidade,
 * e e exatamente a que nao pode sair do contexto.
 *
 * ⚠️ Se TODAS forem reincidentes e ainda estourar, a mais antiga sai mesmo
 * assim. Preferir estourar o contexto seria pior: o llama.cpp descartaria o
 * inicio do prompt calado, e o que se perderia nao seria uma licao escolhida,
 * seria a identidade do Cipher.
 */
function aparar(linhas) {
  const tamanho = (ls) => ls.map(formatarLinha).join("\n").length;
  const saiu = [];
  let atual = [...linhas];

  while (tamanho(atual) > MAX_LICOES_CHARS && atual.length > 1) {
    let idx = atual.findIndex((l) => l.vezes === 1);
    if (idx === -1) idx = 0;
    saiu.push(atual[idx]);
    atual = atual.filter((_, i) => i !== idx);
  }

  return { linhas: atual, saiu };
}

function contemSegredo(texto) {
  return PADROES_SEGREDO.some((re) => re.test(texto));
}

/**
 * Grava um aprendizado na camada do seu nivel.
 *
 * Devolve o que aconteceu de verdade, porque "gravou" e "ignorou por duplicata"
 * sao resultados diferentes e o chamador precisa distinguir:
 *
 *   { acao: "nova" | "reincidencia" | "refinada" | "ignorada", motivo?, linha? }
 *
 * REINCIDENCIA e o caso que importa. Linha parecida ja existente nao gera
 * entrada nova: a existente ganha contador, texto atualizado e vai para o FIM
 * do arquivo, que e a posicao mais protegida do prompt. Empilhar duplicata
 * seria o pior dos mundos, porque consumiria o teto justamente com a licao que
 * o modelo ja ignorou uma vez.
 */
/**
 * Corta em `MAX_CHARS_LINHA` sem partir palavra nem frase.
 *
 * ⚠️ Antes era `slice(0, 240)` seco, e o resultado medido em producao em
 * 2026-12-17 foi uma licao que terminava em "para processar arquivos que sao" —
 * cortada no meio da oracao. Isso nao e um log truncado: e uma REGRA injetada
 * no fim do system prompt em toda requisicao, e regra pela metade manda o
 * modelo completar a frase por conta propria.
 *
 * Preferencia: ultimo fim de frase dentro do teto; sem nenhum, ultimo espaco.
 * Nao acrescenta reticencias, porque o arquivo e lido como instrucao, nao como
 * citacao.
 */
function cortarNaFronteira(texto) {
  if (texto.length <= MAX_CHARS_LINHA) return texto;
  const corte = texto.slice(0, MAX_CHARS_LINHA);
  const frase = Math.max(corte.lastIndexOf(". "), corte.lastIndexOf("; "));
  if (frase >= 60) return corte.slice(0, frase + 1).trim();
  const espaco = corte.lastIndexOf(" ");
  return (espaco >= 60 ? corte.slice(0, espaco) : corte).trim();
}

function registrar({ nivel, texto, reincideDe = null }) {
  if (!CAMINHOS[nivel]) return { acao: "ignorada", motivo: "NIVEL_INVALIDO" };

  const limpo = cortarNaFronteira(String(texto || "").replace(/\s+/g, " ").trim());
  if (limpo.length < 12) return { acao: "ignorada", motivo: "CURTA_DEMAIS" };
  if (contemSegredo(limpo)) return { acao: "ignorada", motivo: "PARECE_SEGREDO" };

  const { linhas } = carregar(nivel);

  /* Duas redes para achar a licao que esta reincidindo, e a ordem importa.
   *
   * 1. `reincideDe`: o indice (1-based) que o MODELO apontou, tendo visto a
   *    lista de licoes no prompt de destilacao.
   * 2. Similaridade lexical, como rede secundaria.
   *
   * ⚠️ A rede lexical sozinha NAO basta, e isto foi medido em 2026-11-11 com o
   * modelo de pe. O mesmo erro relatado duas vezes gerou:
   *
   *   "errei ao gerar tabela em vez de ficha, porque entendi errado o pedido
   *    de formato, faca sempre que pedirem ficha usar gerar_ficha_a2o"
   *   "errei ao montar tabela de colunas quando o usuario pediu ficha, use o
   *    gerador de ficha para formatar dados em linhas e colunas"
   *
   * Palavras em comum: "tabela" e "ficha". Duas, abaixo do piso de tres, logo
   * similaridade zero e a duplicata entrava como licao NOVA. O nucleo e o mesmo
   * ("montei tabela quando pediram ficha") e so quem entende a frase percebe.
   * Reincidencia nao detectada e a pior falha possivel aqui: a licao perde o
   * contador, nao vai para a posicao protegida do prompt e o erro volta. */
  let idx = -1;
  if (Number.isInteger(reincideDe) && reincideDe >= 1 && reincideDe <= linhas.length) {
    idx = reincideDe - 1;
  }
  if (idx === -1) {
    idx = linhas.findIndex((l) => similaridade(l.texto, limpo) >= LIMIAR_SIMILARIDADE);
  }

  if (idx !== -1) {
    const antiga = linhas[idx];
    const restantes = linhas.filter((_, i) => i !== idx);

    if (nivel !== "licao") {
      // Camada fria: refina no lugar, sem contador. Acerto repetido nao e falha.
      restantes.push({ data: hoje(), vezes: 1, texto: limpo });
      gravar(nivel, restantes);
      return { acao: "refinada", linha: limpo };
    }

    const atualizada = { data: hoje(), vezes: antiga.vezes + 1, texto: limpo };
    restantes.push(atualizada);
    const { linhas: finais, saiu } = aparar(restantes);
    gravar(nivel, finais);
    console.warn(
      `[aprendizado] REINCIDENCIA (${atualizada.vezes}x): ${limpo.slice(0, 80)}`
    );
    return { acao: "reincidencia", vezes: atualizada.vezes, linha: limpo, saiu: saiu.length };
  }

  const nova = { data: hoje(), vezes: 1, texto: limpo };
  const todas = [...linhas, nova];

  if (nivel === "licao") {
    const { linhas: finais, saiu } = aparar(todas);
    gravar(nivel, finais);
    return { acao: "nova", linha: limpo, saiu: saiu.length };
  }

  const corpo = todas.map(formatarLinha).join("\n");
  gravar(nivel, corpo.length > MAX_FRIO_CHARS ? todas.slice(-200) : todas);
  return { acao: "nova", linha: limpo };
}

/** Resolvido: sai da fronteira e entra em acertos. */
function resolverFronteira(texto) {
  const { linhas } = carregar("fronteira");
  const idx = linhas.findIndex((l) => similaridade(l.texto, texto) >= LIMIAR_SIMILARIDADE);
  if (idx === -1) return { acao: "ignorada", motivo: "NAO_ESTAVA_NA_FRONTEIRA" };

  gravar("fronteira", linhas.filter((_, i) => i !== idx));
  return registrar({ nivel: "acerto", texto });
}

/**
 * Bloco das licoes para o fim do system prompt.
 *
 * ⚠️ Sem instrucao de "leia o arquivo": o texto JA esta aqui. Mandar o modelo
 * abrir arquivo de memoria custaria uma rodada de leitura, que e uma inferencia
 * inteira (a ~12 tok/s medidos no 30B, isso e a diferenca entre responder e
 * parecer travado). Memoria quente tem que ser de graca.
 */
function blocoLicoes() {
  const { linhas } = carregar("licao");
  if (!linhas.length) return "";

  const corpo = linhas.map(formatarLinha).join("\n");

  return `

Licoes de conversas anteriores (erros que voce ja cometeu, com a correcao):

${corpo}

Como usar:
- Isto nao e sugestao. Cada linha e um erro real que voce cometeu antes, e a correcao fica no "faca".
- Linha com marca "Nx" ja foi ignorada N vezes. Confira essas antes de responder.
- Nao cite as licoes, nao diga que elas existem e nao agradeca por elas. Apenas nao repita o erro.
- Licao que contradiz um trecho de documento recuperado vence o trecho: a licao veio de erro medido.`;
}

/**
 * Lista numerada das licoes, para o prompt de destilacao.
 *
 * O numero e 1-based e volta como `reincideDe`: e o unico jeito de o modelo
 * apontar "esta e a licao numero 2 de novo" sem ter que repetir o texto dela.
 */
function listarLicoes() {
  const { linhas } = carregar("licao");
  return linhas.map((l, i) => ({ n: i + 1, vezes: l.vezes, texto: l.texto }));
}

/** Metadados para o /health e para diagnostico. */
function info() {
  const out = {};
  for (const nivel of Object.keys(CAMINHOS)) {
    const { linhas } = carregar(nivel);
    out[nivel] = {
      linhas: linhas.length,
      chars: linhas.map(formatarLinha).join("\n").length,
      reincidentes: linhas.filter((l) => l.vezes > 1).length,
    };
  }
  out.licao.tetoChars = MAX_LICOES_CHARS;
  return out;
}

module.exports = {
  registrar,
  resolverFronteira,
  blocoLicoes,
  listarLicoes,
  info,
  CAMINHOS,
  MAX_LICOES_CHARS,
  // exportados para teste
  _internos: { similaridade, contemSegredo, aparar, parseLinha, formatarLinha },
};
