# Registro de Mudanças

Histórico técnico do **Cipher**. Cobre o que **foi ao ar**: decisões de
arquitetura, correções e mudanças de contrato da API.

Este documento é público. Conteúdo do vault, caminho de arquivo pessoal e
qualquer coisa que o modo documentos indexe não entram aqui.

Versionamento pelo `version` de `/api/info` em `app/backend/server.js`, que é de
onde o `deploy-cipher.sh` lê a versão publicada.

⚠️ **Este arquivo nasceu em 2026-11-03 e começa vazio de propósito.** O projeto
publicou no Sentinel entre 31/10 e 03/11 **sem registro nenhum**: o hook
`registrar-publicacao.js` só reconhece `fly deploy` e `vercel --prod`, e aqui a
publicação é por `~/Dev/Sentinel/scripts/deploy-cipher.sh`. As publicações
anteriores a esta data estão no `DIARIO-SESSOES.local.md` e nos commits, não
aqui — recriar à mão seria inventar horário.

---

<!-- AUTO:INSERIR-APOS — publicacoes bem-sucedidas sao gravadas logo abaixo desta linha; nao remova este marcador -->

### 2026-12-17 19:08 — Servidor Sentinel (Cipher v2.2.0)
- Publicado pelo deploy-cipher.sh.
- Commits recentes:
  - `61659a2` feat(a2o): topbar OFICIAL em todo modelo gerado, com .py ou sem
  - `8f88152` fix(conhecimento): manual sai de data/, que e pasta de estado e nao e versionada
  - `32c6c7a` feat(a2o): subrelatorio vira lista interna, com os campos reais do DTO

### 2026-12-17 19:06 — Servidor Sentinel (Cipher v2.2.0)
- Publicado pelo deploy-cipher.sh.
- Commits recentes:
  - `8f88152` fix(conhecimento): manual sai de data/, que e pasta de estado e nao e versionada
  - `32c6c7a` feat(a2o): subrelatorio vira lista interna, com os campos reais do DTO
  - `98403e2` feat(a2o): composto sem modelo oficial passa a sair, com a omissao declarada

### 2026-12-17 18:59 — Servidor Sentinel (Cipher v2.2.0)
- Publicado pelo deploy-cipher.sh.
- Commits recentes:
  - `32c6c7a` feat(a2o): subrelatorio vira lista interna, com os campos reais do DTO
  - `98403e2` feat(a2o): composto sem modelo oficial passa a sair, com a omissao declarada
  - `338e4a6` fix(a2o): a explicacao do composto dizia 'outro documento' e enganou

### 2026-12-17 17:46 — Servidor Sentinel (Cipher v2.2.0)
- Publicado pelo deploy-cipher.sh.
- Commits recentes:
  - `98403e2` feat(a2o): composto sem modelo oficial passa a sair, com a omissao declarada
  - `338e4a6` fix(a2o): a explicacao do composto dizia 'outro documento' e enganou
  - `d1ca4e8` fix(a2o): composto que e base de ficha oficial passa a oferecer a oficial

### 2026-12-17 17:39 — Servidor Sentinel (Cipher v2.2.0)
- Publicado pelo deploy-cipher.sh.
- Commits recentes:
  - `338e4a6` fix(a2o): a explicacao do composto dizia 'outro documento' e enganou
  - `d1ca4e8` fix(a2o): composto que e base de ficha oficial passa a oferecer a oficial
  - `868ac1c` docs(registro): entradas automaticas das publicacoes de 17/12

### 2026-12-17 17:33 — Servidor Sentinel (Cipher v2.2.0)
- Publicado pelo deploy-cipher.sh.
- Commits recentes:
  - `338e4a6` fix(a2o): a explicacao do composto dizia 'outro documento' e enganou
  - `d1ca4e8` fix(a2o): composto que e base de ficha oficial passa a oferecer a oficial
  - `868ac1c` docs(registro): entradas automaticas das publicacoes de 17/12

### 2026-12-17 17:18 — Servidor Sentinel (Cipher v2.2.0)
- Publicado pelo deploy-cipher.sh.
- Commits recentes:
  - `d1ca4e8` fix(a2o): composto que e base de ficha oficial passa a oferecer a oficial
  - `868ac1c` docs(registro): entradas automaticas das publicacoes de 17/12
  - `156b7fc` fix(cipher): seis falhas que o teste de navegador expos

### 2026-12-17 16:13 — Servidor Sentinel (Cipher v2.2.0)
- Publicado pelo deploy-cipher.sh.
- Commits recentes:
  - `868ac1c` docs(registro): entradas automaticas das publicacoes de 17/12
  - `156b7fc` fix(cipher): seis falhas que o teste de navegador expos
  - `a6a2456` feat(a2o): ficha crua vira padrao A2O, com o contrato do proprio arquivo

### 2026-12-17 15:32 — Servidor Sentinel (Cipher v2.2.0)
- Publicado pelo deploy-cipher.sh.
- Commits recentes:
  - `a097aea` fix(bancada): 503 do provedor e inconclusivo, nao reprovacao
  - `5ce698e` fix(a2o): o veredito de formato acompanha a leitura, e a proibicao vem antes do motivo
  - `68c9b5a` fix(upload): a guarda de jrxml derrubou o upload do usuario em producao

### 2026-12-17 15:28 — Servidor Sentinel (Cipher v2.2.0)
- Publicado pelo deploy-cipher.sh.
- Commits recentes:
  - `a097aea` fix(bancada): 503 do provedor e inconclusivo, nao reprovacao
  - `5ce698e` fix(a2o): o veredito de formato acompanha a leitura, e a proibicao vem antes do motivo
  - `68c9b5a` fix(upload): a guarda de jrxml derrubou o upload do usuario em producao

### 2026-12-17 15:23 — Servidor Sentinel (Cipher v2.2.0)
- Publicado pelo deploy-cipher.sh.
- Commits recentes:
  - `a097aea` fix(bancada): 503 do provedor e inconclusivo, nao reprovacao
  - `5ce698e` fix(a2o): o veredito de formato acompanha a leitura, e a proibicao vem antes do motivo
  - `68c9b5a` fix(upload): a guarda de jrxml derrubou o upload do usuario em producao

### 2026-12-17 15:17 — Servidor Sentinel (Cipher v2.2.0)
- Publicado pelo deploy-cipher.sh.
- Commits recentes:
  - `a097aea` fix(bancada): 503 do provedor e inconclusivo, nao reprovacao
  - `5ce698e` fix(a2o): o veredito de formato acompanha a leitura, e a proibicao vem antes do motivo
  - `68c9b5a` fix(upload): a guarda de jrxml derrubou o upload do usuario em producao

### 2026-12-17 15:03 — Servidor Sentinel (Cipher v2.2.0)
- Publicado pelo deploy-cipher.sh.
- Commits recentes:
  - `a097aea` fix(bancada): 503 do provedor e inconclusivo, nao reprovacao
  - `5ce698e` fix(a2o): o veredito de formato acompanha a leitura, e a proibicao vem antes do motivo
  - `68c9b5a` fix(upload): a guarda de jrxml derrubou o upload do usuario em producao

### 2026-12-17 14:58 — Servidor Sentinel (Cipher v2.2.0)
- Publicado pelo deploy-cipher.sh.
- Commits recentes:
  - `a097aea` fix(bancada): 503 do provedor e inconclusivo, nao reprovacao
  - `5ce698e` fix(a2o): o veredito de formato acompanha a leitura, e a proibicao vem antes do motivo
  - `68c9b5a` fix(upload): a guarda de jrxml derrubou o upload do usuario em producao

### 2026-11-03 15:21 — Servidor Sentinel (Cipher v2.2.0)
- Publicado pelo deploy-cipher.sh.
- Commits recentes:
  - `0736b08` fix(contexto): o prompt estourava o contexto e a mensagem culpava o modelo
  - `50e900c` docs(readme): os dois READMEs descreviam software que nao existe mais
  - `087f3a9` fix(relatorio): laco de leitura precisa rodar quando a escrita vem no mesmo turno
