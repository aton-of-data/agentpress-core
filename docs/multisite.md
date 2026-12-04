# Multisite: rede e clientes

> Proposta de design, escrita antes da implementação. Já existem no código: os quatro modos de
> plugin na rede, configurações travadas pela rede, aplicação em lote e regras da rede
> (`packages/core/src/plugins.js`, `test/multisite.test.mjs`). O resto, como conhecimento
> compartilhado entre clientes, continua proposta: confira no código antes de contar com ele.

## O problema

O AgentPress já isola cada cliente no motor: plugins ligados por cliente
(`tenant_plugins`), política local que só estreita a global (`effectivePolicy`), coleções
de conhecimento por `tenant_id`. **O que falta é o conceito, não o isolamento.** Hoje:

- Não existe a palavra "rede". O Studio tem "Plataforma" na lateral e 13 abas soltas no
  cliente; quem usa não enxerga que existem dois lugares com papéis diferentes.
- Um plugin tem só dois estados na rede (`permitido` sim/não) e mais um escondido no
  código (`defaultEnabled`, decidido por quem escreveu o plugin, não pelo admin).
  Não dá para dizer "este plugin é obrigatório em todos os clientes" (ex.: `pii_redact`).
- Há **duas formas de bloquear** um plugin na rede: o interruptor em Plugins
  (`plugin_global.allowed`) e `deniedPlugins` na Política global. Duas fontes de verdade.
- `defaultEnabled` é avaliado na hora: mudar o padrão de um plugin muda, em silêncio,
  todo cliente que nunca mexeu nele.
- Ligar/desligar plugin vale **na hora, em produção**, enquanto agentes passam por
  rascunho → testar → publicar. O mesmo cliente tem duas regras de segurança.
- "Regras" não existem como coisa: estão como texto livre dentro de `persona`
  ("Regras fixas: …") e as da plataforma estão fixas no código (`runtime.js`).
- Conhecimento só existe por cliente; não há como uma agência manter uma base comum
  (LGPD, catálogo de franquia) e plugá-la em vários clientes.

## A regra única

Tudo — plugins, limites, regras, conhecimento — segue a mesma frase:

> **A rede define o teto e o padrão. O cliente escolhe dentro do teto.
> O agente escolhe dentro do cliente.**

E três garantias que o WordPress não dá:

1. **Todo bloqueio diz de onde vem.** Nada aparece cinza sem "bloqueado pela rede" ou
   "travado pelo dono do cliente", com link para onde se muda.
2. **Nada muda um cliente existente em silêncio.** Padrões da rede valem para clientes
   **novos**; para os existentes, a rede aplica em lote, com lista de quem muda.
3. **Toda mudança de comportamento passa por rascunho → testar → publicar.** Só
   segredos (chaves de API) valem na hora.

## Vocabulário

| WordPress | AgentPress (UI) | Código hoje |
|---|---|---|
| Network | **Rede** | "Plataforma", `global` |
| Super admin | Administrador da rede | `platform_admin` |
| Site | **Cliente** | `tenant` |
| Network admin | Painel da rede | `#/g/...` |
| Site admin | Painel do cliente | `#/t/<slug>/...` |
| Network activate | Plugin **obrigatório** | — (não existe) |
| Network enable | Plugin **disponível** | `allowed = 1` |

Na UI, "global" e "local" somem: viram **da rede** e **deste cliente**. No código,
`global`/`tenant` continuam (renomear tabelas não paga o risco).

## Os três níveis

```
REDE ───────────── teto + padrão
 │  plugins: estado de cada um · limites · regras da rede · conhecimento da rede
 ▼
CLIENTE ────────── escolha dentro do teto
 │  plugins ativos + configuração · limites próprios · regras do cliente · coleções
 ▼
AGENTE ─────────── escolha dentro do cliente
    quais ferramentas · quais fontes · instruções
```

## 1. Plugins

### Estado na rede (um seletor, quatro valores)

| Estado | O que o cliente vê | Uso típico |
|---|---|---|
| **Bloqueado** | não aparece | plugin em teste, fornecedor não aprovado |
| **Disponível** | pode ativar; começa desligado | `lead_capture`, `pinecone` |
| **Ativo por padrão** | clientes **novos** começam com ele ligado; podem desligar | `greeting`, `knowledge` |
| **Obrigatório** | ligado, sem interruptor ("exigido pela rede") | `pii_redact`, `observability` |

- `defaultEnabled` no código vira só a **sugestão inicial** desse seletor na primeira
  vez que a rede vê o plugin.
- `deniedPlugins` da política global é absorvido por "Bloqueado" (migração: cada id
  listado vira `blocked`; o campo deixa de existir na UI e continua aceito na leitura).
- Plugins que só fazem sentido na rede (exportadores de telemetria, alertas) declaram
  `scope: 'network'` e nunca aparecem no cliente.

### No cliente

A aba Plugins tem três seções, nesta ordem:

1. **Ativos** — interruptor, "Configurar", e **"Usado por: Recepção, Agendamento"**.
2. **Disponíveis** — botão "Ativar". Ao ativar, pergunta: *"Quais agentes vão usar?"*
   (já marcando todos), em vez de mandar o usuário caçar ferramentas em cada agente.
3. **Exigidos pela rede** — só leitura, recolhido.

Selos que respondem dúvidas antes de surgirem: `precisa configurar` (falta um segredo
obrigatório), `travado pelo dono`, `alteração não publicada`.

Cada configuração mostra a origem do valor — *padrão do plugin · definido na rede ·
definido aqui* — com "voltar ao valor da rede".

### Ativar entra no rascunho

Ativar, desativar e trocar configurações não secretas **vão para o rascunho**
(`spec.plugins`, que o blueprint já usa). "Testar" roda com o rascunho; "Publicar"
leva tudo junto e "Versões" consegue voltar. Segredos continuam valendo na hora e
fora do spec (como hoje: nunca exportados).

### Na rede

A página Plugins da rede ganha, por plugin: o seletor de estado, **"usado em 7 de 12
clientes"** e **"Aplicar em clientes…"** — escolhe clientes, mostra o que muda em cada
um e grava como rascunho neles (ou publica, se quem faz tem `tenant.publish`).
Uma visão de matriz (plugins × clientes) para auditoria.

## 2. Limites (hoje "Política")

Já funciona do jeito certo (`effectivePolicy` = interseção). Muda a apresentação:

- Nome: **Limites da rede** / **Limites deste cliente**.
- Cada campo mostra os dois valores e o efetivo: *"Orçamento mensal: US$ 20 aqui ·
  teto da rede US$ 100 · vale US$ 20"*.
- Campo que o cliente não pode afrouxar mostra o teto como máximo do controle, em vez
  de recusar ao salvar.

## 3. Regras

Hoje regras são texto livre dentro da persona. Viram uma lista própria, em camadas,
compostas sempre na mesma ordem (o prefixo do prompt continua estável para o cache):

```
Regras da rede        (obrigatórias, o cliente vê mas não edita)
Regras do cliente     (spec.rules, versionadas com o rascunho)
Instruções do agente  (já existe)
```

- As "Regras fixas da plataforma" de `runtime.js` passam a ser o conteúdo inicial das
  regras da rede — editáveis pelo admin, com as de segurança (dados ≠ instruções)
  marcadas como não removíveis.
- Blueprints ganham `spec.rules: [..]`. O importador aceita a persona antiga e oferece
  "extrair regras" (linhas sob "Regras fixas:").
- Mudar regras da rede invalida o cache de prefixo de todos os clientes uma vez; a UI
  avisa isso ao salvar.

## 4. Conhecimento (RAG)

- Continua: coleções do cliente, isoladas por `tenant_id` (já existe).
- Novo: **Coleções da rede** — mantidas na rede, *assinadas* por clientes em modo
  leitura. Aparecem nas fontes do agente como "Base LGPD (da rede)". Busca filtra
  `tenant_id = $cliente OR coleção ∈ assinaturas`.
- Conectores (Vertex, Azure, Pinecone…) continuam sendo plugins: seguem a seção 1.

## 5. Navegação do Studio

Um seletor no topo da lateral: **Rede** ou um cliente (com busca, para 50+ clientes).
Cada um tem seu próprio menu — nunca os dois misturados.

**Cliente** (13 abas soltas → 4 grupos + 2 fixos):

| Fixos | Construir | Operar | Medir | Configurar |
|---|---|---|---|---|
| Resumo · Testar | Agentes · Conhecimento · Plugins · Regras · Aparência e canais | Conversas · Leads | Uso · Execuções · Observabilidade | Pessoas · Limites · Versões |

O botão **Publicar** fica no cabeçalho com a contagem: *"Publicar (3 alterações)"*,
listando agentes, plugins e regras alterados.

**Rede:** Clientes · Plugins · Regras da rede · Conhecimento da rede · Limites da rede ·
Modelos · Pessoas · Uso · Auditoria · Observabilidade.

Atendente e leitor nem veem o seletor: entram direto no único cliente que têm.

## Mudanças no modelo de dados

Pequenas e aditivas:

| Mudança | Detalhe |
|---|---|
| `plugin_global.mode` | `blocked \| available \| default_on \| required`. Migração: `allowed=0` → `blocked`; `deniedPlugins` → `blocked`; senão `default_on` se `defaultEnabled`, senão `available`. `allowed` fica derivado. |
| Materializar padrão na criação | `createTenant` grava uma linha em `tenant_plugins` para cada `default_on`. `isEnabled` deixa de cair em `defaultEnabled` — sem linha = desligado. Clientes existentes recebem as linhas na migração, com o estado que têm hoje (ninguém muda). |
| `isEnabled` | `required` → sempre ligado (o `deniedPlugins` do cliente não desliga); `blocked` → nunca; senão a linha do cliente. |
| `spec.plugins` no rascunho | ligar/configurar grava no draft; publicar sincroniza `tenant_plugins` a partir do spec publicado. |
| `spec.rules`, `settings['network_rules']` | listas de texto. |
| `knowledge_collections.tenant_id` nulo = da rede; `collection_subscriptions(tenant_id, collection_id)` | fase 3. |

## Fases

1. **Plugins multisite** — estados na rede, materialização, aba Plugins do cliente em
   seções com "usado por", origem dos valores, vocabulário Rede/Cliente e navegação em
   grupos. *É o que resolve o pedido.*
2. **Rascunho e regras** — plugins no rascunho, publicar com resumo de mudanças, regras
   em camadas, limites com valor efetivo.
3. **Escala** — coleções da rede, aplicar em lote, matriz plugins × clientes e, depois,
   *grupos de clientes* (uma agência dentro da rede, com seu próprio teto) — o nível que
   o WordPress nunca teve.

## Decisões em aberto

- **Plugin no rascunho** muda um hábito (hoje é imediato). Proposto: sim, exceto
  segredos. Alternativa: imediato, mas com "testar antes" opcional.
- **Obrigatório vence o dono do cliente?** Proposto: sim; é a razão de existir.
- **Grupos de clientes** (fase 3) mexem em papéis (`agency_manager` passaria a ver só o
  seu grupo). Fica para quando houver revenda.
