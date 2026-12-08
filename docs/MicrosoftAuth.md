# Contas do Lunar SMP

## Usar uma conta Lunar em outro PC

Em **Conta Lunar**, cadastre um nick de 3–16 letras ASCII, números ou sublinhados e uma senha própria de 10–128 caracteres. O cadastro é único no domínio cyraxvlr.xyz: uma variação de maiúsculas não cria outra conta. O primeiro cadastro fixa a grafia original e o UUID do perfil. Depois, use **Entrar** em qualquer computador com a mesma senha e o launcher 3.6.0 ou posterior. Cadastro e entrada precisam de internet. Não use sua senha Microsoft.

O launcher só envia o nick e a senha à API de contas por HTTPS, ao cadastrar ou entrar. O site mantém um verificador scrypt com sal individual em dados privados; não armazena a senha em texto puro. A senha não é enviada ao Minecraft. A sessão do launcher não é um token Microsoft e não é restaurada só pelo nome.

**Se você usava a 3.5.10 ou anterior:** os dados/senhas do seu PC não foram importados. Cadastre o nick no site pelo launcher antes de distribuí-lo. Ter usado um nick localmente não comprova que ele pertence a você em outros PCs. Nunca envie sua senha pelo chat. Não há recuperação pública baseada apenas no nick.

A reserva de nome vale para o cadastro e login das contas Lunar. Não mudamos o modpack nem a autenticação do servidor Minecraft, e versões antigas e outros launchers não consultam este cadastro. Entrar na conta em outro PC não transfere mundos, mods nem configurações locais.

## Conta Microsoft

Escolha **Entrar com Microsoft** para usar a janela oficial da Microsoft. O fluxo de licença e de sessão do Minecraft continua separado; a API do site nunca recebe senhas Microsoft nem tokens de Xbox/Minecraft.

## Lembrar deste computador (3.6.3 ou posterior)

Marque **Lembrar de mim neste computador** antes de entrar com a conta Lunar ou Microsoft. A opção começa desmarcada. Depois de um login bem-sucedido, o launcher pode lembrar uma conta por vez, por até 30 dias. Ao reabrir, ele verifica a sessão pela internet e entra no menu se ela for válida. Uma sessão expirada ou revogada pede novo login. Sem conexão, o histórico de apelidos não libera a entrada.

Com a opção marcada, o launcher guarda uma credencial de sessão criptografada com a proteção da conta do Windows, não a senha. Para a conta Lunar, o site pode revogar a sessão de cada computador separadamente; para Microsoft, o launcher usa o mecanismo oficial de renovação e verifica o perfil e a licença novamente. Use **Sair** para esquecer o acesso neste PC. Em computadores compartilhados, deixe a opção desmarcada.

## Iniciar o jogo

- **Jogar** usa o Minecraft 1.20.1 e Forge 47.4.28 da temporada. Para a primeira instalação remota, conecte-se à internet. A conta Lunar precisa de conexão com o site para iniciar uma nova sessão.
- **Configurações → Jogo → Jogar versão instalada…** inicia outra instalação completa que use o formato de manifestos do Minecraft Java. Escolha o JSON em versions/<versão>/<versão>.json e, depois, a pasta que contém mods, config e saves dessa instância. Se solicitado, escolha o executável do Java de 64 bits correspondente ao manifesto. O Lunar não baixa outros loaders, não aplica o modpack da temporada a essa pasta e não importa as contas do outro launcher. Esse fluxo lê a instalação que você escolheu e executa seu código e seus mods; use apenas arquivos confiáveis. Formatos exclusivos de launchers que não possuem esses manifestos precisam ser instalados/exportados primeiro.
- **Baixar modpack / Atualizar modpack** fica no menu depois da entrada; não usa a sua senha para baixar os arquivos públicos. Sem internet, é necessário ter os arquivos da temporada íntegros em disco.
