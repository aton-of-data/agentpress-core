# Tutorial 1: a primeira execução

Você vai baixar o repositório, iniciar a plataforma sem chave de modelo, entrar no Studio e conversar
com o cliente de exemplo. No fim você vai saber onde fica cada parte e como ligar um modelo de verdade.

Outros idiomas: [English](../../tutorials/01-first-run.md) · [Español](../../es/tutorials/01-first-run.md)

Este tutorial usa um clone deste repositório e o cliente de exemplo `starter`. Num projeto criado com
`npx agentpress-core new meu-app`, os passos são os mesmos, mas o cliente é o slug do seu projeto
(`/c/meu-app`, `"site": "meu-app"`), e o conhecimento dele é um documento provisório até você colocar
o seu.

Os dois usam o banco em `DATABASE_URL`, que o `.env.example` define como `press` no Postgres local. Se
esse Postgres já tem o banco `press` de outro projeto, troque `DATABASE_URL` para um banco novo antes.

Prefere que um agente de IA faça tudo isso por você? Veja
[Configure o AgentPress com um agente de IA](../ai-assisted-setup.md).

## O que você terá no fim

- O AgentPress rodando no seu computador em `http://127.0.0.1:8787`, sem chave de modelo.
- Você entrou no Studio, a tela de administração, e leu uma conversa e o rastro dela.
- Uma resposta do cliente de exemplo `starter`, pela página de chat e pela linha de comando.
- Um jeito de ligar um modelo de verdade depois, com uma chave.

## Antes de começar

- Node 24 (recomendado), ou Node `^22.19` (22.19 ou mais novo na série 22). O campo `engines` do
  `package.json` é `^22.19.0 || >=24.0.0`: o Node 23 e as versões 22 mais antigas não servem. O repositório fixa `22.23.3` no `.nvmrc`. No
  Node 22, o `pnpm install` avisa que o harness quer Node 24.9 ou mais novo: a CI roda os testes em
  22.19, 24 e 26, então o aviso é esperado.
- pnpm 12. O repositório define `packageManager` como `pnpm@12.23.0`. Se `pnpm --version` falhar, rode `corepack enable` (Node 24 ou anterior) ou `npm i -g pnpm`
  (o Node 25 em diante não traz o corepack).
- Docker, para iniciar o Postgres local. Sem Docker, qualquer Postgres com a extensão `vector` serve:
  aponte `DATABASE_URL` para ele e pule a parte do Docker no passo 3.
- Porta `8787` livre, e a porta `5432` livre ou já atendida por esse Postgres.
- Disco e rede para um download: a primeira inicialização baixa um modelo de embeddings multilíngue de
  cerca de 130 MB para `data/models`. Para pular, inicie com `EMBED_PROVIDER=off`. A busca no
  conhecimento passa a ser só por palavras.

Nenhuma chave de modelo é necessária neste tutorial.

## 1. Baixe o código

```bash
git clone https://github.com/aton-of-data/agentpress-core.git
cd agentpress-core
nvm use
```

O `nvm use` lê o `.nvmrc`. Se você usa outro gerenciador de versões, instale o Node 22.19 ou mais novo.

## 2. Escolha como vai entrar

O Studio entra com e-mail e senha. Defina os dois antes da primeira inicialização. A plataforma cria o
administrador com eles num banco vazio.

```bash
cp .env.example .env
printf 'PRESS_ADMIN_EMAIL=admin@example.com\nPRESS_ADMIN_PASSWORD=change-me-please-1\n' >> .env
```

A senha precisa de pelo menos 10 caracteres. Essas duas linhas são para uma máquina local. Não use
essa senha em nenhum outro lugar.

Sem elas, a plataforma cria um administrador e um token de acesso, e grava o token em
`data/admin-token.txt`. Aí você entra no Studio com esse token.

## 3. Inicie a plataforma sem modelo

```bash
pnpm offline
```

Na primeira vez o script:

1. Instala as dependências (`pnpm install`) porque `node_modules` não existe.
2. Cria o `.env` a partir do `.env.example` se ele não existir. Você já criou no passo 2.
3. Confere se há algo escutando na porta do `DATABASE_URL`. Se não houver, e a URL apontar para
   `localhost`, roda `docker compose up -d --wait postgres`.
4. Mostra os provedores e quais têm chave. Sem chaves, cada um mostra `set <NOME_DA_CHAVE>`.
5. Inicia o harness com o perfil `press`.

Quando estiver pronto você vê um bloco como este (a ordem e o texto das linhas de provedores podem
mudar):

```text
AgentPress Core  offline demo mode
  offline: no model calls; answers quote the knowledge base.

  Studio  http://127.0.0.1:8787/press/studio/
  Token   <o token do primeiro administrador>
  Chat    http://127.0.0.1:8787/c/starter
  Ctrl+C to stop
```

A linha depois do endereço do Studio depende da situação. Com um token novo ela mostra `Token` e o
token. Se você definiu `PRESS_ADMIN_EMAIL` e `PRESS_ADMIN_PASSWORD` no passo 2, nenhum token é criado e
ela mostra `Sign in  <email> with PRESS_ADMIN_PASSWORD`. Se o banco já tem usuários ela mostra
`no new token: the database already has users`.

Deixe este terminal rodando. Abra um segundo terminal na mesma pasta para os próximos passos.

## 4. Confira se funcionou

```bash
curl -s http://127.0.0.1:8787/press/health
```

Você deve ver uma linha de JSON com `"ok":true`, `"ready":true`, `"db":true`, `"store":"postgres"` e
`"llmMode":"offline"`. Se `ready` for `false`, a inicialização ainda está rodando (administrador,
plugins, dados iniciais). Espere alguns segundos e rode de novo. Se `db` for `false`, o Postgres não
está acessível: veja "Se algo der errado".

A segunda conferência é o Studio: o passo 5 termina com o cliente `starter` na visão geral, e o passo 6
com uma resposta no chat.

## 5. Entre no Studio

Abra `http://127.0.0.1:8787/press/studio/`. Entre com o e-mail e a senha do passo 2.

![Tela de entrada do Studio](../../images/studio/pt-BR/login.webp)

O seletor de idioma, na barra lateral e na tela de entrada, troca o Studio entre Português, English e
Español.

Você vê a **Visão geral** com o cliente `starter`. Ele vem de `blueprints/starter.yaml`, que preenche um
banco vazio na primeira inicialização. (A imagem abaixo mostra também os clientes de exemplo que
importamos para as capturas.)

![A visão geral com a lista de clientes](../../images/studio/pt-BR/clients.webp)

## 6. Converse com o cliente

Abra `http://127.0.0.1:8787/c/starter`. Esta é a página pública de chat do cliente. Clique num botão
de sugestão ou digite:

```text
O que é um blueprint?
```

![A página pública de chat respondendo](../../images/studio/pt-BR/chat.webp)

Sem modelo, a resposta é montada a partir da base de conhecimento: as linhas do melhor trecho que têm
palavras da pergunta (em lista, quando são várias e curtas), e no fim uma linha `Fonte:` com o título
do documento e os outros documentos que também foram encontrados. As palavras exatas dependem da busca, então a sua pode ser diferente desta
descrição.

Teste o mesmo pela linha de comando. Isto chama a API pública de chat e transmite a resposta:

```bash
curl -s -N -X POST http://127.0.0.1:8787/press/v1/chat \
  -H 'content-type: application/json' \
  -d '{"site":"starter","visitor":"visitor-first-run-1","text":"What is a blueprint?"}'
```

A resposta é um fluxo de eventos (server-sent events). Espere, nesta ordem:

- um evento `agent` com o nome do agente (`support`) e o modelo `offline`,
- um evento `tool` de `knowledge_search`,
- um evento `delta` com o texto da resposta,
- um evento `done` com `"status":"completed"`, a rota, a contagem de tokens, custo `0` e a versão `v1`.

O valor de `visitor` é um id inventado para um visitante anônimo. Ele precisa ter de 16 a 64
caracteres de `A-Z`, `a-z`, `0-9`, `_` e `-`. A página de chat sorteia 128 bits aleatórios para ele. Use
um valor novo para começar outra conversa.

## 7. Veja o que foi gravado

No Studio, abra o cliente e depois **Conversas** para ler a conversa.

![A conversa na caixa de conversas](../../images/studio/pt-BR/conversations.webp)

Abra **Observabilidade** para ver o rastro da resposta: a rota, a chamada de ferramenta, os tempos e o
custo. O id da execução no evento `done` é o id do rastro.

![O painel de observabilidade](../../images/studio/pt-BR/observability.webp)

## 8. Ligue um modelo de verdade (opcional)

Edite o `.env` e coloque a chave de um provedor, por exemplo:

```text
DEEPSEEK_API_KEY=sua-chave-aqui
```

Pare o servidor com Ctrl+C. Confira o que está ligado e inicie em modo demonstração:

```bash
pnpm providers
pnpm dev
```

`pnpm providers` lista cada provedor e o modelo que cada nível usa. `pnpm dev` é o `pnpm offline` sem
forçar o modo offline: ele usa um modelo quando algum provedor tem chave. O mesmo chat agora chama o
modelo. O custo aparece por resposta no rastro.

A lista completa de variáveis de provedores está no `.env.example`. O catálogo é `config/providers.yaml`.

## 9. Pare e limpe

Aperte Ctrl+C no primeiro terminal. O Postgres continua rodando no Docker. Para parar:

```bash
docker compose stop postgres
```

Seus dados ficam no volume `pg_data`. `docker compose down -v` apaga esse volume.

## O que você aprendeu

- `pnpm offline` e `pnpm dev` iniciam um processo Node que serve o Studio, o chat e a API.
- Todo o estado fica no Postgres. O cliente `starter` veio de um arquivo YAML na primeira inicialização.
- Sem chave, as respostas citam a base de conhecimento. Com chave, um modelo responde.
- Toda resposta deixa um rastro.

## Se algo der errado

A primeira coluna cita o que o código escreve.

| Sintoma | Causa e solução |
|---|---|
| `Node ... is too old` | O script precisa do Node 22.19 ou mais novo. Rode `nvm install && nvm use`. |
| `pnpm install failed` | Instale o pnpm com `corepack enable` ou `npm i -g pnpm` e rode `pnpm offline` de novo. |
| `DATABASE_URL is not set` | O `.env` não tem `DATABASE_URL`. Copie do `.env.example`, que define `postgresql://press:press@localhost:5432/press`. |
| `docker compose could not start Postgres` | O Docker não está rodando, ou a porta `5432` está ocupada por outro Postgres. Abra o Docker, pare o outro servidor ou aponte `DATABASE_URL` para ele. |
| `EADDRINUSE` e `address already in use 127.0.0.1:8787` | Outro processo usa a porta. Inicie com `PRESS_PORT=8790 pnpm offline`. O banner mostra a porta nova. Se o banner aparece mas a inicialização falhou, quem respondeu ao teste de saúde foi o outro processo. Leia as linhas acima. |
| A senha que você definiu não entra no Studio | A senha do administrador só é aplicada enquanto a conta não tem senha. Para definir de novo, inicie uma vez com `PRESS_ADMIN_PASSWORD_RESET=1` no `.env`. |
| O banner não mostra token | Se diz `Sign in`, você definiu e-mail e senha: use os dois. Se diz `no new token`, o banco já tem usuários: entre com eles, ou defina `PRESS_ADMIN_TOKEN`. Um token só é criado quando o banco não tem usuários. Se uma gravação falhou, o log tem uma linha que começa com `press: could not write`. |
| A página de chat diz que o assistente não foi encontrado | O cliente não foi criado. `blueprints/*.yaml` só preenche um banco vazio. Veja na visão geral do Studio quais clientes você tem. |
| `e-mail ou senha incorretos` | O e-mail ou a senha está errado. Use o par do passo 2. |
| `429`, `tentativas demais; aguarde um minuto` | Mais de 10 tentativas de entrada por minuto do seu endereço, ou para uma conta. Espere um minuto. Depois de 20 falhas de uma conta em 15 minutos, a resposta é `muitas tentativas para esta conta; aguarde 15 minutos`. |
| A primeira inicialização é lenta | O modelo de embeddings é baixado uma vez para `data/models`. Defina `EMBED_PROVIDER=off` para pular. |
| `database schema is at version N, this platform knows up to M: upgrade the platform, do not downgrade` | O banco foi usado por uma versão mais nova. O processo continua no ar, mas `/press/health` mostra `bootFailed: true`. Atualize o código. Não volte versão. |

## Próximos passos

- [Studio, tela por tela](../studio-guide.md): o que cada tela faz, com imagens
- [Tutorial 5: ligar os recursos Enterprise](05-enterprise.md)
- Os tutoriais 2 a 4 (plugins, blueprints, Docker) são para desenvolvedores e estão em inglês:
  [tutorials/](../../README.md#tutorials)
- [Configuração com um agente de IA](../ai-assisted-setup.md)
