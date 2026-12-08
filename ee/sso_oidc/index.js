// Studio sign-in with OpenID Connect (Enterprise feature `sso`). The core owns state,
// PKCE and the session; this plugin only talks to the identity provider.
import { definePressPlugin } from '../../packages/core/src/sdk.js'
import { discover, parseDomains, verifyIdToken } from './oidc.js'

const isHttps = u => { try { return new URL(String(u)).protocol === 'https:' } catch { return false } }
const filled = v => typeof v === 'string' && v.trim() !== ''

export default definePressPlugin({
  id: 'sso_oidc',
  name: 'SSO (OpenID Connect)',
  description: 'Entrada no Studio com a conta da empresa (Microsoft Entra, Google Workspace, Okta, Keycloak e outros provedores OpenID Connect). Só entra quem já foi adicionado por um administrador.',
  version: '1.0.0',
  category: 'seguranca',
  feature: 'sso',
  permissions: ['network:*'],
  settings: [
    { key: 'issuer', label: 'Emissor (issuer)', type: 'string', scope: 'global', help: 'Endereço https do provedor, por exemplo https://login.example.com/realms/empresa. O Studio busca /.well-known/openid-configuration nele.' },
    { key: 'client_id', label: 'Client ID', type: 'string', scope: 'global' },
    { key: 'client_secret', label: 'Client secret', type: 'secret', scope: 'global' },
    { key: 'label', label: 'Texto do botão', type: 'string', default: 'SSO da empresa', scope: 'global', help: 'Nome do provedor como a equipe o conhece.' },
    { key: 'allowed_domains', label: 'Domínios de e-mail permitidos', type: 'string', scope: 'global', help: 'Separados por vírgula, por exemplo empresa.com.br, empresa.com. Vazio aceita qualquer domínio.' },
  ],
  signIn: {
    label: s => (filled(s.label) ? s.label.trim().slice(0, 60) : 'SSO da empresa'),
    ready: s => isHttps(s.issuer) && filled(s.client_id) && filled(s.client_secret),

    async authorizeUrl({ settings, fetch: http, redirectUri, state, nonce, codeChallenge }) {
      const meta = await discover(http, settings.issuer)
      const url = new URL(meta.authorization_endpoint)
      const q = { response_type: 'code', scope: 'openid email profile', client_id: settings.client_id, redirect_uri: redirectUri, state, nonce, code_challenge: codeChallenge, code_challenge_method: 'S256' }
      for (const [k, v] of Object.entries(q)) url.searchParams.set(k, v)
      return url.toString()
    },

    async identify({ settings, fetch: http, redirectUri, code, codeVerifier, nonce }) {
      const meta = await discover(http, settings.issuer)
      const res = await http(meta.token_endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: settings.client_id, client_secret: settings.client_secret, code_verifier: codeVerifier }).toString(),
      })
      if (!res.ok) throw new Error(`o provedor recusou o código (${res.status})`)
      const text = await res.text()
      if (text.length > 256 * 1024) throw new Error('resposta grande demais do provedor')
      let body
      try { body = JSON.parse(text) } catch { throw new Error('resposta inválida do provedor') }
      if (typeof body?.id_token !== 'string') throw new Error('o provedor não devolveu id_token')
      const claims = await verifyIdToken({ http, token: body.id_token, jwksUri: meta.jwks_uri, issuer: meta.issuer, clientId: settings.client_id, nonce })
      const email = claims.email.trim().toLowerCase()
      const domains = parseDomains(settings.allowed_domains)
      if (domains.length && !domains.includes(email.split('@').pop())) throw new Error('o domínio deste e-mail não é permitido')
      return { email, name: typeof claims.name === 'string' ? claims.name.slice(0, 200) : undefined, subject: typeof claims.sub === 'string' ? claims.sub : undefined }
    },
  },
})
