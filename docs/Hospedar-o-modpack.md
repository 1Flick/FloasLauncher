# Hospedar e atualizar o Lunar SMP

Você precisa de **um endereço HTTPS público e estável para o arquivo `canal.json`**. O jogador não precisa de conta no serviço de hospedagem. O gerador só prepara arquivos no seu computador; não publica nada.

## 1. Prepare o ZIP do jogador

Use os **arquivos de cliente** da temporada, não um backup do servidor nem um arquivo que só liste IDs de mods. Ao abrir o ZIP, você deve ver `mods/` na raiz, não uma pasta intermediária. O pack precisa ter pelo menos um `.jar` de mod para Minecraft Java 1.20.1 / Forge 47.4.28. Pode ter também `config/`, `defaultconfigs/`, `resourcepacks/`, `shaderpacks/` e `datapacks/`, conforme as regras do instalador. Arquivos opcionais não admitidos num ZIP simples são omitidos; confira a contagem e os caminhos no índice gerado.

Não envie mundos, contas, senhas, listas de jogadores, logs, backups, o Java nem o próprio Minecraft. Inclua somente mods e recursos que você pode redistribuir. Uma definição de pack exportada por outra plataforma, sem os JARs, não basta.

## 2. Gere a pasta que vai ao host

No Windows, dê dois cliques em **Preparar-hospedagem.cmd**, na raiz do **projeto do launcher**. Escolha o ZIP e informe a versão **do pack**, por exemplo `1.0.0`. Ele cria uma pasta nova **Lunar-Hospedagem-1.0.0**, ao lado do ZIP. O assistente não modifica o ZIP original e recusa sobrescrever uma pasta existente. Só o administrador, não o jogador, precisa do Node.js e das dependências do projeto (em uma cópia nova da fonte, use Node.js 24 e rode `npm ci`).

Alternativa pelo terminal, na pasta do projeto:

```powershell
npm.cmd run publicar -- "D:\Packs\Lunar-T3.zip" 1.0.0 "D:\Packs\Lunar-Hospedagem-1.0.0"
```

**A saída tem dois tipos de arquivo:**

- **`*.bin`**: os conteúdos dos mods/configurações, identificados pelo SHA-256. Não renomeie. O launcher recoloca cada um no caminho e com a extensão corretos no PC do jogador.
- **`canal.json`**: a versão, os nomes reais, tamanhos, hashes e links relativos. Não edite os hashes manualmente.

## 3. Envie para um host (exemplo: Cloudflare R2)

1. No painel da Cloudflare, abra **R2 Object Storage**, crie um bucket exclusivo para arquivos públicos do pack e entre nele. Confira as condições do serviço antes de ativar.
2. Em **Settings → Custom Domains**, conecte um subdomínio seu para uso pelos jogadores. Para um teste, **Public Development URL** fornece um endereço `r2.dev` com limite de tráfego; não é indicado para produção. [Instruções oficiais de acesso público](https://developers.cloudflare.com/r2/buckets/public-buckets/).
3. Em **Objects → Upload**, selecione os `.bin` da pasta gerada e aguarde terminarem. Depois envie **canal.json** no **mesmo diretório**. Não envie o ZIP original nem a pasta inteira como outro ZIP. [Instruções oficiais de upload](https://developers.cloudflare.com/r2/objects/upload-objects/).
4. Teste o endereço público de **canal.json** em janela anônima: ele deve mostrar ou baixar o JSON, sem login e sem abrir uma página de compartilhamento. Abra um dos links `.bin` do índice sob o mesmo diretório: ele também deve baixar sem login. Use o endereço **público de leitura**, não o endereço do painel ou do endpoint S3 privado. Não coloque chaves de acesso no launcher.
5. A edição dos jogadores tem um canal oficial embutido e não mostra seu endereço em Configurações. Não distribua arquivos de configuração ao lado do EXE. Para trocar de host, o mantenedor altera o valor em `app/lunar/distribution.json` e gera um novo executável. Para atualizações na mesma hospedagem, publique o novo índice, sem recompilar o launcher. Se o host tiver cache, revalide o índice a cada publicação; os objetos de conteúdo podem ter cache longo.

## 4. Publique uma atualização sem trocar o link

Altere o pack, refaça o ZIP e gere a próxima versão (por exemplo, **1.0.1**). Na **mesma pasta remota**, envie primeiro os novos `.bin` e substitua **canal.json por último**. Um arquivo igual tem o mesmo nome e não precisa ser reenviado. Não apague objetos usados por uma versão ainda em circulação.

| No launcher | O que acontece |
| --- | --- |
| Ao abrir, com o canal configurado | Consulta o índice; não instala mods nem baixa o ZIP do pack. |
| Ao clicar em Jogar na temporada | Confere o Java 17 de 64 bits e, se necessário, oferece instalar ou escolher um Java local. Depois consulta o índice de novo e confere os arquivos da instância. No canal por arquivos, baixa só o conteúdo necessário. Se o pack estiver íntegro, segue para o Minecraft/Forge sem baixar mods novamente. |
| Jogar com conta local | Usa o nickname e UUID local. Com internet pode preparar a temporada; sem rede, requer modpack e runtime íntegros neste computador. Um servidor que exige autenticação Microsoft não aceita a conta local. |

A economia de tráfego por arquivo depende do índice de formato 2. O canal público vem integrado ao executável.
