# Distribuição nativa do Lunar SMP

A pasta de jogo é dedicada ao Lunar SMP. O launcher grava seu próprio marcador `lunar-instance.json` e cria `mods/` e `config/` na primeira abertura. Um perfil recém-criado **não** possui um modpack instalado. A instalação bem-sucedida cria `.lunar-smp-managed.json`, com os paths e hashes dos arquivos gerenciados; os jars têm de estar presentes (ativos ou `.disabled`) para o pack estar disponível.

## Publicar

1. Prepare um ZIP **com os próprios arquivos**, por exemplo `mods/nomedomod-1.0.jar`, `config/appleskin-client.toml` e `resourcepacks/Temporada.zip`. Não coloque tudo dentro de uma pasta extra, e publique somente arquivos que você pode redistribuir.
2. Recomendado: inclua na raiz `lunar-pack.json`:
   ```json
   {"format":1,"id":"lunar-smp-t3","minecraft":"1.20.1","loader":"forge-47.4.28","configFiles":["config/meumod/itens.toml"]}
   ```
   Informe em `configFiles` somente caminhos realmente incluídos no ZIP. No formato nativo, qualquer arquivo incompatível interrompe a validação. O launcher também aceita um ZIP de pastas sem manifesto: o Minecraft/Forge de destino é fixo para a T3, e configurações opcionais não suportadas são contadas e ignoradas.
3. Gere o descritor local: `npm run canal -- "Lunar-T3.zip" 3.0.1 "canal.json"`. A ferramenta inspeciona o formato, calcula SHA-256 e cria um novo arquivo (nunca sobrescreve o existente). Hospede os dois arquivos na mesma pasta HTTPS pública. Um descritor contém `version`, `url` relativa ao descritor ou HTTPS, e `sha256`.
4. O jogador recebe apenas o executável. Para mudar de hospedagem, o mantenedor atualiza o canal no código de distribuição e recompila a edição dos jogadores. Não existe campo para trocar o endereço na interface.

**Atualizar**: publique primeiro o novo ZIP, depois a nova revisão do descritor na mesma URL. Use um número de versão maior ao mudar os bytes da publicação. Não é necessário abrir outro aplicativo, importar ZIPs nem escolher perfil. Cada abertura do launcher verifica o canal. Um ZIP igual pode ser reutilizado do cache verificado; sem ETag, Last-Modified ou descritor versionado, o servidor poderá reenviar o ZIP. Falha de conexão ou de integridade não apaga a instalação anterior.

**Sem acesso ao canal:** uma instalação íntegra pode ser verificada localmente quando a rede não está disponível. Uma primeira instalação ou reparo com arquivos ausentes requer o canal público.

## Conteúdo aceito e preservação

- Pelo menos um `mods/*.jar`; recursos opcionais `resourcepacks/*.zip`, `shaderpacks/*.zip`, `datapacks/*.zip`; sem recursos de execução externa.
- Configurações de cliente curadas e configurações adicionais UTF-8 `.toml`, `.json`, `.json5`, `.cfg`, `.properties` em `config/` ou `defaultconfigs/`. No manifesto, liste as adicionais explicitamente (máx. 2.048). Sem dados de contas, senhas, tokens, listas de servidores ou comandos externos. Revisão manual do ZIP pelo publicador continua necessária.
- PNGs de FancyMenu em `config/fancymenu/assets/`; dentro de `config/fancymenu/customization/`, apenas o conteúdo exato do layout da T3 já auditado. Outros layouts podem conter código e não são importados automaticamente.
- Não inclua mundos, saves, logs, opções pessoais, contas, histórico ou marcadores de instalação. Arquivos pessoais/alterados não são sobrescritos. Se um jar em conflito foi modificado, a atualização para antes de substituir. Um jar local idêntico ao do ZIP pode ser registrado sem ser regravado. A desativação por extensão é preservada nas atualizações identificáveis.
- Download: máx. 2 GiB por ZIP; descritor até 128 KiB. Extração: até 16 mil entradas, 8 GiB de conteúdo total, 512 MiB por arquivo, razão de expansão até 1.000:1. Caminhos com travessia, links, pastas raiz estranhas, colisões e destinos de rede privados são recusados.
- Instalações que falham durante a aplicação revertem o que já foi alterado. Depois de uma queda brusca, preserve `.lunar-smp-update/backup/` e `journal.json`: o launcher bloqueia outra instalação até resolver a operação interrompida. Não apague backups para forçar a atualização.
