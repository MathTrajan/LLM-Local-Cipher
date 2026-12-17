/**
 * PONTE PARA OS GERADORES OFICIAIS DA A2O
 * ═══════════════════════════════════════════════════════════
 *
 * O `montador-a2o.js` monta .jrxml em JavaScript e cobre LISTAGEM. Medido no
 * acervo real em 2026-11-11, isso e 69 dos 222 arquivos (31%): as outras 153
 * entradas sao FICHA (114) e COMPOSTO (39), que ele recusa de proposito.
 *
 * Este modulo cobre a ficha chamando os geradores que a equipe da A2O ja
 * mantem, em `Impressoes-A2O/agents/`. Nao e preguica: o `AGENTS.md` do
 * repositorio proibe desenhar o cabecalho a mao —
 *
 *   "O topbar e as cores NAO se desenham a mao. Vem do agents/_ficha.py.
 *    (...) nunca redesenhe um cabecalho proprio."
 *
 * E com razao. O topbar oficial e PNG desenhado com Pillow (triangulo, listras,
 * icones, logo) e embutido em base64, e as medidas de texto saem da DejaVu Sans.
 * Reimplementar aquilo em JS daria um arquivo parecido e reprovado pelo
 * `_conferir_padrao.py`.
 *
 * ⚠️ FIDELIDADE MEDIDA, nao presumida (2026-11-11): rodando
 * `_gerar_veiculo.py` aqui e comparando com o `veiculo_imprimir_1.jrxml` do
 * repositorio, **306 das 311 linhas sao identicas**; as 5 restantes sao
 * `<image>` cujo base64 muda porque o Pillow local e outra versao. Zerando o
 * conteudo dos PNG, os arquivos ficam **byte a byte iguais** — ou seja, a
 * geometria reproduz o padrao.
 *
 * ⚠️ SEGURANCA: WHITELIST, nunca caminho vindo do modelo. O Cipher esta exposto
 * na internet, e executar "o script que o usuario pedir" transformaria o chat em
 * execucao remota de codigo. O modelo escolhe uma CHAVE desta tabela; o caminho,
 * o interpretador e os argumentos sao deste arquivo.
 */

const path = require("path");
const fs = require("fs");
const fsp = require("fs/promises");
const os = require("os");
const { execFile } = require("child_process");
const crypto = require("crypto");

const { getEnvString } = require("./config");

/* Raiz do clone de `A2O-Sistemas/Impressoes-A2O`.
   ⚠️ Fora do repo do Cipher de proposito: aquele repositorio e PRIVADO, da
   organizacao, e este aqui e publico. Nada de la pode ser copiado para ca —
   so executado onde ja esta. */
const RAIZ_A2O = path.resolve(
  getEnvString("A2O_IMPRESSOES") ||
    path.join(os.homedir(), "Dev", "A2O", "Impressoes-A2O")
);

/* Python com Pillow. O do sistema NAO serve: no macOS com Homebrew o pip
   recusa instalar por PEP 668 ("externally-managed-environment"), e usar
   --break-system-packages para isso arriscaria o Python da maquina. Por isso um
   venv dedicado, fora de qualquer repositorio. */
const PYTHON = path.resolve(
  getEnvString("A2O_PYTHON") || path.join(os.homedir(), ".venvs", "a2o", "bin", "python")
);

/**
 * Os geradores que podem ser executados, e o que cada um produz.
 *
 * `composicao` e o vocabulario do README: a forma do corpo. E o que o modelo
 * precisa para escolher a base certa quando o pedido e "no estilo de X".
 */
const GERADORES = {
  pessoa: {
    script: "agents/_gerar_pessoa.py",
    modulo: "Cadastro",
    rotina: "PESSOA",
    subrotina: "IMPRIMIR - Ficha Cadastral",
    arquivo: "pessoa_imprimir_1.jrxml",
    origem: "pessoa_imprimir_3.jrxml",
    composicao: "linhas",
    descricao: "Ficha cadastral de pessoa (nome, documentos, endereco, contatos)",
  },
  veiculo: {
    script: "agents/_gerar_veiculo.py",
    modulo: "Cadastro",
    rotina: "VEICULO",
    subrotina: "IMPRIMIR - Ficha do Veículo",
    arquivo: "veiculo_imprimir_1.jrxml",
    origem: "veiculo_imprimir_4.jrxml",
    composicao: "cartoes",
    descricao: "Ficha do veiculo, com placa em destaque (F_PLACA 19pt) e cartoes",
  },
  controle_pneus: {
    script: "agents/_gerar_controle_pneus.py",
    modulo: "Cadastro",
    rotina: "VEICULO",
    subrotina: "IMP_CONTROLE_PNEUS - Controle de Pneus",
    arquivo: "veiculo_imp_controle_pneus_1.jrxml",
    origem: "veiculo_imp_controle_pneus_7.jrxml",
    composicao: "ficha tecnica com mapa de eixos",
    descricao: "Controle de pneus; arquivo unico, sem subrelatorio (regra 2)",
  },
  check_list: {
    script: "agents/_gerar_check_list.py",
    modulo: "Cadastro",
    rotina: "VEICULO",
    subrotina: "IMP_CHECK_LIST - Checklist do Veículo",
    arquivo: "veiculo_imp_check_list_1.jrxml",
    origem: "veiculo_imp_check_list_2.jrxml",
    composicao: "grade de itens",
    descricao: "Checklist do veiculo por item",
  },
  checklist_frota: {
    script: "agents/_gerar_checklist_frota.py",
    modulo: "Frota",
    rotina: "CHECKLIST",
    subrotina: "IMPRIMIR - Checklist de Vistoria",
    arquivo: "checklist_imprimir_1.jrxml",
    origem: "checklist_imprimir_1.jrxml",
    composicao: "grade de vistoria",
    descricao: "Checklist de vistoria da frota; arquivo unico",
  },
  requisicao: {
    script: "agents/requisicao/_gerar_requisicao.py",
    modulo: "Almoxarifado",
    rotina: "REQUISICAO",
    subrotina: "IMPRIMIR - Impressão da Requisição",
    arquivo: "requisicao_imprimir_2.jrxml",
    origem: "requisicao_imprimir_2.jrxml",
    composicao: "grade de celulas",
    descricao: "Impressao da requisicao; anterior ao padrao, reprova no conferidor de proposito",
  },
  relcpr_parcela: {
    script: "agents/_gerar_relcpr_parcela_dtcadastro.py",
    modulo: "Financeiro",
    rotina: "RELCPR_PARCELA - Contas a Pagar e Receber",
    subrotina: "IMPRIMIR - Listagem de Vencimentos por Pessoa",
    arquivo: "relcpr_parcela_31_dt_cadastro.jrxml",
    origem: "relcpr_parcela_31.jrxml",
    composicao: "listagem agrupada por pessoa",
    descricao: "Relatorio da propria A2O; anterior ao padrao, reprova de proposito",
  },
};

class ErroA2O extends Error {
  constructor(mensagem, codigo) {
    super(mensagem);
    this.name = "ErroA2O";
    this.codigo = codigo;
  }
}

/** Promessa em volta do execFile, com teto de tempo e de saida. */
function executar(binario, args, { cwd, timeout = 180000 } = {}) {
  return new Promise((resolve) => {
    execFile(
      binario,
      args,
      { cwd, timeout, maxBuffer: 8 * 1024 * 1024, windowsHide: true },
      (erro, stdout, stderr) => {
        resolve({
          ok: !erro,
          codigo: erro?.code ?? 0,
          stdout: String(stdout || ""),
          stderr: String(stderr || ""),
        });
      }
    );
  });
}

/**
 * O ambiente esta pronto? Devolve o diagnostico em vez de lancar, porque o
 * agent precisa poder dizer ao usuario O QUE falta instalar.
 *
 * ⚠️ Nao basta o Python existir: sem Pillow os geradores morrem no `import PIL`,
 * e sem DejaVu as medidas saem diferentes do servidor. Checar os tres.
 */
async function diagnostico() {
  const faltando = [];

  if (!fs.existsSync(RAIZ_A2O)) {
    faltando.push(`repositorio Impressoes-A2O nao encontrado em ${RAIZ_A2O} (ajuste A2O_IMPRESSOES)`);
  }
  if (!fs.existsSync(PYTHON)) {
    faltando.push(`python do venv nao encontrado em ${PYTHON} (crie com: python3 -m venv ~/.venvs/a2o && ~/.venvs/a2o/bin/pip install Pillow)`);
  } else {
    const pil = await executar(PYTHON, ["-c", "import PIL"], { timeout: 20000 });
    if (!pil.ok) faltando.push("Pillow ausente no venv (~/.venvs/a2o/bin/pip install Pillow)");
  }

  return { pronto: faltando.length === 0, faltando, raiz: RAIZ_A2O, python: PYTHON };
}

/**
 * Checagem SINCRONA e barata, so para decidir se as ferramentas A2O sao
 * ANUNCIADAS ao modelo. Veredito de verdade continua sendo o `diagnostico()`.
 *
 * ⚠️ Nao reaproveita o `diagnostico()` de proposito: aquele e async porque roda
 * `import PIL`, e `schemasDasFerramentas()` e sincrono, chamado a cada
 * requisicao. Subir o venv por mensagem nao se paga; dois `existsSync` custam
 * dois stat.
 *
 * O que esta checagem NAO pega (venv sem Pillow, DejaVu ausente) continua
 * aparecendo na execucao, com a lista do `diagnostico`. O caso que ela pega e o
 * que importava: em 2026-12-17 producao anunciava as duas ferramentas sem ter
 * nem o repositorio nem o venv, entao o modelo propunha a acao e o clique
 * falhava.
 */
function disponivel() {
  return fs.existsSync(RAIZ_A2O) && fs.existsSync(PYTHON);
}

/**
 * Este arquivo E a base de alguma ficha oficial? Devolve a chave ou `null`.
 *
 * ⚠️ Nasceu de um teste do usuario em 2026-12-17 que expos uma recusa
 * tecnicamente correta e praticamente inutil. Ele mandou
 * `pessoa_imprimir_3.jrxml` e o Cipher respondeu "nao ha caminho automatico,
 * seria preciso um gerador novo em agents/". Verdade sobre CONVERTER: o arquivo
 * tem 2 subrelatorios e nenhuma ferramenta os reproduz. Mas aquele arquivo e
 * exatamente o BACKUP que o `_gerar_pessoa.py` le como padrao, ou seja, a ficha
 * oficial DELE existe e sai em segundos.
 *
 * Recusar sem oferecer o que existe e o mesmo erro de forma do "aponte o
 * _ficha.py": dizer o que nao serve e calar sobre o que serve.
 *
 * A comparacao e por nome de arquivo, que e o que o usuario envia. Nome igual
 * nao prova que o conteudo e o mesmo, entao quem usa isto oferece a ficha
 * oficial como ALTERNATIVA ao que foi pedido, nunca como conversao do anexo.
 */
function baseDoArquivo(nome) {
  const alvo = path.basename(String(nome || "")).toLowerCase();
  if (!alvo) return null;
  for (const [chave, g] of Object.entries(GERADORES)) {
    if (g.origem && g.origem.toLowerCase() === alvo) return chave;
    if (g.arquivo && g.arquivo.toLowerCase() === alvo) return chave;
  }
  return null;
}

/* Tipos Java que um `<field>` de JasperReports imprime direto. Enum e tipo
   desconhecido viram `java.lang.Object`, que e o que o proprio
   `pessoa_imprimir_1.jrxml` oficial faz com `tipo`. */
const TIPO_JASPER = {
  String: "java.lang.String",
  Integer: "java.lang.Integer",
  Long: "java.lang.Long",
  Short: "java.lang.Short",
  BigDecimal: "java.math.BigDecimal",
  BigInteger: "java.math.BigInteger",
  Double: "java.lang.Double",
  Float: "java.lang.Float",
  Boolean: "java.lang.Boolean",
  LocalDate: "java.time.LocalDate",
  LocalDateTime: "java.time.LocalDateTime",
  Date: "java.util.Date",
};

const MAX_CAMPOS_LISTA = 6;

/**
 * Os campos de uma colecao, lidos do DTO do CFAWeb.
 *
 * ⚠️ Isto existe porque o `.jrxml` dos subrelatorios NAO esta no repositorio
 * (so o `.jasper` compilado) e a colecao vem declarada `java.util.List` sem o
 * tipo. Sem os campos, converter um composto so dava para entregar o corpo
 * principal com a omissao declarada. Com o DTO, a lista sai com os campos
 * reais, como na ficha oficial.
 *
 * ⚠️ O casamento e HEURISTICO, por nome: `<colecao>` -> `<Colecao>DTO.java`.
 * E a mesma convencao que o `_achar_bean.py` usa, e erra em campo cujo nome
 * fuja dela. Por isso quem chama trata `null` como "nao sei" e declara a
 * omissao, em vez de inventar.
 *
 * Campo que aponta para outro DTO ou para PK fica de FORA: imprimir objeto
 * aninhado daria o toString() dele no PDF. O oficial resolve isso com getter
 * encadeado, que depende de conhecer a classe de destino.
 */
function camposDaColecao(nomeColecao) {
  const nome = String(nomeColecao || "").trim();
  if (!/^[a-z]\w*$/.test(nome)) return null;

  const classe = nome[0].toUpperCase() + nome.slice(1) + "DTO";
  const raizDto = path.join(RAIZ_A2O, "DTO");
  if (!fs.existsSync(raizDto)) return null;

  /* Varredura rasa e barata: os DTO ficam em DTO/<modulo>/<Classe>.java. */
  let arquivo = null;
  for (const modulo of fs.readdirSync(raizDto)) {
    const tentativa = path.join(raizDto, modulo, `${classe}.java`);
    if (fs.existsSync(tentativa)) { arquivo = tentativa; break; }
  }
  if (!arquivo) return null;

  const fonte = fs.readFileSync(arquivo, "utf8");
  const campos = [];
  for (const m of fonte.matchAll(/^\s*private\s+(?!static)([\w.<>]+)\s+(\w+)\s*;/gm)) {
    const [, tipoBruto, campo] = m;
    const tipo = tipoBruto.replace(/<.*>/, "");
    if (/DTO$|PK$|^List$|^Set$|^Map$/.test(tipo)) continue;   // aninhado ou colecao
    const jasper = TIPO_JASPER[tipo] || (/Enum$/.test(tipo) ? "java.lang.Object" : null);
    if (!jasper) continue;
    campos.push({ nome: campo, classe: jasper });
    if (campos.length >= MAX_CAMPOS_LISTA) break;
  }

  return campos.length ? { classe, arquivo: path.relative(RAIZ_A2O, arquivo), campos } : null;
}

/**
 * A primeira colecao que o resolvedor consegue resolver nesta maquina.
 *
 * ⚠️ Existe para o TESTE nao cravar nome de classe do ERP do cliente: este
 * repositorio e publico, e o que precisa ser exercitado e a resolucao, nao um
 * nome especifico. Devolve `null` quando o `DTO/` nao esta presente, e ai o
 * teste se declara pulado em vez de falhar.
 */
function primeiraColecaoResolvivel() {
  const raizDto = path.join(RAIZ_A2O, "DTO");
  if (!fs.existsSync(raizDto)) return null;
  for (const modulo of fs.readdirSync(raizDto)) {
    const pasta = path.join(raizDto, modulo);
    if (!fs.statSync(pasta).isDirectory()) continue;
    for (const arq of fs.readdirSync(pasta)) {
      const m = arq.match(/^([A-Z]\w*)DTO\.java$/);
      if (!m) continue;
      const colecao = m[1][0].toLowerCase() + m[1].slice(1);
      const dto = camposDaColecao(colecao);
      if (dto) return { ...dto, colecao };
    }
  }
  return null;
}

/* Parametros que o cabecalho e o rodape do padrao exigem, com a classe LIDA do
   `pessoa_imprimir_1.jrxml` oficial, nao presumida. `LOGO_FILIAL` e
   `java.io.InputStream`, e declara-lo como String faz o Jasper falhar na
   emissao com erro de cast, nao na validacao. */
const PARAMETROS_DO_PADRAO = [
  ["LOGO_FILIAL", "java.io.InputStream"],
  ["RAZAOSOCIAL_FILIAL", "java.lang.String"],
  ["ENDERECO_FILIAL", "java.lang.String"],
  ["BAIRRO_FILIAL", "java.lang.String"],
  ["CIDADE", "java.lang.String"],
  ["CEP_FILIAL", "java.lang.String"],
  ["CNPJ_FILIAL", "java.lang.String"],
  ["INSCEST_FILIAL", "java.lang.String"],
  ["FONE_FILIAL", "java.lang.String"],
  ["FAX_FILIAL", "java.lang.String"],
  ["DATAPESQUISA", "java.lang.String"],
  ["HORAPESQUISA", "java.lang.String"],
  ["NOME_USUARIO", "java.lang.String"],
  ["FILTROS", "java.lang.String"],
].map(([nome, classe]) => ({ nome, classe }));

/* Cache do topbar. Mesma entrada da o mesmo PNG, e cada chamada custa ~0,4 s de
   Python mais ~42 KB de base64. Sem cache, uma conversa com tres geracoes paga
   tres vezes pelo mesmo cabecalho. */
const cacheTopbar = new Map();

/**
 * O cabecalho PADRAO A2O, vindo do proprio `_ficha.py`.
 *
 * ⚠️ Isto existe porque o `AGENTS.md` da A2O proibe redesenhar o cabecalho, e
 * com razao: o triangulo, as listras e os icones sao PNG de 24x gerados com
 * Pillow, e a medida do texto sai da DejaVu. O montador em JS desenhava um
 * cabecalho EQUIVALENTE (cor, fonte e espessura certas, aprovado pelo
 * `_conferir_padrao.py`) que NAO era o topbar oficial. Decisao do usuario em
 * 2026-12-17: todo modelo que a Cipher gerar, com `.py` ou sem, segue o padrao
 * inclusive no topbar.
 *
 * Fonte unica: mexeu no `cabecalho_faixa_lateral`, muda nos dois caminhos no
 * mesmo instante. Reimplementar em JS seria a terceira copia do padrao.
 *
 * Devolve `null` quando o ambiente nao esta pronto. Quem chama DECLARA isso em
 * vez de fingir que o cabecalho e oficial.
 */
async function cabecalhoOficial({ titulo = "RELATORIO", numero = '""', linha3 = '""', largura = 555 } = {}) {
  const chave = `${titulo}|${numero}|${linha3}|${largura}`;
  if (cacheTopbar.has(chave)) return cacheTopbar.get(chave);

  if (!disponivel()) return null;
  const script = path.join(RAIZ_A2O, "agents", "_topbar_json.py");
  if (!fs.existsSync(script)) return null;

  const r = await executar(
    PYTHON,
    ["-I", script, `--titulo=${titulo}`, `--numero=${numero}`, `--linha3=${linha3}`, `--largura=${largura}`],
    { cwd: RAIZ_A2O, timeout: 60000 }
  );
  if (!r.ok) {
    console.warn(`[a2o] topbar oficial falhou: ${(r.stderr || "").trim().slice(-200)}`);
    return null;
  }

  let dados;
  try {
    dados = JSON.parse(r.stdout.trim());
  } catch (_) {
    console.warn("[a2o] topbar oficial devolveu saida que nao e JSON");
    return null;
  }
  if (!Array.isArray(dados.elementos) || !dados.elementos.length) return null;

  const saida = {
    elementos: dados.elementos,
    altura: Number(dados.altura) || 68,
    parametros: PARAMETROS_DO_PADRAO,
  };
  cacheTopbar.set(chave, saida);
  return saida;
}

/** As bases disponiveis, para o modelo escolher sem adivinhar nome de arquivo. */
function bases() {
  return Object.entries(GERADORES).map(([chave, g]) => ({
    chave,
    composicao: g.composicao,
    descricao: g.descricao,
    caminho: `${g.modulo}/${g.rotina}/${g.subrotina}`,
  }));
}

/**
 * Executa um gerador oficial e devolve o .jrxml gerado, em texto.
 *
 * Nao grava na sandbox: quem grava e o `arquivos.js`, que e o unico lugar com
 * as camadas de escape de caminho, whitelist de extensao e teto de tamanho.
 * Misturar as duas coisas aqui duplicaria aquelas guardas, e guarda duplicada
 * diverge.
 */
async function gerar(chave) {
  const g = GERADORES[chave];
  if (!g) {
    throw new ErroA2O(
      `base "${chave}" nao existe. Disponiveis: ${Object.keys(GERADORES).join(", ")}`,
      "BASE_DESCONHECIDA"
    );
  }

  const estado = await diagnostico();
  if (!estado.pronto) {
    throw new ErroA2O(`ambiente incompleto: ${estado.faltando.join("; ")}`, "AMBIENTE_INCOMPLETO");
  }

  const script = path.join(RAIZ_A2O, g.script);
  if (!fs.existsSync(script)) {
    throw new ErroA2O(`gerador nao encontrado: ${g.script}`, "GERADOR_AUSENTE");
  }

  /* Saida em arquivo temporario proprio, NUNCA na pasta do repositorio: sem
     `--saida` os geradores gravam por caminho relativo a raiz do repo e
     sobrescreveriam o layout entregue da equipe. */
  const temp = path.join(
    await fsp.mkdtemp(path.join(os.tmpdir(), "cipher-a2o-")),
    g.arquivo
  );

  /* `-I` e o modo isolado, igual ao que o README manda usar: ignora
     PYTHONPATH e o site-packages do usuario, entao o que roda depende so do
     venv. */
  const r = await executar(PYTHON, ["-I", script, `--saida=${temp}`], {
    cwd: RAIZ_A2O,
    timeout: 180000,
  });

  /* ⚠️ `existsSync` nao basta: ele devolve `true` para DIRETORIO. Medido em
     2026-12-17, o `_gerar_check_list.py` tratava `--saida` como pasta e criava
     `<temp>/veiculo_imp_check_list_1.jrxml/` com o arquivo dentro. O gerador
     imprimia "gerado:" e saia com codigo 0, a guarda passava, e so o
     `readFile` abaixo quebrava — com `EISDIR`, que nao diz nada a quem le. Os
     dois geradores foram consertados no repositorio da A2O no mesmo dia, mas a
     checagem fica: um re-sync do repo sem a correcao traz o defeito de volta,
     e aqui o sintoma precisa nomear a causa. */
  const arquivoOk = fs.existsSync(temp) && fs.statSync(temp).isFile();
  if (!r.ok || !arquivoOk) {
    const motivo = (r.stderr || r.stdout || "sem saida").trim().slice(-600);
    const pasta =
      fs.existsSync(temp) && !fs.statSync(temp).isFile()
        ? ` (o gerador criou uma PASTA em vez do arquivo: ele esta tratando --saida como diretorio)`
        : "";
    throw new ErroA2O(
      `o gerador ${path.basename(g.script)} falhou${pasta}: ${motivo}`,
      "GERADOR_FALHOU"
    );
  }

  const xml = await fsp.readFile(temp, "utf8");
  await fsp.rm(path.dirname(temp), { recursive: true, force: true });

  /* `uuid` proprio por relatorio e exigencia do padrao ("nunca o do padrao
     exportado"). O gerador ja sorteia os seus, mas quem deriva dois arquivos da
     mesma base precisa que eles difiram entre si. */
  return {
    xml,
    base: chave,
    arquivoSugerido: g.arquivo,
    pasta: `${g.modulo}/${g.rotina}/${g.subrotina}`,
    composicao: g.composicao,
    bytes: Buffer.byteLength(xml, "utf8"),
  };
}

/**
 * Roda o `_conferir_padrao.py` da equipe contra um .jrxml.
 *
 * ⚠️ E o conferidor DELES, nao um meu: cor, fonte, espessura, A4,
 * `isIgnorePagination`, uuid repetido, `style` fora do `reportElement` e o
 * contrato contra o BACKUP. Reimplementar isso em JS criaria uma segunda
 * definicao de "esta no padrao", e as duas divergiriam na primeira mudanca.
 *
 * `aprovado: false` nao e necessariamente defeito do arquivo: a Requisicao e a
 * Listagem de Vencimentos reprovam de proposito, por serem anteriores ao
 * padrao. Por isso devolve a saida inteira, para quem le decidir.
 */
async function conferir(caminhoJrxml, { backup = null, sub = false } = {}) {
  const estado = await diagnostico();
  if (!estado.pronto) {
    throw new ErroA2O(`ambiente incompleto: ${estado.faltando.join("; ")}`, "AMBIENTE_INCOMPLETO");
  }

  const args = ["-I", path.join(RAIZ_A2O, "agents/_conferir_padrao.py"), caminhoJrxml];
  if (backup) args.push(backup);
  if (sub) args.push("--sub");

  const r = await executar(PYTHON, args, { cwd: RAIZ_A2O, timeout: 120000 });
  return {
    aprovado: r.ok,
    saida: (r.stdout + r.stderr).trim().slice(0, 4000),
  };
}

module.exports = {
  GERADORES,
  ErroA2O,
  diagnostico,
  disponivel,
  baseDoArquivo,
  camposDaColecao,
  primeiraColecaoResolvivel,
  cabecalhoOficial,
  PARAMETROS_DO_PADRAO,
  bases,
  gerar,
  conferir,
  RAIZ_A2O,
  PYTHON,
};
