// ── Fecha del día en hora de Argentina (AAAA-MM-DD) ─────────
// toISOString() devuelve la fecha en UTC: después de las 21 h en Argentina
// ya marca el día siguiente. Esto usa siempre la zona horaria de Argentina,
// aunque la PC tenga mal configurada la suya.
function fechaHoyLocal(d = new Date()) {
    try {
        return new Intl.DateTimeFormat('en-CA', {
            timeZone: 'America/Argentina/Buenos_Aires',
            year: 'numeric', month: '2-digit', day: '2-digit'
        }).format(d); // en-CA da el formato 2026-12-08
    } catch (e) {
        const p = (x) => String(x).padStart(2, '0');
        return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    }
}

let clienteActual = null;
let tarjetaBuscadaActual = null;
let esMozo = false; // true cuando el usuario logueado es mozo@masqueburgers.com

// ── Sistema de reserva de tarjetas ────────────────────────────
// Al validar una tarjeta libre se escribe un lock en Firestore al instante.
// Eso la marca como "En asignación" para todos los demás en tiempo real.
// El lock se libera al activar la tarjeta o al volver atrás.
let tarjetaReservadaActual = null;   // número de tarjeta que este dispositivo tiene reservada

// ── Listener de tiempo real para la sección stock ─────────────
let stockUnsubscribe = null;         // función para cancelar el listener de Firestore

// ── Listener de locks en tiempo real ──────────────────────────
let locksUnsubscribe = null;         // función para cancelar el listener de locks
let locksVigentesRT = new Set();     // Set actualizado en tiempo real, sin await

// ── Tarjeta oculta (no aparece en listado ni búsqueda del admin) ──
const TARJETA_OCULTA = '99441180'; // ← reemplazá con tu número real de tarjeta

// ── Emails autorizados y sus roles ────────────────────────────────
const ROLES = {
    'ludmila@masqueburgers.com': 'Ludmila - Moza',
    'elvio@masqueburgers.com': 'Elvio - Mozo',
    // Cualquier otro email autenticado se trata como admin
};

// ── Helpers UI ─────────────────────────────────────────────
function hideLoader() { document.getElementById('global-loader')?.classList.add('hidden-loader'); }

// ── Scroll lock ────────────────────────────────────────────
let _scrollLockCount = 0;
function lockScroll() {
    _scrollLockCount++;
    if (_scrollLockCount === 1) {
        const scrollY = window.scrollY;
        document.body.style.overflow = 'hidden';
        document.body.style.position = 'fixed';
        document.body.style.top      = `-${scrollY}px`;
        document.body.style.width    = '100%';
        document.body.dataset.scrollY = scrollY;
    }
}
function unlockScroll() {
    _scrollLockCount = Math.max(0, _scrollLockCount - 1);
    if (_scrollLockCount === 0) {
        const scrollY = parseInt(document.body.dataset.scrollY || '0', 10);
        document.body.style.overflow = '';
        document.body.style.position = '';
        document.body.style.top      = '';
        document.body.style.width    = '';
        window.scrollTo(0, scrollY);
    }
}

// ── Generador de ID de Transacción ────────────────────────
// Produce un código como "MQB-7A2F" único por movimiento.
// Se guarda en el historial y se muestra en el comprobante del cliente.
function generarIdTx() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // sin O,0,1,I para evitar confusiones
    let parte = '';
    for (let i = 0; i < 4; i++) parte += chars[Math.floor(Math.random() * chars.length)];
    return `MQB-${parte}`;
}

function setBtnLoading(btnId, textId, spinnerId, loading, label) {
    const btn = document.getElementById(btnId);
    const text = document.getElementById(textId);
    const spinner = document.getElementById(spinnerId);
    if (!btn) return;
    btn.disabled = loading;
    btn.classList.toggle('opacity-60', loading);
    btn.classList.toggle('cursor-not-allowed', loading);
    if (text) text.textContent = loading ? '' : label;
    if (spinner) spinner.classList.toggle('hidden', !loading);
}

// ── Indicador "Procesando…" para acciones sin botón propio ─────────
// (las que salen de un cuadro de confirmación, que se cierra al instante)
let ocupadoCont = 0;
function mostrarOcupado(texto = 'Procesando…') {
    ocupadoCont++;
    let el = document.getElementById('mqbOcupado');
    if (!el) {
        el = document.createElement('div');
        el.id = 'mqbOcupado';
        el.setAttribute('role', 'status');
        el.setAttribute('aria-live', 'polite');
        el.style.cssText = 'position:fixed;inset:0;z-index:100050;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.45);';
        el.innerHTML = '<div style="display:flex;align-items:center;gap:12px;padding:14px 22px;border-radius:999px;background:rgba(15,15,20,.96);border:1px solid rgba(255,255,255,.12);color:#fff;font-size:13px;font-weight:700;box-shadow:0 20px 50px rgba(0,0,0,.5)">'
            + '<span style="width:18px;height:18px;border:2.5px solid rgba(255,255,255,.25);border-top-color:#3b82f6;border-radius:50%;animation:spin .7s linear infinite;flex-shrink:0"></span>'
            + '<span id="mqbOcupadoTxt"></span></div>';
        document.body.appendChild(el);
    }
    document.getElementById('mqbOcupadoTxt').textContent = texto;
    el.style.display = 'flex';
}
function ocultarOcupado() {
    ocupadoCont = Math.max(0, ocupadoCont - 1);
    if (ocupadoCont === 0) {
        const el = document.getElementById('mqbOcupado');
        if (el) el.style.display = 'none';
    }
}
async function conOcupado(texto, fn) {
    mostrarOcupado(texto);
    try { return await fn(); } finally { ocultarOcupado(); }
}

// ── Guardián de autenticación ──────────────────────────────
// Espera a que Firebase confirme el estado de sesión antes de
// mostrar cualquier cosa. Si no hay usuario, redirige al login.
firebase.auth().onAuthStateChanged(async (user) => {
    if (!user) {
        window.location.replace('login.html');
        return;
    }

    // Detectar rol según email
    // Código nuevo
esMozo = ROLES[user.email] !== undefined;

    await initProductos();

    // ── Limpiar locks propios de sesiones anteriores al arrancar ──
    // Si la pestaña se cerró sin liberar el lock, este cleanup lo resuelve.
    await limpiarLocksDelUsuario(user.uid);

    iniciarListenerLocks();    // locks en tiempo real para todos
    await iniciarListenerStock(); // espera al 1er snapshot (carga inicial de usuarios, 1 sola lectura)
    hideLoader();
    renderStock();
    aplicarRol();

    // Liberar lock propio si el usuario cierra la pestaña o el navegador
    window.addEventListener('beforeunload', () => {
        if (tarjetaReservadaActual) {
            // beforeunload no puede esperar async, usamos sendBeacon como fallback
            // pero también disparamos el delete (funciona si la conexión sigue)
            db.collection('locks_tarjetas').doc(tarjetaReservadaActual).delete().catch(() => {});
        }
    });
});

// ── Cerrar sesión ──────────────────────────────────────────
async function cerrarSesion() {
    mostrarOcupado('Cerrando sesión…');
    try {
        // Liberar cualquier reserva activa antes de cerrar sesión
        if (tarjetaReservadaActual) {
            await liberarReservaTarjeta(tarjetaReservadaActual).catch(() => {});
        }
        await firebase.auth().signOut();
        window.location.replace('login.html'); // el indicador queda hasta que cambia la página
    } catch (e) {
        ocultarOcupado();
        showToast('Error al cerrar sesión. Intentá de nuevo.', 'error');
    }
}

// ── Aplicar restricciones de rol ───────────────────────────
// Oculta tabs y adapta el layout según si es mozo o admin.
function aplicarRol() {
    if (!esMozo) return; // admin ve todo, nada que hacer

    // Ocultar tabs restringidos para el mozo
    const tabsOcultos = ['productos', 'tyc', 'ads', 'avisos'];
    tabsOcultos.forEach(t => {
        document.getElementById(`btn-tab-${t}`)?.classList.add('hidden');
    });

    // ── Inyectar estilos mejorados para tablet (modo mozo) ──
    const style = document.createElement('style');
    style.id = 'mozo-tablet-styles';
    style.textContent = `
        /* ── Main layout ── */
        main { padding: 0.75rem !important; }

        /* ── Sección gestión: columna única en tablet ── */
        #section-gestion { grid-template-columns: 1fr !important; gap: 1rem !important; }
        #columnaIzquierda { grid-column: span 1 !important; }
        #columnaDerecha   { grid-column: span 1 !important; }

        /* ── Panel buscar: inputs y botones touch-friendly ── */
        #buscarTarjeta { font-size: 2.2rem !important; padding: 1.1rem !important; }
        #btnBuscar { padding: 1.1rem !important; font-size: 0.95rem !important; min-height: 58px !important; }

        /* ── Panel activación ── */
        #nuevoNombre, #nuevoApellido, #nuevoTel { padding: 1.1rem !important; font-size: 1rem !important; min-height: 56px !important; }
        #btnActivar { padding: 1.1rem !important; font-size: 0.95rem !important; min-height: 60px !important; }

        /* ── Botones cargar/canjear ── */
        #btnCargar, #btnCanjear { padding: 1rem !important; font-size: 0.9rem !important; min-height: 56px !important; }

        /* ── Card info del cliente: más compacta ── */
        #activaPanel .mqb-wallet { max-width: 460px; margin: 0 auto; }

        /* ── Historial ── */
        .mqb-action { min-height: 104px; }

        /* ── Sección stock: tabla más legible en tablet ── */
        #section-stock table th,
        #section-stock table td { padding: 0.75rem 0.875rem !important; font-size: 0.8rem !important; }
    `;
    document.head.appendChild(style);

    // Ocultar botón "Generar números" para mozos (solo admin puede crear tarjetas)
    const btnGenerar = document.querySelector('button[onclick="mostrarGenerador()"]');
    if (btnGenerar) btnGenerar.classList.add('hidden');

    // Indicador visual de modo mozo
    const titulo = document.getElementById('nav-titulo');
    if (titulo) {
        titulo.insertAdjacentHTML('afterend',
            '<span class="text-[9px] font-black uppercase tracking-widest text-emerald-500/60 bg-emerald-500/10 border border-emerald-500/20 px-2 py-0.5 rounded-full ml-2">Mozo</span>'
        );
    }
}

// ── Reserva de tarjeta (lock optimista) ────────────────────
// Escribe un documento en Firestore para marcar la tarjeta como "asignándose".
// Esto permite que otros dispositivos la vean en tiempo real y no la tomen.
async function reservarTarjeta(tarjeta) {
    const lockRef = db.collection('locks_tarjetas').doc(tarjeta);
    const userId  = firebase.auth().currentUser?.uid || 'desconocido';
    try {
        // Transacción atómica: solo reservar si no hay lock de OTRO dispositivo
        await db.runTransaction(async (tx) => {
            const snap = await tx.get(lockRef);
            if (snap.exists) {
                const data = snap.data();
                // Lock propio (mismo uid): OK, renovar
                if (data.userId === userId) {
                    tx.set(lockRef, { userId, tarjeta, creadoEn: new Date().toISOString() });
                    return;
                }
                // Lock de otro uid: rechazar
                throw new Error('ya_reservada');
            }
            // Sin lock: crear
            tx.set(lockRef, { userId, tarjeta, creadoEn: new Date().toISOString() });
        });

        tarjetaReservadaActual = tarjeta;
        return true;
    } catch (err) {
        if (err.message === 'ya_reservada') return false;
        console.error('Error al reservar tarjeta:', err);
        return false;
    }
}

// Libera el lock de una tarjeta en Firestore
async function liberarReservaTarjeta(tarjeta) {
    if (!tarjeta) return;
    try {
        await db.collection('locks_tarjetas').doc(tarjeta).delete();
        if (tarjetaReservadaActual === tarjeta) tarjetaReservadaActual = null;
    } catch (e) { /* silencioso */ }
}

// Verifica si una tarjeta tiene un lock vigente de OTRO dispositivo.
// Si encuentra un lock expirado lo elimina automáticamente (cleanup oportunista).
async function tieneLockVigente(tarjeta) {
    try {
        const userId = firebase.auth().currentUser?.uid || 'desconocido';
        const snap = await db.collection('locks_tarjetas').doc(tarjeta).get();
        if (!snap.exists) return false;
        const data = snap.data();
        // Lock propio: nunca bloquear
        if (data.userId === userId) return false;
        // Lock expirado: limpiarlo y dejar pasar
        if (new Date(data.expiresAt) <= new Date()) {
            await db.collection('locks_tarjetas').doc(tarjeta).delete().catch(() => {});
            return false;
        }
        return true;
    } catch { return false; }
}

// ── Sincronización en tiempo real de la sección stock ──────
// Activa un listener de Firestore que actualiza la tabla cuando cambia algo
function iniciarListenerStock() {
    // Si ya hay un listener activo, no duplicarlo
    if (stockUnsubscribe) return Promise.resolve();

    let primerSnapshot = true;
    return new Promise((resolve) => {
        stockUnsubscribe = db.collection('usuarios').onSnapshot((snapshot) => {
            if (primerSnapshot) {
                // Carga inicial: se arma el array de una sola vez (sin findIndex por documento)
                usuarios = snapshot.docs.map(d => ({ tarjeta: d.id, ...d.data() }));
                primerSnapshot = false;
                resolve();
            } else {
                // Cambios posteriores: normalmente son pocos documentos
                const eliminadas = new Set();
                snapshot.docChanges().forEach((change) => {
                    const tarjeta = change.doc.id;
                    const data = { tarjeta, ...change.doc.data() };
                    if (change.type === 'removed') { eliminadas.add(tarjeta); return; }
                    const idx = usuarios.findIndex(u => u.tarjeta === tarjeta);
                    if (idx !== -1) usuarios[idx] = data; else usuarios.push(data);
                });
                if (eliminadas.size) usuarios = usuarios.filter(u => !eliminadas.has(u.tarjeta));
            }
            // Solo re-renderizar si la sección stock está visible
            if (stockEstaVisible()) programarRenderStock();
        }, (err) => {
            console.error('Error en listener de stock:', err);
            resolve(); // no dejar la app colgada en el loader
        });
    });
}

function stockEstaVisible() {
    return !document.getElementById('section-stock')?.classList.contains('hidden');
}

function detenerListenerStock() {
    if (stockUnsubscribe) {
        stockUnsubscribe();
        stockUnsubscribe = null;
    }
}

// ── Listener de locks en tiempo real (para TODOS los usuarios) ─────
// Mantiene locksVigentesRT actualizado sin ningún round-trip a Firestore.
// Cuando un mozo reserva una tarjeta, todos los dispositivos reciben el cambio
// en ~100-300ms y la tarjeta aparece como "Asignándose…" al instante.
function iniciarListenerLocks() {
    if (locksUnsubscribe) return;
    locksUnsubscribe = db.collection('locks_tarjetas').onSnapshot((snapshot) => {
        // Cualquier documento en locks_tarjetas = tarjeta en asignación activa.
        // No hay expiración: el lock existe mientras el usuario está completando el formulario.
        locksVigentesRT.clear();
        snapshot.docs.forEach(doc => locksVigentesRT.add(doc.id));
        // Re-renderizar stock si está visible para que todos vean el cambio al instante
        if (stockEstaVisible()) programarRenderStock();
    }, (err) => {
        console.error('Error en listener de locks:', err);
    });
}

// ── Limpieza de locks al iniciar sesión ─────────────────────
// Solo borra los locks que le pertenecen a ESTE usuario (sesión anterior colgada).
// Lee todos los docs (son 2-3 máximo) y filtra por userId en el cliente —
// sin query .where() que requeriría índice en Firestore.
// Los locks de otros dispositivos activos NO se tocan.
async function limpiarLocksDelUsuario(userId) {
    try {
        const snap = await db.collection('locks_tarjetas').get();
        if (snap.empty) return;
        const propios = snap.docs.filter(doc => doc.data().userId === userId);
        if (propios.length === 0) return;
        const batch = db.batch();
        propios.forEach(doc => batch.delete(doc.ref));
        await batch.commit();
        console.log('Locks propios limpiados al iniciar:', propios.length);
    } catch (e) {
        console.warn('No se pudieron limpiar locks propios:', e);
    }
}

// ── PIN de acceso a Productos ──────────────────────────────
// SHA-256 del PIN del dueño. Para cambiarlo: https://emn178.github.io/online-tools/sha256.html
const OWNER_PIN_HASH = '5994471abb01112afcc18159f6cc74b4f511b99806da59b3caf5a9c173cacfc5';
let productosPinVerificado = false;

async function hashPin(pin) {
    const encoder = new TextEncoder();
    const data = encoder.encode(pin);
    const hashBuffer = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(hashBuffer)).map(b => b.toString(16).padStart(2, '0')).join('');
}

function abrirModalPin() {
    document.getElementById('pinInput').value = '';
    document.getElementById('pinError').classList.add('hidden');
    document.getElementById('modalPin').classList.remove('hidden');
    lockScroll();
    setTimeout(() => document.getElementById('pinInput').focus(), 100);
}

function cerrarModalPin() {
    document.getElementById('modalPin').classList.add('hidden');
    unlockScroll();
    // Volver a Gestión si cancela
    switchTab('gestion');
}

function limpiarErrorPin() {
    document.getElementById('pinError').classList.add('hidden');
}

async function verificarPin() {
    const pin = document.getElementById('pinInput').value;
    if (!pin) return;

    // Spinner mientras hashea
    document.getElementById('pinBtnText').textContent = '';
    document.getElementById('pinBtnSpinner').classList.remove('hidden');

    const hash = await hashPin(pin);

    document.getElementById('pinBtnText').textContent = 'Ingresar';
    document.getElementById('pinBtnSpinner').classList.add('hidden');

    if (hash === OWNER_PIN_HASH) {
        productosPinVerificado = true;
        document.getElementById('modalPin').classList.add('hidden');
        unlockScroll();
        // Activa la pestaña correctamente via switchTab
        switchTab('productos');
    } else {
        document.getElementById('pinInput').value = '';
        document.getElementById('pinError').classList.remove('hidden');
        document.getElementById('pinInput').focus();
        // Animación de shake
        const input = document.getElementById('pinInput');
        input.classList.add('border-rose-500/50');
        setTimeout(() => input.classList.remove('border-rose-500/50'), 1000);
    }
}

// ── Tabs ───────────────────────────────────────────────────
function switchTab(tab) {
    // Mozo: bloquear acceso a tabs restringidos
    const tabsRestringidos = ['productos', 'tyc', 'ads', 'avisos'];
    if (esMozo && tabsRestringidos.includes(tab)) return;

    // Si intenta ir a Productos sin PIN verificado, pide el PIN
    if (tab === 'productos' && !productosPinVerificado) {
        abrirModalPin();
        return;
    }

    const tabs = ['gestion', 'stock', 'productos', 'tyc', 'ads', 'avisos'];
        tabs.forEach(t => {
            const sec = document.getElementById(`section-${t}`);
            if (sec) {
                sec.classList.add("hidden");
                sec.style.display = '';  // limpia cualquier inline style
            }
            document.getElementById(`btn-tab-${t}`)?.classList.remove("tab-active");
            document.getElementById(`btn-tab-${t}`)?.classList.add("text-slate-500");
        });

        const secActiva = document.getElementById(`section-${tab}`);
        if (secActiva) {
            secActiva.classList.remove("hidden");
            secActiva.style.display = '';  // asegura que no quede bloqueado por inline style
        }
        document.getElementById(`btn-tab-${tab}`)?.classList.add("tab-active");
        document.getElementById(`btn-tab-${tab}`)?.classList.remove("text-slate-500");

        // Título de la sección en el header
        const titulo = document.getElementById('nav-titulo');
        if (titulo) titulo.textContent = document.getElementById(`btn-tab-${tab}`)?.textContent.trim() || '';

        if (tab === 'stock') { iniciarListenerStock(); renderStock(); }
        else { detenerListenerStock(); }
        if (tab === 'productos') renderPanelProductos();
        if (tab === 'tyc') cargarTyc();
        if (tab === 'ads') cargarAd();
}



// ── Copiar teléfono ────────────────────────────────────────
function copiarTelefono() {
    if (!clienteActual || !clienteActual.telefono) return;
    navigator.clipboard.writeText(clienteActual.telefono).then(() => {
        const iconCopy  = document.getElementById('iconCopy');
        const iconCheck = document.getElementById('iconCheck');
        if (iconCopy)  iconCopy.classList.add('hidden');
        if (iconCheck) iconCheck.classList.remove('hidden');
        setTimeout(() => {
            if (iconCopy)  iconCopy.classList.remove('hidden');
            if (iconCheck) iconCheck.classList.add('hidden');
        }, 2000);
    }).catch(() => showToast('No se pudo copiar.', 'error'));
}

// ── Toggle PIN visible/oculto ──────────────────────────────
let pinVisible = false;
let pinRealValue = '----';

function togglePin() {
    pinVisible = !pinVisible;
    const pinEl       = document.getElementById('adminPin');
    const iconAbierto = document.getElementById('iconOjoAbierto');
    const iconCerrado = document.getElementById('iconOjoCerrado');
    if (!pinEl) return;
    pinEl.textContent = pinVisible ? pinRealValue : '● ● ● ●';
    if (iconAbierto) iconAbierto.classList.toggle('hidden', !pinVisible);
    if (iconCerrado) iconCerrado.classList.toggle('hidden', pinVisible);
}

// ── Control de layout columnas ─────────────────────────────
function modoActivacion() {
    // Oculta col izquierda, expande col derecha a 12
    const izq = document.getElementById('columnaIzquierda');
    const der = document.getElementById('columnaDerecha');
    if (izq) izq.classList.add('hidden');
    if (der) {
        der.classList.remove('lg:col-span-8');
        der.classList.add('lg:col-span-12');
    }
}

function modoBusqueda() {
    // Restaura layout normal
    const izq = document.getElementById('columnaIzquierda');
    const der = document.getElementById('columnaDerecha');
    if (izq) izq.classList.remove('hidden');
    if (der) {
        der.classList.remove('lg:col-span-12');
        der.classList.add('lg:col-span-8');
    }
}

// ── Volver al estado inicial ───────────────────────────────
function volverAlInicio() {
    // Liberar reserva si había una activa
    if (tarjetaReservadaActual) {
        liberarReservaTarjeta(tarjetaReservadaActual);
    }
    clienteActual = null;
    tarjetaBuscadaActual = null;
    pinVisible = false;
    pinRealValue = '----';
    document.getElementById("buscarTarjeta").value = "";
    // Restaurar layout de columnas
    modoBusqueda();
    // Panel izquierdo: mostrar buscador, ocultar info activa
    document.getElementById("buscarPanel").classList.remove("hidden");
    document.getElementById("activaPanel").classList.add("hidden");
    // Panel derecho: ocultar todo, mostrar placeholder
    document.getElementById("clienteAcciones").classList.add("hidden");
    document.getElementById("panelActivacion").classList.add("hidden");
    document.getElementById("noCliente").classList.remove("hidden");
    setTimeout(() => document.getElementById("buscarTarjeta").focus(), 50);
}

// ── Gestión de clientes ────────────────────────────────────
let abriendoTarjeta = false;

// Esqueleto de carga en la columna derecha mientras se abre una tarjeta
function mostrarCargandoTarjeta(cargando) {
    document.getElementById('cargandoTarjeta')?.classList.toggle('hidden', !cargando);
    setBtnLoading('btnBuscar', 'btnBuscarText', 'btnBuscarSpinner', cargando, 'Validar Tarjeta');
}

async function buscarCliente() {
    if (abriendoTarjeta) return; // evita doble búsqueda si se aprieta Enter dos veces

    const inputValor = document.getElementById("buscarTarjeta").value;
    const tarjeta = inputValor.replace(/\s+/g, ''); // Limpiamos los espacios

    if (tarjeta.length === 0) {
        showToast('Ingresá el número de la tarjeta.', 'warn');
        document.getElementById('buscarTarjeta').focus();
        return;
    }
    if (tarjeta === TARJETA_OCULTA) {
        showToast("Esta tarjeta no existe en el sistema.", "error");
        return;
    }

    abriendoTarjeta = true;
    document.getElementById("noCliente").classList.add("hidden");
    document.getElementById("clienteAcciones").classList.add("hidden");
    document.getElementById("panelActivacion").classList.add("hidden");
    mostrarCargandoTarjeta(true);

    let abierta = false;
    // En el celular: cerrar el teclado para ver el resultado
    if (window.matchMedia('(pointer: coarse)').matches) document.activeElement?.blur();

    try {
        abierta = await abrirTarjeta(tarjeta);
        if (abierta) window.scrollTo(0, 0);
    } catch (e) {
        console.error('Error buscando la tarjeta:', e);
        showToast('No se pudo buscar la tarjeta. Revisá la conexión.', 'error');
    } finally {
        mostrarCargandoTarjeta(false);
        if (!abierta) document.getElementById("noCliente").classList.remove("hidden");
        abriendoTarjeta = false;
    }
}

// Trae la tarjeta y muestra el panel que corresponda. Devuelve false si no se pudo abrir.
async function abrirTarjeta(tarjeta) {
    // Espera mínima de 400 ms para que el cargando no sea un parpadeo
    const [usuario] = await Promise.all([
        getUsuario(tarjeta),
        new Promise(r => setTimeout(r, 400)),
    ]);

    if (!usuario) {
        showToast("Esta tarjeta no existe en el sistema.", "error");
        return false;
    }

    tarjetaBuscadaActual = tarjeta;

    if (!usuario.asignada) {
        // ── Verificación rápida con el Set en memoria (sin round-trip) ──
        // Si el listener ya registró el lock de otro dispositivo, bloqueamos al instante.
        if (locksVigentesRT.has(tarjeta) && tarjetaReservadaActual !== tarjeta) {
            showToast("Esta tarjeta está siendo asignada por otro usuario.", "warn");
            return false;
        }

        // ── Reserva atómica en Firestore (última línea de defensa contra race conditions) ──
        const reservaOk = await reservarTarjeta(tarjeta);
        if (!reservaOk) {
            showToast("Esta tarjeta está siendo asignada por otro usuario", "warn");
            return false;
        }

        // Mostrar panel de activación
        modoActivacion();
        document.getElementById("buscarPanel").classList.add("hidden");
        document.getElementById("activaPanel").classList.add("hidden");
        document.getElementById("panelActivacion").classList.remove("hidden");
        const num = tarjeta.replace(/(\d{4})(\d{4})/, '$1 $2');
        document.getElementById("previewNumero").innerText = num;
        document.getElementById("previewNombre").innerText = "Nombre del cliente";
        document.getElementById("nuevoNombre").value = "";
        document.getElementById("nuevoApellido").value = "";
        document.getElementById("nuevoTel").value = "";

        // Badge informativo: la tarjeta está bloqueada para otros mientras se completa
        const timerElViejo = document.getElementById('reserva-timer-badge');
        if (timerElViejo) timerElViejo.remove();
        const panelAct = document.getElementById('panelActivacion');
        if (panelAct) {
            panelAct.insertAdjacentHTML('afterbegin',
                `<div id="reserva-timer-badge" class="flex items-center gap-2 mb-4 px-4 py-2.5 rounded-xl bg-amber-500/10 border border-amber-500/20">
                    <span class="w-2 h-2 rounded-full bg-amber-400 animate-pulse flex-shrink-0"></span>
                    <p class="text-[10px] font-black uppercase tracking-widest text-amber-400">En asignación — bloqueada para otros dispositivos</p>
                </div>`
            );
        }
    } else {
        // Tarjeta asignada: mostrar activaPanel con datos del cliente
        clienteActual = usuario;
        document.getElementById("buscarPanel").classList.add("hidden");
        document.getElementById("activaPanel").classList.remove("hidden");
        // Mozos: solo ven la info del cliente, sin botones de cargar/canjear
        if (!esMozo) {
            document.getElementById("clienteAcciones").classList.remove("hidden");
            resetPos();
        }
        renderCliente();
    }
    return true;
}

// ── Nombre del cliente: siempre "Nombre Apellido" ─────────
// "RAMON torres" → "Ramon Torres". Junta espacios de más y respeta
// nombres compuestos con guion ("ana-maria" → "Ana-Maria").
// Las partículas (de, del, la, los, las, y) quedan en minúscula si no van primero:
// "MARIA DE LOS ANGELES" → "Maria de los Angeles".
const NOMBRE_PARTICULAS = ['de', 'del', 'la', 'las', 'los', 'y'];
function formatearNombre(texto) {
    return String(texto || '')
        .trim()
        .replace(/\s+/g, ' ')
        .toLocaleLowerCase('es-AR')
        .split(' ')
        .map((palabra, i) => {
            if (!palabra) return palabra;
            if (i > 0 && NOMBRE_PARTICULAS.includes(palabra)) return palabra;
            return palabra
                .split('-')
                .map(p => p ? p.charAt(0).toLocaleUpperCase('es-AR') + p.slice(1) : p)
                .join('-');
        })
        .join(' ');
}

// Se guarda siempre "Nombre Apellido": la app del cliente saluda con la primera palabra.
function armarNombreCompleto(nombre, apellido) {
    return [formatearNombre(nombre), formatearNombre(apellido)].filter(Boolean).join(' ');
}

function actualizarPreviewTarjeta() {
    const nombre = armarNombreCompleto(
        document.getElementById("nuevoNombre").value,
        document.getElementById("nuevoApellido").value
    );
    const preview = document.getElementById("previewNombre");
    if (preview) preview.innerText = nombre || "Nombre del cliente";
}

async function activarTarjeta() {
    const soloNombre = formatearNombre(document.getElementById("nuevoNombre").value);
    const apellido   = formatearNombre(document.getElementById("nuevoApellido").value);
    const tel        = document.getElementById("nuevoTel").value.trim();
    if (!soloNombre || !apellido || !tel) { showToast("Completá nombre, apellido y teléfono del cliente.", "warn"); return; }
    const nombre = armarNombreCompleto(soloNombre, apellido);

    setBtnLoading('btnActivar', 'btnActivarText', 'btnActivarSpinner', true, 'Activar Tarjeta');

    // 1. Generar PIN único de 4 dígitos fuera de la transacción
    let nuevoPin;
    let existePin = true;
    while (existePin) {
        nuevoPin = Math.floor(Math.random() * 10000).toString().padStart(4, '0');
        existePin = usuarios.some(u => u.pin === nuevoPin);
    }

    const docRef = db.collection('usuarios').doc(tarjetaBuscadaActual);
    const datosNuevos = {
        asignada: true, nombre, apellido, telefono: tel, puntos: 100, pin: nuevoPin, pinCambiado: false,
        historial: [{ idTx: generarIdTx(), fecha: fechaHoyLocal(), descripcion: "Bono Bienvenida", puntos: 100 }]
    };

    try {
        // 2. Transacción atómica: verifica que siga libre antes de escribir.
        //    Si otro mozo activó la misma tarjeta al mismo tiempo, esto falla limpio.
        await db.runTransaction(async (tx) => {
            const snap = await tx.get(docRef);
            if (!snap.exists) throw new Error('no_existe');
            if (snap.data().asignada === true) throw new Error('ya_activada');
            tx.update(docRef, datosNuevos);
        });
    } catch (err) {
        setBtnLoading('btnActivar', 'btnActivarText', 'btnActivarSpinner', false, 'Activar Tarjeta');
        if (err.message === 'ya_activada') {
            showToast('Esta tarjeta ya fue activada por otro mozo. Buscá otro número.', 'error');
        } else if (err.message === 'no_existe') {
            showToast('Tarjeta no encontrada en el sistema.', 'error');
        } else {
            showToast('Error al activar. Intentá de nuevo.', 'error');
        }
        volverAlInicio();
        return;
    }

    // 3. Sync cache local + liberar reserva
    const index = usuarios.findIndex(u => u.tarjeta === tarjetaBuscadaActual);
    if (index !== -1) usuarios[index] = { ...usuarios[index], ...datosNuevos };
    await liberarReservaTarjeta(tarjetaBuscadaActual);

    setBtnLoading('btnActivar', 'btnActivarText', 'btnActivarSpinner', false, 'Activar Tarjeta');

    // 4. Abrir modal de éxito con QR
    document.getElementById('modalPinNombre').innerText = nombre;
    const urlQR = `https://masqueburgers.com.ar/pin.html?pin=${nuevoPin}`;
    const qrContainer = document.getElementById('qrActivacionContainer');
    qrContainer.innerHTML = '';
    new QRCode(qrContainer, {
        text: urlQR, width: 180, height: 180,
        colorDark: '#0b0b0e', colorLight: '#ffffff',
        correctLevel: QRCode.CorrectLevel.M
    });

    document.getElementById('modalPinActivacion').classList.remove('hidden');
    const pinTextoEl = document.getElementById('pinActivacionTexto');
    if (pinTextoEl) {
        pinTextoEl.innerHTML = String(nuevoPin).split('').map(d => `<span class="mqb-pin-digit">${d}</span>`).join('');
        pinTextoEl.setAttribute('aria-label', 'PIN ' + String(nuevoPin).split('').join(' '));
    }
    lockScroll();

    document.getElementById("nuevoNombre").value = "";
        document.getElementById("nuevoApellido").value = "";
    document.getElementById("nuevoTel").value = "";
}

function cerrarModalPinActivacion() {
    document.getElementById('modalPinActivacion').classList.add('hidden');
    unlockScroll();
    volverAlInicio();
}

// ── Foto de perfil del cliente ─────────────────────────────
function pintarFoto(id) {
    const el = document.getElementById(id);
    if (!el || !clienteActual) return false;
    const url     = /^https:\/\//.test(clienteActual.foto || '') ? clienteActual.foto : '';
    const inicial = (clienteActual.nombre || '').trim().charAt(0).toUpperCase() || '·';
    el.textContent = inicial;
    el.disabled = !url;
    if (url) {
        const img = new Image();
        img.alt = 'Foto de ' + (clienteActual.nombre || 'cliente');
        img.onerror = () => { el.textContent = inicial; el.disabled = true; };
        img.src = url;
        el.replaceChildren(img);
    }
    return !!url;
}

function ampliarFoto(boton) {
    const img = boton.querySelector('img');
    if (!img) return;
    const fondo = document.createElement('div');
    fondo.id = 'fotoGrande';
    fondo.onclick = () => fondo.remove();
    fondo.appendChild(img.cloneNode());
    document.body.appendChild(fondo);
}

function renderCliente() {
    document.getElementById('adminNumero').textContent = String(clienteActual.tarjeta || '').replace(/(\d{4})(\d{4})/, '$1 $2');
    pintarFoto('adminFoto');
    document.getElementById("adminNombre").innerText = clienteActual.nombre;
    document.getElementById("adminPuntos").innerText = clienteActual.puntos.toLocaleString();

    // Teléfono
    const telEl = document.getElementById("adminTelefono");
    if (telEl) telEl.innerText = clienteActual.telefono || '—';

    // PIN: siempre arrancar oculto al cargar un nuevo cliente
    pinRealValue = clienteActual.pin || '----';
    pinVisible = false;
    const pinEl       = document.getElementById("adminPin");
    const iconAbierto = document.getElementById("iconOjoAbierto");
    const iconCerrado = document.getElementById("iconOjoCerrado");
    if (pinEl)       pinEl.textContent = '● ● ● ●';
    if (iconAbierto) iconAbierto.classList.add("hidden");
    if (iconCerrado) iconCerrado.classList.remove("hidden");

    renderHistorial();
    document.getElementById('btnMovimientos').hidden = esMozo;
    document.getElementById('badgeMovCount').textContent = (clienteActual.historial || []).length;
}

function renderHistorial() {
    const cont = document.getElementById("historial");
    const btnAnular = document.getElementById("btnAnularGestion");
    cont.innerHTML = "";
    const htmlHist = [];

    if (clienteActual.historial.length === 0) {
        cont.innerHTML = `<div class="mqb-empty">Todavía no tiene movimientos.</div>`;
        if (btnAnular) btnAnular.classList.add("hidden");
        return;
    }

    const historialRev = [...clienteActual.historial].reverse();
    const ultimo = clienteActual.historial[clienteActual.historial.length - 1];
    const puedeAnular = ultimo && !ultimo.descripcion.startsWith('Anulación:');
    if (btnAnular) btnAnular.classList.toggle("hidden", !puedeAnular);

    const ICO_UP   = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M5 12l7-7 7 7"/></svg>';
    const ICO_DOWN = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14M19 12l-7 7-7-7"/></svg>';

    historialRev.forEach((h, index) => {
        const esSuma   = h.puntos > 0;
        const esUltimo = index === 0 && puedeAnular;
        const dir      = esSuma ? 'up' : 'down';

        // Los movimientos viejos (antes de los IDs) no tienen idTx
        const txIdText = h.idTx ? `<span class="mqb-mov-id">${h.idTx}</span>` : '';

        htmlHist.push(`
            <div class="mqb-mov ${esUltimo ? 'is-last' : ''}" data-i="${clienteActual.historial.length - 1 - index}" role="button" tabindex="0" title="Imprimir ticket" style="cursor:pointer">
                <span class="mqb-mov-ico ${dir}">${esSuma ? ICO_UP : ICO_DOWN}</span>
                <div class="mqb-mov-main">
                    <p class="mqb-mov-title"><span>${h.descripcion}</span>${esUltimo ? '<span class="mqb-badge-last">Último</span>' : ''}</p>
                    <p class="mqb-mov-meta"><span>${fechaCorta(h.fecha)}</span>${txIdText}<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;display:inline-block"><path d="M6 9V2h12v7M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><path d="M6 14h12v8H6z"/></svg></p>
                </div>
                <span class="mqb-mov-pts ${dir}">${esSuma ? '+' : ''}${h.puntos}</span>
            </div>`);
    });
    cont.innerHTML = htmlHist.join('');

    // Tocar un movimiento anterior ofrece reimprimir su ticket
    cont.onclick = e => {
        const fila = e.target.closest('.mqb-mov');
        if (!fila) return;
        const i = Number(fila.dataset.i);
        // Saldo que quedó en ese momento: el actual menos todo lo posterior
        const saldo = clienteActual.historial.slice(i + 1).reduce((s, m) => s - m.puntos, clienteActual.puntos);
        verTicket({ nombre: clienteActual.nombre, saldo, mov: { ...clienteActual.historial[i] }, hora: new Date(), reimpresion: true });
    };
    cont.onkeydown = e => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.target.click(); }
    };
}
// Anular directamente desde la pantalla de gestión sin abrir modales intermedios
function anularDesdeGestion() {
    if (!clienteActual || !clienteActual.historial || clienteActual.historial.length === 0) return;

    const ultimo = clienteActual.historial[clienteActual.historial.length - 1];

    if (ultimo.descripcion.startsWith('Anulación:')) {
        showToast('No se puede anular una anulación.', 'warn');
        return;
    }

    showConfirm({
        titulo: 'Anular movimiento',
        mensaje: `¿Anular "${ultimo.descripcion}" (${ultimo.puntos > 0 ? '+' : ''}${ultimo.puntos} pts)?`,
        tipo: 'warn',
        labelAceptar: 'Anular',
        onAceptar: async () => {
            const puntosRevertidos = -ultimo.puntos;
            const puntosAntes = clienteActual.puntos;
            clienteActual.puntos += puntosRevertidos;
            clienteActual.historial.push({
                idTx: generarIdTx(),
                fecha: fechaHoyLocal(),
                descripcion: `Anulación: ${ultimo.descripcion}`,
                puntos: puntosRevertidos
            });
            try {
                await conOcupado('Anulando movimiento…', () => updateUsuario(clienteActual));
            } catch (e) {
                console.error('Error al anular:', e);
                clienteActual.historial.pop();
                clienteActual.puntos = puntosAntes;
                showToast('No se pudo anular. Intentá de nuevo.', 'error');
                return;
            }
            // Sync local cache
            const idx = usuarios.findIndex(u => u.tarjeta === clienteActual.tarjeta);
            if (idx !== -1) usuarios[idx] = clienteActual;
            renderCliente();
            verificarLimiteCanje();
            showToast(`Anulado. Puntos ajustados a ${clienteActual.puntos}.`, 'success');
            ofrecerTicket(clienteActual, clienteActual.historial[clienteActual.historial.length - 1]);
        }
    });
}
// ── Panel POS de carga y canje ─────────────────────────────
let posCat = 'Todos';
let modalModoActual = 'carga';
let productoSeleccionado = null;
const escPos = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const ptsDe  = (p, esCarga) => (esCarga ? p.puntosCargar : p.puntosCanje) ?? p.puntos ?? 0;

function resetPos() {
    modalModoActual = 'carga';
    productoSeleccionado = null;
    posCat = 'Todos';
    document.getElementById('posBuscador').value = '';
    cerrarDrawerMovimientos();
    renderPos();
}
function populateSelects() { renderPos(); }
function setPosModo(modo) { modalModoActual = modo; productoSeleccionado = null; posCat = 'Todos'; renderPos(); }
function seleccionarPos(id) { productoSeleccionado = productos.find(p => p.id === id) || null; renderPos(); }
function limpiarSeleccionPos() { productoSeleccionado = null; renderPos(); }
function cerrarModalProductos() { limpiarSeleccionPos(); } // la usa confirmarOperacion

function renderPos() {
    if (!clienteActual || esMozo) return;
    modalModoActual = modalModoActual || 'carga';
    const $ = id => document.getElementById(id);
    const esCarga = modalModoActual === 'carga';
    const hoy = yaCargoHoy(clienteActual.historial);
    const bloqueado = esCarga && hoy;

    [['posTabCarga', esCarga, 'bg-emerald-500/20 text-emerald-300'], ['posTabCanje', !esCarga, 'bg-rose-500/20 text-rose-300']]
        .forEach(([id, on, cls]) => $(id).className = `flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold ${on ? cls : 'text-slate-400'}`);
    $('posEstado').textContent = hoy ? 'Ya cargó hoy' : 'Carga diaria disponible';
    $('posEstado').className = `self-start px-3 py-1.5 rounded-full text-[11px] font-bold ${hoy ? 'bg-amber-500/15 text-amber-300' : 'bg-emerald-500/15 text-emerald-400'}`;
    $('posBloqueo').classList.toggle('hidden', !bloqueado);
    ['posControles', 'posGridWrap', 'posTicket'].forEach(id => $(id).classList.toggle('hidden', bloqueado));
    if (bloqueado) return;

    const delModo = productos.filter(p => {
        const ap = p.aparece || (p.canjeable === false ? 'carga' : 'ambos');
        return ap === 'ambos' || ap === modalModoActual;
    });
    const cats = ['Todos', ...new Set(delModo.map(p => p.categoria || 'General'))];
    if (!cats.includes(posCat)) posCat = 'Todos';
    $('posChips').innerHTML = cats.map(c => `<button type="button" data-cat="${escPos(c)}" class="px-3.5 py-1.5 rounded-full text-[11px] font-bold whitespace-nowrap ${c === posCat ? (esCarga ? 'bg-emerald-500/20 text-emerald-300' : 'bg-rose-500/20 text-rose-300') : 'bg-[#1a1b20] text-slate-400'}">${escPos(c)}</button>`).join('');
    $('posChips').onclick = e => { const b = e.target.closest('[data-cat]'); if (b) { posCat = b.dataset.cat; renderPos(); } };

    const q = $('posBuscador').value.toLowerCase().trim();
    const lista = delModo.filter(p => (posCat === 'Todos' || (p.categoria || 'General') === posCat)
        && `${p.nombre} ${p.categoria || ''}`.toLowerCase().includes(q));
    const saldo = clienteActual.puntos || 0;
    // Si el producto elegido cambió o se borró, se toma la versión actual
    productoSeleccionado = delModo.find(p => p.id === productoSeleccionado?.id) || null;

    $('posGrid').innerHTML = lista.map(p => {
        const pts = ptsDe(p, esCarga);
        const sel = productoSeleccionado?.id === p.id;
        const falta = esCarga ? 0 : Math.max(0, pts - saldo);
        const borde = sel ? (esCarga ? 'border-emerald-400 bg-emerald-500/10' : 'border-rose-400 bg-rose-500/10') : 'border-white/10 bg-[#2f3038]';
        const img = p.imagen?.trim()
            ? `<img src="${escPos(p.imagen)}" alt="" loading="lazy" class="w-full h-full object-cover" onerror="this.replaceWith('🍔')">` : '🍔';
        return `<button type="button" onclick="seleccionarPos('${p.id}')" class="text-left rounded-2xl overflow-hidden border-2 flex flex-col ${borde} ${falta && !sel ? 'opacity-60' : ''}">
            <span class="relative flex items-center justify-center w-full h-28 bg-[#1a1b20] text-3xl">${img}
                <span class="absolute top-2 right-2 px-2 py-0.5 rounded-full text-[10px] font-extrabold ${esCarga ? 'bg-emerald-950 text-emerald-300' : 'bg-rose-950 text-rose-300'}">${esCarga ? '+' : '-'}${pts} pts</span>
            </span>
            <span class="p-3 block">
                <span class="block text-[10px] uppercase font-bold text-slate-400">${escPos(p.categoria || 'General')}</span>
                <span class="block text-[13px] font-bold text-white leading-snug">${escPos(p.nombre)}</span>
                ${esCarga ? '' : `<span class="block text-[11px] font-bold mt-1 ${falta ? 'text-amber-300' : 'text-emerald-400'}">${falta ? `Le faltan ${falta} pts` : 'Le alcanza ✓'}</span>`}
            </span>
        </button>`;
    }).join('') || '<p class="col-span-full py-10 text-center text-sm text-slate-400">No se encontraron productos.</p>';

    const p = productoSeleccionado;
    $('posVacioTicket').classList.toggle('hidden', !!p);
    $('posSel').classList.toggle('hidden', !p);
    if (!p) return;
    const pts = ptsDe(p, esCarga);
    const alcanza = esCarga || pts <= saldo;
    $('posSelNombre').textContent = p.nombre;
    $('posSelPts').textContent = `${esCarga ? '+' : '-'}${pts} pts`;
    $('posSelPts').className = `text-xs ${esCarga ? 'text-emerald-400' : 'text-rose-400'}`;
    $('posSelSaldo').textContent = alcanza ? `Saldo: ${saldo} → ${esCarga ? saldo + pts : saldo - pts} pts` : `Saldo insuficiente, tiene ${saldo} pts`;
    $('confirmOpBtn').disabled = !alcanza;
    $('confirmOpBtn').className = !alcanza ? 'bg-slate-700' : esCarga ? 'bg-emerald-600' : 'bg-rose-600';
    $('confirmOpBtnText').textContent = !alcanza ? 'Puntos insuficientes' : esCarga ? `Acreditar +${pts} pts` : `Confirmar canje -${pts} pts`;
}

function abrirDrawerMovimientos() {
    document.getElementById('drawerCliente').textContent = clienteActual?.nombre || '';
    document.getElementById('drawerMov').classList.remove('hidden');
    lockScroll();
}
function cerrarDrawerMovimientos() {
    const d = document.getElementById('drawerMov');
    if (d.classList.contains('hidden')) return;
    d.classList.add('hidden');
    unlockScroll();
}
document.addEventListener('keydown', e => { if (e.key === 'Escape') cerrarDrawerMovimientos(); });

async function confirmarOperacion() {
    if (!productoSeleccionado || !modalModoActual || !clienteActual) return;

    const btn = document.getElementById('confirmOpBtn');
    if (btn.disabled) return; // evita el doble toque

    // Se guardan antes de esperar a Firebase: cerrar el modal los borra
    const esCarga  = modalModoActual === 'carga';
    const producto = productoSeleccionado;
    const tarjeta  = clienteActual.tarjeta;
    const pts      = esCarga
        ? (producto.puntosCargar ?? producto.puntos ?? 0)
        : (producto.puntosCanje  ?? producto.puntos ?? 0);

    const btnText    = document.getElementById('confirmOpBtnText');
    const btnSpinner = document.getElementById('confirmOpSpinner');
    btn.disabled = true; btnText.textContent = ''; btnSpinner.classList.remove('hidden');

    let actualizado = null;
    let rechazo = null;
    try {
        // Transacción: se valida contra lo que hay AHORA en la base, no contra
        // lo que tiene esta pantalla (otro dispositivo pudo cargar mientras tanto).
        const docRef = db.collection('usuarios').doc(tarjeta);
        await db.runTransaction(async (tx) => {
            rechazo = null;
            const snap = await tx.get(docRef);
            if (!snap.exists) { rechazo = 'La tarjeta ya no existe.'; return; }

            const datos     = snap.data();
            const historial = datos.historial || [];
            const puntos    = datos.puntos || 0;
            actualizado = { ...datos, tarjeta, historial, puntos };

            if (!datos.asignada)               { rechazo = 'La tarjeta ya no está asignada.'; return; }
            if (esCarga && yaCargoHoy(historial)) { rechazo = 'Este cliente ya cargó hoy.'; return; }
            if (!esCarga && pts > puntos)      { rechazo = 'Puntos insuficientes.'; return; }

            const movimiento = {
                idTx: generarIdTx(),
                fecha: fechaHoyLocal(),
                descripcion: esCarga ? producto.nombre : `Canje: ${producto.nombre}`,
                puntos: esCarga ? pts : -pts
            };
            const cambios = { puntos: puntos + movimiento.puntos, historial: [...historial, movimiento] };
            tx.update(docRef, cambios);
            actualizado = { ...actualizado, ...cambios };
        });
    } catch (e) {
        console.error('Error al registrar la operación:', e);
        showToast('No se pudo registrar. Revisá la conexión e intentá de nuevo.', 'error');
        return;
    } finally {
        btn.disabled = false; btnText.textContent = esCarga ? 'Acreditar' : 'Canjear'; btnSpinner.classList.add('hidden');
    }

    cerrarModalProductos();

    // Refrescar la pantalla con los datos reales de la base
    if (actualizado) {
        const idx = usuarios.findIndex(u => u.tarjeta === tarjeta);
        if (idx !== -1) usuarios[idx] = actualizado;
        if (clienteActual && clienteActual.tarjeta === tarjeta) {
            clienteActual = actualizado;
            renderCliente();
            verificarLimiteCanje();
        }
    }

    if (rechazo) { showToast(rechazo, 'warn'); return; }

    showToast(
        esCarga
            ? `✓ +${pts} pts — ${producto.nombre}`
            : `✓ Canje registrado — ${producto.nombre}`,
        'success'
    );
    ofrecerTicket(actualizado, actualizado.historial[actualizado.historial.length - 1]);
}

// Mantener funciones legacy para compatibilidad interna (populateSelects las usa internamente)
function onSelectProductoAgregar() {}
function onSelectProductoRestar() {}

async function agregarPuntos() {}
async function restarPuntos() {}

// ── Stock de tarjetas ──────────────────────────────────────
let filtroActual = 'todos';

function setFiltro(f) {
    filtroActual = f;
    stockLimite = STOCK_PAGINA;
    // Solo los botones de este buscador (no tocar los filtros de Productos)
    document.querySelectorAll('[id^="filtro-"]').forEach(b => b.classList.remove('filtro-active'));
    document.getElementById(`filtro-${f}`).classList.add('filtro-active');
    renderStock();
}

// ── Orden del listado ──────────────────────────────────────
// Se recuerda en este navegador para no tener que elegirlo cada vez.
let ordenActual = 'numero';
try { ordenActual = localStorage.getItem('mqb_admin_orden') || 'numero'; } catch (e) {}

function setOrden(o) {
    ordenActual = o;
    stockLimite = STOCK_PAGINA;
    try { localStorage.setItem('mqb_admin_orden', o); } catch (e) {}
    renderStock();
}

// Fecha (AAAA-MM-DD) del último movimiento y del alta del cliente
function ultimaActividad(u) {
    const h = Array.isArray(u.historial) ? u.historial : [];
    let max = '';
    for (const m of h) if (m && m.fecha && m.fecha > max) max = m.fecha;
    return max;
}
function fechaAlta(u) {
    const h = Array.isArray(u.historial) ? u.historial : [];
    return (h[0] && h[0].fecha) || '';
}
function hoyMenosDias(dias) {
    return fechaHoyLocal(new Date(Date.now() - dias * 86400000));
}
function fechaCorta(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
    const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
    return m ? `${m[3]}/${MESES[m[2] - 1]}/${m[1].slice(2)}` : (iso || '');
}

function ordenarStock(lista) {
    if (ordenActual === 'numero') return lista;
    const [campo, dir] = ordenActual.split('-');
    const signo = dir === 'asc' ? 1 : -1;
    const valor = (u) => {
        if (campo === 'puntos')    return Number(u.puntos) || 0;
        if (campo === 'nombre')    return (u.nombre || '').toLocaleLowerCase('es-AR');
        if (campo === 'actividad') return ultimaActividad(u);
        if (campo === 'alta')      return fechaAlta(u);
        return '';
    };
    return [...lista].sort((a, b) => {
        // Las tarjetas libres no tienen cliente: siempre al final
        if (a.asignada !== b.asignada) return a.asignada ? -1 : 1;
        const va = valor(a), vb = valor(b);
        if (va === vb) return a.tarjeta.localeCompare(b.tarjeta);
        if (campo === 'nombre') return va.localeCompare(vb, 'es') * signo;
        return (va > vb ? 1 : -1) * signo;
    });
}

function copiarTarjeta(num, btn) {
    navigator.clipboard.writeText(num).then(() => {
        if (!btn) return;
        const iconCopy  = btn.querySelector('.icon-copy-t');
        const iconCheck = btn.querySelector('.icon-check-t');
        if (iconCopy)  iconCopy.classList.add('hidden');
        if (iconCheck) iconCheck.classList.remove('hidden');
        setTimeout(() => {
            if (iconCopy)  iconCopy.classList.remove('hidden');
            if (iconCheck) iconCheck.classList.add('hidden');
        }, 2000);
    }).catch(() => showToast('No se pudo copiar.', 'error'));
}

// Render paginado: solo se dibujan STOCK_PAGINA filas y un botón "Mostrar más".
const STOCK_PAGINA = 50;
let stockLimite = STOCK_PAGINA;
let stockRafId = null;
let stockDebounceId = null;

// Agrupa muchos pedidos de render (snapshots, locks) en uno solo por frame
function programarRenderStock() {
    if (stockRafId) return;
    stockRafId = requestAnimationFrame(() => { stockRafId = null; renderStock(); });
}

// Para el buscador: espera 200ms después de la última tecla
function buscarStockDebounced() {
    clearTimeout(stockDebounceId);
    stockDebounceId = setTimeout(() => { stockLimite = STOCK_PAGINA; renderStock(); }, 200);
}

function mostrarMasStock() {
    stockLimite += STOCK_PAGINA;
    renderStock();
}

function renderStock() {
    const tbody    = document.getElementById("tablaStock");
    const vacio    = document.getElementById("stockVacio");
    const contador = document.getElementById("stockContador");
    if (!tbody) return;
    const busqueda = (document.getElementById("stockBuscador")?.value || "").toLowerCase().trim();
    const selOrden = document.getElementById("stockOrden");
    if (selOrden && selOrden.value !== ordenActual) selOrden.value = ordenActual;

    // Usar el Set en memoria mantenido por el listener en tiempo real (sin round-trip a Firestore)
    const locksVigentes = locksVigentesRT;

    let lista = usuarios.filter(u => {
        if (u.tarjeta === TARJETA_OCULTA) return false; // tarjeta oculta
        const enLockFiltro = locksVigentesRT.has(u.tarjeta);
        if (filtroActual === 'libre'    && u.asignada) return false;
        if (filtroActual === 'asignada' && !u.asignada && !enLockFiltro) return false;
        if (filtroActual === 'inactivos') {
            if (!u.asignada) return false;
            const ult = ultimaActividad(u);
            if (ult && ult >= hoyMenosDias(30)) return false;
        }
        if (busqueda) {
            // Se limpian los espacios para que coincida aunque copien el número con formato
            const ok = u.tarjeta.includes(busqueda.replace(/\s+/g, ''))
                || (u.nombre || "").toLowerCase().includes(busqueda)
                || (u.telefono || "").toLowerCase().includes(busqueda);
            if (!ok) return false;
        }
        return true;
    });
    lista = ordenarStock(lista);

    if (contador) contador.innerText = `${lista.length} tarjeta${lista.length !== 1 ? 's' : ''} encontrada${lista.length !== 1 ? 's' : ''}`;
    const masBtn = document.getElementById('stockMasWrap');
    if (lista.length === 0) { tbody.innerHTML = ""; masBtn?.classList.add('hidden'); vacio?.classList.remove("hidden"); return; }
    vacio?.classList.add("hidden");

    const total = lista.length;
    const visibles = lista.slice(0, stockLimite);
    if (masBtn) {
        masBtn.classList.toggle('hidden', total <= stockLimite);
        const t = document.getElementById('stockMasTexto');
        if (t) t.textContent = `Mostrar más (${total - visibles.length} restantes)`;
    }

    const filas = [];
    visibles.forEach(u => {
        const enLock = !u.asignada && locksVigentes.has(u.tarjeta);
        const estadoBadge = u.asignada
            ? `<span class="px-3 py-1 rounded-full text-[9px] font-black uppercase bg-green-900/40 text-green-500">Asignada</span>
               ${u.pin ? `<span class="block mt-2 text-[10px] text-green-400 font-mono tracking-widest font-bold">PIN: ${u.pin}</span>` : ''}`
            : enLock
                ? `<span class="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[9px] font-black uppercase bg-amber-500/10 text-amber-400 border border-amber-500/20">
                       <span class="w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse"></span>
                       Asignándose…
                   </span>`
                : `<span class="px-3 py-1 rounded-full text-[9px] font-black uppercase bg-emerald-500/10 text-emerald-500">Libre</span>`;

        filas.push(`
            <tr class="border-b border-white/5 hover:bg-white/[0.02] transition-all group">
                <td class="p-5">
                    <div class="flex items-center gap-2">
                        <span class="font-mono text-green-500 tracking-widest text-sm">${u.tarjeta.replace(/(\d{4})(\d{4})/, '$1 $2')}</span>
                        <button onclick="copiarTarjeta('${u.tarjeta}', this)" title="Copiar número"
                            class="opacity-0 group-hover:opacity-100 transition-opacity w-7 h-7 rounded-lg bg-white/5 hover:bg-blue-500/20 border border-white/5 hover:border-blue-500/30 flex items-center justify-center transition-all flex-shrink-0 group-copy">
                            <svg class="icon-copy-t text-slate-500 group-copy-hover:text-blue-400 transition-colors" width="12" height="12" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                                <rect x="9" y="9" width="13" height="13" rx="2" stroke="currentColor" stroke-width="1.8" fill="none"/>
                                <path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>
                            </svg>
                            <svg class="icon-check-t hidden text-blue-400" width="12" height="12" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
                                <path d="M20 6L9 17l-5-5" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
                            </svg>
                        </button>
                    </div>
                </td>
                <td class="p-5">${estadoBadge}</td>
                <td class="p-5 text-slate-300 font-bold text-sm">${u.nombre || '—'}${u.asignada && ultimaActividad(u) ? `<span class="block mt-1 text-[11px] font-medium text-slate-500">Último movimiento: ${fechaCorta(ultimaActividad(u))}</span>` : ''}</td>
                <td class="p-5 text-slate-500 font-mono text-sm">${u.telefono || '—'}</td>
                <td class="p-5 font-black text-sm">${u.puntos}</td>
                <td class="p-5">
                    ${u.asignada ? `
                    <div class="flex items-center gap-2">
                        <button onclick="abrirModalEditar('${u.tarjeta}')" 
                            class="px-3 py-1.5 rounded-lg bg-white/5 hover:bg-blue-800/30 hover:text-blue-400 text-slate-400 text-[10px] font-bold border border-white/5 transition-all">
                            Editar
                        </button>
                        ${!esMozo ? `
                        <button onclick="resetearPuntosDesdeTabla('${u.tarjeta}')" 
                            class="px-3 py-1.5 rounded-lg bg-amber-500/10 hover:bg-amber-500/20 text-amber-400 text-[10px] font-bold border border-amber-500/10 transition-all">
                            Resetear
                        </button>
                        <button onclick="eliminarDesdeTabla('${u.tarjeta}')" 
                            class="px-3 py-1.5 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 text-rose-400 text-[10px] font-bold border border-rose-500/10 transition-all">
                            Eliminar
                        </button>
                        ` : ''}
                    </div>` : enLock && !esMozo ? `
                    <button onclick="liberarLockDesdeTabla('${u.tarjeta}')" 
                        class="px-3 py-1.5 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 text-rose-400 text-[10px] font-bold border border-rose-500/10 transition-all flex items-center gap-1.5">
                        <svg width="11" height="11" viewBox="0 0 24 24" fill="none"><rect x="5" y="11" width="14" height="10" rx="2" stroke="currentColor" stroke-width="1.8" fill="none"/><path d="M8 11V7a4 4 0 018 0v4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>
                        Liberar
                    </button>` : enLock ? `<span class="text-[10px] text-amber-400/60 font-bold italic">En proceso…</span>` : ''}
                </td>
            </tr>`);

            }); // cierra el forEach

    tbody.innerHTML = filas.join('');

} // cierra renderStock()

// ── Modal Editar Tarjeta ───────────────────────────────────
let tarjetaEditandoActual = null;

function abrirModalEditar(tarjeta) {
    const u = usuarios.find(x => x.tarjeta === tarjeta);
    if (!u) return;
    tarjetaEditandoActual = tarjeta;

    // Datos básicos
    document.getElementById('modalEditarNumero').textContent = tarjeta.replace(/(\d{4})(\d{4})/, '$1 $2');
    // Separa nombre y apellido: si hay apellido guardado se usa; si no, la primera palabra es el nombre
    const completo = (u.nombre || '').trim();
    let pNombre = completo, pApellido = '';
    if (u.apellido && completo.toLowerCase().endsWith(String(u.apellido).toLowerCase())) {
        pApellido = completo.slice(completo.length - u.apellido.length);
        pNombre = completo.slice(0, completo.length - u.apellido.length).trim();
    } else if (completo.includes(' ')) {
        const i = completo.indexOf(' ');
        pNombre = completo.slice(0, i);
        pApellido = completo.slice(i + 1).trim();
    }
    document.getElementById('editNombre').value   = pNombre;
    document.getElementById('editApellido').value = pApellido;
    document.getElementById('editTelefono').value = u.telefono || '';

    // Último movimiento
    const historial = u.historial || [];
    if (historial.length > 0) {
        const ultimo = historial[historial.length - 1];
        const esSuma = ultimo.puntos > 0;

        document.getElementById('editMovDescripcion').textContent = ultimo.descripcion;
        document.getElementById('editMovFecha').textContent       = fechaCorta(ultimo.fecha);
        document.getElementById('editMovPuntos').textContent      = `${esSuma ? '+' : ''}${ultimo.puntos}`;
        document.getElementById('editMovPuntos').className        = `font-black text-lg ${esSuma ? 'text-emerald-400' : 'text-rose-400'}`;

        const icono = document.getElementById('editMovIcono');
        icono.textContent  = esSuma ? '↑' : '↓';
        icono.className    = `w-9 h-9 rounded-full flex items-center justify-center text-sm ${esSuma ? 'bg-emerald-500/10 text-emerald-500' : 'bg-rose-500/10 text-rose-500'}`;

        document.getElementById('editUltimoMov').classList.remove('hidden');
        document.getElementById('editSinMov').classList.add('hidden');
    } else {
        document.getElementById('editUltimoMov').classList.add('hidden');
        document.getElementById('editSinMov').classList.remove('hidden');
    }

    document.getElementById('modalEditarTarjeta').classList.remove('hidden');
    lockScroll();
    // En el celular no abrimos el teclado solo: tapa la mitad de la ventana
    if (!window.matchMedia('(pointer: coarse)').matches) document.getElementById('editNombre').focus();
}

function invertirNombreApellido() {
    const n = document.getElementById('editNombre'), a = document.getElementById('editApellido');
    [n.value, a.value] = [a.value, n.value];
}

function cerrarModalEditar() {
    document.getElementById('modalEditarTarjeta').classList.add('hidden');
    unlockScroll();
    tarjetaEditandoActual = null;
}

async function guardarEdicionTarjeta() {
    const soloNombre = formatearNombre(document.getElementById('editNombre').value);
    const apellido   = formatearNombre(document.getElementById('editApellido').value);
    const telefono   = document.getElementById('editTelefono').value.trim();
    if (!soloNombre || !telefono) { showToast('Completá nombre y teléfono.', 'warn'); return; }
    const nombre = armarNombreCompleto(soloNombre, apellido);

    const idx = usuarios.findIndex(u => u.tarjeta === tarjetaEditandoActual);
    if (idx === -1) { showToast('No se encontró la tarjeta.', 'error'); return; }

    setBtnLoading('btnGuardarEdit', 'btnGuardarEditText', 'btnGuardarEditSpinner', true, 'Guardar');
    const anterior = usuarios[idx];
    try {
        const nuevo = { ...anterior, nombre, apellido, telefono };
        if (!apellido) delete nuevo.apellido;
        await updateUsuario(nuevo);
        usuarios[idx] = nuevo;
    } catch (e) {
        console.error('Error al guardar la tarjeta:', e);
        showToast('No se pudo guardar. Intentá de nuevo.', 'error');
        return;
    } finally {
        setBtnLoading('btnGuardarEdit', 'btnGuardarEditText', 'btnGuardarEditSpinner', false, 'Guardar');
    }
    showToast('Datos actualizados correctamente.', 'success');
    cerrarModalEditar();
    renderStock();
}

// ── Modal de confirmación custom ───────────────────────────
function showConfirm({ titulo, mensaje, tipo = 'danger', labelAceptar = 'Confirmar', onAceptar }) {
    const modal    = document.getElementById('modalConfirm');
    const iconoEl  = document.getElementById('modalConfirmIcono');
    const tituloEl = document.getElementById('modalConfirmTitulo');
    const mensajeEl= document.getElementById('modalConfirmMensaje');
    const btnAcep  = document.getElementById('modalConfirmAceptar');
    const btnCan   = document.getElementById('modalConfirmCancelar');

    // Ícono y colores según tipo
    if (tipo === 'danger') {
        iconoEl.className = 'w-14 h-14 rounded-2xl flex items-center justify-center bg-rose-500/10 border border-rose-500/20';
        iconoEl.innerHTML = `<svg width="28" height="28" viewBox="0 0 24 24" fill="none"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6" stroke="#f87171" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
        btnAcep.className = 'flex-1 bg-rose-600 hover:bg-rose-500 p-3 rounded-xl font-bold text-xs uppercase tracking-widest text-white transition-all shadow-lg shadow-rose-900/30 flex items-center justify-center';
    } else if (tipo === 'info') {
        iconoEl.className = 'w-14 h-14 rounded-2xl flex items-center justify-center bg-blue-500/10 border border-blue-500/20';
        iconoEl.innerHTML = `<svg width="28" height="28" viewBox="0 0 24 24" fill="none"><path d="M22 2L11 13M22 2l-7 20-4-9-9-4 20-7z" stroke="#60a5fa" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
        btnAcep.className = 'flex-1 bg-blue-600 hover:bg-blue-500 p-3 rounded-xl font-bold text-xs uppercase tracking-widest text-white transition-all shadow-lg shadow-blue-900/30 flex items-center justify-center';
    } else if (tipo === 'warn') {
        iconoEl.className = 'w-14 h-14 rounded-2xl flex items-center justify-center bg-amber-500/10 border border-amber-500/20';
        iconoEl.innerHTML = `<svg width="28" height="28" viewBox="0 0 24 24" fill="none"><path d="M12 9v4M12 17h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" stroke="#fbbf24" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
        btnAcep.className = 'flex-1 bg-amber-600 hover:bg-amber-500 p-3 rounded-xl font-bold text-xs uppercase tracking-widest text-white transition-all shadow-lg shadow-amber-900/30 flex items-center justify-center';
    }

    tituloEl.textContent  = titulo;
    mensajeEl.textContent = mensaje;
    btnAcep.textContent   = labelAceptar;

    modal.classList.remove('hidden');
    lockScroll();

    // Clonar para limpiar listeners anteriores
    const newAcep = btnAcep.cloneNode(true);
    const newCan  = btnCan.cloneNode(true);
    btnAcep.parentNode.replaceChild(newAcep, btnAcep);
    btnCan.parentNode.replaceChild(newCan, btnCan);

    newAcep.textContent = labelAceptar;
    newAcep.className   = btnAcep.className || newAcep.className;

    newAcep.addEventListener('click', () => {
        modal.classList.add('hidden');
        unlockScroll();
        onAceptar();
    });
    newCan.addEventListener('click', () => {
        modal.classList.add('hidden');
        unlockScroll();
    });
}

// ── Eliminar directamente desde la tabla sin abrir el modal de edición
async function liberarLockDesdeTabla(tarjeta) {
    showConfirm({
        titulo: 'Liberar tarjeta',
        mensaje: `¿Liberar la tarjeta ${tarjeta.replace(/(\d{4})(\d{4})/, '$1 $2')} que quedó en estado "Asignándose"? Quedará disponible nuevamente.`,
        tipo: 'warn',
        labelAceptar: 'Liberar',
        onAceptar: async () => {
            try {
                await conOcupado('Liberando tarjeta…', () => db.collection('locks_tarjetas').doc(tarjeta).delete());
                showToast('Tarjeta liberada correctamente.', 'success');
            } catch(e) {
                showToast('Error al liberar la tarjeta.', 'error');
            }
        }
    });
}

async function resetearPuntosDesdeTabla(tarjeta) {
    const u = usuarios.find(x => x.tarjeta === tarjeta);
    if (!u) return;

    if (u.puntos === 0) {
        showToast('El cliente ya tiene 0 puntos.', 'warn');
        return;
    }

    showConfirm({
        titulo: 'Resetear puntos',
        mensaje: `¿Resetear los puntos de ${u.nombre}? Sus ${u.puntos} puntos quedarán en 0. El cliente y su historial se conservan.`,
        tipo: 'warn',
        labelAceptar: 'Resetear',
        onAceptar: async () => {
            const puntosAnteriores = u.puntos;
            u.historial.push({
                idTx: generarIdTx(),
                fecha: fechaHoyLocal(),
                descripcion: `Reset manual (−${puntosAnteriores} pts)`,
                puntos: -puntosAnteriores
            });
            u.puntos = 0;
            try {
                await conOcupado('Reseteando puntos…', () => updateUsuario(u));
            } catch (e) {
                console.error('Error al resetear puntos:', e);
                u.historial.pop();
                u.puntos = puntosAnteriores;
                showToast('No se pudo resetear. Intentá de nuevo.', 'error');
                return;
            }
            showToast(`Puntos de ${u.nombre} reseteados a 0.`, 'success');
            if (clienteActual && clienteActual.tarjeta === tarjeta) buscarCliente();
            renderStock();
        }
    });
}

async function eliminarDesdeTabla(tarjeta) {
    const u = usuarios.find(x => x.tarjeta === tarjeta);
    if (!u) return;

    showConfirm({
        titulo: 'Eliminar cliente',
        mensaje: `¿Estás seguro de eliminar a ${u.nombre}? Se borrarán sus puntos y la tarjeta/PIN quedarán libres.`,
        tipo: 'danger',
        labelAceptar: 'Eliminar',
        onAceptar: async () => {
            const idx = usuarios.findIndex(x => x.tarjeta === tarjeta);
            const previo = usuarios[idx];
            const vacio = { tarjeta: u.tarjeta, asignada: false, nombre: "", telefono: "", puntos: 0, historial: [] };
            try {
                await conOcupado('Eliminando cliente…', async () => {
                    await updateUsuario(vacio);
                    // Eliminar también el registro de TyC del cliente
                    await db.collection("tyc_aceptaciones").doc(tarjeta).delete().catch(() => {});
                });
            } catch (e) {
                console.error('Error al eliminar cliente:', e);
                showToast('No se pudo eliminar. Intentá de nuevo.', 'error');
                return;
            }
            usuarios[idx] = vacio;
            // Limpiar del cache local de TyC para que no reaparezca sin recargar
            tycData = tycData.filter(r => r.tarjeta !== tarjeta);
            showToast('Cliente eliminado. Tarjeta y PIN liberados.', 'success');
            if (clienteActual && clienteActual.tarjeta === tarjeta) volverAlInicio();
            renderStock();
        }
    });
}

// Nueva función para eliminar cliente y liberar PIN/Tarjeta
async function eliminarClienteActual() {
    const u = usuarios.find(x => x.tarjeta === tarjetaEditandoActual);
    if (!u) return;

    showConfirm({
        titulo: 'Eliminar cliente',
        mensaje: `¿Estás seguro de eliminar a ${u.nombre}? Se borrarán sus puntos y la tarjeta/PIN quedarán libres.`,
        tipo: 'danger',
        labelAceptar: 'Eliminar',
        onAceptar: async () => {
            const idx = usuarios.findIndex(x => x.tarjeta === tarjetaEditandoActual);
            const vacio = { tarjeta: u.tarjeta, asignada: false, nombre: "", telefono: "", puntos: 0, historial: [] };
            try {
                await conOcupado('Eliminando cliente…', async () => {
                    await updateUsuario(vacio);
                    // Eliminar también el registro de TyC del cliente
                    await db.collection("tyc_aceptaciones").doc(tarjetaEditandoActual).delete().catch(() => {});
                });
            } catch (e) {
                console.error('Error al eliminar cliente:', e);
                showToast('No se pudo eliminar. Intentá de nuevo.', 'error');
                return;
            }
            usuarios[idx] = vacio;
            // Limpiar del cache local de TyC para que no reaparezca sin recargar
            tycData = tycData.filter(r => r.tarjeta !== tarjetaEditandoActual);
            showToast('Cliente eliminado. Tarjeta y PIN liberados.', 'success');
            cerrarModalEditar();
            if (clienteActual && clienteActual.tarjeta === tarjetaEditandoActual) volverAlInicio();
            renderStock();
        }
    });
}

async function anularUltimoMovimiento() {
    const u = usuarios.find(x => x.tarjeta === tarjetaEditandoActual);
    if (!u || !u.historial || u.historial.length === 0) return;

    const ultimo = u.historial[u.historial.length - 1];

    if (ultimo.descripcion.startsWith('Anulación:')) {
        showToast('No se puede anular una anulación.', 'warn');
        return;
    }

    showConfirm({
        titulo: 'Anular movimiento',
        mensaje: `¿Anular "${ultimo.descripcion}" (${ultimo.puntos > 0 ? '+' : ''}${ultimo.puntos} pts)? Esta acción no se puede deshacer.`,
        tipo: 'warn',
        labelAceptar: 'Anular',
        onAceptar: async () => {
            setBtnLoading('btnAnular', 'btnAnularText', 'btnAnularSpinner', true, 'Anular');
            const puntosRevertidos = -ultimo.puntos;
            const puntosAntes = u.puntos;
            u.puntos += puntosRevertidos;
            u.historial.push({
                idTx: generarIdTx(),
                fecha: fechaHoyLocal(),
                descripcion: `Anulación: ${ultimo.descripcion}`,
                puntos: puntosRevertidos
            });
            try {
                await updateUsuario(u);
            } catch (e) {
                console.error('Error al anular:', e);
                u.historial.pop();
                u.puntos = puntosAntes;
                showToast('No se pudo anular. Intentá de nuevo.', 'error');
                return;
            } finally {
                setBtnLoading('btnAnular', 'btnAnularText', 'btnAnularSpinner', false, 'Anular');
            }
            showToast(`Movimiento anulado. Puntos ajustados a ${u.puntos}.`, 'success');
            ofrecerTicket(u, u.historial[u.historial.length - 1]);
            cerrarModalEditar();
            renderStock();
            if (clienteActual && clienteActual.tarjeta === tarjetaEditandoActual) buscarCliente();
        }
    });
}

function mostrarGenerador() { document.getElementById("generadorLote").classList.remove("hidden"); }
function ocultarGenerador() { document.getElementById("generadorLote").classList.add("hidden"); }

async function procesarGeneracion() {
    const cantidad = Number(document.getElementById("cantidadGenerar").value);
    if (!cantidad || cantidad <= 0) { showToast("Ingresá una cantidad válida.", "warn"); return; }
    setBtnLoading('btnGenerar', 'btnGenerarText', 'btnGenerarSpinner', true, 'Crear Números');

    try {
        const existentes = new Set(usuarios.map(u => u.tarjeta));
        const nuevos = [];
        while (nuevos.length < cantidad) {
            const nuevoNum = Math.floor(10000000 + Math.random() * 90000000).toString();
            if (existentes.has(nuevoNum)) continue;
            existentes.add(nuevoNum);
            nuevos.push({ tarjeta: nuevoNum, asignada: false, nombre: "", telefono: "", puntos: 0, historial: [] });
        }

        // Firestore permite 500 operaciones por batch
        for (let i = 0; i < nuevos.length; i += 450) {
            const batch = db.batch();
            nuevos.slice(i, i + 450).forEach(u => batch.set(db.collection('usuarios').doc(u.tarjeta), u));
            await batch.commit();
        }
        // Agregar al array local (si el listener ya los trajo, no duplicar)
        const ya = new Set(usuarios.map(u => u.tarjeta));
        nuevos.forEach(u => { if (!ya.has(u.tarjeta)) usuarios.push(u); });

        showToast(`Se generaron ${cantidad} tarjetas virtuales nuevas.`, "success");
    } catch (e) {
        console.error('Error generando tarjetas:', e);
        showToast("Error al generar las tarjetas.", "error");
    }
    setBtnLoading('btnGenerar', 'btnGenerarText', 'btnGenerarSpinner', false, 'Crear Números');
    ocultarGenerador();
    document.getElementById("cantidadGenerar").value = "";
    renderStock();
}

// ── Panel de Productos ─────────────────────────────────────
let productoEditandoId = null;

// ── Selector visual de dónde aparece el producto ───────────
function setAparece(valor) {
    document.getElementById('formProdAparece').value = valor;

    // Reset todos los botones
    document.querySelectorAll('.aparece-btn').forEach(b => {
        b.classList.remove('border-emerald-500', 'text-emerald-400', 'bg-emerald-500/10',
                           'border-rose-500',    'text-rose-400',    'bg-rose-500/10',
                           'border-blue-500',    'text-blue-400',    'bg-blue-500/10',
                           'border-slate-400',   'text-slate-300',   'bg-slate-700/40');
        b.classList.add('border-slate-700', 'bg-slate-900', 'text-slate-400');
    });

    // Resaltar el elegido
    const colores = {
        carga: ['border-emerald-500', 'text-emerald-400', 'bg-emerald-500/10'],
        canje: ['border-rose-500',    'text-rose-400',    'bg-rose-500/10'],
        ambos: ['border-blue-500',    'text-blue-400',    'bg-blue-500/10'],
        otro:  ['border-slate-400',   'text-slate-300',   'bg-slate-700/40'],
    };
    const btn = document.getElementById(`btn-aparece-${valor}`);
    if (btn) {
        btn.classList.remove('border-slate-700', 'bg-slate-900', 'text-slate-400');
        colores[valor].forEach(c => btn.classList.add(c));
    }

    // Mostrar/ocultar bloques de puntos
    const bc = document.getElementById('bloquePuntosCargar');
    const bj = document.getElementById('bloquePuntosCanje');
    bc.classList.toggle('hidden', valor === 'canje' || valor === 'otro');
    bj.classList.toggle('hidden', valor === 'carga' || valor === 'otro');
}

// Estado del filtro de productos
let prodFiltroActivo = 'todos';

function setProdFiltro(filtro) {
    prodFiltroActivo = filtro;
    const ids = ['todos', 'carga', 'canje', 'ambos', 'otro'];
    ids.forEach(id => {
        const btn = document.getElementById(`pfiltro-${id}`);
        if (!btn) return;
        btn.classList.toggle('filtro-active', id === filtro);
        if (id === filtro) btn.classList.remove('filtro-btn');
        else btn.classList.add('filtro-btn');
    });
    renderPanelProductos();
}

function renderPanelProductos() {
    const lista = document.getElementById("listaProductos");
    const vacio = document.getElementById("prodVacio");
    const contador = document.getElementById("prodContador");
    if (!lista) return;
    lista.innerHTML = "";

    const q = (document.getElementById('prodBuscador')?.value || '').toLowerCase().trim();

    let filtrados = productos.filter(p => {
        const aparece = p.aparece || (p.canjeable === false ? 'carga' : 'ambos');
        const matchFiltro = prodFiltroActivo === 'todos' || aparece === prodFiltroActivo;
        const matchBusca = !q ||
            (p.nombre || '').toLowerCase().includes(q) ||
            (p.categoria || '').toLowerCase().includes(q);
        return matchFiltro && matchBusca;
    });

    // Contador
    if (contador) {
        contador.textContent = `${filtrados.length} producto${filtrados.length !== 1 ? 's' : ''} encontrado${filtrados.length !== 1 ? 's' : ''} · ${productos.length} en total`;
    }

    if (filtrados.length === 0) {
        lista.innerHTML = '';
        if (vacio) vacio.classList.remove('hidden');
        populateSelects();
        return;
    }
    if (vacio) vacio.classList.add('hidden');

    const categorias = [...new Set(filtrados.map(p => p.categoria || 'General'))];
    categorias.forEach(cat => {
        const grupo = filtrados.filter(p => (p.categoria || 'General') === cat);
        lista.innerHTML += `<div class="col-span-full text-[10px] font-black uppercase tracking-widest text-slate-500 pt-2 pb-1 border-b border-white/5">${cat}</div>`;
        grupo.forEach(p => {
            const tieneImg = p.imagen && p.imagen.trim() !== '';
            const aparece = p.aparece || (p.canjeable === false ? 'carga' : 'ambos');
            const badgeInfo = {
                carga: ['bg-emerald-600/80', '＋ Carga'],
                canje: ['bg-rose-500/80',    '⇄ Canje'],
                ambos: ['bg-blue-600/80',    '✦ Ambos'],
                otro:  ['bg-slate-600/80',   '○ Oculto'],
            }[aparece] || ['bg-slate-600/80', '○ Oculto'];
            lista.innerHTML += `
                <div class="glass rounded-2xl overflow-hidden flex flex-col group hover:bg-white/[0.04] transition-all">
                    <div class="w-full h-40 bg-slate-900 overflow-hidden flex items-center justify-center relative">
                        ${tieneImg
                            ? `<img src="${p.imagen}" alt="${p.nombre}" class="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105"
                                   onerror="this.parentElement.innerHTML='<span class=\\'text-4xl\\'>🍔</span>'">`
                            : `<span class="text-4xl">🍔</span>`
                        }
                        <span class="absolute top-3 right-3 px-2.5 py-1 rounded-full text-[9px] font-black backdrop-blur-md text-white ${badgeInfo[0]}">
                            ${badgeInfo[1]}
                        </span>
                    </div>
                    <div class="p-5 flex flex-col gap-3 flex-1">
                        <div>
                            <p class="font-bold text-white text-sm leading-tight">${p.nombre}</p>
                            <p class="text-[10px] text-slate-500 mt-0.5 uppercase font-semibold">${p.categoria || 'General'}</p>
                        </div>
                        <div class="flex flex-col gap-2 border-t border-white/5 pt-3 mt-auto">
                            <div class="flex items-center justify-between">
                                ${(aparece === 'carga' || aparece === 'ambos') ? `<span class="text-sm font-black text-emerald-400">+${p.puntosCargar ?? p.puntos ?? 0} <span class="text-[10px] font-bold text-slate-500">al cargar</span></span>` : ''}
                                ${(aparece === 'canje' || aparece === 'ambos') ? `<span class="text-sm font-black text-rose-400">-${p.puntosCanje ?? p.puntos ?? 0} <span class="text-[10px] font-bold text-slate-500">al canjear</span></span>` : ''}
                                ${aparece === 'otro' ? `<span class="text-xs text-slate-600 italic font-bold">Sin puntos definidos</span>` : ''}
                            </div>
                            <div class="flex gap-2">
                                <button onclick="editarProducto('${p.id}')" class="flex-1 px-3 py-1.5 rounded-lg bg-white/5 hover:bg-blue-800/30 text-slate-400 hover:text-blue-400 text-[10px] font-bold border border-white/5 transition-all">Editar</button>
                                <button onclick="confirmarEliminar('${p.id}')" class="flex-1 px-3 py-1.5 rounded-lg bg-rose-500/10 text-rose-400 text-[10px] font-bold hover:bg-rose-500/20 border border-rose-500/10 transition-all">Eliminar</button>
                            </div>
                        </div>
                    </div>
                </div>`;
        });
    });
    populateSelects();
}

// Preview de imagen en tiempo real
function previewImagen() {
    const url         = document.getElementById("formProdImagen").value.trim();
    const img         = document.getElementById("imgPreview");
    const placeholder = document.getElementById("imgPreviewPlaceholder");
    if (url) {
        img.src = url;
        img.classList.remove("hidden");
        placeholder.classList.add("hidden");
    } else {
        img.classList.add("hidden");
        placeholder.classList.remove("hidden");
    }
}

function abrirFormProducto() {
    productoEditandoId = null;
    document.getElementById("formProdNombre").value    = "";
    document.getElementById("formProdCategoria").value = "";
    document.getElementById("formProdPuntosCargar").value = "";
    document.getElementById("formProdPuntosCanje").value  = "";
    document.getElementById("formProdAparece").value   = "";
    document.getElementById("formProdImagen").value    = "";
    document.getElementById("imgPreview").classList.add("hidden");
    document.getElementById("imgPreviewPlaceholder").classList.remove("hidden");
    document.getElementById("tituloFormProd").textContent    = "Nuevo Producto";
    document.getElementById("btnGuardarProdText").textContent = "Guardar Producto";
    // Reset visual botones aparece
    document.querySelectorAll('.aparece-btn').forEach(b => {
        b.classList.remove('border-emerald-500','text-emerald-400','bg-emerald-500/10',
                           'border-rose-500','text-rose-400','bg-rose-500/10',
                           'border-blue-500','text-blue-400','bg-blue-500/10',
                           'border-slate-400','text-slate-300','bg-slate-700/40');
        b.classList.add('border-slate-700','bg-slate-900','text-slate-400');
    });
    document.getElementById('bloquePuntosCargar').classList.add('hidden');
    document.getElementById('bloquePuntosCanje').classList.add('hidden');
    document.getElementById("formProducto").classList.remove("hidden");
    document.getElementById("formProdNombre").focus();
}

function cerrarFormProducto() {
    document.getElementById("formProducto").classList.add("hidden");
    productoEditandoId = null;
}

function editarProducto(id) {
    const p = productos.find(x => x.id === id);
    if (!p) return;
    productoEditandoId = id;
    // Compatibilidad con registros viejos
    const aparece = p.aparece || (p.canjeable === false ? 'carga' : 'ambos');
    document.getElementById("formProdNombre").value    = p.nombre;
    document.getElementById("formProdCategoria").value = p.categoria || "";
    document.getElementById("formProdPuntosCargar").value = p.puntosCargar ?? p.puntos ?? "";
    document.getElementById("formProdPuntosCanje").value  = p.puntosCanje  ?? p.puntos ?? "";
    document.getElementById("formProdImagen").value    = p.imagen || "";
    document.getElementById("tituloFormProd").textContent    = "Editar Producto";
    document.getElementById("btnGuardarProdText").textContent = "Guardar Cambios";
    setAparece(aparece);
    previewImagen();
    document.getElementById("formProducto").classList.remove("hidden");
    document.getElementById("formProdNombre").focus();
}

async function guardarProducto() {
    const nombre    = document.getElementById("formProdNombre").value.trim();
    const categoria = document.getElementById("formProdCategoria").value.trim() || "General";
    const aparece   = document.getElementById("formProdAparece").value;
    const imagen    = document.getElementById("formProdImagen").value.trim();

    if (!nombre) { showToast("Completá el nombre del producto.", "warn"); return; }
    if (!aparece) { showToast("Elegí dónde aparece el producto.", "warn"); return; }

    const puntosCargar = Number(document.getElementById("formProdPuntosCargar").value) || 0;
    const puntosCanje  = Number(document.getElementById("formProdPuntosCanje").value)  || 0;

    if ((aparece === 'carga' || aparece === 'ambos') && !puntosCargar) {
        showToast("Ingresá los puntos que suma al cargar.", "warn"); return;
    }
    if ((aparece === 'canje' || aparece === 'ambos') && !puntosCanje) {
        showToast("Ingresá los puntos que cuesta el canje.", "warn"); return;
    }

    // Campo legacy 'puntos' y 'canjeable' para compatibilidad con otros módulos
    const canjeable = aparece === 'canje' || aparece === 'ambos';
    const puntos    = aparece === 'carga' ? puntosCargar : (aparece === 'canje' ? puntosCanje : puntosCargar);

    setBtnLoading('btnGuardarProd', 'btnGuardarProdText', 'btnGuardarProdSpinner', true, 'Guardar Producto');
    const prod = { nombre, categoria, aparece, puntosCargar, puntosCanje, puntos, canjeable, imagen };
    if (productoEditandoId) prod.id = productoEditandoId;

    try {
        await saveProducto(prod);
    } catch (e) {
        console.error('Error al guardar el producto:', e);
        showToast('No se pudo guardar el producto. Intentá de nuevo.', 'error');
        return;
    } finally {
        setBtnLoading('btnGuardarProd', 'btnGuardarProdText', 'btnGuardarProdSpinner', false, 'Guardar Producto');
    }
    showToast(`"${nombre}" guardado.`, "success");
    cerrarFormProducto();
    renderPanelProductos();
}

async function confirmarEliminar(id) {
    const p = productos.find(x => x.id === id);
    if (!p) return;
    showConfirm({
        titulo: 'Eliminar producto',
        mensaje: `¿Estás seguro de eliminar "${p.nombre}"? Esta acción no se puede deshacer.`,
        tipo: 'danger',
        labelAceptar: 'Eliminar',
        onAceptar: async () => {
            try {
                await conOcupado('Eliminando producto…', () => deleteProducto(id));
            } catch (e) {
                console.error('Error al eliminar el producto:', e);
                showToast('No se pudo eliminar el producto. Intentá de nuevo.', 'error');
                return;
            }
            showToast(`"${p.nombre}" eliminado.`, 'info');
            renderPanelProductos();
        }
    });
}

// ── LÓGICA DE LÍMITE DIARIO DE CARGA ──────────────────────────────
// Hay una carga de hoy que siga en pie. Anular solo deshace el movimiento
// inmediatamente anterior, así que una carga está anulada si lo que le sigue
// es una anulación. (Anular hoy una carga de ayer no habilita una segunda.)
function yaCargoHoy(historial) {
    const hoy = fechaHoyLocal();
    return (historial || []).some((h, i, lista) =>
        h.fecha === hoy &&
        h.puntos > 0 &&
        h.descripcion !== 'Bono Bienvenida' &&
        !h.descripcion.startsWith('Anulación:') &&
        !lista[i + 1]?.descripcion.startsWith('Anulación:')
    );
}

function verificarLimiteCanje() { renderPos(); }

// ── Términos y Condiciones ──────────────────────────────────
let tycData = [];
let tycCargado = false;

async function cargarTyc() {
    if (tycCargado) { renderTyc(); return; }
    document.getElementById('tycSkeleton')?.classList.remove('hidden');
    document.getElementById('tablaTyc').innerHTML = '';
    document.getElementById('tycVacio')?.classList.add('hidden');

    try {
        const snapshot = await db.collection("tyc_aceptaciones").get();
        tycData = snapshot.docs.map(doc => doc.data());
        tycCargado = true;
    } catch (e) {
        console.error("Error cargando TyC:", e);
        showToast('Error al cargar las aceptaciones.', 'error');
    }

    document.getElementById('tycSkeleton')?.classList.add('hidden');
    renderTyc();
}

function recargarTyc() {
    tycCargado = false;
    tycData = [];
    // Spin the icon
    const icon = document.getElementById('iconRecargarTyc');
    if (icon) { icon.style.transition = 'transform 0.6s'; icon.style.transform = 'rotate(360deg)'; setTimeout(() => { icon.style.transform = ''; }, 700); }
    cargarTyc();
}

function renderTyc() {
    const q = (document.getElementById('tycBuscador')?.value || '').toLowerCase().trim();
    const dataVisible = tycData.filter(r => r.tarjeta !== TARJETA_OCULTA); // ocultar cuenta fantasma
    const filtrados = dataVisible.filter(r =>
        (r.nombre || '').toLowerCase().includes(q) ||
        (r.tarjeta || '').toLowerCase().includes(q)
    );

    const tbody = document.getElementById('tablaTyc');
    const vacio = document.getElementById('tycVacio');
    const contador = document.getElementById('tycContador');

    const aceptados = dataVisible.filter(r => r.aceptado).length;
    contador.textContent = `${aceptados} aceptación${aceptados !== 1 ? 'es' : ''} · ${dataVisible.length} registro${dataVisible.length !== 1 ? 's' : ''} totales`;

    if (filtrados.length === 0) {
        tbody.innerHTML = '';
        vacio?.classList.remove('hidden');
        return;
    }
    vacio?.classList.add('hidden');

    tbody.innerHTML = filtrados
        .sort((a, b) => new Date(b.fecha) - new Date(a.fecha))
        .map((r, i) => {
            const tarjetaFmt = (r.tarjeta || '').replace(/(\d{4})(\d{4})/, '$1 $2');
            const fecha = r.fecha ? `${fechaCorta(fechaHoyLocal(new Date(r.fecha)))}, ${new Date(r.fecha).toLocaleTimeString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires', hour: '2-digit', minute: '2-digit', hour12: false })}` : '—';
            const esPar = i % 2 === 0;
            return `
            <tr class="${esPar ? '' : 'bg-white/[0.015]'} border-b border-white/5 last:border-0 hover:bg-white/[0.03] transition-colors">
                <td class="p-5">
                    <div class="flex items-center gap-3">
                        <div class="w-8 h-8 rounded-full bg-blue-500/10 border border-blue-500/20 flex items-center justify-center flex-shrink-0">
                            <span class="text-xs font-black text-blue-400">${(r.nombre || '?')[0].toUpperCase()}</span>
                        </div>
                        <span class="text-sm font-bold text-white">${r.nombre || '—'}</span>
                    </div>
                </td>
                <td class="p-5">
                    <span class="font-mono text-sm text-blue-300/70 tracking-[0.15em]">${tarjetaFmt || '—'}</span>
                </td>
                <td class="p-5">
                    ${r.aceptado
                        ? `<span class="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[10px] font-black uppercase tracking-widest bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                               <svg width="10" height="10" viewBox="0 0 24 24" fill="none"><path d="M20 6L9 17l-5-5" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"/></svg>
                               Aceptó
                           </span>`
                        : `<span class="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[10px] font-black uppercase tracking-widest bg-rose-500/10 text-rose-400 border border-rose-500/20">
                               <svg width="10" height="10" viewBox="0 0 24 24" fill="none"><path d="M18 6L6 18M6 6l12 12" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"/></svg>
                               Rechazó
                           </span>`
                    }
                </td>
                <td class="p-5">
                    <span class="text-xs text-slate-500 font-semibold">${fecha}</span>
                </td>
            </tr>`;
        }).join('');
}

// ══════════════════════════════════════════════════════════════
// MÓDULO ADS — Gestión del banner publicitario en la app cliente
// ══════════════════════════════════════════════════════════════

let adActivoActual = false; // estado local del toggle

// ── Botones del anuncio ────────────────────────────────────
const AD_MAX_BOTONES = 2;
const AD_SECCIONES_LABEL = { inicio: 'Inicio', canjes: 'Canjes', sumar: 'Sumar puntos', mas: 'Cuenta', actividad: 'Actividad' };
const AD_COLORES = ['#2563eb', '#ffd25a', '#10b981', '#f43f5e', '#a855f7', '#f97316'];
const AD_INPUT_CLS = 'w-full p-3 rounded-xl bg-slate-900 border border-slate-800 outline-none focus:border-blue-500 text-white text-sm font-bold transition-all placeholder:text-slate-700';

// Dibuja el formulario de los botones (una sola vez)
function renderFormBotonesAd() {
    const cont = document.getElementById('adBotonesForm');
    if (!cont || cont.dataset.listo) return;
    cont.dataset.listo = '1';
    let html = '';
    for (let i = 1; i <= AD_MAX_BOTONES; i++) {
        html += `
        <details id="adBtn${i}Caja" class="ad-boton">
            <summary>${i === 1 ? '+ Agregar un botón' : '+ Agregar un segundo botón'}</summary>
            <div class="space-y-3">
                <div class="ad-campo">
                    <label for="adBtn${i}Texto">¿Qué dice el botón?</label>
                    <input id="adBtn${i}Texto" type="text" maxlength="22" placeholder="Ej: Ver el menú" oninput="actualizarPreviewAd()" class="${AD_INPUT_CLS}">
                </div>
                <div class="ad-campo">
                    <label for="adBtn${i}Tipo">Al tocarlo…</label>
                    <select id="adBtn${i}Tipo" onchange="cambiarTipoBotonAd(${i})" class="${AD_INPUT_CLS}">
                        <option value="seccion">va a una parte de la app</option>
                        <option value="url">abre una página web</option>
                        <option value="whatsapp">abre un chat de WhatsApp</option>
                    </select>
                    <select id="adBtn${i}Seccion" onchange="actualizarPreviewAd()" class="${AD_INPUT_CLS}">
                        ${Object.entries(AD_SECCIONES_LABEL).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}
                    </select>
                    <input id="adBtn${i}Destino" type="text" placeholder="" oninput="actualizarPreviewAd()" class="${AD_INPUT_CLS} hidden">
                    <small id="adBtn${i}Ayuda" class="hidden"></small>
                </div>
                <div class="ad-campo">
                    <label for="adBtn${i}Estilo">Cómo se ve</label>
                    <select id="adBtn${i}Estilo" onchange="actualizarPreviewAd()" class="${AD_INPUT_CLS}">
                        <option value="primario">Con color de fondo</option>
                        <option value="secundario">Solo el borde</option>
                    </select>
                </div>
            </div>
        </details>`;
    }
    cont.innerHTML = html;

    // Colores rápidos
    const presets = document.getElementById('adColorPresets');
    if (presets) {
        presets.innerHTML = AD_COLORES.map(c =>
            `<button type="button" onclick="elegirColorAd('${c}')" title="${c}" class="w-8 h-8 rounded-full border border-white/10 hover:scale-110 transition-transform" style="background:${c}"></button>`
        ).join('');
    }
    for (let i = 1; i <= AD_MAX_BOTONES; i++) cambiarTipoBotonAd(i, false);
}

function elegirColorAd(c) {
    document.getElementById('adColor').value = c;
    actualizarPreviewAd();
}

// Muestra el campo correcto según el tipo (sección / link / WhatsApp)
function cambiarTipoBotonAd(i, actualizar = true) {
    const tipo = document.getElementById(`adBtn${i}Tipo`).value;
    const sel = document.getElementById(`adBtn${i}Seccion`);
    const inp = document.getElementById(`adBtn${i}Destino`);
    const ayuda = document.getElementById(`adBtn${i}Ayuda`);
    sel.classList.toggle('hidden', tipo !== 'seccion');
    inp.classList.toggle('hidden', tipo === 'seccion');
    ayuda.classList.toggle('hidden', tipo === 'seccion');
    if (tipo === 'url') {
        inp.placeholder = 'https://tu-menu.com';
        ayuda.textContent = 'Se abre en una pestaña nueva. Pegá el link completo.';
    } else if (tipo === 'whatsapp') {
        inp.placeholder = '549XXXXXXXXXX';
        ayuda.textContent = 'Número con código de país, sin + ni espacios. Abre el chat de WhatsApp.';
    }
    if (actualizar) actualizarPreviewAd();
}

// Lee los botones del formulario (los vacíos se descartan)
function leerBotonesAd() {
    const out = [];
    for (let i = 1; i <= AD_MAX_BOTONES; i++) {
        const texto = document.getElementById(`adBtn${i}Texto`).value.trim();
        const tipo = document.getElementById(`adBtn${i}Tipo`).value;
        const estilo = document.getElementById(`adBtn${i}Estilo`).value;
        const destino = (tipo === 'seccion'
            ? document.getElementById(`adBtn${i}Seccion`).value
            : document.getElementById(`adBtn${i}Destino`).value).trim();
        // Botón vacío = se ignora. Con tipo 'sección' el selector siempre trae un valor por defecto,
        // así que ahí solo cuenta si hay texto. Con link/WhatsApp cuenta si hay texto o destino.
        const vacio = tipo === 'seccion' ? !texto : (!texto && !destino);
        if (vacio) continue;
        out.push({ texto, tipo, destino, estilo });
    }
    return out;
}

// Rellena el formulario con los botones guardados
function cargarBotonesAd(botones) {
    renderFormBotonesAd();
    for (let i = 1; i <= AD_MAX_BOTONES; i++) {
        const b = (botones || [])[i - 1] || { texto: '', tipo: 'seccion', destino: '', estilo: 'primario' };
        document.getElementById(`adBtn${i}Texto`).value = b.texto || '';
        document.getElementById(`adBtn${i}Caja`).open = !!b.texto;
        document.getElementById(`adBtn${i}Tipo`).value = b.tipo || 'seccion';
        document.getElementById(`adBtn${i}Estilo`).value = b.estilo || 'primario';
        if ((b.tipo || 'seccion') === 'seccion') document.getElementById(`adBtn${i}Seccion`).value = b.destino || 'inicio';
        else document.getElementById(`adBtn${i}Destino`).value = b.destino || '';
        cambiarTipoBotonAd(i, false);
    }
}

// Valida y normaliza los botones antes de guardar. Devuelve null si hay un error.
function validarBotonesAd(botones) {
    const limpios = [];
    for (const [idx, b] of botones.entries()) {
        const n = idx + 1;
        if (!b.texto || !b.destino) { showToast(`El botón ${n} necesita texto y destino.`, 'warn'); return null; }
        if (b.tipo === 'url') {
            let u = b.destino;
            if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
            try { u = new URL(u).href; } catch (_) { showToast(`El link del botón ${n} no es válido.`, 'warn'); return null; }
            b.destino = u;
        } else if (b.tipo === 'whatsapp') {
            const num = b.destino.replace(/\D/g, '');
            if (num.length < 8) { showToast(`El número de WhatsApp del botón ${n} no es válido.`, 'warn'); return null; }
            b.destino = num;
        }
        limpios.push(b);
    }
    return limpios;
}

// Texto negro o blanco según qué tan claro es el color elegido
function adTextoSobre(hex) {
    const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
    if (!m) return '#111';
    const [r, g, b] = [m[1], m[2], m[3]].map(x => parseInt(x, 16));
    return (0.299 * r + 0.587 * g + 0.114 * b) > 150 ? '#111' : '#fff';
}

// ── Subida de imágenes a Cloudinary ────────────────────────
const CLOUDINARY_URL = 'https://api.cloudinary.com/v1_1/dl2tftoum/image/upload';
const CLOUDINARY_PRESET = 'uploads';
const AD_IMG_MAX = 1600;            // lado más largo, en píxeles
const adSubiendo = new Set();       // ids de anuncios con una subida en curso

// Achica la imagen si es muy grande y la pasa a WebP
function adConvertirWebp(file) {
    return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(file);
        const img = new Image();
        img.onload = () => {
            URL.revokeObjectURL(url);
            const escala = Math.min(1, AD_IMG_MAX / Math.max(img.width, img.height));
            const canvas = document.createElement('canvas');
            canvas.width = Math.round(img.width * escala);
            canvas.height = Math.round(img.height * escala);
            canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
            canvas.toBlob(b => b ? resolve(b) : reject(new Error('conversion')), 'image/webp', 0.82);
        };
        img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('formato')); };
        img.src = url;
    });
}

async function adSubirImagen(file) {
    const a = adsLista[adSelIdx];
    if (!a || !file) return;
    if (!file.type.startsWith('image/')) { showToast('Elegí un archivo de imagen.', 'warn'); return; }
    if (adSubiendo.has(a.id)) return;
    const id = a.id;
    adSubiendo.add(id);
    adMarcarDirty();
    adPintarSubida();
    try {
        const blob = await adConvertirWebp(file);
        const form = new FormData();
        form.append('file', blob, blob.type === 'image/webp' ? 'image.webp' : 'image.png');
        form.append('upload_preset', CLOUDINARY_PRESET);
        const res = await fetch(CLOUDINARY_URL, { method: 'POST', body: form });
        const r = await res.json();
        if (!r.secure_url) throw new Error(r.error?.message || 'subida');
        // Algunos navegadores (iPhone) no generan WebP: en ese caso Cloudinary lo entrega convertido
        const link = r.format === 'webp' ? r.secure_url
            : r.secure_url.replace('/image/upload/', '/image/upload/f_webp,q_auto/');

        const destino = adsLista.find(x => x.id === id);
        if (!destino) return;       // lo eliminaron mientras subía
        adLeerFormulario();
        destino.imagen = link;
        if (adsLista[adSelIdx] === destino) {
            document.getElementById('adImagen').value = link;
            actualizarPreviewAd();
        }
        adMarcarDirty();
        adRenderLista();
        showToast('Imagen subida. Tocá “Guardar” para publicarla.', 'success');
    } catch (e) {
        console.error('Error subiendo la imagen:', e);
        showToast(e.message === 'formato'
            ? 'No se pudo leer esa imagen. Probá con una JPG o PNG.'
            : 'No se pudo subir la imagen. Revisá la conexión e intentá de nuevo.', 'error');
    } finally {
        adSubiendo.delete(id);
        adPintarSubida();
    }
}

// Estado del recuadro de subida según el anuncio abierto
function adPintarSubida() {
    const mini = document.getElementById('adSubirMini');
    if (!mini) return;
    const subiendo = adSubiendo.has(adsLista[adSelIdx]?.id);
    const link = document.getElementById('adImagen').value.trim();
    mini.classList.toggle('hidden', !link);
    if (link && mini.getAttribute('src') !== link) mini.src = link;
    document.getElementById('adSubirTxt').textContent = subiendo ? 'Subiendo…' : (link ? 'Cambiar imagen' : 'Subir imagen');
    document.getElementById('adSubirEstado').textContent = subiendo ? 'Subiendo la imagen, esperá un momento.' : 'Lo mejor es una imagen cuadrada (1080 × 1080).';
}

// ── Lista de anuncios (sin límite) ─────────────────────────
// Todo se guarda en un solo documento: config/publicidad -> { anuncios: [ ... ] }
let adsLista = [];       // anuncios en memoria (lo que se está editando)
let adSelIdx = -1;       // índice del anuncio abierto en el formulario
let adsDirty = false;    // hay cambios sin guardar
let adsCargado = false;

function adGenerarId() { return 'ad_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }

function adMarcarDirty(v = true) {
    adsDirty = v;
    document.getElementById('adSinGuardar')?.classList.toggle('hidden', !v);
}

// Pasa lo que hay en el formulario al anuncio seleccionado
function adLeerFormulario() {
    const a = adsLista[adSelIdx];
    if (!a) return;
    a.tag       = document.getElementById('adTag').value.trim();
    a.titulo    = document.getElementById('adTitulo').value.trim();
    a.subtitulo = document.getElementById('adSubtitulo').value.trim();
    a.imagen    = document.getElementById('adImagen').value.trim();
    a.color     = document.getElementById('adColor').value;
    a.botones   = leerBotonesAd();
    a.enNovedades     = document.getElementById('adEnNovedades').checked;
    a.enSugerencias   = document.getElementById('adEnSugerencias').checked;
    a.feedTexto       = document.getElementById('adFeedTexto').value;
    a.modalActivo     = document.getElementById('adModalActivo').checked;
    a.modalFrecuencia = document.getElementById('adModalFrecuencia').value;
    a.descripcion     = document.getElementById('adDescripcion').value.trim();
    a.vence           = document.getElementById('adVence').value || '';
}

// Pasa el anuncio seleccionado al formulario
function adEscribirFormulario() {
    const a = adsLista[adSelIdx];
    if (!a) { adVista('lista'); return; }
    document.getElementById('adTag').value       = a.tag       || '';
    document.getElementById('adTitulo').value    = a.titulo    || '';
    document.getElementById('adSubtitulo').value = a.subtitulo || '';
    document.getElementById('adImagen').value    = a.imagen    || '';
    document.getElementById('adColor').value     = /^#[0-9a-f]{6}$/i.test(a.color || '') ? a.color : '#2563eb';
    document.getElementById('adEnNovedades').checked = a.enNovedades !== false;   // los anuncios viejos siguen yendo a Novedades
    document.getElementById('adModalActivo').checked = !!a.modalActivo;
    document.getElementById('adEnSugerencias').checked = !!a.enSugerencias;
    document.getElementById('adFeedTexto').value = ['claro', 'oscuro', 'ninguno'].includes(a.feedTexto) ? a.feedTexto : 'claro';
    document.getElementById('adModalFrecuencia').value = ['una_vez', 'diaria', 'siempre'].includes(a.modalFrecuencia) ? a.modalFrecuencia : 'una_vez';
    document.getElementById('adDescripcion').value = a.descripcion || '';
    document.getElementById('adVence').value = /^\d{4}-\d{2}-\d{2}$/.test(a.vence || '') ? a.vence : '';
    adToggleOpcionesModal();
    cargarBotonesAd(a.botones);
    aplicarToggleUI(!!a.activa);
    actualizarPreviewAd(false);
}

// 'lista' = todos los anuncios · 'editor' = crear o editar uno
function adVista(v) {
    if (v === 'lista') { adLeerFormulario(); adRenderLista(); }
    document.getElementById('adVistaLista').classList.toggle('hidden', v !== 'lista');
    document.getElementById('adEditor').classList.toggle('hidden', v !== 'editor');
    window.scrollTo(0, 0);
}

function adSeleccionar(i) {
    if (i !== adSelIdx) {
        adLeerFormulario();
        adSelIdx = i;
        adEscribirFormulario();
        adRenderLista();
        adVistaInicial();
    }
    adVista('editor');
}

function adNuevo() {
    adLeerFormulario();
    adsLista.push({ id: adGenerarId(), activa: true, tag: '', titulo: '', subtitulo: '', imagen: '', color: '#2563eb', botones: [],
        enNovedades: false, enSugerencias: false, feedTexto: 'ninguno', modalActivo: false, modalFrecuencia: 'una_vez', descripcion: '', vence: '', modalRev: Date.now() });
    adSelIdx = adsLista.length - 1;
    adEscribirFormulario();
    adVistaInicial();
    adMarcarDirty();
    adRenderLista();
    adVista('editor');
}

function adEliminar(i) {
    const a = adsLista[i];
    if (!a) return;
    showConfirm({
        titulo: 'Eliminar anuncio',
        mensaje: `¿Eliminar "${a.titulo || 'Sin título'}"? Se borra definitivamente cuando toques Guardar.`,
        tipo: 'danger',
        labelAceptar: 'Eliminar',
        onAceptar: () => {
            adLeerFormulario();
            adsLista.splice(i, 1);
            if (adsLista.length === 0) adSelIdx = -1;
            else if (adSelIdx === i) adSelIdx = Math.min(i, adsLista.length - 1);
            else if (adSelIdx > i) adSelIdx--;
            adEscribirFormulario();
            adMarcarDirty();
            adRenderLista();
        }
    });
}

function adMover(i, dir) {
    const j = i + dir;
    if (j < 0 || j >= adsLista.length) return;
    adLeerFormulario();
    [adsLista[i], adsLista[j]] = [adsLista[j], adsLista[i]];
    if (adSelIdx === i) adSelIdx = j; else if (adSelIdx === j) adSelIdx = i;
    adMarcarDirty();
    adRenderLista();
}

function adToggleDesdeLista(i) {
    const a = adsLista[i];
    if (!a) return;
    adLeerFormulario();
    a.activa = !a.activa;
    if (i === adSelIdx) aplicarToggleUI(a.activa);
    adMarcarDirty();
    adRenderLista();
}

// Dibuja la lista (con DOM, sin innerHTML, porque los títulos los escribe una persona)
function adRenderLista() {
    const cont = document.getElementById('adLista');
    if (!cont) return;
    cont.innerHTML = '';
    const total = adsLista.length;
    document.getElementById('adListaVacia')?.classList.toggle('hidden', total > 0);
    const c = document.getElementById('adListaContador');
    if (c) c.textContent = total ? `(${total})` : '';

    const nuevo = (tag, clase, texto) => {
        const el = document.createElement(tag);
        el.className = clase;
        if (texto !== undefined) el.textContent = texto;
        return el;
    };

    adsLista.forEach((a, i) => {
        const lugares = [a.enNovedades !== false ? 'Arriba' : null, a.enSugerencias ? 'Al final' : null, a.modalActivo ? 'Ventana al entrar' : null].filter(Boolean);
        const conFecha = /^\d{4}-\d{2}-\d{2}$/.test(a.vence || '');
        const fecha = conFecha ? `${a.vence.slice(8)}/${a.vence.slice(5, 7)}` : '';
        let estado = ['visible', 'Visible'];
        if (!a.activa) estado = ['pausado', 'Pausado'];
        else if (!adCompleto(a) || !lugares.length) estado = ['aviso', 'Falta completar'];
        else if (conFecha && fechaHoyLocal() > a.vence) estado = ['aviso', 'Terminado'];

        const fila = nuevo('div', 'ad-fila');
        const top = nuevo('div', 'ad-fila-top');
        const mini = nuevo('div', 'ad-mini');
        if (a.imagen) {
            const im = document.createElement('img');
            im.src = a.imagen; im.alt = ''; im.loading = 'lazy';
            im.onerror = () => im.remove();
            mini.appendChild(im);
        }
        const info = nuevo('div', 'ad-fila-info');
        info.append(
            nuevo('b', '', a.titulo || 'Anuncio sin título'),
            nuevo('small', '', lugares.length ? 'Se ve: ' + lugares.join(' · ') : 'Falta elegir dónde se ve'));
        if (fecha) info.appendChild(nuevo('small', '', 'Hasta el ' + fecha));
        top.append(mini, info, nuevo('span', 'ad-estado ' + estado[0], estado[1]));

        const acciones = nuevo('div', 'ad-fila-acc');
        const boton = (texto, fn, clase = '', desactivado = false, titulo = '') => {
            const b = nuevo('button', 'ad-btn-simple ' + clase, texto);
            b.type = 'button';
            b.disabled = desactivado;
            if (titulo) { b.title = titulo; b.setAttribute('aria-label', titulo); }
            b.addEventListener('click', fn);
            return b;
        };
        acciones.append(
            boton('Editar', () => adSeleccionar(i)),
            boton(a.activa ? 'Pausar' : 'Activar', () => adToggleDesdeLista(i)));
        if (total > 1) acciones.append(
            boton('↑', () => adMover(i, -1), '', i === 0, 'Mostrar antes'),
            boton('↓', () => adMover(i, 1), '', i === total - 1, 'Mostrar después'));
        acciones.appendChild(boton('Eliminar', () => adEliminar(i), 'ad-borrar'));

        fila.append(top, acciones);
        cont.appendChild(fila);
    });
}

// Convierte lo guardado en Firestore (formato nuevo o viejo) en una lista
function adLeerDocumento(d) {
    if (!d) return [];
    if (Array.isArray(d.anuncios)) return d.anuncios.map(a => ({ ...a, id: a.id || adGenerarId() }));
    if (d.titulo || d.imagen) { // formato viejo: un solo anuncio
        return [{ id: adGenerarId(), activa: !!d.activa, tag: d.tag || '', titulo: d.titulo || '', subtitulo: d.subtitulo || '',
                  imagen: d.imagen || '', color: d.color || '#2563eb', botones: d.botones || [] }];
    }
    return [];
}

// Carga la config de publicidad desde Firebase y llena la lista
async function cargarAd() {
    renderFormBotonesAd();
    // Si hay cambios sin guardar, no los pisamos al volver a esta pestaña
    if (adsCargado && adsDirty) { adRenderLista(); return; }
    mostrarOcupado('Cargando anuncios…');
    try {
        const docSnap = await db.collection('config').doc('publicidad').get();
        const d = docSnap.exists ? docSnap.data() : null;
        adsLista = adLeerDocumento(d);
        adSelIdx = adsLista.length ? 0 : -1;
        adsCargado = true;
        adMarcarDirty(false);
        adEscribirFormulario();
        adVista('lista');
    } catch (e) {
        console.error('Error cargando publicidad:', e);
        showToast('No se pudo cargar la configuración de publicidad.', 'error');
    } finally {
        ocultarOcupado();
    }
}

// El título solo puede faltar si el anuncio va únicamente a Sugerencias (la imagen ya trae el texto)
function adCompleto(a) {
    const soloSugerencias = a.enSugerencias && a.enNovedades === false && !a.modalActivo;
    return !!(a.imagen && (a.titulo || soloSugerencias));
}

// Guarda TODOS los anuncios en Firebase
async function guardarAd() {
    if (adSubiendo.size) { showToast('Esperá a que termine de subir la imagen.', 'warn'); return; }
    adLeerFormulario();

    // Validación: los anuncios activos necesitan título e imagen; los botones deben ser válidos
    for (let i = 0; i < adsLista.length; i++) {
        const a = adsLista[i];
        if (a.activa && !adCompleto(a)) {
            adSeleccionar(i);
            adTab(a.imagen && a.enSugerencias ? 'ubicacion' : 'contenido');
            showToast(!a.imagen
                ? `El anuncio ${i + 1} está activo pero le falta la imagen.`
                : a.enSugerencias
                    ? `Anuncio ${i + 1}: para publicar solo la imagen, dejá elegido solo “Al final del Inicio”. Si no, escribí un título.`
                    : `El anuncio ${i + 1} está activo pero le falta el título.`, 'warn');
            return;
        }
        if (a.activa && a.enNovedades === false && !a.modalActivo && !a.enSugerencias) {
            adSeleccionar(i);
            adTab('ubicacion');
            showToast(`El anuncio ${i + 1} está activo pero no se muestra en ningún lado. Elegí un lugar en el paso 1.`, 'warn');
            return;
        }
        if (a.modalActivo && !a.modalRev) a.modalRev = Date.now();
        const idxAnterior = adSelIdx;
        adSelIdx = i; // para que los avisos de botones se vean en el anuncio correcto
        const bots = validarBotonesAd((a.botones || []).map(b => ({ ...b })));
        if (bots === null) { adSelIdx = -1; adSeleccionar(i); document.querySelectorAll('.ad-boton').forEach(d => d.open = true); adTab('botones'); return; }
        adSelIdx = idxAnterior;
        a.botones = bots;
    }

    setBtnLoading('btnGuardarAd', 'btnGuardarAdText', 'btnGuardarAdSpinner', true, 'Guardar');
    try {
        const activos = adsLista.filter(a => a.activa && adCompleto(a));
        const primero = activos.find(a => a.titulo && a.enNovedades !== false);
        const payload = {
            anuncios: adsLista,
            // Compatibilidad: copia del primer anuncio activo en el formato viejo (para versiones de la app que aún no se actualizaron)
            activa:    !!primero,
            titulo:    primero?.titulo    || '',
            subtitulo: primero?.subtitulo || '',
            tag:       primero?.tag       || 'Promo activa',
            imagen:    primero?.imagen    || '',
            color:     primero?.color     || '',
            botones:   primero?.botones   || [],
            updatedAt: new Date().toISOString()
        };
        await db.collection('config').doc('publicidad').set(payload);
        adMarcarDirty(false);
        adEscribirFormulario();
        adRenderLista();
        showToast(`Guardado: ${activos.length} anuncio${activos.length !== 1 ? 's' : ''} activo${activos.length !== 1 ? 's' : ''} de ${adsLista.length}.`, 'success');
    } catch (e) {
        console.error('Error guardando publicidad:', e);
        showToast('Error al guardar. Revisá la consola.', 'error');
    } finally {
        setBtnLoading('btnGuardarAd', 'btnGuardarAdText', 'btnGuardarAdSpinner', false, 'Guardar');
    }
}

// Activa/desactiva el anuncio abierto (interruptor de arriba)
function toggleAdActivo() {
    const a = adsLista[adSelIdx];
    if (!a) return;
    a.activa = !a.activa;
    aplicarToggleUI(a.activa);
    adMarcarDirty();
    adRenderLista();
}

function aplicarToggleUI(activo) {
    const thumb = document.getElementById('adToggleThumb');
    const btn   = document.getElementById('adToggleBtn');
    const label = document.getElementById('adToggleLabel');
    if (activo) {
        thumb.style.transform    = 'translateX(20px)';
        thumb.style.background   = '#2563eb';
        btn.style.background     = 'rgba(37,99,235,0.25)';
        btn.style.borderColor    = 'rgba(37,99,235,0.4)';
        label.textContent        = 'Sí';
        label.className          = 'text-xs font-bold text-blue-400';
    } else {
        thumb.style.transform    = 'translateX(0)';
        thumb.style.background   = '#475569';
        btn.style.background     = '';
        btn.style.borderColor    = '';
        label.textContent        = 'Pausado';
        label.className          = 'text-xs font-bold text-slate-400';
    }
}

// Actualiza la preview en tiempo real mientras el admin escribe.
// editando=true (por defecto) significa que el cambio viene del usuario: se marca como "sin guardar".
function actualizarPreviewAd(editando = true) {
    const tag   = document.getElementById('adTag').value.trim()    || 'Promo activa';
    const titulo= document.getElementById('adTitulo').value.trim() || 'Tu título aparecerá acá';
    const sub   = document.getElementById('adSubtitulo').value.trim();
    const img   = document.getElementById('adImagen').value.trim();
    const color = document.getElementById('adColor').value || '#2563eb';

    document.getElementById('adPreviewTag').textContent    = tag;
    document.getElementById('adPreviewTitulo').textContent = titulo;

    // Color del anuncio: mismas variables que usa index.html (--ad-accent / --ad-on)
    const banner = document.getElementById('adPreviewWrap');
    if (/^#[0-9a-f]{6}$/i.test(color)) {
        banner.style.setProperty('--ad-accent', color);
        banner.style.setProperty('--ad-on', adTextoSobre(color));
    } else {
        banner.style.removeProperty('--ad-accent');
        banner.style.removeProperty('--ad-on');
    }

    // Botones: mismas clases que en la app del cliente
    const btns = document.getElementById('adPreviewBtns');
    btns.innerHTML = '';
    leerBotonesAd().slice(0, 2).forEach(b => {
        if (!b.texto) return;
        const el = document.createElement('span');
        el.textContent = b.texto;
        el.className = 'ad-btn ' + (b.estilo === 'secundario' ? 'ad-btn-sec' : 'ad-btn-pri');
        btns.appendChild(el);
    });

    // Subtítulo: si está vacío se oculta solo (igual que en la app)
    document.getElementById('adPreviewSub').textContent = sub;

    const previewImg  = document.getElementById('adPreviewImg');
    const placeholder = document.getElementById('adPreviewImgPlaceholder');
    if (img) {
        previewImg.src = img;
        previewImg.classList.remove('hidden');
        placeholder.classList.add('hidden');
        previewImg.onerror = () => {
            previewImg.classList.add('hidden');
            placeholder.classList.remove('hidden');
        };
    } else {
        previewImg.classList.add('hidden');
        placeholder.classList.remove('hidden');
    }

    actualizarPreviewModal();

    if (editando && adsLista[adSelIdx]) {
        adLeerFormulario();
        adMarcarDirty();
        // Refresca título/miniatura en la lista sin perder el foco del input
        clearTimeout(window._adListaTimer);
        window._adListaTimer = setTimeout(adRenderLista, 250);
    }
}

// Cambia la vista previa del anuncio entre modo oscuro y claro de la app
function adPreviewTema(t) {
    document.querySelectorAll('.mqb-prev').forEach(el => el.setAttribute('data-theme', t));
    document.querySelectorAll('[data-prev-tema]').forEach(b => b.classList.toggle('on', b.dataset.prevTema === t));
}

// ── Modal al ingresar: opciones y vista previa ─────────────
function adToggleOpcionesModal() {
    const on = document.getElementById('adModalActivo').checked;
    document.getElementById('adModalOpts').classList.toggle('hidden', !on);
}

function adCambioModal() {
    adToggleOpcionesModal();
    const a = adsLista[adSelIdx];
    if (a && document.getElementById('adModalActivo').checked && !a.modalRev) a.modalRev = Date.now();
    if (document.getElementById('adModalActivo').checked) adPrevVista('modal');
    actualizarPreviewAd();
}

// Hace que todos los clientes vuelvan a ver el modal (cambia la "revisión" que se guarda en cada celular)
function adReiniciarModal() {
    const a = adsLista[adSelIdx];
    if (!a) return;
    a.modalRev = Date.now();
    adMarcarDirty();
    showToast('Listo: al guardar, todos volverán a ver este modal.', 'success');
}

function adQuitarVence() {
    document.getElementById('adVence').value = '';
    actualizarPreviewAd();
}

// Vista previa del modal + estado de cada ubicación
function actualizarPreviewModal() {
    const card = document.getElementById('adModalPrevCard');
    if (!card) return;
    const val = id => (document.getElementById(id)?.value || '').trim();
    const color = document.getElementById('adColor').value || '#2563eb';
    if (/^#[0-9a-f]{6}$/i.test(color)) {
        card.style.setProperty('--ad-accent', color);
        card.style.setProperty('--ad-on', adTextoSobre(color));
    }
    document.getElementById('adModalPrevTag').textContent    = val('adTag') || 'Novedad';
    document.getElementById('adModalPrevTitulo').textContent = val('adTitulo') || 'Tu título aparecerá acá';
    document.getElementById('adModalPrevTexto').textContent  = val('adDescripcion') || val('adSubtitulo');

    const img = document.getElementById('adModalPrevImg');
    const ph  = document.getElementById('adModalPrevPh');
    const url = val('adImagen');
    if (url) {
        img.src = url;
        img.classList.remove('hidden');
        ph.classList.add('hidden');
        img.onerror = () => { img.classList.add('hidden'); ph.classList.remove('hidden'); };
    } else {
        img.classList.add('hidden');
        ph.classList.remove('hidden');
    }

    const btns = document.getElementById('adModalPrevBtns');
    btns.innerHTML = '';
    leerBotonesAd().slice(0, 2).forEach(b => {
        if (!b.texto) return;
        const el = document.createElement('span');
        el.textContent = b.texto;
        el.className = 'ad-btn ' + (b.estilo === 'secundario' ? 'ad-btn-sec' : 'ad-btn-pri');
        btns.appendChild(el);
    });

    const nov = document.getElementById('adEnNovedades').checked;
    const mod = document.getElementById('adModalActivo').checked;
    const frec = { una_vez: 'una sola vez', diaria: 'una vez por día', siempre: 'cada vez que abre la app' }[val('adModalFrecuencia')] || '';
    document.getElementById('adPreviewApp').style.opacity  = nov ? '' : '.4';
    document.getElementById('adPreviewApp2').style.opacity = mod ? '' : '.4';
    document.getElementById('adPrevNovEstado').textContent  = nov ? 'Así se ve en Novedades (Inicio)' : 'No se muestra en Novedades';
    document.getElementById('adPrevModalEstado').textContent = mod ? `Modal al ingresar · ${frec}` : 'Modal desactivado';

    const sug = document.getElementById('adEnSugerencias').checked;
    actualizarPreviewFeed(sug);
    adAjustarFormulario(nov, sug, mod);
}

// Muestra solo los campos y vistas previas que corresponden a los lugares elegidos
function adAjustarFormulario(nov, sug, mod) {
    const ver = (id, si) => document.getElementById(id)?.classList.toggle('hidden', !si);
    const sinTexto = document.getElementById('adFeedTexto').value === 'ninguno';
    const soloFeed = sug && !nov && !mod;
    ver('adCampoFeed', sug);
    ver('adCampoSub', nov || mod || (sug && !sinTexto));
    ver('adCampoModalTexto', mod);
    ver('adCampoEstilo', nov || mod);
    ver('adTituloOpc', soloFeed);

    const elegidos = { nov, feed: sug, modal: mod };
    document.querySelectorAll('[data-prev-vista]').forEach(b => b.classList.toggle('hidden', !elegidos[b.dataset.prevVista]));
    const actual = document.querySelector('[data-prev-vista].on')?.dataset.prevVista;
    adPrevVista(elegidos[actual] ? actual : (Object.keys(elegidos).find(k => elegidos[k]) || ''));
    ver('adPrevNada', !nov && !sug && !mod);
    adPintarSubida();
}

function adElegirLugar(input, vista) {
    if (input.checked) adPrevVista(vista);
    actualizarPreviewAd();
}

// ── Pestañas del editor y vista previa ─────────────────────
function adTab(n) {
    const paso = document.getElementById('adPaso-' + n);
    // Espera a que la pantalla ya esté visible
    requestAnimationFrame(() => paso?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
}

// Vista previa de la tarjeta grande de Sugerencias
function actualizarPreviewFeed(activo) {
    const val = id => (document.getElementById(id)?.value || '').trim();
    const tono = val('adTitulo') ? (val('adFeedTexto') || 'ninguno') : 'ninguno';
    const card = document.getElementById('adFeedPrev');
    card.className = 'feed-in feed-' + tono;
    document.getElementById('adFeedPrevTxt').classList.toggle('hidden', tono === 'ninguno');
    document.getElementById('adFeedPrevTitulo').textContent = val('adTitulo') || 'Tu título aparecerá acá';
    document.getElementById('adFeedPrevSub').textContent = val('adSubtitulo');
    const boton = leerBotonesAd().find(b => b.texto);
    document.getElementById('adFeedPrevLink').textContent = boton ? boton.texto + ' →' : '';
    const img = document.getElementById('adFeedPrevImg');
    const url = val('adImagen');
    img.classList.toggle('hidden', !url);
    img.onerror = () => img.classList.add('hidden');
    if (url) img.src = url;
    document.getElementById('adPreviewApp3').style.opacity = activo ? '' : '.4';
    document.getElementById('adPrevFeedEstado').textContent = activo ? 'Tarjeta al final del Inicio' : 'No se muestra en Sugerencias';
}

// 'nov' = carrusel de Novedades · 'modal' = ventana al ingresar · 'feed' = Sugerencias
function adPrevVista(v) {
    document.getElementById('adPrevWrapNov')?.classList.toggle('hidden', v !== 'nov');
    document.getElementById('adPrevWrapModal')?.classList.toggle('hidden', v !== 'modal');
    document.getElementById('adPrevWrapFeed')?.classList.toggle('hidden', v !== 'feed');
    document.querySelectorAll('[data-prev-vista]').forEach(b => b.classList.toggle('on', b.dataset.prevVista === v));
}

// Si el anuncio es solo de modal, arrancamos mostrando la vista previa del modal
function adVistaInicial() {
    const a = adsLista[adSelIdx];
    adPrevVista(a && a.enNovedades === false ? (a.enSugerencias ? 'feed' : (a.modalActivo ? 'modal' : 'nov')) : 'nov');
}
// ══════════ TICKET TÉRMICO (opcional) ══════════
function ofrecerTicket(cliente, mov, reimpresion = false) {
    document.getElementById('ticketAviso')?.remove();
    // Se copian los datos ahora: la pantalla puede cambiar de cliente después
    const datos = { nombre: cliente.nombre, saldo: cliente.puntos, mov: { ...mov }, hora: new Date(), reimpresion };

    const caja = document.createElement('div');
    caja.id = 'ticketAviso';
    caja.style.cssText = 'order:1;pointer-events:auto;width:min(360px,100%);padding:14px;border-radius:18px;background:#0f172a;color:#fff;border:1px solid #334155;box-shadow:0 16px 40px rgba(0,0,0,.5)';
    caja.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:14px;font-weight:700">
            ${reimpresion ? '¿Reimprimir ticket?' : '¿Imprimir ticket?'}
        </div>
        <div style="display:flex;gap:8px;margin-top:12px">
            <button type="button" data-no style="flex:1;padding:11px;border-radius:12px;background:#1e293b;font-weight:700">No</button>
            <button type="button" data-si style="flex:2;padding:11px;border-radius:12px;background:#2563eb;font-weight:700">Imprimir</button>
        </div>`;
    caja.querySelector('[data-no]').onclick = () => caja.remove();
    caja.querySelector('[data-si]').onclick = () => { imprimirTicket(datos); caja.remove(); };
    // Va en la misma columna que los avisos: se apilan en vez de taparse
    (document.getElementById('toast-container') || document.body).appendChild(caja);
}

function htmlTicket({ nombre, saldo, mov, hora, reimpresion }) {
    const anulacion = mov.descripcion.startsWith('Anulación:');
    const titulo = anulacion ? 'ANULACIÓN' : mov.puntos < 0 ? 'CANJE' : 'CARGA DE PUNTOS';
    const detalle = mov.descripcion.replace(/^((Anulación|Canje): )+/, '');
    const pts = n => Number(n).toLocaleString('es-AR') + ' pts';
    const fecha = reimpresion
        ? String(mov.fecha).replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$3/$2/$1')
        : hora.toLocaleDateString('es-AR') + ' ' + hora.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false });
    const fila = (a, b, bBold = false) => `<div class="f"><span>${a}</span><span style="${bBold ? 'font-weight:700' : ''}">${escPos(b)}</span></div>`;

    return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
        @page { margin: 0; }
        body { width: 72mm; margin: 0 auto; padding: 3mm 0 8mm; color: #000; font: 12px/1.45 monospace; }
        .c { text-align: center; }
        .brand { font-family: Arial, sans-serif; font-size: 16px; font-weight: 800; letter-spacing: .03em; margin-top: 6px; }
        .badge { display: inline-block; background: #000; color: #fff; font-family: Arial, sans-serif; font-size: 10px; font-weight: 800; letter-spacing: .12em; padding: 3px 10px; margin-top: 6px; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
        hr { border: 0; border-top: 1px dashed #000; margin: 8px 0; }
        .f { display: flex; justify-content: space-between; gap: 6px; }
        .f span:last-child { text-align: right; }
        .box { border: 1px solid #000; padding: 7px 9px; margin-top: 6px; }
        .pts { font-family: Arial, sans-serif; font-size: 19px; font-weight: 800; }
        .foot { font-family: Arial, sans-serif; font-size: 10px; font-weight: 700; margin-top: 6px; }
    </style></head><body>
        <div class="c">
            <img src="https://imagedelivery.net/ut8GNCA1obOu4JnXrJ_J9Q/e7b59903-06e0-48f8-1bb1-71bd6da8a800/public" alt="Logo" style="width:56px;height:56px;object-fit:contain;display:block;margin:0 auto;-webkit-print-color-adjust:exact;print-color-adjust:exact;">
            <div class="brand">MÁS QUE BURGERS</div>
            <div class="badge">${titulo}</div>
            ${reimpresion ? '<div style="font-size:10px;font-weight:700;margin-top:3px;">(REIMPRESIÓN)</div>' : ''}
        </div>
        <hr>
        ${fila('Fecha', fecha)}
        ${fila('Cliente', nombre)}
        ${fila('Operación', mov.idTx || '-', true)}
        <hr>
        <div style="font-family:Arial,sans-serif;font-size:13px;font-weight:700;">${escPos(detalle)}</div>
        <div class="box">
            <div class="f" style="align-items:baseline;"><span>PUNTOS</span><span class="pts">${mov.puntos > 0 ? '+' : ''}${pts(mov.puntos)}</span></div>
            <hr style="border-top-style:dotted;margin:5px 0;">
            ${fila(reimpresion ? 'Saldo en ese momento' : 'Saldo actual', pts(saldo), true)}
        </div>
        <div class="c" style="margin-top:12px;">
            <div style="font-family:Arial,sans-serif;font-size:12px;font-weight:700;">¡Gracias por tu visita!</div>
            <hr>
            <div style="font-size:9px;">Desarrollado por Hostara</div>
        </div>
    </body></html>`;
}

function imprimirTicket(datos) {
    const marco = document.createElement('iframe');
    marco.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
    document.body.appendChild(marco);
    const doc = marco.contentDocument;
    doc.open();
    doc.write(htmlTicket(datos));
    doc.close();
    // Se espera el logo (máx. 3 s) para que no salga el ticket sin él
    const logo = [...doc.images].map(img => img.complete ? null : new Promise(r => { img.onload = img.onerror = r; }));
    Promise.race([Promise.all(logo), new Promise(r => setTimeout(r, 3000))]).then(() => setTimeout(() => {
        marco.contentWindow.focus();
        marco.contentWindow.print();
        setTimeout(() => marco.remove(), 60000);
    }, 250));
}

// Vista previa de un movimiento anterior, con botón de imprimir
function verTicket(datos) {
    document.getElementById('ticketAviso')?.remove();

    const fondo = document.createElement('div');
    fondo.setAttribute('role', 'dialog');
    fondo.setAttribute('aria-modal', 'true');
    fondo.setAttribute('aria-label', 'Vista previa del ticket');
    fondo.style.cssText = 'position:fixed;inset:0;z-index:100050;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(2,6,23,.75)';
    fondo.innerHTML = `
        <div style="width:min(360px,100%);max-height:100%;display:flex;flex-direction:column;gap:12px;padding:14px;border-radius:20px;background:#0f172a;color:#fff;border:1px solid #334155">
            <div style="display:flex;justify-content:space-between;align-items:center">
                <b style="font-size:14px">Vista previa</b>
                <button type="button" data-x aria-label="Cerrar" style="width:36px;height:36px;flex-shrink:0;padding:0;display:flex;align-items:center;justify-content:center;border-radius:50%;background:#1e293b"><svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" style="display:block"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
            </div>
            <div style="overflow:auto;min-height:0;text-align:center">
                <div data-cargando role="status" style="height:360px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;font-size:12px;color:#94a3b8">
                    <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="#2563eb" stroke-width="3" stroke-linecap="round" aria-hidden="true">
                        <path d="M12 3a9 9 0 1 1-9 9"><animateTransform attributeName="transform" type="rotate" from="0 12 12" to="360 12 12" dur="0.8s" repeatCount="indefinite"/></path>
                    </svg>
                    Preparando ticket…
                </div>
                <iframe title="Ticket" style="display:block;margin:0 auto;width:80mm;max-width:100%;border:0;border-radius:6px;background:#fff;color-scheme:light;height:0;opacity:0;transition:opacity .25s ease"></iframe>
            </div>
            <div style="display:flex;gap:8px">
                <button type="button" data-si style="flex:1;padding:12px;border-radius:12px;background:#2563eb;font-weight:700">Imprimir</button>
            </div>
        </div>`;

    const marco = fondo.querySelector('iframe');
    // El alto se ajusta al contenido del ticket
    // El loader se ve al menos 400 ms para que no parpadee
    const abierto = Date.now();
    marco.onload = () => {
        if (!marco.srcdoc) return;      // carga vacía inicial del iframe
        setTimeout(() => {
            fondo.querySelector('[data-cargando]').remove();
            marco.style.height = marco.contentDocument.body.offsetHeight + 'px';
            marco.style.opacity = '1';
        }, Math.max(0, 400 - (Date.now() - abierto)));
    };

    const cerrar = () => { fondo.remove(); document.removeEventListener('keydown', tecla); };
    const tecla = e => { if (e.key === 'Escape') cerrar(); };
    document.addEventListener('keydown', tecla);
    fondo.onclick = e => { if (e.target === fondo) cerrar(); };
    fondo.querySelector('[data-x]').onclick = cerrar;
    fondo.querySelector('[data-si]').onclick = () => imprimirTicket(datos);

    document.body.appendChild(fondo);
    marco.srcdoc = htmlTicket(datos);
    fondo.querySelector('[data-x]').focus();
}
