// Sincronização das ferramentas do Hub com um repositório privado no GitHub.
//
// Cada ferramenta continua guardando seus dados no aparelho (localStorage) e,
// com o token conectado (na página do Hub), também num arquivo JSON do
// repositório de dados. O arquivo é a cópia compartilhada entre aparelhos e o
// que o Claude edita. Cada aparelho guarda a última versão sincronizada
// ("base") para mesclar em três vias quando os dois lados mudaram.
//
// Uso numa ferramenta:
//   var sync = HubSync.iniciar({
//     arquivo: 'mala.json',            // arquivo no repositório
//     ler: function () { return estado; },
//     migrar: function (dados) { ...; return dados; },   // normaliza o que veio do GitHub
//     aplicar: function (novo) { estado = novo; gravarLocal(); render(); },
//     locais: ['abertos']              // opcional: chaves que ficam só no aparelho
//   });
//   e, a cada edição, sync.alterado() (depois de gravar no localStorage).
(function () {
  'use strict';

  var REPO = { dono: 'guivg', nome: 'hub_pessoal_dados' };
  var CHAVE_TOKEN = 'hub:github-token';

  function lerLS(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function gravarLS(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) {} }
  function token() { return lerLS(CHAVE_TOKEN) || ''; }

  // ── GitHub ──
  function api(caminho, metodo, corpo, tk) {
    return fetch('https://api.github.com/repos/' + REPO.dono + '/' + REPO.nome + caminho, {
      method: metodo || 'GET', cache: 'no-store',
      headers: { Authorization: 'Bearer ' + (tk || token()), Accept: 'application/vnd.github+json' },
      body: corpo ? JSON.stringify(corpo) : undefined
    });
  }
  function erroHttp(r) {
    if (r.status === 401) return 'token inválido ou expirado';
    if (r.status === 403) return 'o token não tem permissão de escrita no repositório';
    if (r.status === 404) return 'repositório não encontrado (o token tem acesso a ele?)';
    return 'o GitHub respondeu ' + r.status;
  }
  function paraB64(texto) {
    var bytes = new TextEncoder().encode(texto), bin = '';
    for (var k = 0; k < bytes.length; k += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(k, k + 0x8000));
    return btoa(bin);
  }
  function deB64(b64) {
    var bin = atob(b64.replace(/\s/g, '')), bytes = new Uint8Array(bin.length);
    for (var k = 0; k < bin.length; k++) bytes[k] = bin.charCodeAt(k);
    return new TextDecoder().decode(bytes);
  }

  // ── Mescla em três vias ──
  // O que só um lado mudou prevalece. Se os dois mudaram o mesmo valor, vale este aparelho.
  // Listas de objetos com "id" são mescladas item a item; listas de textos/números, como conjuntos.
  // Item excluído de um lado volta se o outro lado o editou.
  function igual(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
  function copia(x) { return x === undefined ? undefined : JSON.parse(JSON.stringify(x)); }
  function eObjeto(x) { return x && typeof x === 'object' && !Array.isArray(x); }
  function comId(lista) { return lista.every(function (x) { return eObjeto(x) && x.id != null; }); }
  function simples(lista) { return lista.every(function (x) { return x === null || typeof x !== 'object'; }); }

  function mesclar(b, l, r) {
    if (igual(l, r)) return copia(l);
    if (igual(l, b)) return copia(r);
    if (igual(r, b)) return copia(l);
    if (Array.isArray(l) && Array.isArray(r)) {
      var bl = Array.isArray(b) ? b : [];
      if (comId(l) && comId(r) && comId(bl)) return porId(bl, l, r);
      if (simples(l) && simples(r) && simples(bl)) return conjunto(bl, l, r);
      return copia(l);
    }
    if (eObjeto(l) && eObjeto(r)) return objeto(eObjeto(b) ? b : {}, l, r);
    return copia(l);
  }
  function objeto(b, l, r) {
    var out = {};
    Object.keys(l).concat(Object.keys(r)).forEach(function (k) {
      if (k in out) return;
      var emL = k in l, emR = k in r, emB = k in b;
      if (emL && emR) { var v = mesclar(b[k], l[k], r[k]); if (v !== undefined) out[k] = v; return; }
      var so = emL ? l[k] : r[k];
      // só um lado tem: ou foi criada ali, ou o outro lado excluiu
      if (!emB || !igual(so, b[k])) out[k] = copia(so);
    });
    return out;
  }
  function porId(b, l, r) {
    function mapa(lista) { var m = {}; lista.forEach(function (x) { m[x.id] = x; }); return m; }
    var B = mapa(b), L = mapa(l), R = mapa(r), vistos = {}, out = [];
    r.concat(l).forEach(function (x) {
      var id = x.id;
      if (vistos[id]) return;
      vistos[id] = true;
      var vb = B[id], vl = L[id], vr = R[id];
      if (vl && vr) { out.push(mesclar(vb, vl, vr)); return; }
      var so = vl || vr;
      if (!vb || !igual(so, vb)) out.push(copia(so));
    });
    return out;
  }
  function conjunto(b, l, r) {
    function tem(lista, x) { return lista.some(function (y) { return y === x; }); }
    var out = l.filter(function (x) { return !(tem(b, x) && !tem(r, x)); });
    r.forEach(function (x) { if (!tem(b, x) && !tem(out, x)) out.push(x); });
    return out;
  }

  // ── Indicador no topo da página ──
  var indicador = null;
  function mostrar(estado, texto) {
    if (!indicador) {
      var h1 = document.querySelector('.topo h1');
      if (!h1) return;
      indicador = document.createElement('button');
      indicador.type = 'button';
      indicador.className = 'sync-ponto';
      indicador.innerHTML = '<i aria-hidden="true"></i><span></span>';
      h1.appendChild(indicador);
    }
    indicador.dataset.estado = estado;
    indicador.title = texto;
    indicador.setAttribute('aria-label', 'Sincronização: ' + texto);
    indicador.querySelector('span').textContent = estado === 'erro' ? texto : '';
  }

  // ── Uma ferramenta ──
  function iniciar(op) {
    var chaveSync = op.chaveSync || 'hub-sync:' + op.arquivo;
    var caminho = '/contents/' + op.arquivo;
    var locais = op.locais || [];
    var sync = {};
    try { sync = JSON.parse(lerLS(chaveSync)) || {}; } catch (e) {}
    var s = { ocupado: false, deNovo: false, mudouDurante: false, timer: null };

    function gravarSync() { gravarLS(chaveSync, JSON.stringify(sync)); }
    // Os dados que vão para o GitHub (sem as chaves só deste aparelho)
    function semLocais(x) {
      if (eObjeto(x)) locais.forEach(function (k) { delete x[k]; });
      return x;
    }
    function retrato() { return semLocais(copia(op.ler())); }
    function migrar(x) { return semLocais(op.migrar ? op.migrar(x) : x); }
    function aplicar(novo) {
      var atual = op.ler();
      if (eObjeto(novo) && eObjeto(atual)) locais.forEach(function (k) { if (k in atual) novo[k] = atual[k]; });
      op.aplicar(novo);
    }

    async function baixar() {
      var r = await api(caminho);
      if (r.status === 404) {
        // arquivo ainda não existe, ou o token não enxerga o repositório
        var repo = await api('');
        if (!repo.ok) throw new Error(erroHttp(repo));
        return null;
      }
      if (!r.ok) throw new Error(erroHttp(r));
      var j = await r.json();
      return { sha: j.sha, dados: JSON.parse(deB64(j.content)) };
    }
    async function enviar(sha, dados) {
      var corpo = { message: op.arquivo.replace(/\.json$/, '') + ': atualização pelo app', content: paraB64(JSON.stringify(dados, null, 2) + '\n') };
      if (sha) corpo.sha = sha;
      var r = await api(caminho, 'PUT', corpo);
      if (r.status === 409 || r.status === 422) return null; // alguém gravou antes
      if (!r.ok) throw new Error(erroHttp(r));
      return (await r.json()).content.sha;
    }

    async function sincronizar() {
      if (!token()) { if (indicador) indicador.hidden = true; return; }
      if (indicador) indicador.hidden = false;
      if (s.ocupado) { s.deNovo = true; return; }
      clearTimeout(s.timer);
      s.ocupado = true; s.mudouDurante = false;
      mostrar('ocupado', 'Sincronizando…');
      try {
        for (var tentativa = 0; ; tentativa++) {
          if (tentativa === 3) throw new Error('outro aparelho está gravando ao mesmo tempo; tente de novo');
          var remoto = await baixar();
          if (remoto && remoto.sha !== sync.sha) {
            var dados = migrar(remoto.dados);
            var textoRemoto = JSON.stringify(dados);
            var local = retrato();
            // primeira sincronização deste aparelho com um arquivo que já existe: adota o GitHub
            var novo = sync.sujo && sync.base ? mesclar(JSON.parse(sync.base), local, dados) : dados;
            novo = migrar(novo);
            sync.sha = remoto.sha; sync.base = textoRemoto;
            sync.sujo = JSON.stringify(novo) !== textoRemoto;
            gravarSync();
            if (!igual(novo, local)) aplicar(copia(novo));
          }
          var agora = retrato();
          if (remoto && (!sync.sujo || JSON.stringify(agora) === sync.base)) { sync.sujo = false; break; }
          var sha = await enviar(remoto ? remoto.sha : null, agora);
          if (!sha) continue; // baixa, mescla e tenta de novo
          sync.sha = sha; sync.base = JSON.stringify(agora); sync.sujo = false;
          break;
        }
        if (s.mudouDurante) { sync.sujo = true; s.deNovo = true; }
        gravarSync();
        var d = new Date();
        mostrar('ok', 'Sincronizado às ' + ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2));
      } catch (e) {
        mostrar('erro', 'Não sincronizou: ' + (e && e.message && !/fetch|network|load/i.test(e.message) ? e.message : 'sem conexão'));
      }
      s.ocupado = false;
      if (s.deNovo) { s.deNovo = false; sincronizar(); }
    }

    function alterado() {
      if (!token()) return;
      sync.sujo = true; gravarSync();
      if (s.ocupado) s.mudouDurante = true;
      if (indicador && indicador.dataset.estado !== 'ocupado') mostrar('pendente', 'Alterações a enviar');
      clearTimeout(s.timer);
      s.timer = setTimeout(sincronizar, 1500);
    }

    // Migração ao abrir (versão nova da ferramenta) também precisa subir
    if (token() && sync.base && JSON.stringify(retrato()) !== sync.base) { sync.sujo = true; gravarSync(); }

    document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') sincronizar(); });
    window.addEventListener('online', sincronizar);
    document.addEventListener('click', function (ev) { if (ev.target.closest && ev.target.closest('.sync-ponto')) sincronizar(); });
    if (token()) { mostrar(sync.sujo ? 'pendente' : 'ok', sync.sujo ? 'Alterações a enviar' : 'Conectado'); sincronizar(); }

    return { alterado: alterado, sincronizar: sincronizar };
  }

  // ── Conexão (página do Hub) ──
  async function conectar(tk) {
    var r = await api('', 'GET', null, tk);
    if (!r.ok) throw new Error(erroHttp(r));
    var j = await r.json();
    if (!j.permissions || !j.permissions.push) throw new Error(erroHttp({ status: 403 }));
    gravarLS(CHAVE_TOKEN, tk);
  }
  function desconectar() {
    gravarLS(CHAVE_TOKEN, null);
    // esquece o vínculo de cada ferramenta; os dados no aparelho ficam
    try {
      Object.keys(localStorage).forEach(function (k) { if (/^hub-sync:|^guarda-roupa:sync$/.test(k)) localStorage.removeItem(k); });
    } catch (e) {}
  }

  window.HubSync = { iniciar: iniciar, conectar: conectar, desconectar: desconectar, conectado: function () { return !!token(); }, mesclar: mesclar };
})();
