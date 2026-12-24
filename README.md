# Sea Salt & Paper — versão celulares

Jogo de cartas **Sea Salt & Paper** para 2 a 4 pessoas, cada uma no seu celular
(Android ou iPhone), sem instalar nada e sem servidor de partida.

A página é entregue pelo **GitHub Pages** (link/QR Code abre em qualquer celular,
sem precisar de conta). A partida em si roda no celular de quem convida — o
**anfitrião** — que guarda o baralho, as mãos e o placar e confere todas as
jogadas. Há dois modos de conexão, escolhidos ao criar a sala:

- **Servidor público (criptografado) — padrão, recomendado.** Os celulares
  trocam mensagens por um servidor MQTT público, mas tudo vai **criptografado
  nos celulares** (AES-GCM, chave que só existe no convite): o servidor só
  repassa texto cifrado e não consegue ler mãos, jogadas nem placar. Precisa
  de **internet nos celulares**, mas **não** da mesma rede Wi-Fi.
- **Direto por QR Code (mesma rede Wi-Fi).** Os celulares se conectam direto
  um ao outro (WebRTC), sem servidor, com pareamento manual por QR Code de
  ida e volta, um jogador por vez. Alguns roteadores não deixam os celulares
  se falarem direto na rede de casa — foi o que motivou o modo servidor. Se a
  conexão direta demorar, o jogo oferece converter a sala para o servidor
  público.

## Como jogar (servidor público)

1. O anfitrião abre o link, escreve o nome, deixa marcado
   **“Servidor público (criptografado)”** e toca em **“Criar sala”**.
2. Na sala aparece um **convite único**: um QR Code e um link. O mesmo convite
   vale para todos os jogadores (até 4 no total).
3. Cada jogador lê o QR Code com a câmera do celular **ou** recebe o link:
   o jogo abre direto na tela do convite — é só tocar no nome (ou escrever e
   tocar em **“Entrar na sala”**) e a pessoa já entra na sala esperando.
   Sem QR Code de resposta e sem precisar da câmera dentro do jogo. Quem
   abriu o link puro pode colar o convite em **“Entrar numa sala”**.
4. Com 2 a 4 jogadores na sala, o anfitrião toca em **“Começar partida”**.
   Na primeira rodada quem começa é o anfitrião; nas seguintes, começa quem
   está à esquerda de quem encerrou a rodada anterior.

## Na mesa (versão 8)

- A **mão fica sempre visível** embaixo da tela, com os pontos atuais.
- Quando a **borda da tela brilha duas vezes**, é a sua vez.
- **Arraste** a carta de cima de um descarte para a sua mão, ou **toque no
  baralho** para comprar 2: as cartas compradas aparecem no centro da mesa —
  arraste para a mão a que fica com você e a outra para uma pilha. Tocar nas
  cartas e nos botões também funciona.
- Para baixar uma dupla, **arraste uma carta sobre a outra** na mão (ou toque
  nas duas). Se você tiver uma dupla, uma faixa discreta acima da mão sugere
  usar o recurso — “Agora não” dispensa o aviso nesta vez.
- Pegou do descarte sem querer? Antes de baixar dupla, **arraste a carta de
  volta para a pilha** (ou toque em “Devolver à pilha”) e compre de novo.
- Terminou a vez? Toque em **“Finalizar jogada”** para passar ao próximo
  jogador.
- **Modo escuro:** botão no topo da tela; começa seguindo o sistema do
  celular e a escolha fica guardada naquele aparelho.

## Como jogar (direto por QR Code)

1. **Todos na mesma rede Wi-Fi** (a de casa, por exemplo).
2. O anfitrião marca **“Direto por QR Code”**, cria a sala e, para cada
   jogador, toca em **“Adicionar jogador (QR Code)”**:
   - o jogador abre o mesmo link, escreve o nome, toca em
     **“Entrar numa sala”** e lê o QR Code do anfitrião;
   - o celular do jogador mostra um QR Code de resposta, que o anfitrião lê.
   - Se a câmera falhar, dá para copiar e colar os códigos (botões na tela).
3. Se em ~20 segundos a conexão direta não fechar, o jogo avisa e oferece
   **“Usar servidor público”** — a sala é convertida e passa a valer o
   convite único por QR Code/link.

## Regras (resumo)

- Ninguém começa com cartas. Duas cartas viradas começam os dois descartes.
- Na sua vez: pegue a carta de cima de um descarte **ou** compre 2 do baralho,
  fique com 1 e descarte a outra (se uma pilha estiver vazia, o descarte vai
  para ela).
- Depois, baixe quantas **duplas** quiser tocando em duas cartas da mão
  (cada dupla vale 1 ponto, baixada ou não):
  - **Caranguejos:** pegue qualquer carta de um dos descartes.
  - **Barcos:** jogue outra vez em seguida.
  - **Peixes:** compre 1 carta do baralho.
  - **Tubarão + nadador:** roube uma carta da mão de outro jogador.
- Com **7+ pontos** você pode encerrar: **STOP** (todos pontuam as próprias
  cartas) ou **ÚLTIMA CHANCE** (cada outro joga uma última vez; se ninguém
  passar você, soma também 1 ponto por carta da sua cor mais numerosa — empate
  ainda ganha a aposta; se alguém passar, você fica só com esse bônus, e
  ninguém pode roubar de você nessas últimas vezes).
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

- **O anfitrião precisa manter a página aberta e a tela acordada** durante
  toda a partida (o jogo tenta segurar a tela acesa, mas nem todo navegador
  permite). Se o celular do anfitrião fechar a página, a partida pausa para
  todos — embora ela fique salva nele: ao reabrir, use “Continuar partida
  salva” e os jogadores entram de novo pelo mesmo convite (modo servidor) ou
  pelo QR Code (modo direto), recuperando mão, pontos e vez.
- No modo servidor, todos precisam de **internet** durante a partida (não
  precisa ser o mesmo Wi-Fi). Se a conexão de alguém cair, o jogo reconecta
  sozinho; quem ficar ~15 segundos sem sinal aparece como desconectado e a
  partida espera a vez dele.
- O anfitrião escolhe o primeiro servidor público que responder (EMQX,
  HiveMQ ou Mosquitto) e o convite aponta para ele; o convidado conecta
  somente nesse servidor, com reconexão automática. Se esse servidor estiver
  inacessível para um convidado, ele não entra — nesse caso o anfitrião pode
  criar uma sala nova, que tentará outro servidor.
- Quem tiver o link de convite pode tentar entrar na sala (até encher os 4
  lugares ou a partida começar). Trate o convite como a chave da sala.
- No modo direto, o pareamento é **um jogador por vez**, com QR Code de ida e
  volta, e redes de convidado que isolam os aparelhos, VPN ligada ou Wi-Fi
  com “isolamento de cliente” podem impedir a conexão.
- A câmera (modo direto) só funciona em endereço seguro (HTTPS), como o do
  GitHub Pages. Sem câmera, use copiar e colar os códigos.

## Arquivos

- `index.html`, `styles.css`, `app.js` — o jogo (motor, conexão e tela).
- `cards-data.js` — as 58 cartas (imagens oficiais do media kit público da
  Pandasaurus Games, otimizadas e embutidas em base64; o repositório contém
  apenas arquivos de texto).
- `vendor/qrcode.js` — qrcode-generator (MIT), gera os QR Codes.
- `vendor/jsqr.js` — jsQR (Apache-2.0), lê os QR Codes pela câmera.
- `vendor/mqtt.js` — MQTT.js 5.18.1 (MIT), cliente do servidor público.

Sem CDNs: a página só fala com o servidor MQTT público no modo servidor
(mensagens criptografadas) e com mais nada.
