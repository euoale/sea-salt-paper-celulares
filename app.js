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
    /* ?v=47 força o celular de quem entra a buscar a página nova em vez de
       uma cópia antiga guardada; o convite vai no #fragmento */
    return String(baseUrl).split('#')[0].split('?')[0] + '?v=47#entrar=' +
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
            'recarregar a página — todos precisam estar na versão 47.');
        }
        if (msg.type === 'hello') {
          var seq = ++relay.seq;
          encryptEnvelope(relay.key, relay.peerId + '/' + relay.session,
            env.from, seq, { type: 'error',
              message: 'Versão antiga do jogo: recarregue a página para ' +
                'entrar na sala (versão 47).' }).then(function (t) {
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
              'versão 47 — versões antigas não entram na mesma partida.' +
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
      '<p class="versao">Sea Salt &amp; Paper celulares · versão 47</p>';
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
      '<p class="versao">Sea Salt &amp; Paper celulares · versão 47</p>';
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
  /* Verso da carta (v41): a imagem exata que o Alexandre mandou
     (azul-marinho ornamentado, barquinho de origami com sol dourado em
     cima e invertido embaixo, "Sea Salt & Paper" no topo e invertido
     embaixo, âncoras, conchas, losango com estrela no centro) — sem
     redesenhar, sem recortar, sem mudar desenho/cores/texto. Só
     adaptação técnica: redimensionada para 420x630 e comprimida em
     WebP (qualidade 85) para embutir como data URL, já que o push é
     só texto; proporção original 2:3 mantida inteira. */
  var VERSO_CARTA_IMG = 'data:image/webp;base64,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' +
      'Iq0xBxuBJOjOjbXqPdAU6GlLei/Fpy/GQlC/e6lpSzst/r+ifWd8BUb+AJl9n1RCYd+nN1FvryhllkwHHHePprpjpCL2cZlQDJ7m' +
      'u7JIwniBpOTko0aEBWHwJuv65siXlfgq9DX1xKq/QcazPJ1c+CuciSWdfwSC1kjdvZAkfYQ1L47ZX+laRMWQhcok5pHgVs7AOhaJ' +
      'DrWmRnui3XXsnPA5/gxIkXvTdh/O922OgLBvGpKorxGtLzD5sIoCHaGtOOJg08thkp+VaR5WjpZS63p3oDsOKeR/Fjrhpel59lui' +
      'LTnsEzxSX6qJ9VfeY6M8o6+mJ6SklH20gjNAqJr4pA4ta+5WdZSeO/oyEIdLNlDjjl7BprZTqpfFv1Twc3tsbDRIE18gAMZct1fJ' +
      'eYL9nH68NEbhef9rv+KldHWZYHuXB/8iuY/aBP/8GpZpmLuRVlFPgh0cG23LLS/C42EKVfn3ZjBQoY9KrSR3gJrYKgwN5IPVISLv' +
      'z9jwR8tZPUn/ve0jqcjDjDhy1P3uSexLbP3MVYJb82flaCN2OwoKIW/f7PHdz/jNDUakMm565qIK/esEMNlKI4yIU0K2WXJPrCrQ' +
      'XNTQc4CHhoVf2Z16w2uHTxsJiQhgjDyyi7qodmKdZiAFpoPAEH2xci8sSIVveb0Ym9Z3WO+6Ne3dFgrzlZ8GKyxDDlPdgTbQECAp' +
      'AjORFeI5Q3zqsJfkyT9nPhsyQd/EwXYek3TaYKr/c6MRoS7uFJiqy6aqRJk4v9MfgNV9Wy+9/L2g8G8MJlqhxcL2VznshYHIoQT1' +
      'NyzajZiCB1udtFbtYbaq97kmYO68+WKb4KW0hdjD9GTXhWQtVjg5uDHlZtGwtUh8vNuzgkV0DcQnYr2pJuKEEOpEPyguihQLwh5z' +
      'Ltz+YV4sOvd9vpHYW3MuM43vziWjcpYFK+lQlZIym17mhdm7TgVot83CPFjkgJy0S59TP04xeb47StqwfGSkTIPKLw92eLerpKlf' +
      'klvRaJtjQs0wU0wofLJDouTmahPxmvmH2f0UgmnfDsOq7SCwhXnlf6XYySDp2l9um8gHrJcNHKr5L04xk8QVEL3AxldDxnlLa2G9' +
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
      '<p class="versao">Sea Salt &amp; Paper celulares · versão 47</p>';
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
      return '🦀 Caranguejos: segure numa pilha para consultar.';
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
        view.pendingEffect.kind === 'crab')) ui.crabPile = null;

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
      '<p class="versao">Sea Salt &amp; Paper celulares · versão 47</p>' +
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

  /* Segurar numa pilha: só a carta do topo ampliada, com nome e ação —
     não é permitido olhar as pilhas de descarte. Exceção, a dupla de
     caranguejos: o jogador escolhe UMA pilha ("Consultar esta pilha") e
     só então vê as cartas dela, em fileira tocável, para pegar uma sem
     mostrar; a outra pilha continua só com o topo visível. Fechar sem
     pegar e segurar de novo reabre a mesma pilha escolhida. */
  function openPileZoom(pile, cardId) {
    var view = ui.view;
    if (!view) return;
    var cards = view.discards[pile];
    if (!cards.length) return;
    var top = cards[cards.length - 1];
    var crabMine = view.currentId === view.youId && view.pendingEffect &&
      view.pendingEffect.kind === 'crab' && view.phase === 'playing';
    var consultando = crabMine && ui.crabPile === pile;
    var shown = consultando && cards.indexOf(cardId) !== -1 ? cardId : top;
    var fileira = consultando ? cards.slice().reverse().map(function (id, idx) {
      return '<button class="carta-botao pilha-fileira-carta' +
        (id === shown ? ' selecionada' : '') +
        '" data-action="ampliar-carta-pilha" data-pile="' + pile +
        '" data-id="' + id + '" aria-label="' + esc(cardLabel(id)) +
        (idx === 0 ? ' (topo)' : '') + '">' +
        cardImg(id, 'mini-carta') + '</button>';
    }).join('') : '';
    var acao = '';
    if (consultando) {
      acao = '<button class="botao grande" data-action="pegar-crab" data-pile="' +
        pile + '" data-id="' + shown + '">Pegar esta carta</button>' +
        (cards.length > 1
          ? '<p class="legenda pilha-fileira-titulo">Pilha ' + (pile + 1) +
            ' · ' + cards.length + ' cartas — toque numa carta para ampliar. ' +
            'O resto volta na mesma ordem e ninguém vê qual você pegou:</p>' +
            '<div class="pilha-fileira">' + fileira + '</div>'
          : '');
    } else if (crabMine && ui.crabPile == null) {
      acao = '<p class="legenda">Dupla de caranguejos: você pode consultar ' +
        'uma pilha só, sem embaralhar, e pegar uma carta sem mostrar. ' +
        'Escolhida a pilha, a outra continua fechada.</p>' +
        '<button class="botao grande" data-action="consultar-pilha" ' +
        'data-pile="' + pile + '">Consultar esta pilha</button>';
    } else if (crabMine) {
      acao = '<p class="legenda">Você já escolheu consultar a pilha ' +
        (ui.crabPile + 1) + '; esta continua só com o topo visível.</p>';
    }
    openModal('<div class="carta-ampliada" data-action="fechar-modal">' +
      cardImg(shown, 'ampliada-carta') +
      '<p class="carta-ampliada-nome">' + esc(cardLabel(shown)) + '</p>' +
      '<p class="carta-ampliada-acao">' + esc(cardActionText(shown)) + '</p>' +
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
      'caranguejos: escolha <strong>uma</strong> pilha, consulte só ela ' +
      'sem embaralhar e pegue qualquer carta, sem mostrar aos outros; ' +
      'o resto volta na mesma ordem e a outra pilha continua fechada.</p>' +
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
        'para fechar. É segurando na pilha que, com a dupla de ' +
        'caranguejos, você toca em “Consultar esta pilha”.') +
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
    if (ev.target === $modal) { closeModal(); return; }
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
      case 'ampliar-carta-pilha':
        openPileZoom(Number(pile), Number(id));
        break;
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
      case 'consultar-pilha':
        /* escolhe a única pilha que o caranguejo pode consultar */
        ui.crabPile = Number(pile);
        openPileZoom(ui.crabPile);
        break;
      case 'pegar-crab':
        closeModal();
        doAction({ type: 'crabPick', pile: Number(pile), cardId: Number(id) });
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
