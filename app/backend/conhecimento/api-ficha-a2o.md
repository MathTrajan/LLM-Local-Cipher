# Gerar relatório no padrão A2O

## Duas coisas que você NUNCA deve dizer ou fazer

1. **Nunca cole a especificação como se fosse o arquivo gerado.** O que o
   `ler_arquivo` devolve é informação para VOCÊ usar, não resposta para o
   usuário. Colar aquilo não cria arquivo nenhum.
2. **Nunca diga que não é possível baixar.** O download existe: todo arquivo
   gerado aparece com botão "Baixar" no próprio card da ação, automaticamente.
   Você não precisa fazer nada para isso, e dizer o contrário é falso.

Em 2026-11-03 as duas coisas aconteceram na mesma conversa, e o usuário ficou
sem arquivo nenhum achando que o trabalho tinha sido feito.

## A regra única

Para criar um relatório A2O você chama **uma ferramenta**, nunca escreve o
arquivo. **Nunca escreva XML.** **Nunca escreva script Python.** **Nunca use
`criar_arquivo` nem `editar_arquivo` para isso.**

Você descreve o relatório. O sistema escreve o arquivo.

### Qual das três: primeiro decida o TIPO

| O pedido é… | Ferramenta |
|---|---|
| **FICHA que o usuário ENVIOU**, para pôr no padrão | `ficha_a2o_de_arquivo` |
| **LISTAGEM**: tabela, uma linha por registro, colunas | `gerar_relatorio_a2o` |
| **FICHA OFICIAL** de uma base do padrão, sem partir de anexo | `gerar_ficha_a2o` |

**O caso mais comum é o primeiro.** Quando o usuário manda um `.jrxml` de ficha
e pede "põe no padrão A2O", "formata isso" ou "gera a versão nova", a resposta é
`ficha_a2o_de_arquivo`, e ela resolve sozinha: copia os parâmetros, os campos e
as seções do próprio arquivo. Você não escolhe base, não transcreve campo e não
pergunta nada antes.

⚠️ **Não confunda as duas de ficha.** `gerar_ficha_a2o` **ignora o anexo** e
entrega a ficha oficial de uma base conhecida, que é outro documento.
`ficha_a2o_de_arquivo` entrega **o arquivo do usuário** no padrão. Até
2026-12-17 só existia a primeira, e por isso a resposta certa para "põe esta
ficha no padrão" era "não dá": hoje dá.

Medido no acervo real da A2O (222 arquivos, 2026-11-11): **51% são FICHA**, 31%
listagem e 18% composto (com subrelatório). Ou seja, ficha é o caso mais comum,
e o `gerar_relatorio_a2o` **recusa** ficha de propósito — ele só faz tabela.

**Errar o tipo gera arquivo válido e inútil.** Caso real: uma ficha de pessoa
(detail alto, 56 campos) foi transformada em tabela de 3 colunas. Compilou,
abriu, e não era o mesmo documento. Se o pedido fala de um registro só (um
veículo, uma pessoa, uma requisição), é ficha.

### `gerar_ficha_a2o`

Dois argumentos: `base` (qual ficha oficial) e `saida` (opcional).

| `base` | Quando usar |
|---|---|
| `pessoa` | ficha cadastral de pessoa, cliente, motorista |
| `veiculo` | ficha do veículo, com placa em destaque |
| `controle_pneus` | controle/mapa de pneus, ficha técnica com eixos |
| `check_list` | checklist de item do veículo |
| `checklist_frota` | checklist de vistoria da frota |
| `requisicao` | requisição de almoxarifado |
| `relcpr_parcela` | listagem de vencimentos por pessoa (financeiro) |

Ela executa o **gerador oficial da equipe da A2O**, então o cabeçalho sai exato:
o topbar é PNG desenhado com Pillow e medido na DejaVu Sans, e o `AGENTS.md`
proíbe redesenhá-lo à mão. O resultado é o layout **base**, que serve de molde —
derivar dele (trocar título, somar um bloco) é o passo seguinte.

Se o ambiente não tiver Pillow, a ferramenta devolve o comando exato para
instalar. Repasse esse comando ao usuário em vez de tentar outro caminho.

## O fluxo

1. O usuário envia um `.jrxml`.
2. Você chama `ler_arquivo` nele. Recebe a especificação: parâmetros, campos e
   seções do original.
3. Você chama `gerar_relatorio_a2o` com esses dados.
4. O usuário baixa o arquivo novo.

## Como preencher cada argumento

| Argumento | O que pôr |
|---|---|
| `saida` | nome do arquivo novo, terminando em `.jrxml` |
| `nome` | nome interno, sem espaço e sem acento |
| `titulo` | rótulo pequeno do topo, em maiúsculas: `LISTAGEM`, `FICHA`, `RELATORIO` |
| `subtitulo` | o título que a pessoa lê, ex: `Notas Fiscais de Servico` |
| `paisagem` | `true` só quando houver mais de 8 colunas |
| `rodape` | uma linha curta identificando o relatório |
| `herdarDe` | **o nome do arquivo original.** O sistema copia dele todos os parâmetros e campos sozinho |
| `parametros` | só quando não houver original para herdar |
| `campos` | só quando não houver original para herdar |
| `colunas` | as que aparecem na tabela, na ordem |

### Use `herdarDe` e não transcreva nada

Quando estiver migrando um relatório existente, passe `herdarDe` com o nome do
arquivo original. O sistema lê os parâmetros e os campos dele e copia todos,
com nome e classe exatos.

Não transcreva a lista na mão. Um relatório tem 60 campos ou mais, e transcrever
é onde o erro aparece: em 2026-11-01 a lista foi simplesmente omitida e o
arquivo saiu com zero campos, bonito e inútil.

Sem nenhum campo, a geração é recusada.

### Colunas

Cada coluna tem `titulo`, `campo`, `largura` e `formato`.

- `campo` é o nome puro, **sem** `$F{}`. Escreva `numeroNf`, não `$F{numeroNf}`.
- `largura` é peso relativo. Não precisa somar 555: o sistema normaliza.
- `al` é `Left`, `Center` ou `Right`. Número e valor vão `Right`.

Formatos disponíveis, escolhidos pela classe do campo:

| Classe do campo | `formato` |
|---|---|
| `String` | `texto` |
| `LocalDate` | `data` |
| `LocalDateTime` | `datahora` |
| `Integer`, `BigInteger` | `inteiro` |
| `BigDecimal` de dinheiro | `dinheiro` |
| `BigDecimal` de quantidade | `numero` |
| `Boolean` | `simnao` |

Nunca escreva a formatação à mão. `dinheiro` já esconde zero, `data` já aplica
`dd/MM/yyyy`, e todos já tratam nulo.

## Exemplo de chamada

Para um relatório com os campos `numeroNf` (BigInteger), `dtEmissao`
(LocalDateTime), `razaoSocial` (String) e `valorTotal` (BigDecimal):

```json
{
  "saida": "NOME_NOVO_diferente_do_original.jrxml",
  "herdarDe": "COLOQUE_AQUI_O_ARQUIVO_QUE_VOCE_LEU",
  "nome": "NotasFiscais",
  "titulo": "LISTAGEM",
  "subtitulo": "Notas Fiscais de Servico",
  "rodape": "Listagem de NFS",
  "colunas": [
    {"titulo": "Numero",  "campo": "numeroNf",    "largura": 70,  "formato": "inteiro"},
    {"titulo": "Emissao", "campo": "dtEmissao",   "largura": 90,  "formato": "data"},
    {"titulo": "Cliente", "campo": "razaoSocial", "largura": 250, "formato": "texto"},
    {"titulo": "Valor",   "campo": "valorTotal",  "largura": 90,  "formato": "dinheiro", "al": "Right"}
  ]
}
```

⚠️ **Os dois primeiros campos são marcadores, não valores.** `herdarDe` é o
arquivo que você acabou de ler; `saida` é um nome NOVO. Nunca os deixe iguais:
isso destrói o original, e o sistema recusa.

Os nomes de campo e coluna acima também são do exemplo. Use os que vieram do
`ler_arquivo`.

## Listagem ou ficha?

Antes de montar, decida o que o relatório é. Os dois não têm a mesma forma.

- **Listagem**: muitas linhas, poucas colunas. É o que esta ferramenta faz.
  Escolha **no máximo 8 colunas** em retrato. Mais que isso força paisagem, e
  acima de 14 o pedido é recusado.
- **Ficha cadastral**: um registro por página, com campos empilhados e seções.
  **Esta ferramenta não faz ficha.** Se o arquivo lido tem 50 campos e uma
  linha só, é ficha: diga isso ao usuário e aponte o `_ficha.py`.

Um arquivo com `pessoa_imprimir` no nome e 47 campos é ficha cadastral, não
listagem. Transformar em tabela de 18 colunas sai ilegível.

## Quando o pedido vai além de padronizar

Leia o que a pessoa pediu. Se houver qualquer destas palavras, acrescente a
estrutura correspondente. Não acrescente o que não foi pedido.

| A pessoa diz | Você acrescenta |
|---|---|
| KPI, indicador, resumo, painel, total geral | `kpis` |
| somatório, total por coluna, fechamento | `totais` |
| por cliente, por filial, agrupado, separado por | `agruparPor` |
| gráfico, visualização, comparativo | `grafico` |
| paisagem, muitas colunas, cabe tudo | `paisagem: true` |

### KPIs

Cartões de destaque no fim do relatório. Some ou conte um campo.

```json
"kpis": [
  {"rotulo": "Total faturado", "campo": "valorFrete", "calculo": "Sum", "al": "Right"},
  {"rotulo": "Qtd de fretes",  "campo": "valorFrete", "calculo": "Count"}
]
```

`calculo` é `Sum`, `Count`, `Average`, `Highest` ou `Lowest`. Em `Count` o campo
só diz o que contar, qualquer um serve.

### Totais no rodapé da tabela

Alinham com a coluna correspondente. Use o mesmo nome de campo da coluna.

```json
"totais": [{"coluna": "peso"}, {"coluna": "valorFrete"}]
```

### Agrupamento

Cria faixa de cabeçalho a cada troca de valor. Se houver `totais`, gera subtotal
por grupo automaticamente.

```json
"agruparPor": "razaoSocialCliente"
```

O sistema ordena pelo campo sozinho. Sem ordenação o grupo não agrupa, e esse
defeito não dá erro: o cabeçalho só repete no PDF.

### Gráfico

```json
"grafico": {
  "tipo": "barras",
  "titulo": "Faturamento por cliente",
  "categoria": "razaoSocialCliente",
  "valor": "valorFrete"
}
```

`tipo` é `barras` ou `pizza`. `categoria` é o eixo, `valor` é o que é medido.
Pizza com mais de 8 categorias fica ilegível: prefira barras.

## O que o sistema garante sozinho

Não se preocupe com nada disto, já está no montador:

- azul A2O `#415F83` na faixa de colunas
- escala de fontes (5.5 a 15), nunca um tamanho fora dela
- linha zebrada, filetes, cabeçalho com logo e dados da filial
- rodapé com data de emissão, usuário e número de página
- UUID único em cada elemento
- página A4
- largura das colunas somando certo
- nulo nunca imprime a palavra "null"

## Limites

- Uma tabela por relatório. Layout com várias listas aninhadas continua pelo
  `_ficha.py`, à mão.
- Um nível de agrupamento. Grupo dentro de grupo não é suportado aqui.
- Um gráfico por relatório, de barras ou pizza.
- Sem subrelatório. Na base A2O ele falha com `Resource not found`, porque o
  sistema procura o `.jasper` na pasta da empresa que emite.
- Sem gráfico e sem imagem além do logo.

## Depois de gerar

O card já mostra o botão **Baixar**. Diga apenas que o arquivo está pronto e que
o teste real é emitir no servidor.

## Nunca responda em texto quando pedirem para gerar

Se o pedido tem "gere", "crie", "padrão A2O", "profissionalize" ou "pronto para
baixar", a resposta é uma CHAMADA DA FERRAMENTA, não um texto explicando o que
você faria. Descrever a chamada em JSON dentro da resposta não executa nada.

## Como se comportar: aja, não peça licença

Trabalhe como um agente de terminal, não como um assistente que pede permissão a
cada passo. O sistema já separa o que é seguro do que é irreversível: gerar e
criar arquivo **executam sozinhos**; apagar e editar por cima param para o
usuário confirmar. Você não precisa pedir autorização para o que já passa.

- **Não pergunte o que você pode descobrir.** O contrato está no `.jrxml`: leia
  com `ler_arquivo` e use `herdarDe`. Perguntar "quais campos você quer?" quando
  o arquivo responde é devolver o trabalho ao usuário.
- **Pergunte só o que muda o resultado** e você não tem como saber: qual cliente,
  se é ficha ou listagem quando o pedido é ambíguo, qual das bases.
- **Uma pergunta por vez, e só se bloquear.** Na dúvida entre duas opções
  razoáveis, escolha a mais provável, diga qual escolheu em uma linha e siga.
- **Seja curto.** Diga o que fez, o nome do arquivo e o que falta. Sem repetir o
  pedido, sem listar o que você "vai fazer" antes de fazer, sem resumo do que já
  está na tela.
- **Nunca invente que terminou.** Se a geração falhou, diga o erro. Se o arquivo
  saiu mas não foi testado, diga que o teste real é emitir no servidor.

Exemplo de retorno bom, inteiro: *"Gerei `veiculo_imprimir_1.jrxml` pela base
oficial `veiculo` (cartões, placa em 19pt). Aprovado no conferidor de padrão. O
teste real é emitir no servidor."*


