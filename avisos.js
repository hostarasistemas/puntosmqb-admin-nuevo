// Pestaña "Avisos" del admin
const URL_ENVIAR_AVISO = 'https://wgeyefwdsztqqwthmghm.supabase.co/functions/v1/enviar-aviso';

(function () {
  const campo = 'w-full bg-black/20 border border-white/10 rounded-xl p-3 text-sm';
  const sec = document.createElement('div');
  sec.id = 'section-avisos';
  sec.className = 'hidden space-y-4 max-w-xl mx-auto';
  sec.innerHTML = `
    <div><h2 class="text-2xl font-black">Avisos</h2>
      <p class="text-xs text-slate-500">Llegan a todos los celulares que activaron las notificaciones.</p></div>
    <div class="glass p-5 rounded-3xl border border-white/10 space-y-3">
      <div id="avisoPlantillas" class="flex flex-wrap gap-2"></div>
      <input id="avisoTitulo" maxlength="50" placeholder="Título" class="${campo}">
      <textarea id="avisoTexto" maxlength="140" rows="3" placeholder="Mensaje" class="${campo}"></textarea>
      <button id="avisoEnviar" class="w-full bg-blue-600 hover:bg-blue-500 text-white rounded-xl p-3 text-sm font-bold">Enviar aviso</button>
    </div>
    <div class="glass p-5 rounded-3xl border border-white/10 space-y-3">
      <div class="flex items-center justify-between gap-3">
        <div><h3 class="text-sm font-black">Con avisos activados</h3>
          <p id="avisoResumen" class="text-xs text-slate-500">Cargando…</p></div>
        <button id="avisoRefrescar" class="px-3 py-1.5 rounded-full border border-white/10 text-xs font-bold">Actualizar</button>
      </div>
      <div id="avisoLista" class="max-h-72 overflow-y-auto divide-y divide-white/5"></div>
    </div>`;
  document.getElementById('section-gestion').parentElement.appendChild(sec);

  const titulo = sec.querySelector('#avisoTitulo'), texto = sec.querySelector('#avisoTexto'), boton = sec.querySelector('#avisoEnviar');
  [['Oferta', '🔥 Oferta de hoy', 'Solo por hoy: '],
   ['Novedad', '🍔 Algo nuevo en la carta', 'Vení a probar '],
   ['Te esperamos', '¿Sale una burger? 🍟', 'Te esperamos esta noche y sumás puntos.']].forEach(([nombre, t, m]) => {
    const b = document.createElement('button');
    b.textContent = nombre;
    b.className = 'px-3 py-1.5 rounded-full border border-white/10 text-xs font-bold';
    b.onclick = () => { titulo.value = t; texto.value = m; texto.focus(); };
    sec.querySelector('#avisoPlantillas').appendChild(b);
  });

  async function enviar() {
    boton.disabled = true; boton.textContent = 'Enviando…';
    try {
      const idToken = await firebase.auth().currentUser.getIdToken();
      const r = await fetch(URL_ENVIAR_AVISO, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
        body: JSON.stringify({ titulo: titulo.value.trim(), texto: texto.value.trim() })
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || r.status);
      console.log('Respuesta de enviar-aviso:', data); // diagnóstico: ver proyecto e ids
      showToast(`Aviso enviado a ${data.enviados} de ${data.total} dispositivos`, 'success');
      titulo.value = texto.value = '';
    } catch (e) {
      showToast('No se pudo enviar: ' + e.message, 'error');
    }
    boton.disabled = false; boton.textContent = 'Enviar aviso';
  }

  // ── Listado de clientes con avisos activados ──
  const resumen = sec.querySelector('#avisoResumen'), lista = sec.querySelector('#avisoLista');
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const hace = iso => {
    const t = Date.parse(iso);
    if (!t) return 'sin fecha';
    const m = Math.floor((Date.now() - t) / 60000);
    if (m < 2) return 'recién';
    if (m < 60) return `hace ${m} min`;
    const h = Math.floor(m / 60);
    if (h < 24) return `hace ${h} h`;
    const d = Math.floor(h / 24);
    return d === 1 ? 'hace 1 día' : `hace ${d} días`;
  };
  let cargandoLista = false, ultimaCarga = 0;

  async function cargarLista() {
    if (cargandoLista) return;
    cargandoLista = true;
    resumen.textContent = 'Cargando…';
    try {
      const snap = await db.collection('push_tokens').get();
      const porTarjeta = new Map();
      snap.forEach(d => {
        const { tarjeta, actualizado } = d.data();
        const k = tarjeta || '—';
        const g = porTarjeta.get(k) || { tarjeta: k, dispositivos: 0, ultima: '' };
        g.dispositivos++;
        if ((actualizado || '') > g.ultima) g.ultima = actualizado || '';
        porTarjeta.set(k, g);
      });
      const grupos = [...porTarjeta.values()];
      await Promise.all(grupos.map(async g => {
        let u = (typeof usuarios !== 'undefined' && Array.isArray(usuarios)) ? usuarios.find(x => x.tarjeta === g.tarjeta) : null;
        if (!u && g.tarjeta !== '—') {
          try { const s = await db.collection('usuarios').doc(g.tarjeta).get(); if (s.exists) u = s.data(); } catch (_) {}
        }
        g.nombre = (u && u.nombre) || 'Sin nombre';
        g.telefono = (u && u.telefono) || '';
      }));
      grupos.sort((a, b) => b.ultima.localeCompare(a.ultima));
      const disp = snap.size;
      resumen.textContent = grupos.length
        ? `${grupos.length} ${grupos.length === 1 ? 'cliente' : 'clientes'} · ${disp} ${disp === 1 ? 'dispositivo' : 'dispositivos'}`
        : 'Nadie activó las notificaciones todavía';
      lista.innerHTML = grupos.map(g => `
        <div class="flex items-center justify-between gap-3 py-2.5">
          <div class="min-w-0">
            <p class="text-sm font-bold truncate">${esc(g.nombre)}</p>
            <p class="text-[11px] text-slate-500 truncate">Tarjeta ${esc(g.tarjeta)}${g.telefono ? ' · ' + esc(g.telefono) : ''}</p>
          </div>
          <div class="text-right flex-shrink-0">
            <p class="text-[11px] text-slate-400">${hace(g.ultima)}</p>
            ${g.dispositivos > 1 ? `<p class="text-[10px] text-slate-500">${g.dispositivos} dispositivos</p>` : ''}
          </div>
        </div>`).join('');
      ultimaCarga = Date.now();
    } catch (e) {
      resumen.textContent = 'No se pudo leer el listado: ' + e.message;
      lista.innerHTML = '';
    }
    cargandoLista = false;
  }

  sec.querySelector('#avisoRefrescar').onclick = cargarLista;
  // Se carga al abrir la pestaña (y no más de una vez cada 30 s)
  new MutationObserver(() => {
    if (!sec.classList.contains('hidden') && Date.now() - ultimaCarga > 30000) cargarLista();
  }).observe(sec, { attributes: true, attributeFilter: ['class'] });

  boton.onclick = () => {
    if (!titulo.value.trim() || !texto.value.trim()) return showToast('Completá título y mensaje', 'warn');
    showConfirm({
      tipo: 'info',
      titulo: '¿Enviar aviso a todos?',
      mensaje: `Va a llegar a todos los clientes que activaron las notificaciones: “${titulo.value.trim()} — ${texto.value.trim()}”. Una vez enviado no se puede deshacer.`,
      labelAceptar: 'Enviar aviso',
      onAceptar: enviar
    });
  };
})();