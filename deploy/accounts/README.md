# Serviço de contas Lunar

O site é a autoridade sobre o cadastro do launcher. O primeiro registro de um nickname o reserva sem distinção de maiúsculas e minúsculas. A grafia de criação e o UUID Java correspondente são usados em todos os computadores. **Isso não autentica clientes no servidor Minecraft.**

## Integrar

Copie apenas `lunar-accounts.cjs` para o site Node. Não exige pacote npm. Requisitos: Node 18+ e um volume privado persistente com suporte a hard links no mesmo filesystem.

```js
const {createAccountsHandler} = require('./lunar-accounts.cjs')
const accounts = createAccountsHandler({
    dataDir: path.join(__dirname, 'data', 'lunar-private-accounts')
})
// No início do listener do servidor HTTP, antes de outros routers ou parsers:
if (accounts(req, res)) return
```

O diretório escolhido **não pode ser servido pela web**, nem ficar em uma pasta de arquivos públicos como `data/lunar`. Preserve esse diretório nos deploys e nos backups. Uma segunda instância só pode compartilhar contas se usar o mesmo volume com as mesmas garantias de atomicidade; réplicas independentes de disco não formam um cadastro único.

* `POST /lunar/api/v1/accounts/register` e `POST /lunar/api/v1/accounts/login`: corpo JSON com `username` e `password`, em HTTPS. Sucesso: 201/200 com `{username,uuid}` (grafia canônica). O cadastro não autentica. Não há segredo da Microsoft, token de Minecraft ou cookie do site.
* Só no login, o campo booleano opcional `remember:true` pede uma sessão deste dispositivo; a resposta também traz `sessionToken` (32 bytes aleatórios em base64url) e `expiresAt` (ms Unix). Sem a opção, nenhum token é emitido. O prazo absoluto é 30 dias, sem renovação silenciosa.
* `POST /lunar/api/v1/accounts/session`: sem corpo, com `Authorization: Bearer <sessionToken>`. Devolve `{username,uuid,expiresAt}` apenas se o token e o cadastro ainda forem válidos. `POST /lunar/api/v1/accounts/logout` com o mesmo header revoga apenas esse token (204 idempotente). Não envie tokens em URLs. Respostas não são cacheadas; **não habilite logs de Authorization**.
* Preserve também `sessions-v1` no mesmo volume privado. A busca usa o hash do token; o arquivo não contém o bearer nem a senha. A expiração é testada a cada reabertura, independentemente da limpeza de registros vencidos. O launcher deve proteger o token com o cofre do sistema e apagar a cópia local ao sair.
* `GET /lunar/api/v1/accounts/health`: verifica que o módulo está montado; não lista usuários nem garante espaço livre no volume.
* 400: dados inválidos; 401: login recusado; 409: nickname ocupado; 429: aguardar; 503: serviço ou volume indisponível. Nunca usar uma conta local como fallback nesses casos.

Cada registro privado contém sal aleatório e verificador scrypt, não a senha. A reserva do nickname é publicada sem sobrescrita após a escrita completa. Não há recuperação de senha, renomeação, exclusão ou migração automática de senhas antigas via API. Proteja os backups e não habilite logs de corpos de requisição no proxy.

O serviço limita tentativas globais, por nickname e pelo endereço do socket. Não confia em headers de IP arbitrários. Atrás de um proxy o teto por IP pode ser compartilhado; mantenha a proteção de borda habilitada.

Testes isolados: `node --test deploy/accounts/accounts.test.cjs`. Usam diretórios temporários e HTTP apenas no loopback.
