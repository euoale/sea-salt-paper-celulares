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
           escolha real (7+ declarar ou dupla baixável) a contagem nem
           começa até ele resolver. Com 1 carta comprada só não há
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
             começa na hora — sem precisar apertar "Finalizar jogada".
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
    /* ?v=49 força o celular de quem entra a buscar a página nova em vez de
       uma cópia antiga guardada; o convite vai no #fragmento */
    return String(baseUrl).split('#')[0].split('?')[0] + '?v=49#entrar=' +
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
    /* contagem de 3s para desfazer antes de finalizar (v42, só na minha
       tela): { endsAt, timer, tick, undo, key } ou null; chave da
       contagem cancelada por toque quando não há o que desfazer */
    finalizando: null,
    finalizarCancelado: null,
    /* roubo: posição tocada para trocar ao embaralhar (só interface) e
       chave do aviso sonoro já tocado para o alvo não repetir a cada
       redesenho */
    sharkSwapSel: null,
    sharkAlertKey: null,
    /* avisos de carta roubada de mim (só interface, só na minha tela):
       fila para não perder o aviso se outro pop-up estiver aberto */
    rouboAvisos: [],
    rouboAtual: null,
    /* pop-up "de onde vêm seus pontos" aberto (só interface): tocar nos
       pontos da barra da mão abre; se os pontos mudarem com ele aberto,
       o conteúdo se atualiza no redesenho */
    pontosAberto: false,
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

  /* ---------- modal ---------- */
  function openModal(html, ehRoubo) {
    if (ui.rouboAtual && !ehRoubo) {
      ui.rouboAvisos.unshift(ui.rouboAtual); // volta para a fila
      ui.rouboAtual = null;
    }
    ui.pontosAberto = false;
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
            'recarregar a página — todos precisam estar na versão 49.');
        }
        if (msg.type === 'hello') {
          var seq = ++relay.seq;
          encryptEnvelope(relay.key, relay.peerId + '/' + relay.session,
            env.from, seq, { type: 'error',
              message: 'Versão antiga do jogo: recarregue a página para ' +
                'entrar na sala (versão 49).' }).then(function (t) {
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
              'versão 49 — versões antigas não entram na mesma partida.' +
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

  /* "Como jogar" bem discreto: linkzinho pequeno e apagado no rodapé das
     telas (inicial, sala e mesa), sem botão grande chamando atenção.
     Continua acessível para quem procurar; as regras não mudam. */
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
      '<p class="versao">Sea Salt &amp; Paper celulares · versão 49</p>';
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
      '<p class="versao">Sea Salt &amp; Paper celulares · versão 49</p>';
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
     já que o push é só texto; proporção original 2:3 mantida. */
  var VERSO_CARTA_IMG = 'data:image/webp;base64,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' +
      'AAAA';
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
      '<p class="versao">Sea Salt &amp; Paper celulares · versão 49</p>';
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

  /* Contagem de 3 segundos para desfazer antes de finalizar (v42):
     a ação que encerraria a vez (pegar do descarte, descartar a carta
     comprada) não pede "Finalizar jogada": mostra o contador e, sem
     toque, a vez passa sozinha ao zerar; tocar em qualquer parte da
     tela desfaz (carta volta, vez continua minha, sem aviso de vez
     nova). A passagem só se concretiza/replica ao zerar (endTurn só
     então) — os outros nunca veem a vez passar e voltar. Com escolha
     real (7+ para declarar ou dupla baixável) a contagem não começa
     até resolver; apertar Finalizar nesse estado entra na contagem, e
     o toque volta para a escolha. Depois de baixar dupla/efeito sem
     mais escolha, a contagem é só de finalizar: o toque cancela a
     finalização automática e o botão Finalizar volta. Declarar
     STOP/ÚLTIMA CHANCE e baixar dupla não têm contagem. Fechar/sair no
     meio: nada é enviado, a vez fica esperando (ao voltar, a contagem
     recomeça); sair pelo botão exige tocar de novo, pois o primeiro
     toque desfaz, como em qualquer parte da tela. */
  function escolhaReal(view) {
    return (!view.ultimaChance && view.yourPoints >= 7) ||
      hasPlayableDuo(view.yourHand);
  }
  function chaveFinalizacao(view) {
    var eu = null;
    view.players.forEach(function (p) { if (p.id === view.youId) eu = p; });
    return view.round + '|' + ui.turnSeq + '|' +
      view.yourHand.join(',') + '|' + (eu ? eu.table.join(',') : '');
  }
  function pararFinalizacao() {
    if (!ui.finalizando) return;
    clearTimeout(ui.finalizando.timer);
    clearInterval(ui.finalizando.tick);
    ui.finalizando = null;
  }
  function iniciarFinalizacao(view) {
    pararFinalizacao();
    var undo = view.canUndoDraw ? 'undoDraw'
      : view.canRedoKeep ? 'redoKeep' : null;
    var f = { endsAt: Date.now() + 3000, undo: undo,
      key: chaveFinalizacao(view), timer: null, tick: null };
    ui.finalizando = f;
    f.tick = setInterval(function () {
      var resta = Math.max(0, f.endsAt - Date.now());
      var num = document.getElementById('finalizando-numero');
      if (num) num.textContent = String(Math.ceil(resta / 1000));
      var barra = document.getElementById('finalizando-barra');
      if (barra) barra.style.width = (resta / 30) + '%';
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
    }, 3000);
  }
  function desfazerFinalizacao() {
    var f = ui.finalizando;
    if (!f) return;
    pararFinalizacao();
    ui.suppressClickUntil = Date.now() + 500;
    if (f.undo) {
      doAction({ type: f.undo });
    } else {
      ui.finalizarCancelado = f.key;
      render();
    }
  }
  function atualizarFinalizacao(view, myTurn) {
    var naAcao = myTurn && view.turnPhase === 'action' &&
      !view.pendingEffect;
    if (ui.finalizando && !naAcao) pararFinalizacao();
    if (!ui.finalizando && naAcao && !escolhaReal(view) &&
        ui.finalizarCancelado !== chaveFinalizacao(view)) {
      iniciarFinalizacao(view);
    }
  }
  function finalizandoHtml() {
    if (!ui.finalizando) return '';
    var resta = Math.max(0, ui.finalizando.endsAt - Date.now());
    return '<div class="finalizando" role="alert" aria-live="polite">' +
      '<span class="finalizando-numero" id="finalizando-numero">' +
      Math.ceil(resta / 1000) + '</span>' +
      '<span class="finalizando-texto">Finalizando…<br>' +
      'toque para desfazer</span>' +
      '<span class="finalizando-trilho"><span class="finalizando-barra" ' +
      'id="finalizando-barra" style="width:' + (resta / 30) +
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
      var nomeAlvo = pe.targetId ? esc(playerName(view, pe.targetId)) : '';
      if (pe.phase === 'target' && view.youId === pe.playerId) {
        html += '<section class="cartao destaque tubarao-cartao">' +
          '<h2>Roubar uma carta de…</h2>' +
          '<p class="legenda">Escolha o oponente. Ele embaralha a mão ' +
          'dele e você pega uma carta pela posição.</p>' +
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
          '<p class="legenda">Embaralhe sua mão: arraste uma carta sobre ' +
          'outra para trocar de posição, toque em duas para trocar, ou ' +
          'toque em <strong>Embaralhar</strong>. As posições são reais: ' +
          nomeLadrao + ' vai pegar a carta da posição que escolher. ' +
          'Quando terminar, confirme.</p>' +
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
      } else if (pe.phase === 'shuffle' && view.youId === pe.playerId) {
        html += '<section class="cartao destaque tubarao-cartao">' +
          '<h2>Aguardando ' + nomeAlvo + ' embaralhar…</h2>' +
          '<p class="legenda">' + nomeAlvo + ' está trocando as cartas ' +
          'de posição. Quando ele confirmar, as cartas aparecem viradas ' +
          'para você escolher a posição.</p>' +
          '<button class="botao pequeno fantasma" ' +
          'data-action="roubar-cancelar">Cancelar o roubo</button>' +
          '</section>';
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
          '<p class="legenda">As cartas estão viradas, nas posições que ' +
          nomeAlvo + ' deixou. Toque numa posição para pegar aquela ' +
          'carta.</p><div class="versos-mao">' + versos + '</div></section>';
      }
    }

    /* ---------- mão sempre visível (fixa embaixo) ---------- */
    var me = view.players.filter(function (p) { return p.id === view.youId; })[0];
    var myTable = me ? me.table : [];
    var faltam = Math.max(0, 7 - view.yourPoints);
    html += '<section class="mao-fixa" data-drop="mao">' +
      pontosBalaoHtml(view) +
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
       fileira rola na horizontal quando há muitas cartas; a barra não
       cresce em altura nem quebra para uma linha de baixo. */
    if (myTable.length || view.yourHand.length) {
      var podeArrastarMao = myTurn && view.turnPhase === 'action' && !view.pendingEffect;
      html += '<div class="mao mao-rolavel">' +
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
      /* durante a contagem de 3s, tocar em qualquer lugar desfaz:
         Devolver/Trocar/Finalizar somem (só botões utilizáveis) */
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
        (!ui.finalizando
          ? '<button class="botao pequeno secundario" data-action="finalizar-jogada">Finalizar jogada</button>'
          : '') +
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

    html += regrasDiscretoHtml() +
      '<p class="versao">Sea Salt &amp; Paper celulares · versão 49</p>' +
      /* o espaço da mão fixa vai no FIM da página: no meio, ele virava um
         vão vazio entre a mesa e os jogadores (celular/iPad retrato) */
      '<div class="mao-espaco" aria-hidden="true"></div>';

    $app.innerHTML = html;

    /* espaço para a mão fixa não cobrir o fim da página */
    var maoEl = $app.querySelector('.mao-fixa');
    var espacoEl = $app.querySelector('.mao-espaco');
    if (maoEl && espacoEl) espacoEl.style.height = (maoEl.offsetHeight + 8) + 'px';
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
        return 'Tubarão — com um nadador: escolha um oponente, ele embaralha ' +
          'a mão e você pega uma carta pela posição.';
      case 'nadador':
        return 'Nadador — com um tubarão: escolha um oponente, ele embaralha ' +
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
     a vez passa — salvo escolha real restante (7+ declarar ou outra
     dupla baixável), aí a vez espera a decisão dele. A seleção é só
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
        '<p class="legenda">Toque na carta que você quer pegar — ' +
        'ninguém vê qual foi, e o resto volta na mesma ordem. ' +
        'A outra pilha continua fechada.</p>' +
        contagem +
        '<div class="crab-grade">' + grade + '</div>' +
        '</div>');
      return;
    }
    var acao = crabMine
      ? '<p class="legenda">Você já escolheu a pilha ' +
        (ui.crabPile + 1) + '; esta continua só com o topo visível.</p>'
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
      'carta de outro jogador pela posição (veja “Como mexer na tela”).</p>' +
      '<p><strong>Pontos:</strong> coleções de conchas, polvos, pinguins ' +
      'e marinheiros; farol, cardume, colônia de pinguins e capitão ' +
      'multiplicam; cada sereia vale 1 ponto por carta da sua cor mais ' +
      'numerosa (cor diferente para cada sereia).</p>' +
      '<p><strong>Encerrar:</strong> com 7+ pontos, declare ' +
      '<strong>STOP</strong> (todos pontuam as próprias cartas) ou ' +
      '<strong>ÚLTIMA CHANCE</strong> (cada outro joga uma última vez; ' +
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
        'volta para a pilha.') +
      telaPassoHtml(
        '<span class="tela-com-toque">' + versoCartaHtml('tela-verso') +
        telaToqueHtml() + '</span>' + telaSetaHtml() +
        '<span class="tela-duas">' +
        '<span class="tela-vazia"></span>' +
        cardImg(41, 'tela-carta') + '</span>',
        'Comprar do monte',
        'Toque no baralho (o barquinho): as 2 cartas aparecem no meio ' +
        'da tela, com as pilhas e a sua mão ainda visíveis. Toque na ' +
        'que fica com você: ela sai dali e o lugar dela fica ' +
        '<strong>vazio</strong> — aí pegue a outra e arraste para ' +
        'uma pilha, ou toque na pilha. <strong>Descartou, começa a ' +
        'contagem de 3 segundos</strong> e a vez passa sozinha — ' +
        'tocar em qualquer parte da tela desfaz e as duas cartas ' +
        'voltam para você escolher de novo. Com dupla para baixar ou ' +
        '7+ para encerrar, a contagem só começa depois da sua ' +
        'escolha.') +
      telaPassoHtml(
        '<span class="tela-dupla">' + cardImg(3, 'tela-carta') +
        '<span class="tela-dupla-sobre">' + cardImg(4, 'tela-carta') +
        '</span></span><span class="tela-selo-botao">Usar</span>',
        'Baixar uma dupla',
        'Arraste uma carta sobre a outra na sua mão, ou toque nas duas. ' +
        'Se você tiver uma dupla, aparece uma faixa acima da mão: ' +
        'toque em <strong>Usar</strong> e o efeito acontece na hora ' +
        '(barcos já começam a outra vez). “Agora não” dispensa o aviso ' +
        'nesta vez.') +
      telaPassoHtml(
        '<span class="tela-com-toque">' + cardImg(55, 'tela-carta') +
        telaToqueHtml() + '</span>' + telaSetaHtml() +
        cardImg(55, 'tela-carta tela-carta-grande'),
        'Ampliar uma carta',
        'Pressione e segure numa carta da pilha ou da sua mão para ver ' +
        'ela grande, com o nome e o que a dupla dela faz. Toque na tela ' +
        'para fechar.') +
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
        'ninguém ver qual foi e a vez passa. Com outra dupla para ' +
        'baixar ou 7+ para encerrar, a vez espera a sua decisão.') +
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
        '<span class="tela-versos">' +
        '<span class="tela-verso-num">' + versoCartaHtml('tela-verso') +
        '<b>1</b></span>' +
        '<span class="tela-verso-num tela-verso-tocado">' +
        versoCartaHtml('tela-verso') + '<b>2</b>' + telaToqueHtml() +
        '</span>' +
        '<span class="tela-verso-num">' + versoCartaHtml('tela-verso') +
        '<b>3</b></span></span>',
        'Roubar com tubarão + nadador',
        'Escolha o oponente vendo quantas cartas cada um tem. Ele ' +
        'recebe o aviso e embaralha a mão dele — arrastando, tocando em ' +
        'duas cartas ou no botão <strong>Embaralhar</strong> — e ' +
        'confirma. Aí as cartas dele aparecem viradas, nas posições ' +
        'exatas que ele deixou: toque numa posição e você pega aquela ' +
        'carta de verdade. Se roubarem de você, um aviso mostra qual ' +
        'carta foi tirada.') +
      telaPassoHtml(
        '<span class="tela-encerrar"><span class="tela-botao-stop">' +
        'STOP</span><span class="tela-botao-uc">ÚLTIMA CHANCE</span>' +
        '</span>',
        'Encerrar a rodada',
        'Com 7+ pontos aparecem os botões <strong>STOP</strong> e ' +
        '<strong>ÚLTIMA CHANCE</strong> junto da sua mão. Se alguém ' +
        'declarar ÚLTIMA CHANCE, o aviso fica fixo na tela com o nome ' +
        'de quem declarou, e cada outro joga uma última vez.') +
      telaPassoHtml(
        '<span class="tela-convite"><span class="tela-codigo">K7P' +
        '<span class="tela-codigo-seta">↻</span></span>' +
        '<span class="tela-qr" aria-hidden="true"></span>' +
        '<span class="tela-selo-botao">Placar</span></span>',
        'Convite, código e placar',
        'O botão <strong>Convite</strong>, no topo, mostra o código da ' +
        'sala (3 letras e números) e quem já entrou; o QR Code só ' +
        'aparece ao tocar em “Mostrar QR Code”, e tocar em “Link do ' +
        'convite” copia o link. Se o código não funcionar, quem está ' +
        'na sala toca na setinha <strong>↻</strong> ao lado dele e ' +
        'gera um código novo para a mesma sala. O botão ' +
        '<strong>Placar</strong> mostra os pontos por rodada — toque ' +
        'numa rodada para rever o resumo dela.') +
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
        'expande</strong> mostrando a última ação e depois <strong>se ' +
        'recolhe sozinho</strong>, para a mesa ficar mais alta na tela. ' +
        'Toque nele para abrir ou fechar na mão.') +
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
        'Toque na bolinha ao lado do seu nome para escolher sua cor — ' +
        'se escolher a cor de outra pessoa, vocês trocam. Quando a ' +
        'borda da tela brilhar duas vezes (com som e vibração), é a sua ' +
        'vez. Sua mão fica sempre visível embaixo, e o botão ' +
        '<strong>Sair</strong> volta à tela inicial sem derrubar os ' +
        'outros: quem voltar pelo código recupera mão, pontos e vez.');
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
    ev.preventDefault();
    ev.stopPropagation();
    desfazerFinalizacao();
  }, true);
  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape' && $modal.classList.contains('aberto')) {
      closeModal();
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
      case 'regras': openRules(); break;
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
      case 'roubar-cancelar':
        doAction({ type: 'sharkCancel' });
        break;
      case 'devolver-pilha': doAction({ type: 'undoDraw' }); break;
      case 'finalizar-jogada':
        /* com escolha real, Finalizar entra na contagem de 3s (toque
           volta para a escolha/desfaz); sem escolha a contagem já
           começou sozinha e este botão nem aparece */
        if (ui.view) { iniciarFinalizacao(ui.view); render(); }
        break;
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
