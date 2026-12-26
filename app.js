/*
 * Sea Salt & Paper — versão celulares (GitHub Pages)
 *
 * A página é entregue pelo GitHub Pages e a partida é peer-to-peer: TODOS
 * os celulares guardam o estado completo e aplicam as mesmas ações, na
 * mesma ordem (número de sequência da partida). Não há anfitrião-autoridade:
 * quem criou a sala é só o primeiro jogador, e sair não derruba os outros.
 * Os celulares trocam mensagens criptografadas (AES-GCM) por um servidor
 * MQTT público, que só repassa texto cifrado. Convite único por código
 * curto/QR Code. Na tela, cada um só vê a própria mão.
 *
 * Este arquivo contém: (1) motor do jogo puro, (2) convite/tópicos/
 * criptografia do relay, (3) interface do navegador. As partes 1–2 também
 * rodam em Node para os testes (module.exports no fim).
 */
(function (global) {
  'use strict';

  var CARDS = global.SSP_CARDS ||
    (typeof require !== 'undefined' ? require('./cards-data.js') : null);

  var TYPE_NAMES = {
    peixe: 'Peixe', barco: 'Barco', caranguejo: 'Caranguejo', concha: 'Concha',
    nadador: 'Nadador', tubarao: 'Tubarão', polvo: 'Polvo', pinguim: 'Pinguim',
    marinheiro: 'Marinheiro', sereia: 'Sereia', farol: 'Farol', cardume: 'Cardume',
    'colonia-pinguins': 'Colônia de pinguins', capitao: 'Capitão'
  };
  var COLOR_NAMES = {
    'azul-escuro': 'azul escuro', 'azul-claro': 'azul claro', preto: 'preto',
    amarelo: 'amarelo', verde: 'verde', roxo: 'roxo', cinza: 'cinza',
    'laranja-claro': 'laranja claro', rosa: 'rosa', laranja: 'laranja', branco: 'branco'
  };
  /* Cor de cada cor de carta, para a bolinha do bônus de cor no resumo. */
  var CARD_COLOR_HEX = {
    'azul-escuro': '#14507e', 'azul-claro': '#4aa8d8', preto: '#2b2b30',
    amarelo: '#e9b10c', verde: '#1e9e6a', roxo: '#7a56c4', cinza: '#8a979e',
    'laranja-claro': '#f2a65a', rosa: '#e56b9a', laranja: '#e07b2a',
    branco: '#ffffff'
  };
  var PRESET_NAMES = ['João Paulo', 'Luciane', 'Eduardo', 'Alexandre', 'Marcele',
    'Leonardo', 'Maria Júlia'];
  var TARGETS = { 2: 40, 3: 35, 4: 30 };
  /* Cor de cada jogador (bolinha ao lado do nome). Nunca duas pessoas
     com a mesma cor; escolher a cor de outra pessoa troca as cores
     entre os dois.
     v136/item 154: paleta nova, 8 cores bem distintas (prévia
     aprovada) — preto, vermelho, um único azul, amarelo, verde, roxo,
     laranja e rosa, tons fortes, sem pastel e sem par parecido. Saíram
     o azul claro e o cinza da paleta antiga (migração logo abaixo). A
     bolinha já tem contorno branco no CSS, então o preto aparece no
     fundo escuro; o nome de quem é preto vai em cinza bem claro.
     v133/item 151: o NOME de cada jogador aparece na cor que ele
     escolheu. Como algumas cores puras somem no fundo escuro, cada cor
     tem a variante `texto` — o mesmo matiz, clareado só o bastante
     para o nome ficar legível (contraste de pelo menos ~4,5:1 nos
     fundos escuros do jogo, inclusive o dourado de quem está
     ganhando). A bolinha e a borda continuam na cor pura (`hex`).
     `textoToast` é a variante escurecida para o aviso momentâneo, que
     tem fundo claro. `textoAviso` (v135/item 153) é a variante bem
     clareada para o aviso passageiro da última rodada, cujo fundo é
     rosa-coral: sem nenhum fundinho atrás do nome, o tom clareado
     mantém o matiz da cor e a leitura (contraste ~4,0:1 sobre o
     rosa-coral, nome em negrito). */
  var PLAYER_COLORS = [
    { id: 'preto', name: 'Preto', hex: '#141414',
      texto: '#f2f2f2', textoToast: '#141414', textoAviso: '#f2f2f2' },
    { id: 'vermelho', name: 'Vermelho', hex: '#e5392e',
      texto: '#ff8276', textoToast: '#c53128', textoAviso: '#ffdedb' },
    { id: 'azul', name: 'Azul', hex: '#1e88e5',
      texto: '#5facf6', textoToast: '#186bb5', textoAviso: '#d3e8fc' },
    { id: 'amarelo', name: 'Amarelo', hex: '#f5c400',
      texto: '#f5c400', textoToast: '#7f6600', textoAviso: '#fbe58f' },
    { id: 'verde', name: 'Verde', hex: '#1faa59',
      texto: '#2fd673', textoToast: '#16793f', textoAviso: '#bcf2d2' },
    { id: 'roxo', name: 'Roxo', hex: '#8e44ec',
      texto: '#c094f2', textoToast: '#8741e0', textoAviso: '#ede1fb' },
    { id: 'laranja', name: 'Laranja', hex: '#f07d12',
      texto: '#ff9a3d', textoToast: '#a3550c', textoAviso: '#ffe0c3' },
    { id: 'rosa', name: 'Rosa', hex: '#ec2f8f',
      texto: '#ff79b8', textoToast: '#c22775', textoAviso: '#ffdced' }
  ];
  /* v136/item 154: cores da paleta antiga que saíram e a equivalente
     nova de cada uma. Quem tinha azul claro ou cinza — guardado no
     aparelho, numa partida salva ou em andamento, ou vindo de um
     aparelho ainda na versão antiga — cai para a equivalente se ela
     estiver livre, senão para o padrão do nome ou uma cor livre: nunca
     duas pessoas com a mesma cor. Aparelho antigo recebendo 'preto' ou
     'vermelho' não conhece a cor e a trata como inválida na própria
     tela (bolinha/nome na cor reserva dele), sem travar a partida. */
  var CORES_ANTIGAS = { 'azul-claro': 'azul', cinza: 'preto' };
  function corEquivalente(id) {
    if (PLAYER_COLORS.some(function (c) { return c.id === id; })) return id;
    return CORES_ANTIGAS[id] || null;
  }
  /* Primeira cor livre para quem não tem padrão nem escolha: azul
     primeiro (é a cor que o seletor mostra para nome sem padrão),
     depois a ordem da paleta. */
  function primeiraCorLivre(used) {
    var ordem = ['azul'].concat(PLAYER_COLORS.map(function (c) {
      return c.id;
    }).filter(function (id) { return id !== 'azul'; }));
    for (var i = 0; i < ordem.length; i++) {
      if (!used[ordem[i]]) return ordem[i];
    }
    return 'azul';
  }
  /* Cores já definidas pelo Alexandre para a turma dele. */
  var DEFAULT_PLAYER_COLORS = {
    'luciane': 'rosa', 'eduardo': 'laranja',
    'alexandre': 'azul', 'joao paulo': 'verde'
  };
  function playerColorInfo(id) {
    var equivalente = corEquivalente(id);
    for (var i = 0; i < PLAYER_COLORS.length; i++) {
      if (PLAYER_COLORS[i].id === equivalente) return PLAYER_COLORS[i];
    }
    /* cor desconhecida (ex.: de uma versão futura): reserva azul,
       sem travar a tela */
    return PLAYER_COLORS.filter(function (c) {
      return c.id === 'azul';
    })[0];
  }
  function normalizePlayerName(name) {
    var n = String(name || '').trim().toLowerCase();
    if (n.normalize) n = n.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    return n;
  }
  /* Mapa id -> cor válida e única para todos, sem mexer no estado:
     mantém cores válidas já únicas e completa o resto pelo padrão do
     nome (se livre) ou pela primeira cor livre da paleta. É assim que
     partida salva antiga, sem cor nos jogadores, ganha cores. */
  function assignedPlayerColors(state) {
    var used = {}, result = {};
    state.players.forEach(function (p) {
      var valid = PLAYER_COLORS.some(function (c) { return c.id === p.color; });
      if (valid && !used[p.color]) { result[p.id] = p.color; used[p.color] = true; }
    });
    state.players.forEach(function (p) {
      if (result[p.id]) return;
      /* cor antiga (azul claro/cinza) ou duplicada: equivalente nova
         se livre, senão padrão do nome, senão primeira livre */
      var equivalente = corEquivalente(p.color);
      var padrao = DEFAULT_PLAYER_COLORS[normalizePlayerName(p.name)];
      var color = (equivalente && !used[equivalente]) ? equivalente
        : (padrao && !used[padrao]) ? padrao
        : primeiraCorLivre(used);
      result[p.id] = color;
      used[result[p.id]] = true;
    });
    return result;
  }
  function ensurePlayerColors(state) {
    var map = assignedPlayerColors(state);
    state.players.forEach(function (p) { p.color = map[p.id]; });
    return state;
  }
  /* Cor de quem está entrando: a escolhida antes de entrar vale se estiver
     livre; se já estiver ocupada, cai para o padrão do nome (se livre) ou
     para a primeira cor livre — nunca rouba de quem já está na sala. */
  function pickPlayerColor(state, name, wanted) {
    var used = {};
    var map = assignedPlayerColors(state);
    Object.keys(map).forEach(function (id) { used[map[id]] = true; });
    var querida = corEquivalente(wanted);
    if (querida && !used[querida]) return querida;
    var padrao = DEFAULT_PLAYER_COLORS[normalizePlayerName(name)];
    if (padrao && !used[padrao]) return padrao;
    return primeiraCorLivre(used);
  }
  var COLLECTIONS = {
    concha: [0, 0, 2, 4, 6, 8, 10],
    polvo: [0, 0, 3, 6, 9, 12],
    pinguim: [0, 1, 3, 5],
    marinheiro: [0, 0, 5]
  };

  function cardType(id) { return CARDS.types[id][0]; }
  function cardColor(id) { return CARDS.types[id][1]; }
  function cardLabel(id) {
    return TYPE_NAMES[cardType(id)] + ' ' + COLOR_NAMES[cardColor(id)];
  }

  /* ---------------- RNG com estado (persiste junto da partida) ----------------
     v138/item 157: a aleatoriedade que importa é a do MOMENTO DA
     COMPRA — quais cartas vêm do baralho quando o jogador compra.
     Antes: mulberry32 de 32 bits (só 2^32 ordens possíveis do
     baralho), semente de 4 bytes uma vez por partida e a ordem da
     rodada inteira pré-fixada no embaralhamento inicial. Agora:
     xoshiro128** (estado de 128 bits, período 2^128-1, qualidade
     bem acima do mulberry32), semente de 16 bytes do
     crypto.getRandomValues na criação da sala e o baralho
     restante REEMBARALHADO no momento de cada compra (comprar 2
     e peixe), então nenhuma carta fica favorecida pela posição
     em que caiu no começo da rodada. Tudo continua determinístico
     a partir do estado replicado: mesmo estado + mesma ação =
     mesmas cartas em todos os aparelhos (PROTO 25 inalterado).
     O estado guarda a 1ª palavra em rngState (número, como
     sempre) e as outras três em rngExtra — partida salva antiga,
     sem rngExtra, expande a semente antiga de forma determinística
     (splitmix32) na primeira compra/embaralhamento. */
  function rotl32(x, k) { return ((x << k) | (x >>> (32 - k))) >>> 0; }
  function expandirSemente(seed) {
    var z = seed >>> 0, palavras = [];
    for (var i = 0; i < 4; i++) {
      z = (z + 0x9E3779B9) >>> 0;
      var t = z;
      t = Math.imul(t ^ (t >>> 16), 0x21F0AAAD);
      t = Math.imul(t ^ (t >>> 15), 0x735A2D97);
      palavras.push((t ^ (t >>> 15)) >>> 0);
    }
    if (!palavras[0] && !palavras[1] && !palavras[2] && !palavras[3]) {
      palavras[0] = 0x9E3779B9; // xoshiro não pode ficar todo zero
    }
    return palavras;
  }
  function palavrasRng(state) {
    var e = state.rngExtra;
    if (!Array.isArray(e) || e.length !== 3 ||
        e.some(function (w) { return typeof w !== 'number'; })) {
      var p = expandirSemente(
        typeof state.rngState === 'number' ? state.rngState : 0);
      state.rngState = p[0];
      state.rngExtra = [p[1], p[2], p[3]];
    }
    return [state.rngState >>> 0, state.rngExtra[0] >>> 0,
      state.rngExtra[1] >>> 0, state.rngExtra[2] >>> 0];
  }
  function rand(state) {
    var s = palavrasRng(state);
    var resultado = Math.imul(rotl32(Math.imul(s[1], 5), 7), 9) >>> 0;
    var t = (s[1] << 9) >>> 0;
    s[2] = (s[2] ^ s[0]) >>> 0;
    s[3] = (s[3] ^ s[1]) >>> 0;
    s[1] = (s[1] ^ s[2]) >>> 0;
    s[0] = (s[0] ^ s[3]) >>> 0;
    s[2] = (s[2] ^ t) >>> 0;
    s[3] = rotl32(s[3], 11);
    state.rngState = s[0];
    state.rngExtra = [s[1], s[2], s[3]];
    return resultado / 4294967296;
  }
  function shuffle(state, arr) {
    for (var i = arr.length - 1; i > 0; i--) {
      var j = Math.floor(rand(state) * (i + 1));
      var tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp;
    }
    return arr;
  }

  /* ---------------- Pontuação ---------------- */
  /* Branco é a cor das sereias e conta como cor, tanto para a
     pontuação das sereias quanto para o bônus de cor: uma sereia
     sozinha na mão vale 1 ponto (branco ×1). */
  function colorCounts(ids) {
    var counts = {};
    ids.forEach(function (id) {
      var c = cardColor(id);
      counts[c] = (counts[c] || 0) + 1;
    });
    return counts;
  }
  function sortedColors(ids) {
    var counts = colorCounts(ids);
    return Object.keys(counts)
      .map(function (c) { return { color: c, count: counts[c] }; })
      .sort(function (a, b) { return b.count - a.count; });
  }
  function colorBonus(ids) {
    var s = sortedColors(ids);
    return s.length ? s[0] : { color: null, count: 0 };
  }

  function scoreCards(ids) {
    var byType = {};
    ids.forEach(function (id) {
      var t = cardType(id);
      byType[t] = (byType[t] || 0) + 1;
    });
    function n(t) { return byType[t] || 0; }
    var items = [];
    var total = 0;
    function add(label, points) {
      if (points !== 0) { items.push({ label: label, points: points }); total += points; }
    }
    var duos = Math.floor(n('caranguejo') / 2) + Math.floor(n('barco') / 2) +
      Math.floor(n('peixe') / 2) + Math.min(n('tubarao'), n('nadador'));
    add('Duplas (' + duos + ')', duos);
    ['concha', 'polvo', 'pinguim', 'marinheiro'].forEach(function (t) {
      var table = COLLECTIONS[t];
      var pts = table[Math.min(n(t), table.length - 1)];
      add(TYPE_NAMES[t] + ' ×' + n(t), pts);
    });
    add('Farol (+1 por barco ×' + n('barco') + ')', n('farol') ? n('barco') : 0);
    add('Cardume (+1 por peixe ×' + n('peixe') + ')', n('cardume') ? n('peixe') : 0);
    add('Colônia de pinguins (+2 por pinguim ×' + n('pinguim') + ')',
      n('colonia-pinguins') ? 2 * n('pinguim') : 0);
    add('Capitão (+3 por marinheiro ×' + n('marinheiro') + ')',
      n('capitao') ? 3 * n('marinheiro') : 0);
    var colors = sortedColors(ids);
    for (var i = 0; i < n('sereia') && i < colors.length; i++) {
      add('Sereia (' + COLOR_NAMES[colors[i].color] + ' ×' + colors[i].count + ')',
        colors[i].count);
    }
    return { total: total, items: items };
  }

  /* ------------- Estado e motor (roda igual em todos os celulares) ------------- */
  function createGame(creatorName, seed, creatorId, creatorColor) {
    /* semente: 4 palavras (16 bytes de crypto na criação da sala),
       um número (testes/salva antiga, expandido) ou nada (crypto
       aqui mesmo — nunca mais relógio, que é previsível) */
    var palavras = Array.isArray(seed) && seed.length === 4
      ? seed.map(function (w) { return w >>> 0; })
      : expandirSemente(typeof seed === 'number' ? seed
          : (global.crypto && global.crypto.getRandomValues
              ? randomBytes(4).reduce(function (a, b) {
                  return ((a << 8) | b) >>> 0;
                }, 0)
              : Date.now()));
    if (!palavras[0] && !palavras[1] && !palavras[2] && !palavras[3]) {
      palavras = expandirSemente(0x9E3779B9);
    }
    return {
      version: 1,
      phase: 'lobby', // lobby | playing | roundEnd | matchEnd
      players: [{
        id: creatorId || 'p1', name: creatorName,
        color: pickPlayerColor({ players: [] }, creatorName, creatorColor),
        total: 0, hand: [], table: [], extraTurns: 0, lastJoinedId: null
      }],
      seq: 0, // nº da última ação replicada aplicada (ordenação peer-to-peer)
      nextId: 2,
      deck: [], discards: [[], []],
      current: 0, turnPhase: 'draw', // draw | keep | action
      pendingDraw: [],
      /* {kind:'crab', playerId} ou roubo em fases:
         {kind:'shark', playerId, phase:'target'|'shuffle'|'pick', targetId} */
      pendingEffect: null,
      lastDraw: null, // {playerId, kind:'discard', pile, cardId} p/ desfazer
      round: 1, target: null, lastEnderId: null,
      ultimaChance: null, // {bettorId, remaining:[playerIds]}
      log: [], history: [], roundResult: null,
      recentActions: null, // {playerId, lines:[última ação], cards:[carta pública dela]}
      winnerId: null, tie: false,
      rngState: palavras[0], rngExtra: [palavras[1], palavras[2], palavras[3]]
    };
  }
  function findPlayer(state, id) {
    for (var i = 0; i < state.players.length; i++) {
      if (state.players[i].id === id) return state.players[i];
    }
    return null;
  }
  function playerIndex(state, id) {
    for (var i = 0; i < state.players.length; i++) {
      if (state.players[i].id === id) return i;
    }
    return -1;
  }
  function log(state, msg) {
    state.log.push(msg);
    if (state.log.length > 200) state.log.splice(0, state.log.length - 200);
  }
  /* Faixinha da última ação: uma única entrada, sempre substituída pela
     ação mais recente do último jogador a agir. Não acumula ações da mesma
     vez — ao refazer a escolha da compra, por exemplo, o descarte anterior
     sai da faixinha em vez de ficar ao lado do novo. Fica visível enquanto
     o próximo joga e troca quando ele faz a primeira ação.
     Linha curta e pública: nunca revela carta comprada/roubada.
     cards[0] guarda o(s) id(s) da carta pública dessa ação (descarte
     visível, topo pego da pilha, dupla baixada) para a miniatura na
     faixinha; carta escondida (comprada e mantida, roubada, pega com
     caranguejos) nunca entra. */
  function recent(state, player, line, cardId) {
    state.recentActions = {
      playerId: player.id,
      lines: [line],
      cards: [cardId == null ? null : cardId]
    };
  }
  /* Descarte ainda não finalizado (v96, item 111; v114, item 131):
     quem comprou 2 e descartou 1 já pôs a carta na pilha no estado,
     mas ela só aparece na pilha — para TODOS, inclusive quem
     descartou — quando a jogada termina (contagem de 3s zera,
     Finalizar, declarar, barco = vez nova). A janela é o próprio
     lastDraw da compra: ele vive até o fim da vez; baixar
     dupla/efeito o "sela" (sealed: não dá mais para trocar a
     escolha, mas o descarte segue escondido até finalizar). */
  function pendingDiscard(state) {
    var ld = state.lastDraw;
    if (state.phase !== 'playing' || state.turnPhase !== 'action' || !ld ||
        ld.kind !== 'deck' || (ld.pile !== 0 && ld.pile !== 1)) return null;
    var atual = state.players[state.current];
    if (!atual || atual.id !== ld.playerId) return null;
    if (state.discards[ld.pile].indexOf(ld.discardedId) === -1) return null;
    return ld;
  }
  /* Baixar dupla/efeito sela a escolha (sem trocar mais), mas não
     finaliza a jogada: o descarte continua escondido de todos. */
  function sealLastDraw(state) {
    if (state.lastDraw && state.lastDraw.kind === 'deck') {
      state.lastDraw.sealed = true;
    } else {
      state.lastDraw = null;
    }
  }
  function allCardCount(state) {
    var c = state.deck.length + state.discards[0].length + state.discards[1].length +
      state.pendingDraw.length;
    state.players.forEach(function (p) { c += p.hand.length + p.table.length; });
    return c;
  }
  function playerCards(p) { return p.hand.concat(p.table); }
  function playerPoints(p) { return scoreCards(playerCards(p)).total; }

  /* Há dupla baixável na mão? (mesmos pares do playDuo) */
  function hasPlayableDuo(hand) {
    for (var i = 0; i < hand.length; i++) {
      for (var j = i + 1; j < hand.length; j++) {
        var t0 = cardType(hand[i]), t1 = cardType(hand[j]);
        if (t0 === t1 && ['caranguejo', 'barco', 'peixe'].indexOf(t0) !== -1) {
          return true;
        }
        if ((t0 === 'tubarao' && t1 === 'nadador') ||
            (t0 === 'nadador' && t1 === 'tubarao')) return true;
      }
    }
    return false;
  }

  /* Última carta juntada à mão de cada jogador (anel dourado na tela dele,
     só na própria mão): roubada, comprada e mantida, pegada do descarte,
     vinda do caranguejo ou do peixe. Só a mais recente fica marcada; ao
     juntar outra, a marca passa para ela. Se a marcada sai da mão
     (baixada em dupla, devolvida, escolha refeita, roubada dele), a marca
     some — nunca marca carta baixada. */
  function markLastJoined(player, cardId) { player.lastJoinedId = cardId; }
  function clearLastJoinedIf(player, cardIds) {
    if (player.lastJoinedId != null &&
        cardIds.indexOf(player.lastJoinedId) !== -1) {
      player.lastJoinedId = null;
    }
  }

  function startTurn(state) {
    var noDraw = state.deck.length === 0 &&
      state.discards[0].length === 0 && state.discards[1].length === 0;
    state.turnPhase = noDraw ? 'action' : 'draw';
    state.pendingDraw = [];
    state.pendingEffect = null;
    state.lastDraw = null;
    log(state, 'Vez de ' + state.players[state.current].name + '.');
  }

  function startRound(state, firstIndex) {
    var ids = [];
    for (var i = 1; i <= 58; i++) ids.push(i);
    shuffle(state, ids);
    state.players.forEach(function (p) {
      p.hand = []; p.table = []; p.extraTurns = 0; p.lastJoinedId = null;
    });
    state.discards = [[ids.pop()], [ids.pop()]];
    state.deck = ids;
    state.current = firstIndex;
    state.recentActions = null;
    state.ultimaChance = null;
    state.roundResult = null;
    state.phase = 'playing';
    log(state, 'Rodada ' + state.round + ' começou. Meta: ' + state.target + ' pontos.');
    startTurn(state);
  }

  function revealEntries(state, gainedById, extraById) {
    return state.players.map(function (p) {
      var sc = scoreCards(playerCards(p));
      var extra = (extraById && extraById[p.id]) || {};
      return {
        playerId: p.id, name: p.name, color: p.color,
        hand: p.hand.slice(), table: p.table.slice(),
        items: sc.items, cardPoints: sc.total,
        bonus: extra.bonus || 0, bonusColor: extra.bonusColor || null,
        gained: gainedById[p.id] || 0, total: p.total
      };
    });
  }

  /* Quem começa a próxima rodada (v116/item 133): continua a ordem que
     estava sendo executada — começa quem iria jogar em seguida. STOP e
     baralho acabado: o seguinte a quem encerrou/estava jogando. ÚLTIMA
     CHANCE: quem pediu, porque depois que todos jogam a última vez a
     vez voltaria para ele. Deriva do roundResult guardado, então até
     salva antiga parada no fim da rodada acerta. (4 sereias encerram a
     partida na hora: não há próxima rodada.) */
  function nextRoundFirstIndex(state) {
    var result = state.roundResult;
    if (result && result.reason === 'ultima-chance') {
      var bettor = playerIndex(state, result.bettorId || state.lastEnderId);
      if (bettor >= 0) return bettor;
    }
    var ender = playerIndex(state, state.lastEnderId);
    return ender >= 0 ? (ender + 1) % state.players.length : 0;
  }

  /* Vencedor pelo placar atual: maior total; empate no total desempata
     pelos pontos ganhos na última rodada encerrada; empate nisso
     também é empate de verdade. Vale para a meta atingida e para o
     encerramento manual no placar (v118/item 136). */
  function vencedorPorPlacar(state) {
    var last = state.history.length
      ? state.history[state.history.length - 1].scores : [];
    var gainedOf = function (id) {
      var g = 0;
      last.forEach(function (s) { if (s.playerId === id) g = s.gained || 0; });
      return g;
    };
    var best = null;
    state.players.forEach(function (p) {
      var cand = { id: p.id, total: p.total, gained: gainedOf(p.id) };
      if (!best || cand.total > best.total ||
          (cand.total === best.total && cand.gained > best.gained)) best = cand;
    });
    var tied = state.players.filter(function (p) {
      return p.total === best.total && gainedOf(p.id) === best.gained;
    });
    return { best: best, tie: tied.length > 1 };
  }

  function finishRound(state, reason, gainedById, extraById) {
    state.players.forEach(function (p) { p.total += gainedById[p.id] || 0; });
    var entries = revealEntries(state, gainedById, extraById);
    var betWon = extraById && extraById._betWon != null ? extraById._betWon : null;
    var bettorId = state.ultimaChance ? state.ultimaChance.bettorId : null;
    /* o resumo completo fica guardado na rodada, para rever depois no
       placar por rodada do jeito que foi mostrado ao fim dela */
    state.history.push({
      round: state.round, reason: reason, betWon: betWon, bettorId: bettorId,
      scores: state.players.map(function (p) {
        return { playerId: p.id, name: p.name, gained: gainedById[p.id] || 0, total: p.total };
      }),
      entries: entries
    });
    state.roundResult = {
      reason: reason,
      entries: entries,
      betWon: betWon,
      bettorId: bettorId
    };
    state.ultimaChance = null;
    state.pendingEffect = null;
    state.pendingDraw = [];
    state.lastDraw = null;
    var reached = state.players.some(function (p) { return p.total >= state.target; });
    if (reached) {
      var vencedor = vencedorPorPlacar(state);
      state.phase = 'matchEnd';
      state.tie = vencedor.tie;
      state.winnerId = state.tie ? null : vencedor.best.id;
      log(state, state.tie ? 'Fim da partida: empate!'
        : 'Fim da partida: ' +
          findPlayer(state, vencedor.best.id).name + ' venceu!');
    } else {
      state.phase = 'roundEnd';
    }
  }

  function checkMermaids(state, player) {
    var count = playerCards(player).filter(function (id) {
      return cardType(id) === 'sereia';
    }).length;
    if (count < 4) return false;
    state.phase = 'matchEnd';
    state.winnerId = player.id;
    state.tie = false;
    state.ultimaChance = null;
    state.pendingEffect = null;
    state.lastDraw = null;
    var gained = {};
    state.players.forEach(function (p) { gained[p.id] = 0; });
    state.roundResult = {
      reason: 'sereias', entries: revealEntries(state, gained, null),
      betWon: null, bettorId: null
    };
    recent(state, player, 'juntou as 4 sereias e venceu!');
    log(state, player.name + ' juntou as 4 sereias e venceu a partida na hora!');
    return true;
  }

  /* Regra oficial da ÚLTIMA CHANCE: quem apostou ganha se ninguém passar
     os pontos dele (empate ganha). Aposta ganha: ele soma pontos das
     cartas + bônus de cor dele, e os outros pontuam SÓ o próprio bônus
     de cor. Aposta perdida: ele fica só com o bônus dele, e os outros
     pontuam os pontos das cartas. */
  function resolveUltimaChance(state) {
    var bettor = findPlayer(state, state.ultimaChance.bettorId);
    var bonusInfo = colorBonus(playerCards(bettor));
    var bettorPoints = playerPoints(bettor);
    var exceeded = state.players.some(function (p) {
      return p.id !== bettor.id && playerPoints(p) > bettorPoints;
    });
    var gained = {}, extra = { _betWon: !exceeded };
    state.players.forEach(function (p) {
      if (p.id === bettor.id) {
        gained[p.id] = exceeded ? bonusInfo.count : bettorPoints + bonusInfo.count;
        extra[p.id] = { bonus: bonusInfo.count, bonusColor: bonusInfo.color };
      } else if (exceeded) {
        gained[p.id] = playerPoints(p);
      } else {
        var bonusDele = colorBonus(playerCards(p));
        gained[p.id] = bonusDele.count;
        extra[p.id] = { bonus: bonusDele.count, bonusColor: bonusDele.color };
      }
    });
    state.lastEnderId = bettor.id;
    log(state, exceeded
      ? bettor.name + ' perdeu a aposta e ficou só com o bônus de cor (+' +
        bonusInfo.count + '); os outros pontuaram as cartas.'
      : bettor.name + ' ganhou a aposta: somou as cartas e o bônus de cor (+' +
        bonusInfo.count + '), e os outros ficaram só com o bônus de cor deles.');
    finishRound(state, 'ultima-chance', gained, extra);
  }

  function finishTurn(state) {
    var player = state.players[state.current];
    if (state.deck.length === 0 && !state.ultimaChance) {
      var gained = {};
      state.players.forEach(function (p) { gained[p.id] = 0; });
      state.lastEnderId = player.id;
      log(state, 'O baralho acabou: a rodada termina e ninguém pontua.');
      finishRound(state, 'baralho-acabou', gained, null);
      return;
    }
    if (player.extraTurns > 0) {
      player.extraTurns--;
      recent(state, player, 'joga de novo (barcos)');
      log(state, player.name + ' joga de novo (dupla de barcos).');
      startTurn(state);
      return;
    }
    if (state.ultimaChance) {
      state.ultimaChance.remaining = state.ultimaChance.remaining.filter(function (id) {
        return id !== player.id;
      });
      if (state.ultimaChance.remaining.length === 0) {
        resolveUltimaChance(state);
        return;
      }
      state.current = playerIndex(state, state.ultimaChance.remaining[0]);
      startTurn(state);
      return;
    }
    state.current = (state.current + 1) % state.players.length;
    startTurn(state);
  }

  function err(message) { return { ok: false, error: message }; }
  var OK = { ok: true };

  function applyAction(state, playerId, action) {
    if (!action || typeof action.type !== 'string') return err('Jogada inválida.');
    ensurePlayerColors(state); // salva antiga sem cores ganha as dela aqui
    var i, pile, cardId;

    /* Entrar na sala: quem entra ainda não está no estado; a ação carrega
       o jogador novo (id estável do aparelho + nome) e todos aplicam igual. */
    if (action.type === 'addPlayer') {
      if (state.phase !== 'lobby') return err('A partida já começou.');
      if (state.players.length >= 4) return err('A sala já tem 4 jogadores.');
      var novo = action.player || { name: action.name };
      var name = String(novo.name || '').trim().slice(0, 30);
      if (!name) return err('Nome vazio.');
      var novoId = novo.id || ('p' + state.nextId);
      if (findPlayer(state, novoId)) return err('Esse jogador já está na sala.');
      if (state.players.some(function (p) {
        return p.name.toLowerCase() === name.toLowerCase();
      })) {
        return err('Já há um jogador chamado ' + name + ' na sala.');
      }
      state.nextId++;
      var np = {
        id: novoId, name: name,
        color: pickPlayerColor(state, name, novo.color),
        total: 0, hand: [], table: [], extraTurns: 0, lastJoinedId: null
      };
      state.players.push(np);
      log(state, name + ' entrou na sala.');
      return { ok: true, playerId: np.id };
    }

    var player = findPlayer(state, playerId);
    if (!player) return err('Jogador não encontrado.');

    switch (action.type) {
      case 'setColor': {
        /* só o próprio jogador troca a própria cor; escolher a cor de
           outra pessoa troca as cores entre os dois (nunca duplica) */
        var cor = corEquivalente(action.color);
        if (!cor) return err('Cor inválida.');
        if (player.color === cor) return OK;
        var dono = state.players.filter(function (p) {
          return p.id !== player.id && p.color === cor;
        })[0];
        if (dono) dono.color = player.color;
        player.color = cor;
        log(state, player.name + ' agora é ' +
          playerColorInfo(cor).name.toLowerCase() + '.');
        return OK;
      }
      case 'reorderHand': {
        /* v59: mexer as cartas da própria mão de posição, do jeito que
           quiser — só as que ainda estão na mão (as baixadas na mesa
           não mexem). Vale a qualquer momento da rodada, mesmo fora da
           vez: a ordem é replicada porque é ela que vale no roubo por
           posição. Única trava: a vítima do roubo não usa esta ação
           enquanto embaralha nem depois de confirmar (posições
           congeladas p/ quem pega) — embaralhando, a tela dela manda
           a mesma reordenação como sharkShuffle (v66, na própria
           mão). Sem registro na faixinha: é arrumação dele. */
        if (state.phase !== 'playing') {
          return err('Não há rodada em andamento.');
        }
        var peReordena = state.pendingEffect;
        if (peReordena && peReordena.kind === 'shark' &&
            peReordena.phase && peReordena.phase !== 'target' &&
            peReordena.targetId === playerId) {
          return err('Agora quem manda na ordem da sua mão é o embaralhar.');
        }
        var novaOrdem = action.order;
        if (!Array.isArray(novaOrdem) ||
            novaOrdem.length !== player.hand.length ||
            novaOrdem.slice().sort(function (a, b) { return a - b; })
              .join(',') !==
            player.hand.slice().sort(function (a, b) { return a - b; })
              .join(',')) {
          return err('Reordenar só troca as posições das suas cartas.');
        }
        player.hand = novaOrdem.slice();
        return OK;
      }
      case 'removePlayer': {
        /* qualquer um pode tirar da sala quem está desconectado (ou a si
           mesmo, ao sair ainda na sala); a tela só oferece nesses casos */
        if (state.phase !== 'lobby') return err('A partida já começou.');
        var idx = playerIndex(state, action.targetId);
        if (idx < 0) return err('Não dá para remover esse jogador.');
        if (state.players.length <= 1) return err('A sala ficaria vazia.');
        log(state, state.players[idx].name + ' saiu da sala.');
        state.players.splice(idx, 1);
        if (state.current >= state.players.length) state.current = 0;
        return OK;
      }
      case 'startMatch': {
        /* qualquer jogador começa; presença é local (não entra no estado
           replicado), então a tela desabilita o botão se alguém caiu */
        if (state.phase !== 'lobby') return err('A partida já começou.');
        if (state.players.length < 2) return err('Precisa de pelo menos 2 jogadores.');
        state.players.forEach(function (p) { p.total = 0; });
        state.history = [];
        state.round = 1;
        state.target = TARGETS[state.players.length];
        state.winnerId = null; state.tie = false;
        log(state, 'Partida começou com ' + state.players.length + ' jogadores.');
        startRound(state, 0); // primeira rodada: quem criou a sala começa
        return OK;
      }
      case 'nextRound': {
        /* qualquer jogador avança para a próxima rodada */
        if (state.phase !== 'roundEnd') return err('A rodada ainda não terminou.');
        state.round++;
        startRound(state, nextRoundFirstIndex(state));
        return OK;
      }
      case 'endMatch': {
        /* v118/item 136: qualquer jogador encerra a partida no placar,
           mesmo sem atingir a meta e sem continuar para outra rodada.
           Vale o placar das rodadas já encerradas: rodada em andamento
           não pontua. Vai direto ao fim de partida (pódio v115) pelo
           placar atual, com o desempate de sempre. Ação nova, mas
           PROTO continua 25: aparelho em versão anterior não conhece
           a ação, pede sincronização e adota o snapshot já encerrado
           (applyRemote -> requestSync -> snapshot), sem travar. */
        if (state.phase !== 'playing' && state.phase !== 'roundEnd') {
          return err('Não há partida em andamento para encerrar.');
        }
        var emAndamento = state.phase === 'playing';
        var entriesFim;
        if (!emAndamento && state.roundResult &&
            state.roundResult.entries) {
          entriesFim = state.roundResult.entries;
        } else {
          var gainedZero = {};
          state.players.forEach(function (p) { gainedZero[p.id] = 0; });
          entriesFim = revealEntries(state, gainedZero, null);
        }
        state.roundResult = {
          reason: 'encerrada',
          entries: entriesFim,
          betWon: !emAndamento && state.roundResult
            ? state.roundResult.betWon : null,
          bettorId: !emAndamento && state.roundResult
            ? state.roundResult.bettorId : null,
          endedById: player.id,
          rodadaEmAndamento: emAndamento
        };
        state.ultimaChance = null;
        state.pendingEffect = null;
        state.pendingDraw = [];
        state.lastDraw = null;
        var vencedorFim = vencedorPorPlacar(state);
        state.phase = 'matchEnd';
        state.tie = vencedorFim.tie;
        state.winnerId = state.tie ? null : vencedorFim.best.id;
        recent(state, player, 'encerrou a partida no placar');
        log(state, player.name + ' encerrou a partida no placar. ' +
          (state.tie ? 'Empate!'
            : findPlayer(state, vencedorFim.best.id).name + ' venceu!'));
        return OK;
      }
      case 'newMatch': {
        /* qualquer jogador volta todos para a sala */
        if (state.phase === 'playing') return err('A rodada está em andamento.');
        state.players.forEach(function (p) {
          p.total = 0; p.hand = []; p.table = []; p.extraTurns = 0;
          p.lastJoinedId = null;
        });
        state.deck = []; state.discards = [[], []]; state.pendingDraw = [];
        state.pendingEffect = null; state.ultimaChance = null;
        state.lastDraw = null;
        state.history = []; state.roundResult = null; state.round = 1;
        state.recentActions = null;
        state.winnerId = null; state.tie = false; state.phase = 'lobby';
        log(state, 'Nova partida: todos de volta à sala.');
        return OK;
      }
    }

    /* ---- ações de jogo: só na vez do jogador ---- */
    if (state.phase !== 'playing') return err('Não há rodada em andamento.');

    /* Roubo em andamento (fases de embaralhar/escolher a posição): quem
       age não é necessariamente o jogador da vez — o alvo embaralha a
       própria mão fora da vez dele, e quem roubou espera. Só as ações do
       roubo passam aqui; cada uma valida quem pode fazê-la. */
    var pe = state.pendingEffect;
    if (pe && pe.kind === 'shark' && pe.phase && pe.phase !== 'target') {
      if (['sharkShuffle', 'sharkReady', 'sharkSteal', 'sharkCancel']
          .indexOf(action.type) === -1) {
        return err(pe.phase === 'shuffle'
          ? 'Aguarde o jogador escolhido embaralhar a mão dele.'
          : 'Escolha a posição da carta para roubar.');
      }
    } else {
      if (state.players[state.current].id !== playerId) {
        return err('Não é a sua vez.');
      }
      if (pe) {
        if (pe.playerId !== playerId) return err('Aguarde o efeito da dupla.');
        if (pe.kind === 'crab' && action.type !== 'crabPick') {
          return err('Escolha uma carta de um descarte (efeito dos caranguejos).');
        }
        if (pe.kind === 'shark' && action.type !== 'sharkTarget') {
          return err('Escolha de quem roubar uma carta (tubarão + nadador).');
        }
      }
    }

    switch (action.type) {
      case 'takeDiscard': {
        if (state.turnPhase !== 'draw') return err('Você já comprou nesta vez.');
        pile = action.pile;
        if (pile !== 0 && pile !== 1) return err('Pilha inválida.');
        if (state.discards[pile].length === 0) return err('Essa pilha está vazia.');
        cardId = state.discards[pile].pop();
        player.hand.push(cardId);
        markLastJoined(player, cardId);
        state.lastDraw = { playerId: playerId, kind: 'discard',
          pile: pile, cardId: cardId };
        state.turnPhase = 'action';
        recent(state, player, 'pegou a carta do descarte ' + (pile + 1), cardId);
        log(state, player.name + ' pegou a carta do descarte ' + (pile + 1) + '.');
        checkMermaids(state, player);
        return OK;
      }
      case 'drawTwo': {
        if (state.turnPhase !== 'draw') return err('Você já comprou nesta vez.');
        if (state.deck.length === 0) return err('O baralho acabou.');
        state.lastDraw = null;
        /* v138/item 157: sorteio no momento da compra — o baralho
           restante é reembaralhado agora, então as 2 cartas vêm de
           um sorteio novo, não da ordem fixada no início da rodada */
        shuffle(state, state.deck);
        state.pendingDraw = [state.deck.pop()];
        if (state.deck.length > 0) state.pendingDraw.push(state.deck.pop());
        state.turnPhase = 'keep';
        recent(state, player, 'comprou ' + state.pendingDraw.length + ' do baralho');
        log(state, player.name + ' comprou ' + state.pendingDraw.length +
          (state.pendingDraw.length === 1 ? ' carta' : ' cartas') + ' do baralho.');
        return OK;
      }
      case 'keepCard': {
        if (state.turnPhase !== 'keep') return err('Nada para escolher agora.');
        cardId = action.cardId;
        i = state.pendingDraw.indexOf(cardId);
        if (i === -1) return err('Essa carta não está entre as compradas.');
        var other = state.pendingDraw.length > 1 ? state.pendingDraw[1 - i] : null;
        if (other != null) {
          pile = action.pile;
          if (pile !== 0 && pile !== 1) return err('Escolha a pilha do descarte.');
          var empty0 = state.discards[0].length === 0;
          var empty1 = state.discards[1].length === 0;
          if (empty0 !== empty1 && state.discards[pile].length !== 0) {
            return err('Há uma pilha vazia: o descarte tem que ir para ela.');
          }
          state.discards[pile].push(other);
        }
        state.pendingDraw = [];
        player.hand.push(cardId);
        markLastJoined(player, cardId);
        state.turnPhase = 'action';
        if (other != null) {
          recent(state, player, 'descartou na pilha ' + (pile + 1), other);
        }
        if (checkMermaids(state, player)) return OK;
        /* Descartou a carta comprada: a vez NÃO passa dentro desta ação
           (v42). A tela dele segura 3 segundos mostrando que dá para
           desfazer (toque em qualquer lugar refaz a escolha); sem toque,
           ela manda o endTurn e só aí a vez passa, igual em todos os
           aparelhos — os outros nunca veem a vez passar e voltar. Com
           dupla baixável sem 7+ a faixa Usar/Agora não segura a
           contagem até ele resolver ("Agora não" entra nela); com
           7+ não há contagem: a tela dele espera a decisão
           STOP/ÚLTIMA CHANCE/Finalizar (v82). Com 1 carta comprada só não há
           descarte: a contagem é só de finalizar, toque cancela. */
        /* compra do monte pode ser reconsiderada (trocar a escolha)
           enquanto a vez espera a decisão dele; com 1 carta só, não há */
        state.lastDraw = other != null
          ? { playerId: playerId, kind: 'deck', keptId: cardId,
              discardedId: other, pile: pile }
          : null;
        return OK;
      }
      case 'redoKeep': {
        /* trocar a escolha da compra do monte: as duas cartas voltam
           para a frente e ele decide de novo (sem desistir da compra) */
        var rd = state.lastDraw;
        if (state.turnPhase !== 'action' || state.pendingEffect || !rd ||
            rd.playerId !== playerId || rd.kind !== 'deck' || rd.sealed ||
            (rd.pile !== 0 && rd.pile !== 1)) {
          return err('Não dá para trocar a escolha agora.');
        }
        i = player.hand.indexOf(rd.keptId);
        if (i === -1) return err('A carta que ficou não está mais na sua mão.');
        var pilhaRd = state.discards[rd.pile];
        if (!pilhaRd.length || pilhaRd[pilhaRd.length - 1] !== rd.discardedId) {
          return err('A outra carta não está mais no topo da pilha.');
        }
        player.hand.splice(i, 1);
        clearLastJoinedIf(player, [rd.keptId]);
        pilhaRd.pop();
        state.pendingDraw = [rd.keptId, rd.discardedId];
        state.lastDraw = null;
        state.turnPhase = 'keep';
        /* a carta que estava descartada voltou para a frente: ela sai da
           faixinha já agora, sem miniatura, até a nova escolha ser feita */
        recent(state, player, 'está trocando a escolha da compra');
        log(state, player.name + ' está trocando a escolha da compra.');
        return OK;
      }
      case 'undoDraw': {
        /* desfazer só o pegar do descarte, antes de qualquer outra jogada */
        var ld = state.lastDraw;
        if (state.turnPhase !== 'action' || state.pendingEffect || !ld ||
            ld.playerId !== playerId || ld.kind !== 'discard' ||
            (ld.pile !== 0 && ld.pile !== 1)) {
          return err('Não dá para devolver a carta agora.');
        }
        i = player.hand.indexOf(ld.cardId);
        if (i === -1) return err('Essa carta não está mais na sua mão.');
        player.hand.splice(i, 1);
        clearLastJoinedIf(player, [ld.cardId]);
        state.discards[ld.pile].push(ld.cardId);
        state.lastDraw = null;
        state.turnPhase = 'draw';
        recent(state, player, 'devolveu a carta à pilha', ld.cardId);
        log(state, player.name + ' devolveu a carta à pilha.');
        return OK;
      }
      case 'playDuo': {
        if (state.turnPhase !== 'action') return err('Compre uma carta antes de baixar duplas.');
        var cards = action.cards;
        if (!Array.isArray(cards) || cards.length !== 2 || cards[0] === cards[1]) {
          return err('Escolha duas cartas diferentes da sua mão.');
        }
        for (i = 0; i < 2; i++) {
          if (player.hand.indexOf(cards[i]) === -1) return err('Carta fora da sua mão.');
        }
        var t0 = cardType(cards[0]), t1 = cardType(cards[1]);
        var kind = null;
        if (t0 === t1 && ['caranguejo', 'barco', 'peixe'].indexOf(t0) !== -1) kind = t0;
        if ((t0 === 'tubarao' && t1 === 'nadador') ||
            (t0 === 'nadador' && t1 === 'tubarao')) kind = 'tubarao';
        if (!kind) return err('Essas duas cartas não formam uma dupla.');
        sealLastDraw(state); // v96: descarte segue escondido até finalizar
        clearLastJoinedIf(player, cards); // baixada não fica marcada
        cards.forEach(function (id) {
          player.hand.splice(player.hand.indexOf(id), 1);
          player.table.push(id);
        });
        if (kind === 'barco') {
          /* efeito imediato: apertou Usar/baixou a dupla, a nova vez
             começa na hora.
             É uma vez completa (comprar, baixar duplas, declarar com
             7+), e na ÚLTIMA CHANCE a lista de últimas vezes não muda:
             ele só sai dela quando finalizar essa vez extra. */
          recent(state, player, 'baixou dupla de barcos e joga de novo',
            cards.slice());
          log(state, player.name + ' baixou dupla de barcos e joga de novo.');
          startTurn(state);
        } else if (kind === 'peixe') {
          if (state.deck.length > 0) {
            shuffle(state, state.deck); // idem: sorteio no momento da compra
            var cartaPeixe = state.deck.pop();
            player.hand.push(cartaPeixe);
            markLastJoined(player, cartaPeixe);
            recent(state, player, 'baixou dupla de peixes e comprou 1', cards.slice());
            log(state, player.name + ' baixou dupla de peixes e comprou uma carta.');
            checkMermaids(state, player);
          } else {
            /* v139/item 158: efeito impossivel nao pode ser silencioso
               — a faixinha explica, senao a contagem finaliza e parece
               que o jogo encerrou em vez de deixar usar a acao */
            recent(state, player,
              'baixou dupla de peixes — baralho vazio, sem carta para comprar',
              cards.slice());
            log(state, player.name + ' baixou dupla de peixes, mas o baralho acabou.');
          }
        } else if (kind === 'caranguejo') {
          log(state, player.name + ' baixou dupla de caranguejos.');
          if (state.discards[0].length + state.discards[1].length > 0) {
            recent(state, player, 'baixou dupla de caranguejos', cards.slice());
            state.pendingEffect = { kind: 'crab', playerId: playerId };
          } else {
            recent(state, player,
              'baixou dupla de caranguejos — descartes vazios, sem carta para pegar',
              cards.slice());
            log(state, 'Os descartes estão vazios: sem carta para pegar.');
          }
        } else if (kind === 'tubarao') {
          log(state, player.name + ' baixou tubarão + nadador.');
          if (sharkTargets(state, playerId).length > 0) {
            recent(state, player, 'baixou tubarão + nadador', cards.slice());
            state.pendingEffect = { kind: 'shark', playerId: playerId,
              phase: 'target', targetId: null };
          } else {
            /* v139/item 158 (relato dele): na ultima vez do "mais uma
               vez de cada" com 2 jogadores, o unico outro e quem
               pediu — protegido. Nao nasce efeito pendente e a
               contagem de 3s finalizava a rodada logo apos o Usar,
               parecendo que o jogo encerrou em vez de deixar roubar.
               A faixinha agora diz o motivo. */
            var soProtegido = !!(state.ultimaChance &&
              state.players.some(function (p) {
                return p.id === state.ultimaChance.bettorId &&
                  p.hand.length > 0;
              }));
            recent(state, player, soProtegido
              ? 'baixou tubarão + nadador — quem pediu mais uma vez está ' +
                'protegido, ninguém para roubar'
              : 'baixou tubarão + nadador — ninguém tem carta para roubar',
              cards.slice());
            log(state, 'Ninguém tem carta para roubar.');
          }
        }
        return OK;
      }
      case 'crabPick': {
        if (!state.pendingEffect || state.pendingEffect.kind !== 'crab') {
          return err('Nenhum efeito de caranguejo pendente.');
        }
        pile = action.pile;
        if (pile !== 0 && pile !== 1) return err('Pilha inválida.');
        i = state.discards[pile].indexOf(action.cardId);
        if (i === -1) return err('Essa carta não está nessa pilha.');
        cardId = state.discards[pile].splice(i, 1)[0];
        player.hand.push(cardId);
        markLastJoined(player, cardId);
        state.pendingEffect = null;
        sealLastDraw(state);
        /* carta pega com caranguejos é escondida: a faixinha não mostra
           miniatura dela para ninguém (regra: pegar sem mostrar) */
        recent(state, player, 'pegou uma carta do descarte ' + (pile + 1));
        log(state, player.name + ' pegou uma carta do descarte ' + (pile + 1) + '.');
        checkMermaids(state, player);
        return OK;
      }
      case 'sharkTarget': {
        /* fase 1: quem baixou a dupla escolhe o oponente (vendo quantas
           cartas cada um tem). O escolhido é avisado e embaralha a mão. */
        if (!pe || pe.kind !== 'shark' || pe.phase !== 'target' ||
            pe.playerId !== playerId) {
          return err('Nenhum roubo esperando a escolha do oponente.');
        }
        var alvo = findPlayer(state, action.targetId);
        if (!alvo || sharkTargets(state, playerId).indexOf(alvo.id) === -1) {
          return err('Não dá para roubar desse jogador.');
        }
        pe.targetId = alvo.id;
        pe.phase = 'shuffle';
        sealLastDraw(state);
        recent(state, player, 'vai roubar uma carta de ' + alvo.name);
        log(state, player.name + ' vai roubar uma carta de ' + alvo.name +
          ': ' + alvo.name + ' embaralha a mão dele.');
        return OK;
      }
      case 'sharkShuffle': {
        /* fase 2: só o alvo rearranja a própria mão (arrastar/trocar ou
           botão Embaralhar na tela dele). A ordem nova tem que ser as
           mesmas cartas, só permutadas — as posições são reais. */
        if (!pe || pe.kind !== 'shark' || pe.phase !== 'shuffle' ||
            pe.targetId !== playerId) {
          return err('Não é você quem embaralha agora.');
        }
        var ordem = action.order;
        if (!Array.isArray(ordem) || ordem.length !== player.hand.length ||
            ordem.slice().sort(function (a, b) { return a - b; }).join(',') !==
            player.hand.slice().sort(function (a, b) { return a - b; })
              .join(',')) {
          return err('Embaralhar só troca as posições das suas cartas.');
        }
        player.hand = ordem.slice();
        recent(state, player, 'está embaralhando a mão');
        return OK;
      }
      case 'sharkReady': {
        /* o alvo confirma: a ordem final é a que ele deixou */
        if (!pe || pe.kind !== 'shark' || pe.phase !== 'shuffle' ||
            pe.targetId !== playerId) {
          return err('Não é você quem confirma o embaralhar agora.');
        }
        pe.phase = 'pick';
        recent(state, player, 'embaralhou a mão — pode pegar');
        log(state, player.name + ' embaralhou a mão e confirmou.');
        return OK;
      }
      case 'sharkSteal': {
        /* fase 3: quem roubou escolhe uma POSIÇÃO (cartas viradas, nas
           posições exatas que o alvo deixou) e pega aquela carta. */
        if (!pe || pe.kind !== 'shark' || pe.phase !== 'pick' ||
            pe.playerId !== playerId) {
          return err('Nenhum roubo esperando a escolha da posição.');
        }
        var vitima = findPlayer(state, pe.targetId);
        var pos = action.index;
        if (!vitima || typeof pos !== 'number' || pos % 1 !== 0 ||
            pos < 0 || pos >= vitima.hand.length) {
          return err('Escolha uma posição válida da mão dele.');
        }
        cardId = vitima.hand.splice(pos, 1)[0];
        clearLastJoinedIf(vitima, [cardId]);
        player.hand.push(cardId);
        markLastJoined(player, cardId);
        state.pendingEffect = null;
        sealLastDraw(state);
        /* carta roubada é escondida: a faixinha não mostra qual foi */
        recent(state, player, 'roubou uma carta de ' + vitima.name);
        log(state, player.name + ' roubou uma carta de ' + vitima.name + '.');
        checkMermaids(state, player);
        return OK;
      }
      case 'sharkCancel': {
        /* saída enquanto espera o alvo embaralhar (ex.: ele saiu de vez):
           quem roubou desiste do efeito; a dupla continua baixada */
        if (!pe || pe.kind !== 'shark' || pe.phase !== 'shuffle' ||
            pe.playerId !== playerId) {
          return err('Não dá para cancelar o roubo agora.');
        }
        var alvoCancel = findPlayer(state, pe.targetId);
        state.pendingEffect = null;
        sealLastDraw(state);
        recent(state, player, 'desistiu de roubar' +
          (alvoCancel ? ' de ' + alvoCancel.name : ''));
        log(state, player.name + ' desistiu de roubar' +
          (alvoCancel ? ' de ' + alvoCancel.name : '') + '.');
        return OK;
      }
      case 'declareStop':
      case 'declareUltimaChance': {
        if (state.turnPhase !== 'action') return err('Compre uma carta antes de encerrar.');
        if (state.ultimaChance) {
          return err('Depois do “mais uma vez de cada” ninguém mais pode ' +
            'encerrar a rodada.');
        }
        var pts = playerPoints(player);
        if (pts < 7) return err('Precisa de pelo menos 7 pontos (você tem ' + pts + ').');
        state.lastDraw = null;
        player.extraTurns = 0;
        if (action.type === 'declareStop') {
          var gained = {};
          state.players.forEach(function (p) { gained[p.id] = playerPoints(p); });
          state.lastEnderId = player.id;
          recent(state, player, 'encerrou a rodada com ' + pts + ' pontos!');
          log(state, player.name + ' encerrou a rodada com ' + pts + ' pontos!');
          finishRound(state, 'stop', gained, null);
        } else {
          var order = [];
          for (i = 1; i < state.players.length; i++) {
            order.push(state.players[(state.current + i) % state.players.length].id);
          }
          state.ultimaChance = { bettorId: player.id, remaining: order };
          recent(state, player, 'pediu mais uma vez de cada com ' + pts +
            ' pontos!');
          log(state, player.name + ' pediu mais uma vez de cada com ' + pts +
            ' pontos! Cada outro jogador tem uma última vez.');
          state.current = playerIndex(state, order[0]);
          startTurn(state);
        }
        return OK;
      }
      case 'endTurn': {
        if (state.turnPhase !== 'action') return err('Compre uma carta antes de finalizar a jogada.');
        state.lastDraw = null;
        /* a faixinha já mostra a última ação dele (descartou/pegou/
           baixou): finalizar não apaga isso — só registra se não houver
           ação recente dele (salva antiga) */
        if (!state.recentActions ||
            state.recentActions.playerId !== playerId) {
          recent(state, player, 'finalizou a jogada');
        }
        finishTurn(state);
        return OK;
      }
      default:
        return err('Jogada desconhecida.');
    }
  }

  function sharkTargets(state, playerId) {
    return state.players.filter(function (p) {
      if (p.id === playerId || p.hand.length === 0) return false;
      if (state.ultimaChance && state.ultimaChance.bettorId === p.id) return false;
      return true;
    }).map(function (p) { return p.id; });
  }

  /* Roubo concluído contra mim entre o estado anterior e o novo (v37,
     item 28): só a vítima recebe o aviso, com a carta certa; os demais
     não veem qual foi. Detecta pela ação sharkSteal replicada ou por
     snapshot que chegue com o roubo já concluído (ex.: ele estava
     reconectando). */
  function stolenFromMe(prev, state, myId, cause) {
    if (!prev || !state || !myId || !cause || cause.kind === 'genesis') {
      return null;
    }
    var pe = prev.pendingEffect;
    if (!pe || pe.kind !== 'shark' || pe.phase !== 'pick' ||
        pe.targetId !== myId || pe.playerId === myId) return null;
    if (cause.kind === 'action' &&
        (!cause.action || cause.action.type !== 'sharkSteal' ||
         cause.actor !== pe.playerId)) return null;
    var euAntes = findPlayer(prev, myId);
    var eu = findPlayer(state, myId);
    var ladrao = findPlayer(state, pe.playerId);
    if (!euAntes || !eu || !ladrao) return null;
    var saiu = euAntes.hand.filter(function (id) {
      return eu.hand.indexOf(id) === -1;
    });
    if (saiu.length !== 1) return null;
    if (playerCards(ladrao).indexOf(saiu[0]) === -1) return null;
    return { kind: 'perdi', cardId: saiu[0], thiefId: ladrao.id,
      thiefName: ladrao.name, thiefColor: ladrao.color };
  }

  /* Roubo concluído por mim entre o estado anterior e o novo (v69,
     item 73): só quem roubou recebe o aviso da carta adquirida, no
     mesmo pop-up da vítima — os demais não veem qual foi. Mesma
     detecção do stolenFromMe (ação replicada ou snapshot). */
  function stolenByMe(prev, state, myId, cause) {
    if (!prev || !state || !myId || !cause || cause.kind === 'genesis') {
      return null;
    }
    var pe = prev.pendingEffect;
    if (!pe || pe.kind !== 'shark' || pe.phase !== 'pick' ||
        pe.playerId !== myId || pe.targetId === myId) return null;
    if (cause.kind === 'action' &&
        (!cause.action || cause.action.type !== 'sharkSteal' ||
         cause.actor !== myId)) return null;
    var vitimaAntes = findPlayer(prev, pe.targetId);
    var vitima = findPlayer(state, pe.targetId);
    var eu = findPlayer(state, myId);
    if (!vitimaAntes || !vitima || !eu) return null;
    var saiu = vitimaAntes.hand.filter(function (id) {
      return vitima.hand.indexOf(id) === -1;
    });
    if (saiu.length !== 1) return null;
    if (playerCards(eu).indexOf(saiu[0]) === -1) return null;
    return { kind: 'peguei', cardId: saiu[0], victimId: vitima.id,
      victimName: vitima.name, victimColor: vitima.color };
  }

  function markConnected(state, playerId, connected) {
    var p = findPlayer(state, playerId);
    if (p) p.connected = connected;
  }

  /* Só a última entrada da faixinha vai para a tela. Estado salvo/snapshot
     de versão anterior pode trazer várias ações acumuladas; as antigas são
     resíduo e não aparecem (nem a miniatura delas). */
  function latestRecent(state, assigned, viewerId) {
    var ra = state.recentActions;
    if (!ra || !Array.isArray(ra.lines) || !ra.lines.length) return null;
    var i = ra.lines.length - 1;
    var card = Array.isArray(ra.cards) ? ra.cards[i] : null;
    /* salva antiga guardava a carta pega com caranguejos na faixinha;
       ela é escondida e não aparece para ninguém */
    if (/^pegou uma carta do descarte/.test(ra.lines[i])) card = null;
    /* v96/v114: descarte ainda não finalizado não aparece na
       faixinha de ninguém (nem miniatura), nem de quem descartou.
       Ao finalizar, a mesma entrada passa a mostrar a carta. */
    var pend = pendingDiscard(state);
    if (pend && card === pend.discardedId) {
      card = null;
    }
    return {
      playerId: ra.playerId,
      name: (findPlayer(state, ra.playerId) || {}).name || '?',
      color: assigned[ra.playerId] || null,
      lines: [ra.lines[i]],
      /* só carta pública (ver recent()); salva antiga sem o campo vira
         null, sem miniatura e sem quebrar */
      cards: [card == null ? null : card]
    };
  }

  /* v113/item 130: duplas já descidas de um jogador — a mesa (table)
     guarda as cartas na ordem em que foram baixadas, duas a duas;
     agrupar em pares para a janelinha Jogadores mostrar. Só cartas
     públicas: nada da mão de ninguém entra aqui. */
  function duplasDescidas(table) {
    var pares = [];
    var lista = Array.isArray(table) ? table : [];
    for (var i = 0; i + 1 < lista.length; i += 2) {
      pares.push([lista[i], lista[i + 1]]);
    }
    return pares;
  }

  /* Classificação do pódio de fim de partida (v115/item 132, prévia
     aprovada): 1º na frente/no alto, 2º abaixo à esquerda, 3º abaixo
     à direita e um pouco abaixo do 2º; 4º em linha discreta abaixo.
     O vencedor (winnerId — inclusive pelas 4 sereias, mesmo com total
     menor) fica em 1º sozinho; os demais ordenam pelo total e, no
     empate de total, pelos pontos da última rodada (o desempate que
     o jogo já usa). Empate real no topo (tie): os empatados dividem
     o 1º lado a lado no alto e a posição seguinte pula (1º, 1º, 3º).
     Empate nas outras posições também divide a posição. Função pura
     sobre a visão (players/history/winnerId/tie) para poder testar. */
  function podioPartida(view) {
    var players = (view && view.players) || [];
    var history = (view && view.history) || [];
    var last = history.length ? (history[history.length - 1].scores || []) : [];
    var gainedOf = function (id) {
      var g = 0;
      last.forEach(function (sc) { if (sc.playerId === id) g = sc.gained || 0; });
      return g;
    };
    var rows = players.map(function (p, i) {
      return { id: p.id, name: p.name, color: p.color, total: p.total || 0,
        gained: gainedOf(p.id), ordem: i, posicao: null, slot: null };
    });
    var winnerId = view && view.winnerId ? view.winnerId : null;
    rows.sort(function (a, b) {
      if (winnerId) {
        if (a.id === winnerId) return -1;
        if (b.id === winnerId) return 1;
      }
      return (b.total - a.total) || (b.gained - a.gained) ||
        (a.ordem - b.ordem);
    });
    var melhor = function (x, y) {
      return x.total > y.total ||
        (x.total === y.total && x.gained > y.gained);
    };
    rows.forEach(function (r, i) {
      if (winnerId && r.id === winnerId) { r.posicao = 1; return; }
      var acima = 0;
      rows.forEach(function (o) {
        if (o === r) return;
        if (winnerId && o.id === winnerId) { acima++; return; }
        if (winnerId && r.id === winnerId) return;
        if (melhor(o, r)) acima++;
      });
      r.posicao = acima + 1;
    });
    var noTopo = rows.filter(function (r) { return r.posicao === 1; }).length;
    rows.forEach(function (r, i) {
      if (noTopo >= 2 && r.posicao === 1) {
        var idxTopo = rows.slice(0, i).filter(function (o) {
          return o.posicao === 1;
        }).length;
        r.slot = noTopo >= 3
          ? ['topo-esq', 'topo-meio', 'topo-dir'][idxTopo] || 'linha'
          : ['topo-esq', 'topo-dir'][idxTopo];
      } else if (i === 0) r.slot = 'centro';
      else if (noTopo >= 2) r.slot = i === noTopo ? 'esquerda' : 'linha';
      else r.slot = ['centro', 'esquerda', 'direita', 'linha'][i] || 'linha';
    });
    return rows;
  }

  /* Revelação do vencedor antes do pódio (v140/item 159, prévia
     aprovada): os pontos de todos giram rodada a rodada até o
     acumulado de cada uma, com a coroinha sobre a última letra de
     quem lidera; na rodada final o suspense para do último para o
     primeiro. Estas funções puras montam os dados e o roteiro de
     tempos a partir da visão (players/history/winnerId/tie), para
     poder testar sem tela. */
  function revelacaoDados(view) {
    var players = (view && view.players) || [];
    var history = (view && view.history) || [];
    var reason = view && view.roundResult ? view.roundResult.reason : null;
    /* rodadas da revelação = rodadas do histórico; 4 sereias encerram
       a rodada em andamento sem pontuar: ela entra como rodada final
       com os totais como estão. Sem histórico (encerrar na 1ª rodada
       ou sereias nela), uma rodada final só, com os totais atuais. */
    var rodadas = history.map(function (h, i) {
      return { numero: h.round || i + 1, scores: h.scores || [] };
    });
    if (reason === 'sereias' || !rodadas.length) {
      rodadas.push({
        numero: (view && view.round) ||
          (rodadas.length ? rodadas[rodadas.length - 1].numero + 1 : 1),
        scores: players.map(function (p) {
          return { playerId: p.id, total: p.total || 0 };
        })
      });
    }
    var rows = podioPartida(view);
    var porId = {};
    rows.forEach(function (r) { porId[r.id] = r; });
    var jogadores = players.map(function (p) {
      var acumulados = [], ultimo = 0;
      rodadas.forEach(function (r) {
        var sc = r.scores.filter(function (x) {
          return x.playerId === p.id;
        })[0];
        if (sc && typeof sc.total === 'number') ultimo = sc.total;
        acumulados.push(ultimo);
      });
      var row = porId[p.id] || {};
      return { id: p.id, name: p.name, color: p.color,
        acumulados: acumulados, total: acumulados[acumulados.length - 1],
        posicao: row.posicao || null, slot: row.slot || 'linha' };
    });
    /* na tela, ordem alfabética (a chegada é de baixo para cima) */
    jogadores.sort(function (a, b) {
      return String(a.name).localeCompare(String(b.name), 'pt-BR');
    });
    /* líder de cada rodada para a coroinha: maior acumulado; no
       empate, a coroa fica com quem já a tinha (se estiver entre os
       empatados) ou nasce no primeiro empatado em ordem alfabética */
    var lideres = [], liderAnterior = null;
    rodadas.forEach(function (r, i) {
      var maior = null;
      jogadores.forEach(function (j) {
        if (maior === null || j.acumulados[i] > maior) {
          maior = j.acumulados[i];
        }
      });
      var empatados = jogadores.filter(function (j) {
        return j.acumulados[i] === maior;
      });
      var lider = empatados.filter(function (j) {
        return j.id === liderAnterior;
      })[0] || empatados[0];
      liderAnterior = lider ? lider.id : null;
      lideres.push(liderAnterior);
    });
    var campeoes = jogadores.filter(function (j) {
      return j.posicao === 1;
    });
    var quarto = jogadores.filter(function (j) {
      return jogadores.length === 4 && j.posicao === 4;
    })[0] || null;
    return {
      jogadores: jogadores,
      numerosRodadas: rodadas.map(function (r) { return r.numero; }),
      totalRodadas: rodadas.length,
      lideres: lideres,
      campeoes: campeoes.map(function (j) { return j.id; }),
      quartoId: quarto ? quarto.id : null,
      winnerId: (view && view.winnerId) || null,
      tie: !!(view && view.tie)
    };
  }

  /* Roteiro de tempos da rodada final (prévia aprovada): para do
     último para o primeiro; quem para apaga e desce. Fora do duelo,
     o último para aos 2,4s e o seguinte aos 4,2s. Sobrando 1º×2º,
     cada ponto leva MEIO SEGUNDO para os dois; o campeão gira
     devagar só até passar o 2º por 1 ponto e dali acelera rápido
     ao total (vencedor já declarado). Empate no topo: os campeões
     param juntos por último. Vencedor pelas sereias com total
     menor: para por último do mesmo jeito, sem virada. Devolve,
     por jogador, os trechos [ms, valor, tipo] do giro e o instante
     em que para. */
  function revelacaoRoteiroFinal(dados) {
    var indice = dados.totalRodadas - 1;
    var anterior = function (j) {
      return indice > 0 ? j.acumulados[indice - 1] : 0;
    };
    var grupos = [];
    dados.jogadores.slice()
      .sort(function (a, b) { return b.posicao - a.posicao; })
      .forEach(function (j) {
        var g = grupos[grupos.length - 1];
        if (g && g.posicao === j.posicao) g.jogadores.push(j);
        else grupos.push({ posicao: j.posicao, jogadores: [j] });
      });
    /* duelo: campeão + 2º colocado. Empate no topo: o duelo é
       entre os campeões empatados e os demais param antes,
       apagando em ordem */
    var empatadosTopo = grupos[grupos.length - 1].jogadores.length > 1;
    var duelo = empatadosTopo ? grupos.slice(-1) : grupos.slice(-2);
    var foraDuelo = grupos.slice(0, grupos.length - duelo.length);
    var trechos = {}, paradas = {};
    foraDuelo.forEach(function (g, i) {
      var para = 2400 + i * 1800;
      g.jogadores.forEach(function (j) {
        trechos[j.id] = [[para, j.total, 'suspense']];
        paradas[j.id] = para;
      });
    });
    /* o duelo começa quando o último fora dele para (4,2s na
       prévia de 4 jogadores); com 2 jogadores, aos 1,6s */
    var inicioDuelo = foraDuelo.length
      ? 2400 + (foraDuelo.length - 1) * 1800 : 1600;
    var campeoes = duelo[duelo.length - 1].jogadores;
    var segundos = duelo.length > 1 ? duelo[0].jogadores : [];
    var totalSegundo = segundos.length
      ? Math.max.apply(null, segundos.map(function (j) { return j.total; }))
      : null;
    var virada = null;
    if (campeoes.length === 1 && totalSegundo !== null &&
        campeoes[0].total > totalSegundo + 1) {
      virada = totalSegundo + 1;
    }
    /* valor com que cada um entra no duelo: faltando 5,5 pontos
       para o alvo do duelo (total do 2º / virada do campeão), sem
       voltar atrás do acumulado da rodada anterior */
    var entradaDuelo = function (j, alvo) {
      return Math.max(Math.min(anterior(j), alvo), alvo - 5.5);
    };
    var pontosDuelo = 0;
    segundos.forEach(function (j) {
      pontosDuelo = Math.max(pontosDuelo,
        j.total - entradaDuelo(j, j.total));
    });
    campeoes.forEach(function (j) {
      var alvo = virada !== null ? virada : j.total;
      pontosDuelo = Math.max(pontosDuelo, alvo - entradaDuelo(j, alvo));
    });
    var fimDuelo = inicioDuelo + Math.round(pontosDuelo * 500);
    segundos.forEach(function (j) {
      trechos[j.id] = [
        [inicioDuelo, entradaDuelo(j, j.total), 'suspense'],
        [fimDuelo, j.total, 'linear']
      ];
      paradas[j.id] = fimDuelo;
    });
    campeoes.forEach(function (j) {
      if (virada !== null) {
        trechos[j.id] = [
          [inicioDuelo, entradaDuelo(j, virada), 'suspense'],
          [fimDuelo, virada, 'linear'],
          [fimDuelo + 450, j.total, 'rapido']
        ];
        paradas[j.id] = fimDuelo + 450;
      } else {
        trechos[j.id] = [
          [inicioDuelo, entradaDuelo(j, j.total), 'suspense'],
          [fimDuelo, j.total, 'linear']
        ];
        paradas[j.id] = fimDuelo;
      }
    });
    return { trechos: trechos, paradas: paradas, virada: virada,
      inicioDuelo: inicioDuelo, fimDuelo: fimDuelo };
  }

  /* valor de um giro por trechos num instante (mesma conta da tela):
     'suspense' começa devagar, 'linear' ritmo constante (0,5s por
     ponto no duelo), 'rapido' freia no alvo */
  function revelacaoValorEm(trechos, de, ms) {
    var t0 = 0, v0 = de;
    for (var i = 0; i < trechos.length; i++) {
      if (ms <= trechos[i][0]) {
        var t = trechos[i][0] === t0 ? 1 :
          (ms - t0) / (trechos[i][0] - t0);
        var f = trechos[i][2] === 'linear' ? t :
          trechos[i][2] === 'rapido' ? 1 - Math.pow(1 - t, 3) :
          Math.pow(t, 1.6);
        return v0 + (trechos[i][1] - v0) * f;
      }
      t0 = trechos[i][0]; v0 = trechos[i][1];
    }
    return v0;
  }

  /* Visão de um jogador para a tela: só a própria mão aparece (o estado
     completo está no aparelho, mas a tela não mostra mãos alheias, exceto
     na revelação de fim de rodada/partida). presence: mapa id->bool local. */
  function viewFor(state, playerId, presence) {
    var me = findPlayer(state, playerId);
    var assigned = assignedPlayerColors(state);
    var current = state.players[state.current];
    /* v96/v114: para todo mundo, inclusive quem descartou, a pilha
       continua como estava até a jogada terminar (topo anterior, ou
       vazia se estava vazia, com a contagem correspondente) */
    var pendDesc = pendingDiscard(state);
    var discardsView = [state.discards[0].slice(), state.discards[1].slice()];
    if (pendDesc) {
      var pilhaView = discardsView[pendDesc.pile];
      var idxDesc = pilhaView.lastIndexOf(pendDesc.discardedId);
      if (idxDesc !== -1) pilhaView.splice(idxDesc, 1);
    }
    var myScore = me ? scoreCards(playerCards(me)) : { total: 0, items: [] };
    return {
      phase: state.phase,
      round: state.round,
      target: state.target,
      youId: playerId,
      players: state.players.map(function (p) {
        return {
          id: p.id, name: p.name, color: assigned[p.id],
          connected: presence ? !!presence[p.id] : p.connected !== false,
          total: p.total, handCount: p.hand.length, table: p.table.slice(),
          extraTurns: p.extraTurns
        };
      }),
      deckCount: state.deck.length,
      discards: discardsView,
      currentId: current ? current.id : null,
      turnPhase: state.turnPhase,
      yourHand: me ? me.hand.slice() : [],
      /* marca da última carta juntada: só a própria, e só se ela ainda
         estiver na mão (salva antiga sem o campo vira null) */
      yourLastJoinedId: (me && me.lastJoinedId != null &&
          me.hand.indexOf(me.lastJoinedId) !== -1) ? me.lastJoinedId : null,
      yourPoints: myScore.total,
      yourBreakdown: myScore.items,
      pendingDraw: (current && current.id === playerId) ? state.pendingDraw.slice() : [],
      canUndoDraw: (state.phase === 'playing' && current &&
          current.id === playerId && state.turnPhase === 'action' &&
          !state.pendingEffect && state.lastDraw &&
          state.lastDraw.playerId === playerId &&
          state.lastDraw.kind === 'discard' && me &&
          me.hand.indexOf(state.lastDraw.cardId) !== -1)
        ? { cardId: state.lastDraw.cardId, pile: state.lastDraw.pile } : null,
      canRedoKeep: (state.phase === 'playing' && current &&
          current.id === playerId && state.turnPhase === 'action' &&
          !state.pendingEffect && state.lastDraw &&
          state.lastDraw.playerId === playerId &&
          state.lastDraw.kind === 'deck' && !state.lastDraw.sealed && me &&
          me.hand.indexOf(state.lastDraw.keptId) !== -1 &&
          state.discards[state.lastDraw.pile].length > 0 &&
          state.discards[state.lastDraw.pile][
            state.discards[state.lastDraw.pile].length - 1] ===
            state.lastDraw.discardedId)
        ? { keptId: state.lastDraw.keptId,
            discardedId: state.lastDraw.discardedId,
            pile: state.lastDraw.pile } : null,
      pendingEffect: state.pendingEffect ? {
        kind: state.pendingEffect.kind,
        playerId: state.pendingEffect.playerId,
        /* roubo em fases: a tela de cada um depende da fase e de quem é
           (quem rouba / alvo / os outros). targetHandCount é só a
           quantidade, para desenhar os versos nas posições — nenhuma
           carta da mão do alvo vai para a visão de quem rouba. */
        phase: state.pendingEffect.phase || null,
        targetId: state.pendingEffect.targetId || null,
        targetHandCount: (state.pendingEffect.kind === 'shark' &&
            state.pendingEffect.targetId &&
            findPlayer(state, state.pendingEffect.targetId))
          ? findPlayer(state, state.pendingEffect.targetId).hand.length : 0,
        targets: (state.pendingEffect.kind === 'shark' &&
                  state.pendingEffect.playerId === playerId &&
                  (!state.pendingEffect.phase ||
                   state.pendingEffect.phase === 'target'))
          ? sharkTargets(state, playerId) : []
      } : null,
      ultimaChance: state.ultimaChance ? {
        bettorId: state.ultimaChance.bettorId,
        remaining: state.ultimaChance.remaining.slice()
      } : null,
      recentActions: latestRecent(state, assigned, playerId),
      log: state.log.slice(-60),
      history: state.history,
      roundResult: (state.phase === 'roundEnd' || state.phase === 'matchEnd')
        ? state.roundResult : null,
      winnerId: state.winnerId,
      tie: state.tie
    };
  }

  /* ---------------- Relay público criptografado (MQTT) ----------------
   * Quem cria a sala gera um segredo de 128 bits que só vai no convite
   * (código/QR Code). Os nomes dos tópicos MQTT são derivados de
   * SHA-256(segredo) — o segredo nunca aparece no tópico — e cada mensagem
   * é cifrada com AES-GCM usando o segredo como chave, então o servidor
   * público só repassa texto cifrado. Todos publicam e escutam o mesmo
   * tópico da sala (peer-to-peer); up/down são os tópicos antigos, só para
   * detectar quem ainda está numa versão anterior.
   *
   * Servidor (broker): quem cria tenta os servidores na ordem da lista e
   * fica no primeiro que responder; o índice desse servidor vai no convite.
   * Quem entra conecta SOMENTE nesse servidor (com reconexão automática):
   * cair para outro servidor não adiantaria, porque celulares em servidores
   * diferentes nunca se encontram.
   */
  var BROKERS = [
    'wss://broker.emqx.io:8084/mqtt',
    'wss://broker.hivemq.com:8884/mqtt',
    'wss://test.mosquitto.org:8081/mqtt'
  ];

  var B64URL_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  function bytesToB64url(bytes) {
    var out = '';
    for (var i = 0; i < bytes.length; i += 3) {
      var a = bytes[i], b = bytes[i + 1], c = bytes[i + 2];
      out += B64URL_CHARS[a >> 2];
      out += B64URL_CHARS[((a & 3) << 4) | ((b || 0) >> 4)];
      if (b != null) out += B64URL_CHARS[((b & 15) << 2) | ((c || 0) >> 6)];
      if (c != null) out += B64URL_CHARS[c & 63];
    }
    return out;
  }
  function b64urlToBytes(text) {
    var clean = String(text || '').replace(/[^A-Za-z0-9_-]/g, '');
    var bytes = [], acc = 0, bits = 0;
    for (var i = 0; i < clean.length; i++) {
      var v = B64URL_CHARS.indexOf(clean[i]);
      if (v === -1) continue;
      acc = (acc << 6) | v; bits += 6;
      if (bits >= 8) { bits -= 8; bytes.push((acc >> bits) & 255); }
    }
    return new Uint8Array(bytes);
  }
  function randomBytes(n) {
    var bytes = new Uint8Array(n);
    global.crypto.getRandomValues(bytes);
    return bytes;
  }
  function randomHex(nBytes) {
    return Array.prototype.map.call(randomBytes(nBytes), function (b) {
      return ('0' + b.toString(16)).slice(-2);
    }).join('');
  }

  /* Convite: "<índice do servidor>.<segredo em base64url>" */
  function encodeInvite(secretBytes, brokerIndex) {
    return brokerIndex + '.' + bytesToB64url(secretBytes);
  }
  function decodeInvite(text) {
    var raw = String(text || '').trim();
    var m = raw.match(/entrar=([0-9]+\.[A-Za-z0-9_-]+)/) ||
            raw.match(/^([0-9]+\.[A-Za-z0-9_-]+)$/);
    if (!m) throw new Error('Esse convite não é um convite do jogo.');
    var dot = m[1].indexOf('.');
    var brokerIndex = Number(m[1].slice(0, dot));
    var secret = b64urlToBytes(m[1].slice(dot + 1));
    if (!(brokerIndex >= 0 && brokerIndex < BROKERS.length) || secret.length !== 16) {
      throw new Error('Convite incompleto ou danificado.');
    }
    return { brokerIndex: brokerIndex, secret: secret };
  }
  function inviteUrl(baseUrl, secretBytes, brokerIndex) {
    /* ?v=N força o celular de quem entra a buscar a página nova em vez de
       uma cópia antiga guardada; o convite vai no #fragmento */
    return String(baseUrl).split('#')[0].split('?')[0] +
      '?v=' + VERSAO_ATUAL + '#entrar=' +
      encodeInvite(secretBytes, brokerIndex);
  }

  /* Código curto da sala: 3 letras (pedidos dele — cinco não é
     necessário; e sempre letras, nunca números nem caractere especial,
     v98), sem letras ambíguas (I/L/O ficam fora, pela legibilidade). O
     código é independente do segredo da sala: nasce sorteado, fica
     guardado na partida salva, viaja entre os pares e pode ser trocado
     pela setinha ↻ sem desconectar ninguém. Códigos antigos (de 5
     caracteres, e os de 3 com número gerados até a v97) continuam
     aceitos na entrada e ao retomar partida salva, para não quebrar
     sala existente — mas código novo nunca sai com número. Como 3
     letras colidem mais (23^3), quem gera confere antes se o código
     está livre e quem entra pelo código confere os candidatos (ver
     chooseCodeCandidates): se houver mais de uma sala com o mesmo código,
     ele escolhe pela lista de quem já está nela, sem cair na sala errada. */
  var ROOM_CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ';
  /* Alfabeto antigo (com números): só para reconhecer código já
     existente — entrada, partida salva e código derivado antigo. */
  var ROOM_CODE_CHARS_ANTIGO = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  function normalizeRoomCode(text) {
    var clean = String(text || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (clean.length !== 3 && clean.length !== 5) return null;
    for (var i = 0; i < clean.length; i++) {
      if (ROOM_CODE_CHARS_ANTIGO.indexOf(clean[i]) === -1) return null;
    }
    return clean;
  }
  function randomRoomCode() {
    var bytes = randomBytes(3), code = '';
    for (var i = 0; i < 3; i++) {
      code += ROOM_CODE_CHARS[bytes[i] % ROOM_CODE_CHARS.length];
    }
    return code;
  }
  function sha256Bytes(parts) {
    var total = 0;
    parts.forEach(function (part) { total += part.length; });
    var buf = new Uint8Array(total), pos = 0;
    parts.forEach(function (part) { buf.set(part, pos); pos += part.length; });
    return global.crypto.subtle.digest('SHA-256', buf)
      .then(function (hash) { return new Uint8Array(hash); });
  }
  /* Código derivado do segredo: só para reconhecer o código antigo de
     5 caracteres de partidas salvas de antes da v40 (e conferir convite
     retido antigo). Salas novas sorteiam o código de 3. */
  function deriveRoomCode(secretBytes, length) {
    var wanted = length || 5;
    var prefix = new TextEncoder().encode('ssp-codigo-sala-v1:');
    function attempt(counter) {
      var parts = [prefix, secretBytes];
      if (counter) parts.push(new Uint8Array([counter]));
      return sha256Bytes(parts).then(function (hash) {
        var code = '';
        for (var i = 0; i < hash.length && code.length < wanted; i++) {
          /* rejeição p/ não enviesar: 248 = 31 x 8 */
          if (hash[i] < 248) code += ROOM_CODE_CHARS_ANTIGO[hash[i] % 31];
        }
        return code.length === wanted ? code : attempt(counter + 1);
      });
    }
    return attempt(0);
  }
  /* O convite também fica guardado (retido) num tópico derivado do hash do
     código, cifrado com chave derivada do próprio código (PBKDF2): quem
     digita o código certo encontra e abre o convite; o tópico não contém
     o código em claro nem o segredo. */
  function roomCodeTopic(code) {
    return sha256Bytes([new TextEncoder().encode('ssp-codigo-topico-v1:' + code)])
      .then(function (hash) {
        var hex = Array.prototype.map.call(hash, function (b) {
          return ('0' + b.toString(16)).slice(-2);
        }).join('').slice(0, 32);
        return 'ssp2/codigo/' + hex;
      });
  }
  function importCodeKey(code) {
    return global.crypto.subtle.importKey('raw',
      new TextEncoder().encode(code), 'PBKDF2', false, ['deriveKey'])
      .then(function (base) {
        return global.crypto.subtle.deriveKey(
          { name: 'PBKDF2',
            salt: new TextEncoder().encode('ssp-codigo-chave-v1'),
            iterations: 100000, hash: 'SHA-256' },
          base, { name: 'AES-GCM', length: 256 }, false,
          ['encrypt', 'decrypt']);
      });
  }
  /* Conteúdo retido do código (v40): JSON com o convite, o próprio
     código, quando foi publicado (ts), quem já está na sala e a fase —
     é o que permite conferir colisão: código de 3 caracteres pode ter
     duas salas, e quem entra escolhe pela lista de nomes em vez de cair
     na errada. Código trocado pela setinha ↻ deixa um aviso de revogado
     no código antigo, para quem digitar o antigo receber mensagem clara.
     Retido antigo (antes da v40) era só o texto do convite: continua
     abrindo, com ts 0 (o mais velho na comparação). */
  function encryptInviteForCode(code, inviteText, meta) {
    var iv = randomBytes(12);
    var inner = JSON.stringify({
      v: 4, invite: inviteText || null, code: code,
      ts: (meta && meta.ts) || Date.now(),
      revogado: !!(meta && meta.revogado),
      nomes: (meta && meta.nomes) || [],
      fase: (meta && meta.fase) || null
    });
    return importCodeKey(code).then(function (key) {
      return global.crypto.subtle.encrypt(
        { name: 'AES-GCM', iv: iv,
          additionalData: new TextEncoder().encode('ssp-codigo-convite-v1') },
        key, new TextEncoder().encode(inner));
    }).then(function (cipher) {
      return JSON.stringify({ v: 3, iv: bytesToB64url(iv),
        data: bytesToB64url(new Uint8Array(cipher)) });
    });
  }
  function decryptInviteWithCode(code, text) {
    var env;
    try { env = JSON.parse(text); } catch (e) { return Promise.resolve(null); }
    if (!env || env.v !== 3 || typeof env.iv !== 'string' ||
        typeof env.data !== 'string') return Promise.resolve(null);
    return importCodeKey(code).then(function (key) {
      return global.crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: b64urlToBytes(env.iv),
          additionalData: new TextEncoder().encode('ssp-codigo-convite-v1') },
        key, b64urlToBytes(env.data));
    }).then(function (plain) {
      var texto = new TextDecoder().decode(plain);
      try {
        var inner = JSON.parse(texto);
        if (inner && inner.v === 4) {
          return { invite: inner.invite || null, code: inner.code || code,
            ts: inner.ts || 0, revogado: !!inner.revogado,
            nomes: Array.isArray(inner.nomes) ? inner.nomes : [],
            fase: inner.fase || null };
        }
      } catch (e) { /* retido antigo: texto puro do convite */ }
      return { invite: texto, code: code, ts: 0, revogado: false,
        nomes: [], fase: null };
    }).catch(function () { return null; }); // código errado/adulterado
  }
  /* Dos convites retidos encontrados nos servidores para um código,
     decide: salas distintas (segredos diferentes) viram candidatos —
     quem entra escolhe se houver mais de uma; aviso de código trocado
     mais novo que qualquer convite significa código antigo revogado.
     Convite velho de sala encerrada perde para o republicado há pouco
     (quem está na sala republica a cada minuto). */
  function chooseCodeCandidates(candidates) {
    var porSegredo = {}, revogadoTs = -1;
    (candidates || []).forEach(function (c) {
      if (!c) return;
      if (c.revogado) {
        if ((c.ts || 0) > revogadoTs) revogadoTs = c.ts || 0;
        return;
      }
      if (!c.invite) return;
      var segredo;
      try { segredo = bytesToB64url(decodeInvite(c.invite).secret); }
      catch (e) { return; }
      if (!porSegredo[segredo] || (c.ts || 0) > (porSegredo[segredo].ts || 0)) {
        porSegredo[segredo] = c;
      }
    });
    var salas = Object.keys(porSegredo).map(function (k) {
      return porSegredo[k];
    }).sort(function (a, b) { return (b.ts || 0) - (a.ts || 0); });
    if (!salas.length) {
      return revogadoTs >= 0 ? { revogado: true, salas: [] }
        : { revogado: false, salas: [] };
    }
    if (revogadoTs > (salas[0].ts || 0) && salas.length === 1) {
      return { revogado: true, salas: [] };
    }
    return { revogado: false, salas: salas };
  }

  function deriveTopics(secretBytes) {
    return global.crypto.subtle.digest('SHA-256', secretBytes).then(function (hash) {
      var hex = Array.prototype.map.call(new Uint8Array(hash), function (b) {
        return ('0' + b.toString(16)).slice(-2);
      }).join('').slice(0, 32);
      return { up: 'ssp2/' + hex + '/up', down: 'ssp2/' + hex + '/down',
        sala: 'ssp2/' + hex + '/sala', room: hex };
    });
  }
  function importRoomKey(secretBytes) {
    return global.crypto.subtle.importKey('raw', secretBytes,
      { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
  }
  function envelopeAad(from, to, seq) {
    return new TextEncoder().encode(from + '|' + to + '|' + seq);
  }
  /* Envelope: campos de roteamento em claro (from/to/seq), conteúdo cifrado.
     from/to/seq também vão como dados autenticados: mexer neles invalida. */
  function encryptEnvelope(key, from, to, seq, message) {
    var iv = randomBytes(12);
    var plain = new TextEncoder().encode(JSON.stringify(message));
    return global.crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: iv, additionalData: envelopeAad(from, to, seq) },
      key, plain).then(function (cipher) {
        return JSON.stringify({
          v: 2, from: from, to: to, seq: seq,
          iv: bytesToB64url(iv), data: bytesToB64url(new Uint8Array(cipher))
        });
      });
  }
  function decryptEnvelope(key, text) {
    var env;
    try { env = JSON.parse(text); } catch (e) { return Promise.resolve(null); }
    if (!env || env.v !== 2 || typeof env.from !== 'string' ||
        typeof env.to !== 'string' || typeof env.seq !== 'number' ||
        typeof env.iv !== 'string' || typeof env.data !== 'string') {
      return Promise.resolve(null);
    }
    return global.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: b64urlToBytes(env.iv),
        additionalData: envelopeAad(env.from, env.to, env.seq) },
      key, b64urlToBytes(env.data)).then(function (plain) {
        var message = JSON.parse(new TextDecoder().decode(plain));
        return { from: env.from, to: env.to, seq: env.seq, message: message };
      }).catch(function () { return null; }); // chave errada/adulterado: descarta
  }

  /* Dedupe limitado (QoS 1 pode entregar duplicado) e guarda de sequência. */
  function makeDeduper(limit) {
    var seen = {}, order = [];
    return {
      isDuplicate: function (id) {
        if (seen[id]) return true;
        seen[id] = true; order.push(id);
        if (order.length > (limit || 500)) delete seen[order.shift()];
        return false;
      }
    };
  }
  function makeSeqGuard() {
    var lastBySender = {};
    return {
      accept: function (sender, seq) {
        if (typeof seq !== 'number') return false;
        if (lastBySender[sender] != null && seq <= lastBySender[sender]) return false;
        lastBySender[sender] = seq;
        return true;
      }
    };
  }

  /* ---------------- Peer-to-peer: estado replicado (versão 24) ----------------
   * Todos os celulares guardam o estado completo e aplicam as mesmas ações
   * na mesma ordem. Cada ação replicada leva o número de sequência da
   * partida (state.seq + 1) e o id de quem fez. Como o jogo é por turnos,
   * só o jogador da vez age (além de entrar/sair/começar/avançar), então
   * conflitos são raros: duplicada é ignorada, buraco pede sincronização
   * (snapshot de qualquer par presente) e empate de sequência (dois
   * entrando/começando ao mesmo tempo) resolve pelo menor id de ator —
   * quem perde desfaz a própria, aplica a vencedora e tenta de novo.
   * A aleatoriedade do motor usa rngState dentro do estado: mesmo estado +
   * mesma ação = mesmo resultado em todos os celulares.
   * Presença (quem está conectado) é local, fora do estado replicado. */
  /* v131/item 149: versão desta página — rodapé, convite (?v=N) e a
     verificação automática de atualização leem daqui, um lugar só. */
  var VERSAO_ATUAL = 140;
  var PROTO = 25; // 25: ação reorderHand (reordenar a própria mão, replicada p/ valer no roubo por posição); 24: descartar não passa a vez dentro da ação (contagem de 3s p/ desfazer na tela dele; endTurn só ao zerar)
  function cloneJson(o) { return JSON.parse(JSON.stringify(o)); }
  function sanitizeState(state) {
    var copy = cloneJson(state);
    if (typeof copy.seq !== 'number') copy.seq = 0;
    if (!Array.isArray(copy.history)) copy.history = [];
    if (copy.recentActions &&
        (!Array.isArray(copy.recentActions.lines) ||
         !copy.recentActions.lines.length)) {
      copy.recentActions = null;
    } else if (copy.recentActions) {
      /* salva/snapshot antigo pode ter ações acumuladas na faixinha:
         fica só a última, com a carta pública dela (se houver) */
      var ultima = copy.recentActions.lines.length - 1;
      var cartaUltima = Array.isArray(copy.recentActions.cards)
        ? copy.recentActions.cards[ultima] : null;
      if (/^pegou uma carta do descarte/.test(
          copy.recentActions.lines[ultima])) cartaUltima = null;
      copy.recentActions.lines = [copy.recentActions.lines[ultima]];
      copy.recentActions.cards = [cartaUltima == null ? null : cartaUltima];
    }
    copy.players.forEach(function (p) {
      delete p.isHost; delete p.connected; delete p.guestToken;
      /* marca da última carta juntada: salva antiga não tem o campo, e
         marca de carta fora da mão não vale */
      if (!Array.isArray(p.hand) || p.hand.indexOf(p.lastJoinedId) === -1) {
        p.lastJoinedId = null;
      }
    });
    /* salva antiga: roubo pendente sem fases volta para a escolha do
       oponente; fase de embaralhar/pegar sem alvo válido também */
    if (copy.pendingEffect && copy.pendingEffect.kind === 'shark') {
      var peOld = copy.pendingEffect;
      if (!peOld.phase) { peOld.phase = 'target'; peOld.targetId = null; }
      if (peOld.phase !== 'target' &&
          !copy.players.some(function (p) { return p.id === peOld.targetId; })) {
        peOld.phase = 'target'; peOld.targetId = null;
      }
    }
    ensurePlayerColors(copy); // snapshot/salva antiga já sai com cores
    /* v138/item 157: rngExtra válido é 3 números; salva antiga sem
       ele fica sem (o motor expande a semente antiga ao sortear) */
    if (!Array.isArray(copy.rngExtra) || copy.rngExtra.length !== 3 ||
        copy.rngExtra.some(function (w) { return typeof w !== 'number'; })) {
      delete copy.rngExtra;
    }
    if (typeof copy.rngState !== 'number') copy.rngState = 0;
    return copy;
  }
  /* Partida salva antiga (modelo anfitrião) vira o snapshot inicial do
     modelo novo: mesmo estado, sem selos/tokens, sequência zerada. */
  function convertLegacyState(state) {
    if (!state || !state.players || !state.players.length) return null;
    var copy = sanitizeState(state);
    copy.seq = 0;
    return copy;
  }
  /* Decide como quem chega entra, a partir do snapshot recebido. */
  function planJoin(state, myId, name) {
    var clean = String(name || '').trim().slice(0, 30);
    var mine = findPlayer(state, myId);
    if (mine) return { kind: 'resume', playerId: mine.id };
    var sameName = state.players.filter(function (p) {
      return p.name.toLowerCase() === clean.toLowerCase();
    })[0];
    if (sameName) return { kind: 'claim', playerId: sameName.id };
    if (state.phase !== 'lobby') {
      return { kind: 'error',
        message: 'A partida já começou e não há um jogador chamado ' +
          clean + ' nela. Confira o nome ou espere a próxima.' };
    }
    if (state.players.length >= 4) {
      return { kind: 'error', message: 'A sala já tem 4 jogadores.' };
    }
    return { kind: 'add', playerId: myId };
  }
  /* Entrada explícita (código ou QR Code) manda no destino: mesmo
     havendo partida salva de outra sala, entra na sala do convite. A
     salva só é retomada pelo botão "Continuar partida salva" — ou pelo
     próprio código/convite dela, que é a mesma sala. */
  function entryDestination(saved, invite) {
    if (!saved || !saved.secret || !invite || !invite.secret) {
      return 'sem-salva';
    }
    return saved.secret === bytesToB64url(invite.secret)
      ? 'mesma-sala' : 'outra-sala';
  }
  /* O convite encontrado pelo código tem que ser mesmo daquele código:
     no formato novo o próprio conteúdo retido diz o código; no antigo,
     o código de 5 derivado do segredo tem que ser o digitado. */
  function inviteMatchesCode(code, found) {
    var normalized = normalizeRoomCode(code);
    if (!normalized || !found) return Promise.resolve(false);
    if (typeof found === 'object') {
      return Promise.resolve(normalizeRoomCode(found.code) === normalized &&
        !found.revogado && !!found.invite);
    }
    var invite;
    try { invite = decodeInvite(found); }
    catch (e) { return Promise.resolve(false); }
    return deriveRoomCode(invite.secret).then(function (derived) {
      return derived === normalized;
    }).catch(function () { return false; });
  }

  function makePeer(opts) {
    var peer = {
      peerId: opts.peerId,
      myId: opts.myId || opts.peerId,
      name: opts.name || 'Jogador',
      state: null,
      presence: {}, // playerId -> {name, peer, last, offline}
      joined: false
    };
    var send = opts.send || function () {};
    var onChange = opts.onChange || function () {};
    var onPresence = opts.onPresence || function () {};
    var onIncompatible = opts.onIncompatible || function () {};
    var getRoomCode = opts.getRoomCode || function () { return null; };
    var onRoomCode = opts.onRoomCode || function () {};
    var now = opts.now || function () { return Date.now(); };
    var buffer = {}; // seq -> mensagem de ação esperando o buraco fechar
    var lastApplied = null; // {seq, actor, action, prev} p/ resolver empate
    var syncWanted = false;

    function emit(to, msg) {
      msg.proto = PROTO;
      send(to, msg);
    }
    peer.emit = emit;
    peer.seq = function () { return peer.state ? peer.state.seq : -1; };

    peer.setGenesis = function (state) {
      peer.state = sanitizeState(state);
      peer.joined = true;
      lastApplied = null;
      buffer = {};
      syncWanted = false;
      onChange(peer.state, { kind: 'genesis' });
    };
    peer.adoptSnapshot = function (state) {
      peer.state = sanitizeState(state);
      lastApplied = null;
      syncWanted = false;
      onChange(peer.state, { kind: 'snapshot' });
      processBuffer();
    };
    function codigoAtual() {
      var c = getRoomCode();
      return c && c.code ? { roomCode: c.code, roomCodeTs: c.ts || 0 } : {};
    }
    peer.requestSync = function (force) {
      if (syncWanted && !force) return;
      syncWanted = true;
      emit('todos', Object.assign({ type: 'sync-request',
        playerId: peer.myId, name: peer.name, haveSeq: peer.seq() },
        codigoAtual()));
    };
    peer.announcePresence = function (to) {
      emit(to || 'todos', Object.assign({ type: 'presenca',
        playerId: peer.myId, name: peer.name, seq: peer.seq() },
        codigoAtual()));
    };
    /* código trocado pela setinha ↻: avisa todos na sala, sem mexer no
       estado do jogo nem desconectar ninguém */
    peer.announceRoomCode = function (code, ts) {
      emit('todos', { type: 'codigo-novo', playerId: peer.myId,
        name: peer.name, roomCode: code, roomCodeTs: ts || Date.now() });
    };
    peer.askPresence = function () {
      emit('todos', { type: 'quem-esta-ai', playerId: peer.myId,
        name: peer.name });
    };
    peer.announceLeave = function () {
      emit('todos', { type: 'sair', playerId: peer.myId, name: peer.name });
    };

    function commit(trial, actor, action, prev) {
      peer.state = trial;
      lastApplied = { seq: trial.seq, actor: actor, action: cloneJson(action),
        prev: prev };
      syncWanted = false;
      onChange(peer.state, { kind: 'action', actor: actor, action: action });
    }
    /* Aplica localmente (validando numa cópia) e transmite p/ os outros. */
    peer.doAction = function (action) {
      if (!peer.state) return err('Ainda sincronizando com a sala…');
      var trial = cloneJson(peer.state);
      var result = applyAction(trial, peer.myId, action);
      if (!result.ok) return result;
      var prev = peer.state;
      trial.seq = prev.seq + 1;
      commit(trial, peer.myId, action, prev);
      emit('todos', { type: 'acao', seq: trial.seq, actor: peer.myId,
        playerId: peer.myId, name: peer.name, action: cloneJson(action) });
      processBuffer();
      return result;
    };

    function applyRemote(msg) {
      var trial = cloneJson(peer.state);
      var result = applyAction(trial, msg.actor, msg.action);
      if (!result.ok) { peer.requestSync(true); return false; }
      var prev = peer.state;
      trial.seq = msg.seq;
      commit(trial, msg.actor, msg.action, prev);
      return true;
    }
    function processBuffer() {
      if (!peer.state) return;
      var next = buffer[peer.state.seq + 1];
      while (next) {
        delete buffer[next.seq];
        if (!applyRemote(next)) return;
        next = buffer[peer.state.seq + 1];
      }
      /* descarta o que já ficou para trás */
      Object.keys(buffer).forEach(function (k) {
        if (Number(k) <= peer.state.seq) delete buffer[k];
      });
    }
    function handleAction(msg) {
      if (typeof msg.seq !== 'number' || !msg.action) return;
      if (!peer.state) {
        buffer[msg.seq] = msg;
        peer.requestSync();
        return;
      }
      if (msg.seq === peer.state.seq + 1) {
        applyRemote(msg);
        processBuffer();
        return;
      }
      if (msg.seq > peer.state.seq + 1) {
        buffer[msg.seq] = msg;
        peer.requestSync();
        return;
      }
      /* seq <= atual: duplicada — ou empate de sequência com outra ação */
      if (msg.seq === peer.state.seq && lastApplied &&
          msg.actor !== lastApplied.actor &&
          JSON.stringify(msg.action) !== JSON.stringify(lastApplied.action) &&
          String(msg.actor) < String(lastApplied.actor)) {
        /* a outra vence: desfaz a minha, aplica a dela, tento de novo */
        var mine = lastApplied;
        peer.state = mine.prev;
        lastApplied = null;
        if (applyRemote(msg) && mine.actor === peer.myId) {
          peer.doAction(mine.action); // se ainda valer, volta com seq novo
        }
        processBuffer();
      }
    }

    peer.receive = function (from, msg) {
      if (!msg || msg.proto !== PROTO) { onIncompatible(from, msg); return; }
      var presenceWasKnown = !!(msg.playerId && peer.presence[msg.playerId] &&
        !peer.presence[msg.playerId].offline);
      if (msg.playerId) {
        var before = peer.presence[msg.playerId];
        peer.presence[msg.playerId] = {
          name: msg.name || (before && before.name) || '?',
          peer: from, last: now(), offline: msg.type === 'sair'
        };
        if (msg.type === 'presenca' || msg.type === 'sair') onPresence(peer.presence);
      }
      if (msg.roomCode) onRoomCode(msg.roomCode, msg.roomCodeTs || 0, from);
      switch (msg.type) {
        case 'codigo-novo':
          break; // tratado acima, pelo onRoomCode
        case 'acao':
          handleAction(msg);
          break;
        case 'sync-request':
          if (peer.state && from !== peer.peerId) {
            emit(from, Object.assign({ type: 'snapshot',
              playerId: peer.myId, name: peer.name, seq: peer.state.seq,
              state: sanitizeState(peer.state) }, codigoAtual()));
          }
          break;
        case 'snapshot':
          if (msg.state && (!peer.state || msg.seq > peer.state.seq)) {
            peer.adoptSnapshot(msg.state);
          }
          break;
        case 'quem-esta-ai':
          if (peer.state && peer.joined) peer.announcePresence(from);
          break;
        case 'presenca':
          /* quem acabou de aparecer recebe minha presença de volta */
          if (!presenceWasKnown && peer.state && peer.joined &&
              msg.playerId !== peer.myId) {
            peer.announcePresence(from);
          }
          break;
        case 'sair':
          break;
        default:
          break;
      }
    };
    return peer;
  }

  var api = {
    TYPE_NAMES: TYPE_NAMES, COLOR_NAMES: COLOR_NAMES, PRESET_NAMES: PRESET_NAMES,
    TARGETS: TARGETS, cardType: cardType, cardColor: cardColor, cardLabel: cardLabel,
    scoreCards: scoreCards, colorBonus: colorBonus,
    createGame: createGame, applyAction: applyAction, viewFor: viewFor,
    duplasDescidas: duplasDescidas, podioPartida: podioPartida,
    revelacaoDados: revelacaoDados,
    revelacaoRoteiroFinal: revelacaoRoteiroFinal,
    revelacaoValorEm: revelacaoValorEm,
    nextRoundFirstIndex: nextRoundFirstIndex,
    vencedorPorPlacar: vencedorPorPlacar,
    markConnected: markConnected, allCardCount: allCardCount,
    playerPoints: playerPoints, sharkTargets: sharkTargets,
    stolenFromMe: stolenFromMe, stolenByMe: stolenByMe,
    BROKERS: BROKERS, bytesToB64url: bytesToB64url, b64urlToBytes: b64urlToBytes,
    encodeInvite: encodeInvite, decodeInvite: decodeInvite, inviteUrl: inviteUrl,
    deriveTopics: deriveTopics, importRoomKey: importRoomKey,
    ROOM_CODE_CHARS: ROOM_CODE_CHARS, normalizeRoomCode: normalizeRoomCode,
    deriveRoomCode: deriveRoomCode, roomCodeTopic: roomCodeTopic,
    encryptInviteForCode: encryptInviteForCode,
    decryptInviteWithCode: decryptInviteWithCode,
    encryptEnvelope: encryptEnvelope, decryptEnvelope: decryptEnvelope,
    makeDeduper: makeDeduper, makeSeqGuard: makeSeqGuard,
    PROTO: PROTO, makePeer: makePeer, planJoin: planJoin,
    entryDestination: entryDestination, inviteMatchesCode: inviteMatchesCode,
    randomRoomCode: randomRoomCode,
    chooseCodeCandidates: chooseCodeCandidates,
    PLAYER_COLORS: PLAYER_COLORS, DEFAULT_PLAYER_COLORS: DEFAULT_PLAYER_COLORS,
    playerColorInfo: playerColorInfo, corEquivalente: corEquivalente,
    pickPlayerColor: pickPlayerColor,
    assignedPlayerColors: assignedPlayerColors,
    ensurePlayerColors: ensurePlayerColors,
    sanitizeState: sanitizeState, convertLegacyState: convertLegacyState,
    rand: rand, shuffle: shuffle
  };
  global.SSP = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;

  if (typeof document === 'undefined') return; // Node (testes): sem interface

  /* ================= Interface (navegador) ================= */
  /* v126/item 144: só modo escuro — o modo claro e o botão de tema
     foram excluídos; preferência clara guardada de versões antigas
     (ssp-tema) é ignorada e limpa. */
  try { localStorage.removeItem('ssp-tema'); } catch (e) { /* ok */ }
  var $app = document.getElementById('app');
  var $modal = document.getElementById('modal');
  var $toast = document.getElementById('toast');

  var ui = {
    role: null,          // 'peer' quando está numa sala
    myId: null,
    view: null,
    state: null,         // cópia local do estado replicado
    peer: null,          // núcleo peer-to-peer (makePeer)
    relay: null,         // transporte das mensagens (MQTT criptografado)
    relayStatus: null,   // conectando | conectado | reconectando | falhou
    pendingInvite: null, // convite vindo do QR Code (#entrar=...)
    selected: [],        // cartas da mão selecionadas p/ dupla
    keepChoice: null,    // carta comprada escolhida para ficar
    /* v91: posição na mão onde a escolhida foi solta (tracejada
       encaixa ali; ao firmar, a ordem da mão acompanha) */
    keepChoicePos: null,
    /* v89: pilha tocada antes de escolher (caminho por toque do
       descarte direto): a próxima carta comprada tocada vai para
       essa pilha e a outra entra na mão sozinha. Só interface. */
    descartarPilha: null,
    /* v89: posição da carta que ficou, para ela voar até a mão ao
       descartar a outra direto (só interface) */
    cartaFicaVoo: null,
    scanner: null,
    wakeLock: null,
    disconnected: false,
    duoDismissed: {},    // sugestões de dupla dispensadas ("Agora não")
    turnSeq: 0,          // conta as minhas vezes (chave da sugestão)
    wasMyTurn: false,
    wasMyBoats: null,    // barcos baixados por mim no último desenho
    wasRound: null,
    /* v77: já agi nesta vez (comprei/peguei/baixei dupla/efeito) —
       o aviso de vez (brilho+som+vibração) não repete dentro da
       mesma vez, mesmo se um redesenho/reconexão fizer a detecção
       parecer vez nova. Zera quando a vez sai de mim, quando outro
       jogador age, na vez extra de barcos e ao entrar/reconectar
       com estado mais novo. Só interface, não replicado. */
    jaAgiuNestaVez: false,
    suppressClickUntil: 0,
    /* cor escolhida antes de entrar (tela inicial/convite); null = ainda
       não trocou manualmente, vale o padrão do nome */
    corInicial: null,
    corInicialManual: false,
    /* placar por rodada escondido por padrão; botão "Placar" mostra/esconde
       (só interface, não replicado nem guardado) */
    placarAberto: false,
    /* v118/item 136: "Encerrar partida" no placar pede confirmação em
       dois toques no próprio botão — armado até este instante (só
       interface); segundo toque dentro do prazo encerra */
    encerrarPartidaArmadoAte: 0,
    encerrarPartidaTimer: null,
    /* pilha escolhida para consultar no efeito caranguejo (só interface,
       não replicado): só ela abre inteira; a outra continua só com o
       topo visível, como manda a regra */
    crabPile: null,
    /* carta tocada no painel do caranguejo + contagem de 3s (v49, só
       interface): tocar fora cancela a seleção e o painel fica aberto
       para escolher outra; ao zerar, crabPick + fim da vez (se não
       houver escolha real). Nada é replicado antes de zerar. */
    crabSel: null,
    /* contagem para desfazer antes de finalizar (v42; só na minha
       tela): { endsAt, duracao, declarar, timer, tick, undo, key }
       ou null; declarar=true só na contagem final de 3s depois da
       espera de decisão dos 7+ (v82). Chave da contagem cancelada
       por toque sem desfazer */
    finalizando: null,
    finalizarCancelado: null,
    /* v82: espera de decisão com 7+ (pílulas no meio da tela,
       sem contagem): { key, inicio, timers } ou null; pisco da
       pílula "Continuar a rodada". v120/item 138: apresentação
       das pílulas em cascata, protegida como o efeito de compra
       (v108): { key, inicio, saiuEm } — o relógio da cascata
       mora aqui, não no desenho, então redesenho simultâneo não
       reinicia nem apaga a animação (ver decisaoMeioHtml) */
    declararEspera: null,
    decisaoApresentacao: null,
    /* v132/item 150: pergunta da ação (faixa Usar/Agora não)
       esperando decisão — { key, inicio, timers, pulsados,
       pulsoInicio, pulsandoAte, pulsoTimer, saiuEm } ou null.
       O relógio dos pulsos (10s/30s/1min) mora aqui, fora do
       desenho: redesenho simultâneo não apaga nem reinicia
       pulso nem marcos (ver atualizarAcaoEspera) */
    acaoEspera: null,
    /* v134/item 152: aviso passageiro do "Mais uma vez de cada"
       — { key, inicio, saiuEm, timer } ou null. O relógio mora
       aqui, fora do desenho: redesenho simultâneo recria o
       aviso com atraso negativo e não repete nem apaga no meio
       (ver ultimaChanceHtml) */
    ultimaChanceAviso: null,
    /* v139/item 158: aviso "efeito impossivel" (baixou a dupla na
       mao, sem passar pela faixa) segurando a contagem ate ser
       lido — { ate, timer, key } ou null, so interface */
    semEfeitoAviso: null,
    declararPiscandoAte: 0,
    declararPiscoTimer: null,
    /* v102/item 118: efeito de dupla feito (peixe, caranguejo ou
       tubarão) não deixa botão "Finalizar jogada" esperando — a
       ação já foi feita, então a jogada entra direto no fluxo
       comum: contagem regressiva de 3s, ou espera de decisão com
       7+. (Reverte a espera manual da v95.) */
    /* v95/item 110: animação da compra correndo até este instante:
       as cartas reais compradas ficam ocultas e intocáveis até os
       clones pousarem (antes apareciam no meio antes do efeito,
       e um redesenho no meio perdia o opacity:0 dos botões). */
    compraAnimandoAte: 0,
    compraAnimacaoTimer: null,
    /* v108/item 124: efeito de compra protegido — guarda origem +
       ids das compradas até o voo terminar; se um empate de ações
       desfizer/reaplicar a compra no meio, o efeito recomeça
       inteiro quando a mesma escolha voltar. */
    compraEfeito: null,
    /* v97/item 112: fim de rodada com som + borda piscando, uma vez
       por rodada. fimRodadaFaseAnterior é a fase do desenho anterior
       (null ao entrar/voltar ao início: entrar numa rodada/partida
       já encerrada só marca, não anuncia) e fimRodadaAnunciada é a
       chave da rodada já anunciada, para redesenho/reconexão/
       snapshot da mesma rodada não repetir. Só interface. */
    fimRodadaFaseAnterior: null,
    fimRodadaAnunciada: null,
    /* v115/item 132: pódio de fim de partida — chave do pódio cuja
       subida/confetes já animaram neste aparelho; redesenho não
       reanima (o HTML é refeito a cada desenho) e reconectar com a
       partida já encerrada mostra o pódio parado, sem fanfarra. */
    podioAnimado: null,
    /* v140/item 159: revelação do vencedor + pódio em tela cheia
       — véu persistente fora do $app, relógios e nós da animação
       morando aqui, fora do desenho: redesenho simultâneo não
       reinicia nem apaga a apresentação no meio; tocar no pódio
       final fecha (fechado) e revela o resultado atrás. */
    podioTela: null,
    /* toque em área livre do bloco da mão durante a contagem (v59):
       espera para saber se é toque (cancela a contagem) ou arrasto
       vertical (sobe/desce o bloco, contagem continua, igual à alça) */
    contagemToqueLivre: null,
    /* respiro depois de cancelar a contagem comum por toque sem
       desfazer (v54; nesse estado aparece o botão "Finalizar
       jogada", v78): timer curto que recomeça a contagem sozinho —
       a vez nunca trava sem saída. Com 7+ não há respiro: vale a
       espera de decisão da v82 (declararEspera). */
    finalizarRespiro: null,
    /* roubo: posição tocada para trocar ao embaralhar (só interface) e
       chave do aviso sonoro já tocado para o alvo não repetir a cada
       redesenho */
    sharkSwapSel: null,
    sharkAlertKey: null,
    /* roubo com um alvo só (v53, só interface): chave do direcionamento
       automático já agendado, para não disparar duas vezes */
    sharkAutoKey: null,
    /* avisos de carta roubada de mim (só interface, só na minha tela):
       fila para não perder o aviso se outro pop-up estiver aberto */
    rouboAvisos: [],
    rouboAtual: null,
    /* v69: o aviso da carta adquirida (ladrão) some sozinho depois de
       alguns segundos se ele não tocar; o da vítima espera o toque */
    rouboTimer: null,
    /* pop-up "de onde vêm seus pontos" aberto (só interface): tocar nos
       pontos da barra da mão abre; se os pontos mudarem com ele aberto,
       o conteúdo se atualiza no redesenho */
    pontosAberto: false,
    /* jogadores em janela pop-up (v60, só interface): escondidos por
       padrão para a mesa ganhar o espaço do bloco; a palavra
       "Jogadores" no bloco da rodada abre/fecha, toque fora fecha.
       Aberto, o conteúdo se atualiza nos redesenhos (vez, cartas,
       desconectado). No saguão a lista continua no bloco da sala. */
    jogadoresAberto: false,
    /* v63: a janelinha some sozinha depois de ~4 segundos (saída
       suave), sem precisar tocar de novo; tocar em Jogadores reabre/
       reinicia, toque fora fecha, e interagir dentro (dedo nela,
       reconectar, trocar cor) segura/reinicia a contagem. */
    jogadoresTimer: null,
    jogadoresSaindo: false,
    /* v113/item 130: dentro da janelinha, tocar na quantidade de
       cartas de um jogador abre o submenu com as duplas que ele já
       desceu (jogadoresDuplasId); tocar numa dupla mostra as duas
       um pouco maiores na frente (jogadoresDuplaAberta = índice do
       par). Com submenu ou dupla abertos, a janelinha não some
       sozinha por baixo deles. */
    jogadoresDuplasId: null,
    jogadoresDuplaAberta: null,
    /* mão expansível (v55, só interface, lembrado na sessão): arrastar
       a alça do bloco "Sua mão" para cima abre espaço e as cartas se
       realocam em fileiras; para baixo recolhe à fileira única.
       maoAltura = altura (px) da área das cartas quando expandida.
       Nunca expande sozinho quando a mão cresce — só no gesto dele. */
    maoExpandida: false,
    maoAltura: null,
    /* mão expandida recolhe sozinha só se estiver por cima de outro
       bloco (v60, substitui a v57): 8 segundos sem nenhum
       toque/movimento na tela e o bloco abaixa devagar só até deixar
       de sobrepor qualquer bloco — pode ficar maior que o original.
       Sem sobrepor nada, fica do tamanho que ele deixou. Dedo
       encostado (mesmo parado) segura a espera — os 8s contam a
       partir de soltar o dedo. maoDescendo marca a animação de
       descida; toque/movimento nela interrompe. */
    maoIdleTimer: null,
    maoDescidaTimer: null,
    maoDescendo: false,
    /* convite (sala e pop-up): o código aparece primeiro e o QR Code só
       quando ele toca em "Mostrar QR Code" (só interface) */
    qrAberto: false,
    /* aba aberta no Como jogar: 'regras' ou 'tela' (só interface) */
    regrasAba: 'regras',
    /* bloco do topo como pop-up (v43, só interface): expandido quando a
       informação (vez/última ação) muda, recolhe sozinho depois de
       alguns segundos; topoChave guarda a última informação mostrada
       para redesenho sem novidade não reexpandir */
    topoExpandido: false,
    topoChave: null,
    topoTimer: null,
    /* v104/item 120: qual expansão da tela inicial está aberta —
       'salva' | 'entrar' | 'cores' ou null (uma por vez; abrir uma
       recolhe a outra). inicioCodigo guarda o código digitado para
       redesenho não apagar o que a pessoa já escreveu. */
    inicioAberto: null,
    inicioCodigo: ''
  };
  try {
    /* cor guardada da paleta antiga (azul claro/cinza) migra para a
       equivalente nova (azul/preto), mantendo a escolha manual */
    var corGuardada = corEquivalente(localStorage.getItem('ssp-cor'));
    if (corGuardada) {
      ui.corInicial = corGuardada;
      ui.corInicialManual = true;
    }
  } catch (e) { /* sem localStorage: segue sem cor guardada */ }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  /* v133/item 151: nome do jogador na cor que ele escolheu (variante
     `texto`, legível no escuro). Vale para todo lugar onde o nome
     aparece na tela; trocar a cor redesenha e o nome acompanha na
     hora, inclusive na troca com outra pessoa. A bolinha ao lado
     continua onde já existia. */
  function nomeCorHtml(nome, corId) {
    return '<span class="nome-jogador" style="color:' +
      playerColorInfo(corId).texto + '">' + esc(nome) + '</span>';
  }
  /* nome a partir do objeto do jogador ({name, color}) */
  function nomeDeHtml(p) {
    return nomeCorHtml(p ? p.name : '?', p && p.color);
  }
  /* nome a partir do id, dentro da visão */
  function nomeIdHtml(view, id) {
    var p = view && view.players
      ? view.players.filter(function (x) { return x.id === id; })[0]
      : null;
    return nomeDeHtml(p);
  }
  /* v135/item 153: nome no aviso passageiro da última rodada (fundo
     rosa-coral), direto sobre o fundo, sem fundinho/caixa atrás —
     variante `textoAviso`, bem clareada, para manter a leitura. */
  function nomeIdAvisoHtml(view, id) {
    var p = view && view.players
      ? view.players.filter(function (x) { return x.id === id; })[0]
      : null;
    return '<span class="nome-jogador" style="color:' +
      playerColorInfo(p && p.color).textoAviso + '">' +
      esc(p ? p.name : '?') + '</span>';
  }
  /* nome dentro de frase pronta (faixinha da última ação: "roubou uma
     carta de Fulano"): escapa a frase e colore cada nome de jogador
     que aparecer nela, do mais longo para o mais curto, sem colorir
     duas vezes o mesmo trecho. */
  function colorirNomesHtml(view, texto) {
    var html = esc(texto);
    if (!view || !view.players) return html;
    var jogadores = view.players.slice().sort(function (a, b) {
      return String(b.name).length - String(a.name).length;
    });
    var marcas = [];
    jogadores.forEach(function (p, i) {
      var nomeEsc = esc(p.name);
      if (!nomeEsc || html.indexOf(nomeEsc) === -1) return;
      var marca = '\u0001' + i + '\u0002';
      marcas.push({ marca: marca, html: nomeDeHtml(p) });
      html = html.split(nomeEsc).join(marca);
    });
    marcas.forEach(function (m) {
      html = html.split(m.marca).join(m.html);
    });
    return html;
  }
  /* nome no aviso momentâneo (fundo claro): variante escurecida */
  function nomeCorToastHtml(nome, corId) {
    return '<span class="nome-jogador" style="color:' +
      playerColorInfo(corId).textoToast + '">' + esc(nome) + '</span>';
  }
  /* v100/item 115 (adendo): legenda momentânea do peixe, só na tela
     de quem usou — "Uma carta foi comprada do baralho", ligeiramente
     acima do bloco da mão, sem bloquear toque e sem cobrir a pílula
     de pontos (que mora embaixo das cartas, dentro do bloco). Some
     sozinha em ~1,6s; usar peixe de novo reexibe do zero. */
  var legendaPeixeTimer = null;
  function posicionarLegendaPeixe() {
    var el = document.getElementById('legenda-peixe');
    if (!el || !el.classList.contains('show')) return;
    var mao = document.querySelector('.mao-fixa');
    var cabecalho = document.querySelector('.cabecalho');
    var topoMin = (cabecalho
      ? cabecalho.getBoundingClientRect().bottom : 0) + 8;
    var topo = mao
      ? mao.getBoundingClientRect().top - el.offsetHeight - 8
      : window.innerHeight - el.offsetHeight - 24;
    el.style.top = Math.round(Math.max(topoMin, topo)) + 'px';
  }
  function mostrarLegendaPeixe(texto, duracao) {
    var el = document.getElementById('legenda-peixe');
    if (!el) {
      el = document.createElement('div');
      el.id = 'legenda-peixe';
      el.className = 'legenda-peixe';
      el.setAttribute('role', 'status');
      el.setAttribute('aria-live', 'polite');
      document.body.appendChild(el);
    }
    el.textContent = texto || 'Uma carta foi comprada do baralho';
    el.classList.remove('show');
    void el.offsetWidth; // reinicia o fade ao usar peixe de novo
    el.classList.add('show');
    posicionarLegendaPeixe();
    /* o redesenho seguinte pode mudar a altura da mão: reposiciona */
    if (window.requestAnimationFrame) {
      window.requestAnimationFrame(posicionarLegendaPeixe);
    }
    clearTimeout(legendaPeixeTimer);
    legendaPeixeTimer = setTimeout(function () {
      el.classList.remove('show');
    }, duracao || 1600);
  }
  /* v139/item 158: baixou a dupla e o efeito era impossivel (sem
     alvo/descarte/baralho): aviso so dele, acima da mao, e a
     contagem de finalizar espera o aviso ser lido (~2,6s) — a
     rodada nao encerra atras de um Usar que nao fez nada. Depois
     do aviso, fluxo comum (contagem ou decisao dos 7+). */
  var SEM_EFEITO_AVISO_MS = 2600;
  function mostrarAvisoSemEfeito(texto, key) {
    if (ui.semEfeitoAviso && ui.semEfeitoAviso.key === key &&
        Date.now() < ui.semEfeitoAviso.ate) return;
    if (ui.semEfeitoAviso) clearTimeout(ui.semEfeitoAviso.timer);
    var aviso = { key: key, ate: Date.now() + SEM_EFEITO_AVISO_MS,
      timer: null };
    ui.semEfeitoAviso = aviso;
    mostrarLegendaPeixe(texto, SEM_EFEITO_AVISO_MS);
    aviso.timer = setTimeout(function () {
      if (ui.semEfeitoAviso === aviso) {
        ui.semEfeitoAviso = null;
        render(); // destrava a contagem/decisao
      }
    }, SEM_EFEITO_AVISO_MS + 60);
  }
  function avisoSemEfeitoAtivo() {
    return !!(ui.semEfeitoAviso && Date.now() < ui.semEfeitoAviso.ate);
  }
  /* v109/item 125: legenda momentânea do caranguejo, só para quem
     está com a ação pendente. Aparece ao entrar na ação e some em
     ~3s; sem ação dele, reaparece após 30s, depois +1min, depois
     +2min — e para (não fica constante na tela). Abrir/fechar o
     painel ou cancelar uma seleção conta como ação e reinicia a
     espera (com o texto da etapa atual); escolher a carta ou
     resolver a ação encerra os lembretes. Fica fixa logo abaixo do
     cabeçalho (acima do painel, sem cobrir as cartas dele nem
     bloquear toque), no mesmo visual da legenda do peixe. */
  var LEGENDA_CARANGUEJO_INTERVALOS = [30000, 60000, 120000];
  var LEGENDA_CARANGUEJO_DURACAO = 3000;
  var legendaCaranguejo = null; /* {key, etapa, timer, hideTimer,
    ativa, encerrada} — etapa é o próximo intervalo a usar */
  var legendaCaranguejoPrimeiroDesenho = true;
  function textoLegendaCaranguejo() {
    return ui.crabPile == null
      ? 'Toque na pilha para escolher sua carta'
      : 'Toque ou arraste a carta para a sua mão';
  }
  function esconderLegendaCaranguejo() {
    var el = document.getElementById('legenda-caranguejo');
    if (el) el.classList.remove('show');
  }
  function limparTimersLegendaCaranguejo() {
    if (!legendaCaranguejo) return;
    clearTimeout(legendaCaranguejo.timer);
    clearTimeout(legendaCaranguejo.hideTimer);
    legendaCaranguejo.timer = null;
    legendaCaranguejo.hideTimer = null;
  }
  function agendarLegendaCaranguejo() {
    var st = legendaCaranguejo;
    if (!st || !st.ativa || st.encerrada) return;
    clearTimeout(st.timer);
    st.timer = null;
    if (st.etapa >= LEGENDA_CARANGUEJO_INTERVALOS.length) return;
    var espera = LEGENDA_CARANGUEJO_INTERVALOS[st.etapa];
    st.timer = setTimeout(function () {
      if (legendaCaranguejo !== st || !st.ativa || st.encerrada) return;
      st.etapa++;
      mostrarLegendaCaranguejo();
      agendarLegendaCaranguejo();
    }, espera);
  }
  function mostrarLegendaCaranguejo() {
    var el = document.getElementById('legenda-caranguejo');
    if (!el) {
      el = document.createElement('div');
      el.id = 'legenda-caranguejo';
      el.className = 'legenda-caranguejo';
      el.setAttribute('role', 'status');
      el.setAttribute('aria-live', 'polite');
      document.body.appendChild(el);
    }
    el.textContent = textoLegendaCaranguejo();
    /* com ÚLTIMA CHANCE na tela, desce para não cobrir a pílula dela */
    el.classList.toggle('abaixo-ultima-chance',
      !!(ui.view && ui.view.ultimaChance &&
         ui.view.phase === 'playing'));
    el.classList.remove('show');
    void el.offsetWidth; // reinicia o fade a cada exibição
    el.classList.add('show');
    if (legendaCaranguejo) {
      clearTimeout(legendaCaranguejo.hideTimer);
      legendaCaranguejo.hideTimer = setTimeout(
        esconderLegendaCaranguejo, LEGENDA_CARANGUEJO_DURACAO);
    }
  }
  /* ação dele dentro do caranguejo (abrir/fechar painel, cancelar
     seleção): esconde a legenda e reinicia a espera do começo */
  function acaoLegendaCaranguejo() {
    var st = legendaCaranguejo;
    if (!st || !st.ativa || st.encerrada) return;
    esconderLegendaCaranguejo();
    st.etapa = 0;
    agendarLegendaCaranguejo();
  }
  /* escolher a carta / resolver / sair: encerra de vez para esta
     ação (a chave fica guardada para a mesma ação não ressuscitar
     num redesenho, snapshot ou reconexão) */
  function encerrarLegendaCaranguejo() {
    if (!legendaCaranguejo) return;
    limparTimersLegendaCaranguejo();
    legendaCaranguejo.ativa = false;
    legendaCaranguejo.encerrada = true;
    esconderLegendaCaranguejo();
  }
  function chaveLegendaCaranguejo(view) {
    var eu = null;
    view.players.forEach(function (pl) {
      if (pl.id === view.youId) eu = pl;
    });
    var caranguejosNaMesa = eu ? eu.table.filter(function (id) {
      return cardType(id) === 'caranguejo';
    }).length : 0;
    return view.round + '|' + view.youId + '|' + caranguejosNaMesa;
  }
  /* chamado a cada desenho da mesa: entra na ação → mostra e
     agenda; redesenho da mesma ação → nada (sem duplicar timer);
     saiu da ação → esconde e pausa (empate/snapshot que desfaz e
     reaplica a mesma ação retoma a espera sem reexibir na hora);
     outra ação de caranguejo (nova dupla) → chave nova, mostra. */
  function atualizarLegendaCaranguejo(view, myTurn) {
    var primeiroDesenho = legendaCaranguejoPrimeiroDesenho;
    legendaCaranguejoPrimeiroDesenho = false;
    var minhaAcao = !!(myTurn && view.phase === 'playing' &&
      view.pendingEffect && view.pendingEffect.kind === 'crab' &&
      view.pendingEffect.playerId === view.youId);
    if (!minhaAcao) {
      if (legendaCaranguejo && legendaCaranguejo.ativa) {
        limparTimersLegendaCaranguejo();
        legendaCaranguejo.ativa = false;
        esconderLegendaCaranguejo();
      }
      return;
    }
    var key = chaveLegendaCaranguejo(view);
    if (legendaCaranguejo && legendaCaranguejo.key === key) {
      if (legendaCaranguejo.encerrada) return;
      if (!legendaCaranguejo.ativa) {
        /* mesma ação voltou (empate/snapshot/reconexão na mesma
           sessão): retoma a espera sem reexibir nem duplicar */
        legendaCaranguejo.ativa = true;
        agendarLegendaCaranguejo();
      }
      return;
    }
    limparTimersLegendaCaranguejo();
    legendaCaranguejo = { key: key, etapa: 0, timer: null,
      hideTimer: null, ativa: true, encerrada: false };
    if (primeiroDesenho) {
      /* entrou/reconectou já com a ação pendente: não ressuscita a
         legenda velha na hora; só lembra se ficar parado */
      agendarLegendaCaranguejo();
      return;
    }
    mostrarLegendaCaranguejo();
    agendarLegendaCaranguejo();
  }
  var toastTimer = null;
  function toast(msg, ms) {
    $toast.textContent = msg;
    $toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { $toast.classList.remove('show'); },
      ms || 4200);
  }
  /* mesmo aviso, com HTML já escapado (nome do jogador na cor dele) */
  function toastHtml(html, ms) {
    $toast.innerHTML = html;
    $toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { $toast.classList.remove('show'); },
      ms || 4200);
  }
  /* v131/item 149: atualização automática — o ícone da tela de
     início (web app standalone do iPhone) guarda cache HTTP e
     fechar/reabrir não buscava a versão nova. Ao abrir, e ao
     voltar para a tela (no máximo uma vez por minuto), busca o
     index.html sem cache e compara a versão publicada (?v=N dos
     arquivos) com a que está rodando. Havendo mais nova: na tela
     inicial ou na sala de espera recarrega uma vez já na versão
     nova; no meio de uma partida NÃO recarrega — só avisa uma vez
     e a atualização entra na próxima abertura fora da partida
     (voltar ao início também verifica). Anti-loop: a tentativa
     fica no sessionStorage e a mesma versão nunca recarrega duas
     vezes seguidas. Sem internet ou erro: segue normal, calado. */
  var atualizacaoUltimaChecagem = 0;
  var atualizacaoAvisada = 0; // versão nova já avisada nesta partida
  function emPartidaRolando() {
    return !!(ui.role && ui.view && ui.view.phase !== 'lobby');
  }
  function verificarAtualizacao(forcar) {
    var agora = Date.now();
    if (!forcar && agora - atualizacaoUltimaChecagem < 60000) return;
    if (typeof fetch !== 'function') return;
    atualizacaoUltimaChecagem = agora;
    fetch('index.html?verificar=' + agora, { cache: 'no-store' })
      .then(function (r) { return r && r.ok ? r.text() : null; })
      .then(function (html) {
        if (!html) return;
        var m = String(html).match(/app\.js\?v=(\d+)/) ||
          String(html).match(/styles\.css\?v=(\d+)/);
        if (!m) return;
        var publicada = Number(m[1]);
        if (!(publicada > VERSAO_ATUAL)) return;
        if (emPartidaRolando()) {
          if (atualizacaoAvisada !== publicada) {
            atualizacaoAvisada = publicada;
            toast('Há uma versão nova do jogo. Ela entra sozinha ' +
              'na próxima abertura fora da partida.', 6000);
          }
          return;
        }
        var tentada = null;
        try {
          tentada = sessionStorage.getItem('ssp-atualizacao-tentada');
        } catch (e) { /* sem sessionStorage: segue sem guardar */ }
        if (tentada === String(publicada)) return; // já tentou: sem loop
        try {
          sessionStorage.setItem('ssp-atualizacao-tentada',
            String(publicada));
        } catch (e) { /* ok */ }
        /* preserva o #entrar= do convite (QR Code) ao recarregar */
        location.replace(location.pathname + '?v=' + publicada +
          location.hash);
      })
      .catch(function () { /* sem internet: segue na versão atual */ });
  }
  function myName() {
    var el = document.getElementById('nome');
    var name = el ? el.value.trim() : (localStorage.getItem('ssp-nome') || '');
    return name.slice(0, 30);
  }
  function saveName() {
    var n = myName();
    if (n) localStorage.setItem('ssp-nome', n);
    return n;
  }
  /* v117/item 134: sem nome preenchido (vazio ou só espaços) não se
     entra nem se cria sala — os botões ficam cinza e um aviso curto
     diz o que falta; digitar o nome habilita na hora, apagar
     desabilita de novo, sem perder o código digitado (só troca
     estado/hidden, nada redesenha). nome explícito é o que a tela
     está mostrando; sem ele, vale o campo atual.
     v129/item 147: botão cinza POR FALTA DE NOME não usa disabled
     (disabled não recebe toque e parecia quebrado no ícone da tela
     do iPhone, onde o nome salvo do Safari não vem junto): usa
     aria-disabled, continua focável pelo teclado, e tocar nele
     avisa "Preencha seu nome para entrar" e foca o campo do nome,
     sem executar a ação. Desabilitado por outro motivo (Entrar sem
     código completo) segue disabled de verdade, como antes. */
  function nomePreenchido(nome) {
    return !!String(nome != null ? nome : myName()).trim();
  }
  /* v130/item 148: ao tocar no botão cinza por falta de nome, a
     frase BRILHA piscando UMA vez só (pulso dourado de 0,8s, prévia
     aprovada) e o campo do nome ganha borda dourada junto. O
     relógio do brilho mora fora da renderização: redesenho
     simultâneo recria a frase já brilhando, com atraso negativo
     pelo já decorrido — continua do ponto onde estava, sem apagar
     no meio nem reiniciar. Tocar de novo pisca de novo uma vez. */
  var avisoNomeBrilho = { inicio: 0, timer: null };
  function avisoNomeBrilhando() {
    return avisoNomeBrilho.inicio &&
      Date.now() - avisoNomeBrilho.inicio < 850;
  }
  function avisoNomeHtml(id, nome) {
    var brilho = !nomePreenchido(nome) && avisoNomeBrilhando();
    return '<p class="aviso-nome' + (brilho ? ' brilhando' : '') +
      '" id="' + id + '" role="status"' +
      (brilho ? ' style="animation-delay:' +
        (-(Date.now() - avisoNomeBrilho.inicio)) + 'ms"' : '') +
      (nomePreenchido(nome) ? ' hidden' : '') +
      '>Preencha seu nome para entrar</p>';
  }
  function attrsExigeNome(avisoId, nome) {
    return ' data-exige-nome aria-describedby="' + avisoId + '"' +
      (nomePreenchido(nome) ? '' : ' aria-disabled="true"');
  }
  /* v129/item 147 + v130/item 148: tocar no botão cinza por falta
     de nome faz a frase brilhar uma vez (o toast saiu: duplicava a
     mesma frase) e leva ao campo do nome com borda dourada,
     rolando até ele se preciso e já focando para digitar. */
  function avisarFaltaNome() {
    atualizarBotoesNome();
    avisoNomeBrilho.inicio = Date.now();
    document.querySelectorAll('.aviso-nome').forEach(function (aviso) {
      aviso.hidden = false;
      aviso.classList.remove('brilhando');
      aviso.style.animationDelay = '';
      void aviso.offsetWidth; /* reinicia o pulso a cada toque */
      aviso.classList.add('brilhando');
    });
    if (avisoNomeBrilho.timer) clearTimeout(avisoNomeBrilho.timer);
    avisoNomeBrilho.timer = setTimeout(function () {
      avisoNomeBrilho.inicio = 0;
      avisoNomeBrilho.timer = null;
      document.querySelectorAll('.aviso-nome.brilhando').forEach(
        function (aviso) {
          aviso.classList.remove('brilhando');
          aviso.style.animationDelay = '';
        });
      document.querySelectorAll('.nome-entrada.nome-destacado').forEach(
        function (campo) { campo.classList.remove('nome-destacado'); });
    }, 850);
    var campoNome = document.getElementById('nome');
    if (!campoNome) return;
    campoNome.classList.add('nome-destacado');
    if (campoNome.scrollIntoView) {
      try {
        campoNome.scrollIntoView({ block: 'center', behavior: 'smooth' });
      } catch (e) { campoNome.scrollIntoView(); }
    }
    try { campoNome.focus({ preventScroll: true }); }
    catch (e) { campoNome.focus(); }
  }
  /* v128/item 146: o botão Entrar (código) também só habilita com
     código completo — 3 letras, ou código antigo válido de 5
     caracteres (com número, aceito desde sempre para não quebrar
     sala existente). Incompleto, fica cinza e não clicável, igual
     ao nome vazio; as duas exigências somam. */
  function codigoSalaCompleto(texto) {
    return !!normalizeRoomCode(texto != null ? texto : ui.inicioCodigo);
  }
  function atualizarBotoesNome() {
    var ok = nomePreenchido();
    var campoCodigo = document.querySelector('.codigo-sala-input');
    var codigoOk = codigoSalaCompleto(
      campoCodigo ? campoCodigo.value : ui.inicioCodigo);
    document.querySelectorAll('[data-exige-nome]').forEach(
      function (botao) {
        /* v129: falta nome (mesmo faltando código junto) = cinza
           tocável que avisa e foca o nome; só falta código =
           disabled de verdade, sem aviso de nome */
        if (!ok) {
          botao.disabled = false;
          botao.setAttribute('aria-disabled', 'true');
        } else {
          botao.removeAttribute('aria-disabled');
          botao.disabled = botao.hasAttribute('data-exige-codigo') &&
            !codigoOk;
        }
      });
    document.querySelectorAll('.aviso-nome').forEach(
      function (aviso) {
        aviso.hidden = ok;
        if (ok) aviso.classList.remove('brilhando');
      });
    if (ok) {
      avisoNomeBrilho.inicio = 0;
      if (avisoNomeBrilho.timer) {
        clearTimeout(avisoNomeBrilho.timer);
        avisoNomeBrilho.timer = null;
      }
      document.querySelectorAll('.nome-entrada.nome-destacado').forEach(
        function (campo) { campo.classList.remove('nome-destacado'); });
    }
  }
  /* Cor que o seletor mostra para o nome atual: a escolhida manualmente,
     ou o padrão do nome (Luciane rosa, Eduardo laranja, Alexandre azul,
     João Paulo verde), ou a primeira da paleta para nome sem padrão. */
  function corInicialEfetiva(name) {
    if (ui.corInicialManual && ui.corInicial) return ui.corInicial;
    return DEFAULT_PLAYER_COLORS[normalizePlayerName(name)] || 'azul';
  }
  /* Cor enviada ao criar/entrar: só a manual; sem troca manual vai null e
     o motor aplica o padrão do nome ou uma livre, sem roubar de ninguém. */
  function corParaEntrar() {
    return ui.corInicialManual ? ui.corInicial : null;
  }
  /* Campo do nome com o círculo da cor ao lado, na mesma linha
     (v104: círculo primeiro, nome editável logo depois). A borda do
     campo é sempre na cor escolhida (ou na do padrão do nome). Tocar
     no círculo abre as cores: na tela inicial, a fileira expansível
     embaixo do campo; na tela do convite, a janelinha de sempre. */
  function campoNomeCorHtml(name, extraAttrs) {
    var atual = corInicialEfetiva(name);
    var info = playerColorInfo(atual);
    return '<div class="nome-linha">' +
      '<button type="button" class="cor-bolinha-inicial" ' +
      'data-action="abrir-cor-inicial" data-cor="' + atual + '" ' +
      'style="background-color:' + info.hex + '" ' +
      'aria-label="Sua cor: ' + esc(info.name) +
      '. Toque para trocar" title="Sua cor: ' + esc(info.name) +
      ' — toque para trocar"></button>' +
      '<input id="nome" class="entrada nome-entrada' +
      (avisoNomeBrilhando() && !nomePreenchido(name)
        ? ' nome-destacado' : '') + '" maxlength="30" ' +
      'aria-label="Seu nome" ' +
      'placeholder="Escreva seu nome" value="' + esc(name || '') + '" ' +
      'autocomplete="name"' + (extraAttrs || '') +
      ' style="--cor-escolhida:' + info.hex + ';border-color:' +
      info.hex + ';color:' + info.texto + '">' +
      '</div>';
  }
  /* v104/item 120: expansões da tela inicial — uma por vez, com
     animação suave (grid 0fr→1fr no CSS). O painel fica no DOM
     recolhido; alternar só troca classes, sem redesenhar a tela —
     nome e código digitados não se perdem no toque. */
  function inicioPainelHtml(id, conteudo) {
    var aberto = ui.inicioAberto === id;
    return '<div class="inicio-painel' + (aberto ? ' aberto' : '') +
      '" data-inicio-painel="' + id + '" aria-hidden="' +
      (aberto ? 'false' : 'true') + '"><div class="inicio-painel-dentro">' +
      conteudo + '</div></div>';
  }
  function aplicarInicioAberto() {
    document.querySelectorAll('[data-inicio-painel]').forEach(
      function (painel) {
        var aberto = painel.getAttribute('data-inicio-painel') ===
          ui.inicioAberto;
        painel.classList.toggle('aberto', aberto);
        painel.setAttribute('aria-hidden', aberto ? 'false' : 'true');
      });
    document.querySelectorAll('[data-inicio-botao]').forEach(
      function (botao) {
        botao.setAttribute('aria-expanded',
          botao.getAttribute('data-inicio-botao') === ui.inicioAberto
            ? 'true' : 'false');
      });
  }
  function alternarInicio(id) {
    ui.inicioAberto = ui.inicioAberto === id ? null : id;
    aplicarInicioAberto();
  }
  /* Fileira das 8 cores embaixo do nome (tela inicial): tocar numa
     escolhe na hora — círculo e borda do campo mudam — e a fileira
     fica aberta até tocar no círculo de novo ou abrir outra
     expansão. */
  function coresFileiraHtml(name) {
    var atual = corInicialEfetiva(name);
    var opcoes = PLAYER_COLORS.map(function (c) {
      var ehAtual = c.id === atual;
      return '<button type="button" class="cor-fileira-opcao' +
        (ehAtual ? ' atual' : '') +
        '" data-action="cor-inicial-fileira" data-cor="' + c.id +
        '" style="background-color:' + c.hex + '" aria-label="' +
        esc(c.name) + (ehAtual ? ' (sua cor)' : '') +
        '" title="' + esc(c.name) + '"></button>';
    }).join('');
    return inicioPainelHtml('cores',
      '<div class="cores-fileira">' + opcoes + '</div>');
  }
  /* nome digitado/trocado sem troca manual de cor: a bolinha e a borda do
     campo acompanham o padrão do nome na hora, sem redesenhar a tela */
  function atualizarSeletorCorInicial() {
    var atual = corInicialEfetiva(myName());
    var info = playerColorInfo(atual);
    var bolinha = document.querySelector('.cor-bolinha-inicial');
    if (bolinha) {
      bolinha.style.backgroundColor = info.hex;
      bolinha.setAttribute('data-cor', atual);
      bolinha.setAttribute('aria-label', 'Sua cor: ' + info.name +
        '. Toque para trocar');
      bolinha.title = 'Sua cor: ' + info.name + ' — toque para trocar';
    }
    var campo = document.getElementById('nome');
    if (campo) {
      campo.style.borderColor = info.hex;
      campo.style.color = info.texto;
      campo.style.setProperty('--cor-escolhida', info.hex);
    }
    /* chip do nome que está no campo acompanha a cor, sem poluir */
    var nomeAtual = normalizePlayerName(myName());
    document.querySelectorAll('.chip[data-nome]').forEach(function (chip) {
      var escolhido = normalizePlayerName(chip.getAttribute('data-nome')) ===
        nomeAtual && nomeAtual !== '';
      chip.classList.toggle('escolhido', escolhido);
      chip.style.borderColor = escolhido ? info.hex : '';
      chip.style.boxShadow = escolhido
        ? 'inset 0 0 0 1.5px ' + info.hex : '';
    });
  }
  /* Janelinha suspensa com as 8 cores: tocar numa escolhe, fecha e a
     bolinha + borda do campo mudam na hora. Tocar fora ou Esc fecha. */
  function openColorPickerInicial() {
    var atual = corInicialEfetiva(myName());
    var opcoes = PLAYER_COLORS.map(function (c) {
      var ehAtual = c.id === atual;
      return '<button type="button" class="cor-opcao cor-inicial-opcao' +
        (ehAtual ? ' atual' : '') + '" data-action="cor-inicial" data-cor="' +
        c.id + '" aria-label="' + esc(c.name) +
        (ehAtual ? ' (sua cor)' : '') + '">' +
        '<span class="cor-bolinha grande" style="background-color:' + c.hex +
        '"></span><span class="cor-opcao-nome">' + esc(c.name) +
        (ehAtual ? ' ✓' : '') + '</span>' +
        '<span class="cor-opcao-sub">' + (ehAtual ? 'sua cor' : '') +
        '</span></button>';
    }).join('');
    openModal('<h2>Sua cor</h2>' +
      '<p class="legenda">Toque numa cor para entrar na sala com ela. ' +
      'Se já estiver ocupada, você recebe uma livre.</p>' +
      '<div class="cores-grade">' + opcoes + '</div>' +
      '<button class="botao fantasma" data-action="fechar-modal">Fechar</button>');
  }
  /* Chips dos nomes predefinidos: bolinha da cor padrão ao lado de quem
     tem cor definida (Luciane rosa, Eduardo laranja, Alexandre azul,
     João Paulo verde); o chip do nome que está no campo ganha destaque
     na cor atual. */
  function chipsNomeHtml(action, name) {
    var atual = corInicialEfetiva(name);
    var info = playerColorInfo(atual);
    var nomeAtual = normalizePlayerName(name);
    return PRESET_NAMES.map(function (n) {
      var padrao = DEFAULT_PLAYER_COLORS[normalizePlayerName(n)];
      var escolhido = nomeAtual !== '' &&
        normalizePlayerName(n) === nomeAtual;
      return '<button class="chip' + (escolhido ? ' escolhido' : '') +
        '" data-action="' + action + '" data-nome="' + esc(n) + '"' +
        (escolhido ? ' style="border-color:' + info.hex +
          ';box-shadow:inset 0 0 0 1.5px ' + info.hex + '"' : '') + '>' +
        (padrao ? '<span class="cor-bolinha mini" style="background-color:' +
          playerColorInfo(padrao).hex + '"></span>' : '') +
        nomeCorHtml(n, escolhido ? atual : padrao) + '</button>';
    }).join('');
  }
  function bindNomeCorInicial() {
    var input = document.getElementById('nome');
    if (input) {
      input.addEventListener('input', function () {
        atualizarSeletorCorInicial();
        atualizarBotoesNome();
      });
    }
    atualizarBotoesNome();
  }
  function cardImg(id, cls) {
    return '<img draggable="false" class="carta ' + (cls || '') + '" src="' + CARDS.images[id] +
      '" alt="' + esc(cardLabel(id)) + '" title="' + esc(cardLabel(id)) + '">';
  }
  function playerName(view, id) {
    var p = view.players.filter(function (x) { return x.id === id; })[0];
    return p ? p.name : '?';
  }

  /* ---------- tela sempre acesa durante sala/partida ---------- */
  function requestWakeLock() {
    if (!('wakeLock' in navigator)) return;
    navigator.wakeLock.request('screen').then(function (lock) {
      ui.wakeLock = lock;
    }).catch(function () { /* sem suporte/permissão: segue sem */ });
  }
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && ui.role) requestWakeLock();
  });

  /* Pop-upzinho do título (v56): tocar em "Sea Salt & Paper" no
     cabeçalho abre só o "Como jogar"; fecha tocando fora, no título de
     novo ou com Esc. Sucinto: nada mais dentro dele. */
  function fecharPopupTitulo() {
    var popup = document.getElementById('titulo-popup');
    var botao = document.getElementById('titulo-botao');
    if (popup) popup.classList.add('oculta');
    if (botao) botao.setAttribute('aria-expanded', 'false');
  }
  function alternarPopupTitulo() {
    var popup = document.getElementById('titulo-popup');
    var botao = document.getElementById('titulo-botao');
    if (!popup) return;
    var abrir = popup.classList.contains('oculta');
    popup.classList.toggle('oculta', !abrir);
    if (botao) botao.setAttribute('aria-expanded', String(abrir));
  }

  /* janelinha dos jogadores some sozinha (v63): ~4s e sai suave */
  function pararTimerJogadores() {
    if (ui.jogadoresTimer) {
      clearTimeout(ui.jogadoresTimer);
      ui.jogadoresTimer = null;
    }
  }
  function fecharJogadores(suave) {
    pararTimerJogadores();
    /* v113: fechar a janelinha fecha junto submenu e dupla ampliada */
    ui.jogadoresDuplasId = null;
    ui.jogadoresDuplaAberta = null;
    if (!ui.jogadoresAberto) { ui.jogadoresSaindo = false; return; }
    if (!suave) {
      ui.jogadoresAberto = false;
      ui.jogadoresSaindo = false;
      return;
    }
    ui.jogadoresSaindo = true;
    var pop = document.querySelector('.jogadores-popup');
    if (pop) pop.classList.add('saindo');
    ui.jogadoresTimer = setTimeout(function () {
      ui.jogadoresTimer = null;
      ui.jogadoresAberto = false;
      ui.jogadoresSaindo = false;
      render();
    }, 380);
  }
  function agendarFecharJogadores() {
    pararTimerJogadores();
    /* v113/item 130: com o submenu das duplas descidas (ou uma dupla
       ampliada) aberto, a janelinha não some sozinha por baixo dele;
       ao fechar o submenu, a contagem recomeça normalmente */
    if (ui.jogadoresDuplasId != null) return;
    ui.jogadoresSaindo = false;
    ui.jogadoresTimer = setTimeout(function () {
      ui.jogadoresTimer = null;
      fecharJogadores(true);
    }, 4000);
  }

  /* ---------- modal ---------- */
  function pararTimerRoubo() {
    if (ui.rouboTimer) {
      clearTimeout(ui.rouboTimer);
      ui.rouboTimer = null;
    }
  }
  function openModal(html, ehRoubo, centralizado, classeExtra) {
    pararTimerRoubo();
    if (ui.rouboAtual && !ehRoubo) {
      ui.rouboAvisos.unshift(ui.rouboAtual); // volta para a fila
      ui.rouboAtual = null;
    }
    ui.pontosAberto = false;
    fecharJogadores(false);
    fecharPopupTitulo();
    var balao = document.querySelector('.pontos-balao');
    if (balao) balao.remove();
    var popJog = document.querySelector('.jogadores-popup');
    if (popJog) popJog.remove();
    $modal.innerHTML = '<div class="modal-caixa">' + html + '</div>';
    /* v59: painel do caranguejo centralizado na página (vertical e
       horizontal), não lá no topo */
    $modal.classList.toggle('modal-centralizado', !!centralizado);
    /* v119/item 137: classe extra opcional (modal-regras trava o
       Como jogar em rolagem só vertical); abrir outro pop-up limpa */
    $modal.classList.toggle('modal-regras', classeExtra === 'modal-regras');
    /* v124/item 142: vídeo em tela cheia (sem caixa nem respiro) */
    $modal.classList.toggle('modal-video', classeExtra === 'modal-video');
    $modal.classList.add('aberto');
  }
  function closeModal() {
    var videoAberto = $modal.querySelector('video.video-jogador-video');
    if (videoAberto) videoAberto.pause();
    ui.videoAberto = false;
    pararTimerRoubo();
    pararCrabSel();
    ui.conviteAberto = false;
    ui.pontosAberto = false;
    var eraPeguei = !!(ui.rouboAtual && ui.rouboAtual.kind === 'peguei');
    ui.rouboAtual = null;
    stopScanner();
    $modal.classList.remove('aberto');
    $modal.classList.remove('modal-centralizado');
    $modal.classList.remove('modal-regras');
    $modal.classList.remove('modal-video');
    clearTimeout(ui.videoFeedbackTimer);
    clearTimeout(ui.videoCapituloTimer);
    clearTimeout(ui.videoToqueTimer);
    ui.videoToqueLado = null;
    $modal.innerHTML = '';
    /* aviso de roubo enfileirado aparece assim que o pop-up atual fecha
       (no próximo instante, para não atropelar outro pop-up que o mesmo
       toque esteja abrindo) */
    setTimeout(maybeOpenRoubo, 0);
    /* v69: fechou o aviso da carta adquirida, a contagem de finalizar
       que estava segurada atrás dele pode começar (redesenho) */
    if (eraPeguei) setTimeout(function () { if (ui.view) render(); }, 0);
  }
  /* v69: aviso da carta adquirida aberto ou enfileirado segura a
     contagem de finalizar — a vez não passa atrás do pop-up */
  function rouboPegueiPendente() {
    if (ui.rouboAtual && ui.rouboAtual.kind === 'peguei') return true;
    return ui.rouboAvisos.some(function (a) { return a.kind === 'peguei'; });
  }

  /* Pop-up do roubo, só para quem tem que saber qual carta foi: a
     vítima (qual carta foi tirada dela e quem pegou) e, desde a v69,
     quem roubou (qual carta ele adquiriu, no mesmo estilo, ocupando a
     tela). Fecha tocando fora, no Entendi ou com Esc; o do ladrão some
     sozinho depois de alguns segundos se ele não tocar. É só na tela
     de cada um e não trava a partida dos outros. */
  function maybeOpenRoubo() {
    if (!ui.role || !ui.view || $modal.classList.contains('aberto') ||
        !ui.rouboAvisos.length) return;
    var aviso = ui.rouboAvisos.shift();
    ui.rouboAtual = aviso;
    var titulo = aviso.kind === 'peguei'
      ? '🦈 Você pegou esta carta de ' +
        nomeCorHtml(aviso.victimName, aviso.victimColor)
      : '🦈 ' + nomeCorHtml(aviso.thiefName, aviso.thiefColor) +
        ' pegou esta carta de você';
    openModal('<div class="roubo-aviso" data-action="fechar-roubo">' +
      '<h2>' + titulo + '</h2>' +
      cardImg(aviso.cardId, 'roubo-carta') +
      '<p class="carta-ampliada-nome">' + esc(cardLabel(aviso.cardId)) +
      '</p>' +
      '<button class="botao" data-action="fechar-roubo">Entendi</button>' +
      '</div>', true);
    if (aviso.kind === 'peguei') {
      pararTimerRoubo();
      ui.rouboTimer = setTimeout(function () {
        ui.rouboTimer = null;
        if (ui.rouboAtual === aviso) closeModal();
      }, 5000);
    }
  }

  /* ---------- QR: mostrar e ler ---------- */
  function drawQr(canvas, text) {
    var qr = null;
    ['M', 'L'].forEach(function (level) {
      if (qr) return;
      try {
        var q = global.qrcode(0, level);
        q.addData(text);
        q.make();
        qr = q;
      } catch (e) { /* tenta correção menor */ }
    });
    if (!qr) throw new Error('Código grande demais para QR Code.');
    var count = qr.getModuleCount();
    var quiet = 4;
    var scale = Math.max(3, Math.floor(440 / (count + quiet * 2)));
    var size = (count + quiet * 2) * scale;
    canvas.width = size; canvas.height = size;
    var ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = '#000000';
    for (var r = 0; r < count; r++) {
      for (var c = 0; c < count; c++) {
        if (qr.isDark(r, c)) {
          ctx.fillRect((c + quiet) * scale, (r + quiet) * scale, scale, scale);
        }
      }
    }
  }
  function showQr(code) {
    var canvas = document.querySelector('#modal #qr-canvas') ||
      document.getElementById('qr-canvas');
    if (canvas) {
      try { drawQr(canvas, code); }
      catch (e) { canvas.style.display = 'none'; toast(e.message); }
    }
  }

  function stopScanner() {
    if (!ui.scanner) return;
    clearInterval(ui.scanner.timer);
    ui.scanner.stream.getTracks().forEach(function (t) { t.stop(); });
    ui.scanner = null;
  }
  function openScanner(onResult, onCancel) {
    openModal('<h2>Ler QR Code</h2>' +
      '<p class="legenda">Aponte a câmera para o QR Code no outro dispositivo.</p>' +
      '<video id="scanner-video" class="scanner" playsinline muted></video>' +
      '<button class="botao secundario" data-action="scanner-cancelar">Cancelar</button>');
    var video = document.getElementById('scanner-video');
    var cancelBtn = $modal.querySelector('[data-action="scanner-cancelar"]');
    cancelBtn.addEventListener('click', function () { stopScanner(); onCancel(); });
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      openModal('<h2>Câmera indisponível</h2><p class="legenda">Este navegador não ' +
        'liberou a câmera. Entre com o código de 3 letras.</p>' +
        '<button class="botao" id="scanner-voltar">Voltar</button>');
      document.getElementById('scanner-voltar').addEventListener('click', onCancel);
      return;
    }
    navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' } }, audio: false
    }).then(function (stream) {
      video.srcObject = stream;
      video.play();
      var canvas = document.createElement('canvas');
      var ctx = canvas.getContext('2d', { willReadFrequently: true });
      var timer = setInterval(function () {
        if (video.readyState < 2 || !video.videoWidth) return;
        var escala = Math.min(1, 1280 / video.videoWidth);
        canvas.width = Math.round(video.videoWidth * escala);
        canvas.height = Math.round(video.videoHeight * escala);
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        var img = ctx.getImageData(0, 0, canvas.width, canvas.height);
        var found = global.jsQR(img.data, img.width, img.height);
        var texto = found && found.data ? found.data.trim() : '';
        /* aceita o QR Code de convite */
        if (/entrar=[0-9]+\./.test(texto)) {
          stopScanner();
          onResult(texto);
        }
      }, 220);
      ui.scanner = { stream: stream, timer: timer };
    }).catch(function () {
      openModal('<h2>Câmera não liberada</h2><p class="legenda">Não consegui usar a ' +
        'câmera (permissão negada ou indisponível). Sem problema: entre ' +
        'com o código de 3 letras.</p>' +
        '<button class="botao" id="scanner-voltar">Voltar</button>');
      document.getElementById('scanner-voltar').addEventListener('click', onCancel);
    });
  }

  /* ---------- partida replicada: estado, persistência, presença ---------- */
  function presenceMap() {
    var map = {};
    if (ui.myId) map[ui.myId] = true;
    if (ui.peer) {
      var now = Date.now();
      Object.keys(ui.peer.presence).forEach(function (id) {
        var p = ui.peer.presence[id];
        if (!p.offline && now - p.last < 15000) map[id] = true;
      });
    }
    return map;
  }
  function refreshView() {
    if (ui.peer && ui.peer.state && ui.myId &&
        findPlayer(ui.peer.state, ui.myId)) {
      ui.state = ui.peer.state;
      ui.view = viewFor(ui.peer.state, ui.myId, presenceMap());
    }
  }
  function persistGame() {
    if (!ui.peer || !ui.peer.state || !ui.peer.joined || !ui.relay) return;
    try {
      localStorage.setItem('ssp-partida-v18', JSON.stringify({
        state: sanitizeState(ui.peer.state),
        myId: ui.myId,
        peerId: ui.relay.peerId,
        secret: bytesToB64url(ui.relay.secret),
        brokerIndex: ui.relay.brokerIndex,
        roomCode: ui.relay.roomCode || null,
        roomCodeTs: ui.relay.roomCodeTs || 0,
        name: ui.peer.name
      }));
    } catch (e) { /* armazenamento cheio/indisponível */ }
  }
  function savedGameV18() {
    try {
      var raw = localStorage.getItem('ssp-partida-v18');
      var saved = raw ? JSON.parse(raw) : null;
      return saved && saved.state && saved.state.players &&
        saved.state.players.length && saved.secret ? saved : null;
    } catch (e) { return null; }
  }
  /* partida salva antiga (modelo anfitrião, até a versão 17) */
  function savedLegacyGame() {
    try {
      var raw = localStorage.getItem('ssp-partida-anfitriao');
      var st = raw ? JSON.parse(raw) : null;
      if (!st || !st.players || !st.players.length) return null;
      var metaRaw = localStorage.getItem('ssp-sala-anfitriao');
      var meta = metaRaw ? JSON.parse(metaRaw) : null;
      return { state: st, meta: meta && meta.secret ? meta : null };
    } catch (e) { return null; }
  }
  function apagarPartidasSalvas() {
    try {
      localStorage.removeItem('ssp-partida-v18');
      localStorage.removeItem('ssp-partida-anfitriao');
      localStorage.removeItem('ssp-sala-anfitriao');
    } catch (e) { /* ok */ }
  }
  function onPeerChange(state, cause) {
    /* v77: quem causou a mudança decide se o aviso de vez pode tocar.
       Ação minha de jogar (comprar, pegar, baixar dupla que não é de
       barcos, efeito de caranguejo/tubarão) marca que já estou
       jogando nesta vez: usar a ação da dupla não pisca nem toca de
       novo. Barcos começam vez extra de verdade: desmarca, e o aviso
       toca. Ação de outro jogador desmarca — quando a vez voltar
       para mim vinda dele, o aviso toca. Entrada/reconexão com
       estado mais novo (snapshot/genesis) também desmarca. */
    if (cause.kind === 'action' && cause.action) {
      if (cause.actor !== ui.myId) {
        ui.jaAgiuNestaVez = false;
      } else if (cause.action.type === 'playDuo') {
        var cartasDupla = Array.isArray(cause.action.cards) &&
          cause.action.cards.length === 2 ? cause.action.cards : [];
        var duplaBarcos = cartasDupla.length === 2 &&
          cartasDupla.every(function (id) {
            return cardType(id) === 'barco';
          });
        var duplaPeixes = cartasDupla.length === 2 &&
          cartasDupla.every(function (id) {
            return cardType(id) === 'peixe';
          });
        ui.jaAgiuNestaVez = !duplaBarcos;
        /* v102/item 118: qualquer efeito feito entra no fluxo comum
           de finalizar (contagem/espera dos 7+), sem botão manual. */
        /* legenda só minha, e só se a carta veio mesmo (baralho
           vazio não compra nada): a faixinha do estado novo diz */
        if (duplaPeixes && state.recentActions &&
            state.recentActions.playerId === ui.myId &&
            state.recentActions.lines &&
            state.recentActions.lines[state.recentActions.lines.length - 1] ===
              'baixou dupla de peixes e comprou 1') {
          mostrarLegendaPeixe();
        }
        /* v139/item 158: dupla minha cujo efeito era impossivel —
           a faixinha do estado novo traz o motivo apos o travessao;
           aviso so meu segurando a contagem (ver mostrarAvisoSemEfeito).
           Com alvo/descarte/baralho o efeito nasce pendente e nada
           muda: usa a acao inteira e so depois a vez/rodada encerra. */
        var linhaDupla = state.recentActions &&
          state.recentActions.playerId === ui.myId &&
          state.recentActions.lines
          ? state.recentActions.lines[state.recentActions.lines.length - 1]
          : '';
        var semEfeito = /^baixou (?:dupla de \w+|tubarão \+ nadador) — (.+)$/
          .exec(linhaDupla || '');
        if (semEfeito && !state.pendingEffect) {
          mostrarAvisoSemEfeito(
            semEfeito[1].charAt(0).toUpperCase() + semEfeito[1].slice(1),
            state.round + '|' + cartasDupla.join(',') + '|' + linhaDupla);
        }
      } else if (['takeDiscard', 'drawTwo', 'keepCard', 'redoKeep',
          'undoDraw', 'crabPick', 'sharkTarget', 'sharkSteal',
          'sharkCancel']
          .indexOf(cause.action.type) !== -1) {
        ui.jaAgiuNestaVez = true;
      }
    } else if (cause.kind === 'snapshot' || cause.kind === 'genesis') {
      ui.jaAgiuNestaVez = false;
    }
    /* v120/item 138: partida nova não herda a apresentação das
       pílulas de decisão da partida anterior */
    if (cause.kind === 'action' && cause.action &&
        (cause.action.type === 'newMatch' ||
         cause.action.type === 'startMatch')) {
      ui.decisaoApresentacao = null;
    }
    var roubo = stolenFromMe(ui.state, state, ui.myId, cause) ||
      stolenByMe(ui.state, state, ui.myId, cause);
    if (roubo) ui.rouboAvisos.push(roubo);
    ui.state = state;
    if (ui.relay && ui.relay.joining && cause.kind === 'snapshot') {
      decidirEntrada();
    }
    refreshView();
    if (cause.kind === 'action' && cause.action &&
        cause.action.type === 'addPlayer' && cause.actor !== ui.myId) {
      var np = findPlayer(state, cause.actor);
      if (np) {
        toastHtml(nomeCorToastHtml(np.name, np.color) +
          ' entrou na sala!');
      }
    }
    persistGame();
    if (ui.view) render();
    maybeOpenRoubo();
  }
  /* v118/item 136: desarma a confirmação de encerrar a partida */
  function desarmarEncerrarPartida() {
    ui.encerrarPartidaArmadoAte = 0;
    if (ui.encerrarPartidaTimer) {
      clearTimeout(ui.encerrarPartidaTimer);
      ui.encerrarPartidaTimer = null;
    }
  }
  function doAction(action) {
    if (!ui.peer || !ui.peer.state || !ui.peer.joined) {
      toast('Ainda sincronizando com a sala…');
      return;
    }
    var result = ui.peer.doAction(action);
    if (!result.ok) { toast(result.error); return; }
    ui.selected = [];
    ui.keepChoice = null;
    ui.keepChoicePos = null;
    ui.descartarPilha = null;
    refreshView();
    render();
  }

  /* ---------- transporte das mensagens (MQTT criptografado) ---------- */
  /* Status da conexão: só uma bolinha fixa no canto superior esquerdo,
     sem texto permanente ocupando espaço do jogo. Tocando nela, o estado
     aparece rapidinho e some. Verde = conectado; amarelo pulsando =
     conectando/reconectando; vermelho = sem conexão/sem resposta. */
  function statusConexaoAtual() {
    if (!ui.role || !ui.relay) return null;
    if (ui.relayStatus === 'conectado') {
      return { cls: 'ok', texto: 'Conectado' };
    }
    if (ui.relayStatus === 'falhou') {
      return { cls: 'ruim', texto: 'Sem conexão' };
    }
    return { cls: 'tentando', texto: 'Reconectando…' };
  }
  function atualizarBolinhaStatus() {
    var el = document.getElementById('status-bolinha');
    if (!el) return;
    var st = statusConexaoAtual();
    if (!st) {
      el.className = 'status-bolinha oculta';
      el.setAttribute('aria-label', '');
      return;
    }
    el.className = 'status-bolinha ' + st.cls;
    el.setAttribute('aria-label', 'Conexão: ' + st.texto);
    el.title = st.texto;
  }
  function relayStatusHtml() {
    return ''; // a bolinha fixa substitui o bloco de texto
  }
  function setRelayStatus(status) {
    if (ui.relayStatus === status) { atualizarBolinhaStatus(); return; }
    ui.relayStatus = status;
    atualizarBolinhaStatus();
    if (status === 'falhou' && ui.relay && ui.relay.joining) {
      openModal('<h2>Não consegui conectar</h2>' +
        '<p class="legenda">Confira a internet deste dispositivo — continuo ' +
        'tentando de novo sozinho. Se não entrar, confira o código com ' +
        'quem está na sala.</p>' +
        '<button class="botao fantasma" data-action="cancelar-entrada-servidor">' +
        'Cancelar</button>');
    }
    if (ui.role && ui.view) render();
  }

  /* Conecta no servidor preferido; quem cria pode cair para os próximos da
     lista (onlyPreferred=false). Quem entra usa só o servidor do convite,
     com reconexão automática — outro servidor nunca encontraria a sala. */
  function connectMqtt(preferredIndex, onlyPreferred, callbacks) {
    var order = [preferredIndex];
    if (!onlyPreferred) {
      BROKERS.forEach(function (_, i) { if (i !== preferredIndex) order.push(i); });
    }
    var controller = {
      client: null, brokerIndex: preferredIndex, connected: false,
      publish: function (topic, payload, opts) {
        if (controller.client) {
          try {
            controller.client.publish(topic, payload,
              opts || { qos: 1 });
          } catch (e) { /* reconexão cuida */ }
        }
      },
      close: function () {
        controller.closedByUs = true;
        if (controller.client) {
          try { controller.client.end(true); } catch (e) { /* já fechado */ }
        }
      }
    };
    var attemptPos = 0;
    function attempt() {
      if (controller.closedByUs) return;
      var idx = order[attemptPos];
      controller.brokerIndex = idx;
      setRelayStatus(controller.hadFailure && onlyPreferred ? 'falhou'
        : attemptPos === 0 && !controller.everConnected
          ? 'conectando' : 'reconectando');
      var client = global.mqtt.connect(BROKERS[idx], {
        clientId: 'ssp-' + randomHex(8),
        clean: true, keepalive: 30, connectTimeout: 8000,
        reconnectPeriod: 0, resubscribe: true,
        protocolVersion: 4 // MQTT 3.1.1: mais compatível nos brokers públicos
      });
      controller.client = client;
      var settled = false;
      var timer = setTimeout(function () { failover(); }, 9000);
      function failover() {
        if (settled || controller.closedByUs) return;
        settled = true;
        clearTimeout(timer);
        try { client.end(true); } catch (e) { /* ok */ }
        attemptPos++;
        if (attemptPos < order.length) attempt();
        else {
          /* todos falharam agora: tenta o ciclo de novo em vez de
             desistir — sem isso, quem cria a sala numa falha momentânea
             dos servidores mostrava um código que nunca era publicado */
          controller.hadFailure = true;
          setRelayStatus('falhou');
          setTimeout(function () { attemptPos = 0; attempt(); }, 6000);
        }
      }
      client.on('connect', function () {
        if (controller.closedByUs) return;
        settled = true;
        clearTimeout(timer);
        controller.connected = true;
        controller.everConnected = true;
        controller.brokerIndex = idx;
        client.options.reconnectPeriod = 3000; // daqui em diante, reconecta sozinho
        setRelayStatus('conectado');
        callbacks.onConnect(controller);
      });
      client.on('reconnect', function () { setRelayStatus('reconectando'); });
      client.on('close', function () {
        controller.connected = false;
        if (!controller.everConnected) failover();
        else if (!controller.closedByUs) setRelayStatus('reconectando');
      });
      client.on('error', function () {
        if (!controller.everConnected) failover();
      });
      client.on('message', function (topic, payload) {
        callbacks.onMessage(topic, payload.toString());
      });
    }
    attempt();
    return controller;
  }

  function relaySend(to, message) {
    var relay = ui.relay;
    if (!relay || !relay.mqtt || !relay.topics || !relay.key) return;
    if (message.type === 'presenca' && !relay.mqtt.connected) return;
    var from = relay.peerId + '/' + relay.session;
    var seq = ++relay.seq;
    relay.sendQueue = relay.sendQueue.then(function () {
      return encryptEnvelope(relay.key, from, to, seq, message);
    }).then(function (text) {
      relay.mqtt.publish(relay.topics.sala, text);
    }).catch(function () { /* próxima mensagem tenta de novo */ });
  }
  function relayReceive(topic, text) {
    var relay = ui.relay;
    if (!relay) return;
    relay.recvQueue = relay.recvQueue.then(function () {
      return decryptEnvelope(relay.key, text);
    }).then(function (env) {
      if (!env || ui.relay !== relay) return;
      var fromPeer = String(env.from).split('/')[0];
      if (fromPeer === relay.peerId) return; // eco da própria mensagem
      if (!relay.seqGuard.accept(env.from, env.seq)) return; // duplicada
      var msg = env.message || {};
      if (topic !== relay.topics.sala || msg.proto !== PROTO) {
        /* versão antiga falando nos tópicos velhos: avisa dos dois lados */
        var agora = Date.now();
        if (agora - (relay.incompatibleToastAt || 0) > 20000) {
          relay.incompatibleToastAt = agora;
          toast('Alguém está numa versão antiga do jogo. Peça para ' +
            'recarregar a página — todos precisam estar na versão 59.');
        }
        if (msg.type === 'hello') {
          var seq = ++relay.seq;
          encryptEnvelope(relay.key, relay.peerId + '/' + relay.session,
            env.from, seq, { type: 'error',
              message: 'Versão antiga do jogo: recarregue a página para ' +
                'entrar na sala (versão 59).' }).then(function (t) {
            if (ui.relay === relay && relay.mqtt) {
              relay.mqtt.publish(relay.topics.down, t);
            }
          }).catch(function () { /* ok */ });
        }
        return;
      }
      if (env.to !== 'todos' && env.to !== relay.peerId) return;
      if (ui.peer) ui.peer.receive(fromPeer, msg);
    }).catch(function () { /* mensagem inválida: descarta */ });
  }
  function stopRelay() {
    if (!ui.relay) return;
    clearInterval(ui.relay.pingTimer);
    clearInterval(ui.relay.checkTimer);
    clearInterval(ui.relay.joinTimer);
    clearInterval(ui.relay.codeTimer);
    clearInterval(ui.relay.codeFastTimer);
    if (ui.relay.mqtt) ui.relay.mqtt.close();
    ui.relay = null;
    ui.relayStatus = null;
    atualizarBolinhaStatus();
  }
  function newRelay(secret, brokerIndex, onlyBroker) {
    return {
      secret: secret, brokerIndex: brokerIndex, onlyBroker: !!onlyBroker,
      topics: null, key: null, mqtt: null, seq: 0,
      session: randomHex(6), sendQueue: Promise.resolve(),
      recvQueue: Promise.resolve(), seqGuard: makeSeqGuard(),
      peerId: null, roomCode: null, roomCodeTs: 0, codeTopic: null,
      codePronto: true, // false enquanto confere se o código está livre
      pingTimer: null, checkTimer: null, joinTimer: null, codeTimer: null,
      codeFastTimer: null, codeFastUntil: 0,
      joining: null, presenceSig: '', incompatibleToastAt: 0,
      showInviteWhenConnected: false
    };
  }
  function prepareRelay(relay) {
    return Promise.resolve().then(function () {
      return Promise.all([deriveTopics(relay.secret),
        importRoomKey(relay.secret)]);
    })
      .then(function (parts) {
        relay.topics = parts[0];
        relay.key = parts[1];
        return relay.roomCode ? roomCodeTopic(relay.roomCode)
          : Promise.resolve(null);
      })
      .then(function (topic) {
        relay.codeTopic = topic;
        /* id estável deste aparelho nesta sala (mesmo lugar ao voltar) */
        var storageKey = 'ssp-aparelho-' + relay.topics.room;
        relay.peerId = null;
        try { relay.peerId = localStorage.getItem(storageKey); } catch (e) { /* ok */ }
        if (!relay.peerId) {
          relay.peerId = 'j' + randomHex(8);
          try { localStorage.setItem(storageKey, relay.peerId); } catch (e) { /* ok */ }
        }
      });
  }
  /* Qualquer par que já entrou guarda o convite (cifrado com o código)
     retido no servidor, para quem digitar o código curto encontrar a
     sala. Republicado a cada conexão/reconexão E a cada minuto por quem
     estiver presente: antes era só na conexão, e o código morria com a
     sala viva se o servidor público derrubasse/expirasse o retido, se
     outra sala com o mesmo código sobrescrevesse, ou se alguém saísse
     achando que era o último e apagasse o retido dos outros. */
  function publishRoomCode(relay) {
    if (!relay || !relay.mqtt || !relay.mqtt.connected ||
        !relay.roomCode || !relay.codeTopic || !relay.codePronto) return;
    if (!ui.peer || !ui.peer.joined) return;
    var brokerIndex = relay.brokerIndex;
    var code = relay.roomCode, topic = relay.codeTopic;
    var nomes = ui.peer.state ? ui.peer.state.players.map(function (p) {
      return p.name;
    }) : [];
    encryptInviteForCode(code,
      encodeInvite(relay.secret, brokerIndex),
      { ts: Date.now(), nomes: nomes,
        fase: ui.peer.state ? ui.peer.state.phase : null })
      .then(function (payload) {
        if (ui.relay === relay && relay.mqtt && relay.mqtt.connected &&
            relay.brokerIndex === brokerIndex &&
            relay.roomCode === code && relay.codeTopic === topic) {
          relay.mqtt.publish(topic, payload, { qos: 1, retain: true });
        }
      }).catch(function () { /* daqui a um minuto republica */ });
  }
  /* v87: republicação frequente do código nos primeiros instantes.
     Antes era só ao conectar e a cada 50s: se a primeira publicação
     retained se perdia/atrasava no servidor público, o código só
     "acordava" na republicação seguinte (~30s percebidos). Agora, ao
     criar/entrar/reconectar/abrir o convite, republica a cada 4s por
     1 minuto e depois volta ao ritmo calmo de 50s — sem spam depois. */
  function republicarCodigoComFrequencia(relay, duracaoMs) {
    if (!relay) return;
    relay.codeFastUntil = Math.max(relay.codeFastUntil || 0,
      Date.now() + (duracaoMs || 60000));
    publishRoomCode(relay);
    if (relay.codeFastTimer) return;
    relay.codeFastTimer = setInterval(function () {
      if (ui.relay !== relay || Date.now() > relay.codeFastUntil) {
        clearInterval(relay.codeFastTimer);
        relay.codeFastTimer = null;
        return;
      }
      publishRoomCode(relay);
    }, 4000);
  }
  /* Código antigo trocado pela setinha ↻: deixa aviso de revogado no
     retido dele, para quem digitar o antigo saber que foi trocado. */
  function publishCodeRevoked(relay, oldCode, oldTopic, ts) {
    if (!relay || !relay.mqtt || !relay.mqtt.connected || !oldTopic) return;
    encryptInviteForCode(oldCode, null, { ts: ts, revogado: true })
      .then(function (payload) {
        if (relay.mqtt && relay.mqtt.connected) {
          relay.mqtt.publish(oldTopic, payload, { qos: 1, retain: true });
        }
      }).catch(function () { /* o código novo já está valendo */ });
  }
  /* Adota um código para esta sala (sorteado, trocado pela ↻ ou aprendido
     de outro par). Não mexe no segredo/tópicos do jogo: ninguém cai.
     Vale o mais recente; empate de relógio resolve pelo menor código,
     para todos convergirem no mesmo. */
  function aplicarCodigoSala(code, ts, origem) {
    var relay = ui.relay;
    code = normalizeRoomCode(code);
    if (!relay || !code) return false;
    ts = ts || 0;
    if (relay.roomCode === code) {
      if (ts > relay.roomCodeTs) relay.roomCodeTs = ts;
      return false;
    }
    if (relay.roomCode && ts < relay.roomCodeTs) return false;
    if (relay.roomCode && ts === relay.roomCodeTs &&
        code > relay.roomCode) return false;
    var oldCode = relay.roomCode, oldTopic = relay.codeTopic;
    relay.roomCode = code;
    relay.roomCodeTs = ts;
    relay.codePronto = true;
    roomCodeTopic(code).then(function (topic) {
      if (ui.relay !== relay || relay.roomCode !== code) return;
      relay.codeTopic = topic;
      if (origem === 'local' && oldCode && oldTopic) {
        publishCodeRevoked(relay, oldCode, oldTopic, ts);
      }
      publishRoomCode(relay);
      persistGame();
      if (ui.view) render();
      if (ui.conviteAberto) refreshInvite();
    });
    persistGame();
    if (ui.view) render();
    return true;
  }
  function clearRoomCode(relay) {
    if (!relay || !relay.mqtt || !relay.mqtt.connected ||
        !relay.codeTopic) return;
    try {
      relay.mqtt.publish(relay.codeTopic, '', { qos: 1, retain: true });
    } catch (e) { /* sala acabando de qualquer jeito */ }
  }
  function setupPeer(relay, name) {
    ui.peer = makePeer({
      peerId: relay.peerId,
      myId: relay.peerId,
      name: name,
      send: function (to, msg) { relaySend(to, msg); },
      onChange: onPeerChange,
      onPresence: function () {
        var sig = JSON.stringify(presenceMap());
        if (sig !== relay.presenceSig) {
          relay.presenceSig = sig;
          refreshView();
          if (ui.view) render();
        }
      },
      onIncompatible: function () { /* tratado em relayReceive */ },
      getRoomCode: function () {
        return ui.relay && ui.relay.roomCode
          ? { code: ui.relay.roomCode, ts: ui.relay.roomCodeTs } : null;
      },
      onRoomCode: function (code, ts) {
        aplicarCodigoSala(code, ts, 'par');
      }
    });
    return ui.peer;
  }
  function connectRelay(relay) {
    relay.mqtt = connectMqtt(relay.brokerIndex, relay.onlyBroker, {
      onConnect: function (controller) {
        relay.brokerIndex = controller.brokerIndex;
        controller.client.subscribe(relay.topics.sala, { qos: 1 });
        controller.client.subscribe(relay.topics.up, { qos: 1 });
        controller.client.subscribe(relay.topics.down, { qos: 1 });
        publishRoomCode(relay);
        republicarCodigoComFrequencia(relay);
        if (ui.peer) {
          if (relay.joining) ui.peer.requestSync(true);
          else {
            ui.peer.announcePresence();
            ui.peer.requestSync(true); // pega ações que perdeu fora
          }
        }
        persistGame();
        if (ui.view) render();
        if (relay.showInviteWhenConnected) {
          relay.showInviteWhenConnected = false;
          openInviteModal();
        }
      },
      onMessage: function (topic, text) { relayReceive(topic, text); }
    });
    clearInterval(relay.pingTimer);
    clearInterval(relay.checkTimer);
    clearInterval(relay.codeTimer);
    relay.codeTimer = setInterval(function () {
      publishRoomCode(relay);
    }, 50000);
    relay.pingTimer = setInterval(function () {
      if (ui.peer && ui.peer.joined) ui.peer.announcePresence();
    }, 5000);
    relay.checkTimer = setInterval(function () {
      var sig = JSON.stringify(presenceMap());
      if (sig !== relay.presenceSig) {
        relay.presenceSig = sig;
        refreshView();
        if (ui.view) render();
      }
    }, 5000);
  }
  function startRelay(secret, brokerIndex, onlyBroker, name, roomCode,
      roomCodeTs) {
    stopRelay();
    var relay = newRelay(secret, brokerIndex, onlyBroker);
    relay.roomCode = normalizeRoomCode(roomCode);
    relay.roomCodeTs = roomCodeTs || 0;
    ui.relay = relay;
    setRelayStatus('conectando');
    return prepareRelay(relay).then(function () {
      if (ui.relay !== relay) throw new Error('cancelado');
      setupPeer(relay, name);
      return relay;
    });
  }

  /* ---------- criar sala / entrar / continuar ---------- */
  function criarSala() {
    var name = saveName();
    if (!name) { avisarFaltaNome(); return; }
    /* destino explícito novo: convite/hash de outra sala não ressuscita */
    ui.pendingInvite = null;
    limparHashConvite();
    var secret = randomBytes(16);
    startRelay(secret, 0, false, name, randomRoomCode(), Date.now())
      .then(function (relay) {
      if (ui.relay !== relay) return;
      relay.codePronto = false; // confere se o código está livre
      ui.role = 'peer';
      ui.myId = relay.peerId;
      /* v138/item 157: semente de 128 bits (16 bytes de crypto)
         para o gerador do baralho — viaja no estado da partida */
      var seedBytes = randomBytes(16), seed = [];
      for (var si = 0; si < 4; si++) {
        seed.push((seedBytes[si * 4] * 16777216 +
          seedBytes[si * 4 + 1] * 65536 + seedBytes[si * 4 + 2] * 256 +
          seedBytes[si * 4 + 3]) >>> 0);
      }
      ui.peer.setGenesis(createGame(name, seed, relay.peerId, corParaEntrar()));
      connectRelay(relay);
      conferirCodigoLivre(relay, 0);
      persistGame();
      requestWakeLock();
      render();
    }).catch(function () { setRelayStatus('falhou'); });
  }
  function continuarSalva() {
    /* retomar a salva é explícito: hash de convite antigo não manda */
    ui.pendingInvite = null;
    limparHashConvite();
    var saved = savedGameV18();
    var legacy = saved ? null : savedLegacyGame();
    if (!saved && !legacy) { toast('Nenhuma partida salva.'); return; }
    var name = saveName() || (saved && saved.name) || 'Jogador';
    var secret, brokerIndex, onlyBroker, state, myId;
    if (saved) {
      secret = b64urlToBytes(saved.secret);
      brokerIndex = saved.brokerIndex || 0;
      onlyBroker = true;
      state = saved.state;
      myId = saved.myId;
    } else {
      /* partida antiga do modelo anfitrião: o estado salvo vira a cópia
         inicial e os outros entram pelo código já no modelo novo */
      state = convertLegacyState(legacy.state);
      myId = state.players[0].id;
      if (legacy.meta) {
        secret = b64urlToBytes(legacy.meta.secret);
        brokerIndex = legacy.meta.brokerIndex || 0;
        onlyBroker = true;
      } else {
        secret = randomBytes(16);
        brokerIndex = 0;
        onlyBroker = false;
      }
    }
    var codigoSalvo = saved && normalizeRoomCode(saved.roomCode);
    var codigoTs = (saved && saved.roomCodeTs) || 0;
    var prepararCodigo = codigoSalvo
      ? Promise.resolve(codigoSalvo)
      : deriveRoomCode(secret); // salva antiga: código de 5 de antes
    prepararCodigo.then(function (codigo) {
      return startRelay(secret, brokerIndex, onlyBroker, name, codigo,
        codigoTs);
    }).then(function (relay) {
      if (ui.relay !== relay) return;
      ui.role = 'peer';
      ui.myId = myId;
      ui.peer.myId = myId;
      ui.peer.setGenesis(state);
      connectRelay(relay);
      persistGame();
      requestWakeLock();
      render();
      toast(legacy
        ? 'Partida restaurada. Os outros entram de novo pelo mesmo código ou convite.'
        : 'Partida restaurada. Sincronizando com quem estiver na sala…');
    }).catch(function () { setRelayStatus('falhou'); });
  }
  function entrarNaSala(invite, codigoDigitado) {
    /* toque duplo no nome/botão não reinicia a entrada */
    if (ui.relay && ui.relay.joining && ui.relay.secret && invite.secret &&
        bytesToB64url(ui.relay.secret) === bytesToB64url(invite.secret)) return;
    var name = saveName();
    if (!name) { avisarFaltaNome(); return; }
    /* entrada explícita manda: mesmo com partida salva de outra sala,
       entra nesta; a salva só é substituída depois de entrar de fato
       (concluirEntrada grava), nunca antes nem se a entrada falhar.
       Limpar pendingInvite/hash impede o convite antigo da sala salva
       de ressuscitar num recarregar e jogar de volta para ela. */
    ui.pendingInvite = null;
    limparHashConvite();
    var destino = entryDestination(savedGameV18(), invite);
    startRelay(invite.secret, invite.brokerIndex, true, name,
        codigoDigitado || null, codigoDigitado ? Date.now() : 0)
      .then(function (relay) {
        if (ui.relay !== relay) return;
        relay.joining = { name: name, color: corParaEntrar(),
          since: Date.now(), probing: false, destino: destino,
          inviteText: encodeInvite(invite.secret, invite.brokerIndex) };
        openModal('<h2>Entrando na sala…</h2>' +
          '<p class="legenda">Pedindo a partida a quem já está na sala. ' +
          'Mantenha esta página aberta.</p>' +
          '<button class="botao fantasma" data-action="cancelar-entrada-servidor">Cancelar</button>');
        connectRelay(relay);
        relay.joinTimer = setInterval(function () {
          if (ui.relay !== relay || !relay.joining) {
            clearInterval(relay.joinTimer);
            return;
          }
          if (ui.peer && !relay.joining.probing) ui.peer.requestSync(true);
          if (Date.now() - relay.joining.since > 20000) {
            clearInterval(relay.joinTimer);
            var joining = relay.joining;
            relay.joining = null;
            stopRelay();
            ui.peer = null; ui.role = null; ui.view = null; ui.myId = null;
            openModal('<h2>Ninguém respondeu</h2>' +
              '<p class="legenda">Não achei ninguém nesta sala. Confira o ' +
              'código e se quem está jogando já recarregou a página para a ' +
              'versão 59 — versões antigas não entram na mesma partida.' +
              (savedGameV18() || savedLegacyGame()
                ? ' Sua partida salva continua guardada neste dispositivo.'
                : '') + '</p>' +
              '<button class="botao" data-action="voltar-inicio">Voltar ao início</button>');
            void joining;
          }
        }, 2500);
      }).catch(function () {
        openModal('<h2>Não deu para entrar</h2><p class="legenda">Não consegui ' +
          'preparar a conexão neste navegador.</p>' +
          '<button class="botao" data-action="voltar-inicio">Voltar ao início</button>');
      });
  }
  function concluirEntrada() {
    /* entrou de fato: só agora a nova sala vira a partida salva */
    ui.pendingInvite = null;
    limparHashConvite();
    var relay = ui.relay;
    if (relay) {
      relay.joining = null;
      clearInterval(relay.joinTimer);
    }
    ui.role = 'peer';
    ui.peer.joined = true;
    ui.peer.announcePresence();
    republicarCodigoComFrequencia(relay);
    closeModal();
    requestWakeLock();
    toast('Você entrou na sala!');
    refreshView();
    persistGame();
    render();
  }
  function falharEntrada(message) {
    stopRelay();
    ui.peer = null; ui.role = null; ui.view = null; ui.myId = null; ui.state = null;
    openModal('<h2>Não deu para entrar</h2><p class="legenda">' +
      esc(message) + '</p>' +
      '<button class="botao" data-action="voltar-inicio">Voltar ao início</button>');
  }
  /* Com o snapshot na mão, decide: retomar o lugar, assumir o nome que
     estava desconectado, entrar como jogador novo ou recusar. */
  function decidirEntrada() {
    var relay = ui.relay;
    if (!relay || !relay.joining || relay.joining.probing) return;
    /* espera um instante coletando snapshots e decide pela cópia mais
       recente, não pela primeira que responder */
    if (!relay.joining.settled) {
      if (!relay.joining.settleTimer) {
        relay.joining.settleTimer = setTimeout(function () {
          if (ui.relay !== relay || !relay.joining) return;
          relay.joining.settled = true;
          decidirEntrada();
        }, 600);
      }
      return;
    }
    var joining = relay.joining;
    /* a sala da entrada é a do convite/código digitado, nunca a salva */
    if (joining.inviteText &&
        bytesToB64url(decodeInvite(joining.inviteText).secret) !==
          bytesToB64url(relay.secret)) {
      falharEntrada('Esse convite não é da sala que você pediu. ' +
        'Confira o código e tente de novo.');
      return;
    }
    var plan = planJoin(ui.peer.state, relay.peerId, joining.name);
    if (plan.kind === 'error') { falharEntrada(plan.message); return; }
    if (plan.kind === 'resume') {
      ui.myId = plan.playerId;
      ui.peer.myId = plan.playerId;
      concluirEntrada();
      return;
    }
    if (plan.kind === 'claim') {
      /* mesmo nome já na partida: só assume se ele não estiver presente */
      joining.probing = true;
      ui.peer.askPresence();
      setTimeout(function () {
        if (ui.relay !== relay || !relay.joining) return;
        var p = ui.peer.presence[plan.playerId];
        if (p && !p.offline && Date.now() - p.last < 10000 &&
            p.peer !== relay.peerId) {
          falharEntrada('Já há um jogador chamado ' + joining.name +
            ' conectado na sala. Escolha outro nome e entre de novo.');
          return;
        }
        ui.myId = plan.playerId;
        ui.peer.myId = plan.playerId;
        concluirEntrada();
      }, 1300);
      return;
    }
    /* jogador novo na sala */
    ui.myId = relay.peerId;
    ui.peer.myId = relay.peerId;
    var result = ui.peer.doAction({ type: 'addPlayer',
      player: { id: relay.peerId, name: joining.name,
        color: joining.color || null } });
    if (!result.ok) { falharEntrada(result.error); return; }
    concluirEntrada();
  }
  function inviteQrText() {
    if (!ui.relay || !ui.relay.secret) return '';
    return inviteUrl(location.href, ui.relay.secret, ui.relay.brokerIndex);
  }
  /* Bolinha da cor do jogador, ao lado do nome. A do próprio nome é
     tocável e abre o seletor de cores; a dos outros só identifica. */
  function colorDotHtml(p, view) {
    var info = playerColorInfo(p.color);
    if (p.id === view.youId) {
      return '<button type="button" class="cor-bolinha tocavel" ' +
        'style="background-color:' + info.hex + '" data-action="escolher-cor" ' +
        'aria-label="Sua cor: ' + esc(info.name) +
        '. Toque para trocar" title="Sua cor: ' + esc(info.name) +
        ' — toque para trocar"></button>';
    }
    return '<span class="cor-bolinha" style="background-color:' + info.hex +
      '" title="' + esc(p.name) + ': ' + esc(info.name) + '"></span>';
  }
  function openColorPicker() {
    if (!ui.view) return;
    ui.conviteAberto = false; // o seletor substitui o convite aberto
    var me = ui.view.players.filter(function (p) {
      return p.id === ui.view.youId;
    })[0];
    if (!me) return;
    var opcoes = PLAYER_COLORS.map(function (c) {
      var dono = ui.view.players.filter(function (p) {
        return p.color === c.id;
      })[0];
      var atual = dono && dono.id === me.id;
      var sub = atual ? 'sua cor'
        : dono ? nomeDeHtml(dono) + ' · trocar' : 'livre';
      return '<button type="button" class="cor-opcao' +
        (atual ? ' atual' : '') + '" data-action="trocar-cor" data-cor="' +
        c.id + '" aria-label="' + esc(c.name) + (atual ? ' (sua cor)' :
          dono ? ' (de ' + esc(dono.name) + ', trocar)' : '') + '">' +
        '<span class="cor-bolinha grande" style="background-color:' + c.hex +
        '"></span><span class="cor-opcao-nome">' + esc(c.name) +
        (atual ? ' ✓' : '') + '</span>' +
        '<span class="cor-opcao-sub">' + sub + '</span></button>';
    }).join('');
    openModal('<h2>Sua cor</h2>' +
      '<p class="legenda">Toque numa cor. Se for de outra pessoa, ' +
      'vocês trocam.</p>' +
      '<div class="cores-grade">' + opcoes + '</div>' +
      '<button class="botao fantasma" data-action="fechar-modal">Fechar</button>');
  }

  /* Quem já entrou na sala, para ver junto do QR Code sem fechar nada. */
  function joinedPlayersHtml() {
    if (!ui.view || !ui.view.players) return '';
    var chips = ui.view.players.map(function (p) {
      return '<span class="chip-entrou' + (p.connected ? '' : ' fora') + '">' +
        colorDotHtml(p, ui.view) + nomeDeHtml(p) +
        (p.id === ui.view.youId ? ' (você)' : '') +
        (p.connected ? '' : ' · desconectado') + '</span>';
    }).join('');
    return '<div class="quem-entrou"><p class="quem-entrou-titulo">' +
      'Quem já entrou: ' + ui.view.players.length + ' de 4</p>' +
      '<div class="chips-entrou">' + chips + '</div></div>';
  }
  /* Bloco do convite (sala e pop-up da mesa): primeiro o código da sala,
     com quem já entrou logo abaixo; o QR Code não aparece de cara — só
     quando ele toca em "Mostrar QR Code". Convite é só código ou
     QR Code (v127). */
  function inviteBlockHtml(opts) {
    opts = opts || {};
    var code = ui.relay && ui.relay.roomCode;
    return (code
        ? '<div class="codigo-sala-destaque"><span>Código da sala</span>' +
          '<div class="codigo-sala-linha"><strong>' + esc(code) +
          '</strong>' +
          '<button type="button" class="atualizar-codigo" ' +
          'data-action="atualizar-codigo" ' +
          'aria-label="Atualizar o código da sala" ' +
          'title="Atualizar o código da sala">↻</button></div></div>' +
          (opts.enxuto ? ''
            : '<p class="legenda">Quem for jogar pode digitar esse código na ' +
              'tela inicial do jogo ou ler o QR Code com a câmera do ' +
              'dispositivo. O mesmo convite vale para todos os jogadores.</p>')
        : '<p class="legenda">Quem for jogar lê o QR Code com a câmera do ' +
          'dispositivo. O mesmo convite vale para todos os jogadores.</p>') +
      (opts.enxuto ? '' : joinedPlayersHtml()) +
      '<div class="convite-acoes">' +
      '<button class="botao secundario mostrar-qr" ' +
      'data-action="alternar-qr" ' +
      'aria-expanded="' + (ui.qrAberto ? 'true' : 'false') + '">' +
      (ui.qrAberto ? 'Esconder QR Code'
        : opts.enxuto ? 'Mostrar QR Code do convite'
        : 'Mostrar QR Code') + '</button>' +
      '</div>' +
      (ui.qrAberto ? '<canvas id="qr-canvas" class="qr"></canvas>' : '');
  }
  /* Redesenha o convite onde ele estiver (pop-up aberto ou sala),
     mantendo o QR Code aberto/fechado como ele deixou. */
  function refreshInvite() {
    if (ui.conviteAberto && $modal.classList.contains('aberto')) {
      openInviteModal(true);
    } else {
      render();
    }
    if (ui.qrAberto) showQr(inviteQrText());
  }
  function openInviteModal(manter) {
    if (!manter) {
      /* abrir o convite de novo volta ao começo: código primeiro, sem QR
         Code de cara */
      ui.qrAberto = false;
    }
    ui.conviteAberto = true;
    /* abrir o convite é o momento de compartilhar: código fresco e
       republicação frequente por um instante (v87) */
    if (!manter) republicarCodigoComFrequencia(ui.relay, 30000);
    openModal('<h2>Convite para a sala</h2>' +
      (ui.relayStatus === 'conectado' ? '' :
        '<p class="legenda">Conectando… quem digitar o código entra ' +
        'assim que conectar.</p>') +
      inviteBlockHtml() +
      '<button class="botao fantasma" data-action="fechar-modal">Fechar</button>');
    if (ui.qrAberto) showQr(inviteQrText());
  }
  function acceptInvite(text, codigoDigitado) {
    var invite;
    try { invite = decodeInvite(text); }
    catch (e) { toast(e.message); return; }
    /* este convite é o destino explícito: nenhum convite/hash antigo
       (ex.: o da partida salva) pode ficar pendente por cima dele */
    limparHashConvite();
    if (!saveName()) {
      /* sem nome ainda: cai na tela do nome, já com o convite guardado */
      ui.pendingInvite = encodeInvite(invite.secret, invite.brokerIndex);
      closeModal();
      renderInviteLanding();
      return;
    }
    ui.pendingInvite = null;
    entrarNaSala(invite, codigoDigitado);
  }

  /* Procura salas pelo código curto: pergunta aos servidores conhecidos
     em paralelo pelos convites retidos e junta os candidatos. Não para
     no primeiro que responder: código de 3 caracteres pode ter duas
     salas (colisão) ou um convite velho de sala encerrada num servidor
     e o da sala viva em outro — quem entra confere antes de cair numa
     sala. Espera uma folga depois do primeiro candidato e tem teto. */
  var codeLookup = null; // {cancelled: bool, clients: []}
  function cancelCodeLookup() {
    if (!codeLookup) return;
    codeLookup.cancelled = true;
    codeLookup.clients.forEach(function (c) {
      try { c.end(true); } catch (e) { /* ok */ }
    });
    codeLookup = null;
  }
  function findCodeCandidates(code, maxMs) {
    return roomCodeTopic(code).then(function (topic) {
      return new Promise(function (resolve) {
        if (!global.mqtt) return resolve({ revogado: false, salas: [] });
        var lookup = { cancelled: false, clients: [] };
        codeLookup = lookup;
        var candidatos = [], done = false, graceTimer = null;
        function finish() {
          if (done) return;
          done = true;
          clearTimeout(timer);
          clearTimeout(graceTimer);
          lookup.clients.forEach(function (c) {
            try { c.end(true); } catch (e) { /* ok */ }
          });
          if (codeLookup === lookup) codeLookup = null;
          resolve(lookup.cancelled ? 'cancelado'
            : chooseCodeCandidates(candidatos));
        }
        var timer = setTimeout(finish, maxMs || 15000);
        BROKERS.forEach(function (url) {
          var client;
          try {
            client = global.mqtt.connect(url, {
              clientId: 'ssp-codigo-' + randomHex(8),
              clean: true, keepalive: 30, connectTimeout: 8000,
              reconnectPeriod: 0, protocolVersion: 4
            });
          } catch (e) { return; }
          lookup.clients.push(client);
          client.on('connect', function () {
            client.subscribe(topic, { qos: 1 });
          });
          client.on('message', function (t, payload) {
            if (t !== topic || done) return;
            var text = payload.toString();
            if (!text) return; // retido limpo (sala encerrada)
            decryptInviteWithCode(code, text).then(function (found) {
              if (!found || done) return;
              candidatos.push(found);
              if (!graceTimer) graceTimer = setTimeout(finish, 2500);
            });
          });
          client.on('error', function () { /* outro servidor pode responder */ });
        });
        if (!lookup.clients.length) finish();
      });
    });
  }
  /* Antes de adotar um código sorteado/trocado, confere se já há outra
     sala viva com ele (convite retido recente de outro segredo). Se
     houver, sorteia outro — é a defesa contra colisão dos 3 caracteres.
     Servidor inacessível não trava: adota e publica mesmo assim, e quem
     entrar ainda confere os candidatos pela lista de nomes. */
  function conferirCodigoLivre(relay, tentativas) {
    var code = relay.roomCode;
    if (!code) { relay.codePronto = true; return; }
    findCodeCandidates(code, 3000).then(function (resultado) {
      if (ui.relay !== relay || relay.roomCode !== code) return;
      var meuSegredo = bytesToB64url(relay.secret);
      var ocupada = resultado && resultado.salas && resultado.salas.some(
        function (sala) {
          var segredo = null;
          try { segredo = bytesToB64url(decodeInvite(sala.invite).secret); }
          catch (e) { /* convite inválido não ocupa */ }
          return segredo && segredo !== meuSegredo &&
            Date.now() - (sala.ts || 0) < 10 * 60 * 1000;
        });
      if (ocupada && tentativas < 6) {
        aplicarCodigoSala(randomRoomCode(), Date.now(), 'local');
        relay.codePronto = false;
        conferirCodigoLivre(relay, tentativas + 1);
        return;
      }
      relay.codePronto = true;
      republicarCodigoComFrequencia(relay);
      if (ui.view) render();
    }).catch(function () {
      if (ui.relay === relay) {
        relay.codePronto = true;
        republicarCodigoComFrequencia(relay);
      }
    });
  }
  /* Setinha ↻: gera código novo para a MESMA sala. O segredo e a partida
     não mudam, ninguém cai; o código antigo ganha aviso de revogado e
     quem já está dentro aprende o novo pela sala. */
  function gerarNovoCodigo() {
    var relay = ui.relay;
    if (!relay || !ui.peer || !ui.peer.joined) return;
    var novo = randomRoomCode();
    while (novo === relay.roomCode) novo = randomRoomCode();
    var ts = Date.now();
    aplicarCodigoSala(novo, ts, 'local');
    relay.codePronto = false;
    ui.peer.announceRoomCode(novo, ts);
    conferirCodigoLivre(relay, 0);
    closeModal();
    toast('Código novo da sala: ' + novo);
    refreshInvite();
  }
  function enterByCode(rawCode) {
    if (!nomePreenchido()) {
      /* com modal aberto (ex.: "Tentar de novo") não rouba o foco
         para trás do modal; só o aviso */
      if ($modal.classList.contains('aberto')) {
        toast('Preencha seu nome para entrar');
        atualizarBotoesNome();
      } else {
        avisarFaltaNome();
      }
      return;
    }
    var code = normalizeRoomCode(rawCode);
    if (!code) {
      toast('O código tem 3 letras. Confira e tente de novo.');
      return;
    }
    saveName(); // guarda o nome digitado, se houver
    /* v87: se o código acabou de ser criado, a publicação dele pode
       levar alguns segundos para aparecer no servidor — em vez de
       dizer "não achei" de primeira, repete a busca automaticamente
       por até ~18s, com espera clara e cancelável. Achou (uma sala,
       colisão ou revogado), resolve na hora como antes. */
    var busca = { cancelada: false };
    ui.buscaCodigo = busca;
    var limite = Date.now() + 18000;
    var tentativa = 0;
    function mostrarProcurando() {
      openModal('<h2>Procurando a sala…</h2>' +
        '<p class="legenda">Código <strong>' + esc(code) + '</strong>. ' +
        (tentativa === 0
          ? 'Um instante.'
          : 'Ainda procurando — se o código acabou de ser criado, ' +
            'ele pode levar alguns segundos para funcionar.') + '</p>' +
        '<button class="botao fantasma" data-action="cancelar-busca-codigo">' +
        'Cancelar</button>');
    }
    function tentar() {
      if (busca.cancelada) return;
      mostrarProcurando();
      tentativa++;
      findCodeCandidates(code, 6000).then(function (resultado) {
        if (busca.cancelada || resultado === 'cancelado') return;
        if (!resultado.revogado && !resultado.salas.length &&
            Date.now() < limite) {
          setTimeout(tentar, 800);
          return;
        }
        resolverBuscaCodigo(code, resultado);
      }).catch(function () {
        if (busca.cancelada) return;
        if (Date.now() < limite) { setTimeout(tentar, 800); return; }
        toast('Não achei sala com esse código. Confira as letras e tente de novo.');
        closeModal();
      });
    }
    tentar();
  }
  function resolverBuscaCodigo(code, resultado) {
      if (resultado.revogado) {
        openModal('<h2>Esse código foi trocado</h2>' +
          '<p class="legenda">Quem está na sala gerou um código novo e ' +
          'o <strong>' + esc(code) + '</strong> não vale mais. Peça o ' +
          'código novo a quem está jogando.</p>' +
          '<button class="botao" data-action="entrar-sala">Tentar de novo</button>' +
          '<button class="botao fantasma" data-action="cancelar-entrada">' +
          'Cancelar</button>');
        return;
      }
      if (!resultado.salas.length) {
        openModal('<h2>Não achei a sala</h2>' +
          '<p class="legenda">Não achei sala com esse código. Confira as ' +
          'letras e tente de novo — ou peça a quem está na sala para ' +
          'tocar na setinha ↻ ao lado do código e mandar o código novo.' +
          (savedGameV18() || savedLegacyGame()
            ? ' Sua partida salva continua guardada neste dispositivo.'
            : '') + '</p>' +
          '<button class="botao" data-action="entrar-sala">Tentar de novo</button>' +
          '<button class="botao fantasma" data-action="cancelar-entrada">' +
          'Cancelar</button>');
        return;
      }
      if (resultado.salas.length > 1) {
        /* colisão: duas salas com o mesmo código — escolhe pelos nomes,
           sem cair na sala errada */
        ui.codigoCandidatos = { code: code, salas: resultado.salas };
        var opcoes = resultado.salas.map(function (sala, i) {
          var nomes = sala.nomes && sala.nomes.length
            ? sala.nomes.join(', ') : 'jogadores sem nome no convite';
          return '<button class="botao grande" ' +
            'data-action="escolher-sala-codigo" data-id="' + i + '">' +
            'Sala de ' + esc(nomes) +
            (sala.fase && sala.fase !== 'lobby' ? ' (jogando)' : '') +
            '</button>';
        }).join('');
        openModal('<h2>Tem mais de uma sala com esse código</h2>' +
          '<p class="legenda">Confira quem já está na sua sala e toque ' +
          'nela:</p>' + opcoes +
          '<button class="botao fantasma" data-action="cancelar-entrada">' +
          'Cancelar</button>');
        return;
      }
      acceptInvite(resultado.salas[0].invite, code);
  }
  function codeEntryHtml(avisoId, nome) {
    return '<div class="codigo-entrada">' +
      '<input class="entrada codigo-sala-input" maxlength="9" ' +
      'placeholder="Código de 3 letras" aria-label="Código da sala" ' +
      'value="' + esc(ui.inicioCodigo || '') + '" ' +
      'autocomplete="off" autocapitalize="characters" spellcheck="false" ' +
      'enterkeyhint="go">' +
      '<button class="botao codigo-entrar" data-action="entrar-com-codigo"' +
      ' data-exige-codigo' +
      attrsExigeNome(avisoId || 'aviso-nome-inicio', nome) +
      (nomePreenchido(nome) && !codigoSalaCompleto(ui.inicioCodigo)
        ? ' disabled' : '') + '>' +
      'Entrar</button></div>';
  }

  /* ---------- entrar numa sala ---------- */
  /* v127/item 145: entrar é só pelo código de 3 letras ou lendo o
     QR Code — sem opção de colar convite. "Tentar de novo" (código
     trocado/não achado) volta à tela inicial com o Entrar expandido. */
  function startJoin() {
    if (!nomePreenchido()) {
      avisarFaltaNome();
      return;
    }
    saveName();
    closeModal();
    ui.inicioAberto = 'entrar';
    renderHome();
    var campoCodigo = document.querySelector('.codigo-sala-input');
    if (campoCodigo) campoCodigo.focus();
  }
  function lerQrCodeConvite() {
    if (!nomePreenchido()) {
      avisarFaltaNome();
      return;
    }
    saveName();
    openScanner(function (code) { acceptInvite(code); },
      function () {
        closeModal();
        ui.inicioAberto = 'entrar';
        renderHome();
      });
  }
  function bindCodeEntryEnter() {
    document.querySelectorAll('.codigo-sala-input').forEach(function (input) {
      input.addEventListener('keydown', function (ev) {
        /* v128: código incompleto não busca sala, nem pelo Enter */
        if (ev.key === 'Enter' && codigoSalaCompleto(input.value)) {
          enterByCode(input.value);
        }
      });
      input.addEventListener('input', function () {
        ui.inicioCodigo = input.value;
        atualizarBotoesNome();
      });
    });
  }

  /* ---------- telas ---------- */
  /* botão Convite no cabeçalho, junto do Placar:
     aparece na sala e na mesa (quem está numa sala pode convidar) e abre
     o mesmo modal de sempre (QR/código/quem já entrou) */
  function atualizarBotaoConvite() {
    var btn = document.getElementById('convite-botao');
    if (!btn) return;
    btn.classList.toggle('oculta', !(ui.role && ui.view));
  }
  /* botão Placar no cabeçalho: aparece
     durante toda a partida (v118/item 136: é nele que fica o botão
     de encerrar a partida, mesmo antes da primeira rodada acabar) */
  function atualizarBotaoPlacar() {
    var btn = document.getElementById('placar-botao');
    if (!btn) return;
    var mostrar = !!(ui.view && ui.view.phase !== 'lobby');
    btn.classList.toggle('oculta', !mostrar);
    btn.classList.toggle('ativo', !!ui.placarAberto);
    /* v137/item 155: aberto, o botão vira "Esconder placar" em
       qualquer tela (celular e iPad) — antes, em tela estreita o
       texto ficava curto e a pessoa não sabia como voltar; o
       cabeçalho encolhe título/botões no CSS para caber */
    btn.textContent = ui.placarAberto ? 'Esconder placar' : 'Placar';
    btn.setAttribute('aria-expanded', ui.placarAberto ? 'true' : 'false');
  }
  /* girar/redimensionar muda os textos curtos do cabeçalho; na tela
     cheia de escolher a posição do roubo (v92), redesenha para as
     cartas recalcularem o maior tamanho na nova orientação */
  var rouboResizeTimer = null;
  window.addEventListener('resize', function () {
    atualizarBotaoPlacar();
    posicionarDecisao();
    if (document.querySelector('.roubo-tela-cheia')) {
      clearTimeout(rouboResizeTimer);
      rouboResizeTimer = setTimeout(render, 120);
    }
  });

  function render() {
    atualizarBolinhaStatus();
    atualizarBotaoConvite();
    atualizarBotaoPlacar();
    /* convite aberto: atualiza quem entrou sem fechar o QR Code */
    if (ui.conviteAberto && $modal.classList.contains('aberto')) {
      openInviteModal(true);
    }
    if (!ui.role || !ui.view) {
      encerrarLegendaCaranguejo();
      marcarPodioForaDeTela();
      /* v120: fora da mesa a decisão saiu de tela — voltar a ela
         depois é entrada nova e as pílulas se apresentam */
      if (ui.decisaoApresentacao && !ui.decisaoApresentacao.saiuEm) {
        ui.decisaoApresentacao.saiuEm = Date.now();
      }
      return renderHome();
    }
    if (ui.view.phase === 'lobby') {
      encerrarLegendaCaranguejo();
      marcarPodioForaDeTela();
      if (ui.decisaoApresentacao && !ui.decisaoApresentacao.saiuEm) {
        ui.decisaoApresentacao.saiuEm = Date.now();
      }
      return renderLobby();
    }
    return renderGame();
  }

  /* v107/item 123: "Como jogar" e "Ver o vídeo" nas telas de antes
     da partida (inicial e sala) viraram desenho singelo + nome
     embaixo, lado a lado e centrados embaixo dos botões principais
     — sem contorno nem fundo de botão (a prévia com botões
     contornados foi rejeitada), mas com destaque suficiente para a
     pessoa perceber que ali há conteúdo, sem competir com os três
     botões. Livrinho aberto com interrogação dourada e telinha com
     play rosa-coral, SVG embutido (sem emoji). Na mesa (v56) eles
     continuam ocultos no nome do jogo, no cabeçalho (pop-up do
     título inalterado). */
  function regrasAtalhosHtml() {
    var livrinho =
      '<svg class="regras-atalho-icone" viewBox="0 0 48 48" ' +
      'aria-hidden="true" focusable="false">' +
      '<path d="M10 8h13v32H10z" fill="#f4ecd8" stroke="#b09a6a" ' +
      'stroke-width="1.5"></path>' +
      '<path d="M25 8h13v32H25z" fill="#e8dcc0" stroke="#b09a6a" ' +
      'stroke-width="1.5"></path>' +
      '<path d="M23 8v32" stroke="#b09a6a" stroke-width="2"></path>' +
      '<circle cx="31.5" cy="19" r="6.5" fill="#f2c230"></circle>' +
      '<text x="31.5" y="23.5" text-anchor="middle" font-size="11" ' +
      'font-weight="900" fill="#1a1400">?</text></svg>';
    var telinha =
      '<svg class="regras-atalho-icone" viewBox="0 0 48 48" ' +
      'aria-hidden="true" focusable="false">' +
      '<rect x="6" y="11" width="36" height="26" rx="6" ' +
      'fill="#123f63" stroke="#7fc8bc" stroke-width="2.5"></rect>' +
      '<path d="M21 18l11 6-11 6z" fill="#e04a63"></path></svg>';
    return '<div class="regras-atalhos">' +
      '<button class="regras-atalho" data-action="regras">' +
      livrinho + '<span>Como jogar</span></button>' +
      '<button class="regras-atalho" data-action="ver-video">' +
      telinha + '<span>Ver o vídeo</span></button></div>';
  }

  /* Quem lê o QR Code de convite cai direto aqui: só colocar o nome e
     entrar. Nada de "Entrar numa sala" nem ler QR Code de novo. */
  function renderInviteLanding() {
    $app.className = 'app';
    var nomeSalvo = localStorage.getItem('ssp-nome') || '';
    var chips = chipsNomeHtml('nome-preset-entrar', nomeSalvo);
    $app.innerHTML =
      '<section class="cartao destaque">' +
      '<p class="legenda"><strong>Você foi convidado para uma sala.</strong> ' +
      'Toque na bolinha ao lado do nome para escolher sua cor e toque no ' +
      'seu nome — ou escreva e toque em Entrar — e você já entra na sala ' +
      'esperando a partida começar.</p>' +
      campoNomeCorHtml(nomeSalvo, ' enterkeyhint="go"') +
      avisoNomeHtml('aviso-nome-convite', nomeSalvo) +
      '<div class="chips">' + chips + '</div>' +
      '<button class="botao grande" data-action="entrar-convite"' +
      attrsExigeNome('aviso-nome-convite', nomeSalvo) + '>' +
      'Entrar na sala</button>' +
      '<button class="botao fantasma" data-action="ignorar-convite">' +
      'Não é esse convite? Ir para a tela inicial</button>' +
      '</section>' +
      '<p class="versao">Sea Salt &amp; Paper celulares · versão ' +
        VERSAO_ATUAL + '</p>';
    bindNomeCorInicial();
    var input = document.getElementById('nome');
    if (input) {
      input.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter' && ui.pendingInvite) {
          if (!nomePreenchido()) {
            avisarFaltaNome();
            return;
          }
          acceptInvite(ui.pendingInvite);
        }
      });
    }
  }

  function renderHome() {
    atualizarBotaoConvite();
    atualizarBotaoPlacar();
    if (ui.pendingInvite) return renderInviteLanding();
    $app.className = 'app';
    var savedV18 = savedGameV18();
    var savedLegacy = savedV18 ? null : savedLegacyGame();
    var saved = savedV18 ? savedV18.state
      : savedLegacy ? savedLegacy.state : null;
    var nomeSalvo = localStorage.getItem('ssp-nome') || '';
    /* v104/item 120: tela inicial reorganizada (prévia aprovada) —
       nome editável com o círculo da cor ao lado e três botões do
       mesmo tamanho, um embaixo do outro: Continuar partida salva
       (só quando há partida), Criar uma sala e Entrar numa sala.
       Continuar e Entrar expandem embaixo do próprio botão; um
       expande por vez (inclusive a fileira de cores). Criar já cria
       e a sala aberta é a expansão enxuta do lobby. Sem frases
       descritivas: só os botões. */
    var salvaHtml = '';
    if (saved) {
      var coresSalvas = assignedPlayerColors(saved);
      var nomesHtml = saved.players.map(function (pl) {
        return nomeCorHtml(pl.name, coresSalvas[pl.id]);
      }).join(', ');
      var detalheHtml = saved.phase === 'lobby'
        ? 'Sala aberta · ' + nomesHtml
        : (saved.phase === 'matchEnd' ? 'Partida encerrada'
            : 'Rodada ' + saved.round) + ' · ' +
          saved.players.map(function (pl) {
            return nomeCorHtml(pl.name, coresSalvas[pl.id]) + ' ' +
              (pl.total || 0);
          }).join(' · ');
      salvaHtml =
        '<button class="botao grande inicio-opcao opcao-salva" ' +
        'data-action="alternar-inicio" data-id="salva" ' +
        'data-inicio-botao="salva" aria-expanded="' +
        (ui.inicioAberto === 'salva' ? 'true' : 'false') +
        '">Continuar partida salva</button>' +
        inicioPainelHtml('salva',
          '<div class="inicio-painel-caixa caixa-salva">' +
          '<p class="inicio-salva-nomes">' + nomesHtml + '</p>' +
          '<p class="legenda inicio-salva-detalhe">' + detalheHtml +
          '</p>' +
          '<button class="botao grande opcao-salva" ' +
          'data-action="continuar-salva">Continuar esta partida</button>' +
          '<button class="botao fantasma" data-action="apagar-salva">' +
          'Apagar</button></div>');
    }
    $app.innerHTML =
      '<section class="cartao inicio-cartao">' +
      campoNomeCorHtml(nomeSalvo) +
      avisoNomeHtml('aviso-nome-inicio', nomeSalvo) +
      coresFileiraHtml(nomeSalvo) +
      '<div class="inicio-opcoes">' + salvaHtml +
      '<button class="botao grande inicio-opcao opcao-criar" ' +
      'data-action="criar-sala"' +
      attrsExigeNome('aviso-nome-inicio', nomeSalvo) +
      '>Criar uma sala</button>' +
      '<button class="botao grande inicio-opcao opcao-entrar" ' +
      'data-action="alternar-inicio" data-id="entrar" ' +
      'data-inicio-botao="entrar" aria-expanded="' +
      (ui.inicioAberto === 'entrar' ? 'true' : 'false') +
      '">Entrar numa sala</button>' +
      inicioPainelHtml('entrar',
        '<div class="inicio-painel-caixa caixa-entrar">' +
        codeEntryHtml('aviso-nome-inicio', nomeSalvo) +
        '<button class="botao grande roxo-entrar" ' +
        'data-action="ler-convite"' +
        attrsExigeNome('aviso-nome-inicio', nomeSalvo) +
        '>Ler QR Code</button>' +
        '</div>') +
      '</div></section>' + regrasAtalhosHtml() +
      '<p class="versao">Sea Salt &amp; Paper celulares · versão ' +
        VERSAO_ATUAL + '</p>';
    bindCodeEntryEnter();
    bindNomeCorInicial();
  }

  /* Símbolo de cartas na mão: três cartinhas juntinhas em leque, SVG
     embutido (sem imagem externa), na cor do texto. */
  function cartasSimboloHtml() {
    return '<svg class="cartas-simbolo" viewBox="0 0 38 28" ' +
      'aria-hidden="true" focusable="false">' +
      '<g fill="var(--cartao)" stroke="currentColor" stroke-width="1.8">' +
      '<rect x="4" y="5" width="13" height="19" rx="2.5" ' +
      'transform="rotate(-14 10 24)"></rect>' +
      '<rect x="21" y="5" width="13" height="19" rx="2.5" ' +
      'transform="rotate(14 28 24)"></rect>' +
      '<rect x="12.5" y="3" width="13" height="19" rx="2.5"></rect></g></svg>';
  }
  /* Quantidade de cartas de uma pilha/monte na mesa (v41): só o mesmo
     símbolo de três cartinhas em leque dos jogadores + o número ao
     lado, sem escrito nenhum em cima da carta. */
  function pilhaQuantidadeHtml(n, rotulo) {
    return '<div class="pilha-quantidade" title="' + n + ' ' + rotulo +
      '" aria-label="' + n + ' ' + rotulo + '">' + cartasSimboloHtml() +
      '<strong>' + n + '</strong></div>';
  }
  /* Verso da carta (v41): a imagem que o Alexandre mandou
     (azul-marinho ornamentado, barquinho de origami com sol dourado em
     cima e invertido embaixo, "Sea Salt & Paper" no topo e invertido
     embaixo, âncoras, conchas, losango com estrela no centro).
     v48: a moldura dourada por CSS (v45) ficou estranha; a estratégia
     mudou para a própria imagem — preenchimento a partir das bordas
     (flood fill) sobre a margem branca/creme externa da imagem
     original, trocando só essa margem por azul-marinho profundo
     (#062640), que forma a borda inteira da carta. O desenho interno
     (barco, título, ornamentos e cores) ficou intacto, sem vazar
     para o interior claro. Depois, redimensionada para 420x630 e
     comprimida em WebP (qualidade 85) para embutir como data URL,
     já que o push é só texto; proporção original 2:3 mantida.
     v50: ele aprovou a borda escura e pediu o desenho só um
     pouquinho maior, sem ultrapassar a borda — corte de 6px de
     cada lado sobre a margem escura (408x618): a margem afina, o
     desenho cresce um pouco dentro da carta e a borda escura
     continua inteira, sem encostar no desenho. Conferido
     renderizado antes/depois nos tamanhos reais, fundos claro e
     escuro (corte de 8px já deixava a margem fina demais).
     v58: ele pediu o desenho um pouquinho maior ainda, borda um
     pouquinho menor — mais 4px de cada lado sobre o corte da v50
     (400x610, margem escura de ~3px): testados +2/+3/+4/+5px
     renderizados nos tamanhos reais (118/84/46px, fundos claro e
     escuro); +5px já quase apagava a borda de cima/baixo nos
     tamanhos pequenos, +4px mantém a borda escura inteira e
     definida, sem o desenho encostar nela. */
  var VERSO_CARTA_IMG = 'data:image/webp;base64,UklGRkY1AQBXRUJQVlA4IDo1AQAQcAKdASqQAWICPkkcikQioaEZjIdIKASEsrX8Gv6Hh6cKslv2y2f9Vuy+tPsny++SP+D+4PrU'
      + 'eZdL5/K9H/yf/a9Db/i41sxq2Z+OUBytEgtjD1TmP+Y36zdCP0AqN3+b42fsv1FY21wzXLAP0v+56BHM/mZ880xMTHoL/L5p3Sf6'
      + 'F/MP5qf9X10/1f/g/+X3Cv1u/ZPsK+aT9xP3S93/1Ff171KP6B6Y3rWekp5entVfur+53tVZzH/ov9N6AfpX7r/lvyo80fHF6+/d'
      + 'v8j/zP8B7Uf+h/hfBn67/Df9n+8/672F/nf4E/V/2X/K/9//IfuT94P4b/jf4D/T/+n/KejPxz/uf7L/m/2j+Qj82/o/+k/tf+W/'
      + '43+C/e76tvpf+h/oP9n+tvjX7Z/qP+b/cv9R7hHth9T/0v9t/0P/b/wn72fSl8R/yv7d/nvYr7Ef7/+t/6P/5f6j7Af6V/Xv9x/e'
      + 'P3l/yP///9/3D/uv/Z/tf3u9D77x/vP+t/Xv9N+532Bfz7+x/7/++/6L/6/5n/////8bf5n/wf4L/X/tz7RPp3/p/1n/Uftx////'
      + '/+hX87/rv/E/v3+n/+P+a////3+7P/4/tn///nh+4H/x/sX+v////t+1T9ef/V/oP9r//18WM7w4sqJ6CxjIldjjUPOOYL7OqtAe'
      + 'kGa17kSocFs/391f/mApoD0g2tMjD3GofVOAO7xIuVdYYRJ8lDkcjYZ3LJYNtetrn1cMDv+kNoL9HSJCXGXFPepppH/7QeJw+zM+'
      + 'qzM76cjo4OPIRTj6E31qgCH/MQuRxVnIIdtg+mZLL3VspwYjIYT7Hy/7IaJXe2mgflWF8k2UQN9o+W2lQYjYHDpLK1mZM3NYpdOC'
      + 'HEemS+pCub5hlFlMCwwbYxlV2tg99/h3wuWQe3I5qrvVNTLjvzMhmUnPP/D+viXu2+Ml9+gCuwPXMmCAGB7bnOUMp0/xt3yK6zkw'
      + 'tIQ8BgzL51JLmYpGRe+/AawbryqEfMCtDsePz7zh6tlp1weu0xYWXbKSLzWL+rNU22oMZRpcCgE24DFXUR2oo09LedjESGyK5U7f'
      + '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';
  /* v92/v93: grade da escolha da posição do roubo em tela cheia —
     o maior tamanho de carta que cabe na tela inteira sem rolar,
     testando todas as quantidades de colunas (largura E altura
     mandam; empate fica com a grade com menos lugares vazios).
     Desconta título, respiros laterais, área segura aproximada e,
     desde a v93, a faixa do número pequeno EMBAIXO de cada carta
     (fora dela): cada fileira ocupa carta + faixa do número. */
  var ROUBO_NUMERO_FAIXA = 30; // respiro 4 + selo de até ~26
  function rouboTelaCheiaLayout(quantidade, larguraTela, alturaTela) {
    var n = Math.max(1, quantidade | 0);
    var gap = larguraTela >= 700 ? 16 : 10;
    var disponivelL = Math.max(120, larguraTela - 28);
    var disponivelA = Math.max(160, alturaTela - 104);
    var melhor = null;
    for (var colunas = 1; colunas <= n; colunas++) {
      var fileiras = Math.ceil(n / colunas);
      var largura = Math.min(
        (disponivelL - gap * (colunas - 1)) / colunas,
        Math.max(40, (disponivelA - gap * (fileiras - 1)) / fileiras -
          ROUBO_NUMERO_FAIXA) * (360 / 503));
      var vazios = colunas * fileiras - n;
      if (!melhor || largura > melhor.larguraBruta + 2 ||
          (largura >= melhor.larguraBruta - 2 && vazios < melhor.vazios)) {
        melhor = { colunas: colunas, fileiras: fileiras,
          larguraBruta: largura, vazios: vazios, gap: gap };
      }
    }
    melhor.larguraCarta = Math.floor(melhor.larguraBruta);
    melhor.alturaCarta = Math.floor(melhor.larguraCarta * 503 / 360);
    melhor.faixaNumero = ROUBO_NUMERO_FAIXA;
    /* v93: número discreto, com teto — não vira gigante no iPad */
    melhor.fonteNumero = Math.max(13, Math.min(16,
      Math.round(melhor.larguraCarta * 0.09)));
    return melhor;
  }
  function versoCartaHtml(extraClass) {
    return '<img draggable="false" class="carta-verso' +
      (extraClass ? ' ' + extraClass : '') + '" src="' + VERSO_CARTA_IMG +
      '" alt="" aria-hidden="true">';
  }
  /* Jogadores enxutos: só nome (com a bolinha da cor), de quem é a vez
     e quantas cartas tem na mão (símbolo + quantidade). Pontos não
     aparecem aqui — os dele ficam na mão embaixo e o placar atrás do
     botão Placar. Desconectado continua, porque é essencial, com
     Reconectar (e Remover só no saguão). Na mesa (v60) a lista mora
     numa janela pop-up diminuta, escondida por padrão atrás da
     palavra "Jogadores" no bloco da rodada; no saguão continua no
     bloco da sala. */
  function playersListHtml(view, opts) {
    opts = opts || {};
    return '<ul class="jogadores' +
      (opts.compacto ? ' jogadores-compacta' : '') + '">' +
      view.players.map(function (p) {
      var badges = '';
      if (!p.connected) badges += ' <span class="selo alerta">desconectado</span>';
      if (view.currentId === p.id && view.phase === 'playing') {
        badges += ' <span class="selo vez">vez</span>';
      }
      var actions = '';
      if (p.id !== view.youId && !p.connected) {
        actions += '<button class="botao pequeno" data-action="reconectar" data-id="' +
          p.id + '">Reconectar</button>';
        if (opts.lobby) {
          actions += '<button class="botao pequeno fantasma" data-action="remover-jogador" ' +
            'data-id="' + p.id + '">Remover</button>';
        }
      }
      /* v113/item 130: a quantidade de cartas é tocável — abre o
         submenu com as duplas que esse jogador já desceu (só cartas
         públicas; a mão continua secreta). A pílula com a setinha
         mostra que toca, sem texto descritivo extra. */
      var duplasAbertas = ui.jogadoresDuplasId === p.id;
      var cartas = opts.lobby ? ''
        : '<button class="jogador-cartas' +
          (duplasAbertas ? ' aberta' : '') +
          '" data-action="ver-duplas-jogador" data-id="' + p.id +
          '" aria-haspopup="true" aria-expanded="' +
          (duplasAbertas ? 'true' : 'false') + '" title="' + p.handCount +
          (p.handCount === 1 ? ' carta na mão' : ' cartas na mão') +
          '" aria-label="' + p.handCount +
          (p.handCount === 1 ? ' carta na mão' : ' cartas na mão') +
          ' de ' + esc(p.name) +
          '. Toque para ver as duplas descidas">' +
          cartasSimboloHtml() + '<strong>' + p.handCount + '</strong>' +
          '<span class="jogador-cartas-seta" aria-hidden="true">▾</span>' +
          '</button>';
      return '<li class="' + (view.currentId === p.id && view.phase === 'playing'
          ? 'atual' : '') + '" style="--cor-jogador:' +
        playerColorInfo(p.color).hex + '">' +
        '<div class="jogador-topo">' + colorDotHtml(p, view) +
        '<strong>' + nomeDeHtml(p) + '</strong>' + badges + cartas + '</div>' +
        (actions ? '<div class="acoes">' + actions + '</div>' : '') + '</li>';
    }).join('') + '</ul>';
  }

  /* v113/item 130: submenu suspenso dentro da janelinha Jogadores
     com as duplas já descidas do jogador tocado — pares lado a lado
     em miniatura legível; tocar numa dupla mostra as duas um pouco
     maiores na frente (não enormes), tocar nela/fora fecha e volta
     ao submenu. Sem dupla descida, abre mostrando só isso, sucinto.
     Só cartas da mesa (públicas): a mão de ninguém aparece. */
  function jogadoresDuplasHtml(view) {
    if (ui.jogadoresDuplasId == null) return '';
    var p = view.players.filter(function (x) {
      return x.id === ui.jogadoresDuplasId;
    })[0];
    if (!p) {
      ui.jogadoresDuplasId = null;
      ui.jogadoresDuplaAberta = null;
      return '';
    }
    var pares = duplasDescidas(p.table);
    if (ui.jogadoresDuplaAberta != null &&
        !pares[ui.jogadoresDuplaAberta]) {
      ui.jogadoresDuplaAberta = null;
    }
    var html = '<div class="jogadores-duplas" role="dialog" aria-label="Duplas descidas de ' +
      esc(p.name) + '">' +
      '<div class="jogadores-duplas-topo">' +
      '<span class="cor-bolinha mini" style="background-color:' +
      playerColorInfo(p.color).hex + '"></span>' +
      '<strong>' + nomeDeHtml(p) + '</strong>' +
      '<button class="jogadores-duplas-fechar" ' +
      'data-action="fechar-duplas-jogador" aria-label="Fechar as duplas de ' +
      esc(p.name) + '">×</button></div>';
    if (!pares.length) {
      html += '<p class="jogadores-duplas-vazia">Nenhuma dupla descida</p>';
    } else {
      html += '<div class="jogadores-duplas-lista">' + pares.map(
        function (par, i) {
          return '<button class="dupla-descida" ' +
            'data-action="ver-dupla-descida" data-id="' + p.id +
            '" data-dupla="' + i + '" aria-label="Dupla descida: ' +
            esc(cardLabel(par[0])) + ' e ' + esc(cardLabel(par[1])) +
            '. Toque para ver maior">' +
            cardImg(par[0], 'dupla-descida-carta') +
            cardImg(par[1], 'dupla-descida-carta') + '</button>';
        }).join('') + '</div>';
    }
    html += '</div>';
    if (ui.jogadoresDuplaAberta != null) {
      var parAberto = pares[ui.jogadoresDuplaAberta];
      html += '<div class="dupla-ampliada-fundo" ' +
        'data-action="fechar-dupla-descida" role="dialog" ' +
        'aria-label="Dupla descida de ' + esc(p.name) + ': ' +
        esc(cardLabel(parAberto[0])) + ' e ' +
        esc(cardLabel(parAberto[1])) + '. Toque para fechar">' +
        '<div class="dupla-ampliada">' +
        cardImg(parAberto[0], 'dupla-ampliada-carta') +
        cardImg(parAberto[1], 'dupla-ampliada-carta') +
        '</div></div>';
    }
    return html;
  }

  function renderLobby() {
    $app.className = 'app';
    var view = ui.view;
    var disconnected = view.players.some(function (p) { return !p.connected; });
    /* v104/item 120: a sala aberta é a expansão enxuta do "Criar uma
       sala" — código de 3 letras bem grande (com a setinha ↻), quem
       já entrou e QR Code do convite, sem frases
       descritivas. Jogadores entram em tempo real na lista (a
       bolinha da própria cor troca a cor; desconectado tem
       Reconectar/Remover como sempre) e qualquer um começa com 2+.
       Sair cancela a sala criada por engano sem travar ninguém. */
    var controls =
      (ui.relayStatus === 'conectado' ? ''
        : '<p class="legenda">Conectando… o código já é esse; quem ' +
          'digitar entra assim que conectar.</p>') +
      inviteBlockHtml({ enxuto: true }) +
      '<p class="quem-entrou-titulo inicio-quem-entrou">Quem já entrou: ' +
      view.players.length + ' de 4</p>' +
      playersListHtml(view, { lobby: true }) +
      (view.players.length >= 4
        ? '<p class="legenda">Sala cheia: 4 jogadores.</p>'
        : ui.relayStatus === 'falhou'
          ? '<button class="botao" data-action="tentar-servidor-de-novo">' +
            'Tentar conectar de novo</button>' : '') +
      '<button class="botao grande" data-action="comecar-partida"' +
      (view.players.length < 2 || disconnected ? ' disabled' : '') +
      '>Começar partida</button>' +
      (view.players.length < 2
        ? '<p class="legenda">Convide pelo menos mais um jogador para ' +
          'começar. Qualquer um na sala pode começar.</p>'
        : disconnected
          ? '<p class="legenda">Reconecte ou remova quem está ' +
            'desconectado para começar.</p>'
          : '<p class="legenda">Meta: ' +
            (TARGETS[view.players.length] || '—') + ' pts.</p>');
    $app.innerHTML =
      '<section class="cartao inicio-cartao">' +
      '<div class="linha-info"><h1>Sala</h1>' +
      '<button class="botao pequeno fantasma" data-action="sair">Sair</button>' +
      '</div>' + relayStatusHtml() + controls +
      '</section>' + regrasAtalhosHtml() +
      '<p class="versao">Sea Salt &amp; Paper celulares · versão ' +
        VERSAO_ATUAL + '</p>';
    if (ui.qrAberto) showQr(inviteQrText());
  }

  function instructionHtml(view) {
    /* Bloco do topo enxuto (v41): rodada + vez de quem já estão na linha
       de cima; aqui só fica o aviso curto do que está acontecendo num
       efeito (roubo/caranguejo). Como mexer na tela não se explica mais
       na mesa — isso mora no Como jogar, aba "Como mexer na tela". */
    if (view.phase !== 'playing') return '';
    if (view.pendingEffect && view.pendingEffect.kind === 'shark') {
      var peI = view.pendingEffect;
      var ladrao = nomeIdHtml(view, peI.playerId);
      var alvoI = peI.targetId ? nomeIdHtml(view, peI.targetId) : '';
      if (peI.phase === 'shuffle') {
        if (view.youId === peI.targetId) {
          return '<strong>🦈 ' + ladrao + ' vai roubar uma carta sua!</strong>';
        }
        return '🦈 ' + ladrao + ' vai roubar uma carta de ' + alvoI + '.';
      }
      if (peI.phase === 'pick') {
        return '🦈 ' + ladrao + ' vai pegar uma carta de ' + alvoI + '.';
      }
      if (peI.targets && peI.targets.length === 1) {
        /* alvo único (v53): sem escolha, vai direto para ele embaralhar */
        return '🦈 ' + ladrao + ' vai roubar uma carta de ' +
          nomeIdHtml(view, peI.targets[0]) + '.';
      }
      return '🦈 ' + ladrao + ' está escolhendo de quem roubar.';
    }
    if (view.currentId === view.youId && view.pendingEffect &&
        view.pendingEffect.kind === 'crab') {
      return ui.crabPile == null
        ? '🦀 Toque na pilha para escolher sua carta.'
        : '🦀 Toque ou arraste a carta para a sua mão.';
    }
    return '';
  }

  function duoKindOf(cards) {
    if (cards.length !== 2) return null;
    var t0 = cardType(cards[0]), t1 = cardType(cards[1]);
    if (t0 === t1 && ['caranguejo', 'barco', 'peixe'].indexOf(t0) !== -1) return t0;
    if ((t0 === 'tubarao' && t1 === 'nadador') ||
        (t0 === 'nadador' && t1 === 'tubarao')) return 'tubarao';
    return null;
  }

  var DUO_LABELS = {
    caranguejo: 'dupla de caranguejos',
    barco: 'dupla de barcos',
    peixe: 'dupla de peixes',
    tubarao: 'tubarão + nadador'
  };

  /* Duplas possíveis na mão: um par válido por tipo. */
  function duoSuggestions(view) {
    var byKind = {};
    var hand = view.yourHand;
    for (var i = 0; i < hand.length; i++) {
      for (var j = i + 1; j < hand.length; j++) {
        var kind = duoKindOf([hand[i], hand[j]]);
        if (kind && !byKind[kind]) byKind[kind] = [hand[i], hand[j]];
      }
    }
    return Object.keys(byKind).map(function (kind) {
      return { kind: kind, cards: byKind[kind],
        key: ui.turnSeq + '|' + kind + '|' + byKind[kind].join(',') };
    });
  }

  /* v132/item 150: dupla pendente = faixa Usar/Agora não visível
     esperando a decisão dele. Enquanto ela espera, as três
     pílulas de decisão dos 7+ NÃO aparecem e nenhuma contagem
     finaliza a vez (ver atualizarFinalizacao). */
  function sugestoesDuplaPendentes(view) {
    return duoSuggestions(view).filter(function (sg) {
      return !ui.duoDismissed[sg.key];
    });
  }
  function duplaPendente(view, myTurn) {
    return !!(myTurn && view.turnPhase === 'action' &&
      !view.pendingEffect && sugestoesDuplaPendentes(view).length);
  }

  /* v139/item 158: efeito impossivel agora? Devolve o motivo curto
     ou null. A faixa nao oferece "Usar" que nao faz nada (so
     botao utilizavel aparece): explica o motivo e espera o
     "Agora nao" — sem isso, na ultima vez do "mais uma vez de
     cada" com 2 jogadores, o Usar do tubarao nao tinha alvo
     (quem pediu esta protegido), nao nascia efeito pendente e a
     contagem finalizava a rodada, parecendo que o jogo encerrou
     em vez de deixar usar a acao. Com alvo, nada muda. */
  function efeitoDuplaIndisponivel(view, kind) {
    if (kind === 'tubarao') {
      var alvos = view.players.filter(function (p) {
        return p.id !== view.youId && p.handCount > 0 &&
          !(view.ultimaChance && view.ultimaChance.bettorId === p.id);
      });
      if (alvos.length) return null;
      var protegidoComCarta = !!(view.ultimaChance &&
        view.players.some(function (p) {
          return p.id === view.ultimaChance.bettorId && p.handCount > 0;
        }));
      return protegidoComCarta
        ? 'quem pediu mais uma vez está protegido, ninguém para roubar'
        : 'ninguém tem carta para roubar';
    }
    if (kind === 'caranguejo') {
      return view.discards[0].length + view.discards[1].length > 0
        ? null : 'os descartes estão vazios';
    }
    if (kind === 'peixe') {
      return view.deckCount > 0 ? null : 'o baralho acabou';
    }
    return null; // barco sempre funciona
  }

  /* Faixa discreta (não-modal) acima da mão sugerindo usar a dupla. */
  function duoSuggestionHtml(view, myTurn) {
    if (!myTurn || view.turnPhase !== 'action' || view.pendingEffect) return '';
    var sugestoes = sugestoesDuplaPendentes(view);
    if (!sugestoes.length) return '';
    var itens = sugestoes.map(function (sg, indice) {
      /* v47: "Agora não" fica ao lado do "Usar" (na última sugestão,
         dispensando todas como antes), como botão visível — não mais
         abaixo, apagado. */
      var agoraNao = indice === sugestoes.length - 1
        ? '<button class="botao pequeno secundario sugestao-agora-nao" ' +
          'data-action="dispensar-dupla" data-keys="' +
          sugestoes.map(function (s) { return s.key; }).join(';') +
          '">Agora não</button>'
        : '';
      var indisponivel = efeitoDuplaIndisponivel(view, sg.kind);
      return '<span class="sugestao-item">' +
        '<span class="sugestao-texto">Você tem ' + DUO_LABELS[sg.kind] +
        (indisponivel ? ' — ' + indisponivel + '.'
          : ' — usar o recurso?') + '</span>' +
        '<span class="sugestao-acoes">' +
        (indisponivel ? ''
          : '<button class="botao pequeno sugestao-usar" ' +
            'data-action="usar-dupla-sugerida" ' +
            'data-cards="' + sg.cards.join(',') + '">Usar</button>') +
        agoraNao + '</span></span>';
    }).join('');
    /* v132: pulso da borda em andamento renasce no redesenho com
       atraso negativo pelo já decorrido — continua, não recomeça */
    var espera = ui.acaoEspera;
    var pulsando = !!(espera && !espera.saiuEm &&
      Date.now() < espera.pulsandoAte);
    return '<div class="sugestao-dupla' +
      (pulsando ? ' pulsando" style="animation-delay:' +
        (-(Date.now() - espera.pulsoInicio)) + 'ms' : '') +
      '">' + itens + '</div>';
  }

  /* Aviso sonoro da vez: dois toques suaves + vibração curta.
     O navegador só libera som depois de um toque na página; por isso o
     contexto de áudio é destravado no primeiro toque. Com a tela apagada
     ou em outro app, página web não consegue tocar som — aí vale o
     brilho/vibração quando voltar. */
  var audioCtx = null;
  function unlockAudio() {
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!audioCtx) audioCtx = new AC();
      if (audioCtx.state === 'suspended') audioCtx.resume();
    } catch (e) { /* sem som neste navegador */ }
  }
  document.addEventListener('pointerdown', unlockAudio);
  function playTurnChime() {
    try {
      if (navigator.vibrate) navigator.vibrate([90, 70, 90]);
    } catch (e) { /* sem vibração */ }
    try {
      unlockAudio();
      if (!audioCtx || audioCtx.state !== 'running') return;
      var t0 = audioCtx.currentTime + 0.02;
      [880, 1318.5].forEach(function (freq, i) {
        var osc = audioCtx.createOscillator();
        var gain = audioCtx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        var start = t0 + i * 0.22;
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.exponentialRampToValueAtTime(0.18, start + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.35);
        osc.connect(gain); gain.connect(audioCtx.destination);
        osc.start(start); osc.stop(start + 0.4);
      });
    } catch (e) { /* som é bônus; o brilho continua */ }
  }

  /* Aviso sonoro do roubo para o alvo: três toques graves e vibração
     longa, bem diferente do aviso da vez. Mesmo limite do outro som:
     o navegador só libera áudio depois de um toque na página, e com a
     tela apagada/outro app a página não toca — aí vale ao voltar. */
  function playSharkAlert() {
    try {
      if (navigator.vibrate) navigator.vibrate([220, 90, 220, 90, 320]);
    } catch (e) { /* sem vibração */ }
    try {
      unlockAudio();
      if (!audioCtx || audioCtx.state !== 'running') return;
      var t0 = audioCtx.currentTime + 0.02;
      [233.1, 196, 233.1].forEach(function (freq, i) {
        var osc = audioCtx.createOscillator();
        var gain = audioCtx.createGain();
        osc.type = 'triangle';
        osc.frequency.value = freq;
        var start = t0 + i * 0.3;
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.exponentialRampToValueAtTime(0.22, start + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.42);
        osc.connect(gain); gain.connect(audioCtx.destination);
        osc.start(start); osc.stop(start + 0.48);
      });
    } catch (e) { /* som é bônus; o aviso na tela continua */ }
  }

  /* Fim de rodada (v97/item 112): som próprio + borda da tela
     piscando, para todos perceberem que a rodada acabou — STOP,
     ÚLTIMA CHANCE resolvida, 4 sereias ou baralho acabado. Três
     notas de sino descendentes (dó–sol–mi), bem diferentes do
     sininho da vez (dois toques subindo) e do alerta do roubo
     (três toques graves); se a partida também acabou, uma quarta
     nota aguda fecha, um pouco mais forte, sem duplicar o efeito.
     A borda pisca na cor do desfecho: STOP rosa-coral, ÚLTIMA
     CHANCE roxo, sereias/baralho dourado. Mesmo limite dos outros
     sons: o navegador só libera áudio depois de um toque na página
     (o contexto destravado pelos sons existentes é reutilizado);
     bloqueado, a borda pisca mesmo assim. */
  function chaveFimRodada(view) {
    var r = view.roundResult || {};
    return [view.round, view.phase, r.reason || '',
      (view.history || []).length, view.winnerId || ''].join('|');
  }
  function corFimRodada(reason) {
    return reason === 'stop' ? 'stop'
      : reason === 'ultima-chance' ? 'uc' : 'dourada';
  }
  /* Decisão pura de anunciar: só na transição jogando -> encerrada
     que este aparelho viu acontecer, e uma vez por chave. Entrar/
     voltar com a rodada já encerrada (fase anterior null/sala)
     só marca como anunciada; redesenho/reconexão/snapshot da
     mesma rodada encerrada não repete. Rodada nova jogando limpa
     a marca para o próximo fim anunciar. */
  function decisaoFimRodada(faseAnterior, anunciada, view) {
    if (view.phase === 'playing') {
      return { anunciar: false, anunciada: null, fase: 'playing' };
    }
    if (view.phase !== 'roundEnd' && view.phase !== 'matchEnd') {
      return { anunciar: false, anunciada: anunciada, fase: view.phase };
    }
    var chave = chaveFimRodada(view);
    return {
      /* jogando -> encerrada anuncia; fim de rodada -> fim de partida
         também (encerramento manual no placar, v118/item 136) */
      anunciar: (faseAnterior === 'playing' ||
        (faseAnterior === 'roundEnd' && view.phase === 'matchEnd')) &&
        anunciada !== chave,
      anunciada: chave,
      fase: view.phase
    };
  }
  function playRoundEndSound(fimPartida) {
    try {
      if (navigator.vibrate) {
        navigator.vibrate(fimPartida ? [140, 80, 140, 80, 260]
          : [140, 80, 200]);
      }
    } catch (e) { /* sem vibração */ }
    try {
      unlockAudio();
      if (!audioCtx || audioCtx.state !== 'running') return;
      var t0 = audioCtx.currentTime + 0.02;
      var notas = fimPartida
        ? [1046.5, 784, 659.25, 1318.5]
        : [1046.5, 784, 659.25];
      notas.forEach(function (freq, i) {
        var osc = audioCtx.createOscillator();
        var harm = audioCtx.createOscillator();
        var gain = audioCtx.createGain();
        var gainHarm = audioCtx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        harm.type = 'sine';
        harm.frequency.value = freq * 2;
        var start = t0 + i * 0.26;
        var volume = fimPartida && i === notas.length - 1 ? 0.24 : 0.2;
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.exponentialRampToValueAtTime(volume, start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.55);
        gainHarm.gain.setValueAtTime(0.0001, start);
        gainHarm.gain.exponentialRampToValueAtTime(volume * 0.35,
          start + 0.015);
        gainHarm.gain.exponentialRampToValueAtTime(0.0001, start + 0.3);
        osc.connect(gain); gain.connect(audioCtx.destination);
        harm.connect(gainHarm); gainHarm.connect(audioCtx.destination);
        osc.start(start); osc.stop(start + 0.6);
        harm.start(start); harm.stop(start + 0.35);
      });
    } catch (e) { /* som é bônus; a borda pisca mesmo assim */ }
  }
  function piscarBordaFimRodada(reason) {
    var el = document.getElementById('borda-fim-rodada');
    if (!el) {
      el = document.createElement('div');
      el.id = 'borda-fim-rodada';
      el.setAttribute('aria-hidden', 'true');
      document.body.appendChild(el);
    }
    el.className = 'borda-fim-rodada cor-' + corFimRodada(reason);
    void el.offsetWidth; // reinicia a animação
    el.classList.add('piscando');
  }
  /* Fanfarra de vitória do pódio (v115/item 132): notas ascendentes
     rápidas fechando numa aguda longa — bem diferente do sino
     descendente de fim de rodada (v97). Mesmo contexto destravado
     dos outros sons; bloqueado, o pódio aparece do mesmo jeito. */
  function playVictoryFanfare() {
    try {
      if (navigator.vibrate) navigator.vibrate([120, 70, 120, 70, 260]);
    } catch (e) { /* sem vibração */ }
    try {
      unlockAudio();
      if (!audioCtx || audioCtx.state !== 'running') return;
      var t0 = audioCtx.currentTime + 0.02;
      var notas = [523.25, 659.25, 783.99, 1046.5, 1318.5, 1567.98];
      notas.forEach(function (freq, i) {
        var ultima = i === notas.length - 1;
        var osc = audioCtx.createOscillator();
        var harm = audioCtx.createOscillator();
        var gain = audioCtx.createGain();
        var gainHarm = audioCtx.createGain();
        osc.type = 'triangle';
        osc.frequency.value = freq;
        harm.type = 'sine';
        harm.frequency.value = freq * 2;
        var start = t0 + i * 0.14;
        var dur = ultima ? 0.9 : 0.34;
        var volume = ultima ? 0.24 : 0.18;
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.exponentialRampToValueAtTime(volume, start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + dur);
        gainHarm.gain.setValueAtTime(0.0001, start);
        gainHarm.gain.exponentialRampToValueAtTime(volume * 0.3,
          start + 0.015);
        gainHarm.gain.exponentialRampToValueAtTime(0.0001,
          start + dur * 0.7);
        osc.connect(gain); gain.connect(audioCtx.destination);
        harm.connect(gainHarm); gainHarm.connect(audioCtx.destination);
        osc.start(start); osc.stop(start + dur + 0.05);
        harm.start(start); harm.stop(start + dur);
      });
    } catch (e) { /* som é bônus; o pódio continua */ }
  }
  function anunciarFimRodadaSeNovo(view) {
    var d = decisaoFimRodada(ui.fimRodadaFaseAnterior,
      ui.fimRodadaAnunciada, view);
    ui.fimRodadaFaseAnterior = d.fase;
    ui.fimRodadaAnunciada = d.anunciada;
    if (view.phase === 'playing') ui.podioAnimado = null;
    if (d.anunciar && view.phase === 'matchEnd') {
      ui.podioAnimado = chaveFimRodada(view);
    }
    if (!d.anunciar) return false;
    piscarBordaFimRodada(view.roundResult && view.roundResult.reason);
    /* v115: partida encerrada ganha a fanfarra do pódio no lugar do
       sino de fim de rodada (sem duplicar os dois sons).
       v123/item 141: a fanfarra toca junto da apresentação do
       pódio em tela cheia, ancorada no quadro pintado (ver
       confirmarQuadroPodio) — aparelho ocupado não toca o som
       antes de a subida ser vista. */
    if (view.phase !== 'matchEnd') playRoundEndSound(false);
    return true;
  }

  /* Borda da tela brilha duas vezes quando a vez chega ao jogador. */
  /* Faixinha da última ação: uma única entrada, referente só à ação mais
     recente. Quando a carta dela foi pública (descarte visível, topo pego
     da pilha, dupla baixada), a miniatura bem pequena aparece ao lado — tocar
     amplia e mostra o que aconteceu. Carta escondida nunca aparece aqui,
     e ação anterior não fica como resíduo. */
  function recentesHtml(view) {
    var ra = view.recentActions;
    var i = ra.lines.length - 1;
    var texto = ra.lines[i];
    var linha = esc(texto);
    var cartas = ra.cards ? ra.cards[i] : null;
    if (cartas != null) {
      var ids = Array.isArray(cartas) ? cartas : [cartas];
      linha += ' ' + ids.map(function (id) {
        return '<button type="button" class="recente-carta-botao" ' +
          'data-action="ampliar-recente" data-id="' + id +
          '" data-texto="' + esc(texto) + '" aria-label="' +
          esc(cardLabel(id)) + ' — ' + esc(ra.name) + ' ' +
          esc(texto) + ' (toque para ampliar)">' +
          cardImg(id, 'recente-carta') + '</button>';
      }).join('');
    }
    return '<p class="recentes"><span class="cor-bolinha mini" ' +
      'style="background-color:' + playerColorInfo(ra.color).hex +
      '"></span><strong>' + nomeCorHtml(ra.name, ra.color) +
      ':</strong> ' + colorirNomesHtml(view, texto) +
      (cartas != null ? linha.slice(esc(texto).length) : '') + '</p>';
  }

  /* Bloco do topo como área pop-up (v43): recolhido, é só uma linha
     fininha (rodada + vez + Sair) para a mesa subir na tela; quando a
     informação muda — vez nova, última ação de outro jogador, efeito
     em andamento — ele se expande mostrando a novidade (instrução
     curta + última ação com miniatura) e recolhe sozinho depois de
     alguns segundos, com transição suave. Tocar na linha expande/
     recolhe na mão. A chave só inclui a informação em si: redesenho
     por presença/conexão, sem novidade, não reexpande. O aviso de
     ÚLTIMA CHANCE e a contagem de 3s são fixos e ficam fora daqui —
     o recolher nunca os esconde.
     v101/item 116 (prévia aprovada): o detalhe desdobrado é overlay
     por cima do bloco do baralho/pilhas, no mesmo tamanho de sempre
     — abrir/recolher não empurra a mesa nem a mão (CSS .topo-detalhe
     absoluto; o bloco ocupa sempre a altura da linha fininha). */
  function topoInfoChave(view, instrucao) {
    var ra = view.recentActions;
    var pe = view.pendingEffect;
    return [view.round, view.phase, view.currentId,
      view.ultimaChance ? view.ultimaChance.bettorId : '',
      pe ? [pe.kind, pe.phase || '', pe.playerId,
        pe.targetId || ''].join(':') : '',
      ra ? ra.playerId + '|' + ra.lines.join('|') + '|' +
        JSON.stringify(ra.cards || []) : '',
      instrucao || ''].join('~');
  }
  function agendarRecolherTopo(ms) {
    if (ui.topoTimer) clearTimeout(ui.topoTimer);
    ui.topoTimer = setTimeout(function () {
      ui.topoTimer = null;
      ui.topoExpandido = false;
      /* só troca a classe: redesenhar a tela inteira aqui poderia
         interromper um arrasto ou a contagem de desfazer */
      var el = document.querySelector('.topo-popup');
      if (el) {
        el.classList.remove('expandido');
        el.classList.add('recolhido');
        var linha = el.querySelector('[data-action="alternar-topo"]');
        if (linha) linha.setAttribute('aria-expanded', 'false');
      }
    }, ms);
  }
  function atualizarTopoPopup(view, instrucao) {
    var chave = topoInfoChave(view, instrucao);
    if (chave !== ui.topoChave) {
      ui.topoChave = chave;
      ui.topoExpandido = true;
      agendarRecolherTopo(4500);
    }
    return ui.topoExpandido;
  }
  function alternarTopoPopup() {
    ui.topoExpandido = !ui.topoExpandido;
    if (ui.topoExpandido) agendarRecolherTopo(6000);
    else if (ui.topoTimer) {
      clearTimeout(ui.topoTimer);
      ui.topoTimer = null;
    }
    var el = document.querySelector('.topo-popup');
    if (el) {
      el.classList.toggle('expandido', ui.topoExpandido);
      el.classList.toggle('recolhido', !ui.topoExpandido);
      var linha = el.querySelector('[data-action="alternar-topo"]');
      if (linha) {
        linha.setAttribute('aria-expanded', String(ui.topoExpandido));
      }
    }
  }

  function glowTurnBorder() {
    var el = document.getElementById('brilho-vez');
    if (!el) {
      el = document.createElement('div');
      el.id = 'brilho-vez';
      el.className = 'brilho-vez';
      document.body.appendChild(el);
    }
    el.classList.remove('brilhando');
    void el.offsetWidth; // reinicia a animação
    el.classList.add('brilhando');
  }

  /* Contagem para desfazer antes de finalizar (v42) e espera de
     decisão com 7+ (v82, desenho aprovado pelo Alexandre):
     - v102/item 118: USOU o efeito de qualquer dupla (peixe,
       caranguejo ou tubarão; barco começa vez nova), a ação já foi
       feita: não fica botão "Finalizar jogada" esperando — a
       jogada entra direto no fluxo comum abaixo (contagem de 3s,
       ou espera de decisão com 7+). Vale para efeitos encadeados
       e na última vez da ÚLTIMA CHANCE. "Agora não" também entra
       na contagem como sempre. (Reverte a espera manual da v95.)
     - Sem 7+: a ação que encerraria a vez
       (pegar do descarte, descartar a comprada) mostra a contagem
       padrão de 3s;
       sem toque a vez passa ao zerar, tocar desfaz/cancela (respiro
       curto + botão "Finalizar jogada" nesse momento, v54/v78).
     - v132/item 150 (prévia aprovada): dupla pendente (faixa
       Usar/Agora não visível) segura TUDO, com ou sem 7+: as três
       pílulas de decisão não aparecem enquanto ele não resolver
       o que fazer com a ação, e nenhuma contagem (nem a de 3s,
       nem o ciclo dos 7+) finaliza a vez. Esperando, a borda da
       faixa pulsa UMA vez aos 10s, de novo aos 30s e de novo a
       1min (pulso dourado de 0,9s); depois não pulsa mais e
       aguarda a decisão sem prazo. Resolveu (Usar ou Agora não),
       aí sim: sem 7+ entra a contagem comum; com 7+, as pílulas
       aparecem em cascata e o ciclo de espera começa daí. Usou o
       efeito e sobrou outra dupla, volta a esperar a nova ação
       do mesmo jeito, com marcos novos.
     - Com 7+ e sem dupla pendente: NÃO há contagem finalizando.
       A vez espera a decisão, com as três pílulas no MEIO da
       tela (v120/item 138, prévia aprovada): "Encerrar a
       rodada" (rosa-coral), "Mais uma vez de cada" (roxo) e
       "Continuar a rodada" (verde) — sem aviso escrito, os
       botões sozinhos já deixam claro que dá para encerrar. A
       pílula Continuar pisca duas vezes aos 10s, depois de mais
       20s e depois de mais 30s; segue 1 minuto de espera
       silenciosa (total ≈ 2 minutos) e só então vem a contagem
       padrão de 3s, que finaliza por ele. Tocar nesses 3s volta
       à decisão e reinicia a espera inteira. Baixar dupla e
       continuar com 7+ também reinicia a espera; declarar,
       finalizar, perder os 7+ ou a vez passar cancela a espera.
       Reordenar a mão não reinicia nada.
     - Na última vez do "mais uma vez de cada" de outro jogador
       declarar não é opção: vale a regra comum.
     A passagem só se concretiza/replica ao zerar (endTurn só
     então). Fechar/sair no meio: nada é enviado, a vez fica
     esperando; ao voltar, a espera recomeça do zero. */
  function podeDeclarar(view) {
    return !view.ultimaChance && view.yourPoints >= 7;
  }
  function escolhaReal(view) {
    return podeDeclarar(view) || hasPlayableDuo(view.yourHand);
  }
  function chaveFinalizacao(view) {
    var eu = null;
    view.players.forEach(function (p) { if (p.id === view.youId) eu = p; });
    return view.round + '|' + ui.turnSeq + '|' +
      view.yourHand.join(',') + '|' + (eu ? eu.table.join(',') : '');
  }
  /* mesma mão em outra ordem (reordenar) não é estado novo */
  function mesmaChaveFinalizacao(a, b) {
    if (a === b) return true;
    if (!a || !b) return false;
    var antes = a.split('|'), depois = b.split('|');
    if (antes.length !== 4 || depois.length !== 4) return false;
    var mesmaMao = antes[2].split(',').sort().join(',') ===
      depois[2].split(',').sort().join(',');
    return antes[0] === depois[0] && antes[1] === depois[1] &&
      mesmaMao && antes[3] === depois[3];
  }
  function pararFinalizacao() {
    if (ui.finalizarRespiro) {
      clearTimeout(ui.finalizarRespiro);
      ui.finalizarRespiro = null;
    }
    if (!ui.finalizando) return;
    clearTimeout(ui.finalizando.timer);
    clearInterval(ui.finalizando.tick);
    ui.finalizando = null;
  }
  /* ---- v82: ciclo de espera decidindo declarar ---- */
  var ESPERA_DECLARAR_PISCOS_MS = [10000, 30000, 60000];
  var ESPERA_DECLARAR_TOTAL_MS = 120000; // piscos + 1min silencioso
  function pararEsperaDeclarar() {
    if (ui.declararEspera) {
      ui.declararEspera.timers.forEach(function (t) {
        clearTimeout(t);
      });
      ui.declararEspera = null;
    }
    if (ui.declararPiscoTimer) clearTimeout(ui.declararPiscoTimer);
    ui.declararPiscoTimer = null;
    ui.declararPiscandoAte = 0;
  }
  function piscarFinalizar() {
    ui.declararPiscandoAte = Date.now() + 1300;
    var btn = document.querySelector(
      '[data-action="finalizar-jogada"]');
    if (btn) btn.classList.add('piscando');
    if (ui.declararPiscoTimer) clearTimeout(ui.declararPiscoTimer);
    ui.declararPiscoTimer = setTimeout(function () {
      ui.declararPiscoTimer = null;
      ui.declararPiscandoAte = 0;
      var b = document.querySelector(
        '[data-action="finalizar-jogada"]');
      if (b) b.classList.remove('piscando');
    }, 1300);
  }
  function esperandoDeclarar(view) {
    return !!ui.declararEspera && !ui.finalizando &&
      mesmaChaveFinalizacao(ui.declararEspera.key,
        chaveFinalizacao(view));
  }
  function iniciarEsperaDeclarar(view) {
    pararFinalizacao();
    pararEsperaDeclarar();
    ui.finalizarCancelado = null;
    var espera = { key: chaveFinalizacao(view), inicio: Date.now(),
      timers: [] };
    ui.declararEspera = espera;
    ESPERA_DECLARAR_PISCOS_MS.forEach(function (marco) {
      espera.timers.push(setTimeout(function () {
        if (ui.declararEspera !== espera) return;
        /* aba em segundo plano: pisco muito atrasado não vale */
        if (Date.now() - espera.inicio > marco + 2500) return;
        piscarFinalizar();
      }, marco));
    });
    espera.timers.push(setTimeout(function () {
      if (ui.declararEspera !== espera) return;
      ui.declararEspera = null;
      var v = ui.view;
      if (v && v.phase === 'playing' && v.currentId === v.youId &&
          v.turnPhase === 'action' && !v.pendingEffect &&
          podeDeclarar(v) && !duplaPendente(v, true) &&
          mesmaChaveFinalizacao(espera.key, chaveFinalizacao(v))) {
        iniciarFinalizacao(v, true);
        render();
      }
    }, ESPERA_DECLARAR_TOTAL_MS));
  }
  /* ---- v120/item 138: pílulas de decisão no meio da tela ----
     Prévia aprovada por ele (opção 1): pílulas finas (~39px),
     gradiente suave na cor, sombra colorida difusa, brilho
     interno, apresentando-se em cascata — sobem de baixo com
     fade, uma na frente da outra (atrasos 50/200/350ms, 0,55s
     cada, easing com leve overshoot). Nomes associativos:
     "Encerrar a rodada" (era STOP), "Mais uma vez de cada"
     (era ÚLTIMA CHANCE) e "Continuar a rodada" (era Finalizar
     jogada neste estado). Sem aviso escrito e sem descrição.
     CUIDADO PEDIDO POR ELE: a animação não pode quebrar por
     outra ação acontecendo ao mesmo tempo. Proteção no mesmo
     espírito do efeito de compra (v108):
     - o relógio da cascata mora em ui.decisaoApresentacao
       (chave da decisão + instante em que a apresentação
       começou), fora do desenho. Redesenho simultâneo —
       faixinha, presença, cor/reordenação de outro jogador,
       contagem, toast, resize, mão subindo — redesenha
       as pílulas com animation-delay NEGATIVO pelo tempo já
       decorrido: a cascata continua do ponto em que estava,
       sem reiniciar, sem apagar e sem pular para o fim.
     - empate de sequência/snapshot que desfaz e reaplica a
       mesma decisão: se a cascata ainda não tinha terminado
       quando a decisão sumiu da tela, ela recomeça inteira ao
       voltar (apresentação completa, como a compra v108); se
       já tinha terminado e a ausência foi só o flicker do
       empate (<3s), não repete à toa. Ausência longa (desfez
       a compra e refez, voltou para a sala) é entrada nova:
       apresenta de novo.
     - uma vez por entrada no estado de decisão: a chave é a
       mesma da espera (rodada+vez+mão+baixadas, reordenar não
       conta como estado novo); baixar dupla e seguir com 7+ é
       decisão nova e apresenta de novo, junto da espera nova.
     - as pílulas são botões de verdade desde o primeiro
       quadro: tocar durante a cascata executa na hora (e na
       contagem final de 3s também, como sempre).
     - sair do estado (decidiu, desfez, rodada acabou) só
       marca a saída; nada fica animando fora da tela.
     Movimento reduzido: CSS desliga a animação e as pílulas
     aparecem direto no lugar.
     v121/item 139 (mesma correção do voo da compra, pedido
     dele): aparelho ocupado não pode comer a cascata. A
     apresentação nasce "aguardando quadro" (inicio null,
     pílulas no estado inicial, ainda clicáveis) e o relógio
     só ancora no primeiro quadro realmente pintado
     (requestAnimationFrame duplo, confirmado em
     posicionarDecisao) — a cascata inteira é vista em
     iPhone e Android, por mais ocupado que o aparelho
     esteja no instante em que a decisão aparece. Teto
     generoso revela mesmo se o quadro nunca confirmar, e
     voltar de segundo plano no meio reapresenta (ver
     aoOcultarAnimacoes/aoVoltarAnimacoes). Durante a
     apresentação as pílulas ficam acima da mão levantada
     (classe apresentando, z-index 12; depois, 9 como antes,
     mão levantada cobre). */
  var DECISAO_CASCATA_ATRASOS_MS = [50, 200, 350];
  var DECISAO_CASCATA_TOTAL_MS = 350 + 550;
  var DECISAO_FLICKER_MS = 3000;
  /* v121: teto aguardando o quadro pintado — passado isso sem
     confirmação (aparelho travado), a cascata começa mesmo
     assim para as pílulas não ficarem no estado inicial */
  var DECISAO_QUADRO_TETO_MS = 4000;
  function movimentoReduzido() {
    return !!(window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }
  /* v121: (re)começa a apresentação aguardando o quadro
     pintado; a geração invalida confirmações/tetos antigos */
  function reiniciarApresentacaoDecisao(ap) {
    ap.inicio = movimentoReduzido()
      ? Date.now() - DECISAO_CASCATA_TOTAL_MS : null;
    ap.geracao = (ap.geracao || 0) + 1;
    ap.quadroAgendado = false;
    if (ap.tetoTimer) clearTimeout(ap.tetoTimer);
    ap.tetoTimer = null;
    if (ap.fimTimer) clearTimeout(ap.fimTimer);
    ap.fimTimer = null;
  }
  /* v121: confirma o quadro pintado e ancora o relógio da
     cascata nele; redesenha para a animação nascer nesse
     quadro e agenda o redesenho do fim (sai o apresentando) */
  function confirmarQuadroDecisao(ap, geracao) {
    if (ui.decisaoApresentacao !== ap || ap.inicio != null ||
        ap.geracao !== geracao) return;
    if (document.hidden) return; /* voltar reapresenta */
    ap.quadroAgendado = false;
    if (ap.tetoTimer) clearTimeout(ap.tetoTimer);
    ap.tetoTimer = null;
    ap.inicio = Date.now();
    render();
    ap.fimTimer = setTimeout(function () {
      ap.fimTimer = null;
      if (ui.decisaoApresentacao === ap) render();
    }, DECISAO_CASCATA_TOTAL_MS + 60);
  }
  function agendarQuadroDecisao(ap) {
    if (!ap || ap.inicio != null || ap.quadroAgendado) return;
    ap.quadroAgendado = true;
    var geracao = ap.geracao;
    if (window.requestAnimationFrame) {
      window.requestAnimationFrame(function () {
        window.requestAnimationFrame(function () {
          confirmarQuadroDecisao(ap, geracao);
        });
      });
    }
    ap.tetoTimer = setTimeout(function () {
      confirmarQuadroDecisao(ap, geracao);
    }, DECISAO_QUADRO_TETO_MS);
  }
  function decidindoDeclarar(view, myTurn) {
    /* v132/item 150: com a ação pendente as pílulas esperam —
       só aparecem depois que ele resolver Usar/Agora não */
    return !!(myTurn && view.turnPhase === 'action' &&
      !view.pendingEffect && podeDeclarar(view) &&
      !duplaPendente(view, myTurn));
  }
  function atualizarApresentacaoDecisao(view, myTurn) {
    var ap = ui.decisaoApresentacao;
    if (!decidindoDeclarar(view, myTurn)) {
      if (ap && !ap.saiuEm) ap.saiuEm = Date.now();
      return;
    }
    var chave = chaveFinalizacao(view);
    var agora = Date.now();
    if (!ap || !mesmaChaveFinalizacao(ap.key, chave)) {
      ui.decisaoApresentacao = { key: chave, inicio: null,
        saiuEm: 0, geracao: 0 };
      reiniciarApresentacaoDecisao(ui.decisaoApresentacao);
      return;
    }
    ap.key = chave; /* reordenar a mão só atualiza a chave */
    if (ap.saiuEm) {
      var ausencia = agora - ap.saiuEm;
      /* v121: inicio null = cascata ainda nem foi vista */
      var completouAntes = ap.inicio != null &&
        ap.inicio + DECISAO_CASCATA_TOTAL_MS <= ap.saiuEm;
      ap.saiuEm = 0;
      if (ausencia >= DECISAO_FLICKER_MS || !completouAntes) {
        reiniciarApresentacaoDecisao(ap);
      }
    }
  }
  function decisaoMeioHtml(view, myTurn) {
    if (!decidindoDeclarar(view, myTurn)) return '';
    var ap = ui.decisaoApresentacao;
    /* v121: inicio null = aguardando o quadro pintado —
       pílulas no estado inicial, cascata ainda não começou */
    var aguardando = !!(ap && ap.inicio == null);
    var decorrido = ap && ap.inicio != null
      ? Date.now() - ap.inicio : DECISAO_CASCATA_TOTAL_MS;
    var animando = !aguardando &&
      decorrido < DECISAO_CASCATA_TOTAL_MS;
    var atraso = function (i) {
      if (!animando) return '';
      /* negativo pelo já decorrido: redesenho no meio da
         cascata continua a animação, não recomeça */
      return ' style="animation-delay:' +
        (DECISAO_CASCATA_ATRASOS_MS[i] - decorrido) + 'ms"';
    };
    var continuar = esperandoDeclarar(view) ||
      decidindoFinalizar(view);
    var piscando = Date.now() < ui.declararPiscandoAte;
    return '<div class="decisao-meio' +
      (aguardando || animando ? ' apresentando' : '') +
      '" role="group" ' +
      'aria-label="Encerrar a rodada, pedir mais uma vez de ' +
      'cada ou continuar a rodada">' +
      '<div class="decisao-grupo' +
      (aguardando ? ' aguardando-quadro' : '') +
      (animando ? ' animando' : '') +
      '">' +
      '<button class="decisao-pilula parar" data-action="stop"' +
      atraso(0) + '>Encerrar a rodada</button>' +
      '<button class="decisao-pilula rodar" ' +
      'data-action="ultima-chance"' + atraso(1) +
      '>Mais uma vez de cada</button>' +
      (continuar
        ? '<button class="decisao-pilula continuar' +
          (piscando ? ' piscando' : '') + '" ' +
          'data-action="finalizar-jogada"' +
          /* piscando: sem o atraso da cascata, senão o pisco
             nasceria já passado */
          (piscando ? ' style="animation-delay:0ms"' : atraso(2)) +
          '>Continuar a rodada</button>'
        : '') +
      '</div></div>';
  }
  /* meio da tela de verdade: centrada no espaço livre entre a
     base do bloco da mesa e o topo do bloco da mão (fixa, como
     a pílula da contagem v75), sem passar por trás do
     cabeçalho; durante a apresentação as pílulas ficam acima
     da mão levantada (apresentando, z-index 12 — v121), depois
     a mão levantada (10) cobre as pílulas (9), igual às
     compradas flutuantes. Recalculada a cada desenho e ao
     girar/redimensionar — redesenho não mexe no relógio da
     cascata, só na posição. É aqui, com as pílulas já no
     desenho, que se agenda a confirmação do quadro pintado
     (v121). */
  function posicionarDecisao() {
    var el = document.querySelector('.decisao-meio');
    if (!el) return;
    agendarQuadroDecisao(ui.decisaoApresentacao);
    var cabecalho = document.querySelector('.cabecalho');
    var mesa = document.querySelector('.mesa-jogo-cartao');
    var mao = document.querySelector('.mao-fixa');
    var topoMin = (cabecalho
      ? cabecalho.getBoundingClientRect().bottom : 0) + 8;
    var livreTopo = Math.max(topoMin, mesa
      ? mesa.getBoundingClientRect().bottom + 10 : topoMin);
    var livreBase = (mao
      ? mao.getBoundingClientRect().top : window.innerHeight) - 10;
    var altura = el.offsetHeight;
    var topo = livreTopo +
      Math.max(0, (livreBase - livreTopo - altura) / 2);
    if (topo + altura > livreBase) {
      topo = Math.max(topoMin, livreBase - altura);
    }
    el.style.top = Math.round(topo) + 'px';
  }
  /* ---- v132/item 150: pulsos da pergunta da ação ----
     Marcos a partir de quando a faixa Usar/Agora não aparece:
     pulsa uma vez aos 10s, de novo aos 30s, de novo a 1min;
     depois, silêncio — aguarda a decisão sem prazo. O relógio
     mora em ui.acaoEspera, fora do desenho: redesenho
     simultâneo (presença, faixinha, toast, resize, reordenar a
     mão) não apaga pulso em andamento (a faixa renasce com
     atraso negativo, ver duoSuggestionHtml) nem reinicia os
     marcos. Empate/snapshot que some e reaplica a mesma
     pergunta em flicker curto (<3s) continua os marcos de onde
     estavam; ausência longa é pergunta nova, marcos do zero.
     Marco que passa em segundo plano não pulsa atrasado ao
     voltar (mesmo cuidado do pisco dos 7+). Movimento reduzido:
     CSS troca o pulso por destaque dourado parado. */
  var ACAO_ESPERA_PULSOS_MS = [10000, 30000, 60000];
  var ACAO_PULSO_MS = 900;
  function chaveAcaoEspera(view) {
    var eu = null;
    view.players.forEach(function (p) { if (p.id === view.youId) eu = p; });
    var ordena = function (ids) {
      return ids.slice().sort(function (a, b) { return a - b; }).join(',');
    };
    /* mão/mesa ordenadas: reordenar não é pergunta nova; usar o
       efeito muda mão/mesa, então outra dupla que sobrar ganha
       marcos novos mesmo sendo do mesmo tipo */
    return [view.round, ui.turnSeq, ordena(view.yourHand),
      ordena(eu ? eu.table : []),
      sugestoesDuplaPendentes(view).map(function (sg) {
        return sg.kind;
      }).sort().join(',')].join('|');
  }
  function pulsarAcao(espera) {
    espera.pulsoInicio = Date.now();
    espera.pulsandoAte = espera.pulsoInicio + ACAO_PULSO_MS;
    var el = document.querySelector('.sugestao-dupla');
    if (el) {
      el.classList.remove('pulsando');
      void el.offsetWidth; // reinicia a animação
      el.style.animationDelay = '0ms';
      el.classList.add('pulsando');
    }
    if (espera.pulsoTimer) clearTimeout(espera.pulsoTimer);
    espera.pulsoTimer = setTimeout(function () {
      espera.pulsoTimer = null;
      if (ui.acaoEspera !== espera) return;
      espera.pulsandoAte = 0;
      var e = document.querySelector('.sugestao-dupla');
      if (e) {
        e.classList.remove('pulsando');
        e.style.animationDelay = '';
      }
    }, ACAO_PULSO_MS);
  }
  function agendarPulsosAcao(espera) {
    espera.timers.forEach(function (t) { clearTimeout(t); });
    espera.timers = [];
    var decorrido = Date.now() - espera.inicio;
    ACAO_ESPERA_PULSOS_MS.forEach(function (marco) {
      if (espera.pulsados[marco]) return;
      if (decorrido > marco + 2500) {
        espera.pulsados[marco] = true; // passou longe: não pulsa atrasado
        return;
      }
      espera.timers.push(setTimeout(function () {
        if (ui.acaoEspera !== espera || espera.saiuEm) return;
        espera.pulsados[marco] = true;
        /* aba em segundo plano: pulso muito atrasado não vale */
        if (Date.now() - espera.inicio > marco + 2500) return;
        pulsarAcao(espera);
      }, Math.max(0, marco - decorrido)));
    });
  }
  /* true = pergunta esperando (segura pílulas e contagens) */
  function atualizarAcaoEspera(view, myTurn) {
    if (!duplaPendente(view, myTurn)) {
      var antiga = ui.acaoEspera;
      if (antiga && !antiga.saiuEm) {
        antiga.saiuEm = Date.now();
        antiga.timers.forEach(function (t) { clearTimeout(t); });
        antiga.timers = [];
      }
      return false;
    }
    var chave = chaveAcaoEspera(view);
    var espera = ui.acaoEspera;
    if (!espera || espera.key !== chave) {
      if (espera && espera.pulsoTimer) clearTimeout(espera.pulsoTimer);
      espera = { key: chave, inicio: Date.now(), timers: [],
        pulsados: {}, pulsoInicio: 0, pulsandoAte: 0,
        pulsoTimer: null, saiuEm: 0 };
      ui.acaoEspera = espera;
      agendarPulsosAcao(espera);
      return true;
    }
    if (espera.saiuEm) {
      var ausencia = Date.now() - espera.saiuEm;
      espera.saiuEm = 0;
      if (ausencia >= DECISAO_FLICKER_MS) {
        /* ausência longa: pergunta nova, marcos do zero */
        espera.inicio = Date.now();
        espera.pulsados = {};
        espera.pulsandoAte = 0;
      }
      agendarPulsosAcao(espera);
    }
    return true;
  }
  /* respiro curto depois de cancelar a contagem comum por toque sem
     desfazer (pós-efeito, sem pegada para desfazer): nesse estado
     aparece o botão "Finalizar jogada" (v78); sem tocar nele, a
     contagem recomeça sozinha se nada mudou. */
  var RESPIRO_FINALIZAR_MS = 4000;
  function agendarRespiroFinalizacao(key) {
    if (ui.finalizarRespiro) clearTimeout(ui.finalizarRespiro);
    ui.finalizarRespiro = setTimeout(function () {
      ui.finalizarRespiro = null;
      var v = ui.view;
      if (rouboPegueiPendente()) {
        agendarRespiroFinalizacao(key);
        return;
      }
      if (v && v.phase === 'playing' &&
          v.currentId === v.youId &&
          v.turnPhase === 'action' && !v.pendingEffect &&
          !duplaPendente(v, true) &&
          !ui.finalizando && ui.finalizarCancelado === key &&
          chaveFinalizacao(v) === key) {
        ui.finalizarCancelado = null;
        iniciarFinalizacao(v);
        render();
      }
    }, RESPIRO_FINALIZAR_MS);
  }
  /* v78: respiro de decisão da contagem comum — só nesse estado (ou
     esperando declarar, v82) aparece o botão "Finalizar jogada" */
  function decidindoFinalizar(view) {
    return !ui.finalizando && !!ui.finalizarRespiro &&
      !!ui.finalizarCancelado &&
      ui.finalizarCancelado === chaveFinalizacao(view);
  }
  function iniciarFinalizacao(view, declararFinal) {
    pararFinalizacao();
    pararEsperaDeclarar();
    var undo = view.canUndoDraw ? 'undoDraw'
      : view.canRedoKeep ? 'redoKeep' : null;
    /* sempre a contagem padrão de 3s (v82): declararFinal marca só
       a contagem final depois da espera de decisão dos 7+ */
    var duracao = 3000;
    var f = { endsAt: Date.now() + duracao, duracao: duracao,
      declarar: !!declararFinal, undo: undo,
      key: chaveFinalizacao(view), timer: null, tick: null };
    ui.finalizando = f;
    f.tick = setInterval(function () {
      var resta = Math.max(0, f.endsAt - Date.now());
      posicionarFinalizando();
      var num = document.getElementById('finalizando-numero');
      if (num) num.textContent = String(Math.ceil(resta / 1000));
      var barra = document.getElementById('finalizando-barra');
      if (barra) barra.style.width = (resta / (f.duracao / 100)) + '%';
    }, 100);
    f.timer = setTimeout(function () {
      if (ui.finalizando !== f) return;
      pararFinalizacao();
      var v = ui.view;
      if (v && v.phase === 'playing' && v.currentId === v.youId &&
          v.turnPhase === 'action' && !v.pendingEffect) {
        doAction({ type: 'endTurn' });
      } else {
        render();
      }
    }, duracao);
  }
  function desfazerFinalizacao() {
    var f = ui.finalizando;
    if (!f) return;
    pararFinalizacao();
    ui.suppressClickUntil = Date.now() + 500;
    if (f.declarar) {
      /* v82: tocou na contagem final dos 7+: volta à decisão e o
         ciclo de espera recomeça inteiro, sem repetir o aviso */
      var v = ui.view;
      if (v && v.phase === 'playing' && v.currentId === v.youId &&
          v.turnPhase === 'action' && !v.pendingEffect &&
          podeDeclarar(v) && !duplaPendente(v, true)) {
        iniciarEsperaDeclarar(v);
      }
      render();
    } else if (f.undo) {
      doAction({ type: f.undo });
    } else {
      ui.finalizarCancelado = f.key;
      agendarRespiroFinalizacao(f.key);
      render();
    }
  }
  function atualizarFinalizacao(view, myTurn) {
    /* v132/item 150: ação pendente segura tudo — sem pílulas,
       sem contagem de 3s e sem ciclo dos 7+ finalizando a vez
       enquanto ele não resolver Usar/Agora não; a borda da
       faixa pulsa nos marcos (atualizarAcaoEspera). Resolver
       destrava aqui mesmo no próximo desenho: sem 7+ entra a
       contagem comum, com 7+ as pílulas e o ciclo começam daí. */
    if (atualizarAcaoEspera(view, myTurn)) {
      pararFinalizacao();
      pararEsperaDeclarar();
      return;
    }
    /* v139/item 158: aviso de efeito impossivel na tela — a
       contagem/espera so comeca depois que ele for lido */
    if (avisoSemEfeitoAtivo()) {
      pararFinalizacao();
      pararEsperaDeclarar();
      return;
    }
    /* v69: com o aviso da carta adquirida na tela (ou na fila), a
       contagem/espera só começa depois que ele fechar */
    if (rouboPegueiPendente()) {
      pararFinalizacao();
      pararEsperaDeclarar();
      return;
    }
    var naAcao = myTurn && view.turnPhase === 'action' &&
      !view.pendingEffect;
    if (!naAcao) {
      pararFinalizacao();
      pararEsperaDeclarar();
      return;
    }
    /* v82/item 90: ação executada durante a contagem (Usar/Baixar
       dupla pelo botão) muda mão/mesa: a contagem velha morre aqui
       e o fluxo reavalia do zero, como fora da contagem */
    if (ui.finalizando &&
        !mesmaChaveFinalizacao(ui.finalizando.key,
          chaveFinalizacao(view))) {
      pararFinalizacao();
      ui.finalizarCancelado = null;
    } else if (ui.finalizando) {
      ui.finalizando.key = chaveFinalizacao(view);
    }
    if (podeDeclarar(view)) {
      var chave = chaveFinalizacao(view);
      /* contagem final de 3s já correndo para este estado: fica */
      if (ui.finalizando && ui.finalizando.declarar &&
          mesmaChaveFinalizacao(ui.finalizando.key, chave)) {
        ui.finalizando.key = chave;
        return;
      }
      /* ciclo de espera já correndo para este estado: fica
         (reordenar a mão só atualiza a chave) */
      if (ui.declararEspera &&
          mesmaChaveFinalizacao(ui.declararEspera.key, chave)) {
        ui.declararEspera.key = chave;
        /* voltou de aba em segundo plano depois dos 2 minutos:
           a contagem final começa agora */
        if (Date.now() - ui.declararEspera.inicio >=
            ESPERA_DECLARAR_TOTAL_MS) {
          iniciarFinalizacao(view, true);
        }
        return;
      }
      /* estado novo podendo declarar: começa o ciclo (cancela uma
         eventual contagem comum que estivesse correndo) */
      iniciarEsperaDeclarar(view);
      return;
    }
    /* sem 7+: fluxo comum de sempre (dupla pendente já segurou
       lá em cima, v132) */
    pararEsperaDeclarar();
    if (!ui.finalizando &&
        ui.finalizarCancelado !== chaveFinalizacao(view)) {
      iniciarFinalizacao(view);
    }
  }
  /* v75: a pílula da contagem fica um pouco abaixo do bloco da mesa
     (baralho/pilhas), centralizada — antes ela flutuava acima da mão
     e caía na frente da decisão da dupla (faixa Usar/Agora não) e
     dos botões de declarar. A posição é ancorada na base do bloco
     da mesa e recalculada a cada tick (100ms), então acompanha a
     rolagem, a rotação e a mão expandida: nunca sobe para trás do
     cabeçalho (que fica sempre na frente, v68) nem desce sobre o
     bloco da mão — se a mão expandida subir até a mesa, a pílula
     encosta acima dela em vez de cobrir a faixa da dupla. Tempos e
     comportamento de toque inalterados. */
  function posicionarFinalizando() {
    var pilula = document.getElementById('finalizando');
    if (!pilula) return;
    var cabecalho = document.querySelector('.cabecalho');
    var mesa = document.querySelector('.mesa-jogo-cartao');
    var mao = document.querySelector('.mao-fixa');
    var topoMin = (cabecalho
      ? cabecalho.getBoundingClientRect().bottom : 0) + 8;
    var topo = mesa
      ? mesa.getBoundingClientRect().bottom + 10
      : topoMin;
    var topoMax = (mao
      ? mao.getBoundingClientRect().top
      : window.innerHeight) - pilula.offsetHeight - 8;
    if (topoMax >= topoMin) {
      topo = Math.max(topoMin, Math.min(topo, topoMax));
    } else {
      topo = topoMin;
    }
    pilula.style.top = Math.round(topo) + 'px';
  }
  function finalizandoHtml() {
    if (!ui.finalizando) return '';
    var f = ui.finalizando;
    var resta = Math.max(0, f.endsAt - Date.now());
    /* v82: contagem final dos 7+ é a padrão (borda dourada); o
       toque nela volta à decisão, não desfaz a compra */
    var texto = f.declarar
      ? 'Finalizando…<br>toque para decidir'
      : 'Finalizando…<br>toque para desfazer';
    return '<div class="finalizando' +
      '" id="finalizando" role="alert" aria-live="polite">' +
      '<span class="finalizando-numero" id="finalizando-numero">' +
      Math.ceil(resta / 1000) + '</span>' +
      '<span class="finalizando-texto">' + texto + '</span>' +
      '<span class="finalizando-trilho"><span class="finalizando-barra" ' +
      'id="finalizando-barra" style="width:' +
      (resta / (f.duracao / 100)) +
      '%"></span></span></div>';
  }

  /* v87: ao comprar 2, as cartas aparecem primeiro em cima do
     baralho (viradas) e vão para o centro, uma ao lado da outra,
     virando no caminho — 1,25s (v94; ele comparou prévias de
     0,45 a 2,0s e escolheu 1,25). São clones por cima
     (pointer-events: none).
     v95/item 110 (pedido dele): as cartas de verdade NÃO aparecem
     no meio antes do efeito — ficam ocultas e intocáveis durante
     a descida inteira e só aparecem quando os clones pousam, na
     mesma posição inclinada, sem salto. Toque/arrasto/mira nesse
     intervalo não decide nada. O estado ui.compraAnimandoAte faz
     todo redesenho no meio (presença, giro, reconexão) redesenhar
     as compradas já ocultas — antes o opacity:0 era só uma classe
     posta depois do render e um redesenho a perdia, revelando as
     cartas por baixo dos clones. Sem animação (e cartas direto)
     se a pessoa prefere movimento reduzido.
     v108/item 124 (defeito que ele pegou: às vezes o efeito não
     acontecia e as cartas já apareciam finalizadas): a origem não
     é mais consumida de forma irreversível. ui.compraEfeito guarda
     origem + ids das compradas até o voo terminar; se um empate de
     ações (outro jogador agindo no instante da compra) desfizer e
     reaplicar a compra, ou um snapshot trocar a fase no meio, os
     clones caem mas o efeito fica pendente e RECOMEÇA inteiro
     (1,25s) quando a tela voltar à mesma escolha (mesmos ids,
     decisão não tomada). Decisão tomada (keepChoice) cancela sem
     reanimar. E o relógio do voo ancora na criação dos clones,
     não no toque: tela ocupada no instante da compra não come o
     fim do efeito nem pula a origem atrasada enquanto a mesma
     escolha estiver intacta.
     v121/item 139 (ele relatou: às vezes a animação ainda não
     acontecia): três caminhos fechados.
     1) Empate trocando as cartas: se o empate/snapshot
        reaplicar a compra dele com OUTROS ids, o efeito não
        cancela mais — reanima inteiro com as cartas novas
        (continua sendo a escolha de compra dele na vez dele;
        a view só traz pendingDraw para quem está na vez).
        Só cancela se não for mais a escolha dele, decisão já
        tomada ou outra fase.
     2) Voo acima da mão: clones com z-index 12 (mão 10,
        contagem 16, cabeçalho 18, modais 20) — comprar com a
        mão levantada não esconde mais o voo; as compradas já
        pousadas continuam podendo ser cobertas pela mão (v102).
     3) Quadro pintado: os clones nascem parados no início do
        voo e a animação só começa no primeiro quadro
        realmente pintado (requestAnimationFrame duplo) — o
        relógio ancora nesse quadro, então aparelho ocupado
        (iPhone ou Android) não come os primeiros quadros nem
        encurta o voo. Teto generoso encerra e revela se o
        quadro nunca confirmar, para a decisão não ficar
        presa; voltar de segundo plano no meio reapresenta o
        voo inteiro. Tocar numa carta durante o voo decide na
        hora (escolhe aquela), sem esperar pousar. */
  var COMPRA_EFEITO_PENDENTE_MS = 30000;
  var COMPRA_ANIMACAO_MS = 1250;
  /* v121: teto aguardando o quadro pintado com os clones já
     na tela — passado isso, revela para não prender a decisão */
  var COMPRA_VOO_TETO_MS = 6000;
  function compraAnimando() {
    /* pendente (aguardando a mesma escolha voltar) também conta:
       efeito primeiro, nada se decide antes de ele acontecer */
    return !!ui.compraEfeito &&
      Date.now() < (ui.compraAnimandoAte || 0);
  }
  function pararAnimacaoCompra() {
    /* v121: a geração invalida quadro/teto já agendados */
    if (ui.compraEfeito) {
      ui.compraEfeito.geracao = (ui.compraEfeito.geracao || 0) + 1;
    }
    ui.compraAnimandoAte = 0;
    ui.compraEfeito = null;
    if (ui.compraAnimacaoTimer) clearTimeout(ui.compraAnimacaoTimer);
    ui.compraAnimacaoTimer = null;
  }
  /* v121: pouso do voo (ou teto): clones somem e as cartas de
     verdade aparecem no mesmo lugar, já decidíveis */
  function concluirVooCompra(efeito, geracao) {
    if (ui.compraEfeito !== efeito || efeito.geracao !== geracao) {
      return;
    }
    pararAnimacaoCompra();
    limparClonesCompra();
    if (ui.view) render();
  }
  /* v121: tocar numa carta durante o voo decide na hora —
     escolhe aquela e encerra o efeito, sem esperar pousar.
     Toque fora das cartas não decide (efeito primeiro, v95). */
  function toqueDuranteVooCompra(x, y) {
    var efeito = ui.compraEfeito;
    if (!efeito || !compraAnimando() || !ui.compraClones ||
        !ui.view || ui.view.turnPhase !== 'keep' ||
        !ui.view.pendingDraw.length || ui.keepChoice != null) {
      return false;
    }
    for (var i = 0; i < ui.compraClones.length; i++) {
      var r = ui.compraClones[i].getBoundingClientRect();
      if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) {
        var id = efeito.ids && efeito.ids[i] != null
          ? efeito.ids[i] : ui.view.pendingDraw[i];
        if (id == null) return false;
        pararAnimacaoCompra();
        limparClonesCompra();
        ui.keepChoice = id;
        ui.keepChoicePos = null;
        render();
        return true;
      }
    }
    return false;
  }
  /* v121: segundo plano no meio das apresentações (voo da
     compra e cascata das pílulas): temporizadores pausam e,
     sem isto, ao voltar já estaria tudo pousado/apresentado
     sem ele ver. Ocultar congela os relógios; voltar
     reapresenta inteiro o que ainda não foi visto. */
  function aoOcultarAnimacoes() {
    var efeito = ui.compraEfeito;
    if (efeito) {
      efeito.interrompido = true;
      efeito.geracao = (efeito.geracao || 0) + 1;
      if (ui.compraAnimacaoTimer) {
        clearTimeout(ui.compraAnimacaoTimer);
      }
      ui.compraAnimacaoTimer = null;
      /* nada se decide nem se revela em segundo plano */
      ui.compraAnimandoAte = Date.now() + COMPRA_EFEITO_PENDENTE_MS;
    }
    var pt = ui.podioTela;
    if (pt && !pt.fechado) {
      pt.ocultouEm = Date.now();
      pt.completouAoOcultar = pt.inicio != null &&
        pt.ocultouEm - pt.inicio >= PODIO_APRESENTACAO_MS;
      if (!pt.completouAoOcultar) {
        pt.geracao = (pt.geracao || 0) + 1;
        pt.quadroAgendado = false;
        if (pt.tetoTimer) clearTimeout(pt.tetoTimer);
        pt.tetoTimer = null;
        if (pt.fimTimer) clearTimeout(pt.fimTimer);
        pt.fimTimer = null;
      }
    }
    var ap = ui.decisaoApresentacao;
    if (ap) {
      ap.ocultouEm = Date.now();
      ap.completouAoOcultar = ap.inicio != null &&
        ap.ocultouEm - ap.inicio >= DECISAO_CASCATA_TOTAL_MS;
      if (!ap.completouAoOcultar) {
        ap.geracao = (ap.geracao || 0) + 1;
        ap.quadroAgendado = false;
        if (ap.tetoTimer) clearTimeout(ap.tetoTimer);
        ap.tetoTimer = null;
        if (ap.fimTimer) clearTimeout(ap.fimTimer);
        ap.fimTimer = null;
      }
    }
  }
  function aoVoltarAnimacoes() {
    var efeito = ui.compraEfeito;
    var ap = ui.decisaoApresentacao;
    var pt = ui.podioTela;
    var reapresentarPodio = !!(pt && pt.ocultouEm &&
      !pt.completouAoOcultar && !pt.fechado);
    if (pt) pt.ocultouEm = 0;
    if (reapresentarPodio) reiniciarApresentacaoPodio(pt);
    var reapresentarPilulas = !!(ap && ap.ocultouEm &&
      !ap.completouAoOcultar);
    if (ap) ap.ocultouEm = 0;
    if (reapresentarPilulas) reiniciarApresentacaoDecisao(ap);
    if (efeito && efeito.interrompido) {
      efeito.interrompido = false;
      efeito.voando = false;
      limparClonesCompra();
      /* o desenho recria o voo inteiro (animarCompraSeRecente) */
      if (ui.view) render();
      return;
    }
    if ((reapresentarPilulas || reapresentarPodio) && ui.view) render();
  }
  function mesmosIdsCompra(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }
  function limparClonesCompra() {
    (ui.compraClones || []).forEach(function (c) {
      if (c.parentNode) c.parentNode.removeChild(c);
    });
    ui.compraClones = null;
    document.querySelectorAll('.compradas .carta-botao.animando-compra')
      .forEach(function (el) { el.classList.remove('animando-compra'); });
    var bloco = document.querySelector('.compradas.animando-compra');
    if (bloco) bloco.classList.remove('animando-compra');
  }
  function animarCompraSeRecente(view) {
    var efeito = ui.compraEfeito;
    if (!efeito) return;
    var origem = efeito.origem;
    /* decisão já tomada: cancela e nunca reanima carta decidida */
    if (ui.keepChoice != null) {
      pararAnimacaoCompra();
      limparClonesCompra();
      return;
    }
    /* v121: mesma escolha = a escolha de compra dele na vez
       dele, mesmo se o empate trocou os ids — nesse caso o
       voo recomeça inteiro com as cartas novas, em vez de
       cancelar e as cartas aparecerem direto */
    var mesmaEscolha = view.turnPhase === 'keep' &&
      view.pendingDraw.length > 0;
    if (!mesmaEscolha) {
      /* mudança transitória (empate desfazendo a compra, snapshot
         trocando a fase): clones caem, mas o efeito fica pendente
         e recomeça inteiro quando a mesma escolha voltar. O prazo
         generoso só evita efeito pendente para sempre se a tela
         nunca voltar (rodada acabou etc.). */
      limparClonesCompra();
      efeito.voando = false;
      if (ui.compraAnimacaoTimer) clearTimeout(ui.compraAnimacaoTimer);
      ui.compraAnimacaoTimer = null;
      if (Date.now() - efeito.at > COMPRA_EFEITO_PENDENTE_MS) {
        pararAnimacaoCompra();
      }
      return;
    }
    /* mesma escolha e mesmos ids: redesenho comum no meio do
       voo não reinicia. Ids trocados pelo empate: cai para
       recriar os clones e reanimar com as cartas novas. */
    if (efeito.voando && ui.compraClones &&
        mesmosIdsCompra(efeito.ids, view.pendingDraw)) return;
    if (window.matchMedia &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      /* sem efeito: as cartas aparecem direto, nada fica oculto */
      pararAnimacaoCompra();
      limparClonesCompra();
      return;
    }
    var botoes = Array.prototype.slice.call(
      document.querySelectorAll(
        '.compradas .carta-botao[data-action="escolher-fica"]'));
    if (!botoes.length) return; // ainda sem desenho: fica pendente
    efeito.ids = view.pendingDraw.slice();
    efeito.voando = true;
    efeito.at = Date.now();
    efeito.geracao = (efeito.geracao || 0) + 1;
    var geracaoVoo = efeito.geracao;
    limparClonesCompra();
    /* v111/item 127 (defeito que ele pegou: só a carta da direita
       fazia o efeito, a da esquerda aparecia direto): os clones
       nasciam com os centros a 12px um do outro (empurrão de ±6px
       sobre o baralho) e o da direita, criado depois, cobria 88%
       do da esquerda no começo do voo — ela só emergia no meio do
       caminho. Agora cada clone parte de um lado do baralho, com
       empurrão de meia largura escalada + 4px: centros separados
       por uma largura escalada + 8px, sem sobreposição, e as duas
       voam juntas, mesmo tempo e mesmo easing, sem atraso. Em
       tela estreita o par inteiro desliza para dentro se preciso,
       mantendo a separação. */
    var partidas = botoes.map(function (botao) {
      var retangulo = botao.getBoundingClientRect();
      /* v88: destino inclinado (-3°/+3°) — mede o tamanho sem a
         rotação e centra no mesmo ponto, para pousar sem salto */
      var destino = {
        width: botao.offsetWidth, height: botao.offsetHeight,
        left: retangulo.left + retangulo.width / 2 - botao.offsetWidth / 2,
        top: retangulo.top + retangulo.height / 2 - botao.offsetHeight / 2
      };
      var escala = Math.max(0.5, Math.min(1,
        origem.width / Math.max(1, destino.width)));
      return { botao: botao, destino: destino, escala: escala,
        larguraEscalada: destino.width * escala };
    });
    var centroOrigemX = origem.left + origem.width / 2;
    var centrosPartida = partidas.map(function (p, i) {
      var lado = botoes.length === 1 ? 0 : (i === 0 ? -1 : 1);
      return centroOrigemX + lado * (p.larguraEscalada / 2 + 4);
    });
    if (partidas.length > 1 && window.innerWidth) {
      var margem = 4;
      var esquerdaMin = Math.min.apply(null, partidas.map(
        function (p, i) {
          return centrosPartida[i] - p.larguraEscalada / 2;
        }));
      var direitaMax = Math.max.apply(null, partidas.map(
        function (p, i) {
          return centrosPartida[i] + p.larguraEscalada / 2;
        }));
      var deslize = 0;
      if (esquerdaMin < margem) deslize = margem - esquerdaMin;
      if (direitaMax + deslize > window.innerWidth - margem) {
        deslize = window.innerWidth - margem - direitaMax;
      }
      centrosPartida = centrosPartida.map(function (c) {
        return c + deslize;
      });
    }
    ui.compraClones = partidas.map(function (p, i) {
      var botao = p.botao;
      var destino = p.destino;
      var escala = p.escala;
      var img = botao.querySelector('img');
      botao.classList.add('animando-compra');
      var dx = centrosPartida[i] - (destino.left + destino.width / 2);
      var dy = (origem.top + origem.height / 2) -
        (destino.top + destino.height / 2);
      var giro = i === 0 ? -3 : 3;
      var transformInicial = 'translate(' + dx + 'px,' + dy +
        'px) scale(' + escala + ') rotateY(180deg) rotate(' +
        giro + 'deg)';
      var clone = document.createElement('div');
      clone.className = 'compra-clone';
      clone.style.left = destino.left + 'px';
      clone.style.top = destino.top + 'px';
      clone.style.width = destino.width + 'px';
      clone.style.height = destino.height + 'px';
      /* v111: já nasce no primeiro quadro do voo, antes de entrar
         na tela — nenhum frame pintado no destino */
      clone.style.transform = transformInicial;
      var verso = document.createElement('img');
      verso.src = VERSO_CARTA_IMG;
      verso.className = 'compra-clone-face compra-clone-verso';
      verso.alt = '';
      var frente = document.createElement('img');
      frente.src = img ? img.src : '';
      frente.className = 'compra-clone-face compra-clone-frente';
      frente.alt = '';
      clone.appendChild(verso);
      clone.appendChild(frente);
      document.body.appendChild(clone);
      /* v121: a animação NÃO começa na criação — os clones
         nascem parados no início do voo e só voam no
         primeiro quadro pintado (abaixo), para aparelho
         ocupado não comer os primeiros quadros */
      clone._quadrosVoo = [
        { transform: transformInicial, opacity: 1 },
        { transform: 'translate(' + (dx * 0.45) + 'px,' +
            (dy * 0.45 - 14) + 'px) scale(' +
            ((escala + 1) / 2) + ') rotateY(90deg) rotate(0deg)',
          opacity: 1, offset: 0.55 },
        { transform: 'translate(0,0) scale(1) rotateY(0deg) ' +
            'rotate(' + (i === 0 ? -3 : 3) + 'deg)', opacity: 1 }
      ];
      return clone;
    });
    /* v121: relógio ancorado no quadro pintado. Até lá, prazo
       provisório é o teto generoso: se o quadro nunca
       confirmar, o teto pousa e revela (decisão não fica
       presa). Confirmado o quadro, o voo de 1,25s começa
       inteiro e o pouso conta a partir dele. */
    ui.compraAnimandoAte = Date.now() + COMPRA_VOO_TETO_MS;
    if (ui.compraAnimacaoTimer) clearTimeout(ui.compraAnimacaoTimer);
    ui.compraAnimacaoTimer = setTimeout(function () {
      ui.compraAnimacaoTimer = null;
      concluirVooCompra(efeito, geracaoVoo);
    }, COMPRA_VOO_TETO_MS);
    var comecarVoo = function () {
      if (ui.compraEfeito !== efeito ||
          efeito.geracao !== geracaoVoo || document.hidden) return;
      (ui.compraClones || []).forEach(function (clone) {
        if (clone.animate && clone._quadrosVoo) {
          clone.animate(clone._quadrosVoo, {
            duration: COMPRA_ANIMACAO_MS,
            easing: 'cubic-bezier(.2,.9,.25,1.05)',
            fill: 'forwards'
          });
        }
      });
      ui.compraAnimandoAte = Date.now() + COMPRA_ANIMACAO_MS;
      if (ui.compraAnimacaoTimer) {
        clearTimeout(ui.compraAnimacaoTimer);
      }
      ui.compraAnimacaoTimer = setTimeout(function () {
        ui.compraAnimacaoTimer = null;
        concluirVooCompra(efeito, geracaoVoo);
      }, COMPRA_ANIMACAO_MS);
    };
    if (window.requestAnimationFrame) {
      window.requestAnimationFrame(function () {
        window.requestAnimationFrame(comecarVoo);
      });
    } else {
      comecarVoo();
    }
  }

  /* v89: ao descartar uma comprada direto (arrasto ou toque na
     pilha antes), a outra voa da posição flutuante até o lugar dela
     na mão — curto, sem travar; o anel dourado de recém-juntada já
     marca a carta ao pousar. Movimento reduzido: sem voo. */
  function guardarVooCartaFica(cardId) {
    ui.cartaFicaVoo = null;
    if (window.matchMedia &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    var botoes = document.querySelectorAll(
      '.compradas .carta-botao[data-action="escolher-fica"]');
    for (var i = 0; i < botoes.length; i++) {
      if (Number(botoes[i].getAttribute('data-id')) !== cardId) continue;
      var r = botoes[i].getBoundingClientRect();
      var img = botoes[i].querySelector('img');
      ui.cartaFicaVoo = { id: cardId, left: r.left, top: r.top,
        width: botoes[i].offsetWidth, height: botoes[i].offsetHeight,
        centroX: r.left + r.width / 2, centroY: r.top + r.height / 2,
        src: img ? img.src : null, at: Date.now(),
        giro: botoes[i].classList.contains('comprada-dir') ? 3 : -3 };
      return;
    }
  }
  function animarCartaFicaSeRecente(view) {
    var voo = ui.cartaFicaVoo;
    if (!voo) return;
    ui.cartaFicaVoo = null;
    if (Date.now() - voo.at > 2000 || !voo.src) return;
    if (view.yourHand.indexOf(voo.id) === -1) return;
    var destino = document.querySelector(
      '.mao-rolavel .carta-botao[data-carta="' + voo.id + '"]');
    if (!destino) return;
    var r = destino.getBoundingClientRect();
    var clone = document.createElement('img');
    clone.src = voo.src;
    clone.alt = '';
    clone.className = 'carta-fica-voo';
    clone.style.left = (voo.centroX - voo.width / 2) + 'px';
    clone.style.top = (voo.centroY - voo.height / 2) + 'px';
    clone.style.width = voo.width + 'px';
    clone.style.height = voo.height + 'px';
    document.body.appendChild(clone);
    destino.classList.add('voando-para-mao');
    var dx = (r.left + r.width / 2) - voo.centroX;
    var dy = (r.top + r.height / 2) - voo.centroY;
    var escala = Math.max(0.3, Math.min(1,
      destino.offsetWidth / Math.max(1, voo.width)));
    var fim = function () {
      if (clone.parentNode) clone.parentNode.removeChild(clone);
      destino.classList.remove('voando-para-mao');
    };
    if (clone.animate) {
      var anim = clone.animate([
        { transform: 'translate(0,0) scale(1) rotate(' +
            (voo.giro || 0) + 'deg)', opacity: 1 },
        { transform: 'translate(' + dx + 'px,' + dy + 'px) scale(' +
            escala + ') rotate(0deg)', opacity: 1 }
      ], { duration: 340, easing: 'cubic-bezier(.2,.9,.3,1)',
           fill: 'forwards' });
      if (anim && anim.finished && anim.finished.then) {
        anim.finished.then(fim, fim);
      } else setTimeout(fim, 380);
    } else fim();
  }

  /* v134/item 152: "Mais uma vez de cada" pedido — aviso
     passageiro em cima, "NOME decidiu que esta será a última
     rodada" (nome na cor de quem apertou), por ~3s com fade e
     some, sem tampar as informações do jogo; só a borda em
     volta da tela continua enquanto durar a última rodada.
     Uma vez por declaração: o relógio mora em
     ui.ultimaChanceAviso, fora do desenho — redesenho
     simultâneo recria o aviso com atraso negativo pelo já
     decorrido (continua do ponto onde estava, sem reiniciar
     nem apagar), e snapshot/empate que some e reaplica a
     mesma declaração em flicker curto (<3s) não repete.
     Quem entra/reconecta já na última rodada vê o aviso uma
     vez, breve, ao chegar. Ausência longa e a mesma chave de
     volta = declaração nova (desfez e pediu de novo), avisa
     de novo. Vale também para quem apertou, igual para todos.
     Não captura toque. Movimento reduzido: sem fade, o aviso
     só aparece e some ao fim dos ~3s. */
  var ULTIMA_CHANCE_AVISO_MS = 3000;
  function ultimaChanceHtml(view) {
    if (!view.ultimaChance || view.phase !== 'playing') {
      var antiga = ui.ultimaChanceAviso;
      if (antiga && !antiga.saiuEm) {
        antiga.saiuEm = Date.now();
        if (antiga.timer) clearTimeout(antiga.timer);
        antiga.timer = null;
      }
      return '';
    }
    var chave = view.round + '|' + view.ultimaChance.bettorId;
    var aviso = ui.ultimaChanceAviso;
    var agora = Date.now();
    if (!aviso || aviso.key !== chave) {
      if (aviso && aviso.timer) clearTimeout(aviso.timer);
      aviso = { key: chave, inicio: agora, saiuEm: 0, timer: null };
      ui.ultimaChanceAviso = aviso;
    } else if (aviso.saiuEm) {
      var ausencia = agora - aviso.saiuEm;
      aviso.saiuEm = 0;
      if (ausencia >= DECISAO_FLICKER_MS) aviso.inicio = agora;
    }
    var decorrido = agora - aviso.inicio;
    var html = '<div class="borda-ultima-chance" aria-hidden="true"></div>';
    if (decorrido >= ULTIMA_CHANCE_AVISO_MS) return html;
    if (!aviso.timer) {
      aviso.timer = setTimeout(function () {
        aviso.timer = null;
        /* some de vez: redesenha sem o aviso (a borda fica) */
        if (ui.ultimaChanceAviso === aviso && !aviso.saiuEm) render();
      }, ULTIMA_CHANCE_AVISO_MS - decorrido);
    }
    return html +
      '<div class="ultima-chance-aviso" role="alert" style="' +
      'animation-delay:' + (-decorrido) + 'ms"><strong>' +
      nomeIdAvisoHtml(view, view.ultimaChance.bettorId) +
      ' decidiu que esta será a última rodada</strong></div>';
  }
  /* v138/item 156: "Sua vez" piscando suave, luminoso, em vermelho,
     só para quem é a vez — ciclo calmo de 1,8s, contínuo enquanto
     durar a vez, sem capturar toque (é só texto na linha do topo).
     O relógio mora em ui.suaVezPisca, fora do desenho: redesenho
     recria o texto com atraso negativo pelo já decorrido no ciclo
     (continua do ponto onde estava, não reinicia o piscar), e
     flicker curto de snapshot/empate (<3s) mantém a fase.
     Movimento reduzido: vermelho luminoso parado (CSS). */
  var SUA_VEZ_CICLO_MS = 1800;
  function suaVezHtml(myTurn) {
    var agora = Date.now();
    var marca = ui.suaVezPisca;
    if (!myTurn) {
      if (marca && !marca.saiuEm) marca.saiuEm = agora;
      return 'Sua vez';
    }
    if (!marca) {
      marca = { inicio: agora, saiuEm: 0 };
      ui.suaVezPisca = marca;
    } else if (marca.saiuEm) {
      if (agora - marca.saiuEm >= DECISAO_FLICKER_MS) marca.inicio = agora;
      marca.saiuEm = 0;
    }
    var fase = (agora - marca.inicio) % SUA_VEZ_CICLO_MS;
    return '<span class="sua-vez-pisca" style="animation-delay:' +
      (-fase) + 'ms">Sua vez</span>';
  }
  function renderGame() {
    /* v63: a mesa NÃO muda de tamanho com a mão aberta — as cartas e
       o bloco da mesa ficam sempre do mesmo tamanho e o bloco da mão
       se sobrepõe a ele. Na vez dele a expansão para antes de cobrir
       baralho/pilhas (teto abaixo), então pegar cartas continua
       funcionando sem encolher a mesa. */
    $app.className = 'app app-jogo';
    var view = ui.view;
    var myTurn = view.currentId === view.youId && view.phase === 'playing';

    /* Aviso de vez (brilho + som + vibração) só quando a vez realmente
       chega para mim: vindo de outro jogador, na minha primeira vez da
       rodada, ou na vez extra ao baixar dupla de barcos (aí os barcos
       na minha frente aumentam). Devolver a carta à pilha (desfazer a
       pegada) também volta a fase para "comprar", igual à vez extra —
       mas é a mesma vez, ele já sabe que é a vez dele: sem aviso de
       novo. Idem refazer a escolha da compra e qualquer redesenho
       dentro da mesma vez. v77: usar a ação de uma dupla (caranguejo,
       peixe, tubarão) dentro da própria vez também não repete o
       aviso — se eu já agi nesta vez (jaAgiuNestaVez, marcado pela
       causa da mudança em onPeerChange), uma detecção de "vez nova"
       vinda de redesenho/reconexão é a mesma vez, não chegada. */

    var eu = null;
    view.players.forEach(function (p) { if (p.id === view.youId) eu = p; });
    var meusBarcos = eu ? eu.table.filter(function (id) {
      return cardType(id) === 'barco';
    }).length : 0;
    var vezExtraBarcos = ui.wasMyBoats != null && meusBarcos > ui.wasMyBoats;
    if (vezExtraBarcos) ui.jaAgiuNestaVez = false;
    var novaVez = myTurn && (!ui.wasMyTurn ||
      ui.wasRound !== view.round || vezExtraBarcos);
    if (novaVez && !ui.jaAgiuNestaVez) {
      ui.turnSeq++;
      glowTurnBorder();
      playTurnChime();
    }
    if (!myTurn) ui.jaAgiuNestaVez = false;
    ui.wasMyTurn = myTurn;
    ui.wasMyBoats = meusBarcos;
    ui.wasRound = view.round;
    /* v97/item 112: rodada acabou (qualquer caminho) — som + borda
       piscando para todos, uma vez por rodada */
    anunciarFimRodadaSeNovo(view);
    atualizarPodioTela(view);
    atualizarFinalizacao(view, myTurn);
    atualizarApresentacaoDecisao(view, myTurn);
    posicionarLegendaPeixe();
    atualizarLegendaCaranguejo(view, myTurn);

    /* fora do meu efeito caranguejo, nenhuma pilha fica "consultável" */
    if (!(myTurn && view.pendingEffect &&
        view.pendingEffect.kind === 'crab')) {
      ui.crabPile = null;
      pararCrabSel();
    }

    /* sou o alvo do roubo e é hora de embaralhar: aviso sonoro uma vez
       por roubo (a chave zera quando a fase sai do embaralhar) */
    var peAviso = view.pendingEffect;
    var souAlvoEmbaralhar = !!(peAviso && peAviso.kind === 'shark' &&
      peAviso.phase === 'shuffle' && peAviso.targetId === view.youId &&
      view.phase === 'playing');
    if (souAlvoEmbaralhar) {
      var chaveAviso = peAviso.playerId + '|' + view.round;
      if (ui.sharkAlertKey !== chaveAviso) {
        ui.sharkAlertKey = chaveAviso;
        playSharkAlert();
      }
    } else {
      ui.sharkAlertKey = null;
      ui.sharkSwapSel = null;
    }

    /* Roubo com um alvo só (v53): partida de 2, ou os demais protegidos
       (ÚLTIMA CHANCE) / sem cartas — escolher de quem roubar não tem
       lógica, então vai direto para esse oponente embaralhar. Dispara a
       mesma ação sharkTarget de sempre (replicada igual, protocolo
       inalterado); o alvo recebe o alerta sonoro e quem rouba cai na
       tela de aguardar, como hoje. Com 2+ alvos, a escolha continua. */
    var peAuto = view.pendingEffect;
    var alvoUnico = !!(peAuto && peAuto.kind === 'shark' &&
      peAuto.phase === 'target' && peAuto.playerId === view.youId &&
      view.phase === 'playing' && peAuto.targets &&
      peAuto.targets.length === 1);
    if (alvoUnico) {
      var alvoAuto = peAuto.targets[0];
      var chaveAuto = peAuto.playerId + '|' + alvoAuto + '|' + view.round;
      if (ui.sharkAutoKey !== chaveAuto) {
        ui.sharkAutoKey = chaveAuto;
        setTimeout(function () {
          ui.sharkAutoKey = null;
          var v = ui.view;
          var pe2 = v && v.pendingEffect;
          if (pe2 && pe2.kind === 'shark' && pe2.phase === 'target' &&
              pe2.playerId === v.youId && pe2.targets &&
              pe2.targets.length === 1 && pe2.targets[0] === alvoAuto) {
            doAction({ type: 'sharkTarget', targetId: alvoAuto });
          }
        }, 0);
      }
    } else {
      ui.sharkAutoKey = null;
    }

    /* v140/item 159: a revelação do vencedor + pódio é um véu
       persistente fora do $app (atualizarPodioTela) — redesenho
       da mesa não reinicia nem apaga a apresentação no meio */
    var html = finalizandoHtml() + decisaoMeioHtml(view, myTurn);

    /* v134/item 152: aviso passageiro do "Mais uma vez de cada"
       (~3s e some) + borda em volta da tela enquanto durar a
       última rodada — ver ultimaChanceHtml. */
    html += ultimaChanceHtml(view);

    /* bloco do topo em uma linha só: rodada + vez de quem (o Convite foi
       para o cabeçalho, junto do Placar; Sair continua discreto aqui).
       Sem a meta (informação desnecessária aqui, a pedido dele). */
    var vezTexto = view.phase === 'playing'
      ? (myTurn ? 'Sua vez' : 'Vez de ' + playerName(view, view.currentId))
      : view.phase === 'roundEnd' ? 'Fim da rodada' : 'Fim da partida';
    var vezHtml = view.phase === 'playing' && myTurn
      ? suaVezHtml(true)
      : view.phase === 'playing'
        ? 'Vez de ' + nomeIdHtml(view, view.currentId)
        : (suaVezHtml(false), esc(vezTexto));
    var instrucao = instructionHtml(view);
    /* v43: bloco do topo como pop-up — expandido na novidade, recolhido
       numa linha fininha quando a informação fica estática; tocar na
       linha alterna (o Sair e a miniatura da última ação continuam
       tocáveis por dentro, sem alternar) */
    var topoAberto = atualizarTopoPopup(view, instrucao);
    html += '<section class="cartao topo topo-popup ' +
      (topoAberto ? 'expandido' : 'recolhido') + '">' + relayStatusHtml() +
      '<div class="linha-info topo-linha" data-action="alternar-topo" ' +
      'role="button" tabindex="0" aria-expanded="' + topoAberto + '" ' +
      'aria-label="Rodada ' + view.round + ', ' +
      (myTurn ? 'sua vez' : vezTexto) +
      '. Toque para mostrar ou esconder a última ação">' +
      '<span>Rodada ' + view.round + ' · ' + vezHtml +
      ' <span class="topo-seta" aria-hidden="true">▾</span></span>' +
      /* v60: jogadores escondidos atrás da palavra "Jogadores",
         apagada para não chamar atenção; tocar abre a janelinha
         resumida (cor, nome, cartas, vez, desconectado) e a mesa
         fica com o espaço que o bloco ocupava */
      '<button class="jogadores-botao" data-action="alternar-jogadores" ' +
      'aria-haspopup="true" aria-expanded="' +
      (ui.jogadoresAberto ? 'true' : 'false') + '" ' +
      'aria-label="Jogadores: toque para ver quem está jogando, ' +
      'quantas cartas cada um tem e de quem é a vez">Jogadores</button>' +
      '<span class="linha-info-botoes">' +
      '<button class="botao pequeno fantasma" data-action="sair">Sair</button>' +
      '</span></div>' +
      '<div class="topo-detalhe">' +
      (instrucao ? '<p class="instrucao">' + instrucao + '</p>' : '') +
      (view.recentActions ? recentesHtml(view) : '') +
      '</div>' +
      (ui.jogadoresAberto
        ? '<div class="jogadores-popup' +
          (ui.jogadoresSaindo ? ' saindo' : '') + '" role="dialog" ' +
          'aria-label="Jogadores">' +
          playersListHtml(view, { compacto: true }) +
          jogadoresDuplasHtml(view) + '</div>'
        : '') +
      '</section>';

    if (view.phase === 'roundEnd' || view.phase === 'matchEnd') {
      html += roundResultHtml(view);
    }

    /* ---------- mesa: baralho + duas pilhas ---------- */
    var podeComprar = myTurn && view.turnPhase === 'draw' && !view.pendingEffect;
    var keepPhase = myTurn && view.turnPhase === 'keep' && view.pendingDraw.length > 1;
    /* v95/item 110: durante a descida, compradas ocultas/intocáveis
       e pilha não mira nem recebe descarte — efeito primeiro. */
    var compraDescendo = myTurn && view.turnPhase === 'keep' &&
      view.pendingDraw.length > 0 && compraAnimando();
    var empty0 = view.discards[0].length === 0;
    var empty1 = view.discards[1].length === 0;
    /* v43: escolhendo entre as compradas, a mesa compacta (cartas com
       teto pela altura da tela) para as duas cartas ficarem no meio da
       tela vendo as pilhas e a mão ao mesmo tempo */
    html += '<section class="cartao mesa-jogo-cartao' +
      (myTurn && view.turnPhase === 'keep' && view.pendingDraw.length
        ? ' mesa-escolhendo' : '') + '"><div class="mesa-jogo">';

    html += '<div class="pilha baralho-zona">' +
      pilhaQuantidadeHtml(view.deckCount,
        view.deckCount === 1 ? 'carta no baralho' : 'cartas no baralho') +
      '<button class="carta-botao baralho-botao" data-action="comprar-duas"' +
      (podeComprar && view.deckCount > 0 ? '' : ' disabled') +
      ' aria-label="Comprar 2 do baralho">' +
      versoCartaHtml() +
      '</button></div>';

    var crabMineMesa = myTurn && view.pendingEffect &&
      view.pendingEffect.kind === 'crab';
    [0, 1].forEach(function (pile) {
      var cards = view.discards[pile];
      var top = cards.length ? cards[cards.length - 1] : null;
      var podePegar = podeComprar && top != null;
      /* v112/item 129: na ação do caranguejo, tocar numa pilha já
         abre o painel com as cartas dela (segurar continua abrindo
         também); a outra pilha, depois de escolhida uma, continua
         travada — tocar nela só mostra o topo e o aviso. Fora do
         caranguejo, o toque na pilha segue como sempre. */
      var crabToque = crabMineMesa && top != null;
      var proibida = keepPhase && empty0 !== empty1 && cards.length !== 0;
      /* esperando colocação: tocar na pilha permitida coloca a carta */
      var esperando = keepPhase && !compraDescendo &&
        ui.keepChoice != null && !proibida;
      /* v89: sem escolha prévia, tocar numa pilha permitida mira o
         descarte nela — a próxima comprada tocada é descartada ali
         e a outra entra na mão sozinha (equivalente por toque do
         arrastar direto para a pilha). Pilha proibida (a outra está
         vazia) não mira nem aceita. */
      var mirar = keepPhase && !compraDescendo &&
        ui.keepChoice == null && !proibida;
      var mirando = mirar && ui.descartarPilha === pile;
      /* v114: a carta descartada ainda não aparece na pilha (nem
         para quem descartou); tocar na pilha onde ela vai cair —
         topo anterior ou vazia — continua reabrindo a escolha */
      var topoTroca = !!(view.canRedoKeep &&
        view.canRedoKeep.pile === pile);
      html += '<div class="pilha pilha-zona' + (proibida ? ' proibida' : '') +
        (esperando ? ' esperando-alvo' : '') +
        (mirando ? ' mirando-descarte' : '') +
        '" data-drop="pilha" data-pile="' + pile + '">' +
        pilhaQuantidadeHtml(cards.length,
          cards.length === 1 ? 'carta nesta pilha' : 'cartas nesta pilha') +
        (top != null
          ? '<button class="carta-botao pilha-topo' +
            (topoTroca ? ' trocar-escolha' : '') +
            '" data-action="' +
            (crabToque ? 'crab-abrir-pilha'
              : esperando ? 'confirmar-fica' : mirar ? 'mirar-descarte'
              : topoTroca ? 'trocar-escolha' : 'pegar-descarte') +
            '" data-pile="' + pile + '" data-longpress-pile="' + pile + '"' +
            (podePegar ? ' data-drag="descarte" data-drag-ok="1"' : '') +
            ' aria-label="' + esc(cardLabel(top)) +
            (crabToque
              ? ' (toque para escolher sua carta nesta pilha)'
              : topoTroca
              ? ' (toque para trocar a escolha; segure para ampliar)'
              : ' (segure para ampliar)') + '">' +
            cardImg(top, 'pilha-carta') + '</button>'
          : topoTroca
            ? '<button class="carta-botao trocar-escolha" ' +
              'data-action="trocar-escolha" data-pile="' + pile +
              '" aria-label="Pilha vazia. Toque para trocar a escolha">' +
              '<span class="carta vazia">vazia</span></button>'
            : (esperando || mirar)
            ? '<button class="carta-botao" data-action="' +
              (esperando ? 'confirmar-fica' : 'mirar-descarte') +
              '" data-pile="' + pile + '"><span class="carta vazia">vazia</span></button>'
            : '<div class="carta vazia">vazia</div>') +
        '</div>';
    });
    html += '</div>';

    /* v88: cartas compradas flutuando sobre a mesa, ligeiramente
       inclinadas (-3°/+3°, como na prévia aprovada), sem bloco,
       fundo, moldura nem título — fica óbvio que são as cartas da
       decisão. Ficam ali até decidir; o bloco da mão (z-index 10)
       cobre as duas ao ser puxado para cima, sem elas voltarem
       para o baralho. Não empurram o layout (absolutas).
       v90: a pontinha de cima (20% da altura, prévia aprovada)
       fica por cima do baralho e das pilhas; na faixa sobreposta
       o toque é da comprada, e soltar sem avançar sobre a pilha
       não descarta (ver alvoArrasto). */
    if (myTurn && view.turnPhase === 'keep' && view.pendingDraw.length) {
      var esperandoId = (view.pendingDraw.length > 1 && ui.keepChoice != null)
        ? view.pendingDraw.filter(function (id) { return id !== ui.keepChoice; })[0]
        : null;
      var mirandoDescarte = view.pendingDraw.length > 1 &&
        ui.keepChoice == null && ui.descartarPilha != null;
      html += '<div class="compradas' +
        (compraDescendo ? ' animando-compra' : '') + '" role="group" ' +
        'aria-label="Cartas compradas: escolha a que fica com você">' +
        '<div class="compradas-cartas">' +
        view.pendingDraw.map(function (id, idxComprada) {
          var lado = idxComprada === 0 ? ' comprada-esq' : ' comprada-dir';
          /* v46: escolheu a que fica, ela sai da demonstração e o
             lugar dela fica vazio (espaço reservado, inclinado igual)
             — assim fica claro que falta pegar a outra e dar destino
             a ela. Tocar no vazio desfaz a escolha e as duas voltam. */
          if (view.pendingDraw.length > 1 && ui.keepChoice === id) {
            return '<button class="carta-botao comprada-vazia-botao' + lado +
              '" data-action="desfazer-escolha-fica" ' +
              'aria-label="Lugar vazio da carta escolhida. ' +
              'Toque para escolher de novo">' +
              '<span class="carta vazia grande-carta comprada-vazia"></span>' +
              '</button>';
          }
          return '<button class="carta-botao' + lado +
            (compraDescendo ? ' animando-compra' : '') +
            (id === esperandoId ? ' esperando' : '') +
            (mirandoDescarte ? ' esperando descartar-direto' : '') +
            '" data-action="escolher-fica" data-id="' + id +
            '" data-drag="comprada" data-drag-ok="1" data-longpress-card="' +
            id + '">' +
            cardImg(id, 'grande-carta') +
            (mirandoDescarte
              ? '<span class="esperando-selo">Toque para descartar aqui</span>'
              : id === esperandoId
              /* v73: com uma pilha vazia (destino obrigatório), o selo
                 aponta para a área dela, não para "uma das pilhas" */
              ? '<span class="esperando-selo">' +
                ((empty0 || empty1)
                  ? 'Arraste para a área de pilha vazia'
                  : 'Arraste para uma das pilhas') + '</span>' : '') +
            '</button>';
        }).join('') + '</div>';
      if (view.pendingDraw.length === 1) {
        if (!compraDescendo) {
          html += '<button class="botao pequeno comprada-ficar" ' +
            'data-action="confirmar-fica">Ficar com esta carta</button>';
        }
      }
      html += '</div>';
    }
    html += '</section>';

    /* efeito tubarão em fases, como na mesa física:
       1) quem roubou escolhe o oponente vendo quantas cartas cada um tem;
       2) o alvo embaralha na própria mão (v66: sem tela separada —
          reordenar arrastando, tocar em duas para trocar ou botão
          Embaralhar no bloco da mão) e confirma — quem roubou espera;
       3) quem roubou vê os versos nas posições exatas deixadas e toca
          numa posição para pegar aquela carta de verdade. */
    if (view.pendingEffect && view.pendingEffect.kind === 'shark' &&
        view.phase === 'playing') {
      var pe = view.pendingEffect;
      var nomeAlvoId = pe.targetId ||
        (pe.phase === 'target' && pe.targets && pe.targets.length === 1
          ? pe.targets[0] : null);
      var nomeAlvo = nomeAlvoId ? playerName(view, nomeAlvoId) : '';
      var nomeAlvoHtml = nomeAlvoId ? nomeIdHtml(view, nomeAlvoId) : '';
      if (pe.phase === 'target' && view.youId === pe.playerId &&
          pe.targets.length > 1) {
        html += '<section class="cartao destaque tubarao-cartao">' +
          '<h2>Roubar uma carta de…</h2>' +
          '<div class="acoes">' + pe.targets.map(function (id) {
            var alvoP = view.players.filter(function (x) {
              return x.id === id;
            })[0];
            return '<button class="botao roubar-alvo-botao" ' +
              'data-action="roubar-alvo" data-id="' + id + '">' +
              '<span class="cor-bolinha mini" style="background-color:' +
              playerColorInfo(alvoP.color).hex + '"></span>' +
              nomeDeHtml(alvoP) + ' · ' + alvoP.handCount +
              (alvoP.handCount === 1 ? ' carta' : ' cartas') + '</button>';
          }).join('') + '</div></section>';
      } else if (view.youId === pe.playerId &&
          (pe.phase === 'shuffle' ||
           (pe.phase === 'target' && pe.targets.length === 1))) {
        /* alvo único (v53): sem tela de escolha — já mostra aguardando
           ele embaralhar (o direcionamento automático dispara na hora).
           Depois de escolhido o alvo não há cancelar o roubo, e a tela
           de aguardar é só esta linha, sem descrição (pedido dele) */
        html += '<section class="cartao destaque tubarao-cartao">' +
          '<h2>Aguardando ' + nomeAlvoHtml + ' embaralhar.</h2></section>';
      } else if (pe.phase === 'pick' && view.youId === pe.playerId) {
        /* v92 (pedido dele): as cartas do oponente ocupam a tela
           toda — nesse momento mesa/baralho/mão não importam; o que
           importa é enxergar plenamente as posições para escolher.
           Overlay fixo sobre tudo (abaixo só dos modais), cartas o
           maior possível sem rolar. v93: número de posição bem
           menor e EMBAIXO de cada carta, fora dela (dentro do
           botão: tocar no número também escolhe). */
        var layoutRoubo = rouboTelaCheiaLayout(pe.targetHandCount,
          window.innerWidth || 390, window.innerHeight || 844);
        var fonteNumero = layoutRoubo.fonteNumero;
        var versos = '';
        for (var vi = 0; vi < pe.targetHandCount; vi++) {
          versos += '<button class="carta-botao verso-botao ' +
            'roubo-posicao-botao" style="width:' +
            layoutRoubo.larguraCarta + 'px" ' +
            'data-action="roubar-posicao" data-index="' + vi +
            '" aria-label="Pegar a carta da posição ' + (vi + 1) + '">' +
            versoCartaHtml('verso-tela-cheia') +
            '<span class="posicao-rotulo roubo-posicao-numero" ' +
            'style="font-size:' + fonteNumero + 'px">' + (vi + 1) +
            'ª</span></button>';
        }
        html += '<section class="roubo-tela-cheia" role="dialog" ' +
          'aria-label="Cartas de ' + esc(nomeAlvo) + '">' +
          '<h2 class="roubo-tela-titulo">Cartas de ' + nomeAlvoHtml +
          '</h2>' +
          '<div class="roubo-tela-grade" style="' +
          'grid-template-columns:repeat(' + layoutRoubo.colunas +
          ',' + layoutRoubo.larguraCarta + 'px);gap:' +
          layoutRoubo.gap + 'px">' + versos + '</div></section>';
      }
    }

    /* ---------- mão sempre visível (fixa embaixo) ---------- */
    var me = view.players.filter(function (p) { return p.id === view.youId; })[0];
    var myTable = me ? me.table : [];
    html += '<section class="mao-fixa mao-uma-linha' +
      (ui.maoExpandida ? ' expandida' : '') + '" data-drop="mao">' +
      pontosBalaoHtml(view) +
      /* v55: alça para arrastar o bloco da mão para cima/baixo; toque
         nela alterna expandido/recolhido. v99: o tracinho da alça só
         aparece com duas linhas ou mais de cartas (atualizarAlcaMao
         mede depois do desenho e tira a classe mao-uma-linha);
         com uma linha só ele some, para ninguém achar que dá para
         arrastar para cima quando não dá. O espaço da alça fica
         reservado, então o bloco não pula de altura. */
      '<button class="mao-alca" data-action="alternar-mao" ' +
      'aria-expanded="' + (ui.maoExpandida ? 'true' : 'false') + '" ' +
      'aria-label="' + (ui.maoExpandida
        ? 'Recolher sua mão: arraste para baixo ou toque'
        : 'Expandir sua mão para ver todas as cartas: arraste para ' +
          'cima ou toque') + '">' +
      '<span class="mao-alca-pilula" aria-hidden="true"></span></button>' +
      duoSuggestionHtml(view, myTurn) +
      '<div class="mao-topo"><strong>Sua mão</strong></div>';
    /* v35: baixadas e mão numa fileira só, alinhadas pela base, sem
       rótulo "Baixadas:" — as baixadas menores já se distinguem. A
       fileira rola na horizontal quando há muitas cartas.
       v55: arrastando a alça para cima, o bloco cresce e as cartas se
       realocam em fileiras no espaço aberto (altura guardada na
       sessão); arrastando para baixo, volta à fileira única.
       v85: as cartas da mão vêm primeiro, na ordem dele, e as duplas
       já deitadas vão para o FINAL — ele não vai mais utilizá-las
       naquele momento, não precisam ficar em destaque. Vale na
       fileira recolhida e no bloco expandido. */
    /* v63: escolheu uma das compradas, ela já aparece na mão de forma
       tracejada — colocada ali, mas ainda não decidida de vez. Só a
       exibição muda: pontos/declaração continuam como antes até ele
       descartar a outra numa pilha, quando a carta firma (tracejado
       sai, anel dourado de última carta). Trocar a escolha troca qual
       está tracejada; tocar nela desfaz, como tocar no lugar vazio. */
    var tracejadaId = (keepPhase && ui.keepChoice != null)
      ? ui.keepChoice : null;
    /* v66: sou a vítima do roubo e é hora de embaralhar — embaralho
       na própria mão, sem tela separada: as cartas já estão aqui.
       Aviso curto no bloco da mão; os botões vão logo abaixo das
       cartas. Reordenar arrastando (v59) e tocar em duas para
       trocar valem como embaralhar manual e mandam a ordem nova
       replicada (sharkShuffle); a ordem final que eu deixar é a
       das posições de quem pega. Depois de confirmar (pick), a
       ordem congela. */
    var peEmbaralha = view.pendingEffect;
    var embaralhandoNaMao = !!(peEmbaralha &&
      peEmbaralha.kind === 'shark' && peEmbaralha.phase === 'shuffle' &&
      peEmbaralha.targetId === view.youId && view.phase === 'playing');
    if (embaralhandoNaMao) {
      html += '<p class="embaralhar-aviso">🦈 ' +
        nomeIdHtml(view, peEmbaralha.playerId) +
        ' vai roubar uma carta sua — embaralhe sua mão.</p>';
    }
    /* v77: embaralhando para o roubo, as duplas já baixadas somem do
       bloco da mão — elas não podem ser roubadas, só ocupam espaço.
       Ficam só as cartas da mão com o número da posição (e os botões
       Embaralhar/Pronto abaixo); depois do roubo elas voltam. */
    if ((myTable.length && !embaralhandoNaMao) ||
        view.yourHand.length || tracejadaId != null) {
      var podeArrastarMao = myTurn && view.turnPhase === 'action' && !view.pendingEffect;
      /* v59: reordenar a mão arrastando vale a qualquer momento da
         rodada (mesmo fora da vez), só com as cartas ainda na mão —
         as baixadas não têm arrasto. Fora da fase de ação o arrasto
         é só de reordenar, com trava de direção (v103/item 119,
         meio-termo escolhido por ele): na fileira recolhida, os
         primeiros ~11px decidem — bem para o lado rola a fileira
         (sobre a carta inclusive), começando levemente para cima
         ou para baixo pega a carta e aí mover para o lado reordena
         livre; na mão expandida, para o lado pega e para
         cima/baixo rola as fileiras, como já era. Embaralhando no
         roubo, reordenar continua direto (data-drag-embaralhando).
         A vítima do
         roubo reordena pela mão enquanto
         embaralha (v66 — é o embaralhar manual dela); depois de
         confirmar, a ordem congela para quem pega. */
      var peMao = view.pendingEffect;
      var podeReordenar = view.phase === 'playing' &&
        view.yourHand.length > 1 &&
        !(peMao && peMao.kind === 'shark' && peMao.phase === 'pick' &&
          peMao.targetId === view.youId);
      html += '<div class="mao mao-rolavel"' +
        (ui.maoExpandida && ui.maoAltura
          ? ' style="height:' + Math.round(ui.maoAltura) + 'px"' : '') +
        '>' +
        (function () {
        var itensMao = view.yourHand.map(function (id, idxMao) {
            return '<button class="carta-botao' +
            (embaralhandoNaMao ? ' embaralhando-mao-carta' : '') +
            (ui.selected.indexOf(id) !== -1 ||
              (embaralhandoNaMao && ui.sharkSwapSel === idxMao)
              ? ' selecionada' : '') +
            (view.canRedoKeep && id === view.canRedoKeep.keptId
            ? ' trocar-escolha' : '') +
            /* v37: anel dourado na última carta juntada à mão */
            (view.yourLastJoinedId === id ? ' recem-juntada' : '') +
            '" data-action="selecionar-carta" data-id="' + id +
            (view.yourLastJoinedId === id
              ? '" aria-label="' + esc(cardLabel(id)) +
                ' (última carta juntada à sua mão)' : '') +
            '" data-drop="carta" data-carta="' + id +
            '" data-longpress-card="' + id + '"' +
            (podeArrastarMao
              ? ' data-drag="mao" data-drag-ok="1"'
              : podeReordenar
                ? ' data-drag="mao" data-drag-ok="1"' +
                  ' data-drag-modo="reordenar"' +
                  (embaralhandoNaMao
                    ? ' data-drag-embaralhando="1"' : '')
                : '') +
            '>' + cardImg(id, 'mao-carta') +
            (embaralhandoNaMao
              ? '<span class="posicao-rotulo mao-posicao">' +
                (idxMao + 1) + 'ª</span>' : '') +
            '</button>';
        });
        /* v91: a tracejada encaixa na posição onde ele soltou a
           comprada na mão (keepChoicePos); sem posição (escolha por
           toque), vai no fim da mão, como antes */
        if (tracejadaId != null) {
          var posTracejada = ui.keepChoicePos == null
            ? itensMao.length
            : Math.max(0, Math.min(itensMao.length, ui.keepChoicePos));
          itensMao.splice(posTracejada, 0,
            '<button class="carta-botao tracejada-botao" ' +
            'data-action="desfazer-escolha-fica" ' +
            'data-longpress-card="' + tracejadaId + '" ' +
            'aria-label="' + esc(cardLabel(tracejadaId)) +
            ' (escolhida, ainda não decidida de vez; ' +
            'toque para escolher de novo)">' +
            cardImg(tracejadaId, 'mao-carta tracejada-carta') +
            '</button>');
        }
        return itensMao.join('');
        })() +
        /* v85: deitadas por último, depois da mão (e da tracejada) */
        (embaralhandoNaMao ? [] : myTable).map(function (id, idx) {
          return '<button class="carta-botao baixada-botao' +
            (idx === 0 && (view.yourHand.length || tracejadaId != null)
              ? ' primeira-baixada' : '') +
            '" data-longpress-card="' + id + '" aria-label="' +
            esc(cardLabel(id)) + ' (baixada; segure para ampliar)">' +
            cardImg(id, 'mini') + '</button>';
        }).join('') +
        '</div>';
    } else {
      html += '<p class="legenda mao-vazia">Nenhuma carta na mão.</p>';
    }
    /* v87: pontos embaixo das cartas da mão, como no vídeo — pílula
       dourada bem pequena, centralizada, só quando há ponto: com
       zero, nada aparece e nenhum espaço é ocupado. Tocar abre o
       balão de explicação logo acima (pontosBalaoHtml). O respiro
       para a barra de endereço do Safari fica no padding inferior
       do bloco, com env(safe-area-inset-bottom). */
    if (view.yourPoints > 0) {
      html += '<button class="mao-pontos" data-action="ver-pontos" ' +
        'title="Toque para ver de onde vêm seus pontos" ' +
        'aria-expanded="' + (ui.pontosAberto ? 'true' : 'false') + '" ' +
        'aria-label="Seus pontos: toque para ver de onde vêm">' +
        view.yourPoints + ' pts <span aria-hidden="true">ⓘ</span></button>';
    }
    if (embaralhandoNaMao) {
      html += '<div class="acoes mao-acoes">' +
        '<button class="botao pequeno secundario" ' +
        'data-action="embaralhar-botao">🔀 Embaralhar</button>' +
        '<button class="botao pequeno" ' +
        'data-action="embaralhar-pronto">Pronto, pode pegar</button>' +
        '</div>';
    }
    if (myTurn && view.turnPhase === 'action' && !view.pendingEffect) {
      var kind = duoKindOf(ui.selected);
      /* durante a contagem, tocar em qualquer lugar desfaz/cancela:
         Devolver/Trocar somem (só botões utilizáveis). Com 7+ as
         decisões são as pílulas do meio da tela (v120/item 138);
         o botão "Finalizar jogada" junto da mão só aparece no
         respiro de decisão da contagem comum (v78); fora disso, a
         vez passa pela contagem (v54). */
      /* v120/item 138: com 7+ as decisões moram nas pílulas do
         meio da tela (decisaoMeioHtml); junto da mão ficam só
         Devolver/Trocar/Baixar dupla e, no respiro da contagem
         comum sem 7+, o "Finalizar jogada" de sempre */
      html += '<div class="acoes mao-acoes">' +
        (!ui.finalizando && view.canUndoDraw
          ? '<button class="botao pequeno secundario" ' +
            'data-action="devolver-pilha">Devolver à pilha</button>' : '') +
        (!ui.finalizando && view.canRedoKeep
          ? '<button class="botao pequeno secundario" ' +
            'data-action="trocar-escolha">Trocar a escolha</button>' : '') +
        (kind
          ? '<button class="botao pequeno" data-action="baixar-dupla">' +
            'Baixar ' + DUO_LABELS[kind] + '</button>' : '') +
        (decidindoFinalizar(view) && !podeDeclarar(view)
          ? '<button class="botao pequeno" ' +
            'data-action="finalizar-jogada">Finalizar jogada</button>'
          : '') +
        '</div>';
    }
    html += '</section>';

    /* jogadores moram no pop-up do bloco da rodada (v60), escondidos
       por padrão — a mesa ganha o espaço que o bloco ocupava */

    /* placar por rodada não aparece por padrão: o botão "Placar" do
       cabeçalho mostra e esconde.
       Apresentação: a somatória de cada jogador é um número separado e
       bem visível (bloco de totais em cima + linha Total embaixo da
       tabela), sem parênteses; quem está ganhando fica evidente com
       coroa, selo e destaque na cor dele (empate destaca os empatados).
       Nas linhas, só os pontos ganhos naquela rodada. v118/item 136:
       abre durante toda a partida (mesmo sem rodada encerrada, para
       alcançar a meta escrita e o botão de encerrar a partida). */
    if (ui.placarAberto) {
      var maiorTotal = Math.max.apply(null,
        view.players.map(function (p) { return p.total; }));
      var lideres = maiorTotal > 0 ? view.players.filter(function (p) {
        return p.total === maiorTotal;
      }) : [];
      var ehLider = function (p) {
        return lideres.some(function (l) { return l.id === p.id; });
      };
      var seloLider = lideres.length > 1 ? 'empate na frente' : 'ganhando';
      var ordenados = view.players.slice().sort(function (a, b) {
        return b.total - a.total;
      });
      html += '<div class="placar-bloco">' +
        '<section class="cartao placar-cartao"><h2>Placar por rodada</h2>' +
        metaPlacarHtml(view) +
        '<div class="placar-resumo">' + ordenados.map(function (p) {
          var lider = ehLider(p);
          return '<div class="placar-jogador' + (lider ? ' lider' : '') +
            '" style="--cor-jogador:' + playerColorInfo(p.color).hex + '">' +
            '<div class="placar-jogador-nome">' +
            '<span class="cor-bolinha mini" style="background-color:' +
            playerColorInfo(p.color).hex + '"></span>' +
            (lider ? '<span class="placar-coroa" aria-hidden="true">👑</span>' : '') +
            '<strong>' + nomeDeHtml(p) + '</strong>' +
            (lider ? '<span class="selo ganhando">' + seloLider + '</span>' : '') +
            '</div>' +
            '<div class="placar-total-numero">' + p.total +
            '<span class="placar-total-rotulo">pontos no total</span></div>' +
            '</div>';
        }).join('') + '</div>' +
        '<div class="tabela-wrap">' +
        '<table class="placar"><thead><tr><th>Rodada</th>' +
        view.players.map(function (p) {
          return '<th' + (ehLider(p) ? ' class="lider"' : '') +
            '><span class="cor-bolinha mini" style="background-color:' +
            playerColorInfo(p.color).hex + '"></span> ' +
            (ehLider(p) ? '👑 ' : '') + nomeDeHtml(p) + '</th>';
        }).join('') +
        '</tr></thead><tbody>' +
        view.history.map(function (h, hi) {
          return '<tr class="rodada-clicavel" data-action="ver-rodada" ' +
            'data-id="' + hi + '" title="Toque para rever o resumo da rodada ' +
            h.round + '"><td>' + h.round + '</td>' +
            view.players.map(function (p) {
              var sc = h.scores.filter(function (x) {
                return x.playerId === p.id;
              })[0];
              var ganho = sc ? sc.gained : 0;
              var entrada = (h.entries || []).filter(function (x) {
                return x.playerId === p.id;
              })[0];
              /* tracejado circulando o número = rodada com bônus de cor;
                 a conta aparece ao tocar na rodada */
              return '<td>' + (entrada && entryBonusMode(entrada, h)
                ? '<span class="pontos-ganhos com-bonus" ' +
                  'title="Com bônus de cor — toque na rodada para ver a conta">+' +
                  ganho + '</span>'
                : '+' + ganho) + '</td>';
            }).join('') + '</tr>';
        }).join('') + '</tbody>' +
        '<tfoot><tr class="linha-total"><td>Total</td>' +
        view.players.map(function (p) {
          return '<td class="total-numero' + (ehLider(p) ? ' lider' : '') +
            '">' + p.total + '</td>';
        }).join('') + '</tr></tfoot></table></div>' +
        (view.history.length
          ? '<p class="legenda">Cada linha é o que a pessoa ganhou naquela ' +
            'rodada; o <strong>Total</strong> é a somatória.'
          : '<p class="legenda">Nenhuma rodada encerrada ainda.') +
        (view.history.some(function (h) {
          return (h.entries || []).some(function (e) {
            return !!entryBonusMode(e, h);
          });
        }) ? ' Número com <span class="pontos-ganhos com-bonus">+0</span> ' +
          'tracejado = com bônus de cor.' : '') +
        (view.history.length
          ? ' Toque numa rodada para rever o resumo de cada jogador.' : '') +
        '</p>' +
        /* v118/item 136: encerrar a partida aqui mesmo, sem atingir a
           meta e sem outra rodada — qualquer jogador, com confirmação
           em dois toques no próprio botão */
        (view.phase === 'playing' || view.phase === 'roundEnd'
          ? '<div class="placar-encerrar">' +
            (Date.now() < ui.encerrarPartidaArmadoAte
              ? '<button class="botao alerta confirmando" ' +
                'data-action="encerrar-partida">Confirmar ' +
                'encerramento?</button>'
              : '<button class="botao alerta" ' +
                'data-action="encerrar-partida">Encerrar partida</button>') +
            '</div>'
          : '') +
        '</section></div>';
    }

    /* v56: na mesa, sem rodapé de versão e sem atalho "Como jogar" —
       durante o jogo ele mora no nome do jogo, lá em cima. Rodapé e
       atalho ficam só nas telas de antes da partida. */
    html +=
      /* o espaço da mão fixa vai no FIM da página: no meio, ele virava um
         vão vazio embaixo da mesa (celular/iPad retrato) */
      '<div class="mao-espaco" aria-hidden="true"></div>';

    $app.innerHTML = html;
    posicionarDecisao();

    /* espaço para a mão fixa não cobrir o fim da página */
    atualizarAlcaMao();
    var maoEl = $app.querySelector('.mao-fixa');
    var espacoEl = $app.querySelector('.mao-espaco');
    if (maoEl && espacoEl) espacoEl.style.height = (maoEl.offsetHeight + 8) + 'px';
    /* v85: bloco expandido acima do teto atual ajusta na hora, em
       qualquer vez — mudou a quantidade de cartas (comprou, baixou
       dupla, roubaram dele), apareceu faixa/botões ou a altura
       guardada era de outra orientação: volta para as linhas que
       têm carta, sem passar do cabeçalho e sem linha vazia. A
       descida após 8s (v60) continua valendo para o resto. */
    /* v87: animação da compra (só a própria, recém-comprada) */
    animarCompraSeRecente(view);
    animarCartaFicaSeRecente(view);
    if (ui.maoExpandida) ajustarMaoAoTeto();
    /* v60: mão expandida sem espera correndo (ex.: voltou à mesa com
       ela aberta) ganha a espera de 8s; redesenho com espera já
       correndo não reinicia — só toque/movimento/girar a tela
       reinicia. Ao zerar, só desce se estiver sobrepondo bloco. */
    if (ui.maoExpandida) agendarRecolherMao(true);
  }

  /* Meta da partida escrita onde o placar aparece (v118/item 135):
     quantos pontos tem que atingir, conforme a quantidade de
     jogadores (2→40, 3→35, 4→30). Usa a meta guardada na partida;
     sem ela (salva antiga), deriva da quantidade de jogadores.
     v122/item 140: só "Meta: N pts", sem dizer a quantidade de
     jogadores, e em cor neutra (o dourado é do ganhando). */
  function metaPlacarHtml(view) {
    var meta = view.target || TARGETS[view.players.length];
    if (!meta) return '';
    return '<p class="placar-meta">Meta: <strong>' + meta +
      ' pts</strong></p>';
  }

  function roundReasonText(reason, betWon, encerrada) {
    return reason === 'encerrada'
      ? 'Partida encerrada no placar' +
        (encerrada && encerrada.nome ? ' por ' + encerrada.nome : '') +
        ', sem atingir a meta. ' +
        (encerrada && encerrada.rodadaEmAndamento
          ? 'A rodada em andamento não pontuou; vale o placar das ' +
            'rodadas encerradas.'
          : 'Vale o placar como está, sem outra rodada.')
      : reason === 'stop'
      ? 'Encerrada na hora: cada um pontuou as próprias cartas.'
      : reason === 'ultima-chance'
        ? (betWon
          ? 'A aposta foi ganha: quem apostou somou as cartas e o ' +
            'bônus de cor dele; os outros ficaram só com o bônus de cor deles.'
          : 'A aposta foi perdida: quem apostou ficou só com o ' +
            'bônus de cor dele; os outros pontuaram as cartas.')
      : reason === 'sereias' ? 'As 4 sereias encerraram a partida na hora.'
      : 'O baralho acabou: ninguém pontuou nesta rodada.';
  }

  /* Como os pontos ganhos de uma entrada se formaram, quando a rodada
     envolveu bônus de cor (ÚLTIMA CHANCE): 'cartas-bonus' (somou as
     cartas e o bônus) ou 'so-bonus' (ficou só com o bônus). Sem bônus
     na conta, null — e aí nenhum tracejado aparece. */
  function entryBonusMode(e, ctx) {
    if (!e) return null;
    if (ctx && ctx.reason === 'ultima-chance') {
      var apostou = e.playerId === ctx.bettorId;
      if (apostou) return ctx.betWon ? 'cartas-bonus' : 'so-bonus';
      return ctx.betWon ? 'so-bonus' : null;
    }
    /* entrada antiga/sem contexto: deduz pelos números guardados */
    if (e.bonus > 0 && e.gained === e.cardPoints + e.bonus &&
        e.cardPoints > 0) return 'cartas-bonus';
    if (e.bonus > 0 && e.gained === e.bonus && e.gained !== e.cardPoints) {
      return 'so-bonus';
    }
    return null;
  }

  function bonusBolinhaHtml(e) {
    if (!e.bonusColor) return '';
    return '<span class="bonus-bolinha" style="background-color:' +
      (CARD_COLOR_HEX[e.bonusColor] || '#999') + '"></span> ' +
      esc(COLOR_NAMES[e.bonusColor] || e.bonusColor);
  }

  /* A conta curta de onde vieram os pontos ganhos, quando teve bônus:
     "7 das cartas + 2 de bônus ● laranja claro = +9" ou
     "só o bônus: 2 ● laranja claro (cartas somavam 7, não contaram)". */
  function bonusDecompHtml(e, mode) {
    if (!mode) return '';
    var bolinha = bonusBolinhaHtml(e);
    var texto = mode === 'cartas-bonus'
      ? '<strong>' + e.cardPoints + '</strong> das cartas + <strong>' +
        e.bonus + '</strong> de bônus' + (bolinha ? ' ' + bolinha : '') +
        ' = <strong>+' + e.gained + '</strong>'
      : 'só o bônus: <strong>' + e.bonus + '</strong>' +
        (bolinha ? ' ' + bolinha : '') +
        (e.cardPoints > 0
          ? ' <span class="nao-contou">(cartas somavam ' + e.cardPoints +
            ', não contaram)</span>'
          : '');
    return '<p class="decomposicao-bonus">' + texto + '</p>';
  }

  /* Resumo de cada jogador numa rodada (mão/cartas, item a item, bônus,
     total ganho): o mesmo desenho do fim da rodada e da revisão no placar.
     Pontos ganhos com bônus de cor vêm circulados por um tracejado
     dourado, com a decomposição da conta logo abaixo dos itens. */
  function roundEntriesHtml(entries, ctx) {
    return entries.map(function (e) {
      var cards = (e.hand || []).concat(e.table || []);
      var mode = entryBonusMode(e, ctx);
      var ganho = mode
        ? '<span class="pontos-ganhos com-bonus" ' +
          'title="Com bônus de cor">+' + e.gained + '</span>'
        : '+' + e.gained;
      return '<div class="resultado-jogador"><div class="jogador-topo">' +
        '<span class="cor-bolinha" style="background-color:' +
        playerColorInfo(e.color).hex + '"></span>' +
        '<strong>' + nomeCorHtml(e.name, e.color) + '</strong>' +
        '<span class="pontos">' + ganho + ' · total ' + e.total + '</span></div>' +
        '<div class="mesa">' + cards.map(function (id) {
          return cardImg(id, 'mini');
        }).join('') + '</div>' +
        '<ul class="itens">' +
        (e.items || []).map(function (item) {
          return '<li>' + esc(item.label) + ': +' + item.points + '</li>';
        }).join('') +
        (mode ? '' : '<li><strong>Cartas: ' + e.cardPoints +
          ' pontos</strong></li>') +
        '</ul>' + bonusDecompHtml(e, mode) + '</div>';
    }).join('');
  }

  /* Revelação do vencedor + pódio em tela cheia (v140/item 159,
     prévia aprovada; substitui a apresentação direta do pódio das
     v115/v123): ao terminar a partida, antes do pódio, os nomes
     chegam um a um (ordem alfabética na tela, aparecendo primeiro
     o de baixo) e os pontos de todos giram rodada a rodada até o
     acumulado de cada uma, com a coroinha sobre a última letra de
     quem lidera — voando em arco quando a liderança troca. Os
     rótulos das rodadas se empurram da esquerda para a direita
     (o novo vem rápido, o antigo resiste tremendo e é empurrado);
     "Rodada final N", vermelho luminoso, vem de cima e amassa o
     rótulo anterior levantando poeira macia dos cantinhos do R e
     do número, subindo e se dispersando, letras com elasticidade
     no impacto. A rodada final gira devagar, com suspense: para
     do último para o primeiro, quem para apaga e desce, os acesos
     sobem e o vencedor termina no topo; no duelo 1º×2º cada ponto
     leva meio segundo, e o campeão só acelera depois de passar o
     2º por 1 ponto. Com 4 jogadores, o 4º desce lá para baixo,
     escurece, fica apagado durante o suspense, explode virando pó
     quando o pódio aparece, fica ~3s fora e volta em fade suave,
     apagado. Aí a cena do vencedor: fade para "🏆 Fim da partida"
     e "Parabéns, NOME!", nomes compactados em ordem de colocação
     embaixo, pódio de três níveis entrando no vão com confete e
     fanfarra, sem repetir os pontos; permanece até tocar, que
     revela o resultado detalhado atrás.
     O véu é um nó persistente fora do $app: redesenho simultâneo
     (presença, snapshot) não reinicia nem apaga a revelação no
     meio. Flicker curto de fase não repete (mid-revelação
     reapresenta completa ao voltar; já no pódio final, continua
     como estava); reconectar/entrar com a partida já encerrada
     mostra o estado final parado, sem fanfarra. Movimento
     reduzido: estado final parado direto (fanfarra continua).
     Tocar durante a revelação não fecha — só no pódio final,
     como na prévia. */
  var REVELACAO_FLICKER_MS = 3000;
  var REVELACAO_QUADRO_TETO_MS = 4000;

  function revelacaoDepois(pt, ms, fn) {
    var geracao = pt.geracao;
    pt.timers.push(setTimeout(function () {
      if (ui.podioTela === pt && pt.geracao === geracao && !pt.fechado) fn();
    }, ms));
  }
  function revelacaoLimpar(pt) {
    pt.timers.forEach(clearTimeout); pt.timers = [];
    pt.quadros.forEach(cancelAnimationFrame); pt.quadros = [];
    pt.anims.forEach(function (a) { try { a.cancel(); } catch (e) {} });
    pt.anims = [];
    if (pt.tetoTimer) clearTimeout(pt.tetoTimer);
    pt.tetoTimer = null;
  }
  function removerRevelacao() {
    var pt = ui.podioTela;
    if (pt) {
      revelacaoLimpar(pt);
      if (pt.veu && pt.veu.parentNode) pt.veu.parentNode.removeChild(pt.veu);
      pt.veu = null;
    }
    var orfao = document.getElementById('revelacao-veu');
    if (orfao && orfao.parentNode) orfao.parentNode.removeChild(orfao);
  }

  function construirRevelacao(pt, view) {
    removerRevelacao();
    var dados = pt.dados = revelacaoDados(view);
    var coresConfete = ['#e04a63', '#f2c230', '#3fa7dd', '#35b57c',
      '#a98fe0', '#f09a4a', '#ec2f8f', '#f2ecdd'];
    var confetes = '';
    for (var i = 0; i < 34; i++) {
      confetes += '<span class="podio-confete" aria-hidden="true" style="left:' +
        (2 + (i * 2.9) % 96) + '%;background:' +
        coresConfete[i % coresConfete.length] +
        ';animation-delay:' + ((i % 10) * 0.22).toFixed(2) + 's"></span>';
    }
    var inicial = function (nome) {
      var t = String(nome || '?').trim();
      return esc(t ? t.charAt(0).toUpperCase() : '?');
    };
    var lugares = dados.jogadores.filter(function (j) {
      return j.slot !== 'linha';
    }).map(function (j) {
      return '<div class="podio-lugar slot-' + j.slot + ' pos-' +
        Math.min(j.posicao, 4) + '">' +
        (j.posicao === 1
          ? '<div class="podio-coroa" aria-hidden="true">👑</div>' : '') +
        '<div class="podio-avatar" style="background-color:' +
        playerColorInfo(j.color).hex + '" aria-hidden="true">' +
        inicial(j.name) + '</div>' +
        '<div class="podio-nome">' + nomeCorHtml(j.name, j.color) +
        '</div>' +
        '<div class="podio-base">' + j.posicao + 'º</div></div>';
    }).join('');
    var linhas = dados.jogadores.map(function (j) {
      return '<div class="rev-linha" data-jogador="' + esc(j.id) + '">' +
        '<span class="rev-nome" style="color:' +
        playerColorInfo(j.color).texto + '">' + esc(j.name) + '</span>' +
        '<span class="rev-pontos"><span class="rev-numero">0</span> ' +
        '<small>pts</small></span></div>';
    }).join('');
    var veu = document.createElement('div');
    veu.id = 'revelacao-veu';
    veu.className = 'podio-veu revelacao-veu';
    veu.setAttribute('role', 'dialog');
    veu.setAttribute('aria-label', 'Fim da partida: ' +
      dados.jogadores.slice().sort(function (a, b) {
        return a.posicao - b.posicao;
      }).map(function (j) {
        return j.posicao + 'º ' + j.name + ', ' + j.total + ' pontos';
      }).join('; ') + '. Toque para ver o resultado');
    veu.innerHTML =
      '<div class="rev-palco">' +
      '<div class="rev-titulo-empurrada"><h2 class="rev-titulo"></h2></div>' +
      '<p class="rev-subtitulo"></p>' +
      '<div class="rev-podio-vao"><div class="podio rev-podio">' +
      '<div class="podio-palco">' + confetes + lugares + '</div></div></div>' +
      '<div class="rev-linhas">' + linhas + '</div>' +
      '<span class="rev-coroa" aria-hidden="true">👑</span>' +
      '</div>' +
      '<p class="podio-dica rev-dica">Toque para ver o resultado</p>';
    document.body.appendChild(veu);
    pt.veu = veu;
    pt.palco = veu.querySelector('.rev-palco');
    pt.tituloEmpurrada = veu.querySelector('.rev-titulo-empurrada');
    pt.titulo = veu.querySelector('.rev-titulo');
    pt.subtitulo = veu.querySelector('.rev-subtitulo');
    pt.podio = veu.querySelector('.rev-podio');
    pt.linhasEl = veu.querySelector('.rev-linhas');
    pt.coroa = veu.querySelector('.rev-coroa');
    pt.dica = veu.querySelector('.rev-dica');
    pt.jogadores = dados.jogadores.map(function (j) {
      var linha = veu.querySelector(
        '[data-jogador="' + j.id + '"]');
      return { dados: j, linha: linha,
        numero: linha.querySelector('.rev-numero'),
        nomeEl: linha.querySelector('.rev-nome'),
        atual: 0, explodiu: false, foraDoRanking: false };
    });
    pt.liderAtual = null;
    pt.coroaPos = null;
    veu.addEventListener('click', function () {
      /* tocar só fecha quando o vencedor já está na tela (prévia) */
      if (pt.etapa === 'final' || pt.etapa === 'parado') fecharPodioTela();
    });
  }

  /* troca de rótulo: empurrão esquerda→direita entre rodadas
     comuns, "Rodada final N" caindo de cima e amassando a
     anterior com poeira nos cantinhos, e fade suave para o
     título do vencedor — tempos e gestos da prévia aprovada.
     Devolve quanto a troca leva, para a rodada esperar. */
  function revelacaoTrocarTitulo(pt, texto, destaqueFinal, aoAssentar, modo) {
    var titulo = pt.titulo, tituloEmpurrada = pt.tituloEmpurrada;
    Array.prototype.forEach.call(
      tituloEmpurrada.querySelectorAll('.rev-titulo-antigo'),
      function (el) { el.remove(); });
    var textoAntigo = titulo.textContent;
    var antigoEraFinal = titulo.classList.contains('final-destaque');
    titulo.classList.remove('pulsando');
    titulo.style.transform = '';
    titulo.style.opacity = '';
    titulo.textContent = texto;
    titulo.classList.toggle('final-destaque', !!destaqueFinal);
    function assentar() {
      titulo.style.transform = '';
      titulo.style.opacity = '';
      if (destaqueFinal && !movimentoReduzido()) {
        titulo.classList.add('pulsando');
        revelacaoDepois(pt, 820, function () {
          titulo.classList.remove('pulsando');
        });
      }
      if (aoAssentar) aoAssentar();
    }
    if (movimentoReduzido() || !titulo.animate) { assentar(); return 0; }
    var larguraPalco = tituloEmpurrada.clientWidth || 360;
    var larguraNovo = titulo.offsetWidth;
    var inicio = -(larguraPalco / 2 + larguraNovo / 2 + 36);
    function tf(x, escalaX, rot) {
      return 'translate(calc(-50% + ' + x + 'px), -50%) scaleX(' +
        (escalaX || 1) + ') rotate(' + (rot || 0) + 'deg)';
    }
    function animar(el, quadrosChave, duracao, easing, aoFim) {
      var anim = el.animate(quadrosChave,
        { duration: duracao, easing: easing, fill: 'forwards' });
      pt.anims.push(anim);
      anim.onfinish = function () { if (aoFim) aoFim(anim); };
      return anim;
    }
    if (!textoAntigo && modo !== 'amassa') {
      /* primeiro rótulo: entra voando da esquerda e derrapa */
      titulo.style.transform = tf(inicio);
      animar(titulo, [
        { transform: tf(inicio), offset: 0 },
        { transform: tf(16, 1.03), offset: 0.78 },
        { transform: tf(0), offset: 1 }
      ], 480, 'cubic-bezier(.15,.75,.25,1)', function (anim) {
        anim.cancel(); assentar();
      });
      return 480;
    }
    var antigo = null;
    if (textoAntigo) {
      antigo = document.createElement('h2');
      antigo.className = 'rev-titulo rev-titulo-antigo' +
        (antigoEraFinal ? ' final-destaque' : '');
      antigo.setAttribute('aria-hidden', 'true');
      antigo.textContent = textoAntigo;
      antigo.style.transform = tf(0);
      tituloEmpurrada.appendChild(antigo);
    }
    if (modo === 'fade') {
      titulo.style.transform = tf(0);
      titulo.style.opacity = '0';
      if (antigo) {
        animar(antigo, [
          { transform: tf(0), opacity: 1, offset: 0 },
          { transform: tf(0), opacity: 0, offset: 1 }
        ], 550, 'ease-in-out', function (anim) {
          anim.cancel(); antigo.remove();
        });
      }
      revelacaoDepois(pt, 180, function () {
        animar(titulo, [
          { transform: tf(0), opacity: 0, offset: 0 },
          { transform: tf(0), opacity: 1, offset: 1 }
        ], 550, 'ease-in-out', function (anim) {
          anim.cancel(); assentar();
        });
      });
      return 180 + 550;
    }
    if (modo === 'amassa') {
      if (antigo) antigo.style.zIndex = '1';
      titulo.style.zIndex = '2';
      function tfY(y, escalaX, escalaY) {
        return 'translate(-50%, calc(-50% + ' + y + 'px)) scale(' +
          escalaX + ',' + escalaY + ')';
      }
      titulo.style.transform = tfY(-190, 1.04, 1.14);
      /* queda com elasticidade: estica caindo, no impacto as
         letras amassam e voltam com balanço elástico, sem sumir */
      animar(titulo, [
        { transform: tfY(-190, 1.04, 1.14), offset: 0,
          easing: 'cubic-bezier(.6,0,.9,.45)' },
        { transform: tfY(0, 1.02, 0.98), offset: 0.46,
          easing: 'cubic-bezier(.2,.7,.3,1)' },
        { transform: tfY(6, 1.16, 0.7), offset: 0.56,
          easing: 'cubic-bezier(.2,.8,.3,1)' },
        { transform: tfY(-7, 0.95, 1.1), offset: 0.7,
          easing: 'ease-in-out' },
        { transform: tfY(2, 1.05, 0.94), offset: 0.82,
          easing: 'ease-in-out' },
        { transform: tfY(-2, 0.99, 1.03), offset: 0.91,
          easing: 'ease-in-out' },
        { transform: tfY(0, 1, 1), offset: 1 }
      ], 820, 'linear', function (anim) {
        /* limpar o inline ANTES de cancelar, senão o título volta
           lá para cima e some durante a pausa da poeira (defeito
           que ele viu na prévia e foi corrigido lá) */
        titulo.style.transform = '';
        anim.cancel();
        titulo.style.zIndex = '';
        revelacaoDepois(pt, 700, assentar);
      });
      revelacaoDepois(pt, 370, function () {
        if (antigo) {
          animar(antigo, [
            { transform: tfY(0, 1, 1), opacity: 1, offset: 0 },
            { transform: tfY(10, 1.35, 0.1), opacity: 0.85, offset: 0.55 },
            { transform: tfY(13, 1.5, 0.04), opacity: 0, offset: 1 }
          ], 300, 'cubic-bezier(.3,.6,.3,1)', function (anim) {
            anim.cancel(); antigo.remove();
          });
        }
        /* poeira macia nascendo nos cantinhos do R e do número,
           subindo e se dispersando suave para cima: 65 grãos,
           ~0,9–1,34s cada (metade da quantidade e do tempo, como
           ele ajustou na prévia) */
        var larguraTexto = titulo.offsetWidth;
        var alturaTexto = titulo.offsetHeight;
        var centroX = tituloEmpurrada.clientWidth / 2;
        var centroY = tituloEmpurrada.clientHeight / 2;
        var cantosX = [centroX - larguraTexto / 2,
          centroX + larguraTexto / 2];
        var baseY = centroY + alturaTexto / 2 - 4;
        var coresPo = ['242,231,205', '232,220,195', '201,191,168',
          '214,204,182', '255,246,224'];
        for (var i = 0; i < 65; i++) {
          var lado = i % 2 === 0 ? -1 : 1;
          var grao = document.createElement('span');
          grao.className = 'rev-poeira';
          var nuvem = Math.random() < 0.35;
          var tamanho = nuvem ? 9 + Math.random() * 11
            : 2 + Math.random() * 4;
          grao.style.width = tamanho + 'px';
          grao.style.height = tamanho + 'px';
          var cantoX = lado < 0 ? cantosX[0] : cantosX[1];
          grao.style.left = (cantoX + (Math.random() - 0.5) * 12 -
            tamanho / 2) + 'px';
          grao.style.top = (baseY + (Math.random() - 0.5) * 8 -
            tamanho / 2) + 'px';
          var corPo = coresPo[i % coresPo.length];
          grao.style.background = 'radial-gradient(circle, rgba(' +
            corPo + ',0.85) 0%, rgba(' + corPo + ',0.35) 55%, rgba(' +
            corPo + ',0) 100%)';
          grao.style.zIndex = '3';
          grao.style.opacity = '0';
          tituloEmpurrada.appendChild(grao);
          var deriva = lado * (16 + Math.random() * 52);
          var subida = 48 + Math.random() * 72;
          var pico = nuvem ? 0.16 + Math.random() * 0.14
            : 0.3 + Math.random() * 0.25;
          var animPo = grao.animate([
            { transform: 'translate(0,0) scale(0.8)', opacity: 0, offset: 0 },
            { transform: 'translate(' + (deriva * 0.3) + 'px,' +
              (-subida * 0.34) + 'px) scale(1.15)',
              opacity: pico, offset: 0.28 },
            { transform: 'translate(' + (deriva * 0.68) + 'px,' +
              (-subida * 0.68) + 'px) scale(1.6)',
              opacity: pico * 0.62, offset: 0.62 },
            { transform: 'translate(' + deriva + 'px,' + (-subida) +
              'px) scale(2.2)', opacity: 0, offset: 1 }
          ], { duration: 900 + Math.random() * 435,
               delay: Math.random() * 215,
               easing: 'cubic-bezier(.12,.55,.25,1)', fill: 'forwards' });
          pt.anims.push(animPo);
          animPo.onfinish = (function (g) {
            return function () { g.remove(); };
          })(grao);
        }
      });
      return 820 + 700;
    }
    /* empurrão: o novo vem muito rápido da esquerda até encostar,
       o antigo resiste tremendo/comprimindo e então é empurrado
       para a direita, saindo de cena */
    var encosta = -((larguraNovo + antigo.offsetWidth) / 2 + 6);
    var saida = larguraPalco / 2 + antigo.offsetWidth / 2 + 44;
    titulo.style.transform = tf(inicio);
    animar(titulo, [
      { transform: tf(inicio), offset: 0 },
      { transform: tf(encosta), offset: 1 }
    ], 280, 'cubic-bezier(.55,0,.85,.35)', function () {
      animar(titulo, [
        { transform: tf(encosta), offset: 0 },
        { transform: tf(encosta + 15, 0.955), offset: 0.38 },
        { transform: tf(encosta + 5, 0.99), offset: 0.66 },
        { transform: tf(encosta + 19, 0.945), offset: 1 }
      ], 360, 'ease-in-out');
      animar(antigo, [
        { transform: tf(0), offset: 0 },
        { transform: tf(9, 0.935, -1.3), offset: 0.38 },
        { transform: tf(3, 0.985, 0.7), offset: 0.66 },
        { transform: tf(15, 0.925, -1.6), offset: 1 }
      ], 360, 'ease-in-out', function () {
        animar(titulo, [
          { transform: tf(encosta + 19, 0.945), offset: 0 },
          { transform: tf(15, 1.025), offset: 0.76 },
          { transform: tf(0), offset: 1 }
        ], 540, 'cubic-bezier(.2,.75,.25,1)', function (anim) {
          anim.cancel(); assentar();
        });
        animar(antigo, [
          { transform: tf(15, 0.925, -1.6), opacity: 1, offset: 0 },
          { transform: tf(saida * 0.55, 1, 2), opacity: 1, offset: 0.55 },
          { transform: tf(saida, 1, 4), opacity: 0, offset: 1 }
        ], 540, 'cubic-bezier(.3,.6,.3,1)', function (anim) {
          anim.cancel(); antigo.remove();
        });
      });
    });
    return 280 + 360 + 540;
  }

  /* gira o número de um jogador por trechos [ms, valor, tipo],
     parando exatamente no alvo (rodada com 0/negativo: o número
     fica ou desce, a conta é a mesma) */
  function revelacaoGirar(pt, j, trechos, aoParar) {
    var de = j.atual, inicio = null;
    var duracao = trechos[trechos.length - 1][0];
    var para = trechos[trechos.length - 1][1];
    j.linha.classList.add('girando');
    function passo(agora) {
      if (ui.podioTela !== pt || pt.fechado) return;
      if (inicio === null) inicio = agora;
      var decorrido = agora - inicio;
      j.numero.textContent =
        String(Math.round(revelacaoValorEm(trechos, de, decorrido)));
      if (decorrido < duracao) {
        pt.quadros.push(requestAnimationFrame(passo)); return;
      }
      j.atual = para;
      j.numero.textContent = String(para);
      j.linha.classList.remove('girando');
      j.linha.classList.remove('parou');
      void j.linha.offsetWidth;
      j.linha.classList.add('parou');
      if (aoParar) aoParar();
    }
    pt.quadros.push(requestAnimationFrame(passo));
  }

  function revelacaoPontoUltimaLetra(pt, j) {
    var palcoRect = pt.palco.getBoundingClientRect();
    var nomeRect = j.nomeEl.getBoundingClientRect();
    return { x: nomeRect.right - palcoRect.left - 4,
      y: nomeRect.top - palcoRect.top - 6 };
  }
  function revelacaoPorCoroa(pt, pos, escala) {
    pt.coroaPos = pos;
    pt.coroa.style.transform = 'translate(' + pos.x + 'px,' + pos.y +
      'px) translate(-50%,-50%) scale(' + (escala || 1) + ')';
  }
  function revelacaoVoarCoroa(pt, destino, duracao, aoChegar) {
    var origem = pt.coroaPos || destino;
    pt.coroa.classList.add('visivel');
    pt.coroa.classList.remove('flutuando');
    if (!pt.coroa.animate) {
      revelacaoPorCoroa(pt, destino);
      if (aoChegar) aoChegar();
      return;
    }
    var meio = { x: (origem.x + destino.x) / 2,
      y: Math.min(origem.y, destino.y) - 46 };
    function tf(p, s, rot) {
      return 'translate(' + p.x + 'px,' + p.y + 'px) ' +
        'translate(-50%,-50%) scale(' + s + ') rotate(' + rot + 'deg)';
    }
    var anim = pt.coroa.animate([
      { transform: tf(origem, 1, 0), offset: 0 },
      { transform: tf(meio, 1.25, origem.x < destino.x ? 14 : -14),
        offset: 0.55 },
      { transform: tf(destino, 1, 0), offset: 1 }
    ], { duration: duracao, easing: 'cubic-bezier(.3,.7,.3,1)',
      fill: 'forwards' });
    pt.anims.push(anim);
    anim.onfinish = function () {
      revelacaoPorCoroa(pt, destino);
      anim.cancel();
      if (aoChegar) aoChegar();
    };
  }
  function revelacaoCoroar(pt, j, aoChegar) {
    var destino = revelacaoPontoUltimaLetra(pt, j);
    if (!pt.coroaPos) { /* primeira coroa: nasce sobre a última letra */
      pt.coroa.classList.add('visivel');
      revelacaoPorCoroa(pt, destino, 0.4);
      revelacaoDepois(pt, 30, function () {
        if (pt.coroa.animate) {
          var anim = pt.coroa.animate([
            { transform: pt.coroa.style.transform },
            { transform: 'translate(' + destino.x + 'px,' + destino.y +
              'px) translate(-50%,-50%) scale(1.3)' },
            { transform: 'translate(' + destino.x + 'px,' + destino.y +
              'px) translate(-50%,-50%) scale(1)' }
          ], { duration: 450, easing: 'ease-out', fill: 'forwards' });
          pt.anims.push(anim);
          anim.onfinish = function () {
            revelacaoPorCoroa(pt, destino);
            anim.cancel();
            if (aoChegar) aoChegar();
          };
        } else {
          revelacaoPorCoroa(pt, destino);
          if (aoChegar) aoChegar();
        }
      });
      return;
    }
    revelacaoVoarCoroa(pt, destino, 800, aoChegar);
  }

  /* troca de posições com FLIP: mede, reordena no DOM e desliza
     cada linha da posição antiga para a nova, sem pular */
  function revelacaoReordenar(pt, novaOrdem, animar) {
    var atual = Array.prototype.slice.call(pt.linhasEl.children);
    if (atual.every(function (el, i) {
      return el === novaOrdem[i].linha;
    })) return;
    var antes = {};
    pt.jogadores.forEach(function (j) {
      antes[j.dados.id] = j.linha.getBoundingClientRect().top;
    });
    novaOrdem.forEach(function (j) { pt.linhasEl.appendChild(j.linha); });
    if (!animar || movimentoReduzido()) return;
    pt.jogadores.forEach(function (j) {
      if (j.explodiu) return;
      var delta = antes[j.dados.id] -
        j.linha.getBoundingClientRect().top;
      if (Math.abs(delta) < 1 || !j.linha.animate) return;
      var anim = j.linha.animate([
        { transform: 'translateY(' + delta + 'px)' },
        { transform: 'translateY(0)' }
      ], { duration: 820, easing: 'cubic-bezier(.25,.8,.3,1)' });
      pt.anims.push(anim);
      anim.onfinish = function () { anim.cancel(); };
    });
  }

  /* na rodada final: quem apagou desce para baixo dos acesos
     (apagados já em ordem de colocação); quem segue aceso sobe.
     O 4º, fora do ranking, fica abaixo de todos. Quando só o
     vencedor resta aceso, ele já está no topo. */
  function revelacaoOrdemFinal(pt) {
    return pt.jogadores.slice().sort(function (a, b) {
      var aFora = !!(a.explodiu || a.foraDoRanking);
      var bFora = !!(b.explodiu || b.foraDoRanking);
      if (aFora !== bFora) return aFora ? 1 : -1;
      var aApagado = a.linha.classList.contains('apagado');
      var bApagado = b.linha.classList.contains('apagado');
      if (aApagado !== bApagado) return aApagado ? 1 : -1;
      if (aApagado && bApagado) {
        return a.dados.posicao - b.dados.posicao;
      }
      return pt.jogadores.indexOf(a) - pt.jogadores.indexOf(b);
    });
  }

  /* 4º lugar explode virando pó no momento em que o pódio
     aparece; a linha se desfaz e colapsa, o pódio fica ~3s só
     com os três e só então ele volta em fade suave, apagado */
  function revelacaoExplodir(pt, j, aoTerminar) {
    j.explodiu = true;
    var palcoRect = pt.palco.getBoundingClientRect();
    var r = j.linha.getBoundingClientRect();
    var info = playerColorInfo(j.dados.color);
    var coresPo = [info.hex, info.texto, '#ffd9b0', '#c9c9c9', '#8a8a8a'];
    for (var i = 0; i < 85; i++) {
      var grao = document.createElement('span');
      grao.className = 'rev-poeira';
      var tamanho = 2 + Math.random() * 5;
      grao.style.width = tamanho + 'px';
      grao.style.height = tamanho + 'px';
      grao.style.left = (r.left - palcoRect.left +
        Math.random() * r.width) + 'px';
      grao.style.top = (r.top - palcoRect.top +
        Math.random() * r.height) + 'px';
      grao.style.background = coresPo[i % coresPo.length];
      pt.palco.appendChild(grao);
      if (grao.animate) {
        var dx = (Math.random() - 0.5) * 200;
        var dy = -80 + Math.random() * 130;
        var anim = grao.animate([
          { transform: 'translate(0,0) scale(1)', opacity: 1 },
          { transform: 'translate(' + dx + 'px,' + dy +
            'px) scale(0.25)', opacity: 0 }
        ], { duration: 850 + Math.random() * 450,
          easing: 'cubic-bezier(.15,.7,.3,1)', fill: 'forwards' });
        pt.anims.push(anim);
        anim.onfinish = (function (g) {
          return function () { g.remove(); };
        })(grao);
      } else {
        revelacaoDepois(pt, 900, (function (g) {
          return function () { g.remove(); };
        })(grao));
      }
    }
    j.linha.classList.add('explodindo');
    revelacaoDepois(pt, 1050, function () {
      var altura = j.linha.offsetHeight;
      j.linha.style.height = altura + 'px';
      j.linha.style.overflow = 'hidden';
      var anim = null;
      var fim = function () {
        if (anim) anim.cancel();
        j.linha.style.display = 'none';
        if (aoTerminar) aoTerminar();
      };
      if (j.linha.animate) {
        anim = j.linha.animate([
          { height: altura + 'px', paddingTop: '0.3rem',
            paddingBottom: '0.3rem' },
          { height: '0px', paddingTop: '0px', paddingBottom: '0px' }
        ], { duration: 550, easing: 'ease', fill: 'forwards' });
        pt.anims.push(anim);
        anim.onfinish = fim;
      } else { fim(); }
    });
  }

  function revelacaoReaparecer(pt, j) {
    j.explodiu = false;
    j.linha.classList.remove('explodindo');
    j.linha.classList.add('apagado');
    j.linha.style.display = '';
    j.linha.style.height = '';
    j.linha.style.paddingTop = '';
    j.linha.style.paddingBottom = '';
    j.linha.style.overflow = 'hidden';
    j.linha.style.visibility = 'hidden';
    var altura = j.linha.offsetHeight;
    j.linha.style.height = '0px';
    j.linha.style.paddingTop = '0px';
    j.linha.style.paddingBottom = '0px';
    j.linha.style.visibility = '';
    var limparInline = function () {
      j.linha.style.height = '';
      j.linha.style.paddingTop = '';
      j.linha.style.paddingBottom = '';
      j.linha.style.overflow = '';
    };
    if (j.linha.animate) {
      /* primeiro o espacinho abre embaixo (os nomes acima sobem),
         ainda invisível; depois ele surge em fade suave de ~1s,
         já apagado como os outros */
      var anim = j.linha.animate([
        { height: '0px', paddingTop: '0px', paddingBottom: '0px',
          opacity: 0, offset: 0 },
        { height: altura + 'px', paddingTop: '0.3rem',
          paddingBottom: '0.3rem', opacity: 0, offset: 0.43 },
        { height: altura + 'px', paddingTop: '0.3rem',
          paddingBottom: '0.3rem', opacity: 0.32, offset: 1 }
      ], { duration: 1750, easing: 'ease-in-out', fill: 'forwards' });
      pt.anims.push(anim);
      anim.onfinish = function () { anim.cancel(); limparInline(); };
    } else { limparInline(); }
  }

  function revelacaoRodadaComum(pt, indice, aoTerminar) {
    var esperaTitulo = revelacaoTrocarTitulo(pt,
      'Rodada ' + pt.dados.numerosRodadas[indice]);
    revelacaoDepois(pt, esperaTitulo + 200, function () {
      var restantes = pt.jogadores.length;
      pt.jogadores.forEach(function (j) {
        revelacaoGirar(pt, j,
          [[1150, j.dados.acumulados[indice], 'rapido']],
          function () {
            if (--restantes === 0) {
              var liderId = pt.dados.lideres[indice];
              if (liderId !== pt.liderAtual) {
                pt.liderAtual = liderId;
                var lider = pt.jogadores.filter(function (x) {
                  return x.dados.id === liderId;
                })[0];
                revelacaoCoroar(pt, lider, function () {
                  revelacaoDepois(pt, 650, aoTerminar);
                });
              } else {
                revelacaoDepois(pt, 850, aoTerminar);
              }
            }
          });
      });
    });
  }

  function revelacaoRodadaFinal(pt, aoTerminar) {
    var dados = pt.dados;
    var esperaTitulo = revelacaoTrocarTitulo(pt,
      'Rodada final ' + dados.numerosRodadas[dados.totalRodadas - 1],
      true, null, 'amassa');
    /* a coroa sobe e fica flutuando: ainda não tem dono */
    revelacaoDepois(pt, esperaTitulo + 60, function () {
      var palcoRect = pt.palco.getBoundingClientRect();
      var linhasRect = pt.linhasEl.getBoundingClientRect();
      revelacaoVoarCoroa(pt, {
        x: palcoRect.width / 2,
        y: linhasRect.top - palcoRect.top - 34
      }, 700, function () { pt.coroa.classList.add('flutuando'); });
    });
    revelacaoDepois(pt, esperaTitulo + 720, function () {
      var roteiro = revelacaoRoteiroFinal(dados);
      var restantes = pt.jogadores.length;
      pt.jogadores.forEach(function (j) {
        revelacaoGirar(pt, j, roteiro.trechos[j.dados.id], function () {
          var campeao = j.dados.posicao === 1;
          if (dados.quartoId === j.dados.id) {
            /* 4º lugar: desce lá para baixo, abaixo de todos, fora
               do ranking — os acesos sobem — e escurece. NÃO
               explode ainda: fica apagado lá embaixo durante o
               suspense; a explosão é quando o pódio aparece */
            j.foraDoRanking = true;
            revelacaoReordenar(pt, revelacaoOrdemFinal(pt), true);
            revelacaoDepois(pt, 950, function () {
              j.linha.classList.add('apagado');
            });
          } else {
            if (!campeao) j.linha.classList.add('apagado');
            else j.linha.classList.add('campeao');
            revelacaoReordenar(pt, revelacaoOrdemFinal(pt), true);
          }
          if (--restantes === 0) {
            revelacaoDepois(pt, 350, function () {
              if (dados.campeoes.length === 1) {
                var vencedor = pt.jogadores.filter(function (x) {
                  return x.dados.id === dados.campeoes[0];
                })[0];
                pt.liderAtual = vencedor.dados.id;
                revelacaoCoroar(pt, vencedor, function () {
                  revelacaoDepois(pt, 900, aoTerminar);
                });
              } else {
                /* empate no topo: a coroa fica flutuando, sem dono */
                revelacaoDepois(pt, 900, aoTerminar);
              }
            });
          }
        });
      });
    });
  }

  function revelacaoMostrarVencedor(pt, comExplosao) {
    var dados = pt.dados;
    var esperaTitulo = revelacaoTrocarTitulo(pt, '🏆 Fim da partida',
      false, null, 'fade');
    revelacaoDepois(pt, esperaTitulo + 120, function () {
      if (dados.campeoes.length === 1) {
        var vencedor = dados.jogadores.filter(function (j) {
          return j.id === dados.campeoes[0];
        })[0];
        pt.subtitulo.innerHTML = 'Parabéns, ' +
          nomeCorHtml(vencedor.name, vencedor.color) + '!';
      } else {
        pt.subtitulo.textContent = 'Empate no topo!';
      }
      pt.subtitulo.classList.add('visivel');
      /* nomes (já em ordem de colocação, vencedor no topo) descem
         e compactam, título sobe, pódio entra no vão sem repetir
         pontos; a coroa das linhas some, a do pódio já está lá */
      pt.coroa.classList.remove('visivel', 'flutuando');
      pt.palco.classList.add('final');
      pt.etapa = 'final';
      pt.podio.classList.remove('animando');
      void pt.podio.offsetWidth;
      revelacaoDepois(pt, 200, function () {
        pt.podio.classList.add('animando');
        if (pt.fanfarraPendente) {
          pt.fanfarraPendente = false;
          playVictoryFanfare();
        }
        /* o 4º explode virando pó no momento em que o pódio
           aparece; fica ~3s fora e volta em fade suave, apagado */
        if (comExplosao && dados.quartoId) {
          var quarto = pt.jogadores.filter(function (j) {
            return j.dados.id === dados.quartoId;
          })[0];
          revelacaoExplodir(pt, quarto, function () {
            revelacaoDepois(pt, 3000, function () {
              revelacaoReaparecer(pt, quarto);
            });
          });
        }
      });
      pt.dica.classList.add('visivel');
    });
  }

  /* estado final parado: reconectar/entrar já encerrado e
     movimento reduzido — pódio no vão, nomes em ordem de
     colocação embaixo (4º apagado embaixo, sem explosão) */
  function revelacaoEstadoFinal(pt) {
    var dados = pt.dados;
    pt.titulo.textContent = '🏆 Fim da partida';
    if (dados.campeoes.length === 1) {
      var vencedor = dados.jogadores.filter(function (j) {
        return j.id === dados.campeoes[0];
      })[0];
      pt.subtitulo.innerHTML = 'Parabéns, ' +
        nomeCorHtml(vencedor.name, vencedor.color) + '!';
    } else {
      pt.subtitulo.textContent = 'Empate no topo!';
    }
    pt.subtitulo.classList.add('visivel');
    pt.jogadores.forEach(function (j) {
      j.linha.classList.add('entrando');
      j.atual = j.dados.total;
      j.numero.textContent = String(j.atual);
      if (j.dados.posicao === 1) j.linha.classList.add('campeao');
      else j.linha.classList.add('apagado');
    });
    revelacaoReordenar(pt, pt.jogadores.slice().sort(function (a, b) {
      return a.dados.posicao - b.dados.posicao;
    }), false);
    pt.palco.classList.add('final');
    pt.dica.classList.add('visivel');
    pt.etapa = 'parado';
    if (pt.fanfarraPendente) {
      pt.fanfarraPendente = false;
      playVictoryFanfare();
    }
  }

  function apresentarRevelacao(pt) {
    pt.etapa = 'revelando';
    /* todos chegam um de cada vez, pontos em 0: primeiro o de
       baixo, depois o do meio, depois o de cima */
    pt.jogadores.slice().reverse().forEach(function (j, i) {
      revelacaoDepois(pt, 350 + i * 420, function () {
        j.linha.classList.add('entrando');
      });
    });
    var comeco = 350 + pt.jogadores.length * 420 + 450;
    revelacaoDepois(pt, comeco, function () {
      var indice = 0;
      (function proxima() {
        if (indice < pt.dados.totalRodadas - 1) {
          revelacaoRodadaComum(pt, indice++, proxima);
        } else {
          revelacaoRodadaFinal(pt, function () {
            revelacaoMostrarVencedor(pt, true);
          });
        }
      })();
    });
  }

  /* a apresentação só começa no primeiro quadro realmente
     pintado (rAF duplo, teto de 4s) — aparelho ocupado não come
     o começo, como nas pílulas (v121) */
  function agendarApresentacaoRevelacao(pt) {
    if (pt.etapa !== 'aguardando' || pt.quadroAgendado) return;
    pt.quadroAgendado = true;
    var geracao = pt.geracao;
    var comecar = function () {
      if (ui.podioTela !== pt || pt.geracao !== geracao ||
          pt.fechado || pt.etapa !== 'aguardando') return;
      if (document.hidden) {
        pt.quadroAgendado = false; /* voltar reagenda no redesenho */
        return;
      }
      pt.quadroAgendado = false;
      if (pt.tetoTimer) clearTimeout(pt.tetoTimer);
      pt.tetoTimer = null;
      apresentarRevelacao(pt);
    };
    if (window.requestAnimationFrame) {
      window.requestAnimationFrame(function () {
        window.requestAnimationFrame(comecar);
      });
    }
    pt.tetoTimer = setTimeout(comecar, REVELACAO_QUADRO_TETO_MS);
  }

  function novoPodioTela(view, chave, anunciarAgora) {
    var pt = ui.podioTela = {
      key: chave, fechado: false, saiuEm: 0, geracao: 0,
      etapa: 'aguardando', quadroAgendado: false,
      fanfarraPendente: anunciarAgora,
      timers: [], quadros: [], anims: [], tetoTimer: null
    };
    construirRevelacao(pt, view);
    if (anunciarAgora && !movimentoReduzido()) {
      agendarApresentacaoRevelacao(pt);
    } else {
      /* reconectar já encerrado ou movimento reduzido: parado */
      revelacaoEstadoFinal(pt);
    }
    return pt;
  }

  /* saiu da tela do fim de partida (flicker de fase, sala, tela
     inicial): o véu some e os relógios param; ao voltar para o
     mesmo fim, mid-revelação reapresenta completa e pódio final
     continua como estava (atualizarPodioTela) */
  function marcarPodioForaDeTela() {
    var pt = ui.podioTela;
    if (pt && !pt.saiuEm) {
      pt.saiuEm = Date.now();
      revelacaoLimpar(pt);
      if (pt.veu) pt.veu.style.display = 'none';
    }
  }
  function atualizarPodioTela(view) {
    if (view.phase !== 'matchEnd') {
      marcarPodioForaDeTela();
      return;
    }
    var chave = chaveFimRodada(view);
    var anunciarAgora = ui.podioAnimado === chave;
    if (anunciarAgora) ui.podioAnimado = null;
    var pt = ui.podioTela;
    if (!pt || pt.key !== chave) {
      novoPodioTela(view, chave, anunciarAgora);
      return;
    }
    if (anunciarAgora) {
      /* fim de partida reaplicado depois de ausência longa
         (desfez e refez): apresenta completo de novo */
      pt.geracao++;
      pt.fechado = false;
      pt.saiuEm = 0;
      pt.fanfarraPendente = true;
      construirRevelacao(pt, view);
      pt.etapa = 'aguardando';
      if (movimentoReduzido()) revelacaoEstadoFinal(pt);
      else agendarApresentacaoRevelacao(pt);
      return;
    }
    if (pt.saiuEm) {
      var ausencia = Date.now() - pt.saiuEm;
      var etapaAntes = pt.etapa;
      pt.saiuEm = 0;
      if (etapaAntes === 'revelando' || etapaAntes === 'aguardando') {
        /* empate/snapshot no meio da revelação: reapresenta
           completa, com fanfarra */
        pt.geracao++;
        pt.fechado = false;
        pt.fanfarraPendente = true;
        construirRevelacao(pt, view);
        pt.etapa = 'aguardando';
        if (movimentoReduzido()) revelacaoEstadoFinal(pt);
        else agendarApresentacaoRevelacao(pt);
      } else if (ausencia >= REVELACAO_FLICKER_MS && !pt.fechado) {
        /* ausência longa e voltou encerrado: estado final parado */
        pt.geracao++;
        construirRevelacao(pt, view);
        revelacaoEstadoFinal(pt);
      } else if (!pt.fechado && pt.veu) {
        /* flicker curto: fica como estava, aberto no pódio final */
        pt.veu.style.display = '';
      }
      /* fechado continua fechado no flicker curto */
    }
    /* aguardando quadro e a aba voltou: agenda a apresentação */
    if (pt.etapa === 'aguardando' && !pt.fechado) {
      agendarApresentacaoRevelacao(pt);
    }
  }
  function fecharPodioTela() {
    var pt = ui.podioTela;
    if (!pt || pt.fechado) return;
    pt.fechado = true;
    pt.geracao++;
    revelacaoLimpar(pt);
    if (pt.veu && pt.veu.parentNode) pt.veu.parentNode.removeChild(pt.veu);
    pt.veu = null;
  }
  function roundResultHtml(view) {
    var r = view.roundResult;
    if (!r) return '';
    var fimPartida = view.phase === 'matchEnd';
    var title = fimPartida
      ? (view.tie ? 'Empate!'
          : nomeIdHtml(view, view.winnerId) + ' venceu a partida!')
      : 'Fim da rodada ' + view.round;
    var controls = view.phase === 'roundEnd'
      ? '<button class="botao grande" data-action="proxima-rodada">Próxima rodada</button>'
      : '<button class="botao grande" data-action="nova-partida">Nova partida</button>';
    /* v123/item 141: o pódio saiu daqui e ocupa a tela no meio,
       com o fundo embaçado (véu da revelação); atrás dele fica o
       resultado detalhado e o botão, revelados ao tocar na tela
       (placar por rodada continua no botão Placar do cabeçalho) */
    return '<section class="cartao destaque resultado-cartao">' +
      '<h2>' + title + '</h2>' +
      '<p class="legenda">' + roundReasonText(r.reason, r.betWon,
        r.reason === 'encerrada'
          ? { nome: nomeIdHtml(view, r.endedById),
              rodadaEmAndamento: !!r.rodadaEmAndamento }
          : null) + '</p>' +
      metaPlacarHtml(view) +
      roundEntriesHtml(r.entries, r) + controls + '</section>';
  }

  /* Rever uma rodada passada pelo placar: resumo completo se foi guardado
     (v24 em diante); rodada antiga sem resumo mostra o que houver. */
  function openRoundSummary(index) {
    var view = ui.view;
    if (!view || !view.history || !view.history[index]) return;
    var h = view.history[index];
    var corpo;
    if (Array.isArray(h.entries) && h.entries.length) {
      corpo = '<p class="legenda">' +
        roundReasonText(h.reason, h.betWon) + '</p>' +
        roundEntriesHtml(h.entries, h);
    } else {
      corpo = '<p class="legenda">Esta rodada é de uma versão anterior e ' +
        'o resumo detalhado não foi guardado. O que ficou:</p>' +
        '<ul class="itens">' + (h.scores || []).map(function (s) {
          var dono = view.players.filter(function (x) {
            return x.id === s.playerId;
          })[0];
          return '<li><strong>' +
            nomeCorHtml(s.name, dono && dono.color) +
            '</strong>: +' + s.gained +
            ' · total ' + s.total + '</li>';
        }).join('') + '</ul>';
    }
    openModal('<h2>Rodada ' + h.round + '</h2>' +
      metaPlacarHtml(view) + corpo +
      '<button class="botao" data-action="fechar-modal">Fechar</button>');
  }

  /* Resumo dos pontos atuais (v36/v37): tocar nos pontos da barra da
     mão ("2 pts ⓘ") abre um balãozinho compacto
     ancorado logo acima da barra da mão, perto de onde ele tocou — não
     um modal lá no topo da página. Não cobre cartas nem botões da mão,
     fecha tocando fora, tocando de novo nos pontos, no × ou com Esc, e
     acompanha os pontos se eles mudarem com ele aberto (o renderGame
     redesenha o balão junto). Na vez dele ou fora dela. */
  function pontosBalaoHtml(view) {
    if (!ui.pontosAberto || view.yourPoints <= 0) return '';
    var faltam = Math.max(0, 7 - view.yourPoints);
    var corpo = view.yourBreakdown.length
      ? '<ul class="pontos-balao-itens">' + view.yourBreakdown.map(
          function (item) {
            return '<li>' + esc(item.label) + ': <strong>+' + item.points +
              '</strong></li>';
          }).join('') + '</ul>'
      : '<p class="pontos-balao-vazio">Nenhum ponto ainda.</p>';
    return '<div class="pontos-balao" role="dialog" ' +
      'aria-label="De onde vêm seus pontos">' +
      '<div class="pontos-balao-topo"><strong>Seus pontos: ' +
      view.yourPoints + '</strong>' +
      '<button class="pontos-balao-fechar" data-action="fechar-pontos" ' +
      'aria-label="Fechar o resumo dos pontos">×</button></div>' +
      corpo +
      (view.phase === 'playing'
        ? '<p class="pontos-balao-faltam">' + (faltam
            ? 'Faltam <strong>' + faltam + '</strong> para encerrar.'
            : 'Já pode encerrar a rodada.') + '</p>'
        : '') +
      '</div>';
  }

  /* O que a carta faz / vale, numa linha curta (carta ampliada). */
  function cardActionText(id) {
    switch (cardType(id)) {
      case 'caranguejo':
        return 'Caranguejo — dupla: escolha um descarte, consulte só ele ' +
          'e pegue qualquer carta, sem mostrar aos outros.';
      case 'barco':
        return 'Barco — dupla: jogue outra vez.';
      case 'peixe':
        return 'Peixe — dupla: compre 1 carta do baralho.';
      case 'tubarao':
        return 'Tubarão — com um nadador: roube de um oponente, ele embaralha ' +
          'a mão e você pega uma carta pela posição.';
      case 'nadador':
        return 'Nadador — com um tubarão: roube de um oponente, ele embaralha ' +
          'a mão e você pega uma carta pela posição.';
      case 'concha':
        return 'Concha — coleção: 2 valem 2, 3 valem 4, 4 valem 6, 5 valem 8, 6 valem 10 pontos.';
      case 'polvo':
        return 'Polvo — coleção: 2 valem 3, 3 valem 6, 4 valem 9, 5 valem 12 pontos.';
      case 'pinguim':
        return 'Pinguim — coleção: 1 vale 1, 2 valem 3, 3 valem 5 pontos.';
      case 'marinheiro':
        return 'Marinheiro — coleção: 2 marinheiros valem 5 pontos.';
      case 'farol':
        return 'Farol — +1 ponto por barco que você tiver.';
      case 'cardume':
        return 'Cardume — +1 ponto por peixe que você tiver.';
      case 'colonia-pinguins':
        return 'Colônia de pinguins — +2 pontos por pinguim que você tiver.';
      case 'capitao':
        return 'Capitão — +3 pontos por marinheiro que você tiver.';
      case 'sereia':
        return 'Sereia — 1 ponto por carta da sua cor mais numerosa. ' +
          'Juntar as 4 sereias vence a partida na hora.';
      default:
        return cardLabel(id) + '.';
    }
  }

  /* Segurar numa carta da mão/comprada/baixada: ampliada no meio da tela. */
  function openCardZoom(cardId) {
    openModal('<div class="carta-ampliada" data-action="fechar-modal">' +
      cardImg(cardId, 'ampliada-carta') +
      '<p class="carta-ampliada-nome">' + esc(cardLabel(cardId)) + '</p>' +
      '<p class="carta-ampliada-acao">' + esc(cardActionText(cardId)) + '</p>' +
      '</div>');
  }

  /* Segurar numa pilha (v49): fora do caranguejo, só a carta do topo
     ampliada, com nome e ação — não é permitido olhar as pilhas de
     descarte. No efeito dos caranguejos, TOCAR numa pilha (v112;
     segurar continua valendo) já a escolhe e abre de imediato o
     painel com TODAS as cartas dela juntas (sem passo "Consultar
     esta pilha"); a outra pilha fica bloqueada, só com o topo
     visível. No painel, tocar numa carta — ou arrastar ela até a
     mão, soltando na posição indicada (v112) — forma a contagem de
     3 segundos: tocar fora cancela a seleção e o painel continua
     aberto para escolher outra; soltar o arrasto fora da mão não
     toma a carta e o painel continua; sem toque, ao zerar a carta
     vai para a mão (secreta, resto na mesma ordem) e a vez passa —
     com 7+ entra a espera de decisão STOP/ÚLTIMA CHANCE e com
     outra dupla baixável sem 7+ a vez espera a decisão dele. A
     seleção é só nesta tela: nada é replicado antes de zerar. */
  function pararCrabSel() {
    if (!ui.crabSel) return;
    clearTimeout(ui.crabSel.timer);
    clearInterval(ui.crabSel.tick);
    ui.crabSel = null;
  }
  function selecionarCrab(pile, cardId, pos) {
    /* escolheu a carta: lembretes encerrados para esta ação */
    encerrarLegendaCaranguejo();
    pararCrabSel();
    var sel = { pile: pile, cardId: cardId, pos: pos == null ? null : pos,
      endsAt: Date.now() + 3000, timer: null, tick: null };
    ui.crabSel = sel;
    sel.tick = setInterval(function () {
      var resta = Math.max(0, sel.endsAt - Date.now());
      var num = document.getElementById('crab-numero');
      if (num) num.textContent = String(Math.ceil(resta / 1000));
      var barra = document.getElementById('crab-barra');
      if (barra) barra.style.width = (resta / 30) + '%';
    }, 100);
    sel.timer = setTimeout(function () {
      if (ui.crabSel !== sel) return;
      pararCrabSel();
      var view = ui.view;
      if (!view || view.phase !== 'playing' ||
          view.currentId !== view.youId || !view.pendingEffect ||
          view.pendingEffect.kind !== 'crab' ||
          view.discards[sel.pile].indexOf(sel.cardId) === -1) {
        closeModal();
        render();
        return;
      }
      closeModal();
      /* v112: arrastou a carta do painel até a mão — ela entra na
         posição indicada pelo arrasto (reorderHand de sempre, como
         na comprada tracejada); tocando, entra no fim da mão */
      var ordemAntesCrab = view.yourHand.slice();
      doAction({ type: 'crabPick', pile: sel.pile, cardId: sel.cardId });
      var v = ui.view;
      if (sel.pos != null && v && v.phase === 'playing' &&
          v.yourHand.indexOf(sel.cardId) !== -1 &&
          sel.pos < ordemAntesCrab.length) {
        var ordemCrab = ordemAntesCrab.slice();
        ordemCrab.splice(Math.max(0, sel.pos), 0, sel.cardId);
        if (ordemCrab.join(',') !== v.yourHand.join(',')) {
          doAction({ type: 'reorderHand', order: ordemCrab });
          v = ui.view;
        }
      }
      if (v && v.phase === 'playing' && v.currentId === v.youId &&
          v.turnPhase === 'action' && !v.pendingEffect &&
          !escolhaReal(v)) {
        doAction({ type: 'endTurn' });
      }
    }, 3000);
    openPileZoom(pile);
  }
  function openPileZoom(pile, cardId) {
    var view = ui.view;
    if (!view) return;
    var cards = view.discards[pile];
    if (!cards.length) return;
    var top = cards[cards.length - 1];
    var crabMine = view.currentId === view.youId && view.pendingEffect &&
      view.pendingEffect.kind === 'crab' && view.phase === 'playing';
    if (crabMine && ui.crabPile == null) ui.crabPile = pile;
    if (crabMine && ui.crabPile === pile) {
      /* abriu o painel: é ação dele — legenda some e a espera
         reinicia (se ficar parado olhando, lembra de novo) */
      if (!ui.crabSel) acaoLegendaCaranguejo();
      var sel = ui.crabSel && ui.crabSel.pile === pile ? ui.crabSel : null;
      var grade = cards.slice().reverse().map(function (id, idx) {
        return '<button class="carta-botao crab-carta' +
          (sel && sel.cardId === id ? ' selecionada' : '') +
          '" data-action="crab-escolher" data-pile="' + pile +
          '" data-id="' + id + '" data-drag="caranguejo" ' +
          'data-drag-ok="1" aria-label="' + esc(cardLabel(id)) +
          (idx === 0 ? ' (topo)' : '') + '">' +
          cardImg(id, 'mini-carta') +
          (idx === 0 ? '<span class="crab-topo">topo</span>' : '') +
          '</button>';
      }).join('');
      var contagem = sel
        ? '<div class="crab-contagem" role="alert" aria-live="polite">' +
          '<span class="finalizando-numero" id="crab-numero">' +
          Math.ceil(Math.max(0, sel.endsAt - Date.now()) / 1000) +
          '</span><span class="finalizando-texto">Pegando esta carta…<br>' +
          'toque fora para cancelar</span>' +
          '<span class="finalizando-trilho"><span class="finalizando-barra" ' +
          'id="crab-barra" style="width:' +
          (Math.max(0, sel.endsAt - Date.now()) / 30) +
          '%"></span></span></div>'
        : '';
      openModal('<div class="crab-painel" data-action="crab-cancelar">' +
        '<h2>🦀 Pilha ' + (pile + 1) + ' · ' + cards.length +
        (cards.length === 1 ? ' carta' : ' cartas') + '</h2>' +
        contagem +
        '<div class="crab-grade">' + grade + '</div>' +
        '</div>', false, true);
      return;
    }
    var acao = crabMine
      ? '<p class="legenda">Você já escolheu a pilha ' +
        (ui.crabPile + 1) + '.</p>'
      : '';
    openModal('<div class="carta-ampliada" data-action="fechar-modal">' +
      cardImg(top, 'ampliada-carta') +
      '<p class="carta-ampliada-nome">' + esc(cardLabel(top)) + '</p>' +
      '<p class="carta-ampliada-acao">' + esc(cardActionText(top)) + '</p>' +
      acao +
      '</div>');
  }

  /* Como jogar em duas abas (v41): "Regras do jogo" e "Como mexer na
     tela". A mesa não explica mais os gestos; eles moram aqui, com
     desenhos (miniaturas das cartas oficiais, verso do barquinho,
     setas de arrasto e marcas de toque) para ficar evidente como cada
     ação acontece e como a pessoa deve fazer. */
  function telaSetaHtml() {
    return '<span class="tela-seta" aria-hidden="true">' +
      '<svg viewBox="0 0 44 20" focusable="false">' +
      '<path d="M2 10 H36 M28 3 L37 10 L28 17" fill="none" ' +
      'stroke="currentColor" stroke-width="3.4" stroke-linecap="round" ' +
      'stroke-linejoin="round"></path></svg></span>';
  }
  function telaArrastoHtml() {
    return '<span class="tela-seta tela-arrasto" aria-hidden="true">' +
      '<svg viewBox="0 0 52 30" focusable="false">' +
      '<path d="M4 24 Q 26 2 44 14 M37 8 L45 15 L36 19" fill="none" ' +
      'stroke="currentColor" stroke-width="3.2" stroke-linecap="round" ' +
      'stroke-linejoin="round" stroke-dasharray="1 6"></path></svg></span>';
  }
  function telaToqueHtml() {
    return '<span class="tela-toque" aria-hidden="true">' +
      '<svg viewBox="0 0 40 40" focusable="false">' +
      '<circle cx="20" cy="20" r="16" fill="none" stroke="currentColor" ' +
      'stroke-width="2.4" opacity="0.45"></circle>' +
      '<circle cx="20" cy="20" r="10" fill="none" stroke="currentColor" ' +
      'stroke-width="2.4" opacity="0.75"></circle>' +
      '<circle cx="20" cy="20" r="4.4" fill="currentColor"></circle>' +
      '</svg></span>';
  }
  function telaPassoHtml(desenho, titulo, texto) {
    return '<div class="tela-passo"><div class="tela-desenho" ' +
      'aria-hidden="true">' + desenho + '</div>' +
      '<div class="tela-texto"><h3>' + titulo + '</h3><p>' + texto +
      '</p></div></div>';
  }
  function regrasJogoHtml() {
    return '<p><strong>Objetivo:</strong> ser o primeiro a atingir a meta ' +
      '(40 pontos com 2 jogadores, 35 com 3, 30 com 4) ao fim de uma ' +
      'rodada. Juntar as <strong>4 sereias</strong> vence a partida na ' +
      'hora.</p>' +
      '<p><strong>No fim da partida</strong>, os pontos de todos giram ' +
      'rodada a rodada até o acumulado de cada uma, com a coroinha em ' +
      'quem lidera; na rodada final o suspense para do último para o ' +
      'primeiro, e aí aparece o pódio. Toque na tela para ver o ' +
      'resultado detalhado.</p>' +
      '<p><strong>Na sua vez:</strong> pegue a carta de cima de um dos ' +
      'dois descartes <em>ou</em> compre 2 do baralho, fique com 1 e ' +
      'descarte a outra numa pilha — se uma pilha estiver vazia, o ' +
      'descarte vai para ela. Depois, se quiser, baixe duplas para usar ' +
      'o efeito e, com 7+ pontos, declare o fim da rodada.</p>' +
      '<p><strong>As pilhas de descarte não podem ser olhadas:</strong> ' +
      'só a carta do topo é visível. A única exceção é a dupla de ' +
      'caranguejos: toque numa pilha e ela abre inteira só para ' +
      'você, sem embaralhar; pegue qualquer carta, sem mostrar aos ' +
      'outros — o resto volta na mesma ordem e a outra pilha ' +
      'continua fechada.</p>' +
      '<p><strong>Duplas</strong> valem 1 ponto cada, baixadas ou não: ' +
      'caranguejos consultam um descarte (acima); barcos dão outra vez ' +
      'na hora; peixes compram 1 carta; tubarão + nadador rouba uma ' +
      'carta de outro jogador pela posição (veja “Como mexer na tela”). ' +
      'Baixar a dupla é opcional — vale o ponto de qualquer jeito — e, ' +
      'ao baixar, o efeito acontece na hora.</p>' +
      '<p><strong>Pontos:</strong> coleções de conchas, polvos, pinguins ' +
      'e marinheiros; farol, cardume, colônia de pinguins e capitão ' +
      'multiplicam; cada sereia vale 1 ponto por carta da sua cor mais ' +
      'numerosa (cor diferente para cada sereia; a sereia é branca ' +
      'e o branco conta como cor).</p>' +
      '<p><strong>Encerrar:</strong> com 7+ pontos, toque em ' +
      '<strong>Encerrar a rodada</strong> (o STOP do jogo físico: a ' +
      'rodada termina na hora e todos pontuam as próprias cartas) ou ' +
      'em <strong>Mais uma vez de cada</strong> (a ÚLTIMA CHANCE: ' +
      'aparece um aviso rápido de quem decidiu, que some sozinho, ' +
      'e fica só a borda em volta da tela; ' +
      'cada outro joga uma última vez e ' +
      'a sua mão fica protegida, ninguém rouba de você; ' +
      'se ninguém passar você — empate também ganha — você soma as ' +
      'cartas e o bônus de cor, 1 ponto por carta da sua cor mais ' +
      'numerosa, e os outros ficam só com o bônus de cor deles; se ' +
      'alguém passar, você fica só com o seu bônus e os outros pontuam ' +
      'as cartas).</p>' +
      '<p>Se o baralho acabar no fim de uma vez sem ninguém encerrar, a ' +
      'rodada termina e ninguém pontua.</p>' +
      '<p><strong>Próxima rodada:</strong> continua a ordem da mesa — ' +
      'começa quem iria jogar em seguida. Encerrando na hora, é o ' +
      'jogador seguinte a quem encerrou; no <strong>mais uma vez de ' +
      'cada</strong>, é quem pediu, porque depois que todos jogam a ' +
      'última vez a vez ' +
      'voltaria para ele.</p>';
  }
  function regrasTelaHtml() {
    var mao = '<span class="tela-mao">' + cardImg(1, 'tela-carta') +
      cardImg(10, 'tela-carta') + cardImg(36, 'tela-carta') + '</span>';
    return telaPassoHtml(
        cardImg(7, 'tela-carta') + telaArrastoHtml() + mao,
        'Pegar do descarte',
        'Arraste a carta de cima de uma pilha para a sua mão, embaixo — ' +
        'basta <strong>parte dela</strong> entrar na área da mão e ' +
        'soltar — ou toque nela. Aí aparece, logo abaixo do bloco do ' +
        'baralho, uma <strong>contagem de 3 ' +
        'segundos</strong>: sem tocar em nada, a vez passa sozinha; ' +
        'tocando fora de botões, você desfaz e a carta ' +
        'volta para a pilha — tocar num botão (<strong>Usar</strong>/ ' +
        '<strong>Agora não</strong>, por exemplo) executa aquele ' +
        'botão na hora. Também dá para arrastar a carta de volta ' +
        'para a pilha, ou tocar em <strong>Devolver à pilha</strong>. ' +
        'Com dupla para baixar, aparece a faixa ' +
        '<strong>Usar</strong>/<strong>Agora não</strong> e ela ' +
        '<strong>espera a sua decisão sem prazo</strong> — a borda ' +
        'dela pulsa uma vez aos 10 segundos, de novo aos 30 e de ' +
        'novo a 1 minuto, depois para. Enquanto a ação estiver ' +
        'pendente, <strong>nada finaliza a vez</strong> e, mesmo ' +
        'com <strong>7+ pontos</strong>, as pílulas de decisão ' +
        '<strong>não aparecem ainda</strong>: elas só sobem no ' +
        '<strong>meio da tela</strong> depois que você resolver a ' +
        'ação (veja “Encerrar a rodada”). Sem dupla pendente e ' +
        'com 7+, não há contagem: as pílulas aparecem direto. ' +
        'Fora desse momento, ' +
        'não há botão de finalizar: a vez passa pela contagem.') +
      telaPassoHtml(
        '<span class="tela-compra-mesa">' +
        '<span class="tela-compra-mesa-fileira">' +
        versoCartaHtml('tela-verso') + cardImg(7, 'tela-carta') +
        cardImg(10, 'tela-carta') + '</span>' +
        '<span class="tela-compra-mesa-compradas">' +
        '<span class="tela-vazia tela-inclinada-esq"></span>' +
        cardImg(41, 'tela-carta tela-inclinada-dir') +
        '</span></span>',
        'Comprar do monte',
        'Toque no baralho (o barquinho) — ele afunda de leve ao ' +
        'tocar, igual a qualquer carta: as 2 cartas saem de cima do ' +
        'baralho e descem para a frente das outras cartas, uma ao ' +
        'lado da outra e ligeiramente inclinadas, com a pontinha ' +
        'por cima do baralho e das pilhas, sem bloco em ' +
        'volta. <strong>Durante a descida elas ainda não ' +
        'aparecem nem dá para tocar nelas</strong> — primeiro o ' +
        'efeito, depois as cartas aparecem já no lugar para você ' +
        'decidir. Elas ficam ali até você decidir, e puxar a sua ' +
        'mão para cima cobre as duas sem elas voltarem ao baralho. ' +
        '<strong>Arraste uma delas direto para uma pilha</strong> e ' +
        'pronto: a outra entra na sua mão sozinha, sem precisar ' +
        'escolher antes — ou toque numa pilha e depois na carta que ' +
        'quer descartar nela. Também dá para tocar na ' +
        'que fica com você (ou arrastar ela para a mão, soltando em ' +
        'qualquer ponto do bloco, inclusive sobre as cartas que já ' +
        'estão lá): ela já aparece ' +
        'na sua mão de forma <strong>tracejada</strong>, encaixada na ' +
        'posição onde você soltou — colocada ali, ' +
        'mas ainda não decidida de vez — e o lugar dela nas compradas ' +
        'fica <strong>vazio</strong>. Aí pegue a outra e arraste para ' +
        'uma pilha, ou toque na pilha: o tracejado sai e a carta fica ' +
        'firme na mão. Se uma pilha estiver vazia, o descarte vai ' +
        'obrigatoriamente para ela (a outra fica apagada) e o selo na ' +
        'carta diz “Arraste para a área de pilha vazia”. Para trocar ' +
        'a escolha: toque na outra carta, toque na tracejada ou no ' +
        'lugar vazio, ou — já descartada — toque na ' +
        'carta que ficou na mão ou no botão <strong>Trocar a ' +
        'escolha</strong>. <strong>Descartou, começa a contagem de 3 ' +
        'segundos</strong> e a vez passa sozinha — tocar fora de ' +
        'botões desfaz e as duas cartas voltam para você ' +
        'escolher de novo. Com dupla para baixar, a faixa ' +
        '<strong>Usar</strong>/<strong>Agora não</strong> espera a ' +
        'sua escolha <strong>sem prazo</strong> (a borda pulsa uma ' +
        'vez aos 10 segundos, aos 30 e a 1 minuto) — enquanto ela ' +
        'espera, nada finaliza a vez e, mesmo com <strong>7+ ' +
        'pontos</strong>, as pílulas de decisão só aparecem no ' +
        '<strong>meio da tela</strong> depois que você resolver a ' +
        'ação (veja “Encerrar a rodada”).') +
      telaPassoHtml(
        '<span class="tela-dupla">' + cardImg(3, 'tela-carta') +
        '<span class="tela-dupla-sobre">' + cardImg(4, 'tela-carta') +
        '</span></span><span class="tela-botoes-dupla">' +
        '<span class="tela-selo-botao">Usar</span>' +
        '<span class="tela-selo-botao tela-selo-agora">Agora não</span>' +
        '</span>',
        'Baixar uma dupla',
        'Arraste uma carta sobre o <strong>centro</strong> da outra ' +
        'na sua mão, ou toque nas ' +
        'duas — com o par selecionado aparece o botão <strong>Baixar ' +
        'dupla</strong>. Se você tiver uma dupla, aparece uma faixa ' +
        'acima da mão, com <strong>Usar</strong> e <strong>Agora ' +
        'não</strong> lado a lado: toque em Usar e o efeito acontece ' +
        'na hora (caranguejos abrem uma pilha, peixes compram 1, ' +
        'tubarão rouba, barcos já começam a outra vez). ' +
        '<strong>Usou o efeito, a jogada finaliza sozinha</strong>: ' +
        'peixes compram a carta — um aviso rapidinho acima da sua ' +
        'mão confirma, só para você —, caranguejos pegam do ' +
        'descarte e tubarão rouba; feita a ação, não fica botão de ' +
        'finalizar esperando: entra a <strong>contagem que passa a ' +
        'vez</strong> (com <strong>7+ pontos</strong>, aparecem no ' +
        'meio da tela as pílulas <strong>Encerrar a rodada</strong>, ' +
        '<strong>Mais uma vez de cada</strong> e <strong>Continuar a ' +
        'rodada</strong>). Se sobrar <strong>outra dupla</strong> ' +
        'para baixar, a faixa volta a esperar a sua decisão sem ' +
        'prazo — e as pílulas só aparecem depois que você resolver ' +
        'essa ação também. ' +
        '“Agora não” dispensa o aviso e também entra na contagem ' +
        '(com 7+, faz as pílulas aparecerem). Na ' +
        'mão só aparecem botões que dá para usar naquele momento.') +
      telaPassoHtml(
        '<span class="tela-com-toque">' + cardImg(55, 'tela-carta') +
        telaToqueHtml() + '</span>' + telaSetaHtml() +
        cardImg(55, 'tela-carta tela-carta-grande'),
        'Ampliar uma carta',
        'Pressione e segure numa carta da pilha, da sua mão ou das ' +
        'compradas para ver ela grande, com o nome e o que a dupla ' +
        'dela faz. Na pilha, fora do caranguejo, só a carta do topo ' +
        'aparece — as de baixo ninguém olha; durante o caranguejo, ' +
        'tocar na pilha já abre as cartas dela (veja abaixo). Toque ' +
        'na tela para fechar.') +
      telaPassoHtml(
        '<span class="tela-crab">' + cardImg(24, 'tela-carta') +
        cardImg(18, 'tela-carta tela-crab-escolhida') +
        cardImg(43, 'tela-carta') + telaToqueHtml() + '</span>',
        'Caranguejos: pegar do descarte',
        'Baixou a dupla de caranguejos, uma <strong>legenda ' +
        'momentânea</strong> no topo lembra o que fazer — “Toque na ' +
        'pilha para escolher sua carta” — e volta se você ficar ' +
        'parado. <strong>Toque numa pilha</strong> (segurar também ' +
        'abre): ela já abre mostrando <strong>todas as ' +
        'cartas dela juntas</strong>, e a outra pilha fica fechada. ' +
        '<strong>Toque na carta que você quer ou arraste ela até a ' +
        'sua mão</strong>, soltando na posição onde ela deve entrar: ' +
        'forma a <strong>contagem de ' +
        '3 segundos</strong> — tocando fora, cancela e você escolhe ' +
        'outra ali mesmo; soltar o arrasto fora da mão não toma a ' +
        'carta e o painel continua aberto; sem tocar, a carta vai ' +
        'para a sua mão sem ninguém ver qual foi. Feita a ação, ' +
        '<strong>entra a ' +
        'contagem que passa a vez</strong> — sem botão de finalizar ' +
        'esperando; com <strong>7+ pontos</strong>, aparecem no meio ' +
        'da tela as pílulas <strong>Encerrar a rodada</strong>, ' +
        '<strong>Mais uma vez de cada</strong> e <strong>Continuar a ' +
        'rodada</strong> (veja “Encerrar a rodada”). Com outra dupla ' +
        'para baixar, a faixa ' +
        '<strong>Usar</strong>/<strong>Agora não</strong> espera a ' +
        'sua decisão <strong>sem prazo</strong>, e as pílulas só ' +
        'aparecem depois que você resolver essa ação.') +
      telaPassoHtml(
        '<span class="tela-pontos">7 pts ⓘ</span>' +
        telaSetaHtml() +
        '<span class="tela-balao">Dupla +1<br>Pinguins +3<br>' +
        'Sereia +3</span>',
        'Ver de onde vêm seus pontos',
        'Seus pontos aparecem numa <strong>pílula dourada ' +
        'pequenininha embaixo das cartas da sua mão</strong> — só ' +
        'quando você já tem ponto; com zero, não aparece nada. Toque ' +
        'nela: abre um balãozinho logo acima, com o resumo item a ' +
        'item dos seus pontos atuais. A ' +
        'última carta que você juntou à mão fica com um <strong>anel ' +
        'dourado</strong> em volta.') +
      telaPassoHtml(
        '<span class="tela-mao-aberta">' +
        '<span class="tela-mao-alca"></span>' +
        '<span class="tela-mao-fileiras">' +
        cardImg(7, 'tela-carta') + cardImg(15, 'tela-carta') +
        cardImg(24, 'tela-carta') + cardImg(43, 'tela-carta') +
        cardImg(50, 'tela-carta') + cardImg(52, 'tela-carta') +
        '</span>' + telaToqueHtml() + '</span>',
        'Ver todas as suas cartas',
        'As cartas da sua mão vêm primeiro e as ' +
        '<strong>duplas já deitadas ficam no final</strong>, ' +
        'menores. Com muitas cartas, a sua mão rola para o lado. ' +
        'Para ver todas de uma vez, <strong>arraste para cima</strong> a ' +
        'alçazinha no topo do bloco <strong>“Sua mão”</strong> (ela ' +
        'só aparece quando a mão tem <strong>duas linhas ou ' +
        'mais</strong> de cartas; com uma linha só, não há o que ' +
        'abrir) — ou ' +
        'qualquer <strong>área livre do bloco</strong> (fundo, ' +
        'espaços entre as cartas), desde que não comece numa carta: ' +
        'o bloco cresce acompanhando o dedo e as cartas se ' +
        '<strong>realocam em fileiras</strong> no espaço aberto. ' +
        'Ele só sobe o necessário para as <strong>linhas que têm ' +
        'carta</strong> — sem linha vazia — e no máximo até logo ' +
        'abaixo do <strong>cabeçalho do jogo</strong>, sem passar ' +
        'dele; com cartas demais para esse espaço, as fileiras ' +
        'rolam por dentro do bloco. ' +
        'Arraste para baixo para recolher de volta à fileira única — ' +
        'ou só <strong>toque na alça ou numa área livre</strong> ' +
        'para abrir e fechar. ' +
        'Para <strong>mudar uma carta de posição</strong> na sua ' +
        'mão, arraste a carta e solte onde a <strong>barrinha ' +
        'dourada</strong> mostrar o encaixe — nas bordas, nos vãos ' +
        'ou nas pontas; no centro do par, baixa a dupla. Só as ' +
        'cartas ainda na mão mexem: as <strong>baixadas não</strong>. ' +
        'Para trocar de posição na fileira recolhida, comece o ' +
        'arrasto <strong>levemente para cima ou para baixo</strong> ' +
        'para pegar a carta e aí mova para o lado; arrastar ' +
        '<strong>bem para o lado</strong> rola a fileira para ' +
        'espiar as cartas escondidas, sem trocar nada de lugar. ' +
        'Na mão aberta, arrastar para o lado pega a carta e para ' +
        'cima/baixo rola as fileiras. A ordem que você deixar é a ' +
        'que vale se ' +
        'roubarem de você por posição. ' +
        'Com a mão para cima, a mesa <strong>não muda de ' +
        'tamanho</strong>: é o bloco da mão que se sobrepõe a ela, ' +
        'até o limite das linhas com carta e do cabeçalho. Com ' +
        'muitas cartas ele pode cobrir o baralho e as pilhas — ' +
        'arraste para baixo para voltar a eles. ' +
        'Se o bloco aberto ficar <strong>por cima de outro bloco</strong> ' +
        'e você ficar <strong>8 segundos sem tocar nem mexer na ' +
        'tela</strong>, ele <strong>abaixa devagar sozinho</strong> ' +
        'só até deixar de ficar por cima — pode parar maior que o ' +
        'tamanho original. Se não estiver por cima de bloco nenhum, ' +
        'ele <strong>fica do tamanho que você deixou</strong>. Com o ' +
        'dedo encostado na tela, mesmo parado, ele não abaixa — os 8 ' +
        'segundos contam a partir de soltar o dedo. Tocar durante a ' +
        'descida interrompe.') +
      telaPassoHtml(
        '<span class="tela-roubo-tela"><span class="tela-versos">' +
        '<span class="tela-verso-num">' + versoCartaHtml('tela-verso') +
        '<b>1</b></span>' +
        '<span class="tela-verso-num tela-verso-tocado">' +
        versoCartaHtml('tela-verso') + '<b>2</b>' + telaToqueHtml() +
        '</span>' +
        '<span class="tela-verso-num">' + versoCartaHtml('tela-verso') +
        '<b>3</b></span></span></span>',
        'Roubar com tubarão + nadador',
        'Escolha o oponente vendo quantas cartas cada um tem (quem ' +
        'pediu mais uma vez de cada está protegido e não entra na ' +
        'lista). ' +
        'Com <strong>um oponente só</strong> — partida de 2, ou os ' +
        'outros protegidos/sem cartas — não há escolha: vai ' +
        '<strong>direto para ele embaralhar</strong>. ' +
        'Se <strong>não houver ninguém para roubar</strong> (na sua ' +
        'última vez do mais uma vez de cada, por exemplo, o único ' +
        'outro pode ser quem pediu, protegido), a faixa avisa o ' +
        'motivo em vez de oferecer o <strong>Usar</strong> — a ' +
        'rodada não encerra atrás de uma ação que não aconteceu. ' +
        'Ele recebe o aviso <strong>com som e vibração</strong> e ' +
        'embaralha <strong>na própria mão</strong>, sem tela ' +
        'separada: arrastando as cartas de posição, tocando em duas ' +
        'cartas para trocar ou no botão <strong>🔀 Embaralhar</strong> ' +
        'no bloco da mão dele — e confirma em ' +
        '“Pronto, pode pegar”. Aí as cartas dele aparecem viradas ' +
        '<strong>ocupando a tela toda</strong>, bem grandes, com o ' +
        'número da posição pequeno embaixo de cada uma, nas ' +
        'posições exatas que ele deixou — a mesa some ' +
        'nesse momento, é só escolher: toque numa posição e você ' +
        'pega aquela carta de verdade. Escolhido o oponente, não dá ' +
        'para cancelar o roubo. Ao pegar, um aviso só seu mostra ' +
        'qual carta você adquiriu (some sozinho em alguns segundos ' +
        'ou tocando nele); se roubarem de você, um aviso só seu ' +
        'mostra qual carta foi tirada e por quem — os outros não ' +
        'veem.') +
      telaPassoHtml(
        '<span class="tela-encerrar"><span class="tela-botao-stop">' +
        'Encerrar a rodada</span><span class="tela-botao-uc">Mais uma ' +
        'vez de cada</span><span class="tela-botao-continuar">' +
        'Continuar a rodada</span></span>',
        'Encerrar a rodada',
        'Terminando a jogada com <strong>7+ pontos</strong> e ' +
        '<strong>sem ação pendente</strong>, ' +
        '<strong>não há contagem</strong>: a vez espera a sua decisão ' +
        'e três pílulas sobem no <strong>meio da tela</strong>, entre ' +
        'a mesa e a sua mão — <strong>Encerrar a rodada</strong> ' +
        '(rosa-coral: a rodada termina na hora), <strong>Mais uma ' +
        'vez de cada</strong> (roxo: cada outro joga só mais uma vez ' +
        'e a rodada para) e <strong>Continuar a rodada</strong> ' +
        '(verde: só passa a vez, a rodada segue). A pílula ' +
        '<strong>Continuar a rodada pisca duas vezes</strong> depois ' +
        'de 10 segundos esperando, de novo depois de mais 20 e de ' +
        'novo depois de mais 30; segue <strong>1 minuto sem mostrar ' +
        'nada</strong> e só então vem a <strong>contagem padrão de 3 ' +
        'segundos</strong>, que finaliza por você e passa a vez. ' +
        'Tocar nesses 3 segundos volta à decisão e recomeça essa ' +
        'espera inteira. Isso vale também depois de usar o ' +
        'efeito de uma ' +
        'dupla: feita a ação, não fica botão de finalizar ' +
        'esperando — a jogada segue esse caminho comum. Se você ' +
        'tiver uma <strong>dupla para baixar</strong>, a faixa ' +
        '<strong>Usar</strong>/<strong>Agora não</strong> vem ' +
        '<strong>antes</strong>: enquanto ela espera a sua decisão ' +
        '— sem prazo, a borda pulsando uma vez aos 10 segundos, ' +
        'aos 30 e a 1 minuto — as três pílulas <strong>não ' +
        'aparecem</strong> e nada finaliza a vez; resolveu a ação, ' +
        'aí sim as pílulas sobem e essa espera começa. ' +
        'Fora desses momentos, não há botão de finalizar: a vez ' +
        'passa pela contagem. Enquanto a jogada não termina, a ' +
        'carta que você descartou <strong>só aparece na pilha ' +
        'quando os 3 segundos acabarem e a vez passar</strong> — ' +
        'nem você vê ela na pilha antes disso; desfazer ' +
        'nessa janela não mostra nada para ninguém. Se ' +
        'alguém pedir <strong>mais uma vez de cada</strong>, o aviso ' +
        'fica fixo na tela com o nome de quem pediu, com uma borda em ' +
        'volta da tela enquanto durar, e cada outro joga uma última ' +
        'vez. Quando a rodada termina — encerrada na hora, aposta ' +
        'resolvida, 4 sereias ou baralho acabado — <strong>toca um ' +
        'som de fim de rodada e a borda da tela pisca</strong> na ' +
        'cor do desfecho, para todo mundo perceber. Como pontua ' +
        'cada um está na aba “Regras do jogo”.') +
      telaPassoHtml(
        '<span class="tela-convite"><span class="tela-codigo">KXP' +
        '<span class="tela-codigo-seta">↻</span></span>' +
        '<span class="tela-qr" aria-hidden="true"></span>' +
        '<span class="tela-selo-botao">Placar</span></span>',
        'Convite, código e placar',
        'O botão <strong>Convite</strong>, no topo, mostra o código da ' +
        'sala (3 letras) e quem já entrou; o QR Code só ' +
        'aparece ao tocar em “Mostrar QR Code”. Quem entra pela câmera ' +
        'do celular cai direto na tela do nome; pelo código, toca em ' +
        '“Entrar numa sala” na tela inicial e digita as 3 letras, ou ' +
        'toca em “Ler QR Code” e aponta a câmera. Sem o nome ' +
        'preenchido, o botão <strong>Entrar</strong> fica desativado ' +
        'e o jogo avisa para preencher o nome. ' +
        'Se o código não funcionar, quem está na sala toca na setinha ' +
        '<strong>↻</strong> ao lado dele e gera um código novo para a ' +
        'mesma sala, sem derrubar ninguém. Qualquer um na sala pode ' +
        'convidar e começar a partida (com 2 ou mais). O botão ' +
        '<strong>Placar</strong> mostra os pontos por rodada e a ' +
        'meta; com ele aberto, o botão vira <strong>Esconder ' +
        'placar</strong> para voltar. A <strong>meta</strong> é ' +
        'quantos pontos tem que ' +
        'atingir, conforme a quantidade de jogadores) — toque ' +
        'numa rodada para rever o resumo dela; número circulado com ' +
        'tracejado dourado é rodada com bônus de cor. ' +
        'No placar também dá para <strong>encerrar a partida</strong> ' +
        'antes da meta, sem outra rodada: toque em “Encerrar ' +
        'partida” e confirme no mesmo botão.') +
      telaPassoHtml(
        '<span class="tela-topo-desenho">' +
        '<span class="tela-topo-linha">Rodada 1 · Sua vez ' +
        '<span class="tela-topo-seta">▾</span> ' +
        '<span class="tela-jogadores">Jogadores</span></span>' +
        '<span class="tela-topo-detalhe">Luciane: descartou ' +
        cardImg(7, 'tela-carta-mini') + '</span></span>' +
        telaToqueHtml(),
        'O bloco da vez abre e recolhe',
        'O bloco fininho em cima da mesa mostra a rodada e de quem é ' +
        'a vez — na sua vez, o <strong>Sua vez</strong> fica piscando ' +
        'em vermelho luminoso. Quando a vez muda ou alguém joga, ele <strong>se ' +
        'expande por cima do baralho e das pilhas</strong>, sem empurrar ' +
        'a mesa para baixo, mostrando a última ação — com a miniatura ' +
        'da carta quando ela é pública; carta secreta nunca aparece — ' +
        'e depois <strong>se recolhe sozinho</strong> no mesmo lugar. ' +
        'Toque nele para abrir ou fechar na mão. ' +
        'Os <strong>jogadores ficam escondidos</strong>: toque na ' +
        'palavra apagada <strong>Jogadores</strong> nesse bloco para ' +
        'abrir a janelinha resumida — cor, nome, quantas cartas cada ' +
        'um tem, de quem é a vez e quem está desconectado (com o ' +
        'botão <strong>Reconectar</strong>). Toque na ' +
        '<strong>quantidade de cartas</strong> de um jogador para ' +
        'ver as <strong>duplas que ele já desceu</strong>; toque ' +
        'numa dupla para ver as duas um pouco maiores, e toque de ' +
        'novo para voltar. Ela <strong>some ' +
        'sozinha depois de alguns segundos</strong> — toque fora ' +
        'para fechar antes, ou em <strong>Jogadores</strong> de ' +
        'novo para ver outra vez.') +
      telaPassoHtml(
        versoCartaHtml('tela-verso') + telaSetaHtml() +
        '<span class="tela-simbolo-num">' + cartasSimboloHtml() +
        '<strong>12</strong></span>',
        'O verso e o lequezinho de cartas',
        'O monte é o verso azul-marinho do barquinho. Acima do monte e ' +
        'de cada pilha, e ao lado do nome de cada jogador, o ' +
        '<strong>lequezinho de três cartas com um número</strong> diz ' +
        'quantas cartas tem ali — no monte, na pilha ou na mão da ' +
        'pessoa.') +
      telaPassoHtml(
        '<span class="tela-cores">' +
        '<span class="cor-bolinha tela-bolinha" ' +
        'style="background-color:#008cf0"></span>' +
        '<span class="cor-bolinha tela-bolinha" ' +
        'style="background-color:#fa1478"></span>' +
        '<span class="cor-bolinha tela-bolinha" ' +
        'style="background-color:#14c86e"></span>' +
        '<span class="tela-tela-brilho"></span></span>',
        'Sua cor e a sua vez',
        'O círculo ao lado do seu nome, já na tela inicial, abre a ' +
        'fileira de cores e escolhe a sua antes de entrar; na sala e ' +
        'na janelinha ' +
        '<strong>Jogadores</strong>, toque nela para ' +
        'trocar — se escolher a cor de outra pessoa, vocês trocam, e ' +
        'nunca ficam duas iguais. Quando a ' +
        'borda da tela brilhar duas vezes (com som e vibração), é a sua ' +
        'vez — usar a ação de uma dupla na sua vez não repete o aviso. ' +
        'Sua mão fica sempre visível embaixo, e o botão ' +
        '<strong>Sair</strong> volta à tela inicial sem derrubar os ' +
        'outros: quem voltar pelo código recupera mão, pontos e vez. ' +
        'Durante o jogo, tocar no nome <strong>Sea Salt &amp; Paper</strong> ' +
        'lá em cima abre o <strong>Como jogar</strong> e o ' +
        '<strong>Ver o vídeo</strong> — o vídeo de como jogar em ' +
        '<strong>tela cheia</strong>: as setas nas laterais trocam ' +
        'de capítulo e <strong>dois toques</strong> de um lado ' +
        'voltam ou avançam 10 segundos.');
  }

  /* ---------- v88: vídeo "como jogar" dentro do jogo ----------
     O vídeo (540x960, ~6,8MB) vai embutido em base64 em 8 arquivos
     separados (video-parte-1.js … video-parte-8.js, ~1,2MB cada —
     um arquivo só estourava o limite de tamanho do push), baixados
     em sequência SOB DEMANDA só quando a
     pessoa toca em "Ver o vídeo" — a página do jogo continua leve.
     Mostra "Preparando o vídeo… X%" enquanto baixa; depois toca de
     blob. Abrir/fechar não cancela a contagem de finalizar nem
     perde estado da partida; o som só existe com o vídeo aberto. */
  var VIDEO_CAPITULOS = [
    { titulo: 'Abertura', tempo: 0 },
    { titulo: 'O objetivo', tempo: 6.74 },
    { titulo: 'Sua vez', tempo: 21.61 },
    { titulo: 'Duplas e poderes', tempo: 38.72 },
    { titulo: 'Roubaram de você', tempo: 59.50 },
    { titulo: 'Coleções e sereias', tempo: 78.85 },
    { titulo: 'STOP ou ÚLTIMA CHANCE', tempo: 101.05 },
    { titulo: 'Mexendo na tela', tempo: 126.85 },
    { titulo: 'A contagem', tempo: 147.95 },
    { titulo: 'Jogar junto', tempo: 172.58 }
  ];
  var VIDEO_DURACAO = 191.6;
  function videoTempoTexto(segundos) {
    var total = Math.max(0, Math.floor(segundos || 0));
    var min = Math.floor(total / 60);
    var seg = total % 60;
    return min + ':' + (seg < 10 ? '0' : '') + seg;
  }
  /* v124/item 142: tela cheia, sem lista de capítulos embaixo.
     Setas simples de pontas abertas sempre visíveis nas laterais
     trocam de capítulo; dois toques rápidos numa metade voltam ou
     avançam 10s. Valores da prévia aprovada. */
  function videoCapituloAtual(tempo) {
    var atual = 0;
    VIDEO_CAPITULOS.forEach(function (cap, i) {
      if (tempo >= cap.tempo) atual = i;
    });
    return atual;
  }
  /* destino da seta: direita = próximo capítulo (-1 no último, não
     faz nada); esquerda = início do capítulo atual se já passou de
     3s dele, senão o anterior (no primeiro, o próprio início) */
  function videoCapituloDestino(tempo, delta) {
    var atual = videoCapituloAtual(tempo);
    if (delta > 0) {
      return atual < VIDEO_CAPITULOS.length - 1 ? atual + 1 : -1;
    }
    if (tempo - VIDEO_CAPITULOS[atual].tempo > 3) return atual;
    return Math.max(0, atual - 1);
  }
  function videoSetaSvg(esquerda) {
    return '<svg viewBox="0 0 48 48" aria-hidden="true">' +
      '<polyline points="' + (esquerda ? '32,5 18,24 32,43' :
        '16,5 30,24 16,43') + '"/></svg>';
  }
  function videoFecharHtml() {
    return '<button class="video-fechar" type="button" ' +
      'data-action="fechar-modal" aria-label="Fechar o vídeo">✕</button>';
  }
  function videoJogadorHtml() {
    return '<div class="video-jogador">' +
      '<video class="video-jogador-video" playsinline preload="auto" ' +
      'aria-label="Vídeo animado de como jogar Sea Salt and Paper"></video>' +
      '<div class="video-veu" aria-hidden="true"></div>' +
      '<button class="video-toque" type="button" ' +
      'aria-label="Tocar ou pausar o vídeo"></button>' +
      '<span class="video-capitulo-nome" aria-hidden="true"></span>' +
      '<button class="video-seta video-seta-esq" type="button" ' +
      'data-video-capitulo="-1" aria-label="Capítulo anterior">' +
      videoSetaSvg(true) + '</button>' +
      '<button class="video-seta video-seta-dir" type="button" ' +
      'data-video-capitulo="1" aria-label="Próximo capítulo">' +
      videoSetaSvg(false) + '</button>' +
      '<span class="video-feedback esq" aria-hidden="true">−10s</span>' +
      '<span class="video-feedback dir" aria-hidden="true">+10s</span>' +
      videoFecharHtml() +
      '<span class="video-play-icone" aria-hidden="true">▶</span>' +
      '<div class="video-baixo">' +
      '<span class="video-tempo">0:00 / ' + videoTempoTexto(VIDEO_DURACAO) +
      '</span>' +
      '<input class="video-progresso" type="range" min="0" max="' +
      VIDEO_DURACAO + '" step="0.1" value="0" ' +
      'aria-label="Progresso do vídeo">' +
      '</div></div>';
  }
  function videoPreparandoHtml(pct) {
    return '<div class="video-jogador video-espera">' +
      videoFecharHtml() +
      '<p class="video-preparando" role="status">Preparando o vídeo… ' +
      '<span class="video-preparando-pct">' + pct + '%</span></p>' +
      '<div class="video-preparando-trilho"><span class="video-preparando-barra" ' +
      'style="width:' + pct + '%"></span></div></div>';
  }
  function videoErroHtml() {
    return '<div class="video-jogador video-espera">' +
      videoFecharHtml() +
      '<p class="legenda">Não consegui preparar o vídeo agora. ' +
      'Confira a conexão e tente de novo.</p>' +
      '<button class="botao" type="button" ' +
      'data-action="video-tentar-de-novo">Tentar de novo</button></div>';
  }
  function mostrarFeedbackVideo(lado) {
    var fb = $modal.querySelector('.video-feedback.' +
      (lado < 0 ? 'esq' : 'dir'));
    if (!fb) return;
    fb.classList.add('visivel');
    clearTimeout(ui.videoFeedbackTimer);
    ui.videoFeedbackTimer = setTimeout(function () {
      fb.classList.remove('visivel');
    }, 700);
  }
  function mostrarNomeCapituloVideo(indice) {
    var nome = $modal.querySelector('.video-capitulo-nome');
    if (!nome || !VIDEO_CAPITULOS[indice]) return;
    nome.textContent = VIDEO_CAPITULOS[indice].titulo;
    nome.classList.add('visivel');
    clearTimeout(ui.videoCapituloTimer);
    ui.videoCapituloTimer = setTimeout(function () {
      nome.classList.remove('visivel');
    }, 1800);
  }
  function ligarVideoJogador() {
    var video = $modal.querySelector('video.video-jogador-video');
    if (!video || video.dataset.ligado) return;
    video.dataset.ligado = '1';
    var icone = $modal.querySelector('.video-play-icone');
    var tempo = $modal.querySelector('.video-tempo');
    var progresso = $modal.querySelector('.video-progresso');
    function duracaoVideo() {
      return isFinite(video.duration) && video.duration > 0
        ? video.duration : VIDEO_DURACAO;
    }
    function atualizar() {
      var duracao = duracaoVideo();
      if (tempo) tempo.textContent = videoTempoTexto(video.currentTime) +
        ' / ' + videoTempoTexto(duracao);
      if (progresso && document.activeElement !== progresso) {
        progresso.max = duracao;
        progresso.value = video.currentTime;
      }
      if (icone) icone.classList.toggle('visivel', video.paused);
    }
    function alternarPlay() {
      if (video.paused) {
        var promessa = video.play();
        if (promessa && promessa.catch) promessa.catch(function () {});
      } else video.pause();
    }
    function saltar(delta) {
      video.currentTime = Math.max(0,
        Math.min(duracaoVideo(), video.currentTime + delta));
      mostrarFeedbackVideo(delta);
      atualizar();
    }
    /* setas: um toque troca de capítulo, sem conflito com o salto */
    $modal.querySelectorAll('[data-video-capitulo]').forEach(function (el) {
      el.addEventListener('click', function () {
        var delta = Number(el.getAttribute('data-video-capitulo')) || 0;
        var destino = videoCapituloDestino(video.currentTime, delta);
        if (destino < 0) return; /* último capítulo: direita não passa */
        video.currentTime = VIDEO_CAPITULOS[destino].tempo;
        mostrarNomeCapituloVideo(destino);
        var promessa = video.play();
        if (promessa && promessa.catch) promessa.catch(function () {});
        atualizar();
      });
    });
    /* toque na tela: centro pausa/toca na hora; dois toques rápidos
       na metade direita avançam 10s, na esquerda voltam 10s; um
       toque só na lateral pausa/toca após a janela do duplo toque */
    var toque = $modal.querySelector('.video-toque');
    if (toque) {
      toque.addEventListener('click', function (ev) {
        var caixa = toque.getBoundingClientRect();
        var x = caixa.width > 0
          ? (ev.clientX - caixa.left) / caixa.width : 0.5;
        var lado = x < 0.4 ? -1 : (x > 0.6 ? 1 : 0);
        var agora = Date.now();
        if (!lado) {
          clearTimeout(ui.videoToqueTimer);
          ui.videoToqueLado = null;
          alternarPlay();
          return;
        }
        if (ui.videoToqueLado === lado &&
            agora - (ui.videoToqueQuando || 0) < 350) {
          clearTimeout(ui.videoToqueTimer);
          ui.videoToqueLado = null;
          saltar(lado * 10);
          return;
        }
        ui.videoToqueLado = lado;
        ui.videoToqueQuando = agora;
        clearTimeout(ui.videoToqueTimer);
        ui.videoToqueTimer = setTimeout(function () {
          ui.videoToqueLado = null;
          if (ui.videoAberto && document.contains(video)) alternarPlay();
        }, 350);
      });
    }
    if (progresso) {
      progresso.addEventListener('input', function () {
        video.currentTime = Number(progresso.value) || 0;
        atualizar();
      });
    }
    video.addEventListener('timeupdate', atualizar);
    video.addEventListener('loadedmetadata', atualizar);
    video.addEventListener('play', atualizar);
    video.addEventListener('pause', atualizar);
    video.addEventListener('ended', atualizar);
    atualizar();
  }
  function videoBlobUrlDeBase64(b64) {
    var binario = atob(b64);
    var bytes = new Uint8Array(binario.length);
    for (var i = 0; i < binario.length; i++) {
      bytes[i] = binario.charCodeAt(i);
    }
    return URL.createObjectURL(new Blob([bytes], { type: 'video/mp4' }));
  }
  var VIDEO_PARTES = 8;
  /* tamanhos dos arquivos video-parte-N.js, para o progresso somado */
  var VIDEO_PARTES_BYTES = [1174510, 1174510, 1174510, 1174510,
    1174510, 1174510, 1174510, 1174506];
  function baixarVideoParte(indice, aoFracao) {
    return fetch('video-parte-' + (indice + 1) + '.js?v=88')
      .then(function (resp) {
        if (!resp.ok) {
          throw new Error('video-parte-' + (indice + 1) + ' ' + resp.status);
        }
        if (!resp.body || !resp.body.getReader) {
          return resp.text().then(function (texto) {
            aoFracao(1);
            return texto;
          });
        }
        var leitor = resp.body.getReader();
        var pedacos = [];
        var recebido = 0;
        var esperado = VIDEO_PARTES_BYTES[indice] || 0;
        function ler() {
          return leitor.read().then(function (resultado) {
            if (resultado.done) {
              aoFracao(1);
              return new Blob(pedacos).text();
            }
            pedacos.push(resultado.value);
            recebido += resultado.value.length;
            if (esperado > 0) {
              aoFracao(Math.min(1, recebido / esperado));
            }
            return ler();
          });
        }
        return ler();
      })
      .then(function (texto) {
        var script = document.createElement('script');
        script.textContent = texto;
        document.body.appendChild(script);
        script.remove();
        if (!window.SSP_VIDEO_PARTES ||
            typeof window.SSP_VIDEO_PARTES[indice] !== 'string' ||
            !window.SSP_VIDEO_PARTES[indice]) {
          throw new Error('video-parte-' + (indice + 1) + ' vazia');
        }
      });
  }
  function baixarVideoDados(aoProgresso) {
    if (window.SSP_VIDEO_B64) return Promise.resolve(window.SSP_VIDEO_B64);
    /* partes em sequência, progresso somado de todas */
    var cadeia = Promise.resolve();
    for (var i = 0; i < VIDEO_PARTES; i++) {
      (function (indice) {
        cadeia = cadeia.then(function () {
          return baixarVideoParte(indice, function (fracao) {
            aoProgresso(Math.min(99, Math.floor(
              (indice + fracao) / VIDEO_PARTES * 100)));
          });
        });
      })(i);
    }
    return cadeia.then(function () {
      var partes = window.SSP_VIDEO_PARTES || [];
      for (var j = 0; j < VIDEO_PARTES; j++) {
        if (typeof partes[j] !== 'string' || !partes[j]) {
          throw new Error('video-parte-' + (j + 1) + ' faltando');
        }
      }
      window.SSP_VIDEO_B64 = partes.join('');
      window.SSP_VIDEO_PARTES = null; /* libera as partes, fica o todo */
      aoProgresso(100);
      return window.SSP_VIDEO_B64;
    }).catch(function (erro) {
      /* erro em qualquer parte: limpa para o "Tentar de novo"
         baixar tudo de novo, sem reaproveitar parte quebrada */
      window.SSP_VIDEO_PARTES = null;
      window.SSP_VIDEO_B64 = null;
      throw erro;
    });
  }
  function openVideo(forcar) {
    ui.videoAberto = true;
    if (ui.videoBlobUrl && !forcar) {
      openModal(videoJogadorHtml(), false, false, 'modal-video');
      ui.videoAberto = true;
      var videoPronto = $modal.querySelector('video.video-jogador-video');
      if (videoPronto) {
        videoPronto.src = ui.videoBlobUrl;
        ligarVideoJogador();
        var promessaPronta = videoPronto.play();
        if (promessaPronta && promessaPronta.catch) {
          promessaPronta.catch(function () {});
        }
      }
      return;
    }
    openModal(videoPreparandoHtml(0), false, false, 'modal-video');
    ui.videoAberto = true;
    if (!ui.videoCarregando || forcar) {
      ui.videoCarregando = baixarVideoDados(function (pct) {
        var pctEl = $modal.querySelector('.video-preparando-pct');
        var barra = $modal.querySelector('.video-preparando-barra');
        if (pctEl) pctEl.textContent = pct + '%';
        if (barra) barra.style.width = pct + '%';
      }).then(function (b64) {
        ui.videoBlobUrl = videoBlobUrlDeBase64(b64);
        ui.videoCarregando = null;
        return ui.videoBlobUrl;
      }).catch(function (erro) {
        ui.videoCarregando = null;
        throw erro;
      });
    }
    ui.videoCarregando.then(function () {
      if (!ui.videoAberto) return;
      openModal(videoJogadorHtml(), false, false, 'modal-video');
      ui.videoAberto = true;
      var video = $modal.querySelector('video.video-jogador-video');
      if (video) {
        video.src = ui.videoBlobUrl;
        ligarVideoJogador();
        var promessa = video.play();
        if (promessa && promessa.catch) promessa.catch(function () {});
      }
    }).catch(function () {
      if (!ui.videoAberto) return;
      openModal(videoErroHtml(), false, false, 'modal-video');
      ui.videoAberto = true;
    });
  }

  function openRules() {
    var aba = ui.regrasAba === 'tela' ? 'tela' : 'regras';
    openModal('<h2>Como jogar</h2>' +
      '<div class="regras-abas" role="tablist">' +
      '<button class="regras-aba' + (aba === 'regras' ? ' ativa' : '') +
      '" role="tab" aria-selected="' + (aba === 'regras') +
      '" data-action="regras-aba" data-aba="regras">Regras do jogo</button>' +
      '<button class="regras-aba' + (aba === 'tela' ? ' ativa' : '') +
      '" role="tab" aria-selected="' + (aba === 'tela') +
      '" data-action="regras-aba" data-aba="tela">Como mexer na tela</button>' +
      '</div><div class="regras">' +
      (aba === 'tela' ? regrasTelaHtml() : regrasJogoHtml()) +
      '</div><button class="botao" data-action="fechar-modal">Fechar</button>',
      false, false, 'modal-regras');
  }

  /* Troca duas posições da mão ao embaralhar para o roubo: a ordem nova
     vai replicada, então todos guardam as mesmas posições reais. */
  function trocarPosicoesEmbaralhar(i, j) {
    var view = ui.view;
    if (!view || i == null || j == null || i === j) return;
    var ordem = view.yourHand.slice();
    if (i < 0 || j < 0 || i >= ordem.length || j >= ordem.length) return;
    var tmp = ordem[i]; ordem[i] = ordem[j]; ordem[j] = tmp;
    ui.sharkSwapSel = null;
    doAction({ type: 'sharkShuffle', order: ordem });
  }

  /* ---------- mão expansível: arrastar a alça para cima/baixo (v55) ----
     A altura acompanha o dedo e as cartas se realocam em fileiras no
     espaço que vai abrindo; para baixo, recolhe à fileira única com
     rolagem horizontal. Toque na alça alterna. O estado fica na sessão
     (ui.maoExpandida/maoAltura) e sobrevive aos redesenhos; nunca
     expande sozinho quando a mão cresce. Arrastar a alça não cancela
     a contagem de finalizar nem é cancelado por ela (a captura da
     contagem ignora a alça).

     Recolher sozinha (v60, substitui a v57): expandida POR CIMA de
     outro bloco e 8 segundos sem nenhum toque/movimento na tela, o
     bloco abaixa devagar só até o ponto em que não sobrepõe bloco
     nenhum — pode parar maior que o tamanho original, no tamanho
     ajustado que caiba sem sobrepor. Expandida sem sobrepor nada,
     fica do tamanho que ele deixou, a critério dele: não desce.
     Dedo encostado — mesmo parado, segurando uma carta ou
     arrastando — segura a espera: os 8s só contam a partir de soltar
     o dedo e sem novo toque/movimento. Toque/movimento durante a
     descida interrompe onde está e volta a contar os 8s. Girar ou
     redimensionar a tela recomeça a espera (se passar a sobrepor,
     vale a mesma regra a partir daí). A contagem de finalizar não é
     afetada. */
  var maoDrag = null;
  var maoPonteiros = Object.create(null); // dedos encostados agora
  function maoDedosNaTela() {
    for (var k in maoPonteiros) return true;
    return false;
  }
  function pararEsperaMao() {
    if (ui.maoIdleTimer) clearTimeout(ui.maoIdleTimer);
    ui.maoIdleTimer = null;
  }
  function pararDescidaMao() {
    if (ui.maoDescidaTimer) clearInterval(ui.maoDescidaTimer);
    ui.maoDescidaTimer = null;
    ui.maoDescendo = false;
  }
  /* (re)começa a espera de 8s — só com a mão expandida, sem dedo na
     tela, sem arrastar a alça e sem descida em andamento. Com
     soSeNaoAgendado, redesenho não reinicia uma espera já correndo. */
  function agendarRecolherMao(soSeNaoAgendado) {
    if (soSeNaoAgendado && ui.maoIdleTimer) return;
    pararEsperaMao();
    if (!ui.maoExpandida || ui.maoDescendo || maoDrag ||
        maoDedosNaTela()) return;
    ui.maoIdleTimer = setTimeout(function () {
      ui.maoIdleTimer = null;
      iniciarDescidaMao();
    }, 8000);
  }
  /* qualquer uso da tela: interrompe a descida onde está; com dedo
     encostado, só segura a espera (ela recomeça ao soltar) */
  function registrarUsoTelaMao() {
    if (!ui.maoExpandida) return;
    if (ui.maoDescendo) pararDescidaMao();
    if (maoDedosNaTela() || maoDrag) { pararEsperaMao(); return; }
    agendarRecolherMao();
  }
  /* Limite de expansão sem sobreposição (v60): a maior altura da
     área das cartas para o topo do bloco da mão não cobrir nenhum
     outro bloco na tela atual. Geometricamente, o topo do bloco
     (fixo embaixo) precisa ficar abaixo da base de todos os outros
     blocos que cruzam a faixa horizontal dele — cabeçalho, bloco do
     topo, resultado, mesa, tubarão e placar (jogadores viraram
     pop-up sobre a mesa, não bloco). O espaço
     reservado (.mao-espaco) não é bloco: é o vão atrás da mão.
     Bloco inteiramente abaixo da mão (fora da tela, rolando para
     baixo ele aparece) não está coberto e não limita; bloco que se
     estende para baixo da tela empurra o limite para baixo do
     tamanho original — aí o destino é o original, o menor possível.
     Vale igual no celular e no iPad retrato/paisagem (na paisagem a
     mesa e a coluna lateral limitam pelo bloco mais baixo dos dois),
     porque lê os retângulos reais na hora de descer, com a rolagem
     atual da página. */
  function maoLimiteSemSobrepor(els) {
    if (!els.bloco || !els.cartas ||
        !els.bloco.getBoundingClientRect) return null;
    var mao = els.bloco.getBoundingClientRect();
    if (!mao || !(mao.bottom > 0)) return null;
    var resto = Math.max(0,
      (els.bloco.offsetHeight || mao.height || 0) -
      (els.cartas.offsetHeight || ui.maoAltura || 0));
    var topoMinimo = 0; // o topo da mão não pode passar daqui p/ cima
    var outros = document.querySelectorAll(
      '.cabecalho, .app-jogo > .topo-popup, ' +
      '.app-jogo > .resultado-cartao, .app-jogo > .mesa-jogo-cartao, ' +
      '.app-jogo > .tubarao-cartao, ' +
      '.app-jogo > .placar-bloco');
    Array.prototype.forEach.call(outros, function (el) {
      if (!el.getBoundingClientRect) return;
      var r = el.getBoundingClientRect();
      if (!r || !(r.width > 0) || !(r.height > 0)) return;
      if (r.right <= mao.left + 1 || r.left >= mao.right - 1) return;
      if (r.top >= mao.bottom - 1 || r.bottom <= 0) return;
      if (r.bottom > topoMinimo) topoMinimo = r.bottom;
    });
    /* altura das cartas quando o topo da mão encosta em topoMinimo */
    return mao.bottom - topoMinimo - resto;
  }
  function iniciarDescidaMao() {
    if (!ui.maoExpandida || ui.maoDescendo || maoDrag ||
        maoDedosNaTela()) return;
    var els = maoElementos();
    if (!els.cartas) { aplicarMao(false, null); return; }
    var lim = maoLimites(els.cartas, els.bloco);
    var inicio = ui.maoAltura || els.cartas.offsetHeight || lim.base;
    var semSobrepor = maoLimiteSemSobrepor(els);
    /* v85: acima do teto (linha vazia ou cabeçalho) desce até o
       teto, mesmo sem sobrepor bloco nenhum */
    var acimaDoTeto = inicio > lim.teto + 2;
    /* sem sobrepor bloco nenhum: fica do tamanho que ele deixou,
       a critério dele — não desce (v60). A folga de 2px evita
       descer por arredondamento quando está encostado no limite. */
    if (!acimaDoTeto && semSobrepor != null &&
        inicio <= semSobrepor + 2) return;
    /* sobrepondo: desce só até deixar de sobrepor, podendo parar
       maior que o original; se nem o original cabe sem sobrepor
       (conteúdo mais alto que a tela na rolagem atual), o destino
       é o tamanho original, recolhendo à fileira única. O destino
       nunca fica acima do teto (v85). */
    var destino = semSobrepor == null
      ? lim.base : Math.max(lim.base, semSobrepor);
    destino = Math.min(destino, lim.teto);
    if (inicio <= destino) return;
    /* desce devagar: alguns segundos, proporcional ao quanto desce */
    var duracao = Math.min(3200, 1200 + (inicio - destino) * 4);
    var comeco = Date.now();
    ui.maoDescendo = true;
    ui.maoDescidaTimer = setInterval(function () {
      var p = (Date.now() - comeco) / duracao;
      if (p >= 1) {
        pararDescidaMao();
        if (destino <= lim.base) aplicarMao(false, null);
        else aplicarMao(true, destino); // para no limite, sem sobrepor
        return;
      }
      var suave = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
      aplicarMao(true, inicio + (destino - inicio) * suave);
    }, 50);
  }
  /* dedo encostado/movimento/toque em qualquer lugar da tela conta
     como uso — em captura, para valer mesmo quando o toque cancela a
     contagem de finalizar (que para a propagação) */
  document.addEventListener('pointerdown', function (ev) {
    maoPonteiros[ev.pointerId == null ? 'dedo' : ev.pointerId] = true;
    registrarUsoTelaMao();
  }, true);
  document.addEventListener('pointermove', function () {
    registrarUsoTelaMao();
  }, true);
  function soltarDedoMao(ev) {
    delete maoPonteiros[ev.pointerId == null ? 'dedo' : ev.pointerId];
    /* soltou o último dedo: os 8s contam a partir daqui */
    if (!maoDedosNaTela()) agendarRecolherMao();
  }
  document.addEventListener('pointerup', soltarDedoMao, true);
  document.addEventListener('pointercancel', soltarDedoMao, true);
  document.addEventListener('wheel', registrarUsoTelaMao,
    { capture: true, passive: true });
  document.addEventListener('keydown', registrarUsoTelaMao, true);
  /* v60: girar/redimensionar a tela pode fazer a mão expandida
     passar a sobrepor outro bloco — a espera de 8s recomeça a
     partir daí (e, se não sobrepuser mais, a descida nem começa).
     Durante a descida, o novo tamanho de tela interrompe onde está
     e reconta, igual a um toque. v85: na nova largura/altura o
     teto muda (linhas com carta e cabeçalho) — se o bloco ficou
     acima dele, ajusta na hora, sem esperar os 8s. */
  function redimensionouTelaMao() {
    /* v99: girar/mudar a largura muda quantas linhas a mão ocupa —
       o tracinho acompanha mesmo com o bloco recolhido */
    atualizarAlcaMao();
    if (!ui.maoExpandida) return;
    if (ui.maoDescendo) pararDescidaMao();
    ajustarMaoAoTeto();
    if (!ui.maoExpandida) return;
    if (maoDedosNaTela() || maoDrag) { pararEsperaMao(); return; }
    agendarRecolherMao();
  }
  window.addEventListener('resize', redimensionouTelaMao);
  window.addEventListener('orientationchange', redimensionouTelaMao);
  /* v99: quantas linhas as cartas da mão ocupariam na largura
     atual, simulando a quebra de fileiras do bloco expandido:
     itens na ordem desenhada (mão, tracejada, baixadas menores no
     fim), cada um com largura e margem esquerda, respiro entre
     eles. Pura, para dar para testar fora do navegador. */
  function contarLinhasMao(itens, larguraUtil, gap) {
    if (!itens || !itens.length || !(larguraUtil > 0)) return 0;
    var linhas = 1;
    var ocupado = 0;
    for (var i = 0; i < itens.length; i++) {
      var precisa = (itens[i].margem || 0) + itens[i].largura;
      if (ocupado > 0 && ocupado + gap + precisa > larguraUtil + 0.5) {
        linhas++;
        ocupado = precisa;
      } else {
        ocupado += (ocupado > 0 ? gap : 0) + precisa;
      }
    }
    return linhas;
  }
  /* v99: tracinho da alça só com duas linhas ou mais. Mede as
     cartas como estão desenhadas (larguras reais de celular/iPad,
     tracejada e baixadas inclusas) contra a largura útil da
     fileira; o espaço da alça continua reservado, só a pílula
     some — o bloco não pula de altura e o arrasto não muda. */
  function atualizarAlcaMao() {
    var els = maoElementos();
    if (!els.bloco || !els.bloco.classList) return;
    var mostrar = false;
    if (els.cartas && els.cartas.querySelectorAll) {
      var botoes = els.cartas.querySelectorAll('.carta-botao');
      var estilo = window.getComputedStyle
        ? window.getComputedStyle(els.cartas) : null;
      var padEsq = estilo ? parseFloat(estilo.paddingLeft) || 0 : 0;
      var padDir = estilo ? parseFloat(estilo.paddingRight) || 0 : 0;
      var gap = estilo
        ? parseFloat(estilo.columnGap || estilo.gap) || 0 : 8;
      var itens = [];
      for (var i = 0; i < botoes.length; i++) {
        var margem = 0;
        if (window.getComputedStyle) {
          margem = parseFloat(
            window.getComputedStyle(botoes[i]).marginLeft) || 0;
        }
        itens.push({ largura: botoes[i].offsetWidth || 0,
          margem: margem });
      }
      mostrar = contarLinhasMao(itens,
        (els.cartas.clientWidth || 0) - padEsq - padDir, gap) >= 2;
    }
    els.bloco.classList.toggle('mao-uma-linha', !mostrar);
  }
  function maoElementos() {
    return {
      bloco: $app.querySelector('.mao-fixa'),
      cartas: $app.querySelector('.mao-rolavel'),
      alca: $app.querySelector('.mao-alca')
    };
  }
  /* Altura necessária para mostrar TODAS as cartas (mão + deitadas
     visíveis) nas fileiras que elas ocupam na largura atual (v85):
     mede com o bloco em modo expandido (fileiras) e altura livre,
     e restaura tudo no mesmo instante, sem pintar no meio. Com a
     altura explícita maior que o conteúdo, o scrollHeight contaria
     as linhas vazias — por isso a altura sai antes de medir. */
  function maoAlturaNecessaria(cartas, bloco) {
    if (!cartas || !bloco || !bloco.classList) return null;
    var tinhaExpandida = bloco.classList.contains('expandida');
    var alturaAntes = cartas.style ? cartas.style.height : '';
    if (!tinhaExpandida) bloco.classList.add('expandida');
    if (cartas.style) cartas.style.height = '';
    var precisa = cartas.scrollHeight || null;
    if (cartas.style) cartas.style.height = alturaAntes;
    if (!tinhaExpandida) bloco.classList.remove('expandida');
    return precisa;
  }
  /* Limite do cabeçalho (v85): a maior altura da área das cartas
     para o topo do bloco da mão parar logo abaixo do cabeçalho
     fixo do jogo — sem ultrapassá-lo de forma alguma. */
  function maoLimiteCabecalho(cartas, bloco) {
    if (!bloco || !cartas || !bloco.getBoundingClientRect) return null;
    var mao = bloco.getBoundingClientRect();
    if (!mao || !(mao.bottom > 0)) return null;
    var cab = document.querySelector('.cabecalho');
    if (!cab || !cab.getBoundingClientRect) return null;
    var r = cab.getBoundingClientRect();
    if (!r || !(r.height > 0)) return null;
    var resto = Math.max(0,
      (bloco.offsetHeight || mao.height || 0) -
      (cartas.offsetHeight || ui.maoAltura || 0));
    return mao.bottom - r.bottom - resto;
  }
  /* Base (uma fileira, recolhida) e teto da expansão (v85): o teto
     acompanha a quantidade de cartas — só sobe o necessário para
     as linhas que têm carta (duas linhas de carta, teto de duas
     linhas; nada de ampliar para linha vazia) e nunca passa do
     cabeçalho. Teto = menor entre a altura das linhas com carta e
     o espaço até logo abaixo do cabeçalho; se as linhas pedem mais
     que o espaço, para no cabeçalho e rola por dentro. Substitui
     os tetos antigos (~70% da tela e, na vez dele, parar antes de
     baralho/pilhas — v60/v64): agora quem manda é a quantidade de
     cartas, até o cabeçalho. A mesa e as cartas não mudam de
     tamanho; o bloco se sobrepõe. Se tudo cabe numa fileira, o
     teto é a própria base e não há o que expandir. */
  function maoLimites(cartas, bloco) {
    var primeira = cartas ? cartas.querySelector('.carta-botao') : null;
    var base = primeira && primeira.offsetHeight
      ? primeira.offsetHeight + 16 : 132;
    var precisa = maoAlturaNecessaria(cartas, bloco);
    var cabecalho = maoLimiteCabecalho(cartas, bloco);
    var teto = precisa == null ? base : precisa;
    if (cabecalho != null) teto = Math.min(teto, cabecalho);
    return { base: base, teto: Math.max(base, Math.round(teto)) };
  }
  /* Se o bloco expandido ficou acima do teto atual — girou a tela,
     mudou a quantidade de cartas, apareceu faixa/botões que comem
     espaço — ajusta para o teto na hora (recolhe se o teto voltou
     a ser uma fileira só). Sem linhas vazias em nenhum caso. */
  function ajustarMaoAoTeto() {
    if (!ui.maoExpandida || maoDrag) return;
    var els = maoElementos();
    if (!els.cartas || !els.bloco) return;
    var lim = maoLimites(els.cartas, els.bloco);
    var altura = ui.maoAltura || els.cartas.offsetHeight || lim.base;
    if (altura > lim.teto + 2) {
      aplicarMao(lim.teto > lim.base + 2, lim.teto);
    }
  }
  function aplicarMao(expandida, altura) {
    ui.maoExpandida = !!expandida;
    ui.maoAltura = expandida ? altura : null;
    var els = maoElementos();
    if (els.bloco) {
      els.bloco.classList.toggle('expandida', ui.maoExpandida);
    }
    /* v63: a mesa não muda de tamanho com a mão aberta — o bloco da
       mão se sobrepõe a ela; v85: o teto é o das linhas com carta,
       no máximo até logo abaixo do cabeçalho */
    if (els.cartas) {
      els.cartas.style.height = ui.maoExpandida && ui.maoAltura
        ? Math.round(ui.maoAltura) + 'px' : '';
    }
    if (els.alca) {
      els.alca.setAttribute('aria-expanded',
        ui.maoExpandida ? 'true' : 'false');
    }
    var espaco = $app.querySelector('.mao-espaco');
    if (espaco && els.bloco) {
      espaco.style.height = (els.bloco.offsetHeight + 8) + 'px';
    }
    /* v60: recolhida, nada de espera/descida; expandida (fora da
       descida), a espera de 8s corre — arrastando a alça ou com o
       dedo na tela, agendarRecolherMao segura e ela começa ao soltar.
       Ao zerar, só desce se estiver sobrepondo outro bloco, e só até
       deixar de sobrepor. */
    if (!ui.maoExpandida) { pararEsperaMao(); pararDescidaMao(); }
    else if (!ui.maoDescendo) agendarRecolherMao();
  }
  function alternarMao() {
    if (ui.maoExpandida) { aplicarMao(false, null); return; }
    var els = maoElementos();
    if (!els.cartas) { aplicarMao(true, null); return; }
    /* v85: toque abre só até o teto — as linhas que têm carta, no
       máximo até o cabeçalho (se não couber tudo, rola por dentro).
       Se tudo já cabe numa fileira, não abre: seria linha vazia. */
    var lim = maoLimites(els.cartas, els.bloco);
    if (lim.teto <= lim.base + 2) return;
    aplicarMao(true, lim.teto);
  }
  /* v59: qualquer área livre do bloco da mão — fundo, espaços entre
     cartas, "Sua mão", área dos pontos — sobe/desce o bloco igual à
     alça, desde que o arrasto não comece numa carta (carta é da
     carta: reordenar/baixar dupla/segurar). Botões de ação e a faixa
     da dupla não entram; nos pontos, toque abre o resumo e só o
     arrasto vertical mexe o bloco. Toque simples em área livre
     alterna, como a alça. */
  function areaLivreMao(ev) {
    if (!ev.target.closest) return null;
    var bloco = ev.target.closest('.mao-fixa');
    if (!bloco) return null;
    if (ev.target.closest('.carta-botao, .sugestao-dupla, ' +
        '.pontos-balao')) return null;
    var botao = ev.target.closest('button');
    if (botao && !botao.classList.contains('mao-pontos') &&
        !botao.classList.contains('mao-alca')) return null;
    return { bloco: bloco, alternar: !botao };
  }
  document.addEventListener('pointerdown', function (ev) {
    var alca = ev.target.closest ? ev.target.closest('.mao-alca') : null;
    var livre = alca ? null : areaLivreMao(ev);
    if (!alca && !livre) return;
    var els = maoElementos();
    if (!els.cartas) return;
    /* v85: o arrasto para no teto das linhas com carta, sem
       passar do cabeçalho — nem na vez dele nem fora dela */
    var lim = maoLimites(els.cartas, els.bloco);
    maoDrag = {
      pointerId: ev.pointerId, startX: ev.clientX, startY: ev.clientY,
      startAltura: els.cartas.offsetHeight || ui.maoAltura || lim.base,
      startScrollLeft: els.cartas.scrollLeft || 0,
      base: lim.base, teto: lim.teto, altura: null, moveu: false,
      livre: !!livre, alternar: !!(livre && livre.alternar), modo: null
    };
    try { (alca || livre.bloco).setPointerCapture(ev.pointerId); }
    catch (e) { /* ok */ }
  });
  document.addEventListener('pointermove', function (ev) {
    if (!maoDrag || ev.pointerId !== maoDrag.pointerId) return;
    var dx = ev.clientX - maoDrag.startX;
    var dy = maoDrag.startY - ev.clientY; // para cima = positivo
    if (!maoDrag.modo) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) <= 4) return;
      /* área livre: gesto para o lado rola a fileira recolhida como
         sempre; gesto vertical sobe/desce o bloco. Na alça, é sempre
         subir/descer. */
      maoDrag.modo = maoDrag.livre && Math.abs(dx) > Math.abs(dy)
        ? 'rolar' : 'redimensionar';
      maoDrag.moveu = true;
    }
    ev.preventDefault();
    var els = maoElementos();
    if (maoDrag.modo === 'rolar') {
      if (els.cartas && !ui.maoExpandida) {
        els.cartas.scrollLeft = maoDrag.startScrollLeft - dx;
      }
      return;
    }
    var altura = Math.min(Math.max(maoDrag.startAltura + dy,
      maoDrag.base), maoDrag.teto);
    maoDrag.altura = altura;
    /* realoca em fileiras assim que abre espaço; qualquer aumento
       acima do original conta como expandida */
    aplicarMao(altura > maoDrag.base, altura);
  }, { passive: false });
  function fimArrastoMao(ev) {
    if (!maoDrag || ev.pointerId !== maoDrag.pointerId) return;
    var drag = maoDrag;
    maoDrag = null;
    if (!drag.moveu) {
      /* toque simples em área livre alterna, como a alça — menos se
         foi o toque que cancela a contagem de finalizar (aí quem
         resolve é o toque na tela, sem alternar junto) */
      if (drag.livre && drag.alternar && ev.type === 'pointerup' &&
          !ui.contagemToqueLivre &&
          !(ui.contagemToqueLivreCancelouAte &&
            Date.now() < ui.contagemToqueLivreCancelouAte)) {
        ui.suppressClickUntil = Date.now() + 400;
        alternarMao();
      }
      return;
    }
    ui.suppressClickUntil = Date.now() + 400;
    if (drag.modo === 'rolar') return; // rolou a fileira, bloco fica
    /* soltou no tamanho original: recolhe de vez; qualquer aumento
       acima dele fica na altura — e só desce sozinho após 8s se
       estiver sobrepondo outro bloco, até deixar de sobrepor (v60) */
    if (drag.altura == null || drag.altura <= drag.base) {
      aplicarMao(false, null);
    } else {
      aplicarMao(true, drag.altura);
    }
  }
  document.addEventListener('pointerup', fimArrastoMao);
  document.addEventListener('pointercancel', fimArrastoMao);

  /* ---------- arrastar cartas na mesa (Pointer Events) ---------- */
  var dragState = null;

  function dropValido(drag, alvo) {
    if (!alvo || !ui.view) return false;
    var view = ui.view;
    var tipo = alvo.getAttribute('data-drop');
    if (drag.kind === 'descarte') return tipo === 'mao';
    if (drag.kind === 'caranguejo') return tipo === 'mao';
    if (drag.kind === 'comprada') {
      if (tipo === 'mao') return true;
      if (tipo === 'pilha' && view.pendingDraw.length > 1) {
        var pile = Number(alvo.getAttribute('data-pile'));
        var e0 = view.discards[0].length === 0;
        var e1 = view.discards[1].length === 0;
        return !(e0 !== e1 && view.discards[pile].length !== 0);
      }
      return false;
    }
    if (drag.kind === 'mao') {
      if (drag.modo === 'reordenar') return false;
      if (tipo === 'pilha') {
        /* arrastar de volta a carta recém-pega do descarte */
        return !!view.canUndoDraw && drag.id === view.canUndoDraw.cardId &&
          Number(alvo.getAttribute('data-pile')) === view.canUndoDraw.pile;
      }
      if (tipo !== 'carta') return false;
      var outra = Number(alvo.getAttribute('data-carta'));
      return outra !== drag.id && !!duoKindOf([drag.id, outra]);
    }
    return false;
  }

  function limparDestaques() {
    document.querySelectorAll('.alvo-ok, .alvo-hover').forEach(function (el) {
      el.classList.remove('alvo-ok');
      el.classList.remove('alvo-hover');
    });
  }

  function destacarAlvos(drag) {
    document.querySelectorAll('[data-drop]').forEach(function (el) {
      if (dropValido(drag, el)) el.classList.add('alvo-ok');
    });
  }

  function alvoSobDedo(x, y) {
    var el = document.elementFromPoint(x, y);
    return el && el.closest ? el.closest('[data-drop]') : null;
  }

  /* v72: arrastar a carta do topo da pilha para a mão vale assim que
     QUALQUER parte da carta arrastada começa a ocupar a área do
     bloco da mão — não importa quanto. Antes a soltura só olhava o
     ponto do dedo (elementFromPoint): com a carta já sobre a mão,
     mas o dedo ainda acima dela, soltar não pegava. Agora vale a
     intersecção do retângulo da carta (o fantasma, centrado no dedo)
     com o bloco da mão; o destaque acende nesse mesmo momento. */
  function retanguloArrasto(drag, x, y) {
    if (drag.ghost) {
      var gr = drag.ghost.getBoundingClientRect();
      return { left: x - gr.width / 2, right: x + gr.width / 2,
        top: y - gr.height / 2, bottom: y + gr.height / 2 };
    }
    var r = drag.origem ? drag.origem.getBoundingClientRect() : null;
    var w = r && r.width ? r.width : 92;
    var h = r && r.height ? r.height : w * 1.4;
    return { left: x - w / 2, right: x + w / 2,
      top: y - h / 2, bottom: y + h / 2 };
  }
  function areaSobreposicao(a, b) {
    var ox = Math.min(a.right, b.right) - Math.max(a.left, b.left);
    var oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    return ox > 0 && oy > 0 ? ox * oy : 0;
  }
  function alvoArrasto(drag, x, y) {
    /* v89: arrastar uma comprada direto para a pilha descarta ela e
       a outra entra na mão sozinha. Entre pilhas vale a de maior
       avanço; pilha proibida (a outra vazia) nunca é alvo.
       v90: as compradas já nascem com a pontinha (20% da altura)
       por cima do baralho e das pilhas, então sobreposição sozinha
       não pode valer descarte — tocar, arrastinho curto ou soltar
       no lugar não descarta nada. A pilha só vira alvo quando:
       (a) o dedo está sobre a parte visível dela (fora da faixa
       coberta pela comprada — ali quem recebe o toque é a
       comprada, que está por cima), ou (b) o arrasto andou pelo
       menos 18px E a carta avançou de verdade sobre a pilha: a
       sobreposição da carta (retângulo dela deslocado pelo arrasto,
       pegue onde pegar) cresceu bem além da sobreposição de
       repouso. Arrastar para baixo/lado errado diminui a
       sobreposição e nunca descarta; arrastar curto para cima, em
       direção à pilha, acende a pilha e soltar descarta.
       v91 (defeito do vídeo dele): soltar a comprada na mão nem
       sempre aceitava. Causa: o alvo era só o ponto do dedo
       (elementFromPoint + closest('[data-drop]')) — sobre uma carta
       já na mão, o alvo mais próximo é a carta (data-drop="carta",
       inválido p/ comprada), não o bloco da mão; e a regra de
       "qualquer parte sobre a mão" da v72 só valia p/ pegar do
       descarte. Mexendo a carta dentro da mão, aceitava nos vãos/
       título/pílula e recusava sobre as cartas. Agora, como no
       descarte: dedo em qualquer ponto do bloco da mão (inclusive
       sobre as cartas dela, título, pílula e bordas) ou qualquer
       parte da carta arrastada sobre o bloco aceita a escolha.
       Só não aceita sobre alvo válido de pilha (dedo na parte
       visível dela) ou claramente fora da mão. */
    if (drag.kind === 'comprada' && ui.view &&
        ui.view.pendingDraw.length >= 1) {
      var sobDedo = alvoSobDedo(x, y);
      if (sobDedo && sobDedo.getAttribute('data-drop') === 'pilha' &&
          dropValido(drag, sobDedo)) return sobDedo;
      var mao = document.querySelector('[data-drop="mao"]');
      if (mao && dropValido(drag, mao)) {
        var elDedo = document.elementFromPoint(x, y);
        var dedoNaMao = !!(elDedo && elDedo.closest &&
          elDedo.closest('[data-drop="mao"]'));
        var c = retanguloArrasto(drag, x, y);
        var m = mao.getBoundingClientRect();
        if (dedoNaMao ||
            (c.left < m.right && c.right > m.left &&
             c.top < m.bottom && c.bottom > m.top)) return mao;
      }
      if (ui.view.pendingDraw.length < 2) return null;
      var dx = x - drag.startX, dy = y - drag.startY;
      if (dx * dx + dy * dy < 18 * 18) return null;
      var origem = drag.origem
        ? drag.origem.getBoundingClientRect() : null;
      if (!origem) return null;
      var carta = { left: origem.left + dx, right: origem.right + dx,
        top: origem.top + dy, bottom: origem.bottom + dy };
      var melhor = null, melhorAvanco = 0;
      document.querySelectorAll('[data-drop="pilha"]').forEach(
        function (pilhaEl) {
          if (!dropValido(drag, pilhaEl)) return;
          var pr = pilhaEl.getBoundingClientRect();
          var avanco = areaSobreposicao(carta, pr) -
            areaSobreposicao(origem, pr);
          if (areaSobreposicao(carta, pr) > 0 && avanco > 600 &&
              avanco > melhorAvanco) {
            melhorAvanco = avanco;
            melhor = pilhaEl;
          }
        });
      if (melhor) return melhor;
      return null;
    }
    if (drag.kind === 'caranguejo') {
      /* v112: o painel é um modal por cima da mão — o ponto do dedo
         cairia no véu do modal, não na mão. O alvo é geométrico:
         dedo dentro do retângulo da mão ou qualquer parte da carta
         arrastada sobre ele (como pegar do descarte). Durante o
         arrasto o véu clareia (classe no modal) para a mão, o
         destaque e a barrinha aparecerem. */
      var maoCrab = document.querySelector('[data-drop="mao"]');
      if (maoCrab && dropValido(drag, maoCrab)) {
        var cCrab = retanguloArrasto(drag, x, y);
        var mCrab = maoCrab.getBoundingClientRect();
        if ((x >= mCrab.left && x <= mCrab.right &&
             y >= mCrab.top && y <= mCrab.bottom) ||
            (cCrab.left < mCrab.right && cCrab.right > mCrab.left &&
             cCrab.top < mCrab.bottom && cCrab.bottom > mCrab.top)) {
          return maoCrab;
        }
      }
      return null;
    }
    if (drag.kind === 'descarte') {
      var maoDesc = document.querySelector('[data-drop="mao"]');
      if (maoDesc && dropValido(drag, maoDesc)) {
        var cDesc = retanguloArrasto(drag, x, y);
        var mDesc = maoDesc.getBoundingClientRect();
        if (cDesc.left < mDesc.right && cDesc.right > mDesc.left &&
            cDesc.top < mDesc.bottom && cDesc.bottom > mDesc.top) {
          return maoDesc;
        }
      }
    }
    return alvoSobDedo(x, y);
  }

  /* v59: reordenar a mão arrastando a carta. Regra do conflito com
     baixar dupla: soltar no CENTRO da carta do par baixa a dupla,
     como hoje; soltar nas bordas, nos vãos entre cartas ou nas
     pontas reordena — a barrinha dourada mostra onde vai encaixar.
     Fora da fase de ação (modo 'reordenar') não há dupla para baixar
     e vale a trava de direção (v103/item 119): recolhida, os
     primeiros ~11px decidem — horizontal dominante rola a fileira
     sobre a carta mesmo (o swipe de espiada não reordena sem
     querer), vertical dominante (para cima ou para baixo) pega a
     carta e aí o movimento para o lado reordena livre; expandida,
     horizontal pega e vertical rola as fileiras, como já era.
     Embaralhando no roubo, qualquer direção pega direto. Rolar a
     fileira recolhida pela área livre/espaços continua valendo.
     As baixadas não têm arrasto e não mexem. */
  function botoesMao() {
    return Array.prototype.slice.call(
      document.querySelectorAll('.mao-rolavel .carta-botao[data-carta]'));
  }
  /* onde a carta encaixaria se soltasse aqui: índice na mão + a
     fileira (p/ desenhar a barrinha), ou null fora da área da mão */
  function insercaoMao(x, y) {
    var cartasEl = document.querySelector('.mao-rolavel');
    if (!cartasEl) return null;
    var cr = cartasEl.getBoundingClientRect();
    if (x < cr.left - 10 || x > cr.right + 10 ||
        y < cr.top - 10 || y > cr.bottom + 10) return null;
    var botoes = botoesMao();
    if (!botoes.length) return null;
    var rects = botoes.map(function (b) { return b.getBoundingClientRect(); });
    var fileiras = [];
    rects.forEach(function (r, i) {
      var f = fileiras[fileiras.length - 1];
      if (!f || Math.abs(r.top - f.top) > r.height / 2) {
        f = { top: r.top, bottom: r.bottom, itens: [] };
        fileiras.push(f);
      }
      f.itens.push(i);
      f.bottom = Math.max(f.bottom, r.bottom);
    });
    var fileira = fileiras[0];
    fileiras.forEach(function (f) { if (y >= f.top) fileira = f; });
    var idx = fileira.itens[fileira.itens.length - 1] + 1;
    for (var k = 0; k < fileira.itens.length; k++) {
      var r = rects[fileira.itens[k]];
      if (x < r.left + r.width / 2) { idx = fileira.itens[k]; break; }
    }
    return { index: idx, cartasEl: cartasEl, rects: rects,
      fileira: fileira, containerRect: cr };
  }
  /* v91: onde a comprada encaixaria na mão se soltasse aqui —
     como insercaoMao, mas sem exigir o dedo dentro da fileira:
     soltando sobre o título, a pílula ou a borda do bloco, vale a
     fileira mais próxima e a posição pelo x do dedo. Mão vazia:
     posição 0 (sem barrinha para desenhar). */
  function insercaoComprada(x, y) {
    var cartasEl = document.querySelector('.mao-rolavel');
    var botoes = botoesMao();
    if (!cartasEl || !botoes.length) return { index: 0, rects: [] };
    var rects = botoes.map(function (b) { return b.getBoundingClientRect(); });
    var fileiras = [];
    rects.forEach(function (r, i) {
      var f = fileiras[fileiras.length - 1];
      if (!f || Math.abs(r.top - f.top) > r.height / 2) {
        f = { top: r.top, bottom: r.bottom, itens: [] };
        fileiras.push(f);
      }
      f.itens.push(i);
      f.bottom = Math.max(f.bottom, r.bottom);
    });
    var fileira = fileiras[0], menorDist = Infinity;
    fileiras.forEach(function (f) {
      var dist = y < f.top ? f.top - y : y > f.bottom ? y - f.bottom : 0;
      if (dist < menorDist) { menorDist = dist; fileira = f; }
    });
    var idx = fileira.itens[fileira.itens.length - 1] + 1;
    for (var k = 0; k < fileira.itens.length; k++) {
      var r = rects[fileira.itens[k]];
      if (x < r.left + r.width / 2) { idx = fileira.itens[k]; break; }
    }
    return { index: idx, cartasEl: cartasEl, rects: rects,
      fileira: fileira, containerRect: cartasEl.getBoundingClientRect() };
  }
  function mostrarInsercao(ins) {
    var drag = dragState;
    if (!drag) return;
    if (!ins || !ins.rects || !ins.rects.length) {
      if (drag.insercaoEl) drag.insercaoEl.style.display = 'none';
      drag.insercao = ins ? ins.index : null;
      return;
    }
    if (!drag.insercaoEl) {
      drag.insercaoEl = document.createElement('div');
      drag.insercaoEl.className = 'mao-insercao';
      drag.insercaoEl.setAttribute('aria-hidden', 'true');
      ins.cartasEl.appendChild(drag.insercaoEl);
    }
    var el = drag.insercaoEl;
    if (el.parentNode !== ins.cartasEl) ins.cartasEl.appendChild(el);
    var x = ins.index < ins.rects.length
      ? ins.rects[ins.index].left - 5
      : ins.rects[ins.rects.length - 1].right + 5;
    el.style.display = '';
    el.style.left = Math.round(x - ins.containerRect.left +
      ins.cartasEl.scrollLeft - 2) + 'px';
    el.style.top = Math.round(ins.fileira.top - ins.containerRect.top +
      ins.cartasEl.scrollTop) + 'px';
    el.style.height = Math.round(ins.fileira.bottom - ins.fileira.top) + 'px';
    drag.insercao = ins.index;
  }
  /* centro da carta do par = baixar dupla (só na fase de ação) */
  function duoNoCentro(drag, x, y) {
    if (drag.modo === 'reordenar') return null;
    var alvo = alvoSobDedo(x, y);
    if (!alvo || alvo.getAttribute('data-drop') !== 'carta' ||
        !dropValido(drag, alvo)) return null;
    var r = alvo.getBoundingClientRect();
    var margem = r.width * 0.27;
    return x >= r.left + margem && x <= r.right - margem &&
      y >= r.top && y <= r.bottom ? alvo : null;
  }
  /* perto da borda da área da mão, a fileira rola sozinha para dar
     para soltar a carta mais longe sem soltar o dedo */
  function autoRolarMao() {
    var drag = dragState;
    if (!drag || !drag.ativo || drag.kind !== 'mao') return;
    var cartasEl = document.querySelector('.mao-rolavel');
    if (!cartasEl) return;
    var cr = cartasEl.getBoundingClientRect();
    var rolou = false;
    if (cartasEl.scrollWidth > cartasEl.clientWidth) {
      if (drag.lastX < cr.left + 38 && cartasEl.scrollLeft > 0) {
        cartasEl.scrollLeft -= 9; rolou = true;
      } else if (drag.lastX > cr.right - 38 &&
          cartasEl.scrollLeft < cartasEl.scrollWidth - cartasEl.clientWidth) {
        cartasEl.scrollLeft += 9; rolou = true;
      }
    }
    if (ui.maoExpandida &&
        cartasEl.scrollHeight > cartasEl.clientHeight) {
      if (drag.lastY < cr.top + 38 && cartasEl.scrollTop > 0) {
        cartasEl.scrollTop -= 9; rolou = true;
      } else if (drag.lastY > cr.bottom - 38 &&
          cartasEl.scrollTop < cartasEl.scrollHeight - cartasEl.clientHeight) {
        cartasEl.scrollTop += 9; rolou = true;
      }
    }
    if (rolou && !drag.duoAlvo) {
      mostrarInsercao(insercaoMao(drag.lastX, drag.lastY));
    }
  }

  function encerrarArrasto() {
    if (dragState && dragState.ghost) dragState.ghost.remove();
    if (dragState && dragState.insercaoEl) dragState.insercaoEl.remove();
    if (dragState && dragState.autoTimer) {
      clearInterval(dragState.autoTimer);
    }
    if (dragState && dragState.origem) {
      dragState.origem.classList.remove('arrastando-origem');
    }
    document.body.classList.remove('arrastando');
    if ($modal) $modal.classList.remove('crab-arrastando');
    limparDestaques();
    dragState = null;
  }

  /* v91: firma a escolha (keepCard) mantendo a carta na posição da
     mão onde ela foi solta tracejada: depois do keepCard (que junta
     no fim), reordena a mão com ela encaixada na posição — mesma
     ação reorderHand de sempre, protocolo inalterado, e reordenar
     não reinicia contagem/espera (mesmaChaveFinalizacao). Sem
     posição ou posição no fim, nada muda. */
  function confirmarEscolha(keepId, pile, pos) {
    var ordemAntes = ui.view ? ui.view.yourHand.slice() : [];
    doAction({ type: 'keepCard', cardId: keepId, pile: pile });
    if (pos == null || pos >= ordemAntes.length) return;
    var v = ui.view;
    if (!v || v.pendingDraw.length ||
        v.yourHand.indexOf(keepId) === -1) return;
    var ordem = ordemAntes.slice();
    ordem.splice(Math.max(0, pos), 0, keepId);
    if (ordem.join(',') !== v.yourHand.join(',')) {
      doAction({ type: 'reorderHand', order: ordem });
    }
  }

  function soltarCarta(drag, alvo, x, y) {
    var view = ui.view;
    if (!view) return;
    if (drag.kind === 'mao') {
      /* centro do par baixa a dupla; pilha devolve a recém-pega;
         bordas/vãos/pontas da mão reordenam (v59) */
      var duo = duoNoCentro(drag, x, y);
      if (duo) {
        doAction({ type: 'playDuo',
          cards: [drag.id, Number(duo.getAttribute('data-carta'))] });
        return;
      }
      if (alvo && alvo.getAttribute('data-drop') === 'pilha' &&
          dropValido(drag, alvo)) {
        doAction({ type: 'undoDraw' });
        return;
      }
      var ins = insercaoMao(x, y);
      if (!ins) return;
      var atual = view.yourHand.indexOf(drag.id);
      if (atual === -1 || ins.index === atual ||
          ins.index === atual + 1) return; // soltou onde já estava
      var ordem = view.yourHand.filter(function (id) {
        return id !== drag.id;
      });
      ordem.splice(ins.index > atual ? ins.index - 1 : ins.index,
        0, drag.id);
      /* v66: embaralhando para o roubo, reordenar na mão é o
         embaralhar manual — vai como sharkShuffle (só a vítima, só
         nessa fase; ordem replicada igual). Fora disso, reorderHand
         de sempre. Protocolo inalterado. */
      var peSoltar = view.pendingEffect;
      var embaralhandoSoltar = !!(peSoltar && peSoltar.kind === 'shark' &&
        peSoltar.phase === 'shuffle' &&
        peSoltar.targetId === view.youId);
      doAction({ type: embaralhandoSoltar ? 'sharkShuffle' : 'reorderHand',
        order: ordem });
      return;
    }
    if (drag.kind === 'caranguejo') {
      /* v112: soltou sobre a mão — forma a mesma contagem de 3s do
         toque, guardando a posição indicada; soltou fora, não toma
         a carta e o painel continua aberto para escolher outra */
      if (alvo && alvo.getAttribute('data-drop') === 'mao') {
        selecionarCrab(drag.pile, drag.id,
          insercaoComprada(x, y).index);
      }
      return;
    }
    if (!dropValido(drag, alvo)) return;
    var tipo = alvo.getAttribute('data-drop');
    if (drag.kind === 'descarte' && tipo === 'mao') {
      doAction({ type: 'takeDiscard', pile: drag.pile });
    } else if (drag.kind === 'comprada' && tipo === 'mao') {
      /* v91: aceita em qualquer ponto do bloco da mão e a
         tracejada encaixa na posição indicada pelo arrasto */
      var insComprada = insercaoComprada(x, y);
      if (view.pendingDraw.length === 1) {
        confirmarEscolha(drag.id, 0, insComprada.index);
      } else {
        ui.keepChoice = drag.id;
        ui.keepChoicePos = insComprada.index;
        ui.descartarPilha = null;
        render();
      }
    } else if (drag.kind === 'comprada' && tipo === 'pilha') {
      /* v89: descartou direto, sem escolher antes — a outra é a da
         mão e entra sozinha (mesma ação keepCard de sempre).
         Arrastando a que esperava (já havia escolha tracejada na
         mão), a posição dela na mão se mantém ao firmar (v91) */
      var fica = view.pendingDraw.filter(function (id) { return id !== drag.id; })[0];
      if (ui.keepChoice == null) guardarVooCartaFica(fica);
      confirmarEscolha(fica, Number(alvo.getAttribute('data-pile')),
        ui.keepChoice === fica ? ui.keepChoicePos : null);
    }
  }

  /* Segurar (~450 ms) numa carta da pilha amplia; arrastar arrasta e
     toque rápido pega — o segurar cancela se o dedo andar ou soltar. */
  var longPress = null;
  function cancelarLongPress() {
    if (longPress) clearTimeout(longPress.timer);
    longPress = null;
  }
  document.addEventListener('pointerdown', function (ev) {
    var alvoLp = ev.target.closest
      ? ev.target.closest('[data-longpress-pile], [data-longpress-card]')
      : null;
    if (alvoLp && !alvoLp.disabled) {
      cancelarLongPress();
      var pileLp = alvoLp.getAttribute('data-longpress-pile');
      var cardLp = alvoLp.getAttribute('data-longpress-card');
      longPress = {
        pointerId: ev.pointerId, startX: ev.clientX, startY: ev.clientY,
        timer: setTimeout(function () {
          longPress = null;
          if (dragState && !dragState.ativo) encerrarArrasto();
          ui.suppressPileClickUntil = Date.now() + 800;
          if (pileLp != null) openPileZoom(Number(pileLp), null);
          else openCardZoom(Number(cardLp));
        }, 450)
      };
    }
    if (dragState) return;
    var el = ev.target.closest ? ev.target.closest('[data-drag-ok="1"]') : null;
    if (!el || el.disabled) return;
    var img = el.querySelector('img');
    dragState = {
      kind: el.getAttribute('data-drag'),
      modo: el.getAttribute('data-drag-modo'),
      embaralhando: el.getAttribute('data-drag-embaralhando') === '1',
      id: el.getAttribute('data-id') != null ? Number(el.getAttribute('data-id')) : null,
      pile: el.getAttribute('data-pile') != null ? Number(el.getAttribute('data-pile')) : null,
      origem: el,
      imgSrc: img ? img.src : null,
      startX: ev.clientX, startY: ev.clientY,
      lastX: ev.clientX, lastY: ev.clientY,
      ativo: false, rolando: false, ghost: null, pointerId: ev.pointerId,
      insercao: null, insercaoEl: null, duoAlvo: null, autoTimer: null
    };
  });

  document.addEventListener('pointermove', function (ev) {
    if (longPress && ev.pointerId === longPress.pointerId) {
      var ldx = ev.clientX - longPress.startX;
      var ldy = ev.clientY - longPress.startY;
      if (ldx * ldx + ldy * ldy > 100) cancelarLongPress(); // virou arrasto
    }
    if (!dragState || ev.pointerId !== dragState.pointerId) return;
    var dx = ev.clientX - dragState.startX;
    var dy = ev.clientY - dragState.startY;
    if (!dragState.ativo) {
      /* v103/item 119 (meio-termo escolhido por ele): fora da fase
         de ação, na fileira recolhida os primeiros ~11px do gesto
         decidem — horizontal dominante rola a fileira (sobre a
         carta inclusive, sem reordenar sem querer), vertical
         dominante (para baixo OU para cima) pega a carta, e aí
         mover para o lado reordena livre com a barrinha. Na mão
         expandida continua como já era (lado pega, cima/baixo
         rola as fileiras, decisão aos 8px); na fase de ação e
         embaralhando no roubo, qualquer direção pega direto. */
      var travaRecolhida = dragState.modo === 'reordenar' &&
        !dragState.embaralhando && !ui.maoExpandida;
      /* v112: no painel do caranguejo a decisão espera 12px —
         para cima rola a grade, para baixo/lado pega a carta */
      var limiarArrasto = travaRecolhida ? 121
        : dragState.kind === 'caranguejo' ? 144 : 64;
      if (dx * dx + dy * dy < limiarArrasto) {
        return; // ainda é toque / direção não decidida
      }
      if (dragState.kind === 'caranguejo' && !dragState.rolando &&
          dy < -12 && Math.abs(dy) > Math.abs(dx)) {
        /* v112: arrastar para cima dentro do painel rola a grade
           para ver as cartas de baixo (a grade não rola sozinha com
           touch-action: none do arrasto); para baixo/lado pega a
           carta para levar à mão, que fica embaixo */
        dragState.rolando = true;
      }
      if (dragState.modo === 'reordenar' && !dragState.rolando) {
        var pegou = dragState.embaralhando ? true
          : ui.maoExpandida ? Math.abs(dx) > Math.abs(dy)
          : Math.abs(dy) >= Math.abs(dx);
        if (!pegou) dragState.rolando = true;
      }
      if (dragState.rolando) {
        ev.preventDefault();
        if (dragState.kind === 'caranguejo') {
          var gradeCrab = document.querySelector('.crab-grade');
          if (gradeCrab) {
            gradeCrab.scrollTop -= ev.clientY - dragState.lastY;
          }
          dragState.lastX = ev.clientX;
          dragState.lastY = ev.clientY;
          return;
        }
        var cartasEl = document.querySelector('.mao-rolavel');
        if (cartasEl) {
          if (ui.maoExpandida) {
            cartasEl.scrollTop -= ev.clientY - dragState.lastY;
          } else {
            cartasEl.scrollLeft -= ev.clientX - dragState.lastX;
          }
        }
        dragState.lastX = ev.clientX;
        dragState.lastY = ev.clientY;
        return;
      }
      dragState.ativo = true;
      document.body.classList.add('arrastando');
      if (dragState.kind === 'caranguejo' && $modal) {
        $modal.classList.add('crab-arrastando');
      }
      dragState.origem.classList.add('arrastando-origem');
      if (dragState.imgSrc) {
        var ghost = document.createElement('img');
        ghost.src = dragState.imgSrc;
        ghost.className = 'carta-fantasma';
        ghost.draggable = false;
        document.body.appendChild(ghost);
        dragState.ghost = ghost;
      }
      destacarAlvos(dragState);
      if (dragState.kind === 'mao') {
        dragState.autoTimer = setInterval(autoRolarMao, 50);
      }
    }
    ev.preventDefault();
    dragState.lastX = ev.clientX;
    dragState.lastY = ev.clientY;
    if (dragState.ghost) {
      /* v103: fantasma movido por transform (translate3d), não por
         left/top — left/top repinta a sombra grande a cada frame;
         transform só recomponha na GPU e acompanha o dedo sem
         atraso. Mesma aparência: centrado, escala e inclinação
         de sempre. */
      dragState.ghost.style.transform = 'translate3d(' +
        ev.clientX + 'px,' + ev.clientY + 'px,0) ' +
        'translate(-50%,-50%) scale(1.06) rotate(-2deg)';
    }
    var alvo = alvoArrasto(dragState, ev.clientX, ev.clientY);
    document.querySelectorAll('.alvo-hover').forEach(function (el) {
      if (el !== alvo) el.classList.remove('alvo-hover');
    });
    if (dragState.kind === 'mao') {
      /* centro do par destaca a dupla; fora dele, a barrinha de
         encaixe da reordenação; pilha de devolver destaca como hoje */
      dragState.duoAlvo = duoNoCentro(dragState, ev.clientX, ev.clientY);
      if (dragState.duoAlvo) {
        dragState.duoAlvo.classList.add('alvo-hover');
        mostrarInsercao(null);
      } else if (alvo && alvo.getAttribute('data-drop') === 'pilha' &&
          dropValido(dragState, alvo)) {
        alvo.classList.add('alvo-hover');
        mostrarInsercao(null);
      } else {
        mostrarInsercao(insercaoMao(ev.clientX, ev.clientY));
      }
    } else if (dragState.kind === 'comprada' ||
        dragState.kind === 'caranguejo') {
      /* v91: sobre a mão, destaque do bloco + barrinha mostrando
         onde a tracejada vai encaixar, sem piscar ao mexer dentro
         dela; sobre a pilha, destaque da pilha como antes */
      if (alvo && dropValido(dragState, alvo)) {
        alvo.classList.add('alvo-hover');
      }
      mostrarInsercao(alvo &&
        alvo.getAttribute('data-drop') === 'mao'
        ? insercaoComprada(ev.clientX, ev.clientY) : null);
    } else if (alvo && dropValido(dragState, alvo)) {
      alvo.classList.add('alvo-hover');
    }
  }, { passive: false });

  function fimArrasto(ev) {
    if (longPress && ev.pointerId === longPress.pointerId) {
      cancelarLongPress(); // soltou antes de ampliar: toque normal
    }
    if (!dragState || ev.pointerId !== dragState.pointerId) return;
    var drag = dragState;
    if (drag.ativo) {
      ui.suppressClickUntil = Date.now() + 400;
      var alvo = ev.type === 'pointerup'
        ? alvoArrasto(drag, ev.clientX, ev.clientY) : null;
      encerrarArrasto();
      if (ev.type === 'pointerup') {
        soltarCarta(drag, alvo, ev.clientX, ev.clientY);
      }
    } else {
      /* rolou a fileira/fileiras: o clique que vem depois não seleciona */
      if (drag.rolando) ui.suppressClickUntil = Date.now() + 400;
      encerrarArrasto();
    }
  }
  document.addEventListener('pointerup', fimArrasto);
  document.addEventListener('pointercancel', fimArrasto);

  /* v87: efeito de toque nas cartas e no baralho — a carta afunda de
     leve (escala/sombra/contorno dourado, classe .tocada) e o aparelho
     vibra rapidinho onde dá (Android; no iPhone a página não vibra).
     Só visual: não dispara ação, não cancela contagem (quem cancela
     continua sendo o toque na tela) e some ao arrastar ou soltar. */
  var toqueCarta = null;
  document.addEventListener('pointerdown', function (ev) {
    if (!ev.target.closest) return;
    var el = ev.target.closest('.carta-botao');
    if (!el || el.disabled) return;
    el.classList.add('tocada');
    toqueCarta = { el: el, pointerId: ev.pointerId,
      startX: ev.clientX, startY: ev.clientY };
    if (navigator.vibrate) {
      try { navigator.vibrate(12); } catch (e) { /* ok */ }
    }
  }, true);
  document.addEventListener('pointermove', function (ev) {
    if (!toqueCarta || ev.pointerId !== toqueCarta.pointerId) return;
    var dx = ev.clientX - toqueCarta.startX;
    var dy = ev.clientY - toqueCarta.startY;
    if (dx * dx + dy * dy > 100) { // virou arrasto: efeito sai
      toqueCarta.el.classList.remove('tocada');
      toqueCarta = null;
    }
  }, true);
  function fimToqueCarta(ev) {
    if (!toqueCarta || ev.pointerId !== toqueCarta.pointerId) return;
    toqueCarta.el.classList.remove('tocada');
    toqueCarta = null;
  }
  document.addEventListener('pointerup', fimToqueCarta, true);
  document.addEventListener('pointercancel', fimToqueCarta, true);
  document.addEventListener('contextmenu', function (ev) {
    if (ev.target.closest &&
        ev.target.closest('[data-longpress-pile], [data-longpress-card]')) {
      ev.preventDefault(); // segurar no celular não abre menu do navegador
    }
  });

  /* ---------- sair da sala (igual para todos) ---------- */
  function limparHashConvite() {
    try {
      history.replaceState(null, '', location.pathname + location.search);
    } catch (e) { /* ok */ }
  }
  function voltarAoInicio() {
    pararFinalizacao(); // sair no meio da contagem: nada é enviado
    pararCrabSel();
    pararEsperaMao(); pararDescidaMao(); // mão expandida espera na mesa
    cancelCodeLookup();
    stopRelay();
    ui.role = null; ui.view = null; ui.myId = null; ui.state = null;
    ui.peer = null;
    ui.pendingInvite = null; ui.disconnected = false;
    ui.inicioAberto = null; ui.inicioCodigo = '';
    ui.selected = []; ui.keepChoice = null; ui.keepChoicePos = null;
    ui.descartarPilha = null;
    pararAnimacaoCompra(); limparClonesCompra(); // v108: sem clone órfão
    /* próxima sala começa pelo código, sem QR Code de cara */
    ui.qrAberto = false;
    /* v97: voltar ao início zera a detecção de fim de rodada —
       reentrar numa rodada já encerrada não anuncia de novo */
    ui.fimRodadaFaseAnterior = null; ui.fimRodadaAnunciada = null;
    ui.podioAnimado = null; removerRevelacao(); ui.podioTela = null;
    if (ui.topoTimer) clearTimeout(ui.topoTimer);
    ui.topoTimer = null; ui.topoChave = null; ui.topoExpandido = false;
    limparHashConvite();
    closeModal();
    renderHome();
    verificarAtualizacao(true); // v131: fora da partida, atualiza se houver nova
  }
  function confirmarSair() {
    var naSala = ui.view && ui.view.phase === 'lobby';
    openModal('<h2>Sair da sala?</h2>' +
      '<p class="legenda">' + (naSala
        ? 'Você sai da sala e os outros continuam nela. Pode entrar em ' +
          'outra sala ou criar a sua.'
        : 'Você volta à tela inicial e os outros continuam a partida. ' +
          'Se for a sua vez, ela espera você voltar pelo mesmo código.') +
      '</p>' +
      '<button class="botao alerta" data-action="confirmar-sair">Sair</button>' +
      '<button class="botao fantasma" data-action="fechar-modal">Ficar</button>');
  }
  function sairDaSala() {
    var relay = ui.relay;
    var view = ui.view;
    var outrosPresentes = view && view.players.some(function (p) {
      return p.id !== ui.myId && p.connected;
    });
    if (ui.peer && ui.peer.joined && view && view.phase === 'lobby') {
      if (view.players.length > 1) {
        /* ainda na sala: sair tira meu nome da lista dos outros */
        ui.peer.doAction({ type: 'removePlayer', targetId: ui.myId });
      }
      apagarPartidasSalvas();
    }
    if (ui.peer) ui.peer.announceLeave();
    /* último a sair apaga o convite retido do código; se há outros
       presentes, o código continua valendo para quem voltar */
    if (!outrosPresentes) clearRoomCode(relay);
    openModal('<h2>Saindo…</h2><p class="legenda">Um instante.</p>');
    /* dá tempo de o aviso sair antes de desconectar */
    setTimeout(function () {
      voltarAoInicio();
      toast('Você saiu da sala. Os outros continuam jogando.');
    }, relay && relay.mqtt && relay.mqtt.connected ? 600 : 50);
  }

  /* ---------- eventos ---------- */
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) {
      /* v121: congela voo da compra e cascata das pílulas */
      aoOcultarAnimacoes();
      return;
    }
    republicarCodigoComFrequencia(ui.relay, 30000);
    verificarAtualizacao(false); // v131: voltou para a tela, confere versão
    /* v121: voltou no meio — reapresenta o que não foi visto */
    aoVoltarAnimacoes();
    /* v82: voltou para a aba depois dos 2 minutos esperando
       decidir: a contagem final de 3s começa agora */
    if (ui.view && ui.declararEspera) render();
  });
  /* v121: tocar numa carta durante o voo da compra escolhe
     aquela na hora, sem esperar pousar (captura, antes do
     clique; o clique seguinte é suprimido para não decidir
     duas vezes) */
  document.addEventListener('pointerdown', function (ev) {
    if (toqueDuranteVooCompra(ev.clientX, ev.clientY)) {
      ui.suppressClickUntil = Date.now() + 500;
      ev.preventDefault();
      ev.stopPropagation();
    }
  }, true);
  /* contagem de finalizar: toque fora de botões desfaz/cancela, e
     esse toque não executa outra coisa (captura, antes de tudo).
     v82/item 90: toque num botão de verdade — Usar/Agora não da
     sugestão de dupla, STOP/ÚLTIMA CHANCE, Baixar dupla, Sair,
     cabeçalho, modal — executa aquele botão na hora, sem ser
     consumido pelo cancelar (senão parecia que não apertou).
     Cartas (mão, pilhas, baralho, compradas) continuam sendo
     toque-na-tela: desfaz/cancela como sempre. */
  document.addEventListener('pointerdown', function (ev) {
    if (!ui.finalizando) return;
    /* arrastar a alça da mão (v55), tocar no título/pop-up do
       "Como jogar" (v56) e espiar os jogadores (v60) não cancelam
       a contagem */
    if (ev.target.closest &&
        ev.target.closest('.mao-alca, #titulo-botao, #titulo-popup, ' +
          '.jogadores-botao, .jogadores-popup, .roubo-aviso, ' +
          '.video-jogador')) return;
    var botaoReal = ev.target.closest
      ? ev.target.closest('button, a, input, select, textarea, ' +
          '[data-action]')
      : null;
    if (botaoReal && !botaoReal.disabled &&
        !(botaoReal.classList &&
          botaoReal.classList.contains('carta-botao')) &&
        botaoReal.getAttribute('data-action') !== 'alternar-topo') {
      return; // o clique do botão acontece normalmente, uma vez só
    }
    /* v59: área livre do bloco da mão — toque simples continua
       cancelando a contagem, mas arrasto vertical sobe/desce o bloco
       sem cancelar, igual à alça; decide no movimento/soltar */
    if (areaLivreMao(ev)) {
      ui.contagemToqueLivre = { pointerId: ev.pointerId,
        startX: ev.clientX, startY: ev.clientY };
      return;
    }
    ev.preventDefault();
    ev.stopPropagation();
    desfazerFinalizacao();
  }, true);
  document.addEventListener('pointermove', function (ev) {
    var pendente = ui.contagemToqueLivre;
    if (!pendente || ev.pointerId !== pendente.pointerId) return;
    var dx = ev.clientX - pendente.startX;
    var dy = ev.clientY - pendente.startY;
    /* virou arrasto vertical do bloco: a contagem segue */
    if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) {
      ui.contagemToqueLivre = null;
    }
  }, true);
  function fimToqueLivreContagem(ev) {
    var pendente = ui.contagemToqueLivre;
    if (!pendente || ev.pointerId !== pendente.pointerId) return;
    ui.contagemToqueLivre = null;
    if (ev.type !== 'pointerup' || !ui.finalizando) return;
    /* foi toque (ou rolagem para o lado): cancela como toque na tela,
       sem alternar o bloco junto */
    ui.suppressClickUntil = Date.now() + 400;
    ui.contagemToqueLivreCancelouAte = Date.now() + 400;
    desfazerFinalizacao();
  }
  document.addEventListener('pointerup', fimToqueLivreContagem, true);
  document.addEventListener('pointercancel', fimToqueLivreContagem, true);
  /* v63: dedo dentro da janelinha dos jogadores segura a contagem
     de sumir; ao soltar, os ~4 segundos recomeçam */
  document.addEventListener('pointerdown', function (ev) {
    if (ui.jogadoresAberto && ev.target.closest &&
        ev.target.closest('.jogadores-popup')) {
      pararTimerJogadores();
      ui.jogadoresSaindo = false;
      var pop = document.querySelector('.jogadores-popup');
      if (pop) pop.classList.remove('saindo');
    }
  });
  document.addEventListener('pointerup', function (ev) {
    if (ui.jogadoresAberto && ev.target.closest &&
        ev.target.closest('.jogadores-popup')) {
      agendarFecharJogadores();
    }
  });
  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape' && $modal.classList.contains('aberto')) {
      closeModal();
    } else if (ev.key === 'Escape') {
      fecharPopupTitulo();
      if (ui.jogadoresAberto || ui.pontosAberto) {
        fecharJogadores(false);
        ui.pontosAberto = false;
        render();
      }
    } else if ((ev.key === 'Enter' || ev.key === ' ') && ev.target.closest &&
        ev.target.closest('[data-action="alternar-topo"]') &&
        !ev.target.closest('[data-action="sair"]') &&
        !ev.target.closest('[data-action="alternar-jogadores"]')) {
      ev.preventDefault();
      alternarTopoPopup();
    }
  });
  document.addEventListener('click', function (ev) {
    if (ev.target.closest && ev.target.closest('#status-bolinha')) {
      var st = statusConexaoAtual();
      if (st) toast(st.texto, 1500);
      return;
    }
    if (ev.target === $modal) {
      if (ui.crabSel) {
        var pilhaSel = ui.crabSel.pile;
        pararCrabSel();
        openPileZoom(pilhaSel);
      } else closeModal();
      return;
    }
    if (Date.now() < ui.suppressClickUntil) return;
    if (ev.target.closest &&
        !ev.target.closest('#titulo-botao, #titulo-popup')) {
      fecharPopupTitulo();
    }
    if (ui.pontosAberto && ev.target.closest &&
        !ev.target.closest('.pontos-balao') &&
        !ev.target.closest('[data-action="ver-pontos"]')) {
      ui.pontosAberto = false;
      render();
    }
    /* v60: toque fora fecha a janelinha dos jogadores */
    if (ui.jogadoresAberto && ev.target.closest &&
        !ev.target.closest('.jogadores-popup') &&
        !ev.target.closest('[data-action="alternar-jogadores"]')) {
      fecharJogadores(false);
      render();
    }
    /* v63: interagir dentro da janelinha reinicia os ~4s */
    if (ui.jogadoresAberto && ev.target.closest &&
        ev.target.closest('.jogadores-popup')) {
      agendarFecharJogadores();
    }
    var el = ev.target.closest('[data-action]');
    /* soltar depois de segurar não pega a carta, mas tocar na fileira da
       carta ampliada funciona na hora */
    if (el && (el.hasAttribute('data-longpress-pile') ||
        el.hasAttribute('data-longpress-card')) &&
        Date.now() < (ui.suppressPileClickUntil || 0)) {
      ui.suppressPileClickUntil = 0; // só o clique de soltar é suprimido
      return;
    }
    if (!el || el.disabled) return;
    /* v129/item 147: botão cinza por falta de nome recebe o toque só
       para avisar e focar o campo do nome — a ação não executa.
       Vale para Criar uma sala, Entrar (código), Ler QR Code e
       Entrar na sala (convite), inclusive pelo teclado (Enter/
       Espaço num botão focado também cai aqui). */
    if (el.hasAttribute && el.hasAttribute('data-exige-nome') &&
        !nomePreenchido()) {
      ev.preventDefault();
      avisarFaltaNome();
      return;
    }
    var action = el.getAttribute('data-action');
    var id = el.getAttribute('data-id');
    var pile = el.getAttribute('data-pile');
    switch (action) {
      case 'nome-preset': {
        var input = document.getElementById('nome');
        if (input) {
          input.value = el.getAttribute('data-nome');
          saveName();
          atualizarSeletorCorInicial();
        }
        break;
      }
      case 'abrir-cor-inicial':
        /* v104: na tela inicial o círculo abre a fileira de cores
           embaixo do nome (uma expansão por vez); na tela do
           convite continua a janelinha de sempre */
        if (!ui.role && !ui.pendingInvite &&
            document.querySelector('[data-inicio-painel="cores"]')) {
          alternarInicio('cores');
        } else {
          openColorPickerInicial();
        }
        break;
      case 'cor-inicial-fileira': {
        var corFileira = el.getAttribute('data-cor');
        if (corFileira) {
          ui.corInicial = corFileira;
          ui.corInicialManual = true;
          try { localStorage.setItem('ssp-cor', corFileira); }
          catch (e) { /* ok */ }
          atualizarSeletorCorInicial();
          document.querySelectorAll('.cor-fileira-opcao').forEach(
            function (opcao) {
              var ehAtual = opcao.getAttribute('data-cor') === corFileira;
              opcao.classList.toggle('atual', ehAtual);
            });
        }
        break;
      }
      case 'alternar-inicio':
        alternarInicio(id);
        break;
      case 'cor-inicial': {
        var corEscolhida = el.getAttribute('data-cor');
        if (corEscolhida) {
          ui.corInicial = corEscolhida;
          ui.corInicialManual = true;
          try { localStorage.setItem('ssp-cor', corEscolhida); } catch (e) { /* ok */ }
          closeModal();
          atualizarSeletorCorInicial();
        }
        break;
      }
      case 'criar-sala':
        criarSala();
        break;
      case 'nome-preset-entrar': {
        /* tocar no nome já entra na sala do convite */
        var inputConvite = document.getElementById('nome');
        if (inputConvite) inputConvite.value = el.getAttribute('data-nome');
        atualizarBotoesNome();
        if (ui.pendingInvite) acceptInvite(ui.pendingInvite);
        break;
      }
      case 'entrar-convite':
        if (ui.pendingInvite) acceptInvite(ui.pendingInvite);
        break;
      case 'ignorar-convite':
        ui.pendingInvite = null;
        try {
          history.replaceState(null, '', location.pathname + location.search);
        } catch (e) { /* ok */ }
        renderHome();
        break;
      case 'mostrar-convite':
        publishRoomCode(ui.relay); // código fresco antes de compartilhar
        openInviteModal();
        break;
      case 'atualizar-codigo': {
        var codigoAtual = ui.relay && ui.relay.roomCode;
        openModal('<h2>Gerar um código novo?</h2>' +
          '<p class="legenda">O código <strong>' + esc(codigoAtual || '') +
          '</strong> deixa de valer e um código novo passa a valer para ' +
          'esta mesma sala. Quem já está na sala continua jogando, sem ' +
          'cair. Mande o código novo para quem for entrar.</p>' +
          '<button class="botao grande" ' +
          'data-action="confirmar-atualizar-codigo">Gerar código novo</button>' +
          '<button class="botao fantasma" data-action="fechar-modal">' +
          'Cancelar</button>');
        break;
      }
      case 'confirmar-atualizar-codigo':
        gerarNovoCodigo();
        break;
      case 'escolher-sala-codigo': {
        var candidatos = ui.codigoCandidatos;
        var escolhida = candidatos && candidatos.salas[Number(id)];
        ui.codigoCandidatos = null;
        if (escolhida) acceptInvite(escolhida.invite, candidatos.code);
        break;
      }
      case 'escolher-cor': openColorPicker(); break;
      case 'trocar-cor': {
        var corNova = el.getAttribute('data-cor');
        var eu = ui.view && ui.view.players.filter(function (p) {
          return p.id === ui.view.youId;
        })[0];
        closeModal();
        if (eu && corNova && eu.color !== corNova) {
          var donoCor = ui.view.players.filter(function (p) {
            return p.id !== eu.id && p.color === corNova;
          })[0];
          doAction({ type: 'setColor', color: corNova });
          if (donoCor) {
            /* depois da troca, a cor dele é a que era minha */
            toastHtml('Você e ' +
              nomeCorToastHtml(donoCor.name, eu.color) +
              ' trocaram de cor.');
          }
        }
        break;
      }
      case 'alternar-topo': alternarTopoPopup(); break;
      case 'alternar-jogadores':
        if (ui.jogadoresAberto && !ui.jogadoresSaindo) {
          fecharJogadores(false);
        } else {
          ui.jogadoresAberto = true;
          agendarFecharJogadores();
        }
        render();
        break;
      case 'ver-duplas-jogador':
        /* v113/item 130: tocar na quantidade abre o submenu das
           duplas descidas daquele jogador; tocar de novo fecha e a
           janelinha volta a poder sumir sozinha */
        if (ui.jogadoresDuplasId === id) {
          ui.jogadoresDuplasId = null;
          ui.jogadoresDuplaAberta = null;
          agendarFecharJogadores();
        } else {
          ui.jogadoresDuplasId = id;
          ui.jogadoresDuplaAberta = null;
          pararTimerJogadores();
          ui.jogadoresSaindo = false;
        }
        render();
        break;
      case 'fechar-duplas-jogador':
        ui.jogadoresDuplasId = null;
        ui.jogadoresDuplaAberta = null;
        agendarFecharJogadores();
        render();
        break;
      case 'ver-dupla-descida':
        ui.jogadoresDuplasId = id;
        ui.jogadoresDuplaAberta = Number(el.getAttribute('data-dupla'));
        pararTimerJogadores();
        render();
        break;
      case 'fechar-dupla-descida':
        /* fecha só a dupla ampliada; volta ao submenu, que continua
           segurando a janelinha aberta */
        ui.jogadoresDuplaAberta = null;
        render();
        break;
      case 'alternar-mao': alternarMao(); break;
      case 'sair': confirmarSair(); break;
      case 'confirmar-sair': sairDaSala(); break;
      case 'entrar-com-codigo': {
        var wrap = el.closest ? el.closest('.codigo-entrada') : null;
        var campo = wrap ? wrap.querySelector('.codigo-sala-input') : null;
        enterByCode(campo ? campo.value : '');
        break;
      }
      case 'cancelar-busca-codigo':
        if (ui.buscaCodigo) ui.buscaCodigo.cancelada = true;
        cancelCodeLookup();
        closeModal();
        break;
      case 'tentar-servidor-de-novo':
        if (ui.relay) {
          if (ui.relay.mqtt) ui.relay.mqtt.close();
          setRelayStatus('conectando');
          connectRelay(ui.relay);
        }
        break;
      case 'cancelar-entrada-servidor':
        voltarAoInicio();
        break;
      case 'entrar-sala':
        startJoin();
        break;
      case 'continuar-salva':
        continuarSalva();
        break;
      case 'apagar-salva':
        apagarPartidasSalvas();
        ui.inicioAberto = null;
        renderHome();
        break;
      case 'voltar-inicio':
        voltarAoInicio();
        break;
      case 'abrir-menu-titulo': alternarPopupTitulo(); break;
      case 'regras': fecharPopupTitulo(); openRules(); break;
      case 'ver-video': fecharPopupTitulo(); openVideo(); break;
      case 'video-tentar-de-novo': openVideo(true); break;
      case 'regras-aba':
        ui.regrasAba = el.getAttribute('data-aba') === 'tela' ? 'tela' : 'regras';
        openRules();
        break;
      case 'fechar-modal': closeModal(); break;
      case 'fechar-roubo': closeModal(); break;
      case 'alternar-qr':
        ui.qrAberto = !ui.qrAberto;
        refreshInvite();
        break;
      case 'cancelar-entrada': closeModal(); break;
      case 'reconectar': openInviteModal(); break;
      case 'remover-jogador':
        doAction({ type: 'removePlayer', targetId: id });
        break;
      case 'comecar-partida': doAction({ type: 'startMatch' }); break;
      case 'ler-convite':
        lerQrCodeConvite();
        break;
      case 'pegar-descarte':
        /* o botão da pilha nunca fica disabled (segurar amplia sempre);
           o toque só pega na fase de compra da própria vez */
        if (ui.view && ui.view.phase === 'playing' &&
            ui.view.currentId === ui.view.youId &&
            ui.view.turnPhase === 'draw' && !ui.view.pendingEffect) {
          doAction({ type: 'takeDiscard', pile: Number(pile) });
        }
        break;
      case 'comprar-duas': {
        /* v87: guarda onde o baralho está para as 2 cartas saírem de
           cima dele e irem ao centro (animação no renderGame) */
        var baralhoEl = el.getBoundingClientRect
          ? el.getBoundingClientRect() : null;
        /* v95/item 110: marca a descida ANTES da ação, para o
           primeiro desenho já nascer com as compradas ocultas;
           movimento reduzido: sem marca, cartas direto.
           v108/item 124: a marca vira o efeito protegido (origem +
           ids guardados até o voo terminar); o prazo aqui é só o
           provisório de "efeito pendente" — o relógio do voo
           ancora na criação dos clones. */
        pararAnimacaoCompra();
        limparClonesCompra();
        if (baralhoEl && !(window.matchMedia &&
            window.matchMedia('(prefers-reduced-motion: reduce)')
              .matches)) {
          ui.compraEfeito = {
            origem: { left: baralhoEl.left, top: baralhoEl.top,
              width: baralhoEl.width, height: baralhoEl.height },
            ids: null, voando: false, at: Date.now(), geracao: 0
          };
          ui.compraAnimandoAte =
            Date.now() + COMPRA_EFEITO_PENDENTE_MS;
        }
        doAction({ type: 'drawTwo' });
        if (compraAnimando() &&
            !(ui.view && ui.view.turnPhase === 'keep' &&
              ui.view.pendingDraw.length)) {
          pararAnimacaoCompra(); // compra não aconteceu: nada oculto
        }
        break;
      }
      case 'ampliar-recente': {
        /* miniatura da faixinha: carta grande + o que aconteceu */
        var cartaRecente = Number(id);
        var quemRecente = ui.view && ui.view.recentActions
          ? ui.view.recentActions.name : '';
        var textoRecente = el.getAttribute('data-texto') || '';
        openModal('<div class="carta-ampliada" data-action="fechar-modal">' +
          cardImg(cartaRecente, 'ampliada-carta') +
          '<p class="carta-ampliada-nome">' + esc(cardLabel(cartaRecente)) +
          '</p>' +
          '<p class="carta-ampliada-acao">' +
          esc((quemRecente ? quemRecente + ' ' : '') + textoRecente) +
          '.</p>' +
          '<p class="legenda">' + esc(cardActionText(cartaRecente)) +
          '</p></div>');
        break;
      }
      case 'alternar-placar':
        ui.placarAberto = !ui.placarAberto;
        if (!ui.placarAberto) desarmarEncerrarPartida();
        render();
        break;
      case 'encerrar-partida': {
        /* v118/item 136: dois toques no próprio botão — o primeiro
           arma por 5s ("Confirmar encerramento?"), o segundo encerra
           para todos (pódio pelo placar atual) */
        if (!ui.view || (ui.view.phase !== 'playing' &&
            ui.view.phase !== 'roundEnd')) break;
        if (Date.now() < ui.encerrarPartidaArmadoAte) {
          desarmarEncerrarPartida();
          doAction({ type: 'endMatch' });
        } else {
          ui.encerrarPartidaArmadoAte = Date.now() + 5000;
          clearTimeout(ui.encerrarPartidaTimer);
          ui.encerrarPartidaTimer = setTimeout(function () {
            ui.encerrarPartidaArmadoAte = 0;
            ui.encerrarPartidaTimer = null;
            render();
          }, 5100);
          render();
        }
        break;
      }
      case 'ver-rodada':
        openRoundSummary(Number(id));
        break;
      case 'ver-pontos':
        ui.pontosAberto = !ui.pontosAberto;
        render();
        break;
      case 'fechar-pontos':
        ui.pontosAberto = false;
        render();
        break;
      case 'mirar-descarte': {
        if (compraAnimando()) break; // v95: efeito primeiro
        /* v89: tocou numa pilha antes de escolher — mira o descarte
           nela (tocar de novo desmira; tocar na outra troca a mira).
           A próxima comprada tocada vai para essa pilha e a outra
           entra na mão sozinha. */
        var pilhaMira = Number(pile);
        ui.descartarPilha = ui.descartarPilha === pilhaMira
          ? null : pilhaMira;
        render();
        break;
      }
      case 'escolher-fica': {
        if (compraAnimando()) break; // v95: efeito primeiro
        var tocadaId = Number(id);
        if (ui.descartarPilha != null && ui.view &&
            ui.view.pendingDraw.length > 1 &&
            ui.view.pendingDraw.indexOf(tocadaId) !== -1) {
          var ficaToque = ui.view.pendingDraw.filter(
            function (x) { return x !== tocadaId; })[0];
          guardarVooCartaFica(ficaToque);
          doAction({ type: 'keepCard', cardId: ficaToque,
            pile: ui.descartarPilha });
          break;
        }
        ui.keepChoice = tocadaId;
        ui.keepChoicePos = null; // por toque, tracejada no fim da mão
        render();
        break;
      }
      case 'desfazer-escolha-fica':
        /* tocou no lugar vazio: as duas cartas voltam para escolher */
        ui.keepChoice = null;
        ui.keepChoicePos = null;
        ui.descartarPilha = null;
        render();
        break;
      case 'confirmar-fica': {
        if (compraAnimando()) break; // v95: efeito primeiro
        var keepId = ui.view.pendingDraw.length === 1
          ? ui.view.pendingDraw[0] : ui.keepChoice;
        /* v91: tocar na pilha firma mantendo a posição da tracejada */
        confirmarEscolha(keepId, pile == null ? 0 : Number(pile),
          ui.keepChoice === keepId ? ui.keepChoicePos : null);
        break;
      }
      case 'trocar-escolha':
        doAction({ type: 'redoKeep' });
        break;
      case 'selecionar-carta': {
        /* v66: embaralhando na própria mão, tocar em duas cartas
           troca as posições delas (como na antiga tela separada) */
        var peTocar = ui.view && ui.view.pendingEffect;
        if (peTocar && peTocar.kind === 'shark' &&
            peTocar.phase === 'shuffle' &&
            peTocar.targetId === ui.view.youId) {
          var posMaoTocar = ui.view.yourHand.indexOf(Number(id));
          if (posMaoTocar === -1) break;
          if (ui.sharkSwapSel == null) {
            ui.sharkSwapSel = posMaoTocar;
            render();
          } else if (ui.sharkSwapSel === posMaoTocar) {
            ui.sharkSwapSel = null;
            render();
          } else {
            trocarPosicoesEmbaralhar(ui.sharkSwapSel, posMaoTocar);
          }
          break;
        }
        if (!ui.view || ui.view.phase !== 'playing' ||
            ui.view.currentId !== ui.view.youId ||
            ui.view.turnPhase !== 'action' || ui.view.pendingEffect) break;
        var cardId = Number(id);
        /* toque na carta comprada reabre a escolha (arrastar continua
           servindo para baixar dupla com ela) */
        if (ui.view && ui.view.canRedoKeep &&
            cardId === ui.view.canRedoKeep.keptId) {
          doAction({ type: 'redoKeep' });
          break;
        }
        var idx = ui.selected.indexOf(cardId);
        if (idx !== -1) ui.selected.splice(idx, 1);
        else {
          ui.selected.push(cardId);
          if (ui.selected.length > 2) ui.selected.shift();
        }
        render();
        break;
      }
      case 'baixar-dupla':
        doAction({ type: 'playDuo', cards: ui.selected.slice() });
        break;
      case 'usar-dupla-sugerida': {
        var par = (el.getAttribute('data-cards') || '').split(',').map(Number);
        if (par.length === 2) doAction({ type: 'playDuo', cards: par });
        break;
      }
      case 'dispensar-dupla':
        (el.getAttribute('data-keys') || '').split(';').forEach(function (k) {
          if (k) ui.duoDismissed[k] = true;
        });
        /* "Agora não" resolve a ação (v132): limpa um eventual
           cancelamento/respiro para o fluxo começar já no render
           — sem 7+, a contagem comum (v54); com 7+, as pílulas
           aparecem e o ciclo de espera (v82) começa daí. */
        if (!(ui.view && podeDeclarar(ui.view))) {
          ui.finalizarCancelado = null;
          if (ui.finalizarRespiro) {
            clearTimeout(ui.finalizarRespiro);
            ui.finalizarRespiro = null;
          }
        }
        render();
        break;
      case 'crab-abrir-pilha':
        /* v112: toque na pilha durante o caranguejo já abre o painel
           com as cartas dela (a outra pilha, já escolhida uma, só
           mostra o topo e o aviso, dentro do openPileZoom) */
        if (ui.view && ui.view.phase === 'playing' &&
            ui.view.currentId === ui.view.youId &&
            ui.view.pendingEffect &&
            ui.view.pendingEffect.kind === 'crab') {
          openPileZoom(Number(pile));
        }
        break;
      case 'crab-escolher':
        /* tocou numa carta do painel: forma a contagem de 3s */
        selecionarCrab(Number(pile), Number(id));
        break;
      case 'crab-cancelar':
        /* tocou fora da carta: cancela a seleção e o painel fica
           aberto para escolher outra; sem seleção, fecha o painel.
           É ação dele: a espera da legenda reinicia. */
        acaoLegendaCaranguejo();
        if (ui.crabSel) {
          var pilhaCancela = ui.crabSel.pile;
          pararCrabSel();
          openPileZoom(pilhaCancela);
        } else closeModal();
        break;
      case 'roubar-alvo':
        doAction({ type: 'sharkTarget', targetId: id });
        break;
      case 'embaralhar-botao': {
        /* v138/item 157: embaralhar da vítima com crypto e rejeição
           (sem viés de módulo); a ordem nova é replicada na ação,
           então todos os aparelhos veem a mesma mão embaralhada */
        var ordemNova = ui.view ? ui.view.yourHand.slice() : [];
        for (var bi = ordemNova.length - 1; bi > 0; bi--) {
          var limite = Math.floor(256 / (bi + 1)) * (bi + 1), sorteio;
          do { sorteio = randomBytes(1)[0]; } while (sorteio >= limite);
          var bj = sorteio % (bi + 1);
          var btmp = ordemNova[bi];
          ordemNova[bi] = ordemNova[bj]; ordemNova[bj] = btmp;
        }
        ui.sharkSwapSel = null;
        doAction({ type: 'sharkShuffle', order: ordemNova });
        break;
      }
      case 'embaralhar-pronto':
        ui.sharkSwapSel = null;
        doAction({ type: 'sharkReady' });
        break;
      case 'roubar-posicao':
        doAction({ type: 'sharkSteal',
          index: Number(el.getAttribute('data-index')) });
        break;
      case 'devolver-pilha': doAction({ type: 'undoDraw' }); break;
      case 'finalizar-jogada':
        /* v78/v82: esperando a decisão dos 7+ ou no respiro da
           contagem comum — passa a vez na hora, sem contagem */
        if (ui.view && (esperandoDeclarar(ui.view) ||
            decidindoFinalizar(ui.view))) {
          pararFinalizacao();
          pararEsperaDeclarar();
          ui.finalizarCancelado = null;
          doAction({ type: 'endTurn' });
        }
        break;
      case 'stop': doAction({ type: 'declareStop' }); break;
      case 'ultima-chance': doAction({ type: 'declareUltimaChance' }); break;
      case 'fechar-podio': fecharPodioTela(); break;
      case 'proxima-rodada': doAction({ type: 'nextRound' }); break;
      case 'nova-partida': doAction({ type: 'newMatch' }); break;
    }
  });

  /* convite vindo no QR Code (#entrar=...): guarda para o botão de entrada */
  try {
    var hashMatch = String(location.hash || '').match(/entrar=([0-9]+\.[A-Za-z0-9_-]+)/);
    if (hashMatch) {
      decodeInvite(hashMatch[1]); // valida; se for lixo, ignora
      ui.pendingInvite = hashMatch[1];
    }
  } catch (e) { ui.pendingInvite = null; }

  renderHome();
  verificarAtualizacao(true); // v131: ícone da tela de início atualiza sozinho
})(typeof window !== 'undefined' ? window : globalThis);
