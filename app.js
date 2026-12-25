/*
 * Sea Salt & Paper — versão celulares (GitHub Pages)
 *
 * A página é entregue pelo GitHub Pages e a partida é peer-to-peer: TODOS
 * os celulares guardam o estado completo e aplicam as mesmas ações, na
 * mesma ordem (número de sequência da partida). Não há anfitrião-autoridade:
 * quem criou a sala é só o primeiro jogador, e sair não derruba os outros.
 * Os celulares trocam mensagens criptografadas (AES-GCM) por um servidor
 * MQTT público, que só repassa texto cifrado. Convite único por código
 * curto/QR Code/link. Na tela, cada um só vê a própria mão.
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
  /* Cor de cada jogador (bolinha ao lado do nome): paleta das cartas do
     jogo. Nunca duas pessoas com a mesma cor; escolher a cor de outra
     pessoa troca as cores entre os dois. */
  var PLAYER_COLORS = [
    { id: 'azul', name: 'Azul', hex: '#1f74b5' },
    { id: 'azul-claro', name: 'Azul claro', hex: '#3fa7dd' },
    { id: 'amarelo', name: 'Amarelo', hex: '#e9a90c' },
    { id: 'verde', name: 'Verde', hex: '#1e9e6a' },
    { id: 'roxo', name: 'Roxo', hex: '#7a56c4' },
    { id: 'rosa', name: 'Rosa', hex: '#e56b9a' },
    { id: 'laranja', name: 'Laranja', hex: '#e07b2a' },
    { id: 'cinza', name: 'Cinza', hex: '#7d8a91' }
  ];
  /* Cores já definidas pelo Alexandre para a turma dele. */
  var DEFAULT_PLAYER_COLORS = {
    'luciane': 'rosa', 'eduardo': 'laranja',
    'alexandre': 'azul', 'joao paulo': 'verde'
  };
  function playerColorInfo(id) {
    for (var i = 0; i < PLAYER_COLORS.length; i++) {
      if (PLAYER_COLORS[i].id === id) return PLAYER_COLORS[i];
    }
    return PLAYER_COLORS[0];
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
      var padrao = DEFAULT_PLAYER_COLORS[normalizePlayerName(p.name)];
      var color = (padrao && !used[padrao]) ? padrao : null;
      if (!color) {
        for (var i = 0; i < PLAYER_COLORS.length; i++) {
          if (!used[PLAYER_COLORS[i].id]) { color = PLAYER_COLORS[i].id; break; }
        }
      }
      result[p.id] = color || PLAYER_COLORS[0].id;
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
    if (wanted && !used[wanted] &&
        PLAYER_COLORS.some(function (c) { return c.id === wanted; })) {
      return wanted;
    }
    var padrao = DEFAULT_PLAYER_COLORS[normalizePlayerName(name)];
    if (padrao && !used[padrao]) return padrao;
    for (var i = 0; i < PLAYER_COLORS.length; i++) {
      if (!used[PLAYER_COLORS[i].id]) return PLAYER_COLORS[i].id;
    }
    return PLAYER_COLORS[0].id;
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

  /* ---------------- RNG com estado (persiste junto da partida) ---------------- */
  function rand(state) {
    state.rngState = (state.rngState + 0x6D2B79F5) >>> 0;
    var t = state.rngState;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  function shuffle(state, arr) {
    for (var i = arr.length - 1; i > 0; i--) {
      var j = Math.floor(rand(state) * (i + 1));
      var tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp;
    }
    return arr;
  }

  /* ---------------- Pontuação ---------------- */
  // Branco (sereias) não conta como cor para sereia nem para o bônus de cor.
  function colorCounts(ids) {
    var counts = {};
    ids.forEach(function (id) {
      var c = cardColor(id);
      if (c !== 'branco') counts[c] = (counts[c] || 0) + 1;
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
      rngState: (seed == null ? (Date.now() % 2147483647) : seed) >>> 0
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
      var last = state.history[state.history.length - 1].scores;
      var best = null;
      state.players.forEach(function (p) {
        var gained = 0;
        last.forEach(function (s) { if (s.playerId === p.id) gained = s.gained; });
        var cand = { id: p.id, total: p.total, gained: gained };
        if (!best || cand.total > best.total ||
            (cand.total === best.total && cand.gained > best.gained)) best = cand;
      });
      var tied = state.players.filter(function (p) {
        var gained = 0;
        last.forEach(function (s) { if (s.playerId === p.id) gained = s.gained; });
        return p.total === best.total && gained === best.gained;
      });
      state.phase = 'matchEnd';
      state.tie = tied.length > 1;
      state.winnerId = state.tie ? null : best.id;
      log(state, state.tie ? 'Fim da partida: empate!'
        : 'Fim da partida: ' + findPlayer(state, best.id).name + ' venceu!');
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
      ? bettor.name + ' perdeu a ÚLTIMA CHANCE e ficou só com o bônus de cor (+' +
        bonusInfo.count + '); os outros pontuaram as cartas.'
      : bettor.name + ' ganhou a ÚLTIMA CHANCE: somou as cartas e o bônus de cor (+' +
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
        var cor = action.color;
        if (!PLAYER_COLORS.some(function (c) { return c.id === cor; })) {
          return err('Cor inválida.');
        }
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
        var first = (playerIndex(state, state.lastEnderId) + 1) % state.players.length;
        startRound(state, first);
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
           7+ são 5 segundos avisando que STOP/ÚLTIMA CHANCE estão
           disponíveis (v52). Com 1 carta comprada só não há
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
            rd.playerId !== playerId || rd.kind !== 'deck' ||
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
        state.lastDraw = null;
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
            var cartaPeixe = state.deck.pop();
            player.hand.push(cartaPeixe);
            markLastJoined(player, cartaPeixe);
            recent(state, player, 'baixou dupla de peixes e comprou 1', cards.slice());
            log(state, player.name + ' baixou dupla de peixes e comprou uma carta.');
            checkMermaids(state, player);
          } else {
            recent(state, player, 'baixou dupla de peixes', cards.slice());
            log(state, player.name + ' baixou dupla de peixes, mas o baralho acabou.');
          }
        } else if (kind === 'caranguejo') {
          recent(state, player, 'baixou dupla de caranguejos', cards.slice());
          log(state, player.name + ' baixou dupla de caranguejos.');
          if (state.discards[0].length + state.discards[1].length > 0) {
            state.pendingEffect = { kind: 'crab', playerId: playerId };
          } else {
            log(state, 'Os descartes estão vazios: sem carta para pegar.');
          }
        } else if (kind === 'tubarao') {
          recent(state, player, 'baixou tubarão + nadador', cards.slice());
          log(state, player.name + ' baixou tubarão + nadador.');
          if (sharkTargets(state, playerId).length > 0) {
            state.pendingEffect = { kind: 'shark', playerId: playerId,
              phase: 'target', targetId: null };
          } else {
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
        state.lastDraw = null;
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
        state.lastDraw = null;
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
        state.lastDraw = null;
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
        state.lastDraw = null;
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
          return err('Na ÚLTIMA CHANCE ninguém mais pode encerrar a rodada.');
        }
        var pts = playerPoints(player);
        if (pts < 7) return err('Precisa de pelo menos 7 pontos (você tem ' + pts + ').');
        state.lastDraw = null;
        player.extraTurns = 0;
        if (action.type === 'declareStop') {
          var gained = {};
          state.players.forEach(function (p) { gained[p.id] = playerPoints(p); });
          state.lastEnderId = player.id;
          recent(state, player, 'declarou STOP com ' + pts + ' pontos!');
          log(state, player.name + ' declarou STOP com ' + pts + ' pontos!');
          finishRound(state, 'stop', gained, null);
        } else {
          var order = [];
          for (i = 1; i < state.players.length; i++) {
            order.push(state.players[(state.current + i) % state.players.length].id);
          }
          state.ultimaChance = { bettorId: player.id, remaining: order };
          recent(state, player, 'declarou ÚLTIMA CHANCE com ' + pts + ' pontos!');
          log(state, player.name + ' declarou ÚLTIMA CHANCE com ' + pts +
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
     item 28): só a vítima recebe o aviso, com a carta certa — quem roubou
     já vê a carta marcada na mão dele e os demais não veem qual foi.
     Detecta pela ação sharkSteal replicada ou por snapshot que chegue
     com o roubo já concluído (ex.: ele estava reconectando). */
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
    return { cardId: saiu[0], thiefId: ladrao.id, thiefName: ladrao.name };
  }

  function markConnected(state, playerId, connected) {
    var p = findPlayer(state, playerId);
    if (p) p.connected = connected;
  }

  /* Só a última entrada da faixinha vai para a tela. Estado salvo/snapshot
     de versão anterior pode trazer várias ações acumuladas; as antigas são
     resíduo e não aparecem (nem a miniatura delas). */
  function latestRecent(state, assigned) {
    var ra = state.recentActions;
    if (!ra || !Array.isArray(ra.lines) || !ra.lines.length) return null;
    var i = ra.lines.length - 1;
    var card = Array.isArray(ra.cards) ? ra.cards[i] : null;
    /* salva antiga guardava a carta pega com caranguejos na faixinha;
       ela é escondida e não aparece para ninguém */
    if (/^pegou uma carta do descarte/.test(ra.lines[i])) card = null;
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

  /* Visão de um jogador para a tela: só a própria mão aparece (o estado
     completo está no aparelho, mas a tela não mostra mãos alheias, exceto
     na revelação de fim de rodada/partida). presence: mapa id->bool local. */
  function viewFor(state, playerId, presence) {
    var me = findPlayer(state, playerId);
    var assigned = assignedPlayerColors(state);
    var current = state.players[state.current];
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
      discards: [state.discards[0].slice(), state.discards[1].slice()],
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
          state.lastDraw.kind === 'deck' && me &&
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
      recentActions: latestRecent(state, assigned),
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
   * (código/QR Code/link). Os nomes dos tópicos MQTT são derivados de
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
    /* ?v=57 força o celular de quem entra a buscar a página nova em vez de
       uma cópia antiga guardada; o convite vai no #fragmento */
    return String(baseUrl).split('#')[0].split('?')[0] + '?v=57#entrar=' +
      encodeInvite(secretBytes, brokerIndex);
  }

  /* Código curto da sala: 3 caracteres (pedido dele — cinco não é
     necessário), sem caracteres ambíguos (0/O, 1/I/L). O código é
     independente do segredo da sala: nasce sorteado, fica guardado na
     partida salva, viaja entre os pares e pode ser trocado pela setinha
     ↻ sem desconectar ninguém. Códigos antigos de 5 caracteres continuam
     aceitos na entrada e ao retomar partida salva antiga. Como 3
     caracteres colidem mais (31^3), quem gera confere antes se o código
     está livre e quem entra pelo código confere os candidatos (ver
     chooseCodeCandidates): se houver mais de uma sala com o mesmo código,
     ele escolhe pela lista de quem já está nela, sem cair na sala errada. */
  var ROOM_CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  function normalizeRoomCode(text) {
    var clean = String(text || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (clean.length !== 3 && clean.length !== 5) return null;
    for (var i = 0; i < clean.length; i++) {
      if (ROOM_CODE_CHARS.indexOf(clean[i]) === -1) return null;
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
          if (hash[i] < 248) code += ROOM_CODE_CHARS[hash[i] % 31];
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
  var PROTO = 24; // 24: descartar não passa a vez dentro da ação (contagem de 3s p/ desfazer na tela dele; endTurn só ao zerar); 23: código de 3 caracteres trocável pela ↻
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
  /* Entrada explícita (código, link ou QR Code) manda no destino: mesmo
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
    markConnected: markConnected, allCardCount: allCardCount,
    playerPoints: playerPoints, sharkTargets: sharkTargets,
    stolenFromMe: stolenFromMe,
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
    playerColorInfo: playerColorInfo, pickPlayerColor: pickPlayerColor,
    assignedPlayerColors: assignedPlayerColors,
    ensurePlayerColors: ensurePlayerColors,
    sanitizeState: sanitizeState, convertLegacyState: convertLegacyState
  };
  global.SSP = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;

  if (typeof document === 'undefined') return; // Node (testes): sem interface

  /* ================= Interface (navegador) ================= */
  /* ---------- tema claro/escuro (lembrado neste celular) ---------- */
  function temaGuardado() {
    try {
      var t = localStorage.getItem('ssp-tema');
      return (t === 'escuro' || t === 'claro') ? t : null;
    } catch (e) { return null; }
  }
  function temaAtual() {
    return document.documentElement.getAttribute('data-tema') === 'escuro'
      ? 'escuro' : 'claro';
  }
  /* tela estreita: cabeçalho com Convite + Placar + tema só cabe com
     textos curtos nos botões */
  function telaEstreita() {
    return !!(window.matchMedia &&
      window.matchMedia('(max-width: 560px)').matches);
  }
  function aplicarTema(tema, guardar) {
    document.documentElement.setAttribute('data-tema', tema);
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', tema === 'escuro' ? '#08263f' : '#0f4c7c');
    var btn = document.getElementById('tema-botao');
    if (btn) {
      btn.textContent = telaEstreita()
        ? (tema === 'escuro' ? 'Claro' : 'Escuro')
        : (tema === 'escuro' ? 'Modo claro' : 'Modo escuro');
    }
    if (guardar) {
      try { localStorage.setItem('ssp-tema', tema); } catch (e) { /* ok */ }
    }
  }
  /* o script inline do index.html já definiu o tema antes de pintar;
     aqui só sincroniza o botão e segue o sistema enquanto não houver escolha */
  aplicarTema(temaAtual(), false);
  if (window.matchMedia) {
    var mqTema = window.matchMedia('(prefers-color-scheme: dark)');
    var seguirSistema = function (ev) {
      if (!temaGuardado()) aplicarTema(ev.matches ? 'escuro' : 'claro', false);
    };
    if (mqTema.addEventListener) mqTema.addEventListener('change', seguirSistema);
    else if (mqTema.addListener) mqTema.addListener(seguirSistema);
  }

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
    pendingInvite: null, // convite vindo do link (#entrar=...)
    selected: [],        // cartas da mão selecionadas p/ dupla
    keepChoice: null,    // carta comprada escolhida para ficar
    scanner: null,
    wakeLock: null,
    disconnected: false,
    duoDismissed: {},    // sugestões de dupla dispensadas ("Agora não")
    turnSeq: 0,          // conta as minhas vezes (chave da sugestão)
    wasMyTurn: false,
    wasMyBoats: null,    // barcos baixados por mim no último desenho
    wasRound: null,
    suppressClickUntil: 0,
    /* cor escolhida antes de entrar (tela inicial/convite); null = ainda
       não trocou manualmente, vale o padrão do nome */
    corInicial: null,
    corInicialManual: false,
    /* placar por rodada escondido por padrão; botão "Placar" mostra/esconde
       (só interface, não replicado nem guardado) */
    placarAberto: false,
    /* pilha escolhida para consultar no efeito caranguejo (só interface,
       não replicado): só ela abre inteira; a outra continua só com o
       topo visível, como manda a regra */
    crabPile: null,
    /* carta tocada no painel do caranguejo + contagem de 3s (v49, só
       interface): tocar fora cancela a seleção e o painel fica aberto
       para escolher outra; ao zerar, crabPick + fim da vez (se não
       houver escolha real). Nada é replicado antes de zerar. */
    crabSel: null,
    /* contagem para desfazer antes de finalizar (v42; 5s com aviso
       de STOP/ÚLTIMA CHANCE quando há 7+, v52; só na minha tela):
       { endsAt, duracao, declarar, timer, tick, undo, key } ou null;
       chave da contagem cancelada por toque sem desfazer */
    finalizando: null,
    finalizarCancelado: null,
    /* respiro depois de cancelar a contagem por toque (v54, sem botão
       "Finalizar jogada"): timer que recomeça a contagem sozinho se
       ele não declarar nem baixar dupla — a vez nunca trava sem saída */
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
    /* pop-up "de onde vêm seus pontos" aberto (só interface): tocar nos
       pontos da barra da mão abre; se os pontos mudarem com ele aberto,
       o conteúdo se atualiza no redesenho */
    pontosAberto: false,
    /* mão expansível (v55, só interface, lembrado na sessão): arrastar
       a alça do bloco "Sua mão" para cima abre espaço e as cartas se
       realocam em fileiras; para baixo recolhe à fileira única.
       maoAltura = altura (px) da área das cartas quando expandida.
       Nunca expande sozinho quando a mão cresce — só no gesto dele. */
    maoExpandida: false,
    maoAltura: null,
    /* mão expandida recolhe sozinha (v57): 8 segundos sem nenhum
       toque/movimento na tela e o bloco abaixa devagar até o tamanho
       original. Dedo encostado (mesmo parado) segura a espera — os
       8s contam a partir de soltar o dedo. maoDescendo marca a
       animação de descida; toque/movimento nela interrompe. */
    maoIdleTimer: null,
    maoDescidaTimer: null,
    maoDescendo: false,
    /* convite (sala e pop-up): o código aparece primeiro e o QR Code só
       quando ele toca em "Mostrar QR Code" (só interface); linkCopiado
       marca o retorno curto no botão "Link do convite" e linkManual só
       mostra o endereço se a cópia falhar no navegador */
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
    linkCopiado: false,
    linkManual: false
  };
  try {
    var corGuardada = localStorage.getItem('ssp-cor');
    if (corGuardada && PLAYER_COLORS.some(function (c) {
      return c.id === corGuardada;
    })) {
      ui.corInicial = corGuardada;
      ui.corInicialManual = true;
    }
  } catch (e) { /* sem localStorage: segue sem cor guardada */ }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  var toastTimer = null;
  function toast(msg, ms) {
    $toast.textContent = msg;
    $toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { $toast.classList.remove('show'); },
      ms || 4200);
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
  /* Cor que o seletor mostra para o nome atual: a escolhida manualmente,
     ou o padrão do nome (Luciane rosa, Eduardo laranja, Alexandre azul,
     João Paulo verde), ou a primeira da paleta para nome sem padrão. */
  function corInicialEfetiva(name) {
    if (ui.corInicialManual && ui.corInicial) return ui.corInicial;
    return DEFAULT_PLAYER_COLORS[normalizePlayerName(name)] ||
      PLAYER_COLORS[0].id;
  }
  /* Cor enviada ao criar/entrar: só a manual; sem troca manual vai null e
     o motor aplica o padrão do nome ou uma livre, sem roubar de ninguém. */
  function corParaEntrar() {
    return ui.corInicialManual ? ui.corInicial : null;
  }
  /* Campo do nome com a bolinha da cor logo depois dele, na mesma linha:
     acabou o nome, já tem a bolinha ali. A borda do campo é sempre na cor
     escolhida (ou na do padrão do nome). Tocar na bolinha abre a janelinha
     com as cores. */
  function campoNomeCorHtml(name, extraAttrs) {
    var atual = corInicialEfetiva(name);
    var info = playerColorInfo(atual);
    return '<label class="rotulo" for="nome">Seu nome</label>' +
      '<div class="nome-linha">' +
      '<input id="nome" class="entrada nome-entrada" maxlength="30" ' +
      'placeholder="Escreva seu nome" value="' + esc(name || '') + '" ' +
      'autocomplete="name"' + (extraAttrs || '') +
      ' style="--cor-escolhida:' + info.hex + ';border-color:' +
      info.hex + '">' +
      '<button type="button" class="cor-bolinha-inicial" ' +
      'data-action="abrir-cor-inicial" data-cor="' + atual + '" ' +
      'style="background-color:' + info.hex + '" ' +
      'aria-label="Sua cor: ' + esc(info.name) +
      '. Toque para trocar" title="Sua cor: ' + esc(info.name) +
      ' — toque para trocar"></button>' +
      '</div>';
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
        esc(n) + '</button>';
    }).join('');
  }
  function bindNomeCorInicial() {
    var input = document.getElementById('nome');
    if (input) {
      input.addEventListener('input', atualizarSeletorCorInicial);
    }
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

  /* ---------- modal ---------- */
  function openModal(html, ehRoubo) {
    if (ui.rouboAtual && !ehRoubo) {
      ui.rouboAvisos.unshift(ui.rouboAtual); // volta para a fila
      ui.rouboAtual = null;
    }
    ui.pontosAberto = false;
    fecharPopupTitulo();
    var balao = document.querySelector('.pontos-balao');
    if (balao) balao.remove();
    $modal.innerHTML = '<div class="modal-caixa">' + html + '</div>';
    $modal.classList.add('aberto');
  }
  function closeModal() {
    pararCrabSel();
    ui.conviteAberto = false;
    ui.pontosAberto = false;
    ui.rouboAtual = null;
    stopScanner();
    $modal.classList.remove('aberto');
    $modal.innerHTML = '';
    /* aviso de roubo enfileirado aparece assim que o pop-up atual fecha
       (no próximo instante, para não atropelar outro pop-up que o mesmo
       toque esteja abrindo) */
    setTimeout(maybeOpenRoubo, 0);
  }

  /* Pop-up só para a vítima do roubo: qual carta foi tirada dela e quem
     pegou, com imagem e nome — para ela ter certeza/lembrar mesmo se não
     estava atenta. Fecha tocando fora, no Entendi ou com Esc; é só na
     tela dela e não trava a partida dos outros. */
  function maybeOpenRoubo() {
    if (!ui.role || !ui.view || $modal.classList.contains('aberto') ||
        !ui.rouboAvisos.length) return;
    var aviso = ui.rouboAvisos.shift();
    ui.rouboAtual = aviso;
    openModal('<div class="roubo-aviso" data-action="fechar-roubo">' +
      '<h2>🦈 ' + esc(aviso.thiefName) + ' pegou esta carta de você</h2>' +
      cardImg(aviso.cardId, 'roubo-carta') +
      '<p class="carta-ampliada-nome">' + esc(cardLabel(aviso.cardId)) +
      '</p>' +
      '<button class="botao" data-action="fechar-roubo">Entendi</button>' +
      '</div>', true);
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
    if (!qr) throw new Error('Código grande demais para QR; use copiar e colar.');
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
        'liberou a câmera. Cole o link do convite.</p>' +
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
        /* aceita o QR/link de convite */
        if (/entrar=[0-9]+\./.test(texto)) {
          stopScanner();
          onResult(texto);
        }
      }, 220);
      ui.scanner = { stream: stream, timer: timer };
    }).catch(function () {
      openModal('<h2>Câmera não liberada</h2><p class="legenda">Não consegui usar a ' +
        'câmera (permissão negada ou indisponível). Sem problema: cole o ' +
        'link do convite.</p>' +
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
    var roubo = stolenFromMe(ui.state, state, ui.myId, cause);
    if (roubo) ui.rouboAvisos.push(roubo);
    ui.state = state;
    if (ui.relay && ui.relay.joining && cause.kind === 'snapshot') {
      decidirEntrada();
    }
    refreshView();
    if (cause.kind === 'action' && cause.action &&
        cause.action.type === 'addPlayer' && cause.actor !== ui.myId) {
      var np = findPlayer(state, cause.actor);
      if (np) toast(np.name + ' entrou na sala!');
    }
    persistGame();
    if (ui.view) render();
    maybeOpenRoubo();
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
            'recarregar a página — todos precisam estar na versão 57.');
        }
        if (msg.type === 'hello') {
          var seq = ++relay.seq;
          encryptEnvelope(relay.key, relay.peerId + '/' + relay.session,
            env.from, seq, { type: 'error',
              message: 'Versão antiga do jogo: recarregue a página para ' +
                'entrar na sala (versão 57).' }).then(function (t) {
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
    if (!name) { toast('Escreva seu nome primeiro.'); return; }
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
      var seedBytes = randomBytes(4);
      var seed = (seedBytes[0] * 16777216 + seedBytes[1] * 65536 +
        seedBytes[2] * 256 + seedBytes[3]) >>> 0;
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
    if (!name) { toast('Escreva seu nome primeiro.'); return; }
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
              'versão 57 — versões antigas não entram na mesma partida.' +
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
    publishRoomCode(relay);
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
  function inviteLink() {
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
        : dono ? esc(dono.name) + ' · trocar' : 'livre';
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
        colorDotHtml(p, ui.view) + esc(p.name) +
        (p.id === ui.view.youId ? ' (você)' : '') +
        (p.connected ? '' : ' · desconectado') + '</span>';
    }).join('');
    return '<div class="quem-entrou"><p class="quem-entrou-titulo">' +
      'Quem já entrou: ' + ui.view.players.length + ' de 4</p>' +
      '<div class="chips-entrou">' + chips + '</div></div>';
  }
  /* Bloco do convite (sala e pop-up da mesa): primeiro o código da sala,
     com quem já entrou logo abaixo; o QR Code não aparece de cara — só
     quando ele toca em "Mostrar QR Code" — e o endereço do link não fica
     exposto: está escrito só "Link do convite" e tocar nele já copia o
     link para a área de transferência. O endereço só aparece se a cópia
     falhar no navegador, para copiar manualmente. */
  function inviteBlockHtml() {
    var code = ui.relay && ui.relay.roomCode;
    return (code
        ? '<div class="codigo-sala-destaque"><span>Código da sala</span>' +
          '<div class="codigo-sala-linha"><strong>' + esc(code) +
          '</strong>' +
          '<button type="button" class="atualizar-codigo" ' +
          'data-action="atualizar-codigo" ' +
          'aria-label="Atualizar o código da sala" ' +
          'title="Atualizar o código da sala">↻</button></div></div>' +
          '<p class="legenda">Quem for jogar pode digitar esse código na ' +
          'tela inicial do jogo, ler o QR Code com a câmera do dispositivo ou ' +
          'receber o link. O mesmo convite vale para todos os jogadores.</p>'
        : '<p class="legenda">Quem for jogar lê o QR Code com a câmera do ' +
          'dispositivo (abre o jogo já com o convite) ou recebe o link. O mesmo ' +
          'convite vale para todos os jogadores.</p>') +
      joinedPlayersHtml() +
      '<div class="convite-acoes">' +
      '<button class="botao secundario" data-action="alternar-qr" ' +
      'aria-expanded="' + (ui.qrAberto ? 'true' : 'false') + '">' +
      (ui.qrAberto ? 'Esconder QR Code' : 'Mostrar QR Code') + '</button>' +
      '<button class="botao secundario" data-action="copiar-link-convite">' +
      (ui.linkCopiado ? 'Link copiado ✓' : 'Link do convite') + '</button>' +
      '</div>' +
      (ui.qrAberto ? '<canvas id="qr-canvas" class="qr"></canvas>' : '') +
      (ui.linkManual
        ? '<label class="rotulo">Copie o link do convite:</label>' +
          '<textarea id="codigo-mostrar" class="codigo" readonly rows="3">' +
          esc(inviteLink()) + '</textarea>'
        : '');
  }
  /* Redesenha o convite onde ele estiver (pop-up aberto ou sala),
     mantendo o QR Code aberto/fechado como ele deixou. */
  function refreshInvite() {
    if (ui.conviteAberto && $modal.classList.contains('aberto')) {
      openInviteModal(true);
    } else {
      render();
    }
    if (ui.qrAberto) showQr(inviteLink());
  }
  function openInviteModal(manter) {
    if (!manter) {
      /* abrir o convite de novo volta ao começo: código primeiro, sem QR
         Code de cara e sem o retorno da cópia anterior */
      ui.qrAberto = false;
      ui.linkCopiado = false;
      ui.linkManual = false;
    }
    ui.conviteAberto = true;
    openModal('<h2>Convite para a sala</h2>' +
      (ui.relayStatus === 'conectado' ? '' :
        '<p class="legenda">Conectando… quem digitar o código entra ' +
        'assim que conectar.</p>') +
      inviteBlockHtml() +
      '<button class="botao fantasma" data-action="fechar-modal">Fechar</button>');
    if (ui.qrAberto) showQr(inviteLink());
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
      publishRoomCode(relay);
      if (ui.view) render();
    }).catch(function () {
      if (ui.relay === relay) {
        relay.codePronto = true;
        publishRoomCode(relay);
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
    var code = normalizeRoomCode(rawCode);
    if (!code) {
      toast('O código tem 3 letras e números. Confira e tente de novo.');
      return;
    }
    saveName(); // guarda o nome digitado, se houver
    openModal('<h2>Procurando a sala…</h2>' +
      '<p class="legenda">Código <strong>' + esc(code) + '</strong>. ' +
      'Um instante.</p>' +
      '<button class="botao fantasma" data-action="cancelar-busca-codigo">' +
      'Cancelar</button>');
    findCodeCandidates(code).then(function (resultado) {
      if (resultado === 'cancelado') return;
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
    }).catch(function () {
      toast('Não achei sala com esse código. Confira as letras e tente de novo.');
      closeModal();
    });
  }
  function codeEntryHtml() {
    return '<div class="codigo-entrada">' +
      '<input class="entrada codigo-sala-input" maxlength="9" ' +
      'placeholder="Inserir código" aria-label="Código da sala" ' +
      'autocomplete="off" autocapitalize="characters" spellcheck="false" ' +
      'enterkeyhint="go">' +
      '<button class="botao codigo-entrar" data-action="entrar-com-codigo">' +
      'Entrar</button></div>';
  }

  /* ---------- entrar numa sala ---------- */
  function startJoin() {
    saveName();
    renderJoinStep();
  }
  function renderJoinStep() {
    openModal(
      '<h2>Entrar numa sala</h2>' +
      '<label class="rotulo">Código da sala:</label>' +
      codeEntryHtml() +
      '<p class="legenda">Ou cole o <strong>link de convite</strong> que ' +
      'mandaram para você — ou leia o QR Code aqui mesmo.</p>' +
      '<label class="rotulo">Link do convite:</label>' +
      '<textarea id="convite-colar" class="codigo" rows="3" ' +
      'placeholder="Cole o link do convite aqui"></textarea>' +
      '<button class="botao grande" data-action="confirmar-convite">' +
      'Entrar pelo convite</button>' +
      '<button class="botao secundario" data-action="ler-convite">' +
      'Ler QR Code do convite</button>' +
      '<button class="botao fantasma" data-action="cancelar-entrada">Cancelar</button>');
    bindCodeEntryEnter();
  }
  function bindCodeEntryEnter() {
    document.querySelectorAll('.codigo-sala-input').forEach(function (input) {
      input.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter') enterByCode(input.value);
      });
    });
  }

  /* ---------- telas ---------- */
  /* botão Convite no cabeçalho, junto do Placar e do modo claro/escuro:
     aparece na sala e na mesa (quem está numa sala pode convidar) e abre
     o mesmo modal de sempre (QR/código/quem já entrou) */
  function atualizarBotaoConvite() {
    var btn = document.getElementById('convite-botao');
    if (!btn) return;
    btn.classList.toggle('oculta', !(ui.role && ui.view));
  }
  /* botão Placar no cabeçalho, ao lado do modo claro/escuro: só aparece
     na mesa, quando já há rodada encerrada para mostrar */
  function atualizarBotaoPlacar() {
    var btn = document.getElementById('placar-botao');
    if (!btn) return;
    var mostrar = !!(ui.view && ui.view.phase !== 'lobby' &&
      ui.view.history && ui.view.history.length);
    btn.classList.toggle('oculta', !mostrar);
    btn.classList.toggle('ativo', !!ui.placarAberto);
    /* em tela estreita o texto fica curto ("Placar" + destaque) para o
       cabeçalho caber com Convite e tema */
    btn.textContent = ui.placarAberto && !telaEstreita()
      ? 'Esconder placar' : 'Placar';
    btn.setAttribute('aria-expanded', ui.placarAberto ? 'true' : 'false');
  }
  /* girar/redimensionar muda os textos curtos do cabeçalho */
  window.addEventListener('resize', function () {
    aplicarTema(temaAtual(), false);
    atualizarBotaoPlacar();
  });

  function render() {
    atualizarBolinhaStatus();
    atualizarBotaoConvite();
    atualizarBotaoPlacar();
    /* convite aberto: atualiza quem entrou sem fechar o QR Code */
    if (ui.conviteAberto && $modal.classList.contains('aberto')) {
      openInviteModal(true);
    }
    if (!ui.role || !ui.view) return renderHome();
    if (ui.view.phase === 'lobby') return renderLobby();
    return renderGame();
  }

  /* "Como jogar" bem discreto nas telas de antes da partida (inicial e
     sala): linkzinho pequeno e apagado no rodapé, sem botão grande.
     Na mesa (v56) ele fica oculto no nome do jogo, no cabeçalho. */
  function regrasDiscretoHtml() {
    return '<p class="regras-discreto"><button class="regras-link" ' +
      'data-action="regras">Como jogar</button></p>';
  }

  /* Quem abre o link/QR de convite cai direto aqui: só colocar o nome e
     entrar. Nada de "Entrar numa sala" nem ler QR Code de novo. */
  function renderInviteLanding() {
    $app.className = 'app';
    var nomeSalvo = localStorage.getItem('ssp-nome') || '';
    var chips = chipsNomeHtml('nome-preset-entrar', nomeSalvo);
    $app.innerHTML =
      '<section class="cartao destaque">' +
      '<h1>Sea Salt &amp; Paper</h1>' +
      '<p class="legenda"><strong>Você foi convidado para uma sala.</strong> ' +
      'Toque na bolinha ao lado do nome para escolher sua cor e toque no ' +
      'seu nome — ou escreva e toque em Entrar — e você já entra na sala ' +
      'esperando a partida começar.</p>' +
      campoNomeCorHtml(nomeSalvo, ' enterkeyhint="go"') +
      '<div class="chips">' + chips + '</div>' +
      '<button class="botao grande" data-action="entrar-convite-link">' +
      'Entrar na sala</button>' +
      '<button class="botao fantasma" data-action="ignorar-convite">' +
      'Não é esse convite? Ir para a tela inicial</button>' +
      '</section>' +
      '<p class="versao">Sea Salt &amp; Paper celulares · versão 57</p>';
    bindNomeCorInicial();
    var input = document.getElementById('nome');
    if (input) {
      input.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter' && ui.pendingInvite) {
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
    var chips = chipsNomeHtml('nome-preset', nomeSalvo);
    var continueHtml = '';
    if (saved) {
      var fase = saved.phase === 'lobby' ? 'sala aberta' :
        saved.phase === 'playing' ? 'rodada ' + saved.round + ' em andamento' :
        saved.phase === 'roundEnd' ? 'fim da rodada ' + saved.round : 'partida encerrada';
      continueHtml =
        '<div class="cartao destaque"><h2>Partida salva neste dispositivo</h2>' +
        '<p class="legenda">' + saved.players.length + ' jogadores · ' + fase +
        '. Todos os dispositivos guardam a partida: ao continuar, você ' +
        'sincroniza com quem estiver na sala, e quem faltar entra de novo ' +
        'pelo mesmo código ou convite.' + '</p>' +
        '<button class="botao" data-action="continuar-salva">Continuar partida salva</button>' +
        '<button class="botao fantasma" data-action="apagar-salva">Apagar partida salva</button></div>';
    }
    $app.innerHTML =
      '<section class="cartao">' +
      '<h1>Sea Salt &amp; Paper</h1>' +
      '<p class="legenda">Jogo entre dispositivos: quem convida mostra o código ' +
      'da sala ou o QR Code, e os outros entram pelo nome.</p>' +
      campoNomeCorHtml(nomeSalvo) +
      '<div class="chips">' + chips + '</div>' +
      /* dois caminhos, cada um no seu contorno: criar uma sala nova ou
         entrar numa sala que já existe com o código */
      '<div class="caminhos">' +
      '<div class="caminho caminho-criar">' +
      '<h2 class="caminho-titulo">Criar uma sala</h2>' +
      '<p class="legenda">Você cria a sala e convida os outros pelo ' +
      'código ou pelo QR Code.</p>' +
      '<button class="botao grande" data-action="criar-sala">Criar sala</button>' +
      '</div>' +
      '<div class="caminho caminho-entrar">' +
      '<h2 class="caminho-titulo">Entrar numa sala</h2>' +
      '<p class="legenda">Já tem o código da sala? Digite aqui:</p>' +
      codeEntryHtml() +
      '<button class="botao grande" data-action="entrar-sala">' +
      'Entrar com link ou QR Code</button>' +
      '</div></div>' +
      '</section>' + continueHtml + regrasDiscretoHtml() +
      '<p class="versao">Sea Salt &amp; Paper celulares · versão 57</p>';
    bindCodeEntryEnter();
    bindNomeCorInicial();
  }

  /* Símbolo de cartas na mão: três cartinhas juntinhas em leque, SVG
     embutido (sem imagem externa), na cor do texto dos dois temas. */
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
     escuro (corte de 8px já deixava a margem fina demais). */
  var VERSO_CARTA_IMG = 'data:image/webp;base64,UklGRmRCAQBXRUJQVlA4IFhCAQBwmAKdASqYAWoCPkkcikQioaEZHW8MKASEsbZlGtvbwMtpbK8UT' +
      '+91wgb7+Tzij+/OO82/7fQz/8urH6s0wv/VJD6+/l/I9TMWMCpPMb9btwX+junz/oeQb7P9RGMWeFvA7W2efq/7/8uvbq5l8vvqO' +
      'oBfddp/2vNT9u/mvmq+ff/Z9ZP9j/3//r9wn9ifxs9uP9xPfD+83qP/bv9rPeH/7v7ae+L/H+oj/Uf9r1w/+U9Sv92/WU/+n7rfE' +
      'v/d/+9+4HvGf8zr+uFB8jn0P+I/zv5Q+aPj39ffvX+S/5/+C+TH7H/0P8z4KfW/5T/of5P/c+wn8y++v67+4/5v/wfmJ91P5X/j/' +
      '5X/N/sr6O/H/+//wv+g/az5Bfy3+l/6L+6f5T/mf4X91fq7+v/43+8/0/7H+Ohtn+c/5f+c9gX2Y+pf6z/A/6H/t/4j94PpN+P/5' +
      'H+J9TPsJ/vf7z/l/22+wH+f/2P/c/3z92v8x///+39w/8r9svJT+9/7D/v/5L4Af5v/ZP9//hv9L/8/9V////p+NX87/4f8t/p/3' +
      'F9pX6b/h/+5/lf9R+3P///+v6D/zX+wf8P/A/5z/4f6j////H7tf/n/ov3/+ef7Qf/T/T/7r////f7Sf19/9v7Sf/9j5/6lVjA+L' +
      'XJH5O/ycywflC7eBotWSuhTsD3jUCu+BBRCfga2RVZPOepuzwWc4WFjYSWnHkxjXTM8OrCQZ6kSjYGabWp1EihMe/dA4RyZWkWzI' +
      '91T4MSub1Ccp2JNfNIFMtQbmUiyY0WWQ05xlO9lraLbjcM5biTjP1USzlD9X0qH+UwyePG7ozQYC+1sXDGG4GWEvJLFOmEh4OW8B' +
      'LbN7Z2JcKJuZLP2THN1HPK8GaRseeOOxqVxPfc1D8WEmkf+86LlYKVpyIk4SR71JIStE+3Mb5zq2fuVMoiX/KC1noXQkXkPmwiPS' +
      'uUQT4h7IeBv1PvLtXia1WJ6BGOED3qaqmbclYRh3vrC3SEaNHToFaM6Nk41PTl5eP242KFi7+8MitK2NxGm7qcTzDtwyyB4m7Etm' +
      'yR+mum1Z0f6fVtv4O9BvlRunReV1PIzxkWoTYA13bMGGf5DhcXT0fG+N2Eae8T8IMbYZB9i95kAPAe36mgNmkjeJ0oQo1jRL5qRJ' +
      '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' +
      'R5tPVVx+S61rNmd0kJLXCTb7h/n1NHklv6pj/taYrNZWnbZ77g++KrBx/0eqr/4zXKXO2vXJ0JkSn4wjopId3N9y/3ab8uUMRQ9q' +
      'xuFZCA6k97Yy6dfL3z0cV3eQBCdFnk8Dd906TEpIEUPqA6M4lxAckdbYJdnUqpB9UmBUKo56GUw6m8eyxlB7uZmaKliE6giHO+Qx' +
      '17DZuy67bq8IU8v7C6fWLs9M074njIPUu3x2/LhOSxj2Wtls3eaSoTq1LflwqP54Hi2pVs2pspkyrgsCavPWPxAnJS+PXJsXrSwN' +
      'ZjRKwU5YCBHtwnRMmtMwmCswZZl0oHtMyyQlrXbWzuFhgsWKX6410LXC9YRXNBFBq80vcfnkuR7QrQA2uCrHj12qHJqiiP/R2n3A' +
      '9y3xl7UhiCYYWfzdMgKnHHBBzTqZGfpMrisIgMJHEh0VsHUb46pRpb5a5djsCfdPrvFFsevwZyqfbJWgrLJ7Gmn0zRvEXMwdn9sF' +
      'XtlLG5EUGzgMWpCAMHv7K/q02Zs90NTZqajo+xcEV6mfY34qeYHikcDkFcDtBuRb2BuEu1/5rqs+T/O2scPI1cCfe9tLQg40sAgJ' +
      'aznZETxY5ZTDEJJQ5taxI3trWo2KpndPP/2gEMhW3ey8BLCS7Dz4nLCssfsW+nNfsCdc4flvk9KkX87mP+npvO04848w1bBGD4RD' +
      'xyjv+4Ya8gfg897tDWmcGf5SZzY6B2hgUwBc6NWIeGkK/9QCXbXJqzB0kFc8JWVy03PUjYrpjal5eyFwVnT3C2Eax/2UUUp6cU3G' +
      'aRKxc046XyxyepMeewIiSx2MMZz7eezEDC+MPRAX4umSh/N+p4EI2XtiMqFCT4gu3gdlDLspcbUlfJXBmvH+bceLXuauVVYrcxJS' +
      '1qteh1arUuXyB34u4GvFP9KtnhU73SKiYLH1r9DZ/cW9VCkPSy2fdxJZvKO2c2qeUQY+hP1El45X56WfB2+9UP7A0pn/S+q3j2ua' +
      'FplvxLpP3dR+PP8fzBqeeaodukeucSXBS8et0awVwmLfeg7FsDeosMPFuy+xmS/TFgcazhEWJx/guvgzBHaJbnZXY6GsxDUY5WZu' +
      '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';
  function versoCartaHtml(extraClass) {
    return '<img draggable="false" class="carta-verso' +
      (extraClass ? ' ' + extraClass : '') + '" src="' + VERSO_CARTA_IMG +
      '" alt="" aria-hidden="true">';
  }
  /* Bloco de jogadores enxuto: só nome (com a bolinha da cor), de quem
     é a vez e quantas cartas tem na mão (símbolo + quantidade). Pontos
     não aparecem aqui — os dele ficam na mão embaixo e o placar atrás
     do botão Placar. Desconectado continua, porque é essencial. */
  function playersListHtml(view, opts) {
    opts = opts || {};
    return '<ul class="jogadores">' + view.players.map(function (p) {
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
      var cartas = opts.lobby ? ''
        : '<span class="jogador-cartas" title="' + p.handCount +
          (p.handCount === 1 ? ' carta na mão' : ' cartas na mão') +
          '" aria-label="' + p.handCount +
          (p.handCount === 1 ? ' carta na mão' : ' cartas na mão') + '">' +
          cartasSimboloHtml() + '<strong>' + p.handCount + '</strong></span>';
      return '<li class="' + (view.currentId === p.id && view.phase === 'playing'
          ? 'atual' : '') + '" style="--cor-jogador:' +
        playerColorInfo(p.color).hex + '">' +
        '<div class="jogador-topo">' + colorDotHtml(p, view) +
        '<strong>' + esc(p.name) + '</strong>' + badges + cartas + '</div>' +
        (actions ? '<div class="acoes">' + actions + '</div>' : '') + '</li>';
    }).join('') + '</ul>';
  }

  function renderLobby() {
    $app.className = 'app';
    var view = ui.view;
    var disconnected = view.players.some(function (p) { return !p.connected; });
    var controls = '<div class="cartao destaque"><h2>Convite para a sala</h2>' +
      (ui.relayStatus === 'conectado' ? '' :
        '<p class="legenda">Conectando… o código já é esse; quem digitar ' +
        'entra assim que conectar.</p>') +
      inviteBlockHtml() + '</div>' +
      /* o botão Convite mora no cabeçalho; aqui fica o bloco do convite */
      (view.players.length < 4
        ? (ui.relayStatus === 'falhou'
          ? '<button class="botao" data-action="tentar-servidor-de-novo">' +
            'Tentar conectar de novo</button>' : '')
        : '<p class="legenda">Sala cheia: 4 jogadores.</p>') +
      '<button class="botao grande" data-action="comecar-partida"' +
      (view.players.length < 2 || disconnected ? ' disabled' : '') +
      '>Começar partida</button>' +
      (view.players.length < 2
        ? '<p class="legenda">Convide pelo menos mais um jogador para começar. ' +
          'Qualquer um na sala pode começar.</p>' : '') +
      (disconnected && view.players.length >= 2
        ? '<p class="legenda">Reconecte ou remova quem está desconectado para começar.</p>' : '');
    $app.innerHTML =
      '<section class="cartao"><div class="linha-info"><h1>Sala</h1>' +
      '<button class="botao pequeno fantasma" data-action="sair">Sair</button>' +
      '</div>' + relayStatusHtml() +
      '<p class="legenda">' + view.players.length + ' de 4 jogadores. Meta: ' +
      (TARGETS[view.players.length] || '—') + ' pontos.</p>' +
      playersListHtml(view, { lobby: true }) + controls +
      '</section>' + regrasDiscretoHtml() +
      '<p class="versao">Sea Salt &amp; Paper celulares · versão 57</p>';
    if (ui.qrAberto) showQr(inviteLink());
  }

  function instructionHtml(view) {
    /* Bloco do topo enxuto (v41): rodada + vez de quem já estão na linha
       de cima; aqui só fica o aviso curto do que está acontecendo num
       efeito (roubo/caranguejo). Como mexer na tela não se explica mais
       na mesa — isso mora no Como jogar, aba "Como mexer na tela". */
    if (view.phase !== 'playing') return '';
    if (view.pendingEffect && view.pendingEffect.kind === 'shark') {
      var peI = view.pendingEffect;
      var ladrao = esc(playerName(view, peI.playerId));
      var alvoI = peI.targetId ? esc(playerName(view, peI.targetId)) : '';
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
          esc(playerName(view, peI.targets[0])) + '.';
      }
      return '🦈 ' + ladrao + ' está escolhendo de quem roubar.';
    }
    if (view.currentId === view.youId && view.pendingEffect &&
        view.pendingEffect.kind === 'crab') {
      return ui.crabPile == null
        ? '🦀 Caranguejos: segure numa pilha para ver as cartas dela.'
        : '🦀 Caranguejos: segure na pilha ' + (ui.crabPile + 1) +
          ' para escolher a carta.';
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

  /* Faixa discreta (não-modal) acima da mão sugerindo usar a dupla. */
  function duoSuggestionHtml(view, myTurn) {
    if (!myTurn || view.turnPhase !== 'action' || view.pendingEffect) return '';
    var sugestoes = duoSuggestions(view).filter(function (sg) {
      return !ui.duoDismissed[sg.key];
    });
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
      return '<span class="sugestao-item">' +
        '<span class="sugestao-texto">Você tem ' + DUO_LABELS[sg.kind] +
        ' — usar o recurso?</span>' +
        '<span class="sugestao-acoes">' +
        '<button class="botao pequeno sugestao-usar" ' +
        'data-action="usar-dupla-sugerida" ' +
        'data-cards="' + sg.cards.join(',') + '">Usar</button>' +
        agoraNao + '</span></span>';
    }).join('');
    return '<div class="sugestao-dupla">' + itens + '</div>';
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
      '"></span><strong>' + esc(ra.name) + ':</strong> ' + linha + '</p>';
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
     o recolher nunca os esconde. */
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

  /* Contagem para desfazer antes de finalizar (v42; 5s com aviso na
     v52; sem botão "Finalizar jogada" desde a v54): a vez termina
     sempre pela contagem. A ação que encerraria a vez (pegar do
     descarte, descartar a carta comprada, pegar a carta do
     caranguejo, resolver efeito de dupla sem escolha restante)
     mostra o contador e, sem toque, a vez passa sozinha ao zerar;
     tocar em qualquer parte da tela desfaz (carta volta, vez
     continua minha, sem aviso de vez nova). A passagem só se
     concretiza/replica ao zerar (endTurn só então) — os outros nunca
     veem a vez passar e voltar. Com dupla baixável e sem 7+, a faixa
     Usar/Agora não segura a contagem: "Agora não" entra na contagem
     de 3s (sugestão já dispensada nesta vez não segura nada). Com 7+
     (STOP/ÚLTIMA CHANCE disponíveis, mesmo tendo dupla também), a
     contagem é de 5 segundos e o aviso diz que dá para usar STOP ou
     ÚLTIMA CHANCE: tocar cancela a contagem e volta para a escolha
     (declarar ou baixar dupla) sem desfazer a compra; sem toque, a
     vez passa. Na última vez da ÚLTIMA CHANCE de outro jogador
     declarar não é opção: vale a regra comum (3s, ou segura na
     faixa da dupla). Quando o toque cancela sem desfazer (7+, ou
     depois de efeito de dupla sem pegada para desfazer), abre um
     respiro curto para decidir: se ele não declarar nem baixar
     dupla, a contagem recomeça sozinha (5s se 7+, 3s se não) e a
     vez passa se ele não tocar de novo — sem botão, a vez nunca
     trava sem saída. Declarar STOP/ÚLTIMA CHANCE e baixar dupla não
     têm contagem. Fechar/sair no meio: nada é enviado, a vez fica
     esperando (ao voltar, a contagem recomeça); sair pelo botão
     exige tocar de novo, pois o primeiro toque desfaz/cancela, como
     em qualquer parte da tela. */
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
  /* v54: respiro depois de cancelar a contagem por toque sem desfazer
     (7+ decidindo STOP/ÚLTIMA CHANCE, ou pós-efeito sem pegada para
     desfazer). Sem botão "Finalizar jogada", a contagem recomeça
     sozinha depois do respiro se nada mudou (mesma mão/mesa, ainda
     minha vez de agir): se ele declarou, baixou dupla, devolveu a
     carta ou a vez passou, a chave não bate e nada acontece. */
  var RESPIRO_FINALIZAR_MS = 4000;
  function agendarRespiroFinalizacao(key) {
    if (ui.finalizarRespiro) clearTimeout(ui.finalizarRespiro);
    ui.finalizarRespiro = setTimeout(function () {
      ui.finalizarRespiro = null;
      var v = ui.view;
      if (v && v.phase === 'playing' && v.currentId === v.youId &&
          v.turnPhase === 'action' && !v.pendingEffect &&
          !ui.finalizando && ui.finalizarCancelado === key &&
          chaveFinalizacao(v) === key) {
        ui.finalizarCancelado = null;
        iniciarFinalizacao(v);
        render();
      }
    }, RESPIRO_FINALIZAR_MS);
  }
  function iniciarFinalizacao(view) {
    pararFinalizacao();
    var undo = view.canUndoDraw ? 'undoDraw'
      : view.canRedoKeep ? 'redoKeep' : null;
    /* v52: com STOP/ÚLTIMA CHANCE disponíveis (7+), são 5 segundos
       com aviso; sem isso, os 3 segundos de sempre */
    var declarar = podeDeclarar(view);
    var duracao = declarar ? 5000 : 3000;
    var f = { endsAt: Date.now() + duracao, duracao: duracao,
      declarar: declarar, undo: undo,
      key: chaveFinalizacao(view), timer: null, tick: null };
    ui.finalizando = f;
    f.tick = setInterval(function () {
      var resta = Math.max(0, f.endsAt - Date.now());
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
    if (f.undo && !f.declarar) {
      doAction({ type: f.undo });
    } else {
      /* com 7+, o toque só cancela a contagem e volta para a escolha
         (STOP/ÚLTIMA CHANCE ou dupla) — não desfaz a compra, senão
         ele perderia justamente a opção de declarar. Sem botão de
         finalizar (v54), o respiro recomeça a contagem sozinho se
         ele não decidir nada. */
      ui.finalizarCancelado = f.key;
      agendarRespiroFinalizacao(f.key);
      render();
    }
  }
  function atualizarFinalizacao(view, myTurn) {
    var naAcao = myTurn && view.turnPhase === 'action' &&
      !view.pendingEffect;
    if (!naAcao) pararFinalizacao();
    /* começa sozinha sem escolha real; com 7+ também começa (5s com
       aviso, mesmo se houver dupla). Dupla sem 7+ só segura a
       contagem enquanto a faixa Usar/Agora não estiver na tela:
       "Agora não" (sugestão dispensada) entra na contagem — sem
       botão de finalizar (v54), nada pode segurar a vez sem saída. */
    var sugestaoVisivel = duoSuggestions(view).some(function (sg) {
      return !ui.duoDismissed[sg.key];
    });
    if (!ui.finalizando && naAcao &&
        (podeDeclarar(view) || !sugestaoVisivel) &&
        ui.finalizarCancelado !== chaveFinalizacao(view)) {
      iniciarFinalizacao(view);
    }
  }
  function finalizandoHtml() {
    if (!ui.finalizando) return '';
    var f = ui.finalizando;
    var resta = Math.max(0, f.endsAt - Date.now());
    var texto = f.declarar
      ? 'Você pode usar <strong>STOP</strong> ou ' +
        '<strong>ÚLTIMA CHANCE</strong><br>toque para decidir'
      : 'Finalizando…<br>toque para desfazer';
    return '<div class="finalizando' +
      (f.declarar ? ' finalizando-declarar' : '') +
      '" role="alert" aria-live="polite">' +
      '<span class="finalizando-numero" id="finalizando-numero">' +
      Math.ceil(resta / 1000) + '</span>' +
      '<span class="finalizando-texto">' + texto + '</span>' +
      '<span class="finalizando-trilho"><span class="finalizando-barra" ' +
      'id="finalizando-barra" style="width:' +
      (resta / (f.duracao / 100)) +
      '%"></span></span></div>';
  }

  function renderGame() {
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
       dentro da mesma vez. */
    var eu = null;
    view.players.forEach(function (p) { if (p.id === view.youId) eu = p; });
    var meusBarcos = eu ? eu.table.filter(function (id) {
      return cardType(id) === 'barco';
    }).length : 0;
    var vezExtraBarcos = ui.wasMyBoats != null && meusBarcos > ui.wasMyBoats;
    var novaVez = myTurn && (!ui.wasMyTurn ||
      ui.wasRound !== view.round || vezExtraBarcos);
    if (novaVez) {
      ui.turnSeq++;
      glowTurnBorder();
      playTurnChime();
    }
    ui.wasMyTurn = myTurn;
    ui.wasMyBoats = meusBarcos;
    ui.wasRound = view.round;
    atualizarFinalizacao(view, myTurn);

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

    var html = finalizandoHtml();

    /* ÚLTIMA CHANCE declarada: pop-up fixo na tela (não some ao rolar a
       página) só com "ÚLTIMA CHANCE (nome)", + borda em volta de toda a
       tela enquanto durar (some ao fim da rodada, quando ultimaChance
       volta a ser null). Não bloqueia a última vez de ninguém: pop-up e
       borda são só desenho, sem capturar toque. */
    if (view.ultimaChance && view.phase === 'playing') {
      html += '<div class="borda-ultima-chance" aria-hidden="true"></div>' +
        '<div class="ultima-chance-aviso" role="alert">' +
        '<strong>ÚLTIMA CHANCE (' +
        esc(playerName(view, view.ultimaChance.bettorId)) +
        ')</strong></div>';
    }

    /* bloco do topo em uma linha só: rodada + vez de quem (o Convite foi
       para o cabeçalho, junto do Placar; Sair continua discreto aqui).
       Sem a meta (informação desnecessária aqui, a pedido dele). */
    var vezTexto = view.phase === 'playing'
      ? (myTurn ? 'Sua vez' : 'Vez de ' + esc(playerName(view, view.currentId)))
      : view.phase === 'roundEnd' ? 'Fim da rodada' : 'Fim da partida';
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
      '<span>Rodada ' + view.round + ' · ' + vezTexto +
      ' <span class="topo-seta" aria-hidden="true">▾</span></span>' +
      '<span class="linha-info-botoes">' +
      '<button class="botao pequeno fantasma" data-action="sair">Sair</button>' +
      '</span></div>' +
      '<div class="topo-detalhe">' +
      (instrucao ? '<p class="instrucao">' + instrucao + '</p>' : '') +
      (view.recentActions ? recentesHtml(view) : '') +
      '</div></section>';

    if (view.phase === 'roundEnd' || view.phase === 'matchEnd') {
      html += roundResultHtml(view);
    }

    /* ---------- mesa: baralho + duas pilhas ---------- */
    var podeComprar = myTurn && view.turnPhase === 'draw' && !view.pendingEffect;
    var keepPhase = myTurn && view.turnPhase === 'keep' && view.pendingDraw.length > 1;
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

    [0, 1].forEach(function (pile) {
      var cards = view.discards[pile];
      var top = cards.length ? cards[cards.length - 1] : null;
      var podePegar = podeComprar && top != null;
      var proibida = keepPhase && empty0 !== empty1 && cards.length !== 0;
      /* esperando colocação: tocar na pilha permitida coloca a carta */
      var esperando = keepPhase && ui.keepChoice != null && !proibida;
      /* carta descartada da compra do monte: tocar nela reabre a escolha */
      var topoTroca = !!(view.canRedoKeep && view.canRedoKeep.pile === pile &&
        top === view.canRedoKeep.discardedId);
      html += '<div class="pilha pilha-zona' + (proibida ? ' proibida' : '') +
        (esperando ? ' esperando-alvo' : '') +
        '" data-drop="pilha" data-pile="' + pile + '">' +
        pilhaQuantidadeHtml(cards.length,
          cards.length === 1 ? 'carta nesta pilha' : 'cartas nesta pilha') +
        (top != null
          ? '<button class="carta-botao pilha-topo' +
            (topoTroca ? ' trocar-escolha' : '') +
            '" data-action="' +
            (esperando ? 'confirmar-fica' : topoTroca ? 'trocar-escolha' : 'pegar-descarte') +
            '" data-pile="' + pile + '" data-longpress-pile="' + pile + '"' +
            (podePegar ? ' data-drag="descarte" data-drag-ok="1"' : '') +
            ' aria-label="' + esc(cardLabel(top)) +
            ' (segure para ampliar)">' + cardImg(top, 'pilha-carta') + '</button>'
          : esperando
            ? '<button class="carta-botao" data-action="confirmar-fica" ' +
              'data-pile="' + pile + '"><span class="carta vazia">vazia</span></button>'
            : '<div class="carta vazia">vazia</div>') +
        '</div>';
    });
    html += '</div>';

    /* cartas compradas em evidência, na frente da mesa */
    if (myTurn && view.turnPhase === 'keep' && view.pendingDraw.length) {
      var esperandoId = (view.pendingDraw.length > 1 && ui.keepChoice != null)
        ? view.pendingDraw.filter(function (id) { return id !== ui.keepChoice; })[0]
        : null;
      html += '<div class="compradas"><div class="compradas-titulo">' +
        'Cartas compradas</div>' +
        '<div class="compradas-cartas">' + view.pendingDraw.map(function (id) {
          /* v46: escolheu a que fica, ela sai da demonstração e o
             lugar dela fica vazio (espaço reservado) — assim fica
             claro que falta pegar a outra e dar destino a ela.
             Tocar no vazio desfaz a escolha e as duas voltam. */
          if (view.pendingDraw.length > 1 && ui.keepChoice === id) {
            return '<button class="carta-botao comprada-vazia-botao" ' +
              'data-action="desfazer-escolha-fica" ' +
              'aria-label="Lugar vazio da carta escolhida. ' +
              'Toque para escolher de novo">' +
              '<span class="carta vazia grande-carta comprada-vazia"></span>' +
              '</button>';
          }
          return '<button class="carta-botao' +
            (id === esperandoId ? ' esperando' : '') +
            '" data-action="escolher-fica" data-id="' + id +
            '" data-drag="comprada" data-drag-ok="1" data-longpress-card="' +
            id + '">' +
            cardImg(id, 'grande-carta') +
            (id === esperandoId
              ? '<span class="esperando-selo">esperando a pilha</span>' : '') +
            '</button>';
        }).join('') + '</div>';
      if (view.pendingDraw.length === 1) {
        html += '<button class="botao pequeno" data-action="confirmar-fica">' +
          'Ficar com esta carta</button>';
      }
      html += '</div>';
    }
    html += '</section>';

    /* efeito tubarão em fases, como na mesa física:
       1) quem roubou escolhe o oponente vendo quantas cartas cada um tem;
       2) o alvo embaralha a própria mão (arrastar/tocar para trocar de
          posição ou botão Embaralhar) e confirma — quem roubou espera;
       3) quem roubou vê os versos nas posições exatas deixadas e toca
          numa posição para pegar aquela carta de verdade. */
    if (view.pendingEffect && view.pendingEffect.kind === 'shark' &&
        view.phase === 'playing') {
      var pe = view.pendingEffect;
      var nomeLadrao = esc(playerName(view, pe.playerId));
      var nomeAlvo = pe.targetId ? esc(playerName(view, pe.targetId))
        : (pe.phase === 'target' && pe.targets && pe.targets.length === 1
          ? esc(playerName(view, pe.targets[0])) : '');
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
              esc(alvoP.name) + ' · ' + alvoP.handCount +
              (alvoP.handCount === 1 ? ' carta' : ' cartas') + '</button>';
          }).join('') + '</div></section>';
      } else if (pe.phase === 'shuffle' && view.youId === pe.targetId) {
        html += '<section class="cartao destaque tubarao-cartao ' +
          'embaralhar-cartao"><h2>🦈 ' + nomeLadrao +
          ' vai roubar uma carta sua!</h2>' +
          '<p class="legenda">Embaralhe sua mão e confirme.</p>' +
          '<div class="embaralhar-mao">' + view.yourHand.map(
            function (id, idx) {
              return '<button class="carta-botao embaralhar-carta' +
                (ui.sharkSwapSel === idx ? ' selecionada' : '') +
                '" data-action="embaralhar-tocar" data-index="' + idx +
                '" data-drag="embaralhar" data-drag-ok="1" data-id="' + idx +
                '" data-drop="posicao" data-posicao="' + idx +
                '" aria-label="Posição ' + (idx + 1) + ': ' +
                esc(cardLabel(id)) + '">' +
                cardImg(id, 'mao-carta') +
                '<span class="posicao-rotulo">' + (idx + 1) + 'ª</span>' +
                '</button>';
            }).join('') + '</div>' +
          '<div class="acoes">' +
          '<button class="botao secundario" data-action="embaralhar-botao">' +
          '🔀 Embaralhar</button>' +
          '<button class="botao" data-action="embaralhar-pronto">' +
          'Pronto, pode pegar</button></div></section>';
      } else if (view.youId === pe.playerId &&
          (pe.phase === 'shuffle' ||
           (pe.phase === 'target' && pe.targets.length === 1))) {
        /* alvo único (v53): sem tela de escolha — já mostra aguardando
           ele embaralhar (o direcionamento automático dispara na hora).
           Depois de escolhido o alvo não há cancelar o roubo, e a tela
           de aguardar é só esta linha, sem descrição (pedido dele) */
        html += '<section class="cartao destaque tubarao-cartao">' +
          '<h2>Aguardando ' + nomeAlvo + ' embaralhar.</h2></section>';
      } else if (pe.phase === 'pick' && view.youId === pe.playerId) {
        var versos = '';
        for (var vi = 0; vi < pe.targetHandCount; vi++) {
          versos += '<button class="carta-botao verso-botao" ' +
            'data-action="roubar-posicao" data-index="' + vi +
            '" aria-label="Pegar a carta da posição ' + (vi + 1) + '">' +
            versoCartaHtml('verso-pequeno') +
            '<span class="posicao-rotulo">' + (vi + 1) +
            'ª</span></button>';
        }
        html += '<section class="cartao destaque tubarao-cartao">' +
          '<h2>Pegue uma carta de ' + nomeAlvo + '</h2>' +
          '<div class="versos-mao">' + versos + '</div></section>';
      }
    }

    /* ---------- mão sempre visível (fixa embaixo) ---------- */
    var me = view.players.filter(function (p) { return p.id === view.youId; })[0];
    var myTable = me ? me.table : [];
    var faltam = Math.max(0, 7 - view.yourPoints);
    html += '<section class="mao-fixa' +
      (ui.maoExpandida ? ' expandida' : '') + '" data-drop="mao">' +
      pontosBalaoHtml(view) +
      /* v55: alça para arrastar o bloco da mão para cima/baixo; toque
         nela alterna expandido/recolhido */
      '<button class="mao-alca" data-action="alternar-mao" ' +
      'aria-expanded="' + (ui.maoExpandida ? 'true' : 'false') + '" ' +
      'aria-label="' + (ui.maoExpandida
        ? 'Recolher sua mão: arraste para baixo ou toque'
        : 'Expandir sua mão para ver todas as cartas: arraste para ' +
          'cima ou toque') + '">' +
      '<span class="mao-alca-pilula" aria-hidden="true"></span></button>' +
      duoSuggestionHtml(view, myTurn) +
      '<div class="mao-topo"><strong>Sua mão</strong>' +
      /* v36: os pontos são tocáveis — abrem o resumo de onde eles vêm
         (o bloco expansível que ficava na mesa saiu, liberando espaço) */
      '<button class="mao-pontos" data-action="ver-pontos" ' +
      'title="Toque para ver de onde vêm seus pontos" ' +
      'aria-expanded="' + (ui.pontosAberto ? 'true' : 'false') + '" ' +
      'aria-label="Seus pontos: toque para ver de onde vêm">' +
      view.yourPoints + ' pts' +
      (view.phase === 'playing'
        ? (faltam ? ' · faltam ' + faltam + ' p/ encerrar' : ' · já pode encerrar')
        : '') + ' <span aria-hidden="true">ⓘ</span></button></div>';
    /* v35: baixadas e mão numa fileira só, alinhadas pela base, sem
       rótulo "Baixadas:" — as baixadas menores já se distinguem. A
       fileira rola na horizontal quando há muitas cartas.
       v55: arrastando a alça para cima, o bloco cresce e as cartas se
       realocam em fileiras no espaço aberto (altura guardada na
       sessão); arrastando para baixo, volta à fileira única. */
    if (myTable.length || view.yourHand.length) {
      var podeArrastarMao = myTurn && view.turnPhase === 'action' && !view.pendingEffect;
      html += '<div class="mao mao-rolavel"' +
        (ui.maoExpandida && ui.maoAltura
          ? ' style="height:' + Math.round(ui.maoAltura) + 'px"' : '') +
        '>' +
        myTable.map(function (id, idx) {
          return '<button class="carta-botao baixada-botao' +
            (idx === myTable.length - 1 && view.yourHand.length
              ? ' ultima-baixada' : '') +
            '" data-longpress-card="' + id + '" aria-label="' +
            esc(cardLabel(id)) + ' (baixada; segure para ampliar)">' +
            cardImg(id, 'mini') + '</button>';
        }).join('') +
        view.yourHand.map(function (id) {
            return '<button class="carta-botao' +
            (ui.selected.indexOf(id) !== -1 ? ' selecionada' : '') +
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
            (podeArrastarMao ? ' data-drag="mao" data-drag-ok="1"' : '') +
            '>' + cardImg(id, 'mao-carta') + '</button>';
      }).join('') + '</div>';
    } else {
      html += '<p class="legenda mao-vazia">Nenhuma carta na mão.</p>';
    }
    if (myTurn && view.turnPhase === 'action' && !view.pendingEffect) {
      var kind = duoKindOf(ui.selected);
      /* durante a contagem, tocar em qualquer lugar desfaz/cancela:
         Devolver/Trocar somem (só botões utilizáveis). Não há botão
         "Finalizar jogada" (v54): a vez passa pela contagem. */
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
        (!view.ultimaChance && view.yourPoints >= 7
          ? '<button class="botao pequeno alerta" data-action="stop">STOP</button>' +
            '<button class="botao pequeno alerta" data-action="ultima-chance">' +
            'ÚLTIMA CHANCE</button>' : '') +
        '</div>';
    }
    html += '</section>';

    /* jogadores, placar, registro */
    html += '<section class="cartao jogadores-cartao"><h2>Jogadores</h2>' +
      playersListHtml(view, {}) + '</section>';

    /* placar por rodada não aparece por padrão: o botão "Placar" do
       cabeçalho, ao lado do modo claro/escuro, mostra e esconde.
       Apresentação: a somatória de cada jogador é um número separado e
       bem visível (bloco de totais em cima + linha Total embaixo da
       tabela), sem parênteses; quem está ganhando fica evidente com
       coroa, selo e destaque na cor dele (empate destaca os empatados).
       Nas linhas, só os pontos ganhos naquela rodada. */
    if (view.history.length && ui.placarAberto) {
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
        '<div class="placar-resumo">' + ordenados.map(function (p) {
          var lider = ehLider(p);
          return '<div class="placar-jogador' + (lider ? ' lider' : '') +
            '" style="--cor-jogador:' + playerColorInfo(p.color).hex + '">' +
            '<div class="placar-jogador-nome">' +
            '<span class="cor-bolinha mini" style="background-color:' +
            playerColorInfo(p.color).hex + '"></span>' +
            (lider ? '<span class="placar-coroa" aria-hidden="true">👑</span>' : '') +
            '<strong>' + esc(p.name) + '</strong>' +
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
            (ehLider(p) ? '👑 ' : '') + esc(p.name) + '</th>';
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
        '<p class="legenda">Cada linha é o que a pessoa ganhou naquela ' +
        'rodada; o <strong>Total</strong> é a somatória.' +
        (view.history.some(function (h) {
          return (h.entries || []).some(function (e) {
            return !!entryBonusMode(e, h);
          });
        }) ? ' Número com <span class="pontos-ganhos com-bonus">+0</span> ' +
          'tracejado = com bônus de cor.' : '') +
        ' Toque numa rodada para rever o resumo de cada jogador.</p>' +
        '</section></div>';
    }

    /* v56: na mesa, sem rodapé de versão e sem link "Como jogar" —
       durante o jogo ele mora no nome do jogo, lá em cima. Rodapé e
       link ficam só nas telas de antes da partida. */
    html +=
      /* o espaço da mão fixa vai no FIM da página: no meio, ele virava um
         vão vazio entre a mesa e os jogadores (celular/iPad retrato) */
      '<div class="mao-espaco" aria-hidden="true"></div>';

    $app.innerHTML = html;

    /* espaço para a mão fixa não cobrir o fim da página */
    var maoEl = $app.querySelector('.mao-fixa');
    var espacoEl = $app.querySelector('.mao-espaco');
    if (maoEl && espacoEl) espacoEl.style.height = (maoEl.offsetHeight + 8) + 'px';
    /* v57: mão expandida sem espera correndo (ex.: voltou à mesa com
       ela aberta) ganha a espera de 8s; redesenho com espera já
       correndo não reinicia — só toque/movimento reinicia */
    if (ui.maoExpandida) agendarRecolherMao(true);
  }

  function roundReasonText(reason, betWon) {
    return reason === 'stop'
      ? 'Encerrada com STOP: cada um pontuou as próprias cartas.'
      : reason === 'ultima-chance'
        ? (betWon
          ? 'A ÚLTIMA CHANCE foi ganha: quem apostou somou as cartas e o ' +
            'bônus de cor dele; os outros ficaram só com o bônus de cor deles.'
          : 'A ÚLTIMA CHANCE foi perdida: quem apostou ficou só com o ' +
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
        '<strong>' + esc(e.name) + '</strong>' +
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

  function roundResultHtml(view) {
    var r = view.roundResult;
    if (!r) return '';
    var title = view.phase === 'matchEnd'
      ? (view.tie ? 'Empate!' : esc(playerName(view, view.winnerId)) + ' venceu a partida!')
      : 'Fim da rodada ' + view.round;
    var controls = view.phase === 'roundEnd'
      ? '<button class="botao grande" data-action="proxima-rodada">Próxima rodada</button>'
      : '<button class="botao grande" data-action="nova-partida">Nova partida</button>';
    return '<section class="cartao destaque resultado-cartao"><h2>' + title + '</h2>' +
      '<p class="legenda">' + roundReasonText(r.reason, r.betWon) + '</p>' +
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
          return '<li><strong>' + esc(s.name) + '</strong>: +' + s.gained +
            ' · total ' + s.total + '</li>';
        }).join('') + '</ul>';
    }
    openModal('<h2>Rodada ' + h.round + '</h2>' + corpo +
      '<button class="botao" data-action="fechar-modal">Fechar</button>');
  }

  /* Resumo dos pontos atuais (v36/v37): tocar nos pontos da barra da
     mão ("2 pts · faltam 5 p/ encerrar ⓘ") abre um balãozinho compacto
     ancorado logo acima da barra da mão, perto de onde ele tocou — não
     um modal lá no topo da página. Não cobre cartas nem botões da mão,
     fecha tocando fora, tocando de novo nos pontos, no × ou com Esc, e
     acompanha os pontos se eles mudarem com ele aberto (o renderGame
     redesenha o balão junto). Na vez dele ou fora dela. */
  function pontosBalaoHtml(view) {
    if (!ui.pontosAberto) return '';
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
            : 'Já pode encerrar (STOP ou ÚLTIMA CHANCE).') + '</p>'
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
     descarte. No efeito dos caranguejos, segurar numa pilha já a
     escolhe e abre de imediato o painel com TODAS as cartas dela
     juntas (sem passo "Consultar esta pilha"); a outra pilha fica
     bloqueada, só com o topo visível. Tocar numa carta do painel
     forma a contagem de 3 segundos: tocar fora cancela a seleção e
     o painel continua aberto para escolher outra; sem toque, ao
     zerar a carta vai para a mão (secreta, resto na mesma ordem) e
     a vez passa — com 7+ entra a contagem de 5s avisando do
     STOP/ÚLTIMA CHANCE (v52) e com outra dupla baixável sem 7+ a vez
     espera a decisão dele. A seleção é só
     nesta tela: nada é replicado antes de a contagem zerar. */
  function pararCrabSel() {
    if (!ui.crabSel) return;
    clearTimeout(ui.crabSel.timer);
    clearInterval(ui.crabSel.tick);
    ui.crabSel = null;
  }
  function selecionarCrab(pile, cardId) {
    pararCrabSel();
    var sel = { pile: pile, cardId: cardId, endsAt: Date.now() + 3000,
      timer: null, tick: null };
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
      doAction({ type: 'crabPick', pile: sel.pile, cardId: sel.cardId });
      var v = ui.view;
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
      var sel = ui.crabSel && ui.crabSel.pile === pile ? ui.crabSel : null;
      var grade = cards.slice().reverse().map(function (id, idx) {
        return '<button class="carta-botao crab-carta' +
          (sel && sel.cardId === id ? ' selecionada' : '') +
          '" data-action="crab-escolher" data-pile="' + pile +
          '" data-id="' + id + '" aria-label="' + esc(cardLabel(id)) +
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
        '</div>');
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
      '<p><strong>Na sua vez:</strong> pegue a carta de cima de um dos ' +
      'dois descartes <em>ou</em> compre 2 do baralho, fique com 1 e ' +
      'descarte a outra numa pilha — se uma pilha estiver vazia, o ' +
      'descarte vai para ela. Depois, se quiser, baixe duplas para usar ' +
      'o efeito e, com 7+ pontos, declare o fim da rodada.</p>' +
      '<p><strong>As pilhas de descarte não podem ser olhadas:</strong> ' +
      'só a carta do topo é visível. A única exceção é a dupla de ' +
      'caranguejos: segure numa pilha e ela abre inteira só para ' +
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
      'numerosa (cor diferente para cada sereia; o branco da sereia ' +
      'não conta como cor).</p>' +
      '<p><strong>Encerrar:</strong> com 7+ pontos, declare ' +
      '<strong>STOP</strong> (todos pontuam as próprias cartas) ou ' +
      '<strong>ÚLTIMA CHANCE</strong> (cada outro joga uma última vez e ' +
      'a sua mão fica protegida, ninguém rouba de você; ' +
      'se ninguém passar você — empate também ganha — você soma as ' +
      'cartas e o bônus de cor, 1 ponto por carta da sua cor mais ' +
      'numerosa, e os outros ficam só com o bônus de cor deles; se ' +
      'alguém passar, você fica só com o seu bônus e os outros pontuam ' +
      'as cartas).</p>' +
      '<p>Se o baralho acabar no fim de uma vez sem ninguém encerrar, a ' +
      'rodada termina e ninguém pontua.</p>';
  }
  function regrasTelaHtml() {
    var mao = '<span class="tela-mao">' + cardImg(1, 'tela-carta') +
      cardImg(10, 'tela-carta') + cardImg(36, 'tela-carta') + '</span>';
    return telaPassoHtml(
        cardImg(7, 'tela-carta') + telaArrastoHtml() + mao,
        'Pegar do descarte',
        'Arraste a carta de cima de uma pilha para a sua mão, embaixo — ' +
        'ou toque nela. Aí aparece uma <strong>contagem de 3 ' +
        'segundos</strong>: sem tocar em nada, a vez passa sozinha; ' +
        'tocando em qualquer parte da tela, você desfaz e a carta ' +
        'volta para a pilha. Também dá para arrastar a carta de volta ' +
        'para a pilha, ou tocar em <strong>Devolver à pilha</strong>. ' +
        'Com dupla para baixar e sem 7+, aparece a faixa ' +
        '<strong>Usar</strong>/<strong>Agora não</strong>: “Agora ' +
        'não” entra na contagem. Com <strong>7+ pontos</strong>, a ' +
        'contagem vira <strong>5 segundos</strong> e o aviso diz que ' +
        'você pode usar <strong>STOP</strong> ou <strong>ÚLTIMA ' +
        'CHANCE</strong>: tocando na tela, a contagem cancela e você ' +
        'decide — se não declarar nem baixar dupla, ela volta depois ' +
        'de um respiro curto e a vez passa. Não há botão de ' +
        'finalizar jogada: a vez passa sempre pela contagem.') +
      telaPassoHtml(
        '<span class="tela-com-toque">' + versoCartaHtml('tela-verso') +
        telaToqueHtml() + '</span>' + telaSetaHtml() +
        '<span class="tela-duas">' +
        '<span class="tela-vazia"></span>' +
        cardImg(41, 'tela-carta') + '</span>',
        'Comprar do monte',
        'Toque no baralho (o barquinho): as 2 cartas aparecem no meio ' +
        'da tela, com as pilhas e a sua mão ainda visíveis. Toque na ' +
        'que fica com você (ou arraste ela para a mão): ela sai dali e ' +
        'o lugar dela fica <strong>vazio</strong> — aí pegue a outra e ' +
        'arraste para uma pilha, ou toque na pilha. Se uma pilha ' +
        'estiver vazia, o descarte vai obrigatoriamente para ela (a ' +
        'outra fica apagada). Para trocar a escolha: toque na outra ' +
        'carta, toque no lugar vazio, ou — já descartada — toque na ' +
        'carta que ficou na mão ou no botão <strong>Trocar a ' +
        'escolha</strong>. <strong>Descartou, começa a contagem de 3 ' +
        'segundos</strong> e a vez passa sozinha — tocar em qualquer ' +
        'parte da tela desfaz e as duas cartas voltam para você ' +
        'escolher de novo. Com dupla para baixar e sem 7+, a faixa ' +
        '<strong>Usar</strong>/<strong>Agora não</strong> espera a ' +
        'sua escolha — “Agora não” entra na contagem. Com ' +
        '<strong>7+ pontos</strong>, são <strong>5 segundos</strong> ' +
        'com o aviso de que <strong>STOP</strong> e <strong>ÚLTIMA ' +
        'CHANCE</strong> estão disponíveis para você: toque para ' +
        'cancelar a contagem e decidir; se não decidir, ela volta ' +
        'depois de um respiro curto e a vez passa.') +
      telaPassoHtml(
        '<span class="tela-dupla">' + cardImg(3, 'tela-carta') +
        '<span class="tela-dupla-sobre">' + cardImg(4, 'tela-carta') +
        '</span></span><span class="tela-botoes-dupla">' +
        '<span class="tela-selo-botao">Usar</span>' +
        '<span class="tela-selo-botao tela-selo-agora">Agora não</span>' +
        '</span>',
        'Baixar uma dupla',
        'Arraste uma carta sobre a outra na sua mão, ou toque nas ' +
        'duas — com o par selecionado aparece o botão <strong>Baixar ' +
        'dupla</strong>. Se você tiver uma dupla, aparece uma faixa ' +
        'acima da mão, com <strong>Usar</strong> e <strong>Agora ' +
        'não</strong> lado a lado: toque em Usar e o efeito acontece ' +
        'na hora (caranguejos abrem uma pilha, peixes compram 1, ' +
        'tubarão rouba, barcos já começam a outra vez). “Agora não” ' +
        'dispensa o aviso e entra na contagem que passa a vez — não ' +
        'há botão de finalizar jogada. Na mão só aparecem botões que ' +
        'dá para usar naquele momento.') +
      telaPassoHtml(
        '<span class="tela-com-toque">' + cardImg(55, 'tela-carta') +
        telaToqueHtml() + '</span>' + telaSetaHtml() +
        cardImg(55, 'tela-carta tela-carta-grande'),
        'Ampliar uma carta',
        'Pressione e segure numa carta da pilha, da sua mão ou das ' +
        'compradas para ver ela grande, com o nome e o que a dupla ' +
        'dela faz. Na pilha, fora do caranguejo, só a carta do topo ' +
        'aparece — as de baixo ninguém olha. Toque na tela para ' +
        'fechar.') +
      telaPassoHtml(
        '<span class="tela-crab">' + cardImg(24, 'tela-carta') +
        cardImg(18, 'tela-carta tela-crab-escolhida') +
        cardImg(43, 'tela-carta') + telaToqueHtml() + '</span>',
        'Caranguejos: pegar do descarte',
        'Baixou a dupla de caranguejos, <strong>segure numa ' +
        'pilha</strong>: ela já abre mostrando <strong>todas as ' +
        'cartas dela juntas</strong>, e a outra pilha fica fechada. ' +
        'Toque na carta que você quer: forma a <strong>contagem de ' +
        '3 segundos</strong> — tocando fora, cancela e você escolhe ' +
        'outra ali mesmo; sem tocar, a carta vai para a sua mão sem ' +
        'ninguém ver qual foi e a vez passa. Se com ela você ficar ' +
        'com <strong>7+ pontos</strong>, entra a contagem de ' +
        '<strong>5 segundos</strong> avisando que <strong>STOP</strong> ' +
        'e <strong>ÚLTIMA CHANCE</strong> estão disponíveis — toque ' +
        'para cancelar e decidir; se não decidir, a contagem volta ' +
        'depois de um respiro curto. Com outra dupla para baixar e ' +
        'sem 7+, a faixa <strong>Usar</strong>/<strong>Agora ' +
        'não</strong> espera a sua decisão, e “Agora não” entra na ' +
        'contagem.') +
      telaPassoHtml(
        '<span class="tela-pontos">7 pts · pode encerrar ⓘ</span>' +
        telaSetaHtml() +
        '<span class="tela-balao">Dupla +1<br>Pinguins +3<br>' +
        'Sereia +3</span>',
        'Ver de onde vêm seus pontos',
        'Toque nos seus pontos, ali na barra da sua mão: abre um ' +
        'balãozinho com o resumo item a item dos seus pontos atuais. A ' +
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
        'Com muitas cartas, a sua mão rola para o lado. Para ver ' +
        'todas de uma vez, <strong>arraste para cima</strong> a ' +
        'alçazinha no topo do bloco <strong>“Sua mão”</strong>: o ' +
        'bloco cresce acompanhando o dedo e as cartas se ' +
        '<strong>realocam em fileiras</strong> no espaço aberto. ' +
        'Arraste para baixo para recolher de volta à fileira única — ' +
        'ou só <strong>toque na alça</strong> para abrir e fechar. ' +
        'Se você ficar <strong>8 segundos sem tocar nem mexer na ' +
        'tela</strong>, o bloco <strong>abaixa devagar sozinho</strong> ' +
        'até o tamanho original — mesmo que você tenha aumentado só ' +
        'um pouquinho, qualquer aumento volta; com o dedo encostado ' +
        'na tela, mesmo parado, ele não volta — os 8 segundos contam ' +
        'a partir de ' +
        'soltar o dedo. Tocar durante a descida interrompe.') +
      telaPassoHtml(
        '<span class="tela-versos">' +
        '<span class="tela-verso-num">' + versoCartaHtml('tela-verso') +
        '<b>1</b></span>' +
        '<span class="tela-verso-num tela-verso-tocado">' +
        versoCartaHtml('tela-verso') + '<b>2</b>' + telaToqueHtml() +
        '</span>' +
        '<span class="tela-verso-num">' + versoCartaHtml('tela-verso') +
        '<b>3</b></span></span>',
        'Roubar com tubarão + nadador',
        'Escolha o oponente vendo quantas cartas cada um tem (quem ' +
        'declarou ÚLTIMA CHANCE está protegido e não entra na lista). ' +
        'Com <strong>um oponente só</strong> — partida de 2, ou os ' +
        'outros protegidos/sem cartas — não há escolha: vai ' +
        '<strong>direto para ele embaralhar</strong>. ' +
        'Ele recebe o aviso <strong>com som e vibração</strong> e ' +
        'embaralha a mão dele — arrastando, tocando em duas cartas ou ' +
        'no botão <strong>Embaralhar</strong> — e confirma em ' +
        '“Pronto, pode pegar”. Aí as cartas dele aparecem viradas, nas ' +
        'posições exatas que ele deixou: toque numa posição e você ' +
        'pega aquela carta de verdade. Escolhido o oponente, não dá ' +
        'para cancelar o roubo. Se roubarem de você, um ' +
        'aviso só seu mostra qual carta foi tirada e por quem — os ' +
        'outros não veem.') +
      telaPassoHtml(
        '<span class="tela-encerrar"><span class="tela-botao-stop">' +
        'STOP</span><span class="tela-botao-uc">ÚLTIMA CHANCE</span>' +
        '</span>',
        'Encerrar a rodada',
        'Os botões <strong>STOP</strong> e <strong>ÚLTIMA ' +
        'CHANCE</strong> só aparecem junto da sua mão quando você tem ' +
        '7+ pontos. Ao terminar a jogada com 7+, a contagem é de ' +
        '<strong>5 segundos</strong> (não 3) e o aviso lembra que você ' +
        'pode usar <strong>STOP</strong> ou <strong>ÚLTIMA ' +
        'CHANCE</strong>: toque na tela para cancelar a contagem e ' +
        'decidir; se não declarar nem baixar dupla, a contagem volta ' +
        'depois de um respiro curto e a vez passa. Não há botão de ' +
        'finalizar jogada: a vez passa sempre pela contagem. Se ' +
        'alguém declarar ÚLTIMA ' +
        'CHANCE, o aviso fica ' +
        'fixo na tela com o nome de quem declarou, com uma borda em ' +
        'volta da tela enquanto durar, e cada outro joga uma última ' +
        'vez. Como pontua cada um está na aba “Regras do jogo”.') +
      telaPassoHtml(
        '<span class="tela-convite"><span class="tela-codigo">K7P' +
        '<span class="tela-codigo-seta">↻</span></span>' +
        '<span class="tela-qr" aria-hidden="true"></span>' +
        '<span class="tela-selo-botao">Placar</span></span>',
        'Convite, código e placar',
        'O botão <strong>Convite</strong>, no topo, mostra o código da ' +
        'sala (3 letras e números) e quem já entrou; o QR Code só ' +
        'aparece ao tocar em “Mostrar QR Code”, e tocar em “Link do ' +
        'convite” copia o link. Quem entra pela câmera do celular cai ' +
        'direto na tela do nome; pelo código, digita na tela inicial. ' +
        'Se o código não funcionar, quem está na sala toca na setinha ' +
        '<strong>↻</strong> ao lado dele e gera um código novo para a ' +
        'mesma sala, sem derrubar ninguém. Qualquer um na sala pode ' +
        'convidar e começar a partida (com 2 ou mais). O botão ' +
        '<strong>Placar</strong> mostra os pontos por rodada — toque ' +
        'numa rodada para rever o resumo dela; número circulado com ' +
        'tracejado dourado é rodada com bônus de cor.') +
      telaPassoHtml(
        '<span class="tela-topo-desenho">' +
        '<span class="tela-topo-linha">Rodada 1 · Sua vez ' +
        '<span class="tela-topo-seta">▾</span></span>' +
        '<span class="tela-topo-detalhe">Luciane: descartou ' +
        cardImg(7, 'tela-carta-mini') + '</span></span>' +
        telaToqueHtml(),
        'O bloco da vez abre e recolhe',
        'O bloco fininho em cima da mesa mostra a rodada e de quem é ' +
        'a vez. Quando a vez muda ou alguém joga, ele <strong>se ' +
        'expande</strong> mostrando a última ação — com a miniatura da ' +
        'carta quando ela é pública; carta secreta nunca aparece — e ' +
        'depois <strong>se recolhe sozinho</strong>, para a mesa ficar ' +
        'mais alta na tela. Toque nele para abrir ou fechar na mão.') +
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
        'A bolinha ao lado do seu nome, já na tela de entrada, escolhe ' +
        'sua cor antes de entrar; na sala e na mesa, toque nela para ' +
        'trocar — se escolher a cor de outra pessoa, vocês trocam, e ' +
        'nunca ficam duas iguais. Quando a ' +
        'borda da tela brilhar duas vezes (com som e vibração), é a sua ' +
        'vez. Sua mão fica sempre visível embaixo, e o botão ' +
        '<strong>Sair</strong> volta à tela inicial sem derrubar os ' +
        'outros: quem voltar pelo código recupera mão, pontos e vez. ' +
        'Durante o jogo, tocar no nome <strong>Sea Salt &amp; Paper</strong> ' +
        'lá em cima abre o <strong>Como jogar</strong>.');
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
      '</div><button class="botao" data-action="fechar-modal">Fechar</button>');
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

     Recolher sozinha (v57): expandida e 8 segundos sem nenhum
     toque/movimento na tela, o bloco abaixa devagar até o tamanho
     original. Dedo encostado — mesmo parado, segurando uma carta ou
     arrastando — segura a espera: os 8s só contam a partir de soltar
     o dedo e sem novo toque/movimento. Toque/movimento durante a
     descida interrompe onde está e volta a contar os 8s. A contagem
     de finalizar não é afetada. */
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
  function iniciarDescidaMao() {
    if (!ui.maoExpandida || ui.maoDescendo || maoDrag ||
        maoDedosNaTela()) return;
    var els = maoElementos();
    if (!els.cartas) { aplicarMao(false, null); return; }
    var lim = maoLimites(els.cartas, els.bloco);
    var inicio = ui.maoAltura || els.cartas.offsetHeight || lim.base;
    /* qualquer aumento acima do original volta — mesmo um pouquinho */
    if (inicio <= lim.base) { aplicarMao(false, null); return; }
    /* desce devagar: alguns segundos, proporcional ao quanto abriu */
    var duracao = Math.min(3200, 1200 + (inicio - lim.base) * 4);
    var comeco = Date.now();
    ui.maoDescendo = true;
    ui.maoDescidaTimer = setInterval(function () {
      var p = (Date.now() - comeco) / duracao;
      if (p >= 1) {
        pararDescidaMao();
        aplicarMao(false, null); // tamanho original, fileira única
        return;
      }
      var suave = p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2;
      aplicarMao(true, inicio + (lim.base - inicio) * suave);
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
  function maoElementos() {
    return {
      bloco: $app.querySelector('.mao-fixa'),
      cartas: $app.querySelector('.mao-rolavel'),
      alca: $app.querySelector('.mao-alca')
    };
  }
  /* altura de uma fileira (recolhida) e teto da área das cartas:
     o bloco todo não passa de ~70% da tela */
  function maoLimites(cartas, bloco) {
    var primeira = cartas ? cartas.querySelector('.carta-botao') : null;
    var base = primeira && primeira.offsetHeight
      ? primeira.offsetHeight + 16 : 132;
    var resto = bloco && cartas
      ? Math.max(0, bloco.offsetHeight - cartas.offsetHeight) : 110;
    var teto = Math.round((window.innerHeight || 700) * 0.7) - resto;
    return { base: base, teto: Math.max(base + 40, teto) };
  }
  function aplicarMao(expandida, altura) {
    ui.maoExpandida = !!expandida;
    ui.maoAltura = expandida ? altura : null;
    var els = maoElementos();
    if (els.bloco) {
      els.bloco.classList.toggle('expandida', ui.maoExpandida);
    }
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
    /* v57: recolhida, nada de espera/descida; expandida (fora da
       descida), a espera de 8s corre — arrastando a alça ou com o
       dedo na tela, agendarRecolherMao segura e ela começa ao soltar */
    if (!ui.maoExpandida) { pararEsperaMao(); pararDescidaMao(); }
    else if (!ui.maoDescendo) agendarRecolherMao();
  }
  function alternarMao() {
    if (ui.maoExpandida) { aplicarMao(false, null); return; }
    var els = maoElementos();
    if (!els.cartas) { aplicarMao(true, null); return; }
    /* abre já em fileiras e mede quanto precisa para caber tudo,
       sem passar do teto; se não couber, a área rola na vertical */
    els.bloco.classList.add('expandida');
    var lim = maoLimites(els.cartas, els.bloco);
    var precisa = els.cartas.scrollHeight || lim.base + 120;
    aplicarMao(true, Math.min(Math.max(precisa, lim.base + 40), lim.teto));
  }
  document.addEventListener('pointerdown', function (ev) {
    var alca = ev.target.closest ? ev.target.closest('.mao-alca') : null;
    if (!alca) return;
    var els = maoElementos();
    if (!els.cartas) return;
    var lim = maoLimites(els.cartas, els.bloco);
    maoDrag = {
      pointerId: ev.pointerId, startY: ev.clientY,
      startAltura: els.cartas.offsetHeight || ui.maoAltura || lim.base,
      base: lim.base, teto: lim.teto, altura: null, moveu: false
    };
    try { alca.setPointerCapture(ev.pointerId); } catch (e) { /* ok */ }
  });
  document.addEventListener('pointermove', function (ev) {
    if (!maoDrag || ev.pointerId !== maoDrag.pointerId) return;
    var dy = maoDrag.startY - ev.clientY; // para cima = positivo
    if (Math.abs(dy) > 4) maoDrag.moveu = true;
    if (!maoDrag.moveu) return;
    ev.preventDefault();
    var altura = Math.min(Math.max(maoDrag.startAltura + dy,
      maoDrag.base), maoDrag.teto);
    maoDrag.altura = altura;
    /* realoca em fileiras assim que abre espaço; qualquer aumento
       acima do original conta como expandida (v57) */
    aplicarMao(altura > maoDrag.base, altura);
  }, { passive: false });
  function fimArrastoMao(ev) {
    if (!maoDrag || ev.pointerId !== maoDrag.pointerId) return;
    var drag = maoDrag;
    maoDrag = null;
    if (!drag.moveu) return; // foi toque: o clique alterna
    ui.suppressClickUntil = Date.now() + 400;
    /* soltou no tamanho original: recolhe de vez; qualquer aumento
       acima dele fica na altura e volta sozinho após 8s (v57) */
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
    if (drag.kind === 'embaralhar') return tipo === 'posicao';
    if (drag.kind === 'descarte') return tipo === 'mao';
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

  function encerrarArrasto() {
    if (dragState && dragState.ghost) dragState.ghost.remove();
    if (dragState && dragState.origem) {
      dragState.origem.classList.remove('arrastando-origem');
    }
    document.body.classList.remove('arrastando');
    limparDestaques();
    dragState = null;
  }

  function soltarCarta(drag, alvo) {
    var view = ui.view;
    if (!view || !dropValido(drag, alvo)) return;
    var tipo = alvo.getAttribute('data-drop');
    if (drag.kind === 'descarte' && tipo === 'mao') {
      doAction({ type: 'takeDiscard', pile: drag.pile });
    } else if (drag.kind === 'comprada' && tipo === 'mao') {
      if (view.pendingDraw.length === 1) {
        doAction({ type: 'keepCard', cardId: drag.id, pile: 0 });
      } else {
        ui.keepChoice = drag.id;
        render();
      }
    } else if (drag.kind === 'comprada' && tipo === 'pilha') {
      var fica = view.pendingDraw.filter(function (id) { return id !== drag.id; })[0];
      doAction({ type: 'keepCard', cardId: fica,
        pile: Number(alvo.getAttribute('data-pile')) });
    } else if (drag.kind === 'mao' && tipo === 'pilha') {
      doAction({ type: 'undoDraw' });
    } else if (drag.kind === 'mao' && tipo === 'carta') {
      doAction({ type: 'playDuo',
        cards: [drag.id, Number(alvo.getAttribute('data-carta'))] });
    } else if (drag.kind === 'embaralhar' && tipo === 'posicao') {
      trocarPosicoesEmbaralhar(drag.id,
        Number(alvo.getAttribute('data-posicao')));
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
      id: el.getAttribute('data-id') != null ? Number(el.getAttribute('data-id')) : null,
      pile: el.getAttribute('data-pile') != null ? Number(el.getAttribute('data-pile')) : null,
      origem: el,
      imgSrc: img ? img.src : null,
      startX: ev.clientX, startY: ev.clientY,
      ativo: false, ghost: null, pointerId: ev.pointerId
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
      if (dx * dx + dy * dy < 64) return; // ainda é toque
      dragState.ativo = true;
      document.body.classList.add('arrastando');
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
    }
    ev.preventDefault();
    if (dragState.ghost) {
      dragState.ghost.style.left = ev.clientX + 'px';
      dragState.ghost.style.top = ev.clientY + 'px';
    }
    var alvo = alvoSobDedo(ev.clientX, ev.clientY);
    document.querySelectorAll('.alvo-hover').forEach(function (el) {
      if (el !== alvo) el.classList.remove('alvo-hover');
    });
    if (alvo && dropValido(dragState, alvo)) alvo.classList.add('alvo-hover');
  }, { passive: false });

  function fimArrasto(ev) {
    if (longPress && ev.pointerId === longPress.pointerId) {
      cancelarLongPress(); // soltou antes de ampliar: toque normal
    }
    if (!dragState || ev.pointerId !== dragState.pointerId) return;
    var drag = dragState;
    if (drag.ativo) {
      ui.suppressClickUntil = Date.now() + 400;
      var alvo = ev.type === 'pointerup' ? alvoSobDedo(ev.clientX, ev.clientY) : null;
      encerrarArrasto();
      if (alvo) soltarCarta(drag, alvo);
    } else {
      encerrarArrasto();
    }
  }
  document.addEventListener('pointerup', fimArrasto);
  document.addEventListener('pointercancel', fimArrasto);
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
    ui.selected = []; ui.keepChoice = null;
    /* próxima sala começa pelo código, sem QR Code de cara */
    ui.qrAberto = false; ui.linkCopiado = false; ui.linkManual = false;
    if (ui.topoTimer) clearTimeout(ui.topoTimer);
    ui.topoTimer = null; ui.topoChave = null; ui.topoExpandido = false;
    limparHashConvite();
    closeModal();
    renderHome();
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
    if (!document.hidden) publishRoomCode(ui.relay);
  });
  /* contagem de finalizar: toque em qualquer parte da tela desfaz, e
     esse toque não executa outra coisa (captura, antes de tudo) */
  document.addEventListener('pointerdown', function (ev) {
    if (!ui.finalizando) return;
    /* arrastar a alça da mão (v55) e tocar no título/pop-up do
       "Como jogar" (v56) não cancelam a contagem */
    if (ev.target.closest &&
        ev.target.closest('.mao-alca, #titulo-botao, #titulo-popup')) return;
    ev.preventDefault();
    ev.stopPropagation();
    desfazerFinalizacao();
  }, true);
  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape' && $modal.classList.contains('aberto')) {
      closeModal();
    } else if (ev.key === 'Escape') {
      fecharPopupTitulo();
    } else if (ev.key === 'Escape' && ui.pontosAberto) {
      ui.pontosAberto = false;
      render();
    } else if ((ev.key === 'Enter' || ev.key === ' ') && ev.target.closest &&
        ev.target.closest('[data-action="alternar-topo"]') &&
        !ev.target.closest('[data-action="sair"]')) {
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
    var action = el.getAttribute('data-action');
    var id = el.getAttribute('data-id');
    var pile = el.getAttribute('data-pile');
    switch (action) {
      case 'alternar-tema':
        aplicarTema(temaAtual() === 'escuro' ? 'claro' : 'escuro', true);
        break;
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
        openColorPickerInicial();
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
        if (ui.pendingInvite) acceptInvite(ui.pendingInvite);
        break;
      }
      case 'entrar-convite-link':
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
            toast('Você e ' + donoCor.name + ' trocaram de cor.');
          }
        }
        break;
      }
      case 'alternar-topo': alternarTopoPopup(); break;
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
      case 'confirmar-convite': {
        var convite = document.getElementById('convite-colar');
        acceptInvite(convite ? convite.value : '');
        break;
      }
      case 'entrar-sala':
        startJoin();
        break;
      case 'continuar-salva':
        continuarSalva();
        break;
      case 'apagar-salva':
        apagarPartidasSalvas();
        renderHome();
        break;
      case 'voltar-inicio':
        voltarAoInicio();
        break;
      case 'abrir-menu-titulo': alternarPopupTitulo(); break;
      case 'regras': fecharPopupTitulo(); openRules(); break;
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
      case 'copiar-link-convite': {
        /* tocar em "Link do convite" já copia o endereço, sem mostrá-lo;
           só se a cópia falhar é que o link aparece para copiar na mão */
        var linkConvite = inviteLink();
        var copiou = function () {
          ui.linkCopiado = true;
          ui.linkManual = false;
          refreshInvite();
          toast('Link copiado.');
        };
        var copiaManual = function () {
          ui.linkCopiado = false;
          ui.linkManual = true;
          refreshInvite();
          var ta = document.getElementById('codigo-mostrar');
          if (ta) ta.select();
          toast('Copie o link do convite.');
        };
        var copiaAntiga = function () {
          var ta = document.createElement('textarea');
          ta.value = linkConvite;
          ta.setAttribute('readonly', '');
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          var ok = false;
          try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
          ta.remove();
          if (ok) copiou(); else copiaManual();
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(linkConvite).then(copiou)
            .catch(copiaAntiga);
        } else {
          copiaAntiga();
        }
        break;
      }
      case 'cancelar-entrada': closeModal(); break;
      case 'reconectar': openInviteModal(); break;
      case 'remover-jogador':
        doAction({ type: 'removePlayer', targetId: id });
        break;
      case 'comecar-partida': doAction({ type: 'startMatch' }); break;
      case 'ler-convite':
        openScanner(function (code) { acceptInvite(code); },
          function () { renderJoinStep(); });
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
      case 'comprar-duas': doAction({ type: 'drawTwo' }); break;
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
        render();
        break;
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
      case 'escolher-fica':
        ui.keepChoice = Number(id);
        render();
        break;
      case 'desfazer-escolha-fica':
        /* tocou no lugar vazio: as duas cartas voltam para escolher */
        ui.keepChoice = null;
        render();
        break;
      case 'confirmar-fica': {
        var keepId = ui.view.pendingDraw.length === 1
          ? ui.view.pendingDraw[0] : ui.keepChoice;
        doAction({ type: 'keepCard', cardId: keepId,
          pile: pile == null ? 0 : Number(pile) });
        break;
      }
      case 'trocar-escolha':
        doAction({ type: 'redoKeep' });
        break;
      case 'selecionar-carta': {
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
        /* "Agora não" entra na contagem (v54): limpa um eventual
           cancelamento/respiro para a contagem começar já no render,
           sem esperar o respiro acabar */
        ui.finalizarCancelado = null;
        if (ui.finalizarRespiro) {
          clearTimeout(ui.finalizarRespiro);
          ui.finalizarRespiro = null;
        }
        render();
        break;
      case 'crab-escolher':
        /* tocou numa carta do painel: forma a contagem de 3s */
        selecionarCrab(Number(pile), Number(id));
        break;
      case 'crab-cancelar':
        /* tocou fora da carta: cancela a seleção e o painel fica
           aberto para escolher outra; sem seleção, fecha o painel */
        if (ui.crabSel) {
          var pilhaCancela = ui.crabSel.pile;
          pararCrabSel();
          openPileZoom(pilhaCancela);
        } else closeModal();
        break;
      case 'roubar-alvo':
        doAction({ type: 'sharkTarget', targetId: id });
        break;
      case 'embaralhar-tocar': {
        var posTocar = Number(el.getAttribute('data-index'));
        if (ui.sharkSwapSel == null) {
          ui.sharkSwapSel = posTocar;
          render();
        } else if (ui.sharkSwapSel === posTocar) {
          ui.sharkSwapSel = null;
          render();
        } else {
          trocarPosicoesEmbaralhar(ui.sharkSwapSel, posTocar);
        }
        break;
      }
      case 'embaralhar-botao': {
        var ordemNova = ui.view ? ui.view.yourHand.slice() : [];
        for (var bi = ordemNova.length - 1; bi > 0; bi--) {
          var bj = Math.floor(Math.random() * (bi + 1));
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
      case 'stop': doAction({ type: 'declareStop' }); break;
      case 'ultima-chance': doAction({ type: 'declareUltimaChance' }); break;
      case 'proxima-rodada': doAction({ type: 'nextRound' }); break;
      case 'nova-partida': doAction({ type: 'newMatch' }); break;
    }
  });

  /* convite vindo no link (#entrar=...): guarda para o botão de entrada */
  try {
    var hashMatch = String(location.hash || '').match(/entrar=([0-9]+\.[A-Za-z0-9_-]+)/);
    if (hashMatch) {
      decodeInvite(hashMatch[1]); // valida; se for lixo, ignora
      ui.pendingInvite = hashMatch[1];
    }
  } catch (e) { ui.pendingInvite = null; }

  renderHome();
})(typeof window !== 'undefined' ? window : globalThis);
