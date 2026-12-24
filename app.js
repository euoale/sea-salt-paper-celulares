/*
 * Sea Salt & Paper — versão celulares (GitHub Pages)
 *
 * A página é entregue pelo GitHub Pages; a partida roda no celular de quem
 * convida (anfitrião), que guarda baralho, mãos e placar e valida todas as
 * jogadas. Dois modos de conexão:
 *  - Servidor público (padrão): os celulares trocam mensagens criptografadas
 *    (AES-GCM) por um servidor MQTT público, que só repassa texto cifrado e
 *    não consegue ler mãos nem jogadas. Precisa de internet nos celulares,
 *    mas NÃO da mesma rede Wi-Fi. Convite único por QR Code/link.
 *  - Direto por QR Code: WebRTC entre os celulares, sem servidor, com
 *    pareamento manual por QR Code de ida e volta (mesma rede Wi-Fi).
 *
 * Este arquivo contém: (1) motor do jogo puro, (2) sinalização compacta
 * para QR, (3) convite/tópicos/criptografia do relay, (4) interface do
 * navegador. As partes 1–3 também rodam em Node para os testes
 * (module.exports no fim).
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
      lastDraw: null, // {playerId, kind:'discard', pile, cardId} p/ desfazer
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
    state.lastDraw = null;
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
        state.lastDraw = null;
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
        state.lastDraw = { playerId: playerId, kind: 'discard',
          pile: pile, cardId: cardId };
        state.turnPhase = 'action';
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
        state.lastDraw = null;
        state.turnPhase = 'action';
        checkMermaids(state, player);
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
        state.discards[ld.pile].push(ld.cardId);
        state.lastDraw = null;
        state.turnPhase = 'draw';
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
        state.lastDraw = null;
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
        state.lastDraw = null;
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
        state.lastDraw = null;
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
        if (state.turnPhase !== 'action') return err('Compre uma carta antes de finalizar a jogada.');
        state.lastDraw = null;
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
      canUndoDraw: (state.phase === 'playing' && current &&
          current.id === playerId && state.turnPhase === 'action' &&
          !state.pendingEffect && state.lastDraw &&
          state.lastDraw.playerId === playerId &&
          state.lastDraw.kind === 'discard' && me &&
          me.hand.indexOf(state.lastDraw.cardId) !== -1)
        ? { cardId: state.lastDraw.cardId, pile: state.lastDraw.pile } : null,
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

  /* ---------------- Relay público criptografado (MQTT) ----------------
   * O anfitrião gera um segredo de 128 bits que só vai no convite
   * (QR Code/link, de celular para celular). Os nomes dos tópicos MQTT são
   * derivados de SHA-256(segredo) — o segredo nunca aparece no tópico — e
   * cada mensagem é cifrada com AES-GCM usando o segredo como chave, então
   * o servidor público só repassa texto cifrado.
   *
   * Servidor (broker): o anfitrião tenta os servidores na ordem da lista e
   * fica no primeiro que responder; o índice desse servidor vai no convite.
   * O convidado conecta SOMENTE nesse servidor (com reconexão automática):
   * cair para outro servidor não adiantaria, porque anfitrião e convidado
   * em servidores diferentes nunca se encontram. Se o servidor do convite
   * estiver inacessível para o convidado, ele fica tentando de novo e a
   * tela avisa; o anfitrião pode criar uma sala nova (outro servidor).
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
    /* ?v=7 força o celular do convidado a buscar a página nova em vez de
       uma cópia antiga guardada; o convite vai no #fragmento */
    return String(baseUrl).split('#')[0].split('?')[0] + '?v=7#entrar=' +
      encodeInvite(secretBytes, brokerIndex);
  }

  function deriveTopics(secretBytes) {
    return global.crypto.subtle.digest('SHA-256', secretBytes).then(function (hash) {
      var hex = Array.prototype.map.call(new Uint8Array(hash), function (b) {
        return ('0' + b.toString(16)).slice(-2);
      }).join('').slice(0, 32);
      return { up: 'ssp2/' + hex + '/up', down: 'ssp2/' + hex + '/down', room: hex };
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

  var api = {
    TYPE_NAMES: TYPE_NAMES, COLOR_NAMES: COLOR_NAMES, PRESET_NAMES: PRESET_NAMES,
    TARGETS: TARGETS, cardType: cardType, cardColor: cardColor, cardLabel: cardLabel,
    scoreCards: scoreCards, colorBonus: colorBonus,
    createGame: createGame, applyAction: applyAction, viewFor: viewFor,
    markConnected: markConnected, allCardCount: allCardCount,
    playerPoints: playerPoints, sharkTargets: sharkTargets,
    encodeSignal: encodeSignal, decodeSignal: decodeSignal,
    BROKERS: BROKERS, bytesToB64url: bytesToB64url, b64urlToBytes: b64urlToBytes,
    encodeInvite: encodeInvite, decodeInvite: decodeInvite, inviteUrl: inviteUrl,
    deriveTopics: deriveTopics, importRoomKey: importRoomKey,
    encryptEnvelope: encryptEnvelope, decryptEnvelope: decryptEnvelope,
    makeDeduper: makeDeduper, makeSeqGuard: makeSeqGuard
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
  function aplicarTema(tema, guardar) {
    document.documentElement.setAttribute('data-tema', tema);
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', tema === 'escuro' ? '#0d1826' : '#0b63ce');
    var btn = document.getElementById('tema-botao');
    if (btn) btn.textContent = tema === 'escuro' ? 'Modo claro' : 'Modo escuro';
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
    role: null,          // 'host' | 'guest'
    mode: 'server',      // 'server' (relay público) | 'direct' (WebRTC QR)
    myId: null,
    view: null,
    hostState: null,
    peers: {},           // host (direto): playerId -> {pc, dc}
    pairing: null,       // pareamento direto em andamento (modal)
    guestPc: null, guestDc: null,
    relay: null,         // transporte via servidor público (MQTT)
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
    wasTurnPhase: null,
    wasRound: null,
    suppressClickUntil: 0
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
        var escala = Math.min(1, 1280 / video.videoWidth);
        canvas.width = Math.round(video.videoWidth * escala);
        canvas.height = Math.round(video.videoHeight * escala);
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        var img = ctx.getImageData(0, 0, canvas.width, canvas.height);
        var found = global.jsQR(img.data, img.width, img.height);
        var texto = found && found.data ? found.data.trim() : '';
        /* aceita o código direto (SSP1|) e o QR/link de convite do servidor */
        if (texto.indexOf('SSP1|') === 0 || /entrar=[0-9]+\./.test(texto)) {
          stopScanner();
          onResult(texto);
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
      var meta = { mode: ui.mode };
      if (ui.mode === 'server' && ui.relay && ui.relay.secret) {
        meta.secret = bytesToB64url(ui.relay.secret);
        meta.brokerIndex = ui.relay.brokerIndex;
      }
      localStorage.setItem('ssp-sala-anfitriao', JSON.stringify(meta));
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
  function savedRoomMeta() {
    try {
      var raw = localStorage.getItem('ssp-sala-anfitriao');
      var meta = raw ? JSON.parse(raw) : null;
      return meta && meta.mode ? meta : null;
    } catch (e) { return null; }
  }
  function broadcast() {
    Object.keys(ui.peers).forEach(function (pid) {
      var peer = ui.peers[pid];
      if (peer.dc && peer.dc.readyState === 'open') {
        peer.dc.send(JSON.stringify({ type: 'view', view: viewFor(ui.hostState, pid) }));
      }
    });
    if (ui.relay && ui.relay.role === 'host') {
      ui.hostState.players.forEach(function (p) {
        if (!p.isHost && p.guestToken) {
          relaySend(p.guestToken, { type: 'view', view: viewFor(ui.hostState, p.id) });
        }
      });
    }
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
        } else {
          var p = findPlayer(ui.hostState, playerId);
          if (p && p.guestToken && ui.relay && ui.relay.role === 'host') {
            relaySend(p.guestToken, { type: 'error', message: result.error });
          }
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
    } else if (ui.relay && ui.relay.role === 'guest' && ui.relay.welcomed) {
      ui.selected = [];
      ui.keepChoice = null;
      relaySend('host', {
        type: 'action',
        msgId: ui.relay.session + '-' + (++ui.relay.actionCounter),
        action: action
      });
    } else if (ui.guestDc && ui.guestDc.readyState === 'open') {
      ui.selected = [];
      ui.keepChoice = null;
      ui.guestDc.send(JSON.stringify({ type: 'action', action: action }));
    } else {
      toast('Você está desconectado do anfitrião.');
    }
  }

  /* ---------- servidor público: transporte MQTT criptografado ---------- */
  function relayStatusHtml() {
    if (ui.mode !== 'server' || !ui.role) return '';
    var texto, cls = '';
    if (ui.relayStatus === 'conectado') {
      texto = 'Conectado ao servidor público (mensagens criptografadas).';
      cls = ' ok';
      if (ui.role === 'guest' && ui.relay && ui.relay.hostSilent) {
        texto = 'Sem resposta do anfitrião… tentando reconectar.';
        cls = ' ruim';
      }
    } else if (ui.relayStatus === 'reconectando') {
      texto = 'Reconectando ao servidor público…';
    } else if (ui.relayStatus === 'falhou') {
      texto = ui.role === 'host'
        ? 'Não consegui conectar a nenhum servidor público. Confira a internet ' +
          'deste celular e crie a sala de novo.'
        : 'O servidor do convite está inacessível neste celular. Confira a ' +
          'internet; continuo tentando de novo sozinho.';
      cls = ' ruim';
    } else {
      texto = 'Conectando ao servidor público…';
    }
    return '<p class="status-conexao' + cls + '"><span class="ponto"></span>' +
      esc(texto) + '</p>';
  }
  function setRelayStatus(status) {
    if (ui.relayStatus === status) return;
    ui.relayStatus = status;
    if (status === 'falhou' && ui.relay && ui.relay.role === 'guest' &&
        !ui.relay.welcomed) {
      openModal('<h2>Servidor inacessível</h2>' +
        '<p class="legenda">Não consegui falar com o servidor do convite neste ' +
        'celular. Confira a internet — continuo tentando de novo sozinho. ' +
        'Se não entrar, peça ao anfitrião para criar uma sala nova.</p>' +
        '<button class="botao fantasma" data-action="cancelar-entrada-servidor">' +
        'Cancelar</button>');
    }
    if (ui.role && ui.view) render();
  }

  /* Conecta no servidor preferido; anfitrião pode cair para os próximos da
     lista (onlyPreferred=false). Convidado usa só o servidor do convite,
     com reconexão automática — outro servidor nunca encontraria o anfitrião. */
  function connectMqtt(preferredIndex, onlyPreferred, callbacks) {
    var order = [preferredIndex];
    if (!onlyPreferred) {
      BROKERS.forEach(function (_, i) { if (i !== preferredIndex) order.push(i); });
    }
    var controller = {
      client: null, brokerIndex: preferredIndex, connected: false,
      publish: function (topic, payload) {
        if (controller.client) {
          try { controller.client.publish(topic, payload, { qos: 1 }); }
          catch (e) { /* reconexão cuida */ }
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
        else if (onlyPreferred) {
          /* convidado: fica tentando o servidor do anfitrião, sem desistir */
          controller.hadFailure = true;
          setRelayStatus('falhou');
          setTimeout(function () { attemptPos = 0; attempt(); }, 6000);
        } else setRelayStatus('falhou');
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
    if (message.type === 'ping' && !relay.mqtt.connected) return;
    var from = relay.role === 'host' ? 'host:' + relay.session : relay.guestToken;
    var seq = ++relay.seq;
    var topic = relay.role === 'host' ? relay.topics.down : relay.topics.up;
    relay.sendQueue = relay.sendQueue.then(function () {
      return encryptEnvelope(relay.key, from, to, seq, message);
    }).then(function (text) {
      relay.mqtt.publish(topic, text);
    }).catch(function () { /* próxima mensagem tenta de novo */ });
  }
  function relayReceive(text, handler) {
    var relay = ui.relay;
    if (!relay) return;
    relay.recvQueue = relay.recvQueue.then(function () {
      return decryptEnvelope(relay.key, text);
    }).then(function (env) {
      if (env && ui.relay === relay) handler(env);
    }).catch(function () { /* mensagem inválida: descarta */ });
  }
  function stopRelay() {
    if (!ui.relay) return;
    clearInterval(ui.relay.pingTimer);
    clearInterval(ui.relay.checkTimer);
    if (ui.relay.mqtt) ui.relay.mqtt.close();
    ui.relay = null;
    ui.relayStatus = null;
  }
  function newRelay(role, secret, brokerIndex) {
    return {
      role: role, secret: secret, brokerIndex: brokerIndex,
      topics: null, key: null, mqtt: null, seq: 0, actionCounter: 0,
      session: randomHex(6), sendQueue: Promise.resolve(),
      recvQueue: Promise.resolve(), deduper: makeDeduper(500),
      seqGuard: makeSeqGuard(), lastSeen: {}, lastHostSeen: 0,
      hostSilent: false, welcomed: false, guestToken: null,
      pingTimer: null, checkTimer: null, showInviteWhenConnected: false
    };
  }
  function prepareRelay(relay) {
    return Promise.all([deriveTopics(relay.secret), importRoomKey(relay.secret)])
      .then(function (parts) {
        relay.topics = parts[0];
        relay.key = parts[1];
      });
  }

  function startHostRelay(secret, preferredBroker) {
    stopRelay();
    var relay = newRelay('host', secret, preferredBroker);
    ui.relay = relay;
    setRelayStatus('conectando');
    prepareRelay(relay).then(function () {
      if (ui.relay !== relay) return;
      relay.mqtt = connectMqtt(preferredBroker, false, {
        onConnect: function (controller) {
          relay.brokerIndex = controller.brokerIndex;
          controller.client.subscribe(relay.topics.up, { qos: 1 });
          persistHost();
          broadcast();
          if (ui.view) render();
          if (relay.showInviteWhenConnected) {
            relay.showInviteWhenConnected = false;
            openInviteModal();
          }
        },
        onMessage: function (topic, text) {
          if (topic === relay.topics.up) {
            relayReceive(text, handleGuestRelayMessage);
          }
        }
      });
      relay.pingTimer = setInterval(function () {
        if (!ui.hostState) return;
        ui.hostState.players.forEach(function (p) {
          if (!p.isHost && p.guestToken) relaySend(p.guestToken, { type: 'ping' });
        });
      }, 5000);
      relay.checkTimer = setInterval(function () {
        if (!ui.hostState) return;
        var now = Date.now(), changed = false;
        ui.hostState.players.forEach(function (p) {
          if (p.isHost || !p.guestToken || !p.connected) return;
          if (relay.lastSeen[p.id] && now - relay.lastSeen[p.id] > 15000) {
            p.connected = false;
            changed = true;
          }
        });
        if (changed) afterHostChange();
      }, 5000);
    }).catch(function () { setRelayStatus('falhou'); });
  }

  function hostPlayerByToken(token) {
    if (!ui.hostState) return null;
    var found = ui.hostState.players.filter(function (p) {
      return p.guestToken === token;
    })[0];
    return found || null;
  }
  function handleGuestRelayMessage(env) {
    if (env.to !== 'host') return;
    var token = env.from, msg = env.message || {};
    var player = hostPlayerByToken(token);
    if (player) {
      ui.relay.lastSeen[player.id] = Date.now();
      if (!player.connected && msg.type !== 'hello') {
        markConnected(ui.hostState, player.id, true);
        afterHostChange();
      }
    }
    if (msg.type === 'ping') return;
    if (msg.type === 'action') {
      if (!player) {
        relaySend(token, { type: 'error',
          message: 'Você não está nesta sala. Entre pelo convite de novo.' });
        return;
      }
      if (ui.relay.deduper.isDuplicate(token + '|' + msg.msgId)) return;
      hostApply(player.id, msg.action);
      return;
    }
    if (msg.type !== 'hello') return;
    var name = String(msg.name || '').trim().slice(0, 30) || 'Jogador';
    if (player) { // reconexão: mesmo lugar, mão/pontos/vez mantidos
      var wasDisconnected = !player.connected;
      markConnected(ui.hostState, player.id, true);
      ui.relay.lastSeen[player.id] = Date.now();
      if (wasDisconnected) log(ui.hostState, player.name + ' reconectou.');
      relaySend(token, { type: 'welcome', playerId: player.id });
      afterHostChange();
      return;
    }
    var sameName = ui.hostState.players.filter(function (p) {
      return !p.isHost && p.name.toLowerCase() === name.toLowerCase();
    })[0];
    if (sameName && !sameName.connected && !sameName.guestToken) {
      /* jogador do modo direto que caiu: o convite devolve o lugar dele */
      sameName.guestToken = token;
      markConnected(ui.hostState, sameName.id, true);
      ui.relay.lastSeen[sameName.id] = Date.now();
      log(ui.hostState, sameName.name + ' reconectou.');
      relaySend(token, { type: 'welcome', playerId: sameName.id });
      afterHostChange();
      return;
    }
    if (sameName) {
      relaySend(token, { type: 'error',
        message: 'Já há um jogador chamado ' + sameName.name +
          ' na sala. Escolha outro nome e entre de novo.' });
      return;
    }
    var res = applyAction(ui.hostState, ui.myId, { type: 'addPlayer', name: name });
    if (!res.ok) {
      relaySend(token, { type: 'error', message: res.error });
      return;
    }
    var np = findPlayer(ui.hostState, res.playerId);
    np.guestToken = token;
    ui.relay.lastSeen[np.id] = Date.now();
    relaySend(token, { type: 'welcome', playerId: np.id });
    toast(np.name + ' entrou na sala!');
    afterHostChange();
  }

  function inviteLink() {
    if (!ui.relay || !ui.relay.secret) return '';
    return inviteUrl(location.href, ui.relay.secret, ui.relay.brokerIndex);
  }
  function inviteBlockHtml() {
    var link = inviteLink();
    return '<p class="legenda">Quem for jogar lê este QR Code com a câmera do ' +
      'celular (abre o jogo já com o convite) ou recebe o link. O mesmo convite ' +
      'vale para todos os jogadores. As mensagens são criptografadas nos ' +
      'celulares: o servidor público só repassa texto cifrado e não lê a partida.</p>' +
      '<canvas id="qr-canvas" class="qr"></canvas>' +
      '<label class="rotulo">Link do convite:</label>' +
      '<textarea id="codigo-mostrar" class="codigo" readonly rows="3">' +
      esc(link) + '</textarea>' +
      '<button class="botao secundario" data-action="copiar-codigo">' +
      'Copiar link do convite</button>';
  }
  function openInviteModal() {
    if (ui.relayStatus !== 'conectado') {
      openModal('<h2>Convite</h2>' + relayStatusHtml() +
        '<p class="legenda">Assim que conectar ao servidor público, o convite ' +
        'aparece aqui e na sala.</p>' +
        '<button class="botao" data-action="fechar-modal">Fechar</button>');
      return;
    }
    openModal('<h2>Convite para a sala</h2>' + inviteBlockHtml() +
      '<button class="botao fantasma" data-action="fechar-modal">Fechar</button>');
    showQr(inviteLink());
  }
  /* Converte a sala direta (que não conectou) para o servidor público. */
  function convertToServer() {
    if (ui.pairing) {
      clearTimeout(ui.pairing.timeout);
      if (ui.pairing.pc) { try { ui.pairing.pc.close(); } catch (e) { /* ok */ } }
      ui.pairing = null;
    }
    ui.mode = 'server';
    startHostRelay(randomBytes(16), 0);
    if (ui.relay) ui.relay.showInviteWhenConnected = true;
    persistHost();
    closeModal();
    render();
    toast('Sala convertida: mostre o novo convite (QR Code/link) aos jogadores.');
  }

  function startGuestRelay(invite) {
    /* toque duplo no nome/botão não reinicia a entrada */
    if (ui.relay && ui.relay.role === 'guest' && ui.mode === 'server' &&
        ui.relay.secret && invite.secret &&
        bytesToB64url(ui.relay.secret) === bytesToB64url(invite.secret)) return;
    var name = saveName();
    if (!name) { toast('Escreva seu nome primeiro.'); return; }
    stopRelay();
    if (ui.guestPc) { try { ui.guestPc.close(); } catch (e) { /* ok */ } }
    ui.guestPc = null; ui.guestDc = null; ui.pairing = null;
    ui.mode = 'server';
    var relay = newRelay('guest', invite.secret, invite.brokerIndex);
    ui.relay = relay;
    setRelayStatus('conectando');
    openModal('<h2>Entrando na sala…</h2>' +
      '<p class="legenda">Conectando ao servidor público e chamando o anfitrião. ' +
      'Mantenha esta página aberta.</p>' +
      '<button class="botao fantasma" data-action="cancelar-entrada-servidor">Cancelar</button>');
    prepareRelay(relay).then(function () {
      if (ui.relay !== relay) return;
      var storageKey = 'ssp-convidado-' + relay.topics.room;
      relay.guestToken = localStorage.getItem(storageKey);
      if (!relay.guestToken) {
        relay.guestToken = 'g' + randomHex(8);
        try { localStorage.setItem(storageKey, relay.guestToken); } catch (e) { /* ok */ }
      }
      relay.mqtt = connectMqtt(invite.brokerIndex, true, {
        onConnect: function (controller) {
          controller.client.subscribe(relay.topics.down, { qos: 1 });
          relaySend('host', { type: 'hello', name: saveName() || 'Jogador' });
        },
        onMessage: function (topic, text) {
          if (topic === relay.topics.down) {
            relayReceive(text, handleHostRelayMessage);
          }
        }
      });
      relay.pingTimer = setInterval(function () {
        relaySend('host', { type: 'ping' });
      }, 5000);
      relay.checkTimer = setInterval(function () {
        if (!relay.welcomed) return;
        var silent = Date.now() - relay.lastHostSeen > 15000;
        if (silent !== relay.hostSilent) {
          relay.hostSilent = silent;
          if (silent) toast('Sem resposta do anfitrião… tentando reconectar.');
          if (ui.view) render();
        }
      }, 5000);
    }).catch(function () {
      openModal('<h2>Não deu para entrar</h2><p class="legenda">Não consegui ' +
        'preparar a conexão criptografada neste navegador.</p>' +
        '<button class="botao" data-action="voltar-inicio">Voltar ao início</button>');
    });
  }
  function handleHostRelayMessage(env) {
    var relay = ui.relay;
    if (!relay || relay.role !== 'guest') return;
    if (env.to !== relay.guestToken && env.to !== ui.myId) return;
    if (!relay.seqGuard.accept(env.from, env.seq)) return;
    relay.lastHostSeen = Date.now();
    if (relay.hostSilent) { relay.hostSilent = false; if (ui.view) render(); }
    var msg = env.message || {};
    if (msg.type === 'ping') return;
    if (msg.type === 'welcome') {
      var first = !relay.welcomed;
      relay.welcomed = true;
      ui.role = 'guest';
      ui.myId = msg.playerId;
      ui.disconnected = false;
      closeModal();
      requestWakeLock();
      if (first) toast('Você entrou na sala!');
      if (ui.view) render();
    } else if (msg.type === 'view') {
      ui.role = 'guest';
      ui.view = msg.view;
      if (msg.view && msg.view.youId) ui.myId = msg.view.youId;
      if (!relay.welcomed) {
        /* a vista da sala/partida já prova a entrada: fecha o
           "Entrando na sala…" mesmo se o welcome se perder no caminho */
        relay.welcomed = true;
        ui.disconnected = false;
        closeModal();
        requestWakeLock();
        toast('Você entrou na sala!');
      }
      render();
    } else if (msg.type === 'kicked') {
      stopRelay();
      ui.role = null; ui.view = null; ui.myId = null;
      openModal('<h2>Você saiu da sala</h2><p class="legenda">O anfitrião removeu ' +
        'você da sala.</p>' +
        '<button class="botao" data-action="voltar-inicio">Voltar ao início</button>');
    } else if (msg.type === 'error') {
      if (!relay.welcomed) {
        stopRelay();
        openModal('<h2>Não deu para entrar</h2><p class="legenda">' +
          esc(msg.message) + '</p>' +
          '<button class="botao" data-action="voltar-inicio">Voltar ao início</button>');
      } else toast(msg.message);
    }
  }
  function guestAcceptInvite(text) {
    var invite;
    try { invite = decodeInvite(text); }
    catch (e) { toast(e.message); return; }
    startGuestRelay(invite);
  }

  /* ---------- anfitrião: parear um convidado (modo direto) ---------- */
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
      clearTimeout(ui.pairing.timeout);
      ui.pairing = null;
      dc.send(JSON.stringify({ type: 'welcome', playerId: playerId }));
      closeModal();
      toast(findPlayer(ui.hostState, playerId).name + ' conectado!');
      afterHostChange();
    };
    pc.onconnectionstatechange = function () {
      var pid = peerPlayerId(pc);
      if (!pid) {
        if (pc.connectionState === 'failed' && ui.pairing && ui.pairing.pc === pc) {
          clearTimeout(ui.pairing.timeout);
          ui.pairing.timeout = setTimeout(function () {
            if (ui.pairing) renderHostConnectingTimeout();
          }, 0);
        }
        return;
      }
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
    renderHostConnecting();
    ui.pairing.pc.setRemoteDescription({ type: 'answer', sdp: decoded.sdp })
      .catch(function (e) {
        toast('Não consegui conectar: ' + e.message);
        renderHostPairingStep();
      });
  }

  function renderHostConnecting() {
    openModal('<h2>Conectando…</h2><p class="legenda">Aguardando o outro celular. ' +
      'Mantenha os dois na mesma rede Wi-Fi e esta página aberta.</p>' +
      '<button class="botao fantasma" data-action="cancelar-pareamento">Cancelar</button>');
    clearTimeout(ui.pairing.timeout);
    ui.pairing.timeout = setTimeout(renderHostConnectingTimeout, 20000);
  }
  function renderHostConnectingTimeout() {
      if (!ui.pairing) return;
      openModal('<h2>Conexão direta demorando</h2>' +
        '<p class="legenda">Os dois QR Codes foram lidos, mas a conexão direta ' +
        'não fechou — alguns roteadores/Wi-Fi não deixam os celulares se ' +
        'falarem direto. A alternativa é conectar pelo <strong>servidor ' +
        'público</strong>: as mensagens vão criptografadas, o servidor só ' +
        'repassa texto cifrado, e nem precisa ser o mesmo Wi-Fi.</p>' +
        '<button class="botao grande" data-action="usar-servidor">' +
        'Usar servidor público (criptografado)</button>' +
        '<button class="botao secundario" data-action="continuar-aguardando-direto">' +
        'Continuar aguardando a conexão direta</button>' +
        '<button class="botao fantasma" data-action="cancelar-pareamento">Cancelar</button>');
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
      '<p class="legenda">Se o anfitrião mandou um <strong>link de convite</strong>, ' +
      'cole aqui — ou leia o QR Code dele com a câmera do celular, que abre o ' +
      'jogo já com o convite. Não precisa ser o mesmo Wi-Fi.</p>' +
      '<label class="rotulo">Link ou código do convite:</label>' +
      '<textarea id="convite-colar" class="codigo" rows="3" ' +
      'placeholder="Cole o link do convite aqui"></textarea>' +
      '<button class="botao grande" data-action="guest-confirmar-convite-servidor">' +
      'Entrar pelo convite</button>' +
      '<hr><p class="legenda">Ou leia aqui mesmo o QR Code que o anfitrião ' +
      'está mostrando — serve tanto o convite do servidor público quanto o ' +
      'código direto (mesma rede Wi-Fi).</p>' +
      '<button class="botao secundario" data-action="guest-ler-convite">' +
      'Ler QR Code do anfitrião</button>' +
      pasteBlockHtml('Ou cole o código direto do anfitrião:') +
      '<button class="botao secundario" data-action="guest-confirmar-convite">' +
      'Confirmar código colado</button>' +
      '<button class="botao fantasma" data-action="cancelar-pareamento">Cancelar</button>');
  }
  function guestAcceptOffer(code) {
    /* QR/link de convite do servidor público lido aqui dentro da página */
    if (/entrar=[0-9]+\./.test(String(code || ''))) {
      guestAcceptInvite(code);
      return;
    }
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
        ui.pairing.answerCode = encodeSignal(pc.localDescription.sdp, 'A');
        renderGuestAnswerStep();
      })
      .catch(function (e) {
        toast('Não consegui preparar a resposta: ' + e.message);
        renderGuestJoinStep();
      });
  }
  function renderGuestAnswerStep() {
    openModal(
      '<h2>Mostre ao anfitrião</h2>' +
      '<p class="legenda">O anfitrião lê este QR Code (ou cola o código) no ' +
      'celular dele. Depois é só aguardar aqui, com a página aberta.</p>' +
      qrBlockHtml(ui.pairing.answerCode, 'Seu QR Code de resposta:') +
      '<button class="botao fantasma" data-action="cancelar-pareamento">Cancelar</button>');
    showQr(ui.pairing.answerCode);
    clearTimeout(ui.pairing.timeout);
    ui.pairing.timeout = setTimeout(function () {
      if (!ui.pairing || ui.role === 'guest') return;
      openModal('<h2>Conexão direta demorando</h2>' +
        '<p class="legenda">A conexão direta não fechou — alguns roteadores/Wi-Fi ' +
        'não deixam os celulares se falarem direto. Peça ao anfitrião o ' +
        '<strong>link de convite do servidor público</strong> (mensagens ' +
        'criptografadas, nem precisa ser o mesmo Wi-Fi) e cole aqui:</p>' +
        '<textarea id="convite-colar" class="codigo" rows="3" ' +
        'placeholder="Cole o link do convite aqui"></textarea>' +
        '<button class="botao grande" data-action="guest-confirmar-convite-servidor">' +
        'Entrar pelo convite</button>' +
        '<button class="botao secundario" data-action="continuar-aguardando-resposta">' +
        'Continuar aguardando a conexão direta</button>' +
        '<button class="botao fantasma" data-action="cancelar-pareamento">Cancelar</button>');
    }, 20000);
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
        if (ui.pairing) clearTimeout(ui.pairing.timeout);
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
      'Entre de novo pelo mesmo link de convite, ou peça para ele tocar em ' +
      '“Reconectar” no seu nome — sua mão e seus pontos continuam guardados lá.</p>' +
      '<button class="botao" data-action="voltar-inicio">Voltar ao início</button>');
  }
  function cancelPairing() {
    if (ui.pairing) clearTimeout(ui.pairing.timeout);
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

  /* Quem abre o link/QR de convite cai direto aqui: só colocar o nome e
     entrar. Nada de "Entrar numa sala" nem ler QR Code de novo. */
  function renderInviteLanding() {
    var name = esc(localStorage.getItem('ssp-nome') || '');
    var chips = PRESET_NAMES.map(function (n) {
      return '<button class="chip" data-action="nome-preset-entrar" data-nome="' +
        esc(n) + '">' + esc(n) + '</button>';
    }).join('');
    $app.innerHTML =
      '<section class="cartao destaque">' +
      '<h1>Sea Salt &amp; Paper</h1>' +
      '<p class="legenda"><strong>Você foi convidado para uma sala.</strong> ' +
      'Toque no seu nome — ou escreva e toque em Entrar — e você já entra ' +
      'na sala esperando a partida começar.</p>' +
      '<div class="chips">' + chips + '</div>' +
      '<label class="rotulo" for="nome">Seu nome</label>' +
      '<input id="nome" class="entrada" maxlength="30" placeholder="Escreva seu nome" ' +
      'value="' + name + '" autocomplete="name" enterkeyhint="go">' +
      '<button class="botao grande" data-action="entrar-convite-link">' +
      'Entrar na sala</button>' +
      '<button class="botao fantasma" data-action="ignorar-convite">' +
      'Não é esse convite? Ir para a tela inicial</button>' +
      '</section>' +
      '<p class="versao">Sea Salt &amp; Paper celulares · versão 7</p>';
    var input = document.getElementById('nome');
    if (input) {
      input.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter' && ui.pendingInvite) {
          guestAcceptInvite(ui.pendingInvite);
        }
      });
    }
  }

  function renderHome() {
    if (ui.pendingInvite) return renderInviteLanding();
    var saved = savedHostGame();
    var name = esc(localStorage.getItem('ssp-nome') || '');
    var chips = PRESET_NAMES.map(function (n) {
      return '<button class="chip" data-action="nome-preset" data-nome="' + esc(n) +
        '">' + esc(n) + '</button>';
    }).join('');
    var continueHtml = '';
    if (saved) {
      var meta = savedRoomMeta();
      var fase = saved.phase === 'lobby' ? 'sala aberta' :
        saved.phase === 'playing' ? 'rodada ' + saved.round + ' em andamento' :
        saved.phase === 'roundEnd' ? 'fim da rodada ' + saved.round : 'partida encerrada';
      continueHtml =
        '<div class="cartao destaque"><h2>Partida salva neste celular</h2>' +
        '<p class="legenda">' + saved.players.length + ' jogadores · ' + fase +
        '. Os outros jogadores começam desconectados: ' +
        (meta && meta.mode === 'server'
          ? 'eles entram de novo pelo mesmo link de convite.'
          : 'reconecte cada um pelo QR Code.') + '</p>' +
        '<button class="botao" data-action="continuar-salva">Continuar partida salva</button>' +
        '<button class="botao fantasma" data-action="apagar-salva">Apagar partida salva</button></div>';
    }
    $app.innerHTML =
      '<section class="cartao">' +
      '<h1>Sea Salt &amp; Paper</h1>' +
      '<p class="legenda">Jogo entre celulares: quem convida comanda a partida no ' +
      'próprio celular e os outros entram por um <strong>link de convite</strong> ' +
      '(QR Code ou link), com as mensagens <strong>criptografadas</strong> passando ' +
      'por um servidor público que só repassa texto cifrado. Não precisa ser o ' +
      'mesmo Wi-Fi — só internet nos celulares.</p>' +
      '<label class="rotulo" for="nome">Seu nome</label>' +
      '<input id="nome" class="entrada" maxlength="30" placeholder="Escreva seu nome" ' +
      'value="' + name + '" autocomplete="name">' +
      '<div class="chips">' + chips + '</div>' +
      '<label class="rotulo">Como os celulares se conectam</label>' +
      '<div class="modos">' +
      '<label class="modo"><input type="radio" name="modo" value="server" checked>' +
      '<strong>Servidor público (criptografado)</strong> — recomendado' +
      '<span class="modo-desc">Convite único por QR Code/link para todos. ' +
      'Funciona em qualquer rede, com internet nos celulares.</span></label>' +
      '<label class="modo"><input type="radio" name="modo" value="direct">' +
      'Direto por QR Code (mesma rede Wi-Fi)' +
      '<span class="modo-desc">Sem servidor, pareamento de ida e volta um por ' +
      'vez. Alguns roteadores não deixam os celulares se falarem direto.</span></label>' +
      '</div>' +
      '<button class="botao grande" data-action="criar-sala">Criar sala (sou o anfitrião)</button>' +
      '<button class="botao grande secundario" data-action="entrar-sala">Entrar numa sala</button>' +
      '<button class="botao fantasma" data-action="regras">Como jogar</button>' +
      '</section>' + continueHtml +
      '<p class="versao">Sea Salt &amp; Paper celulares · versão 7</p>';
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
      var inviteCard = '';
      if (ui.mode === 'server') {
        inviteCard = ui.relayStatus === 'conectado'
          ? '<div class="cartao destaque"><h2>Convite para a sala</h2>' +
            inviteBlockHtml() + '</div>'
          : '<div class="cartao destaque"><h2>Convite para a sala</h2>' +
            '<p class="legenda">O QR Code e o link do convite aparecem aqui ' +
            'assim que conectar ao servidor público.</p></div>';
      }
      controls = inviteCard +
        (view.players.length < 4
          ? (ui.mode === 'server'
              ? '<button class="botao secundario" data-action="mostrar-convite">' +
                'Mostrar convite (QR Code/link)</button>'
              : '<button class="botao" data-action="adicionar-jogador">' +
                'Adicionar jogador (QR Code)</button>') +
        (ui.mode === 'server' && ui.relayStatus === 'falhou'
          ? '<button class="botao" data-action="tentar-servidor-de-novo">' +
            'Tentar conectar ao servidor de novo</button>' : '')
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
      '<section class="cartao"><h1>Sala</h1>' + relayStatusHtml() +
      '<p class="legenda">' + view.players.length + ' de 4 jogadores. Meta: ' +
      (TARGETS[view.players.length] || '—') + ' pontos.</p>' +
      playersListHtml(view, { lobby: true }) + controls +
      '<button class="botao fantasma" data-action="regras">Como jogar</button></section>' +
      '<p class="versao">Sea Salt &amp; Paper celulares · versão 7</p>';
    if (view.isHost && ui.mode === 'server' && ui.relayStatus === 'conectado') {
      showQr(inviteLink());
    }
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
      return 'Sua vez: arraste a carta de cima de um descarte para sua mão ' +
        '<em>ou</em> toque no baralho para comprar 2.' + uc;
    }
    if (view.turnPhase === 'keep') {
      return ui.keepChoice != null && view.pendingDraw.length > 1
        ? 'Arraste a outra carta para uma pilha de descarte.'
        : 'Arraste para sua mão a carta que fica com você.';
    }
    return 'Arraste uma carta sobre a outra para baixar a dupla, se quiser. ' +
      (view.canUndoDraw
        ? 'Pegou sem querer? Arraste a carta de volta para a pilha. ' : '') +
      'Depois finalize a jogada — ou encerre com 7+ pontos.' + uc;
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
    var itens = sugestoes.map(function (sg) {
      return '<span class="sugestao-item">Você tem ' + DUO_LABELS[sg.kind] +
        ' — usar o recurso?' +
        '<button class="botao pequeno" data-action="usar-dupla-sugerida" ' +
        'data-cards="' + sg.cards.join(',') + '">Usar</button></span>';
    }).join('');
    return '<div class="sugestao-dupla">' + itens +
      '<button class="botao pequeno fantasma" data-action="dispensar-dupla" ' +
      'data-keys="' + sugestoes.map(function (sg) { return sg.key; }).join(';') +
      '">Agora não</button></div>';
  }

  /* Borda da tela brilha duas vezes quando a vez chega ao jogador. */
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

  function renderGame() {
    var view = ui.view;
    var myTurn = view.currentId === view.youId && view.phase === 'playing';

    /* transição para a minha vez (inclui vez extra de barcos e nova rodada) */
    var novaVez = myTurn && (!ui.wasMyTurn ||
      (ui.wasTurnPhase === 'action' && view.turnPhase === 'draw') ||
      ui.wasRound !== view.round);
    if (novaVez) {
      ui.turnSeq++;
      glowTurnBorder();
    }
    ui.wasMyTurn = myTurn;
    ui.wasTurnPhase = view.turnPhase;
    ui.wasRound = view.round;

    var html = '';

    html += '<section class="cartao topo">' + relayStatusHtml() +
      '<div class="linha-info"><span>Rodada ' + view.round + '</span>' +
      '<span>Meta ' + view.target + ' pts</span></div>' +
      '<p class="instrucao">' + instructionHtml(view) + '</p></section>';

    if (view.phase === 'roundEnd' || view.phase === 'matchEnd') {
      html += roundResultHtml(view);
    }

    /* ---------- mesa: baralho + duas pilhas ---------- */
    var podeComprar = myTurn && view.turnPhase === 'draw' && !view.pendingEffect;
    var keepPhase = myTurn && view.turnPhase === 'keep' && view.pendingDraw.length > 1;
    var empty0 = view.discards[0].length === 0;
    var empty1 = view.discards[1].length === 0;
    html += '<section class="cartao mesa-jogo-cartao"><div class="mesa-jogo">';

    html += '<div class="pilha baralho-zona">' +
      '<div class="pilha-nome">Baralho · ' + view.deckCount + '</div>' +
      '<button class="carta-botao baralho-botao" data-action="comprar-duas"' +
      (podeComprar && view.deckCount > 0 ? '' : ' disabled') +
      ' aria-label="Comprar 2 do baralho">' +
      '<span class="carta-verso"><span class="verso-titulo">Sea Salt<br>&amp; Paper</span></span>' +
      '</button>' +
      '<div class="pilha-acoes"><span class="pilha-dica">' +
      (podeComprar ? 'toque p/ comprar 2' : '&nbsp;') + '</span></div></div>';

    [0, 1].forEach(function (pile) {
      var cards = view.discards[pile];
      var top = cards.length ? cards[cards.length - 1] : null;
      var podePegar = podeComprar && top != null;
      var proibida = keepPhase && empty0 !== empty1 && cards.length !== 0;
      html += '<div class="pilha pilha-zona' + (proibida ? ' proibida' : '') +
        '" data-drop="pilha" data-pile="' + pile + '">' +
        '<div class="pilha-nome">Pilha ' + (pile + 1) + ' · ' + cards.length + '</div>' +
        (top != null
          ? '<button class="carta-botao" data-action="pegar-descarte" data-pile="' +
            pile + '"' + (podePegar ? ' data-drag="descarte" data-drag-ok="1"' : ' disabled') +
            '>' + cardImg(top, 'pilha-carta') + '</button>'
          : '<div class="carta vazia">vazia</div>') +
        '<div class="pilha-acoes">' +
        '<button class="botao pequeno" data-action="pegar-descarte" data-pile="' + pile + '"' +
        (podePegar ? '' : ' disabled') + '>Pegar</button>' +
        '<button class="botao pequeno secundario" data-action="ver-pilha" data-pile="' +
        pile + '">Ver</button></div></div>';
    });
    html += '</div>';

    /* cartas compradas em destaque no centro da mesa */
    if (myTurn && view.turnPhase === 'keep' && view.pendingDraw.length) {
      html += '<div class="compradas"><div class="compradas-titulo">Cartas compradas</div>' +
        '<div class="compradas-cartas">' + view.pendingDraw.map(function (id) {
          return '<button class="carta-botao' +
            (ui.keepChoice === id ? ' selecionada' : '') +
            '" data-action="escolher-fica" data-id="' + id +
            '" data-drag="comprada" data-drag-ok="1">' +
            cardImg(id, 'grande-carta') + '</button>';
        }).join('') + '</div>';
      if (view.pendingDraw.length === 1) {
        html += '<button class="botao pequeno" data-action="confirmar-fica">' +
          'Ficar com esta carta</button>';
      } else if (ui.keepChoice != null) {
        html += '<p class="legenda compradas-dica">A outra carta vai para qual pilha?' +
          (empty0 !== empty1 ? ' (tem que ser a pilha vazia)' : '') + '</p>' +
          '<div class="acoes">' +
          [0, 1].map(function (pile) {
            var forced = empty0 !== empty1 && view.discards[pile].length !== 0;
            return '<button class="botao pequeno" data-action="confirmar-fica" data-pile="' +
              pile + '"' + (forced ? ' disabled' : '') + '>Pilha ' + (pile + 1) + '</button>';
          }).join('') + '</div>';
      }
      html += '</div>';
    }
    html += '</section>';

    /* efeito tubarão: escolha discreta na mesa */
    if (myTurn && view.pendingEffect && view.pendingEffect.kind === 'shark') {
      html += '<section class="cartao destaque"><h2>Roubar uma carta de…</h2>' +
        '<div class="acoes">' + view.pendingEffect.targets.map(function (id) {
          return '<button class="botao" data-action="roubar" data-id="' + id + '">' +
            esc(playerName(view, id)) + '</button>';
        }).join('') + '</div></section>';
    }

    /* ---------- mão sempre visível (fixa embaixo) ---------- */
    var me = view.players.filter(function (p) { return p.id === view.youId; })[0];
    var myTable = me ? me.table : [];
    var faltam = Math.max(0, 7 - view.yourPoints);
    html += '<section class="mao-fixa" data-drop="mao">' +
      duoSuggestionHtml(view, myTurn) +
      '<div class="mao-topo"><strong>Sua mão</strong>' +
      '<span class="mao-pontos">' + view.yourPoints + ' pts' +
      (view.phase === 'playing'
        ? (faltam ? ' · faltam ' + faltam + ' p/ encerrar' : ' · já pode encerrar')
        : '') + '</span></div>';
    if (myTable.length) {
      html += '<div class="minhas-baixadas"><span>Baixadas:</span>' +
        myTable.map(function (id) { return cardImg(id, 'mini'); }).join('') + '</div>';
    }
    if (view.yourHand.length) {
      var podeArrastarMao = myTurn && view.turnPhase === 'action' && !view.pendingEffect;
      html += '<div class="mao mao-rolavel">' + view.yourHand.map(function (id) {
        return '<button class="carta-botao' +
          (ui.selected.indexOf(id) !== -1 ? ' selecionada' : '') +
          '" data-action="selecionar-carta" data-id="' + id +
          '" data-drop="carta" data-carta="' + id + '"' +
          (podeArrastarMao ? ' data-drag="mao" data-drag-ok="1"' : ' disabled') +
          '>' + cardImg(id, 'mao-carta') + '</button>';
      }).join('') + '</div>';
    } else {
      html += '<p class="legenda mao-vazia">Nenhuma carta na mão.</p>';
    }
    if (myTurn && view.turnPhase === 'action' && !view.pendingEffect) {
      var kind = duoKindOf(ui.selected);
      html += '<div class="acoes mao-acoes">' +
        (view.canUndoDraw
          ? '<button class="botao pequeno secundario" ' +
            'data-action="devolver-pilha">Devolver à pilha</button>' : '') +
        '<button class="botao pequeno" data-action="baixar-dupla"' +
        (kind ? '' : ' disabled') + '>' +
        (kind ? 'Baixar ' + DUO_LABELS[kind] : 'Baixar dupla') + '</button>' +
        '<button class="botao pequeno secundario" data-action="finalizar-jogada">Finalizar jogada</button>' +
        (view.ultimaChance ? '' :
          '<button class="botao pequeno alerta" data-action="stop"' +
          (view.yourPoints >= 7 ? '' : ' disabled') + '>STOP</button>' +
          '<button class="botao pequeno alerta" data-action="ultima-chance"' +
          (view.yourPoints >= 7 ? '' : ' disabled') + '>ÚLTIMA CHANCE</button>') +
        '</div>';
    }
    html += '</section><div class="mao-espaco" aria-hidden="true"></div>';

    if (view.yourBreakdown.length) {
      html += '<section class="cartao"><details class="detalhes">' +
        '<summary>De onde vêm seus pontos (' + view.yourPoints + ')</summary><ul>' +
        view.yourBreakdown.map(function (item) {
          return '<li>' + esc(item.label) + ': <strong>+' + item.points + '</strong></li>';
        }).join('') + '</ul></details></section>';
    }

    /* jogadores, placar, registro */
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
      '<button class="botao fantasma" data-action="regras">Como jogar</button></section>' +
      '<p class="versao">Sea Salt &amp; Paper celulares · versão 7</p>';

    $app.innerHTML = html;

    /* espaço para a mão fixa não cobrir o fim da página */
    var maoEl = $app.querySelector('.mao-fixa');
    var espacoEl = $app.querySelector('.mao-espaco');
    if (maoEl && espacoEl) espacoEl.style.height = (maoEl.offsetHeight + 8) + 'px';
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
      '<p><strong>Na mesa:</strong> sua mão fica sempre visível embaixo. Quando a ' +
      'borda da tela brilhar duas vezes, é a sua vez.</p>' +
      '<p><strong>Na sua vez:</strong> arraste a carta de cima de um dos dois descartes ' +
      'para sua mão, ou toque no baralho para comprar 2 — arraste para a mão a que ' +
      'fica com você e a outra para uma pilha (se uma pilha estiver vazia, o descarte ' +
      'vai para ela). Tocar nas cartas e nos botões também funciona. Pegou do ' +
      'descarte sem querer? Antes de baixar dupla, arraste a carta de volta ' +
      'para a pilha (ou toque em “Devolver à pilha”) e compre de novo. ' +
      'Terminou? Toque em <strong>Finalizar jogada</strong> para passar ao ' +
      'próximo jogador.</p>' +
      '<p><strong>Duplas</strong> (valem 1 ponto cada, baixadas ou não): arraste uma ' +
      'carta sobre a outra na sua mão — ou toque em duas — para baixar e usar o efeito. ' +
      'Se você tiver uma dupla, o jogo sugere usar o recurso numa faixa discreta acima ' +
      'da mão; “Agora não” dispensa o aviso nesta vez. ' +
      'Caranguejos pegam qualquer carta de ' +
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
      'acordada. No modo servidor público (o padrão), todos entram pelo mesmo link ' +
      'de convite, com mensagens criptografadas — nem precisa ser o mesmo Wi-Fi. ' +
      'Se alguém cair, entra de novo pelo mesmo convite e recupera mão e pontos. ' +
      'No modo direto por QR Code, todos precisam estar na mesma rede Wi-Fi.</p>' +
      '</div><button class="botao" data-action="fechar-modal">Fechar</button>');
  }


  /* ---------- arrastar cartas na mesa (Pointer Events) ---------- */
  var dragState = null;

  function dropValido(drag, alvo) {
    if (!alvo || !ui.view) return false;
    var view = ui.view;
    var tipo = alvo.getAttribute('data-drop');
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
    }
  }

  document.addEventListener('pointerdown', function (ev) {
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

  /* ---------- eventos ---------- */
  document.addEventListener('click', function (ev) {
    if (Date.now() < ui.suppressClickUntil) return;
    var el = ev.target.closest('[data-action]');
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
        if (input) { input.value = el.getAttribute('data-nome'); saveName(); }
        break;
      }
      case 'criar-sala': {
        var name = saveName();
        if (!name) { toast('Escreva seu nome primeiro.'); break; }
        var modoEl = document.querySelector('input[name="modo"]:checked');
        ui.mode = modoEl && modoEl.value === 'direct' ? 'direct' : 'server';
        stopRelay();
        ui.role = 'host';
        ui.hostState = createGame(name);
        ui.myId = 'p1';
        ui.peers = {};
        ui.view = viewFor(ui.hostState, ui.myId);
        if (ui.mode === 'server') startHostRelay(randomBytes(16), 0);
        persistHost();
        requestWakeLock();
        render();
        break;
      }
      case 'nome-preset-entrar': {
        /* tocar no nome já entra na sala do convite */
        var inputConvite = document.getElementById('nome');
        if (inputConvite) inputConvite.value = el.getAttribute('data-nome');
        if (ui.pendingInvite) guestAcceptInvite(ui.pendingInvite);
        break;
      }
      case 'entrar-convite-link':
        if (ui.pendingInvite) guestAcceptInvite(ui.pendingInvite);
        break;
      case 'ignorar-convite':
        ui.pendingInvite = null;
        try {
          history.replaceState(null, '', location.pathname + location.search);
        } catch (e) { /* ok */ }
        renderHome();
        break;
      case 'mostrar-convite': openInviteModal(); break;
      case 'tentar-servidor-de-novo':
        if (ui.relay && ui.relay.secret) startHostRelay(ui.relay.secret, 0);
        break;
      case 'usar-servidor': convertToServer(); break;
      case 'continuar-aguardando-direto':
        if (ui.pairing) renderHostConnecting();
        break;
      case 'continuar-aguardando-resposta':
        if (ui.pairing && ui.pairing.answerCode) renderGuestAnswerStep();
        break;
      case 'cancelar-entrada-servidor':
        stopRelay();
        closeModal();
        renderHome();
        break;
      case 'guest-confirmar-convite-servidor': {
        var convite = document.getElementById('convite-colar');
        guestAcceptInvite(convite ? convite.value : '');
        break;
      }
      case 'entrar-sala':
        guestStartJoin();
        break;
      case 'continuar-salva': {
        var saved = savedHostGame();
        if (!saved) { toast('Nenhuma partida salva.'); break; }
        var metaSalva = savedRoomMeta();
        ui.role = 'host';
        ui.hostState = saved;
        ui.myId = 'p1';
        ui.peers = {};
        saved.players.forEach(function (p) { p.connected = p.isHost; });
        ui.view = viewFor(saved, ui.myId);
        if (metaSalva && metaSalva.mode === 'server' && metaSalva.secret) {
          ui.mode = 'server';
          startHostRelay(b64urlToBytes(metaSalva.secret),
            metaSalva.brokerIndex || 0);
          toast('Partida restaurada. Os jogadores entram de novo pelo mesmo convite.');
        } else {
          ui.mode = 'direct';
          stopRelay();
          toast('Partida restaurada. Reconecte cada jogador pelo QR Code.');
        }
        requestWakeLock();
        render();
        break;
      }
      case 'apagar-salva':
        localStorage.removeItem('ssp-partida-anfitriao');
        localStorage.removeItem('ssp-sala-anfitriao');
        renderHome();
        break;
      case 'voltar-inicio':
        ui.role = null; ui.view = null; ui.myId = null; ui.disconnected = false;
        stopRelay();
        if (ui.pairing) clearTimeout(ui.pairing.timeout);
        ui.pairing = null;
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
      case 'reconectar':
        if (ui.mode === 'server') openInviteModal();
        else hostStartPairing(id);
        break;
      case 'remover-jogador': {
        var removido = findPlayer(ui.hostState, id);
        var tokenRemovido = removido && removido.guestToken;
        doAction({ type: 'removePlayer', targetId: id });
        if (tokenRemovido && ui.relay && ui.relay.role === 'host' &&
            !findPlayer(ui.hostState, id)) {
          relaySend(tokenRemovido, { type: 'kicked' });
        }
        break;
      }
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
      case 'pegar-crab':
        closeModal();
        doAction({ type: 'crabPick', pile: Number(pile), cardId: Number(id) });
        break;
      case 'roubar':
        doAction({ type: 'sharkPick', targetId: id });
        break;
      case 'devolver-pilha': doAction({ type: 'undoDraw' }); break;
      case 'finalizar-jogada': doAction({ type: 'endTurn' }); break;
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
