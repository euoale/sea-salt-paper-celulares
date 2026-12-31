# Sea Salt & Paper — versão celulares

Jogo de cartas **Sea Salt & Paper** para 2 a 4 pessoas, cada uma no seu dispositivo
(celular Android ou iPhone, iPad etc.), sem instalar nada e sem servidor de partida.

A página é entregue pelo **GitHub Pages** (abre em qualquer dispositivo,
sem precisar de conta). A partida é **peer-to-peer**: **todos os dispositivos
guardam o estado completo da partida** (baralho, mãos e placar) e aplicam as
mesmas ações na mesma ordem, numeradas por sequência. Não há anfitrião:
quem cria a sala é só o primeiro jogador, qualquer um pode começar a partida
e mostrar o convite, e **sair não derruba os outros** — quem fica continua
conectado e jogando. Na tela, cada um só vê a própria mão. Os dispositivos
trocam mensagens **criptografadas nos aparelhos** (AES-GCM, chave que só
existe no convite) por um servidor MQTT público, que só repassa texto
cifrado. Precisa de **internet nos dispositivos**.

> O modo direto por QR Code (mesma rede Wi-Fi), que existia até a versão 8,
> foi **removido na versão 9**: o convite é o único jeito de entrar.

## Como jogar

1. A **tela inicial** (versão 104; cores dos três botões corrigidas na versão 105, escrita branca nos três na versão 106 e ícones de “Como jogar”/“Ver o vídeo” na versão 107) tem o nome editável com o **círculo
   da cor ao lado** (tocar nele abre a fileira das 8 cores embaixo do
   campo; a borda acompanha a cor escolhida) e **três botões do mesmo
   tamanho**, um embaixo do outro: **“Continuar partida salva”**
   (dourado, só quando há partida salva; expande quem está na partida,
   rodada e pontos de cada um, “Continuar esta partida” e “Apagar”),
   **“Criar uma sala”** (verde; já cria e abre a sala) e **“Entrar
   numa sala”** (roxo; expande o campo do código de 3 letras e o
   botão “Ler QR Code” — entrar é só pelo código ou pelo QR Code, versão 127). **Um expande por vez** —
   abrir um recolhe o outro, inclusive a fileira de cores — com
   animação suave. Acima de tudo, o **nome oficial do jogo nas
   letras dobradas da caixa** (versão 158, prévia aprovada),
   grande, e logo abaixo dele o **verso da carta e três
   frentes flutuam de leve e trocam sem parar** (versão 145): uma
   frente sai deslizando pela direita, totalmente visível, e
   outra diferente entra pela esquerda, surgindo da borda,
   enquanto a pessoa estiver na tela inicial. Também só na
   inicial (versão 151), os ícones da **sereia, do tubarão, do
   caranguejo, do barquinho e do peixe espiam de canto** de vez
   em quando — um de cada vez, só um pedaço na borda, meio
   segundo e voltam — e quem fica **20 segundos** na tela vê o
   **caracolzinho atravessando lá embaixo bem devagarzinho**.
   Desde a versão 153, espiadas e caracolzinho só aparecem com o
   **Bônus extra ligado** na tela inicial: desligado, nada
   aparece; desligar no meio faz sumir o que estiver aparecendo
   (o caracolzinho desaparece onde está, no meio do caminho) e
   religar traz de volta — se os 20 segundos já passaram, o
   caracolzinho começa a atravessar ao religar. No sorteio dos
   dois critérios do Bônus extra (versão 154), critério zerado
   pra todo mundo fica fora e outro entra no lugar; empate
   acima de zero continua dando +1 a todos os empatados.
   No **celular**, o jogo é só com a **tela em pé** (versão 155,
   mesmo aviso do Pipoca): deitar mostra “Vire o celular de
   volta” em tela cheia até voltar pro retrato; no **iPad ou
   tablet, deitado pode**. Em **nenhuma tela** (inicial, convite,
   sala ou mesa) arrastar pra cima ou pra baixo move a página
   (versão 159, igual à correção do Pipoca): ela ocupa exatamente
   a área visível do aparelho, sem rolar nem quicar; só rolam por
   dentro os painéis intencionais — Como jogar, janelas, placar,
   resultado, quem já entrou, painel do caranguejo e a mão
   expandida. Com o teclado aberto, a inicial compacta (nome
   menor, cartas e atalhos escondidos) pra continuar cabendo. Uma pessoa abre o
   jogo, escreve o nome e toca em
   **“Criar uma sala”**. Sem o nome preenchido (versão 117), os
   botões **“Criar uma sala”**, **“Entrar”** (código) e **“Ler
   QR Code”** ficam desabilitados, cinza, com o aviso curto
   **“Preencha seu nome para entrar”** embaixo do campo do nome;
   digitar o nome habilita na hora (sem perder o código digitado) e
   apagar desabilita de novo. Vale também na tela do convite
   (só o nome; os nomes predefinidos continuam entrando direto).
   Tocar num botão cinza por falta de nome (versão 129) mostra o
   aviso bem visível e foca o campo do nome, sem executar a ação —
   desde a versão 130 a frase **“Preencha seu nome para entrar”**
   brilha piscando uma vez (pulso dourado de 0,8s) e o campo ganha
   borda dourada junto;
   no ícone da tela do iPhone o nome salvo do Safari não vem junto
   (armazenamento separado), e o botão cinza parecia quebrado.
   O botão **“Entrar”** do código também fica desabilitado, cinza,
   até o código estar completo (versão 128) — 3 letras, ou código
   antigo válido de 5 caracteres; apagar uma letra desabilita de
   novo, e o Enter com código incompleto não busca sala.
2. Na sala aparece primeiro o **código curto da sala** (3 letras, sempre
   só letras — nunca números nem caractere especial; ex.: `KXQ`), com quem
   já entrou logo abaixo. Ao lado do código há uma
   **setinha circular ↻**: qualquer pessoa na sala pode gerar um **código
   novo para a mesma sala** (com confirmação curta) — quem já está dentro
   continua jogando sem cair, o código antigo deixa de valer com aviso de
   que foi trocado, e é o novo que se manda para quem for entrar. Códigos
   antigos de 5 caracteres continuam entrando. O QR Code não aparece de
   cara: só tocando em **“Mostrar QR Code”** (tocando de novo, esconde;
   botão estreito e baixo, contorno perto das letras, versão 128).
   Convite é só código ou QR Code (versão 127) — sem copiar nem enviar
   endereço. É o mesmo convite para todos os jogadores (até 4 no total), e o código é
   o mesmo ao retomar uma partida salva. Vale também no pop-up de convite
   da mesa.
3. Cada jogador digita só o **código** na tela inicial do jogo ou lê o
   QR Code — com a câmera do dispositivo ou no botão **“Ler QR Code”**
   dentro do jogo: cai direto na tela do convite — é só tocar no nome
   (ou escrever e tocar em **“Entrar na sala”**) e a pessoa já entra na
   sala esperando. Sem QR Code de resposta. Entrar pelo código ou QR Code
   sempre entra **naquela** sala, mesmo havendo uma partida salva de outra
   neste dispositivo — a salva só continua pelo botão **“Continuar partida
   salva”** (ou pelo código/convite dela mesma) e só é substituída depois
   de entrar de fato na nova; código errado não apaga a salva.
4. Com 2 a 4 jogadores na sala, **qualquer um** toca em **“Começar
   partida”** (com 1 só jogador, ou alguém desconectado, o botão fica
   claramente desativado, cinza). Na primeira rodada quem começa é quem criou a sala; nas
   seguintes, continua a ordem da mesa (versão 116): começa quem iria
   jogar em seguida — encerrando na hora, o jogador seguinte a quem
   encerrou; no “mais uma vez de cada”, quem pediu, porque depois que
   todos jogam a última vez a vez voltaria para ele. A versão atual
   é a **159**; quem estiver numa versão antiga
   incompatível não entra na mesma partida (o jogo avisa para recarregar
   a página).

## Na mesa (versão 20)

- A **mão fica sempre visível** embaixo da tela, com os pontos atuais.
  As cartas da mão vêm primeiro e as duplas já deitadas (menores)
  ficam **no final da mesma fileira** (versão 85), alinhadas pela
  base, sem rótulo; se forem muitas cartas, a fileira rola para o
  lado. Vale recolhida e expandida. Arrastando **para cima** a alçazinha no
  topo do bloco "Sua mão" — ou qualquer **área livre do bloco**
  (fundo, espaços entre as cartas), desde que não comece numa carta —,
  ele cresce acompanhando o dedo e as cartas
  se **realocam em fileiras** no espaço aberto, para ver todas de uma
  vez; arrastando para baixo (ou tocando na alça ou numa área livre)
  recolhe à fileira única. O teto da subida acompanha a quantidade
  de cartas (versão 85): só até as **linhas que têm carta**, sem
  linha vazia, e no máximo até logo abaixo do **cabeçalho do jogo**,
  sem ultrapassá-lo — cartas demais para esse espaço rolam por
  dentro do bloco. Vale para arrastar, tocar na alça (abre só até o
  teto) e ajustes automáticos; girar a tela ou mudar a quantidade
  de cartas com o bloco acima do teto novo ajusta na hora. Dá para **mudar as cartas da mão de
  posição** arrastando a carta e soltando onde a **barrinha dourada**
  mostra o encaixe (bordas, vãos e pontas; no **centro do par**,
  baixa a dupla) — só as cartas ainda na mão, as baixadas não mexem,
  e a ordem deixada é a que vale no roubo por posição (replicada;
  protocolo 25, todos recarregam para a versão 59). Segurar a carta
  e arrastar troca de posição com **trava de direção** (versão
  103, meio-termo escolhido por ele após análise do conflito com o
  scroll lateral): na fileira recolhida, os primeiros ~11px do
  gesto decidem — bem para o lado **rola a fileira** sobre a carta
  mesmo (espiar as escondidas sem reordenar sem querer),
  começando levemente para cima ou para baixo **pega a carta** e
  aí mover para o lado reordena livre; na mão aberta, para o lado
  pega e para cima/baixo rola as fileiras, como já era; na fase
  de ação e embaralhando no roubo, qualquer direção pega direto.
  Rolar a fileira recolhida pelos espaços/área livre continua
  valendo. O fantasma do arrasto se move por `transform`
  (translate3d), sem repintar a sombra a cada frame. Expandida **por cima de outro
  bloco**, se ficar **8 segundos sem nenhum toque/movimento na
  tela**, o bloco **abaixa devagar sozinho** só até deixar de ficar
  por cima de qualquer bloco — pode parar maior que o tamanho
  original, no tamanho ajustado que não sobreponha nada. Expandida
  sem sobrepor bloco nenhum, fica do tamanho que o jogador deixou,
  sem descer (e nunca acima do teto das linhas com carta/cabeçalho).
  A mesa não muda de tamanho com a mão aberta: é o bloco da mão que
  se sobrepõe a ela — com muitas cartas pode cobrir baralho e
  pilhas, e arrastar para baixo volta a eles. Com o dedo encostado na tela, mesmo parado, ele não
  abaixa: os 8 segundos contam a partir de soltar o dedo, e tocar
  durante a descida interrompe. Girar/redimensionar a tela recomeça
  a espera (se passar a sobrepor, vale a mesma regra a partir daí). Os **pontos** aparecem numa **pílula dourada bem pequena embaixo
  das cartas da mão** (versão 87), só quando há ponto — com zero,
  nada aparece; o respiro inferior usa a área segura do aparelho
  para a barra de endereço do Safari do iPhone não escondê-la.
  Tocando nela abre um balãozinho compacto logo acima, com o resumo
  de **onde vêm os seus pontos** atuais, item a item; fecha tocando
  fora ou de novo nos pontos.
- **Tocar numa carta ou no baralho** faz ela afundar de leve
  (escala/sombra/contorno dourado) com leve vibração onde o aparelho
  permite (Android; a página no iPhone não vibra) — some ao arrastar
  ou soltar. **Comprar 2** mostra as cartas saindo de cima do
  baralho e indo ao centro, uma ao lado da outra, virando no
  caminho em 1,25s (versão 94; ele comparou prévias de 0,45 a
  2,0s e escolheu 1,25). **Durante a descida as cartas reais não
  aparecem nem são tocáveis** (versão 95): primeiro o efeito,
  depois elas aparecem já no lugar para decidir — redesenho no
  meio da animação não revela nada. O efeito é **protegido**
  (versão 108): se outro jogador agir no instante da compra e ela
  for desfeita/reaplicada no empate, ou a tela atrasar, o efeito
  recomeça inteiro quando a mesma escolha voltar — as cartas não
  aparecem mais já finalizadas sem movimento. As duas partem
  **separadas, uma de cada lado do baralho**, sem uma cobrir a
  outra no começo do voo (versão 111; antes nasciam sobrepostas e
  só a da direita parecia fazer o efeito). Na **versão 121** os
  três caminhos restantes de o efeito não acontecer fecharam:
  empate que reaplica a compra com **outras cartas** reanima com
  as cartas novas (antes cancelava); o voo passa **acima da mão
  levantada** (comprar com a mão puxada não esconde mais); e o
  relógio do voo só ancora no **primeiro quadro realmente
  pintado**, então aparelho ocupado (iPhone ou Android) não come
  os primeiros quadros — voltar de segundo plano no meio
  reapresenta o voo inteiro, e tocar numa carta durante o voo
  escolhe aquela na hora.
  As duas cartas compradas **flutuam na frente das outras cartas,
  ligeiramente inclinadas** (-3°/+3°), **sem bloco, fundo, moldura
  nem título** (versão 88, como na prévia aprovada): ficam ali até
  decidir, não empurram o layout, e puxar a mão para cima **cobre
  as duas** sem elas voltarem para o baralho.
- Os **jogadores ficam escondidos** durante a partida: a palavra
  apagada **Jogadores** no bloco da rodada abre uma **janelinha
  resumida** (cor, nome, lequezinho com a quantidade de cartas, selo
  de quem é a vez e quem está desconectado, com **Reconectar**);
  ela some sozinha depois de alguns segundos (~4, saída suave),
  toque fora fecha antes e tocar em **Jogadores** reabre. A mesa fica com o espaço que o bloco ocupava.
  Tocar na **quantidade de cartas** de um jogador (versão 113) abre
  um menu suspenso com as **duplas que ele já desceu** (pares lado a
  lado em miniatura; sem dupla, "Nenhuma dupla descida"); tocar numa
  dupla mostra as duas lado a lado na frente, um pouco maiores (não
  enormes), e tocar de novo volta ao menu. Com o menu ou a dupla
  abertos, a janelinha não some sozinha por baixo. Só cartas
  descidas (públicas) — a mão de ninguém aparece.
  No saguão, a lista continua no bloco da sala (com **Remover** para
  quem está desconectado).
- Quando a **borda da tela brilha duas vezes** (com som e vibração), é a
  sua vez — o aviso só toca quando a vez chega vinda de outro jogador,
  no começo da rodada ou na vez extra dos barcos; usar a ação de uma
  dupla (caranguejos, peixes, tubarão) na sua própria vez não repete
  o brilho nem o som.
- Em cima do baralho e de cada pilha fica só o **símbolo de três
  cartinhas com a quantidade** ao lado, sem escrito nenhum. O bloco do
  topo funciona como **área pop-up**: recolhido, é uma linha fininha
  com **rodada e vez de quem** (a mesa sobe na tela); quando a vez
  muda ou alguém joga, ele **se expande por cima do baralho e das
  pilhas** — mesmo tamanho de sempre, sem empurrar a mesa para baixo
  — mostrando a última ação e **se recolhe sozinho** depois de
  alguns segundos no mesmo lugar — tocar nele abre e fecha na mão.
  Entre esse bloco e o bloco das cartas há um **respiro um pouco
  maior** (versão 111).
  Como
  mexer na tela está no **“Como jogar”**, na aba **“Como mexer na
  tela”**, com desenhos de cada ação (arrastar, tocar, segurar, roubo
  por posição, convite/código/QR e placar); a outra aba é **“Regras do
  jogo”**. Nas duas abas a rolagem é **só vertical** (versão 119): sem
  movimento lateral, e os desenhos cabem inteiros na largura do painel.
  Durante o jogo não há atalho nem rodapé de versão na mesa: o **“Como
  jogar”** fica oculto no nome **Sea Salt & Paper** lá em cima —
  tocar nele abre um pop-upzinho com **“Como jogar”** e **“Ver o
  vídeo”** (fecha tocando fora). O vídeo animado de como jogar
  (versão 88) só baixa quando a pessoa toca para ver
  (“Preparando o vídeo… X%”; 8 arquivos separados `video-parte-1.js`…`video-parte-8.js` (~1,2MB cada), fora
  da abertura da página), em **tela cheia** (versão 124), sem
  lista de capítulos embaixo: **setas simples de pontas abertas**
  sempre visíveis nas laterais trocam de capítulo (nome do
  capítulo aparece rapidinho no topo), **dois toques** numa metade
  **voltam/avançam 10 segundos**, toque no centro pausa/toca,
  barra de progresso fina com tempo e ✕ discreto para fechar;
  abrir/fechar não cancela a contagem de finalizar. Nas telas de antes da partida, **“Como jogar”** (livrinho
  aberto com interrogação) e **“Ver o vídeo”** (telinha com play)
  aparecem como desenho singelo com o nome embaixo, lado a lado e
  centrados embaixo dos botões principais — sem contorno de botão,
  com destaque suficiente para perceber que ali há conteúdo, sem
  competir com os três botões (versão 107).
- **Arraste** a carta de cima de um descarte para a sua mão — basta
  **parte dela** entrar na área do bloco da mão e soltar, não precisa o
  dedo chegar lá (o bloco acende quando a carta já está sobre ele) — ou
  **toque no baralho** para comprar 2: as duas cartas descem e ficam
  flutuando na frente das outras, lado a lado e ligeiramente
  inclinadas, com a pontinha de cima (20% da altura) por cima do
  baralho e das pilhas — só o comecinho de baixo das cartas da mesa
  fica coberto, elas continuam identificáveis —, sem bloco em volta
  (a mesa não muda de tamanho; versão 90)
  — **arraste uma delas para a sua mão** e solte em qualquer ponto do
  bloco (sobre as cartas que já estão lá, no título, na pílula de
  pontos ou na borda; basta parte da carta estar sobre o bloco): ela
  encaixa tracejada na posição indicada pelo arrasto (barrinha
  dourada mostra onde), e ao descartar a outra ela firma naquela
  posição (versão 91; antes, soltar sobre uma carta da mão recusava
  a escolha). Ou **arraste uma delas direto para uma pilha** e a outra entra na
  sua mão sozinha, sem escolher antes (versão 89). Como a carta já
  nasce sobrepondo a mesa, tocar nela, arrastar só um pouquinho ou
  soltar no lugar **não descarta**: a pilha só acende e aceita
  quando o arrasto avança de verdade sobre ela (ou o dedo chega na
  parte visível da pilha); na faixa sobreposta, o toque é da carta
  comprada. Por toque, toque numa
  pilha e depois na carta que quer descartar nela. Também dá para
  tocar na que fica com você: ela já aparece na sua mão de forma
  tracejada (colocada ali, mas ainda não decidida de vez) e a outra fica
  esperando um pouco acima das pilhas, com o selo "Arraste para uma das
  pilhas" — se uma pilha estiver vazia (destino obrigatório), o selo diz
  "Arraste para a área de pilha vazia"; arraste-a até uma pilha ou toque
  na pilha para colocá-la — aí
  o tracejado sai e a carta fica firme na mão. Tocar na tracejada ou no
  lugar vazio desfaz a escolha; tocar na outra troca qual está tracejada.
  **Descartou a carta comprada (ou pegou do descarte), começa uma
  contagem de 3 segundos** logo abaixo do bloco da mesa (baralho e
  pilhas), centralizada, com número e barra decrescente — sem cobrir a
  mão, a faixa da dupla nem os botões de declarar: sem tocar em
  nada, a vez passa sozinha; **tocar fora de botões desfaz** (tocar num
  botão — Usar/Agora não, as pílulas de decisão etc. — executa aquele
  botão na hora)
  (a carta volta para onde estava e a vez continua sua, sem som/brilho
  de vez nova). A passagem só acontece ao zerar, então os outros nunca
  veem a vez passar e voltar. **Fora do momento de decisão não há
  botão “Finalizar jogada”**: a vez passa pela contagem. Com dupla para baixar, a faixa
  **Usar**/**Agora não** segura tudo até você resolver a escolha
  (versão 132, prévia aprovada): enquanto a ação estiver pendente,
  **nenhuma contagem finaliza a vez** e, mesmo com **7+ pontos**, as
  três pílulas de decisão **não aparecem ainda** — a borda da faixa
  **pulsa uma vez aos 10 segundos, de novo aos 30 e de novo a
  1 minuto**, depois para e aguarda a decisão **sem prazo**.
  Resolveu (Usar ou Agora não), aí sim o fluxo anda: sem 7+, “Agora
  não” entra na contagem de 3 segundos; com 7+, as pílulas aparecem
  e o ciclo de espera começa daí. Usou o efeito e sobrou outra
  dupla, volta a esperar a nova ação do mesmo jeito. Enquanto espera
  ainda dá para **trocar a escolha** tocando na carta comprada ou na
  que foi para a pilha (as duas voltam para a frente). Com **7+
  pontos** e sem dupla pendente, **não há contagem**: a vez espera a sua decisão
  e três **pílulas finas sobem em cascata no meio da tela** (versão
  120, prévia aprovada), entre a mesa e a mão — **“Encerrar a
  rodada”** (rosa-coral, era STOP: termina na hora), **“Mais uma vez
  de cada”** (roxo, era ÚLTIMA CHANCE: cada outro joga só mais uma
  vez) e **“Continuar a rodada”** (verde: só passa a vez) — sem aviso
  escrito, os botões sozinhos deixam claro que dá para encerrar (o
  aviso do topo da versão 110 saiu). A cascata é **protegida como o
  efeito de compra**: outra ação acontecendo ao mesmo tempo
  (redesenho por presença, faixinha, cor/reordenação de outro
  jogador, toast, tema, resize) não reinicia nem apaga a animação —
  ela continua do ponto em que estava; empate de ações que desfaz e
  reaplica a mesma decisão completa a apresentação sem repetir à
  toa, e tocar numa pílula durante a animação executa na hora.
  Desde a **versão 121**, aparelho ocupado também não come a
  cascata: o relógio da apresentação só ancora no primeiro
  quadro realmente pintado (a cascata inteira é vista em
  iPhone e Android), voltar de segundo plano no meio
  reapresenta, e durante a apresentação as pílulas ficam
  acima da mão levantada. A
  pílula **Continuar a rodada pisca duas vezes** depois de 10
  segundos esperando, de novo depois de mais 20 e de novo depois de
  mais 30; segue **1 minuto de espera silenciosa** (total de uns 2
  minutos) e só então vem a **contagem padrão de 3 segundos**, que
  finaliza por você e passa a vez. Tocar nesses 3 segundos volta à
  decisão e recomeça a espera inteira. Vale ao descartar a
  comprada, pegar do descarte e pegar a carta do caranguejo. Na última
  vez do “mais uma vez de cada” de outro jogador, onde declarar não
  é opção, nada muda. A última carta
  que você juntou à mão — comprada e mantida, pegada do descarte, roubada
  ou vinda do caranguejo/peixe — fica com um **anel dourado** em volta,
  só na sua tela; ao juntar outra, a marca passa para ela.
- Para baixar uma dupla, **arraste uma carta sobre a outra** na mão (ou toque
  nas duas). Se você tiver uma dupla, uma faixa discreta acima da mão sugere
  usar o recurso — “Agora não” dispensa o aviso e entra na contagem que
  passa a vez; com 7+, faz as pílulas de decisão aparecerem no meio
  da tela (enquanto a faixa espera, elas ficam escondidas — versão
  132).
- Pegou do descarte sem querer? Toque fora de botões durante a
  contagem de 3 segundos e a carta volta para a pilha. Com dupla para
  baixar (sem 7+) ou esperando a decisão dos 7+, antes de baixar dupla
  ainda dá para **arrastar a carta de volta para a
  pilha** (ou tocar em “Devolver à pilha”) e comprar de novo.
- **Usou o efeito de qualquer dupla, a jogada finaliza sozinha**
  (versão 102, revertendo a espera manual da versão 95): peixes,
  caranguejos e tubarão+nadador, feita a ação, não deixam botão
  “Finalizar jogada” esperando — entra direto o fluxo comum:
  contagem regressiva de 3 segundos (toque cancela/desfaz), ou a
  espera de decisão com 7+ (pílulas no meio da tela). Vale
  para efeitos encadeados e na última vez do “mais uma vez de cada”;
  “Agora não” também entra na contagem. Se sobrar outra dupla para
  baixar, a faixa Usar/Agora não volta a esperar sem prazo e as
  pílulas só aparecem depois de resolver essa ação (versão 132).
  Barcos começam vez nova.
  Encerrar a rodada, pedir mais uma vez de cada e baixar dupla não
  têm contagem de desfazer.
- **Legenda do peixe** (versão 100): ao baixar a dupla de peixes e
  comprar 1 carta, uma **legenda momentânea** (“Uma carta foi
  comprada do baralho”) aparece rapidinho **acima da mão, só para
  quem usou** (os outros não veem), sem bloquear toques, e some
  sozinha em ~1,6s; usar peixes de novo reexibe.
- **Legenda do caranguejo** (versão 109; frase nova na versão 112):
  ao baixar a dupla de caranguejos, uma **legenda momentânea** logo
  abaixo do cabeçalho (“Toque na pilha para escolher sua carta”)
  aparece **só para quem está com a ação**, sem bloquear toques, e
  some em ~3s. Se ele não fizer nenhuma ação, ela **reaparece após
  30s, depois +1min, depois +2min — e para** (não fica constante).
  Abrir/fechar o painel ou cancelar uma seleção conta como ação e
  reinicia a espera (no painel, o texto vira “Toque ou arraste a
  carta para a sua mão”); escolher a carta encerra os lembretes.
- **O descarte aparece na hora só para quem descartou** (versão 96;
  a 114 escondia de todos e a 146 voltou atrás): enquanto a contagem
  de 3 segundos corre — e na espera dos 7+ ou de um efeito — quem
  descartou já vê a carta na pilha (e a miniatura na faixinha), mas
  na tela dos outros a pilha continua como estava (topo anterior, ou
  vazia se estava vazia, com a contagem correspondente) e a faixinha
  continua mostrando a ação anterior (versão 148: a ação do
  adversário só entra na faixinha depois que a jogada dele fecha). Desfazer/trocar a escolha nessa
  janela continua possível (toque na tela, botão “Trocar a escolha”
  ou toque na pilha onde ela caiu) sem mostrar nada para os outros;
  segurar a pilha amplia, para os outros, só o topo anterior. Ao
  finalizar (contagem zera, “Continuar a rodada”, encerrar/pedir mais
  uma vez de cada ou vez nova dos barcos), a carta aparece na pilha
  para todos.
- **Bônus extra** (versão 150; desde a versão 152 é a faixinha
  baixa e discreta grudada embaixo do botão "Criar uma sala", só
  "Bônus extra" com a chave colada no texto, os dois juntos no
  meio — ligado, o texto acende dourado e a chave desliza; a
  escolha fica guardada no aparelho e quem entra vê "★ Bônus
  extra ligado" na sala/convite): com a opção ligada, o jogo conta escondido 14 critérios durante a partida
  (mais sereia, roubou mais, foi mais roubado, coleções e
  multiplicadores, caranguejo/barco/peixe, aposta ganha, encerrou
  mais rodadas, maior rodada, mais vezes em último, comprou do
  baralho, pegou do descarte, desceu mais duplas). No fim, a
  revelação dos pontos é a de sempre, sem mudar nada; depois dela
  e antes do pódio, dois critérios são sorteados — "PRIMEIRO
  BÔNUS EXTRA", depois "SEGUNDO BÔNUS EXTRA" — o ícone de cada um
  (ícones do Alexandre) varre os nomes com o movimento próprio
  dele, fingindo parar, e para em quem ganhou o critério: +1
  ponto (empate: todos os empatados +1). A coroa pode trocar e
  só então o pódio declara o vencedor já com os bônus. Vale em
  qualquer fim de partida (meta, encerrar no placar e 4 sereias —
  pelas sereias quem juntou continua o vencedor). Sem a opção
  ligada, o jogo é idêntico ao de antes.
- **Quem encerrou, declarado no resumo da rodada** (versão 149):
  assim que a rodada encerrada aparece — tela de fim de rodada e
  revisão ao tocar na linha do placar — a primeira linha diz quem
  encerrou, com o nome na cor do jogador: “NOME encerrou a rodada”
  ou “NOME pediu mais uma vez de cada e ganhou/perdeu a aposta”.
  Baralho acabado e 4 sereias mostram só o motivo, sem encerrador
  inventado.
- **Fim de rodada com som e borda piscando** (versão 97): quando a
  rodada termina — encerrada na hora, aposta resolvida, 4 sereias ou
  baralho acabado — toca um som próprio de fim de rodada (três
  notas de sino descendentes; se a partida também acabou, toca a
  fanfarra do pódio, versão 115) e a **borda da tela pisca três vezes**
  (~2 segundos) na cor do desfecho: encerrada na hora rosa-coral,
  aposta roxo, sereias/baralho dourado — para todos os jogadores, uma vez
  por rodada, com vibração curta onde o aparelho permite. Entrar
  ou reconectar numa rodada já encerrada não repete o efeito.
  Como os outros sons, o navegador só libera o áudio depois de um
  toque na página; bloqueado, a borda pisca mesmo assim.
- **Pódio no fim da partida** (versão 115; em tela cheia desde a
  123): ao acabar, ocupando a tela no meio, com o fundo embaçado,
  aparece como ficou — **1º na frente, no alto e maior**,
  com coroa balançando, círculo na cor do jogador e base dourada mais
  alta; **2º abaixo à esquerda** (base prateada); **3º abaixo à
  direita e um pouco abaixo do 2º** (base bronze), nessa escadinha de
  quem ficou na frente de quem; com 4 jogadores, o **4º** entra numa
  linha discreta abaixo. Eles **sobem um por vez** (3º, 2º, 1º por
  último) com **confetes nas cores das cartas** e uma **fanfarra de
  vitória** (notas ascendentes, diferente do sino de fim de rodada),
  uma vez só para todos — redesenho não repete e reconectar com a
  partida já encerrada mostra o pódio parado. Empate real no topo
  divide o 1º lado a lado; quem junta as 4 sereias fica em 1º mesmo
  com total menor. Tocar na tela fecha o pódio e revela o resultado
  detalhado e o botão **“Nova partida”** atrás dele, e o placar por
  rodada continua no botão
  **Placar** do cabeçalho. Com movimento reduzido no aparelho, o pódio
  aparece estático, sem confetes (o som continua).
- **Quem começa a próxima rodada** (versão 116): continua a ordem que
  estava sendo executada — começa quem iria jogar em seguida. STOP:
  o seguinte a quem declarou. ÚLTIMA CHANCE: quem pediu (depois que
  todos jogam a última vez, a vez voltaria para ele). Baralho acabado:
  o seguinte a quem estava jogando. Antes era sempre o seguinte a quem
  encerrou, o que na ÚLTIMA CHANCE punha o seguinte ao apostador para
  começar. As 4 sereias encerram a partida, sem próxima rodada.
- **Código da sala só com letras** (versão 98): código novo (criar sala
  ou trocar pela setinha ↻) sai sempre com 3 letras, sem número nem
  caractere especial. Código antigo com número continua entrando, para
  não quebrar sala já criada ou partida salva.
- **Tracinho da mão só com duas linhas ou mais** (versão 99): o símbolo
  no topo do bloco "Sua mão", que indica arrastar para cima, só aparece
  quando as cartas ocupam duas linhas ou mais na largura atual; com uma
  linha só ele some, para ninguém achar que dá para abrir o que já está
  todo à vista. O espaço dele fica reservado, então o bloco não pula.
- **Só modo escuro** (versão 126): o modo claro e o botão de tema
  foram excluídos — o jogo é sempre escuro, independente do sistema
  do dispositivo e de qualquer escolha antiga guardada.
- **Só código ou QR Code** (versão 127): entrar é pelo código de
  3 letras ou pelo botão **“Ler QR Code”**; saíram a opção de colar
  convite e todas as referências de copiar/enviar endereço do convite
  (sala, pop-up Convite e Como jogar).
- **Entrar só com código completo + QR estreito** (versão 128): o
  botão **“Entrar”** fica desabilitado até o código ter 3 letras (ou
  ser um código antigo válido de 5 caracteres), somando com a
  exigência do nome; e o **“Mostrar QR Code”** da sala e do pop-up
  Convite ficou mais estreito e mais baixo, largura acompanhando o
  texto.
- **Aviso do nome ao tocar em botão cinza** (versão 129): **“Criar
  uma sala”**, **“Entrar”**, **“Ler QR Code”** e **“Entrar na
  sala”** (convite) cinza por falta de nome, ao serem tocados,
  mostram **“Preencha seu nome para entrar”** e focam o campo do
  nome, sem executar a ação. Faltando nome e código juntos, o
  aviso é o do nome; só sem código completo o **“Entrar”** segue
  desabilitado sem aviso de nome.
- **Frase do nome brilha** (versão 130): tocar nesses botões cinza
  faz **“Preencha seu nome para entrar”** brilhar piscando uma vez
  só (0,8s, dourado) com o campo do nome focado e de borda
  dourada; tocar de novo pisca de novo. Sem toast duplicando a
  frase (ele só continua com modal aberto).
- **Atualização automática** (versão 131): o ícone da tela de
  início do iPhone (web app) guardava a página em cache e
  fechar/reabrir não trazia a versão nova. Agora, ao abrir e ao
  voltar para a tela, o jogo confere sem cache qual é a versão
  publicada; havendo mais nova, recarrega uma vez já nela (na
  tela inicial ou na sala de espera). No meio de uma partida não
  recarrega: avisa uma vez e a versão nova entra na próxima
  abertura fora da partida. Sem internet, segue normal. **Limite:**
  quem está numa versão anterior à 131 (sem essa verificação)
  precisa atualizar **uma última vez na mão** — abrir no Safari o
  endereço do jogo com `?v=131` no fim, ou apagar o ícone da tela
  de início e criá-lo de novo; da 131 em diante, atualiza sozinho.
- **Decisão espera a ação** (versão 132, prévia aprovada): com uma
  dupla pendente (faixa **Usar**/**Agora não** visível), as três
  pílulas dos 7+ (**Encerrar a rodada**, **Mais uma vez de cada**,
  **Continuar a rodada**) **não aparecem** e nenhuma contagem
  finaliza a vez. A borda da faixa **pulsa uma vez aos 10s, de novo
  aos 30s e de novo a 1min**; depois não pulsa mais e aguarda a
  decisão sem prazo. Ao resolver, com 7+ as pílulas sobem em cascata
  e o ciclo de espera começa daí; sobrando outra dupla depois do
  efeito, espera a nova ação do mesmo jeito.
- **Toque numa carta da pilha ou da sua mão** (versão 156; também vale nas
  compradas em evidência, na tracejada e nas duplas baixadas; segurar
  continua valendo) para ver ela grande na frente da tela, com o nome
  (tipo e cor) e o que ela faz. A ação que o toque tinha vira o botão
  dentro da carta ampliada — **Pegar esta carta**, **Escolher esta
  carta**, **Selecionar** — e arrastar continua fazendo direto. **Não pode olhar as
  pilhas de descarte: só a carta do topo é visível.** A exceção é a dupla
  de caranguejos: **toque numa pilha** (versão 112; segurar também
  abre) e ela já abre mostrando **todas as
  cartas dela juntas** num painel **centralizado na tela**, com a
  grade de cartas centralizada dentro dele (a outra pilha fica
  fechada, só com o topo visível). **Toque na carta que você quer ou
  arraste ela até a sua mão**, soltando na posição onde ela deve
  entrar (arrastando, o véu do painel clareia para a mão e a
  barrinha de encaixe aparecerem; arrastar para cima dentro do
  painel rola a grade): forma a **contagem de 3
  segundos** — tocando fora, cancela e dá para escolher outra ali mesmo;
  soltar o arrasto fora da mão não toma a carta e o painel continua;
  sem tocar, a carta vai para a sua mão sem mostrar aos outros e o resto
  volta na mesma ordem; feita a ação, entra a contagem que passa
  a vez, sem botão de finalizar esperando (com 7+, a decisão
  STOP/ÚLTIMA CHANCE/Finalizar; com outra dupla para baixar, a
  faixa Usar/Agora não). Não há botão “Ver” debaixo
  das pilhas.
- **Conexão:** só uma **bolinha** no canto superior esquerdo — verde
  conectado, amarela pulsando reconectando, vermelha sem conexão. Tocando
  nela, o estado aparece rapidinho e some; sem texto permanente ocupando a
  mesa.
- **Última ação:** sem o “Registro” grande — uma faixinha perto do topo
  mostra uma única entrada, referente só à ação mais recente do último
  jogador (ex.: “Luciane: descartou na pilha 2”). Quem jogou vê a
  própria ação na hora; para os outros, ela só entra na faixinha
  **depois que a jogada fecha** (contagem de 3 segundos termina,
  finalizar, declarar, vez nova dos barcos ou fim de rodada/partida)
  — enquanto isso, eles continuam vendo a ação anterior, e desfazer
  ou trocar a escolha nunca aparece para eles (versão 148). Quando a
  carta dessa ação foi pública (descartada, topo pego da pilha, dupla
  baixada), a **miniatura** dela aparece na faixinha; tocando, ela
  amplia mostrando qual carta foi e o que aconteceu. Carta comprada
  e mantida, roubada ou pega com caranguejos nunca aparece.
- **“Mais uma vez de cada” pedido (versão 134):** um aviso passageiro em
  cima — “NOME decidiu que esta será a última rodada”, com o nome na cor de
  quem apertou, direto sobre o fundo do aviso, sem fundinho atrás dele
  (versão 135) — aparece por uns 3 segundos e some, sem ficar tampando as
  informações do jogo; só continua a **borda em volta de toda a tela**
  enquanto durar as últimas vezes. Quem entra ou reconecta já na última
  rodada vê o aviso uma vez, breve, ao chegar.
- **Placar por rodada:** no topo fica escrita a **meta da partida**
  (“Meta: 35 pts” — 40 com 2 jogadores, 35 com 3, 30 com 4), em cor
  neutra (sem o dourado do ganhando; versão 122), também no resumo
  de fim de rodada/partida e ao rever uma rodada.
  A somatória de cada jogador é um **número
  grande e separado** (bloco de totais em cima e linha **Total** embaixo
  da tabela, sem parênteses) e quem está **ganhando** fica evidente com
  coroa, selo e destaque (empate destaca os empatados). Nas linhas, só
  os pontos ganhos naquela rodada; tocar numa rodada abre de novo o
  **resumo de cada jogador** (cartas, pontos item a item, bônus), do
  jeito que foi mostrado quando ela terminou. Quando a rodada envolveu
  **bônus de cor** (ÚLTIMA CHANCE), os pontos ganhos de verdade vêm
  **circulados por um tracejado dourado** — no resumo e na linha do
  placar — com a conta curta embaixo dos itens ("7 das cartas + 2 de
  bônus = +9", ou "só o bônus: 2", com a bolinha da cor do bônus),
  para a pessoa entender por que conquistou aqueles pontos. Quem não
  teve bônus não ganha tracejado. O placar abre durante toda a
  partida e no fim dele fica o botão **Encerrar partida** (versão
  118): qualquer jogador encerra mesmo sem atingir a meta e sem
  outra rodada; a confirmação aparece no meio da tela com o fundo
  borrado atrás (versão 147), com **Encerrar** e **Voltar** (tocar
  fora também volta, sem encerrar); vale o placar das rodadas
  encerradas (rodada em andamento não pontua) e todos vão ao pódio.
- **Pódio em tela cheia (versão 123):** ao terminar a partida (meta
  atingida, 4 sereias) ou encerrar pelo botão, o pódio aparece na
  hora para todos ocupando a tela, no meio, com o fundo embaçado e
  escurecido atrás — 1º na frente e maior com coroa, 2º à esquerda,
  3º à direita um pouco abaixo, sobem um por vez com confetes e
  fanfarra uma vez. Tocar na tela fecha e revela o resultado
  detalhado, o placar e o botão **Nova partida** atrás; não fecha
  sozinho. Reconectar com a partida já encerrada mostra o pódio
  parado, sem fanfarra.
- **Sair:** botão discreto no topo da sala e da mesa, igual para todos.
  Quem sai volta à tela inicial e **os outros continuam conectados e
  jogando** — inclusive quem criou a sala. Ainda na sala, sair tira o nome
  da lista; no meio da partida, a vaga fica como desconectado e a pessoa
  volta pelo mesmo código recuperando mão, pontos e vez (se for a vez de
  quem saiu, a partida espera). Não existe encerrar a sala para todos: se
  todos saírem, a sala acaba naturalmente e o último a sair limpa o
  convite retido do código.

- **Tela maior (iPad e afins):** a página percebe sozinha o tamanho da
  tela — sem selecionar aparelho e no mesmo endereço. Em retrato, a mesa
  fica mais larga, com cartas maiores; em paisagem, a mesa usa a
  largura toda (o placar, quando aberto, fica numa coluna lateral) e
  a mão larga embaixo, com cartas menores, para jogar sem
  rolar a tela. Virar o
  aparelho rearranja na hora, sem perder a partida. Em telas pequenas, o layout
  continua o mesmo.

## Regras (resumo)

- Ninguém começa com cartas. Duas cartas viradas começam os dois descartes.
- Na sua vez: pegue a carta de cima de um descarte **ou** compre 2 do baralho,
  fique com 1 e descarte a outra (se uma pilha estiver vazia, o descarte vai
  para ela).
- Depois, baixe quantas **duplas** quiser tocando em duas cartas da mão
  (cada dupla vale 1 ponto, baixada ou não):
  - **Caranguejos:** escolha um descarte, consulte só ele sem embaralhar
    e pegue qualquer carta, sem mostrar aos outros (o resto volta na
    mesma ordem). Fora isso, não pode olhar as pilhas: só o topo é visível.
  - **Barcos:** jogue outra vez em seguida — a nova vez começa na hora
    de baixar a dupla.
  - **Peixes:** compre 1 carta do baralho.
  - **Tubarão + nadador:** escolha o oponente vendo quantas cartas cada
    um tem — com um oponente só (partida de 2, ou os outros
    protegidos/sem cartas) não há escolha: vai direto para ele
    embaralhar. Ele recebe um aviso sonoro e **embaralha na própria
    mão**, sem tela separada — as cartas já estão lá: arrastando as
    cartas de posição (com o número da posição em cada uma), tocando em
    duas cartas para trocar ou no botão **🔀 Embaralhar** no bloco da
    mão dele — enquanto embaralha, as duplas já baixadas dele somem do
    bloco da mão (não podem ser roubadas), ficando só as cartas da mão
    com o número da posição e os botões — e confirma em “Pronto, pode
    pegar”; aí as cartas dele
    aparecem viradas para
    você **ocupando a tela toda** (versão 92: mesa/baralho/mão somem
    nesse momento), o maior possível sem rolar e com o número da
    posição pequeno **embaixo de cada carta** (versão 93, fora dela;
    tocar no número também escolhe), nas **posições exatas** que ele
    deixou, e você toca
    numa posição para pegar aquela carta de verdade. Ao pegar, você recebe
    um pop-up só na sua tela mostrando qual carta adquiriu (some
    sozinho em alguns segundos ou tocando nele; a contagem de
    finalizar espera ele fechar). Quem teve a carta roubada recebe um
    pop-up só na tela dele mostrando qual carta foi tirada e quem
    pegou (fecha no “Entendi” ou tocando fora); os demais não veem
    qual foi.
- Com **7+ pontos** você pode encerrar: **STOP** (todos pontuam as próprias
  cartas) ou **ÚLTIMA CHANCE** (cada outro joga uma última vez; se ninguém
  passar você — empate ainda ganha a aposta — você soma as cartas e o
  bônus de cor, 1 ponto por carta da sua cor mais numerosa, e **os outros
  ficam só com o bônus de cor deles**; se alguém passar, você fica só com
  o seu bônus e os outros pontuam as cartas; ninguém pode roubar de você
  nessas últimas vezes).
- Pontos: coleções de conchas (0/2/4/6/8/10), polvos (0/3/6/9/12), pinguins
  (1/3/5) e marinheiros (0/5); farol +1 por barco, cardume +1 por peixe,
  colônia +2 por pinguim, capitão +3 por marinheiro; cada sereia vale 1 ponto
  por carta de uma das suas cores mais numerosas (cor diferente por sereia).
- Juntar as **4 sereias** vence a partida na hora.
- Se o baralho acabar no fim de uma vez sem ninguém encerrar, a rodada
  termina e ninguém pontua.
- Meta: **40** pontos (2 jogadores), **35** (3) ou **30** (4). Quem atingir a
  meta ao fim de uma rodada com o maior total vence; empate no total desempata
  por quem fez mais pontos na última rodada.

## Limitações importantes

- **Ninguém precisa manter a página aberta pelos outros:** cada dispositivo
  guarda a partida inteira e salva a cópia local. Se alguém fechar a
  página, os demais seguem conectados; ao reabrir, “Continuar partida
  salva” (ou entrar pelo mesmo código) sincroniza com quem estiver na
  sala e recupera mão, pontos e vez. A partida só pausa de verdade se
  for a vez de quem saiu. (Partida salva antiga, do modelo anfitrião até
  a versão 17, continua: o estado salvo vira a cópia inicial e os outros
  entram pelo código já no modelo novo.)
- Todos precisam de **internet** durante a partida. Se a conexão de alguém
  cair, o jogo reconecta
  sozinho; quem ficar ~15 segundos sem sinal aparece como desconectado e a
  partida espera a vez dele.
- Quem cria a sala escolhe o primeiro servidor público que responder
  (EMQX, HiveMQ ou Mosquitto) e o convite aponta para ele; quem entra
  conecta somente nesse servidor, com reconexão automática. Se esse
  servidor estiver inacessível para alguém, essa pessoa não entra —
  nesse caso, criar uma sala nova tentará outro servidor.
- Quem tiver o código ou o QR Code do convite pode tentar entrar na sala (até encher os 4
  lugares ou a partida começar). Trate o convite como a chave da sala.
- O **código curto** (3 letras; códigos antigos de 5 caracteres e os de 3
  com número, gerados até a versão 97, continuam aceitos na entrada) é
  conveniência para jogo entre conhecidos: o convite fica guardado no
  servidor público cifrado com chave derivada do próprio código
  (PBKDF2 + AES-GCM), num tópico derivado do hash do código — o código e
  o segredo não aparecem em claro. Quem está na sala **republica o
  convite retido a cada 50 segundos** — e, nos primeiros instantes
  (criar/entrar/reconectar/abrir o convite), **a cada 4 segundos por
  1 minuto**, para o código funcionar quase na hora (versão 87;
  antes, se a primeira publicação se perdia no servidor, o código
  levava ~30s). Quem entra pelo código e não acha de primeira tem a
  busca repetida automaticamente por até ~18 segundos. Antes era só
  na conexão, e o código
  podia morrer com a sala viva se o servidor derrubasse o retido, outra
  sala com o mesmo código sobrescrevesse ou alguém apagasse achando que
  era o último). Como 3 caracteres podem colidir entre duas salas, quem
  gera um código confere antes se ele está livre e, se mesmo assim
  houver duas salas com o mesmo código, quem entra escolhe pela lista de
  quem já está em cada uma — sem cair na sala errada. Mesmo assim, quem adivinhar o
  código durante a partida poderia tentar entrar; a sala continua limitada
  a 4 jogadores e, com a partida começada, gente nova não entra (só
  reconexão de quem já estava, pelo mesmo nome). As mensagens do jogo em
  si continuam cifradas com a chave do convite. Como todos guardam o
  estado completo, o aparelho de cada jogador contém as mãos dos outros
  (a tela não mostra) — é um jogo entre conhecidos, sem essa preocupação.
  O último a sair limpa o convite retido do código.
- A câmera (ler o QR Code do convite dentro do jogo) só funciona em endereço
  seguro (HTTPS), como o do GitHub Pages. Sem câmera, entre pelo código de 3 letras.

## Cores (versões 24 e 26) e cabeçalho (versão 25)

A paleta da tela vem das cartas do jogo — azul-escuro e azul-claro,
amarelo, verde, roxo, rosa, laranja e o branco das sereias — sobre
azul-marinho profundo: só modo escuro (versão 126; o modo claro e o
botão de tema foram excluídos). O azul segue a cor principal; dourado
marca vez e destaque, verde o conectado, rosa-coral o alerta/STOP.
No cabeçalho
ficam também os botões **Convite** (na sala e na mesa; abre QR Code,
código e quem já entrou) e **Placar** (mostra/esconde o placar por
rodada, escondido por padrão; com o placar aberto o botão vira
**Esconder placar** em qualquer tela — celular e iPad —, versão 137).
Em tela estreita título e botões encolhem para caber. Na sua vez, o
**Sua vez** da linha do topo fica **piscando suave, luminoso, em
vermelho** (versão 138) enquanto durar a vez; com movimento reduzido,
fica vermelho luminoso parado. A **aleatoriedade da compra** também
mudou na versão 138: gerador xoshiro128** com semente de 128 bits
(crypto) e o baralho restante **reembaralhado no momento de cada
compra** (comprar 2 e peixe), sem ordem pré-fixada da rodada —
determinístico a partir do estado replicado, igual em todos os
aparelhos. **Dupla sem efeito possível** (versão 139): se não há
ninguém para roubar (na última vez do “mais uma vez de cada” com 2
jogadores, o único outro é quem pediu, protegido), os descartes
estão vazios ou o baralho acabou, a faixa **não oferece o Usar** —
explica o motivo e espera o “Agora não”; baixando a dupla na mão,
um aviso só de quem baixou explica e segura a contagem até ser
lido. A rodada nunca encerra atrás de uma ação que não aconteceu;
com alvo/descarte/baralho, o efeito resolve inteiro e só depois a
vez/rodada encerra. **Revelação do vencedor** (versão 140, prévia
aprovada): antes do pódio, os nomes chegam um a um (ordem
alfabética, aparecendo primeiro o de baixo) e os pontos de todos
giram rodada a rodada até o acumulado de cada uma, com a
coroinha sobre a última letra de quem lidera, voando quando a
liderança troca; os rótulos das rodadas se empurram da esquerda
para a direita e o “Rodada final N”, vermelho luminoso, cai de
cima amassando o anterior com poeira macia subindo dos cantinhos
do R e do número. A rodada final gira devagar, com suspense:
para do último para o primeiro, quem para apaga e desce, os
acesos sobem e o vencedor termina no topo; no duelo 1º×2º cada
ponto leva meio segundo, e o campeão só acelera depois de passar
o 2º por 1 ponto. Com 4 jogadores, o 4º desce lá para baixo,
escurece, explode virando pó quando o pódio aparece, fica ~3s
fora e volta em fade suave, apagado. Aí vem a cena do vencedor —
“Parabéns, NOME!”, pódio de três níveis no vão com confete e
fanfarra, sem repetir os pontos — e fica até tocar. Reconectar
com a partida já encerrada mostra o estado final parado; com
movimento reduzido, idem. A faixa embaixo
do cabeçalho é um degradê suave dessas cores, deslizando devagar.

Cada jogador tem a **própria cor**, escolhida **antes de entrar**: na
tela inicial e na tela do convite, o círculo da cor fica ao lado do
campo do nome, na mesma linha, e a borda do campo assume a cor
escolhida; tocar no círculo abre as 8 cores (na tela inicial, a
fileira expansível embaixo do campo; na do convite, uma janelinha) —
se a cor já estiver ocupada, a pessoa recebe uma livre, sem roubar de
ninguém —,
e mostrada na bolinha ao lado do nome na sala, na mesa e junto do QR
Code. Padrões: Luciane rosa, Eduardo laranja, Alexandre azul, João
Paulo verde; os outros recebem uma cor livre. Desde a versão 136 as
8 cores são bem distintas — **preto, vermelho, azul, amarelo, verde,
roxo, laranja e rosa**, um tom forte de cada, sem pastel nem par
parecido (saíram o azul claro e o cinza; quem tinha uma delas guardada
ou numa partida salva cai para a equivalente nova — azul ou preto —
se estiver livre, senão para uma cor livre, nunca repetindo). A
bolinha do preto tem contorno branco e o nome vai em cinza bem claro,
para ler no fundo escuro.
Nunca duas pessoas com a mesma cor: tocar na própria bolinha abre o
seletor e escolher a cor de outra pessoa **troca** as cores entre os
dois. A cor fica no estado replicado, igual para todos os dispositivos.
Desde a versão 133, o **nome de cada jogador aparece na cor que ele
escolheu** em toda a tela (sala/convite, Jogadores, placar, faixinha da
última ação, aviso do "mais uma vez de cada", roubo, resumo da rodada,
pódio e avisos), além da bolinha; no fundo escuro vale uma variante
clareada do mesmo matiz, para o nome continuar legível, e trocar de
cor (inclusive trocando com outra pessoa) muda o nome na hora.

## Arquivos

- `index.html`, `styles.css`, `app.js` — o jogo (motor, conexão e tela).
- `cards-data.js` — as 58 cartas (imagens oficiais do media kit público da
  Pandasaurus Games, otimizadas e embutidas em base64; o repositório contém
  apenas arquivos de texto).
- `vendor/qrcode.js` — qrcode-generator (MIT), gera os QR Codes.
- `vendor/jsqr.js` — jsQR (Apache-2.0), lê os QR Codes pela câmera.
- `vendor/mqtt.js` — MQTT.js 5.18.1 (MIT), cliente do servidor público.

Sem CDNs: a página só fala com o servidor MQTT público (mensagens
criptografadas) e com mais nada.

- **Teclado Android não finge paisagem** (versão 161): igual à correção do Pipoca v75 — o aviso "Vire o celular de volta" usa a orientação real do aparelho (`screen.orientation.type`), que não muda quando o teclado abre e encolhe a altura visível; sem esse dado, campo focado/teclado aberto nunca conta como celular deitado. Paisagem de verdade continua bloqueando no celular e o iPad/tablet segue podendo deitar. Só interface, PROTO 25 inalterado.
- **Menu do logo semitransparente** (versão 160): a janela que abre ao tocar em "Sea Salt & Paper" ficou translúcida igual à do Pipoca e à do Nanatoridori (prévia aprovada), com a mesa aparecendo desfocada atrás; título, selo "★ Bônus extra ligado" quando ligado, Como jogar, Ver o vídeo, Sair da sala só dentro de sala e Fechar continuam iguais, tocar fora fecha e a contagem de desfazer não cancela com o menu aberto. Só interface, PROTO 25 inalterado.
- **Tela fixa, sem rolar nem quicar** (versão 159): igual à correção do Pipoca v70 — a página ocupa exatamente a área visível do aparelho (`visualViewport`, com `100dvh` de reserva) e arrastar pra cima/baixo não move nenhuma tela (inicial, convite, sala ou mesa). Só rolam por dentro, com overscroll contido, os painéis intencionais: Como jogar e demais janelas/modais, placar por rodada, resultado da rodada, lista de quem já entrou na sala, chips do convite, janelinha dos jogadores, grade do caranguejo, balão de pontos, mão expandida e tabela do placar de lado. A inicial continua cabendo sem rolar (nome oficial e cartas compactam em tela baixa; com painel expandido e/ou teclado aberto, nome menor e cartas/atalhos escondidos, sem cortar campo nem botão e sem fechar o teclado ao focar). Arrastar cartas/duplas/pilhas, subir/descer a mão, cabeçalho na frente, iPad proporcional e aviso de virar o celular intactos. Só interface, PROTO 25 inalterado.
- **Nome oficial na tela inicial** (versão 158): SEA SALT & PAPER nas letras dobradas da caixa (recortado da imagem que o Alexandre enviou, fundo removido), grande acima das cartas flutuantes, como na prévia aprovada `preview-nome-oficial.html`. A arte (WebP 550×250) vai embutida em `app.js` como data URL, no mesmo padrão do verso da carta e dos ícones do bônus — não há `assets-src/` neste repositório; a fonte da arte é a própria prévia, guardada aqui. O tamanho acompanha a largura (78%, teto 320px) e também a altura visível da tela, para a inicial continuar cabendo sem rolar no iPhone e no iPad, sem empurrar os botões para fora. Só na tela inicial; sala, mesa e convite não mudam.
- **Menu do jogo** (versão 157): tocar em "Sea Salt & Paper" no topo abre a janela igual à do Pipoca — título, selo "★ Bônus extra ligado" quando ligado na sala, Como jogar, Ver o vídeo, Sair da sala (só dentro de uma sala) e Fechar; tocar fora fecha.
- **Reconectar ao retornar** (versão 164): minimizar, bloquear a tela, trocar de aba/app, perder e recuperar a conexão ou restaurar a página (bfcache) reconecta e confere a partida sozinho, sem recarregar — desconectado empurra a reconexão MQTT já; conectado (ou conexão zumbi, morta sem o MQTT perceber) anuncia presença, pergunta quem está aí e pede o snapshot oficial (maior sequência; na mesma sequência com conteúdo divergente vale a menor impressão digital do estado, campo opcional na presença/snapshot que aparelho antigo ignora). A presença passou a anunciar sequência+impressão: quem ficou para trás pede o snapshot ao ver um par na frente, sem esperar a próxima jogada; pedido de snapshot perdido tenta de novo (2,5s/ping de 5s) até convergir, em vez de travar. Mesa, cartas, placar, vez e contagens são redesenhados no retorno; a atualização automática continua nunca recarregando no meio da partida. PROTO 26 inalterado.
- **Botão “Sem mais uma vez de cada” em verde-esmeralda** (versão 163): terceiro tom de verde sob “Criar uma sala” (`#0f5132`, opção D da prévia aprovada), entre o verde do Criar e o verde escuro do Bônus extra; ligada, texto claro e chave verde-menta (`#34d399`). Só interface, PROTO 26 inalterado.
- **Sem mais uma vez de cada** (versão 162): segunda opção grudada sob “Criar uma sala”, ao lado do Bônus extra. Ligada, a partida não tem a ação “Mais uma vez de cada” nem seus efeitos: a pílula some da decisão dos 7+, o motor recusa a declaração, não há última vez, proteção contra roubo nem bônus de cor dessa ação, e o critério de apostas ganhas fica fora do Bônus extra. O Como jogar acompanha a opção da sala. Também saiu do Como jogar a frase “Critério zerado pra todo mundo fica fora do sorteio. Só depois dos bônus o vencedor é declarado.” PROTO 26, para aparelho antigo não declarar a ação retirada.
- **Popup de entrar numa sala** (versão 165): "Entrar numa sala" abre uma janela na frente com o fundo apagado/borrado (código de 3 letras, Entrar, Ler QR Code, Cancelar), em vez de expandir na tela inicial; sem nome, o botão externo também fica cinza e insistir faz "Preencha seu nome para entrar" piscar e foca o campo. Cancelar a câmera, cancelar a busca ou "Tentar de novo" reabre o popup com o código preservado. Só interface, PROTO 26 inalterado.
- **Popup de entrar no topo** (versão 166): o popup "Entrar numa sala" passou a ficar alinhado no topo da tela (prévia aprovada), em vez de centralizado — respiro de 14px mais a safe-area, teto de altura na área visível com rolagem dentro da janela se a tela ficar curta, e abrir/fechar o teclado não faz o popup pular de lugar. Código de 3 letras, Entrar só com código completo, Ler QR Code, Cancelar, nome obrigatório e código preservado ao voltar da câmera/busca continuam iguais. Só interface, PROTO 26 inalterado.
- **Sala de teste secreta** (versão 167, registro interno — não aparece no Como jogar): digitar o código reservado `XXX` no popup "Entrar numa sala" abre a configuração de teste (2, 3 ou 4 jogadores, nomes editáveis, "Começar teste" cai direto na mesa) em vez de procurar sala. A partida roda só neste aparelho, com o motor e as regras reais: sem MQTT/rede, sem gravar partida salva nem configurações (só consulta as opções Bônus extra/Sem mais uma vez de cada já ticadas na inicial, para testar os dois recursos). Na mesa, o botãozinho no topo repartido nas cores dos jogadores (metades/terços/quartos) abre o popup "Trocar de jogador" — com selo de quem está na vez e marca de quem é a tela — e trocar muda nome no topo da mão, mão, indicação de vez e perspectiva; as ações de sempre agem pelo jogador escolhido. Sair volta à inicial sem resíduo e sem tocar na partida salva real. `XXX` nunca é código de sala real: o sorteio o exclui (criar sala, conferir código livre e a setinha ↻), código vindo de par antigo é recusado e partida salva antiga com ele ganha código novo ao continuar. PROTO 26 inalterado.
- **Caret do código + título da sala de teste** (versão 168): no iOS o caret azul aparecia fora do campo do código no popup "Entrar numa sala" — entrada do popup só com opacidade (sem transform) e, com o código focado, sem backdrop-filter no véu. Título da configuração de teste: "Sala teste". Só interface, PROTO 26 inalterado.
- **Reprodução ao trocar de tela na sala de teste** (versão 169, registro interno — não aparece no Como jogar): trocar de jogador não cai direto na mesa atual nem já na vez dele. Um diário local (só no teste, só neste aparelho) guarda o estado depois de cada ação e a última sequência que cada perspectiva viu ao vivo; ao trocar, a tela de quem entra volta à mesa como ele a deixou e avança ação por ação na perspectiva dele — compra pendente, descarte ainda não finalizado e mão alheia continuam escondidos, como na tela real — com faixa dizendo quem fez o quê (sem revelar carta escondida), progresso e botão Pular. Reproduz as animações/avisos que aquela tela teria visto ao vivo: faixinha da última ação e topo expandindo, pilha/dupla mudando, aviso e borda do "mais uma vez de cada", alerta de embaralhar, pop-up de roubo da vítima (pausa até fechar), fim de rodada (borda/som) e revelação/pódio. Ação invisível para quem entra (reordenar a própria mão, embaralhar para o roubo) é pulada. Véu transparente trava a interação durante a reprodução (só Pular; nenhuma ação/timer/automação sai de passo intermediário, aba oculta pausa e retoma) e só no fim — ou ao pular, sem perder aviso de roubo que ainda viria — a vez/interação aparece, com o aviso de vez tocando então. Jogo real intocado: sem diário fora do teste, PROTO 26 inalterado.
- **Troca por toque em ciclo na sala de teste** (versão 170, registro interno — não aparece no Como jogar): tocar no botãozinho do topo repartido nas cores dos jogadores já troca direto para o próximo jogador, em ciclo na ordem da mesa (2 jogadores: alterna; 3/4: avança um por toque até voltar ao primeiro), sem abrir popup de escolha e sem frase nova na tela. A troca é a mesma de sempre, com a reprodução da v169 ao trocar de tela (volta ao estado que aquele jogador deixou, ação por ação com faixa/Pular, segredos escondidos, interação travada até o fim e aviso de vez só depois); isolamento local, sem rede/MQTT, sem salvar partida e título "Sala teste" intactos. Só interface do teste, PROTO 26 inalterado.
- **Como jogar revisado** (versão 171): Regras com
  valores das coleções, Como mexer em 9 passos. Sem push.

## v174
Continuidade visual das bordas (mesma análise do Nanatoridori
v99): a meta theme-color e o fundo do html acompanham a cor
composta visível no topo — cabeçalho #08263f mais o
escurecimento de modal, dupla ampliada, pódio ou aviso de
retrato — e restauram ao fechar. Status bar do app
instalado iOS translúcida, conteúdo nas safe areas. Regras,
animações e sincronização intactos. Assets ?v=174.

## v175
Mesmo cuidado da correção do Nanatoridori v100: sem
black-translucent (não existia antes); continuidade das
bordas só pelo theme-color sincronizado, tela fixa como
antes. Assets ?v=175.

## v176
Ambientação de ondas do mar (áudio aprovado por Alexandre:
`Mar-calmo-ondas-espacadas.mp3`, embutido em base64 em
`ondas-data.js`, pois o push é só texto): ondas reais com
entrada gradual, recuo suave e longos intervalos de silêncio
(112 s em loop, onda nova a cada ~36–39 s), sem botão nem
controle algum. Toca automaticamente só nas telas fora da
partida (inicial, criar/entrar, lobby, regras escritas fora
do jogo), respeitando o autoplay (começa no primeiro toque
se o navegador bloquear). Nunca durante a partida, nem em
modal/pop-up/animação/resultado com a partida ao fundo, nem
na tela do vídeo de Como jogar; ao voltar a uma tela
permitida, retoma com fade suave, sem reiniciar entre telas
permitidas. Pausa ao sair para segundo plano. Sons
existentes (vez, roubo, vídeo), regras, layout, tela fixa e
sincronização intactos. Crédito do áudio:
"Gentle small waves lapping on shore.wav", Alex_hears_things,
FreeSound, CC0 1.0
(https://freesound.org/people/Alex_hears_things/sounds/352356/).
Assets ?v=176.
