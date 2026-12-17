/**
 * ============================================================
 * CIPHER CHAT — Acesso a arquivos (sandbox)
 * ============================================================
 * Da ao modelo local a capacidade de criar, ler, editar e apagar arquivos,
 * restrita a UMA raiz. Nada aqui executa nada: so mexe em texto no disco.
 *
 * Por que a sandbox e inegociavel: o modelo e um Qwen 3B quantizado. Ele erra
 * caminho e alucina nome de arquivo com frequencia bem maior que um modelo
 * grande. Sem raiz unica, um caminho inventado alcanca ~/Dev (projeto em
 * producao) e o vault do Obsidian. Com raiz unica, o pior caso e lixo numa
 * pasta descartavel.
 *
 * Segunda linha de defesa, no server.js: NADA aqui e chamado durante o chat.
 * O modelo apenas PROPOE; quem executa e o clique do usuario.
 * ============================================================
 */

const fs = require("fs");
const fsp = require("fs/promises");
const os = require("os");
const path = require("path");
const { getEnvString } = require("./config");
const jrxml = require("./jrxml");
const montadorA2O = require("./montador-a2o");
const a2oOficial = require("./a2o-oficial");
const aprendizado = require("./aprendizado");

/** Expande ~ no comeco do caminho, como o shell faz. */
function expandirTil(valor) {
  if (!valor) return valor;
  if (valor === "~") return os.homedir();
  if (valor.startsWith("~/")) return path.join(os.homedir(), valor.slice(2));
  return valor;
}

const RAIZ = path.resolve(
  expandirTil(getEnvString("CIPHER_ARQUIVOS_RAIZ") || path.join(os.homedir(), "Cipher-Arquivos"))
);

/**
 * Onde o apagar_arquivo deposita o que foi removido. O padrao e a Lixeira do
 * macOS, que e o caso desta maquina.
 *
 * ⚠️ Configuravel por causa do Debian do Sentinel: ali `~/.Trash` nao existe (o
 * servidor nao tem interface grafica) e a unit roda com `ProtectHome=read-only`,
 * entao o rename falharia com FALHA_AO_APAGAR e o apagar viraria um recurso
 * quebrado em producao. La a variavel aponta para /opt/cipher-lixeira.
 *
 * ⚠️ CORRECAO 2026-11-11: este bloco dizia que a Lixeira "tem de ficar no MESMO
 * volume da raiz, porque `rename` nao atravessa sistema de arquivos". A premissa
 * era certa e a conclusao, insuficiente: em producao as duas pastas ESTAVAM no
 * mesmo volume (device 2050 em ambas) e todo apagar falhava com EXDEV, porque o
 * `ReadWritePaths` da unit systemd transforma cada caminho em bind mount
 * separado. Nao havia como satisfazer a regra configurando melhor.
 *
 * O `apagarArquivo` agora cai para copiar-e-remover quando o rename da EXDEV,
 * entao volume diferente deixou de ser impedimento. A preferencia segue sendo
 * `rename`, que e atomico e instantaneo.
 */
const LIXEIRA = path.resolve(
  expandirTil(getEnvString("CIPHER_LIXEIRA") || path.join(os.homedir(), ".Trash"))
);

// Só texto. Sem binario, sem .app, sem nada que o macOS trate como executavel.
// O modelo pode escrever codigo (.js, .py, .sh) porque o Cipher nunca o executa —
// o arquivo fica parado ate voce abrir.
const EXTENSOES = new Set([
  ".md", ".txt", ".json", ".csv", ".tsv", ".log", ".yml", ".yaml",
  ".html", ".css", ".js", ".ts", ".jsx", ".tsx", ".py", ".sh", ".sql", ".xml", ".env",
  // .jrxml entrou em 2026-11-01, para o Cipher gerar relatorio do JasperReports.
  // E XML puro, nao executa nada, e o Cipher so grava texto: mesmo risco do .xml
  // que ja estava aqui. Sem esta linha o modelo gera o conteudo certo e a
  // sandbox recusa gravar com EXTENSAO_NAO_PERMITIDA, que e um erro confuso
  // porque o problema nao esta no que ele escreveu.
  ".jrxml",
]);

/* Teto por arquivo. Subiu de 512 KB para 1 MB em 2026-11-01: o maior .jrxml da
   empresa tem 768 KB e seria recusado no upload, que e justamente o arquivo que
   mais precisa ser migrado para o padrao. E texto puro e a sandbox nao executa
   nada, entao o risco de dobrar o teto e de disco, nao de seguranca. */
const MAX_BYTES = 1024 * 1024;
const MAX_ITENS_LISTAGEM = 200;
const MAX_CHARS_LEITURA = 20000;   // o contexto do 3B e 4096 tokens

// Indice automatico por pasta, no espirito do CLAUDE.md. E DERIVADO: nunca
// recebe linha nova, e reescrito inteiro a partir do que existe no disco, e as
// datas saem do filesystem. Log incremental duplicaria a verdade, e duas copias
// "mantidas em sincronia na mao" divergem (foi o bug v1.7.1 do Capital).
const NOME_INDICE = "CIPHER.md";

class ErroArquivo extends Error {
  constructor(mensagem, codigo = "ARQUIVO_INVALIDO") {
    super(mensagem);
    this.name = "ErroArquivo";
    this.codigo = codigo;
  }
}

/** Diz se um caminho existe DENTRO da raiz. Usado pelo upload para decidir
    entre criar e substituir sem vazar mensagem interna para a tela. */
async function existeCaminho(caminho) {
  try {
    await fsp.stat(resolverSeguro(caminho));
    return true;
  } catch (_) {
    return false;
  }
}

/** Cria a raiz se ainda nao existir. Idempotente. */
function garantirRaiz() {
  fs.mkdirSync(RAIZ, { recursive: true });
  return RAIZ;
}

/**
 * Converte caminho relativo vindo do modelo em absoluto DENTRO da raiz.
 * Recusa: caminho absoluto, escape por "..", e symlink que aponte para fora.
 *
 * O symlink e checado no ancestral existente mais proximo, nao no alvo: o
 * arquivo final pode nao existir ainda (caso do criar_arquivo), mas a pasta
 * que o contem existe e e ela que poderia estar apontando para fora.
 */
function resolverSeguro(caminhoRelativo) {
  const bruto = String(caminhoRelativo || "").trim();
  if (!bruto) throw new ErroArquivo("Caminho vazio.");
  if (bruto.includes("\0")) throw new ErroArquivo("Caminho invalido.");

  if (path.isAbsolute(bruto) || bruto.startsWith("~")) {
    throw new ErroArquivo(
      "Use caminho relativo ao espaco de arquivos do Cipher, sem barra no inicio e sem ~.",
      "FORA_DA_RAIZ"
    );
  }

  const alvo = path.resolve(RAIZ, bruto);
  if (alvo !== RAIZ && !alvo.startsWith(RAIZ + path.sep)) {
    throw new ErroArquivo("Esse caminho fica fora do espaco de arquivos do Cipher.", "FORA_DA_RAIZ");
  }

  let ancestral = path.dirname(alvo);
  while (ancestral.startsWith(RAIZ) && !fs.existsSync(ancestral)) {
    ancestral = path.dirname(ancestral);
  }
  if (fs.existsSync(ancestral)) {
    const real = fs.realpathSync(ancestral);
    const raizReal = fs.realpathSync(RAIZ);
    if (real !== raizReal && !real.startsWith(raizReal + path.sep)) {
      throw new ErroArquivo("Esse caminho sai da raiz por um atalho.", "FORA_DA_RAIZ");
    }
  }
  return alvo;
}

/**
 * O indice e derivado: qualquer edicao manual sumiria na proxima geracao.
 * Recusar na entrada e mais honesto que aceitar e sobrescrever depois.
 */
function recusarSeForIndice(alvo) {
  if (path.basename(alvo) === NOME_INDICE) {
    throw new ErroArquivo(
      `${NOME_INDICE} e gerado automaticamente pelo Cipher e nao pode ser alterado a mao.`,
      "ARQUIVO_RESERVADO"
    );
  }
}

function validarExtensao(alvo) {
  const ext = path.extname(alvo).toLowerCase();
  if (!EXTENSOES.has(ext)) {
    throw new ErroArquivo(
      `Extensao "${ext || "(nenhuma)"}" nao permitida. Permitidas: ${[...EXTENSOES].join(", ")}`,
      "EXTENSAO_NAO_PERMITIDA"
    );
  }
}

/**
 * `.jrxml` novo nao nasce por `criar_arquivo`: so pelas ferramentas oficiais.
 *
 * ⚠️ Isto fecha a PORTA DOS FUNDOS do montador, medida na bancada em
 * 2026-11-14. Pedido real ("inserir no relatorio de parcelas a coluna de
 * tomador") numa sandbox sem arquivo de origem: em vez de pedir o arquivo, o
 * modelo chamou `criar_arquivo` e escreveu um .jrxml do zero, com
 * `queryString` vazia, quatro fields inventados (`parcela`, `valor`,
 * `data_vencimento`, `tomador`), nenhum parametro do padrao, nenhum topbar e
 * nome de campo em snake_case. O arquivo passou no validador de XML e no de
 * padrao, porque nao havia cor nem fonte fora da lista para reprovar.
 *
 * Isso e exatamente o "arquivo valido e inutil" que o projeto combateu em
 * 11/11, por uma rota que nao tinha guarda nenhuma: TODAS as protecoes de
 * contrato vivem em `gerar_relatorio_a2o` e `gerar_ficha_a2o` (herdar
 * parametros e fields do backup sem mudar nome, classe nem ordem; recusar
 * ficha e composto; conferidor oficial). `criar_arquivo` aceita texto solto, e
 * texto solto nao tem como herdar contrato.
 *
 * E a resposta ao usuario dizia "nao encontrei o arquivo, me informe onde
 * esta" ENQUANTO gravava: quem le o chat nao fica sabendo que existe arquivo
 * novo no disco.
 *
 * Editar segue permitido: ali existe arquivo de origem, backup em `.backups/`
 * e o validador roda. O que nao pode e INVENTAR contrato do nada.
 */
function recusarJrxmlAvulso(alvo) {
  if (path.extname(alvo).toLowerCase() !== ".jrxml") return;
  throw new ErroArquivo(
    `.jrxml nao se escreve a mao por criar_arquivo: o contrato (parametros e fields) tem de ser ` +
      `herdado de um arquivo do padrao, com o mesmo nome, a mesma classe e a mesma ordem, e o ` +
      `topbar vem do gerador oficial. Use gerar_relatorio_a2o para LISTAGEM (tabela, uma linha ` +
      `por registro) ou gerar_ficha_a2o para FICHA (um registro por pagina). Se nao houver ` +
      `.jrxml de origem na pasta, PERGUNTE ao usuario qual arquivo serve de base em vez de ` +
      `montar um do zero: campo inventado quebra a emissao no servidor.`,
    "JRXML_EXIGE_FERRAMENTA"
  );
}

function validarTamanho(conteudo) {
  const bytes = Buffer.byteLength(String(conteudo ?? ""), "utf8");
  if (bytes > MAX_BYTES) {
    throw new ErroArquivo(`Conteudo grande demais (${bytes} bytes). Teto: ${MAX_BYTES}.`, "GRANDE_DEMAIS");
  }
}

/**
 * Tira a cerca de markdown que o modelo poe em volta do codigo.
 *
 * ⚠️ Medido em 2026-11-01: ao propor `criar_arquivo` com um script Python, o 3B
 * devolve o conteudo como "```python\n...\n```". O arquivo e gravado COM as
 * cercas e nao roda, e o erro que o Python mostra ("invalid syntax" na linha 1)
 * nao tem relacao obvia com a causa.
 *
 * So remove quando a cerca envolve o conteudo INTEIRO. Bloco de codigo no meio
 * de um .md e legitimo e fica intacto.
 */
function limparCercaDeCodigo(conteudo) {
  const texto = String(conteudo ?? "");
  const m = texto.match(/^\s*```[a-zA-Z0-9_-]*\r?\n([\s\S]*?)\r?\n?```\s*$/);
  return m ? m[1] : texto;
}

/**
 * Validacao especifica por tipo de arquivo, antes de gravar.
 *
 * ⚠️ Roda no CRIAR e no EDITAR, e nao so no criar: o caminho mais comum de um
 * .jrxml quebrar e o modelo editar um arquivo que estava bom. Validar so na
 * criacao daria a falsa sensacao de que o arquivo no disco esta sempre valido.
 *
 * Hoje so .jrxml tem regra. O resto passa direto: a sandbox nunca pretendeu ser
 * linter de linguagem, e validar .js ou .py exigiria parser por linguagem.
 */
function validarConteudoPorTipo(alvo, conteudo, { padraoA2O = false } = {}) {
  if (path.extname(alvo).toLowerCase() !== ".jrxml") return;
  try {
    jrxml.validar(conteudo, { padraoA2O });
  } catch (erro) {
    // Converte para ErroArquivo: o server.js responde 400 com a mensagem para
    // erro conhecido e 500 generico para o resto. A lista de problemas tem de
    // chegar ao usuario, senao ele nao sabe o que pedir para corrigir.
    throw new ErroArquivo(erro.message, "JRXML_INVALIDO");
  }
}

function relativo(alvo) {
  return path.relative(RAIZ, alvo) || ".";
}

// ─────────────────────────────────────────────────────────────
// OPERACOES
// ─────────────────────────────────────────────────────────────

async function listarPasta({ caminho = "." } = {}) {
  garantirRaiz();
  const alvo = caminho === "." || caminho === "" ? RAIZ : resolverSeguro(caminho);
  let entradas;
  try {
    entradas = await fsp.readdir(alvo, { withFileTypes: true });
  } catch (erro) {
    if (erro.code === "ENOENT") throw new ErroArquivo("Essa pasta nao existe.", "NAO_ENCONTRADO");
    throw erro;
  }
  const itens = entradas
    .filter((e) => !e.name.startsWith(".") && e.name !== NOME_INDICE)
    .slice(0, MAX_ITENS_LISTAGEM)
    .map((e) => ({ nome: e.name, tipo: e.isDirectory() ? "pasta" : "arquivo" }));
  return { caminho: relativo(alvo), itens, total: itens.length };
}

async function lerArquivo({ caminho } = {}) {
  garantirRaiz();
  const alvo = resolverSeguro(caminho);
  let conteudo;
  try {
    conteudo = await fsp.readFile(alvo, "utf8");
  } catch (erro) {
    if (erro.code === "ENOENT") throw new ErroArquivo("Esse arquivo nao existe.", "NAO_ENCONTRADO");
    if (erro.code === "EISDIR") throw new ErroArquivo("Isso e uma pasta, nao um arquivo.", "E_PASTA");
    throw erro;
  }
  /* ⚠️ .jrxml grande vira ESPECIFICACAO, nao XML truncado.
     Medido em 2026-11-01 nos 175 arquivos da empresa: a media tem 17 mil tokens
     e o contexto do modelo e de 8.192. Devolver os primeiros 20 mil caracteres
     seria pior que inutil: o modelo veria o cabecalho e metade das bandas, nao
     saberia que falta o resto, e completaria inventando.
     O resumo entrega o contrato (parametros, campos), o inventario (rotulos e
     expressoes por secao) e a lista do que corrigir ao migrar, em ~1.400 tokens
     para um arquivo de 54 KB: 92% menos. O layout antigo NAO vem de proposito,
     porque o objetivo e refazer no padrao A2O. */
  const ehJrxml = path.extname(alvo).toLowerCase() === ".jrxml";

  /* ⚠️ O veredito de formato acompanha a LEITURA, e nao apenas o inventario do
     prompt, e a diferenca e de POSICAO. Medido em 2026-11-16: com o rotulo so
     no inventario (que entra antes do perfil e das licoes, na parte mais fraca
     do prompt), o modelo acertava "COMPOSTO" em 2 de 4 tentativas e parava de
     citar o sinal que decide. O retorno da ferramenta entra DEPOIS da pergunta,
     pelo laco de leitura, que e a posicao de maior peso — a mesma medicao de
     25/09 que mandou o perfil para o fim do prompt.

     Calculado sobre o arquivo INTEIRO, antes de qualquer truncamento ou resumo:
     e exatamente isso que o modelo nao consegue fazer sozinho, porque um
     `<subreport>` no fim do arquivo fica fora do pedaco que ele le. */
  const formato = ehJrxml ? formatoDe(conteudo) : null;
  const vereditoDeFormato = formato
    ? `Formato deste arquivo, calculado pelo sistema sobre o XML completo: ` +
      `${formato.tipo.toUpperCase()}. Sinais: ${formato.subreports} subreport, ` +
      `${formato.componentes} componente aninhado, ${formato.imagens} imagem, ` +
      `${formato.alturaCabecalho ? `cabecalho de coluna ${formato.alturaCabecalho}px` : "sem cabecalho de coluna"}, ` +
      `detalhe ${formato.alturaDetalhe}px. ` +
      /* ⚠️ Para COMPOSTO a PROIBICAO vem primeiro, antes da explicacao, e a
         ordem foi medida em 16/11/2026. Com a justificativa na frente e a
         instrucao no fim do paragrafo, o modelo usava a classificacao correta
         ("COMPOSTO, conforme identificado pelo sistema") e terminava a resposta
         recomendando `gerar_ficha_a2o` de qualquer forma, em 4 de 4 tentativas.
         Ele le o bloco inteiro e aplica o comeco. */
      (formato.tipo === "composto"
        ? /* ⚠️ Quando o arquivo E a base de uma ficha oficial, recusar e calar
             sobre ela e o mesmo erro de forma do antigo "aponte o _ficha.py":
             dizer o que nao serve e omitir o que serve. Medido num teste do
             usuario em 2026-12-17 com `pessoa_imprimir_3.jrxml`, que e o BACKUP
             lido pelo `_gerar_pessoa.py`: a recusa estava correta sobre
             CONVERTER (2 subrelatorios, nenhuma ferramenta os reproduz) e
             inutil na pratica, porque a ficha oficial daquele mesmo documento
             sai em segundos. A oferta vai como ALTERNATIVA declarada, nunca
             como conversao do anexo. */
          (a2oOficial.baseDoArquivo(caminho)
            ? /* ⚠️ A frase aqui dizia "nao e uma conversao do arquivo enviado", e
                 isso ENGANOU o usuario em 2026-12-17: soou como "e outro
                 documento", quando a ficha oficial e justamente este mesmo
                 documento com os subrelatorios achatados em lista interna.
                 Medido no `pessoa_imprimir_1-a2o.jrxml` que o Cipher entregou:
                 0 subreport, 20 referencias a jr:list, 5 subDataset no proprio
                 arquivo, com `pessoaBanco` e `pessoaTelefone` dentro. E
                 exatamente "layout unico sem usar os subs". Descrever o que
                 existe como se fosse outra coisa faz o usuario recusar a
                 solucao certa. */
              `Chame gerar_ficha_a2o com base "${a2oOficial.baseDoArquivo(caminho)}" assim que o ` +
              `usuario confirmar. NAO chame gerar_relatorio_a2o nem ficha_a2o_de_arquivo. ` +
              `Explique assim, em uma frase: a ficha oficial desta base E este mesmo documento ` +
              `em ARQUIVO UNICO, com os ${formato.subreports} subrelatorio(s) substituidos por ` +
              `lista interna (jr:list com subDataset no proprio arquivo), sem .jasper externo. ` +
              `Nao diga que e "outro documento" nem que "nao e conversao": e o achatamento do ` +
              `que ele enviou, feito pelo gerador oficial. O que muda e que o conteudo das ` +
              `listas vem do padrao, nao copiado deste arquivo.`
            : /* ⚠️ Era "nao recomende ferramenta nenhuma". Mudou em 2026-12-17
                 por decisao do usuario: sem modelo oficial, a Cipher tem de
                 ajustar o relatorio do mesmo jeito. O que nao muda e a
                 honestidade: os campos DENTRO dos subrelatorios sao
                 desconhecidos (o .jrxml deles nao esta no repositorio e a
                 colecao vem como java.util.List sem tipo), entao o corpo sai no
                 padrao e a omissao vai DECLARADA, com o nome de cada colecao.
                 Omissao declarada o usuario corrige; omissao silenciosa ele
                 descobre no cliente. */
              `Chame ficha_a2o_de_arquivo com origem ${caminho ? `"${caminho}"` : "este arquivo"}. ` +
              `Ela leva o CORPO PRINCIPAL ao padrao A2O em arquivo unico. ` +
              `AVISE na mesma resposta, antes de qualquer outra coisa, que os ` +
              `${formato.subreports || formato.componentes} bloco(s) de subrelatorio NAO entram: ` +
              `os campos de dentro deles nao estao neste arquivo nem no repositorio, e inventa-los ` +
              `daria um .jrxml que abre e esta errado. O retorno da ferramenta traz a lista do que ` +
              `ficou de fora em "omitido"; repita esses nomes ao usuario. ` +
              `Nao chame gerar_relatorio_a2o: ele faz tabela e recusa isto.`)
        : formato.tipo === "ficha"
          ? `gerar_relatorio_a2o recusa este formato; a ficha do padrao sai por gerar_ficha_a2o.`
          : `gerar_relatorio_a2o atende este arquivo.`) +
      ` Se o usuario perguntar o tipo, responda por este veredito e cite os sinais acima; ` +
      `nao reclassifique pelo XML, que voce esta vendo em parte.`
    : null;

  if (ehJrxml && conteudo.length > MAX_CHARS_LEITURA) {
    return {
      caminho: relativo(alvo),
      /* O caminho vai junto porque o resumo monta a instrucao de `herdarDe` com
         ele. Sem isso a instrucao sai generica ("o arquivo que voce leu") e o
         modelo volta a esquecer o argumento. */
      conteudo: jrxml.resumir(conteudo, { caminho: relativo(alvo) }),
      resumido: true,
      truncado: false,
      formato: formato.tipo,
      aviso:
        `Arquivo de ${Math.round(conteudo.length / 1024)} KB, grande demais para o contexto. ` +
        `Acima esta a ESPECIFICACAO extraida (contrato, secoes e o que fazer), nao o XML. ` +
        `Siga a secao "O que fazer" do resumo. ${vereditoDeFormato}`,
    };
  }

  const truncado = conteudo.length > MAX_CHARS_LEITURA;
  return {
    caminho: relativo(alvo),
    conteudo: truncado ? conteudo.slice(0, MAX_CHARS_LEITURA) : conteudo,
    truncado,
    ...(formato ? { formato: formato.tipo, aviso: vereditoDeFormato } : {}),
  };
}

/**
 * ⚠️ `origem` e o SEGUNDO parametro de proposito, e isso e o que o torna
 * seguro: `executarFerramenta` chama `executar(args)` com um argumento so, e
 * `args` e o JSON que vem do modelo. Nao existe forma de o modelo definir
 * `origem` — ele nao controla a posicao dos parametros, so o conteudo do
 * objeto. Uma flag DENTRO de `args` seria burlavel, e foi assim que a primeira
 * versao desta guarda nasceu errada.
 *
 * "usuario" significa escrita que o PROPRIO usuario pediu, com arquivo e nome
 * escolhidos por ele: hoje so o upload, onde o clique e o proprio envio.
 */
async function criarArquivo({ caminho, conteudo = "", ...opcoes } = {}, origem = "modelo") {
  garantirRaiz();
  conteudo = limparCercaDeCodigo(conteudo);
  const alvo = resolverSeguro(caminho);
  recusarSeForIndice(alvo);
  validarExtensao(alvo);
  /* ⚠️ A guarda vale para o MODELO, nunca para o upload, e essa distincao
     custou uma regressao em producao em 2026-11-14: a versao anterior recusava
     todo .jrxml aqui, e a rota `/arquivos/upload` grava por esta mesma funcao.
     Resultado: o usuario deixou de conseguir subir .jrxml, que e o PONTO DE
     ENTRADA do fluxo inteiro do montador A2O ("subi o arquivo e pedi a versao
     nova"). Eu li o `criarArquivo` e nao procurei quem mais o chamava.

     A guarda continua existindo porque o problema que ela resolve e real: o
     modelo escrevendo .jrxml a mao contorna a heranca de contrato. Mas quem
     sobe um arquivo proprio nao esta inventando contrato nenhum, e o arquivo
     que sobe e justamente o que ainda esta FORA do padrao. */
  if (origem !== "usuario") recusarJrxmlAvulso(alvo);
  validarTamanho(conteudo);
  validarConteudoPorTipo(alvo, conteudo, { padraoA2O: opcoes.padraoA2O !== false });

  await fsp.mkdir(path.dirname(alvo), { recursive: true });
  try {
    // wx falha se o arquivo ja existe: criar nunca sobrescreve em silencio.
    await fsp.writeFile(alvo, String(conteudo), { encoding: "utf8", flag: "wx" });
  } catch (erro) {
    if (erro.code === "EEXIST") {
      throw new ErroArquivo("Ja existe um arquivo nesse caminho. Use editar_arquivo.", "JA_EXISTE");
    }
    throw erro;
  }
  return { caminho: relativo(alvo), bytes: Buffer.byteLength(String(conteudo), "utf8") };
}

async function editarArquivo({ caminho, conteudo = "", ...opcoes } = {}) {
  garantirRaiz();
  conteudo = limparCercaDeCodigo(conteudo);
  const alvo = resolverSeguro(caminho);
  recusarSeForIndice(alvo);
  validarExtensao(alvo);
  validarTamanho(conteudo);
  /* ⚠️ Esta linha FALTAVA e o buraco era real, nao teorico: em 2026-11-01 o
     modelo propos substituir um .jrxml pelo SCRIPT PYTHON que deveria gera-lo,
     o usuario confirmou e o arquivo foi sobrescrito. A validacao existia so no
     criarArquivo, e editar e justamente o caminho perigoso, porque destroi
     conteudo que ja estava certo. O backup em .backups/ salvou o original, mas
     a guarda tem de impedir antes. */
  validarConteudoPorTipo(alvo, conteudo, { padraoA2O: opcoes.padraoA2O !== false });

  let anterior = null;
  try {
    anterior = await fsp.readFile(alvo, "utf8");
  } catch (erro) {
    if (erro.code === "ENOENT") throw new ErroArquivo("Esse arquivo nao existe. Use criar_arquivo.", "NAO_ENCONTRADO");
    throw erro;
  }

  // Backup antes de sobrescrever: a unica forma de desfazer o erro do modelo.
  const backupDir = path.join(RAIZ, ".backups");
  await fsp.mkdir(backupDir, { recursive: true });
  const carimbo = new Date().toISOString().replace(/[:.]/g, "-");
  const backup = path.join(backupDir, `${path.basename(alvo)}.${carimbo}`);
  await fsp.writeFile(backup, anterior, "utf8");

  await fsp.writeFile(alvo, String(conteudo), "utf8");
  return {
    caminho: relativo(alvo),
    bytes: Buffer.byteLength(String(conteudo), "utf8"),
    backup: relativo(backup),
  };
}

/**
 * Apagar = mover para a Lixeira do macOS, nunca unlink. O rename so funciona no
 * mesmo volume; a home e a Lixeira do usuario estao no mesmo, entao serve.
 */
async function apagarArquivo({ caminho } = {}) {
  garantirRaiz();
  const alvo = resolverSeguro(caminho);
  recusarSeForIndice(alvo);
  if (alvo === RAIZ) throw new ErroArquivo("Nao da para apagar a raiz.", "FORA_DA_RAIZ");

  // O tamanho e guardado porque o fallback de EXDEV abaixo o compara com o da
  // copia; sem isto seria um segundo stat do mesmo arquivo.
  let infoAlvo;
  try {
    infoAlvo = await fsp.stat(alvo);
  } catch (erro) {
    if (erro.code === "ENOENT") throw new ErroArquivo("Esse caminho nao existe.", "NAO_ENCONTRADO");
    throw erro;
  }

  // No macOS a Lixeira sempre existe; no Debian do servidor a pasta e nossa e
  // pode nao existir ainda. Idempotente.
  //
  // ⚠️ Dentro do try: com CIPHER_LIXEIRA ausente o default cai em ~/.Trash, e a
  // unit roda com ProtectHome=true, entao o mkdir lanca EPERM cru. Fora do try
  // isso saia como 500 "Nao consegui concluir a acao", que nao diz nada; aqui
  // vira FALHA_AO_APAGAR com o motivo real na mensagem.
  const nome = path.basename(alvo);
  let destino;
  try {
    fs.mkdirSync(LIXEIRA, { recursive: true });
  } catch (erro) {
    throw new ErroArquivo(`Nao consegui preparar a Lixeira (${LIXEIRA}): ${erro.message}`, "FALHA_AO_APAGAR");
  }
  destino = path.join(LIXEIRA, nome);
  if (fs.existsSync(destino)) {
    const carimbo = new Date().toISOString().replace(/[:.]/g, "-");
    destino = path.join(LIXEIRA, `${nome}.${carimbo}`);
  }
  try {
    await fsp.rename(alvo, destino);
  } catch (erro) {
    /* ⚠️ EXDEV em producao, medido em 2026-11-11: apagar estava 100% quebrado
       no Sentinel e nunca funcionou lá.

       O diagnostico obvio esta ERRADO. `df` e `stat -c %d` de fora mostram
       /opt/cipher-arquivos e /opt/cipher-lixeira no MESMO device (2050,
       /dev/sda2), e o comentario do LIXEIRA ja exigia mesmo volume — exigencia
       que a configuracao respeita. A causa e o `ProtectSystem=strict` +
       `ReadWritePaths` da unit: o systemd monta cada caminho de ReadWritePaths
       como um BIND MOUNT separado dentro do namespace do servico, e `rename`
       entre bind mounts distintos da EXDEV mesmo no mesmo disco. De fora do
       namespace nao da para ver isso.

       Copiar e remover resolve em qualquer topologia de mount, e nao e so um
       remendo para o systemd: vale para lixeira em outro disco ou em rede.

       A ordem importa: copia, confere o tamanho, e so entao remove o original.
       Invertida, uma falha no meio perderia o arquivo — e apagar aqui nunca
       pode destruir dado, porque a Lixeira e justamente a rede de seguranca. */
    if (erro.code !== "EXDEV") {
      throw new ErroArquivo(`Nao consegui mover para a Lixeira: ${erro.message}`, "FALHA_AO_APAGAR");
    }
    try {
      await fsp.copyFile(alvo, destino);
      const copia = await fsp.stat(destino);
      if (copia.size !== infoAlvo.size) {
        await fsp.unlink(destino).catch(() => {});
        throw new Error(`copia saiu com ${copia.size} bytes, original tem ${infoAlvo.size}`);
      }
      await fsp.unlink(alvo);
    } catch (erroCopia) {
      throw new ErroArquivo(
        `Nao consegui mover para a Lixeira: ${erroCopia.message}`,
        "FALHA_AO_APAGAR"
      );
    }
  }
  return { caminho: relativo(alvo), destino: "Lixeira" };
}

// ─────────────────────────────────────────────────────────────
// INDICE AUTOMATICO (CIPHER.md)
// ─────────────────────────────────────────────────────────────

/**
 * Assunto do arquivo, tirado do proprio conteudo: primeiro titulo markdown, ou
 * a primeira linha com texto. Sem IA — e instantaneo e nunca inventa.
 */
function extrairAssunto(conteudo) {
  const linhas = String(conteudo || "").split("\n");
  const titulo = linhas.find((l) => /^#{1,6}\s+\S/.test(l));
  const escolhida = titulo || linhas.find((l) => l.trim().length > 0) || "";
  return escolhida
    .replace(/^#{1,6}\s+/, "")
    .replace(/[|`*_]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
}

function dataCurta(valor) {
  const d = new Date(valor);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric" });
}

function formatarTamanho(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

/**
 * Reescreve o CIPHER.md de UMA pasta a partir do que existe nela agora.
 * Pasta sem arquivo proprio nao ganha indice, e o indice velho e removido.
 */
async function gerarIndiceDaPasta(dirAbs) {
  let entradas;
  try {
    entradas = await fsp.readdir(dirAbs, { withFileTypes: true });
  } catch (_) {
    return null;
  }

  const arquivosDaPasta = [];
  const subpastas = [];

  for (const e of entradas) {
    if (e.name.startsWith(".") || e.name === NOME_INDICE) continue;
    if (e.isDirectory()) { subpastas.push(e.name); continue; }

    const abs = path.join(dirAbs, e.name);
    let info;
    try { info = await fsp.stat(abs); } catch (_) { continue; }

    let assunto = "";
    if (info.size <= MAX_BYTES) {
      try { assunto = extrairAssunto(await fsp.readFile(abs, "utf8")); } catch (_) { assunto = ""; }
    }
    arquivosDaPasta.push({
      nome: e.name,
      assunto: assunto || "(sem título)",
      criado: dataCurta(info.birthtime || info.mtime),
      alterado: dataCurta(info.mtime),
      tamanho: formatarTamanho(info.size),
    });
  }

  const indiceAbs = path.join(dirAbs, NOME_INDICE);

  if (!arquivosDaPasta.length && !subpastas.length) {
    await fsp.rm(indiceAbs, { force: true });
    return null;
  }

  const ehRaiz = path.resolve(dirAbs) === RAIZ;
  const rotulo = ehRaiz
    ? "do espaço de arquivos"
    : `da pasta \`${path.relative(RAIZ, dirAbs)}/\``;

  const linhas = [
    `# ${NOME_INDICE}`,
    "",
    `Índice ${rotulo}, mantido pelo Cipher.`,
    "",
    "> Este arquivo é gerado automaticamente a cada ação confirmada e reescrito por",
    "> inteiro. Não edite à mão: a próxima geração descarta a alteração.",
    "",
    `Última geração: ${new Date().toLocaleString("pt-BR")}`,
    "",
  ];

  if (arquivosDaPasta.length) {
    linhas.push(`## Arquivos (${arquivosDaPasta.length})`, "");
    linhas.push("| Arquivo | Assunto | Criado | Alterado | Tamanho |");
    linhas.push("|---|---|---|---|---|");
    for (const a of arquivosDaPasta.sort((x, y) => x.nome.localeCompare(y.nome))) {
      linhas.push(`| \`${a.nome}\` | ${a.assunto} | ${a.criado} | ${a.alterado} | ${a.tamanho} |`);
    }
    linhas.push("");
  }

  if (subpastas.length) {
    linhas.push(`## Subpastas (${subpastas.length})`, "");
    for (const s of subpastas.sort()) {
      // Pasta vazia nao tem indice proprio: apontar para um arquivo que nao
      // existe seria pior que nao apontar.
      const temIndice = fs.existsSync(path.join(dirAbs, s, NOME_INDICE));
      linhas.push(
        temIndice
          ? `- \`${s}/\` (índice próprio em \`${s}/${NOME_INDICE}\`)`
          : `- \`${s}/\` (vazia)`
      );
    }
    linhas.push("");
  }

  await fsp.writeFile(indiceAbs, linhas.join("\n"), "utf8");
  return path.relative(RAIZ, indiceAbs);
}

/**
 * Regenera o indice da pasta afetada e o de cada ancestral ate a raiz: mexer em
 * "projetos/site/index.html" muda a contagem que aparece no indice da raiz.
 */
async function atualizarIndices(caminhoRelativo) {
  garantirRaiz();
  const alvoAbs = path.resolve(RAIZ, caminhoRelativo || ".");
  let dir = fs.existsSync(alvoAbs) && fs.statSync(alvoAbs).isDirectory() ? alvoAbs : path.dirname(alvoAbs);

  const gerados = [];
  while (dir.startsWith(RAIZ)) {
    if (fs.existsSync(dir)) {
      const gerado = await gerarIndiceDaPasta(dir);
      if (gerado) gerados.push(gerado);
    }
    if (path.resolve(dir) === RAIZ) break;
    dir = path.dirname(dir);
  }
  return gerados;
}

// ─────────────────────────────────────────────────────────────
// FERRAMENTAS EXPOSTAS AO MODELO
// ─────────────────────────────────────────────────────────────

/**
 * Gera um .jrxml COMPLETO no padrao A2O a partir de uma especificacao.
 *
 * ⚠️ O modelo NAO escreve o XML aqui: ele descreve o relatorio e o
 * montador-a2o.js produz o arquivo. Essa divisao e o que torna o resultado
 * confiavel. Nas quatro rodadas de treino de 2026-11-01 o 3B acertou a forma e
 * errou o conteudo quando escrevia codigo; descrevendo dados ele acerta,
 * porque e a tarefa em que modelo pequeno e bom.
 *
 * O arquivo sai pronto para baixar e testar no servidor.
 */
/**
 * Extrai parametros e campos de um .jrxml existente, para o novo herdar o
 * contrato sem o modelo precisar transcrever nada.
 */
async function contratoDe(caminho) {
  const alvo = resolverSeguro(caminho);
  const xml = await fsp.readFile(alvo, "utf8");
  const parametros = [...xml.matchAll(/<parameter name="([^"]+)"[^>]*class="([^"]+)"/g)]
    .map((m) => ({ nome: m[1], classe: m[2] }));
  const campos = [...xml.matchAll(/<field name="([^"]+)"[^>]*class="([^"]+)"/g)]
    .map((m) => ({ nome: m[1], classe: m[2] }));
  // Dedup por nome: subDataset repete parametro, e nome duplicado quebra a
  // compilacao com "Duplicate declaration".
  const unico = (lista) => [...new Map(lista.map((x) => [x.nome, x])).values()];
  return { parametros: unico(parametros), campos: unico(campos), formato: formatoDe(xml) };
}

/**
 * Que TIPO de relatorio e este .jrxml: listagem, ficha ou composto.
 *
 * ⚠️ Nasceu em 2026-11-11 de um caso real. O `pessoa_imprimir_3.jrxml` e uma
 * FICHA (detail de 106px, 2 subreports, 2 imagens, 56 textFields) e o montador
 * aceitou transformar aquilo numa tabela de 3 colunas. O arquivo saiu valido e
 * inutil: nao era o mesmo documento.
 *
 * Medido no acervo da A2O no mesmo dia, 222 arquivos:
 *   114 (51%) FICHA      - o montador NAO cobre
 *    69 (31%) LISTAGEM   - cobre
 *    39 (18%) COMPOSTO   - NAO cobre
 *
 * Ou seja: 69% das entradas reais sao de tipo que o montador nao faz, e antes
 * disto ele nao recusava nenhuma. Gerar saida ruim e pior que recusar, porque
 * so se descobre o erro abrindo no JasperSoft Studio.
 *
 * A classificacao e por HEURISTICA de banda, nao por declaracao: o .jrxml nao
 * diz o que ele e. Listagem tem columnHeader preenchido e detail baixo (uma
 * linha por registro); ficha tem detail alto; composto tem subreport ou
 * componentElement, independentemente do resto.
 */
/* Sinonimos de dominio que distancia de texto NAO acha. O modelo pede o nome
   generico ("nome", "email") e o sistema da A2O usa o nome do negocio
   ("razaoSocial", "enderecoEletronico"). Sem esta tabela, `nome` -> `natureza`
   seria o palpite mais proximo por letras, que e pior que nao sugerir. */
const SINONIMOS = {
  nome: ["razaoSocial", "nomeFantasia", "pessoa", "descricao"],
  email: ["enderecoEletronico", "eMail", "emailContato"],
  telefone: ["fone", "telefone1", "celular", "contato"],
  documento: ["cnpjCpf", "cpfCnpj", "inscricao"],
  cpf: ["cnpjCpf", "cpfCnpj"],
  cnpj: ["cnpjCpf", "cpfCnpj"],
  valor: ["vlrTotal", "valorTotal", "vlrLiquido"],
  total: ["vlrTotal", "valorTotal"],
  data: ["dtEmissao", "dtCadastro", "data"],
  cidade: ["cidade", "municipio"],
};

/** Normaliza para comparar: minusculas, sem acento e sem separador. */
function chave(txt) {
  return String(txt).normalize("NFD").replace(/[̀-ͯ]/g, "")
    .toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * O campo do contrato mais parecido com o que foi pedido, ou null.
 *
 * Tres passadas, da mais confiavel para a menos: sinonimo de dominio, prefixo
 * ou conteudo, e por fim distancia de edicao com teto. O teto existe para nao
 * sugerir bobagem: sem ele, `email` viraria `cep` e a sugestao erraria com a
 * mesma confianca com que acerta.
 */
function campoMaisProximo(pedido, disponiveis) {
  const alvo = chave(pedido);
  const mapa = new Map(disponiveis.map((d) => [chave(d), d]));

  for (const candidato of SINONIMOS[alvo] || []) {
    const achado = mapa.get(chave(candidato));
    if (achado) return achado;
  }

  for (const [k, original] of mapa) {
    if (k.startsWith(alvo) || alvo.startsWith(k) || k.includes(alvo)) return original;
  }

  let melhor = null;
  let menor = Infinity;
  for (const [k, original] of mapa) {
    const d = distancia(alvo, k);
    if (d < menor) { menor = d; melhor = original; }
  }
  // Teto proporcional: ate 40% do tamanho do nome pedido.
  return menor <= Math.max(2, Math.floor(alvo.length * 0.4)) ? melhor : null;
}

/** Levenshtein, iterativo e sem dependencia. */
function distancia(a, b) {
  const linha = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let anterior = linha[0];
    linha[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const temp = linha[j];
      linha[j] = Math.min(
        linha[j] + 1,
        linha[j - 1] + 1,
        anterior + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
      anterior = temp;
    }
  }
  return linha[b.length];
}

/**
 * Recusa o pedido quando o arquivo de origem nao e uma listagem.
 *
 * ⚠️ Recusar e a ESCOLHA, nao uma limitacao a contornar. O montador produz
 * tabela: cabecalho, grade de colunas, totais. Ficha e composto sao outro
 * documento, e convertido vira um arquivo que ABRE no JasperSoft Studio e nao
 * serve para nada — o pior tipo de saida, porque passa na validacao de XML e
 * so falha na frente do usuario.
 *
 * A mensagem diz o QUE foi detectado e PARA ONDE ir, porque a alternativa
 * existe: o `_ficha.py` cobre ficha, imagem e layout aninhado.
 */
function recusarSeNaoForListagem(formato, nomeArquivo) {
  if (!formato || formato.tipo === "listagem") return;

  const detalhe = [];
  if (formato.subreports) detalhe.push(`${formato.subreports} subreport(s)`);
  if (formato.componentes) detalhe.push(`${formato.componentes} componente(s) aninhado(s)`);
  if (formato.imagens) detalhe.push(`${formato.imagens} imagem(ns)`);
  if (formato.alturaDetalhe > 40) detalhe.push(`banda de detalhe com ${formato.alturaDetalhe}px`);
  if (!formato.alturaCabecalho) detalhe.push("sem cabecalho de coluna");

  const comoE = formato.tipo === "composto"
    ? "um relatorio COMPOSTO (tem subrelatorio ou lista aninhada)"
    : "uma FICHA (um registro por pagina, nao uma tabela)";

  /* ⚠️ Esta mensagem mandava "use o _ficha.py", e em 2026-12-17 ela derrubou um
     teste do usuario em producao: ele subiu `relcustoveiculo_21.jrxml` (ficha),
     o modelo propos `gerar_relatorio_a2o`, ele clicou em Executar e levou 400
     com a recomendacao de rodar script a mao. Para FICHA existe
     `ficha_a2o_de_arquivo` desde hoje, e ela resolve o caso em uma chamada.
     Mensagem de recusa tem de nomear a ferramenta que SERVE, senao o modelo
     fica sem saida boa e o usuario fica sem arquivo. */
  const saida = formato.tipo === "composto"
    ? `Converter composto exige um gerador novo em agents/: o .jrxml dos subrelatorios nao ` +
      `esta no repositorio e a colecao e declarada java.util.List sem tipo.`
    : `Chame ficha_a2o_de_arquivo com origem "${nomeArquivo}": ela leva ESTA ficha ao padrao ` +
      `A2O, copiando os parametros, os campos e as secoes do proprio arquivo.`;

  throw new ErroArquivo(
    `NAO insista nesta ferramenta. "${nomeArquivo}" e ${comoE}: ${detalhe.join(", ")}. ` +
      `${saida} ` +
      `Este montador so gera LISTAGEM (tabela com colunas, cabecalho e totais), ` +
      `e converter ficha em tabela produz um arquivo valido mas inutil. ` +
      `Se a intencao era mesmo uma listagem NOVA a partir dos campos dele, ` +
      `peca explicitamente "gere uma listagem nova usando os campos de ${nomeArquivo}".`,
    "FORMATO_NAO_SUPORTADO"
  );
}

function formatoDe(xml) {
  const alturaDa = (tag) => {
    const bloco = xml.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`));
    if (!bloco) return 0;
    const banda = bloco[1].match(/<band[^>]*height="(\d+)"/);
    return banda ? Number(banda[1]) : 0;
  };

  const subreports = (xml.match(/<subreport[\s>]/g) || []).length;
  const componentes = (xml.match(/<componentElement[\s>]/g) || []).length;
  const imagens = (xml.match(/<image[\s>]/g) || []).length;
  const alturaCabecalho = alturaDa("columnHeader");
  const alturaDetalhe = alturaDa("detail");

  let tipo;
  if (subreports || componentes) tipo = "composto";
  else if (alturaCabecalho > 0 && alturaDetalhe > 0 && alturaDetalhe <= 40) tipo = "listagem";
  else tipo = "ficha";

  return { tipo, subreports, componentes, imagens, alturaCabecalho, alturaDetalhe };
}

/**
 * O `.jrxml` mais recente da raiz que NAO foi gerado por este montador, ou
 * `null`. Devolve `{nome, mtime, xml}`.
 *
 * ⚠️ Existe como helper porque agora tem DOIS consumidores: o palpite de
 * contrato aqui e a decisao de forcar a ferramenta, no agent. Com a varredura
 * duplicada, a regra "arquivo gerado nao serve de origem" valeria num lugar e
 * nao no outro, e esse e exatamente o tipo de divergencia que custou a sessao
 * de 2026-11-03.
 *
 * Saida do proprio montador e pulada: usa-la como contrato propaga um contrato
 * ja reduzido. Ver montadorA2O.foiGeradoAqui, que aceita o marcador antigo.
 */
async function origemMaisRecente({ ignorar = "" } = {}) {
  const entradas = await fsp.readdir(RAIZ, { withFileTypes: true });
  const candidatos = [];
  for (const e of entradas) {
    if (!e.isFile() || !e.name.toLowerCase().endsWith(".jrxml")) continue;
    if (ignorar && e.name === ignorar) continue;
    const caminho = path.join(RAIZ, e.name);
    const st = await fsp.stat(caminho);
    const xml = await fsp.readFile(caminho, "utf8");
    if (montadorA2O.foiGeradoAqui(xml.slice(0, 4000))) continue;
    candidatos.push({ nome: e.name, mtime: st.mtimeMs, xml });
  }
  candidatos.sort((a, b) => b.mtime - a.mtime);
  return candidatos[0] || null;
}

async function gerarRelatorioA2O(spec = {}) {
  garantirRaiz();

  /* ⚠️ `herdarDe` copia o contrato do arquivo original automaticamente.
     Sem isto o modelo tinha de transcrever 17 parametros e 61 campos na
     chamada da ferramenta, e medido em 2026-11-01 ele simplesmente NAO
     transcreveu: o .jrxml saiu com 0 field e 0 parameter, bonito e inutil,
     porque sem os campos o sistema nao tem o que preencher.
     Transcricao longa e justamente o que um modelo pequeno erra; leitura de
     arquivo e deterministica. */
  /* ⚠️ `saida` nunca pode ser igual a `herdarDe`: seria sobrescrever o arquivo
     original pelo que deveria ser a versao nova dele. O modelo propos isso em
     2026-11-03, pedindo saida e herdarDe ambos como pessoa_imprimir_3.jrxml. */
  if (spec.herdarDe && path.basename(String(spec.saida || "")) === path.basename(String(spec.herdarDe))) {
    throw new ErroArquivo(
      `A saida "${spec.saida}" e o mesmo arquivo de origem. Escolha outro nome, ` +
        `senao o original e destruido.`,
      "SAIDA_IGUAL_ORIGEM"
    );
  }

  /* ⚠️ `herdarDe` apontando para arquivo que NAO EXISTE quase sempre significa
     que o modelo copiou o nome do exemplo do manual. Aconteceu em 2026-11-03:
     pediram `pessoa_imprimir_3.jrxml` e ele mandou `herdarDe:
     "nfs-listagem.jrxml"`, que e o nome literal do exemplo. O relatorio sairia
     com os 61 campos de nota fiscal no lugar dos de pessoa, e nada acusaria:
     o arquivo e valido, so esta errado.
     Em vez de confiar, confere se existe; nao existindo, cai no palpite pelo
     mais recente, que e o fluxo real de "subi o arquivo e pedi a versao nova". */
  if (spec.herdarDe && !(await existeCaminho(spec.herdarDe))) {
    console.warn(`[a2o] herdarDe "${spec.herdarDe}" nao existe; vou procurar o .jrxml mais recente`);
    spec = { ...spec, herdarDe: null };
  }

  /* ⚠️ Sem `herdarDe`, a guarda de formato NAO RODAVA, e esse era o buraco da
     recusa de 11/11: bastava o modelo omitir a origem para a tabela sair de
     qualquer jeito, com os campos que ele informasse. Medido na bancada em
     2026-11-14, com repeticao: pedindo para transformar um relatorio COMPOSTO
     em listagem de tres colunas, uma tentativa em tres gravou o arquivo. As
     outras duas recusaram, e e por isso que o defeito nao aparece sem repetir.
     Recusa que funciona em dois de tres casos nao e recusa.

     A correcao e procurar a origem quando ela nao foi informada, em vez de
     seguir sem contrato: e o fluxo real ("subi o arquivo e pedi a versao
     nova"), e o comentario acima ja prometia esse palpite sem ninguem
     implementar. Sem nenhum .jrxml na pasta, recusa pedindo a base: contrato
     inventado passa na validacao de XML e quebra a emissao no servidor. */
  /* ⚠️ So quando o CONTRATO nao veio no pedido. Chamada que informa `campos`
     ja traz o contrato e nao esta convertendo documento nenhum: e o caso dos
     testes e do uso programatico. Buscar origem ali recusava 16 dos 120 casos
     da suite com FORMATO_NAO_SUPORTADO no lugar do erro esperado, porque um
     .jrxml de fixture com uma linha e classificado como ficha.

     Limitacao que fica, medida e consciente: se o modelo informar `campos`
     copiados de uma ficha e pedir tabela, a guarda de formato continua fora do
     caminho. Fechar isso exige reordenar as guardas com 120 testes em cima, que
     e o item aberto desde 11/11 e nao cabe junto desta correcao. */
  if (!spec.herdarDe && !spec.campos?.length) {
    const origem = await origemMaisRecente({ ignorar: spec.saida });
    if (!origem) {
      throw new ErroArquivo(
        `Nao ha .jrxml na pasta para herdar o contrato, e sem contrato o relatorio sai com ` +
          `parametros e campos inventados: passa na validacao de XML e quebra a emissao no ` +
          `servidor. Pergunte ao usuario qual arquivo do padrao serve de base e informe o nome ` +
          `em "herdarDe".`,
        "SEM_ORIGEM"
      );
    }
    console.log(`[a2o] herdarDe ausente: usando "${origem.nome}", o .jrxml mais recente`);
    spec = { ...spec, herdarDe: origem.nome };
  }

  if (spec.herdarDe) {
    try {
      const herdado = await contratoDe(spec.herdarDe);
      recusarSeNaoForListagem(herdado.formato, spec.herdarDe);
      spec = {
        ...spec,
        parametros: (spec.parametros?.length ? spec.parametros : herdado.parametros),
        campos: (spec.campos?.length ? spec.campos : herdado.campos),
      };
    } catch (erro) {
      if (erro instanceof ErroArquivo) throw erro;   // recusa de formato sobe intacta
      throw new ErroArquivo(
        `Nao consegui ler o contrato de "${spec.herdarDe}": ${erro.message}`,
        "HERDAR_FALHOU"
      );
    }
  }

  /* ⚠️ A validacao de COLUNAS vem antes da de campos. Com a ordem invertida,
     um pedido de 18 colunas era recusado com SEM_CAMPOS, mandando corrigir o
     contrato quando o problema era a tabela larga demais. Mensagem errada faz
     o modelo consertar a coisa errada e tentar de novo igual. */
  if (!Array.isArray(spec.colunas) || spec.colunas.length === 0) {
    throw new ErroArquivo("Informe ao menos uma coluna, com titulo e campo.", "SEM_COLUNAS");
  }

  /* ⚠️ Teto de colunas, porque largura normalizada nao salva layout ilegivel.
     Em 2026-11-03 o modelo propos 18 colunas em A4 retrato para uma ficha
     cadastral: cada uma ficaria com ~30 pontos, menos que o necessario para
     escrever "Razao Social". O numero vem da conta: com F_TEXTO em 7pt cabem
     ~6 caracteres por 30 pontos.
     Acima de 8 colunas, paisagem passa a ser obrigatoria (802 em vez de 555).
     Acima de 14, nem paisagem resolve e o pedido e recusado com orientacao:
     ficha cadastral quer campos empilhados, nao tabela larga. */
  if (spec.colunas.length > 14) {
    throw new ErroArquivo(
      `${spec.colunas.length} colunas nao cabem numa tabela legivel (teto 14). ` +
        `Se isto e uma ficha cadastral e nao uma listagem, ela precisa de campos ` +
        `empilhados, que o montador nao faz: use o _ficha.py. Para listagem, ` +
        `escolha as colunas que importam.`,
      "COLUNAS_DEMAIS"
    );
  }
  if (spec.colunas.length > 8 && spec.paisagem !== true) {
    console.log(`[a2o] ${spec.colunas.length} colunas: forcando paisagem`);
    spec = { ...spec, paisagem: true };
  }

  /* ⚠️ PISO de colunas, irmao do teto acima e pela mesma razao: layout que nao
     serve. Medido em 2026-11-03: o modelo mandou UMA coluna para um relatorio
     cujo contrato tem 59 campos, e o arquivo saiu valido e inutil (uma tabela
     de uma coluna nao e listagem de nada).
     O piso vale so quando o contrato e largo: relatorio de 3 campos pode
     legitimamente ter 1 ou 2 colunas. Com 10 campos ou mais, uma coluna so e
     omissao, nao escolha. */
  if (spec.colunas.length < 2 && (spec.campos || []).length >= 10) {
    throw new ErroArquivo(
      `Uma coluna so, num contrato de ${spec.campos.length} campos: isso gera uma ` +
        `tabela que nao mostra nada. Escolha as colunas que o pedido exige ` +
        `(titulo e campo de cada uma), no maximo 14.`,
      "COLUNAS_DE_MENOS"
    );
  }

  /* ⚠️ Ultimo recurso: herdar do .jrxml mais recente da sandbox.
     O modelo esquece `herdarDe` com frequencia (medido em 2026-11-01: acertou
     numa chamada e esqueceu na seguinte, com o mesmo pedido). Quando isso
     acontece a geracao falha e o usuario ve um erro tecnico, mesmo tendo
     acabado de subir o arquivo de origem.
     Como o fluxo real e "subo um arquivo, peco a versao nova", o .jrxml mais
     recente que NAO e a saida e quase sempre a origem certa. O palpite vai
     declarado no resultado, para o usuario poder desmentir. */
  /* ⚠️ Campos informados a mao SAO SUSPEITOS numa migracao. Medido em
     2026-11-03: o modelo mandou 2 campos para um relatorio cujo original tem 61,
     e o arquivo saiu valido e inutil (o sistema preenche por nome; 59 campos
     ausentes = 59 colunas vazias).
     Quando ha menos de 5 campos informados E existe .jrxml na pasta, o contrato
     do arquivo vale mais que a lista do modelo: transcrever 61 nomes e
     justamente o que um modelo pequeno nao faz. */
  if (!spec.herdarDe && (spec.campos || []).length > 0 && spec.campos.length < 5) {
    console.warn(`[a2o] so ${spec.campos.length} campos informados; vou herdar do .jrxml mais recente`);
    spec = { ...spec, campos: [], parametros: [] };
  }

  let herdouPorPalpite = null;
  if (!(spec.campos || []).length && !spec.herdarDe) {
    try {
      const origem = await origemMaisRecente({ ignorar: path.basename(String(spec.saida || "")) });
      if (origem) {
        const herdado = await contratoDe(origem.nome);
        if (herdado.campos.length) {
          spec = { ...spec, parametros: herdado.parametros, campos: herdado.campos };
          herdouPorPalpite = origem.nome;
        }
      }
    } catch (_) {
      // Palpite e melhor esforco: falhando, cai na recusa abaixo.
    }
  }

  /* Relatorio sem campo nenhum nao emite nada. Recusar aqui e melhor que
     entregar um arquivo que so falha no servidor do cliente. */
  if (!(spec.campos || []).length) {
    throw new ErroArquivo(
      "O relatorio ficaria sem nenhum <field> e nao emitiria nada. " +
        "Passe `herdarDe` com o arquivo original, ou informe os campos.",
      "SEM_CAMPOS"
    );
  }

  /* ⚠️ Toda referencia a campo tem de EXISTIR no contrato, e isto nao e
     preciosismo: e o unico defeito desta serie que o validador de XML e o de
     padrao A2O nao pegam, porque o arquivo fica perfeito.
     Medido em 2026-11-03, no arquivo que o usuario quase baixou e mandou para o
     cliente: os rotulos sairam certos ("Tomador", "Data", "Operacao") e o
     detalhe referenciava $F{G}, $F{dt} e $F{op}, nomes que o modelo inventou.
     O contrato herdado tinha razaoSocialTomador e dataEmitido. O JasperReports
     emitiria colunas vazias ou falharia no cliente, e nada aqui acusava.
     A lista de campos disponiveis vai na mensagem de erro de proposito: sem
     ela o modelo tenta adivinhar de novo e erra igual. */
  {
    const nomes = new Set((spec.campos || []).map((c) => String(c.nome)));
    const refs = [
      ...(spec.colunas || []).map((c) => ({ onde: `coluna "${c.titulo || c.campo}"`, campo: c.campo })),
      ...(spec.kpis || []).map((k) => ({ onde: `KPI "${k.rotulo || k.campo}"`, campo: k.campo })),
      ...(spec.totais || []).map((t) => ({ onde: "total do rodape", campo: t.coluna })),
      ...(spec.agruparPor ? [{ onde: "agruparPor", campo: spec.agruparPor }] : []),
      ...(spec.grafico?.categoria ? [{ onde: "categoria do grafico", campo: spec.grafico.categoria }] : []),
      ...(spec.grafico?.valor ? [{ onde: "valor do grafico", campo: spec.grafico.valor }] : []),
    ].filter((r) => r.campo);

    const invalidas = refs.filter((r) => !nomes.has(String(r.campo)));
    if (invalidas.length) {
      /* ⚠️ Sugerir o campo mais proximo, nao so listar os validos.
         Medido em 2026-11-11 com o pessoa_imprimir_3: o modelo pediu `nome`,
         `email` e `telefone`; a mensagem antiga listava os 47 campos validos e
         ele reagiu REMOVENDO as tres colunas, em duas rodadas, ate sobrar um
         relatorio de 3 colunas. Listar alternativas nao basta — e preciso
         apontar a substituicao, senao apagar e sempre o caminho mais barato
         para satisfazer a guarda. */
      const disponiveis = [...nomes];
      const sugestoes = invalidas
        .map((r) => {
          const palpite = campoMaisProximo(r.campo, disponiveis);
          return palpite ? `${r.campo} -> ${palpite}` : null;
        })
        .filter(Boolean);

      const amostra = disponiveis.slice(0, 25).join(", ");
      throw new ErroArquivo(
        `Estes campos nao existem no contrato: ` +
          invalidas.map((r) => `${r.campo} (${r.onde})`).join("; ") +
          (sugestoes.length
            ? `. SUBSTITUA pelo equivalente, nao remova a coluna: ${sugestoes.join("; ")}`
            : "") +
          `. Use SO nomes do contrato. Disponiveis (${nomes.size}): ${amostra}` +
          (nomes.size > 25 ? ", ..." : ""),
        "CAMPO_INEXISTENTE"
      );
    }
  }

  const saida = String(spec.saida || "").trim();
  if (!saida) throw new ErroArquivo("Informe o nome do arquivo de saida (.jrxml).", "SEM_SAIDA");
  if (!saida.toLowerCase().endsWith(".jrxml")) {
    throw new ErroArquivo("A saida precisa terminar em .jrxml.", "EXTENSAO_NAO_PERMITIDA");
  }
  /* ⚠️ Mesmo topbar oficial da ficha. A regra do usuario (2026-12-17) e "todos
     os modelos que a Cipher gerar", entao a listagem nao e excecao. */
  const cabecalhoPronto = await a2oOficial.cabecalhoOficial({
    titulo: String(spec.titulo || "LISTAGEM").toUpperCase(),
    largura: spec.paisagem === true ? 802 : 555,
  });
  const xml = montadorA2O.montar({ ...spec, cabecalhoPronto });

  /* Valida a propria saida antes de gravar. O montador e deterministico, mas a
     checagem custa milissegundos e transforma um bug futuro dele em erro na
     hora, em vez de arquivo quebrado descoberto na emissao. */
  jrxml.validar(xml, { padraoA2O: true });

  const alvo = resolverSeguro(saida);

  /* ⚠️ Guarda GERAL: nunca gravar sobre um .jrxml que o montador NAO produziu.
     A checagem `SAIDA_IGUAL_ORIGEM` lá em cima só vale quando `herdarDe` vem
     explícito, e foi por essa fresta que o arquivo de um cliente foi destruido
     em 2026-11-03: o modelo OMITIU `herdarDe`, o contrato entrou pelo palpite,
     a comparacao de nomes nunca rodou e a saida levou o nome do original. Os
     28 KB enviados viraram 11 KB gerados; só o `.backups/` salvou.
     A pergunta certa nao e "de onde veio o contrato" e sim "o que existe nesse
     caminho". Arquivo com o marcador e saida nossa e pode ser regerado;
     qualquer outro e material do usuario. */
  try {
    const existente = (await fsp.readFile(alvo, "utf8")).slice(0, 4000);
    if (!montadorA2O.foiGeradoAqui(existente)) {
      const base = path.basename(saida).replace(/\.jrxml$/i, "");
      throw new ErroArquivo(
        `"${relativo(alvo)}" ja existe e NAO foi gerado pelo montador: e o arquivo ` +
          `de origem. Gravar ali destruiria o original. Use outro nome, por ` +
          `exemplo "${base}-a2o.jrxml".`,
        "SOBRESCREVERIA_ORIGEM"
      );
    }
  } catch (erro) {
    if (erro.name === "ErroArquivo") throw erro;
    // ENOENT e o caso normal: alvo novo.
  }

  await fsp.mkdir(path.dirname(alvo), { recursive: true });
  await fsp.writeFile(alvo, xml, "utf8");
  return {
    caminho: relativo(alvo),
    bytes: Buffer.byteLength(xml, "utf8"),
    colunas: spec.colunas.length,
    campos: (spec.campos || []).length,
    topbar: cabecalhoPronto ? "oficial (_ficha.py)" : "equivalente, NAO oficial",
    ...(herdouPorPalpite
      ? { aviso: `O contrato foi herdado de "${herdouPorPalpite}", o .jrxml mais recente da pasta. Se nao era esse, peca de novo informando herdarDe.` }
      : {}),
  };
}

/**
 * Pega uma FICHA CRUA e devolve a MESMA ficha no padrao A2O.
 *
 * ⚠️ Esta e a peca que faltava, e a falta era estrutural, nao um ajuste de
 * prompt. Ate 2026-12-17 havia dois caminhos e nenhum atendia o pedido mais
 * obvio do usuario ("subo uma ficha sem formatacao, recebo ela no padrao"):
 *
 *   gerar_relatorio_a2o  le o arquivo do usuario, mas so produz TABELA e
 *                        recusa ficha de proposito.
 *   gerar_ficha_a2o      produz ficha, mas a OFICIAL de uma base conhecida,
 *                        ignorando o anexo por completo.
 *
 * Ficha e 51% do acervo real (222 arquivos, 2026-11-11), entao o caso mais
 * comum era o unico sem caminho. O modelo respondia "nao pode ser convertido
 * com as ferramentas atuais", e estava certo.
 *
 * O contrato (parameters e fields) e copiado do original, nunca transcrito, e
 * as secoes saem das `<band>` do detail dele. Ver `secoesDaFicha` no jrxml.js.
 */
async function gerarFichaPadraoA2O(spec = {}) {
  garantirRaiz();

  let origem = spec.origem ? String(spec.origem) : null;

  /* Mesma razao do `herdarDe` do montador: o fluxo real e "subi o arquivo e
     pedi a versao nova", e o modelo esquece de informar a origem. */
  if (!origem || !(await existeCaminho(origem))) {
    const recente = await origemMaisRecente({ ignorar: path.basename(String(spec.saida || "")) });
    if (!recente) {
      throw new ErroArquivo(
        "Nao ha .jrxml na pasta para usar como origem. Peca ao usuario para enviar a ficha.",
        "SEM_ORIGEM"
      );
    }
    if (origem) console.warn(`[a2o] origem "${origem}" nao existe; usando "${recente.nome}"`);
    origem = recente.nome;
  }

  const saida = String(spec.saida || "").trim()
    || `${path.basename(origem).replace(/\.jrxml$/i, "")}-a2o.jrxml`;

  if (path.basename(saida) === path.basename(origem)) {
    throw new ErroArquivo(
      `A saida "${saida}" e o proprio arquivo de origem. Escolha outro nome.`,
      "SAIDA_IGUAL_ORIGEM"
    );
  }
  if (!/\.jrxml$/i.test(saida)) {
    throw new ErroArquivo("A saida precisa terminar em .jrxml.", "EXTENSAO_NAO_PERMITIDA");
  }

  const xmlOrigem = await fsp.readFile(resolverSeguro(origem), "utf8");
  const formato = formatoDe(xmlOrigem);

  /* ⚠️ COMPOSTO continua recusado, pelo mesmo motivo de sempre: subrelatorio
     decide o formato sozinho e esta ferramenta nao reproduz os subrelatorios.
     Entregar a parte de cima como se fosse o documento inteiro seria pior que
     recusar. A proibicao vem antes do motivo, medicao de 16/11. */
  /* ⚠️ COMPOSTO deixou de ser recusa cega em 2026-12-17, por decisao do usuario:
     "quando nao tiver um modelo, a Cipher precisa saber criar um ou ajustar o
     relatorio do mesmo jeito".

     O que NAO mudou e a razao da recusa antiga: os campos de DENTRO dos
     subrelatorios sao desconhecidos. O `.jrxml` deles nao esta no repositorio
     (so o `.jasper` compilado e referenciado) e a colecao vem declarada
     `java.util.List` sem o tipo. Inventar aqueles campos entregaria um arquivo
     que abre e esta errado, que e o pior resultado possivel aqui.

     A saida e entregar o corpo principal no padrao e DECLARAR a omissao, com o
     nome de cada colecao que ficou de fora. Omissao declarada o usuario corrige;
     omissao silenciosa ele descobre no cliente.

     Havendo base oficial, ela continua vindo primeiro: ali as listas existem de
     verdade, entao o arquivo sai completo. `mesmoAssim` e a saida consciente. */
  const baseOficial = a2oOficial.baseDoArquivo(origem);
  if (formato.tipo === "composto" && baseOficial && spec.mesmoAssim !== true) {
    throw new ErroArquivo(
      `"${origem}" e a base da ficha oficial "${baseOficial}", e aquela sai COMPLETA, com as ` +
        `listas internas no lugar dos subrelatorios. Chame gerar_ficha_a2o com base ` +
        `"${baseOficial}". Se o usuario pedir explicitamente so o corpo principal, sem os ` +
        `subrelatorios, chame esta ferramenta de novo com mesmoAssim=true.`,
      "USE_A_BASE_OFICIAL"
    );
  }

  /* ⚠️ Cada subrelatorio vira `jr:list` no MESMO arquivo quando o DTO da colecao
     e encontrado, e so entra em `omitido` quando nao e. Era tudo omitido ate
     2026-12-17; com o `DTO/` disponivel, o caso comum passa a sair completo.
     A resolucao e por nome (`pessoaBanco` -> `PessoaBancoDTO`), entao falha em
     nome fora da convencao — e falhar aqui significa DECLARAR, nunca inventar
     campo. */
  const subs = formato.tipo === "composto" ? jrxml.subrelatoriosDe(xmlOrigem) : [];
  const listas = [];
  const omitidos = [];
  for (const sub of subs) {
    const rotulo = sub.colecao || sub.arquivo || `subrelatorio ${sub.indice + 1}`;
    const dto = sub.colecao ? a2oOficial.camposDaColecao(sub.colecao) : null;
    if (dto) {
      listas.push({ titulo: sub.colecao, colecao: sub.colecao, campos: dto.campos });
    } else {
      omitidos.push(rotulo);
    }
  }
  if (formato.tipo === "listagem") {
    throw new ErroArquivo(
      `"${origem}" e LISTAGEM (tabela com ${formato.alturaCabecalho}px de cabecalho de ` +
        `coluna), nao ficha. Use gerar_relatorio_a2o, que monta tabela.`,
      "ORIGEM_E_LISTAGEM"
    );
  }

  const secoes = jrxml.secoesDaFicha(xmlOrigem);
  const itens = secoes.reduce((n, s) => n + s.itens.length, 0);
  if (!itens) {
    throw new ErroArquivo(
      `Nao achei nenhum par de rotulo e campo no detail de "${origem}", entao a ficha ` +
        `sairia vazia. Confirme com o usuario se este arquivo e mesmo a ficha de origem.`,
      "SEM_PARES"
    );
  }

  const { parametros, campos } = await contratoDe(origem);
  if (!campos.length) {
    throw new ErroArquivo(
      `"${origem}" nao declara nenhum <field>, entao a ficha nao emitiria nada.`,
      "SEM_CAMPOS"
    );
  }

  const nomeBase = path.basename(saida).replace(/\.jrxml$/i, "");

  /* ⚠️ O topbar vem do `_ficha.py`, nao do desenho em JS. Ver `cabecalhoOficial`.
     `null` significa ambiente sem o repositorio da A2O: o arquivo ainda sai, com
     o cabecalho equivalente, e o resultado DECLARA isso. */
  const cabecalhoPronto = await a2oOficial.cabecalhoOficial({
    titulo: String(spec.titulo || "FICHA").toUpperCase(),
    largura: 555,
  });

  const xml = montadorA2O.montar({
    cabecalhoPronto,
    nome: nomeBase.replace(/\W/g, "_"),
    titulo: spec.titulo || "FICHA",
    subtitulo: spec.subtitulo || nomeBase.replace(/[-_]+/g, " "),
    parametros,
    campos,
    secoes,
    listas,
    rodape: spec.rodape || spec.subtitulo || nomeBase,
  });

  jrxml.validar(xml, { padraoA2O: true });

  const alvo = resolverSeguro(saida);
  /* Mesma guarda do montador de listagem: nunca gravar sobre .jrxml que nao
     saiu daqui, porque o alvo pode ser o proprio original do usuario. */
  try {
    const existente = (await fsp.readFile(alvo, "utf8")).slice(0, 4000);
    if (!montadorA2O.foiGeradoAqui(existente)) {
      throw new ErroArquivo(
        `"${relativo(alvo)}" ja existe e NAO foi gerado aqui: gravar ali destruiria ` +
          `o arquivo do usuario. Use outro nome.`,
        "SOBRESCREVERIA_ORIGEM"
      );
    }
  } catch (erro) {
    if (erro.name === "ErroArquivo") throw erro;
  }

  await fsp.mkdir(path.dirname(alvo), { recursive: true });
  await fsp.writeFile(alvo, xml, "utf8");

  return {
    caminho: relativo(alvo),
    bytes: Buffer.byteLength(xml, "utf8"),
    origem,
    secoes: secoes.map((s) => ({ titulo: s.titulo, campos: s.itens.length })),
    campos: campos.length,
    /* ⚠️ `omitido` e `aviso` existem para a omissao NAO sumir no caminho. O
       front ja mostra `aviso` em destaque no card (ver `acao-aviso` no app.js),
       entao e por ali que o usuario fica sabendo sem ler o JSON. */
    ...(listas.length
      ? { listas: listas.map((l) => ({ colecao: l.colecao, campos: l.campos.length })) }
      : {}),
    ...(omitidos.length ? { omitido: omitidos } : {}),
    ...(omitidos.length
      ? {
          aviso:
            `Este arquivo tinha ${omitidos.length} subrelatorio(s) e eles NAO entraram: ` +
            `${omitidos.join(", ")}. O corpo principal saiu no padrao A2O, mas essas listas ` +
            `ficaram de fora porque o .jrxml delas nao esta no repositorio e a colecao e ` +
            `declarada sem tipo. Confira antes de entregar ao cliente.`,
        }
      : {}),
    topbar: cabecalhoPronto ? "oficial (_ficha.py)" : "equivalente, NAO oficial",
    ...(cabecalhoPronto
      ? {}
      : {
          aviso:
            "O cabecalho saiu no equivalente vetorial, nao no topbar oficial: o " +
            "repositorio da A2O ou o venv nao estao disponiveis nesta maquina. Cor, fonte " +
            "e espessura estao no padrao, mas o triangulo e as listras do topbar nao.",
        }),
    nota:
      "Ficha montada no padrao A2O a partir da origem, com o contrato copiado dela. " +
      "O teste real e emitir no servidor: nao afirme que passou.",
  };
}

/**
 * Gera uma FICHA chamando o gerador OFICIAL da equipe da A2O.
 *
 * ⚠️ Existe porque o montador acima cobre LISTAGEM e so. Medido no acervo real
 * em 2026-11-11: dos 222 .jrxml, 114 (51%) sao FICHA e 39 (18%) COMPOSTO — 69%
 * do que aparece na pratica e justamente o que ele recusa. A mensagem de
 * COLUNAS_DEMAIS ali em cima ja mandava "use o _ficha.py"; esta ferramenta e
 * esse caminho, em vez de deixar o trabalho manual para o usuario.
 *
 * ⚠️ NAO reimplementa o padrao. O `AGENTS.md` da A2O proibe desenhar o topbar a
 * mao, e com razao: ele e PNG feito com Pillow e medido na DejaVu Sans. Medido
 * em 2026-11-11, rodar o gerador oficial aqui reproduz o arquivo do repositorio
 * com 306 das 311 linhas identicas, e **geometria byte a byte igual** quando se
 * ignora o base64 dos PNG (o Pillow local e outra versao).
 *
 * O arquivo sai como a BASE, para servir de molde: derivar dele (mudar titulo,
 * acrescentar bloco) e o passo seguinte, feito com editar_arquivo ou por um
 * gerador novo em `agents/`.
 */
async function gerarFichaA2O({ base, saida } = {}) {
  garantirRaiz();

  if (!base) {
    const lista = a2oOficial.bases().map((b) => `${b.chave} (${b.composicao})`).join(", ");
    throw new ErroArquivo(`Informe a base. Disponiveis: ${lista}`, "BASE_AUSENTE");
  }

  let resultado;
  try {
    resultado = await a2oOficial.gerar(base);
  } catch (erro) {
    /* O erro de ambiente e ACIONAVEL e tem de chegar ao usuario com o comando:
       sem Pillow no venv o gerador morre no `import PIL`, e a mensagem crua do
       Python nao diz o que instalar. */
    throw new ErroArquivo(erro.message, erro.codigo || "FALHA_GERADOR_OFICIAL");
  }

  const nome = saida || resultado.arquivoSugerido;
  const alvo = resolverSeguro(nome);
  recusarSeForIndice(alvo);
  if (!/\.jrxml$/i.test(alvo)) {
    throw new ErroArquivo("O nome tem de terminar em .jrxml", "EXTENSAO_INVALIDA");
  }

  /* Mesma guarda do montador: nunca gravar por cima de um .jrxml que nao saiu
     daqui, porque esse seria o arquivo de origem do usuario. */
  try {
    const existente = (await fsp.readFile(alvo, "utf8")).slice(0, 4000);
    if (!montadorA2O.foiGeradoAqui(existente)) {
      throw new ErroArquivo(
        `"${relativo(alvo)}" ja existe e nao foi gerado aqui: seria destruir o original. Escolha outro nome.`,
        "SOBRESCREVERIA_ORIGEM"
      );
    }
  } catch (erro) {
    if (erro.name === "ErroArquivo") throw erro;
  }

  await fsp.mkdir(path.dirname(alvo), { recursive: true });
  await fsp.writeFile(alvo, resultado.xml, "utf8");

  /* Confere o que acabou de sair e, reprovando, grava a LICAO sozinho.
     Este e o unico ponto do aprendizado que nao depende de o modelo se
     auto-avaliar, e por isso e o mais confiavel: modelo que nao percebeu o erro
     tambem nao vai classificar o erro. Aqui quem julga e o
     `_conferir_padrao.py` da equipe, com criterio objetivo.

     ⚠️ So vale para arquivo gerado AGORA. Reprovacao de .jrxml preexistente NAO
     e erro do Cipher: a Requisicao e a Listagem de Vencimentos reprovam de
     proposito, por serem anteriores ao padrao (ver o comentario de `conferir`).
     Gravar licao a partir delas encheria a camada quente de erro que nunca foi
     cometido, que e pior que nao gravar nada.

     Falha do proprio conferidor (sem venv, sem Pillow) NAO derruba a entrega: o
     arquivo do usuario ja esta no disco e a conferencia e um extra. */
  let conferencia = null;
  try {
    const r = await a2oOficial.conferir(alvo);
    conferencia = { aprovado: r.aprovado, saida: r.saida.slice(0, 600) };

    if (!r.aprovado) {
      const primeira = r.saida.split("\n").find((l) => /reprov|erro|falh|divergen/i.test(l));
      aprendizado.registrar({
        nivel: "licao",
        texto:
          `gerei a ficha "${resultado.base}" e o conferidor oficial reprovou ` +
          `(${(primeira || r.saida).trim().slice(0, 110)}), confira a saida do ` +
          `_conferir_padrao.py antes de entregar ficha dessa base`,
      });
    }
  } catch (erro) {
    conferencia = { aprovado: null, erro: erro.message.slice(0, 200) };
  }

  return {
    caminho: relativo(alvo),
    bytes: resultado.bytes,
    base: resultado.base,
    composicao: resultado.composicao,
    pastaNoRepo: resultado.pasta,
    conferencia,
    nota:
      "Gerado pelo gerador oficial da A2O (agents/), topbar e paleta do _ficha.py. " +
      "O teste real e emitir no servidor: nao afirme que passou.",
  };
}

const FERRAMENTAS = {
  ficha_a2o_de_arquivo: {
    executar: gerarFichaPadraoA2O,
    destrutiva: false,
    escreve: true,
    entrega: true,
    resumo: (a) =>
      `Levar a ficha "${a.origem || "enviada"}" ao padrao A2O` +
      (a.saida ? ` como "${a.saida}"` : ""),
    schema: {
      type: "function",
      function: {
        name: "ficha_a2o_de_arquivo",
        description:
          "Pega uma FICHA .jrxml que o usuario enviou, sem formatacao ou fora do padrao, e devolve " +
          "A MESMA ficha no padrao A2O, pronta para baixar. Use sempre que o pedido for " +
          "'poe esta ficha no padrao', 'formata este arquivo' ou 'gera a versao A2O deste'. " +
          "Copia os parametros e os campos do original e monta as secoes a partir dele: " +
          "voce nao precisa transcrever nada. " +
          "Diferente de gerar_ficha_a2o, que ignora o anexo e produz a ficha oficial de uma base.",
        parameters: {
          type: "object",
          properties: {
            origem: {
              type: "string",
              description:
                "Nome do .jrxml de origem na pasta. Omitido, usa o .jrxml mais recente, " +
                "que e quase sempre o que o usuario acabou de enviar.",
            },
            saida: {
              type: "string",
              description:
                "Nome do arquivo novo, terminando em .jrxml. Omitido, usa " +
                "\"<nome-da-origem>-a2o.jrxml\". Nunca igual a origem.",
            },
            mesmoAssim: {
              type: "boolean",
              description:
                "So quando o arquivo for a base de uma ficha OFICIAL e o usuario pedir " +
                "explicitamente o corpo principal sem os subrelatorios. Normalmente a " +
                "ficha oficial e melhor, porque sai completa.",
            },
            subtitulo: {
              type: "string",
              description: "Titulo que a pessoa le no cabecalho, ex: \"Ficha do Veiculo\".",
            },
          },
          required: [],
        },
      },
    },
  },
  gerar_ficha_a2o: {
    executar: gerarFichaA2O,
    destrutiva: false,
    escreve: true,
    entrega: true,
    requer: () => a2oOficial.disponivel(),
    resumo: (a) => `Gerar a ficha "${a.base}" pelo gerador oficial da A2O`,
    schema: {
      type: "function",
      function: {
        name: "gerar_ficha_a2o",
        description:
          "Gera uma FICHA .jrxml chamando o gerador OFICIAL da A2O (agents/_ficha.py), com o topbar " +
          "exato do padrao. Use quando o pedido for ficha, cartao, formulario, checklist ou controle " +
          "de pneus, ou seja, documento de UM registro com campos empilhados. " +
          "Para LISTAGEM (tabela com uma linha por registro) use gerar_relatorio_a2o. " +
          "Ficha e 51% do acervo real e o gerar_relatorio_a2o a recusa.",
        parameters: {
          type: "object",
          properties: {
            base: {
              type: "string",
              enum: Object.keys(a2oOficial.GERADORES),
              description:
                "Qual ficha oficial gerar: pessoa (ficha cadastral, composicao em linhas), " +
                "veiculo (ficha do veiculo, cartoes, placa em 19pt), controle_pneus (ficha tecnica " +
                "com mapa de eixos), check_list (grade de itens do veiculo), checklist_frota " +
                "(vistoria), requisicao (grade de celulas), relcpr_parcela (listagem por pessoa).",
            },
            saida: {
              type: "string",
              description:
                "Nome do arquivo a gravar, terminando em .jrxml. Omitido, usa o nome oficial " +
                "do padrao (ex: veiculo_imprimir_1.jrxml).",
            },
          },
          required: ["base"],
        },
      },
    },
  },
  gerar_relatorio_a2o: {
    executar: gerarRelatorioA2O,
    destrutiva: false,
    escreve: true,
    entrega: true,
    requer: () => a2oOficial.disponivel(),
    resumo: (a) => {
      const extras = [];
      if ((a.kpis || []).length) extras.push(`${a.kpis.length} KPI`);
      if ((a.totais || []).length) extras.push("totais");
      if (a.agruparPor) extras.push(`agrupado por ${a.agruparPor}`);
      if (a.grafico) extras.push(`grafico de ${a.grafico.tipo}`);
      return `Gerar "${a.saida}" no padrao A2O (${(a.colunas || []).length} colunas`
        + (extras.length ? `, ${extras.join(", ")}` : "") + ")";
    },
    schema: {
      type: "function",
      function: {
        name: "gerar_relatorio_a2o",
        description:
          "Gera um arquivo .jrxml completo no padrao visual da A2O (cabecalho com logo e dados da filial, " +
          "faixa azul #415F83 nas colunas, linha zebrada, rodape com emissao e pagina). " +
          "Use SEMPRE esta ferramenta para criar relatorio A2O: nunca escreva XML a mao.",
        parameters: {
          type: "object",
          properties: {
            saida: { type: "string", description: "Nome do arquivo a gerar, terminando em .jrxml" },
            herdarDe: {
              type: "string",
              description:
                "Nome do .jrxml ORIGINAL. O sistema copia dele todos os parametros e campos " +
                "automaticamente. Use SEMPRE que estiver migrando um relatorio existente: " +
                "assim voce nao precisa transcrever a lista.",
            },
            nome: { type: "string", description: "Nome interno do relatorio, sem espaco" },
            titulo: { type: "string", description: "Rotulo pequeno do cabecalho, ex: LISTAGEM" },
            subtitulo: { type: "string", description: "Titulo principal, ex: Notas Fiscais de Servico" },
            paisagem: { type: "boolean", description: "true para A4 paisagem" },
            rodape: { type: "string", description: "Texto do rodape" },
            parametros: {
              type: "array",
              description: "So quando NAO usar herdarDe. Parametros com nome e classe exatos",
              items: {
                type: "object",
                properties: { nome: { type: "string" }, classe: { type: "string" } },
                required: ["nome"],
              },
            },
            campos: {
              type: "array",
              description: "So quando NAO usar herdarDe. Campos com nome e classe exatos",
              items: {
                type: "object",
                properties: { nome: { type: "string" }, classe: { type: "string" } },
                required: ["nome"],
              },
            },
            kpis: {
              type: "array",
              description:
                "Cartoes de indicador no fim do relatorio. Use quando o pedido falar em KPI, " +
                "indicador, resumo, total geral ou painel.",
              items: {
                type: "object",
                properties: {
                  rotulo: { type: "string", description: "Texto do cartao, ex: Total faturado" },
                  campo: { type: "string", description: "Campo somado ou contado, sem $F{}" },
                  calculo: { type: "string", enum: ["Sum", "Count", "Average", "Highest", "Lowest"] },
                  al: { type: "string", enum: ["Left", "Center", "Right"] },
                },
                required: ["rotulo", "campo"],
              },
            },
            totais: {
              type: "array",
              description:
                "Totais no rodape da tabela, alinhados com as colunas. Use quando pedirem " +
                "somatorio, total por coluna ou fechamento.",
              items: {
                type: "object",
                properties: {
                  coluna: { type: "string", description: "Mesmo nome de campo usado na coluna" },
                  calculo: { type: "string", enum: ["Sum", "Count", "Average"] },
                },
                required: ["coluna"],
              },
            },
            agruparPor: {
              type: "string",
              description:
                "Campo que agrupa as linhas. Cria faixa de cabecalho por valor e, se houver " +
                "totais, subtotal por grupo. O sistema ordena pelo campo sozinho.",
            },
            grafico: {
              type: "object",
              description: "Grafico no fim do relatorio. Use quando pedirem grafico ou visualizacao.",
              properties: {
                tipo: { type: "string", enum: ["barras", "pizza"] },
                titulo: { type: "string" },
                categoria: { type: "string", description: "Campo do eixo de categoria, sem $F{}" },
                valor: { type: "string", description: "Campo do valor, sem $F{}" },
                altura: { type: "number", description: "Altura em pontos, padrao 180" },
              },
              required: ["tipo", "categoria", "valor"],
            },
            colunas: {
              type: "array",
              description: "Colunas da tabela, na ordem em que aparecem",
              items: {
                type: "object",
                properties: {
                  titulo: { type: "string", description: "Cabecalho da coluna" },
                  campo: { type: "string", description: "Nome do campo, sem $F{}" },
                  largura: { type: "number", description: "Peso relativo da largura" },
                  formato: {
                    type: "string",
                    enum: ["texto", "data", "datahora", "numero", "inteiro", "dinheiro", "simnao"],
                  },
                  al: { type: "string", enum: ["Left", "Center", "Right"] },
                },
                required: ["titulo", "campo"],
              },
            },
          },
          required: ["saida", "subtitulo", "colunas"],
        },
      },
    },
  },

  listar_pasta: {
    executar: listarPasta,
    destrutiva: false,
    escreve: false,
    resumo: (a) => `Listar a pasta "${a.caminho || "."}"`,
    schema: {
      type: "function",
      function: {
        name: "listar_pasta",
        description:
          "Lista arquivos e pastas dentro do espaco de arquivos do usuario. Use antes de ler ou editar quando nao souber o nome exato.",
        parameters: {
          type: "object",
          properties: {
            caminho: { type: "string", description: 'Pasta relativa. Use "." para a raiz.' },
          },
          required: [],
        },
      },
    },
  },

  ler_arquivo: {
    executar: lerArquivo,
    destrutiva: false,
    escreve: false,
    resumo: (a) => `Ler o arquivo "${a.caminho}"`,
    schema: {
      type: "function",
      function: {
        name: "ler_arquivo",
        description: "Le o conteudo de um arquivo de texto do espaco de arquivos do usuario.",
        parameters: {
          type: "object",
          properties: {
            caminho: { type: "string", description: "Caminho relativo do arquivo, com extensao." },
          },
          required: ["caminho"],
        },
      },
    },
  },

  criar_arquivo: {
    executar: criarArquivo,
    destrutiva: false,
    escreve: true,
    entrega: true,
    resumo: (a) => `Criar o arquivo "${a.caminho}"`,
    schema: {
      type: "function",
      function: {
        name: "criar_arquivo",
        description:
          "Cria um arquivo de texto NOVO. Falha se ja existir um arquivo no caminho. Use quando o usuario pedir para escrever, anotar ou salvar algo.",
        parameters: {
          type: "object",
          properties: {
            caminho: { type: "string", description: 'Caminho relativo com extensao, ex: "notas/reuniao.md".' },
            conteudo: { type: "string", description: "Conteudo completo do arquivo." },
          },
          required: ["caminho", "conteudo"],
        },
      },
    },
  },

  editar_arquivo: {
    executar: editarArquivo,
    destrutiva: true,
    escreve: true,
    entrega: true,
    resumo: (a) => `Substituir o conteudo de "${a.caminho}"`,
    schema: {
      type: "function",
      function: {
        name: "editar_arquivo",
        description:
          "Substitui o conteudo INTEIRO de um arquivo que ja existe. Leia o arquivo antes para nao perder o que estava la.",
        parameters: {
          type: "object",
          properties: {
            caminho: { type: "string", description: "Caminho relativo do arquivo existente." },
            conteudo: { type: "string", description: "Novo conteudo completo do arquivo." },
          },
          required: ["caminho", "conteudo"],
        },
      },
    },
  },

  apagar_arquivo: {
    executar: apagarArquivo,
    destrutiva: true,
    escreve: true,
    resumo: (a) => `Mover "${a.caminho}" para a Lixeira`,
    schema: {
      type: "function",
      function: {
        name: "apagar_arquivo",
        description: "Move um arquivo ou pasta para a Lixeira do sistema. Use apenas quando o usuario pedir de forma explicita.",
        parameters: {
          type: "object",
          properties: {
            caminho: { type: "string", description: "Caminho relativo do que sera movido para a Lixeira." },
          },
          required: ["caminho"],
        },
      },
    },
  },
};

/* Teto para classificar um .jrxml no inventario. `formatoDe` precisa do arquivo
   INTEIRO (as bandas podem estar no fim), e o maior do acervo real tem 881 KB.
   Acima disto a anotacao e omitida em vez de travar a montagem do prompt: sem
   rotulo o modelo volta a adivinhar, com o prompt lento ele nao responde. */
const MAX_BYTES_CLASSIFICAR = 2 * 1024 * 1024;

/**
 * Rotulo do tipo de um .jrxml, para o modelo NAO ter que adivinhar.
 *
 * ⚠️ Nasceu de falha medida em 2026-11-14. Perguntado que tipo de impressao era
 * um arquivo COMPOSTO (2 subreports, detalhe de 106px), o modelo respondeu
 * "ficha cadastral, pois empilha 48 rotulos no bloco detail". O raciocinio
 * estava bem construido e a conclusao estava errada: ele le o XML pelo laco de
 * leitura, que trunca, e os `<subreport>` ficam fora do pedaco que ele viu.
 *
 * Errar isso nao e detalhe de vocabulario. Composto classificado como ficha faz
 * o gerador oficial produzir OUTRO documento e o subrelatorio do original
 * desaparece sem aviso; e a regra 2 do padrao A2O existe justamente porque
 * subrelatorio quebra a emissao (o sistema procura o .jasper na pasta da
 * empresa que emite, nao na da A2O).
 *
 * O backend JA sabe a resposta: `formatoDe` e a mesma heuristica de banda que
 * decide a recusa do montador. Deixar essa informacao no servidor e pedir ao
 * modelo que a deduza do XML truncado era desperdicio de contexto e fonte de
 * erro. Agora o inventario do prompt traz o veredito e os sinais que o
 * sustentam, e os dois lados passam a usar a MESMA classificacao.
 */
async function rotuloDeFormato(abs) {
  try {
    const st = await fsp.stat(abs);
    if (st.size > MAX_BYTES_CLASSIFICAR) return "";
    const f = formatoDe(await fsp.readFile(abs, "utf8"));

    const sinais = [];
    if (f.subreports) sinais.push(`${f.subreports} subreport`);
    if (f.componentes) sinais.push(`${f.componentes} componente aninhado`);
    if (f.imagens) sinais.push(`${f.imagens} imagem`);
    sinais.push(f.alturaCabecalho ? `cabecalho de coluna ${f.alturaCabecalho}px` : "sem cabecalho de coluna");
    sinais.push(`detalhe ${f.alturaDetalhe}px`);

    /* ⚠️ O rotulo diz QUAL ferramenta serve, nao apenas qual recusa, e a
       diferenca foi medida em 2026-11-14. Com "gerar_relatorio_a2o RECUSA este
       formato", o modelo acertou a classificacao de um COMPOSTO e concluiu que
       "a ferramenta apropriada e gerar_ficha_a2o" nas quatro tentativas. Dizer
       o que nao serve deixa o modelo escolher a outra ferramenta que existe,
       mesmo quando ela tambem nao serve.

       Composto nao tem caminho automatico: o gerador oficial de ficha produz a
       ficha do padrao, que e OUTRO documento, e os subrelatorios do original
       nao sao reproduzidos. Oferecer `gerar_ficha_a2o` ali entrega um arquivo
       plausivel no lugar do que foi pedido. */
    const ferramenta = {
      listagem: "gerar_relatorio_a2o atende este arquivo",
      ficha: "NAO use gerar_relatorio_a2o; a ficha do padrao sai por gerar_ficha_a2o",
      composto:
        "NENHUMA ferramenta cobre este formato. gerar_relatorio_a2o recusa, e gerar_ficha_a2o " +
        "tambem NAO serve: ela gera a ficha oficial do padrao, que e outro documento, e os " +
        "subrelatorios deste arquivo nao seriam reproduzidos. Converter exige gerador novo em " +
        "agents/, que e trabalho de desenvolvimento. Diga isso ao usuario em vez de gerar algo",
    }[f.tipo];

    return `  [${f.tipo.toUpperCase()}: ${sinais.join(", ")} — ${ferramenta}]`;
  } catch (_) {
    return ""; // classificacao e extra: falha aqui nao pode derrubar o prompt
  }
}

/**
 * Arvore resumida do espaco de arquivos, para injetar no system prompt.
 *
 * Sem isto o modelo inventa o caminho: pediu "apague teste-x.md" e ele mandou
 * "notas/teste-x.md", porque foi o padrao que ele mesmo usou ao criar antes.
 * A sandbox recusa o caminho errado, mas o usuario so ve a acao falhar. Ver a
 * lista real resolve na origem.
 *
 * Cada `.jrxml` vem com o tipo anotado por `rotuloDeFormato`. Ver o comentario
 * de lá: o tipo nao esta declarado no arquivo e o modelo errava ao deduzi-lo.
 */
async function arvoreResumida(maxItens = 60) {
  garantirRaiz();
  const linhas = [];

  async function andar(dir, prefixo, profundidade) {
    if (linhas.length >= maxItens || profundidade > 2) return;
    let entradas;
    try {
      entradas = await fsp.readdir(dir, { withFileTypes: true });
    } catch (_) {
      return;
    }
    for (const e of entradas.sort((a, b) => a.name.localeCompare(b.name))) {
      if (linhas.length >= maxItens) return;
      if (e.name.startsWith(".") || e.name === NOME_INDICE) continue;
      const rel = prefixo ? `${prefixo}/${e.name}` : e.name;
      if (e.isDirectory()) {
        linhas.push(`${rel}/`);
        await andar(path.join(dir, e.name), rel, profundidade + 1);
      } else if (e.name.toLowerCase().endsWith(".jrxml")) {
        linhas.push(`${rel}${await rotuloDeFormato(path.join(dir, e.name))}`);
      } else {
        linhas.push(rel);
      }
    }
  }

  await andar(RAIZ, "", 0);
  return linhas;
}

/**
 * Os schemas que o modelo recebe. Ferramenta com `requer` so e ANUNCIADA quando
 * o ambiente dela existe.
 *
 * ⚠️ Anunciar o que nao executa e pior que nao ter a ferramenta: o modelo
 * promete a acao, o card aparece e o clique falha. Medido em 2026-12-17, em
 * producao: `gerar_ficha_a2o` e `gerar_relatorio_a2o` eram oferecidas no
 * servidor, que nao tinha nem o clone do `Impressoes-A2O` nem o venv.
 *
 * Avaliado a cada chamada, nao em cache: o acervo pode aparecer (deploy) ou
 * sumir (disco desmontado) com o processo de pe, e cache aqui seria estado
 * paralelo divergindo do disco.
 */
function schemasDasFerramentas() {
  return Object.values(FERRAMENTAS)
    .filter((f) => typeof f.requer !== "function" || f.requer())
    .map((f) => f.schema);
}

function existeFerramenta(nome) {
  return Object.prototype.hasOwnProperty.call(FERRAMENTAS, nome);
}

/** Texto curto que o front mostra no card de confirmacao. */
function resumirAcao(nome, args) {
  if (!existeFerramenta(nome)) return `Acao desconhecida "${nome}"`;
  try {
    return FERRAMENTAS[nome].resumo(args || {});
  } catch (_) {
    return nome;
  }
}

/** A ferramenta mexe no disco? Define se o indice sera regerado. */
function escreveNoDisco(nome) {
  return existeFerramenta(nome) ? FERRAMENTAS[nome].escreve === true : false;
}

function ehDestrutiva(nome) {
  return existeFerramenta(nome) ? FERRAMENTAS[nome].destrutiva : true;
}

/**
 * A acao deixa um arquivo que o usuario pode BAIXAR? E o que decide o botao de
 * download no card.
 *
 * ⚠️ Nao da para derivar de `escreve` nem de `destrutiva`, e as duas tentativas
 * falharam na mesma tarde de 2026-12-17: `escreve` sozinho inclui
 * `apagar_arquivo`, que ofereceria download de arquivo recem-mandado para a
 * Lixeira (404 garantido); `escreve && !destrutiva` exclui `editar_arquivo`,
 * que e destrutiva por sobrescrever mas entrega arquivo igual as outras.
 * Sao tres perguntas diferentes, entao sao tres flags.
 *
 * Declarado junto da ferramenta de proposito: quem escrever a proxima ve os
 * tres campos vizinhos. A lista equivalente vivia cravada no `app.js` e
 * `gerar_ficha_a2o` passou cinco semanas sem botao de baixar porque ninguem
 * lembrou de acrescentar o nome la.
 */
function entregaArquivo(nome) {
  return existeFerramenta(nome) ? FERRAMENTAS[nome].entrega === true : false;
}

/**
 * Executa a ferramenta. So o server chama, e so depois do clique do usuario.
 *
 * Quando a acao mexe no disco, o CIPHER.md da pasta e o dos ancestrais sao
 * regerados. Essa segunda escrita e efeito da MESMA confirmacao: o usuario
 * autorizou a acao, e o indice e derivado dela. O card avisa disso.
 *
 * Falha ao gerar indice nao derruba a acao: o arquivo do usuario ja esta no
 * lugar, e indice desatualizado e menos grave que acao reportada como erro
 * depois de ter dado certo.
 */
/**
 * ⚠️ `origem` e o TERCEIRO parametro, e a posicao e o que garante a seguranca:
 * o modelo controla o conteudo de `args` (JSON que ele monta), nunca a posicao
 * dos parametros desta funcao. Uma flag dentro de `args` seria burlavel.
 *
 * Default "modelo", porque e o chamador normal: as acoes propostas no chat.
 * Só a rota de upload passa "usuario", onde o arquivo e o nome foram escolhidos
 * pela pessoa e o clique e o proprio envio.
 */
async function executarFerramenta(nome, args = {}, origem = "modelo") {
  if (!existeFerramenta(nome)) {
    throw new ErroArquivo(`Ferramenta desconhecida: ${nome}`, "FERRAMENTA_DESCONHECIDA");
  }

  const ferramenta = FERRAMENTAS[nome];
  const resultado = await ferramenta.executar(args, origem);

  if (ferramenta.escreve) {
    try {
      resultado.indices = await atualizarIndices(resultado.caminho);
    } catch (erro) {
      console.error("[arquivos] Falha ao gerar o indice:", erro.message);
      resultado.indices = [];
    }
  }
  return resultado;
}

module.exports = {
  RAIZ,
  existeCaminho,
  LIXEIRA,
  // Exportado para o smoke test derivar o caso de "grande demais" do teto
  // real, em vez de cravar um numero que envelhece quando o limite muda.
  MAX_BYTES,
  NOME_INDICE,
  garantirRaiz,
  atualizarIndices,
  resolverSeguro,
  arvoreResumida,
  schemasDasFerramentas,
  executarFerramenta,
  existeFerramenta,
  resumirAcao,
  ehDestrutiva,
  entregaArquivo,
  formatoDe,
  escreveNoDisco,
  origemMaisRecente,
  ErroArquivo,
  EXTENSOES,
};
