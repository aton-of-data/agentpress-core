# Tutorial 1: la primera ejecución

Vas a descargar el repositorio, iniciar la plataforma sin clave de modelo, entrar a Studio y conversar
con el cliente de ejemplo. Al final vas a saber dónde está cada parte y cómo activar un modelo real.

Otros idiomas: [English](../../tutorials/01-first-run.md) · [Português](../../pt-BR/tutorials/01-first-run.md)

Este tutorial usa un clon de este repositorio y el cliente de ejemplo `starter`. En un proyecto creado
con `npx agentpress-core new mi-app`, los pasos son los mismos, pero el cliente es el slug de tu
proyecto (`/c/mi-app`, `"site": "mi-app"`), y su conocimiento es un documento provisional hasta que
pongas el tuyo.

Los dos usan la base de datos de `DATABASE_URL`, que `.env.example` define como `press` en el Postgres
local. Si ese Postgres ya tiene la base `press` de otro proyecto, cambia `DATABASE_URL` a una base nueva
antes.

¿Prefieres que un agente de IA haga todo esto por ti? Mira
[Configura AgentPress con un agente de IA](../ai-assisted-setup.md).

## Lo que tendrás al final

- AgentPress corriendo en tu computadora en `http://127.0.0.1:8787`, sin clave de modelo.
- Entraste a Studio, la pantalla de administración, y leíste una conversación y su traza.
- Una respuesta del cliente de ejemplo `starter`, desde la página de chat y desde la línea de comandos.
- Una forma de activar un modelo real después, con una clave.

## Antes de empezar

- Node 24 (recomendado), o Node `^22.19` (22.19 o más nuevo de la serie 22). El campo `engines` de
  `package.json` es `^22.19.0 || >=24.0.0`: Node 23 y las versiones 22 más viejas no sirven. El repositorio fija `22.23.3` en `.nvmrc`. En Node
  22, `pnpm install` avisa que el harness quiere Node 24.9 o más nuevo: la CI corre las pruebas en
  22.19, 24 y 26, así que el aviso es esperado.
- pnpm 12. El repositorio define `packageManager` como `pnpm@12.23.0`. Si `pnpm --version` falla, ejecuta `corepack enable` (Node 24 o anterior) o `npm i -g pnpm`
  (Node 25 en adelante no trae corepack).
- Docker, para iniciar el Postgres local. Sin Docker, sirve cualquier Postgres con la extensión
  `vector`: apunta `DATABASE_URL` a él y salta la parte de Docker del paso 3.
- El puerto `8787` libre, y el puerto `5432` libre o ya atendido por ese Postgres.
- Disco y red para una descarga: el primer inicio baja un modelo de embeddings multilingüe de unos
  130 MB a `data/models`. Para saltarlo, inicia con `EMBED_PROVIDER=off`. La búsqueda en el
  conocimiento pasa a ser solo por palabras.

Este tutorial no necesita clave de modelo.

## 1. Descarga el código

```bash
git clone https://github.com/aton-of-data/agentpress-core.git
cd agentpress-core
nvm use
```

`nvm use` lee `.nvmrc`. Si usas otro gestor de versiones, instala Node 22.19 o más nuevo.

## 2. Elige cómo vas a entrar

Studio entra con correo y contraseña. Defínelos antes del primer inicio. La plataforma crea el
administrador con ellos en una base vacía.

```bash
cp .env.example .env
printf 'PRESS_ADMIN_EMAIL=admin@example.com\nPRESS_ADMIN_PASSWORD=change-me-please-1\n' >> .env
```

La contraseña necesita al menos 10 caracteres. Estas dos líneas son para una máquina local. No uses
esa contraseña en ningún otro lugar.

Sin ellas, la plataforma crea un administrador y un token de acceso, y guarda el token en
`data/admin-token.txt`. Entonces entras a Studio con ese token.

## 3. Inicia la plataforma sin modelo

```bash
pnpm offline
```

La primera vez el script:

1. Instala las dependencias (`pnpm install`) porque `node_modules` no existe.
2. Crea `.env` a partir de `.env.example` si no existe. Ya lo creaste en el paso 2.
3. Revisa si algo escucha en el puerto de `DATABASE_URL`. Si no, y la URL apunta a `localhost`, ejecuta
   `docker compose up -d --wait postgres`.
4. Muestra los proveedores y cuáles tienen clave. Sin claves, cada uno muestra `set <NOMBRE_DE_CLAVE>`.
5. Inicia el harness con el perfil `press`.

Cuando está listo ves un bloque como este (el orden y el texto de las líneas de proveedores pueden
cambiar):

```text
AgentPress Core  offline demo mode
  offline: no model calls; answers quote the knowledge base.

  Studio  http://127.0.0.1:8787/press/studio/
  Token   <el token del primer administrador>
  Chat    http://127.0.0.1:8787/c/starter
  Ctrl+C to stop
```

La línea después de la dirección de Studio depende del estado. Con un token nuevo muestra `Token` y el
token. Si definiste `PRESS_ADMIN_EMAIL` y `PRESS_ADMIN_PASSWORD` en el paso 2, no se crea ningún token y
muestra `Sign in  <email> with PRESS_ADMIN_PASSWORD`. Si la base ya tiene usuarios muestra
`no new token: the database already has users`.

Deja esta terminal corriendo. Abre una segunda terminal en la misma carpeta para los pasos siguientes.

## 4. Comprueba que funcionó

```bash
curl -s http://127.0.0.1:8787/press/health
```

Deberías ver una línea de JSON con `"ok":true`, `"ready":true`, `"db":true`, `"store":"postgres"` y
`"llmMode":"offline"`. Si `ready` es `false`, el inicio todavía está en curso (administrador, plugins,
datos iniciales). Espera unos segundos y vuelve a ejecutarlo. Si `db` es `false`, Postgres no está
accesible: mira "Si algo sale mal".

La segunda comprobación es Studio: el paso 5 termina con el cliente `starter` en la visión general, y
el paso 6 con una respuesta en el chat.

## 5. Entra a Studio

Abre `http://127.0.0.1:8787/press/studio/`. Entra con el correo y la contraseña del paso 2.

![Pantalla de acceso de Studio](../../images/studio/es/login.webp)

El selector de idioma, en la barra lateral y en la pantalla de acceso, cambia Studio entre Português,
English y Español.

Ves la **Visión general** con el cliente `starter`. Viene de `blueprints/starter.yaml`, que llena una
base vacía en el primer inicio. (La imagen de abajo muestra también los clientes de ejemplo que
importamos para las capturas.)

![La visión general con la lista de clientes](../../images/studio/es/clients.webp)

## 6. Conversa con el cliente

Abre `http://127.0.0.1:8787/c/starter`. Es la página pública de chat del cliente. Haz clic en un botón
de sugerencia o escribe:

```text
¿Qué es un blueprint?
```

![La página pública de chat respondiendo](../../images/studio/es/chat.webp)

Sin modelo, la respuesta se arma a partir de la base de conocimiento: las líneas del mejor fragmento
que comparten palabras con la pregunta (en lista, cuando son varias y cortas), y al final una línea
`Fonte:` (o `Source:` / `Fuente:` según el idioma del cliente) con el título del documento y los otros
documentos que también encontró. Las palabras exactas dependen de la búsqueda, así que la tuya puede ser distinta
de esta descripción.

Prueba lo mismo desde la línea de comandos. Esto llama a la API pública de chat y transmite la respuesta:

```bash
curl -s -N -X POST http://127.0.0.1:8787/press/v1/chat \
  -H 'content-type: application/json' \
  -d '{"site":"starter","visitor":"visitor-first-run-1","text":"What is a blueprint?"}'
```

La respuesta es un flujo de eventos (server-sent events). Espera, en este orden:

- un evento `agent` con el nombre del agente (`support`) y el modelo `offline`,
- un evento `tool` de `knowledge_search`,
- un evento `delta` con el texto de la respuesta,
- un evento `done` con `"status":"completed"`, la ruta, el conteo de tokens, costo `0` y la versión `v1`.

El valor de `visitor` es un id inventado para un visitante anónimo. Debe tener de 16 a 64 caracteres de
`A-Z`, `a-z`, `0-9`, `_` y `-`. La página de chat sortea 128 bits aleatorios para él. Usa un valor nuevo
para empezar otra conversación.

## 7. Mira lo que quedó registrado

En Studio, abre el cliente y luego **Conversaciones** para leer la conversación.

![La conversación en la bandeja](../../images/studio/es/conversations.webp)

Abre **Observabilidad** para ver la traza de la respuesta: la ruta, la llamada a la herramienta, los
tiempos y el costo. El id de la ejecución en el evento `done` es el id de la traza.

![El panel de observabilidad](../../images/studio/es/observability.webp)

## 8. Activa un modelo real (opcional)

Edita `.env` y pon la clave de un proveedor, por ejemplo:

```text
DEEPSEEK_API_KEY=tu-clave-aqui
```

Detén el servidor con Ctrl+C. Revisa qué está activo e inicia en modo demostración:

```bash
pnpm providers
pnpm dev
```

`pnpm providers` lista cada proveedor y el modelo que usa cada nivel. `pnpm dev` es `pnpm offline` sin
forzar el modo offline: usa un modelo cuando algún proveedor tiene clave. El mismo chat ahora llama al
modelo. El costo aparece por respuesta en la traza.

La lista completa de variables de proveedores está en `.env.example`. El catálogo es
`config/providers.yaml`.

## 9. Detén y limpia

Presiona Ctrl+C en la primera terminal. Postgres sigue corriendo en Docker. Para detenerlo:

```bash
docker compose stop postgres
```

Tus datos quedan en el volumen `pg_data`. `docker compose down -v` borra ese volumen.

## Lo que aprendiste

- `pnpm offline` y `pnpm dev` inician un proceso Node que sirve Studio, el chat y la API.
- Todo el estado está en Postgres. El cliente `starter` salió de un archivo YAML en el primer inicio.
- Sin clave, las respuestas citan la base de conocimiento. Con clave, responde un modelo.
- Cada respuesta deja una traza.

## Si algo sale mal

La primera columna cita lo que escribe el código.

| Síntoma | Causa y solución |
|---|---|
| `Node ... is too old` | El script necesita Node 22.19 o más nuevo. Ejecuta `nvm install && nvm use`. |
| `pnpm install failed` | Instala pnpm con `corepack enable` o `npm i -g pnpm` y vuelve a ejecutar `pnpm offline`. |
| `DATABASE_URL is not set` | `.env` no tiene `DATABASE_URL`. Cópiala de `.env.example`, que define `postgresql://press:press@localhost:5432/press`. |
| `docker compose could not start Postgres` | Docker no está corriendo, o el puerto `5432` lo ocupa otro Postgres. Abre Docker, detén el otro servidor o apunta `DATABASE_URL` a él. |
| `EADDRINUSE` y `address already in use 127.0.0.1:8787` | Otro proceso usa el puerto. Inicia con `PRESS_PORT=8790 pnpm offline`. El banner muestra el puerto nuevo. Si ves el banner pero el inicio falló, quien respondió a la prueba de salud fue el otro proceso. Lee las líneas de arriba. |
| La contraseña que definiste no entra a Studio | La contraseña del administrador solo se aplica mientras la cuenta no tiene contraseña. Para definirla de nuevo, inicia una vez con `PRESS_ADMIN_PASSWORD_RESET=1` en `.env`. |
| El banner no muestra token | Si dice `Sign in`, definiste correo y contraseña: úsalos. Si dice `no new token`, la base ya tiene usuarios: entra con ellos, o define `PRESS_ADMIN_TOKEN`. Solo se crea un token cuando la base no tiene usuarios. Si una escritura falló, el log tiene una línea que empieza con `press: could not write`. |
| La página de chat dice que no se encontró el asistente | El cliente no se creó. `blueprints/*.yaml` solo llena una base vacía. Mira en la visión general de Studio qué clientes tienes. |
| `e-mail ou senha incorretos` | El correo o la contraseña es incorrecto. Usa el par del paso 2. |
| `429`, `tentativas demais; aguarde um minuto` | Más de 10 intentos de acceso por minuto desde tu dirección, o para una cuenta. Espera un minuto. Tras 20 fallos de una cuenta en 15 minutos, la respuesta es `muitas tentativas para esta conta; aguarde 15 minutos`. |
| El primer inicio es lento | El modelo de embeddings se descarga una vez a `data/models`. Define `EMBED_PROVIDER=off` para saltarlo. |
| `database schema is at version N, this platform knows up to M: upgrade the platform, do not downgrade` | La base la usó una versión más nueva. El proceso sigue en marcha pero `/press/health` muestra `bootFailed: true`. Actualiza el código. No vuelvas a una versión anterior. |

## Siguientes pasos

- [Studio, pantalla por pantalla](../studio-guide.md): qué hace cada pantalla, con imágenes
- [Tutorial 5: activar las funciones Enterprise](05-enterprise.md)
- Los tutoriales 2 a 4 (plugins, blueprints, Docker) son para desarrolladores y están en inglés:
  [tutorials/](../../README.md#tutorials)
- [Configuración con un agente de IA](../ai-assisted-setup.md)
