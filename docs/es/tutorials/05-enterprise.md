# Tutorial 5: activar las funciones Enterprise

Vas a instalar una clave de licencia, configurar el inicio de sesión único (SSO) con un proveedor
OpenID Connect, crear un rol personalizado, exportar el registro de auditoría y saber qué pasa cuando
la clave vence. La edición Enterprise ejecuta el mismo código que Community. La clave activa las
funciones.

Otros idiomas: [English](../../tutorials/05-enterprise.md) · [Português](../../pt-BR/tutorials/05-enterprise.md)

Lo que se comprobó al escribir esta página: en una instalación limpia, sin clave, en modo offline, las
pantallas Community y cada respuesta de `curl` citada abajo que dice `Community`, `402` o `422`. En
otra instalación iniciada con una clave de demostración para un licenciatario inventado (Example Ltd),
las imágenes de *Con una clave Enterprise*. Esa clave de demostración no te sirve. Mientras los
mantenedores no publiquen sus claves en una versión (el llavero del proveedor,
[licence-keys.md](../../licence-keys.md)), la versión rechaza toda clave y funciona como Community. Lo que no se
comprobó: los dos proveedores de identidad, y un acceso por uno de ellos. Los pasos de los proveedores
salen del código del plugin y de la documentación de cada uno, y las consolas cambian de nombre de
vez en cuando. Si tu pantalla es distinta, sigue la documentación actual del proveedor y conserva los
valores de esta página. Las imágenes con *clave Enterprise* muestran una instalación con licencia. Las demás muestran el estado Community, tal como es.

La referencia de todo esto es [enterprise.md](../../enterprise.md), en inglés (hay una versión en
[portugués](../../pt-BR/enterprise.md)). Esta página es el paso a paso.

## Lo que tendrás al final

- Una clave instalada, y la pantalla de licencia mostrando la edición Enterprise y sus funciones.
- Un botón en la pantalla de acceso de Studio que entra con la cuenta de tu empresa.
- Un rol personalizado que diste a una persona.
- Un archivo CSV del registro de auditoría.
- Una idea clara de qué se detiene, y qué sigue funcionando, cuando la clave vence.

## Antes de empezar

- AgentPress en marcha y accesible para las personas que van a entrar. El [Tutorial 1](01-first-run.md)
  da uno local; para el SSO necesitas una dirección HTTPS pública
  ([Tutorial 4](../../tutorials/04-deploy-docker.md), en inglés, y [deployment.md](../../deployment.md)).
  Node `^22.19` o `>=24`, pnpm 12 y Postgres con pgvector, como en el Tutorial 1.
- Una clave Enterprise: un texto que empieza con `apl2.`. El precio se negocia con cada cliente. Para
  pedirla, abre un issue en GitHub con el título "enterprise", sin datos privados, como dice
  [SUPPORT.md](../../../SUPPORT.md). Un mantenedor responde y lleva la conversación a un canal privado.
- Un administrador de Studio (administrador de la plataforma). Todos los comandos de abajo usan un token:

  ```bash
  BASE=http://127.0.0.1:8787
  TOKEN=$(curl -s -X POST $BASE/press/v1/auth/login -H 'content-type: application/json' \
    -d '{"email":"admin@example.com","password":"change-me-please-1"}' \
    | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).token')
  ```

  Usa tu dirección, correo y contraseña. `echo ${#TOKEN}` imprime un número mayor que cero cuando
  funcionó. Nunca pegues un token o una clave en un issue, un chat o un commit.
- Solo para el SSO, dos variables en el entorno del servidor (`.env`, o el archivo de compose):
  `PRESS_PUBLIC_URL`, la dirección HTTPS que usa la gente, sin ruta al final, por ejemplo
  `https://press.example.com`; y `PRESS_SECRET`, un valor aleatorio largo, el mismo en todas las
  réplicas. Genera uno con `node -pe 'require("crypto").randomBytes(32).toString("hex")'`. Reinicia
  después de definirlas. Sin definir, `PRESS_PUBLIC_URL` vale `http://127.0.0.1:<puerto>`, que solo
  funciona en tu propia computadora, y `PRESS_SECRET` es aleatorio en cada inicio, así que un acceso no
  sobrevive a un reinicio.
- Solo para el SSO, las personas que van a entrar ya deben existir en Studio, en *Usuarios*, con el
  mismo correo que el proveedor tiene para ellas.

## 1. Mira la edición que tienes ahora

```bash
curl -s $BASE/press/api/global/license -H "Authorization: Bearer $TOKEN"
```

Sin clave imprime, en una línea:

```text
{"edition":"community","label":"Community","licensee":null,"expires":null,"grace":false,"problem":null,"features":[],"limits":{"projects":3,"agents":10},"usage":{"projects":3,"agents":9}}
```

`usage` es el tuyo y será distinto. En Studio, abre *Configuración de la red → Licencia y edición*:

![Licencia y edición sin clave](../../images/studio/es/global-license.webp)

Con una clave Enterprise:

![Licencia y edición con una clave Enterprise](../../images/studio/es/global-license-ee.webp)

La primera tarjeta tiene la edición, el uso de proyectos y agentes frente a los límites, y cada función
como *incluida* o *no incluida*. El cuadro de la clave está debajo. Las otras tarjetas de esta pantalla
no forman parte de este tutorial. En esta imagen la instalación tiene 3
de 3 proyectos, por eso la visión general también muestra un aviso de límite.

## 2. Instalar la clave

Elige una forma.

**En Studio.** Pega la clave completa, que empieza con `apl2.`, en *Clave de licencia* y haz clic en
**Guardar clave**. Vale al instante y queda guardada en la base, así que todas las réplicas la ven.

**En el entorno.** Pon la clave en `.env`, o en el `environment` del servicio de la app:

```text
PRESS_LICENSE_KEY=apl2.<el resto de tu clave>
```

Luego reinicia el servidor. Una clave en `PRESS_LICENSE_KEY` vale más que una guardada en Studio.
**Quitar clave**, en Studio, quita solo la guardada.

Lo mismo por la API:

```bash
curl -s -X PUT $BASE/press/api/global/license -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d "{\"key\":\"$KEY\"}"
```

`KEY` es una variable del shell con tu clave. Ninguna respuesta devuelve la clave.

## 3. Comprueba que funcionó

```bash
curl -s $BASE/press/api/global/license -H "Authorization: Bearer $TOKEN"
```

Debes ver `"edition":"enterprise"`, tu nombre en `licensee`, la fecha de fin en `expires`,
`"problem":null` y `features` con las funciones de la clave. En Studio, el título de la primera tarjeta
dice *Enterprise* y cada función de tu clave muestra *incluida*.

Una clave rechazada responde `422` con el motivo. En una instalación hecha sin clave del proveedor, o
mientras los mantenedores no publicaron la suya:

```text
{"error":"esta instalação não tem chave pública para verificar licenças"}
```

Otros motivos: `assinatura da licença inválida` (el texto se cortó o se cambió: pégalo de nuevo,
completo) y `licença vencida em <fecha>` (la clave venció hace más de 14 días: pide una nueva). No se
guarda nada cuando la clave se rechaza.

## 4. Configurar el inicio de sesión único

El SSO pone un botón en la pantalla de acceso de Studio. La persona entra en el proveedor de
identidad, vuelve, y Studio se abre. Reglas que conviene saber antes:

- Solo entra quien ya está en *Usuarios*. El SSO prueba quién es la persona. No crea usuarios y no da
  roles. Quien tiene un correo que no está en *Usuarios* ve
  `este e-mail não tem acesso ao Studio; peça a um administrador para adicionar você`.
- El acceso con contraseña sigue disponible. El SSO no lo apaga.
- El plugin solo acepta el token de identidad cuando la firma (RS256 o ES256), el emisor, la audiencia,
  la vigencia y el nonce son correctos y el proveedor marca el correo como verificado.
- El botón aparece cuando la clave tiene `sso`, el plugin no está bloqueado y `issuer`, `client_id` y
  `client_secret` están guardados. El estado del plugin puede quedar en *Disponible*.

Son dos cosas: crear una aplicación en el proveedor y pegar sus valores en Studio. El URI de
redirección es el mismo para todo proveedor:

```text
<PRESS_PUBLIC_URL>/press/sso/callback
```

Para `PRESS_PUBLIC_URL=https://press.example.com` es `https://press.example.com/press/sso/callback`.
Debe ser idéntico, sin barra al final. El plugin pide los alcances `openid email profile`.

### 4.1 Google Workspace

1. Abre la consola de Google Cloud y elige o crea un proyecto para esto.
2. Abre *APIs y servicios → Pantalla de consentimiento de OAuth* (*Google Auth platform*, en las
   consolas más nuevas). Elige el tipo de usuario **Interno**, para que solo entren cuentas de tu
   Workspace. Completa el nombre de la app y tu correo de soporte. Confirma que los alcances `openid`,
   `email` y `profile` estén permitidos.
3. Abre *Credenciales → Crear credenciales → ID de cliente de OAuth*. Elige el tipo **Aplicación web**.
4. En *URI de redireccionamiento autorizados* agrega `https://press.example.com/press/sso/callback`,
   con tu dirección.
5. Crea. Copia el **ID de cliente** y el **Secreto del cliente**.
6. El emisor es `https://accounts.google.com`.

En Studio, abre *Configuración de la red → Plugins*, busca *SSO (OpenID Connect)* y abre su sección
*Configuración de la red*. Está al final de la lista. Complétala:

![La tarjeta del plugin de SSO, con la etiqueta Enterprise](../../images/studio/es/global-plugins-sso.webp)

Con una clave Enterprise:

![La tarjeta del plugin de SSO con los ajustes guardados (clave Enterprise)](../../images/studio/es/global-plugins-sso-ee.webp)

| Campo | Valor para Google |
|---|---|
| Emissor (issuer) | `https://accounts.google.com` |
| Client ID | el ID de cliente del paso 5 |
| Client secret | el secreto del paso 5. Se guarda como secreto y nunca se muestra de nuevo |
| Texto do botão | por ejemplo `Google Workspace`. El valor por defecto es `SSO da empresa` |
| Domínios de e-mail permitidos | tu dominio, por ejemplo `example.com`. Vacío acepta cualquier dominio que el proveedor garantice |

Haz clic en **Guardar**. Google envía `email_verified`, así que no hace falta nada más de su lado.

### 4.2 Microsoft Entra ID

1. Abre el centro de administración de Microsoft Entra, *Identidad → Aplicaciones → Registros de
   aplicaciones → Nuevo registro*.
2. Ponle un nombre. En *Tipos de cuenta compatibles* elige **Solo cuentas de este directorio
   organizativo** (un solo inquilino). En *URI de redirección* elige la plataforma **Web** e ingresa
   `https://press.example.com/press/sso/callback`. Registra.
3. En la página *Información general* copia el **ID de aplicación (cliente)** y el **ID de directorio
   (inquilino)**.
4. Abre *Certificados y secretos → Nuevo secreto de cliente*. Copia el **Valor** del secreto al
   instante: Entra lo muestra una sola vez. No copies el *ID del secreto*.
5. Abre *Configuración de token → Agregar notificación opcional*. Elige el tipo de token **ID** y marca
   `email` y `xms_edov`. Guarda. Si Entra pide agregar el permiso de Microsoft Graph para `email`,
   acéptalo. Entra no envía la notificación `email_verified`. El plugin acepta `xms_edov: true` en su
   lugar, así que sin este paso todo acceso falla con `o e-mail não foi verificado pelo provedor`.
6. El emisor es el de tu inquilino:

   ```text
   https://login.microsoftonline.com/<ID de directorio (inquilino)>/v2.0
   ```

   Los emisores multiinquilino (`common`, `organizations`) no se aceptan: el `iss` del token no
   coincidiría con el de la configuración.

En Studio, completa la misma tarjeta:

| Campo | Valor para Entra |
|---|---|
| Emissor (issuer) | el emisor del inquilino, del paso 6 |
| Client ID | el ID de aplicación (cliente) |
| Client secret | el Valor del secreto, del paso 4 |
| Texto do botão | por ejemplo `Microsoft` |
| Domínios de e-mail permitidos | tu dominio, opcional |

Haz clic en **Guardar**.

### 4.3 Probar

1. Confirma que la persona existe en *Usuarios* con el mismo correo que tiene el proveedor.
2. Abre la dirección de Studio en una ventana privada. Un segundo botón debajo de **Iniciar sesión**
   lleva tu texto:

   ```bash
   curl -s $BASE/press/v1/auth/sso
   ```

   imprime `{"methods":[{"id":"sso_oidc","label":"Google Workspace"}]}` con tu texto. Sin la clave, o
   con configuración faltante, imprime `{"methods":[]}` y no aparece ningún botón.
3. Haz clic en el botón. La primera vez, el proveedor pide consentimiento. Vuelves a Studio, ya dentro.
   Termina en el mismo navegador donde empezaste: el inicio queda atado a él.
4. En *Auditoría*, la fila `auth.login` muestra `"method":"sso"`. Una persona rechazada aparece como
   `auth.sso_refused`.

### 4.4 Otro proveedor

Okta, Keycloak y Auth0 siguen la misma forma: crea una aplicación web con el flujo de código de
autorización, pon el URI de redirección de arriba, copia el client ID y el secreto y usa el emisor que
el proveedor publica. El emisor debe ser igual al `iss` de sus tokens, y
`<emisor>/.well-known/openid-configuration` debe responder. El correo debe venir con
`email_verified: true`.

### Si el acceso falla

| Lo que ves | Causa y solución |
|---|---|
| Ningún botón | Ejecuta el `curl` del 4.3. Vacío: la clave no tiene `sso`, el plugin está *Bloqueado* o falta una configuración (`issuer` debe empezar con `https://`). |
| `PRESS_PUBLIC_URL não está definido` (409) | `PRESS_PUBLIC_URL` está definido con valor vacío. Dale la dirección HTTPS, o quita la línea, y reinicia. |
| El proveedor redirige a `http://127.0.0.1:8787/press/sso/callback` | `PRESS_PUBLIC_URL` no está definido, así que valió el valor por defecto. Defínelo y reinicia. |
| Una página de error en el proveedor sobre el URI de redirección | La dirección registrada difiere de `<PRESS_PUBLIC_URL>/press/sso/callback`. Revisa esquema, host, puerto y barra. |
| `o emissor do provedor não confere com o configurado` | El `issuer` de la configuración difiere del documento de descubrimiento del proveedor. Cópialo de `<emisor>/.well-known/openid-configuration`. En Entra, usa el emisor del inquilino con `/v2.0`. |
| `o e-mail não foi verificado pelo provedor` | El proveedor no marcó el correo como verificado. En Entra, agrega las notificaciones opcionales del paso 5. |
| `o token não é para este aplicativo` | El `client_id` no es el de la aplicación que emitió el token. |
| `o provedor de login recusou a entrada: ...` | El proveedor rechazó el código. El texto tras los dos puntos es su motivo, por ejemplo un client secret equivocado. |
| `este e-mail não tem acesso ao Studio; peça a um administrador para adicionar você` | Agrega primero a la persona en *Usuarios*, con el mismo correo. |
| `Termine a entrada no mesmo navegador em que começou.` | El regreso llegó a otro navegador o perfil. Empieza de nuevo donde vas a terminar. |
| `A entrada demorou demais. Tente de novo.` | Un acceso dura 10 minutos. Empieza de nuevo. |
| `Link de entrada inválido. Tente entrar de novo.` | Las réplicas tienen valores distintos de `PRESS_SECRET`, o el enlace se cambió. Usa el mismo valor en todas. |

## 5. Crear un rol personalizado

Los roles que ya vienen no cambian. Un rol personalizado tiene un identificador (`[a-z]`, luego
letras, números o `_`, de 2 a 40 caracteres), un nombre, un alcance y una lista de permisos de la lista
de la plataforma. El alcance *Cliente* (`tenant`) vale dentro de un cliente. El alcance *Red*
(`global`) vale en todos los clientes.

En Studio, abre *Configuración de la red → Roles*. Los roles que ya vienen y sus permisos están
listados. Sin la función, la pantalla es solo de lectura, como aquí:

![La pantalla Roles sin la función Enterprise](../../images/studio/es/global-roles.webp)

Con una clave Enterprise:

![La pantalla Roles con un rol personalizado en edición (clave Enterprise)](../../images/studio/es/global-roles-ee.webp)

Con la función:

1. Haz clic en **Añadir rol**.
2. Completa *Identificador* (por ejemplo `support_lead`), *Nombre* (por ejemplo `Líder de suporte`) y
   *Dónde vale* (*Cliente*).
3. Marca los permisos, por ejemplo `tenant.read`, `inbox.read`, `inbox.reply`, `leads.read` y
   `audit.read`.
4. Haz clic en **Guardar roles**. El aviso dice `Roles guardados.`

Lo mismo por la API. La lista que envías reemplaza la lista completa:

```bash
curl -s -X PUT $BASE/press/api/global/roles -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' \
  -d '{"custom":[{"id":"support_lead","label":"Líder de suporte","scope":"tenant","grants":["tenant.read","inbox.read","inbox.reply","leads.read","audit.read"]}]}'
```

Luego da el rol: para un rol `tenant`, abre el cliente, pestaña *Personas*, y elige el rol en la lista
al invitar a alguien; para un rol `global`, usa *Usuarios*, campo *Rol global*.

Comprueba que funcionó:

```bash
curl -s $BASE/press/api/global/roles -H "Authorization: Bearer $TOKEN" \
  | node -pe 'const r = JSON.parse(require("fs").readFileSync(0,"utf8")); JSON.stringify({ editable: r.editable, custom: r.custom.map(c => c.id) })'
```

Esperado con la función: `{"editable":true,"custom":["support_lead"]}`. En Community imprime
`{"editable":false,"custom":[]}`, y el `PUT` responde `402`:

```text
{"error":"recurso da edição Enterprise (custom_roles); instale uma chave em Configuração da rede → Licença e edição"}
```

Lo que la plataforma rechaza, con `400`, `403` o `409`: un id inválido o que un rol que ya viene usa
(`id reservado por um papel da plataforma`); el permiso `*`; un rol `tenant` con un permiso que un rol
de cliente nunca puede tener, como `tenant.delete` o `tenant.*`; quitar un rol que alguien aún tiene
(la respuesta nombra a las personas: muévelas antes); y dar un rol con permisos que tú mismo no tienes.
Los mensajes dicen el campo.

## 6. Exportar el registro de auditoría

Studio tiene dos pantallas con el registro: *Configuración de la red → Auditoría*, de toda la
plataforma, y la pestaña *Auditoría* de cada cliente. Cada una tiene **Exportar CSV** y **Exportar
JSONL**.

![La pantalla de auditoría con los botones de exportar, tras un clic sin la función](../../images/studio/es/global-audit-export.webp)

Con una clave Enterprise:

![El registro de auditoría tras una exportación CSV, con la entrada audit.export (clave Enterprise)](../../images/studio/es/global-audit-ee.webp)

En la imagen la instalación no tiene clave. El clic muestra un aviso y no descarga nada. Con la
función, el navegador guarda `auditoria.csv` o `auditoria.jsonl`. La pestaña del propio cliente:

![La pestaña de auditoría de un cliente](../../images/studio/es/tenant-audit.webp)

Para un script, usa la API con el token en un encabezado, nunca en la dirección:

```bash
# Toda la plataforma, un mes, en CSV
curl -s "$BASE/press/api/global/audit/export?format=csv&from=2027-01-01&to=2027-02-01" \
  -H "Authorization: Bearer $TOKEN" -o audit-2027-01.csv

# Un cliente, en líneas JSON. TENANT_ID es el id de GET /press/api/tenants
curl -s "$BASE/press/api/tenants/$TENANT_ID/audit/export?format=jsonl" \
  -H "Authorization: Bearer $TOKEN" -o audit-client.jsonl

# ¿La cadena de hashes se mantuvo? Imprime el encabezado de una exportación global
curl -s -D - -o /dev/null "$BASE/press/api/global/audit/export?format=jsonl" \
  -H "Authorization: Bearer $TOKEN" | grep -i x-audit-chain
```

Comprueba que funcionó: `head -3 audit-2027-01.csv` imprime el encabezado
`seq,at,actor,tenant_id,action,detail,prev_hash,hash` y luego las filas, de la más antigua a la más
nueva. El último comando imprime `x-audit-chain: ok`, o `x-audit-chain: broken:seq N` en la primera fila
donde la cadena falla.

En Community la respuesta es `402`, nombrando `audit_export`:

```text
{"error":"recurso da edição Enterprise (audit_export); instale uma chave em Configuração da rede → Licença e edição"}
```

Límites: como máximo 100 000 filas por llamada, así que acota `from` y `to` para obtener más, por
partes. `format` es `csv` o `jsonl` (por defecto `jsonl`); otro valor responde `400`. Una fecha sola en
`to` incluye el día completo. Cada exportación se registra como `audit.export`. En el CSV, una celda
que empieza con `=`, `+`, `-` o `@` se modifica para que una hoja de cálculo no la ejecute. La cadena
no tiene clave: muestra una fila editada a mano, pero quien puede escribir en la base puede rehacerla.
Guarda los archivos donde esa persona no escriba ([security.md](../../security.md), en inglés).

## 7. Cuando la clave vence

Una clave tiene fecha de fin (`expires` en la pantalla de licencia). Nada llama a un servidor: la
plataforma comprueba la fecha sola y relee la clave cada minuto.

- **Desde la fecha de fin, por 14 días** la clave sigue valiendo. La pantalla de licencia muestra
  *en período de gracia* junto a la fecha, y `"grace":true` en la API. Renueva en ese tiempo.
- **Pasados 14 días** la instalación corre como Community. El motivo está en `problem`, por ejemplo
  `licença vencida em 2027-12-31`, y en el log.
- **No se borra ni se apaga nada.** Clientes, agentes y conversaciones se quedan. Si pasas los límites
  de Community (3 proyectos, 10 agentes), no se quita nada: solo no puedes agregar más hasta quedar
  por debajo.
- **El SSO se detiene.** El botón desaparece de la pantalla de acceso. El acceso con contraseña sigue,
  así que asegura que al menos un administrador tenga contraseña antes de que la clave venza.
- **Los roles personalizados ya guardados siguen valiendo.** Solo no puedes editarlos más (el `PUT`
  responde 402).
- **La exportación de la auditoría se detiene** (402). El registro se sigue escribiendo y se ve en
  Studio.
- **Una clave no se revoca antes de su fecha de fin.** No hay servidor de licencias, por eso las
  claves son de plazo corto.

Para renovar, instala la clave nueva como en el paso 2. Las funciones vuelven al instante. Una clave
guardada en Studio no pide reinicio. Una clave en `PRESS_LICENSE_KEY` sí.

## Si algo sale mal

| Síntoma | Causa y solución |
|---|---|
| `esta instalação não tem chave pública para verificar licenças` | Esta versión no tiene claves del proveedor (un fork, o una versión anterior a que los mantenedores publiquen las suyas), así que rechaza toda clave. Una versión que traiga el llavero del proveedor acepta la tuya. |
| `assinatura da licença inválida` | El texto de la clave está mal: pégalo de nuevo, completo, sin espacios ni saltos de línea de más. |
| La pantalla de licencia sigue diciendo Community tras poner la clave en `.env` | El servidor no se reinició, o `PRESS_LICENSE_KEY` no está en el entorno del proceso. En Docker, comprueba que `docker compose exec app printenv PRESS_LICENSE_KEY` imprima algo. |
| `402` con `recurso da edição Enterprise (...)` | La clave no tiene esa función, o no hay clave. El paso 3 lista las funciones. |
| `403` con `sem permissão: users.global.manage` | El token es de alguien sin ese permiso. Usa un administrador de la plataforma. |
| `401` con `token ausente ou inválido` | `TOKEN` está vacío o venció. Ejecuta el comando de acceso de nuevo. |
| Problemas de SSO | Mira la tabla del paso 4. |

## Lo que aprendiste

- Una clave no cambia el código. Activa `sso`, `custom_roles` y `audit_export` y quita los límites.
- El SSO pide una dirección HTTPS pública, el mismo `PRESS_SECRET` en todas partes y personas ya en
  *Usuarios*.
- Google Workspace usa el emisor `https://accounts.google.com`. Entra usa el emisor del inquilino y las
  notificaciones opcionales `email` y `xms_edov`.
- Roles y exportaciones funcionan desde Studio y desde la API. Sin la función, responden 402.
- Una clave que vence da 14 días de gracia y luego pasa a Community. No se borra nada.

## Siguientes pasos

- [enterprise.md](../../enterprise.md): la referencia, el contrato de soporte y los límites (en inglés)
- [editions.md](../../editions.md): el formato de la clave y los límites (en inglés)
- [Studio, pantalla por pantalla](../studio-guide.md): cada pantalla, con imágenes
