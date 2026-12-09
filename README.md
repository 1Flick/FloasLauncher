# FloasSMP Launcher

![Nova marca Floas SMP — flor e lua](app/lunar/assets/floas-logo-2026.webp)

**Versão 3.8.8.** Identidade visual oficial atualizada no launcher e no site sem alterar as funcionalidades. O ícone do executável é gerado de `build/icon.png` e a marca completa está em `app/lunar/assets/floas-logo-2026.webp`.

Launcher portátil do FloasSMP para Windows x64. Ao abrir, o launcher consulta o canal do modpack. Ao clicar em **Jogar**, o instalador verifica os arquivos, baixa os necessários e preserva as preferências locais de mods opcionais.

A partir da versão 3.7.5, cada entrada de mod no `canal.json` do site informa se o jogador pode desligá-lo. Quem publica o pack pode mudar essa classificação sem gerar outro executável.

## Atualização automática do launcher

Ao abrir o portátil 3.7.6 para Windows x64, o launcher verifica o manifesto assinado do canal de executáveis. Quando encontra uma versão mais nova, baixa o arquivo, confere o tamanho e o SHA-256 e reabre o portátil atualizado no mesmo caminho. O jogador pode continuar usando o launcher durante a consulta e o download. Se já começou a jogar, fazer login ou instalar o modpack, a troca aguarda o término da operação.

Se a consulta falhar ou a troca não puder ser concluída, a instalação atual continua disponível. Em Configurações, é possível procurar a atualização novamente. Fechar o launcher manualmente não pede a reabertura. A primeira instalação da 3.7.6 por meio da 3.7.3 segue o comportamento da versão antiga e aplica a atualização ao fechar a janela.

## Desenvolvimento e compilação

Use Node.js 24 para instalar as dependências, executar os testes e compilar o portátil.

```sh
npm ci
npm test
npm run test:ui
npm run dist:win
```

O portátil é gerado em `dist/FloasSMP-Launcher-3.8.8-Windows.exe`. O botão de cada mod usa sua classificação no pack, o registro de instalação e o SHA-256 do arquivo no perfil do jogador.

## Como definir os mods opcionais no site

No `canal.json`, localize o JAR em `files`. Mantenha os campos de download `path`, `url`, `size` e `sha256`. Com `"optional": true` e um `modId` estável, o launcher habilita o botão desse mod. Por exemplo, a entrada `mods/fastjei-2.4-all.jar` usa `"optional": true` e `"modId": "fastjei"`. Para um mod obrigatório, como BubbleChat, use `"optional": false`. As entradas antigas sem esses campos também são tratadas como obrigatórias. Você pode fornecer `name` para o nome de exibição, `reason` para a descrição e `clientOnly` para indicar que o mod funciona exclusivamente no cliente.

Ao alterar a classificação de uma versão já publicada, incremente o campo `version` do pack e publique o manifesto atualizado. Na aplicação `floas` da Square Cloud, o arquivo é `public/modpack/canal.json`. Reinicie essa aplicação depois de substituí-lo para servir o novo índice. Uma alteração apenas de classificação reutiliza os arquivos já disponíveis. [Canal do modpack](https://floas-smp.squareweb.app/modpack/canal.json)

Para gerar a lista de um novo ZIP com os JARs do pack, o publicador aceita uma cópia do manifesto atual do site no quarto argumento.

```cmd
npm run publicar -- "FloasSMP.zip" 1.0.4 "saida-1.0.4" "canal-atual.json"
```

Sem o quarto argumento, o publicador procura `canal.json` na pasta que contém a nova pasta de saída. Se encontrar o manifesto, os mods com o mesmo caminho herdam a classificação e os nomes de exibição. Mods novos ou com nome de arquivo diferente começam como obrigatórios. Revise esses itens na lista gerada. Se um JAR opcional mudou de nome ou de versão, marque a nova entrada como opcional e use o mesmo `modId` para preservar a escolha do jogador. Sem um manifesto anterior, todos começam como obrigatórios. Envie os novos arquivos de conteúdo antes de ativar o novo `canal.json` no site.

## Publicação do executável

O canal do executável distribui atualizações do launcher e exige uma assinatura Ed25519 reconhecida pelas versões instaladas. A compilação local e o workflow de CI geram artefatos de teste. [Canal do executável](https://floas-smp.squareweb.app/downloads/launcher-update.json)

O responsável pela publicação pode usar o assinador oficial da equipe. Para uma chave Ed25519 em arquivo PEM local, há também um utilitário que verifica se ela corresponde à chave pública embarcada, calcula o hash do portátil e valida o manifesto assinado com o mesmo código do launcher. Execute a partir da raiz do projeto e use um caminho novo para o arquivo de saída.

```cmd
node tools\assinar-atualizacao.cjs "dist\FloasSMP-Launcher-3.7.6-Windows.exe" "CAMINHO-LOCAL-DA-CHAVE.pem" "dist\launcher-update.json"
```

A chave permanece no ambiente de assinatura. O serviço de distribuição deve ativar o manifesto assinado e os bytes correspondentes do portátil juntos. O nome público do binário é `/downloads/FloasSMP-Launcher.exe`. A versão 3.7.3 consulta essa URL e verifica a assinatura do manifesto, o tamanho e o hash do download antes da troca.
