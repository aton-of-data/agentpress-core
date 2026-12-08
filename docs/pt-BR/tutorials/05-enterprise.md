# Tutorial 5: ligar os recursos Enterprise

Você vai instalar uma chave de licença, configurar o login único (SSO) com um provedor OpenID Connect,
criar um papel personalizado, exportar o registro de auditoria e saber o que acontece quando a chave
vence. A edição Enterprise roda o mesmo código da Community. A chave liga os recursos.

Outros idiomas: [English](../../tutorials/05-enterprise.md) · [Español](../../es/tutorials/05-enterprise.md)

O que foi conferido quando esta página foi escrita: numa instalação limpa, sem chave, em modo offline,
as telas Community e cada resposta de `curl` citada abaixo que diz `Community`, `402` ou `422`. Em
outra instalação iniciada com uma chave de demonstração para um licenciado inventado (Example Ltd),
as imagens em *Com uma chave Enterprise*. Essa chave de demonstração não serve para você. Enquanto os
mantenedores não publicarem as chaves deles numa versão (o chaveiro do fornecedor,
[licence-keys.md](../../licence-keys.md)), a versão recusa toda chave e roda como Community. O que não foi conferido: os
dois provedores de identidade, e um login por um deles. Os passos dos provedores vêm do
código do plugin e da documentação deles, e os consoles mudam de nome de vez em quando. Se a sua tela
for diferente, siga a documentação atual do provedor e mantenha os valores desta página. As imagens
com *chave Enterprise* mostram uma instalação licenciada. As outras mostram o estado Community, como ele é.

A referência de tudo isto é [enterprise.md](../enterprise.md). Esta página é o passo a passo.

## O que você terá no fim

- Uma chave instalada, e a tela de licença mostrando a edição Enterprise e os recursos dela.
- Um botão na tela de entrada do Studio que entra com a conta da sua empresa.
- Um papel personalizado que você deu a uma pessoa.
- Um arquivo CSV do registro de auditoria.
- Uma ideia clara do que para, e do que continua, quando a chave vence.

## Antes de começar

- O AgentPress rodando e acessível para as pessoas que vão entrar. O [Tutorial 1](01-first-run.md) dá um
  local; para o SSO você precisa de um endereço HTTPS público (
  [Tutorial 4](../../tutorials/04-deploy-docker.md), em inglês, e [deployment.md](../../deployment.md)).
  Node `^22.19` ou `>=24`, pnpm 12 e Postgres com pgvector, como no Tutorial 1.
- Uma chave Enterprise: um texto que começa com `apl2.`. O preço é negociado com cada cliente. Para
  pedir, abra uma issue no GitHub com o título "enterprise", sem dados privados, como diz o
  [SUPPORT.md](../../../SUPPORT.md). Um mantenedor responde e leva a conversa para um canal privado.
- Um administrador do Studio (administrador da plataforma). Todos os comandos abaixo usam um token:

  ```bash
  BASE=http://127.0.0.1:8787
  TOKEN=$(curl -s -X POST $BASE/press/v1/auth/login -H 'content-type: application/json' \
    -d '{"email":"admin@example.com","password":"change-me-please-1"}' \
    | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).token')
  ```

  Use o seu endereço, e-mail e senha. `echo ${#TOKEN}` imprime um número maior que zero quando deu certo.
  Nunca cole um token ou uma chave numa issue, num chat ou num commit.
- Só para o SSO, duas variáveis no ambiente do servidor (`.env`, ou o arquivo do compose):
  `PRESS_PUBLIC_URL`, o endereço HTTPS que as pessoas usam, sem caminho no fim, por exemplo
  `https://press.example.com`; e `PRESS_SECRET`, um valor aleatório longo, o mesmo em todas as réplicas.
  Gere um com `node -pe 'require("crypto").randomBytes(32).toString("hex")'`. Reinicie depois de definir.
  Sem definir, `PRESS_PUBLIC_URL` vale `http://127.0.0.1:<porta>`, que só funciona no seu próprio
  computador, e `PRESS_SECRET` é aleatório a cada partida, então uma entrada não sobrevive a um
  reinício.
- Só para o SSO, as pessoas que vão entrar já precisam existir no Studio, em *Usuários*, com o mesmo
  e-mail que o provedor tem para elas.

## 1. Veja a edição que você tem agora

```bash
curl -s $BASE/press/api/global/license -H "Authorization: Bearer $TOKEN"
```

Sem chave, imprime numa linha:

```text
{"edition":"community","label":"Community","licensee":null,"expires":null,"grace":false,"problem":null,"features":[],"limits":{"projects":3,"agents":10},"usage":{"projects":3,"agents":9}}
```

O `usage` é o seu e vai ser diferente. No Studio, abra *Configuração da rede → Licença e edição*:

![Licença e edição sem chave](../../images/studio/pt-BR/global-license.webp)

Com uma chave Enterprise:

![Licença e edição com uma chave Enterprise](../../images/studio/pt-BR/global-license-ee.webp)

O primeiro cartão tem a edição, o uso de projetos e agentes diante dos limites, e cada recurso como
*incluído* ou *não incluído*. A caixa da chave fica abaixo dele. Os outros cartões desta tela não fazem
parte deste tutorial. Nesta imagem a instalação está com 3 de 3 projetos, por
isso a visão geral também mostra um aviso de limite.

## 2. Instalar a chave

Escolha um jeito.

**No Studio.** Cole a chave inteira, começando com `apl2.`, em *Chave de licença* e clique em **Salvar
chave**. Vale na hora e fica salva no banco, então todas as réplicas enxergam.

**No ambiente.** Coloque a chave no `.env`, ou no `environment` do serviço do app:

```text
PRESS_LICENSE_KEY=apl2.<o resto da sua chave>
```

Depois reinicie o servidor. Uma chave em `PRESS_LICENSE_KEY` vale mais do que uma salva no Studio.
**Remover chave**, no Studio, remove só a salva.

O mesmo pela API:

```bash
curl -s -X PUT $BASE/press/api/global/license -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d "{\"key\":\"$KEY\"}"
```

`KEY` é uma variável do shell com a sua chave. Nenhuma resposta devolve a chave.

## 3. Confira se funcionou

```bash
curl -s $BASE/press/api/global/license -H "Authorization: Bearer $TOKEN"
```

Você deve ver `"edition":"enterprise"`, o seu nome em `licensee`, a data de fim em `expires`,
`"problem":null` e `features` com os recursos da chave. No Studio, o título do primeiro cartão diz
*Enterprise* e cada recurso da sua chave mostra *incluído*.

Uma chave recusada responde `422` com o motivo. Numa instalação feita sem chave do fornecedor, ou
enquanto os mantenedores não publicaram a deles:

```text
{"error":"esta instalação não tem chave pública para verificar licenças"}
```

Outros motivos: `assinatura da licença inválida` (o texto foi cortado ou alterado: cole de novo,
inteiro) e `licença vencida em <data>` (a chave venceu há mais de 14 dias: peça uma nova). Nada é
salvo quando a chave é recusada.

## 4. Configurar o login único

O SSO põe um botão na tela de entrada do Studio. A pessoa entra no provedor de identidade, volta, e o
Studio abre. Regras para saber antes:

- Só entra quem já está em *Usuários*. O SSO prova quem a pessoa é. Ele não cria usuários e não dá
  papéis. Quem tem um e-mail que não está em *Usuários* vê
  `este e-mail não tem acesso ao Studio; peça a um administrador para adicionar você`.
- A entrada por senha continua disponível. O SSO não a desliga.
- O plugin só aceita o token de identidade quando a assinatura (RS256 ou ES256), o emissor, o público,
  a validade e o nonce estão certos e o provedor marca o e-mail como verificado.
- O botão aparece quando a chave tem `sso`, o plugin não está bloqueado e `issuer`, `client_id` e
  `client_secret` estão salvos. O estado do plugin pode ficar em *Disponível*.

São duas coisas: criar um aplicativo no provedor e colar os valores dele no Studio. O URI de
redirecionamento é o mesmo para todo provedor:

```text
<PRESS_PUBLIC_URL>/press/sso/callback
```

Para `PRESS_PUBLIC_URL=https://press.example.com` é `https://press.example.com/press/sso/callback`. Ele
precisa ser idêntico, sem barra no fim. O plugin pede os escopos `openid email profile`.

### 4.1 Google Workspace

1. Abra o console do Google Cloud e escolha ou crie um projeto para isto.
2. Abra *APIs e serviços → Tela de consentimento OAuth* (*Google Auth platform*, nos consoles mais
   novos). Escolha o tipo de usuário **Interno**, para que só contas do seu Workspace entrem. Preencha o
   nome do app e o seu e-mail de suporte. Confirme que os escopos `openid`, `email` e `profile` estão
   permitidos.
3. Abra *Credenciais → Criar credenciais → ID do cliente OAuth*. Escolha o tipo **Aplicativo da Web**.
4. Em *URIs de redirecionamento autorizados*, adicione `https://press.example.com/press/sso/callback`,
   com o seu endereço.
5. Crie. Copie o **ID do cliente** e a **Chave secreta do cliente**.
6. O emissor é `https://accounts.google.com`.

No Studio, abra *Configuração da rede → Plugins*, ache *SSO (OpenID Connect)* e abra a seção
*Configuração da rede* dele. Ele fica no fim da lista. Preencha:

![O cartão do plugin de SSO, com a etiqueta Enterprise](../../images/studio/pt-BR/global-plugins-sso.webp)

Com uma chave Enterprise:

![O cartão do plugin de SSO com os ajustes salvos (chave Enterprise)](../../images/studio/pt-BR/global-plugins-sso-ee.webp)

| Campo | Valor para o Google |
|---|---|
| Emissor (issuer) | `https://accounts.google.com` |
| Client ID | o ID do cliente do passo 5 |
| Client secret | a chave secreta do passo 5. Fica guardada como segredo e nunca é mostrada de novo |
| Texto do botão | por exemplo `Google Workspace`. O padrão é `SSO da empresa` |
| Domínios de e-mail permitidos | o seu domínio, por exemplo `example.com`. Vazio aceita qualquer domínio que o provedor garanta |

Clique em **Salvar**. O Google envia `email_verified`, então nada mais é preciso do lado dele.

### 4.2 Microsoft Entra ID

1. Abra o centro de administração do Microsoft Entra, *Identidade → Aplicativos → Registros de
   aplicativo → Novo registro*.
2. Dê um nome. Em *Tipos de conta com suporte*, escolha **Contas somente neste diretório
   organizacional** (um único locatário). Em *URI de redirecionamento*, escolha a plataforma **Web** e
   informe `https://press.example.com/press/sso/callback`. Registre.
3. Na página *Visão geral*, copie o **ID do aplicativo (cliente)** e o **ID do diretório (locatário)**.
4. Abra *Certificados e segredos → Novo segredo do cliente*. Copie o **Valor** do segredo na hora: o
   Entra só o mostra uma vez. Não copie a *ID do segredo*.
5. Abra *Configuração de token → Adicionar declaração opcional*. Escolha o tipo de token **ID** e marque
   `email` e `xms_edov`. Salve. Se o Entra pedir para adicionar a permissão do Microsoft Graph para
   `email`, aceite. O Entra não envia a declaração `email_verified`. O plugin aceita `xms_edov: true` no
   lugar dela, então sem este passo toda entrada falha com `o e-mail não foi verificado pelo provedor`.
6. O emissor é o do seu locatário:

   ```text
   https://login.microsoftonline.com/<ID do diretório (locatário)>/v2.0
   ```

   Os emissores multilocatário (`common`, `organizations`) não são aceitos: o `iss` do token não bateria
   com o das configurações.

No Studio, preencha o mesmo cartão:

| Campo | Valor para o Entra |
|---|---|
| Emissor (issuer) | o emissor do locatário, do passo 6 |
| Client ID | o ID do aplicativo (cliente) |
| Client secret | o Valor do segredo, do passo 4 |
| Texto do botão | por exemplo `Microsoft` |
| Domínios de e-mail permitidos | o seu domínio, opcional |

Clique em **Salvar**.

### 4.3 Testar

1. Confirme que a pessoa existe em *Usuários* com o mesmo e-mail que o provedor tem.
2. Abra o endereço do Studio numa janela anônima. Um segundo botão abaixo de **Entrar** leva o seu texto:

   ```bash
   curl -s $BASE/press/v1/auth/sso
   ```

   imprime `{"methods":[{"id":"sso_oidc","label":"Google Workspace"}]}` com o seu texto. Sem a chave, ou
   com configuração faltando, imprime `{"methods":[]}` e nenhum botão aparece.
3. Clique no botão. Na primeira vez, o provedor pede consentimento. Você volta ao Studio, já dentro.
   Termine no mesmo navegador em que começou: o início fica preso a ele.
4. Em *Auditoria*, a linha `auth.login` mostra `"method":"sso"`. Uma pessoa recusada aparece como
   `auth.sso_refused`.

### 4.4 Outro provedor

Okta, Keycloak e Auth0 seguem o mesmo desenho: crie um aplicativo web com o fluxo de código de
autorização, ponha o URI de redirecionamento acima, copie o client ID e o segredo e use o emissor que o
provedor publica. O emissor precisa ser igual ao `iss` dos tokens dele, e
`<emissor>/.well-known/openid-configuration` precisa responder. O e-mail precisa vir com
`email_verified: true`.

### Se a entrada falhar

| O que você vê | Causa e solução |
|---|---|
| Nenhum botão | Rode o `curl` do 4.3. Vazio: a chave não tem `sso`, o plugin está *Bloqueado* ou falta uma configuração (`issuer` precisa começar com `https://`). |
| `PRESS_PUBLIC_URL não está definido` (409) | `PRESS_PUBLIC_URL` está definido com valor vazio. Dê a ele o endereço HTTPS, ou remova a linha, e reinicie. |
| O provedor redireciona para `http://127.0.0.1:8787/press/sso/callback` | `PRESS_PUBLIC_URL` não está definido, então valeu o padrão. Defina e reinicie. |
| Uma página de erro no provedor sobre o URI de redirecionamento | O endereço cadastrado difere de `<PRESS_PUBLIC_URL>/press/sso/callback`. Confira esquema, host, porta e barra. |
| `o emissor do provedor não confere com o configurado` | O `issuer` das configurações difere do documento de descoberta do provedor. Copie de `<emissor>/.well-known/openid-configuration`. No Entra, use o emissor do locatário com `/v2.0`. |
| `o e-mail não foi verificado pelo provedor` | O provedor não marcou o e-mail como verificado. No Entra, adicione as declarações opcionais do passo 5. |
| `o token não é para este aplicativo` | O `client_id` não é o do aplicativo que emitiu o token. |
| `o provedor de login recusou a entrada: ...` | O provedor recusou o código. O texto depois dos dois pontos é o motivo dele, por exemplo um client secret errado. |
| `este e-mail não tem acesso ao Studio; peça a um administrador para adicionar você` | Adicione a pessoa em *Usuários* antes, com o mesmo e-mail. |
| `Termine a entrada no mesmo navegador em que começou.` | A volta chegou em outro navegador ou perfil. Comece de novo onde vai terminar. |
| `A entrada demorou demais. Tente de novo.` | Uma entrada dura 10 minutos. Comece de novo. |
| `Link de entrada inválido. Tente entrar de novo.` | As réplicas têm valores diferentes de `PRESS_SECRET`, ou o link foi alterado. Use o mesmo valor em todas. |

## 5. Criar um papel personalizado

Os papéis que já vêm prontos não mudam. Um papel personalizado tem um identificador (`[a-z]`, depois
letras, números ou `_`, de 2 a 40 caracteres), um nome, um alcance e uma lista de permissões da lista da
plataforma. O alcance *Cliente* (`tenant`) vale dentro de um cliente. O alcance *Rede* (`global`) vale em
todos os clientes.

No Studio, abra *Configuração da rede → Papéis*. Os papéis prontos e as permissões deles estão listados.
Sem o recurso, a tela é só para leitura, como aqui:

![A tela Papéis sem o recurso Enterprise](../../images/studio/pt-BR/global-roles.webp)

Com uma chave Enterprise:

![A tela Papéis com um papel personalizado em edição (chave Enterprise)](../../images/studio/pt-BR/global-roles-ee.webp)

Com o recurso:

1. Clique em **Adicionar papel**.
2. Preencha *Identificador* (por exemplo `support_lead`), *Nome* (por exemplo `Líder de suporte`) e
   *Onde vale* (*Cliente*).
3. Marque as permissões, por exemplo `tenant.read`, `inbox.read`, `inbox.reply`, `leads.read` e
   `audit.read`.
4. Clique em **Salvar papéis**. O aviso diz `Papéis salvos.`

O mesmo pela API. A lista que você envia substitui a lista inteira:

```bash
curl -s -X PUT $BASE/press/api/global/roles -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{"custom":[{"id":"support_lead","label":"Líder de suporte","scope":"tenant","grants":["tenant.read","inbox.read","inbox.reply","leads.read","audit.read"]}]}'
```

Depois, dê o papel: para um papel `tenant`, abra o cliente, aba *Pessoas*, e escolha o papel na lista ao
convidar alguém; para um papel `global`, use *Usuários*, campo *Papel global*.

Confira se funcionou:

```bash
curl -s $BASE/press/api/global/roles -H "Authorization: Bearer $TOKEN" \
  | node -pe 'const r = JSON.parse(require("fs").readFileSync(0,"utf8")); JSON.stringify({ editable: r.editable, custom: r.custom.map(c => c.id) })'
```

Esperado com o recurso: `{"editable":true,"custom":["support_lead"]}`. Na Community imprime
`{"editable":false,"custom":[]}`, e o `PUT` responde `402`:

```text
{"error":"recurso da edição Enterprise (custom_roles); instale uma chave em Configuração da rede → Licença e edição"}
```

O que a plataforma recusa, com `400`, `403` ou `409`: um id inválido ou que um papel pronto já usa
(`id reservado por um papel da plataforma`); a permissão `*`; um papel `tenant` com uma permissão que um
papel de cliente nunca pode ter, como `tenant.delete` ou `tenant.*`; remover um papel que alguém ainda
tem (a resposta cita as pessoas: mova-as antes); e dar um papel com permissões que você mesmo não tem.
As mensagens dizem o campo.

## 6. Exportar o registro de auditoria

O Studio tem duas telas com o registro: *Configuração da rede → Auditoria*, da plataforma toda, e a aba
*Auditoria* de cada cliente. Cada uma tem **Exportar CSV** e **Exportar JSONL**.

![A tela de auditoria com os botões de exportar, depois de um clique sem o recurso](../../images/studio/pt-BR/global-audit-export.webp)

Com uma chave Enterprise:

![O registro de auditoria depois de uma exportação CSV, com a entrada audit.export (chave Enterprise)](../../images/studio/pt-BR/global-audit-ee.webp)

Na imagem a instalação não tem chave. O clique mostra um aviso e não baixa nada. Com o recurso, o
navegador salva `auditoria.csv` ou `auditoria.jsonl`. A aba do próprio cliente:

![A aba de auditoria de um cliente](../../images/studio/pt-BR/tenant-audit.webp)

Para um script, use a API com o token num cabeçalho, nunca no endereço:

```bash
# A plataforma toda, um mês, em CSV
curl -s "$BASE/press/api/global/audit/export?format=csv&from=2027-01-01&to=2027-02-01" \
  -H "Authorization: Bearer $TOKEN" -o audit-2027-01.csv

# Um cliente, em linhas JSON. TENANT_ID é o id de GET /press/api/tenants
curl -s "$BASE/press/api/tenants/$TENANT_ID/audit/export?format=jsonl" \
  -H "Authorization: Bearer $TOKEN" -o audit-client.jsonl

# A cadeia de hashes se manteve? Imprima o cabeçalho de uma exportação global
curl -s -D - -o /dev/null "$BASE/press/api/global/audit/export?format=jsonl" \
  -H "Authorization: Bearer $TOKEN" | grep -i x-audit-chain
```

Confira se funcionou: `head -3 audit-2027-01.csv` imprime o cabeçalho
`seq,at,actor,tenant_id,action,detail,prev_hash,hash` e depois as linhas, da mais antiga para a mais nova.
O último comando imprime `x-audit-chain: ok`, ou `x-audit-chain: broken:seq N` na primeira linha em que a
cadeia falha.

Na Community a resposta é `402`, citando `audit_export`:

```text
{"error":"recurso da edição Enterprise (audit_export); instale uma chave em Configuração da rede → Licença e edição"}
```

Limites: no máximo 100 000 linhas por chamada, então estreite `from` e `to` para obter mais, em pedaços.
`format` é `csv` ou `jsonl` (padrão `jsonl`); outro valor responde `400`. Uma data sozinha em `to` inclui o
dia inteiro. Cada exportação é registrada como `audit.export`. No CSV, uma célula que começa com `=`, `+`,
`-` ou `@` é alterada para que uma planilha não a execute. A cadeia não tem chave: ela mostra uma linha
editada à mão, mas quem consegue escrever no banco consegue refazê-la. Guarde os arquivos onde essa
pessoa não escreve ([security.md](../../security.md), em inglês).

## 7. Quando a chave vence

Uma chave tem data de fim (`expires` na tela de licença). Nada chama um servidor: a plataforma confere a
data sozinha e relê a chave a cada minuto.

- **A partir da data de fim, por 14 dias** a chave continua valendo. A tela de licença mostra
  *em período de tolerância* ao lado da data, e `"grace":true` na API. Renove nesse tempo.
- **Depois de 14 dias** a instalação roda como Community. O motivo está em `problem`, por exemplo
  `licença vencida em 2027-12-31`, e no log.
- **Nada é apagado nem desligado.** Clientes, agentes e conversas ficam. Se você passa dos limites da
  Community (3 projetos, 10 agentes), nada é removido: você só não pode adicionar mais até ficar abaixo.
- **O SSO para.** O botão some da tela de entrada. A entrada por senha continua, então garanta que ao
  menos um administrador tenha senha antes de a chave vencer.
- **Papéis personalizados já salvos continuam valendo.** Você só não pode mais editá-los (o `PUT`
  responde 402).
- **A exportação da auditoria para** (402). O registro continua sendo escrito e visível no Studio.
- **Uma chave não é revogada antes da data de fim.** Não existe servidor de licença, então as chaves
  são de prazo curto.

Para renovar, instale a chave nova como no passo 2. Os recursos voltam na hora. Uma chave salva no
Studio não pede reinício. Uma chave em `PRESS_LICENSE_KEY` pede.

## Se algo der errado

| Sintoma | Causa e solução |
|---|---|
| `esta instalação não tem chave pública para verificar licenças` | Esta versão não tem chaves do fornecedor (um fork, ou uma versão antes de os mantenedores publicarem as deles), então recusa toda chave. Uma versão que traga o chaveiro do fornecedor aceita a sua. |
| `assinatura da licença inválida` | O texto da chave está errado: cole de novo, inteiro, sem espaços nem quebras de linha a mais. |
| A tela de licença ainda diz Community depois de pôr a chave no `.env` | O servidor não foi reiniciado, ou `PRESS_LICENSE_KEY` não está no ambiente do processo. No Docker, confira se `docker compose exec app printenv PRESS_LICENSE_KEY` imprime algo. |
| `402` com `recurso da edição Enterprise (...)` | A chave não tem esse recurso, ou não há chave. O passo 3 lista os recursos. |
| `403` com `sem permissão: users.global.manage` | O token é de alguém sem essa permissão. Use um administrador da plataforma. |
| `401` com `token ausente ou inválido` | `TOKEN` está vazio ou venceu. Rode o comando de login de novo. |
| Problemas de SSO | Veja a tabela do passo 4. |

## O que você aprendeu

- Uma chave não muda o código. Ela liga `sso`, `custom_roles` e `audit_export` e tira os limites.
- O SSO pede um endereço HTTPS público, o mesmo `PRESS_SECRET` em todo lugar e pessoas já em *Usuários*.
- O Google Workspace usa o emissor `https://accounts.google.com`. O Entra usa o emissor do locatário e as
  declarações opcionais `email` e `xms_edov`.
- Papéis e exportações funcionam pelo Studio e pela API. Sem o recurso, respondem 402.
- Uma chave que vence dá 14 dias de tolerância e depois vira Community. Nada é apagado.

## Próximos passos

- [enterprise.md](../enterprise.md): a referência, o contrato de suporte e os limites
- [editions.md](../../editions.md): o formato da chave e os limites (em inglês)
- [Studio, tela por tela](../studio-guide.md): cada tela, com imagens
