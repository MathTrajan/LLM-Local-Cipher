# Como gerar .jrxml no padrão A2O Sistemas

JasperReports 6.8.0 é a versão do servidor. Relatório alimentado por **bean**,
não por SQL: `<queryString language="XPath">` fica vazio e os `<field>` espelham
getters do DTO.

## 1. Estrutura mínima de um jrxml

A **ordem dos elementos filhos de `<jasperReport>` é obrigatória**. Ordem errada
quebra a compilação mesmo com XML bem formado: o `xmllint` aprova e o Jasper
recusa pelo schema. Ordem válida:

`property` → `import` → `style` → `subDataset` → `parameter` → `queryString` →
`field` → `sortField` → `variable` → `filterExpression` → `group` →
`background` → `title` → `pageHeader` → `columnHeader` → `detail` →
`columnFooter` → `pageFooter` → `lastPageFooter` → `summary` → `noData`

```xml
<?xml version="1.0" encoding="UTF-8"?>
<jasperReport xmlns="http://jasperreports.sourceforge.net/jasperreports"
 xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
 xsi:schemaLocation="http://jasperreports.sourceforge.net/jasperreports http://jasperreports.sourceforge.net/xsd/jasperreport.xsd"
 name="MeuRelatorio" pageWidth="595" pageHeight="842" columnWidth="555"
 leftMargin="20" rightMargin="20" topMargin="20" bottomMargin="20"
 uuid="GERE-UM-UUID-UNICO">
  <parameter name="LOGO_FILIAL" class="java.io.InputStream"/>
  <queryString language="XPath"><![CDATA[]]></queryString>
  <field name="placa" class="java.lang.String"/>
  <sortField name="placa"/>
  <variable name="TOTAL" class="java.math.BigDecimal" calculation="Sum">
    <variableExpression><![CDATA[$F{valor} == null ? BigDecimal.ZERO : $F{valor}]]></variableExpression>
  </variable>
  <pageHeader><band height="90" splitType="Stretch"/></pageHeader>
  <detail><band height="12" splitType="Stretch"/></detail>
  <pageFooter><band height="14"/></pageFooter>
</jasperReport>
```

Banda não usada pode ficar vazia (`<band splitType="Stretch"/>`), mas na posição
certa. Variável que consome outra vem **depois** dela: a ordem de declaração é a
de avaliação.

## 2. Paleta e tipografia A2O

Só estas cores. Outra não passa no conferidor. Preto não entra.

| Hex | Uso |
|---|---|
| `#415F83` | azul A2O: cabeçalho de tabela, card, título, filete |
| `#CBD6E3` | texto claro sobre o azul |
| `#6A84A3` | filete sobre o azul |
| `#EDF1F6` | linha zebrada |
| `#F2F5F9` | faixa, fundo claro |
| `#5B6675` | rótulo, texto secundário |
| `#9AA5B1` | borda de caixa |
| `#C9D0D8` | separador de tabela |
| `#1E2329` | texto normal |
| `#B3261E` | alerta |
| `#FFFFFF` | branco |

⚠️ **Nunca use `#4C537B`.** É o azul dos cabeçalhos antigos do `BACKUP/` e foi
recusado ("não ficou no azul"). O `#415F83` foi medido na barra do CFAWeb.

Tamanhos de fonte. Só estes valores, sem `fontName` (usar a fonte padrão do
servidor): **5,5** rótulo de campo, cabeçalho de coluna e selo pequeno;
**6,5** rodapé e cabeçalho de tabela em cartão; **7** célula de tabela e linha
secundária; **8** valor de campo e título de seção; **10** nome da filial e
situação; **12** nome principal e CPF/CNPJ; **15** número na caixa do documento;
**19** placa principal.

Espessura de linha: `0.5` separador e borda, `0.75` filete e caixa, `1.25` linha
de cabeçalho e placa.

Altura mínima de caixa: 6,5 pt precisa de 9; 5,5 pt precisa de 8. Abaixo disso o
Jasper **some com o texto sem avisar**.

## 3. Regras de pasta e nome do arquivo

Caminho: `<CLIENTE>/<Módulo>/<ROTINA>[ - Nome]/<SUBROTINA>[ - Descrição]/`. O
`.jrxml` entregue fica na pasta da sub-rotina; o padrão exportado do sistema fica
no `BACKUP/` dela e **nunca se edita**.

Nome do arquivo: `<rotina>_<subrotina>_<layout>`. Exemplo:
`veiculo_imp_controle_pneus_7.jrxml` em
`Cadastro/VEICULO/IMP_CONTROLE_PNEUS - Controle de Pneus/`. Gerenciador (`rel*`,
como `relcpr_parcela_31`) sai sem sub-rotina no nome.

Módulo = pacote do DTO que alimenta o relatório. `ger` = `Cadastro/`,
`tms` = `Transporte/`, `fin` = `Financeiro/`, `alm` = `Almoxarifado/`,
`vda` = `Vendas/`, `fro` = `Frota/`, `fis` = `Fiscal/`, `sis` = `Sistema/`,
`agn` = `Agronegócio/`. O DTO certo cobre 100% dos `<field>`.

Nome legível ao lado do código só entra quando acrescenta informação
(`RELCPR_PARCELA - Contas a Pagar e Receber`); senão, código puro (`VEICULO`).
Subrelatório leva prefixo `sub` em camelCase.

## 4. Contrato com o sistema

Parâmetros e `<field>` são **contrato com o sistema**, não layout. Copie do
`.jrxml` do `BACKUP/` sem alterar **nome, classe nem ordem**, inclusive os campos
que o relatório novo não usa.

Por quê: o relatório é instanciado contra o DTO do servidor. `<field>` que o DTO
não tenha derruba a emissão com `Error retrieving field value from bean:
<campo>`. Campo removido ou renomeado quebra servidor com DTO mais antigo.

Só chame getters que o padrão já usa ou que aparecem nos rótulos dele. Enum sai
por `String.valueOf($F{x})`. Os 17 parâmetros padrão da A2O (`SUBREPORT_DIR`,
`RODAPE_PADRAO`, `RODAPE`, `LOGO_FILIAL`, `RAZAOSOCIAL_FILIAL`, os `*_FILIAL`,
`CIDADE`, `DATAPESQUISA`, `HORAPESQUISA`, `NOME_USUARIO`, `FILTROS`) vêm todos do
BACKUP. Filial e telefone chegam só com dígitos: a máscara é feita no layout.
`$P{FILTROS}` já vem com o rótulo "Filtros:".

A liberdade é do layout para dentro: bandas, grupos, variáveis, estilos, filtro
de exibição e formatação.

## 5. Armadilhas

1. **`style` fora do `<reportElement>`.** Sintoma: `xmllint` aprova e o Jasper
   recusa pelo schema. Causa: `style` é atributo do `reportElement`, não do
   elemento pai. Correção: `<textField><reportElement style="X" .../>`, nunca
   `<textField style="X">` nem `<staticText style="X">`.
2. **`pattern="dd/MM/yyyy"` não pega em `java.time.LocalDate`.** Sintoma: a data
   sai ISO (`2026-08-03`). Causa: o pattern usa `SimpleDateFormat`, que só entende
   `java.util.Date`; o `LocalDate` cai no `toString()`. Correção, sem mudar o tipo
   do field:
   `$F{data} == null ? "" : $F{data}.format(java.time.format.DateTimeFormatter.ofPattern("dd/MM/yyyy"))`.
   Em `LocalDateTime`, ou para célula de data no Excel:
   `java.sql.Date.valueOf($F{x}.toLocalDate())` com `pattern="dd/MM/yyyy"`.
3. **Grupo que não agrupa.** Sintoma: o mesmo valor aparece várias vezes, com
   vários subtotais. Causa: o grupo só quebra na troca de valor entre linhas
   consecutivas, e a lista chega em outra ordem. Correção: `<sortField>`, antes
   das `variable`.
4. **Subrelatório em layout da base A2O.** Sintoma:
   `Resource not found .../Arquivos/<empresa>/subMASTER….jasper`. Causa: layout
   global vale para todas as empresas, mas o sub é procurado na pasta da empresa
   que emite. Correção: nada de subrelatório. Lista vai em `jr:list`/`jr:table`
   ou em variável com stream, num arquivo único.
5. **`isIgnorePagination`.** Sintoma: a folha sai com 555 de altura, menor que a
   largura, e a impressora gira para paisagem; em volume grande estoura memória
   no exportador. Correção: não declarar. Para planilha, paginar com cabeçalho só
   na página 1 dá o mesmo XLSX.
6. **Página fora do A4.** Use retrato `pageWidth="595" pageHeight="842"`,
   `columnWidth="555"`, margens 20. Paisagem (842 × 595) só quando o layout que o
   cliente mandou é paisagem.
7. **`uuid` repetido.** Causa: layout copiado de outro mantém os `uuid`.
   Correção: `uuid` único por relatório e por elemento.
8. **Caractere que não existe na Helvetica.** Sintoma: quadrado ou vazio no PDF.
   Não use `−` (U+2212), `➜` nem `✂`. Use `–`, `-` ou texto.
9. **`$V{}` no `groupHeader` vale o registro anterior.** Sintoma: o título mostra
   o grupo de cima, ou "null" no primeiro. Correção: `evaluationTime="Group"` com
   `evaluationGroup`, ou calcular na própria expressão do cabeçalho.
10. **Imagem por URL sem `onErrorType`** derruba a emissão inteira quando o link
    falha. Use base64 embutido ou vetorial, com `onErrorType="Blank"`.
11. **Outros erros de compilação do 6.8.0:** `<textElement>` vem logo depois de
    `reportElement`/`box`, nunca no fim do `textField`; `\d` na expressão dá
    "Invalid escape sequence" (use `[0-9]`); frame com filho mais largo que ele
    não compila.
12. **Divisão sem guarda de zero e de nulo** estoura mesmo em registro que o
    `filterExpression` descarta: com `sortField` o Jasper calcula as variáveis de
    todos os registros antes de filtrar.

## 6. Checklist antes de entregar

```bash
# XML bem formado
xmllint --noout novo.jrxml

# nenhum style fora do reportElement (tem que dar 0)
grep -c 'textField style=\|staticText style=\|rectangle style=' novo.jrxml

# contrato de fields igual ao padrão (saída vazia = ok)
diff <(grep -o '<field name="[^"]*" class="[^"]*"' BACKUP/padrao.jrxml) \
     <(grep -o '<field name="[^"]*" class="[^"]*"' novo.jrxml)

# padrão visual, contrato e demais checagens (--sub se for subrelatório)
python3 -I _conferir_padrao.py novo.jrxml BACKUP/padrao.jrxml
```

O conferidor reprova fonte, cor e espessura fora do padrão, contrato diferente do
padrão e as armadilhas 1, 5, 6 e 7.

⚠️ **Nada disso é compilar.** O teste real é o cliente emitir no servidor. Diga
isso no retorno em vez de afirmar que passou.
