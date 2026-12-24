/*
 * Sea Salt & Paper — versão celulares (GitHub Pages)
 *
 * A página é entregue pelo GitHub Pages; a partida roda no celular de quem
 * convida (anfitrião), que guarda baralho, mãos e placar e valida todas as
 * jogadas. Os celulares trocam mensagens criptografadas (AES-GCM) por um
 * servidor MQTT público, que só repassa texto cifrado e não consegue ler
 * mãos nem jogadas. Convite único por QR Code/link.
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
      recentActions: null, // {playerId, lines:[]} só do último a agir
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
  /* Histórico compacto: só as ações do último jogador a agir. Fica visível
     enquanto o próximo joga e troca quando ele faz a primeira ação.
     Linhas curtas e públicas: nunca revelam carta comprada/roubada. */
  function recent(state, player, line) {
    if (!state.recentActions || state.recentActions.playerId !== player.id) {
      state.recentActions = { playerId: player.id, lines: [] };
    }
    state.recentActions.lines.push(line);
    if (state.recentActions.lines.length > 6) {
      state.recentActions.lines.splice(0, state.recentActions.lines.length - 6);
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
    recent(state, player, 'juntou as 4 sereias e venceu!');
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
        state.recentActions = null;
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
        recent(state, player, 'pegou a carta do descarte ' + (pile + 1));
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
        /* compra do monte pode ser reconsiderada (trocar a escolha)
           até qualquer outra jogada; com 1 carta só, não há troca */
        state.lastDraw = other != null
          ? { playerId: playerId, kind: 'deck', keptId: cardId,
              discardedId: other, pile: pile }
          : null;
        state.turnPhase = 'action';
        if (other != null) recent(state, player, 'descartou na pilha ' + (pile + 1));
        checkMermaids(state, player);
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
        pilhaRd.pop();
        state.pendingDraw = [rd.keptId, rd.discardedId];
        state.lastDraw = null;
        state.turnPhase = 'keep';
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
        recent(state, player, 'devolveu a carta à pilha');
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
          recent(state, player, 'baixou dupla de barcos');
          log(state, player.name + ' baixou dupla de barcos e jogará de novo.');
        } else if (kind === 'peixe') {
          if (state.deck.length > 0) {
            player.hand.push(state.deck.pop());
            recent(state, player, 'baixou dupla de peixes e comprou 1');
            log(state, player.name + ' baixou dupla de peixes e comprou uma carta.');
            checkMermaids(state, player);
          } else {
            recent(state, player, 'baixou dupla de peixes');
            log(state, player.name + ' baixou dupla de peixes, mas o baralho acabou.');
          }
        } else if (kind === 'caranguejo') {
          recent(state, player, 'baixou dupla de caranguejos');
          log(state, player.name + ' baixou dupla de caranguejos.');
          if (state.discards[0].length + state.discards[1].length > 0) {
            state.pendingEffect = { kind: 'crab', playerId: playerId };
          } else {
            log(state, 'Os descartes estão vazios: sem carta para pegar.');
          }
        } else if (kind === 'tubarao') {
          recent(state, player, 'baixou tubarão + nadador');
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
        recent(state, player, 'pegou uma carta do descarte ' + (pile + 1));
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
        recent(state, player, 'roubou uma carta de ' + target.name);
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
        recent(state, player, 'finalizou a jogada');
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
        targets: (state.pendingEffect.kind === 'shark' &&
                  state.pendingEffect.playerId === playerId)
          ? sharkTargets(state, playerId) : []
      } : null,
      ultimaChance: state.ultimaChance ? {
        bettorId: state.ultimaChance.bettorId,
        remaining: state.ultimaChance.remaining.slice()
      } : null,
      recentActions: (state.recentActions && state.recentActions.lines &&
          state.recentActions.lines.length)
        ? { playerId: state.recentActions.playerId,
            name: (findPlayer(state, state.recentActions.playerId) || {}).name || '?',
            lines: state.recentActions.lines.slice() }
        : null,
      log: state.log.slice(-60),
      history: state.history,
      roundResult: (state.phase === 'roundEnd' || state.phase === 'matchEnd')
        ? state.roundResult : null,
      winnerId: state.winnerId,
      tie: state.tie
    };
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
    /* ?v=14 força o celular do convidado a buscar a página nova em vez de
       uma cópia antiga guardada; o convite vai no #fragmento */
    return String(baseUrl).split('#')[0].split('?')[0] + '?v=14#entrar=' +
      encodeInvite(secretBytes, brokerIndex);
  }

  /* Código curto da sala: 5 caracteres derivados do segredo (hash com
     domínio próprio — o código não revela o segredo e é o mesmo ao retomar
     a partida salva). Sem caracteres ambíguos (0/O, 1/I/L). */
  var ROOM_CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  function normalizeRoomCode(text) {
    var clean = String(text || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (clean.length !== 5) return null;
    for (var i = 0; i < clean.length; i++) {
      if (ROOM_CODE_CHARS.indexOf(clean[i]) === -1) return null;
    }
    return clean;
  }
  function sha256Bytes(parts) {
    var total = 0;
    parts.forEach(function (part) { total += part.length; });
    var buf = new Uint8Array(total), pos = 0;
    parts.forEach(function (part) { buf.set(part, pos); pos += part.length; });
    return global.crypto.subtle.digest('SHA-256', buf)
      .then(function (hash) { return new Uint8Array(hash); });
  }
  function deriveRoomCode(secretBytes) {
    var prefix = new TextEncoder().encode('ssp-codigo-sala-v1:');
    function attempt(counter) {
      var parts = [prefix, secretBytes];
      if (counter) parts.push(new Uint8Array([counter]));
      return sha256Bytes(parts).then(function (hash) {
        var code = '';
        for (var i = 0; i < hash.length && code.length < 5; i++) {
          /* rejeição p/ não enviesar: 248 = 31 x 8 */
          if (hash[i] < 248) code += ROOM_CODE_CHARS[hash[i] % 31];
        }
        return code.length === 5 ? code : attempt(counter + 1);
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
  function encryptInviteForCode(code, inviteText) {
    var iv = randomBytes(12);
    return importCodeKey(code).then(function (key) {
      return global.crypto.subtle.encrypt(
        { name: 'AES-GCM', iv: iv,
          additionalData: new TextEncoder().encode('ssp-codigo-convite-v1') },
        key, new TextEncoder().encode(inviteText));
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
      return new TextDecoder().decode(plain);
    }).catch(function () { return null; }); // código errado/adulterado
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
    BROKERS: BROKERS, bytesToB64url: bytesToB64url, b64urlToBytes: b64urlToBytes,
    encodeInvite: encodeInvite, decodeInvite: decodeInvite, inviteUrl: inviteUrl,
    deriveTopics: deriveTopics, importRoomKey: importRoomKey,
    ROOM_CODE_CHARS: ROOM_CODE_CHARS, normalizeRoomCode: normalizeRoomCode,
    deriveRoomCode: deriveRoomCode, roomCodeTopic: roomCodeTopic,
    encryptInviteForCode: encryptInviteForCode,
    decryptInviteWithCode: decryptInviteWithCode,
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
    myId: null,
    view: null,
    hostState: null,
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

  /* ---------- anfitrião: estado, transmissão, persistência ---------- */
  function persistHost() {
    try {
      localStorage.setItem('ssp-partida-anfitriao', JSON.stringify(ui.hostState));
      var meta = {};
      if (ui.relay && ui.relay.secret) {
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
      return meta && (meta.secret || meta.mode) ? meta : null;
    } catch (e) { return null; }
  }
  function broadcast() {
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
        var p = findPlayer(ui.hostState, playerId);
        if (p && p.guestToken && ui.relay && ui.relay.role === 'host') {
          relaySend(p.guestToken, { type: 'error', message: result.error });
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
    } else {
      toast('Você está desconectado do anfitrião.');
    }
  }

  /* ---------- transporte das mensagens (MQTT criptografado) ---------- */
  /* Status da conexão: só uma bolinha fixa no canto superior esquerdo,
     sem texto permanente ocupando espaço do jogo. Tocando nela, o estado
     aparece rapidinho e some. Verde = conectado; amarelo pulsando =
     conectando/reconectando; vermelho = sem conexão/sem resposta. */
  function statusConexaoAtual() {
    if (!ui.role || !ui.relay) return null;
    if (ui.relayStatus === 'conectado') {
      if (ui.role === 'guest' && ui.relay.hostSilent) {
        return { cls: 'ruim', texto: 'Sem resposta do anfitrião…' };
      }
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
    if (status === 'falhou' && ui.relay && ui.relay.role === 'guest' &&
        !ui.relay.welcomed) {
      openModal('<h2>Não consegui conectar</h2>' +
        '<p class="legenda">Confira a internet deste celular — continuo ' +
        'tentando de novo sozinho. Se não entrar, peça ao anfitrião para ' +
        'criar uma sala nova.</p>' +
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
    atualizarBolinhaStatus();
  }
  function newRelay(role, secret, brokerIndex) {
    return {
      role: role, secret: secret, brokerIndex: brokerIndex,
      topics: null, key: null, mqtt: null, seq: 0, actionCounter: 0,
      session: randomHex(6), sendQueue: Promise.resolve(),
      recvQueue: Promise.resolve(), deduper: makeDeduper(500),
      seqGuard: makeSeqGuard(), lastSeen: {}, lastHostSeen: 0,
      hostSilent: false, welcomed: false, guestToken: null, roomCode: null, codeTopic: null,
      pingTimer: null, checkTimer: null, showInviteWhenConnected: false
    };
  }
  function prepareRelay(relay) {
    return Promise.resolve().then(function () {
      return Promise.all([deriveTopics(relay.secret), importRoomKey(relay.secret),
        deriveRoomCode(relay.secret)]);
    })
      .then(function (parts) {
        relay.topics = parts[0];
        relay.key = parts[1];
        relay.roomCode = parts[2];
        return roomCodeTopic(relay.roomCode);
      })
      .then(function (topic) { relay.codeTopic = topic; });
  }
  /* Anfitrião guarda o convite (cifrado com o código) retido no servidor,
     para quem digitar o código curto encontrar a sala. Republicado a cada
     conexão/reconexão e ao retomar a partida salva. */
  function publishRoomCode(relay) {
    if (!relay || relay.role !== 'host' || !relay.mqtt ||
        !relay.mqtt.connected || !relay.roomCode || !relay.codeTopic) return;
    var brokerIndex = relay.brokerIndex;
    encryptInviteForCode(relay.roomCode,
      encodeInvite(relay.secret, brokerIndex)).then(function (payload) {
        if (ui.relay === relay && relay.mqtt && relay.mqtt.connected &&
            relay.brokerIndex === brokerIndex) {
          relay.mqtt.publish(relay.codeTopic, payload,
            { qos: 1, retain: true });
        }
      }).catch(function () { /* próxima conexão republica */ });
  }
  function clearRoomCode(relay) {
    if (!relay || !relay.mqtt || !relay.mqtt.connected ||
        !relay.codeTopic) return;
    try {
      relay.mqtt.publish(relay.codeTopic, '', { qos: 1, retain: true });
    } catch (e) { /* sala encerrando de qualquer jeito */ }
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
          publishRoomCode(relay);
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
      /* jogador de partida antiga, sem token: o convite devolve o lugar */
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
    var code = ui.relay && ui.relay.roomCode;
    return (code
        ? '<div class="codigo-sala-destaque"><span>Código da sala</span>' +
          '<strong>' + esc(code) + '</strong></div>' +
          '<p class="legenda">Quem for jogar pode digitar esse código na ' +
          'tela inicial do jogo, ler o QR Code com a câmera do celular ou ' +
          'receber o link. O mesmo convite vale para todos os jogadores.</p>'
        : '<p class="legenda">Quem for jogar lê este QR Code com a câmera do ' +
          'celular (abre o jogo já com o convite) ou recebe o link. O mesmo ' +
          'convite vale para todos os jogadores.</p>') +
      '<canvas id="qr-canvas" class="qr"></canvas>' +
      '<label class="rotulo">Link do convite:</label>' +
      '<textarea id="codigo-mostrar" class="codigo" readonly rows="3">' +
      esc(link) + '</textarea>' +
      '<button class="botao secundario" data-action="copiar-codigo">' +
      'Copiar link do convite</button>';
  }
  function openInviteModal() {
    /* código/QR/link aparecem mesmo reconectando: são derivados do convite;
       o status avisa se ainda não conectou */
    openModal('<h2>Convite para a sala</h2>' +
      (ui.relayStatus === 'conectado' ? '' :
        '<p class="legenda">Conectando… quem digitar o código entra ' +
        'assim que conectar.</p>') +
      inviteBlockHtml() +
      '<button class="botao fantasma" data-action="fechar-modal">Fechar</button>');
    showQr(inviteLink());
  }
  function startGuestRelay(invite) {
    /* toque duplo no nome/botão não reinicia a entrada */
    if (ui.relay && ui.relay.role === 'guest' &&
        ui.relay.secret && invite.secret &&
        bytesToB64url(ui.relay.secret) === bytesToB64url(invite.secret)) return;
    var name = saveName();
    if (!name) { toast('Escreva seu nome primeiro.'); return; }
    stopRelay();
    var relay = newRelay('guest', invite.secret, invite.brokerIndex);
    ui.relay = relay;
    setRelayStatus('conectando');
    openModal('<h2>Entrando na sala…</h2>' +
      '<p class="legenda">Chamando o anfitrião. Mantenha esta página aberta.</p>' +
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
        'preparar a conexão neste navegador.</p>' +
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
    } else if (msg.type === 'kicked' || msg.type === 'roomClosed') {
      stopRelay();
      ui.role = null; ui.view = null; ui.myId = null;
      openModal(msg.type === 'roomClosed'
        ? '<h2>Sala encerrada</h2><p class="legenda">O anfitrião encerrou ' +
          'a sala.</p>' +
          '<button class="botao" data-action="voltar-inicio">Voltar ao início</button>'
        : '<h2>Você saiu da sala</h2><p class="legenda">O anfitrião removeu ' +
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
    if (!saveName()) {
      /* sem nome ainda: cai na tela do nome, já com o convite guardado */
      ui.pendingInvite = encodeInvite(invite.secret, invite.brokerIndex);
      closeModal();
      renderInviteLanding();
      return;
    }
    startGuestRelay(invite);
  }

  /* Procura a sala pelo código curto: pergunta aos servidores conhecidos
     em paralelo pelo convite retido e abre com o código digitado. */
  var codeLookup = null; // {cancelled: bool, clients: []}
  function cancelCodeLookup() {
    if (!codeLookup) return;
    codeLookup.cancelled = true;
    codeLookup.clients.forEach(function (c) {
      try { c.end(true); } catch (e) { /* ok */ }
    });
    codeLookup = null;
  }
  function findRoomByCode(code) {
    return roomCodeTopic(code).then(function (topic) {
      return new Promise(function (resolve) {
        if (!global.mqtt) return resolve(null);
        var lookup = { cancelled: false, clients: [] };
        codeLookup = lookup;
        var done = false;
        function finish(inviteText) {
          if (done) return;
          done = true;
          clearTimeout(timer);
          lookup.clients.forEach(function (c) {
            try { c.end(true); } catch (e) { /* ok */ }
          });
          if (codeLookup === lookup) codeLookup = null;
          resolve(lookup.cancelled ? 'cancelado' : inviteText);
        }
        var timer = setTimeout(function () { finish(null); }, 9000);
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
            decryptInviteWithCode(code, text).then(function (inviteText) {
              if (inviteText) finish(inviteText);
            });
          });
          client.on('error', function () { /* outro servidor pode responder */ });
        });
        if (!lookup.clients.length) finish(null);
      });
    });
  }
  function guestEnterByCode(rawCode) {
    var code = normalizeRoomCode(rawCode);
    if (!code) {
      toast('O código tem 5 letras e números. Confira e tente de novo.');
      return;
    }
    saveName(); // guarda o nome digitado, se houver
    openModal('<h2>Procurando a sala…</h2>' +
      '<p class="legenda">Código <strong>' + esc(code) + '</strong>. ' +
      'Um instante.</p>' +
      '<button class="botao fantasma" data-action="cancelar-busca-codigo">' +
      'Cancelar</button>');
    findRoomByCode(code).then(function (inviteText) {
      if (inviteText === 'cancelado') return;
      if (!inviteText) {
        openModal('<h2>Não achei a sala</h2>' +
          '<p class="legenda">Não achei sala com esse código. Confira as ' +
          'letras e tente de novo.</p>' +
          '<button class="botao" data-action="entrar-sala">Tentar de novo</button>' +
          '<button class="botao fantasma" data-action="cancelar-entrada">' +
          'Cancelar</button>');
        return;
      }
      guestAcceptInvite(inviteText);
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

  /* ---------- convidado: entrar numa sala ---------- */
  function guestStartJoin() {
    saveName();
    renderGuestJoinStep();
  }
  function renderGuestJoinStep() {
    openModal(
      '<h2>Entrar numa sala</h2>' +
      '<label class="rotulo">Código da sala:</label>' +
      codeEntryHtml() +
      '<p class="legenda">Ou cole o <strong>link de convite</strong> que o ' +
      'anfitrião mandou — ou leia o QR Code dele aqui mesmo.</p>' +
      '<label class="rotulo">Link do convite:</label>' +
      '<textarea id="convite-colar" class="codigo" rows="3" ' +
      'placeholder="Cole o link do convite aqui"></textarea>' +
      '<button class="botao grande secundario" data-action="guest-confirmar-convite-servidor">' +
      'Entrar pelo convite</button>' +
      '<button class="botao secundario" data-action="guest-ler-convite">' +
      'Ler QR Code do anfitrião</button>' +
      '<button class="botao fantasma" data-action="cancelar-entrada">Cancelar</button>');
    bindCodeEntryEnter();
  }
  function bindCodeEntryEnter() {
    document.querySelectorAll('.codigo-sala-input').forEach(function (input) {
      input.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter') guestEnterByCode(input.value);
      });
    });
  }

  /* ---------- telas ---------- */
  function render() {
    atualizarBolinhaStatus();
    if (!ui.role || !ui.view) return renderHome();
    if (ui.view.phase === 'lobby') return renderLobby();
    return renderGame();
  }

  /* Quem abre o link/QR de convite cai direto aqui: só colocar o nome e
     entrar. Nada de "Entrar numa sala" nem ler QR Code de novo. */
  function renderInviteLanding() {
    $app.className = 'app';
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
      '<p class="versao">Sea Salt &amp; Paper celulares · versão 14</p>';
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
    $app.className = 'app';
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
        (meta && meta.secret
          ? 'eles entram de novo pelo mesmo código da sala ou convite.'
          : 'mostre o novo convite para eles entrarem de novo.') + '</p>' +
        '<button class="botao" data-action="continuar-salva">Continuar partida salva</button>' +
        '<button class="botao fantasma" data-action="apagar-salva">Apagar partida salva</button></div>';
    }
    $app.innerHTML =
      '<section class="cartao">' +
      '<h1>Sea Salt &amp; Paper</h1>' +
      '<p class="legenda">Jogo entre celulares: quem convida mostra o código ' +
      'da sala ou o QR Code, e os outros entram pelo nome.</p>' +
      '<label class="rotulo" for="nome">Seu nome</label>' +
      '<input id="nome" class="entrada" maxlength="30" placeholder="Escreva seu nome" ' +
      'value="' + name + '" autocomplete="name">' +
      '<div class="chips">' + chips + '</div>' +
      '<button class="botao grande" data-action="criar-sala">Criar sala (sou o anfitrião)</button>' +
      '<label class="rotulo">Já tem o código da sala?</label>' +
      codeEntryHtml() +
      '<button class="botao grande secundario" data-action="entrar-sala">Entrar numa sala</button>' +
      '<button class="botao fantasma" data-action="regras">Como jogar</button>' +
      '</section>' + continueHtml +
      '<p class="versao">Sea Salt &amp; Paper celulares · versão 14</p>';
    bindCodeEntryEnter();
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
    $app.className = 'app';
    var view = ui.view;
    var controls = '';
    if (view.isHost) {
      var disconnected = view.players.some(function (p) { return !p.connected; });
      var inviteCard = '<div class="cartao destaque"><h2>Convite para a sala</h2>' +
        (ui.relayStatus === 'conectado' ? '' :
          '<p class="legenda">Conectando… o código já é esse; quem digitar ' +
          'entra assim que conectar.</p>') +
        inviteBlockHtml() + '</div>';
      controls = inviteCard +
        (view.players.length < 4
          ? '<button class="botao secundario" data-action="mostrar-convite">' +
            'Mostrar convite</button>' +
        (ui.relayStatus === 'falhou'
          ? '<button class="botao" data-action="tentar-servidor-de-novo">' +
            'Tentar conectar de novo</button>' : '')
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
      '<section class="cartao"><div class="linha-info"><h1>Sala</h1>' +
      '<button class="botao pequeno fantasma" data-action="sair">Sair</button>' +
      '</div>' + relayStatusHtml() +
      '<p class="legenda">' + view.players.length + ' de 4 jogadores. Meta: ' +
      (TARGETS[view.players.length] || '—') + ' pontos.</p>' +
      playersListHtml(view, { lobby: true }) + controls +
      '<button class="botao fantasma" data-action="regras">Como jogar</button></section>' +
      '<p class="versao">Sea Salt &amp; Paper celulares · versão 14</p>';
    if (view.isHost) showQr(inviteLink());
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
        ? 'Dupla de caranguejos: segure numa pilha e escolha a carta que quer pegar.'
        : 'Tubarão + nadador: escolha de quem roubar uma carta.';
    }
    if (view.turnPhase === 'draw') {
      return 'Sua vez: arraste a carta de cima de um descarte para sua mão ' +
        '<em>ou</em> toque no baralho para comprar 2.' + uc;
    }
    if (view.turnPhase === 'keep') {
      return ui.keepChoice != null && view.pendingDraw.length > 1
        ? 'Coloque a outra carta numa pilha: arraste até ela ou toque na pilha.'
        : 'Toque na carta que fica com você.';
    }
    return 'Arraste uma carta sobre a outra para baixar a dupla, se quiser. ' +
      (view.canUndoDraw
        ? 'Pegou sem querer? Arraste a carta de volta para a pilha. ' : '') +
      (view.canRedoKeep
        ? 'Quer trocar a escolha? Toque na carta comprada ou na que foi ' +
          'para a pilha e decida de novo. ' : '') +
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
    $app.className = 'app app-jogo';
    var view = ui.view;
    var myTurn = view.currentId === view.youId && view.phase === 'playing';

    /* transição para a minha vez (inclui vez extra de barcos e nova rodada) */
    var novaVez = myTurn && (!ui.wasMyTurn ||
      (ui.wasTurnPhase === 'action' && view.turnPhase === 'draw') ||
      ui.wasRound !== view.round);
    if (novaVez) {
      ui.turnSeq++;
      glowTurnBorder();
      playTurnChime();
    }
    ui.wasMyTurn = myTurn;
    ui.wasTurnPhase = view.turnPhase;
    ui.wasRound = view.round;

    var html = '';

    html += '<section class="cartao topo">' + relayStatusHtml() +
      '<div class="linha-info"><span>Rodada ' + view.round + '</span>' +
      '<span>Meta ' + view.target + ' pts</span>' +
      (view.isHost
        ? '<button class="botao pequeno secundario" data-action="mostrar-convite">' +
          'Convite</button>'
        : '') +
      '<button class="botao pequeno fantasma" data-action="sair">Sair</button>' +
      '</div>' +
      '<p class="instrucao">' + instructionHtml(view) + '</p>' +
      (view.recentActions
        ? '<p class="recentes"><strong>' + esc(view.recentActions.name) +
          ':</strong> ' +
          esc(view.recentActions.lines.slice(-3).join(' · ')) + '</p>'
        : '') +
      '</section>';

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
      /* esperando colocação: tocar na pilha permitida coloca a carta */
      var esperando = keepPhase && ui.keepChoice != null && !proibida;
      /* carta descartada da compra do monte: tocar nela reabre a escolha */
      var topoTroca = !!(view.canRedoKeep && view.canRedoKeep.pile === pile &&
        top === view.canRedoKeep.discardedId);
      html += '<div class="pilha pilha-zona' + (proibida ? ' proibida' : '') +
        (esperando ? ' esperando-alvo' : '') +
        '" data-drop="pilha" data-pile="' + pile + '">' +
        '<div class="pilha-nome">Pilha ' + (pile + 1) + ' · ' + cards.length + '</div>' +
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
        '<div class="pilha-acoes"><span class="pilha-dica">' +
        (top != null ? 'segure p/ ampliar' : '&nbsp;') +
        '</span></div></div>';
    });
    html += '</div>';

    /* cartas compradas em evidência, na frente da mesa */
    if (myTurn && view.turnPhase === 'keep' && view.pendingDraw.length) {
      var esperandoId = (view.pendingDraw.length > 1 && ui.keepChoice != null)
        ? view.pendingDraw.filter(function (id) { return id !== ui.keepChoice; })[0]
        : null;
      html += '<div class="compradas"><div class="compradas-titulo">' +
        (esperandoId != null ? 'Coloque esta carta numa pilha'
          : 'Cartas compradas — toque na que fica com você') + '</div>' +
        '<div class="compradas-cartas">' + view.pendingDraw.map(function (id) {
          return '<button class="carta-botao' +
            (ui.keepChoice === id ? ' selecionada fica' : '') +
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
      } else if (esperandoId != null) {
        html += '<p class="legenda compradas-dica">Arraste a carta que está ' +
          'esperando até uma pilha, ou toque na pilha' +
          (empty0 !== empty1 ? ' vazia (é nela que ela tem que ir)' : '') +
          '. Toque na outra carta para trocar qual fica.</p>';
      }
      html += '</div>';
    }
    html += '</section>';

    /* efeito tubarão: escolha discreta na mesa */
    if (myTurn && view.pendingEffect && view.pendingEffect.kind === 'shark') {
      html += '<section class="cartao destaque tubarao-cartao"><h2>Roubar uma carta de…</h2>' +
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
        myTable.map(function (id) {
          return '<button class="carta-botao baixada-botao" ' +
            'data-longpress-card="' + id + '" aria-label="' +
            esc(cardLabel(id)) + ' (segure para ampliar)">' +
            cardImg(id, 'mini') + '</button>';
        }).join('') + '</div>';
    }
    if (view.yourHand.length) {
      var podeArrastarMao = myTurn && view.turnPhase === 'action' && !view.pendingEffect;
      html += '<div class="mao mao-rolavel">' + view.yourHand.map(function (id) {
        return '<button class="carta-botao' +
          (ui.selected.indexOf(id) !== -1 ? ' selecionada' : '') +
          (view.canRedoKeep && id === view.canRedoKeep.keptId
            ? ' trocar-escolha' : '') +
          '" data-action="selecionar-carta" data-id="' + id +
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
      html += '<div class="acoes mao-acoes">' +
        (view.canUndoDraw
          ? '<button class="botao pequeno secundario" ' +
            'data-action="devolver-pilha">Devolver à pilha</button>' : '') +
        (view.canRedoKeep
          ? '<button class="botao pequeno secundario" ' +
            'data-action="trocar-escolha">Trocar a escolha</button>' : '') +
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
      html += '<section class="cartao pontos-cartao"><details class="detalhes">' +
        '<summary>De onde vêm seus pontos (' + view.yourPoints + ')</summary><ul>' +
        view.yourBreakdown.map(function (item) {
          return '<li>' + esc(item.label) + ': <strong>+' + item.points + '</strong></li>';
        }).join('') + '</ul></details></section>';
    }

    /* jogadores, placar, registro */
    html += '<section class="cartao jogadores-cartao"><h2>Jogadores</h2>' +
      playersListHtml(view, {}) + '</section>';

    if (view.history.length) {
      html += '<section class="cartao placar-cartao"><h2>Placar por rodada</h2><div class="tabela-wrap">' +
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

    html += '<button class="botao fantasma" data-action="regras">Como jogar</button>' +
      '<p class="versao">Sea Salt &amp; Paper celulares · versão 14</p>';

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
    return '<section class="cartao destaque resultado-cartao"><h2>' + title + '</h2>' +
      '<p class="legenda">' + reason + '</p>' + entries + controls + '</section>';
  }

  /* O que a carta faz / vale, numa linha curta (carta ampliada). */
  function cardActionText(id) {
    switch (cardType(id)) {
      case 'caranguejo':
        return 'Caranguejo — dupla: pegue qualquer carta de um descarte.';
      case 'barco':
        return 'Barco — dupla: jogue outra vez.';
      case 'peixe':
        return 'Peixe — dupla: compre 1 carta do baralho.';
      case 'tubarao':
        return 'Tubarão — com um nadador: roube uma carta da mão de outro jogador.';
      case 'nadador':
        return 'Nadador — com um tubarão: roube uma carta da mão de outro jogador.';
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
    openModal('<div class="carta-ampliada">' +
      '<button class="carta-ampliada-x" data-action="fechar-modal" ' +
      'aria-label="Fechar">×</button>' +
      cardImg(cardId, 'ampliada-carta') +
      '<p class="carta-ampliada-nome">' + esc(cardLabel(cardId)) + '</p>' +
      '<p class="carta-ampliada-acao">' + esc(cardActionText(cardId)) + '</p>' +
      '<button class="botao secundario" data-action="fechar-modal">Fechar</button>' +
      '</div>');
  }

  /* Segurar numa pilha: carta ampliada na frente da tela, com nome e ação;
     as demais cartas da pilha ficam em fileira tocável para ampliar cada
     uma. No efeito caranguejo, "Pegar esta carta" escolhe a ampliada. */
  function openPileZoom(pile, cardId) {
    var view = ui.view;
    if (!view) return;
    var cards = view.discards[pile];
    if (!cards.length) return;
    var shown = cards.indexOf(cardId) !== -1 ? cardId : cards[cards.length - 1];
    var crabPicking = view.currentId === view.youId && view.pendingEffect &&
      view.pendingEffect.kind === 'crab' && view.phase === 'playing';
    var fileira = cards.slice().reverse().map(function (id, idx) {
      return '<button class="carta-botao pilha-fileira-carta' +
        (id === shown ? ' selecionada' : '') +
        '" data-action="ampliar-carta-pilha" data-pile="' + pile +
        '" data-id="' + id + '" aria-label="' + esc(cardLabel(id)) +
        (idx === 0 ? ' (topo)' : '') + '">' +
        cardImg(id, 'mini-carta') + '</button>';
    }).join('');
    openModal('<div class="carta-ampliada">' +
      '<button class="carta-ampliada-x" data-action="fechar-modal" ' +
      'aria-label="Fechar">×</button>' +
      cardImg(shown, 'ampliada-carta') +
      '<p class="carta-ampliada-nome">' + esc(cardLabel(shown)) + '</p>' +
      '<p class="carta-ampliada-acao">' + esc(cardActionText(shown)) + '</p>' +
      (crabPicking
        ? '<button class="botao grande" data-action="pegar-crab" data-pile="' +
          pile + '" data-id="' + shown + '">Pegar esta carta</button>'
        : '') +
      (cards.length > 1
        ? '<p class="legenda pilha-fileira-titulo">Pilha ' + (pile + 1) + ' · ' +
          cards.length + ' cartas — toque numa carta para ampliar:</p>' +
          '<div class="pilha-fileira">' + fileira + '</div>'
        : '') +
      '<button class="botao secundario" data-action="fechar-modal">Fechar</button>' +
      '</div>');
  }

  function openRules() {
    openModal('<h2>Como jogar</h2><div class="regras">' +
      '<p><strong>Objetivo:</strong> ser o primeiro a atingir a meta (40 pontos com 2 ' +
      'jogadores, 35 com 3, 30 com 4) ao fim de uma rodada. Juntar as <strong>4 ' +
      'sereias</strong> vence a partida na hora.</p>' +
      '<p><strong>Na mesa:</strong> sua mão fica sempre visível embaixo. Quando a ' +
      'borda da tela brilhar duas vezes, é a sua vez. Segure numa carta da ' +
      'pilha ou da sua mão para ver ela grande e o que a dupla dela faz.</p>' +
      '<p><strong>Na sua vez:</strong> arraste a carta de cima de um dos dois descartes ' +
      'para sua mão, ou toque no baralho para comprar 2: as duas cartas ficam em ' +
      'evidência na frente da mesa, toque na que fica com você e coloque a outra ' +
      'numa pilha, arrastando ou tocando na pilha (se uma pilha estiver vazia, o ' +
      'descarte vai para ela). Depois de colocada, ainda dá para trocar: antes de ' +
      'baixar dupla, toque na carta comprada ou na que foi para a pilha e as duas ' +
      'voltam para a frente para decidir de novo. Pegou do ' +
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
      '<p><strong>Entrar e sair:</strong> quem convida mantém esta página ' +
      'aberta e a tela acordada, e mostra o <strong>código da sala</strong> ' +
      '(5 letras e números), o QR Code ou o link — o mesmo convite vale para ' +
      'todos. Quem já está no site digita só o código. Se alguém cair, entra ' +
      'de novo pelo mesmo código ou convite e recupera mão e pontos. O botão ' +
      '<strong>Sair</strong> volta à tela inicial; se o anfitrião encerrar a ' +
      'sala, a partida termina para todos e ele já pode criar um jogo novo.</p>' +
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

  /* ---------- sair da sala / encerrar (anfitrião) ---------- */
  function limparHashConvite() {
    try {
      history.replaceState(null, '', location.pathname + location.search);
    } catch (e) { /* ok */ }
  }
  function voltarAoInicio() {
    cancelCodeLookup();
    stopRelay();
    ui.role = null; ui.view = null; ui.myId = null; ui.hostState = null;
    ui.pendingInvite = null; ui.disconnected = false;
    ui.selected = []; ui.keepChoice = null;
    limparHashConvite();
    closeModal();
    renderHome();
  }
  function confirmarSair() {
    if (ui.role === 'host') {
      openModal('<h2>Encerrar esta sala?</h2>' +
        '<p class="legenda">Encerrar esta sala? A partida atual termina ' +
        'para todos.</p>' +
        '<button class="botao alerta" data-action="confirmar-sair">' +
        'Encerrar sala</button>' +
        '<button class="botao fantasma" data-action="fechar-modal">' +
        'Continuar jogando</button>');
    } else {
      openModal('<h2>Sair da sala?</h2>' +
        '<p class="legenda">Você volta à tela inicial e pode entrar em ' +
        'outra sala ou criar a sua.</p>' +
        '<button class="botao alerta" data-action="confirmar-sair">Sair</button>' +
        '<button class="botao fantasma" data-action="fechar-modal">Ficar</button>');
    }
  }
  function sairDaSala() {
    if (ui.role !== 'host') {
      voltarAoInicio();
      toast('Você saiu da sala.');
      return;
    }
    /* anfitrião: avisa os convidados, limpa o código retido e a partida
       salva, e volta ao início podendo criar um jogo novo */
    var relay = ui.relay;
    if (relay && ui.hostState) {
      ui.hostState.players.forEach(function (pl) {
        if (!pl.isHost && pl.guestToken) {
          relaySend(pl.guestToken, { type: 'roomClosed' });
        }
      });
    }
    clearRoomCode(relay);
    try {
      localStorage.removeItem('ssp-partida-anfitriao');
      localStorage.removeItem('ssp-sala-anfitriao');
    } catch (e) { /* ok */ }
    openModal('<h2>Encerrando a sala…</h2>' +
      '<p class="legenda">Um instante.</p>');
    /* dá tempo de o aviso sair antes de desconectar */
    setTimeout(function () {
      voltarAoInicio();
      toast('Sala encerrada. Pode criar um jogo novo.');
    }, relay && relay.mqtt && relay.mqtt.connected ? 700 : 50);
  }

  /* ---------- eventos ---------- */
  document.addEventListener('click', function (ev) {
    if (ev.target.closest && ev.target.closest('#status-bolinha')) {
      var st = statusConexaoAtual();
      if (st) toast(st.texto, 1500);
      return;
    }
    if (ev.target === $modal) { closeModal(); return; }
    if (Date.now() < ui.suppressClickUntil) return;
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
        if (input) { input.value = el.getAttribute('data-nome'); saveName(); }
        break;
      }
      case 'criar-sala': {
        var name = saveName();
        if (!name) { toast('Escreva seu nome primeiro.'); break; }
        stopRelay();
        ui.role = 'host';
        ui.hostState = createGame(name);
        ui.myId = 'p1';
        ui.view = viewFor(ui.hostState, ui.myId);
        startHostRelay(randomBytes(16), 0);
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
      case 'sair': confirmarSair(); break;
      case 'confirmar-sair': sairDaSala(); break;
      case 'entrar-com-codigo': {
        var wrap = el.closest ? el.closest('.codigo-entrada') : null;
        var campo = wrap ? wrap.querySelector('.codigo-sala-input') : null;
        guestEnterByCode(campo ? campo.value : '');
        break;
      }
      case 'cancelar-busca-codigo':
        cancelCodeLookup();
        closeModal();
        break;
      case 'tentar-servidor-de-novo':
        if (ui.relay && ui.relay.secret) startHostRelay(ui.relay.secret, 0);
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
        saved.players.forEach(function (p) { p.connected = p.isHost; });
        ui.view = viewFor(saved, ui.myId);
        if (metaSalva && metaSalva.secret) {
          startHostRelay(b64urlToBytes(metaSalva.secret),
            metaSalva.brokerIndex || 0);
          toast('Partida restaurada. Os jogadores entram de novo pelo mesmo código ou convite.');
        } else {
          /* partida antiga sem convite guardado: gera um convite novo */
          startHostRelay(randomBytes(16), 0);
          toast('Partida restaurada. Mostre o novo convite aos jogadores.');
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
        voltarAoInicio();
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
      case 'cancelar-entrada': closeModal(); break;
      case 'reconectar': openInviteModal(); break;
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
      case 'guest-ler-convite':
        openScanner(function (code) { guestAcceptInvite(code); },
          function () { renderGuestJoinStep(); });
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
