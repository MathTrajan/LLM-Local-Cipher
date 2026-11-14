/**
 * ============================================================
 * CIPHER - Perfil (conhecimento que vale em toda conversa)
 * ============================================================
 * Fatos que o Cipher precisa saber sempre: quem e o usuario, o que ele faz,
 * como ele trabalha. Vale em qualquer modo, sem depender do RAG nem do
 * localStorage do navegador.
 *
 * Mora em data/perfil.local.md porque `backend/data/` esta no .gitignore e
 * ESTE REPO E PUBLICO. Perfil no agent.js iria para o GitHub; aqui, nao.
 *
 * Duas secoes, porque o contexto do 3B e de 4096 tokens:
 *
 *   # SEMPRE     entra em toda requisicao, inclusive no modo documentos
 *   # EXPANDIDO  entra so fora do modo documentos, onde ha folga de contexto
 *
 * Arquivo sem esses cabecalhos e tratado inteiro como SEMPRE.
 * Recarrega sozinho quando muda no disco (mtime), igual ao rag.js.
 */

/* ⚠️ O `data/perfil.local.md` ficou PARADO de 25/09 a 11/11/2026 e, nesse
   periodo, afirmava hospedagem em nuvem para quatro projetos que ja tinham
   migrado para o servidor domestico, e chamava este sistema pelo nome antigo.

   Isso nao e detalhe cosmetico: este bloco entra POR ULTIMO no system prompt,
   logo com o maior peso, e o modelo repete o que esta aqui com total
   confianca. Medido em 11/11, antes da correcao: perguntado como publicar, o
   modelo respondeu com dois comandos de provedores que nao sao mais usados.
   O RAG nem foi consultado; a mentira veio daqui.

   **Projeto que muda de hospedagem, de nome ou de porta exige editar o
   `data/perfil.local.md` junto.** A fonte de verdade e o `~/Dev/CLAUDE.md`.

   ⚠️ E NAO explique a correcao dentro do .md: comentario HTML NAO e filtrado
   por este parser e vaza inteiro para o prompt. Um aviso do tipo "antes dizia
   X" carrega o proprio X para dentro do contexto, que e o oposto do objetivo.
   Por isso esta nota mora aqui, no codigo, e nao la. */

const fs = require("fs");
const path = require("path");
const { getEnvNumber } = require("./config");

const PERFIL_PATH = path.join(__dirname, "data", "perfil.local.md");

/* Orcamento de contexto. SEMPRE disputa espaco com os trechos do RAG no modo
   documentos; por isso continua o mais apertado dos dois.
 *
 * ⚠️ Os valores antigos (1400 e 3000) foram calibrados para o 3B, que tinha
 * 4096 tokens de contexto. O modelo em uso desde 10/11/2026 tem 32768 medidos,
 * e o orcamento comprometido no pior caso (prompt base, 60 fatos, modo
 * relatorio, trechos do RAG e 5400 chars de licoes) nao passa de um terco
 * disso. Manter o teto do 3B custava conhecimento curado por nada, e foi o que
 * cortou a ultima regra do perfil em silencio.
 *
 * ⚠️ Perfil maior NAO e de graca: este bloco entra por ultimo, com o maior
 * peso, e perfil errado e repetido com confianca total. Espaco a mais cobra
 * curadoria a mais, nao despejo do CLAUDE.md inteiro aqui. */
const MAX_SEMPRE = getEnvNumber("CIPHER_PERFIL_SEMPRE_CHARS", 2400, { min: 200, max: 20000 });
const MAX_EXPANDIDO = getEnvNumber("CIPHER_PERFIL_EXPANDIDO_CHARS", 9000, { min: 200, max: 60000 });

let cache = null; // { mtimeMs, sempre, expandido }

/**
 * Corta no teto SEM partir linha, e AVISA o que ficou de fora.
 *
 * ⚠️ Era `.slice(0, MAX)` puro e isso produziu uma falha calada que a bancada
 * de avaliacao pegou em 2026-11-14: o EXPANDIDO tinha 3028 chars contra um teto
 * de 3000, e os 28 cortados eram o fim da ultima regra do arquivo. O modelo
 * recebia "Texto visivel ao usuario final dos sist" e nada mais — regra pela
 * metade, sem erro, sem log, com peso maximo no prompt.
 *
 * Duas mudancas, e as duas importam:
 *   1. corte em limite de LINHA, porque meia regra e pior que regra ausente:
 *      o modelo completa o sentido que falta;
 *   2. aviso no stderr com o que saiu, porque o sintoma de perfil truncado
 *      (o Cipher ignorando uma convencao) e indistinguivel de modelo ruim.
 */
function cortarEmLinha(texto, teto, rotulo) {
  if (texto.length <= teto) return texto;

  const linhas = texto.split("\n");
  const cabem = [];
  let total = 0;
  for (const linha of linhas) {
    if (total + linha.length + 1 > teto) break;
    cabem.push(linha);
    total += linha.length + 1;
  }

  const sobrou = linhas.slice(cabem.length).join("\n").trim();
  console.warn(
    `[perfil] ⚠️ ${rotulo} tem ${texto.length} chars e o teto e ${teto}: ` +
      `${linhas.length - cabem.length} linha(s) NAO chegam ao modelo.\n` +
      `[perfil]    fora do prompt: ${JSON.stringify(sobrou.slice(0, 200))}`
  );
  return cabem.join("\n").trim();
}

/** Divide pelos cabecalhos `# SEMPRE` / `# EXPANDIDO`. Sem eles, tudo e SEMPRE. */
function separarSecoes(bruto) {
  const linhas = bruto.split("\n");
  const secoes = { sempre: [], expandido: [] };
  let atual = "sempre";

  for (const linha of linhas) {
    const m = linha.match(/^#\s+(SEMPRE|EXPANDIDO)\s*$/i);
    if (m) {
      atual = m[1].toLowerCase();
      continue;
    }
    secoes[atual].push(linha);
  }

  return {
    sempre: cortarEmLinha(secoes.sempre.join("\n").trim(), MAX_SEMPRE, "SEMPRE"),
    expandido: cortarEmLinha(secoes.expandido.join("\n").trim(), MAX_EXPANDIDO, "EXPANDIDO"),
  };
}

function carregar() {
  let stat;
  try {
    stat = fs.statSync(PERFIL_PATH);
  } catch (_) {
    cache = null; // sem perfil o Cipher funciona, so nao sabe quem e o usuario
    return null;
  }

  if (cache && cache.mtimeMs === stat.mtimeMs) return cache;

  let bruto;
  try {
    bruto = fs.readFileSync(PERFIL_PATH, "utf8");
  } catch (erro) {
    console.error("[perfil] Ilegivel:", erro.message);
    cache = null;
    return null;
  }

  // Arquivo vindo de nuvem sem hidratar chega vazio ou com NUL: mesma guarda
  // do indexador de documentos.
  if (!bruto.trim() || bruto.includes("\u0000")) {
    cache = null;
    return null;
  }

  const { sempre, expandido } = separarSecoes(bruto);
  cache = { mtimeMs: stat.mtimeMs, sempre, expandido };
  console.log(
    `[perfil] Carregado: ${sempre.length} chars sempre + ${expandido.length} chars expandido`
  );
  return cache;
}

/**
 * Bloco pronto para o system prompt. `completo: false` (modo documentos) manda
 * so a secao SEMPRE, para nao roubar contexto dos trechos das notas.
 *
 * A regra de precedencia nao e enfeite: no teste de 2026-09-25 o RAG recuperou
 * uma nota antiga ("analista de dados na Colchoes Ind") e o modelo fundiu as
 * duas identidades numa so. Perfil manda mais que trecho recuperado.
 */
function bloco({ completo = true } = {}) {
  const p = carregar();
  if (!p || !p.sempre) return "";

  const corpo = completo && p.expandido ? `${p.sempre}\n\n${p.expandido}` : p.sempre;

  return `

Perfil do usuario (vale em toda conversa, independente do assunto):

${corpo}

Como usar o perfil:
- Trate isso como verdade atual sobre o usuario. Nao pergunte o que ja esta aqui.
- Se um trecho de documento recuperado contradisser o perfil, o perfil vence: documento pode estar desatualizado.
- Nao recite o perfil nem diga que ele existe. Use quando for relevante e siga.
- Pergunta sobre o perfil se responde direto pelo texto acima. Nao use ferramenta de arquivo para isso: os caminhos citados aqui sao referencia, nao pedido para listar nem ler nada.`;
}

/** Metadados para o /health e para diagnostico. */
function info() {
  const p = carregar();
  if (!p || !p.sempre) return { disponivel: false, caminho: PERFIL_PATH };
  return {
    disponivel: true,
    charsSempre: p.sempre.length,
    charsExpandido: p.expandido.length,
  };
}

module.exports = { bloco, info, PERFIL_PATH };
