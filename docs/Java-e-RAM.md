# Java e RAM no Lunar SMP

## Por que este Java?

O jogo da temporada usa **Minecraft 1.20.1 + Forge 47.4.28**. Para essa geração, o [Forge recomenda Eclipse Temurin e Java 17 de 64 bits](https://docs.minecraftforge.net/en/1.20.1/gettingstarted/). **Temurin é o OpenJDK distribuído pelo Eclipse Adoptium**, não um concorrente dele. No Windows x64 o Lunar escolhe a VM HotSpot. Para jogar não é necessário baixar o kit de desenvolvimento completo (JDK).

| Windows x64, HotSpot 17.0.21.1+2 | ZIP do fornecedor |
| --- | ---: |
| Temurin JRE, usado pelo launcher | 43.874.958 bytes (41,84 MiB) |
| Temurin JDK da mesma versão | 191.150.540 bytes (182,30 MiB) |

Os números são dos [binários oficiais do mesmo release](https://github.com/adoptium/temurin17-binaries/releases/tag/jdk-17.0.21.1%2B2). A economia de **77% é no download**, não na RAM do jogo nem no tempo de carregamento. O [OpenJ9 publica bons resultados de memória](https://eclipse.dev/openj9/performance/benchmark17/daytrader8_java17.html), mas o teste é DayTrader/Open Liberty: não é este modpack. A escolha prioriza tamanho de distribuição e compatibilidade com Forge. Não foi medido FPS em jogo.

## O que acontece ao clicar em Jogar

No Windows x64, uma escolha manual válida em **Configurações → Jogo** tem prioridade. No modo automático o Lunar procura primeiro a sua cópia privada verificada, depois uma instalação compatível do Temurin no diretório padrão do Adoptium. Se não encontrar, baixa o ZIP oficial, confere tamanho e SHA-256, verifica os arquivos extraídos e usa o Java na pasta privada do launcher. Não instala globalmente, não precisa de administrador e não muda o Java dos outros programas. A primeira transferência requer internet. Um Java escolhido manualmente mas inválido gera erro; use **Usar automático** para voltar ao padrão.

O runtime gerenciado é fixado a um release; uma troca de versão requer atualizar e verificar seus hashes no launcher. Não há download do Temurin a cada partida se já houver uma cópia válida. Versões externas do Minecraft continuam seguindo seus próprios requisitos de Java.

## GraalVM 17 opcional (Windows x64)

Em **Configurações → Jogo → Distribuição do Java 17**, escolha **GraalVM 17** depois de fechar o Minecraft. O launcher baixa o **Liberica NIK Core da BellSoft**, baseado em GraalVM Community, e verifica o ZIP e a instalação antes de confirmar a troca. Na versão 3.6.2, o pacote é o [23.0.14.1+1 para Java 17.0.21.1+6](https://github.com/bell-sw/LibericaNIK/releases/tag/23.0.14.1%2B1-17.0.21.1%2B6) e o ZIP tem cerca de **266 MiB**. O download vem do fornecedor, não do servidor do modpack. [Notas da BellSoft](https://docs.bell-sw.com/liberica-nik/23.0.14.1b1-17.0.21.1b6/general/release-notes/) · [Termos do fornecedor](https://bell-sw.com/liberica_nik_eula/).

O jogo usa a JVM com o **compilador JIT Graal**, não o utilitário de compilação Native Image. Não são necessárias flags extras para ativá-lo nessa distribuição. O Temurin continua disponível e é o padrão em instalações novas. Voltar ao Temurin não desinstala o GraalVM: ao selecionar GraalVM novamente, um cache íntegro é reutilizado. Se o primeiro download falhar, a escolha anterior continua ativa. Nenhuma opção altera o Java global, o pack, a conta ou a RAM.

**Comparação de FPS:** rode cada Java no mesmo mundo, no mesmo trajeto e com a mesma RAM, distância de renderização, shaders e limite de FPS. Deixe os chunks carregarem e o jogo aquecer antes de medir. Observe também as quedas de FPS; inicializar o Forge com `--dry-run` verifica a compatibilidade de partida, não o desempenho dentro do mundo.

## RAM do jogo

**1 GiB = 1024 MiB.** No campo em MiB, milhares inteiros funcionam como atalhos: `10000` significa que você quer 10 GiB e é salvo como `10240`. Um valor já exato, como `8192`, não muda. Os outros valores válidos são arredondados ao GiB inteiro mais próximo, respeitando o teto disponível no computador. A prévia mostra o resultado sem interromper a digitação. Clique em **Salvar RAM** ou pressione **Enter** para persistir.
