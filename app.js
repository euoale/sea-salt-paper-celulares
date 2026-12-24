/*
 * Sea Salt & Paper — versão celulares (GitHub Pages + WebRTC)
 *
 * A página é entregue pelo GitHub Pages; a partida roda no celular de quem
 * convida (anfitrião), que guarda baralho, mãos e placar e valida todas as
 * jogadas. Os outros celulares se conectam direto ao anfitrião (WebRTC,
 * sem servidor de partida) com pareamento manual por QR Code/código.
 *
 * Este arquivo contém: (1) motor do jogo puro, (2) sinalização compacta
 * para QR, (3) interface do navegador. As partes 1 e 2 também rodam em
 * Node para os testes (module.exports no fim).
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
  var PRESET_NAMES = ['João Paulo', 'Luciane', 'Eduardo', 'Alexandre', 'Marcele',
    'Leonardo', 'Maria Júlia'];
  var TARGETS = { 2: 40, 3: 35, 4: 30 };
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

  /* ---------------- Estado e motor (só roda no anfitrião) ---------------- */
  function createGame(hostName, seed) {
    return {
      version: 1,
      phase: 'lobby', // lobby | playing | roundEnd | matchEnd
      players: [{
        id: 'p1', name: hostName, isHost: true, connected: true,
        total: 0, hand: [], table: [], extraTurns: 0
      }],
      nextId: 2,
      deck: [], discards: [[], []],
      current: 0, turnPhase: 'draw', // draw | keep | action
      pendingDraw: [], pendingEffect: null, // {kind:'crab'|'shark', playerId}
      round: 1, target: null, lastEnderId: null,
      ultimaChance: null, // {bettorId, remaining:[playerIds]}
      log: [], history: [], roundResult: null,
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
  function allCardCount(state) {
    var c = state.deck.length + state.discards[0].length + state.discards[1].length +
      state.pendingDraw.length;
    state.players.forEach(function (p) { c += p.hand.length + p.table.length; });
    return c;
  }
  function playerCards(p) { return p.hand.concat(p.table); }
  function playerPoints(p) { return scoreCards(playerCards(p)).total; }

  function startTurn(state) {
    var noDraw = state.deck.length === 0 &&
      state.discards[0].length === 0 && state.discards[1].length === 0;
    state.turnPhase = noDraw ? 'action' : 'draw';
    state.pendingDraw = [];
    state.pendingEffect = null;
    log(state, 'Vez de ' + state.players[state.current].name + '.');
  }

  function startRound(state, firstIndex) {
    var ids = [];
    for (var i = 1; i <= 58; i++) ids.push(i);
    shuffle(state, ids);
    state.players.forEach(function (p) { p.hand = []; p.table = []; p.extraTurns = 0; });
    state.discards = [[ids.pop()], [ids.pop()]];
    state.deck = ids;
    state.current = firstIndex;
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
        playerId: p.id, name: p.name,
        hand: p.hand.slice(), table: p.table.slice(),
        items: sc.items, cardPoints: sc.total,
        bonus: extra.bonus || 0, bonusColor: extra.bonusColor || null,
        gained: gainedById[p.id] || 0, total: p.total
      };
    });
  }

  function finishRound(state, reason, gainedById, extraById) {
    state.players.forEach(function (p) { p.total += gainedById[p.id] || 0; });
    state.history.push({
      round: state.round, reason: reason,
      scores: state.players.map(function (p) {
        return { playerId: p.id, name: p.name, gained: gainedById[p.id] || 0, total: p.total };
      })
    });
    state.roundResult = {
      reason: reason,
      entries: revealEntries(state, gainedById, extraById),
      betWon: extraById && extraById._betWon != null ? extraById._betWon : null,
      bettorId: state.ultimaChance ? state.ultimaChance.bettorId : null
    };
    state.ultimaChance = null;
    state.pendingEffect = null;
    state.pendingDraw = [];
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
    var gained = {};
    state.players.forEach(function (p) { gained[p.id] = 0; });
    state.roundResult = {
      reason: 'sereias', entries: revealEntries(state, gained, null),
      betWon: null, bettorId: null
    };
    log(state, player.name + ' juntou as 4 sereias e venceu a partida na hora!');
    return true;
  }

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
      } else {
        gained[p.id] = playerPoints(p);
      }
    });
    state.lastEnderId = bettor.id;
    log(state, exceeded
      ? bettor.name + ' perdeu a ÚLTIMA CHANCE e ficou só com o bônus de cor (+' +
        bonusInfo.count + ').'
      : bettor.name + ' ganhou a ÚLTIMA CHANCE e somou o bônus de cor (+' +
        bonusInfo.count + ').');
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
    var player = findPlayer(state, playerId);
    if (!player) return err('Jogador não encontrado.');
    var isHost = player.isHost;
    var i, pile, cardId;

    switch (action.type) {
      case 'addPlayer': {
        if (!isHost) return err('Só o anfitrião adiciona jogadores.');
        if (state.phase !== 'lobby') return err('A partida já começou.');
        if (state.players.length >= 4) return err('A sala já tem 4 jogadores.');
        var name = String(action.name || '').trim().slice(0, 30);
        if (!name) return err('Nome vazio.');
        var np = {
          id: 'p' + state.nextId++, name: name, isHost: false, connected: true,
          total: 0, hand: [], table: [], extraTurns: 0
        };
        state.players.push(np);
        log(state, name + ' entrou na sala.');
        return { ok: true, playerId: np.id };
      }
      case 'removePlayer': {
        if (!isHost) return err('Só o anfitrião remove jogadores.');
        if (state.phase !== 'lobby') return err('A partida já começou.');
        var idx = playerIndex(state, action.targetId);
        if (idx <= 0) return err('Não dá para remover esse jogador.');
        log(state, state.players[idx].name + ' saiu da sala.');
        state.players.splice(idx, 1);
        return OK;
      }
      case 'startMatch': {
        if (!isHost) return err('Só o anfitrião começa a partida.');
        if (state.phase !== 'lobby') return err('A partida já começou.');
        if (state.players.length < 2) return err('Precisa de pelo menos 2 jogadores.');
        if (state.players.some(function (p) { return !p.connected; })) {
          return err('Há jogador desconectado na sala.');
        }
        state.players.forEach(function (p) { p.total = 0; });
        state.history = [];
        state.round = 1;
        state.target = TARGETS[state.players.length];
        state.winnerId = null; state.tie = false;
        log(state, 'Partida começou com ' + state.players.length + ' jogadores.');
        startRound(state, 0); // primeira rodada: anfitrião começa
        return OK;
      }
      case 'nextRound': {
        if (!isHost) return err('Só o anfitrião avança a rodada.');
        if (state.phase !== 'roundEnd') return err('A rodada ainda não terminou.');
        state.round++;
        var first = (playerIndex(state, state.lastEnderId) + 1) % state.players.length;
        startRound(state, first);
        return OK;
      }
      case 'newMatch': {
        if (!isHost) return err('Só o anfitrião reinicia a partida.');
        if (state.phase === 'playing') return err('A rodada está em andamento.');
        state.players.forEach(function (p) {
          p.total = 0; p.hand = []; p.table = []; p.extraTurns = 0;
        });
        state.deck = []; state.discards = [[], []]; state.pendingDraw = [];
        state.pendingEffect = null; state.ultimaChance = null;
        state.history = []; state.roundResult = null; state.round = 1;
        state.winnerId = null; state.tie = false; state.phase = 'lobby';
        log(state, 'Nova partida: todos de volta à sala.');
        return OK;
      }
    }

    /* ---- ações de jogo: só na vez do jogador ---- */
    if (state.phase !== 'playing') return err('Não há rodada em andamento.');
    if (state.players[state.current].id !== playerId) return err('Não é a sua vez.');

    if (state.pendingEffect) {
      if (state.pendingEffect.playerId !== playerId) return err('Aguarde o efeito da dupla.');
      if (state.pendingEffect.kind === 'crab' && action.type !== 'crabPick') {
        return err('Escolha uma carta de um descarte (efeito dos caranguejos).');
      }
      if (state.pendingEffect.kind === 'shark' && action.type !== 'sharkPick') {
        return err('Escolha de quem roubar uma carta (tubarão + nadador).');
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
        state.turnPhase = 'action';
        log(state, player.name + ' pegou a carta do descarte ' + (pile + 1) + '.');
        checkMermaids(state, player);
        return OK;
      }
      case 'drawTwo': {
        if (state.turnPhase !== 'draw') return err('Você já comprou nesta vez.');
        if (state.deck.length === 0) return err('O baralho acabou.');
        state.pendingDraw = [state.deck.pop()];
        if (state.deck.length > 0) state.pendingDraw.push(state.deck.pop());
        state.turnPhase = 'keep';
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
        state.turnPhase = 'action';
        checkMermaids(state, player);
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
        cards.forEach(function (id) {
          player.hand.splice(player.hand.indexOf(id), 1);
          player.table.push(id);
        });
        if (kind === 'barco') {
          player.extraTurns++;
          log(state, player.name + ' baixou dupla de barcos e jogará de novo.');
        } else if (kind === 'peixe') {
          if (state.deck.length > 0) {
            player.hand.push(state.deck.pop());
            log(state, player.name + ' baixou dupla de peixes e comprou uma carta.');
            checkMermaids(state, player);
          } else {
            log(state, player.name + ' baixou dupla de peixes, mas o baralho acabou.');
          }
        } else if (kind === 'caranguejo') {
          log(state, player.name + ' baixou dupla de caranguejos.');
          if (state.discards[0].length + state.discards[1].length > 0) {
            state.pendingEffect = { kind: 'crab', playerId: playerId };
          } else {
            log(state, 'Os descartes estão vazios: sem carta para pegar.');
          }
        } else if (kind === 'tubarao') {
          log(state, player.name + ' baixou tubarão + nadador.');
          if (sharkTargets(state, playerId).length > 0) {
            state.pendingEffect = { kind: 'shark', playerId: playerId };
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
        state.pendingEffect = null;
        log(state, player.name + ' pegou uma carta do descarte ' + (pile + 1) + '.');
        checkMermaids(state, player);
        return OK;
      }
      case 'sharkPick': {
        if (!state.pendingEffect || state.pendingEffect.kind !== 'shark') {
          return err('Nenhum efeito de tubarão pendente.');
        }
        var target = findPlayer(state, action.targetId);
        if (!target || sharkTargets(state, playerId).indexOf(target.id) === -1) {
          return err('Não dá para roubar desse jogador.');
        }
        i = Math.floor(rand(state) * target.hand.length);
        cardId = target.hand.splice(i, 1)[0];
        player.hand.push(cardId);
        state.pendingEffect = null;
        log(state, player.name + ' roubou uma carta de ' + target.name + '.');
        checkMermaids(state, player);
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
        player.extraTurns = 0;
        if (action.type === 'declareStop') {
          var gained = {};
          state.players.forEach(function (p) { gained[p.id] = playerPoints(p); });
          state.lastEnderId = player.id;
          log(state, player.name + ' declarou STOP com ' + pts + ' pontos!');
          finishRound(state, 'stop', gained, null);
        } else {
          var order = [];
          for (i = 1; i < state.players.length; i++) {
            order.push(state.players[(state.current + i) % state.players.length].id);
          }
          state.ultimaChance = { bettorId: player.id, remaining: order };
          log(state, player.name + ' declarou ÚLTIMA CHANCE com ' + pts +
            ' pontos! Cada outro jogador tem uma última vez.');
          state.current = playerIndex(state, order[0]);
          startTurn(state);
        }
        return OK;
      }
      case 'endTurn': {
        if (state.turnPhase !== 'action') return err('Compre uma carta antes de passar a vez.');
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

  function markConnected(state, playerId, connected) {
    var p = findPlayer(state, playerId);
    if (p) p.connected = connected;
  }

  /* Visão de um jogador: só a própria mão; mãos alheias nunca saem daqui,
     exceto na revelação de fim de rodada/partida (roundResult). */
  function viewFor(state, playerId) {
    var me = findPlayer(state, playerId);
    var current = state.players[state.current];
    var myScore = me ? scoreCards(playerCards(me)) : { total: 0, items: [] };
    return {
      phase: state.phase,
      round: state.round,
      target: state.target,
      youId: playerId,
      isHost: !!(me && me.isHost),
      players: state.players.map(function (p) {
        return {
          id: p.id, name: p.name, isHost: p.isHost, connected: p.connected,
          total: p.total, handCount: p.hand.length, table: p.table.slice(),
          extraTurns: p.extraTurns
        };
      }),
      deckCount: state.deck.length,
      discards: [state.discards[0].slice(), state.discards[1].slice()],
      currentId: current ? current.id : null,
      turnPhase: state.turnPhase,
      yourHand: me ? me.hand.slice() : [],
      yourPoints: myScore.total,
      yourBreakdown: myScore.items,
      pendingDraw: (current && current.id === playerId) ? state.pendingDraw.slice() : [],
      pendingEffect: state.pendingEffect ? {
        kind: state.pendingEffect.kind,
        playerId: state.pendingEffect.playerId,
        targets: (state.pendingEffect.kind === 'shark' &&
                  state.pendingEffect.playerId === playerId)
          ? sharkTargets(state, playerId) : []
      } : null,
      ultimaChance: state.ultimaChance ? {
        bettorId: state.ultimaChance.bettorId,
        remaining: state.ultimaChance.remaining.slice()
      } : null,
      log: state.log.slice(-60),
      history: state.history,
      roundResult: (state.phase === 'roundEnd' || state.phase === 'matchEnd')
        ? state.roundResult : null,
      winnerId: state.winnerId,
      tie: state.tie
    };
  }

  /* ---------------- Sinalização compacta para QR Code ----------------
   * Sem servidor de sinalização, oferta/resposta WebRTC vão por QR/código.
   * O SDP completo é grande demais para QR legível; guardamos só o essencial
   * (ufrag, senha ICE, fingerprint DTLS, setup e candidatos host da rede
   * local) e reconstruímos um SDP válido do outro lado.
   * Formato: SSP1|O|ufrag|pwd|fingerprintHex|setup|cand;cand;...
   * candidato: protocolo(u/t) ip porta tcptype — fundação, componente,
   * prioridade e tipo (host) são reconstruídos com valores padrão válidos,
   * para o QR ficar menos denso e mais fácil de ler na câmera.
   */
  function encodeSignal(sdp, kind) {
    var ufrag = null, pwd = null, fingerprint = null, setup = null, candidates = [];
    String(sdp).split(/\r?\n/).forEach(function (line) {
      var m;
      if ((m = line.match(/^a=ice-ufrag:(\S+)/))) ufrag = m[1];
      else if ((m = line.match(/^a=ice-pwd:(\S+)/))) pwd = m[1];
      else if ((m = line.match(/^a=fingerprint:sha-256\s+([0-9A-Fa-f:]+)/))) {
        fingerprint = m[1].replace(/:/g, '').toUpperCase();
      } else if ((m = line.match(/^a=setup:(\S+)/))) setup = m[1];
      else if ((m = line.match(
        /^a=candidate:(\S+) (\d+) (\S+) (\d+) (\S+) (\d+) typ (\S+)(?:\s+.*?\btcptype (\S+))?/))) {
        candidates.push({
          foundation: m[1], component: m[2], protocol: m[3].toLowerCase(),
          priority: m[4], ip: m[5], port: m[6], type: m[7], tcptype: m[8] || '-'
        });
      }
    });
    if (!ufrag || !pwd || !fingerprint) {
      throw new Error('Não consegui preparar o código de conexão.');
    }
    var host = candidates.filter(function (c) { return c.type === 'host'; });
    var chosen = host.length ? host : candidates;
    function ipRank(c) {
      if (/^\d+\.\d+\.\d+\.\d+$/.test(c.ip)) return 0;      // IPv4 primeiro
      if (/\.local$/.test(c.ip)) return 1;                  // mDNS
      return 2;                                             // IPv6
    }
    chosen.sort(function (a, b) {
      return ipRank(a) - ipRank(b) ||
        (a.protocol === b.protocol ? 0 : a.protocol === 'udp' ? -1 : 1);
    });
    var seen = {}, list = [];
    chosen.forEach(function (c) {
      var key = c.protocol + '|' + c.ip + '|' + c.port;
      if (seen[key] || list.length >= 4) return;
      seen[key] = true;
      list.push([(c.protocol === 'udp' ? 'u' : c.protocol === 'tcp' ? 't' : c.protocol),
        c.ip, c.port, c.tcptype].join(' '));
    });
    if (!list.length) throw new Error('Nenhum endereço de rede local encontrado.');
    return ['SSP1', kind, ufrag, pwd, fingerprint,
      setup || (kind === 'O' ? 'actpass' : 'active'), list.join(';')].join('|');
  }

  function decodeSignal(text) {
    var parts = String(text || '').trim().split('|');
    if (parts.length !== 7 || parts[0] !== 'SSP1' ||
        (parts[1] !== 'O' && parts[1] !== 'A')) {
      throw new Error('Esse código não é um código de conexão do jogo.');
    }
    var kind = parts[1], ufrag = parts[2], pwd = parts[3];
    var fingerprint = parts[4].toUpperCase(), setup = parts[5];
    if (!/^[A-Za-z0-9+/]+$/.test(ufrag) || !/^[A-Za-z0-9+/]+$/.test(pwd) ||
        !/^[0-9A-F]{64}$/.test(fingerprint)) {
      throw new Error('Código de conexão incompleto ou danificado.');
    }
    if (['actpass', 'active', 'passive'].indexOf(setup) === -1) {
      setup = kind === 'O' ? 'actpass' : 'active';
    }
    var fp = fingerprint.match(/.{2}/g).join(':');
    var lines = [
      'v=0',
      'o=- 4611733050430602919 2 IN IP4 127.0.0.1',
      's=-',
      't=0 0',
      'a=group:BUNDLE 0',
      'a=msid-semantic: WMS',
      'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
      'c=IN IP4 0.0.0.0',
      'a=ice-ufrag:' + ufrag,
      'a=ice-pwd:' + pwd,
      'a=ice-options:trickle',
      'a=fingerprint:sha-256 ' + fp,
      'a=setup:' + setup,
      'a=mid:0',
      'a=sctp-port:5000',
      'a=max-message-size:262144'
    ];
    var candCount = 0;
    parts[6].split(';').forEach(function (entry) {
      var f = entry.trim().split(/\s+/);
      if (f.length !== 4) return;
      var protocol = f[0] === 'u' ? 'udp' : f[0] === 't' ? 'tcp' : f[0];
      if (protocol !== 'udp' && protocol !== 'tcp') return;
      if (!/^\d+$/.test(f[2])) return;
      var priority = protocol === 'udp' ? 2122260223 : 1518280447;
      var line = 'a=candidate:' + (candCount + 1) + ' 1 ' + protocol + ' ' + priority +
        ' ' + f[1] + ' ' + f[2] + ' typ host';
      if (f[3] !== '-') line += ' tcptype ' + f[3];
      line += ' generation 0';
      lines.push(line);
      candCount++;
    });
    if (!candCount) throw new Error('Código de conexão sem endereços de rede.');
    lines.push('a=end-of-candidates');
    return { kind: kind, sdp: lines.join('\r\n') + '\r\n' };
  }

  var api = {
    TYPE_NAMES: TYPE_NAMES, COLOR_NAMES: COLOR_NAMES, PRESET_NAMES: PRESET_NAMES,
    TARGETS: TARGETS, cardType: cardType, cardColor: cardColor, cardLabel: cardLabel,
    scoreCards: scoreCards, colorBonus: colorBonus,
    createGame: createGame, applyAction: applyAction, viewFor: viewFor,
    markConnected: markConnected, allCardCount: allCardCount,
    playerPoints: playerPoints, sharkTargets: sharkTargets,
    encodeSignal: encodeSignal, decodeSignal: decodeSignal
  };
  global.SSP = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;

  if (typeof document === 'undefined') return; // Node (testes): sem interface

  /* ================= Interface (navegador) ================= */
  var $app = document.getElementById('app');
  var $modal = document.getElementById('modal');
  var $toast = document.getElementById('toast');

  var ui = {
    role: null,          // 'host' | 'guest'
    myId: null,
    view: null,
    hostState: null,
    peers: {},           // host: playerId -> {pc, dc}
    pairing: null,       // pareamento em andamento (modal)
    guestPc: null, guestDc: null,
    selected: [],        // cartas da mão selecionadas p/ dupla
    keepChoice: null,    // carta comprada escolhida para ficar
    scanner: null,
    wakeLock: null,
    disconnected: false
  };

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  var toastTimer = null;
  function toast(msg) {
    $toast.textContent = msg;
    $toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { $toast.classList.remove('show'); }, 4200);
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
  function cardImg(id, cls) {
    return '<img class="carta ' + (cls || '') + '" src="' + CARDS.images[id] +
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
  function openModal(html) {
    $modal.innerHTML = '<div class="modal-caixa">' + html + '</div>';
    $modal.classList.add('aberto');
  }
  function closeModal() {
    stopScanner();
    $modal.classList.remove('aberto');
    $modal.innerHTML = '';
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
  function qrBlockHtml(code, legenda) {
    return '<p class="legenda">' + esc(legenda) + '</p>' +
      '<canvas id="qr-canvas" class="qr"></canvas>' +
      '<label class="rotulo">Ou copie o código:</label>' +
      '<textarea id="codigo-mostrar" class="codigo" readonly rows="3">' +
      esc(code) + '</textarea>' +
      '<button class="botao secundario" data-action="copiar-codigo">Copiar código</button>';
  }
  function pasteBlockHtml(rotulo) {
    return '<label class="rotulo">' + esc(rotulo) + '</label>' +
      '<textarea id="codigo-colar" class="codigo" rows="3" ' +
      'placeholder="Cole o código aqui"></textarea>';
  }
  function showQr(code) {
    var canvas = document.getElementById('qr-canvas');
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
      '<p class="legenda">Aponte a câmera para o QR Code no outro celular.</p>' +
      '<video id="scanner-video" class="scanner" playsinline muted></video>' +
      '<button class="botao secundario" data-action="scanner-cancelar">Cancelar</button>');
    var video = document.getElementById('scanner-video');
    var cancelBtn = $modal.querySelector('[data-action="scanner-cancelar"]');
    cancelBtn.addEventListener('click', function () { stopScanner(); onCancel(); });
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      openModal('<h2>Câmera indisponível</h2><p class="legenda">Este navegador não ' +
        'liberou a câmera. Use a opção de copiar e colar o código.</p>' +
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
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        ctx.drawImage(video, 0, 0);
        var img = ctx.getImageData(0, 0, canvas.width, canvas.height);
        var found = global.jsQR(img.data, img.width, img.height);
        if (found && found.data && found.data.indexOf('SSP1|') === 0) {
          stopScanner();
          onResult(found.data.trim());
        }
      }, 220);
      ui.scanner = { stream: stream, timer: timer };
    }).catch(function () {
      openModal('<h2>Câmera não liberada</h2><p class="legenda">Não consegui usar a ' +
        'câmera (permissão negada ou indisponível). Sem problema: use a opção de ' +
        'copiar e colar o código.</p>' +
        '<button class="botao" id="scanner-voltar">Voltar</button>');
      document.getElementById('scanner-voltar').addEventListener('click', onCancel);
    });
  }

  function waitIce(pc, timeoutMs) {
    return new Promise(function (resolve) {
      if (pc.iceGatheringState === 'complete') return resolve();
      var done = false;
      function finish() { if (!done) { done = true; resolve(); } }
      pc.addEventListener('icegatheringstatechange', function () {
        if (pc.iceGatheringState === 'complete') finish();
      });
      pc.addEventListener('icecandidate', function (ev) { if (!ev.candidate) finish(); });
      setTimeout(finish, timeoutMs || 4000);
    });
  }
  function newPeer() {
    return new RTCPeerConnection({ iceServers: [] }); // só rede local, sem servidor
  }

  /* ---------- anfitrião: estado, transmissão, persistência ---------- */
  function persistHost() {
    try {
      localStorage.setItem('ssp-partida-anfitriao', JSON.stringify(ui.hostState));
    } catch (e) { /* armazenamento cheio/indisponível */ }
  }
  function savedHostGame() {
    try {
      var raw = localStorage.getItem('ssp-partida-anfitriao');
      if (!raw) return null;
      var st = JSON.parse(raw);
      return st && st.players && st.players.length ? st : null;
    } catch (e) { return null; }
  }
  function broadcast() {
    Object.keys(ui.peers).forEach(function (pid) {
      var peer = ui.peers[pid];
      if (peer.dc && peer.dc.readyState === 'open') {
        peer.dc.send(JSON.stringify({ type: 'view', view: viewFor(ui.hostState, pid) }));
      }
    });
  }
  function afterHostChange() {
    ui.view = viewFor(ui.hostState, ui.myId);
    persistHost();
    broadcast();
    render();
  }
  function hostApply(playerId, action) {
    var result = applyAction(ui.hostState, playerId, action);
    if (!result.ok) {
      if (playerId === ui.myId) toast(result.error);
      else {
        var peer = ui.peers[playerId];
        if (peer && peer.dc && peer.dc.readyState === 'open') {
          peer.dc.send(JSON.stringify({ type: 'error', message: result.error }));
        }
      }
      return result;
    }
    ui.selected = [];
    ui.keepChoice = null;
    afterHostChange();
    return result;
  }
  function doAction(action) {
    if (ui.role === 'host') {
      hostApply(ui.myId, action);
    } else if (ui.guestDc && ui.guestDc.readyState === 'open') {
      ui.selected = [];
      ui.keepChoice = null;
      ui.guestDc.send(JSON.stringify({ type: 'action', action: action }));
    } else {
      toast('Você está desconectado do anfitrião.');
    }
  }

  /* ---------- anfitrião: parear um convidado ---------- */
  function hostStartPairing(slotPlayerId) {
    var pc = newPeer();
    var dc = pc.createDataChannel('ssp');
    ui.pairing = { pc: pc, dc: dc, slotPlayerId: slotPlayerId, greeted: false };
    openModal('<h2>Conectar jogador</h2><p class="legenda">Preparando o código…</p>');
    pc.createOffer().then(function (offer) {
      return pc.setLocalDescription(offer);
    }).then(function () {
      return waitIce(pc, 4000);
    }).then(function () {
      if (!ui.pairing || ui.pairing.pc !== pc) return;
      var code;
      try {
        code = encodeSignal(pc.localDescription.sdp, 'O');
      } catch (e) {
        openModal('<h2>Não deu</h2><p class="legenda">' + esc(e.message) +
          ' Confira se o Wi-Fi está ligado.</p>' +
          '<button class="botao" data-action="fechar-modal">Fechar</button>');
        return;
      }
      ui.pairing.offerCode = code;
      renderHostPairingStep();
    }).catch(function (e) {
      toast('Falha ao preparar a conexão: ' + e.message);
      closeModal();
    });

    dc.onmessage = function (ev) {
      var msg;
      try { msg = JSON.parse(ev.data); } catch (e) { return; }
      if (!ui.pairing || ui.pairing.pc !== pc) {
        // conexão já estabelecida: mensagens são jogadas
        var pid = peerPlayerId(pc);
        if (pid && msg.type === 'action') hostApply(pid, msg.action);
        return;
      }
      if (msg.type !== 'hello') return;
      var playerId = ui.pairing.slotPlayerId;
      if (playerId && findPlayer(ui.hostState, playerId)) {
        markConnected(ui.hostState, playerId, true);
        log(ui.hostState, findPlayer(ui.hostState, playerId).name + ' reconectou.');
      } else {
        var res = applyAction(ui.hostState, ui.myId,
          { type: 'addPlayer', name: String(msg.name || 'Jogador') });
        if (!res.ok) {
          dc.send(JSON.stringify({ type: 'error', message: res.error }));
          pc.close();
          toast(res.error);
          closeModal();
          ui.pairing = null;
          return;
        }
        playerId = res.playerId;
      }
      ui.peers[playerId] = { pc: pc, dc: dc };
      ui.pairing = null;
      dc.send(JSON.stringify({ type: 'welcome', playerId: playerId }));
      closeModal();
      toast(findPlayer(ui.hostState, playerId).name + ' conectado!');
      afterHostChange();
    };
    pc.onconnectionstatechange = function () {
      var pid = peerPlayerId(pc);
      if (!pid) return;
      if (pc.connectionState === 'connected') {
        markConnected(ui.hostState, pid, true);
        afterHostChange();
      } else if (['disconnected', 'failed', 'closed'].indexOf(pc.connectionState) !== -1) {
        markConnected(ui.hostState, pid, false);
        afterHostChange();
      }
    };
    dc.onclose = function () {
      var pid = peerPlayerId(pc);
      if (pid) {
        delete ui.peers[pid];
        markConnected(ui.hostState, pid, false);
        afterHostChange();
      }
    };
  }
  function peerPlayerId(pc) {
    var ids = Object.keys(ui.peers);
    for (var i = 0; i < ids.length; i++) {
      if (ui.peers[ids[i]].pc === pc) return ids[i];
    }
    return null;
  }
  function renderHostPairingStep() {
    var slot = ui.pairing.slotPlayerId;
    var quem = slot ? findPlayer(ui.hostState, slot) : null;
    openModal(
      '<h2>' + (quem ? 'Reconectar ' + esc(quem.name) : 'Conectar jogador') + '</h2>' +
      '<p class="legenda"><strong>Passo 1:</strong> no outro celular, a pessoa toca em ' +
      '“Entrar numa sala” e lê este QR Code (ou cola o código).</p>' +
      qrBlockHtml(ui.pairing.offerCode, 'Mostre este QR Code para o jogador:') +
      '<hr><p class="legenda"><strong>Passo 2:</strong> o outro celular vai mostrar um ' +
      'QR Code de resposta. Leia aqui:</p>' +
      '<button class="botao" data-action="host-ler-resposta">Ler QR Code de resposta</button>' +
      pasteBlockHtml('Ou cole o código de resposta:') +
      '<button class="botao secundario" data-action="host-confirmar-resposta">' +
      'Confirmar código colado</button>' +
      '<button class="botao fantasma" data-action="cancelar-pareamento">Cancelar</button>');
    showQr(ui.pairing.offerCode);
  }
  function hostAcceptAnswer(code) {
    if (!ui.pairing) return;
    var decoded;
    try {
      decoded = decodeSignal(code);
      if (decoded.kind !== 'A') throw new Error('Esse é um código de convite, não de resposta.');
    } catch (e) { toast(e.message); return; }
    openModal('<h2>Conectando…</h2><p class="legenda">Aguardando o outro celular. ' +
      'Mantenha os dois na mesma rede Wi-Fi e esta página aberta.</p>' +
      '<button class="botao fantasma" data-action="cancelar-pareamento">Cancelar</button>');
    ui.pairing.pc.setRemoteDescription({ type: 'answer', sdp: decoded.sdp })
      .catch(function (e) {
        toast('Não consegui conectar: ' + e.message);
        renderHostPairingStep();
      });
  }

  /* ---------- convidado: entrar numa sala ---------- */
  function guestStartJoin() {
    var name = saveName();
    if (!name) { toast('Escreva seu nome primeiro.'); return; }
    ui.pairing = { guest: true };
    renderGuestJoinStep();
  }
  function renderGuestJoinStep() {
    openModal(
      '<h2>Entrar numa sala</h2>' +
      '<p class="legenda">Leia o QR Code que o anfitrião está mostrando:</p>' +
      '<button class="botao" data-action="guest-ler-convite">Ler QR Code do anfitrião</button>' +
      pasteBlockHtml('Ou cole o código do anfitrião:') +
      '<button class="botao secundario" data-action="guest-confirmar-convite">' +
      'Confirmar código colado</button>' +
      '<button class="botao fantasma" data-action="cancelar-pareamento">Cancelar</button>');
  }
  function guestAcceptOffer(code) {
    var decoded;
    try {
      decoded = decodeSignal(code);
      if (decoded.kind !== 'O') throw new Error('Esse é um código de resposta, não de convite.');
    } catch (e) { toast(e.message); return; }
    var pc = newPeer();
    ui.guestPc = pc;
    ui.pairing = { guest: true, pc: pc };
    openModal('<h2>Preparando resposta…</h2><p class="legenda">Um instante.</p>');
    pc.ondatachannel = function (ev) {
      ui.guestDc = ev.channel;
      setupGuestChannel(ev.channel);
    };
    pc.onconnectionstatechange = function () {
      if (['failed', 'closed'].indexOf(pc.connectionState) !== -1 && ui.role === 'guest') {
        guestDisconnected();
      }
    };
    pc.setRemoteDescription({ type: 'offer', sdp: decoded.sdp })
      .then(function () { return pc.createAnswer(); })
      .then(function (answer) { return pc.setLocalDescription(answer); })
      .then(function () { return waitIce(pc, 4000); })
      .then(function () {
        var answerCode = encodeSignal(pc.localDescription.sdp, 'A');
        openModal(
          '<h2>Mostre ao anfitrião</h2>' +
          '<p class="legenda">O anfitrião lê este QR Code (ou cola o código) no ' +
          'celular dele. Depois é só aguardar aqui, com a página aberta.</p>' +
          qrBlockHtml(answerCode, 'Seu QR Code de resposta:') +
          '<button class="botao fantasma" data-action="cancelar-pareamento">Cancelar</button>');
        showQr(answerCode);
      })
      .catch(function (e) {
        toast('Não consegui preparar a resposta: ' + e.message);
        renderGuestJoinStep();
      });
  }
  function setupGuestChannel(dc) {
    dc.onopen = function () {
      dc.send(JSON.stringify({ type: 'hello', name: saveName() || 'Jogador' }));
    };
    dc.onmessage = function (ev) {
      var msg;
      try { msg = JSON.parse(ev.data); } catch (e) { return; }
      if (msg.type === 'welcome') {
        ui.role = 'guest';
        ui.myId = msg.playerId;
        ui.pairing = null;
        ui.disconnected = false;
        closeModal();
        requestWakeLock();
        toast('Você entrou na sala!');
      } else if (msg.type === 'view') {
        ui.view = msg.view;
        render();
      } else if (msg.type === 'error') {
        toast(msg.message);
        if (!ui.role) { closeModal(); ui.pairing = null; }
      }
    };
    dc.onclose = function () {
      if (ui.role === 'guest') guestDisconnected();
    };
  }
  function guestDisconnected() {
    if (ui.disconnected) return;
    ui.disconnected = true;
    openModal('<h2>Conexão caiu</h2><p class="legenda">A ligação com o anfitrião caiu. ' +
      'Peça para ele tocar em “Reconectar” no seu nome e entre de novo pelo botão ' +
      '“Entrar numa sala” — sua mão e seus pontos continuam guardados lá.</p>' +
      '<button class="botao" data-action="voltar-inicio">Voltar ao início</button>');
  }
  function cancelPairing() {
    if (ui.pairing && ui.pairing.pc) {
      try { ui.pairing.pc.close(); } catch (e) { /* já fechado */ }
    }
    ui.pairing = null;
    closeModal();
  }

  /* ---------- telas ---------- */
  function render() {
    if (!ui.role || !ui.view) return renderHome();
    if (ui.view.phase === 'lobby') return renderLobby();
    return renderGame();
  }

  function renderHome() {
    var saved = savedHostGame();
    var name = esc(localStorage.getItem('ssp-nome') || '');
    var chips = PRESET_NAMES.map(function (n) {
      return '<button class="chip" data-action="nome-preset" data-nome="' + esc(n) +
        '">' + esc(n) + '</button>';
    }).join('');
    var continueHtml = '';
    if (saved) {
      var fase = saved.phase === 'lobby' ? 'sala aberta' :
        saved.phase === 'playing' ? 'rodada ' + saved.round + ' em andamento' :
        saved.phase === 'roundEnd' ? 'fim da rodada ' + saved.round : 'partida encerrada';
      continueHtml =
        '<div class="cartao destaque"><h2>Partida salva neste celular</h2>' +
        '<p class="legenda">' + saved.players.length + ' jogadores · ' + fase +
        '. Os outros jogadores começam desconectados: reconecte cada um pelo QR Code.</p>' +
        '<button class="botao" data-action="continuar-salva">Continuar partida salva</button>' +
        '<button class="botao fantasma" data-action="apagar-salva">Apagar partida salva</button></div>';
    }
    $app.innerHTML =
      '<section class="cartao">' +
      '<h1>Sea Salt &amp; Paper</h1>' +
      '<p class="legenda">Jogo entre celulares, sem servidor: quem convida comanda a ' +
      'partida no próprio celular e os outros entram por QR Code. Todos na mesma ' +
      'rede Wi-Fi.</p>' +
      '<label class="rotulo" for="nome">Seu nome</label>' +
      '<input id="nome" class="entrada" maxlength="30" placeholder="Escreva seu nome" ' +
      'value="' + name + '" autocomplete="name">' +
      '<div class="chips">' + chips + '</div>' +
      '<button class="botao grande" data-action="criar-sala">Criar sala (sou o anfitrião)</button>' +
      '<button class="botao grande secundario" data-action="entrar-sala">Entrar numa sala</button>' +
      '<button class="botao fantasma" data-action="regras">Como jogar</button>' +
      '</section>' + continueHtml;
  }

  function playersListHtml(view, opts) {
    opts = opts || {};
    return '<ul class="jogadores">' + view.players.map(function (p) {
      var badges = '';
      if (p.isHost) badges += ' <span class="selo">anfitrião</span>';
      if (p.id === view.youId) badges += ' <span class="selo voce">você</span>';
      if (!p.connected) badges += ' <span class="selo alerta">desconectado</span>';
      if (view.currentId === p.id && view.phase === 'playing') {
        badges += ' <span class="selo vez">vez</span>';
      }
      var actions = '';
      if (view.isHost && !p.isHost) {
        if (!p.connected) {
          actions += '<button class="botao pequeno" data-action="reconectar" data-id="' +
            p.id + '">Reconectar</button>';
        }
        if (opts.lobby) {
          actions += '<button class="botao pequeno fantasma" data-action="remover-jogador" ' +
            'data-id="' + p.id + '">Remover</button>';
        }
      }
      var table = p.table.length
        ? '<div class="mesa">' + p.table.map(function (id) {
            return cardImg(id, 'mini');
          }).join('') + '</div>'
        : '';
      return '<li class="' + (view.currentId === p.id && view.phase === 'playing'
          ? 'atual' : '') + '">' +
        '<div class="jogador-topo"><strong>' + esc(p.name) + '</strong>' + badges +
        '<span class="pontos">' + p.total + ' pts</span></div>' +
        '<div class="jogador-info">' + p.handCount +
        (p.handCount === 1 ? ' carta na mão' : ' cartas na mão') +
        (p.extraTurns ? ' · joga de novo ×' + p.extraTurns : '') + '</div>' +
        table + (actions ? '<div class="acoes">' + actions + '</div>' : '') + '</li>';
    }).join('') + '</ul>';
  }

  function renderLobby() {
    var view = ui.view;
    var controls = '';
    if (view.isHost) {
      var disconnected = view.players.some(function (p) { return !p.connected; });
      controls =
        (view.players.length < 4
          ? '<button class="botao" data-action="adicionar-jogador">Adicionar jogador (QR Code)</button>'
          : '<p class="legenda">Sala cheia: 4 jogadores.</p>') +
        '<button class="botao grande" data-action="comecar-partida"' +
        (view.players.length < 2 || disconnected ? ' disabled' : '') +
        '>Começar partida</button>' +
        (view.players.length < 2
          ? '<p class="legenda">Adicione pelo menos mais um jogador para começar.</p>' : '') +
        (disconnected && view.players.length >= 2
          ? '<p class="legenda">Reconecte ou remova quem está desconectado para começar.</p>' : '');
    } else {
      controls = '<p class="legenda">Você está na sala. Aguarde o anfitrião começar ' +
        'a partida, com esta página aberta.</p>';
    }
    $app.innerHTML =
      '<section class="cartao"><h1>Sala</h1>' +
      '<p class="legenda">' + view.players.length + ' de 4 jogadores. Meta: ' +
      (TARGETS[view.players.length] || '—') + ' pontos.</p>' +
      playersListHtml(view, { lobby: true }) + controls +
      '<button class="botao fantasma" data-action="regras">Como jogar</button></section>';
  }

  function instructionHtml(view) {
    var myTurn = view.currentId === view.youId;
    var currentName = esc(playerName(view, view.currentId));
    if (view.phase === 'roundEnd') return 'Rodada encerrada.';
    if (view.phase === 'matchEnd') return 'Partida encerrada.';
    var uc = '';
    if (view.ultimaChance) {
      uc = ' <strong>ÚLTIMA CHANCE</strong> de ' +
        esc(playerName(view, view.ultimaChance.bettorId)) + ': faltam ' +
        view.ultimaChance.remaining.length + ' última(s) vez(es).';
    }
    if (!myTurn) return 'Vez de <strong>' + currentName + '</strong>.' + uc;
    if (view.pendingEffect) {
      return view.pendingEffect.kind === 'crab'
        ? 'Dupla de caranguejos: toque em “Ver” numa pilha e escolha a carta que quer pegar.'
        : 'Tubarão + nadador: escolha de quem roubar uma carta.';
    }
    if (view.turnPhase === 'draw') {
      return 'Sua vez: pegue a carta de cima de um descarte <em>ou</em> compre 2 do baralho.' + uc;
    }
    if (view.turnPhase === 'keep') return 'Toque na carta que fica com você.';
    return 'Baixe duplas se quiser e depois passe a vez — ou encerre a rodada com 7+ pontos.' + uc;
  }

  function duoKindOf(cards) {
    if (cards.length !== 2) return null;
    var t0 = cardType(cards[0]), t1 = cardType(cards[1]);
    if (t0 === t1 && ['caranguejo', 'barco', 'peixe'].indexOf(t0) !== -1) return t0;
    if ((t0 === 'tubarao' && t1 === 'nadador') ||
        (t0 === 'nadador' && t1 === 'tubarao')) return 'tubarao';
    return null;
  }

  function renderGame() {
    var view = ui.view;
    var myTurn = view.currentId === view.youId && view.phase === 'playing';
    var html = '';

    html += '<section class="cartao topo">' +
      '<div class="linha-info"><span>Rodada ' + view.round + '</span>' +
      '<span>Meta ' + view.target + ' pts</span>' +
      '<span>Baralho: ' + view.deckCount + '</span></div>' +
      '<p class="instrucao">' + instructionHtml(view) + '</p></section>';

    if (view.phase === 'roundEnd' || view.phase === 'matchEnd') {
      html += roundResultHtml(view);
    }

    /* descartes */
    html += '<section class="cartao"><h2>Descartes</h2><div class="descartes">';
    [0, 1].forEach(function (pile) {
      var cards = view.discards[pile];
      var top = cards.length ? cards[cards.length - 1] : null;
      html += '<div class="pilha"><div class="pilha-nome">Pilha ' + (pile + 1) +
        ' · ' + cards.length + '</div>' +
        (top != null ? cardImg(top, 'pilha-carta')
          : '<div class="carta vazia">vazia</div>') +
        '<div class="acoes">' +
        '<button class="botao pequeno" data-action="pegar-descarte" data-pile="' + pile + '"' +
        (myTurn && view.turnPhase === 'draw' && top != null && !view.pendingEffect
          ? '' : ' disabled') + '>Pegar</button>' +
        '<button class="botao pequeno secundario" data-action="ver-pilha" data-pile="' +
        pile + '">Ver</button></div></div>';
    });
    html += '</div>';
    if (myTurn && view.turnPhase === 'draw' && !view.pendingEffect) {
      html += '<button class="botao" data-action="comprar-duas"' +
        (view.deckCount === 0 ? ' disabled' : '') + '>Comprar 2 do baralho</button>';
    }
    html += '</section>';

    /* escolha das compradas */
    if (myTurn && view.turnPhase === 'keep' && view.pendingDraw.length) {
      html += '<section class="cartao destaque"><h2>Cartas compradas</h2>' +
        '<div class="mao">' + view.pendingDraw.map(function (id) {
          return '<button class="carta-botao' +
            (ui.keepChoice === id ? ' selecionada' : '') +
            '" data-action="escolher-fica" data-id="' + id + '">' +
            cardImg(id, 'grande-carta') + '</button>';
        }).join('') + '</div>';
      if (view.pendingDraw.length === 1) {
        html += '<button class="botao" data-action="confirmar-fica">Ficar com esta carta</button>';
      } else if (ui.keepChoice != null) {
        var empty0 = view.discards[0].length === 0;
        var empty1 = view.discards[1].length === 0;
        html += '<p class="legenda">A outra carta vai para qual pilha?' +
          (empty0 !== empty1 ? ' (tem que ser a pilha vazia)' : '') + '</p>' +
          '<div class="acoes">' +
          [0, 1].map(function (pile) {
            var forced = empty0 !== empty1 && view.discards[pile].length !== 0;
            return '<button class="botao" data-action="confirmar-fica" data-pile="' +
              pile + '"' + (forced ? ' disabled' : '') + '>Pilha ' + (pile + 1) + '</button>';
          }).join('') + '</div>';
      }
      html += '</section>';
    }

    /* efeito tubarão */
    if (myTurn && view.pendingEffect && view.pendingEffect.kind === 'shark') {
      html += '<section class="cartao destaque"><h2>Roubar uma carta de…</h2>' +
        '<div class="acoes">' + view.pendingEffect.targets.map(function (id) {
          return '<button class="botao" data-action="roubar" data-id="' + id + '">' +
            esc(playerName(view, id)) + '</button>';
        }).join('') + '</div></section>';
    }

    /* minha mão */
    var faltam = Math.max(0, 7 - view.yourPoints);
    html += '<section class="cartao"><h2>Sua mão</h2>' +
      '<p class="legenda">Seus pontos agora: <strong>' + view.yourPoints + '</strong>' +
      (view.phase === 'playing'
        ? (faltam ? ' · faltam ' + faltam + ' para poder encerrar'
                  : ' · já pode encerrar a rodada') : '') + '</p>';
    if (view.yourHand.length) {
      html += '<div class="mao">' + view.yourHand.map(function (id) {
        return '<button class="carta-botao' +
          (ui.selected.indexOf(id) !== -1 ? ' selecionada' : '') +
          '" data-action="selecionar-carta" data-id="' + id + '"' +
          (myTurn && view.turnPhase === 'action' && !view.pendingEffect ? '' : ' disabled') +
          '>' + cardImg(id, 'mao-carta') + '</button>';
      }).join('') + '</div>';
    } else {
      html += '<p class="legenda">Nenhuma carta na mão.</p>';
    }
    if (view.yourBreakdown.length) {
      html += '<details class="detalhes"><summary>De onde vêm seus pontos</summary><ul>' +
        view.yourBreakdown.map(function (item) {
          return '<li>' + esc(item.label) + ': <strong>+' + item.points + '</strong></li>';
        }).join('') + '</ul></details>';
    }
    if (myTurn && view.turnPhase === 'action' && !view.pendingEffect) {
      var kind = duoKindOf(ui.selected);
      var duoLabel = kind === 'caranguejo' ? 'Baixar dupla de caranguejos (pegar do descarte)'
        : kind === 'barco' ? 'Baixar dupla de barcos (jogar de novo)'
        : kind === 'peixe' ? 'Baixar dupla de peixes (comprar 1)'
        : kind === 'tubarao' ? 'Baixar tubarão + nadador (roubar carta)'
        : 'Toque em duas cartas que formem dupla';
      html += '<button class="botao" data-action="baixar-dupla"' +
        (kind ? '' : ' disabled') + '>' + duoLabel + '</button>' +
        '<div class="acoes encerrar">' +
        '<button class="botao secundario" data-action="passar-vez">Passar a vez</button>' +
        (view.ultimaChance ? '' :
          '<button class="botao alerta" data-action="stop"' +
          (view.yourPoints >= 7 ? '' : ' disabled') + '>STOP</button>' +
          '<button class="botao alerta" data-action="ultima-chance"' +
          (view.yourPoints >= 7 ? '' : ' disabled') + '>ÚLTIMA CHANCE</button>') +
        '</div>';
    }
    html += '</section>';

    /* jogadores, placar, histórico, registro */
    html += '<section class="cartao"><h2>Jogadores</h2>' +
      playersListHtml(view, {}) + '</section>';

    if (view.history.length) {
      html += '<section class="cartao"><h2>Placar por rodada</h2><div class="tabela-wrap">' +
        '<table class="placar"><thead><tr><th>Rodada</th>' +
        view.players.map(function (p) { return '<th>' + esc(p.name) + '</th>'; }).join('') +
        '</tr></thead><tbody>' +
        view.history.map(function (h) {
          return '<tr><td>' + h.round + '</td>' + view.players.map(function (p) {
            var s = h.scores.filter(function (x) { return x.playerId === p.id; })[0];
            return '<td>+' + (s ? s.gained : 0) + ' <span class="total">(' +
              (s ? s.total : 0) + ')</span></td>';
          }).join('') + '</tr>';
        }).join('') + '</tbody></table></div></section>';
    }

    html += '<section class="cartao"><h2>Registro</h2><ul class="registro">' +
      view.log.slice().reverse().map(function (line) {
        return '<li>' + esc(line) + '</li>';
      }).join('') + '</ul>' +
      '<button class="botao fantasma" data-action="regras">Como jogar</button></section>';

    $app.innerHTML = html;
  }

  function roundResultHtml(view) {
    var r = view.roundResult;
    if (!r) return '';
    var title = view.phase === 'matchEnd'
      ? (view.tie ? 'Empate!' : esc(playerName(view, view.winnerId)) + ' venceu a partida!')
      : 'Fim da rodada ' + view.round;
    var reason = r.reason === 'stop' ? 'Encerrada com STOP: cada um pontuou as próprias cartas.'
      : r.reason === 'ultima-chance'
        ? (r.betWon ? 'A ÚLTIMA CHANCE foi ganha: bônus de cor somado.'
                    : 'A ÚLTIMA CHANCE foi perdida: quem apostou ficou só com o bônus de cor.')
      : r.reason === 'sereias' ? 'As 4 sereias encerraram a partida na hora.'
      : 'O baralho acabou: ninguém pontuou nesta rodada.';
    var entries = r.entries.map(function (e) {
      var cards = e.hand.concat(e.table);
      return '<div class="resultado-jogador"><div class="jogador-topo">' +
        '<strong>' + esc(e.name) + '</strong>' +
        '<span class="pontos">+' + e.gained + ' · total ' + e.total + '</span></div>' +
        '<div class="mesa">' + cards.map(function (id) {
          return cardImg(id, 'mini');
        }).join('') + '</div>' +
        '<ul class="itens">' +
        e.items.map(function (item) {
          return '<li>' + esc(item.label) + ': +' + item.points + '</li>';
        }).join('') +
        (e.bonus ? '<li>Bônus de cor (' + esc(COLOR_NAMES[e.bonusColor] || '') +
          '): +' + e.bonus + '</li>' : '') +
        '<li><strong>Cartas: ' + e.cardPoints + ' pontos</strong></li></ul></div>';
    }).join('');
    var controls = '';
    if (view.isHost) {
      controls = view.phase === 'roundEnd'
        ? '<button class="botao grande" data-action="proxima-rodada">Próxima rodada</button>'
        : '<button class="botao grande" data-action="nova-partida">Nova partida</button>';
    } else {
      controls = '<p class="legenda">Aguarde o anfitrião ' +
        (view.phase === 'roundEnd' ? 'começar a próxima rodada.' : 'começar uma nova partida.') +
        '</p>';
    }
    return '<section class="cartao destaque"><h2>' + title + '</h2>' +
      '<p class="legenda">' + reason + '</p>' + entries + controls + '</section>';
  }

  function openPile(pile) {
    var view = ui.view;
    var cards = view.discards[pile];
    var crabPicking = view.currentId === view.youId && view.pendingEffect &&
      view.pendingEffect.kind === 'crab' && view.phase === 'playing';
    openModal('<h2>Pilha ' + (pile + 1) + ' (' + cards.length +
      (cards.length === 1 ? ' carta' : ' cartas') + ')</h2>' +
      (crabPicking ? '<p class="legenda">Toque na carta que você quer pegar.</p>' : '') +
      (cards.length
        ? '<div class="mao">' + cards.slice().reverse().map(function (id, idx) {
            var topo = idx === 0 ? ' (topo)' : '';
            return crabPicking
              ? '<button class="carta-botao" data-action="pegar-crab" data-pile="' + pile +
                '" data-id="' + id + '">' + cardImg(id, 'mao-carta') +
                '<span class="legenda">' + esc(cardLabel(id)) + topo + '</span></button>'
              : '<figure class="carta-figura">' + cardImg(id, 'mao-carta') +
                '<figcaption>' + esc(cardLabel(id)) + topo + '</figcaption></figure>';
          }).join('') + '</div>'
        : '<p class="legenda">Pilha vazia.</p>') +
      '<button class="botao secundario" data-action="fechar-modal">Fechar</button>');
  }

  function openRules() {
    openModal('<h2>Como jogar</h2><div class="regras">' +
      '<p><strong>Objetivo:</strong> ser o primeiro a atingir a meta (40 pontos com 2 ' +
      'jogadores, 35 com 3, 30 com 4) ao fim de uma rodada. Juntar as <strong>4 ' +
      'sereias</strong> vence a partida na hora.</p>' +
      '<p><strong>Na sua vez:</strong> pegue a carta de cima de um dos dois descartes, ' +
      'ou compre 2 do baralho, fique com 1 e descarte a outra (se uma pilha estiver ' +
      'vazia, o descarte vai para ela).</p>' +
      '<p><strong>Duplas</strong> (valem 1 ponto cada, baixadas ou não): toque em duas ' +
      'cartas da mão para baixar e usar o efeito — caranguejos pegam qualquer carta de ' +
      'um descarte; barcos dão outra vez; peixes compram 1 carta; tubarão + nadador ' +
      'rouba uma carta da mão de outro jogador.</p>' +
      '<p><strong>Pontos:</strong> coleções de conchas, polvos, pinguins e marinheiros; ' +
      'farol, cardume, colônia de pinguins e capitão multiplicam; cada sereia vale 1 ' +
      'ponto por carta da sua cor mais numerosa (cor diferente para cada sereia).</p>' +
      '<p><strong>Encerrar:</strong> com 7+ pontos, declare <strong>STOP</strong> (todos ' +
      'pontuam as próprias cartas) ou <strong>ÚLTIMA CHANCE</strong> (cada outro joga ' +
      'uma última vez; se ninguém passar você, soma também 1 ponto por carta da sua ' +
      'cor mais numerosa; se alguém passar, você fica só com esse bônus).</p>' +
      '<p>Se o baralho acabar no fim de uma vez sem ninguém encerrar, a rodada termina ' +
      'e ninguém pontua.</p>' +
      '<p><strong>Conexão:</strong> quem convida mantém esta página aberta e a tela ' +
      'acordada; todos na mesma rede Wi-Fi. Se alguém cair, o anfitrião toca em ' +
      '“Reconectar” no nome da pessoa e ela entra de novo pelo QR Code.</p>' +
      '</div><button class="botao" data-action="fechar-modal">Fechar</button>');
  }

  /* ---------- eventos ---------- */
  document.addEventListener('click', function (ev) {
    var el = ev.target.closest('[data-action]');
    if (!el || el.disabled) return;
    var action = el.getAttribute('data-action');
    var id = el.getAttribute('data-id');
    var pile = el.getAttribute('data-pile');
    switch (action) {
      case 'nome-preset': {
        var input = document.getElementById('nome');
        if (input) { input.value = el.getAttribute('data-nome'); saveName(); }
        break;
      }
      case 'criar-sala': {
        var name = saveName();
        if (!name) { toast('Escreva seu nome primeiro.'); break; }
        ui.role = 'host';
        ui.hostState = createGame(name);
        ui.myId = 'p1';
        ui.peers = {};
        ui.view = viewFor(ui.hostState, ui.myId);
        persistHost();
        requestWakeLock();
        render();
        break;
      }
      case 'entrar-sala':
        guestStartJoin();
        break;
      case 'continuar-salva': {
        var saved = savedHostGame();
        if (!saved) { toast('Nenhuma partida salva.'); break; }
        ui.role = 'host';
        ui.hostState = saved;
        ui.myId = 'p1';
        ui.peers = {};
        saved.players.forEach(function (p) { p.connected = p.isHost; });
        ui.view = viewFor(saved, ui.myId);
        requestWakeLock();
        render();
        toast('Partida restaurada. Reconecte cada jogador pelo QR Code.');
        break;
      }
      case 'apagar-salva':
        localStorage.removeItem('ssp-partida-anfitriao');
        renderHome();
        break;
      case 'voltar-inicio':
        ui.role = null; ui.view = null; ui.myId = null; ui.disconnected = false;
        if (ui.guestPc) { try { ui.guestPc.close(); } catch (e) { /* ok */ } }
        ui.guestPc = null; ui.guestDc = null;
        closeModal();
        renderHome();
        break;
      case 'regras': openRules(); break;
      case 'fechar-modal': closeModal(); break;
      case 'copiar-codigo': {
        var ta = document.getElementById('codigo-mostrar');
        if (ta) {
          ta.select();
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(ta.value).then(function () {
              toast('Código copiado.');
            }).catch(function () { toast('Selecione e copie o código.'); });
          } else {
            try { document.execCommand('copy'); toast('Código copiado.'); }
            catch (e) { toast('Selecione e copie o código.'); }
          }
        }
        break;
      }
      case 'cancelar-pareamento': cancelPairing(); break;
      case 'adicionar-jogador': hostStartPairing(null); break;
      case 'reconectar': hostStartPairing(id); break;
      case 'remover-jogador': doAction({ type: 'removePlayer', targetId: id }); break;
      case 'comecar-partida': doAction({ type: 'startMatch' }); break;
      case 'host-ler-resposta':
        openScanner(function (code) { hostAcceptAnswer(code); },
          function () { if (ui.pairing) renderHostPairingStep(); else closeModal(); });
        break;
      case 'host-confirmar-resposta': {
        var paste = document.getElementById('codigo-colar');
        hostAcceptAnswer(paste ? paste.value : '');
        break;
      }
      case 'guest-ler-convite':
        openScanner(function (code) { guestAcceptOffer(code); },
          function () { if (ui.pairing) renderGuestJoinStep(); else closeModal(); });
        break;
      case 'guest-confirmar-convite': {
        var paste2 = document.getElementById('codigo-colar');
        guestAcceptOffer(paste2 ? paste2.value : '');
        break;
      }
      case 'pegar-descarte':
        doAction({ type: 'takeDiscard', pile: Number(pile) });
        break;
      case 'comprar-duas': doAction({ type: 'drawTwo' }); break;
      case 'ver-pilha': openPile(Number(pile)); break;
      case 'escolher-fica':
        ui.keepChoice = Number(id);
        render();
        break;
      case 'confirmar-fica': {
        var keepId = ui.view.pendingDraw.length === 1
          ? ui.view.pendingDraw[0] : ui.keepChoice;
        doAction({ type: 'keepCard', cardId: keepId,
          pile: pile == null ? 0 : Number(pile) });
        break;
      }
      case 'selecionar-carta': {
        var cardId = Number(id);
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
      case 'pegar-crab':
        closeModal();
        doAction({ type: 'crabPick', pile: Number(pile), cardId: Number(id) });
        break;
      case 'roubar':
        doAction({ type: 'sharkPick', targetId: id });
        break;
      case 'passar-vez': doAction({ type: 'endTurn' }); break;
      case 'stop': doAction({ type: 'declareStop' }); break;
      case 'ultima-chance': doAction({ type: 'declareUltimaChance' }); break;
      case 'proxima-rodada': doAction({ type: 'nextRound' }); break;
      case 'nova-partida': doAction({ type: 'newMatch' }); break;
    }
  });

  renderHome();
})(typeof window !== 'undefined' ? window : globalThis);
