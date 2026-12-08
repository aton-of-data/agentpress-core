# AgentPress Enterprise

O AgentPress Enterprise é a edição paga. O código é o mesmo da edição Community (gratuita). Uma chave
de licença assinada tira os limites de projetos e agentes e liga quatro recursos. Um contrato de
suporte acompanha a chave. O preço é negociado com cada cliente e, com o prazo de resposta, fica no
contrato que você assina.

English: [../enterprise.md](../enterprise.md)

Passo a passo, com imagens: [Tutorial 5: ligar os recursos Enterprise](tutorials/05-enterprise.md).

## O que você recebe

| | Community | Enterprise |
|---|---|---|
| Preço | gratuito, sem chave | negociado com cada cliente |
| Código, plugins, Studio, chat, blueprints, evals | tudo | tudo, o mesmo código |
| Projetos | 3 | definido na chave, em geral sem limite |
| Agentes (todos os projetos juntos) | 10 | definido na chave, em geral sem limite |
| Login único (SSO) com OpenID Connect | não | sim |
| Papéis personalizados | não | sim |
| Exportação da auditoria | não | sim |
| Suporte | issues no GitHub, sem prazo | contrato de suporte |
| Correções de segurança | última versão menor da versão maior atual | também as versões mais antigas que o contrato listar |

Os quatro recursos, em uma frase cada:

- **Login único (SSO).** As pessoas entram no Studio com a conta que já têm no provedor de identidade
  da empresa (Google Workspace, Microsoft Entra ID, Okta, Keycloak, Auth0 ou outro OpenID Connect).
  Só entra quem um administrador já cadastrou no Studio. A entrada por senha continua disponível.
- **Papéis personalizados.** Você cria papéis próprios, a partir das permissões que a plataforma já
  tem, para um projeto ou para a rede toda. A tela se chama "Papéis".
- **Exportação da auditoria.** Baixa o registro de auditoria em CSV ou JSON por linhas, da rede toda
  ou de um projeto, com um período à sua escolha (até 100 000 linhas por pedido). Cada exportação
  também fica registrada.
- **Chat sem a marca da plataforma.** O chat público mostra um link "Feito com AgentPress". Com
  Enterprise, o cliente pode escondê-lo com `theme.hide_branding: true` no blueprint.

Como configurar cada um, passo a passo, está na [página em inglês](../enterprise.md).

## O que o contrato de suporte cobre

- Um canal privado com os mantenedores.
- Níveis de gravidade e o prazo da primeira resposta de cada um, escritos no contrato.
- As versões cobertas e as versões antigas que recebem correção de segurança.
- Ajuda para instalar, configurar e atualizar, incluída ou paga por hora, como o contrato disser.
- A chave de licença, seus limites, seus recursos e a data de término.

Fica de fora, salvo se o contrato disser o contrário: código que você ou terceiros escreveram, o seu
provedor de identidade, rede, banco de dados e provedor de modelos, e hospedagem (o AgentPress não
tem serviço hospedado hoje). A conformidade com a LGPD e outras leis continua sendo de quem opera.

O modelo de contrato é um rascunho em inglês que um advogado precisa revisar:
[../enterprise/support-agreement-template.md](../enterprise/support-agreement-template.md).

## Como contratar

1. Abra uma issue no GitHub com o título "enterprise". Não escreva dados privados: nomes de pessoas,
   contratos ou chaves.
2. Um mantenedor responde e leva a conversa para um canal privado.
3. Vocês combinam limites, recursos, prazo e suporte, e assinam o contrato.
4. Um mantenedor assina a chave. Você a instala com `PRESS_LICENSE_KEY` ou em Studio → Configuração
   da rede → Licença e edição.

## Limites

- **Ainda não há SAML.** O login único é só OpenID Connect.
- **No Microsoft Entra ID**, use o emissor do seu tenant (`https://login.microsoftonline.com/<id-do-tenant>/v2.0`). O emissor multi-tenant `common` não é aceito.
- **Não há criação automática de usuários** nem SCIM. Um administrador cadastra cada pessoa antes.
- **A entrada por senha continua disponível.** Ainda não dá para desligá-la.
- **A chave não é revogada antes do fim.** Ela funciona sem internet e não consulta nenhum servidor
  de licenças.
- **Quando a chave termina**, há 14 dias de tolerância. Depois, a instalação volta a ser Community:
  nada é apagado, mas ela não cresce além dos limites da Community, o botão de SSO some e não se
  edita mais papéis nem se exporta a auditoria. Papéis já salvos continuam valendo.
- **Enquanto a chave do fabricante não estiver definida**, toda chave é recusada e a instalação roda
  como Community.
