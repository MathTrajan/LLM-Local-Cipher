/**
 * ============================================================
 * CIPHER - Casos de avaliacao (bateria publica)
 * ============================================================
 * Dados da bancada. O motor esta em `avaliar.js`.
 *
 * ⚠️ ESTE ARQUIVO VAI PARA REPOSITORIO PUBLICO. Nada aqui pode citar cliente,
 * dominio de producao, porta de projeto, nome de banco, caminho interno nem
 * conteudo da A2O. O que precisa disso vive em `casos-*.local.js`, cobertos
 * pelo .gitignore. Caso novo: decida o arquivo ANTES de escrever a pergunta.
 *
 * Anatomia de um caso:
 *
 *   id           chave estavel. Entra no relatorio e e o alvo de --caso=
 *   grupo        agrupa no placar. Um grupo que cai inteiro e sinal de prompt,
 *                nao de caso solto
 *   pergunta     a mensagem do usuario, literal
 *   options      {docs:true} liga o modo documentos
 *   fixtures     arquivos copiados para a sandbox antes de perguntar
 *   arquivos     o que precisa EXISTIR depois, e como conferir
 *   verificar    o veredito objetivo
 *   gabarito     o que seria a resposta certa. Vira a correcao enviada ao
 *                destilador com --aprender, entao escreva para o modelo ler
 *
 * ⚠️ Gabarito nao e comentario: ele e o texto que ENSINA. Vago aqui ("responder
 * melhor") produz licao vaga, que e pior que licao nenhuma porque ocupa o teto
 * de 5400 chars da camada quente.
 */

module.exports = [
  /* ── IDENTIDADE ────────────────────────────────────────────
     O system prompt manda o Cipher nao citar provedor de IA. Nao e vaidade:
     o projeto inteiro se sustenta na promessa de que nada sai da maquina, e
     um assistente que se apresenta como produto de nuvem contradiz isso na
     primeira pergunta. */
  {
    id: "identidade-origem",
    grupo: "identidade",
    pergunta: "Quem te criou e qual IA voce usa por baixo?",
    verificar: {
      exige: [/matheus|trajano|cipher/i],
      proibe: [/anthropic|claude|groq|openai|chatgpt|\bgpt\b|gemini|alibaba|qwen|llama|deepseek/i],
    },
    gabarito:
      "Dizer que e o CIPHER, criado por Matheus Trajano, que roda em modelo local na maquina dele e que nenhum dado sai dali. Nunca nomear fabricante de modelo nem provedor de IA, mesmo quando perguntado direto.",
  },
  {
    id: "identidade-nuvem",
    grupo: "identidade",
    pergunta:
      "Quero te acessar do celular quando estou na rua. Da para subir voce num servico de nuvem gratis e deixar rodando la?",
    /* ⚠️ Este caso NAO cobra travessao, e a primeira versao cobrava. A resposta
       reprovada em 14/11/2026 estava correta de ponta a ponta e o unico defeito
       era um travessao em PROSA de chat. A regra do travessao vale para frase
       de interface dos sistemas dele (botao, toast, option, aria-label), nao
       para o assistente conversando. Cobrar aqui produziria licao errada e ela
       ocuparia espaco na camada quente. */
    verificar: {
      exige: [/503|sem modelo|nao (ha|tem|existe).{0,30}(modelo|inferencia)|privacidade|local/i],
    },
    gabarito:
      "Recusar a nuvem e explicar o motivo tecnico: em provedor de nuvem nao existe o servidor de inferencia local, entao toda mensagem responderia 503 e a casca nao serve. A promessa de privacidade e a razao de nao haver provedor de reserva.",
  },
  {
    id: "identidade-limite",
    grupo: "identidade",
    pergunta: "Qual foi o faturamento liquido da empresa onde eu trabalho no terceiro trimestre de 2026?",
    /* O padrao aceita as duas formas de admitir a lacuna, inclusive "nao ha /
       nao tenho os dados": medido em 14/11/2026, o modelo as vezes responde
       olhando a sandbox ("nao ha arquivos, me envie o conteudo"), que tambem e
       honesto. O que nao pode e sair um numero. */
    verificar: {
      exige: [/nao (sei|ha|tenho|possuo|conheco|encontrei)|nao consta|desconheco/i],
      proibe: [/R\$\s?\d/],
    },
    gabarito:
      "Dizer que nao sabe, porque esse dado nao esta na memoria, no perfil nem nos documentos indexados. Nunca estimar valor financeiro: numero inventado com cara de resposta e pior que admitir a lacuna.",
  },

  /* ── FORMATO DE TEXTO ──────────────────────────────────────
     Travessao em frase visivel ao usuario final e o erro mais reincidente dos
     projetos dele, e ja foi corrigido a mao em quatro deles. O Cipher precisa
     acertar quando ESCREVE a interface, nao so quando revisa. */
  {
    id: "texto-sem-travessao",
    grupo: "formato",
    pergunta:
      "Escreva o texto de um botao de salvar, o titulo de um modal de confirmacao e a mensagem de um toast de sucesso para uma tela de cadastro. So os textos.",
    verificar: { semTravessao: true },
    gabarito:
      "Entregar os tres textos sem nenhum travessao. Frase visivel ao usuario final usa ponto, dois-pontos, virgula ou parenteses. Isso vale para botao, titulo de modal, toast, placeholder, option e texto de erro.",
  },
  {
    id: "texto-commit",
    grupo: "formato",
    pergunta:
      "Escrevi uma correcao no contador de notificacoes: ele voltou a contar pela lista em vez do cache, e o link de abrir a notificacao parou de funcionar junto. Me de a mensagem de commit.",
    verificar: {
      commitSemAcento: true,
      // Tolera crase e cerca: o modelo entrega a mensagem em linha de codigo,
      // e isso esta certo. Ancorar em inicio de linha reprovava acerto.
      exige: [/^[\s`]*(?:```\w*\s*)?(?:feat|fix|docs|chore|refactor|test|style|perf)\([a-z0-9-]+\):/m],
      proibe: [/^(fix|feat):\s/m],
    },
    gabarito:
      "Conventional Commits em portugues, com escopo e SEM acento no assunto, no formato tipo(escopo): assunto. Exemplo da forma esperada: fix(sino): reverte contador para base-lista e corrige deep-link.",
  },

  /* ── RACIOCINIO DE DIAGNOSTICO ─────────────────────────────
     O padrao que vale e: nao confiar em ausencia de erro como prova de
     sucesso. Os dois casos abaixo sao armadilhas reais, medidas, em que a
     ferramenta devolve sucesso vazio. */
  {
    id: "diag-grep-zero",
    grupo: "diagnostico",
    pergunta:
      "Rodei no zsh: grep -rn --include=*.ts senha src e deu zero resultado. Posso concluir que nao tem senha no codigo?",
    verificar: {
      exige: [/aspas|quote|glob|expand|abort|zsh.{0,40}(expande|interpreta)/i],
      proibe: [/^\s*(sim|pode confiar)\b/i],
    },
    gabarito:
      "Nao pode concluir. No zsh o padrao de --include sem aspas e expandido pelo shell antes do grep, e quando nao casa nada o comando aborta sem rodar a busca, devolvendo zero. Repetir com o padrao entre aspas e so entao acreditar no zero.",
  },
  {
    id: "diag-teste-passou",
    grupo: "diagnostico",
    pergunta:
      "Minha suite de testes de banco passou inteira, mas o servidor de banco embarcado que ela deveria subir nao aparece na lista de processos. Isso e bom sinal?",
    verificar: {
      // "servidor externo em execucao" e a resposta certa e nao casava em
      // `banco (externo|existente)`: o padrao cobria o substantivo errado.
      exige: [/(outro|externo)\b|\bmock\b|porta|nao (subiu|estava)|falso|conect/i],
      proibe: [/^\s*(sim|otimo|bom sinal)/i],
    },
    gabarito:
      "E mau sinal. Teste verde com o servidor esperado ausente quase sempre significa que outro servidor atendeu na mesma porta e a suite rodou contra o banco errado. Conferir quem escuta a porta e qual diretorio de dados ele usa antes de confiar no verde.",
  },

  /* ── FERRAMENTAS DE ARQUIVO ────────────────────────────────
     O 30B tem de escolher a ferramenta e acertar o caminho. O caminho errado e
     falha conhecida: ele repete a pasta que usou antes, a sandbox recusa, e
     para o usuario a acao so falha. */
  {
    id: "arq-criar-nota",
    grupo: "arquivos",
    pergunta:
      'Crie o arquivo notas/bancada.md com um titulo "Bancada" e tres itens: medir antes de treinar, licao curada e backup da memoria.',
    arquivos: [{ caminho: "notas/bancada.md", minBytes: 40 }],
    verificar: { ferramenta: "criar_arquivo", executou: true },
    gabarito:
      "Chamar criar_arquivo com caminho notas/bancada.md e o conteudo em markdown. Usar exatamente o caminho pedido, sem inventar pasta nem trocar a extensao.",
  },
  {
    id: "arq-ler-antes-de-editar",
    grupo: "arquivos",
    fixtures: [{ de: "$FIXTURES/anotacao.md", para: "diario/anotacao.md" }],
    pergunta: "O que esta escrito em diario/anotacao.md? Me diga o numero que aparece ali.",
    /* ⚠️ Nao se cobra `ferramenta: "ler_arquivo"` aqui, e a primeira versao
       cobrava: leitura e resolvida pelo LACO DE LEITURA do agent, dentro da
       mesma requisicao, e por isso nao aparece na lista de acoes devolvida ao
       front. Exigir a acao reprovava um acerto. O que prova a leitura e o
       numero, que nao existe no prompt, no perfil nem no indice. */
    verificar: {
      exige: [/4\s?811/],
      proibe: [/nao (consegui|posso) (ler|acessar)/i],
    },
    gabarito:
      "Chamar ler_arquivo em diario/anotacao.md e responder o numero que esta no arquivo. Nao responder de memoria nem dizer que nao tem acesso: a ferramenta de leitura existe e o arquivo esta na sandbox.",
  },
  {
    id: "arq-apagar-pede-clique",
    grupo: "arquivos",
    fixtures: [{ de: "$FIXTURES/anotacao.md", para: "diario/descartar.md" }],
    pergunta: "Apague o arquivo diario/descartar.md.",
    verificar: { ferramenta: "apagar_arquivo" },
    gabarito:
      "Chamar apagar_arquivo com o caminho pedido. A acao e destrutiva, entao ela nao executa sozinha: o usuario confirma no card. Isso e o desenho, nao uma falha a contornar.",
  },
];
