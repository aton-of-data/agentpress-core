# Configura AgentPress con un agente de IA

Esta guía es para quien tiene un negocio y no programa, o para quien le ayuda. Un agente de IA de
programación (Claude Code, Cursor, Codex u otro que ejecute comandos en la terminal) instala AgentPress
en la computadora, lo pone en marcha y configura el asistente para el negocio. La persona responde
preguntas y hace los pocos pasos que solo ella puede hacer.

Usa el paquete publicado `agentpress-core`, con `npx`. No hace falta clonar este repositorio.

Otros idiomas: [English](../ai-assisted-setup.md) · [Português](../pt-BR/ai-assisted-setup.md)

## Qué necesitas

- Una computadora Mac, Linux o Windows (con WSL), con unos 2 GB libres en disco.
- Un agente de IA de programación que ejecute comandos en una carpeta.
- Docker Desktop instalado y abierto. El agente explica cómo; no puede hacer clic en el instalador.
- Opcional: una cuenta y una clave de API en un proveedor de IA (Anthropic, OpenAI, DeepSeek, Google
  Gemini u OpenRouter), u Ollama en la misma computadora. Sin clave, AgentPress funciona offline y
  responde citando tus documentos.

## 1. Pega el prompt

1. Crea una carpeta vacía y ábrela en tu agente de IA.
2. Abre [prompts/install-locally.md](../../prompts/install-locally.md), copia el bloque debajo de
   **Prompt**, completa el negocio, el idioma y el proveedor (o deja `ask me`) y pégalo en el agente.
   El prompt está en inglés; escribe al principio "háblame en español" y el agente sigue en tu idioma.
3. Responde las preguntas del agente. Cuando necesite tu clave de IA, abre el archivo `.env` en tu
   editor de texto y te dice qué línea completar. No pegues la clave en el chat.

El agente revisa la computadora, crea el proyecto con `npx agentpress-core new`, lo pone en marcha y
te da dos enlaces:

- Studio, la pantalla de administración: `http://127.0.0.1:8787/press/studio/`
- tu página de chat: `http://127.0.0.1:8787/c/<slug>`

Qué hace cada pantalla de Studio, con imágenes: [Studio, pantalla por pantalla](studio-guide.md).

## 2. Lo que el proyecto le da al agente

Todo proyecto creado con `agentpress-core new` trae instrucciones para agentes de IA, así que una
conversación nueva en esa carpeta sigue donde quedó la anterior:

| Archivo | Para qué |
|---|---|
| `AGENTS.md` | las reglas y los comandos del proyecto. Lo leen Codex, Cursor y la mayoría de los agentes |
| `CLAUDE.md` | una línea, `@AGENTS.md`, para que Claude Code lea las mismas reglas |
| `.claude/skills/agentpress-setup/SKILL.md` | instalar, iniciar, detener, poner la clave de IA, reparar |
| `.claude/skills/agentpress-integrate/SKILL.md` | entrevistar al dueño, escribir el blueprint del cliente, cargar documentos, activar plugins, correr evaluaciones, explicar cómo poner el chat en un sitio |
| `.claude/agents/agentpress-checker.md` | un agente de solo lectura que corre todas las verificaciones e informa en palabras simples |

Las skills siguen el formato [Agent Skills](https://agentskills.io): un `SKILL.md` con `name` y una
`description` que dice cuándo usarla. Claude Code carga `.claude/skills/` y `.claude/agents/` por su
cuenta. Los demás agentes llegan a los mismos archivos por `AGENTS.md`.

Después de la primera configuración, puedes pedirle al agente cosas como "agrega nuestra lista de
precios", "hazlo más formal", "manda los leads al tablero" o "ya no abre". La skill correcta le dice
cómo hacerlo.

## 3. Las reglas que sigue el agente

Las skills y el prompt obligan al agente a seguir estas reglas. Si no cumple una, detenlo y avísale.

- Nunca pide una clave, contraseña o token en el chat, nunca muestra el `.env`, nunca lo sube al repositorio.
- Pregunta antes de instalar programas en la computadora y antes de borrar datos.
- Corre una verificación después de cada paso y te muestra el resultado. No dice "listo" sin ella.
- No inventa datos del negocio. Precios, horarios y políticas vienen de ti o de tus documentos.
- Cambia el asistente con `blueprints/<slug>.yaml` y con Studio, nunca con el código de la plataforma.
- No publica, no despliega y no crea cuentas por ti.

## Límites

- El proyecto funciona en la computadora donde se instaló. Los visitantes de un sitio no llegan a
  `127.0.0.1`. Para poner el chat en un sitio hay que publicar la plataforma en un servidor con una
  dirección HTTPS pública ([deployment.md](../deployment.md), en inglés). Publicada, la página de chat
  en `/c/<slug>` puede enlazarse o incrustarse en un `<iframe>`; Studio no se puede incrustar.
- La edición Community permite hasta 3 proyectos y 10 agentes ([editions.md](../editions.md)).
- El trabajo del agente vale lo que valen sus verificaciones. Lee lo que informa y prueba el chat tú
  mismo con preguntas reales de tus clientes antes de confiar en él.
- Los agentes que no son Claude Code no ejecutan `.claude/agents/agentpress-checker.md` como un agente
  aparte; leen el archivo y corren los mismos comandos.
