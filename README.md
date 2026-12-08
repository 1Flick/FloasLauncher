# FloasSMP Launcher

Launcher portátil do FloasSMP para Windows x64. Ao abrir, o launcher consulta o canal do modpack. Ao clicar em **Jogar**, o instalador verifica os arquivos, baixa os necessários e preserva as preferências locais de mods opcionais.

Esta branch parte do repositório original e recupera o código distribuído no executável oficial 3.7.3. Os seis arquivos modificados pelo patch foram conferidos com a pasta de publicação `work-2IMpM4`. A versão 3.7.4 inclui os botões de 13 mods adicionais no perfil do cliente. O BubbleChat continua obrigatório.

## Desenvolvimento e compilação

Com Node.js 24 e as dependências do projeto:

```sh
npm ci
npm test
npm run test:ui
npm run dist:win
```

O portátil é gerado em `dist/FloasSMP-Launcher-3.7.4-Windows.exe`. A verificação do botão usa o catálogo embarcado, o registro de instalação e o SHA-256 do arquivo no perfil do jogador.

## Publicação

O [canal do modpack](https://floas-smp.squareweb.app/modpack/canal.json) distribui os arquivos do jogo. O [canal do executável](https://floas-smp.squareweb.app/downloads/launcher-update.json) distribui atualizações do launcher e exige uma assinatura Ed25519 reconhecida pelas versões instaladas. A compilação local e o workflow de CI geram artefatos de teste.

O responsável pela publicação pode usar o assinador oficial da equipe. Para uma chave Ed25519 em arquivo PEM local, há também um utilitário que verifica se ela corresponde à chave pública embarcada, calcula o hash do portátil e valida o manifesto assinado com o mesmo código do launcher. Execute a partir da raiz do projeto e use um caminho novo para o arquivo de saída:

```cmd
node tools\assinar-atualizacao.cjs "dist\FloasSMP-Launcher-3.7.4-Windows.exe" "CAMINHO-LOCAL-DA-CHAVE.pem" "dist\launcher-update.json"
```

A chave permanece no ambiente de assinatura. O serviço de distribuição deve ativar o manifesto assinado e os bytes correspondentes do portátil juntos. O nome público do binário é `/downloads/FloasSMP-Launcher.exe`. A versão 3.7.3 consulta essa URL e verifica a assinatura do manifesto, o tamanho e o hash do download antes da troca.
