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
  /* v150/item 169: Bônus extra (opção ao criar a sala, estilo
     Mario Party). Com a opção ligada, o jogo conta escondido os
     14 critérios abaixo durante a partida inteira; no fim, depois
     da revelação de sempre e antes do pódio, dois critérios são
     sorteados e quem ganhou cada um soma +1 (empate: todos os
     empatados somam). Sem a opção, nada muda. Os contadores e o
     sorteio moram no estado replicado e nascem das mesmas ações
     em todos os aparelhos — PROTO continua 25. */
  var BONUS_EXTRA_CRITERIOS = [
    { id: 'sereias', movimento: 'sereia',
      frase: 'Quem comprou mais sereia', unidade: 'sereia(s)' },
    { id: 'roubou', movimento: 'ladrao',
      frase: 'Quem roubou mais cartas', unidade: 'roubo(s)' },
    { id: 'foiRoubado', movimento: 'mao',
      frase: 'Quem foi mais roubado', unidade: 'vez(es) roubado' },
    { id: 'colecoes', movimento: 'colecoes',
      frase: 'Quem comprou mais coleções e multiplicadores',
      unidade: 'carta(s)' },
    { id: 'caranguejo', movimento: 'caranguejo',
      frase: 'Quem usou mais o caranguejo', unidade: 'vez(es)' },
    { id: 'barco', movimento: 'barco',
      frase: 'Quem usou mais o barco', unidade: 'vez(es)' },
    { id: 'peixe', movimento: 'peixe',
      frase: 'Quem usou mais o peixe', unidade: 'vez(es)' },
    { id: 'apostaGanha', movimento: 'relogio',
      frase: 'Quem mais pediu “mais uma vez de cada” e ganhou',
      unidade: 'aposta(s) ganha(s)' },
    { id: 'encerrou', movimento: 'encerrou',
      frase: 'Quem mais encerrou a rodada', unidade: 'rodada(s)' },
    { id: 'maiorRodada', movimento: 'maior',
      frase: 'Quem fez a maior pontuação numa rodada',
      unidade: 'pts numa rodada' },
    { id: 'ultimo', movimento: 'tartaruga',
      frase: 'Quem ficou mais vezes em último numa rodada',
      unidade: 'vez(es)' },
    { id: 'baralho', movimento: 'baralho',
      frase: 'Quem comprou mais cartas do baralho',
      unidade: 'compra(s)' },
    { id: 'descarte', movimento: 'descarte',
      frase: 'Quem pegou mais cartas do descarte',
      unidade: 'carta(s)' },
    { id: 'duplas', movimento: 'duplas',
      frase: 'Quem desceu mais duplas na mesa', unidade: 'dupla(s)' }
  ];
  function bonusCriterio(id) {
    for (var i = 0; i < BONUS_EXTRA_CRITERIOS.length; i++) {
      if (BONUS_EXTRA_CRITERIOS[i].id === id) {
        return BONUS_EXTRA_CRITERIOS[i];
      }
    }
    return null;
  }
  /* cartas que contam para "coleções e multiplicadores": as de
     coleção (concha, polvo, pinguim, marinheiro) e os
     multiplicadores deles (farol, cardume, colônia, capitão) */
  var BONUS_COLECAO_TIPOS = ['concha', 'polvo', 'pinguim', 'marinheiro',
    'farol', 'cardume', 'colonia-pinguins', 'capitao'];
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
  function createGame(creatorName, seed, creatorId, creatorColor,
      bonusExtra) {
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
      recentPublicActions: null, // última ação já fechada, a que os outros veem na faixinha
      winnerId: null, tie: false,
      /* v150/item 169: opção da sala e contadores escondidos do
         bônus extra (só contam com a opção ligada) */
      bonusExtra: !!bonusExtra, bonusStats: {}, bonusResult: null,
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
     sai da faixinha em vez de ficar ao lado do novo.
     v148/item 167: enquanto a jogada não fecha (contagem de 3s, espera
     de decisão/dupla, efeito pendente), só quem jogou vê a própria ação
     na faixinha; os outros continuam vendo a última ação já fechada
     (recentPublicActions) — nada da jogada em andamento vaza, nem texto
     nem miniatura, e desfazer/trocar nunca aparece para eles. Ao fechar
     (contagem zera/finaliza, declarar, vez nova dos barcos, fim de
     rodada/partida), publishRecent torna a ação a visível para todos.
     Linha curta: nunca revela carta comprada/roubada.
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
  /* A jogada fechou: a ação mais recente passa a ser a que todos veem
     na faixinha (cópia, para a próxima ação não mexer nela). */
  function publishRecent(state) {
    var ra = state.recentActions;
    if (!ra) return;
    state.recentPublicActions = {
      playerId: ra.playerId,
      lines: (ra.lines || []).slice(),
      cards: (ra.cards || []).map(function (c) {
        return Array.isArray(c) ? c.slice() : c;
      })
    };
  }
  /* Descarte ainda não finalizado (v96, item 111; v146, item 165 —
     reverte o escondido-para-todos da v114): quem comprou 2 e
     descartou 1 já pôs a carta na pilha no estado e a vê na pilha
     na hora; para os OUTROS ela só aparece quando a jogada termina
     (contagem de 3s zera, Finalizar, declarar, barco = vez nova).
     A janela é o próprio lastDraw da compra: ele vive até o fim da
     vez; baixar dupla/efeito o "sela" (sealed: não dá mais para
     trocar a escolha, mas o descarte segue escondido dos outros
     até finalizar). */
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
     finaliza a jogada: o descarte continua escondido dos outros. */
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

  /* --- contadores escondidos do bônus extra (v150/item 169) ---
     Só contam com a opção ligada; nascem das ações replicadas,
     então são iguais em todos os aparelhos sem mudar o PROTO.
     "Comprou" = a carta entrou para ele (ficou com a comprada,
     pegou do descarte, caranguejo, peixe ou roubou); desfazer/
     trocar a escolha desconta, para valer a escolha final. */
  function bonusStatsDe(state, playerId) {
    if (!state.bonusStats || typeof state.bonusStats !== 'object') {
      state.bonusStats = {};
    }
    if (!state.bonusStats[playerId]) {
      var zerado = {};
      BONUS_EXTRA_CRITERIOS.forEach(function (c) { zerado[c.id] = 0; });
      state.bonusStats[playerId] = zerado;
    }
    return state.bonusStats[playerId];
  }
  function bonusConta(state, playerId, criterio, delta) {
    if (!state.bonusExtra) return;
    var st = bonusStatsDe(state, playerId);
    st[criterio] = Math.max(0, (st[criterio] || 0) + (delta || 1));
  }
  function bonusContaCarta(state, playerId, cardId, delta) {
    if (!state.bonusExtra) return;
    var tipo = cardType(cardId);
    if (tipo === 'sereia') bonusConta(state, playerId, 'sereias', delta);
    if (BONUS_COLECAO_TIPOS.indexOf(tipo) !== -1) {
      bonusConta(state, playerId, 'colecoes', delta);
    }
  }
  function bonusZeraStats(state) {
    state.bonusStats = {};
    state.bonusResult = null;
    if (state.bonusExtra) {
      state.players.forEach(function (p) { bonusStatsDe(state, p.id); });
    }
  }
  /* Fim da partida com bônus extra: sorteia DOIS critérios dos 14
     (rand do estado replicado: mesmo sorteio em todos os
     aparelhos) — critério zerado pra todo mundo fica fora do
     sorteio (v154/item 173, decisão de Alexandre: troca por
     outro); quem tem o maior contador de cada um soma +1 no
     total (empate acima de zero: todos os empatados), e o vencedor é
     recalculado pelo total já com bônus — a coroa pode trocar.
     Pelas 4 sereias quem juntou continua o vencedor (vence na
     hora); os bônus só somam pontos. O resultado fica guardado
     no estado (bonusResult) para a cena final e para quem
     reconectar já encerrado; preWinnerId/preTie guardam quem
     liderava ANTES dos bônus, para a revelação de sempre não
     mudar nada. */
  function finalizarBonusExtra(state, motivo) {
    if (!state.bonusExtra || state.bonusResult) return;
    var preWinnerId = state.winnerId, preTie = state.tie;
    var ordem = BONUS_EXTRA_CRITERIOS.map(function (c) { return c.id; })
      .filter(function (id) {
        return state.players.some(function (p) {
          return (bonusStatsDe(state, p.id)[id] || 0) > 0;
        });
      });
    shuffle(state, ordem);
    var sorteados = ordem.slice(0, 2).map(function (id) {
      var contagens = {}, maior = 0;
      state.players.forEach(function (p) {
        var n = bonusStatsDe(state, p.id)[id] || 0;
        contagens[p.id] = n;
        if (n > maior) maior = n;
      });
      var ganhadores = state.players.filter(function (p) {
        return contagens[p.id] === maior;
      }).map(function (p) { return p.id; });
      ganhadores.forEach(function (pid) {
        findPlayer(state, pid).total += 1;
      });
      return { id: id, contagens: contagens, ganhadores: ganhadores };
    });
    var pontos = {};
    state.players.forEach(function (p) { pontos[p.id] = 0; });
    sorteados.forEach(function (srt) {
      srt.ganhadores.forEach(function (pid) { pontos[pid] += 1; });
    });
    state.bonusResult = {
      motivo: motivo, sorteados: sorteados, pontos: pontos,
      preWinnerId: preWinnerId, preTie: preTie
    };
    if (motivo !== 'sereias') {
      var vencedor = vencedorPorPlacar(state);
      state.tie = vencedor.tie;
      state.winnerId = state.tie ? null : vencedor.best.id;
    }
    if (!sorteados.length) {
      log(state, 'Bônus extra: nenhum critério pontuou, sem bônus.');
      return;
    }
    log(state, 'Bônus extra: ' + sorteados.map(function (srt) {
      return bonusCriterio(srt.id).frase.toLowerCase() + ' — ' +
        srt.ganhadores.map(function (pid) {
          return findPlayer(state, pid).name;
        }).join(', ') + ' +1';
    }).join('; ') + '.');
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
    state.recentPublicActions = null;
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
    /* contadores do bônus extra que nascem do fim da rodada:
       maior pontuação numa rodada só e quem ficou em último nela
       (menor ganho da rodada; baralho acabado ninguém pontua e
       não conta, empate de todos também não) */
    if (state.bonusExtra) {
      var ganhos = state.players.map(function (p) {
        return gainedById[p.id] || 0;
      });
      var menorGanho = Math.min.apply(null, ganhos);
      var maiorGanho = Math.max.apply(null, ganhos);
      state.players.forEach(function (p) {
        var st = bonusStatsDe(state, p.id);
        var ganho = gainedById[p.id] || 0;
        if (ganho > (st.maiorRodada || 0)) st.maiorRodada = ganho;
        if (reason !== 'baralho-acabou' && menorGanho < maiorGanho &&
            ganho === menorGanho) {
          st.ultimo = (st.ultimo || 0) + 1;
        }
      });
    }
    state.players.forEach(function (p) { p.total += gainedById[p.id] || 0; });
    var entries = revealEntries(state, gainedById, extraById);
    var betWon = extraById && extraById._betWon != null ? extraById._betWon : null;
    var bettorId = state.ultimaChance ? state.ultimaChance.bettorId : null;
    /* v149/item 168: quem encerrou a rodada fica declarado no
       resumo dela (tela de fim de rodada e revisão no placar).
       Baralho acabado não tem encerrador: só o motivo. */
    var enderId = reason === 'stop' ? state.lastEnderId
      : reason === 'ultima-chance' ? bettorId : null;
    /* o resumo completo fica guardado na rodada, para rever depois no
       placar por rodada do jeito que foi mostrado ao fim dela */
    state.history.push({
      round: state.round, reason: reason, betWon: betWon, bettorId: bettorId,
      enderId: enderId,
      scores: state.players.map(function (p) {
        return { playerId: p.id, name: p.name, gained: gainedById[p.id] || 0, total: p.total };
      }),
      entries: entries
    });
    state.roundResult = {
      reason: reason,
      entries: entries,
      betWon: betWon,
      bettorId: bettorId,
      enderId: enderId
    };
    state.ultimaChance = null;
    state.pendingEffect = null;
    state.pendingDraw = [];
    state.lastDraw = null;
    publishRecent(state); // rodada fechou: a ação aparece p/ todos
    var reached = state.players.some(function (p) { return p.total >= state.target; });
    if (reached) {
      var vencedor = vencedorPorPlacar(state);
      state.phase = 'matchEnd';
      state.tie = vencedor.tie;
      state.winnerId = state.tie ? null : vencedor.best.id;
      finalizarBonusExtra(state, 'meta');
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
      betWon: null, bettorId: null, enderId: null
    };
    recent(state, player, 'juntou as 4 sereias e venceu!');
    publishRecent(state);
    finalizarBonusExtra(state, 'sereias');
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
    if (!exceeded) bonusConta(state, bettor.id, 'apostaGanha');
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
      publishRecent(state);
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
      publishRecent(state);
      state.current = playerIndex(state, state.ultimaChance.remaining[0]);
      startTurn(state);
      return;
    }
    publishRecent(state);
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
      if (state.bonusExtra) bonusStatsDe(state, np.id);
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
        bonusZeraStats(state);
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
        finalizarBonusExtra(state, 'encerrada');
        recent(state, player, 'encerrou a partida no placar');
        publishRecent(state);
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
        state.recentPublicActions = null;
        state.winnerId = null; state.tie = false; state.phase = 'lobby';
        bonusZeraStats(state);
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
        bonusConta(state, playerId, 'descarte');
        bonusContaCarta(state, playerId, cardId);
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
        bonusConta(state, playerId, 'baralho');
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
        bonusContaCarta(state, playerId, cardId);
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
        bonusContaCarta(state, playerId, rd.keptId, -1);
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
        bonusConta(state, playerId, 'descarte', -1);
        bonusContaCarta(state, playerId, ld.cardId, -1);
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
        sealLastDraw(state); // v96/v146: descarte escondido dos outros até finalizar
        clearLastJoinedIf(player, cards); // baixada não fica marcada
        cards.forEach(function (id) {
          player.hand.splice(player.hand.indexOf(id), 1);
          player.table.push(id);
        });
        bonusConta(state, playerId, 'duplas');
        if (kind === 'caranguejo' || kind === 'barco' || kind === 'peixe') {
          bonusConta(state, playerId, kind);
        }
        if (kind === 'barco') {
          /* efeito imediato: apertou Usar/baixou a dupla, a nova vez
             começa na hora.
             É uma vez completa (comprar, baixar duplas, declarar com
             7+), e na ÚLTIMA CHANCE a lista de últimas vezes não muda:
             ele só sai dela quando finalizar essa vez extra. */
          recent(state, player, 'baixou dupla de barcos e joga de novo',
            cards.slice());
          publishRecent(state); // vez nova: a jogada anterior fechou
          log(state, player.name + ' baixou dupla de barcos e joga de novo.');
          startTurn(state);
        } else if (kind === 'peixe') {
          if (state.deck.length > 0) {
            shuffle(state, state.deck); // idem: sorteio no momento da compra
            var cartaPeixe = state.deck.pop();
            player.hand.push(cartaPeixe);
            markLastJoined(player, cartaPeixe);
            bonusContaCarta(state, playerId, cartaPeixe);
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
        bonusContaCarta(state, playerId, cardId);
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
        bonusConta(state, playerId, 'roubou');
        bonusConta(state, vitima.id, 'foiRoubado');
        bonusContaCarta(state, playerId, cardId);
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
          bonusConta(state, playerId, 'encerrou');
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
          publishRecent(state);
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
    /* v148/item 167: quem jogou vê a própria ação na hora; quem não é
       o ator continua vendo a última ação já fechada até a jogada
       fechar. Estado antigo sem o campo (não sanitizado) cai no
       comportamento anterior; salva/snapshot passa por sanitizeState,
       que cria o campo sem vazar jogada em andamento. */
    var atual = state.recentActions;
    var publica = ('recentPublicActions' in state)
      ? state.recentPublicActions : atual;
    var ra = (atual && atual.playerId === viewerId) ? atual : publica;
    if (!ra || !Array.isArray(ra.lines) || !ra.lines.length) return null;
    var i = ra.lines.length - 1;
    var card = Array.isArray(ra.cards) ? ra.cards[i] : null;
    /* salva antiga guardava a carta pega com caranguejos na faixinha;
       ela é escondida e não aparece para ninguém */
    if (/^pegou uma carta do descarte/.test(ra.lines[i])) card = null;
    /* v96/v146: descarte ainda não finalizado só aparece na
       faixinha de quem descartou; para os outros, sem miniatura
       (desde a v148 eles nem veem a linha: veem a ação anterior).
       Ao finalizar, a mesma entrada passa a mostrar a carta. */
    var pend = pendingDiscard(state);
    if (pend && card === pend.discardedId && viewerId !== pend.playerId) {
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
      /* sem histórico, a rodada final da revelação mostra os
         totais de ANTES dos bônus (os +1 entram nas cenas deles) */
      var pontosBonus = (view && view.bonusResult &&
        view.bonusResult.pontos) || {};
      rodadas.push({
        numero: (view && view.round) ||
          (rodadas.length ? rodadas[rodadas.length - 1].numero + 1 : 1),
        scores: players.map(function (p) {
          return { playerId: p.id,
            total: (p.total || 0) - (pontosBonus[p.id] || 0) };
        })
      });
    }
    /* v150/item 169: com bônus extra, a revelação de sempre usa
       a classificação de ANTES dos bônus (preWinnerId/preTie e os
       acumulados do histórico, que são pré-bônus) — ela não muda
       nada. A classificação final (posicaoFinal/slotFinal, com os
       +1 já nos totais) é a do pódio, depois das cenas de bônus. */
    var bonus = (view && view.bonusResult &&
      Array.isArray(view.bonusResult.sorteados) &&
      view.bonusResult.sorteados.length) ? view.bonusResult : null;
    var rowsFinal = podioPartida(view);
    var rows = bonus ? podioPartida({
      players: players.map(function (p) {
        var hist = history.length
          ? (history[history.length - 1].scores || []).filter(function (x) {
              return x.playerId === p.id;
            })[0] : null;
        var pre = hist && typeof hist.total === 'number'
          ? hist.total
          : (p.total || 0) - ((bonus.pontos || {})[p.id] || 0);
        return { id: p.id, name: p.name, color: p.color, total: pre };
      }),
      history: history,
      winnerId: bonus.preWinnerId || null,
      tie: !!bonus.preTie
    }) : rowsFinal;
    var porId = {}, porIdFinal = {};
    rows.forEach(function (r) { porId[r.id] = r; });
    rowsFinal.forEach(function (r) { porIdFinal[r.id] = r; });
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
      var rowFinal = porIdFinal[p.id] || row;
      return { id: p.id, name: p.name, color: p.color,
        acumulados: acumulados, total: acumulados[acumulados.length - 1],
        totalFinal: p.total || 0,
        posicao: row.posicao || null, slot: row.slot || 'linha',
        posicaoFinal: rowFinal.posicao || row.posicao || null,
        slotFinal: rowFinal.slot || row.slot || 'linha' };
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
    var campeoesFinal = jogadores.filter(function (j) {
      return j.posicaoFinal === 1;
    });
    var quartoFinal = jogadores.filter(function (j) {
      return jogadores.length === 4 && j.posicaoFinal === 4;
    })[0] || null;
    return {
      jogadores: jogadores,
      numerosRodadas: rodadas.map(function (r) { return r.numero; }),
      totalRodadas: rodadas.length,
      lideres: lideres,
      campeoes: campeoes.map(function (j) { return j.id; }),
      campeoesFinal: campeoesFinal.map(function (j) { return j.id; }),
      quartoId: quarto ? quarto.id : null,
      quartoFinalId: quartoFinal ? quartoFinal.id : null,
      bonus: bonus,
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
    /* v96/v146: quem descartou vê a carta na pilha na hora; para os
       outros, a pilha continua como estava até a jogada terminar
       (topo anterior, ou vazia se estava vazia, com a contagem
       correspondente) — vale para topo, contagem, toque longo e
       painel do caranguejo, que leem desta visão */
    var pendDesc = pendingDiscard(state);
    var discardsView = [state.discards[0].slice(), state.discards[1].slice()];
    if (pendDesc && playerId !== pendDesc.playerId) {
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
      /* salva antiga sem enderId (antes da v149): no fim da rodada
         atual, quem encerrou ainda está em lastEnderId/bettorId */
      roundResult: (state.phase === 'roundEnd' || state.phase === 'matchEnd')
        ? (state.roundResult && !state.roundResult.enderId &&
            (state.roundResult.reason === 'stop' ||
             state.roundResult.reason === 'ultima-chance')
            ? Object.assign({}, state.roundResult, {
                enderId: state.roundResult.bettorId || state.lastEnderId
              })
            : state.roundResult)
        : null,
      winnerId: state.winnerId,
      tie: state.tie,
      /* v150/item 169: a opção aparece na sala/convite; os
         contadores ficam escondidos até o fim — só o resultado
         sorteado (bonusResult) vai para a tela, no matchEnd */
      bonusExtra: !!state.bonusExtra,
      bonusResult: state.phase === 'matchEnd'
        ? (state.bonusResult || null) : null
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
  var VERSAO_ATUAL = 161;
  var PROTO = 25; // 25: ação reorderHand (reordenar a própria mão, replicada p/ valer no roubo por posição); 24: descartar não passa a vez dentro da ação (contagem de 3s p/ desfazer na tela dele; endTurn só ao zerar)
  function cloneJson(o) { return JSON.parse(JSON.stringify(o)); }
  function sanitizeState(state) {
    var copy = cloneJson(state);
    if (typeof copy.seq !== 'number') copy.seq = 0;
    if (!Array.isArray(copy.history)) copy.history = [];
    /* salva/snapshot antigo pode ter ações acumuladas na faixinha:
       fica só a última, com a carta pública dela (se houver) */
    var normalizarRecente = function (ra) {
      if (!ra || !Array.isArray(ra.lines) || !ra.lines.length) return null;
      var ultima = ra.lines.length - 1;
      var cartaUltima = Array.isArray(ra.cards) ? ra.cards[ultima] : null;
      if (/^pegou uma carta do descarte/.test(ra.lines[ultima])) {
        cartaUltima = null;
      }
      ra.lines = [ra.lines[ultima]];
      ra.cards = [cartaUltima == null ? null : cartaUltima];
      return ra;
    };
    var tinhaPublica = Object.prototype.hasOwnProperty.call(
      copy, 'recentPublicActions');
    copy.recentActions = normalizarRecente(copy.recentActions);
    copy.recentPublicActions = normalizarRecente(copy.recentPublicActions);
    if (!tinhaPublica && copy.recentActions && !copy.pendingEffect &&
        (copy.phase !== 'playing' || !copy.players[copy.current] ||
         copy.recentActions.playerId !== copy.players[copy.current].id)) {
      /* salva anterior à v148 com a jogada já fechada (rodada/partida
         encerrada ou vez já passada): a ação dela é a pública. No meio
         de uma jogada, fica null — os outros não veem nada dela até
         fechar, em vez de vazar a ação em andamento. */
      copy.recentPublicActions = cloneJson(copy.recentActions);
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
    /* v150/item 169: salva/snapshot antigo sem bônus extra nasce
       desligado; contadores e resultado só valem bem formados */
    copy.bonusExtra = !!copy.bonusExtra;
    if (!copy.bonusStats || typeof copy.bonusStats !== 'object' ||
        Array.isArray(copy.bonusStats)) {
      copy.bonusStats = {};
    }
    Object.keys(copy.bonusStats).forEach(function (pid) {
      var st = copy.bonusStats[pid];
      if (!st || typeof st !== 'object') {
        delete copy.bonusStats[pid];
        return;
      }
      BONUS_EXTRA_CRITERIOS.forEach(function (c) {
        if (typeof st[c.id] !== 'number' || st[c.id] < 0) st[c.id] = 0;
      });
    });
    if (!copy.bonusResult || !Array.isArray(copy.bonusResult.sorteados) ||
        copy.bonusResult.sorteados.some(function (srt) {
          return !srt || !bonusCriterio(srt.id) ||
            !Array.isArray(srt.ganhadores) || !srt.contagens;
        })) {
      copy.bonusResult = null;
    }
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

  /* v155/item 174: celular é tela em pé; iPad/tablet pode deitar.
     Menor lado da tela < 600px = celular (iPad mini tem 744);
     iPad que se apresenta como computador também conta tablet;
     sem toque e tela grande (computador) nunca é celular.
     Mesma regra do Pipoca. Pura, testável fora do navegador. */
  function aparelhoCelular(menorLadoTela, temToque, agente) {
    var menor = Number(menorLadoTela) || 0;
    if (menor >= 600) return false;
    var ua = String(agente || '');
    if (/iPad|Tablet/i.test(ua)) return false;
    if (/Android/i.test(ua) && !/Mobile/i.test(ua)) return false;
    if (/iPhone|iPod/i.test(ua)) return true;
    return !!temToque && menor > 0;
  }
  /* v161: celular deitado pela orientação REAL do aparelho,
     não pela proporção da área visível, igual ao Pipoca v75.
     No Android, abrir o teclado encolhe a altura visível para
     menos que a largura e a conta largura>altura fingia
     paisagem, mostrando "Vire o celular de volta" ao digitar
     nome/código. screen.orientation.type não muda com o
     teclado: manda nele quando existe; sem ele, campo focado
     (teclado aberto) nunca conta como deitado. */
  function celularDeitado(largura, altura, tipoOrientacao, digitando) {
    var tipo = String(tipoOrientacao || '');
    if (tipo.indexOf('landscape') === 0) return true;
    if (tipo.indexOf('portrait') === 0) return false;
    if (digitando) return false;
    return Number(largura) > Number(altura);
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
    BONUS_EXTRA_CRITERIOS: BONUS_EXTRA_CRITERIOS,
    bonusCriterio: bonusCriterio,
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
    aparelhoCelular: aparelhoCelular, celularDeitado: celularDeitado,
    VERSAO_ATUAL: VERSAO_ATUAL,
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

  /* v155/item 174: no CELULAR o jogo é só em pé (retrato), igual
     ao Pipoca; paisagem só no iPad/tablet. Onde o navegador
     deixa, trava em retrato (screen.orientation.lock, Android
     instalado/tela cheia); no Safari do iPhone não há trava numa
     página, então deitar o celular mostra o aviso em tela cheia
     da prévia aprovada ("Vire o celular de volta") bloqueando o
     jogo até voltar pro retrato — atrás, a coluna fica contida.
     Tablet não entra em nada disso: deitado continua jogando.
     Só interface: nada replicado, contagem/vez seguem correndo. */
  var $avisoRetrato = document.getElementById('aviso-retrato');
  /* v159/item 178: tela fixa em todas as telas, igual ao Pipoca
     v70 — a página ocupa exatamente a área visível do aparelho
     (visualViewport; 100dvh é o reserva no CSS) e nunca rola nem
     quica ao arrastar pra cima/baixo, na inicial, no convite, na
     sala ou na mesa. Só rolam por dentro os painéis/listas
     intencionais, com overscroll contido. Redimensionar (barra do
     Safari, girar, teclado abrindo) só regrava a altura visível e
     o aviso de retrato: NÃO redesenha a tela, então o campo de
     nome/código focado nunca é substituído e o teclado não fecha
     ao focar (bug já corrigido no Nanatoridori v28). */
  function medidaTelaAtual() {
    var vv = window.visualViewport;
    return {
      largura: vv ? vv.width : window.innerWidth,
      altura: vv ? vv.height : window.innerHeight
    };
  }
  function ehCelularAtual() {
    var tela = window.screen || {};
    var larguraTela = tela.width || window.innerWidth;
    var alturaTela = tela.height || window.innerHeight;
    var temToque = (navigator.maxTouchPoints || 0) > 0 ||
      (window.matchMedia &&
        window.matchMedia('(pointer: coarse)').matches);
    return aparelhoCelular(Math.min(larguraTela, alturaTela),
      temToque, navigator.userAgent);
  }
  function tentarTravarRetratoCelular() {
    if (!ehCelularAtual()) return;
    var orientacao = window.screen && window.screen.orientation;
    if (!orientacao || typeof orientacao.lock !== 'function') return;
    try {
      var resultado = orientacao.lock('portrait');
      if (resultado && resultado.catch) {
        resultado.catch(function () { /* sem trava aqui: aviso cobre */ });
      }
    } catch (e) { /* idem */ }
  }
  var celularDeitadoAnterior = false;
  function atualizarAvisoRetrato(medida) {
    var focado = document.activeElement;
    var digitando = !!(focado && focado.matches &&
      focado.matches('input, textarea')) ||
      document.body.classList.contains('teclado-aberto');
    var tipoOrientacao = window.screen && window.screen.orientation &&
      window.screen.orientation.type;
    var deitado = ehCelularAtual() && celularDeitado(
      medida.largura, medida.altura, tipoOrientacao, digitando);
    document.body.classList.toggle('celular-paisagem', deitado);
    if ($avisoRetrato) {
      $avisoRetrato.classList.toggle('oculta', !deitado);
      $avisoRetrato.setAttribute('aria-hidden',
        deitado ? 'false' : 'true');
    }
    if (deitado && !celularDeitadoAnterior) {
      tentarTravarRetratoCelular();
    }
    celularDeitadoAnterior = deitado;
    return deitado;
  }
  function ajustarTelaVisivel() {
    var medida = medidaTelaAtual();
    document.documentElement.style.setProperty(
      '--altura-visivel', medida.altura + 'px');
    document.documentElement.style.setProperty(
      '--largura-visivel', medida.largura + 'px');
    atualizarAvisoRetrato(medida);
    return medida;
  }
  function conferirTelaVisivel() {
    ajustarTelaVisivel();
    /* nenhuma tela guarda scroll da página; só painéis rolam.
       Com o teclado aberto não zera: o navegador pode estar
       segurando o campo focado na área visível. */
    var focado = document.activeElement;
    if (focado && focado.matches &&
        focado.matches('input, textarea')) return;
    if (window.scrollX || window.scrollY) window.scrollTo(0, 0);
    if (document.documentElement.scrollTop) {
      document.documentElement.scrollTop = 0;
    }
    if (document.body && document.body.scrollTop) {
      document.body.scrollTop = 0;
    }
  }
  /* girar/redimensionar dispara antes de o Safari assentar as
     medidas novas: reconfere no quadro seguinte e depois */
  var ajusteTelaTimers = [];
  var ajusteTelaRaf = 0;
  function agendarConferenciaTela() {
    ajustarTelaVisivel();
    ajusteTelaTimers.forEach(clearTimeout);
    ajusteTelaTimers = [];
    if (ajusteTelaRaf) cancelAnimationFrame(ajusteTelaRaf);
    if (window.requestAnimationFrame) {
      ajusteTelaRaf = requestAnimationFrame(function () {
        ajusteTelaRaf = 0;
        conferirTelaVisivel();
      });
    }
    [60, 180, 400, 800].forEach(function (ms) {
      ajusteTelaTimers.push(setTimeout(conferirTelaVisivel, ms));
    });
  }
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize',
      agendarConferenciaTela);
    window.visualViewport.addEventListener('scroll',
      ajustarTelaVisivel);
  }
  window.addEventListener('orientationchange',
    agendarConferenciaTela);
  window.addEventListener('resize', agendarConferenciaTela);
  if (window.screen && window.screen.orientation &&
      window.screen.orientation.addEventListener) {
    window.screen.orientation.addEventListener('change',
      agendarConferenciaTela);
  }
  if (window.matchMedia) {
    var retratoMq = window.matchMedia('(orientation: portrait)');
    if (retratoMq.addEventListener) {
      retratoMq.addEventListener('change', agendarConferenciaTela);
    } else if (retratoMq.addListener) {
      retratoMq.addListener(agendarConferenciaTela);
    }
  }
  ajustarTelaVisivel();
  tentarTravarRetratoCelular();
  document.addEventListener('pointerdown',
    tentarTravarRetratoCelular, { passive: true });
  document.addEventListener('fullscreenchange',
    tentarTravarRetratoCelular);
  /* v159: arrastar pra cima/baixo não move a tela em nenhum
     aparelho (sem rolagem nem quique da página). O gesto só passa
     onde a rolagem é intencional e ainda há conteúdo naquela
     direção: Como jogar/janelas (modal), placar, resultado,
     tubarão, lista de quem já entrou, chips do convite, janelinha
     dos jogadores, grade do caranguejo, balão de pontos, mão
     expandida e registro; de lado, tabela do placar e fileira da
     mão. Arrastar cartas/duplas/pilhas e subir/descer a mão usam
     pointer events e não são afetados. Campo de texto fica livre
     (cursor/seleção dentro dele). */
  var PAINEIS_ROLAVEIS_Y = '.modal, .modal-caixa, .placar-bloco, ' +
    '.resultado-cartao, .tubarao-cartao, .jogadores, .chips-entrou, ' +
    '.jogadores-popup, .crab-grade, .pontos-balao, .registro, ' +
    '.mao-fixa.expandida .mao-rolavel';
  var PAINEIS_ROLAVEIS_X = '.tabela-wrap, .mao-rolavel';
  function rolagemInternaPermitida(ev, deltaY, deltaX) {
    var alvo = ev.target;
    if (alvo && alvo.closest &&
        alvo.closest('input, textarea, select')) return true;
    if (deltaX && Math.abs(deltaX) > Math.abs(deltaY || 0)) {
      var elX = alvo && alvo.closest
        ? alvo.closest(PAINEIS_ROLAVEIS_X) : null;
      while (elX) {
        if (elX.scrollWidth > elX.clientWidth + 1) {
          if (deltaX > 0) return elX.scrollLeft > 0;
          return elX.scrollLeft + elX.clientWidth <
            elX.scrollWidth - 1;
        }
        elX = elX.parentElement && elX.parentElement.closest
          ? elX.parentElement.closest(PAINEIS_ROLAVEIS_X) : null;
      }
      return false;
    }
    var el = alvo && alvo.closest
      ? alvo.closest(PAINEIS_ROLAVEIS_Y) : null;
    while (el) {
      if (el.scrollHeight > el.clientHeight + 1) {
        if (deltaY > 0) return el.scrollTop > 0;
        if (deltaY < 0) {
          return el.scrollTop + el.clientHeight <
            el.scrollHeight - 1;
        }
        return false;
      }
      el = el.parentElement && el.parentElement.closest
        ? el.parentElement.closest(PAINEIS_ROLAVEIS_Y) : null;
    }
    return false;
  }
  var toqueRolagemX = null;
  var toqueRolagemY = null;
  document.addEventListener('touchstart', function (ev) {
    toqueRolagemX = ev.touches && ev.touches[0]
      ? ev.touches[0].clientX : null;
    toqueRolagemY = ev.touches && ev.touches[0]
      ? ev.touches[0].clientY : null;
  }, { passive: true });
  document.addEventListener('touchmove', function (ev) {
    if (!ev.touches || !ev.touches[0] ||
        toqueRolagemY == null) return;
    var deltaY = ev.touches[0].clientY - toqueRolagemY;
    var deltaX = toqueRolagemX == null
      ? 0 : ev.touches[0].clientX - toqueRolagemX;
    if (!rolagemInternaPermitida(ev, deltaY, deltaX)) {
      ev.preventDefault();
    }
  }, { passive: false });
  document.addEventListener('touchend', function () {
    toqueRolagemX = null;
    toqueRolagemY = null;
  }, { passive: true });
  document.addEventListener('touchcancel', function () {
    toqueRolagemX = null;
    toqueRolagemY = null;
  }, { passive: true });
  document.addEventListener('wheel', function (ev) {
    if (!rolagemInternaPermitida(ev, -ev.deltaY, -ev.deltaX)) {
      ev.preventDefault();
    }
  }, { passive: false });
  document.addEventListener('gesturestart', function (ev) {
    ev.preventDefault();
  }, { passive: false });
  /* teclado aberto encolhe a área visível: inicial/convite
     compactam (nome menor, cartas e atalhos escondidos) pra
     continuar cabendo sem cortar campo/botão. Só a classe muda —
     nenhum redesenho substitui o campo focado. */
  var tecladoFechaTimer = null;
  document.addEventListener('focusin', function (ev) {
    if (ev.target && ev.target.matches &&
        ev.target.matches('input, textarea')) {
      if (tecladoFechaTimer) clearTimeout(tecladoFechaTimer);
      tecladoFechaTimer = null;
      document.body.classList.add('teclado-aberto');
      ajustarTelaVisivel();
    }
  });
  document.addEventListener('focusout', function (ev) {
    if (ev.target && ev.target.matches &&
        ev.target.matches('input, textarea')) {
      if (tecladoFechaTimer) clearTimeout(tecladoFechaTimer);
      tecladoFechaTimer = setTimeout(function () {
        tecladoFechaTimer = null;
        var focado = document.activeElement;
        if (!focado || !focado.matches ||
            !focado.matches('input, textarea')) {
          document.body.classList.remove('teclado-aberto');
          ajustarTelaVisivel();
        }
      }, 60);
    }
  });
  /* v159: classe da tela atual no body (inicial/convite/sala/mesa)
     para o CSS da tela fixa compactar cada uma sem vazar pras
     outras; só interface. */
  function marcarTelaAtual(classe) {
    ['na-inicio', 'na-convite', 'na-sala', 'na-mesa'].forEach(
      function (c) {
        document.body.classList.toggle(c, c === classe);
      });
    if (classe !== 'na-inicio') {
      document.body.classList.remove('inicio-expandido');
    }
    if (classe !== 'na-sala') {
      document.body.classList.remove('sala-qr-aberto');
    }
  }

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
    /* v147/item 166: confirmação de "Encerrar partida" aberta no
       meio da tela, com o fundo borrado (só interface) */
    confirmarEncerrarAberto: false,
    /* v150/item 169: opção "Bônus extra" ticada ao criar a sala
       (só interface até criar; a escolha fica guardada no aparelho) */
    bonusExtraCriar: (function () {
      try { return localStorage.getItem('ssp-bonus-extra') === '1'; }
      catch (e) { return false; }
    })(),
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
    inicioCodigo: '',
    /* v145/item 164: cartas flutuando antes do bloco na tela
       inicial — nó persistente fora do $app + relógio da troca
       morando aqui: redesenho da inicial não reinicia a animação
       nem troca as cartas de repente (ver mostrarCartasInicio) */
    inicioCartas: null,
    /* v151/item 170: espiadas de canto + caracolzinho na tela
       inicial — nós persistentes e relógios morando aqui, fora
       do desenho: redesenho da inicial (digitar o nome, expandir
       botão, trocar a cor) não reinicia os tempos nem faz a
       espiada pular; fora da inicial ou com a aba oculta, pausa
       e retoma de onde parou (ver mostrarEspiadasInicio) */
    inicioEspiadas: null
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
  /* v159: painel expandido na inicial compacta nome/cartas (CSS
     body.inicio-expandido) pra tudo continuar cabendo sem rolar */
  function atualizarInicioExpandido() {
    document.body.classList.toggle('inicio-expandido',
      !!ui.inicioAberto);
  }
  function aplicarInicioAberto() {
    atualizarInicioExpandido();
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

  /* Menu do logo (v157; janela semitransparente na v160, igual
     ao Pipoca e ao Nanatoridori, prévia aprovada):
     tocar em "Sea Salt & Paper" no cabeçalho abre a janela do
     jogo — título, selo do Bônus extra quando ligado na sala,
     Como jogar, Ver o vídeo, Sair da sala (só dentro de uma
     sala; fora dela o botão nem aparece) e Fechar. Fecha
     tocando fora ou em Fechar. Substitui o pop-upzinho da v56. */
  function fecharPopupTitulo() {
    var botao = document.getElementById('titulo-botao');
    if (botao) botao.setAttribute('aria-expanded', 'false');
  }
  function abrirMenuLogo() {
    var naSala = !!(ui.role && ui.view);
    var selo = naSala && ui.view.bonusExtra
      ? '<div class="menu-logo-selo">★ Bônus extra ligado</div>' : '';
    openModal('<div class="menu-logo">' +
      '<h2>Sea Salt &amp; Paper</h2>' + selo +
      '<button class="menu-logo-botao" data-action="regras">' +
      'Como jogar</button>' +
      '<button class="menu-logo-botao" data-action="ver-video">' +
      'Ver o vídeo</button>' +
      (naSala
        ? '<button class="menu-logo-fantasma" data-action="sair">' +
          'Sair da sala</button>'
        : '') +
      '<button class="menu-logo-fantasma" data-action="fechar-modal">' +
      'Fechar</button></div>', false, true, 'modal-menu-logo');
    ui.menuLogoAberto = true;
    var botao = document.getElementById('titulo-botao');
    if (botao) botao.setAttribute('aria-expanded', 'true');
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
    /* v147/item 166: confirmação de encerrar com fundo borrado */
    $modal.classList.toggle('modal-confirmar-encerrar',
      classeExtra === 'modal-confirmar-encerrar');
    /* v157: menu do logo (janela igual à do Pipoca) */
    $modal.classList.toggle('modal-menu-logo',
      classeExtra === 'modal-menu-logo');
    ui.menuLogoAberto = false;
    if (classeExtra !== 'modal-confirmar-encerrar') {
      ui.confirmarEncerrarAberto = false;
    }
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
    $modal.classList.remove('modal-confirmar-encerrar');
    $modal.classList.remove('modal-menu-logo');
    ui.menuLogoAberto = false;
    fecharPopupTitulo();
    ui.confirmarEncerrarAberto = false;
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
  /* v147/item 166: confirmação de encerrar a partida no meio da
     tela, fundo borrado atrás (como o pódio) — substitui os dois
     toques no próprio botão do placar (v118). Abrir/fechar não
     mexe na contagem da vez nem no estado: o modal mora fora do
     $app e a contagem segue correndo atrás dele. Tocar fora ou em
     "Voltar" fecha sem encerrar (clique no véu já fecha o modal). */
  function confirmarEncerrarPartida() {
    ui.confirmarEncerrarAberto = true;
    openModal('<div class="confirmar-encerrar">' +
      '<h2>Encerrar a partida?</h2>' +
      '<p class="legenda">Vale o placar atual. A rodada em ' +
      'andamento não pontua.</p>' +
      '<div class="acoes">' +
      '<button class="botao secundario" ' +
      'data-action="fechar-modal">Voltar</button>' +
      '<button class="botao alerta" ' +
      'data-action="confirmar-encerrar-partida">Encerrar</button>' +
      '</div></div>', false, true, 'modal-confirmar-encerrar');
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
      ui.peer.setGenesis(createGame(name, seed, relay.peerId,
        corParaEntrar(), ui.bonusExtraCriar));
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
     QR Code (v127), sem legenda explicativa (v141). */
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
          'title="Atualizar o código da sala">↻</button></div></div>'
        : '') +
      (opts.enxuto ? '' : joinedPlayersHtml()) +
      (ui.view && ui.view.bonusExtra
        ? '<p class="bonus-extra-selo">★ Bônus extra ligado</p>' : '') +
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
    /* v147/item 166: partida acabou por outro caminho com a
       confirmação aberta — ela sai de cena (o pódio assume) */
    if (ui.confirmarEncerrarAberto &&
        (!ui.view || (ui.view.phase !== 'playing' &&
          ui.view.phase !== 'roundEnd'))) {
      closeModal();
    }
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

  /* v158/item 177: nome oficial do jogo na tela inicial (prévia
     aprovada preview-nome-oficial.html) — SEA SALT & PAPER nas
     letras dobradas da caixa, recortado da imagem que o Alexandre
     enviou, fundo removido, grande acima das cartas flutuantes.
     Arte embutida como data URL WebP 550x250 (mesmo padrão do
     verso da carta e dos ícones do bônus: o push é só texto, sem
     binário); a fonte da arte é a própria prévia, guardada no
     repositório local. Nó persistente fora do $app, junto das
     cartas: aparece e some com elas (só na inicial, sem nome na
     sala/mesa/convite), redesenho não recria nem pisca. Sem
     animação própria (movimento reduzido não muda nada) e sem
     receber toque; o alt lê o nome para quem usa leitor de tela. */
  var NOME_OFICIAL_IMG = 'data:image/webp;base64,UklGRoZBAABXRUJQVlA4WAoAAAAQAAAAJQIA+QAAQUxQSB0SAAAB8McA2LSl0fYd8yymC+lCSEMXzARSgoGU2EBKkFBDI40dQok1'
      + 'tGakgRILDQ7kkSEMaCzKncrIELwpTHBuhEKQfWlYLLhAYeQJDAxEBgYeeOCRYvTR7uuzdDn+UC6O8ziP87x9ViNiAl5PTU07kH37'
      + 'oV//+jcbFt6eX3h7fn5+QUFuXv6h3Ny8goKCwoLDBYcPH9+wuKjoyJGioqLjx4uLi4uLigrz83Nzc3Pzjx4tOl58vLjYVexyuVwn'
      + 'XCUlJSWlpWVlpSUlrnfeKSkpOeEqdrlcruNvv/328eMuV8mGLtexO5aXlpaXl5/63W9/e/LkiZMny96t/P0dT7nvWFZZWVVZVVlV'
      + 'WV5WWe4ud1e63e+633WfKqssd5e7yysrqk97qqqrqqvc7rIyt9tdVnbKfcp9yu2uqHi34lT5u78/vWGNx+Opra31eGpr6+vra2v/'
      + 'cOczzc1tbZ2dnZ21tR6Px1NdXe2prT97tqWl/mzzHRubmxsbm5sa6urqGjZsamo6e8e6uvfqGuoabn+vrq6upqau7r3m5o62tta2'
      + '1uam5sbmxsaGxobGhoaGhvr6M54/nDlz5kxjY3Nzc1tbW/3Z+vr6+rNn33+/r++D/v7+vr6BD/p6e3o6Ozs729ra2lo27Gpvb+/q'
      + '6u7o6mjv6Ors6mxtab+9paurq+eOff0fDPT193V2vt/d0d3d3bfhB339fQPnBgYuDg8PDw8Nj4yMXL58eeTy6OiHox+Ofjh66eLg'
      + '4OClS5cunT9//vzQhQsXLgwMDAxcuDA0BPf8f8//9/x/z//3/P//b76FTFUhV1VfIKlUOchV0SRS1qpCSg6oryTIVhHKgNQylaII'
      + 'SNzKb5cVoQwoA9JLdAxFQPJudsnqAjXaIgbKgDKgSnkKUQRUWMntgLpIjUDKr2VAGVCtNDkoAirNY5amLlAjPyFuoQgoA6qWJQ9F'
      + '+FoNHuG1X12IRiDjf6AIKAOqlyQXRVhH1bmsDqiL1egREZA5GcqAHOU4hiKso/pCTunqYjQCCVEGlAF5SnEURVhFji5Gb9gNyoAy'
      + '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'
      + '5EPztBwFcpSSPEQTLR+oA4vItqZiOUpsAlSB9Wzlc8Mgv5PNlybWBJPemC/NNjlOyeZPE2eAb1G1TWTRPC7IM3L0ynHSdMy9hmvq'
      + 'npODsboykgCaeP1AAPQWVtXt0AP0ClLm5vOSACAAWkO2nYBWIVoEiQUCoC0cpAnkM6fuRV1Ap0BlVSThNHtEAAHQZoL5XHHkLwto'
      + 'FKLstGFAALSYUD6TgoE+25XVkERIBgKgvWzjc9lRAM1OjUCbSGV1JFGigQBoLc/wueAokCZGJzBJjGwgAFpAJs2zfPrVRWkFmkQp'
      + 'azAQCICWEsmnR12EXqBHjLJWkp3SgQBoJ9F8uhxtpYnUDLTYqazDSCAAmu6AZgPqQnQDHZ5X1s0nXhQQAG0kVo/HaYK1A4E6SKJo'
      + '4mQBFgBq0EJ28Ol39BBNgH5ghgiaaGGAAQCAvaRp1uVoC42vACBOK0moEUAZ3PErBWC2FJrn+LQ7ArGA204tgs0AimDDr8jAcPto'
      + 'Ivi0mAGYxWgRaAhQ4rcRUIHpkmlC+ZxV5yMDyBdAEykQKPADpzRgvL00AXzq1G0RAlg9p8XjNBESAZkPOKcA8+XQPManWp2PFMBp'
      + 'm7JBkiCaeJHgC5pA2Ox3mwKNv6b4UI+/vUlxC2jHKH7yc7a6me8/v3FzBOTk8cMX3//7Eji+8BNFOAncovj2b2Xi+vUm4L8vLjuC'
      + '/854yQH898b2DeC/Ow7cAf774zoiwn8BAwBWUDggQi8AABDkAJ0BKiYC+gA+MRaJQqIhIRRpbnggAwSzl51XdX6OADnySx7mVEAH'
      + 'yza4zQLz//n+IKqE/93N56T2bl/vLOfN/7Hff2t9U0kvI/nRGRvb8teco/T/xvXN/YvSV9M3qJ5zrdl/Xm/kPTS28l/K/w4/Uv+2'
      + '/WHyL+3/iH+xvec+hfYv9xP7v1QJAPbH+Y/NH+4/Qr7zPK393+5r1DvWv93+2z1Xdw1uv+19BH1o+V/5X/Cf3z/j/5j4Fvxv9h+V'
      + 'Xu99n/YC/j/82/2f5nfD//O8rT6L/x/YM/iH9k/1X+k/an/Ef//7nP7D/if5r9if8////jN+bf3L/lf5v/Jf+j/O/YP/FP5V/m/7'
      + 'V/hP/V/lv///7vti9dP7RewT+l33gfv///z4ADlskHVfiHMJ+b8RQbncYbVNVPYoz94PPrfQOYE8EPrZvxFBudxjb9vYx63sY9b2'
      + 'Met7GPW9jHrexj1vYx63sY8vYchjipocWZiKuFe325hhyKaTb90id8Uik90uKViBoHqXA1UUc7TksEj7C2IL5rVyUeMxCS54ahKb'
      + 'RVNV1foRauyEfJqyDfO1qBW/OMCNOaQxjdBjBTro77/T+tvw5ywdOU8xznuYwteGoTZtxyuST9DvVpauzrko0g4JZ/5p701bkvkP'
      + 'oMxVHiC1x/hLfDPZIVVoU6XcxijC6KIMjVglTTMtWJxsPRs93Z80o0mDK0DVKbiRHqdv5p0oj1kfT+ie9BwGgAvcTA9c298dT2Wj'
      + 'YSTxewq+odLpGHIR0fqilxkfbav0RgKh5Zv20Rctdy99rL/RgTD577E86505+8L3M6TuwL0wN2FUxUmBVqS+JHzv5rB0kcuAsiXt'
      + 'D3lQrDrniJpO2/bK8tyHxN1AT+IOLGxr+1zjQAvr5A3J6zn4JlUWscyaQwcR7D+AFlt/l1H7mFFcrm8NqV5J17hn/H0X7griPO18'
      + 'FemPzz2sgRrzu/Ey3mOkkMV/T/YVuNBOUV+EsMeLMLujftTeFP11NKQpHQQfU/6Kll6rSoaD+gUA63QIDFvFIievJbrgCkunqdVQ'
      + 'wc5836Y5lZnFdfgAAXmmdLCrLcnl6VXd2oWltlHF79XB5AWmnzd43gsM8yBm4n5v2W4kE0PvmsCcwKXkjXVUZ1pdzS+oBHkUltoH'
      + 'vkDHBL9a7NUkCy4LoijwfM7DG6WVshbSJXiePJMQ4W+EP/nnAIqe5EkE/YtB78ok7Dg8bhok2ZgbMDGetDgSMjThIND3BhX7S9wo'
      + 'Xh4FWDczh5ukHDER+WY9l9///8BLlM/yGXkLEbawbMueuF966KoyZz3Mpvw/896ucy6l6Q2nbq53mP86//fheWSe0qQBXX/lYddC'
      + 'oPsxr+7xa7QF8CB7W7EvE9v+Ant7//Z99RGmJUjIWzRrH//x+6dP64zzZLKgclU2bMZbOFhviMljoiwKMzJOeZIC+bt6ysrRL6OP'
      + 'W9DdAPp7wz/5YAqH3YP5sz2j9Ip/XKWxlF0p9M80FtOb3KZYpj5pDbMLegHgAj2eZErB28pgp7MDLxWUICar9j6mf7QDQtiTiZv2'
      + '0+Q55VjPBJKfD9AONKD5zP/9qkA0bm0AFpxPbUv5HDuWCqG4eCCyDysaNK2U90malSIPJGagu1MS5jSWmLjvn/jPQrHDcttsOySU'
      + 'sm4jNALnJz3vKp0lBiN6fsbPpJzSHlTuanaX6SkfQaU3yXI5p6P0MrjrYQW2G6CEGwzBTdUXBbrqmWB/LU2dctehiczvjzP8+2Hv'
      + 'JmoMgQ1G0hiKShlNVxQ9hiXTs3Jg3thYKpsH2rgzupIzCMr8y3IdjmfD9YsDJctQn5yAMum7dgVVA4NTPmHmWOfKl5G5C9FF9V3F'
      + 'FU3GWrrqA9c3WZnzrof7FWq+2qhfz3/vownslD9I/dbDCp9c/TDI7QtaWFhCFPaawgIbeL3FmmDzPDT/lr43TYIhlsGWq4b4c7kN'
      + '5P4ty2+gMTWpyiEy5r0p86/b2GdFMIuMRSbkNT4jQuZfCTv/yEpyZfMnMZ3wbZ2WYL9K5Bmbd3ciSvDJuES11a2Wdcw1kz9l6ZTB'
      + 'px9bM5BsCA0pAtG5bPRNOG3Tco/qrKWjEEhpG1pz0Kui6lXcD7TH5uA+/74miUjXBI+DyiBtas70j5I8IZHJ0bLm6bOi0ymB994i'
      + 'twb9V+/TgSBaUPIVB3zersITkej0tSc+kPLVmyxhZ7xx3Wy14HYC95p94lV4DjbNiY/thaW672elIZz4BpW1twwQRyqIFmxcKzSr'
      + 'RBVnur/uM5uusXNuSx6BOA1liOFUvBMdI5orfBi1gPrkvcxiJiY+93FE5eHMjk1fCpktlGpn+E3MiQEDul6ru2yOLNurjIifLM+a'
      + 'ySUh/8kL+CRUsRGXHw9VTMKjJ9UI7oFb6RR0S7xkuq4UzpjyeaBWD3cL5lLfHmRfzYGkv//6YoaT///0n8y84a+tIAD2XFRFf92/'
      + 'pB6ve+Yxv/sG//5O+L161/BNnAsa+2DhgkQFjxYKllaV1/zoTq5UnVUxvQLmpL+cmv/GKQTyZrvCOsncX0gJiGSje/TPzIwjuhxZ'
      + 'tCl9zoe05DJMdWMrGaqGM6YWHdZzgDIqiAyjFIg1VDIMXHJNgxgrteUovEkCECYT8PXJthfRPRnyL4LAinYSHby5uq6ThPABiwsI'
      + 'VhXAQunbuSUp8gZwLhYTjzGtoIPI/HoHmPCzu3X9oIXXxcKCZjyAHH0BMgBVWAAIYAAAfoAxEL3ETuyUKdZT4Ed9sGxf8vC28nws'
      + 'PLqqKJh5m4ChaPD/yjqlOl6uhdpFw2JiTsUEr8E8YdUZWZpnBzOfL715hUBDhTU9l/EhczGmUqmJ9p7ZYLVl+UritKOU3C16vsg9'
      + 'uBtwOz2soOfPh0iA5kKVKOicgnjZI2qlocGs8Q+1W1mw9qbirf5fU/wHYeCwzhsT5Ngm0l/ypDJ+CpHN4tJSIIVVyIhLDyRcx9MK'
      + 'ZqmKPrnt/r70ojYgM3zcAELERKkXpGYAhjSGLLcFR9uWlmHkbyZzLkH2xsxNt2IS3SpyxlKZvnUr6ojGvy/+h5evF4AHJ72kCxWA'
      + 'pYpI1hcrvKzfOjJMoCn3iOn/MDdw2p7P9yl/qzDKnxnYf/GH1CzJqi7z1McnxFz5FRu6XKat0t8Tgvi7jkcp0FsYEGC4YvPo7fwb'
      + '3vZk0lhHGkorSr8g2DYE412CWzrLn7iCXOqq20+YFqrZF5oRaE5DWrc9+ZxFRBRvTgGou4X1eGu7pSrkFv0dx8Z+ElO+MlneJYtL'
      + 'JqXd1ri1XPIJkxmU7H5zgw/Wow77mxte/1ctajHLXyBXTDwMU7dlnKfa3ir31D5jvynz7TXWIL66hDl1hrkbgCMtOYZCFKd8oYn+'
      + 'L0k7Iie2q42NdhiWkXI+k4wy1eYevXINh1a94w/1Z43Ta2TEddxPjegJcjPPEXKLcDnOVoJwAy2uIK60lq9VvH5p3sJ9h/d4/3vs'
      + 'cEMcS/JQ8U+CGZbQt0X1CYk8h/icQvIiMl9nExLjVodcnkWMPOxtIudyvd/1cnMmj9gBYvjb3MxydevDw12Z+or8UTJ9XJz2ZdUl'
      + 'VZwSP5tRYD/aHv3i/oftZqzw8xxMCPxjX90gXJlhrvOWegNfeduN/+Kf8T9cW3Nwhgnp2IXQ6hY0zf0atMCLXh+jOrpK1JHSp1zf'
      + 'uiYw4AiA5079T1cL4xl26frSC0GYVUk1VMVcoTY68Rg1i7/UMqUkAWO/vcwJQ6TsnDJsA1BGpPOWB5LM1As7SWvi8qONrddniMA8'
      + 'ogWggCHS279TttTX2lrxTwQBs7Ji3c8JfSN7hrl7t1dmLa4pi47x0EW9lhaCv6Vv7BdHj3BLlrE/5jJMpl0PLsAuycMUVJr/eIo2'
      + 'HXOcfaGEuCjGmZhWJZl8P3t6hsRETWHzjXtljqfkoLEduE2DsTNTOxPtED6Ikdx1f6CLP0L247Oe7x+wb8sS84f9HMzX4nbQFOF5'
      + 'fXX+rFUW4ajh7CnuW4Iaw2VaKWN00+6tTFOpPnBn8nqT/jND+fsMdJ7DMYWa64kPPyuMIB/EBtpQmIJcdVi22sHyQ0qpjiOsw1V7'
      + 'kHs/gaUlDtYshuEDGjcQfjcUlhMqdhyBqO0W+YYPz9t73ByxlApohJ40ezQ0JdJTJLK74WOasGVuezD+K2pR1ew1X24rFiAzWI/m'
      + 'ycyjlqMqngmB8Yn+iQpp5W6gNMfdd6PZHDKV6I7zxcg123zVwcn/YrgdbuxJSeW1jwzCAuwJ1kWp2/RwFdtcUvGh+P55tmIm9LU7'
      + 'XYkpPLKZOZ/e3Ku8WG06F67rb8FC3BhX436Pi70SR3O53i8J7Q1GnVQvbs7ay8shL6ThAoQPK731j542FlOsIWco6nk1BthzjHhf'
      + 'ghVbf0VAJJYYy6uec0dPnFXhUUXLyMdqy6fExDZgJCJ2hDnuoYd2YaqDM1oVeXFcnRElCTkyCa1/j/Eki58ezEXHwklhsY+WE8t5'
      + 'M8RkVNIzOwKy1ZHbPeUPY1tYZbC5wtRveqbAA3RNmp4iC3rwBVpMHecaCV+8Gs3bkkCDWzyzUQiJUTh6rlne3Rypz3NkqhhSppv1'
      + '8nB2q8XvFdvInC3DmwcO1ECa/1mjA+Bc/+SwvUxU1jbanbIl3gJsMrB10759sHZa2D7Qly19MLYNHjfce2ItVXcHaqgh+uroEERJ'
      + '4THVvw/uJ+jtieYkB8Kwr/c/x6TfQGmNCwYWhdk8M11Bo2QCe0xScCHokwl1Sx6S5t9DgCu+WDUkNtH2Zh0Pvp+2vSwtsDiMYLJi'
      + 'KgesZs9rQ1ogjZicFok8dgbtgQJzXXT4JQvAMcJM2OPZ5S28OIFi3a8llTIZOArOpDTkDYWFeR6mkCdZRxWBCs22krlKmi6ycP+D'
      + 'zzYc9g0LgznvLP3s4a33FkqLUCZMnLaRY23QnXMJGFnre888pgeMBXPN32p+xKaYd9/5elnfD8/PIkvfAcZdWXk5xNgo1//8lddv'
      + '399469QNbPobRNLu4O0HsYFaFHN7LRDUk9ZKVpx8QT2oBKj9ka4919VCh0enTk5LhDVuu3QbLDu7otdy8w0tQWpztva0Bi1FyDOl'
      + 'EH5EHiBbqwXLCBI/NsgDBO23ZxmlhJOU5R3EhJzFIXEg1pGZrPT6lKIYzZ1HKCjik3aqp+mA2+hOyOiV9MMPZUPq6r9wF92Ndg+U'
      + '3rdMIDLF+nsGIsvb8fYJo9RPIelFBhslDyPtIvjJrCfi1vszvPk+A3rFhLW0VGa47fpET6P0ScUfc/nKGITJR+O1ZkJMPw19oY4K'
      + 'IoFgoDlCgFIc+RuSXnpJOtIqKdAtjhBCrPDSTIPjLVnMzVMVKfvnz9PokHekpCRjWxsDGCn7ZRiSlqIggSn8DgEkq5wqh6hh8QKm'
      + 'Rz+WESaq+Z7WdWUjXiEZz4Efi16FgdN7seGrIgFGaSNm3Grk8G7iy/BMB627lhmJsSkSXMg/CwdW7cnWVhLwrYU/oMWMPnb0ZBMW'
      + 'PwGbSIJG0cgLpinYTpvnlb4F9ghwwd8B4QRYJU90XhxXZpwghx1zW5e9bCY12ljYPqya5CS3ZrK5NxUCqjNz22SoLKAZfddXC64T'
      + '0+n2l8qZMxzAAJsmGM7IVm061j/oCqt7wFdxh9obxslxT6hFf+o52Zfeb8iJJbidnQCrINg0ubys4yogkmamimwx6zf8iJm4Uxcl'
      + 'bLpe0XYBZcEBaC8NC+ool9cu1AcRBMxoA8xKG1pM0FqQaBe1m5nNU7vCg+SCXKfIbq7zDGYggw5bK8cCPe5Tyxe55SexIoalnDVC'
      + 'a2XTt7+h+YORd3ckHXTr4avCAZl31I+6ODa+e0acVRm2CWAivSZ5NhrDXUOin/ZhfaNE3DW3FQDY8hBDLrkitlOKy1uRzrXpF9nF'
      + '1K6z8SaOagy8NRzK66Yf4jaF3sdvmbneSvXTiAELH5n9vXJOkGh6RVEwzSDEz+hll8cXpjXJAKvfu7wICoaR4EuKyGg58b8Og0h6'
      + '80l6GMezhpS2QR4f58D3U7bo9TtdYK04Bs94xGbvKYWliMjtMhPha22wYtZYVjPFnqh3xqZjDtrBYbBmzQDZgNKGHrAdfBJ/41+Q'
      + '4FG0TS5dB4EtAQF8CN689gBF9Wp72T0Nrh2gDbbvjmukdRxJrAoo1ysAqgH5JpFsswzpRzGWJ+itNOnV+Sik8gzRSk9eUqlUFdbt'
      + '5sODYKqZqMkpY0mGoZS3BXLwQHeMXnHFGPIsWnpKARGpYqb3wFJC2AjrcTrST4uCIChw7QXRjCun3juRtxIqDUpMZbHjft740pMK'
      + 'zmtSiusx1k65Vi8gqcMyMWiJN3GdTWo3URA2tV6Rnce4NqhP7Ul1UvwhORM4G86ASMs3ep4U0ggTIaP+wcYCfHVT9wd6WyFhFmwT'
      + '2L4gjFkOM3yFuz5ejJICP2igAWVQTl62JR0nSVz5nyMki1QgNlzYSGbiK5BaULpwCv5dWhOkMoR/Ld2bqh+kvQd22ljuQMgCKDE4'
      + 'tlue0nnxzUwhKY2cdCMBbTJQHhENZj36SbtJt95MfyBeKbGh4vMZhNKU7w1sIG+wqEPPFoI2pJDTyP7yPDftpXiyS9zRrKf3UofB'
      + 'JQyiHwjzkDCQZNYV14g+6vlBfOPzL+orNH/qxdqVybT8nlsRXJiiWwe/7mCBE7RqkGizkyUtjPVixuUwv2lpkHn3JcwFFlMRWqGe'
      + 'zqcwjKGKTX5N633vz7GhmriyOOZTi0VbER2MeZxIUZRBogy4r2yoXiuIA0Z1PHoMCt5ivZGfXaYvXy+zCcbnH5PZJa/NzCQlAZxE'
      + 'DRHg+xqK8XqVS3IrALjwPtVAH9294csFQ+vTJqmK3YwL9lu/cV4WUFrVH1WzDl6xhPbtim/p9d8QntGmvTDR7+nmhnVHkdzoUD6b'
      + 'VcPrVtxKIgH4AbLmHWG5RvaVMKzQuGhrah/uS/E5PqrUaDmkJ6TWW7na+h8CBKwYIPXFVYv45wchFjMna2q4odCnvKLN/nCU3/GU'
      + 'WeR5I/VkiFBJ6ympH9F0JH4vzlEU1p29RrwMWMUOy4Uq7FQKMm3W+R9koN4uSKv2vFG2WLnxQfUbgB5evdXtothfXl3wno/myfYI'
      + 'KV1bBJ8vacZNzTd3qxJ2vsjHCXBHOjQFQH8zGxFGiBF5/VMPOPdHCjzqu946eGWk48ZFd61N89MoOcmTaOGDKXiOzefCz3mXz6kX'
      + 'CBvnHQ2FGZ9GILLYwtjZUOC9FPMWsWR/IE7YxGkNdfwC6esIH5Tt5694vvijjDqFvdzKD18FZZSMiqJTlvGBBQ8Mf2KX/rAn9x7m'
      + 'ZGiq8mnaUJlDQxiJb+6rUCA5n+iQVMt0VpOWPWXoZIJ/v+EtTZXfF7/8fxO90bi3KsCmZRc/QfBE1HCJvdr5E+wjlAagyv+Dpi+s'
      + 'UNe3m8FrgSLMkx/2Z0mvqgNYNogkuN+p6v/f+nrIDucbRwphbAxTYCV0MJoAfFQ7QAWno0SE7xcVL2gLf+vXUCk+rBPQblgrhJfQ'
      + 'pdJ3yjVcUb4wUm6WBmcLEr3VM2uKy+2FW6R76HKKfT11vFcQu5vjwWeiluVmRbG25MTNrk5PabNYmZ3oDYVU/SVJya7n2fGDfErl'
      + 'JnsDQlbDAG59oggexVLSx0AMA5BnIkTmZAj5di4su/CM2BwTfURVBsbMp43814Bn59ZGOZxIawmiNoAfZ6x+Rhja39rxbTCfdREl'
      + 'JqgZ5t5BHiCxekBGePB7F7YnjJWhQrZymNBTRbR4VL0Vd0Fiwz85KuQ0/LfnvJbj94YkcWsCK/fhK/AYH1dbau6BHK4rqd0wbfZl'
      + '1oh6lfRPu5yA7GZTE+Dj9lVNVlJd9xEBg6f8LqZv0xx6SSBk2CH9I/oghd6DXA70ee0HVLuR9qij8NVeBH859AhMvmifSGAFhCfS'
      + '5fEiL3XZRJgRCnZjGQIm3uRSTYTYSasws7YdsdV/0VL1ZjwmjOh6UwRDcIUCO+zzeAPJVcijNFfkRcAQ6uj9f+BB4bXTy8olPBzc'
      + 'mnD52vyDi55SR7TXPLXYYVwP7sPreQg8gTrRV+4kAbjQ0txACgF7XiRanWBtKJGiwdh8/KXjIwkN4CNeET2MCC0cTHJi5ZFw4XHj'
      + 'LndjJYxkYR49UVZgC0CyyyRRnmvOTZux5plK88T4xxnKUCZ9K8hhJRUw9QxM9WL8DfKW7947UThaSjCKqVjqgLxC9OkKKDZEV2IW'
      + '7P0KBIpU570NzzAPGmssjpshjUIQ+zW6FYUW5dE4kezPvjwBfAh39/ZcN5KzYyIk5k861GzWHb3Llqbn0VBFI2gHw7RoqA+Sxj1F'
      + 'kB2nJ9YrEJtQhlCJJ8+34s/yoldoAPpwLHVIPl2lKpUm+c/cEB7s49IXE6ORJNG0ADwFueyz/TRV0GGTk7HQT0mfvM9Yh7PO/MEO'
      + 'oXoEri3x87aQjggc9cEYWa9bf5uwTt+tlj1wFWCFfmO5L+4cpQ9J8O676j4hiZ9duuV+AFSwcoXleKRLNDp5ysGKjTqi1zE+FTYD'
      + 'FaEnrm5EEwaqmAgFtcGx4BgpDxPSuqHDFyAIIjYshuaEmLISthKKSYwYpW4um77h4wYxI5eUhsftNdRaIS8DzBOiAFf33IsRvKNH'
      + 'dU/Yh4KQK0z81AgqqJtDuBW9FQmn1DT//LvfdFhm32LcaQ6lzd1YJ3JwmJh28YRfvrjs4Hcbrpc+8AQcKeBMSgTE4K8hlWL7lyUY'
      + 'BiG/W/0LoMxEW15J4huD8yMj6EY4q5pC/YeA9K8FYJN0LIgtc8rIMXPk3GUBZz5orUaczyAXtywu7A5GbiqJbBRmLe+tXfy3uWKn'
      + 'q6TUUAGYB7u9f5gg8uqD86ALLADepYUTIfnQ+C3C+7BkyL7VDTmpLveBow8wkpJUqL41l7R+4qr0Ek27enXQ5tBE+7Vo7Bi58HKn'
      + 'qRuD8ITGSFjhlkUBYcKkpGUnCilry7JRhuMOa/n4zvdX1JaAXzeG01viFWQOM9sJIzr3K91eSYH1twp6RvMGY7AYJ8hW1Ybz0JNG'
      + 'bD3WPrWvxIOPefXAUg1beItJnyP/UwZ/krPSv6cDGFVuPpDcYGKsyF0yC7qkff8E/tgudpH232pOLjAAA7fcVSWx/y23iF+rWBeC'
      + 'vJj/vw889FAAM4Lo3enxTTndYoN/0141VMn63AJPSapsNPaQYtBo0Vqku23utEsB7/Pq64Senz9/7uy5cmtcLk4avPG+KVMCEnAS'
      + 'cpN+gCNLaQoTTWuZ7lhXUVcP1flHNdSVRWN4ERzPy80/k91zBTdWAgw8r9eFk0FxYnTdIr3RMTx8BRqj2xImlI+pWeVf3tr+X3A5'
      + 'MpB/+/U6C4hVyh/P+Z65QuZi0WB5OwDm9Iqyj/f9cAn1Y3K7Nl/KdeZPxL73/U+RrvQFElAvmXkRCtFy0LC/7ORlP9cExcX83RsK'
      + 's2sHtmO9NMCOz142N+ZG1/jto8k1YsU7MxWP/vgoIOJyPtOsGk3ddCE8HS21oSsYo/8w+WKNtN3hBZngsFu66x4B503eL/JL6zES'
      + 'oXhk2m7cjy4GFs95QzVTP1b3xmCw8b7+DScezEStYsuAnHupYA6WfSTCwGLjlh/8/tRQv5EHpvUpOvQm1I7HHPIzJVD2MkMKjJZj'
      + 'kLtnHPDaJvisOiIfQoiYNK0ZCzFaToqp4yLi7dwwfZsV4rMzBfybxXM/Om1gOPEM+DRAQMQ1eZKgWq2tnpVj2FCIAAgZ267o1P4F'
      + 'b//WCf/0or/9YUvq5z87/A2+e3PwOt64oNLyC3BvbSdiFjdPB6QQ66Hspn4WfQwzIGbNvuY7NvbDfpkmPbHJxenn5QBTP3lI6WrV'
      + 'TErjegLS0YdXHkrMBlB3tkwUDdzAGZ17aXCwbEZsqvKfveuPyqvqdJ74h/KCpV/FUfOjVXYqnSz+4kkmhcMcvUSA6Aefa/EJtKWe'
      + 'A66Uayoa4jJIDhdh96a5dQYDUBJ/cVyotO91OvNc/DiNIl0MNLd4qI0PYfzv2DoiLQysDK9bQQWYsHNt/LVwhV8NuesYbw772W1Y'
      + 'Xp7QQ38XYEMbAnocprDOsbmQlbaVD3n3OzRpxa3H+PP1dkFNlpX2l+F115EWS3L5QPGSp4fzHDAR19JLnLRgew1o7Eb2TT7iwxpa'
      + 'qViaOqnVGjlW+9dI4P/U3fsLIe3fnHJHGqbkuPSz4rhNgM12ZUJa+UFFlaPu89ZpnnyTfya+vplOTR3JzjKlk7hosxTSJJ41LHIt'
      + 'oeRwNjCIrj/Tu93kbH2f+E+G55Xu3CT4h8FIwxpYi52/E8maqtEPYHWJLyqPKLTwwoMiRsWxZxbq+k1J5emmwunCUYKydTcmkJRH'
      + '5L1b92Oxj5+SGqfTruACE+oYOj6PkC5Wp7hr33OOBxyVe7hrBM92ffH4s9UbpEwx8Vr/GdRayrkKDZS3imoGJuuKrfQ6t6/NQOwb'
      + 'k8mpXY5O7jH2izIooNxbyHzptmRR3oumd09+LiK8FiTOj92Vo63jGwda9f681W8vvQM82yKOfDeY/RorQM15EqXSjUk0/K7ZNRK1'
      + 'KNZAiJJ/vVoLIsc9yXx5IRy10tx/JNbagYIDKQ7fpV1RsByV1Wk8b56VmAo7enArpGNofnERlfPzAXNONRZO6h2+7fyR9DHlzcnU'
      + 't1fBUcyg1nrzKcul4y8x+WhjN3gPMwLMJCayzGOpvIlnLGo+id+fOxyOBasF3QnnNgbyjUD/6pa8DhOJ/q5n255N4LT2KyLwZ6LU'
      + '16znPgBvj6ogyzy/6qDp2ZGWf+fLX5pRHG4EmBrjLI4Ll8oMIfW09ocqVmDPKUw/NaVbG7EVvpSkrEljqhGG5+iXnAvIFxr6kZxb'
      + 'WmSryal/CuRv3yzqKTws5F65u4X06TwodWpLBI3K/GcR0EdNsJ/xl5JADb4xz0GYzMaDPCrM2hEguW76Nr+HQXTBZ9+hEumFBp5N'
      + 'EhD/5YIA8/YfTvDzpDnXM1XC8H1JWi0Y7E8E7rknlpEwlc7XKO7nTy2s0A1BCJGciO/Okm6ahmzKsXLnLxsnJOIuZJjDT6k9M3eB'
      + 'JJEmhX4iP24OQNhQkcYOrYMiKBAG+xE1t3Qcg8qRtJyDJK8mDcoFDocZpXV3/6CkkZOp8AhTbobCkYsT0BZ/RzVXZf+UekN/Ubxt'
      + 'F4/8uKTWsGvEMkx3sZkEwiBCG4gUNJKkx/xVniQu/NjA9eGX67/xk08F1V9+17/idrd0opNgsMZicro1yfgmJUgCGpwWTFboBwJZ'
      + 'Vg9WeiMQlnHLtDUYZ+RZVltSEl5/9AOnK28faCsptck20pI8fDucpqXzvhxclTIpRZlSTNtYmWz60+W4nnvPCTRXg4Rw71nasBYt'
      + 'axEbNF3zJEjxYUUTbgklX3G4a7VcwtAgS7609t4uPvTsWUMFRKF6O+W2EFkiOQOfDD38UJ87JnwGbnB3br6YQF11h/ATUSd5T5Hm'
      + '9Sa9gadl/q8vateRe1m+8EKQFfLxntf2d3FCaiDi9iM2Qj8SLbgVTOtrj4GFdejZEv8/xSwUS4t3gnzXj11+va2VrqE6x7sPRWzv'
      + 'a7ZxNzF5AZyPTbfE91Vj54vuQMYTaZ7mYgoFOlG5qsugWhF3mVyEgpDOYyf0LIjVT0yIuHDmLtDr/25O/yK/0QVDZNhMheDQneUb'
      + 'pTJKcAZXWFbNj3T7+Xc4J1rkZ+4eaKtwjqcBKjtNA2eNtHCzAjyMud9qUfmjJLYU+MR8JI9c6eW1IdU6HSLzUcNUZ3as3ZKpfTIy'
      + 'yeEdtVi55nXNNogMoeuAt0qIn3iHJs4FWTn7XLD3ELQgh75TlvfLytNHhWssb3NwgX9krLKHhLVzqpE+1RraHwIChhokV3s6/+QM'
      + 'H0Mn1P507QMqkwGNqTv9S5xXuHYzuIICTlMvqASnfavzHttSKhVbBi5WKI/9lelgWEkLMc+SClip00aaz4t7PTqxXCWYGkrvEy8T'
      + 'wbweqTsgu5HknQof3S/HikiRg5bOmon/IHZ2KRy7H97c97+4HeDJjvFFhmrcPwh4TPH+oTItQEimh9m7KoMsQAPirCjnUiUbRyqS'
      + 'd4XDh+mEtZJuYPD6onoxe4ael+YrSQMay8VKBQByyxTX4ef8nONLQaaI8lRUKovuTthmdpIyD8k8c67gdK0GjAH6zO3VhkhVnhj0'
      + 'dekgwDQaIcXeKdU/N8u6iAopoKPsdu3QyRCzULxGyegwSr0kGJN5QfpTLDf/X758XNUV5gzWtiaOzC3LrrN9RcWOKSMTc2FqGjDH'
      + 'ydlSUKgyjjr9sLOKWqrdjgXYUK+mY29cAoPRpzCQwRjN5IOejWbAN3IBbzuRrLgo5jbbU72GIloy/CbskzMBr3Um/I3TjqJxadMM'
      + 'jiRZNHBzxnRSq+YwfO8qs/V/Ixv2Db4/cVZoTh836Tlq8tKPOqiDXz9nSUe+yDLdLSpu5PP6kyerX9zzNBvqGdM6/u+WTZqABJfx'
      + 'qHrhl/owjcLEYCLjQiI8Y7diNTKQ3qfIoQburpNxLrj+zsZpmKy9fZXj7j462PyHCs37rkw+OxXyZWEOWk8oi45iZOQ+rXbnsBUc'
      + 'CrGcXDAlTQdiUwc9paEMVaiHAYhAnPw78Ui1uzB3LzoSjs7Ndp8NNdCaiWAMHqlcRvZ69luKUu1N06dfDcXX1eXKg/DL1gmuAdn2'
      + 'QSzVH6xNZdnu7sofwNvWLqOBW09UFF1nZavpevQH4K0/myhO/ANm9jB6nM+w+KTFIcbxeHm6kczUwMAOY3Tu04N4+MmbOZ2pWMiu'
      + 'rZM5WoNyZwJ9AepPlv7n79Xa9CVOMSWZimz27zka41yMRtqOfzZJzkMnuaYAKY1vM9Y0rMxwKaGNWBBBYH3LhJv08riE0DZvhiBZ'
      + 'LG+u43sh9oXcuGmrguFqfaNNiSwIcgdrAiH2OEDvF5NDopYaAS6I7Q9sbhkwg9zs/dCmqqv5hkC8mlvkihczJ4VZs7O+u3wizw3H'
      + 'RaUMnLj+uGZ1GdhDGwfSrnvJdIKNG0KfOrXmewbmGPTDQPAiYafnlJpuCMoQ/hyHFasGGwNq/6/fy7r4nR5q4hu1LNGBCywNHXuX'
      + 'AtGGNh5seNAc4AK69OUoPZ7ER71OS3o5XOa88AhveX/DEgTD529U3Nc0qlORNr9eTXDIYfwskKynSFbFQM4Cu7oWuAqVGFuFW1vz'
      + 'XoWcZ4m1hz9fU4wt4tt4zOIAwZqfXM4M8aDir4ZwVd2dtu5p61GwY9YCLh/g7eBTP73zu0fTX/CiMsvJ//B3txdVYKlAcUUWjqiK'
      + 'xYQz/a7j7GjGZ52A6fg6D3ZpAH/68SIt/eV3/7pVid34gOLZ+DoppOoxg4TSMaabNrz421twreiJnqVGlQ4wKJPCovc/0w13iPZ4'
      + 'poQjkiDXqr9qBd4ZES0AtQONZqwj0GDu7Efgh7y66P1km/523eBis+ZXhUCRV4CL6v71Lx7YIDzAPrscTQGBxV04GAJL5X+JkSr0'
      + 'mX1nagyMXF4mBZq+exqKbL85WFY5PYilumV4oUc9q6QLLcT38aZpU23rVWVDSsoSb71AlokNRCTNIZl8e8YFbMpIDFifuAsF8Gr+'
      + 'U0+mzCzPXb7y4JCTBM1pDOv1Au/iDgOU1ZitjB/wWuOJ/+pRFLYF3qplcAU1OrKS5yVQMGdShYIrVPRAMc7URPwqmV+x5tVLjQhB'
      + '5fuDE/4VXq7DFOZY9VpAi5pQfwwOWuiyAm8QzaIQUsOLtPDZ1a8CP8KAsXcUeHQIGoyu9MvM7WmRcQj2D8QJmy6tmij1cqPgNtJx'
      + 'UfTgzPib01NEStml/yS8h29De/OjL8BBqiL+4lW/9Y5S1JRKeIQf/cMhw7ompUNGy+EK4JmjotHHHotaAvm5akGjktKo5cweDe5S'
      + 'umoD7bkA+7D4B/Zr52apeMVyTyp+e2r1s+xK31HRsKr5bTEQhipmY4XdNS5ma0sJKYckslfB4zd9RnF92NgCuOOomRFme0pQBZJo'
      + 'AzsUb3WZNgOxgInMSgL0wRNV0F2lTxqzpgeMe38UgQGPBT456DziYQrrDPe/WdyKJuiPlpEcn1Kih1Pk6hCTqLIYCr/coz9ssraa'
      + 'xH/sn6/aLnW4Eyx2Rim+ly8GliKzmW7dInHtuKiP2vre7ULxgmUgwh0pkWBi/s56CO2lnZqVfSZfVa9pJIG9yNUIHwvNZY967j6B'
      + 'HfKJWAICBIFXHDdQxUK1YBZEjXXos5eSPdAoJ8vrfNpF4up/HGx5uqhDsV2L9YFv2M/l1MmaBAYgrtyTWQ6cKHwxfHng/LJ6d9iA'
      + 'QBY+kv7/S7F2Rs5j4Ggesuw45nEvFy2SGegbfMQOgKufLzm2JP9xfF760b7N/IJsq41Y6eQVrMJdelGFcc6NBayOtVTprcedSNKM'
      + 'BrfdPZqod3r6q8BHLLs97EjuNhf+9nQCp52Z6JP+qTyEZmMMRepB+pd93/s8eXRcIaBzoFPyJWyfnh9W4ROPMPCqr/X3lhFUKjb7'
      + 'xz5KXa4cj8JqdppElF1t93ujI4MjYtCLBG6hoBGG+IIH8UMMLr0LwUH0ogGRVrLgMnATKJ9uOACJWxmLuMdPfHfuoJZRYZowAoDU'
      + 'A35jgyATTD08qKHJfEFgRopo5q2ONUnf2B/6lY0G2e3oGdY37zOdcCKKu6J2NaqaiEoWD2gA0eVkCTKI2h0MCwCNTMwVgW7OM+5z'
      + 'ZTzJe8b6yb5afuqyROatAn8OEuuhN9FVmfsWDo6zVKotRxk4g5/JdbX0HdrR5/m5fUaCqfpwAJhh2fZLy4QTI8cK9Vr9s1tsbE4Q'
      + 'BiMOybYVGuaQl3ccpI7LgfahECNWLxfSDDkoKnEIyHZLzTfV0oRNbcSOI9HfYda3rWouvr6SxL6tYLN0hxhVo52p86e2pPPLt24r'
      + '4A2UwHFh61zFGZi33aZ8ok7n1FuP/cdGVteQwJ6Sm7LzdWGJVBHZ6Mtw5kOkWYnLGOPhDwUAIAnAXWxuXnmskDqCnPtmz0J+u7a2'
      + 'VEPsf2TNfcgutKqlbPt+q3oT7SAocPRvM5VSnfo/vGNGxIy3a+2Vqm3iyIw6ck1u184K08RWE1c+DBbqZvb6bdIx9AotMvuEEVL/'
      + 'Djg2WVjUc0pyASMCaLZHnzCjrdaPzpjzXbPUMWc2XGCmCadX/0Gbi29y9fpD4AgiJMUuYc4D6AUCVxinWm8RqTEx9etYp5+riJlA'
      + 'h0L/qJOonEiOe7OQI/pEmJA7WSm1ZTxYi33XYtywJ1kLbTp+PeeLtcfurC8ryx2UtWa7f/ct69EDh7mf9lR7RmxywARXlrDW0VNU'
      + 'o49G+p1Lr6M5NPepbQHp0gym1VWaPSt3HHmglld9kEAEE/wcMsk4ufxbFRED/anr/DL7mUZZxDgDjL1IYQHzsRO5aZuLinAP4e/5'
      + 'HzMoCAuDvysPWzD/5GQyOl+yNpW1Yp4G/Xwfxlv7b2jTmy61LhvvjYmgupI6vwn7vEE310pCYFwk6nT3QeX7oijuACsT7PYAKWjU'
      + 'In6HG9Jsev254gICcd5vl8xKW7y2dQUCgEAOtQuJGatL10FMtN5bMMzyzoS1EQBY+T5yMt6rX/Bd9SxVEEHkJd5PGw4JCGYJ93Iy'
      + 'YBe7L2VylE+l7G7ug5RXFGqdzuzv02lAPCcpXWcf/9r+Zz7pbANj3IsTMLQubhQ3m5RruyBOFwwdpze8vbEn+1iaN/dHRodyp6V+'
      + 'fapCZf72dbespfiOwbq6MqnL/EY8tYB1+8T+/T03xH+y5cHgtZO1o/5ngwv4mcPFHfpTlA3/7WblJie9cc1kLjAi6bYPM8twnQtM'
      + 'hP5etru99OubybVWShR51AGOzu3728Mv3iwQbszssAGr0iM5bJCN9Cnxpejo5gcZTxBXTQR6xBR2K8qG3dFUagbn189HxrEf+b0F'
      + 'Z7AVNFkPPJ/pFIGTQXZbrbg3v/sk4hLQVxeyqRq7KtqMj3SZ1d0oQf/mAGYii4RHL8y7m8inVgXdC4eyv9IAkwKJ8g+BYyvwxygc'
      + 'Xv8kKYnJWGyUZNLxXgiyiPcNorxG2i7u2dIfjY9XwaifSyZtYAjnroqlEcTYoTi+S+qaw+k9eB/eNZ4/5DXuFCdT49VF6aMjmIRR'
      + '0FFlLSVgMn7MZBVwdbbKJWJYT7ylGy+VewiMpqCAwr3Rgu0Xk5Ofh+/RHiJPy/o3ycibihys27LyQXACSMmo5OnsMaK//PESXEAf'
      + '972Sngze9Slo4c5MyfhDXwRIYEP5vrbiTlqgOIezrLRfmERRJH8jA+CwtO0+bP3K7JazM6qzAAAA';
  /* v145/item 164: imagem do jogo antes do bloco na tela inicial
     (opção 3 da prévia aprovada): o verso dele + 3 frentes como
     mãozinha, flutuando de leve (sobe/desce, ritmo e fase próprios
     de cada carta). De vez em quando uma frente sai deslizando
     pela direita, totalmente visível (sem fade/fantasma), fica um
     instante com uma a menos e outra diferente entra deslizando
     pela esquerda, surgindo da borda — sempre trocando enquanto
     estiver na inicial, sem repetir as visíveis; o verso fica
     fixo, só flutua. O nó é persistente, fora do $app (como o véu
     do pódio): redesenho da inicial (digitar o nome, expandir
     botões, trocar a cor) não reinicia a animação nem troca as
     cartas de repente. Fora da inicial ou com a aba oculta, pausa;
     movimento reduzido, tudo parado. Imagens já do jogo
     (cards-data.js + verso embutido), sem peso novo. Só interface. */
  function criarCartasInicio() {
    /* v158/item 177: o nome oficial mora logo acima das cartas,
       no mesmo nó persistente da inicial */
    var nomeOficial = document.createElement('h1');
    nomeOficial.className = 'inicio-nome-oficial oculta';
    var nomeImg = document.createElement('img');
    nomeImg.src = NOME_OFICIAL_IMG;
    nomeImg.alt = 'SEA SALT & PAPER';
    nomeImg.width = 550;
    nomeImg.height = 250;
    nomeImg.draggable = false;
    nomeOficial.appendChild(nomeImg);
    var caixa = document.createElement('div');
    caixa.className = 'inicio-cartas oculta';
    caixa.setAttribute('aria-hidden', 'true');
    var maozinha = document.createElement('div');
    maozinha.className = 'inicio-maozinha';
    caixa.appendChild(maozinha);
    /* frentes iniciais da prévia: caranguejo verde, sereia,
       pinguim rosa */
    var definicoes = [
      { classe: 'verso', id: null },
      { classe: 'f1', id: 36 },
      { classe: 'f2', id: 55 },
      { classe: 'f3', id: 52 }
    ];
    var slots = definicoes.map(function (def, i) {
      var slot = document.createElement('div');
      slot.className = 'inicio-carta-slot ' + def.classe;
      var img = document.createElement('img');
      img.draggable = false;
      img.alt = '';
      img.src = def.id ? CARDS.images[def.id] : VERSO_CARTA_IMG;
      img.style.animationDuration = (2.9 + (i % 5) * 0.45) + 's';
      img.style.animationDelay = (-i * 0.7) + 's';
      slot.appendChild(img);
      maozinha.appendChild(slot);
      return { el: slot, img: img, id: def.id };
    });
    $app.parentNode.insertBefore(nomeOficial, $app);
    $app.parentNode.insertBefore(caixa, $app);
    ui.inicioCartas = {
      el: caixa, nomeEl: nomeOficial, slots: slots, timer: null,
      timers: [], ocupado: false
    };
    return ui.inicioCartas;
  }
  /* pausa a troca e devolve qualquer carta no meio do deslize ao
     lugar (a tela está saindo/oculta, nada pula na frente dele) */
  function pararTrocaCartasInicio() {
    var c = ui.inicioCartas;
    if (!c) return;
    if (c.timer) clearTimeout(c.timer);
    c.timer = null;
    c.timers.forEach(clearTimeout);
    c.timers = [];
    c.ocupado = false;
    c.slots.forEach(function (slot) {
      slot.el.classList.remove('saindo');
      slot.el.classList.remove('entrando-de');
    });
  }
  function agendarTrocaCartasInicio() {
    var c = ui.inicioCartas;
    if (!c || c.timer || c.ocupado || movimentoReduzido() ||
        document.hidden || c.el.classList.contains('oculta')) return;
    c.timer = setTimeout(function () {
      c.timer = null;
      trocarCartaInicio();
    }, 2600 + Math.random() * 1600);
  }
  function trocarCartaInicio() {
    var c = ui.inicioCartas;
    if (!c || c.ocupado || movimentoReduzido() || document.hidden ||
        c.el.classList.contains('oculta')) return;
    var frentes = c.slots.slice(1);
    var slot = frentes[Math.floor(Math.random() * frentes.length)];
    c.ocupado = true;
    slot.el.classList.add('saindo'); /* sai pela direita, visível */
    c.timers.push(setTimeout(function () {
      /* instante com uma a menos; a nova nasce fora, à esquerda.
         Ids 1–55: as 4 sereias (55–58) têm a mesma imagem, então
         só a 55 entra no sorteio para não repetir a figura */
      var visiveis = frentes.map(function (s2) { return s2.id; });
      var nova;
      do { nova = 1 + Math.floor(Math.random() * 55); }
      while (visiveis.indexOf(nova) >= 0);
      slot.id = nova;
      slot.img.src = CARDS.images[nova];
      slot.el.classList.remove('saindo');
      slot.el.classList.add('entrando-de');
      requestAnimationFrame(function () {
        requestAnimationFrame(function () {
          slot.el.classList.remove('entrando-de');
          c.timers.push(setTimeout(function () {
            c.ocupado = false;
            agendarTrocaCartasInicio();
          }, 1000));
        });
      });
    }, 1500));
  }
  function mostrarCartasInicio() {
    var c = ui.inicioCartas || criarCartasInicio();
    c.nomeEl.classList.remove('oculta');
    c.el.classList.remove('oculta');
    c.el.classList.toggle('pausada', document.hidden);
    agendarTrocaCartasInicio();
    mostrarEspiadasInicio();
  }
  function esconderCartasInicio() {
    esconderEspiadasInicio();
    if (!ui.inicioCartas) return;
    pararTrocaCartasInicio();
    ui.inicioCartas.nomeEl.classList.add('oculta');
    ui.inicioCartas.el.classList.add('oculta');
  }
  document.addEventListener('visibilitychange', function () {
    var c = ui.inicioCartas;
    if (!c || c.el.classList.contains('oculta')) return;
    if (document.hidden) {
      pararTrocaCartasInicio();
      c.el.classList.add('pausada');
    } else {
      c.el.classList.remove('pausada');
      agendarTrocaCartasInicio();
    }
  });

  /* v151/item 170: espiadas na tela inicial (prévia aprovada
     preview-inicial-espiada.html). Só na inicial: os ícones dele
     sereia, tubarão (o de máscara de ladrão, critério "roubou"),
     caranguejo, barquinho e peixe espiam de canto, um de cada
     vez, só um pedaço na borda (nunca o ícone todo), inclinados,
     com a gracinha de avançar um pouquinho, meio segundo e
     voltam para fora. Primeira aos ~2,2s da chegada; as
     seguintes em intervalos aleatórios de 4,5–11s, lado e altura
     variando, sem repetir o mesmo ícone em seguida. Quem fica
     20s na inicial (clicar não reinicia a conta) vê o
     caracolzinho (critério "último") entrar lá embaixo e
     atravessar bem devagarzinho, da esquerda para a direita
     (~42s), e depois de um tempo ele passa de novo. Os ícones
     são os mesmos já embutidos do bônus extra (v150), sem peso
     novo. Nós persistentes fora do $app e relógios em
     ui.inicioEspiadas: redesenho da inicial não reinicia os
     tempos nem faz a espiada pular; fora da inicial ou com a aba
     oculta, os relógios e as animações pausam e retomam de onde
     pararam. Não recebe toque (pointer-events: none), fica
     abaixo do cabeçalho e dos modais; movimento reduzido, sem
     espiadas nem caracol. Só interface.
     v153/item 172: espiadas e caracol só com o "Bônus extra"
     LIGADO na inicial (a escolha guardada no aparelho vale ao
     abrir). Desligado, nada aparece; desligar no meio faz sumir
     o que estiver aparecendo (o caracolzinho vai desaparecendo
     onde está, no meio do caminho) e nada volta enquanto
     estiver desligado. Religar traz as espiadas de volta nos
     tempos de sempre; o caracolzinho obedece ao tempo de tela
     inicial — se os 20s já passaram, ele começa a atravessar
     ao religar. */
  var ESPIADA_ICONES = [0, 1, 4, 5, 6]; /* sereia, tubarão,
    caranguejo, barco, peixe — índices em BONUS_EXTRA_CRITERIOS */
  var CARACOL_ICONE = 10; /* mais vezes em último */
  function criarEspiadasInicio() {
    var caixa = document.createElement('div');
    caixa.className = 'inicio-espiadas oculta';
    caixa.setAttribute('aria-hidden', 'true');
    var imgEspiada = document.createElement('img');
    imgEspiada.className = 'inicio-espiada';
    imgEspiada.draggable = false;
    imgEspiada.alt = '';
    var imgCaracol = document.createElement('img');
    imgCaracol.className = 'inicio-caracol';
    imgCaracol.draggable = false;
    imgCaracol.alt = '';
    caixa.appendChild(imgEspiada);
    caixa.appendChild(imgCaracol);
    document.body.appendChild(caixa);
    ui.inicioEspiadas = {
      el: caixa, imgEspiada: imgEspiada, imgCaracol: imgCaracol,
      ativo: false, rodando: false,
      ultimoIcone: -1, ultimoLado: null,
      espiando: false, animEspiada: null, jaEspiou: false,
      sumindoEspiada: false, sumindoCaracol: false,
      restanteEspiada: 2200, timerEspiada: null, armadoEspiadaEm: 0,
      caracolAndando: false, animCaracol: null,
      restanteCaracol: 20000, timerCaracol: null, armadoCaracolEm: 0,
      /* tempo acumulado na tela inicial (visível), ligue ou não o
         bônus — é ele que manda no caracolzinho dos 20s */
      tempoInicial: 0, inicialDesde: null, proximoCaracol: 20000
    };
    return ui.inicioEspiadas;
  }
  function armarTimerEspiada(e) {
    if (e.timerEspiada || e.espiando) return;
    e.armadoEspiadaEm = Date.now();
    e.timerEspiada = setTimeout(function () {
      e.timerEspiada = null;
      espiarInicio();
    }, Math.max(0, e.restanteEspiada));
  }
  function tempoInicialAtual(e) {
    return e.tempoInicial +
      (e.inicialDesde !== null ? Date.now() - e.inicialDesde : 0);
  }
  function iniciarRelogioInicial(e) {
    if (e.ativo && !document.hidden && e.inicialDesde === null) {
      e.inicialDesde = Date.now();
    }
  }
  function pararRelogioInicial(e) {
    if (e.inicialDesde !== null) {
      e.tempoInicial += Date.now() - e.inicialDesde;
      e.inicialDesde = null;
    }
  }
  function armarTimerCaracol(e) {
    if (e.timerCaracol || e.caracolAndando) return;
    /* espera o que falta para o tempo de inicial da próxima
       travessia; se já passou (religou o bônus depois dos 20s),
       começa já — só espera o fade de um desligar recente */
    e.restanteCaracol = Math.max(0,
      e.proximoCaracol - tempoInicialAtual(e));
    if (e.sumindoCaracol) e.restanteCaracol =
      Math.max(e.restanteCaracol, 500);
    e.armadoCaracolEm = Date.now();
    e.timerCaracol = setTimeout(function () {
      e.timerCaracol = null;
      caracolInicio();
    }, e.restanteCaracol);
  }
  /* pausa relógios e animações no meio, guardando quanto falta
     de cada espera — retomar continua de onde parou */
  function pausarEspiadasInicio(pararRelogio) {
    var e = ui.inicioEspiadas;
    if (!e) return;
    if (pararRelogio) pararRelogioInicial(e);
    if (!e.rodando) return;
    e.rodando = false;
    var agora = Date.now();
    if (e.timerEspiada) {
      clearTimeout(e.timerEspiada);
      e.timerEspiada = null;
      e.restanteEspiada = Math.max(0,
        e.restanteEspiada - (agora - e.armadoEspiadaEm));
    }
    if (e.timerCaracol) {
      clearTimeout(e.timerCaracol);
      e.timerCaracol = null;
      e.restanteCaracol = Math.max(0,
        e.restanteCaracol - (agora - e.armadoCaracolEm));
    }
    if (e.animEspiada && e.animEspiada.pause) e.animEspiada.pause();
    if (e.animCaracol && e.animCaracol.pause) e.animCaracol.pause();
  }
  function retomarEspiadasInicio() {
    var e = ui.inicioEspiadas;
    if (!e || !e.ativo || document.hidden) return;
    iniciarRelogioInicial(e);
    if (e.rodando) return;
    /* v153/item 172: sem o Bônus extra ligado, nada aparece —
       o tempo de inicial continua contando para o caracol */
    if (!ui.bonusExtraCriar) return;
    if (movimentoReduzido()) { cancelarEspiadasInicio(); return; }
    e.rodando = true;
    if (e.animEspiada && e.espiando && e.animEspiada.play) {
      e.animEspiada.play();
    }
    if (e.animCaracol && e.caracolAndando && e.animCaracol.play) {
      e.animCaracol.play();
    }
    armarTimerEspiada(e);
    armarTimerCaracol(e);
  }
  /* movimento reduzido ligado no meio: some tudo e as esperas
     recomeçam do próximo intervalo quando ele desligar */
  function cancelarEspiadasInicio() {
    var e = ui.inicioEspiadas;
    if (!e) return;
    pausarEspiadasInicio();
    if (e.animEspiada) {
      e.animEspiada.onfinish = null;
      if (e.animEspiada.cancel) e.animEspiada.cancel();
      e.animEspiada = null;
    }
    if (e.animCaracol) {
      e.animCaracol.onfinish = null;
      if (e.animCaracol.cancel) e.animCaracol.cancel();
      e.animCaracol = null;
    }
    if (e.espiando) {
      e.espiando = false;
      e.imgEspiada.style.visibility = 'hidden';
      e.restanteEspiada = 4500 + Math.random() * 6500;
    }
    if (e.caracolAndando) {
      e.caracolAndando = false;
      e.imgCaracol.style.visibility = 'hidden';
      e.proximoCaracol = tempoInicialAtual(e) + 20000;
    }
  }
  /* v153/item 172: desligou o Bônus extra — some o que estiver
     aparecendo (fade onde está, inclusive o caracolzinho no meio
     do caminho) e nada volta enquanto estiver desligado */
  function sumirImgEspiada(e, img, anim, campo) {
    if (!img.animate || movimentoReduzido()) {
      if (anim) { anim.onfinish = null; if (anim.cancel) anim.cancel(); }
      img.style.visibility = 'hidden';
      img.style.opacity = '';
      return;
    }
    e[campo] = true;
    if (anim && anim.pause) anim.pause();
    var fade = img.animate(
      [{ opacity: 1 }, { opacity: 0 }],
      { duration: 450, easing: 'ease-out', fill: 'forwards' });
    fade.onfinish = function () {
      e[campo] = false;
      if (anim) { anim.onfinish = null; if (anim.cancel) anim.cancel(); }
      fade.cancel();
      img.style.visibility = 'hidden';
      img.style.opacity = '';
      /* religou durante o fade: retoma os tempos daqui */
      if (e.ativo && e.rodando && ui.bonusExtraCriar) {
        armarTimerEspiada(e);
        armarTimerCaracol(e);
      }
    };
  }
  function atualizarEspiadasBonus() {
    var e = ui.inicioEspiadas;
    if (!e || !e.ativo) return;
    if (ui.bonusExtraCriar) { retomarEspiadasInicio(); return; }
    e.rodando = false;
    if (e.timerEspiada) {
      clearTimeout(e.timerEspiada);
      e.timerEspiada = null;
    }
    if (e.timerCaracol) {
      clearTimeout(e.timerCaracol);
      e.timerCaracol = null;
    }
    e.restanteEspiada = e.jaEspiou ?
      4500 + Math.random() * 6500 : 2200;
    if (e.espiando) {
      e.espiando = false;
      var animE = e.animEspiada;
      e.animEspiada = null;
      sumirImgEspiada(e, e.imgEspiada, animE, 'sumindoEspiada');
    }
    if (e.caracolAndando) {
      e.caracolAndando = false;
      var animC = e.animCaracol;
      e.animCaracol = null;
      /* proximoCaracol fica vencido: religar recomeça a travessia */
      sumirImgEspiada(e, e.imgCaracol, animC, 'sumindoCaracol');
    }
  }
  function mostrarEspiadasInicio() {
    var e = ui.inicioEspiadas || criarEspiadasInicio();
    e.ativo = true;
    e.el.classList.remove('oculta');
    retomarEspiadasInicio();
  }
  function esconderEspiadasInicio() {
    var e = ui.inicioEspiadas;
    if (!e) return;
    e.ativo = false;
    pausarEspiadasInicio(true);
    e.el.classList.add('oculta');
  }
  function espiarInicio() {
    var e = ui.inicioEspiadas;
    if (!e || !e.ativo || e.espiando || e.sumindoEspiada ||
        !ui.bonusExtraCriar) return;
    if (document.hidden || movimentoReduzido()) {
      e.restanteEspiada = 4500 + Math.random() * 6500;
      e.rodando = false;
      return;
    }
    e.espiando = true;
    e.jaEspiou = true;
    var idx;
    do {
      idx = ESPIADA_ICONES[Math.floor(Math.random() *
        ESPIADA_ICONES.length)];
    } while (idx === e.ultimoIcone);
    e.ultimoIcone = idx;
    var lado = Math.random() < 0.5 ? 'esq' : 'dir';
    if (lado === e.ultimoLado && Math.random() < 0.75) {
      lado = lado === 'esq' ? 'dir' : 'esq';
    }
    e.ultimoLado = lado;
    var altura = 16 + Math.random() * 52; /* % da tela, varia */
    var mostra = 34 + Math.random() * 22; /* % do ícone: nunca todo */
    var inclinacao = (lado === 'esq' ? 1 : -1) *
      (8 + Math.random() * 14);
    var img = e.imgEspiada;
    img.src = BONUS_EXTRA_ICONES[idx];
    img.style.top = altura + 'vh';
    img.style.left = lado === 'esq' ? '0' : 'auto';
    img.style.right = lado === 'dir' ? '0' : 'auto';
    var fora = lado === 'esq' ? -102 : 102;
    var dentro = lado === 'esq' ? -(100 - mostra) : (100 - mostra);
    var virar = lado === 'dir' ? ' scaleX(-1)' : '';
    function fimEspiada() {
      img.style.visibility = 'hidden';
      e.espiando = false;
      e.animEspiada = null;
      e.restanteEspiada = 4500 + Math.random() * 6500;
      if (e.rodando) armarTimerEspiada(e);
    }
    if (!img.animate) { fimEspiada(); return; }
    img.style.visibility = 'visible';
    e.animEspiada = img.animate([
      { transform: 'translateX(' + fora + '%) rotate(' +
          inclinacao + 'deg)' + virar, offset: 0 },
      { transform: 'translateX(' + dentro + '%) rotate(' +
          inclinacao + 'deg)' + virar, offset: 0.32,
        easing: 'cubic-bezier(.3,1.4,.5,1)' },
      { transform: 'translateX(' +
          (dentro + (lado === 'esq' ? 4 : -4)) + '%) rotate(' +
          (inclinacao * 0.4) + 'deg)' + virar, offset: 0.48 },
      { transform: 'translateX(' + dentro + '%) rotate(' +
          inclinacao + 'deg)' + virar, offset: 0.62 },
      { transform: 'translateX(' + dentro + '%) rotate(' +
          inclinacao + 'deg)' + virar, offset: 0.74 },
      { transform: 'translateX(' + fora + '%) rotate(' +
          inclinacao + 'deg)' + virar, offset: 1,
        easing: 'cubic-bezier(.5,0,.8,.4)' }
    ], { duration: 1900, fill: 'forwards' });
    e.animEspiada.onfinish = fimEspiada;
  }
  function caracolInicio() {
    var e = ui.inicioEspiadas;
    if (!e || !e.ativo || e.caracolAndando || e.sumindoCaracol ||
        !ui.bonusExtraCriar) return;
    if (document.hidden || movimentoReduzido()) {
      e.rodando = false;
      return;
    }
    e.caracolAndando = true;
    var img = e.imgCaracol;
    img.src = BONUS_EXTRA_ICONES[CARACOL_ICONE];
    function fimCaracol() {
      img.style.visibility = 'hidden';
      e.caracolAndando = false;
      e.animCaracol = null;
      e.proximoCaracol = tempoInicialAtual(e) + 20000;
      if (e.rodando) armarTimerCaracol(e);
    }
    if (!img.animate) { fimCaracol(); return; }
    img.style.visibility = 'visible';
    var largura = window.innerWidth;
    var passos = [];
    var n = 28;
    for (var i = 0; i <= n; i++) {
      var p = i / n;
      passos.push({
        transform: 'translateX(' + (-80 + p * (largura + 160)) +
          'px) translateY(' + (i % 2 ? -2.5 : 0) + 'px) rotate(' +
          (i % 2 ? 2.2 : -2.2) + 'deg)',
        offset: p
      });
    }
    e.animCaracol = img.animate(passos,
      { duration: 42000, easing: 'linear', fill: 'forwards' });
    e.animCaracol.onfinish = fimCaracol;
  }
  document.addEventListener('visibilitychange', function () {
    var e = ui.inicioEspiadas;
    if (!e || !e.ativo) return;
    if (document.hidden) pausarEspiadasInicio(true);
    else retomarEspiadasInicio();
  });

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
    marcarTelaAtual('na-convite');
    esconderCartasInicio();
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
    marcarTelaAtual('na-inicio');
    atualizarInicioExpandido();
    mostrarCartasInicio();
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
      /* v152/item 171: "Bônus extra" (opção A da prévia aprovada) —
         faixinha baixa e discreta grudada embaixo do botão Criar
         uma sala, texto e chave juntos no meio; ligado, o texto
         acende dourado e a chave desliza. A chave continua
         tocável mesmo sem nome (só o Criar fica cinza). */
      '<div class="criar-unidade">' +
      '<button class="botao grande inicio-opcao opcao-criar" ' +
      'data-action="criar-sala"' +
      attrsExigeNome('aviso-nome-inicio', nomeSalvo) +
      '>Criar uma sala</button>' +
      '<button type="button" class="bonus-extra-opcao' +
      (ui.bonusExtraCriar ? ' ligada' : '') +
      '" data-action="alternar-bonus-extra" role="switch" ' +
      'aria-checked="' + (ui.bonusExtraCriar ? 'true' : 'false') +
      '" aria-label="Bônus extra">' +
      '<span>Bônus extra</span>' +
      '<span class="bonus-extra-interruptor" aria-hidden="true">' +
      '</span></button></div>' +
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
        '<p class="carta-ampliada-acao dupla-ampliada-acao">' +
        esc(cardActionText(parAberto[0])) + '</p>' +
        '</div></div>';
    }
    return html;
  }

  function renderLobby() {
    marcarTelaAtual('na-sala');
    /* QR aberto na sala: atalhos/rodapé cedem lugar (CSS) pra
       código, QR, quem já entrou e Começar caberem sem rolar */
    document.body.classList.toggle('sala-qr-aberto', !!ui.qrAberto);
    esconderCartasInicio();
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
    marcarTelaAtual('na-mesa');
    esconderCartasInicio();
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
      /* v146: quem descartou já vê a carta na pilha; tocar nela
         continua reabrindo a escolha dentro dos 3s */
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
              : esperando
              ? ' (toque para colocar o descarte aqui; segure para ampliar)'
              : mirar
              ? ' (toque para mirar o descarte aqui; segure para ampliar)'
              : ' (toque para ampliar e ver o que ela faz)') + '">' +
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
            id + '" aria-label="' + esc(cardLabel(id)) +
            ' (toque para ampliar e ver o que ela faz)">' +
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
            '" aria-label="' + esc(cardLabel(id)) +
            (view.yourLastJoinedId === id
              ? ' (última carta juntada à sua mão; toque para ampliar)'
              : ' (toque para ampliar e ver o que ela faz)') +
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
            'data-action="desfazer-escolha-fica" data-id="' +
            tracejadaId + '" ' +
            'data-longpress-card="' + tracejadaId + '" ' +
            'aria-label="' + esc(cardLabel(tracejadaId)) +
            ' (escolhida, ainda não decidida de vez; ' +
            'toque para ampliar e ver o que ela faz)">' +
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
            '" data-action="ampliar-carta" data-id="' + id +
            '" data-longpress-card="' + id + '" aria-label="' +
            esc(cardLabel(id)) +
            ' (baixada; toque para ampliar e ver o que ela faz)">' +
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
        /* v118/item 136 + v147/item 166: encerrar a partida aqui
           mesmo, sem atingir a meta e sem outra rodada — qualquer
           jogador; a confirmação abre no meio da tela, fundo
           borrado atrás */
        (view.phase === 'playing' || view.phase === 'roundEnd'
          ? '<div class="placar-encerrar">' +
            '<button class="botao alerta" ' +
            'data-action="encerrar-partida">Encerrar partida</button>' +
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

  /* v149/item 168: nomeHtml (na cor do jogador) declara quem
     encerrou a rodada logo na primeira linha do resumo dela —
     na tela de fim de rodada e na revisão pelo placar. Sem nome
     (rodada antiga sem o dado, baralho acabado, sereias), fica
     só o motivo, como antes. */
  function roundReasonText(reason, betWon, encerrada, nomeHtml) {
    return reason === 'encerrada'
      ? 'Partida encerrada no placar' +
        (encerrada && encerrada.nome ? ' por ' + encerrada.nome : '') +
        ', sem atingir a meta. ' +
        (encerrada && encerrada.rodadaEmAndamento
          ? 'A rodada em andamento não pontuou; vale o placar das ' +
            'rodadas encerradas.'
          : 'Vale o placar como está, sem outra rodada.')
      : reason === 'stop'
      ? (nomeHtml
          ? nomeHtml + ' encerrou a rodada. ' +
            'Cada um pontuou as próprias cartas.'
          : 'Encerrada na hora: cada um pontuou as próprias cartas.')
      : reason === 'ultima-chance'
        ? (nomeHtml
          ? nomeHtml + ' pediu mais uma vez de cada e ' +
            (betWon
              ? 'ganhou a aposta: somou as cartas e o bônus de cor; ' +
                'os outros ficaram só com o bônus de cor deles.'
              : 'perdeu a aposta: ficou só com o bônus de cor; ' +
                'os outros pontuaram as cartas.')
          : (betWon
            ? 'A aposta foi ganha: quem apostou somou as cartas e o ' +
              'bônus de cor dele; os outros ficaram só com o bônus de cor deles.'
            : 'A aposta foi perdida: quem apostou ficou só com o ' +
              'bônus de cor dele; os outros pontuaram as cartas.'))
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
      return j.slotFinal !== 'linha';
    }).map(function (j) {
      return '<div class="podio-lugar slot-' + j.slotFinal + ' pos-' +
        Math.min(j.posicaoFinal, 4) + '">' +
        (j.posicaoFinal === 1
          ? '<div class="podio-coroa" aria-hidden="true">👑</div>' : '') +
        '<div class="podio-avatar" style="background-color:' +
        playerColorInfo(j.color).hex + '" aria-hidden="true">' +
        inicial(j.name) + '</div>' +
        '<div class="podio-nome">' + nomeCorHtml(j.name, j.color) +
        '</div>' +
        '<div class="podio-base">' + j.posicaoFinal + 'º</div></div>';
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
        return a.posicaoFinal - b.posicaoFinal;
      }).map(function (j) {
        return j.posicaoFinal + 'º ' + j.name + ', ' + j.totalFinal +
          ' pontos';
      }).join('; ') + '. Toque para ver o resultado');
    veu.innerHTML =
      '<div class="rev-palco">' +
      '<div class="rev-titulo-empurrada"><h2 class="rev-titulo"></h2></div>' +
      '<p class="rev-subtitulo"></p>' +
      '<div class="rev-podio-vao"><div class="podio rev-podio">' +
      '<div class="podio-palco">' + confetes + lugares + '</div></div></div>' +
      '<div class="rev-linhas">' + linhas + '</div>' +
      '<div class="rev-bonus" hidden></div>' +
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
    pt.bonusEl = veu.querySelector('.rev-bonus');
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

  /* Ícones do bônus extra enviados por Alexandre (icones-bonus/),
     recortados e reduzidos para WebP 160px, embutidos como data
     URLs na mesma ordem de BONUS_EXTRA_CRITERIOS. */
  var BONUS_EXTRA_ICONES = [
    'data:image/webp;base64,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',
    'data:image/webp;base64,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',
    'data:image/webp;base64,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',
    'data:image/webp;base64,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',
    'data:image/webp;base64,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',
    'data:image/webp;base64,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'
      + 'AAAA',
    'data:image/webp;base64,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'
      + 'AAAAAAA=',
    'data:image/webp;base64,UklGRlgsAABXRUJQVlA4WAoAAAAQAAAAnwAAngAAQUxQSO0LAAABDARt2ybhD/tbe/0EImICaA2T2DUyHBRzUGnktH7KZ/gLCkZz'
      + '9gQcARZaueziDds+Q5L8/7vvV0T2WOvdwdu2bdu2bdu2bZtr27btWQ0yI+L1yno9qKzqUvfjiJgAypEkSZIjmS/YAQf4giZQARrO'
      + 'fS1zfVWY9Rx5VFZk1rwjYgIwQ0lCACFAYhFKkhXW3x5BuFiRCvc67bxHYU5kkRK5+9GlHL4TKyEXI1LN/dm3bGu/W80FYjFa4VO+'
      + 'LaV6+3tlTjg2ng4Z8cKmaUpO9fUvRlxMUEIMgoD7XGFNLiU36dL7IkgIQcjRLYgEKEHQybjHkd5of6n9kPVEJ0NgH8GFh6GKALDs'
      + 'Do956Ud+9v9DzvFi3Zr9zL1+/YW3PP1+uwUAjEEIdi8UlBAFwC6PfM8vD7+s9s5iQxbvt5vO2vNLz7xNBBCrIAsIJQJYdo+Xf+e4'
      + 're7e5pRSysWGLqmum0bdPV+y5ycfvyuAWIUFQoIAqx758X2vyN4rqclF1Uao/SWnJrXu9Vm/edkmACEKOesYAdzlo8dsc9e6TkVN'
      + '1UZipgNLarK7X/SrF20AWM04RmDVs35/lXtpmlxUVW3Itm3nYWp9/TmlnvfO/8nTViGEEZGzgAHY9c2H1a5NKtptQ7bz6lczVdP+'
      + '3KSe1wc/G5AwGkw/A7DbR05/Pu/XBwEFvVZ37Yzt9ni9/+VhgMgIZmAgVr7pLG9v9y2C/bYPKR8P3/rXxwBBOFsoFeLLT3Cvc0QE'
      + 'oKMcZ4mk4unP9wMiSc6OQDzw/603qWhEAKodDhxhE7OU/YavrkclJDkjIlZ99AavG+2n7HMgB5k22U99ClCR5Cyg4AFHeqmLqqpV'
      + 'Pb6i1uy2/ry9d9Nn16IKxAwMwOuu9TqrqtrAJI42M1VNyQ5+OCSSnLaI5V8qudZ+G+jxHNK2rZlp3m6bPzqHOUy5CO79P21SKUHQ'
      + 'dAURWuqm/ettETlVAXj91V4XVet1CWCqpfYLnwchQHI6Ilb+wC2p2rBmpOqhRX9y/QAiu6cgYJc9PRcbbFYyWGvbYr23oQoiQnLi'
      + 'BDsf6I3aQNNSN6vazS9HFaZCsG4/b2yw2cyr5cbXYC6IyKQJ1v3LGxvYTnK6NuebX4O5EEbHEQlX/Mkb7WonO5+lsuWVWBI4ssES'
      + 'Xn56CaquTnO57nmoZKIY8SMuj5lMZZrtuhcgkhMU8ca4PqLm6lqztvQ2PxEBE8uIx27d7jGL+fqzn7aHCMnJCNz9dL9FUJqffaRo'
      + 'i38DkSQzMMQ/eRPBLO5LqnbLw1GRfEkQ8TpvtOacOILD2uJ7Lg8yEQF3vEyzUjrNfhKY5vwOVJPAwD96sk5XmsByvvTuiCTHFfDy'
      + 'klSnjBHHY1b7PqskjC1w47mW1QycOAP7NNPGv8MoYyEZ8E1v1Mxw6YxozTS3r0AcU4UHbs7FzNrFj7Ls56yncBwSqr94ozr7HNKa'
      + 'WfZPIoyBrPDUuikLwlgzK70Lb0UZg8Sle/aaoja7OMI6s38ccQwVnp1uW6xMGKfF9nrGTuToQvVfv0UArho8RGFrX4gwsognbc/b'
      + '6jii+vC/U0ZFWba3pwjAhY+jQW/z3SAjCnhKKhosbnzL4h9FGNkvPFn1jKShftRKciSCTZf1Sp/n3DJrnoAwkojX9Ip1n1Jn9p9y'
      + 'JAz4nefFgJXeBRvA+RAU7HyG6yIA01xegDAc+yOe2Njgc7PGf8IAchA7K3zG87SwmtyeswdkGPQFWba3l2lZK2aa2hcjEt1kR8Sd'
      + 'LujpYqHx7w/XLxHP3V4GeOpF9mNWkRyOEV/xNHuYxLR3zZ0hGEpElu3da2YHBQJzqBZ7PiKHC7jtOSWrdjCfdE5hmvzTiBiuwqNv'
      + 'SkVtEaCZWfK/SeB8PuZ1l0ucqjXT7OfuhnkE+bvXambtGum0Ta6izSMQhgqy7qheUrN2aJjHDlqpTbX4qxCHkYi7XlyytfNwIjqd'
      + 'wzT55wehr8ITt6ai1s7OPSi5LPlfEDjMHF8d1whYD7NkP2qZDLUM73teg3VlNzNtN98BcYg57LTn8x7gemyTzIr/ZyfEDrDC/fbp'
      + 'bYCfCMt+5B1QESCFLz7PcyzJSTu08fMfg0Aw4J1be41+PrTxre8MYMCrtuZGlc+GqTbZv7dCGP6n21Q1lgWQzAaVetsNd4Hg+ddb'
      + 'rWVNIM0JTNN2/+qcQPDky7wuEcBCnMgG56SfDhQg4L4neN6WJL35ctu8G0EIIGLT7/MjYi3NfLSLX/0SxMA+Vliyz/MWAQ3WoS1y'
      + '0NTcO/wBCMIuLsGnntcegHWI+VRL2XpfVCQ6yYpv4BoAHaxDSnfCIFq5d+FGkUFghec+rlssCnEgjLGiqslPWIehIh55S5qHSx0y'
      + 'vGevSoYKuOsVJfdZA1aSudX4TxFJDBLsfJol1cWBqmryT85H4j7eqC0esr0aUYZhxLe97kD09LJd+0AEYpgKL7W6dIAnXivJj1kD'
      + 'wbAMeMDmPIjza/xHCMOQDNjtDBvkZ+CtqDgESBH+29MiQDDTnLc8FnEoEBGf9WYAZ2alPe/WCOQwQMDj66JdlnBiyfdZGoTkUIKd'
      + 'TvcylMBpNf4ZVCQxLCn4hecuzq7oTQ9HnA8Q8fI2dTktLADMsh+1iiQxT8Edr2x1wQNMk38WESOU+H8vU6YsQFW76SGQUUR8wNPU'
      + 'zQ9Y9v/PCUYZcLfrW13gQK34mxFHAuGfPS0CtHfZrSGjiXh+mzVOTSX7bxAwWsG6M3o5KE8KULVnIY4IER/yOiLAsxI2P2oFMWrh'
      + '7ufaYwqWQDW29pUII0PEh/xakApYyeP12DXk6ETWn6e5qLWTjWtou3rvQMAYIz7gtU7cKq0/907bhRwHZYeT2mRmU8YUdPmbEDHW'
      + 'iJeURrVdeKgmP3h54FjIsOT/nqYMpyxUc34yKow54mFbstrCZI1/XwLHhYDveDMvIBcwR/bT96CMT7jHeaY2HKXkKfOJadn6JASM'
      + 'nYx4k6dR4PKyfxYRE0gJS/fyZPRoMnEUx2Q/cnXgRDDgrle1eSKBGdS2PAABk8mIF2jaAFrZxx1oZtnfh4hJZYUv+bVgEs1mZsn/'
      + 'WQVODBjmfvl6BZyHTGZmyY9ZT8HEEiJL/3u9AbtIApgs+Sm3gWCihV9+vd6AfbAHdlEfwQHZT74DAiZcsOSPnuYnwFFW3I/jLfvZ'
      + 'd0J8yYaA1Qd4YzYCd9EDw2Cctbm9+TGoMKFg4xmexifuc4TAqLa025+PinzJh4B7X+Z5HozoplbdATjQOnNvy/MRQUwZ8cArPA3F'
      + 'cZIEpDv51uciYmoDHnS+J7U+pH6EWejUxq9+GiKmlxF32N+t2NAejWoGi5z9wHshYqojln/sFm9UlYjCnLgXpUtKrS19fjkipjwE'
      + 'PPF8316036ydftq27dDt7QXPhwRMO6XCXQ70uillJkClNSvJ97kTAjH9ZIW132ysTmX6qPa1Sf1bqxExC0lWguef3Ct11llhmvym'
      + 'N4MBs5GUWGHDJ89zTdNFs9XsfuiDEQWzQ2ROcKev3+ClzIM0tCMo2f3id61AJDkzSEqogIft665FbfgctCPuN/fLvrAejCQxM9kp'
      + 'AUteeXTrlotqXxSMQymoRrnd7q+vp7//1kAkAHCWoD8QK5/zrxvcmqZof5+NrO0ya037c2qSl+PesiMQiJkdCXno105rerlJpaj2'
      + 'mY3GhlXVkpta/ZZ/P281EIhZLlGADa/fb4u3qUmly2w8WlLdtJ7P/tHjIhCI2U4yBmD5475zwnZ3zamoWWtmLcAILalR93T+b166'
      + 'HghRiNlHShWAnZ/2jSM3u7tbzrmUEgAdplpKTsncfcsx33jeJgAxCDnrOFDiXABW3/d1Pz7savP+nhEb1IpazzvrM/7wvkesARBj'
      + 'YOeM6ydIUqSqBMCS2z71nd/+93EXXn/h9XWDwtx927UXHvvnr7714TsCQIzCbiycBCkhBqJ/9fo7fv32/f/XG2GW/X9vfPL97rj7'
      + 'CvSHGIVDLiAA2C8SQiA61+zjtWnjey1Bp4QQ2IuFnBQJFW53ZpuSXnwXzIUgJBadEU/eVm9PL0RFLE4Z8UXvfRtRFisQWf3dX6xl'
      + 'ILlIoVAihCQWpyQlhsAZAwBWUDggRCAAADBlAJ0BKqAAnwA+WSCNRSOiIRtcZlQ4BYS2AGc42P9A6WLInbPyf/nPuWVJ+qfez+w/'
      + '+j/dchlSnlNcn/7D+1fkf84f8x/pvYp+f/+l7gX6d/7D+5f4/2svVH+4X/A9gP9V/tf/k/zPu4/7H/e/2b3Lf13/VfsB/gPkA/on'
      + '98/63tgepT+7PsE/sF/5/Z4/4n/v/4vwcf1v/cftR8Bn9I/u3/l/P/5AP+96gH/q9QDsdf5T+IH6LfHLxw/GfjR+5nrb5KPd3t7/'
      + 'Y/b0zD9Wup98u+/H7D/BemP/K8Tfkj/meoR+Of0P/O7/ntX+X/6vqF+5H1L/eeJbqj+Ev937gH6tf83ys/Df/Cf7z9m/gC/mf97/'
      + '8P+D91/+y/8f+t/y/px/Qf8t/5v8x/pvkF/l/9d/6f9/9rX/4e6n9wPZW/Zh2u9iA8jURIOt3sn79X+GbkRgNhHFbuZR5DYuJDwS'
      + 'eDd4rreFVLdkbp5WFkB/pQ89540tHj/+PNgXi70mY4C+iezATVr76Yy1E2dgSxwnm1Mh6FrkuJtNQ5FMoOMH2obI0IPr/TLCGZnY'
      + 'ziU3uLNJjpW/xsl/NudWRhYgC+1dXWcmpHmgQnlCe0wFPBUwssMbeV80ISu/CklsgftBDaOxQss8hGb/qmlTxskjVnLEn25/8iNa'
      + 'vb6pGPQT+sOWN/BKL3/Aym7hjtCCZIqNXeONcrqqRtlNVFLiJbBys1fcAAItdtQNqcHpFhd6INTudsneAgt0v9pocGV8iNic6FXk'
      + 'yMVadFsWnT+vLgSxv6Ya6STM2LMtqbjowP3nj0ca1LbFkRDx21Sdi/lw8Blq/EinQrkABif+JAWHRzaofGDxwx0wlZma214kab/h'
      + 'FnMGVjaLQIAHQwJGvbC435H/WcRS1Vw7pv+X3WeTxJ5AsMevT8en7qG7bkjWhKXeZ/uZ0DXry4XXTMidCZ+7JJp5ldB627Bj9KC8'
      + 'a6Cb8IQlG9059uusZNb/Jubcp9rJwgCGSEJsc0G8nOf34RMztnzA1feEx/av0JN/mWAgJOmbbK6x46hesPdWF+KfgfpCH14OYqZP'
      + 'PJlNQFOiJbOnUxGIfqL76hwAAP7+0BwV+gYf4J5aFP8B2B5F2Db86gzDuhU/RGhqgjlOUSuRezYJTvgLHW6KPA7NP+ePCilTjQo0'
      + 'UYDgM/MxvjqfMSaAu/mGveYPtKdyyPslpet31uQeVN/4J0ULiDQtfoPZa7+0ZWh8F5gpkw2dx9s770hU3MXcjyFRRgiTy7L2ILCV'
      + '7OlEDriWoBeqh76RVgm43b1U4sAIIoQXBp1rwHruC4EzkgOYO0SoX4FndLJYqZm+PDTFl7SzzL4uZE1Wq6hnwr4KWrP1a8eoZFi+'
      + 'Adds3tODcd0aNRwhKhiipdaZDhHNVoVWZfImqCfHPWl0OlTQG1XicmK/PXdh2ZNjO7c2mSxpJOZot+apV9cxiH6cNXzKkm7kLmXs'
      + 's4hOMWqJXXOIUGvKZgX82OPQ5Te5pgVoV1PW2HeTd/Ca0pSfGs8GOi060J9+LmACVVnOI+t3kZ94+GwH5lop9qL30/eW+BYml7sN'
      + 'SE//As0ezbmjuLTftd9tQFVwaM9kdd937xUWf1M8xkMUH9CQ9vuBOmwX88sdnYIKNU29NathoDcPCRA16LGm7g3dKdL6kyx1sw4W'
      + 'Nlo1An90zP37MtDiLI1/w7x8Rl7eKvePLri4yDfk/ow///j4HeB//aVly6Zj/xON+x/k74x/e/4szEuLG9evwYkO+jO2P4NN+sRj'
      + 'yVbVkP7f/nG///7ZuG8Oka4xzyVBrZXR7SXnqmSeNUb3R4H08Cb8DK24AirtPobPksvTj80rES2vjf8tUc+UpOHfekKYwh+lvU+O'
      + 'tY6AW6+VZQknUMWk5s6gHGy7p8zdUTvUNkEzPPwIpvbKGNDBJNcUcj2oSAn+5G7qCgVbH9gL0/AMfpdpZYnk2Vk+5xQyulegsftF'
      + 'IZxoLZN7yiAPJnB6J27/cCvtiCUQg4JJfNUT+uzSsaMWmXnR/+aoKJkqi4+S0T71Gpt/tpxf/m8NJSE2f/HO7nykFI3ZwuOMX5es'
      + 'paFpU6pFJJjcvo/tXbkcWQMIZp3phGvTSP1uH1lCoxQCbOinU9jbYTkBKORXYx9G1dGHC4aeFG9WbmZouxQT8fJnQJ3TCb7FsyjF'
      + '5NXp5dNvRD+vlxkuAh6u7qp4yaN2C/2nFbxuEWGO2fLavYTmrziGhBxExyXfnqg5LCpt22cZCB5a7T91mnpi0WBdvGfz1ce2Haxp'
      + 'NHlwcjybQfQ6WlmowyJgHKvBBNfI26YUqP40GKfN1ng6SiVlyCuCKV24WLaGFi3+Si8B7AL/Gk45YArHRf/JzCWV9SHLtmC11K0x'
      + 'EAX5sh7BwzZexbhE+qSNrUCo1vM8fPq6u+W+9GMdDuS/J0XV0y6z6w5W/upwKbDIympQyDRV/EaDC7VDJ60bw2HhP2A+l3qrGDkh'
      + 'nEADmfy/Of7F5v0wH9d0LnmxrHKllFcc9BNHQxdA100kq7daFlCwgHZuhCpdwfpRHvp4z13AOk05u0tkaVDvA4YKZcPmcesVQJCH'
      + 'ZD5lhA1BNFdYJS8ViMym/VGPuvMedRUgdy+Zi/W69d2m3iIBpPmrKNZJv4z7cKpp6a/FDAGk2t2kv5JT66jsaiRYf7W3PUkDWCDR'
      + 'GyS7WG01K4ygR+CIAo/RSig8pLYvbuwoIHl/fYpra1zQoZ1m33SofVOV+jqwS0BhFCjeUrfGPUwu9rk0rxeIB7j1gyi2heYS0/V9'
      + 'l7ak6O7Kv4pm+nugE5zIuEXGWQZmK51bDlVoZXxqBDpJ9pMmTMD/Vcjnl58HDB9FOrpoxOUqPp17rcc9zg9EgVm9sApcC+oeQof4'
      + 'z9qYP9pTEsY8fWweQX1SAVhxEKZVsotUIRHB3bbUl8et7TSdwLBH9UzCQWtkeHVxYz3qizePn93gwAQsEvcsHfDosgTRhoI+W1X6'
      + 'KwVH9eGPxsJnb7mwszbWNVsxm4BbDiSlID9746s3iDScXRjF+yYozaOoxB5as8XBoC8pOpfq09+2BiKnrRVYPiGP4KXVMcvN1m8x'
      + '2cwb1vW3KBi0Wl9dvxEW7/1OAVgUPi8a2jkSyLDNuE8YDyGbNbzDvxL3QjN/GTL+ZRU/lc8GfmlnwsExjwyLp8ySst7rOnTo6ytB'
      + '4VdnCNJ8XWfiyjaTfU5KDsB/dfYKkx6ng+AJEhZjHPWIngNN5pso5Oegwiazl2hExwiLq1WnREzGxdfKKVQ9RYncESBDADHTAZPd'
      + 'exDUyGCeNXXw1uKWKf0xcIkhj/Ci/nfdnncK2WJrIBcW5kSN5/yHmYQXGh0ZZJJLbTsVljMPcg1GSDM5syvx+knvcVPdKcB+oyeS'
      + 'vKCROSA2CopTaAQHqiufcO8fH4LEGzzqDHoBF7dfT7vssFA7DWg/qytbdSNkPAfkNmBIIUoDCmnPovCPJ7mSiBzFKFWvu0tyF3Vk'
      + 'jLm3L5fSs1wi0fZfG15kXcVHlo0S/R3325ZN1d+lNae3Zt1Fm4d7oyCwXU4AB7RHtYAXGyqr6w+KTACwdMCb/7c1V+1FKZNbNNEC'
      + 'Tdni/r9YH6QnrWCc2Z8Mw9VUfWr8EoDVq/hfSGt8ScEnE58hpXHB1nrky6iYZy38nAMLHfSX+gXpsLGCCM9sXCTrDWKIAQVfwXKh'
      + 'bW5pbc3V/cmBqrsIRenh71PZHyk+PNx65MVPuScrv21NdtnKLFVC7cPQiltBWIoczRFo0XJQq0AbLGBbCj5OU0gWuG71+GELxXM+'
      + '0AUDqhjQdCPgSw5P0kVECNZ/gX7qgRhoq8LcvMoL/ecGTwmarSea0jqDukpASah62jDO9VW1U/SBidiNtaXSA7sxmFx5I207jsgf'
      + 'WfkVYWgXiOf/Z6/0Li5TdSmEhHiIjefpGAHeZsOTeozOZeRs1El/nKgc9ZUEg1ECne9wTIrjsp8Ok/u0nBKqXa6rzoSQIY7JNAqM'
      + '5Pg/CfWgCiy8jcVYQPgvCZxQ+3VXjrLdf0IqFRkh+SBq1MI/R9B5FjF3/deo1OXuFrSOV1VdmyxHQMdiOJx3kqjNuD6U9ywj4CRL'
      + 'SN3R4CRSS6+CJi5pkpNsysz24Cd7G3sKA1n59Txr7T3znheAyLzTnIic85Czh0JbjLTXvtKVa8ngL2pr+40y7100B9/7T2VF7vov'
      + 'pGMN1vo0QkmL9ygmDyMuE+0C4Zou06srqnmdMVrpV+evVXZ0iYjuZornHqRT49b6S7tkPHruQNmmNtJ/MBYkySC5y6AvYNZZLzKC'
      + 'yiig5jHZGht0J8PS1ywNcPCfV1bF0Vow2uwt+E2JRbLVKvHsJuB4XzDuezJp9d5OvALk/K8TjqYt1FzyJjURmXsutn3elITOZyPi'
      + 'KHKW1jYFvuI3jSFtAku+djskVA8EnLS0ykOOjFDITk/aLgV2j8EDbIkV57GgrQ0VI1dhBUu2R4/RuK7Y8jj/MXmBUMuDZY/VNPMy'
      + 'ysFH5t33WxJvQtO0+Igpf34nGHgvaBZzhygz5VkfIHslxqviL3LuupkR1+Rzsqxp9sc3nmjtnQJmEIQ8A3bjaoFRyrTt19Q6AmRZ'
      + 'QryjABpz4+o1yX35TitVhYH01iMDhDgv2Lm3TUQ4H6bvoI2SBwo4esqx5Kkj3oYU4evPPR5EA4nZpYzpp14NGQMMGXuZde8IFjPA'
      + 'dtF71avxwwCbqEI+jVhE1GL8dzajqKxsuLYHH1aoTlpzBAvIe2D6ta/ThsW+9y+2/O8GD/5D7GErpeorAn9uMpsozOoW4WCM7SpZ'
      + 'tWVjM79v4yT8qSyjxijdOTkHM2YLli4CZssUsC75AO4cIS+JpZqDba+h9J4WJcdTFBHmx0lBCU/Bw+ddESwhnK9Dz6i0gRcLxsfo'
      + 'Ys8OHpfTGOzuAt1CX4JjOnyiljrZhhKmqDZkFJxpFczypKMWUNasgqDvTw/ursSQnXjDp69+oKLMUPrd3YSibZBOdpEklAgHjBH7'
      + 'DeKZZjnxWMubz3+uz50MjCueB5pKNxbfSLt9TIzdWAXrUWcGGxyFOqfw+nWRkI4tTKyzwLqMIFoVC3+hxsySwzApFNrDjQdvx8aQ'
      + 'ewyXFOWsttIUFE+uEgoR+sG9JMz0y8QwnHq0PcGeJcSUrJs+X3W7+b+q6P3TagP/6eRiVMZGOI57nMSBw6zj4Rwg6Hens48cdX22'
      + 'Z7th+Znvxw+Dnkl8Gr/pQ/iZTCx1VRQVLNa7Xs4buvQ+MeLDrxLjI3lH7eXqk//8c5l3bI1catjqo0Dh1Z05m7P+7ScGOp436tJB'
      + 'gD+7y3qSTXjOe6IldXRPkMEy0lwtQ995O/FxADQrove03Lkh02OVDt2NJ4M2ZXCA3hXvT+19cRvsPgvs2Swd0K1tk1H9w1W3845S'
      + 'Kk0GmPJewth8DPrI6xGiSCxCWK6ti4o/y/X4wXTwbnWg+u5wF8yY4j168YelHhQM1Yl4KMIHrX5OmEU/iZA7qG6FDWUbUNOacAZT'
      + 'hobivg4Yo+wjB0G02RmwueRDKrkFnGy1hlDbgk1NpkWOmKCa/eBK+AQBk53bq9knSefSDH5JBr95U3madWMJGMgVUH2n0No9WzNx'
      + 'ATS/Std4d7nhxnPq1WsUoECWLECiPoj0Ysa0F+VZk6QfaXYO3nDzJdT0gQP0zIKuUPfMk0dTDvRqlyjJeGaVOD4ZBTrdqadDBB4k'
      + 'wJiDYBlL77m1xXT/ZrMuTBjMK2ALF5zLZ+q5N4jWv3T1NmtaO67hJ6BTWXXBdWE9cFja9+sWwXBkfmRgYDhRHkhl4n+Ms1m8Eidx'
      + 'Pppc2mffnl6N7msgjfEOXNO/JDS1Jh9zyc4vO2QW/HtkrwlVr+sKiS1Qz+mUpGgZowWL6X5W6m97KStsPHueI2o1zhp9xiIltsV4'
      + 'fXLyhfMwGnipokntJs7/+qYmpObs6NHMjbHRzQiBXi8GIiJiNVCamnVPlXo2sD7ln0woLDhSxCX9sIbMzO1kndio35eqQPXShHKw'
      + 'SaD7HalvLvH49lN2leyFNn4E72TuK8uqqtdZqbxVzN5AsHeDdvloqPelMClgRThWIERAf8z7Bcda53kTnLBSKKpbe9aZU3KoFAtc'
      + 'LkCqte27Ep903tRHczzRps2g05R0kiXUo+pmVo/NqLdjatqwxMskk6b8+rP90CzDGo5MuwrliOcLy6zC+xQjdxmrNSikmLSv/vxc'
      + 'wcLBfTlKvAmDAwNm8y8v8SrdgCvnsts5ia27xM1kLGn8CA+xMQbr1fsBK/qvmbGVXvib8trNQ3euKsWj8udrgndzQd2fcQoN+6wk'
      + 'bfystVTSNT3+FXbQw1acBLEIwMFX+dro5BY5xTuZ6d9pg+eC6idnpfnwOWg+GlYnp59BESzdIwDO9cUI1vyt0ysYTHl769j/r7rP'
      + '8GwUGo4S2sRYjcu5TkPI7974TXBWJbsuBcWbM5Ul97myfvp/+9CL7kds7vnwVn7Ddk9ZtsNOwUylyNgreBiVOEw8lZOmLCpr2S1Z'
      + '0FtKrfavicB51fEviXGNcXYclrzGD3RwpJkIlxlxuO6VZxYE0hQzC4gNU1UXvnWka9RluVxl/0qxHJ+kimPvMNcSB5ju5JjLNMQw'
      + '/L1RBLSCeZA0trvynakwA3s8WX8SXiM6elSIMhEipZKVCCc2IyzcJROvhG7rE2/bALtGSU2KY6knv+zbrisM4QfdhLSGi1PgQ0FM'
      + 'XbBi2sRag8ZyyH2LEQEA1K8TBd72rj9LFxTRuipqXmHwiSvxHFJX2RGRIwhLGy1Wh3ivc9y6AoHAwXtQOkWRpHmiNEx9aMx4D7Lg'
      + '8P38k08qH9t1cKlAnjFMln5hpxVkVbOtOs6BJC9bOsWF9vEK8IL8r61RtBEk4qXaoBjvjfTRqLlK3iwKenxkHbzjEA/+TqHgSr0J'
      + 'OtcjpyD1Lc1nLLeXkIqdFp0uAYVCaXVbwaQn+oJJnyjzUuK7YETE8LX4Q+OM9kkKmIGyf2MqDlbcNjThNRuTVuvoJu0GfLU/zQnd'
      + 'qgEr4kMaG6raZGWUQFFJ5b1seOjR1smfxzBoPLhv3ABRKT3D9t+2zCaIY3jJFJGToH7pcqyBrHju8D4ClX9441T7w6Y3NgjyuEW/'
      + 'cROShCjrkBeAnF5ds09u/Gwm2sa6k4mVypn8tAbh18XOerWyDLcxjVSGKswv9s9G6KR5khpYrTdt0RR6rYU8dV7y/K3D5vrMJl4H'
      + '+fNkMWDJka2B1wHCyDv01MDiHe4OTM1prR0w3qUjdkfFO2/bFBv412YOdRGPbfbc6eTVO3ViuoYLg+6aUFrZDpQFgE0DkaJ2/uzs'
      + 'fK+ifTYIkOVZrrnvzZpScsaC5kDNmj0qb+CUFXsUUaz0Fd5N4/5DvfPtLkDXcfBbuMulayX+4yTwStR0rWzf1G+Y+UCNLLJ+D8zb'
      + 'N82wVvWmyUNlKZTZeVbPaBIpkuC53Iv5QSAY5sZ8H1xo+KkT+qXiFEwww3PasF49hBmmhme2PveqZAmbb5dOcZMT4DTEsiinRWwf'
      + 'kV8OKj8Pl9zKQ5XIi7woDHKazVSRNHdPJQIYlz707hDs4guhAOjRhPfzjH2x6TE0aYKkyVR87b/aG9xeSGwZa7QKhI588sWqtUPF'
      + 'RMdDIDssLITLH3pb6WYwUIiLcmR34+6cEwCY5TQ9nVLHBYuYiaeZqxuxxUtjw9kVCn/RlOeb6A6rW78LvkQ3dTy0P6OvVrPPNeiC'
      + 'S1EkxHRAVEq522Ob4Gjz4JwP/SOKWMsx/O6nAdvL2Td/uD37hWr00AUNHVHL4GyWoqUgS+KPZqFHp+Gl2iGznq6Hz2BwC5uJ2eJV'
      + 'bqYRb6Hek3E+G+05Ar9H+VAvUE0ph2SYQurw1+JzdQq2r338ukCftuEykX+tAUBc7j3rseWMMk5gK7MWDDT197vr/dmImSlEC2hg'
      + 'fUexOKpt+FcaXvSigKGUTp1kt99Fjn1GIpuj5J9vhD1cx+qHxsQUDMKsX81vvAYv0K7IvJCLBU9vmgK6gHN6APk3WWEmb2hsEo23'
      + 'veN9BNNihzIOejLW7aG08CitN0IfYbIwHccXJn3Sr6Elvi2hWmFmZtBPGbgGxP6CLycrzCsEaXGVX4U93xgCkX/axSSJJAasSySg'
      + 'yw0yRBWZ1PoXoVTR4l8vOl2YhtCvrfgK/NXkSG/ZUwR5ZoGQU6JttSEFc8g511bHRhxNwkK/+5mk40vUamoMaWvzPjpMvkQV4fUG'
      + 'K/A/fsJKAT8dfykA8q1cVO3z9fyHyyEcZApFUH1T2X3FIcJup3QCDN2pd2iZKw5U3PDyGq59cVrV4r+mMc2/9xhDoP0Mu0TaaL46'
      + 'YXgRgmIoQ46Plj2Ae8nSMCGS+S5Sv+8z/gW7S30kFW8VrAYd/r12fTlaKf+bZFb6jhlUYBvBqA/9v6DcMX93pr2C+iVXBOL+gB4d'
      + '0FImXbU23+oK8+biruC5bnYuOedCI3my41B43AIDye4yLWcJjfvkgEHe9LllVZGCwmm0+5qQxjnu0cnPdR8SZ21EHx8T0tPcb2oh'
      + 'YULgdtNx0gZt0kvHNJXGMm6H5yaSQMo0jEXSMJ+0tddo5ZwSTJDYadanF/yuenOLwhNO+ZmqZm95wH1OjO7UmodbEs+1UZ0jPlWV'
      + 'tXTVy189VMXxIbMH7rpozegadgYLXWlIqTYPrNQQb49SFGFYpi0i+rJsU3xzs5W4AsA5mrn5jKGwWh36VxCq1VOZeI+9Tgm0FliY'
      + 'kl1YMKON6GidPHJWUkTQFvUqU5v8JiYsifqiSIvypeGPXvEA9jnFOpiqldP1uGd20aLzTRbITu1/o9jXe8LEAyGxeUrPEviUpeqM'
      + 'dKsplaPsc2CRvg/5s6hccn85M8j9tliYKGinalICUym+mojRLqe6AS8ORCE5HRvsIjsQ1Zbzveueysvsa+shO6Lywh3F4jWeBbHn'
      + 'NpA13UVC1jgkAGd4DNkMHWV6VzAsC8swsgD8G15qOybHGM9xHY65do+FvSoGkTlxr1vJur5e5m0HusUtzsnFjtT4gwY6VmG0m/s+'
      + 'iDfxWPP5wjKmRqmsPMMemNP9iWK4SiKORmujHPMHcRjSGUsoKdz2iZrTam35fJ3WJsCRDm0fuatf8w3+ZgeeB9YCg7zK29NEwDbI'
      + '8Rj8fCpnGkAf2BP7JzL2ty0ufqn+8T2osfQCRJh4Y+hQBzbAakGQPcJ7ATRkVz4A0O0XmUjEx4rd/CnEZYiiG47OnKXOzF2GRm7Q'
      + 'XTXJ0P/W2QAna5kf6RqQWxcnjW9tx9ebAWBlP0NJZO37ZbQsfIp6aBFFyLGAkwCVADOAuZE+lAdGzatbebgVJhPEUy5ooW31A7aB'
      + 'v+0w6feZVQisbSgv3O2XDS/Ehbe6FHKb5M5QP2q4348CH76wqfxq9jGCRwR/prnvOScgYV4JQPzwJ2DeTE/lYGeoRr8DetE8WX5N'
      + 'YtVQMJF2aRLMSNzzB9eOB+aDT63OOO8pUG93uf55z//TFf/pen//0qwLXT7g/b2TvlHUM37MHmCu16HWNsxAUOfD/zUX48qe7aUS'
      + '5zUwAryYtJRzL8Ek5e4e46HWuJ2h4mMIKKFvyr6urmJaOtbErsbXRpqmp47dTQmCSNpNbXPMx8b4mPD5KnchAWZ4Qh8Xrm2mbSdu'
      + 'uoX8rpfc1Kck8kP1P1FMbVJ60/kNZGsBEUA3PIIgyLhA1cfk8GQ7WVhaKq15XpraSOM36tzGx5kF/q18QpuqNDSpx5qdcuQX6OGN'
      + 'NBaGJh1AmjdsFQmIqdmBOPlYOTvY9tp3iC20+xr1JWl8PfU1MV47v547ofJERqtdJADB24s3BiDR+W9ldsslAfOOAQoIUZt4lE2f'
      + '+JZ4c8wH8Gilws42l3I8uNGFUi+1IB1B8D9Js6rCQ21oF7JLgEBjYX5B6h1M53YxMlm2tjUnLVzE14YzkJ/34MnbZo7TDnhdojy7'
      + 'AKBgt9zegBsFMFa9DEaheBPpcINd+Bm+ZoYHwXmY9gRyKnrNaDcA3G9zwNAG5M5JXMDO5fe3JcmOy/SSfYzfrOCXdZnRpPfqNhLD'
      + 'Ud8oCEv6kbNr6zXRY+ZGdLZHenSXHr3avpfJ36zMn6ym/sHarHqgNBZiRDygx6MQ4sHTAAw6c/42fIVk5H1EULLw2REOV+5XYucF'
      + 'RuTYOvOTLI/CivveIdwLvordkNCzOKjbfU/sXJF30QXW1E57Wc4fQp28ZnhAvKm8Yp6MapN7Alxxco5YlPtuUHbbZuWMG1VOb58X'
      + 'Yqqbv9Y3ESdpjmFdCkN6WsQoH1zembiTMdhVbkztbRrCzzoBTFvEWU6e088k7Oa1VHisjkNEmdkNggvEDDG8FThJ2TkJrnxyzpn4'
      + 'wmrIjRjQUeMlkHPC8UhZaycynG+m7FSNvneMWDhz/SDe6Ak28Fe61NlDTW01lqasHLdWCrrzOkF1mmW3+Htvwn8AABlAuH0cvHtp'
      + 'Rk5xF3dZ3s06uxQ3fTWsaKrX51E1NHxSppvakqwB31DkP3b9Ewf/9lflKBi6fgGxMJF63ZvbasvZ/T4PoW2lNjdCnVlaPz5xrcV2'
      + 'WQ9naC7BvVcYTOX8dtoBsfas69pMvatlKBTTonhGCE5Kx0AdmMz5o1bUVSmkwaVc8IUXdm7+SqV/xpWSkHVDzVfXlbYnVA6Aldtc'
      + '6cs3f0vdOPA/LbTRmnlRMnxyVz1ZWMgqTB2+7tFPO5pJPKHJcB3jawmtrqKVDbZDZIs0XQPu2+qZhxBLwtLNj4EXdM5NrPU5g48Z'
      + 'S+NEe/tLFINWflrjAL++Y7vtUpxXSuln/+mHkQk64QBgQWBfWalyRtSwwhv7xkefJ5IygDlGlRhPxkQjd+6TK2IxA8xKChNDCMXZ'
      + 'F6CosJhBssgpS3i5zEsQUUBuP8w+zu0cnYZ+GyiC9o3Fk2nWC6ORPzQ3sfnZ2GVjA2wOrBYmxJn0LiYxtmdcJh6Tz1wcj/ju+oun'
      + 'ztC/gwLR6Z8+cUwEQu9e9xTY0s+4U5GXXgXoBDWwwK/exsEXMZBPVTptYxfQ89vzgmNrxEg9MXApDGCQPsZyKqmOIh9+QVLsZBUV'
      + '1d3pRMjh9vb4C7yyT3NI/3BjLWweHqkfs7siiTg5AAAAAAA=',
    'data:image/webp;base64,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',
    'data:image/webp;base64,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',
    'data:image/webp;base64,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',
    'data:image/webp;base64,UklGRoAyAABXRUJQVlA4WAoAAAAQAAAAgwAAnwAAQUxQSGgQAAABx6egbRtmCX/c+wAiIoM7pRZkUbYkly8Jhm3bRrKdfkba/Qdu'
      + 'erdCRP8nAO9Dkg0AckmZLNcCtFpT8LWA0ZpMcj0aSb+4BTjTmZ3JTO548PbKuJxuBUMSXBa6oZCkYoxmpfh1HCntL6oLMzXj0z39'
      + 'b1bqPclFe+6QRPWangB0V10bQGN9zuk9Pt1xMRS0bSM5/GFv90CIiAlAZqtZWhmt9jo4Fx8IqhQqOg/HBF1Qw/WfPji21MX+1gce'
      + 'Qj1pH51pBz+2bTmSZNvWGOa+Mcal2hQiN7ULs+u1qV0eDG0SsmSJiKo6HxET4A3btmOSpG3b9vO8IjLSdmYZbWvUGnvmtm3btm1j'
      + 'bNu2S+3qspGOuM5z/xGRkZXZVf8jYgJ4bNFaFiCEs4Izq4bnl1sJLCko59BRrCyFIkhq+gpFswAFlFJ15qobdtcWPvnOo+aKKVoF'
      + 'ORm6rnve3dv7QgjLn/qn6CeCeAOBJckJ+md2Xn/9LVOkLEzl5PYgwBtLr8/XB15OBJyo7r7z1l2zw52hkRVoLiMHGwLwQqEAUC8k'
      + 'gkiG3m3XPPOps6JMWSHIyDINH/mSsjGXVYRf/fpPv/HFNRVCJAH0b9px4027Rrty6RAkS5YFxsSPPF419gIOkTz9a2/7n5/+9S05'
      + 'tKFLYhBSNlAbmt19+w2bhqukBIFR5kG+uigD4DEBBQ/+yMdef11Y2HoLWk0ANRlQKwkn6JzevH339dtGakDKCNGuECBS940ZxHHB'
      + 'EPy8d777WzpXYuy8jTYjEK2Fml1m6BjefON9N493AE6WZAFeTaiQyqnNS8HgoTHkb37Xj/atEAQ7K1mVggDhoACpAZ0jm7dsu3rz'
      + '9Jgos4MkVl+TAZC3NVYEeEpC/oYXp1iJOORrp70KIEBBTiUUw2NTu268dra/IlJDUkCs6yDl7qlTjHpAwOCHarUgQI2ZawmFlFF1'
      + '6J/csWv39snh7gqpBIJArBcEUJ5pLH8wuk1Gx4ufA2STKk8CAQFErFdvvvbaa3aMdQXnbCTRUmwMiY5Nx3gPuElAwMXhTwYJDLtD'
      + 'RgWEWL/1B586XpNzHTUjDIjmdavTxMLfP4rdqyGzvR9Mru772Sxa2xq6fXOs51ONGKV9DRHHDtHaDZIEEhLgYksEsstfPByaJOGy'
      + 'Ro6VF1JKX64oKU33LYYWGwUgREsrdY8LU3b96fuQJKT4lUcrMUYx68sFBSBxEzlKApdAoYhFaLINuX8y4bL7XX+ZAUQ887KVCCA7'
      + '5YpuQrn7mgtBQmx1oiTQLICJkdI5HPylHECQ3/zhqpsWJchF1QKlWS0FLqUI9P/u/zyHMgrAAsZ7RfJvIIDQ+LP5yJrljnLYdSFL'
      + 'XoOQv/UN3/dLP7s9IZoNTPamsvufAIH4t5jBbcnVhQQoj4xdLLiUIU3/w7MWfOcvPpdSgEAwRFl7T1cOEMqJr1U2QGbuQUJCwTvK'
      + 'MnhD5EfeOhBCGQbmppDAIMdZ+7HxJBTzPT99ix7CQ1O5c/RkcQmkofd8X71ALrtuuoF6FCDS4M6yvAFJueel33yzKLsMclhpurGg'
      + 'vKbIi89MIBnlxo5nToEQlrdO900jQv3up75ZlO1CPEV1R93WGqSO18zXCwFSbHTf8yTVA4DoeNk7Cwf6v30AcTDISbmkp65ZYq2R'
      + 'ux47mYIEQjGVu54xC0IyHzscVazce3+iVI57yqbg3bEe13T30TMBZxSQ0XJxyy4cjNQRkPu+uc8gp4No8MwoXJ0+iNsTvX/4GVWq'
      + 'XTWcU2mrXJ7YGhuWsAkrT7s/BUaPhAtLeXpxJbTXPPG+D3z+odO5p7u7uxay81Ln7ZuQEND50r4s5XCYegXkMHsMLbw+aI7Tm3dc'
      + 's316eKASG0udn/+hRyuWQv3kCOJ4aHoFwvJN3+ywICDZCYhjM1M7t09MjJ74wX3VLMdj9d4sCXiifQUjhydFlgIgSXYC6BjYurjf'
      + 'IOWTI4ENLfsjRGABeaIvLZUGkCTIGSIKxHOVQSsI8CKAu8aAhYUlVoNltQAEUrAhxEZjk2gpZ9XB7EllAAPYOnYxrKwKkBEKOj08'
      + 'iNR0Qd0WuqY5h/Ktpc4hgKJ+bALT7AVAAFkN/SxyVrX6r2+M+Tr17hzUdFGRAO57qyyqVR/+h9+s22dKg9SY/vkroZnKIuCCBciI'
      + 'dsNionrm0Ue/+FUQj1g0Bz/rp+8XzVBHQGYGNWFaq8lqWs3xC/96ooxQhH0iTeHieR/RxmYZQGZVy2AcALySqosfqcRqkVcg29qC'
      + '2Lj1ScjmLDVbtq0ggoAk06ZlwPnuzg9VVrLCESsBmfjNI+9KAs4MYxCgSRmyoYjkxspSffniZ8deWoY2AkmCeveT30cAZL+UAiKW'
      + 'Nz4viUMtEOkmwsjO5BgjSwf3733gzPnFpcXF07+sTLvKlVxPuLz78CPRguxrKgjFS2cTIBoxjEKsAtjOViXSuHj8kb179j22QHMo'
      + 'Ou5Abbn8UnWmOzYWrunZJ7P+Mio0dj1bOKD0U5H83xQFKyceOLDnoYOnliFGWUjl2HZjVOUdj379xR1Tt9x6zZEG1gaAoGiiv3FX'
      + 'KpiLhWnt7ESoauXEgS99ef/huUyMAWeDoDj3qSLTbo4PPbL4PuLIz3SRAZ1SdAnId357FKND0wjbSZWQzzyy5zNffuQCqkQ52xi5'
      + 'xcEHa6k9Pj7fmeSTnyWY9Q+5wfT2vnIp/sJMkgBpG2xQwfLhr33hKwdPLBCEM8YABiHCF+Y7cht2OP4uUoJYQXjdYll72gvumO2k'
      + 'Tm8KASCtgKOc5g99/qP7jy1LpFzmhDCYZoug8guBtnPlg18uEiZnkLVOobz5Z+8fzsnqUY5c0lyeO33kyMP7D5ynCKUbztkCMLYB'
      + 'hOLiwf7cjpl/WaPAtJRZV4X87L/YUV+RAjggQO0EXM5fmFtcWZqfO3/hwtn5+cW5hcWVnHJWjCjLoODOjlqWUKtUfc8nigy4ad3z'
      + '8F9sW4kCsap0I2ApANiprNcbjcXz8xfOnDl/4fzZ46cvZAghulh+7qQlREuz8qtLFcsAXi8xf8vO5UJccikNxmRBDASARlk2Lh5/'
      + '6MDJM+fm5leS4l90ZRCtU+U9PxUTBsx6Oy7nLf97SSkB7EEw1AECoY5C/vuvhaW55UbouepbABaxvO/2ZLimvae3gkzD6QAYMAQS'
      + '3qKCFKBESKHc+xL0Zsy5kPYM8qIWDwQM7QABTDCAAsj8uZvLkOK847EjnaWV7I/U6RnKAJJFM9Rn7zEb1nypKJhcNhWZ1aJNuXK3'
      + '4gZRxMaRMYsbhmmQgNxerH/TF6532BgIHu/uyNxqcwhbP/ahAXQFJaSLsyk8ISD7YijKm458cy4qTwjgsZ6uzBM2g41MBAxcywYN'
      + '+bHRrCfOapgGEDC4QRyOui9x2Zl3Bm+I4IcmUBveDFI56Y9WK+0TxHMrQ6mdjbkaKUrHxn2/jNRiHQ3sHw54HfRyWCkkqr/+cylq'
      + 'nXBcPDtaBq3DLS1KeeWXvqcRg7Q+PNBXMeiyMpcghNpffl/DAeE2xXzvv3negJRKCFdtjoFLJ3L89m/9/3lKBwjKnXeM52y2x3TT'
      + 'M1+k4QONDc4/Qnab+aaB/8moKM+SIgDpg6fFbqXNL/WbMSDgc8g04Fx79I28tvGSTQ1nD5ueXfzd45+blLu/HvEFmlR7zX+wU4h+'
      + '2s1leKyADga587M/GZcEZF5csR4LkQASECpfYVlAMe1+Vg58hZIDX8WVUeLF00lXBED6KhtF5ehzuYJqDy4IEPzUGxvhcpeZwl52'
      + 'mqpf12VdKUTYs8G88m33rASuFFAcwCUMLxnJXOZD0/EofTUV9ROTQfZlLbQYWmgW6h5KAH6wvqltiI2bpx0Q6IuA6prwN/YnAThf'
      + 'RfdaKLc8L4C4knb1BFJ+wc4kceUU1HrNaejrAqJZfglAF7EXG0++pR5oFl+k6JC+sr65lhnlpl7CHnQVawjpjueWFVR5sNAXXVW3'
      + 'Z31fTxa31oWAWVq06VxDSFc9Pwe8VdsABntZEaKrtgbuH0mBeR4BSG/Zgq4a7SrVXkDb3g0IyMZ0mqsdbYV82+1lbOcJTXaEQDIR'
      + 'RWwLvbQncfmNSSOAEKgEubMXtZF6bsmyLztEmjKKMjXf7G7LhQT4YYLBWAWISDff6KRdLZxqutwGZB5Kgw2MqI1QfxBvJMkFgmlZ'
      + 'dQMQaFccaISNRc6N6bQtICzvPVv4MrQcB5kautrK2ndQhlxE7iIgUyFsbwtSg+ZcQcZ7EFmdwG2F2ILkIuGeonZEj2jTWj6Om644'
      + 'hNs0RXNHaIeQPr9xkHD5WGzMdhs2X2wEb5R7irpmDma1gTl0JtqAzySjDclg8XnaglQigLQC+AxTrQTZLh7/HKk9BSymGRJKH6Rt'
      + 'lPWmR6PbMfMXA21KEuY+jwC5OPcK1nrhHLlFAuFovJMqo8jFW7TgsHiYVQUPBDDeZ3TAlYuv4aOH2ItdJPRtBOXGmeGQKm8vggtw'
      + 'yqzqQsjk5gIRYgYXcy8jspwRKXYG7xAJBAJhlGbq+O8Q6ytiAcxVPRIIAQkQ2gawSLW9bxWXcN5c+qwIEHdBOCjz8A8UjTWZ4+cL'
      + 'd+ytSpnKDcsZHGSeap96MDTklczhwxEbBAO6pmy044ZyxX/91x/5ZOf541xCQQsBHQCyAp4SpZv++Zef+dpSVFdLnBBqaQpywl2I'
      + 'M/tff+DDLZWe1aDhpD14YLcizdTx5x+93LM0j2eABCFkCQkbJZ4gLcPv+QY7HVb2o1YdwjWNkhOEZup4/3c/3IL4TKZO56iVgwDS'
      + 'dEPX1H+ZT/aao0tKAhgnOdKUjeo+p453/OWHm6Cg2YC4veg24sX/44PNopARAgw5ZeU2pFBcce54Q4zuMqcWA8aACMkJBQtBt1AB'
      + 'oi2Kc68gsu/Bh4pE2znQNxwCtJMrLyM29oWLD7J6BnLCSmR7Q+m4cuyNrGfgEzkbbNuCHJgqFxR0lir/T1Ffh6Q3vL+zng0QEoDk'
      + '1HZ7IPNcO/BuZa2DdeFnPtYdykbKDkAAkpCQS+mKNB3+kUp9Pcaxn3zp5gq5zAYFiWYZWRtGkNqOWmW+bSiLdTKx5e4nXT0zUgPI'
      + 'DYMkBCAQeP1AapnFVvKNz0mRdQ9K0L1pfGLb1PT02HAFIKfkIEkgszGyIPNc+c6uJLReSCLRHHunt8xumRycGOrrA0obJCGviygn'
      + 'e56aAxsAgSSZbAPq6Bqcvvq6naMj/TWAlG0kBLokINmmVH04woYA0VJIITvR3D0wNLVlx5bNE301mnNpHCRdgqPqeVMZbLMx1QRY'
      + 'RkhyNoDGxocmN02OTY4O9UeAnBNCwnOWUsdXP8ATWkjYpmXHyOj45OTMtvH+4RpASv8HPhoRIgEhBRDT/y+GJ1QtCrxDy0rf6Myu'
      + 'rTMzQwN9FXDKtiTE2o2t+vSzHXhQRcLZAKFnYGxq+7YdW0Z6BKScMUGoldWE7W8cyHqSqZBkZ5o7x6Ymd2+Znh4a6ADIZQYFkJVl'
      + 'e+HWZ+bAc0sSJANUhoeHprdvnRgfHu4AUrKzZFOLtwZfzkAgJNnZNMeBkclrr9s8MdhXizRrz6MF5nLX0kJIJhug1j86MTyzabQz'
      + 'HfmLt9SDdHlDrTCrSpKdaa5U8vIxAqDLG8hNaxRBIDsrVJIlrxdWUDgg8iEAADBfAJ0BKoQAoAA+WSCMRSOiIRxMphg4BYS2AGQs'
      + '+r856dDxHkvx39jHkXq48w/Z/1J/bfdD1XdLeXLy9/qv77+TPzu/vX+8/xXuM/Qv/S9wL9Sv9d/efbj/uP159yf7S+oD+gf1//if'
      + '4z3pf9/+wHuQ/tn+q/Y/4Av5n/aesK/c72A/2G//Hrk/+n/g/Bt/Xv9d+1vwJf0D+8f878+vkA/+/qAf+jiOP5X+GfhN/iPBn8e+'
      + 'efy/5s/3z2oMXfWVqWfKPwJ+9/wfnj/0v8F4p/Bn+//t/sC/k39A/0fo6+1/6zuM9b/yH+s/wfsBewH0P/T/3b8tfh/+c8yPsF/y'
      + 'vcB/Wj/qeUh4EX4H/H+wB/PP8D/3f8b+WP02fzv/r/zXn0/Ov7n/6P8t/n/kO/l39Z/5H9x/z3vp//T3bftJ7In69O2XNNsxnnYG'
      + 'pLd93Ur9PoHMtQ8vBgnuKtmJSx3m2b8ehdi+678t3Ehzy/VaZoU7sUp3LS1PkSF4/xLHy0fKodBk0bFFZgkKSXMB1uAqj16nYK4M'
      + 'Pz64jzoHirZlfHz/LtijJgkIwgWJ4WfrIPgD82/bnr4AlCXqEFw5+/ipq4AROU3H/0gWhA1h+k8ySZS5sjAzkLTVgH9ozB6L1qy9'
      + 'GIzF89CmHaGU31lRO3WeISUEvwoCnRZ1KA4D/c3XoLtx7mJ8PZJLl/BYTx6x/R5dif5Jhj/4g0BGtdJd/f5k/eIrjuf+bqao8RRm'
      + 'JrSFb/B2hzjmDMeDvjKENpYchnlp3VMQDNWAgqjIuTIlEQihu8SgkMotkvN5kS5hcvWei4d1p8RHYPnksb5AOB5GO9UFdO0wGDKe'
      + 'I169ADh2oN6b5dKOmGYaOzwd4h4vRHuVba5TjAH6iHc6llBMoUh0tXEIixmJWUC79bm9yUqNU1L3xpyOJjEqcTTTeAFv12nkT0vu'
      + 'KuHALtCkw6eo66Xn62ZFBm8L0Zs710kxXAKmy4emAzP4rsbAH+pxKqM4lmgoerIPDL6DLgGLgdg42py/1VVk3dwAAP7+0B53FlUh'
      + 'Gi3kffxf8tKFJAy8i6VAb6TYd/poRZ5/hWpay4a7y2PovvVdNWO/70KPd0TOqMKWzOadjAzLYKLsHx/U3KMw6n3xlOaB2jeFz/Tm'
      + 'VzexwbfMMNldrvGX/JH4sBftAaphuERvOxH6Q139bTOmit2+Pi0hq8EohWsHpfxcMjtM28Pn7JAyPp4Qff6c647/JNqp02+T8Sas'
      + 'Ig1SWlknFSQHZ7Xq64kJNYP5u89/ubwgbuoyuJqoMNDKGeHXxhlc2mvnAX5XI/Dezs7oDyGtnqOdAar7Gf12YtAsuh/l/dNhDBl6'
      + 'aYaMhuNicB5+smzFwAWVvcK4pM54SCNtXDj218BTwLBnis/iR33nfmlPC7445qmHb4UtyQV2nVwzsDwWoU61iK9Mo0hz4kVVotMT'
      + 'O149WCkgW1jS5g1av4fi+tZ/ABmhorr80XL/sW44vEbm+/K9OOFLt8Ki/RRXX2qwZRZlk2b3VaKNFjcOl6O7Xp+VFSW7rlBWiu/E'
      + 'DFsmLL1d0KpnBhOvhGxeaqv08yZMq977zkSAcGvqqzO+Q8gvMsj8VeEWlu+p7yaObczSLrdHOO4D4pAhreGRk6AHU4XwxVGWy8GE'
      + 'wSQOfn/HmEyRmGNd2DPjGtF09VncrU4OfJcn7sH/fF12GLgeWmiAPNPMjFPErkVElrf2FkKkPxPuR1UTF9EuT3qDUmphyOJHg/Gr'
      + 'EtHAm8F+NPaW1gtZ/JrgwDRVVphjlz87t5yrqvrRgD1lWz8rP3hcd5f3y18JyjWw6HBDY1UaDMQSIwlbJb8fb0uP3K8UusXTzBHt'
      + 'Or6oA3nO89MbigRGzSSsOv8woxqNQi7KBllp4JqVbBx2MQW/tlRdPKzrSbIKB1mok5WEeZAvs0ucF+veWD68NeU+8Dk/F6G+o6Gj'
      + '4QWkuX7BnPePkOn3fWKR+kC7eD75kPfnZTU1MIxMnSaibwsMnuuK7fBL+7rKxnbDditYvDFUZ8uJa2rzTaPNlPWydY6lzshUMI+L'
      + 'j2BZXM1zTL7DIiqLsQLd2hswvMvLz2n/+IGaVJY12/2Rwp2ncRP8F4VVdnN3DAp/v3a8MSaJfwc47HrxXoU+ogVkFQaNy/P155cw'
      + 'RiUfT+E4VZmUy0hUHZB+M082/JmgAJt/PPuVwU3ZWQDv4p/mdgJRRv3zc6DqOzitLeyUf1+cB7WN3NNfCPu24tmQ/yW1SpNXtTB2'
      + '9uS++dVyKYyjjbBYSxaWXMQAqEyHwDYdSSzA6AGHBvktODurClqsj++pjeakappqEa8dtMBbDheX5txBXuU3eqnfT/8YWH9VCcC2'
      + 'VWG9OdANY+eQTuh2V2FkEotqHiYIAa8jpvRNZzI3zHDxtPW7lwhD/wYRtFDVqx6ALXArXgLw+S56SHkqOXCOTmeES7YynMtlJML+'
      + 'eBfyluqMB1RbVMnDeQXXSZtUdnhdreQD6EKyFvGcXTui9UNi2pwcE3v4krfKcEz/piB9baAKxtYODPNwrhzJ/rsn6A2mnVrL0moN'
      + '3nCwE5Swx0sIpCsy1R0AiBwsB6bb/m9xzrNrnKe9sgFEcvi2SMIp/MPpsVZNh4z73IQ1ePRRbD6W3NzRzyb7QAPWAWvfJlu0Fk72'
      + 'ZGrTMPxOgb5gf10p5gRLvT/8n6jMk+PztkyXwX8d0Bg9fGweBaPs+yv60ltdLJpFanmYjYhVBUBe/HYMlTBIFSAs5qwUiY9zt+aE'
      + 'qd5GJHK4MMU9ga0JI8E6rcNwd0S2LjYv32IlgfYWeJxA2IMEYU5Ey2XC60Zb/SKIuo1yA88A3bNNj9DruAXR2lZvIgUKnMHr7FzS'
      + '0Xd9uREQ37VZYvE8TvCJYevEQicisijlJK4zgLvhBDgeSqh8/yiQqoTmXW5eVgAE8vG3eIGQpHDUqiFcGLzlQpFvfvq7FmEoCxTk'
      + 'seSB9xBwG3mHBPHMToe+xLO/3cy2Sq8e84P6zRswJHKmnIzvgPDr9TKL2KpG6BZ+j0vktI+gB+w6J8Eib54QHA1RM9w4vQ35bV2k'
      + 'SmjwwrJq7f1IV75xFprxu7RTN7YsHTOY7Jw5KLinOIkxlNgu/6/+JqoEfHV7/Px+/0BM4QxZe3/NBHiWNZgy1d4us6u5adZxDtvN'
      + '6Pna+mdEL9r7tcY5pogONCwwWovRKuhKn336rZ/YMCYvr8xzb9o0l9Fjh26MEvt7G1IqnEulw0eCUkKEYXVYzxaRywu2Ieo8yJxZ'
      + '/AEDgWlQutS2CDemm+K7RBOYNRan4oQ9B6GfBZYhyA3cpvN2tb+Oe1jcvknXCd5pSPzYuXXuGM0dF7/KomOhI3AkV+ia3wswrlUA'
      + 'UEb8PLP2+PgKt4197X6bF5rnNMtfMA8dF8xvlqFhX1bkHCoyXBaeLMnKQ1HZ5oLkUYeRc31mXLw/y4/ItvN1P1JjCs+KNf6v/opV'
      + 'r+FCnSV3i3PgPDrA2z1vJ0roGRBp51wamljV2lQ4yKlu0pxc1F33t0rjz8f/KeukNx0J2ZAI2Tw0m5vt8pQIN/d+5NDEQiv2XXcU'
      + 'PbuDCPvliAG8c3aHltTS+QsL9LoONN+vhQcmgE6C0FvmRxGquuZRlK2eaGYjSoV9Czz17FoiM3hT3nBbUf0sldqzOOrTMvE+4vdU'
      + 'o+jNmAe0rZaVw6TlLW9xYDVZDM2BMfvq9SGKr/14LvCenh9rig+GT1j6xMQmKX6FFT7meyBtxPv0OuI4N4/JTAQ4Zby0wfvMOVos'
      + 'c56DSp4B3EoIOLj0l6mIfpMIbsQQFTfMEqhNN1cqY4fL0KZ2UgCDR3/dWbvdB54d01a3gZdowMJehzkcoXByTgzr+CEcO97+se7G'
      + '/mWdFGJvelkzKH7QV987l7QOFjjiOueySFS+vC4ZFWegPGCQLZiSSz/jHorwmQcbVxndJEOZyNx9gDNJoLRXx9dOpDzP0cOq2U3+'
      + 'YJXOBRN9oSpHyN81S+Aqb/CoItV+vfXd9r1yR0nH27H7dRiX7klGayNVymJWaSfNMz4Z+81dYy0PncmdJ3yM2QiQuf6OhUT3s8ep'
      + 'qt8NCYBwpR5JKVodot2ypmUWarvis7y989BFqFqgCAN0BNPmOQzzI5K10ytsPegP9860nhFPH8e5qWUEMCaGO2DoCmlKkvaS3JIV'
      + 'gyZ/PfRpVjwsD5P4lX328ErhqFtiP87POmFuJyXMSxLjn6IpLG+GftQ6ycATTFY063xglgdMJl92jAT9xQCSf7pZFXfpFMDDZ4YG'
      + 'LwDSZuy0J7YFggrZDLx4O7kwN1t8U7X+J87Tj47PIRpYHeJWT4iQcwNPoj3cazjxLwcwHoJRGOalFDExDnnrhDY8iOWvDFephfYb'
      + 'r7L+btjB0N9qCRqi//r7///uoP//dJ///7mFm7ZU1Kzp5VMKtOXsmnlGR9UwL6RLY+ZoH+8dOOM2rzC6ABBLtt9HfLwAglawVIKo'
      + 'tNYeZbxkeCxCIVtUKt9iy7qWERYZhBlOsSAYq0Q4YwhhGuO9qLPF+PQgucAq9/HjJeoLS+NgZ+9BGmGLUogPuHFWT5zqjzKbyKgj'
      + '5ebjCt/gsKXCKj1vVmVQ6aO1mr0rRjFMv5GGm+EPl5J39nAWezKJ9nQzWmI26Nc9DahvZuUzr4cmq2SzzMncX9tsn/YNM3WuzX5I'
      + 'hXYGDocWhqv1vYxLcmy0oHQT2xVLCA+ddOzsOs979l9e/BTSlu+ja7yVJwpqhVKP0cx+We7SxKccdkAf7O2QGB0/zCUaQu4AvZH0'
      + 'fVEXQlB9r/3cy7Oz+5kKpVaz8RAX26OgQJFoSdVjO/G+xJOAX+8WnEJyTiQYtvQOPrZf4o827051x/yccEYx0bpSDmBVHe/Mf1Ms'
      + 'gA8auASlDSMeJwFRbcJ24jVKJi/Z7L1jaa+qwR9qM4asEAppPsGAPczH9hsvmA7lBMccm91GTYctpTCGv/PWMfkOA+nYW+rPO4gc'
      + 'cz3h/LiqfsBXKOm1jmU1XPVSXm+F75aM5Yx4qoMPEISfqcfkM6R/j279DGs4Uw7U8rhWLVav2MVFFsroq62ofpNKwBHlZc4+ckAM'
      + '6E3j2JDZZw7cjX8X928+v5DBEM9PGycgSjqA4pbcYvX6pnB78OAOsb6VT4E8p8EU01K/bg1PTbNPzuGfvFrXyhT+Kjs2AeNy01qm'
      + 'XQiekWPw6w0fXo/6bltJEfeYonuLaLa5Ztyy2bxG8s35YLR5r5Gy0AENCwJshDL9FHf4IKpGlnqZZrRAkQ6p5g0Swo9xKoLxs8OX'
      + '4KydcEuop7isUJBL6fUWVVW+cYa8qFGmoAyjaku7zNcQPDsGu3+RHL9D8GAN8w8qBfIUoAVN++x/1TOK3kwnxycrQJySTIxoKWLQ'
      + 'AaZBReWmJAMChh1NAFQmnfQXz/kdII8JuLxyzAIfMvHXlQAHsaQ5roQ5fQku+yVbZSnCSy/flWaHAG8PJf9qf/wUg12TTO0sxpWT'
      + 'RZHLeRttvsBwfr2qDl1qmN9b5OHfxdLFh60RTtDawThYKHwDRXRpBc0cEQMWJGcBDlWWLxuwhFLrKi86tDz3ILMxyJ4kOw60+I8h'
      + 'fiERwbBXjsCsYRTwwHDrmeNlUleznWj4dPxkOvIKBUxcFvMA1Sd/jfTfdOOo+MvlmynlDiFJ3bwaHNAa+6MJcOHnWauUNQBZUQZn'
      + 'qp2qiwHrNXe56RfA9b+ZF/WTFGaPX7Hf/06nNUtvBl3DxML4ma5zmrPSMcHJavUX2XoFHqyy7lguagmLmwVV9tJG/wlfySUsQwFC'
      + '9no9ThG/1JwTd6m/8B5WQDzRkKNPiUnUt/R4ImKHVGo+HappLh1qA7eGLox0YQmyuLs7/mj+0JBa02BaBsCBG9t7qjvoFvYwOVrw'
      + '/o/I1HhRG/0cnnvjk9sI4Dt3YJMJ/pC6Aygnn4OwH78J18kzdk1Mjv0wxHkY8LB6PNJAyALjqxVORLZuXEgPupp/KaFfibXrTg1v'
      + '/HkkxohF8cZYyjORYEUz4i9xu7tfFJzYvTc0rn2NACx8WQ91QmUTXkYT20tNj8emJZkMy5mkxi5mABIQ3oBSRTIcKE6NdOavihx1'
      + 'HQ/oZFlixFmTsEJ/o0T2nfOHJVahpK5jyfDCEBLBVOAxiCT4z9us6A7MsZ5XjubBnxrLTjFPwq58WaxmFRQiQIx784GPsMKfBXpY'
      + 'w1QGcRMFrFg9DgWspql1oLd7ZaeM71xrrjL/2ylKY0YhjcrqevmrSLQU3u+vfS2naZZPrR1frBhmhNGqGog55/DVOkFkZEB2t+iO'
      + 'rbOX+opnGlXT820GgujHiYtiW7wMzfh3y4UQZ53mPEjdO5UJTTxc4sy5iQ5zYb5WT2o4zBBicPfeqXJ9DaEllVKmP342C63DNGy+'
      + 'XqwNXWMbMYbiv8He/KncnfCKoIOD+AVuCIs8MWf6sNtXr1yI2oAgj83jGuh63CXKTPgA1/jDiiY+TPqkaNW+GPajUX+e+aEFOZnV'
      + '87e87czBGtrAt+YVuEDa37BRNhEulwTMzRGS2u300LpF7kGdrQCH0lY5c9EACR3zKI6oqlgmi60rqUPotvrDeFyw/48HA4iFyV6J'
      + 'Ex5HMX0Ts+IbjmBukcAXwqYPgPwjc/LAHtbb7aDdVy7UPTTx5Gg/qT95ofCppoICgAT2OYINUxNmvydy5oE+ofH+LU+fgCLqb2WO'
      + 'Oe5bAfSrzXHpD0X/rvAT45Y5olvSubpewr4LVfi1/M/v2yi+hqB7/xyUad9CTAYQWn5qSMbVvrgPxwzDuP7vKURZCtdc+KwOE73V'
      + 'XBHb3qht68VZ1WBQJy3Qe6yOQ6IU34vP7Ar9eMW9uOn+ivi2GaRZVHNgNMVlSgJ7q3O1zDoQstA0+Vx0XJ041qOLFJj4Xnpez0DL'
      + 'r/4txzGVujUB47exEdkLgB1t1Dyo3xVz4Faqc1AOj+Uvmk5Z0rAN2oJ0rCtvQ3byV74JlzQ4+DRZ1ITfwXb8XrhuuiRyr0oA3PkX'
      + 'pbueqtWnZjcGZ+x7+4+M02CGrAzf49nx5k60Ubs2lguo79So189jDkA5ZExN1kL3FEnLu08S+wMei/V9wih016KnONUv4Q/o5McI'
      + 'ak6+f4gT6by50/Y1QfN4fDlzBNKQJFixLYEGnLVF1D7LgBIW7lzPf97ZznVjs23adqmNDPS0U28tuM1+bihsgzd4sPcmgteO3Ays'
      + 'xm5SUriWsXjnlEBHLyhbBR0AxqVUbsp5Rp4VatCrTN7PcF4jGoibl9FkpdumJLYLsdVUa6nWxMSCDROzU6LafK5yt5Ik8hynvNLd'
      + 'ELgrw90mbfW4mQwL9O/cbI8vmkP7kznxlOhJ2xL9sFKJJ1kfX7NGh/Sx8r+Lf4BrQZDk1u0TYSAJqMhTBt4NkHw5oapmo74F7gXr'
      + 'SvwSKfOg6L4EmUPGrFHz48C+2uOl2qRFoJZUdZ28GdaUE+svsTF3iETaUfDH1HOCuWZOly2ETVIQyQSzhXbXN8/OH1cJI2QFv4uQ'
      + 'cyQjjPCFPBzs8njxXL3HWpO6xrVCl/Y8DHQl1fPdDAfBFgVI5bkZVuubDYVvC1INkkiJs+dgviHWszY+f7SV7Kw8z4sbh/hxCebv'
      + '5b8qygmnWZjm7zq3r3mmP457pYQ2YKylnUXORsi7QbJQoHjS5vzuKsnIRIVcuvzAB2wL+znQaivC9Gv8lBdwYh7tLmIAqBtNw+Pa'
      + 'MOGr+ezd1f3PNVUsJ4XM0PaQ2fkd+vUdodN7c2aIg3QXVyrm4ZP0cLai5ufHGDg4jnC6g6VPu0Bjb5zSkKNFJJl1P5cxhQ2qhLtS'
      + '9gG203J7jwnu+F1Y25tS8y8K6Z2wPsPc7r+SldXdA5M1SOdVwYNHnnghxPS0LORuwtC/o+8za/BGMOFg8amZsHVxDb59py5FalxI'
      + 'lpJ7pGAyRKghEZQaKAqINyJQTQUxqFaBq/BXx50WyIbi9v3h4UUlsQ5o5WSa/JDjjO8rY7vCpyO3qmNg+wcGbWAMt0N7fZTXH00j'
      + 'zzVjVQaR058BA9UjGXc4FTJnjgeehS0h/y5bLlWFS865zVcBHOb9Fr6HJEAjHhjYv37a8KzIQzBtRHk7uN03PdNseV5w8zxaZxpq'
      + 'NFlG3T2PkO4s3aRbKz1b/94d7hEmoBi4SBguFYM22nYlEY9yRIuiip432lrqRjVr4iq/inCCZbRLLNH+mG3AnE+kXjdSci9Rknr0'
      + 'OAc/N8CKYYR3pp5LwSD4/YEcJ7qhk0AQnYLLN7757CA3Ym+ZoMvD6Fi72VpxA+bVdYjn8+gU8VWqPvFLg62KZUMDajwaMss8LWc0'
      + 's68XLtYMAgXUqNfcr/pJbLG1DPfTrlZdMMlDngjD5EkrjVRR4/10hQ8I7df7K9FvIJwVxO7k0d53RaCvw9nXX1b74tq/zbSDRkYS'
      + 'D80DGkcl4sF0YfPo3LNCp/pxSqIlmK5OZXP/orPXCvuUxsmsLCwASxhEwHFRYsCFwTP9eTHMC2PzYvZXteTA6Zc5wmWywrvxj74t'
      + '9gWejGtqWr6Tejvteg4SaOtkhx/fc7qv0QagLBrKvwCl4jgalHsCdVZFqxZkSpiRTQLttszfhMgTt9MoJSmCbo5F9IjQF80lU6J5'
      + 'e/KEyy8uB9+8L+DSEsYPtH8goGRHgQqP/8i7tffIR3yKPrpNrL7Q3t0s5AqlU+qs7e5H88Fm+W2TWBo0lqi23IajwJ7aIgQU0Rlp'
      + 'nrS78zOiSupg+OXbMAN2wQoscgc9Noi4p/v/q26Ti6Yb2PY6WENOEnIOjGbU4170C495M5GZKJKraGc8Wfl74zPaXvgrTcGcYH1Q'
      + 'fLfMPCXCOBUOTYwjCIfVavOvK1k0TRtiGFkPOV3Ev+Yg78YrvHbNKG2i5K0l8vl9WmuBIo6AKViZh/XOlHgu8PY6WVfVJFuJWkRe'
      + '28xvIhEmeqs/LsuMNvNx2IzI1v5gck+B+BoexGQjByEAmwYA0Y5Ov/4K7qRuIV+02nmofd2EJf8b3DZGHW3R0bLyst8qfgtZQgPp'
      + 'pf0gNo0/ttyqD8Jrjn7WE+6qK/ZEHW2trkUAvvGILjXQuMwczywH12cq7dmS+nhwKiKFIZhze6n9B8Ee4vThdpSZHw4eidhvwaVN'
      + 'ImkpKJdkfmw4Xb8ZBNj7OUCptPcUQGicD6wDFHCn81mGlKBYIH6sfwgf/yr45EAtnKoKDxnT2OSTxJZ41h/5Lc7Qyeq1AtuIkVg9'
      + 'q1lqDHDr2Dev3ytwo8EfQJmD/a0T9QndzIPi3OWgwW0Ua+0afk/zuk7vaftyNTSv7kVAZpZt98qkHFTrlYgrUGBmLn7RuVnLm5lS'
      + '6taGYc/JUC6yU7wFYlbzFcjGx7Uc8ToDvzLcqiKTVB54N8Y9Iiu6qqTX2CAe4xFpJ669zpaKgPAEK/G5Y/ROzADVeZIor/DUZPYa'
      + '3zhgc/wFa7UaTTyUM3e4HFoZlFiETTpHC0ZHOeHUZ/M7lB/dbo/q7+zc7ymtLOkNHL4ps5ZDbz3xTfhIJmsL590v/np1w9qLfaNc'
      + 'MIrCTfaTrx1E84K3z4EtDR3QOTyzQ4Qkadii+wY7S44RTGaInR6i7Wd0wwk2U4ntYJq7cv3BlxGjOq23vKi8UARceS+fTc64SCND'
      + 'cIT8wGg+PH4uejYAToKoG0CloynXuIP/XuvH6B2ZZUiZkX3tqufQyZEeYJGld5afQCV6yH03wi8S1djB/d7uluK+Xc/s4k20+oTy'
      + 'Obb2nkTqgR/rRyHx+ea2zvoGryLYasNGayfmtyo9l9zVHwAmDEgw09VgyUdD6KaWwmOWqQEnQn5PdGdEo49bt0eZBN5NqI5NKF40'
      + '9xiZNB9ohEOyCXwGCCYmiYVHWFVN7BA1HCAPWWa1y66+LMBitvFqs9xp7u/S882Yq5toSsKLIbgkzu3BZSh4wa1vzfc6MUblOBtR'
      + 'TKta9hXlfkUMzrl1nvMrb8U3zC7GHRxDV+8W6b13uj1j4g2A0oeBq+Av0ewNCfjizYQSEJ0kZBfk3L0tkYbhHYoDmIhstUNlo5lg'
      + 'EdxMd2cejbqf/nPUqTDu2IW454dtWcenroux2rdml3xCA6oeLqms5ujoZAK6q/j+P0E1+Zh2sk2KbHXy3yuXmZnFFvW+7EWqIem4'
      + 'xg6aStUEJdABiJfvvlEeoB190kSjH3qwy6WKIljdz+jtOSNr6t2Y9KKlQLAT4IGq0D5O3j73DmE4j5EXVBSAwDWuBZ04PS6RAbPh'
      + 'RAlyCp3o3as2Qmrw8NcnFyZ3sTrqJQ0HsIFbPrBv6ZWvRHae/CwQ/r+YD6B36hm4+aVxCc7TDChc2VkKtNvR/gn/dDczL2qMHQnU'
      + 'zvT4+elgU+ZmHgemvUPpC41BQiCmmbh3NlhueHaZgceN/jvlpuR2yiddOmDTPyFix5n5gB20IleVRzXAQ0d1gQyKeC1Qezwhm1+0'
      + 'ynXHFiTRoGxRzUwBSBWz2KKb+lE2PJD+b2YGE7lPF+1V5aBJNcMOCCEXs4SFIFLLDRKkvJ8zUYxR8UVxbwFRE8ELtUiKSB25Dh0g'
      + 'TEOwcA/XaVAhDuXadewZHUqtbjwWmuxghPuIeeXdZKGoveru/aLQyNfViAQnn73oGUUoCP0KFsctGtiyoyKi2a4eSaIyCzqzmxci'
      + 'ZA9P9Etv2U3qsJqLEAyIIDc2Al82Ug5Ol0gsWbr3oN3PL2Ddyfm5Ii/BKkeNXeQ2SOZ68IEUCs5w6Y+5zHrkYh0E04Z0LWApe8JF'
      + 'WFE3Gq3tHNAodsmdMDWBJCLnknjiLF8QRjPjT/ySY/t7HuqT7zQVZWjKUdH20rqaOfeV9e+9LprVUGqPNTj5X5aweBtk94p6sdbi'
      + 'JbkUZozlu8KNceJ91LVQaJ0ijZqFminovqtwHyjan1q7QFN8/5IwLWk9Ao/M46ysAJ9abQd6ooMebmDATT0gQskakN8tK/4Ja1lB'
      + '/PdnkcQ4vYXeCfbWEC0KWbXALQ6sH+nETNjZU2FV2Zi+Oj9O9QkTQhHUZNek18gkD6R1jjZrkktLmAwB+HdhZxpMpyWFOFb+z+Vq'
      + 'mWcad6BHoVwIIjsiLAj7LCtKFrA2m3SgRPHCz4oLn2qXIkn0kINvbFYi0mmpCeyO1RhXlIqD/jghc4yLD0IEzHnwbTq+2L+ytG/q'
      + 'HNLtuJF52xFpbtVeWIZ+sJ8o5SF0U0wkhLQIAxP25m6IQpxGvh9tkvR1rppn3vcgVdv1aaCFxGc6nBhFZrnUGHDgHEWGCcDTohHW'
      + 'lhTlW86qchGOBGproSFuc6pyL1/RyB+mIcpa0H9AXgolBAkUxTI6SEdIzZlGWNblNbYPItCYdlG6LNcNfYun0Gc0zhBhoWlzH1OR'
      + 'qWDe8Zn9T1HEYG8FH9gAZ3e/KXLvP8ryOhnRxKLNI9PxKmsrnv26ujACQ+DHy6A+0GIKaCVImkXQlo85XW1NESWS8LnNJ9LVLouk'
      + 'nMmKe4qYFKm6/+TMHqatdWRVpItqwJZcoc4vv9CKJc0eBgBEdZlGPyUHFZ0oQX83sdQmkLAO2j7hylxCYLsMzPKBeg7xcqDStllW'
      + '6oggH2HJbzdtVGaEQqbFae5ZDE57/M14H5o4GK9rR6LITbp0rNlq8tfGAW56VC25kHK2gR3FQxqF4Ya64XYnlD76OnKN5Cv4CY8z'
      + 'i8RxCpTdRVVMFYurzQxvd8Boedp/VlkRDTLX8URwQxAAAAAA',
    'data:image/webp;base64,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',
    'data:image/webp;base64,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'
      + 'm59AZKFZv/9arTxhrJzWoAPgAAAA',
  ];
  /* Cenas do bônus extra (v150/item 169, prévias aprovadas):
     depois da revelação de sempre — que não muda nada — e antes
     do pódio, um bônus de cada vez: "PRIMEIRO BÔNUS EXTRA"
     aparece e recua pra longe sumindo (sem retângulo em volta),
     a frase do critério entra no lugar e fica durante a
     varredura; o ícone dele se move do seu jeito (cada um dos 14
     tem assinatura própria), passa pelos nomes, volta rápido,
     finge parar em nomes sorteados (0–5 fingidas, velocidades
     variando, ~6s) e para em quem ganhou o critério — giro no
     próprio eixo sem quadrado, explosão de brilho, contadores
     aparecem, +1 sobe e o total aumenta. Empate: brilho e +1
     para todos os empatados. O de "mais vezes em último" é a
     exceção: o ícone vem rastejando devagar direto até a pessoa
     certa, levando mais tempo (~9s ou mais). Depois do segundo
     bônus, as linhas voltam já com os totais finais e a coroa
     voa para quem ficou na frente — pode trocar de cabeça — e
     só então o pódio. Movimento reduzido/reconectar encerrado
     nem passa aqui: estado final parado direto. */
  function revelacaoBonusExtra(pt, aoTerminar) {
    var dados = pt.dados;
    var sorteados = dados.bonus.sorteados;
    var totais = {};
    dados.jogadores.forEach(function (j) { totais[j.id] = j.total; });
    pt.palco.classList.add('bonus');
    pt.bonusEl.hidden = false;

    function cena(srt, fase, depois) {
      var criterio = bonusCriterio(srt.id);
      var indiceIcone = BONUS_EXTRA_CRITERIOS.indexOf(criterio);
      var jogadores = dados.jogadores;
      var ganhadores = jogadores.map(function (j, i) {
        return srt.ganhadores.indexOf(j.id) !== -1 ? i : -1;
      }).filter(function (i) { return i >= 0; });
      pt.bonusEl.innerHTML =
        '<div class="rev-bonus-frases">' +
        '<div class="rev-bonus-titulo">' +
        (fase === 2 ? 'SEGUNDO BÔNUS EXTRA' : 'PRIMEIRO BÔNUS EXTRA') +
        '</div>' +
        '<div class="rev-bonus-criterio">' + esc(criterio.frase) +
        '</div></div>' +
        '<div class="rev-bonus-pista"><div class="rev-bonus-icone">' +
        '<div class="rev-bonus-giro"><img alt="" src="' +
        BONUS_EXTRA_ICONES[indiceIcone] + '"></div></div></div>' +
        '<div class="rev-bonus-nomes">' +
        jogadores.map(function (j, i) {
          return '<div class="rev-bonus-jogador" data-bonus-jogador="' +
            i + '" style="color:' + playerColorInfo(j.color).texto +
            '"><div class="rev-bonus-nome">' + esc(j.name) + '</div>' +
            '<div class="rev-bonus-total">' + totais[j.id] + '</div>' +
            '<div class="rev-bonus-contador"></div></div>';
        }).join('') + '</div>' +
        '<p class="rev-bonus-recado"></p>';
      var titulo = pt.bonusEl.querySelector('.rev-bonus-titulo');
      var frase = pt.bonusEl.querySelector('.rev-bonus-criterio');
      var pista = pt.bonusEl.querySelector('.rev-bonus-pista');
      var caixa = pt.bonusEl.querySelector('.rev-bonus-icone');
      var giro = pt.bonusEl.querySelector('.rev-bonus-giro');
      var recado = pt.bonusEl.querySelector('.rev-bonus-recado');
      var els = jogadores.map(function (j, i) {
        return pt.bonusEl.querySelector('[data-bonus-jogador="' + i + '"]');
      });
      var pistaRect = pista.getBoundingClientRect();
      var centros = els.map(function (el) {
        var r = el.getBoundingClientRect();
        return r.left + r.width / 2 - pistaRect.left;
      });
      var largura = caixa.offsetWidth || 70;
      var ehTartaruga = criterio.movimento === 'tartaruga';
      var alvo = ganhadores.reduce(function (soma, i) {
        return soma + centros[i];
      }, 0) / ganhadores.length;
      var espacamento = jogadores.length > 1
        ? Math.max(1, centros[1] - centros[0]) : 80;
      var pontoInicial = centros[0] - espacamento * 0.9;
      var posicaoFinal = ehTartaruga
        ? centros[ganhadores[ganhadores.length - 1]] : alvo;
      var duracao = ehTartaruga
        ? Math.round(7000 + 1100 * Math.max(0,
            (posicaoFinal - pontoInicial) / espacamento) +
            (ganhadores.length > 1 ? 700 : 0))
        : 6000;

      /* rota do suspense: passa por todos, volta rápido, para se
         mexendo um pouquinho, fingidas sorteadas no meio e para
         de verdade em quem ganhou (entre os empatados) */
      var pernas = [];
      if (ehTartaruga) {
        ganhadores.forEach(function (i, idx) {
          var ultimaVisita = idx === ganhadores.length - 1;
          pernas.push({ para: centros[i],
            tipo: ultimaVisita ? 'final' : 'visita',
            espera: ultimaVisita ? 0 : 700, jogador: i });
        });
      } else {
        var ultimo = jogadores.length - 1;
        var rFingidas = Math.random();
        var nFingidas = rFingidas < 0.18 ? 0 : rFingidas < 0.42 ? 1
          : rFingidas < 0.66 ? 2 : rFingidas < 0.84 ? 3
          : rFingidas < 0.94 ? 4 : 5;
        var fingidas = [], anterior = -1;
        for (var f = 0; f < nFingidas; f++) {
          var quem;
          do {
            quem = Math.floor(Math.random() * jogadores.length);
          } while (quem === anterior && jogadores.length > 1);
          fingidas.push(quem);
          anterior = quem;
        }
        var passaPara = function (i) {
          pernas.push({ para: centros[i], tipo: 'passa', espera: 0,
            jogador: -1 });
        };
        var fingeEm = function (i) {
          pernas.push({ para: centros[i], tipo: 'finge', jogador: i,
            espera: 90 + Math.random() * 230 });
        };
        passaPara(ultimo);
        var voltaQuem = jogadores.length > 2 && Math.random() < 0.55
          ? 1 : Math.floor(Math.random() * Math.max(1, ultimo));
        pernas.push({ para: centros[voltaQuem], tipo: 'volta',
          espera: 0, jogador: -1 });
        pernas.push({ para: centros[voltaQuem], tipo: 'tremida',
          espera: 0, jogador: voltaQuem });
        var ponta = ultimo;
        var varre = function () {
          passaPara(ponta);
          ponta = ponta === ultimo ? 0 : ultimo;
        };
        fingidas.forEach(function (i, idx) {
          if (idx === 0 && Math.random() < 0.5) varre();
          fingeEm(i);
          if (idx < fingidas.length - 1 && Math.random() < 0.45) varre();
        });
        while (pernas.length < 6) varre();
        if (Math.random() < 0.4) varre();
        if (Math.abs(pernas[pernas.length - 1].para - alvo) < 4) varre();
        pernas.push({ para: alvo, tipo: 'final', espera: 0,
          jogador: -1 });
      }
      var somaEsperas = pernas.reduce(function (a, x) {
        return a + x.espera;
      }, 0);
      var pesos = pernas.map(function (x, k) {
        var de = k === 0 ? pontoInicial : pernas[k - 1].para;
        var distancia = Math.abs(x.para - de);
        if (ehTartaruga) return Math.max(1, distancia);
        var base = 0.45 + distancia /
          Math.max(1, centros[jogadores.length - 1] - centros[0]);
        if (x.tipo === 'final') base += 0.9;
        if (x.tipo === 'tremida') base = 1.05;
        var ritmo = x.tipo === 'final' ? 0.75 + Math.random() * 0.8
          : x.tipo === 'volta' ? 0.22 + Math.random() * 0.22
          : x.tipo === 'tremida' ? 0.85 + Math.random() * 0.5
          : 0.42 + Math.pow(Math.random(), 1.4) * 1.9;
        return base * (1 + k * 0.05) * ritmo;
      });
      var somaPesos = pesos.reduce(function (a, b) { return a + b; }, 0);
      var trechos = [], relogio = 0;
      pernas.forEach(function (x, k) {
        var dur = Math.max(0, duracao - somaEsperas) * pesos[k] / somaPesos;
        trechos.push({ de: k === 0 ? pontoInicial : pernas[k - 1].para,
          para: x.para, comeca: relogio, dur: dur, espera: x.espera,
          tipo: x.tipo, jogador: x.jogador });
        relogio += dur + x.espera;
      });
      function suaviza(u) {
        return u * u * u * (u * (u * 6 - 15) + 10);
      }
      function passinhos(u, dur) {
        if (u >= 1) return 1;
        var passos = Math.max(6, Math.round(dur / 520));
        var inteiro = Math.floor(u * passos);
        var frac = u * passos - inteiro;
        var avanco = frac < 0.72 ? suaviza(frac / 0.72) : 1;
        return Math.min(1, (inteiro + avanco) / passos);
      }
      function posicaoEm(ms) {
        for (var k = 0; k < trechos.length; k++) {
          var tr = trechos[k];
          if (ms <= tr.comeca + tr.dur) {
            var u = tr.dur ? (ms - tr.comeca) / tr.dur : 1;
            if (ehTartaruga) {
              return tr.de + (tr.para - tr.de) * passinhos(u, tr.dur);
            }
            if (tr.tipo === 'tremida') {
              return tr.para + Math.sin(u * Math.PI * 5) * 7 *
                (1 - u * 0.55);
            }
            var f = tr.tipo === 'final' ? 1 - Math.pow(1 - u, 3)
              : tr.tipo === 'finge' ? 0.14 * u + 0.86 * suaviza(u)
              : tr.tipo === 'volta' ? 0.72 * u + 0.28 * suaviza(u)
              : 0.45 * u + 0.55 * suaviza(u);
            if (tr.tipo !== 'final' && tr.tipo !== 'finge') {
              if (criterio.movimento === 'encerrou') {
                f = 1 - Math.pow(1 - u, 4);
              } else if (criterio.movimento === 'ladrao') {
                f = Math.max(0, Math.min(1, f +
                  Math.sin(f * Math.PI * 6) * 0.035 *
                  Math.sin(u * Math.PI)));
              } else if (criterio.movimento === 'mao') {
                f = Math.max(0, Math.min(1, f +
                  Math.sin(u * Math.PI * 4) * 0.03 * (1 - u)));
              }
            }
            return tr.de + (tr.para - tr.de) * f;
          }
          if (ms <= tr.comeca + tr.dur + tr.espera) return tr.para;
        }
        return posicaoFinal;
      }
      function fingindoEm(ms) {
        for (var k = 0; k < trechos.length; k++) {
          var tr = trechos[k];
          if ((tr.tipo === 'finge' || tr.tipo === 'tremida' ||
               tr.tipo === 'visita') &&
              ms >= tr.comeca + tr.dur * 0.82 &&
              ms <= tr.comeca + tr.dur + tr.espera) {
            return tr.jogador;
          }
        }
        return -1;
      }
      /* assinatura de movimento de cada ícone, como na prévia */
      function assinatura(ms, u, velocidade) {
        var dir = velocidade > 0.02 ? 1 : velocidade < -0.02 ? -1 : 0;
        var vel = Math.min(1, Math.abs(velocidade) * 1.6);
        switch (criterio.movimento) {
          case 'sereia':
            return { y: Math.sin(ms / 270) * 11,
              rot: Math.sin(ms / 270 + 1.1) * 8, esc: 1, dx: 0 };
          case 'ladrao':
            return { y: -Math.abs(Math.sin(ms / 95)) * 4,
              rot: dir * 7 + Math.sin(ms / 95) * 2.5, esc: 1, dx: 0 };
          case 'mao':
            return { y: Math.sin(ms / 210) * 3,
              rot: Math.sin(ms / 210) * 6,
              esc: 1 + Math.sin(ms / 210) * 0.07,
              dx: Math.sin(ms / 240) * 7 };
          case 'colecoes':
            return { y: -Math.abs(Math.sin(ms / 340)) * 5,
              rot: Math.sin(ms / 340) * 15,
              esc: 1 + Math.abs(Math.sin(ms / 340)) * 0.05, dx: 0 };
          case 'caranguejo':
            return { y: -Math.abs(Math.sin(ms / 115)) * 6,
              rot: Math.sin(ms / 115) >= 0 ? 5 : -5, esc: 1, dx: 0 };
          case 'barco':
            return { y: Math.sin(ms / 430) * 8,
              rot: Math.sin(ms / 430 + 1.3) * 10, esc: 1, dx: 0 };
          case 'peixe':
            return { y: -Math.abs(Math.sin(ms / 370)) * 27,
              rot: -Math.cos(ms / 370) * 19 * (dir || 1), esc: 1, dx: 0 };
          case 'relogio':
            return { y: Math.sin(u * Math.PI * 4) * 6, rot: u * 360,
              esc: 1, dx: Math.cos(u * Math.PI * 4) * 4 };
          case 'encerrou':
            return { y: -Math.abs(Math.sin(ms / 80)) * 3 * vel,
              rot: dir * (4 + vel * 10), esc: 1,
              escX: 1 + vel * 0.13, escY: 1 - vel * 0.07, dx: 0 };
          case 'maior':
            return { y: -Math.sin(u * Math.PI) * 36,
              rot: -22 + u * 44,
              esc: 1 + Math.sin(u * Math.PI) * 0.1, dx: 0 };
          case 'tartaruga': {
            var fasePasso = (ms % 520) / 520;
            return { y: -Math.sin(fasePasso * Math.PI) * 2.6,
              rot: Math.sin(fasePasso * Math.PI * 2) * 2.2,
              esc: 1, dx: 0 };
          }
          case 'baralho': {
            var pulo = Math.abs(Math.sin(ms / 300));
            return { y: -pulo * 15, rot: Math.sin(ms / 300) * 4,
              esc: 1, escY: pulo < 0.18 ? 0.9 : 1, dx: 0 };
          }
          case 'descarte':
            return { y: Math.sin(ms / 520) * 4,
              rot: Math.sin(ms / 520) * 11 + dir * 3, esc: 1, dx: 0 };
          case 'duplas':
            return { y: -Math.abs(Math.sin(ms / 255)) * 9,
              rot: Math.sin(ms / 255) * 6.5, esc: 1, dx: 0 };
          default:
            return { y: 0, rot: 0, esc: 1, dx: 0 };
        }
      }

      var inicio = null, xAnterior = null, tAnterior = null;
      var geracao = pt.geracao;
      function quadro(agora) {
        if (ui.podioTela !== pt || pt.geracao !== geracao ||
            pt.fechado) return;
        if (inicio === null) inicio = agora + 1500;
        if (agora < inicio) {
          pt.quadros.push(requestAnimationFrame(quadro));
          return;
        }
        caixa.classList.add('visivel');
        var ms = Math.min(duracao, agora - inicio);
        var centro = posicaoEm(ms);
        var x = centro - largura / 2;
        var velocidade = (xAnterior === null || agora === tAnterior)
          ? 0 : (x - xAnterior) / (agora - tAnterior);
        xAnterior = x;
        tAnterior = agora;
        var inclinacao = Math.max(-8, Math.min(8, velocidade * 14));
        var ass = assinatura(ms, ms / duracao, velocidade);
        caixa.style.transform = 'translate(' + (x + ass.dx) + 'px,' +
          ass.y + 'px) rotate(' + (inclinacao + ass.rot) +
          'deg) scale(' + (ass.escX || ass.esc) + ',' +
          (ass.escY || ass.esc) + ')';
        var fingindo = ms < duracao ? fingindoEm(ms) : -1;
        els.forEach(function (el, i) {
          el.classList.toggle('quase', i === fingindo);
        });
        if (ms < duracao) {
          pt.quadros.push(requestAnimationFrame(quadro));
          return;
        }
        els.forEach(function (el) { el.classList.remove('quase'); });
        caixa.style.transform = 'translateX(' +
          (posicaoFinal - largura / 2) + 'px)';
        giro.classList.add('gira', 'explode');
        ganhadores.forEach(function (i) {
          var luz = document.createElement('div');
          luz.className = 'rev-bonus-explosao';
          luz.style.left = centros[i] + 'px';
          pista.appendChild(luz);
          revelacaoDepois(pt, 1100, function () {
            if (luz.parentNode) luz.parentNode.removeChild(luz);
          });
        });
        jogadores.forEach(function (j, i) {
          var c = els[i].querySelector('.rev-bonus-contador');
          c.textContent = (srt.contagens[j.id] || 0) + ' ' +
            criterio.unidade;
          c.classList.add('mostra');
        });
        ganhadores.forEach(function (i) {
          els[i].classList.add('brilha');
          var mais = document.createElement('div');
          mais.className = 'rev-bonus-mais-um';
          mais.textContent = '+1';
          els[i].appendChild(mais);
          totais[jogadores[i].id] += 1;
          els[i].querySelector('.rev-bonus-total').textContent =
            totais[jogadores[i].id];
        });
        recado.textContent = ganhadores.length > 1
          ? 'Empate — todos ganham +1!'
          : jogadores[ganhadores[0]].name + ' ganha +1!';
        revelacaoDepois(pt, 2300, depois);
      }
      /* título aparece e recua; a frase entra no lugar dele e o
         relógio da varredura só anda do primeiro quadro pintado */
      titulo.classList.add('aparece');
      revelacaoDepois(pt, 1080, function () {
        frase.classList.add('mostra');
      });
      pt.quadros.push(requestAnimationFrame(quadro));
    }

    cena(sorteados[0], 1, function () {
      cena(sorteados[1], 2, function () {
        /* volta para as linhas já com os totais finais, em ordem
           de colocação final; a coroa voa para quem ficou na
           frente (pode ter trocado) e aí o pódio entra */
        pt.bonusEl.hidden = true;
        pt.palco.classList.remove('bonus');
        pt.jogadores.forEach(function (j) {
          j.atual = j.dados.totalFinal;
          j.numero.textContent = String(j.atual);
          j.linha.classList.toggle('campeao',
            j.dados.posicaoFinal === 1);
          j.linha.classList.toggle('apagado',
            j.dados.posicaoFinal !== 1);
        });
        revelacaoReordenar(pt, pt.jogadores.slice().sort(function (a, b) {
          return a.dados.posicaoFinal - b.dados.posicaoFinal;
        }), true);
        revelacaoDepois(pt, 650, function () {
          if (dados.campeoesFinal.length === 1) {
            var vencedor = pt.jogadores.filter(function (x) {
              return x.dados.id === dados.campeoesFinal[0];
            })[0];
            pt.liderAtual = vencedor.dados.id;
            revelacaoCoroar(pt, vencedor, function () {
              revelacaoDepois(pt, 800, aoTerminar);
            });
          } else {
            pt.coroa.classList.add('visivel', 'flutuando');
            revelacaoDepois(pt, 800, aoTerminar);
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
      if (dados.campeoesFinal.length === 1) {
        var vencedor = dados.jogadores.filter(function (j) {
          return j.id === dados.campeoesFinal[0];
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
        if (comExplosao && dados.quartoFinalId) {
          var quarto = pt.jogadores.filter(function (j) {
            return j.dados.id === dados.quartoFinalId;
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
    if (dados.campeoesFinal.length === 1) {
      var vencedor = dados.jogadores.filter(function (j) {
        return j.id === dados.campeoesFinal[0];
      })[0];
      pt.subtitulo.innerHTML = 'Parabéns, ' +
        nomeCorHtml(vencedor.name, vencedor.color) + '!';
    } else {
      pt.subtitulo.textContent = 'Empate no topo!';
    }
    pt.subtitulo.classList.add('visivel');
    pt.jogadores.forEach(function (j) {
      j.linha.classList.add('entrando');
      j.atual = j.dados.totalFinal;
      j.numero.textContent = String(j.atual);
      if (j.dados.posicaoFinal === 1) j.linha.classList.add('campeao');
      else j.linha.classList.add('apagado');
    });
    revelacaoReordenar(pt, pt.jogadores.slice().sort(function (a, b) {
      return a.dados.posicaoFinal - b.dados.posicaoFinal;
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
            /* v150/item 169: a revelação terminou igualzinha;
               com bônus extra, as duas cenas entram aqui, antes
               do pódio */
            if (pt.dados.bonus) {
              revelacaoBonusExtra(pt, function () {
                revelacaoMostrarVencedor(pt, true);
              });
            } else {
              revelacaoMostrarVencedor(pt, true);
            }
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
  /* nome de quem encerrou (cor do jogador) para o resumo da rodada;
     null quando não há encerrador declarado */
  function encerradorNomeHtml(view, ctx) {
    if (!ctx) return null;
    var id = ctx.enderId ||
      (ctx.reason === 'ultima-chance' ? ctx.bettorId : null);
    if (!id || !view.players.some(function (p) { return p.id === id; })) {
      return null;
    }
    return nomeIdHtml(view, id);
  }

  /* v150/item 169: os dois bônus sorteados, escritos no resultado
     atrás do pódio (quem ganhou cada um e o +1) */
  function bonusExtraResumoHtml(view) {
    var br = view.bonusResult;
    if (!br || !Array.isArray(br.sorteados) || !br.sorteados.length) {
      return '';
    }
    return '<div class="bonus-extra-resumo">' +
      '<p><strong>★ Bônus extra</strong></p><ul>' +
      br.sorteados.map(function (srt) {
        var criterio = bonusCriterio(srt.id);
        return '<li>' + esc(criterio ? criterio.frase : srt.id) + ': ' +
          srt.ganhadores.map(function (pid) {
            return nomeIdHtml(view, pid);
          }).join(', ') + ' <strong>+1</strong></li>';
      }).join('') + '</ul></div>';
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
          : null,
        encerradorNomeHtml(view, r)) + '</p>' +
      metaPlacarHtml(view) + bonusExtraResumoHtml(view) +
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
        roundReasonText(h.reason, h.betWon, null,
          encerradorNomeHtml(view, h)) + '</p>' +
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

  /* v156/item 175: tocar numa carta amplia e mostra o que ela faz
     (segurar continua valendo). Quando o toque tinha uma ação de
     jogo — pegar do descarte, escolher a comprada, selecionar na
     mão — a ação não se perde: ela vira o botão dentro da carta
     ampliada, e tocar fora só fecha. */
  function botaoAmpliadaHtml(action, id, pile, rotulo) {
    return '<button class="botao grande carta-ampliada-botao" ' +
      'data-action="' + action + '"' +
      (id != null ? ' data-id="' + id + '"' : '') +
      (pile != null ? ' data-pile="' + pile + '"' : '') +
      '>' + esc(rotulo) + '</button>';
  }
  function openCardZoom(cardId, botaoHtml) {
    openModal('<div class="carta-ampliada" data-action="fechar-modal">' +
      cardImg(cardId, 'ampliada-carta') +
      '<p class="carta-ampliada-nome">' + esc(cardLabel(cardId)) + '</p>' +
      '<p class="carta-ampliada-acao">' + esc(cardActionText(cardId)) + '</p>' +
      (botaoHtml || '') +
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
  function openPileZoom(pile, cardId, botaoHtml) {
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
      acao + (botaoHtml || '') +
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
  /* v143/item 162: guia prático — um gesto por linha (lista curta),
     sem regras nem tempos de espera. */
  function telaPassoHtml(desenho, titulo, gestos) {
    return '<div class="tela-passo"><div class="tela-desenho" ' +
      'aria-hidden="true">' + desenho + '</div>' +
      '<div class="tela-texto"><h3>' + titulo + '</h3><ul>' +
      gestos.map(function (g) { return '<li>' + g + '</li>'; }).join('') +
      '</ul></div></div>';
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
      '<p><strong>Bônus extra</strong> (opção ao criar a sala): no fim ' +
      'da partida, depois da contagem dos pontos, dois critérios são ' +
      'sorteados — quem comprou mais sereia, quem roubou mais, quem ' +
      'usou mais o caranguejo e outros. Quem ganhou cada critério ' +
      'soma <strong>+1 ponto</strong>; empate, todos os empatados ' +
      'somam. Critério zerado pra todo mundo fica fora do sorteio. ' +
      'Só depois dos bônus o vencedor é declarado.</p>' +
      '<p><strong>Próxima rodada:</strong> continua a ordem da mesa — ' +
      'começa quem iria jogar em seguida. Encerrando na hora, é o ' +
      'jogador seguinte a quem encerrou; no <strong>mais uma vez de ' +
      'cada</strong>, é quem pediu, porque depois que todos jogam a ' +
      'última vez a vez ' +
      'voltaria para ele.</p>';
  }
  function regrasTelaHtml() {
    var mao3 = '<span class="tela-mao">' + cardImg(1, 'tela-carta') +
      cardImg(10, 'tela-carta') + cardImg(36, 'tela-carta') + '</span>';
    var codigoQr = '<span class="tela-codigo">KXP</span>' +
      '<span class="tela-qr"></span>';
    return telaPassoHtml(codigoQr, 'Entrar na sala', [
        'Toque em <strong>Entrar numa sala</strong> e digite o código ' +
          'de 3 letras.',
        'Ou toque em <strong>Ler QR Code</strong> e aponte a câmera.',
        'Preencha seu nome antes — sem nome, não entra.']) +
      telaPassoHtml(
        versoCartaHtml('tela-verso') + telaSetaHtml() +
          '<span class="tela-duas">' + cardImg(7, 'tela-carta') +
          cardImg(10, 'tela-carta') + '</span>',
        'Comprar do baralho', [
        'Na sua vez, toque no <strong>baralho</strong>.',
        'Descem 2 cartas: uma fica com você, a outra vai pra pilha.']) +
      telaPassoHtml(
        '<span class="tela-duas">' + cardImg(7, 'tela-carta') +
          cardImg(10, 'tela-carta') + '</span>' + telaArrastoHtml() +
          '<span class="tela-mao">' + cardImg(1, 'tela-carta') +
          cardImg(36, 'tela-carta') + '</span>',
        'Escolher a carta', [
        'Arraste a que você quer pra <strong>sua mão</strong>, embaixo.',
        'Ou toque nela e em <strong>Escolher esta carta</strong>.']) +
      telaPassoHtml(
        cardImg(10, 'tela-carta') + telaArrastoHtml() +
          '<span class="tela-duas">' + versoCartaHtml('tela-verso') +
          cardImg(15, 'tela-carta') + '</span>',
        'Descartar a outra', [
        'Arraste a outra pra uma <strong>pilha</strong>.',
        'Ou toque na pilha e depois na carta.',
        'Pilha vazia? O descarte vai pra ela.']) +
      telaPassoHtml(
        cardImg(7, 'tela-carta') + telaArrastoHtml() + mao3,
        'Pegar do descarte', [
        'Em vez de comprar: arraste a carta de cima da pilha pra ' +
          'sua mão.',
        'Ou toque nela e em <strong>Pegar esta carta</strong>.']) +
      telaPassoHtml(
        '<span class="tela-dupla">' + cardImg(3, 'tela-carta') +
          '<span class="tela-dupla-sobre">' + cardImg(4, 'tela-carta') +
          '</span></span><span class="tela-botoes-dupla">' +
          '<span class="tela-selo-botao">Usar</span>' +
          '<span class="tela-selo-botao tela-selo-agora">Agora não</span>' +
          '</span>',
        'Usar uma dupla', [
        'Apareceu <strong>Usar / Agora não</strong>? Toque em ' +
          '<strong>Usar</strong>.',
        'Ou arraste uma carta sobre o par dela na mão.']) +
      telaPassoHtml(
        '<span class="tela-crab">' + cardImg(24, 'tela-carta') +
          cardImg(18, 'tela-carta tela-crab-escolhida') +
          cardImg(43, 'tela-carta') + telaToqueHtml() + '</span>',
        'Caranguejos', [
        'Toque numa pilha: ela abre <strong>todas as cartas</strong> dela.',
        'Toque na que você quer — ou arraste pra mão.']) +
      telaPassoHtml(
        '<span class="tela-roubo-tela"><span class="tela-versos">' +
          '<span class="tela-verso-num">' + versoCartaHtml('tela-verso') +
          '<b>1</b></span>' +
          '<span class="tela-verso-num tela-verso-tocado">' +
          versoCartaHtml('tela-verso') + '<b>2</b></span>' +
          '<span class="tela-verso-num">' + versoCartaHtml('tela-verso') +
          '<b>3</b></span></span></span>',
        'Roubar — tubarão + nadador', [
        'Toque em <strong>quem</strong> você quer roubar.',
        'Depois toque numa <strong>carta virada</strong> dele.']) +
      telaPassoHtml(
        '<span class="tela-mao">' + cardImg(7, 'tela-carta') +
          cardImg(15, 'tela-carta') + cardImg(24, 'tela-carta') +
          '</span><span class="tela-selo-botao">🔀 Embaralhar</span>',
        'Roubaram de você', [
        'Embaralhe sua mão arrastando as cartas — ou toque em ' +
          '<strong>🔀</strong>.',
        'Toque em <strong>Pronto, pode pegar</strong>.']) +
      telaPassoHtml(
        '<span class="tela-encerrar">' +
          '<span class="tela-botao-stop">Encerrar a rodada</span>' +
          '<span class="tela-botao-uc">Mais uma vez de cada</span>' +
          '<span class="tela-botao-continuar">Continuar a rodada</span>' +
          '</span>',
        'Encerrar a rodada', [
        'Com <strong>7+ pontos</strong>, três botões sobem no meio ' +
          'da tela.',
        'Toque no que você quer.']) +
      telaPassoHtml(
        '<span class="tela-contagem">3</span>' +
          telaToqueHtml().replace('tela-toque', 'tela-toque tela-toque-solto'),
        'Desfazer', [
        'Jogou e se arrependeu? <strong>Toque na tela</strong> antes ' +
          'da contagem acabar.',
        'A carta volta e você joga de novo.']) +
      telaPassoHtml(
        '<span class="tela-pontos">7 pts ⓘ</span>' + telaSetaHtml() +
          '<span class="tela-balao">Dupla +1<br>Pinguins +3</span>',
        'Ver seus pontos', [
        'Toque na <strong>pílula dourada</strong> embaixo da sua mão.']) +
      telaPassoHtml(
        '<span class="tela-selo-botao tela-selo-topo">Placar</span>' +
          '<span class="tela-selo-botao tela-selo-topo">Jogadores</span>',
        'Placar e jogadores', [
        'Toque em <strong>Placar</strong> pra ver os pontos de todos.',
        'O placar aberto rola <strong>só por dentro</strong> dele.',
        'Toque em <strong>Jogadores</strong> pra ver quantas cartas ' +
          'cada um tem.']) +
      telaPassoHtml(codigoQr, 'Convite', [
        'Toque em <strong>Convite</strong> pra ver o código da sala.',
        'Toque em <strong>Mostrar QR Code</strong> pra exibir o QR.']) +
      telaPassoHtml(
        '<span class="tela-selo-botao tela-selo-topo">' +
          'Sea Salt &amp; Paper</span>',
        'Menu do jogo', [
        'Toque no <strong>nome do jogo</strong>, lá em cima.',
        'Abre <strong>Como jogar</strong>, <strong>Ver o vídeo</strong> ' +
          'e <strong>Sair da sala</strong>.']) +
      telaPassoHtml(
        '<span class="tela-mao-aberta"><span class="tela-mao-alca">' +
          '</span><span class="tela-mao-fileiras">' +
          cardImg(7, 'tela-carta') + cardImg(15, 'tela-carta') +
          cardImg(24, 'tela-carta') + cardImg(43, 'tela-carta') +
          cardImg(50, 'tela-carta') + cardImg(52, 'tela-carta') +
          '</span></span>',
        'Sua mão', [
        'Arraste a mão <strong>pra cima</strong> pra ver todas as cartas.',
        'Arraste uma carta <strong>pro lado</strong> pra mudar a ordem.',
        '<strong>Toque</strong> numa carta pra ver ela grande e o que ela faz.']) +
      telaPassoHtml(
        '<span class="tela-selo-botao">Vire o celular de volta</span>',
        'Tela em pé', [
        'No <strong>celular</strong>, jogue com a tela <strong>em pé</strong>.',
        'No <strong>iPad ou tablet</strong>, deitado pode.',
        'Arrastar pra cima ou pra baixo <strong>não move a tela</strong>.']);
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
    { titulo: 'O objetivo', tempo: 6.63 },
    { titulo: 'Sua vez', tempo: 20.0 },
    { titulo: 'Duplas e poderes', tempo: 36.49 },
    { titulo: 'Roubaram de você', tempo: 58.77 },
    { titulo: 'Coleções e sereias', tempo: 78.63 },
    { titulo: 'STOP ou ÚLTIMA CHANCE', tempo: 99.88 },
    { titulo: 'Mexendo na tela', tempo: 122.74 },
    { titulo: 'A contagem', tempo: 142.31 },
    { titulo: 'Jogar junto', tempo: 165.91 }
  ];
  var VIDEO_DURACAO = 184.41;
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
    return fetch('video-parte-' + (indice + 1) + '.js?v=144')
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
        ev.target.closest('.mao-alca, #titulo-botao, ' +
          '.jogadores-botao, .jogadores-popup, .roubo-aviso, ' +
          '.video-jogador')) return;
    /* v147/item 166: com a confirmação de encerrar aberta, tocar
       nela (botões, cartão ou véu para voltar) não desfaz nem
       cancela a contagem da vez atrás dela */
    if ((ui.confirmarEncerrarAberto || ui.menuLogoAberto) &&
        ev.target.closest && ev.target.closest('#modal')) return;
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
        !ev.target.closest('#titulo-botao')) {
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
      case 'alternar-bonus-extra': {
        /* ticar/destica sem redesenhar (não perde nome/código
           digitados); a escolha fica guardada para a próxima sala */
        ui.bonusExtraCriar = !ui.bonusExtraCriar;
        try {
          localStorage.setItem('ssp-bonus-extra',
            ui.bonusExtraCriar ? '1' : '0');
        } catch (e) { /* sem guardar: vale só nesta abertura */ }
        var opcaoBonus = ev.target.closest(
          '[data-action="alternar-bonus-extra"]');
        if (opcaoBonus) {
          opcaoBonus.classList.toggle('ligada', ui.bonusExtraCriar);
          opcaoBonus.setAttribute('aria-checked',
            ui.bonusExtraCriar ? 'true' : 'false');
        }
        /* v153/item 172: espiadas/caracol só com o bônus ligado */
        atualizarEspiadasBonus();
        break;
      }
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
      case 'abrir-menu-titulo': abrirMenuLogo(); break;
      case 'regras': openRules(); break;
      case 'ver-video': openVideo(); break;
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
        /* v156: tocar no topo da pilha amplia e mostra o efeito;
           na fase de compra da própria vez, o botão dentro da
           ampliada é que pega a carta (arrastar pra mão continua
           pegando direto). Fora da vez, só amplia. */
        if (ui.view && ui.view.phase === 'playing' &&
            ui.view.currentId === ui.view.youId &&
            ui.view.turnPhase === 'draw' && !ui.view.pendingEffect) {
          openPileZoom(Number(pile), null,
            botaoAmpliadaHtml('pegar-descarte-confirmar', null,
              Number(pile), 'Pegar esta carta'));
        } else {
          openPileZoom(Number(pile), null);
        }
        break;
      case 'pegar-descarte-confirmar':
        closeModal();
        if (ui.view && ui.view.phase === 'playing' &&
            ui.view.currentId === ui.view.youId &&
            ui.view.turnPhase === 'draw' && !ui.view.pendingEffect) {
          doAction({ type: 'takeDiscard', pile: Number(pile) });
        }
        break;
      case 'ampliar-carta':
        openCardZoom(Number(id));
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
        render();
        break;
      case 'encerrar-partida': {
        /* v147/item 166: abre a confirmação no meio da tela, fundo
           borrado — sem tocar na contagem da vez nem no estado */
        if (!ui.view || (ui.view.phase !== 'playing' &&
            ui.view.phase !== 'roundEnd')) break;
        confirmarEncerrarPartida();
        break;
      }
      case 'confirmar-encerrar-partida': {
        /* confirmou: fecha e encerra para todos (revelação/pódio
           pelo placar atual, como antes) */
        var podeEncerrar = ui.view &&
          (ui.view.phase === 'playing' || ui.view.phase === 'roundEnd');
        closeModal();
        if (podeEncerrar) doAction({ type: 'endMatch' });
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
        /* v156: tocar na comprada amplia e mostra o efeito; a
           escolha é o botão dentro da ampliada (arrastar continua
           escolhendo direto) */
        openCardZoom(Number(id),
          botaoAmpliadaHtml('escolher-fica-confirmar', Number(id), null,
            ui.descartarPilha != null && ui.view &&
              ui.view.pendingDraw.length > 1
              ? 'Descartar esta carta aqui' : 'Escolher esta carta'));
        break;
      }
      case 'escolher-fica-confirmar': {
        if (compraAnimando()) break;
        closeModal();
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
        /* v156: tocou na tracejada (tem id) amplia e mostra o
           efeito, com o botão de escolher de novo dentro; tocou
           no lugar vazio (sem id), as duas voltam direto */
        if (id != null) {
          openCardZoom(Number(id),
            botaoAmpliadaHtml('desfazer-escolha-confirmar', null, null,
              'Escolher de novo'));
          break;
        }
        ui.keepChoice = null;
        ui.keepChoicePos = null;
        ui.descartarPilha = null;
        render();
        break;
      case 'desfazer-escolha-confirmar':
        closeModal();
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
        /* v156: tocar na carta da mão amplia e mostra o efeito;
           selecionar pra dupla (ou trocar a escolha) é o botão
           dentro da ampliada. Fora da fase de ação, só amplia.
           Embaralhando no roubo, o toque continua trocando as
           posições direto (acima), como sempre. */
        var cardId = Number(id);
        var podeSelecionar = ui.view && ui.view.phase === 'playing' &&
          ui.view.currentId === ui.view.youId &&
          ui.view.turnPhase === 'action' && !ui.view.pendingEffect;
        if (!podeSelecionar) {
          openCardZoom(cardId);
          break;
        }
        if (ui.view.canRedoKeep &&
            cardId === ui.view.canRedoKeep.keptId) {
          openCardZoom(cardId,
            botaoAmpliadaHtml('selecionar-carta-confirmar', cardId, null,
              'Trocar a escolha'));
          break;
        }
        openCardZoom(cardId,
          botaoAmpliadaHtml('selecionar-carta-confirmar', cardId, null,
            ui.selected.indexOf(cardId) !== -1
              ? 'Desselecionar' : 'Selecionar'));
        break;
      }
      case 'selecionar-carta-confirmar': {
        closeModal();
        if (!ui.view || ui.view.phase !== 'playing' ||
            ui.view.currentId !== ui.view.youId ||
            ui.view.turnPhase !== 'action' || ui.view.pendingEffect) break;
        var cardIdConf = Number(id);
        if (ui.view.canRedoKeep &&
            cardIdConf === ui.view.canRedoKeep.keptId) {
          doAction({ type: 'redoKeep' });
          break;
        }
        var idxConf = ui.selected.indexOf(cardIdConf);
        if (idxConf !== -1) ui.selected.splice(idxConf, 1);
        else {
          ui.selected.push(cardIdConf);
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
