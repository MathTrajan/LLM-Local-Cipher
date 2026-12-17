#!/usr/bin/env node
/**
 * ============================================================
 * Smoke test do fluxo de relatorio A2O
 * ============================================================
 * Cobre as tres decisoes que fizeram o pedido de um cliente terminar sem
 * arquivo em 2026-11-03, todas invisiveis sem o modelo de pe:
 *
 *   1. reconhecer o pedido (`ehSobreRelatorio`, `devoForcarGeracao`)
 *   2. classificar ficha contra listagem (`jrxml.classificarLayout`)
 *   3. desmentir a resposta que afirma ter gerado arquivo
 *      (`avisoDeArquivoNaoGerado`, `resolverConversa`)
 *
 * ⚠️ Nao usa arquivo de cliente. Os .jrxml daqui sao minimos e sinteticos, com
 * so os sinais que a classificacao le, porque suite que depende de arquivo real
 * da empresa quebra em outra maquina e vaza dado para o repositorio publico.
 * Os numeros dos casos "espelho" vem da medicao nos arquivos reais e estao
 * anotados caso a caso.
 */

const path = require("path");

// Aponta a raiz para /tmp ANTES de carregar arquivos.js: o modulo le a variavel
// no carregamento. Mesmo preparo do testar-indice.js.
process.env.CIPHER_ARQUIVOS_RAIZ = path.join("/tmp", "cipher-teste-relatorio");

const arquivos = require("../arquivos");
const jrxml = require("../jrxml");
const agent = require("../agent");

// `garantirRaiz` e quem sabe criar a raiz, e e idempotente. Criar com mkdirSync
// aqui faria o estado inicial divergir dos outros dois smoke tests.
arquivos.garantirRaiz();

/* ⚠️ Limpa os .jrxml da sandbox de teste ANTES de comecar, e nao so no fim.
   A sandbox persiste entre execucoes, e limpeza no fim nao roda quando o script
   morre no meio: em 2026-12-17 uma rodada que quebrou deixou dois COMPOSTO ali,
   e a rodada SEGUINTE reprovou 14 casos de forcamento que nao tinham relacao
   nenhuma com o defeito, porque `devoForcarGeracao` viu composto como origem.
   Estado inicial conhecido vale mais que faxina no fim. */
{
  const fs = require("fs");
  for (const f of fs.readdirSync(process.env.CIPHER_ARQUIVOS_RAIZ)) {
    if (f.endsWith(".jrxml")) fs.rmSync(path.join(process.env.CIPHER_ARQUIVOS_RAIZ, f), { force: true });
  }
}

let ok = 0;
let falhas = 0;

function checar(nome, condicao, detalhe = "") {
  if (condicao) {
    ok++;
    console.log(`  ok   ${nome}`);
  } else {
    falhas++;
    console.log(`  FALHA ${nome}${detalhe ? `\n       ${detalhe}` : ""}`);
  }
}

// ─────────────────────────────────────────────────────────────
// Fixtures
// ─────────────────────────────────────────────────────────────

/** Monta N bandas `<text>` com rotulo, que e o que a classificacao conta. */
function rotulos(n) {
  return Array.from({ length: n }, (_, i) => `<staticText><text>Rotulo ${i}</text></staticText>`).join("");
}

function campos(n) {
  return Array.from({ length: n }, (_, i) => `<field name="campo${i}" class="java.lang.String"/>`).join("");
}

/** Expressoes de CAMPO numa banda: e o que diz que a banda mostra linha. */
function exprCampos(nomes) {
  return nomes
    .map((n) => `<textField><textFieldExpression><![CDATA[$F{${n}}]]></textFieldExpression></textField>`)
    .join("");
}

/* Listagem de verdade: cabecalho de tabela E detail mostrando campo por linha.
   ⚠️ Esta fixture ja foi modelada no relconhecimento_7 e estava ERRADA: aquele
   arquivo tem o detail vazio e os numeros em variaveis, o que faz dele um
   agregado, nao uma listagem. Ver AGREGADO abaixo. */
const LISTAGEM = `<?xml version="1.0"?>
<jasperReport name="listagem" pageWidth="595" pageHeight="842" columnWidth="557">
${campos(75)}
<variable name="SUM0" calculation="Sum"/>
<group name="grupo1"/>
<columnHeader><band height="11">${rotulos(6)}</band></columnHeader>
<detail><band height="12">${exprCampos(["campo0", "campo1", "campo2"])}</band></detail>
<columnFooter><band height="13"><textField><textFieldExpression><![CDATA[$V{SUM0}]]></textFieldExpression></textField></band></columnFooter>
</jasperReport>`;

/* Espelha o relconhecimento_7.jrxml de verdade: columnHeader com 6 rotulos,
   detail VAZIO, 13 variaveis de soma exibidas nos groupFooter, 2 grupos,
   75 campos declarados e so 2 exibidos. E o terceiro tipo. */
const AGREGADO = `<?xml version="1.0"?>
<jasperReport name="agregado" pageWidth="595" pageHeight="842" columnWidth="557">
${campos(75)}
${Array.from({ length: 13 }, (_, i) => `<variable name="SUM${i}" calculation="Sum"/>`).join("")}
<group name="grupo1"/><group name="CFOP"/>
<columnHeader><band height="11">${rotulos(6)}</band></columnHeader>
<detail><band height="0"/></detail>
<groupHeader><band height="14">${exprCampos(["campo20"])}</band></groupHeader>
<groupFooter><band height="13">${exprCampos(["campo40"])}<textField><textFieldExpression><![CDATA[$V{SUM0}]]></textFieldExpression></textField></band></groupFooter>
<summary><band height="11"><textField><textFieldExpression><![CDATA[$V{SUM1}]]></textFieldExpression></textField></band></summary>
</jasperReport>`;

/* Espelha o pessoa_imprimir_3.jrxml: sem columnHeader, detail com 89 rotulos
   empilhados, nenhum totalizador, nenhum grupo, 73 campos. */
const FICHA = `<?xml version="1.0"?>
<jasperReport name="ficha" pageWidth="595" pageHeight="842" columnWidth="557">
${campos(73)}
<detail><band height="56">${rotulos(89)}</band></detail>
</jasperReport>`;

/* Caso que o limiar antigo (campos > 20) errava nos dois sentidos: listagem
   pequena, com cabecalho de tabela e poucos campos. */
const LISTAGEM_PEQUENA = `<?xml version="1.0"?>
<jasperReport name="pequena" pageWidth="595" pageHeight="842">
${campos(4)}
<columnHeader><band height="11">${rotulos(4)}</band></columnHeader>
<detail><band height="12"><textField><textFieldExpression>$F{campo0}</textFieldExpression></textField></band></detail>
</jasperReport>`;

/* Ficha curta: 6 campos, nenhum columnHeader, 10 rotulos no detail. O limiar
   antigo chamaria de listagem por ter menos de 20 campos. */
const FICHA_CURTA = `<?xml version="1.0"?>
<jasperReport name="ficha-curta" pageWidth="595" pageHeight="842">
${campos(6)}
<detail><band height="60">${rotulos(10)}</band></detail>
</jasperReport>`;

// ─────────────────────────────────────────────────────────────
// 1. Classificacao de layout
// ─────────────────────────────────────────────────────────────
console.log("\nClassificacao ficha / listagem");

{
  const c = jrxml.classificarLayout(LISTAGEM);
  checar("listagem com 75 campos nao e confundida com ficha", c.tipo === "listagem", `veio "${c.tipo}"`);
  checar("sinais da listagem conferem",
    c.sinais.rotulosColHeader === 6 && c.sinais.camposNoDetail === 3,
    JSON.stringify(c.sinais));
}
{
  /* ⚠️ O terceiro tipo, e a falta dele me fez dizer ao usuario que o
     relconhecimento_7 era "listagem, o montador atende". O corpo e TOTAIS por
     grupo: passar isso pelo montador devolve um relatorio valido e
     estruturalmente diferente do que o cliente usa. */
  const c = jrxml.classificarLayout(AGREGADO);
  checar("relatorio de totais agrupados NAO e classificado como listagem",
    c.tipo === "agregado", `veio "${c.tipo}"`);
  checar("detail vazio de campo e o sinal, nao a contagem de grupos",
    c.sinais.camposNoDetail === 0 && c.sinais.variaveisExibidas === 2,
    JSON.stringify(c.sinais));
  checar("declara 75 campos e exibe 2: declarar nao e exibir",
    c.sinais.campos === 75 && c.sinais.camposExibidos.length === 2,
    JSON.stringify(c.sinais.camposExibidos));

  const r = jrxml.resumir(AGREGADO, { caminho: "agregado.jrxml" });
  checar("o agregado manda CONFIRMAR antes de gerar", /Nao gere sem confirmar/.test(r));
  checar("o agregado diz que o montador nao reproduz isso", /NAO reproduz este/.test(r));
  checar("o agregado nao manda chamar a ferramenta", !/Chame a ferramenta AGORA/.test(r));
}
{
  const c = jrxml.classificarLayout(FICHA);
  checar("ficha com 73 campos e reconhecida", c.tipo === "ficha", `veio "${c.tipo}"`);
  checar("conta os rotulos empilhados do detail", c.sinais.rotulosDetail === 89, JSON.stringify(c.sinais));
}
{
  /* O teste que prova que a contagem de campo nao decide nada: 75 campos e
     listagem, 73 campos e ficha, e os dois casos abaixo invertem o tamanho. */
  checar("listagem de 4 campos continua listagem",
    jrxml.classificarLayout(LISTAGEM_PEQUENA).tipo === "listagem");
  checar("ficha de 6 campos continua ficha",
    jrxml.classificarLayout(FICHA_CURTA).tipo === "ficha");
}
{
  const vazio = jrxml.classificarLayout('<jasperReport name="x"/>');
  checar("arquivo sem sinal nenhum fica indefinido, nao palpita", vazio.tipo === "indefinido");
}
{
  /* ⚠️ Regressao medida ANTES de subir: `nfs-listagem.jrxml` caiu em "agregado"
     por causa de duas variaveis que NENHUM relatorio escapa de ter. O
     JasperReports injeta PAGE_NUMBER e companhia sozinho e ninguem as declara;
     contar todo `$V{}` exibido transformava rodape com numero de pagina em
     prova de agregacao. Agregacao de verdade e <variable calculation="...">
     escrita no arquivo. */
  const SO_NUMERO_DE_PAGINA = `<?xml version="1.0"?>
<jasperReport name="rodape-comum" pageWidth="595" pageHeight="842">
${campos(30)}
<columnHeader><band height="11">${rotulos(4)}</band></columnHeader>
<detail><band height="12">${exprCampos(["campo0", "campo1"])}</band></detail>
<pageFooter><band height="20">
  <textField><textFieldExpression><![CDATA[$V{PAGE_NUMBER}]]></textFieldExpression></textField>
  <textField><textFieldExpression><![CDATA[$V{MASTER_CURRENT_PAGE}]]></textFieldExpression></textField>
</band></pageFooter>
</jasperReport>`;
  const c = jrxml.classificarLayout(SO_NUMERO_DE_PAGINA);
  checar("numero de pagina no rodape NAO faz de um relatorio um agregado",
    c.tipo === "listagem", `veio "${c.tipo}"`);
  checar("variavel nao declarada com calculation nao conta como agregacao",
    c.sinais.variaveisExibidas === 0, JSON.stringify(c.sinais.variaveis));

  // E a declarada conta, mesmo sendo uma so.
  const comSoma = SO_NUMERO_DE_PAGINA
    .replace("<columnHeader>", '<variable name="TOTAL" calculation="Sum"/><columnHeader>')
    .replace('<detail><band height="12">', '<detail><band height="0">')
    .replace(exprCampos(["campo0", "campo1"]), "")
    .replace("</band></pageFooter>",
      '<textField><textFieldExpression><![CDATA[$V{TOTAL}]]></textFieldExpression></textField></band></pageFooter>');
  checar("uma agregacao declarada e exibida, com detail vazio, e agregado",
    jrxml.classificarLayout(comSoma).tipo === "agregado",
    JSON.stringify(jrxml.classificarLayout(comSoma).sinais));
}

// ─────────────────────────────────────────────────────────────
// 2. A instrucao que vai junto do resumo
// ─────────────────────────────────────────────────────────────
console.log("\nSecao \"O que fazer\" no resumo");

{
  const r = jrxml.resumir(LISTAGEM, { caminho: "relatorio.jrxml" });
  checar("listagem manda chamar a ferramenta", /ISTO E LISTAGEM/.test(r));
  checar("listagem entrega o herdarDe pronto", /herdarDe: "relatorio\.jrxml"/.test(r), r.slice(-400));
  checar("listagem avisa que campo nao e coluna", /NAO 75 colunas/.test(r));
}
{
  const r = jrxml.resumir(FICHA, { caminho: "ficha.jrxml" });
  /* ⚠️ Estes dois casos cobravam o contrato ANTIGO ("aponte o _ficha.py", "NAO
     diga que gerou") e foram reescritos em 2026-12-17, depois de medir em
     producao que a instrucao velha era a causa do comportamento errado: o
     modelo recusava gerar ficha e mandava o usuario rodar script a mao, mesmo
     com `gerar_ficha_a2o` disponivel e funcionando. Nao foram apagados; passam
     a travar o contrato novo, inclusive a parte que mais importa (a acao vem
     antes do motivo, medicao de 16/11). */
  checar("ficha manda converter o PROPRIO arquivo",
    /ficha_a2o_de_arquivo/.test(r) && /ISTO E FICHA CADASTRAL/.test(r), r.slice(-600));
  checar("ficha oferece a acao ANTES do motivo",
    r.indexOf("ficha_a2o_de_arquivo") < r.indexOf("ISTO E FICHA CADASTRAL"));
  checar("ficha entrega origem e saida prontas",
    /origem="ficha\.jrxml"/.test(r) && /saida="ficha-a2o\.jrxml"/.test(r), r.slice(-600));
  checar("ficha manda nao perguntar antes", /[Nn]ao pergunte nada/.test(r));
  checar("ficha deixa gerar_ficha_a2o como caso a parte",
    /So use gerar_ficha_a2o/.test(r) && /controle_pneus/.test(r));
  checar("ficha nao aponta mais o script a mao", !/_ficha\.py/.test(r));
  checar("ficha nao manda chamar gerar_relatorio_a2o", !/Chame a ferramenta AGORA/.test(r));
}
{
  /* ⚠️ A instrucao e colada depois dos dois truncamentos. Sem isso ela seria o
     primeiro pedaco perdido num arquivo grande, que e exatamente o caso em que
     o modelo mais precisa dela. */
  const r = jrxml.resumir(LISTAGEM, { caminho: "gigante.jrxml", tetoTokens: 60 });
  checar("corte por teto de contexto aconteceu de fato",
    r.includes("[resumo cortado no teto de contexto]"),
    `fim do resumo: ${JSON.stringify(r.slice(-120))}`);
  checar("instrucao sobrevive ao corte",
    r.includes("## O que fazer") && /ISTO E LISTAGEM/.test(r),
    `fim do resumo: ${JSON.stringify(r.slice(-200))}`);
}
{
  const semCaminho = jrxml.resumir(LISTAGEM);
  checar("sem caminho a instrucao nao inventa um",
    /herdarDe: o caminho do arquivo que voce leu/.test(semCaminho));
}
{
  /* ⚠️ Pedido generico ("coloque no padrao a2o") fez o modelo inventar
     `numero`, `descricao` e `valorTotal`. Quando ninguem diz quais colunas, as
     certas sao as que o original ja exibe, e isso esta no arquivo. */
  const r = jrxml.resumir(LISTAGEM, { caminho: "l.jrxml" });
  checar("a instrucao entrega as colunas que o original ja exibe",
    /use as que o original ja exibe: campo0, campo1, campo2/.test(r), r.slice(-700));
  checar("e avisa para nao inventar nome generico",
    /Nao invente nome generico como "numero" ou "valorTotal"/.test(r));
}

// ─────────────────────────────────────────────────────────────
// 3. Reconhecer o pedido
// ─────────────────────────────────────────────────────────────
console.log("\nReconhecimento do pedido");

const ARVORE_COM_JRXML = ["relconhecimento_7.jrxml", "CIPHER.md"];
const ARVORE_SEM_JRXML = ["notas.md"];

const PEDIDOS_QUE_DEVEM_FORCAR = [
  // O ticket real de 2026-11-03, que passou batido e custou a sessao.
  "Por favor inserir no relatorio G os tomadores.",
  "incluir a coluna de tomador na listagem",
  "adicione o campo de CFOP no relatorio",
  "acrescentar o tomador na tabela",
  "ajusta esse relatorio para o padrao",
  "corrige a coluna de valor no arquivo",
  "troca o campo de remetente pelo de tomador",
  "atualizar o grupo do relatorio",
  "migra esse relatorio para o padrao a2o",
  "refazer a listagem com menos colunas",
  // Os que ja funcionavam antes: a regra nova nao pode ter quebrado nenhum.
  "gere o relatorio no padrao a2o",
  "cria um arquivo jrxml novo",
  "monta a listagem pronta para baixar",
  "profissionaliza esse relatorio",
];

const PEDIDOS_QUE_NAO_DEVEM_FORCAR = [
  "bom dia, tudo bem?",
  "me explica o que e um relatorio jasper",
  "qual o status do modelo?",
  // Pergunta SOBRE o relatorio nao e pedido para gerar.
  "esse relatorio tem quantas colunas?",
];

(async () => {
  for (const msg of PEDIDOS_QUE_DEVEM_FORCAR) {
    const forca = await agent.devoForcarGeracao(msg, { listagemArquivos: ARVORE_COM_JRXML });
    /* ⚠️ Truthy, nao `=== true`: desde 2026-12-17 a funcao devolve o NOME da
       ferramenta a forcar, porque forcar a de tabela numa ficha fazia o
       montador recusar e o modelo repassar a recusa. */
    checar(`forca a ferramenta: "${msg.slice(0, 44)}"`,
      typeof forca === "string" && forca.length > 0, `veio: ${forca}`);
  }
  for (const msg of PEDIDOS_QUE_NAO_DEVEM_FORCAR) {
    const forca = await agent.devoForcarGeracao(msg, { listagemArquivos: ARVORE_COM_JRXML });
    checar(`NAO forca: "${msg.slice(0, 44)}"`, forca === false);
  }

  /* Sem .jrxml na sandbox nao forca nada: obrigar a ferramenta sem arquivo de
     origem so faria o modelo inventar campos. */
  checar("sem .jrxml na sandbox nao forca",
    (await agent.devoForcarGeracao("gere o relatorio no padrao a2o", {
      listagemArquivos: ARVORE_SEM_JRXML,
    })) === false);

  checar("no modo documentos nao forca",
    (await agent.devoForcarGeracao("gere o relatorio no padrao a2o", {
      docs: true, listagemArquivos: ARVORE_COM_JRXML,
    })) === false);

  {
    /* ⚠️ Incoerencia medida em 2026-11-03: o resumo de um agregado manda
       "nao gere sem confirmar, pergunte", e o forcamento obriga uma chamada de
       ferramenta na mesma resposta. As duas regras se cancelam e o forcamento
       ganha, entao o modelo gerou em vez de perguntar. Mandar perguntar e
       obrigar a gerar nao podem valer juntos. */
    const fs = require("fs");
    const RAIZ = process.env.CIPHER_ARQUIVOS_RAIZ;
    const alvo = path.join(RAIZ, "origem-tipada.jrxml");

    fs.writeFileSync(alvo, AGREGADO);
    checar("origem AGREGADA nao forca a ferramenta: o modelo tem de perguntar",
      (await agent.devoForcarGeracao("inclua o campo tomador", {})) === false);

    /* ⚠️ Era "ficha tambem nao forca", e valia enquanto NAO existia ferramenta
       de ficha a partir de arquivo: forcar so produziria arquivo errado mais
       rapido. Com `ficha_a2o_de_arquivo` no lugar desde 2026-12-17, o certo e
       forcar ELA. O que continua proibido e forcar o montador de TABELA aqui. */
    fs.writeFileSync(alvo, FICHA);
    checar("origem FICHA forca a ferramenta de ficha",
      (await agent.devoForcarGeracao("inclua o campo tomador", {})) === "ficha_a2o_de_arquivo");

    fs.writeFileSync(alvo, LISTAGEM);
    checar("origem LISTAGEM continua forcando o montador de tabela",
      (await agent.devoForcarGeracao("inclua o campo tomador", {})) === "gerar_relatorio_a2o");

    fs.unlinkSync(alvo);
  }

  // ─── manual ───
  console.log("\nCarregamento do manual");

  checar("mensagem com jrxml carrega pelo gatilho direto",
    agent.ehSobreRelatorio("o que falta nesse arquivo jrxml?", {}) === true);
  checar("pedido de ticket carrega pelo inventario da sandbox",
    agent.ehSobreRelatorio("Por favor inserir no relatorio G os tomadores.", {
      listagemArquivos: ARVORE_COM_JRXML,
    }) === true);
  checar("o mesmo pedido sem .jrxml na sandbox nao carrega o manual",
    agent.ehSobreRelatorio("Por favor inserir no relatorio G os tomadores.", {
      listagemArquivos: ARVORE_SEM_JRXML,
    }) === false);
  checar("conversa comum nao carrega o manual",
    agent.ehSobreRelatorio("bom dia, tudo bem?", {
      listagemArquivos: ARVORE_COM_JRXML,
    }) === false);

  // ─────────────────────────────────────────────────────────────
  // 4. Guarda do arquivo que nao existe
  // ─────────────────────────────────────────────────────────────
  console.log("\nGuarda contra arquivo que nao foi gerado");

  // A resposta literal de 2026-11-03, que o usuario viu e acreditou.
  const RESPOSTA_REAL =
    "Preparei o relatório A2O com base nos dados e especificações fornecidos. " +
    "Aqui está o arquivo gerado com o nome relconhecimento_7_ajustado.jrxml:\n\n" +
    "# Relatorio: ReportXML\n\n# Gerado por: relconhecimento_7_ajustado.jrxml";

  checar("desmente a resposta real de 2026-11-03",
    agent.avisoDeArquivoNaoGerado({ text: RESPOSTA_REAL, toolCalls: [] }) !== null);

  for (const frase of [
    "Aqui está o arquivo pronto para baixar.",
    "Gerei o relatório no padrão A2O.",
    "O arquivo foi criado com sucesso.",
    "# Gerado por: saida.jrxml",
    "Você pode baixar o arquivo agora.",
  ]) {
    checar(`desmente: "${frase.slice(0, 40)}"`,
      agent.avisoDeArquivoNaoGerado({ text: frase, toolCalls: [] }) !== null);
  }

  checar("cala quando a ferramenta de escrita foi chamada",
    agent.avisoDeArquivoNaoGerado({
      text: "Gerei o relatório no padrão A2O.",
      toolCalls: [{ nome: "criar_arquivo" }],
    }) === null);

  checar("leitura nao conta como escrita",
    agent.avisoDeArquivoNaoGerado({
      text: "Gerei o relatório no padrão A2O.",
      toolCalls: [{ nome: "ler_arquivo" }],
    }) !== null);

  /* ⚠️ O caso que a negacao protege. Esta e a resposta CERTA para uma ficha, e
     sem o teste de negacao o proprio sistema a desmentiria. */
  for (const frase of [
    "Não gerei o arquivo porque isto é ficha cadastral e o montador faz tabela.",
    "Nenhum arquivo foi criado: o layout precisa do _ficha.py.",
    "Não é possível gerar o relatório com essas colunas.",
    "O arquivo não foi criado porque falta a coluna de tomador no contrato.",
  ]) {
    checar(`respeita a negacao: "${frase.slice(0, 40)}"`,
      agent.avisoDeArquivoNaoGerado({ text: frase, toolCalls: [] }) === null);
  }

  checar("resposta sem afirmacao nenhuma passa limpa",
    agent.avisoDeArquivoNaoGerado({
      text: "Esse relatório tem 6 colunas e agrupa por CFOP.",
      toolCalls: [],
    }) === null);

  /* A negacao vale pela FRASE: uma negativa sobre outro assunto na frase
     anterior nao pode calar o aviso. */
  checar("negacao de outra frase nao cala o aviso",
    agent.avisoDeArquivoNaoGerado({
      text: "Não consegui ler a pasta inteira. Gerei o relatório no padrão A2O.",
      toolCalls: [],
    }) !== null);

  checar("resposta vazia nao vira aviso",
    agent.avisoDeArquivoNaoGerado({ text: "", toolCalls: [] }) === null);

  /* ─── Sinal ESTRUTURAL: vale mais que a lista de frases ───
     O pedido era para gerar e nada foi escrito. Nao depende de o modelo
     escrever a afirmacao de um jeito previsto, que e o ponto fraco de
     reconhecer intencao por regex. */
  {
    const semAfirmar = {
      text: "Esse relatório agrupa por CFOP e tem 6 colunas visíveis.",
      toolCalls: [],
    };
    checar("pedido de geracao sem escrita avisa mesmo sem o modelo afirmar nada",
      agent.avisoDeArquivoNaoGerado(semAfirmar, { forcar: true }) !== null);
    checar("a mensagem do caso estrutural fala de expectativa, nao de contradicao",
      /O pedido era para produzir um arquivo/.test(
        agent.avisoDeArquivoNaoGerado(semAfirmar, { forcar: true })));
    checar("sem pedido de geracao a mesma resposta passa limpa",
      agent.avisoDeArquivoNaoGerado(semAfirmar, { forcar: false }) === null);
    checar("com escrita no fim, o sinal estrutural tambem cala",
      agent.avisoDeArquivoNaoGerado(
        { ...semAfirmar, toolCalls: [{ nome: "gerar_relatorio_a2o" }] },
        { forcar: true }
      ) === null);
    checar("leitura no fim nao satisfaz o pedido de geracao",
      agent.avisoDeArquivoNaoGerado(
        { ...semAfirmar, toolCalls: [{ nome: "ler_arquivo" }] },
        { forcar: true }
      ) !== null);
  }
  {
    /* Ficha: o modelo recusa com motivo, e o aviso ainda aparece porque o
       usuario pediu arquivo e nao tem arquivo. Mas a redacao nao pode
       desmenti-lo, senao o sistema vira ruido. */
    const recusaHonesta = {
      text: "Não gerei o arquivo: isto é ficha cadastral e o montador faz tabela. Use o _ficha.py.",
      toolCalls: [],
    };
    const aviso = agent.avisoDeArquivoNaoGerado(recusaHonesta, { forcar: true });
    checar("recusa honesta ainda avisa que nao ha arquivo", aviso !== null);
    checar("recusa honesta nao e acusada de afirmar o que nao fez",
      !/A resposta acima diz/.test(aviso || ""));
  }

  // ─────────────────────────────────────────────────────────────
  // 5. resolverConversa: a ordem que era o bug
  // ─────────────────────────────────────────────────────────────
  console.log("\nresolverConversa (laco, forcamento e aviso na mesma ordem)");

  {
    /* ⚠️ O caso exato que escapava: o modelo LE o arquivo e so depois responde
       em texto. O forcamento ficava antes do laco de leitura e nunca via esta
       segunda resposta. */
    const chamadas = [];
    const respostas = [
      { text: "", toolCalls: [{ id: "1", nome: "ler_arquivo", argumentos: { caminho: "x.jrxml" } }] },
      { text: "Aqui está o arquivo gerado com o nome novo.jrxml", toolCalls: [] },
      { text: "", toolCalls: [{ id: "2", nome: "criar_arquivo", argumentos: {} }] },
    ];
    const chamar = async (msgs, extras) => {
      chamadas.push(extras);
      return respostas[chamadas.length - 1];
    };
    const r = await agent.resolverConversa(chamar, [{ role: "user", content: "x" }], { forcar: true });
    checar("forca DEPOIS da leitura, nao so na primeira resposta",
      chamadas.length === 3 && chamadas[2].toolChoice === "required",
      `chamadas: ${JSON.stringify(chamadas)}`);
    checar("com a ferramenta chamada no fim, nao gruda aviso",
      !/Aviso do sistema/.test(r.text || ""));
  }

  {
    /* ⚠️ Ferramenta ERRADA tem de ser corrigida, nao so a ausencia dela. A
       guarda era "nao chamou nada", e por isso um teste do usuario em producao
       em 2026-12-17 levou 400: com `relcustoveiculo_21.jrxml` (ficha) o log
       registrou `forco ficha_a2o_de_arquivo` e logo abaixo
       `gerar_relatorio_a2o falhou ... e uma FICHA`. O forcamento sabia a
       ferramenta certa e nao agiu, porque havia UMA chamada: a errada. */
    const chamadas = [];
    const respostas = [
      { text: "", toolCalls: [{ id: "1", nome: "gerar_relatorio_a2o", argumentos: {} }] },
      { text: "", toolCalls: [{ id: "2", nome: "ficha_a2o_de_arquivo", argumentos: {} }] },
    ];
    const chamar = async (msgs, extras) => {
      chamadas.push({ extras, ultima: msgs[msgs.length - 1] });
      return respostas[chamadas.length - 1];
    };
    const r = await agent.resolverConversa(chamar, [{ role: "user", content: "x" }], {
      forcar: "ficha_a2o_de_arquivo",
    });
    checar("ferramenta ERRADA dispara a correcao", chamadas.length === 2, `chamadas: ${chamadas.length}`);
    checar("a retentativa manda so a ferramenta alvo",
      chamadas[1] && chamadas[1].extras.toolChoice === "required"
        && (chamadas[1].extras.tools || []).length === 1
        && chamadas[1].extras.tools[0].function.name === "ficha_a2o_de_arquivo",
      JSON.stringify((chamadas[1] || {}).extras || {}).slice(0, 200));
    checar("o texto da retentativa cita a ferramenta errada, nao 'responda em texto'",
      /gerar_relatorio_a2o nao serve/.test(String(chamadas[1]?.ultima?.content || "")),
      String(chamadas[1]?.ultima?.content || "").slice(0, 160));
    checar("termina com a ferramenta certa",
      (r.toolCalls || []).some((t) => t.nome === "ficha_a2o_de_arquivo"));
  }

  {
    /* Caso simetrico: chamando a ferramenta CERTA, nada e repetido. Sem isto a
       correcao acima poderia disparar sempre e dobrar a latencia. */
    const chamadas = [];
    const chamar = async (msgs, extras) => {
      chamadas.push(extras);
      return { text: "", toolCalls: [{ id: "1", nome: "ficha_a2o_de_arquivo", argumentos: {} }] };
    };
    await agent.resolverConversa(chamar, [{ role: "user", content: "x" }], {
      forcar: "ficha_a2o_de_arquivo",
    });
    checar("ferramenta CERTA nao dispara retentativa", chamadas.length === 1, `chamadas: ${chamadas.length}`);
  }

  {
    /* ⚠️ Sem descartar o manual o pedido ESTOURA o contexto: medido em
       2026-11-03, 9.315 tokens contra os 8.192 do modelo, e a conversa morria
       dizendo que o modelo estava fora do ar. */
    const MANUAL = "M".repeat(7900);
    const sistema = {
      role: "system",
      content: "prompt base\n\n=== COMO GERAR RELATORIO A2O (siga a risca) ===\n"
        + MANUAL + "\n=== fim do manual ===",
    };
    const msgs = [sistema, { role: "user", content: "gere" }];
    const tamanhos = [];
    const chamar = async (m) => {
      tamanhos.push(m[0].content.length);
      return tamanhos.length === 1
        ? { text: "", toolCalls: [{ id: "1", nome: "ler_arquivo", argumentos: { caminho: "x.jrxml" } }] }
        : { text: "", toolCalls: [{ id: "2", nome: "gerar_relatorio_a2o", argumentos: {} }] };
    };
    await agent.resolverConversa(chamar, msgs, { forcar: false });
    checar("o manual sai do prompt depois da leitura",
      tamanhos.length === 2 && tamanhos[1] < tamanhos[0] - 7000,
      `tamanhos do system prompt: ${tamanhos.join(" -> ")}`);
    checar("o resto do prompt base continua la",
      sistema.content.startsWith("prompt base"), sistema.content.slice(0, 40));
    checar("nao sobra marcador orfao do manual",
      !/COMO GERAR RELATORIO A2O|fim do manual/.test(sistema.content));
  }

  {
    /* ⚠️ O caso mais comum do fluxo real, e o que mais custou: o modelo propoe
       LEITURA e ESCRITA no mesmo turno. A condicao era `every` (so leitura),
       entao o laco nao rodava, ele nunca via a especificacao e a escrita saia
       com campos deduzidos do nome do arquivo. Medido em 2026-11-03. */
    const chamadas = [];
    const respostas = [
      { text: "", toolCalls: [
        { id: "1", nome: "ler_arquivo", argumentos: { caminho: "x.jrxml" } },
        { id: "2", nome: "gerar_relatorio_a2o", argumentos: { saida: "no-escuro.jrxml" } },
      ] },
      { text: "", toolCalls: [{ id: "3", nome: "gerar_relatorio_a2o", argumentos: { saida: "informado.jrxml" } }] },
    ];
    const chamar = async () => { chamadas.push(1); return respostas[chamadas.length - 1]; };
    const r = await agent.resolverConversa(chamar, [{ role: "user", content: "x" }], { forcar: false });
    checar("leitura junto com escrita: executa a leitura e pergunta de novo",
      chamadas.length === 2, `chamadas: ${chamadas.length}`);
    checar("a escrita proposta no escuro e descartada",
      (r.toolCalls || []).length === 1 && r.toolCalls[0].argumentos.saida === "informado.jrxml",
      JSON.stringify(r.toolCalls));
  }

  {
    // Modelo insiste em texto mesmo forcado: o usuario tem que ser avisado.
    const avisado = [];
    const chamar = async () => ({ text: "Aqui está o arquivo gerado.", toolCalls: [] });
    const r = await agent.resolverConversa(chamar, [{ role: "user", content: "x" }], {
      forcar: true,
      aoAvisar: (t) => avisado.push(t),
    });
    checar("aviso entra no texto final", /Aviso do sistema/.test(r.text));
    checar("aviso tambem vai pelo onDelta (o texto ja esta na tela)",
      avisado.length === 1 && /Aviso do sistema/.test(avisado[0]));
  }

  // ─────────────────────────────────────────────────────────────
  // 6. Guardas de gravacao do montador
  // ─────────────────────────────────────────────────────────────
  console.log("\nGuardas de gravacao (gerar_relatorio_a2o)");

  const fs = require("fs");
  const RAIZ = process.env.CIPHER_ARQUIVOS_RAIZ;

  /* Entra pelo `executarFerramenta`, que e o caminho que a rota usa, e nao pela
     funcao interna: guarda que so vale chamando direto nao protege nada. */
  async function gerar(spec) {
    try {
      const r = await arquivos.executarFerramenta("gerar_relatorio_a2o", spec);
      return { codigo: "OK", r };
    } catch (erro) {
      return { codigo: erro.codigo || erro.code || erro.name, mensagem: erro.message };
    }
  }

  const CONTRATO = Array.from({ length: 20 }, (_, i) => ({
    nome: `campo${i}`, classe: "java.lang.String",
  }));
  const COLUNAS_OK = [
    { titulo: "Remetente", campo: "campo0" },
    { titulo: "Tomador", campo: "campo1" },
    { titulo: "Valor", campo: "campo2" },
  ];

  {
    /* ⚠️ O caso que destruiu o arquivo de um cliente em 2026-11-03: a saida leva
       o nome de um .jrxml que o usuario enviou. Sem `herdarDe` explicito, a
       checagem de nomes nao roda e so esta guarda segura. */
    fs.writeFileSync(path.join(RAIZ, "origem-do-usuario.jrxml"),
      '<?xml version="1.0"?>\n<jasperReport name="origem"><field name="campo0" class="java.lang.String"/></jasperReport>');
    const res = await gerar({
      saida: "origem-do-usuario.jrxml", nome: "x", campos: CONTRATO, colunas: COLUNAS_OK,
    });
    checar("recusa gravar sobre .jrxml que o montador nao gerou",
      res.codigo === "SOBRESCREVERIA_ORIGEM", `veio ${res.codigo}: ${res.mensagem || ""}`);
    checar("a recusa sugere um nome concreto",
      /origem-do-usuario-a2o\.jrxml/.test(res.mensagem || ""), res.mensagem);
    checar("o arquivo de origem continua intacto",
      fs.readFileSync(path.join(RAIZ, "origem-do-usuario.jrxml"), "utf8").includes('name="origem"'));
  }
  {
    // Saida nova: grava normalmente e devolve o caminho para o botao de baixar.
    const res = await gerar({
      saida: "origem-do-usuario-a2o.jrxml", nome: "x", campos: CONTRATO, colunas: COLUNAS_OK,
    });
    checar("saida com nome novo grava", res.codigo === "OK", `${res.codigo}: ${res.mensagem || ""}`);
    checar("o resultado traz caminho, colunas e campos (o card mostra isso)",
      res.r && res.r.caminho && res.r.colunas === 3 && res.r.campos === 20,
      JSON.stringify(res.r));

    // Regerar POR CIMA da propria saida e permitido: tem o marcador.
    const denovo = await gerar({
      saida: "origem-do-usuario-a2o.jrxml", nome: "x", campos: CONTRATO, colunas: COLUNAS_OK,
    });
    checar("regerar sobre a propria saida e permitido", denovo.codigo === "OK",
      `${denovo.codigo}: ${denovo.mensagem || ""}`);
  }
  {
    /* Piso de colunas: 1 coluna num contrato largo foi o que saiu no pedido do
       cliente, e o arquivo era valido e inutil. */
    const res = await gerar({
      saida: "uma-coluna-a2o.jrxml", nome: "x", campos: CONTRATO,
      colunas: [{ titulo: "Remetente", campo: "campo0" }],
    });
    checar("recusa 1 coluna num contrato de 20 campos",
      res.codigo === "COLUNAS_DE_MENOS", `veio ${res.codigo}`);

    // Contrato estreito continua podendo ter 1 coluna.
    const estreito = await gerar({
      saida: "estreito-a2o.jrxml", nome: "x",
      campos: [{ nome: "campo0", classe: "java.lang.String" }],
      colunas: [{ titulo: "Unica", campo: "campo0" }],
    });
    checar("contrato de 1 campo ainda pode ter 1 coluna", estreito.codigo === "OK",
      `${estreito.codigo}: ${estreito.mensagem || ""}`);
  }
  {
    const res = await gerar({
      saida: "sem-colunas-a2o.jrxml", nome: "x", campos: CONTRATO, colunas: [],
    });
    checar("sem coluna nenhuma continua recusado", res.codigo === "SEM_COLUNAS");
  }
  {
    /* ⚠️ O defeito que nem o validador de XML nem o de padrao A2O pegam: o
       arquivo fica perfeito e as colunas apontam para campo que nao existe.
       Medido no arquivo que o usuario quase mandou para o cliente: rotulos
       certos, e o detalhe referenciando $F{G}, $F{dt} e $F{op}. */
    const inventado = await gerar({
      saida: "campo-inventado-a2o.jrxml", nome: "x", campos: CONTRATO,
      colunas: [
        { titulo: "Tomador", campo: "G" },
        { titulo: "Data", campo: "dt" },
        { titulo: "Operacao", campo: "campo3" },
      ],
    });
    checar("recusa coluna apontando para campo que nao existe",
      inventado.codigo === "CAMPO_INEXISTENTE", `veio ${inventado.codigo}`);
    checar("o erro nomeia os campos errados e o lugar deles",
      /G \(coluna "Tomador"\)/.test(inventado.mensagem || "") &&
      /dt \(coluna "Data"\)/.test(inventado.mensagem || ""), inventado.mensagem);
    checar("o erro lista os campos disponiveis, senao o modelo adivinha de novo",
      /Disponiveis \(20\): campo0, campo1/.test(inventado.mensagem || ""), inventado.mensagem);

    // KPI, total, agrupamento e grafico entram na mesma checagem.
    for (const [rotulo, extra] of [
      ["KPI", { kpis: [{ rotulo: "Total", campo: "naoExiste", calculo: "Sum" }] }],
      ["total do rodape", { totais: [{ coluna: "naoExiste", calculo: "Sum" }] }],
      ["agruparPor", { agruparPor: "naoExiste" }],
      ["grafico", { grafico: { tipo: "barra", categoria: "naoExiste", valor: "campo1" } }],
    ]) {
      const res = await gerar({
        saida: `ref-${rotulo.replace(/\W+/g, "-")}-a2o.jrxml`, nome: "x",
        campos: CONTRATO, colunas: COLUNAS_OK, ...extra,
      });
      checar(`${rotulo} com campo inexistente tambem e recusado`,
        res.codigo === "CAMPO_INEXISTENTE", `veio ${res.codigo}`);
    }

    // E o caminho feliz segue passando: tudo referenciando campo do contrato.
    const bom = await gerar({
      saida: "tudo-valido-a2o.jrxml", nome: "x", campos: CONTRATO, colunas: COLUNAS_OK,
      kpis: [{ rotulo: "Total", campo: "campo4", calculo: "Count" }],
      totais: [{ coluna: "campo2", calculo: "Sum" }],
      agruparPor: "campo0",
    });
    checar("referencia toda valida grava sem reclamar", bom.codigo === "OK",
      `${bom.codigo}: ${bom.mensagem || ""}`);
  }

  // ─────────────────────────────────────────────────────────────
  // 7. Conformidade com o padrao visual A2O
  // ─────────────────────────────────────────────────────────────
  console.log("\nPadrao visual (as tres listas do _conferir_padrao.py)");

  /* ⚠️ Estes casos existem porque o montador nasceu com as espessuras erradas
     (0.25 e 1.0 contra 0.5/0.75/1.25) e passou TRES DIAS gerando arquivo que o
     conferidor da A2O reprova. As sete checagens que o validador ja tinha eram
     todas sobre defeito que QUEBRA o arquivo; nenhuma olhava conformidade com o
     padrao visual, que e exatamente o que o usuario pede.
     Prova de verdade e a saida do montador passando, nao a constante conferida
     contra ela mesma. */
  {
    const montador = require("../montador-a2o");

    const variacoes = [
      ["listagem simples", { colunas: COLUNAS_OK }],
      ["com KPI", { colunas: COLUNAS_OK, kpis: [{ rotulo: "Total", campo: "campo4", calculo: "Count" }] }],
      ["com grupo e total", { colunas: COLUNAS_OK, agruparPor: "campo0", totais: [{ coluna: "campo2", calculo: "Sum" }] }],
      ["paisagem, 10 colunas", {
        paisagem: true,
        colunas: Array.from({ length: 10 }, (_, i) => ({ titulo: `C${i}`, campo: `campo${i}` })),
      }],
    ];

    for (const [rotulo, extra] of variacoes) {
      const xml = montador.montar({
        nome: "prova", titulo: "LISTAGEM", subtitulo: "Prova",
        campos: CONTRATO, saida: "prova.jrxml", ...extra,
      });
      const fontes = [...new Set([...xml.matchAll(/<font[^>]*\bsize="([0-9.]+)"/g)].map((m) => Number(m[1])))];
      const linhas = [...new Set([...xml.matchAll(/lineWidth="([0-9.]+)"/g)].map((m) => Number(m[1])))];
      const cores = [...new Set([...xml.matchAll(/(?:forecolor|backcolor|lineColor)="(#[0-9A-Fa-f]{6})"/g)]
        .map((m) => m[1].toUpperCase()))];

      checar(`${rotulo}: fonte toda na ESCALA`,
        fontes.every((f) => montador.ESCALA.includes(f)),
        `fora: ${fontes.filter((f) => !montador.ESCALA.includes(f)).join(", ")}`);
      checar(`${rotulo}: espessura toda em ESPESSURAS`,
        linhas.every((l) => montador.ESPESSURAS.includes(l)),
        `fora: ${linhas.filter((l) => !montador.ESPESSURAS.includes(l)).join(", ")}`);
      checar(`${rotulo}: cor toda na PALETA`,
        cores.every((c) => montador.PALETA.map((p) => p.toUpperCase()).includes(c)),
        `fora: ${cores.filter((c) => !montador.PALETA.map((p) => p.toUpperCase()).includes(c)).join(", ")}`);

      let aprovou = true, motivo = "";
      try { jrxml.validar(xml, { padraoA2O: true }); } catch (e) { aprovou = false; motivo = e.message; }
      checar(`${rotulo}: passa no validador de padrao`, aprovou, motivo.slice(0, 200));
    }

    // O valor exato importa: o conferidor compara numero, nao faixa.
    checar("ESPESSURAS e exatamente a lista do _ficha.py",
      montador.ESPESSURAS.join(",") === "0,0.5,0.75,1.25", montador.ESPESSURAS.join(","));

    // E o validador tem de REPROVAR espessura fora da lista, senao nao protege.
    const comEspessuraErrada = montador.montar({
      nome: "prova", titulo: "X", campos: CONTRATO, colunas: COLUNAS_OK, saida: "p.jrxml",
    }).replace('lineWidth="0.5"', 'lineWidth="0.25"');
    let reprovou = false;
    try { jrxml.validar(comEspessuraErrada, { padraoA2O: true }); } catch (_) { reprovou = true; }
    checar("validador REPROVA espessura fora da lista", reprovou);
  }

  // ─────────────────────────────────────────────────────────────
  // Ficha crua -> padrao A2O (ficha_a2o_de_arquivo, 2026-12-17)
  // ─────────────────────────────────────────────────────────────
  /* ⚠️ Fixture com GEOMETRIA de verdade, nao `rotulos(n)`: o que esta sendo
     testado aqui e justamente o emparelhamento por posicao, que uma fixture
     sem x/y nao exercita. Duas bandas, porque banda e o que vira secao, e a
     segunda tem um rotulo solto no topo para virar titulo. */
  const rot = (x, y, w, t) =>
    `<staticText><reportElement x="${x}" y="${y}" width="${w}" height="12"/><text><![CDATA[${t}]]></text></staticText>`;
  const val = (x, y, w, e) =>
    `<textField><reportElement x="${x}" y="${y}" width="${w}" height="12"/>` +
    `<textFieldExpression><![CDATA[${e}]]></textFieldExpression></textField>`;

  const FICHA_CRUA = `<?xml version="1.0"?>
<jasperReport name="crua" pageWidth="595" pageHeight="842" columnWidth="555">
<parameter name="LOGO_FILIAL" class="java.lang.String"/>
<field name="codigo" class="java.lang.String"/>
<field name="placa" class="java.lang.String"/>
<field name="valor" class="java.math.BigDecimal"/>
<detail>
<band height="30">${rot(2, 0, 70, "Código:")}${val(72, 0, 200, "$F{codigo}")}${rot(279, 0, 70, "Placa:")}${val(349, 0, 200, "$F{placa}")}</band>
<band height="30">${rot(0, 0, 80, "Bloco B")}${rot(0, 14, 70, "Valor:")}${val(72, 14, 100, "$F{valor}")}</band>
</detail>
</jasperReport>`;

  console.log("\nFicha crua para o padrao A2O");
  {
    const secoes = jrxml.secoesDaFicha(FICHA_CRUA);
    checar("separa uma secao por banda", secoes.length === 2, `secoes=${secoes.length}`);
    checar("rotulo solto no topo vira titulo da secao",
      secoes[1] && secoes[1].titulo === "Bloco B", JSON.stringify(secoes.map((s) => s.titulo)));
    const itens = secoes.flatMap((s) => s.itens);
    checar("emparelha os tres rotulos com os campos certos",
      itens.length === 3
        && itens[0].rotulo === "Código" && itens[0].campo === "codigo"
        && itens[1].rotulo === "Placa" && itens[1].campo === "placa"
        && itens[2].rotulo === "Valor" && itens[2].campo === "valor",
      JSON.stringify(itens.map((i) => [i.rotulo, i.campo])));
    checar("classe do campo vem do contrato",
      itens[2] && /BigDecimal/.test(itens[2].classe || ""), itens[2] && itens[2].classe);
  }

  {
    const fsp = require("fs/promises");
    const dir = process.env.CIPHER_ARQUIVOS_RAIZ;
    await fsp.mkdir(dir, { recursive: true });
    await fsp.writeFile(path.join(dir, "crua.jrxml"), FICHA_CRUA, "utf8");

    const r = await arquivos.executarFerramenta("ficha_a2o_de_arquivo", { origem: "crua.jrxml" });
    const saida = await fsp.readFile(path.join(dir, r.caminho), "utf8");

    checar("gera a saida com sufixo -a2o", r.caminho === "crua-a2o.jrxml", r.caminho);
    checar("a saida NAO tem columnHeader", !/<columnHeader>/.test(saida));
    /* ⚠️ Aqui se cobra "nao e listagem", nao "e ficha". Com 3 campos o
       `classificarLayout` devolve `indefinido`, e esta certo: ele exige sinal
       suficiente e uma fixture minima nao da. O risco que importa e a saida
       voltar a ser lida como TABELA na proxima leitura, porque ai o Cipher
       ofereceria `gerar_relatorio_a2o` no proprio arquivo que acabou de gerar.
       Com a ficha real de 63 campos o veredito e `ficha`, medido em 17/12. */
    checar("a saida nao e lida como listagem",
      jrxml.classificarLayout(saida).tipo !== "listagem", jrxml.classificarLayout(saida).tipo);
    checar("a saida passa no validador do padrao A2O", (() => {
      try { jrxml.validar(saida, { padraoA2O: true }); return true; } catch (_) { return false; }
    })());
    checar("o contrato da origem e preservado inteiro",
      /name="codigo"/.test(saida) && /name="placa"/.test(saida) && /name="valor"/.test(saida)
        && /name="LOGO_FILIAL"/.test(saida));
    checar("BigDecimal ganha o formatador de numero",
      /DecimalFormat\("#,##0\.00"/.test(saida));
    checar("o resultado declara as secoes",
      Array.isArray(r.secoes) && r.secoes.length === 2, JSON.stringify(r.secoes));

    /* As recusas: cada uma protege contra entregar arquivo plausivel e errado. */
    const recusa = async (nome, spec, codigo) => {
      let cod = null;
      try { await arquivos.executarFerramenta("ficha_a2o_de_arquivo", spec); }
      catch (e) { cod = e.code || e.codigo || e.message; }
      checar(nome, String(cod).includes(codigo), String(cod).slice(0, 120));
    };
    await recusa("recusa saida igual a origem",
      { origem: "crua.jrxml", saida: "crua.jrxml" }, "SAIDA_IGUAL_ORIGEM");

    await fsp.writeFile(path.join(dir, "lista.jrxml"), LISTAGEM_PEQUENA, "utf8");
    await recusa("recusa origem que e LISTAGEM",
      { origem: "lista.jrxml", saida: "lista-a2o.jrxml" }, "ORIGEM_E_LISTAGEM");
  }

  /* ⚠️ Fica aqui, e nao no testar-arquivos.js, porque o defeito apareceu neste
     fluxo: a ficha era gerada e o card dizia so "Feito.". O que se cobra e que
     TODA ferramenta que deixa arquivo ofereca download, e que as que nao
     deixam nao ofereçam. A lista equivalente vivia cravada no app.js e
     `gerar_ficha_a2o` passou cinco semanas sem botao. */
  /* ⚠️ A ferramenta FORCADA tem de casar com o formato da origem. Era booleana
     e a mensagem cravava `gerar_relatorio_a2o`: medido em producao em
     2026-12-17 com uma ficha de 3 campos, o forcamento obrigou o montador de
     TABELA, que recusou, e o modelo repassou a recusa falando em colunas.
     Forcar a ferramenta errada e pior que nao forcar. */
  console.log("\nQual ferramenta o forcamento escolhe");
  {
    const fsp2 = require("fs/promises");
    const dir = process.env.CIPHER_ARQUIVOS_RAIZ;
    const casos = [
      ["ficha.jrxml", FICHA, "ficha_a2o_de_arquivo"],
      ["lst.jrxml", LISTAGEM_PEQUENA, "gerar_relatorio_a2o"],
    ];
    for (const [nome, conteudo, esperado] of casos) {
      // So este .jrxml na pasta, para `origemMaisRecente` ser deterministico.
      for (const velho of await fsp2.readdir(dir)) {
        if (velho.endsWith(".jrxml")) await fsp2.rm(path.join(dir, velho), { force: true });
      }
      await fsp2.writeFile(path.join(dir, nome), conteudo, "utf8");
      const alvo = await agent.devoForcarGeracao("gere o relatorio no padrao a2o", {
        listagemArquivos: `- ${nome}`,
      });
      checar(`origem ${nome} forca ${esperado}`, alvo === esperado, `veio: ${alvo}`);
    }
  }

  /* ⚠️ Composto que E base de ficha oficial tem de OFERECER a oficial. Medido
     num teste do usuario em 2026-12-17: ele mandou `pessoa_imprimir_3.jrxml` e
     recebeu "nao ha caminho automatico, seria preciso um gerador novo". Correto
     sobre converter (2 subrelatorios), inutil na pratica: aquele arquivo e o
     BACKUP que o `_gerar_pessoa.py` le, e a ficha oficial dele sai em segundos.
     Recusar sem oferecer o que existe e o mesmo erro de forma do antigo
     "aponte o _ficha.py". */
  console.log("\nComposto que e base de ficha oficial");
  {
    const a2o = require("../a2o-oficial");
    checar("reconhece o BACKUP da ficha de pessoa",
      a2o.baseDoArquivo("pessoa_imprimir_3.jrxml") === "pessoa");
    checar("reconhece o BACKUP da ficha de veiculo",
      a2o.baseDoArquivo("veiculo_imprimir_4.jrxml") === "veiculo");
    checar("arquivo qualquer nao vira base oficial",
      a2o.baseDoArquivo("relatorio-do-cliente.jrxml") === null);
    checar("nome vazio nao quebra nem casa", a2o.baseDoArquivo("") === null);

    const COMPOSTO = `<?xml version="1.0"?>
<jasperReport name="comp" pageWidth="595" pageHeight="842">
${campos(10)}
<detail><band height="106">${rotulos(20)}<subreport><subreportExpression>x</subreportExpression></subreport></band></detail>
</jasperReport>`;

    const fsp3 = require("fs/promises");
    const dir = process.env.CIPHER_ARQUIVOS_RAIZ;
    await fsp3.writeFile(path.join(dir, "pessoa_imprimir_3.jrxml"), COMPOSTO, "utf8");
    const r = await arquivos.executarFerramenta("ler_arquivo", { caminho: "pessoa_imprimir_3.jrxml" });
    const av = String(r.aviso || "");
    checar("o aviso oferece a base oficial", /gerar_ficha_a2o com base "pessoa"/.test(av), av.slice(-240));
    /* ⚠️ Estes dois cobravam a frase ANTIGA ("nao e uma conversao do arquivo
       enviado"), que enganou o usuario em 2026-12-17: ele leu como "e outro
       documento" e pediu que o Cipher achatasse os subs, sem saber que a ficha
       oficial ja e o achatamento (0 subreport, jr:list com subDataset no
       proprio arquivo). Agora se cobra que a explicacao diga ARQUIVO UNICO e
       lista interna, e que NAO diga "outro documento". */
    checar("explica que e arquivo unico com lista interna",
      /ARQUIVO UNICO/.test(av) && /jr:list/.test(av), av.slice(-260));
    checar("proibe chamar a frase de 'outro documento'",
      /Nao diga que e "outro documento"/.test(av));
    checar("e continua proibindo as duas ferramentas erradas",
      /NAO chame gerar_relatorio_a2o nem ficha_a2o_de_arquivo/.test(av));

    await fsp3.writeFile(path.join(dir, "cliente-qualquer.jrxml"), COMPOSTO, "utf8");
    const r2 = await arquivos.executarFerramenta("ler_arquivo", { caminho: "cliente-qualquer.jrxml" });
    /* ⚠️ Este caso virou o contrario em 2026-12-17, por decisao do usuario:
       "quando nao tiver um modelo, a Cipher precisa saber criar um ou ajustar o
       relatorio do mesmo jeito". Antes cobrava "sem oferta"; agora cobra que
       OFERECA a conversao do corpo principal E que avise da omissao dos subs.
       O que nao pode voltar e oferecer uma base oficial que nao existe. */
    const av2 = String(r2.aviso || "");
    checar("composto SEM base oficial oferece converter o corpo principal",
      /ficha_a2o_de_arquivo/.test(av2) && !/gerar_ficha_a2o com base/.test(av2), av2.slice(-240));
    checar("e avisa que os subrelatorios NAO entram",
      /NAO entram/.test(av2) && /omitido/.test(av2), av2.slice(-200));
  }

  /* ⚠️ Subrelatorio vira `jr:list` no MESMO arquivo quando o DTO da colecao e
     encontrado. Decisao do usuario em 2026-12-17, depois de ele autorizar o
     `DTO/` no servidor. O que se cobra aqui e o contrato dos dois lados:
     resolvido vira lista, NAO resolvido vira omissao declarada. Nunca campo
     inventado. */
  console.log("\nSubrelatorio virando lista interna");
  {
    const a2o = require("../a2o-oficial");
    /* ⚠️ O nome da colecao e DESCOBERTO no disco, nao cravado aqui. Este
       repositorio e PUBLICO e o nome das classes do ERP do cliente e interno:
       cravar o nome de uma delas publicaria um pedaco do modelo de dados dele sem
       necessidade nenhuma, porque o que se testa e a RESOLUCAO, nao um nome
       especifico. */
    const dto = a2o.primeiraColecaoResolvivel();
    const temDto = !!dto;
    if (!temDto) {
      console.log("  (pulado: DTO/ nao esta nesta maquina)");
    } else {
      checar("resolve os campos da colecao pelo DTO",
        /DTO$/.test(dto.classe) && dto.campos.length > 0,
        `${dto.classe}: ${dto.campos.length} campos`);
      checar("nao resolve nome fora da convencao",
        a2o.camposDaColecao("naoExisteEssaColecao") === null);
      checar("nome invalido nao quebra", a2o.camposDaColecao("") === null);

      const montador = require("../montador-a2o");
      const xml = montador.montar({
        nome: "x", titulo: "FICHA", subtitulo: "X",
        campos: [{ nome: dto.colecao, classe: "java.util.List" }],
        secoes: [{ titulo: "Dados", itens: [{ rotulo: "Nome", campo: "nome", classe: "java.lang.String" }] }],
        listas: [{ titulo: dto.colecao, colecao: dto.colecao, campos: dto.campos }],
      });
      checar("emite jr:list e subDataset, sem subreport",
        /<jr:list /.test(xml) && /<subDataset /.test(xml) && !/<subreport[\s>]/.test(xml));
      checar("o subDataset vem ANTES do parameter e do field",
        xml.indexOf("<subDataset ") < xml.indexOf("<field name="), "ordem do DTD");
      checar("a fonte de dados tem guarda de nulo",
        /== null \? new java\.util\.ArrayList\(\)/.test(xml));
      checar("o xmlns:jr vai no proprio jr:list", /<jr:list xmlns:jr=/.test(xml));
      checar("a saida com lista passa no validador do padrao", (() => {
        try { jrxml.validar(xml, { padraoA2O: true }); return true; } catch (_) { return false; }
      })());
    }

    /* ⚠️ Limpa os dois COMPOSTO. A sandbox de teste PERSISTE entre execucoes, e
       deixar composto nela faz `devoForcarGeracao` desligar o forcamento na
       rodada SEGUINTE: na primeira vez isso reprovou 14 casos que nao tinham
       nada a ver, e o relatorio apontou o lugar errado. */
    const fspLimpeza = require("fs/promises");
    for (const lixo of ["pessoa_imprimir_3.jrxml", "cliente-qualquer.jrxml"]) {
      await fspLimpeza.rm(path.join(process.env.CIPHER_ARQUIVOS_RAIZ, lixo), { force: true });
    }
  }

  /* ⚠️ Topbar OFICIAL em todo modelo gerado, com .py ou sem. Decisao do usuario
     em 2026-12-17. O `AGENTS.md` da A2O proibe redesenhar o cabecalho, e o
     oficial tem PNG de 24x (triangulo, listras, icones) que nao se reproduz em
     retangulo e linha. O montador pede o cabecalho ao proprio `_ficha.py`; o
     desenho vetorial daqui virou FALLBACK declarado. */
  console.log("\nTopbar oficial em tudo que e gerado");
  {
    const a2o = require("../a2o-oficial");
    const montador = require("../montador-a2o");
    const base = {
      nome: "x", titulo: "FICHA", subtitulo: "X",
      campos: [{ nome: "a", classe: "java.lang.String" }],
      secoes: [{ titulo: "Dados", itens: [{ rotulo: "A", campo: "a", classe: "java.lang.String" }] }],
    };

    const cab = await a2o.cabecalhoOficial({ titulo: "FICHA DE TESTE" });
    if (!cab) {
      console.log("  (pulado: repositorio da A2O ou venv ausente nesta maquina)");
    } else {
      checar("o cabecalho oficial traz PNG embutido",
        cab.elementos.join("").includes("Base64.getDecoder"), `elementos: ${cab.elementos.length}`);
      checar("e declara os parametros que exige",
        cab.parametros.some((p) => p.nome === "LOGO_FILIAL" && p.classe === "java.io.InputStream"));

      const comOficial = montador.montar({ ...base, cabecalhoPronto: cab });
      checar("o montador usa o cabecalho oficial quando recebe",
        comOficial.includes("Base64.getDecoder"));
      checar("e declara LOGO_FILIAL mesmo sem ele no contrato",
        /<parameter name="LOGO_FILIAL" class="java\.io\.InputStream"\/>/.test(comOficial));
      checar("a saida com topbar oficial passa no validador", (() => {
        try { jrxml.validar(comOficial, { padraoA2O: true }); return true; } catch (_) { return false; }
      })());

      const semOficial = montador.montar(base);
      checar("sem o oficial, cai no equivalente vetorial (nao quebra)",
        !semOficial.includes("Base64.getDecoder") && /<pageHeader>/.test(semOficial));
      checar("parametro do topbar NAO entra no caminho vetorial",
        !/<parameter name="LOGO_FILIAL"/.test(semOficial));
    }
  }

  console.log("\nQuem entrega arquivo para baixar");
  {
    for (const t of ["ficha_a2o_de_arquivo", "gerar_ficha_a2o", "gerar_relatorio_a2o",
                     "criar_arquivo", "editar_arquivo"]) {
      checar(`${t} entrega arquivo`, arquivos.entregaArquivo(t) === true);
    }
    /* `apagar_arquivo` escreve no disco (move para a Lixeira) e devolve
       `caminho`: oferecer download dele daria 404 no arquivo apagado. */
    for (const t of ["apagar_arquivo", "ler_arquivo", "listar_pasta"]) {
      checar(`${t} NAO entrega arquivo`, arquivos.entregaArquivo(t) === false);
    }
    checar("ferramenta desconhecida nao entrega arquivo",
      arquivos.entregaArquivo("inexistente") === false);
  }

  console.log(`\nRESULTADO: ${ok} ok, ${falhas} falha(s)`);
  process.exit(falhas ? 1 : 0);
})();
