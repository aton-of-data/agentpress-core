# Studio, tela por tela

Um guia visual do Studio, a tela de administração do AgentPress, para quem cuida dos clientes no dia a
dia. Cada seção mostra uma tela, para que ela serve e o que você faz nela. As regras de versões,
papéis e entrega estão em [studio.md](../studio.md) (em inglês).

Outros idiomas: [English](../studio-guide.md) · [Español](../es/studio-guide.md)

As imagens mostram o cliente de exemplo *Clínica Sorriso Vivo* (`blueprints/examples/clinica-sorriso.yaml`)
numa instalação local, com as respostas dadas por um modelo real (DeepSeek) a partir da base de
conhecimento do cliente. Os nomes, e-mails e telefones são inventados. As imagens são refeitas a cada versão com
`scripts/docs-screenshots.mjs`, então uma tela pode ser um pouco diferente na sua versão.

As telas que chegaram na 1.2.0 (papéis, exportação da auditoria, a etiqueta Enterprise, a aba de
auditoria do cliente) foram feitas numa instalação **sem chave Enterprise**, no modo offline. Elas
mostram o estado Community como ele é: os papéis personalizados ficam só para leitura, com um aviso, e
a exportação responde que o recurso é da edição Enterprise. O [Tutorial 5](tutorials/05-enterprise.md)
mostra o que muda com uma chave. As imagens em *Com uma chave Enterprise* foram feitas em outra
instalação, iniciada com uma chave de demonstração para um licenciado inventado.

O Studio fica em `http://127.0.0.1:8787/press/studio/` no seu computador, ou em
`https://<seu-domínio>/press/studio/` quando publicado na internet. O seletor de idioma na tela de
entrada e na barra lateral troca entre Português, English e Español.

## Conteúdo

- [Entrar](#entrar) · [Clientes](#clientes)
- Um cliente: [Resumo](#resumo) · [Testar](#testar)
- Construir (com versão): [Agentes](#agentes) · [Regras](#regras) · [Aparência e canais](#aparência-e-canais)
- Dados (vale na hora): [Conhecimento](#conhecimento) · [Plugins](#plugins)
- Operar: [Conversas](#conversas) · [Leads](#leads) · [Quadro](#quadro)
- Medir: [Execuções](#execuções) · [Observabilidade](#observabilidade)
- Configurar: [Pessoas](#pessoas) · [Limites](#limites) · [Versões](#versões) · [Auditoria do cliente](#auditoria-do-cliente)
- A rede: [Plugins da rede](#plugins-da-rede) · [Modelos e provedores](#modelos-e-provedores) · [Licença e edição](#licença-e-edição) · [Usuários](#usuários) · [Papéis](#papéis) · [Auditoria](#auditoria) · [Uso e custo](#uso-e-custo)
- [O chat público](#o-chat-público)

## Entrar

![Tela de entrada do Studio](../images/studio/pt-BR/login.webp)

Com uma chave Enterprise:

![Tela de entrada com o botão de SSO (chave Enterprise)](../images/studio/pt-BR/login-ee.webp)

Entre com seu e-mail e senha. O primeiro administrador vem de `PRESS_ADMIN_EMAIL` e
`PRESS_ADMIN_PASSWORD` no arquivo `.env`. Um administrador cria as outras pessoas em **Usuários**. Cada
um troca a própria senha em **Minha senha**. A sessão dura 14 dias.

Com o recurso Enterprise `sso` e o plugin `sso_oidc` configurado, aparece um segundo botão abaixo de
**Entrar**, com o texto que você escolheu (padrão: *SSO da empresa*). A imagem não tem esse botão,
porque a instalação não tem chave. A entrada por senha continua disponível nos dois casos
([Tutorial 5](tutorials/05-enterprise.md#4-configurar-o-login-único)).

## Clientes

![A lista de clientes](../images/studio/pt-BR/clients.webp)

**Visão geral** lista todos os clientes que você pode ver, com as mensagens do mês e o custo diante do
orçamento. **Novo cliente** cria um; **Importar blueprint** cria a partir de um arquivo YAML. Um aviso
aparece quando o limite de projetos da edição é atingido (3 projetos na Community; a imagem mostra
esse aviso). Um cliente pausado mostra a etiqueta *pausado*: os canais dele não respondem.

![A janela Importar blueprint](../images/studio/pt-BR/import-blueprint.webp)

**Importar blueprint** abre uma caixa para o YAML. O arquivo começa com `format: 1`. Chaves
desconhecidas são recusadas, com o caminho delas. Se o slug já existe, o cliente é atualizado e uma
nova versão é publicada ([Tutorial 3](../tutorials/03-first-blueprint.md), em inglês).

## Resumo

![O resumo de um cliente](../images/studio/pt-BR/summary.webp)

A primeira aba de um cliente: se cada parte (agentes, regras, aparência, canais) está publicada,
quem recebe qual versão agora, as mensagens do mês, o custo diante do orçamento, o tempo de resposta,
a equipe de agentes e as últimas respostas. O cabeçalho tem **Abrir chat**, **Exportar YAML** (o
cliente como blueprint) e **Pausar**.

![O blueprint exportado de um cliente](../images/studio/pt-BR/export-yaml.webp)

**Exportar YAML** mostra o cliente como blueprint, para copiar. Os segredos dos plugins não vão nele.

## Testar

![Testando os agentes](../images/studio/pt-BR/try.webp)

Converse com o cliente como um cliente final faria. Escolha o rascunho ou qualquer versão, o canal
(*como site*) e o roteamento, ou clique numa sugestão. Cada resposta mostra o agente que respondeu, as
ferramentas que usou, as chamadas ao modelo, os tokens e o custo. Mensagens enviadas ao rascunho
contam como evidência de teste quando você envia a versão. **Comparar versões** faz a mesma pergunta a
duas versões.

## Agentes

![Os agentes de um cliente](../images/studio/pt-BR/agents.webp)

A personalidade do cliente (quem é o assistente, o tom e as regras fixas) e os agentes dele. Cada
agente tem uma descrição, que o roteador lê para escolhê-lo, instruções, um nível de modelo e as
ferramentas que pode usar.

Para mudar: **Editar** abre um rascunho só desta aba. Altere o texto e clique em **Publicar**. Com a
revisão ligada, a mudança espera em **Versões** até alguém aprovar.

## Regras

![As regras de um cliente](../images/studio/pt-BR/rules.webp)

Regras curtas que todo agente deste cliente deve seguir, uma por linha (até 40), por exemplo "Nunca
informe um preço que não esteja na base de conhecimento". Elas entram nas instruções dos agentes
depois das regras da rede, que aparecem logo abaixo e valem para todos os clientes. Editadas e
publicadas como **Agentes**.

## Aparência e canais

![Aparência e canais](../images/studio/pt-BR/theme.webp)

Duas partes, cada uma com seu **Editar** e sua versão. *Aparência*: título, subtítulo, cores, modo
claro ou escuro e texto de boas-vindas do chat, e **Editar e-mails** para o visual dos e-mails.
*Canais*: quais estão ligados (site, WhatsApp) e o código para colocar o chat num site, um `<iframe>`
que você copia daqui.

## Conhecimento

![A base de conhecimento](../images/studio/pt-BR/knowledge.webp)

Os documentos de onde os agentes tiram as respostas, agrupados em coleções. Há três formas de
adicionar: **+ Texto**, arrastar arquivos para a página ou **Enviar arquivo** (`.pdf .docx .txt .md .csv
.json .html`, até 10 MB cada; um PDF escaneado precisa de OCR antes), ou **Importar URL** (uma página,
ou até 25 páginas da mesma seção de um site).

*Fontes externas* conectam um índice que você já tem (Azure AI Search, Bedrock, Elasticsearch,
Pinecone, Vertex AI Search e outros), pelos plugins deles. O *Assistente de conhecimento*, à direita,
organiza coleções, importa páginas e testa perguntas reais com você. Salvar vale na hora: o
conhecimento não tem versão. A linha do topo diz se a busca é semântica ou só por palavras.

## Plugins

![Os plugins de um cliente](../images/studio/pt-BR/plugins.webp)

As capacidades que este cliente usa: calculadora, WhatsApp, filtro de conteúdo, captura de leads,
transferência para humano, reuniões, agendas e outras. Cada cartão diz o que o plugin faz e o que ele
pode acessar. Ligue ou desligue, escolha quais agentes podem usar as ferramentas dele (*Usado por*) e
abra *Configurações*. Campos secretos (chaves de API de outros serviços) nunca são mostrados de novo.
**Conectar** liga uma conta, como o Google Agenda. Salvar vale na hora, só para este cliente.

## Conversas

![A caixa de conversas](../images/studio/pt-BR/conversations.webp)

Todas as conversas de todos os canais, das mais novas para as mais antigas. Abra uma para ler, com o
agente que escreveu cada resposta. **Assumir conversa** para o bot; escreva em *Responder como
atendente* e clique em **Enviar**: a resposta chega ao cliente pelo mesmo canal. **Devolver ao bot**
devolve a conversa. A etiqueta ao lado do nome diz quem está respondendo agora (*bot* ou uma pessoa).

## Leads

![Os leads de um cliente](../images/studio/pt-BR/leads.webp)

Os contatos que os agentes coletaram, com o interesse e a origem de cada um. **Adicionar contato** e
**Importar CSV** incluem os seus. **remover** tira a pessoa de todas as listas: nenhum agente escreve
para ela de novo até alguém restaurá-la. Quem pede para não ser contatado é removido da mesma forma.

## Quadro

![O quadro](../images/studio/pt-BR/board.webp)

Trabalho para os agentes, em cartões: **A fazer**, **Em andamento**, **Aguardando**, **Feito** e
**Falhou**. **Novo card** indica um agente e uma descrição. Um cartão em **A fazer** é executado
sozinho; o agente relata no cartão e o move. O quadro precisa do plugin kanban ligado para o cliente.
Com o plugin de reuniões, cada lead vira um cartão que o agente trabalha por e-mail
([studio.md](../studio.md#the-sdr-agent)).

## Execuções

![A lista de execuções](../images/studio/pt-BR/runs.webp)

Uma linha por resposta: quando, canal, versão (*rascunho* vem do **Testar**), agente, como foi
roteada, ferramentas usadas, chamadas ao modelo, tokens (e quantos vieram do cache), custo, tempo até
o primeiro token e total, e status. **trace** abre o rastro completo daquela resposta.

## Observabilidade

![A observabilidade de um cliente](../images/studio/pt-BR/observability.webp)

Um painel de um período (24 horas por padrão): mensagens, erros, tempo de resposta (p50 e p95),
chamadas ao modelo, ferramentas e custo, com gráficos. *Eventos e logs* tem o rastro de cada resposta:
como a mensagem foi roteada, cada chamada ao modelo e cada ferramenta, com os tempos. Abra quando uma
resposta estiver errada e você precisar saber por quê. O que é gravado, e por quanto tempo:
[observability.md](../observability.md).

## Pessoas

![As pessoas de um cliente](../images/studio/pt-BR/people.webp)

Quem trabalha neste cliente e com qual papel: *Dono*, *Editor*, *Atendente* ou *Leitor*. **Convidar e
gerar link** cria a pessoa e um link para enviar a ela; a pessoa define a senha por ele. *O que cada
papel pode* aparece à direita, e em [studio.md](../studio.md#roles).

## Limites

![Os limites de um cliente](../images/studio/pt-BR/limits.webp)

Os limites do cliente, que só podem ser mais restritos que os da rede: orçamento mensal (passado ele,
o bot responde com uma mensagem fixa sem chamar o modelo), chamadas ao modelo por resposta (*Passos
por mensagem*), modelos permitidos, esforço de raciocínio, e ferramentas e plugins bloqueados. *O que
vale agora*, à direita, mostra o resultado dos limites da rede e do cliente juntos, inclusive como as
versões são publicadas.

## Versões

![As versões de um cliente](../images/studio/pt-BR/versions.webp)

Três contadores no topo: mudanças não publicadas, versões esperando aprovação e o que está no ar.
*Como este cliente publica* diz se uma versão precisa de aprovação e quem a recebe (**Mudar** define
a revisão e a **Entrega automática**: alfa, beta ou estável). *Quem recebe o quê agora* mostra a fatia
de clientes de cada versão, com mensagens, taxa de erro, tempo de resposta e custo. *Histórico* lista
todas as versões: quem aprova abre uma em **Detalhes**, testa em **Testar** e aprova ou rejeita.
Voltar para uma versão estável anterior é um clique.

## Auditoria do cliente

![A aba de auditoria de um cliente](../images/studio/pt-BR/tenant-audit.webp)

O mesmo registro encadeado da [Auditoria](#auditoria), só deste cliente: publicações, aprovações,
mudanças de conhecimento e de plugins, leads e cartões. A aba pede a permissão `audit.read`.
**Exportar CSV** e **Exportar JSONL** baixam estas linhas e pedem o recurso Enterprise
`audit_export` (veja [Auditoria](#auditoria)).

## Plugins da rede

![Plugins da rede inteira](../images/studio/pt-BR/global-plugins.webp)

**Configuração da rede**, no pé da barra lateral, reúne o que vale para todos os clientes. Aqui, cada
plugin tem um estado para a rede toda (disponível, ligado por padrão, obrigatório ou bloqueado),
mostra quantos clientes o usam e tem as configurações da rede, como um app OAuth. Mudar o padrão não
muda os clientes que já decidiram.

![O cartão do plugin de SSO com a etiqueta Enterprise](../images/studio/pt-BR/global-plugins-sso.webp)

Com uma chave Enterprise:

![O cartão do plugin de SSO com os ajustes salvos (chave Enterprise)](../images/studio/pt-BR/global-plugins-sso-ee.webp)

Um plugin que depende de um recurso pago leva a etiqueta **Enterprise**. Sem o recurso, o cartão diz
*requer a edição Enterprise* e o seletor de estado fica desligado. Na imagem é o `sso_oidc`, porque a
instalação não tem chave.

## Modelos e provedores

![Modelos e provedores](../images/studio/pt-BR/global-models.webp)

Quais provedores de IA têm chave, os modelos de cada um e o preço. Um provedor é ligado colocando a
chave no `.env` e reiniciando: a tela mostra o nome da variável. No modo offline nenhum tem chave e as
respostas citam a base de conhecimento.

## Licença e edição

![Licença e edição](../images/studio/pt-BR/global-license.webp)

Com uma chave Enterprise:

![Licença e edição com uma chave Enterprise](../images/studio/pt-BR/global-license-ee.webp)

A edição (Community, sem chave), o uso de projetos e agentes diante dos limites, e os recursos que ela
libera (por exemplo *Login único (SSO)*, *Papéis personalizados* e *Exportação da auditoria*, cada um
*incluído* ou *não incluído*). Um administrador cola a chave na caixa da chave e clica em **Salvar chave**. Uma
chave que falha mostra o motivo: por exemplo, sem a chave pública do fornecedor toda chave é recusada.
**Remover chave** volta para a Community. Uma chave em `PRESS_LICENSE_KEY` vale mais do que a salva
aqui. Veja [editions.md](../editions.md) (em inglês) e o
[Tutorial 5](tutorials/05-enterprise.md#2-instalar-a-chave).

## Usuários

![Os usuários da rede](../images/studio/pt-BR/global-users.webp)

Todos que têm acesso e o papel deles na rede (administrador da plataforma, gestor da agência,
auditor). Crie um usuário, envie um link de convite ou defina uma senha.

## Papéis

![A tela Papéis](../images/studio/pt-BR/global-roles.webp)

Com uma chave Enterprise:

![A tela Papéis com um papel personalizado em edição (chave Enterprise)](../images/studio/pt-BR/global-roles-ee.webp)

O que cada pessoa pode fazer: os papéis da rede e os papéis de cliente que já vêm prontos, com as
permissões de cada um, e abaixo os *Papéis personalizados*. Papéis personalizados são um recurso
Enterprise. Sem a chave, a tela mostra o aviso *Papéis personalizados são da edição Enterprise* e a lista
fica só para leitura, como na imagem. Com o recurso, aparecem **Adicionar papel** e **Salvar papéis**:
você dá a cada papel um identificador, um nome, um alcance (*Cliente* ou *Rede*) e permissões, e depois
o atribui a pessoas em **Usuários** ou na aba **Pessoas** de um cliente
([Tutorial 5](tutorials/05-enterprise.md#5-criar-um-papel-personalizado)).

## Auditoria

![O registro de auditoria](../images/studio/pt-BR/global-audit.webp)

Com uma chave Enterprise:

![O registro de auditoria depois de uma exportação CSV, com a entrada audit.export (chave Enterprise)](../images/studio/pt-BR/global-audit-ee.webp)

Quem fez o quê e quando: entradas, publicações, aprovações, reversões, mudanças de conhecimento e de
plugins. Os registros são encadeados, e o Studio confere a cadeia (*cadeia íntegra*, no alto à direita).

![Exportação da auditoria sem o recurso Enterprise](../images/studio/pt-BR/global-audit-export.webp)

**Exportar CSV** e **Exportar JSONL** baixam o registro. A exportação é um recurso Enterprise
(`audit_export`). Na imagem a instalação não tem chave, então o clique mostra um aviso e não baixa
nada. Com o recurso, o navegador salva `auditoria.csv` ou `auditoria.jsonl`.

## Uso e custo

![Uso e custo da rede](../images/studio/pt-BR/global-usage.webp)

Mensagens, chamadas ao modelo, tokens de entrada (e do cache), tokens de saída, custo e tempo médio
por cliente no mês, com os preços usados no cálculo abaixo da tabela.

## O chat público

![A página pública do chat](../images/studio/pt-BR/chat.webp)

Com uma chave Enterprise:

![O chat público sem a marca da plataforma, de um cliente com hide_branding (chave Enterprise)](../images/studio/pt-BR/chat-ee.webp)

O que o cliente final vê em `/c/<cliente>`. O visual vem de **Aparência e canais**. Quando a plataforma
estiver publicada na internet, coloque um link para esta página ou incorpore-a num site com um
`<iframe>` ([configuração com um agente de IA](ai-assisted-setup.md#limites)).
