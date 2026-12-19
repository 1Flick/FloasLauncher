# Instalador do FloasSMP

O site oferece `/downloads/FloasSMP-Setup.exe` para Windows x64 com .NET Framework 4.7.2 ou mais recente. O instalador lê o manifesto assinado em `/downloads/launcher-update.json` e verifica a assinatura Ed25519, o produto, a arquitetura, a versão, o tamanho e o SHA-256. A atualização automática das cópias existentes usa o mesmo canal.

## Publicar uma nova versão do launcher

1. Suba a versão com `npm version patch --no-git-tag-version` ou equivalente. Inclua package.json e package-lock.json na alteração que entra na main.
2. O workflow de Windows testa o código e o pacote. Quando a versão aumenta na main, o trabalho de publicação envia o mesmo executável para o GitHub Releases com a tag correspondente. Um push sem aumento de versão não gera uma release.
3. O site confere a publicação, sincroniza o arquivo e assina o manifesto. O instalador busca a versão assinada no GitHub e usa a cópia do site se o download falhar. O canal existente continua atendendo os clientes antigos. A chave privada permanece no servidor.

Para repetir uma publicação que falhou, use a opção de reexecutar o workflow do push original. Mantenha o instalador no site entre versões.


## Alterar o instalador

Execute `tools\setup-windows\build.ps1` no Windows depois do build normal do launcher. O script verifica o pacote Chaos.NaCl.Standard 1.0.0 e incorpora a biblioteca e a arte ao executável. Publique somente `dist\FloasSMP-Setup.exe` no endereço do instalador. A chave pública corresponde ao arquivo `app/lunar/launcher-update-public.pem`. Uma troca de chave de assinatura exige planejar a migração dos clientes e do instalador.

A instalação fica em `%LOCALAPPDATA%\Programs\FloasSMP Launcher` e os dados do jogo permanecem separados. A desinstalação preserva os perfis e os mundos.
