# Lunar SMP · Temporada 3

**Launcher independente para Windows x64 — Minecraft Java 1.20.1, Minecraft Forge 47.4.28.** Abra `Lunar-SMP-3.6.3-Windows.exe`. Não precisa instalar nem abrir outro launcher. Forge é o carregador de mods do Minecraft.

## Como usar

1. Na primeira abertura, o Lunar cria sua própria pasta da temporada. Não lê perfis de outros aplicativos nem importa mundos, mods ou contas. Em **Configurações → Jogo** você pode abrir a pasta usada pelo Lunar.
2. O canal oficial da temporada já vem no aplicativo. Ao abrir, o Lunar consulta o índice; em **Jogar**, confere os arquivos e baixa só o que falta. Não há endereço para preencher ou trocar nas Configurações.
3. Na tela de entrada, escolha Microsoft ou **Conta Lunar**. Cadastre o nick e uma senha própria uma vez; depois escolha **Entrar** em qualquer PC com a versão 3.6.0 ou posterior. O site cyraxvlr.xyz exige conexão para cadastrar e entrar. O mesmo nick não pode ser registrado duas vezes, mesmo com outras maiúsculas. Para entrar automaticamente nas próximas aberturas deste computador, marque **Lembrar de mim neste computador** antes de entrar. Use **Sair** para remover a sessão salva. As contas antigas deste computador não são enviadas ao site. A reserva vale no serviço do launcher, não em outros launchers nem diretamente no servidor Minecraft.
4. Em **Configurações → Jogo** ajuste a RAM: por exemplo, digite 10000 e salve para usar 10240 MiB (10 GiB). No Windows x64, o Lunar usa Eclipse Temurin 17 HotSpot; se não encontrar uma cópia compatível, baixa o JRE na primeira partida e o guarda na pasta do launcher. Para comparar o desempenho, escolha **GraalVM 17 · Liberica NIK** nessa mesma tela: ao escolher, o launcher baixa e verifica o runtime antes de confirmar. Você pode voltar ao Temurin sem mudar a RAM ou apagar o GraalVM. Um executável Java 17 escolhido manualmente tem prioridade. [Escolha do Java e limites da comparação](docs/Java-e-RAM.md). Em **Mods**, busque pelo nome, arquivo ou categoria. Cada mod do catálogo tem uma classificação e um motivo; somente arquivos opcionais reconhecidos pelo recibo e pelo SHA-256 podem ser alternados. Desativar mantém o JAR na mesma pasta com a extensão `.jar.disabled`; reativar restaura o nome. Uma nova verificação online ou offline respeita a escolha. Feche o jogo e aguarde as atualizações para alterar os mods.

## Antes de entregar para os jogadores

**Só quer instalar os mods?** Use **Baixar modpack** ou **Atualizar modpack** no Início ou na biblioteca de Mods. Com uma conta Lunar, você pode atualizar os arquivos públicos sem login Microsoft. O primeiro download exige internet; depois, os arquivos íntegros instalados podem ser usados sem conexão. O botão **Jogar** inicia a temporada. Para um modpack diferente já instalado, use **Configurações → Jogo → Jogar versão instalada…**.

Distribua só o executável. O canal oficial é integrado; antigas preferências de endereço e arquivos laterais não mudam o servidor. O login Microsoft é independente do download. [Como usar as contas](docs/MicrosoftAuth.md).

### Publicar o pack

**Recomendado: distribuição por arquivo.** Abra **Preparar-hospedagem.cmd**, escolha o ZIP e informe a versão do pack. Envie os arquivos gerados ao host HTTPS e distribua um único link estável. [Passo a passo com Cloudflare R2 e atualizações](docs/Hospedar-o-modpack.md).

**Alternativa legada: um ZIP inteiro.** Disponibilize um ZIP com os próprios arquivos da temporada autorizados para distribuição: `mods/*.jar`, recursos e configurações que o instalador aceita. Não inclua o jogo, um runtime Java, saves ou contas. Uma lista de IDs de mods não é o modpack. Para declarar a versão, adicione na raiz `lunar-pack.json`: `{"format":1,"id":"lunar-smp-t3","minecraft":"1.20.1","loader":"forge-47.4.28"}`.

Gere o índice com `npm run canal -- "Lunar-T3-1.0.zip" 1.0.0 "canal.json"`. Hospede primeiro o ZIP, depois o JSON com URL e SHA-256. Configure **o link do JSON** para verificar versões sem baixar novamente o pack inteiro. Um ZIP HTTPS direto também é aceito. Uma falha de rede não remove a versão instalada. O Lunar não substitui saves e preserva mudanças locais compatíveis. Modificações do pack são adiadas enquanto o jogo iniciado pelo Lunar estiver aberto.

## Aparência

A tela inicial usa um panorama 360° de ponta a ponta, sem barra lateral. Em **Cenários**, escolha entre Via Láctea, Bosque de pinheiros, Abismo de sculk, Jardim japonês, Gruta de doces e Vale Alpha. Todos vêm no executável e funcionam sem internet. A preferência de movimento reduzido do sistema pausa o giro. [Créditos, licenças e versões das imagens](app/lunar/assets/panoramas/CREDITOS.md).

## Desenvolvimento

Node.js 24: `npm ci`, `npm test`, `npm run test:ui`, `npm start`, `npm run dist:win`. Código de produção em `index.js` e `app/lunar/`. As telas legadas da base histórica não são carregadas no produto distribuído. Este é um launcher independente de comunidade, não um produto oficial da Mojang ou da Microsoft.
