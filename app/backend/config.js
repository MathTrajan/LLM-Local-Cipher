function getEnvString(name, fallback = "") {
  const value = process.env[name];
  if (typeof value !== "string") return fallback;
  return value.trim();
}

/**
 * Numero vindo do .env, com piso e teto.
 *
 * Existe porque os limites que o 3B impunha (trechos do RAG, rodadas de
 * leitura) viraram ajustaveis quando o modelo passou a ter 64k de contexto em
 * vez de 4096. Valor ausente ou invalido cai no fallback em silencio: errar o
 * .env nao pode derrubar o servidor.
 *
 * O teto nao e enfeite. Sem ele, um `MAX_RODADAS_LEITURA=999` digitado errado
 * vira laco de inferencia de horas, e o sintoma seria "o Cipher travou".
 */
function getEnvNumber(name, fallback, { min = 0, max = Infinity } = {}) {
  /* ⚠️ A string vazia tem de sair ANTES do Number(), e isto nao e detalhe:
     `Number("")` e 0, nao NaN. A versao anterior testava so `Number.isFinite`,
     entao variavel AUSENTE virava 0 e o 0 era puxado para `min` — o fallback
     nunca era usado em nenhuma chamada com `min` maior que zero.
     Medido em 2026-11-14: `getEnvNumber("RAG_TOP_K", 4, {min:1})` sem a var no
     ambiente devolvia 1, nao 4, e `MAX_RODADAS_LEITURA` tinha fallback 1 com
     min 1, o que escondeu o defeito por casar com o valor certo por acidente.
     Falha calada classica: nada quebra, o sistema so funciona pior. */
  const bruto = getEnvString(name, "");
  if (bruto === "") return fallback;

  const n = Number(bruto);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}

/** Flag booleana: so a string "1" liga. Qualquer outra coisa deixa desligado. */
function getEnvFlag(name, fallback = false) {
  const bruto = getEnvString(name, "");
  if (bruto === "") return fallback;
  return bruto === "1";
}

/**
 * Acao nao destrutiva executa sem clique?
 *
 * ⚠️ Mora aqui porque TEM DE SER FONTE UNICA. A regra nasceu no `server.js`,
 * que a usa para decidir se executa a proposta, e o `agent.js` precisa dela
 * para NAO dizer ao modelo que nada acontece sozinho. Medido em 14/11/2026: o
 * prompt afirmava "nenhuma acao acontece sozinha, o usuario ainda confirma" e
 * o codigo ja executava criacao direto desde 11/11. O modelo respondeu "nao
 * encontrei o arquivo, me diga onde esta" ENQUANTO gravava um .jrxml, porque
 * pelo prompt ele so tinha proposto. Duas copias da regra divergiriam na
 * primeira edicao, e o sintoma seria exatamente esse: o chat descrevendo um
 * sistema que nao e o que roda.
 *
 * Padrao: liga em local, exige decisao explicita atras de proxy. Em producao o
 * Cipher esta exposto na internet e o clique no card e a ultima barreira entre
 * "o modelo se confundiu" e escrita em disco.
 */
function autonomiaLigada() {
  const bruto = getEnvString("CIPHER_AUTONOMIA", "");
  if (bruto !== "") return bruto === "1";
  return !getEnvFlag("ATRAS_DE_PROXY", false);
}

module.exports = {
  getEnvString,
  getEnvNumber,
  getEnvFlag,
  autonomiaLigada,
};
