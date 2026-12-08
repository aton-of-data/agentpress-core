# Configure o AgentPress com um agente de IA

Este guia é para quem tem um negócio e não programa, ou para quem ajuda essa pessoa. Um agente de IA
de programação (Claude Code, Cursor, Codex ou outro que rode comandos no terminal) instala o
AgentPress no computador, coloca para rodar e configura o assistente para o negócio. A pessoa responde
perguntas e faz os poucos passos que só ela pode fazer.

Usa o pacote publicado `agentpress-core`, pelo `npx`. Não é preciso clonar este repositório.

Outros idiomas: [English](../ai-assisted-setup.md) · [Español](../es/ai-assisted-setup.md)

## O que você precisa

- Um computador Mac, Linux ou Windows (com WSL), com cerca de 2 GB livres em disco.
- Um agente de IA de programação que rode comandos numa pasta.
- O Docker Desktop instalado e aberto. O agente explica como; ele não consegue clicar no instalador.
- Opcional: uma conta e uma chave de API num provedor de IA (Anthropic, OpenAI, DeepSeek, Google
  Gemini ou OpenRouter), ou o Ollama no mesmo computador. Sem chave, o AgentPress roda offline e
  responde citando os seus documentos.

## 1. Cole o prompt

1. Crie uma pasta vazia e abra no seu agente de IA.
2. Abra [prompts/install-locally.md](../../prompts/install-locally.md), copie o bloco abaixo de
   **Prompt**, preencha o negócio, o idioma e o provedor (ou deixe `ask me`) e cole no agente. O prompt
   está em inglês; escreva no início "fale comigo em português" e o agente segue no seu idioma.
3. Responda às perguntas do agente. Quando ele precisar da sua chave de IA, ele abre o arquivo `.env`
   no seu editor de texto e diz qual linha preencher. Não cole a chave no chat.

O agente confere o computador, cria o projeto com `npx agentpress-core new`, coloca para rodar e te
entrega dois links:

- o Studio, a tela de administração: `http://127.0.0.1:8787/press/studio/`
- a sua página de chat: `http://127.0.0.1:8787/c/<slug>`

O que cada tela do Studio faz, com imagens: [Studio, tela por tela](studio-guide.md).

## 2. O que o projeto entrega ao agente

Todo projeto criado com `agentpress-core new` traz instruções para agentes de IA, então uma conversa
nova nessa pasta continua de onde a anterior parou:

| Arquivo | Para quê |
|---|---|
| `AGENTS.md` | as regras e os comandos do projeto. Lido pelo Codex, Cursor e pela maioria dos agentes |
| `CLAUDE.md` | uma linha, `@AGENTS.md`, para o Claude Code ler as mesmas regras |
| `.claude/skills/agentpress-setup/SKILL.md` | instalar, iniciar, parar, colocar a chave de IA, consertar |
| `.claude/skills/agentpress-integrate/SKILL.md` | entrevistar o dono, escrever o blueprint do cliente, carregar documentos, ligar plugins, rodar avaliações, explicar como colocar o chat num site |
| `.claude/agents/agentpress-checker.md` | um agente só de leitura que roda todas as verificações e relata em palavras simples |

As skills seguem o formato [Agent Skills](https://agentskills.io): um `SKILL.md` com `name` e uma
`description` que diz quando usar. O Claude Code carrega `.claude/skills/` e `.claude/agents/`
sozinho. Os outros agentes chegam aos mesmos arquivos pelo `AGENTS.md`.

Depois da primeira configuração, você pode pedir ao agente coisas como "adicione nossa tabela de
preços", "deixe mais formal", "mande os leads para o quadro" ou "não abre mais". A skill certa diz a
ele como fazer.

## 3. As regras que o agente segue

As skills e o prompt obrigam o agente a seguir estas regras. Se ele não seguir uma, pare e avise.

- Nunca pede chave, senha ou token no chat, nunca mostra o `.env`, nunca faz commit dele.
- Pergunta antes de instalar programas no computador e antes de apagar dados.
- Roda uma verificação depois de cada passo e mostra o resultado. Não diz "pronto" sem ela.
- Não inventa fatos do negócio. Preços, horários e políticas vêm de você ou dos seus documentos.
- Muda o assistente pelo `blueprints/<slug>.yaml` e pelo Studio, nunca pelo código da plataforma.
- Não publica, não faz deploy e não cria contas por você.

## Limites

- O projeto roda no computador onde foi instalado. Visitantes de um site não alcançam `127.0.0.1`.
  Para colocar o chat num site é preciso publicar a plataforma num servidor com endereço HTTPS público
  ([deployment.md](../deployment.md), em inglês). Publicada, a página de chat em `/c/<slug>` pode
  receber um link ou ser incorporada num `<iframe>`; o Studio não pode ser incorporado.
- A edição Community permite até 3 projetos e 10 agentes ([editions.md](../editions.md)).
- O trabalho do agente vale o quanto valem as verificações dele. Leia o que ele relata e teste o chat
  você mesmo com perguntas reais dos seus clientes antes de confiar nele.
- Agentes que não são o Claude Code não rodam `.claude/agents/agentpress-checker.md` como um agente
  separado; eles leem o arquivo e rodam os mesmos comandos.
