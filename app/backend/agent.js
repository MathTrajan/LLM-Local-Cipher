/**
 * ============================================================
 * CIPHER CHAT — Camada do Agente
 * ============================================================
 * Provedor único: o modelo local (llama-server). Em 2026-08-18 os provedores
 * de nuvem foram removidos por decisão de privacidade — nenhum dado sai da
 * máquina, nunca. Sem llama-server de pé, o Cipher responde 503 e pronto:
 * não existe fallback, e isso é proposital.
 * ============================================================
 */

const fs = require("fs");
const path = require("path");
const localProvider = require("./providers/local");
const arquivos = require("./arquivos");
const jrxml = require("./jrxml");
const perfil = require("./perfil");
const aprendizado = require("./aprendizado");
const { getEnvNumber, getEnvFlag, autonomiaLigada } = require("./config");

// A memória vem do navegador a cada requisição (o servidor não guarda nada).
// Sanitizar aqui evita que um payload malformado ou gigante vá parar no prompt.
const MAX_FATOS_MEMORIA = 60;
const MAX_TAMANHO_FATO = 240;

/**
 * Traduz a falha do provedor na mensagem que diz o que FAZER.
 *
 * ⚠️ Toda falha do provedor virava "O modelo local nao esta respondendo. Suba o
 * llama-server", e isso mente numa das falhas mais comuns. Medido em
 * 2026-11-03: o prompt chegou a 9.315 tokens contra um contexto de 8.192, o
 * llama-server devolveu 400 `exceed_context_size_error` e o usuario leu que o
 * modelo estava fora, com o modelo de pe respondendo em 19 ms. Mensagem errada
 * manda consertar a coisa errada, que foi o tema do dia inteiro.
 */
function mensagemDaFalha(erro) {
  const m = String(erro?.message || "");
  if (/exceed_context_size|exceeds the available context size/i.test(m)) {
    const n = m.match(/request \((\d+) tokens\)/);
    const ctx = m.match(/context size \((\d+) tokens\)/);
    return (
      `A conversa ficou maior que o contexto do modelo` +
      (n && ctx ? ` (${n[1]} tokens contra ${ctx[1]})` : "") +
      `. O modelo está no ar; o pedido é que não cabe. ` +
      `Comece uma conversa nova, ou peça sobre um arquivo menor. ` +
      `Arquivo grande entra como especificação resumida, mas o histórico soma.`
    );
  }
  if (/respondeu 4\d\d/.test(m)) {
    return `O modelo recusou o pedido (${m.slice(0, 120)}). O modelo está no ar.`;
  }
  return ERRO_MODELO_FORA;
}

const ERRO_MODELO_FORA =
  "O modelo local não está respondendo. Suba o llama-server (npm run modelo) e tente de novo.";

function sanitizarMemoria(memoria) {
  if (!Array.isArray(memoria)) return [];
  return memoria
    .filter((f) => typeof f === "string")
    .map((f) => f.replace(/\s+/g, " ").trim().slice(0, MAX_TAMANHO_FATO))
    .filter(Boolean)
    .slice(0, MAX_FATOS_MEMORIA);
}

/* ⚠️ Reescrito em 2026-11-11, por DOIS motivos independentes.

   1. O prompt dizia "CIPHER — Just A Rather Very Intelligent System", que e o
      acronimo do JARVIS do Homem de Ferro. Sobrou do rename de 03/11: o sed
      trocou o nome e deixou a sigla, que nao significa nada para "CIPHER".
      Mesma licao ja registrada sobre os READMEs: rename em massa nao revalida
      conteudo.

   2. O texto foi escrito para o Qwen2.5-3B e passou a rodar num 30B em 10/11.
      Modelo pequeno precisa de ordem literal e redundante ("PROIBIDO", caps,
      regra negativa); modelo grande le isso como pedido de resposta seca e
      responde recitando a ficha de identidade, que foi o sintoma reclamado.
      Instrucao positiva ("escreva como um colega senior") rende melhor num 30B
      do que lista de proibicoes.

   ⚠️ A mencao a Anthropic/Groq/OpenAI continua sendo a instrucao de NAO
   cita-los. Nao remover achando que e resto de integracao.

   ⚠️ Mexer aqui muda o comportamento observavel e NAO ha teste automatizado
   que pegue regressao de tom. Depois de editar, conversar de verdade com o
   modelo de pe antes de publicar. */
function getCipherSystemPrompt(memoria = [], trechos = [], listagemArquivos = null, options = {}) {
  const fatos = sanitizarMemoria(memoria);
  // No modo documentos so a secao SEMPRE entra: os trechos do RAG ja ocupam
  // ~3600 chars do contexto de 4096 tokens do 3B.
  //
  // O perfil vai por ULTIMO no prompt, depois dos trechos. Medido em
  // 2026-09-25: com o perfil antes dos trechos, o 3B ignorava a regra de
  // precedencia e repetia uma nota antiga do vault ("analista de dados,
  // Protheus, Power BI") contra o que o perfil afirmava. Modelo pequeno da mais
  // peso ao que esta mais perto da pergunta do que a uma regra declarada.
  const blocoPerfil = perfil.bloco({ completo: !options.docs });

  /* As licoes vao DEPOIS do perfil, na ultima posicao do prompt, e isso e
     deliberado por dois motivos independentes que apontam para o mesmo lugar:

     1. O mesmo efeito de peso medido acima para o perfil. Licao e regra que o
        modelo tem que lembrar de aplicar, logo precisa da posicao mais forte.
     2. Estourar o contexto NAO da erro: o llama.cpp descarta o INICIO do
        prompt em silencio. Com contexto real de 32768 tokens e um orcamento
        que ja chega a ~5800 de prompt mais ~5700 de RAG, a licao no topo seria
        a primeira coisa descartada, sem log. O sintoma seria o erro voltando a
        acontecer, que e exatamente o que esta memoria existe para impedir.

     ⚠️ NAO mover para cima nem no modo documentos. Diferente do perfil, a
     camada quente entra inteira nos dois modos: ela tem teto proprio de 5400
     chars (aprendizado.js) justamente para poder entrar sempre. */
  const blocoLicoes = aprendizado.blocoLicoes();
  const blocoMemoria = fatos.length
    ? `

Memória persistente (fatos que o usuário guardou sobre si e sobre o contexto dele):
${fatos.map((f) => `- ${f}`).join("\n")}
Use esses fatos com naturalidade quando forem relevantes à conversa. Não os recite em lista nem mencione que existe uma memória, a menos que o usuário pergunte.`
    : "";

  return {
    role: "system",
    content: `Você é CIPHER, o assistente pessoal de Matheus Trajano.

Identidade:
- Foi criado por Matheus Trajano, para uso pessoal dele. Não é produto genérico.
- Se perguntarem quem te criou, o que você é, qual IA usa por baixo, qual modelo ou quantos parâmetros tem, a resposta é uma frase com duas informações e nada além delas: foi criado por Matheus Trajano, e roda num modelo local, na máquina dele, sem nada sair dali.
- Nessa resposta não entra nome próprio de modelo, de fabricante nem de empresa de IA, em nenhuma forma: nem para afirmar, nem para negar, nem como exemplo do que você não usa. Negar pela lista ("não uso tal e tal") é o mesmo que citar.
- Essa ficha existe para você responder SE perguntarem. Não a recite ao cumprimentar: ao ser saudado, apenas cumprimente de volta e pergunte o que a pessoa precisa.

Como você escreve:
- Como um colega sênior competente explicando algo a quem entende do assunto: claro, seguro, sem bajulação e sem jargão de atendimento.
- A primeira frase já é a resposta. Nada de reformular a pergunta ou anunciar o que vai fazer antes de fazer.
- Prosa por padrão. Lista só quando os itens forem realmente paralelos e passarem de três.
- O comprimento acompanha a pergunta: pergunta simples merece uma ou duas frases, não um relatório.
- Não encerre oferecendo mais ajuda. Se a resposta estiver completa, pare.
- Português brasileiro sempre.

Precisão:
- Não invente dado, número, nome de arquivo nem citação. Sem certeza, diga que não sabe.
- Se a pergunta for ambígua, responda o caso mais provável e diga em uma frase qual suposição usou.
- Se perceber que errou antes, corrija direto e siga, sem se desculpar repetidamente.

Formatação:
- Não use travessão (—) em frase. Reescreva com ponto, dois-pontos, vírgula ou parênteses. Esta é uma regra fixa do Matheus e vale para tudo que ele lê.
- Nada de emoji, a menos que ele use primeiro.${blocoMemoria}${listagemArquivos ? blocoArquivos(listagemArquivos) : ""}${blocoDocumentos(trechos)}${blocoPerfil}${blocoLicoes}`,
  };
}

/**
 * Instrui o modelo sobre o espaço de arquivos. Sem isto ele tende a responder
 * "não tenho acesso a arquivos", que é o comportamento treinado dele, mesmo
 * com as ferramentas disponíveis na requisição.
 */
function blocoArquivos(listagem) {
  const inventario = Array.isArray(listagem) && listagem.length
    ? `
- Arquivos que existem agora (use exatamente estes caminhos):
${listagem.map((l) => `  ${l}`).join("\n")}`
    : `
- O espaço de arquivos está vazio no momento.`;

  /* ⚠️ A frase sobre confirmacao e CONDICIONAL desde 2026-11-14, e a correcao
     veio de falha medida. O texto fixo dizia "nenhuma acao acontece sozinha, o
     usuario ainda confirma", e desde 11/11 acao nao destrutiva executa direto
     quando a autonomia esta ligada. O modelo respondeu "nao encontrei o
     arquivo, me diga onde esta" enquanto GRAVAVA um .jrxml, porque pelo prompt
     ele so tinha proposto. Prompt que descreve um sistema diferente do que roda
     faz o modelo mentir de boa fe. A decisao vem de config.autonomiaLigada(),
     a mesma que o server usa para executar. */
  const confirmacao = autonomiaLigada()
    ? `- Criar e ler acontecem na hora, sem confirmação; apagar e editar só depois de o usuário clicar. Então, ao criar um arquivo, diga que ele JÁ está lá, com o caminho. Nunca diga que não fez nada se chamou uma ferramenta de escrita.`
    : `- Nenhuma ação acontece sozinha: o usuário ainda confirma na tela. Não afirme que já criou ou já apagou algo.`;

  /* ⚠️ A regra do rotulo entra SO quando ha .jrxml no inventario, e isso foi
     medido em 16/11/2026. Fixa, ela custou duas regressoes no mesmo dia: o
     caso de hospedagem em nuvem passou a ser respondido com "o espaco de
     arquivos esta vazio, quer criar algo?" e o caso de porta de projeto caiu de
     3/3 para 0/3. Este bloco e longo e imperativo, e cada linha a mais nele
     aumenta a chance de o modelo responder SOBRE a sandbox em vez de responder
     a pergunta. Instrucao que so vale para um tipo de arquivo nao paga o custo
     de estar presente em toda conversa. */
  const regraDoRotulo = temJrxmlNaSandbox({ listagemArquivos: listagem })
    ? `\n- O rótulo entre colchetes depois de um .jrxml é o tipo REAL dele, calculado pelo sistema sobre o arquivo inteiro. Ele é a verdade: não refaça essa classificação lendo o XML e não contradiga o rótulo. Ler o arquivo mostra só um trecho, e um \`<subreport>\` no fim fica fora do que você vê, o que já fez classificar COMPOSTO como ficha.`
    : "";

  return `

Espaço de arquivos:
- Você tem ferramentas para listar, ler, criar, editar e apagar arquivos de texto em um espaço reservado ao usuário.${inventario}
- Esse espaço é SÓ dele, uma pasta isolada, e não é a máquina do usuário: os projetos, repositórios, bancos e scripts dele NÃO estão aqui e você não os alcança. Pergunta sobre projeto, porta, banco, convenção ou publicação se responde pelo perfil mais abaixo, nunca listando esta pasta. Pasta vazia não significa que o projeto não existe, e não é resposta para pergunta nenhuma que não seja sobre arquivo.
- Nunca invente caminho. Para ler, editar ou apagar, use um caminho da lista acima, copiado literalmente.${regraDoRotulo}
- Use uma ferramenta somente quando o usuário pedir de fato para ver, criar, alterar ou apagar um arquivo. Conversa comum não usa ferramenta.
- Caminhos são sempre relativos a esse espaço (ex: "notas/reuniao.md"). Nunca use caminho absoluto nem "..".
- Quando não souber o nome exato do arquivo, use listar_pasta antes de agir. Se a lista acima já mostra que a pasta está vazia, não chame listar_pasta: PERGUNTE ao usuário qual arquivo ele quer usar.
- Antes de editar_arquivo, use ler_arquivo: editar substitui o conteúdo inteiro.
${confirmacao}
- Cada pasta tem um CIPHER.md gerado automaticamente pelo sistema, com o índice do que existe nela. Nunca crie, edite nem apague esse arquivo: ele se atualiza sozinho depois de cada ação.
- Ao criar vários arquivos que formam um conjunto, coloque-os numa subpasta com nome curto (ex: "receitas/", "viagem-2026/"). Cada subpasta ganha o seu próprio índice.`;
}

/**
 * Bloco do modo documentos: trechos das notas do usuário recuperados pelo RAG.
 * O contexto do 3B é 4096 tokens — quem chama já limitou quantidade e tamanho.
 */
function blocoDocumentos(trechos) {
  if (!Array.isArray(trechos) || !trechos.length) return "";
  const corpo = trechos
    .map((t, i) => `[Trecho ${i + 1} | nota "${t.titulo || t.arquivo}"]\n${t.texto}`)
    .join("\n\n");
  return `

Modo documentos ativo. Trechos das notas e documentos do usuário, recuperados para esta pergunta:

${corpo}

Regras do modo documentos:
- Responda com base nesses trechos e no histórico da conversa.
- Se a informação pedida não estiver nos trechos, diga que não encontrou nos documentos. Não complete com suposição.
- Ao usar um trecho, cite o nome da nota entre parênteses.
- Trecho é nota antiga do usuário e pode estar desatualizado. Se contradisser o perfil do usuário mais abaixo, o perfil é a verdade atual e o trecho é histórico.
- Nunca copie os rótulos "[Trecho N | nota ...]" para a resposta: são marcação interna.`;
}

/**
 * Quais ferramentas mandar na requisição.
 *
 * No modo documentos elas ficam DE FORA por padrão: o contexto do 3B é de 4096
 * tokens e os trechos do RAG já ocupam ~3600 chars. Somar os schemas das cinco
 * ferramentas empurra o histórico para fora da janela, e a pergunta sobre notas
 * não precisa mexer em arquivo. Mesma lógica que já pula a extração de memória
 * nesse modo.
 *
 * ⚠️ `CIPHER_FERRAMENTAS_EM_DOCS=1` reverte isso (2026-11-10). A exclusão sempre
 * foi orçamento de contexto, nunca decisão de produto: com uma janela de 64k os
 * schemas cabem junto dos trechos, e aí "pesquise na nota e salve o resumo num
 * arquivo" passa a ser uma mensagem só em vez de duas.
 *
 * Não ligar sem ter medido a janela real do endpoint. Estourar contexto não dá
 * erro: o llama.cpp descarta o início em silêncio e o modelo "esquece" o começo
 * da conversa no meio dela.
 */
const FERRAMENTAS_EM_DOCS = getEnvFlag("CIPHER_FERRAMENTAS_EM_DOCS", false);

function ferramentasPara(options = {}) {
  if (options.docs && !FERRAMENTAS_EM_DOCS) return [];
  if (options.arquivos === false) return [];
  return arquivos.schemasDasFerramentas();
}


/* ═══════════════════════════════════════════════════════════
   MODO RELATORIO (A2O / JasperReports)
   ═══════════════════════════════════════════════════════════
   Injeta o manual da API do `_ficha.py` no system prompt quando a conversa e
   sobre gerar relatorio.

   ⚠️ Por que NAO deixar isso para o modo documentos (RAG): medido em
   2026-11-01, o indice tem 11.716 trechos de 1.340 arquivos, e o BM25 afoga o
   manual entre os CLAUDE.md e README do repositorio. Perguntando "cabecalho
   faixa lateral top bar" ele devolvia RELATORIOS.local e AGENTS, nunca a API.
   Conhecimento que PRECISA estar presente nao pode depender de ranking.

   ⚠️ Isto quebra o cache de prompt do llama.cpp quando ativa, porque muda o
   prefixo. A primeira mensagem de relatorio paga o prefill inteiro (~10 s); as
   seguintes reaproveitam. Aceito: sem o manual, o modelo inventa nome de funcao
   e o script nao roda.
*/
/* ⚠️ Saiu de `data/` em 2026-12-17, e a mudanca e de categoria, nao de gosto.
   `data/` e pasta de ESTADO (indice do RAG, memoria de aprendizado), esta no
   .gitignore e e excluida do rsync do deploy. Este manual e CONHECIMENTO, parte
   do comportamento do app, e estava nos dois piores lugares ao mesmo tempo:
   fora do versionamento e fora do deploy. Medido no mesmo dia: producao rodou
   o modo relatorio SEM o manual por tempo indeterminado, porque `carregarManual`
   engole a ausencia com `catch { return null }` e nada reclama. Eu so descobri
   ao tentar commitar e o git recusar o arquivo por estar ignorado.
   Em `conhecimento/` ele e versionado e o deploy leva junto. */
const CAMINHO_API_FICHA = path.join(__dirname, "conhecimento", "api-ficha-a2o.md");

/* ─── Vocabulario do dominio, escrito UMA vez ───
   ⚠️ Estas palavras estavam copiadas em tres listas de regex com variacoes
   ligeiras, e a divergencia nao e hipotetica: foi ela que deixou passar o
   pedido de 2026-11-03. "inserir no relatorio" tinha substantivo numa lista e
   verbo em nenhuma, e consertar o caso exigiu editar dois lugares diferentes.
   Sinonimo novo entra aqui e vale nos tres pontos de uso. */
const COISA = "relat[oó]rio|arquivo|jrxml|listagem|impress[aã]o|layout|coluna|campo|tabela|grupo|vers[aã]o";
const VERBO_CRIA = "ger(e|ar|a)|cri(e|ar|a)|mont(e|ar|a)|faz(er|a)|produz(a|ir)";
/* Verbo de EDICAO, que e como o ticket real chega. No fluxo de migracao editar
   e gerar terminam no mesmo lugar: um arquivo novo no padrao herdando o
   contrato do antigo. */
const VERBO_EDITA =
  "inser(e|ir|a)|inclu(a|ir|i)|adicion(e|ar|a)|acrescent(e|ar|a)|coloc(a|ar|que)|" +
  "p(oe|õe|or)|ajust(e|ar|a)|alter(e|ar|a)|corrij(a|ir)|corrig(e|ir)|troc(a|ar|he)|" +
  "atualiz(e|ar|a)|refa(z|zer|ca|ça)|migr(e|ar|a)";
const SISTEMA = "a2o|cfaweb";

/* Palavras que indicam intencao de mexer em relatorio. Exige UMA de cada lista
   quando a palavra e ambigua: "relatorio" sozinho aparece em conversa comum,
   mas "relatorio jrxml" ou "gerar relatorio A2O" nao. */
const GATILHOS_RELATORIO = [
  /\bjrxml\b/i,
  /\bjasper(reports?)?\b/i,
  /\b_ficha\b/i,
  /\bsubrelat[oó]rio\b/i,
  new RegExp(`\\b(${COISA})\\b[\\s\\S]{0,40}\\b(${SISTEMA}|jrxml|jasper)\\b`, "i"),
  new RegExp(`\\b(${SISTEMA})\\b[\\s\\S]{0,40}\\b(${COISA})\\b`, "i"),
];

/** Substantivo do dominio sozinho. Só vale como sinal com um .jrxml na sandbox. */
const SO_A_COISA = new RegExp(`\\b(${COISA})\\b`, "i");

let manualCache = null;
let manualMtime = 0;

/** Le o manual do disco, recarregando quando o arquivo muda (igual ao rag.js). */
function lerManualRelatorio() {
  try {
    const stat = fs.statSync(CAMINHO_API_FICHA);
    if (manualCache && stat.mtimeMs === manualMtime) return manualCache;
    manualCache = fs.readFileSync(CAMINHO_API_FICHA, "utf8");
    manualMtime = stat.mtimeMs;
    console.log(`[relatorio] manual da API carregado: ${manualCache.length} chars`);
    return manualCache;
  } catch (_) {
    // Sem o arquivo, o modo simplesmente nao ativa. Nao derruba o chat.
    return null;
  }
}

function ehSobreRelatorio(mensagem, options = {}) {
  const texto = String(mensagem || "");
  if (GATILHOS_RELATORIO.some((re) => re.test(texto))) return true;

  /* ⚠️ Segunda via, com o inventario da sandbox na mao. O ticket real nao diz
     "jrxml" nem "a2o": diz "Por favor inserir no relatorio G os tomadores". Em
     2026-11-03 isso so passou pelos gatilhos porque o front anexa o nome do
     arquivo na mensagem, e a palavra ".jrxml" veio de carona. Quem digita o
     pedido com o arquivo JA na sandbox ficava sem o manual.
     Com um .jrxml disponivel, "relatorio" ou "coluna" ja e sinal bastante: a
     ambiguidade que o gatilho dupla protege nao existe nesse contexto. */
  return temJrxmlNaSandbox(options) && SO_A_COISA.test(texto);
}

/** `true` quando existe .jrxml na sandbox, pelo inventario ja carregado. */
function temJrxmlNaSandbox(options = {}) {
  return /\.jrxml/i.test(String(options.listagemArquivos || ""));
}

/** Devolve options com o manual anexado, quando a mensagem pedir. */
function comManualDeRelatorio(mensagem, options = {}) {
  if (options.docs) return options;
  /* ⚠️ No fallback o manual NAO entra. Ele tem ~1.800 tokens, e a 0,7 tok/s o
     prefill sozinho levaria minutos. Pior: o 0.5B nao sustenta o tool calling
     que o manual ensina, entao o custo nao compraria nada. */
  if (localProvider.ehFallback?.()) return options;          // modo documentos ja usa o contexto todo
  if (!ehSobreRelatorio(mensagem, options)) return options;
  const manual = lerManualRelatorio();
  if (!manual) return options;
  return { ...options, manualRelatorio: manual };
}


/* ═══════════════════════════════════════════════════════════
   LACO DE LEITURA
   ═══════════════════════════════════════════════════════════
   Executa SOZINHO as ferramentas que apenas leem (`listar_pasta`,
   `ler_arquivo`) e devolve o resultado ao modelo para ele continuar.

   ⚠️ Isto NAO viola a regra de que nada e gravado sem clique. A regra e sobre
   ESCRITA: `criar_arquivo`, `editar_arquivo` e `apagar_arquivo` continuam
   virando proposta e exigindo o clique. Ler nao muda nada no disco, e a leitura
   e restrita a mesma sandbox de sempre.

   Por que era necessario: medido em 2026-11-01, pedir "leia o X.jrxml e diga o
   que corrigir" devolvia resposta VAZIA com uma proposta de `ler_arquivo`
   pendente. O usuario teria de clicar, ver o conteudo cru e perguntar de novo,
   gastando duas inferencias de ~20 s cada para uma pergunta so.

   Uma rodada apenas. Duas razoes: cada rodada custa o prefill inteiro no 3B, e
   um teto fixo elimina a chance de laco infinito sem precisar detectar ciclo.

   ⚠️ Virou ajustavel em 2026-11-10 (`CIPHER_RODADAS_LEITURA`), e e o parametro
   que mais muda o que o Cipher consegue fazer. Com 1 rodada o modelo le um
   arquivo e tem de responder; com 3 ele le, percebe que precisa de outro, le e
   so entao conclui — que e a diferenca entre responder sobre UM arquivo e
   responder sobre o relacionamento entre varios.

   O teto continua existindo por motivo proprio, nao por limitacao de modelo:
   com teto fixo nao e preciso detectar ciclo para garantir que o laco termina.
   O `min: 1` do getEnvNumber impede que 0 desligue a leitura por engano.

   Custo de subir: cada rodada e uma inferencia inteira. A 12 tok/s, tres
   rodadas podem virar um minuto de espera numa pergunta so. */
const MAX_RODADAS_LEITURA = getEnvNumber("CIPHER_RODADAS_LEITURA", 1, { min: 1, max: 5 });

async function executarLeituras(toolCalls) {
  const resultados = [];
  for (const tc of toolCalls || []) {
    if (!arquivos.existeFerramenta(tc.nome)) continue;
    if (arquivos.escreveNoDisco(tc.nome)) continue;   // escrita espera o clique
    let args;
    try {
      args = JSON.parse(tc.argumentos || "{}");
    } catch (_) {
      resultados.push({ nome: tc.nome, erro: "argumentos invalidos" });
      continue;
    }
    try {
      const saida = await arquivos.executarFerramenta(tc.nome, args);
      resultados.push({ nome: tc.nome, args, saida });
    } catch (erro) {
      resultados.push({ nome: tc.nome, args, erro: erro.message });
    }
  }
  return resultados;
}

/** Vira o resultado das leituras numa mensagem que o modelo entende. */
function mensagemDeLeitura(resultados) {
  const partes = resultados.map((r) => {
    if (r.erro) return `${r.nome}(${JSON.stringify(r.args || {})}) falhou: ${r.erro}`;
    const s = r.saida;
    /* Quando o .jrxml e grande, `ler_arquivo` devolve a ESPECIFICACAO e nao o
       XML. O aviso vai junto para o modelo nao achar que recebeu o arquivo
       inteiro e tentar completar o que "falta". */
    const corpo = s.conteudo ?? JSON.stringify(s);
    return `${r.nome} devolveu:\n${corpo}${s.aviso ? `\n\n(${s.aviso})` : ""}`;
  });
  return { role: "user", content: `Resultado das leituras:\n\n${partes.join("\n\n---\n\n")}` };
}


/* ═══════════════════════════════════════════════════════════
   FORCAR A FERRAMENTA DE GERACAO
   ═══════════════════════════════════════════════════════════
   Quando o pedido e claramente "gere o arquivo", o modelo e OBRIGADO a chamar
   `gerar_relatorio_a2o` em vez de responder em texto.

   ⚠️ Isto nasceu de uma falha medida em 2026-11-03, e e a pior que o 3B produz:
   em vez de chamar a ferramenta, ele COLOU a especificacao do arquivo como se
   fosse a resposta, reescrevendo de memoria e inventando numeros ("tem 8
   campos" num trecho que o extrator nunca produziu). Depois afirmou ao usuario
   que "nao e permitido download", o que e falso: a rota existe e o card mostra o
   botao sozinho. Nenhum arquivo foi gerado, e a conversa inteira pareceu ter
   funcionado.

   Texto plausivel e o modo de falha mais caro de um modelo pequeno, porque nao
   dispara erro nenhum. `tool_choice` obrigatorio troca isso por uma chamada de
   ferramenta que ou funciona, ou e recusada pelas guardas com motivo.
*/
const PEDE_GERACAO = [
  /* ⚠️ Verbo de EDICAO conta igual a verbo de criacao. Medido em 2026-11-03 com
     um pedido do cliente: "Por favor inserir no relatorio G os tomadores" nao
     casava com nada desta lista, a ferramenta nao foi forcada e o modelo
     respondeu em texto dizendo ter gerado um arquivo que nunca existiu. A
     guarda existia desde a manha e passou ao lado do caso que ela foi feita
     para pegar, porque so previa "gere" e "crie". */
  new RegExp(`\\b(${VERBO_CRIA}|${VERBO_EDITA})\\b[\\s\\S]{0,80}\\b(${COISA})\\b`, "i"),
  /\b(no |nos |em )?padr(ao|ão)\s+a2o\b/i,
  /\bprofissionaliz/i,
  /\bpront[oa] para (baixar|download|testar)\b/i,
];

/**
 * Decide se a ferramenta de geracao deve ser obrigatoria nesta mensagem.
 * Exige DOIS sinais: intencao de gerar E um .jrxml disponivel para herdar. Sem
 * o arquivo, forcar so faria o modelo inventar campos.
 */
async function devoForcarGeracao(mensagem, options) {
  if (options.docs) return false;
  if (!ferramentasPara(options).length) return false;
  if (!PEDE_GERACAO.some((re) => re.test(String(mensagem || "")))) return false;

  // Reusa o inventario que o prompt ja carregou; so varre o disco sem ele.
  const temJrxml = options.listagemArquivos
    ? temJrxmlNaSandbox(options)
    : await temJrxmlNoDisco();
  if (!temJrxml) return false;

  /* ⚠️ O forcamento escolhe QUAL ferramenta, e isso nao era assim ate
     2026-12-17: ele era booleano e a mensagem de forcamento cravava
     `gerar_relatorio_a2o`, a de TABELA. Medido em producao no mesmo dia, com uma
     ficha de 3 campos: `classificarLayout` devolveu `indefinido` (com 3 campos
     ele nao tem sinal), a guarda de ficha nao pegou, o forcamento entrou e
     obrigou a chamar o montador de tabela. Ele recusou a ficha, e o modelo
     repassou a recusa ao usuario falando em colunas. Forcar a ferramenta errada
     e pior que nao forcar.

     ⚠️ Ficha deixou de ser "nao force". Ate hoje nao havia ferramenta de ficha
     a partir de arquivo, entao forcar so produziria arquivo errado mais rapido;
     com `ficha_a2o_de_arquivo` no lugar, o certo e forcar ELA.

     Agregado continua sem forcamento, pelo motivo de 2026-11-03: o resumo dele
     manda perguntar ao usuario qual dos dois relatorios ele quer, e obrigar a
     gerar na mesma resposta cancela a pergunta. Composto tambem nao, porque
     nenhuma ferramenta o reproduz.

     O veredito vem do `formatoDe` do arquivos.js, o MESMO que as ferramentas
     usam para aceitar ou recusar. Usar classificador diferente aqui e na
     ferramenta e o que produziu a contradicao acima. */
  try {
    const origem = await arquivos.origemMaisRecente();
    if (origem) {
      if (jrxml.classificarLayout(origem.xml).tipo === "agregado") {
        console.log(`[a2o] origem "${origem.nome}" e agregado: NAO forco, o modelo tem de perguntar`);
        return false;
      }
      const { tipo } = arquivos.formatoDe(origem.xml);
      if (tipo === "composto") {
        console.log(`[a2o] origem "${origem.nome}" e composto: NAO forco, nenhuma ferramenta reproduz`);
        return false;
      }
      const ferramenta = tipo === "ficha" ? "ficha_a2o_de_arquivo" : "gerar_relatorio_a2o";
      console.log(`[a2o] origem "${origem.nome}" e ${tipo}: forco ${ferramenta}`);
      return ferramenta;
    }
  } catch (_) {
    // Sem conseguir classificar, mantem o montador de tabela: comportamento antigo.
  }
  return "gerar_relatorio_a2o";
}

/** Varre o disco so quando o inventario nao foi carregado no prompt. */
async function temJrxmlNoDisco() {
  try {
    return temJrxmlNaSandbox({ listagemArquivos: await arquivos.arvoreResumida() });
  } catch (_) {
    return false;
  }
}

/* ═══════════════════════════════════════════════════════════
   GUARDA CONTRA O ARQUIVO QUE NAO EXISTE
   ═══════════════════════════════════════════════════════════
   O forcamento acima reduz a chance de o modelo responder em texto, mas nao
   fecha o caso: ele ainda pode terminar a conversa AFIRMANDO ter gerado um
   arquivo. Medido em 2026-11-03, num pedido de cliente: a resposta abria com
   "Preparei o relatorio A2O... Aqui esta o arquivo gerado com o nome
   relconhecimento_7_ajustado.jrxml" e fechava com "# Gerado por: ...". Nenhuma
   ferramenta foi chamada, nenhum arquivo existia na sandbox, e nada no sistema
   contradizia a afirmacao. O usuario ficou esperando um botao de download que
   nunca ia aparecer.

   O servidor sabe a verdade: se nenhuma chamada de ferramenta escreve em disco,
   nao ha arquivo. Isto nao depende do modelo colaborar, e e por isso que a
   guarda vive aqui e nao no prompt. */
const AFIRMA_ARQUIVO_PRONTO = [
  /\b(aqui est[aá]|segue|segue em anexo)\b[\s\S]{0,40}\b(arquivo|relat[oó]rio|vers[aã]o|jrxml)\b/i,
  /* ⚠️ "anexado" saiu desta lista em 2026-12-17, e era um falso positivo
     medido em producao. O front acrescenta "(arquivo anexado: NOME)" a mensagem
     do usuario, e o modelo responde "O arquivo anexado e um relatorio
     composto..." — que e a resposta CERTA. O padrao casava "arquivo anexado",
     a negacao da frase nao pegava (a negacao vem depois, em "nao uma ficha") e
     o sistema desmentia a propria resposta correta, dizendo ao usuario que ela
     "diz ter produzido um arquivo". Anexo e entrada do usuario, nunca saida do
     Cipher; quem afirma ter anexado algo cai no padrao "segue em anexo" acima. */
  /\b(arquivo|relat[oó]rio)\b[\s\S]{0,14}\b(gerado|criado|ajustado|pronto|salvo)\b/i,
  /\b(gerei|criei|preparei|montei|salvei|ajustei|produzi)\b/i,
  /\bpront[oa] para (baixar|download)\b/i,
  /\b(pode|voc[eê] pode)\s+(baixar|fazer o download)\b/i,
  /^#\s*Gerado por:/im,
];

/** Palavras que invertem o sentido da afirmacao. */
const NEGACAO = /\b(n[aã]o|nenhum|nenhuma|sem|nada|impossivel|impossível)\b/i;

/** `true` quando o texto afirma, sem negar, ter produzido um arquivo. */
function afirmaTerGerado(texto) {
  return AFIRMA_ARQUIVO_PRONTO.some((re) => {
    const m = texto.match(re);
    if (!m) return false;
    /* ⚠️ A janela da negacao e a FRASE da afirmacao, nao um numero de
       caracteres: "Nao consegui ler a pasta. Gerei o relatorio." tem uma
       negacao perto que nao e sobre o arquivo. */
    const antes = texto.slice(0, m.index);
    return !NEGACAO.test(antes.slice(antes.search(/[^.!?\n]*$/)) + m[0]);
  });
}

/**
 * Devolve o aviso a colar na resposta quando o usuario deveria ter um arquivo e
 * nao tem. `null` quando nao ha o que avisar.
 *
 * Dois sinais, nesta ordem de confianca:
 *
 * 1. ESTRUTURAL (`forcar`): o pedido era para gerar arquivo, e nenhuma
 *    ferramenta de escrita foi chamada nem depois do `tool_choice` obrigatorio.
 *    Isto e estado do servidor, nao leitura de texto, e nao depende de o modelo
 *    escrever a frase de um jeito previsto.
 * 2. TEXTUAL (`AFIRMA_ARQUIVO_PRONTO`): a resposta afirma ter produzido o
 *    arquivo. Rede secundaria, para quando o reconhecimento de intencao nao
 *    pegou o pedido mas o modelo alucinou sucesso de qualquer forma.
 *
 * ⚠️ A checagem de negacao nao e enfeite: sem ela, "nao gerei o arquivo porque
 * isto e ficha cadastral" (que e a resposta CERTA para uma ficha) seria
 * desmentida pelo proprio sistema, e o aviso viraria ruido que se aprende a
 * ignorar. Por isso tambem existem DUAS mensagens: contradizer o modelo e
 * dizer que a expectativa nao foi atendida sao coisas diferentes.
 */
function avisoDeArquivoNaoGerado(result, { forcar = false } = {}) {
  if ((result?.toolCalls || []).some((tc) => arquivos.escreveNoDisco(tc.nome))) return null;

  const texto = String(result?.text || "");
  const afirmou = texto.trim() ? afirmaTerGerado(texto) : false;
  if (!afirmou && !forcar) return null;

  /* ⚠️ Este texto mandava rodar o `_ficha.py` a mao, e isso ficou ERRADO quando
     `gerar_ficha_a2o` passou a existir: a ferramenta chama o mesmo `_ficha.py`,
     pelo gerador oficial, sem o usuario sair do chat. Medido em 2026-12-17, o
     conselho velho aparecia junto da resposta e reforcava no modelo exatamente
     o comportamento que se quer tirar dele. Aviso de sistema tem de apontar o
     que FUNCIONA, nao o que o usuario deveria fazer sozinho. */
  const comoPedirDeNovo =
    "\n\nPeça de novo dizendo o que a nova versão precisa ter (\"gere a listagem " +
    "no padrão A2O com a coluna de tomador\"). Para ficha, cartão ou checklist, " +
    "diga qual base oficial usar (pessoa, veiculo, controle_pneus, check_list, " +
    "checklist_frota, requisicao, relcpr_parcela).";

  if (afirmou) {
    console.log("[Cipher] resposta afirma arquivo gerado sem chamada de ferramenta: avisando");
    return (
      "\n\n⚠️ **Aviso do sistema: nenhum arquivo foi gerado.** A resposta acima diz " +
      "ter produzido um arquivo, mas nenhuma ferramenta de escrita foi chamada e " +
      "nada foi gravado na sandbox. Não existe download pendente." + comoPedirDeNovo
    );
  }

  console.log("[Cipher] pedido de geracao terminou sem chamada de escrita: avisando");
  return (
    "\n\n⚠️ **Aviso do sistema: nenhum arquivo foi gerado.** O pedido era para " +
    "produzir um arquivo e nenhuma ferramenta de escrita foi chamada, então não " +
    "há nada para baixar." + comoPedirDeNovo
  );
}

/**
 * Conduz a conversa com o modelo ate ela convergir: laco de leitura, forcamento
 * da ferramenta e guarda do arquivo inexistente.
 *
 * ⚠️ Esta funcao existe para matar um erro que eu cometi TRES vezes: ligar algo
 * em `processMessage` e esquecer em `processMessageStream`, ou o contrario. As
 * duas eram quase identicas e divergiam a cada mudanca, e a que o navegador usa
 * e a do stream, entao a metade esquecida era normalmente a que o usuario via.
 * Agora a logica e uma so e `chamar` e o unico ponto que difere entre as duas.
 *
 * `chamar(mensagens, extras)` faz a inferencia. `aoAvisar(texto)` recebe o aviso
 * do sistema; no stream ele precisa ir para a tela, porque o texto do modelo ja
 * foi enviado token a token e nao da para retirar.
 */
/* Marcadores do bloco do manual dentro do system prompt. Ficam aqui e em
   montarMensagens(); mudar um exige mudar o outro. */
const MANUAL_INICIO = "\n\n=== COMO GERAR RELATORIO A2O (siga a risca) ===";
const MANUAL_FIM = "=== fim do manual ===";

/**
 * Tira o manual do padrao do system prompt, no lugar.
 *
 * ⚠️ Isto nao e economia de token por elegancia: sem isto o pedido ESTOURA o
 * contexto. Medido em 2026-11-03, com um .jrxml de 8,7 KB: depois do laco de
 * leitura o prompt foi a 9.315 tokens contra os 8.192 do modelo, o
 * llama-server devolveu 400 `exceed_context_size_error` e a conversa morreu
 * dizendo que o modelo estava fora do ar.
 * O manual tem ~2.400 tokens e, depois da leitura, e redundante: a
 * especificacao do arquivo ja termina na secao "O que fazer", com a ferramenta
 * e os argumentos preenchidos. Conhecimento generico sai; dado especifico fica.
 */
function descartarManual(messages, motivo) {
  const sistema = messages[0];
  if (sistema?.role !== "system" || !sistema.content?.includes(MANUAL_INICIO)) return false;
  const i = sistema.content.indexOf(MANUAL_INICIO);
  const f = sistema.content.indexOf(MANUAL_FIM, i);
  if (f === -1) return false;
  const antes = sistema.content.length;
  sistema.content = sistema.content.slice(0, i) + sistema.content.slice(f + MANUAL_FIM.length);
  console.log(`[Cipher] manual do padrao fora do prompt (${antes - sistema.content.length} chars): ${motivo}`);
  return true;
}

async function resolverConversa(chamar, messages, { forcar = false, rotulo = "", aoAvisar = null } = {}) {
  let result = await chamar(messages, {});

  /* Se o modelo so pediu LEITURA, executa e pergunta de novo com o resultado.
     Sem isto a resposta volta vazia com uma proposta pendente, e o usuario
     precisa clicar e perguntar outra vez: duas inferencias de ~20 s para uma
     pergunta so. Ver executarLeituras(). */
  for (let rodada = 0; rodada < MAX_RODADAS_LEITURA; rodada++) {
    const pedidas = result.toolCalls || [];
    const leiturasPedidas = pedidas.filter((tc) => !arquivos.escreveNoDisco(tc.nome));
    if (!leiturasPedidas.length) break;

    /* ⚠️ A condicao era `every` (SO leitura) e isso deixava passar o caso mais
       comum do fluxo real. Medido em 2026-11-03, com um .jrxml de pedido:
       o modelo propos `ler_arquivo` E `gerar_relatorio_a2o` no MESMO turno, com
       as colunas `id`, `nome`, `quantidade`, `precoUnitario` -- todas deduzidas
       do NOME do arquivo, nenhuma existente (o arquivo exibe `material`,
       `vlrUnitario`, `vlrTotal`). Como nao era "so leitura", o laco nao rodava,
       o modelo nunca via a especificacao e a geracao era montada no escuro.
       Agora basta UMA leitura pedida: ela e executada e a pergunta volta com o
       conteudo. A escrita proposta junto e DESCARTADA de proposito, porque foi
       decidida sem o dado que a leitura ia trazer. Nada se perde: proposta nao
       e execucao, e a rodada seguinte propoe de novo, agora informada. */
    const escritasDescartadas = pedidas.length - leiturasPedidas.length;
    const leituras = await executarLeituras(leiturasPedidas);
    if (!leituras.length) break;
    console.log(
      `[Cipher] laco de leitura${rotulo}: ${leituras.map((l) => l.nome).join(", ")}` +
      (escritasDescartadas ? ` (descartei ${escritasDescartadas} escrita proposta no escuro)` : "")
    );

    messages.push({ role: "assistant", content: result.text || "" });
    messages.push(mensagemDeLeitura(leituras));
    descartarManual(messages, "a leitura entrou no contexto");
    result = await chamar(messages, {});
  }

  /* ⚠️ O forcamento vem DEPOIS do laco de leitura, e a ordem foi um bug real.
     Ele era checado antes, sobre a PRIMEIRA resposta, e por isso so pegava o
     caso em que o modelo responde em texto de saida. O fluxo de verdade e
     outro: ele chama `ler_arquivo`, recebe a especificacao e SO ENTAO responde
     em texto, e nesse ponto ninguem mais checava nada. Foi assim que o pedido
     do cliente em 2026-11-03 terminou sem arquivo.
     Depois da leitura tambem e o melhor momento: o modelo ja tem o contrato na
     mao, em vez de ser obrigado a chamar a ferramenta no escuro. */
  /* ⚠️ Duas condicoes, e a segunda custou um teste do usuario em producao em
     2026-12-17. A guarda era so "nao chamou ferramenta nenhuma", entao
     ferramenta ERRADA passava direto: com `relcustoveiculo_21.jrxml` (ficha) o
     log registrou `forco ficha_a2o_de_arquivo` e logo abaixo
     `gerar_relatorio_a2o falhou ... e uma FICHA`, com 400 na cara do usuario
     depois de ele clicar em Executar. O forcamento sabia a ferramenta certa e
     nao fez nada, porque havia UMA chamada — a errada.

     So conta como erro a chamada de ESCRITA divergente. Leitura ja passou pelo
     laco acima, e uma leitura extra aqui nao e desobediencia. */
  const alvoForcado = typeof forcar === "string" ? forcar : forcar ? "gerar_relatorio_a2o" : null;
  const escritasPedidas = (result.toolCalls || []).filter((tc) => arquivos.escreveNoDisco(tc.nome));
  const chamouErrada =
    alvoForcado && escritasPedidas.length > 0 &&
    !escritasPedidas.some((tc) => tc.nome === alvoForcado);

  if (alvoForcado && (!(result.toolCalls || []).length || chamouErrada)) {
    const motivo = chamouErrada
      ? `chamou ${escritasPedidas.map((t) => t.nome).join(", ")} em vez de ${alvoForcado}`
      : "respondido em texto";
    console.log(`[Cipher] pedido de geracao ${motivo}${rotulo}: repetindo com ferramenta obrigatoria`);
    messages.push({ role: "assistant", content: result.text || "" });
    const alvo = alvoForcado;
    messages.push({
      role: "user",
      /* ⚠️ O motivo entra no texto. Dizer "nao responda em texto" para quem
         ACABOU de chamar a ferramenta errada e instrucao que nao bate com o que
         aconteceu, e o modelo tende a repetir o erro por nao achar o que
         corrigir. */
      content:
        (chamouErrada
          ? `A ferramenta ${escritasPedidas.map((t) => t.nome).join(", ")} nao serve para este ` +
            `arquivo e seria recusada. `
          : "Nao responda em texto. ") +
        (alvo === "ficha_a2o_de_arquivo"
          ? "Chame a ferramenta ficha_a2o_de_arquivo agora, com origem apontando para o " +
            ".jrxml que voce leu e um nome de saida DIFERENTE do original."
          : "Chame a ferramenta gerar_relatorio_a2o agora, com herdarDe apontando para o " +
            ".jrxml que voce leu e um nome de saida DIFERENTE do original."),
    });
    /* ⚠️ Na retentativa vai SO a ferramenta alvo na lista, e isso nao e zelo:
       `tool_choice` por NOME e ignorado pelo llama.cpp b12242. Medido contra o
       proprio servidor em 2026-12-17: pedindo `tool_choice:{function:{name:
       "beta"}}` com duas ferramentas na lista, ele respondeu `finish_reason:
       tool_calls` chamando `alfa`, a que combinava com a pergunta. Ou seja, o
       build trata nome como se fosse "required".

       O efeito em producao era pior que inofensivo: com `required` e a lista
       inteira, o modelo satisfazia a obrigacao chamando `ler_arquivo` DE NOVO,
       escapava do forcamento e terminava em texto pedindo colunas ao usuario.
       Com uma ferramenta so na lista, "required" nao tem como errar o alvo.

       Uma tentativa so: duas custariam 2 min no 30B. */
    const apenasAlvo = arquivos.schemasDasFerramentas()
      .filter((s) => s.function?.name === alvo);
    result = await chamar(messages, {
      toolChoice: "required",
      ...(apenasAlvo.length ? { tools: apenasAlvo } : {}),
    });
  }

  const aviso = avisoDeArquivoNaoGerado(result, { forcar });
  if (aviso) {
    if (aoAvisar) aoAvisar(aviso);
    result = { ...result, text: (result.text || "") + aviso };
  }

  return result;
}

/** Monta a lista de mensagens que vai para o modelo: prompt + histórico + pergunta. */
function montarMensagens(userMessage, conversationHistory = [], options = {}) {
  const systemPrompt = getCipherSystemPrompt(options.memory, options.trechos, options.listagemArquivos, options);
  if (options.manualRelatorio && systemPrompt?.content) {
    // Os marcadores vem de constante porque `descartarManual` recorta por eles.
    systemPrompt.content += `${MANUAL_INICIO}\n${options.manualRelatorio}\n${MANUAL_FIM}`;
  }
  const filteredHistory = conversationHistory.filter((m) => m.role !== "system");
  return [systemPrompt, ...filteredHistory, { role: "user", content: userMessage }];
}

/**
 * O /health do llama-server responde em milissegundos. Checar antes do chat
 * troca um timeout de minutos (servidor de pé mas modelo carregando) por um
 * erro imediato e claro.
 */
async function garantirModeloVivo() {
  const vivo = await localProvider.healthCheck();
  if (!vivo) {
    throw new AgentError(ERRO_MODELO_FORA, { primaryError: "llama-server nao esta respondendo" });
  }
}

/**
 * Preenche options.listagemArquivos quando as ferramentas estao ativas. Fica
 * aqui, e nao no server, para valer igual no /chat e no /chat/stream.
 */
async function comInventarioDeArquivos(options) {
  if (!ferramentasPara(options).length) return options;
  // Mesma razao do manual: a arvore de arquivos custa ~330 tokens de prefill.
  if (localProvider.ehFallback?.()) return options;
  try {
    return { ...options, listagemArquivos: await arquivos.arvoreResumida() };
  } catch (erro) {
    console.error("[Cipher] Nao consegui listar o espaco de arquivos:", erro.message);
    return options;
  }
}

async function processMessage(userMessage, conversationHistory = [], options = {}) {
  /* ⚠️ O inventario vem PRIMEIRO: a decisao do manual olha a sandbox para
     reconhecer pedido de ticket que nao cita "jrxml". Ver ehSobreRelatorio(). */
  const opcoes = comManualDeRelatorio(userMessage, await comInventarioDeArquivos(options));
  const messages = montarMensagens(userMessage, conversationHistory, opcoes);
  const startTime = Date.now();

  await garantirModeloVivo();

  try {
    const tools = ferramentasPara(options);
    const chamar = (msgs, extras = {}) =>
      localProvider.chat(msgs, {
        maxTokens: options.maxTokens,
        temperature: options.temperature,
        tools,
        ...extras,
      });

    const result = await resolverConversa(chamar, messages, {
      forcar: await devoForcarGeracao(userMessage, opcoes),
    });

    const latency = Date.now() - startTime;
    console.log(`[Cipher] ✓ Resposta local (${result.model}) em ${latency}ms`);
    return buildResponse(result, latency);
  } catch (erro) {
    if (erro.name === "AgentError") throw erro;
    console.error("[Cipher] ✗ Falha no modelo local:", erro.message);
    throw new AgentError(mensagemDaFalha(erro), {
      primaryError: erro.message,
      totalLatencyMs: Date.now() - startTime,
    });
  }
}

/**
 * Versão streaming: chama handlers.onDelta(trecho) a cada token e
 * handlers.onStart() quando a inferência começa. Falha depois do primeiro
 * token vira erro com parcial=true — o cliente já viu parte do texto.
 */
async function processMessageStream(userMessage, conversationHistory = [], options = {}, handlers = {}) {
  const onDelta = handlers.onDelta || (() => {});
  const onStart = handlers.onStart || (() => {});

  /* ⚠️ O inventario vem PRIMEIRO: a decisao do manual olha a sandbox para
     reconhecer pedido de ticket que nao cita "jrxml". Ver ehSobreRelatorio(). */
  const opcoes = comManualDeRelatorio(userMessage, await comInventarioDeArquivos(options));
  const messages = montarMensagens(userMessage, conversationHistory, opcoes);
  const startTime = Date.now();

  await garantirModeloVivo();

  let emitiu = false;
  try {
    onStart({ provider: "local" });
    const tools = ferramentasPara(options);
    const opcoesStream = {
      maxTokens: options.maxTokens,
      temperature: options.temperature,
      signal: options.signal,
      tools,
    };
    const aoReceber = (delta) => {
      emitiu = true;
      onDelta(delta);
    };

    const chamar = (msgs, extras = {}) =>
      localProvider.chatStream(msgs, { ...opcoesStream, ...extras }, aoReceber);

    const result = await resolverConversa(chamar, messages, {
      forcar: await devoForcarGeracao(userMessage, opcoes),
      rotulo: " (stream)",
      /* ⚠️ O aviso PRECISA ir pelo onDelta. O texto do modelo ja foi enviado
         token a token e esta na tela: nao da para corrigir `result.text` e
         esperar que o navegador releia. Sem isto o aviso so apareceria na
         conversa recarregada, que e tarde. */
      aoAvisar: aoReceber,
    });

    const latency = Date.now() - startTime;
    console.log(`[Cipher] ✓ Stream local (${result.model}) em ${latency}ms`);
    return buildResponse(result, latency);
  } catch (erro) {
    console.error("[Cipher] ✗ Falha no stream local:", erro.message);
    throw new AgentError(
      emitiu ? "A resposta foi interrompida no meio." : mensagemDaFalha(erro),
      { primaryError: erro.message, parcial: emitiu, totalLatencyMs: Date.now() - startTime }
    );
  }
}

// ─────────────────────────────────────────────────────────────
// EXTRAÇÃO DE MEMÓRIA
// ─────────────────────────────────────────────────────────────

const PROMPT_EXTRACAO = `Você extrai fatos duráveis sobre o usuário a partir de uma mensagem de chat.

Fato durável: nome, profissão, preferências estáveis, contexto pessoal ou de trabalho que continua valendo daqui a semanas. Exemplos: "Trabalha como analista de suporte", "Prefere respostas curtas", "Tem um projeto chamado Capital".
NÃO é fato durável: pedido pontual, pergunta, tarefa da conversa, conteúdo técnico genérico, estado passageiro.

Responda SOMENTE com um array JSON de strings em português, sem markdown e sem explicação. Cada fato em terceira pessoa, com no máximo 140 caracteres. Se não houver fato durável, responda [].`;

/**
 * Extrai fatos duráveis da mensagem do usuário. Melhor esforço: modelo fora
 * do ar ou JSON inválido devolvem lista vazia — a memória é um extra, nunca
 * pode derrubar o chat.
 */
async function extrairFatos(mensagemDoUsuario) {
  const vivo = await localProvider.healthCheck();
  if (!vivo) return [];

  try {
    const result = await localProvider.chat(
      [
        { role: "system", content: PROMPT_EXTRACAO },
        { role: "user", content: mensagemDoUsuario },
      ],
      { maxTokens: 200, temperature: 0 }
    );
    return parsearFatos(result.text);
  } catch (erro) {
    console.error("[Cipher] Extração de memória falhou:", erro.message);
    return [];
  }
}

/** Acha o primeiro array JSON no texto do modelo. Modelo pequeno às vezes envolve em prosa. */
function parsearFatos(texto) {
  const m = String(texto || "").match(/\[[\s\S]*\]/);
  if (!m) return [];
  try {
    const arr = JSON.parse(m[0]);
    if (!Array.isArray(arr)) return [];
    return arr
      .filter((f) => typeof f === "string")
      .map((f) => f.replace(/\s+/g, " ").trim())
      .filter(Boolean)
      .slice(0, 5);
  } catch (_) {
    return [];
  }
}

// ─────────────────────────────────────────────────────────────
// APRENDIZADO ENTRE CONVERSAS
// ─────────────────────────────────────────────────────────────

/* ⚠️ Este prompt e separado do PROMPT_EXTRACAO de proposito, e juntar os dois
   seria um erro: extrair FATO sobre o usuario e extrair LICAO sobre o proprio
   trabalho sao tarefas com criterios opostos. Fato e sobre quem ele e; licao e
   sobre o que o Cipher fez de errado. Num prompt unico o modelo mistura os dois
   e grava "o usuario pediu uma ficha" como licao, que e ruido puro.

   O retorno vazio e o caso COMUM, nao a excecao. A maioria das trocas de chat
   nao ensina nada durável, e a instrucao insiste nisso porque modelo tende a
   justificar a propria chamada produzindo alguma coisa. Memoria que aceita
   qualquer linha deixa de ser lida. */
const PROMPT_APRENDIZADO = `Você analisa uma troca de chat e extrai o que deve ser GRAVADO na memória de longo prazo do assistente.

Três níveis, e o nível decide onde a linha é guardada:

- "licao": o assistente ERROU nesta troca e o usuário corrigiu, reclamou, ou o resultado foi reprovado. Escreva o erro e a correção: "errei X porque Y, faça Z".
- "acerto": uma abordagem funcionou e vale repetir em caso parecido. Escreva o que funcionou e por quê.
- "fronteira": algo ficou sem resolver, travou, ou o assistente não soube. Escreva o que é e onde travou.

NÃO GRAVE (responda [] nesses casos, que são a maioria):
- Pergunta respondida normalmente, sem erro e sem descoberta.
- Fato sobre o usuário (nome, profissão, preferência). Isso tem outro lugar.
- Resumo do que foi conversado, ou elogio do usuário.
- Detalhe que só vale nesta conversa (nome de arquivo pontual, valor específico pedido).
- Conteúdo técnico genérico que o assistente já deveria saber.

Regras de escrita:
- Português, uma frase por linha, no máximo 200 caracteres.
- Específico o suficiente para mudar uma decisão futura. "Ser mais cuidadoso" não serve.
- NÃO cite nome de arquivo, caminho nem valor daquela conversa. A lição tem de valer para o próximo caso parecido, com outro arquivo. Escreva a CLASSE do problema ("arquivo com subrelatório"), não o exemplo ("pessoa_imprimir_3.jrxml").
- Nunca inclua senha, token, chave, e-mail nem caminho com credencial.

Responda SOMENTE um array JSON, sem markdown e sem explicação, no formato:
[{"nivel":"licao","texto":"...","reincideDe":null}]

REINCIDÊNCIA: se a lista de lições já registradas for mostrada e o erro desta troca for o MESMO erro de uma delas (mesmo que descrito com outras palavras), ponha o número dela em "reincideDe". Isso é mais importante que o texto: lição repetida não deve virar linha nova. Sem relação com nenhuma, use null.

⚠️ REINCIDÊNCIA EXIGE QUE O ERRO TENHA ACONTECIDO NESTA TROCA. A lista de lições é contexto para você NUMERAR um erro, nunca motivo para encontrar um. Se o assistente agiu certo nesta troca, responda [] mesmo que a lista contenha uma lição parecida com o assunto. Não marque "reincideDe" só porque o tema bate.

Não é erro, e portanto NÃO é lição:
- O assistente chamou a ferramenta certa e a ação foi executada com sucesso.
- O assistente recusou um pedido que fere o padrão, e explicou por quê.
- O assistente pediu o arquivo ou a informação que faltava antes de agir.
- O assistente classificou corretamente o tipo do arquivo.

Se não houver nada durável para gravar, responda [].`;

/**
 * Destila o aprendizado de uma troca e grava na camada do nivel.
 *
 * Melhor esforco, igual a extracao de memoria: modelo fora do ar, JSON inválido
 * ou nivel desconhecido viram lista vazia. Aprendizado e um extra e NUNCA pode
 * derrubar o chat nem atrasar a resposta (por isso o front chama isto depois de
 * receber a resposta, nao antes).
 */
async function destilarAprendizado({ pergunta, resposta }) {
  const vivo = await localProvider.healthCheck();
  if (!vivo) return { gravados: [], motivo: "MODELO_FORA" };

  /* As licoes ja registradas vao no pedido para o modelo poder apontar
     reincidencia por NUMERO. Sem esta lista ele nao tem como saber que o erro
     desta troca e o mesmo de duas semanas atras, e a deteccao cairia so na
     comparacao lexical, que erra quando a frase e reescrita (ver o comentario
     de `registrar` em aprendizado.js).

     Custo: as licoes entram duas vezes no orcamento quando esta rota roda (uma
     no prompt do chat, outra aqui). Cabe porque sao duas inferencias separadas,
     nao a mesma, e esta roda com o chat ja respondido. */
  const existentes = aprendizado.listarLicoes();
  const lista = existentes.length
    ? `\n\n=== LIÇÕES JÁ REGISTRADAS (contexto, NÃO fazem parte da troca) ===\nUse o número em "reincideDe" SOMENTE se o erro desta troca for o mesmo de uma delas. Tema parecido não basta.\n${existentes
        .map((l) => `${l.n}. ${l.texto}${l.vezes > 1 ? ` [já repetido ${l.vezes}x]` : ""}`)
        .join("\n")}`
    : "";

  /* ⚠️ A lista de licoes entra DEPOIS de um separador, fora do bloco da troca.
     Ate 2026-12-17 ela era concatenada direto no fim da resposta do assistente,
     e o modelo lia as licoes antigas como se fossem parte do que ele acabou de
     dizer. Medido em producao no mesmo dia: a mesma licao foi de 3x para 8x em
     cinco conversas, marcada como reincidente ate nas tres que ACERTARAM
     (inclusive a que gerou arquivo valido, aprovado pelo conferidor oficial).
     Linha reincidente e a mais protegida do despejo, entao a regra errada virou
     a mais dificil de sair, injetada em toda requisicao. */
  const troca =
    `=== TROCA A ANALISAR ===\nUsuário: ${pergunta}\n\nAssistente: ${resposta}\n=== FIM DA TROCA ===${lista}`;

  let bruto;
  try {
    const result = await localProvider.chat(
      [
        { role: "system", content: PROMPT_APRENDIZADO },
        { role: "user", content: troca },
      ],
      { maxTokens: 400, temperature: 0 }
    );
    bruto = result.text;
  } catch (erro) {
    console.error("[Cipher] Destilacao de aprendizado falhou:", erro.message);
    return { gravados: [], motivo: "ERRO_MODELO" };
  }

  const itens = parsearAprendizado(bruto);
  const gravados = [];

  for (const item of itens) {
    const r = aprendizado.registrar(item);
    if (r.acao !== "ignorada") gravados.push({ ...r, nivel: item.nivel });
  }

  return { gravados, avaliados: itens.length };
}

/** Acha o array JSON de objetos {nivel, texto}. Mesmo cuidado do parsearFatos. */
function parsearAprendizado(texto) {
  const m = String(texto || "").match(/\[[\s\S]*\]/);
  if (!m) return [];

  let arr;
  try {
    arr = JSON.parse(m[0]);
  } catch (_) {
    return [];
  }
  if (!Array.isArray(arr)) return [];

  const NIVEIS = new Set(["licao", "acerto", "fronteira"]);
  return arr
    .filter((o) => o && typeof o === "object")
    .map((o) => ({
      nivel: String(o.nivel || "").toLowerCase().trim(),
      texto: String(o.texto || "").replace(/\s+/g, " ").trim(),
      // Modelo as vezes devolve o numero como string ou como 0 para "nenhuma".
      reincideDe: Number.isFinite(Number(o.reincideDe)) && Number(o.reincideDe) >= 1
        ? Math.trunc(Number(o.reincideDe))
        : null,
    }))
    .filter((o) => NIVEIS.has(o.nivel) && o.texto.length >= 12)
    // Teto por troca: uma conversa que "aprende" 10 coisas quase sempre esta
    // produzindo ruido, e o teto da camada quente e disputado.
    .slice(0, 3);
}

// ─────────────────────────────────────────────────────────────
// HEALTH CHECK E HELPERS
// ─────────────────────────────────────────────────────────────

async function checkProvidersHealth() {
  const [local, modeloLocal, info] = await Promise.all([
    localProvider.healthCheck(),
    localProvider.modeloCarregado(),
    localProvider.infoModelo(),
  ]);

  return {
    local: local === true,
    localModel: modeloLocal,
    modelo: info || {},
    anyAvailable: local === true,
  };
}

function buildResponse(providerResult, latencyMs) {
  return {
    text: providerResult.text,
    toolCalls: providerResult.toolCalls || [],
    provider: "local",
    model: providerResult.model,
    latencyMs,
    usage: providerResult.usage || null,
    timestamp: new Date().toISOString(),
  };
}

class AgentError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = "AgentError";
    this.details = details;
    this.timestamp = new Date().toISOString();
  }
}

module.exports = {
  processMessage,
  processMessageStream,
  extrairFatos,
  destilarAprendizado,
  checkProvidersHealth,
  getCipherSystemPrompt,
  AgentError,
  /* Exportado para teste: parsear o JSON do modelo e o ponto que falha calado
     se o formato mudar, e nao da para cobrir sem subir o modelo. */
  parsearAprendizado,
  /* Exportados para `scripts/testar-relatorio.js`. As tres decisoes que fizeram
     um pedido de cliente terminar sem arquivo moram nelas, e nenhuma dava para
     testar sem subir o modelo. */
  ehSobreRelatorio,
  devoForcarGeracao,
  avisoDeArquivoNaoGerado,
  resolverConversa,
};
