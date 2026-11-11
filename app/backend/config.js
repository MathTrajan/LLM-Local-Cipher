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
  const bruto = Number(getEnvString(name, ""));
  if (!Number.isFinite(bruto)) return fallback;
  return Math.min(Math.max(bruto, min), max);
}

/** Flag booleana: so a string "1" liga. Qualquer outra coisa deixa desligado. */
function getEnvFlag(name, fallback = false) {
  const bruto = getEnvString(name, "");
  if (bruto === "") return fallback;
  return bruto === "1";
}

module.exports = {
  getEnvString,
  getEnvNumber,
  getEnvFlag,
};
