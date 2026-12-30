// ── Auto-redirección si ya hay sesión activa en Firebase Auth ──
// El cargando tapa el formulario hasta saber si hay sesión (evita el parpadeo).
function ocultarCargando() {
    const loader = document.getElementById('authLoader');
    if (!loader) return;
    loader.classList.add('opacity-0', 'pointer-events-none');
    setTimeout(() => loader.remove(), 300);
}
setTimeout(ocultarCargando, 4000); // por si Firebase no responde

let ingresando = false; // durante un ingreso manual redirige loginAdmin()
firebase.auth().onAuthStateChanged((user) => {
    if (!user) { ocultarCargando(); return; }
    if (!ingresando) window.location.replace('admin.html');
});

// ── Sistema de Avisos Integrado (compatible con Banner o Dynamic Island) ──
let messageTimeout;

function showInlineMessage(message, type = 'error') {
    clearTimeout(messageTimeout);

    // Soporte para Opción 3 (Dynamic Island Pill)
    const islandPill = document.getElementById('islandPill');
    const islandDot = document.getElementById('islandDot');
    const islandText = document.getElementById('islandText');

    if (islandPill && islandDot && islandText) {
        islandPill.className = 'dynamic-pill inline-flex items-center gap-2 max-w-full px-4 py-1.5 rounded-2xl border text-[11px] font-semibold transition-all';
        if (type === 'error') {
            islandPill.classList.add('bg-rose-950/90', 'border-rose-500/40', 'text-rose-200');
            islandDot.className = 'w-2 h-2 rounded-full bg-rose-400 shrink-0';
        } else if (type === 'warn') {
            islandPill.classList.add('bg-amber-950/90', 'border-amber-500/40', 'text-amber-200');
            islandDot.className = 'w-2 h-2 rounded-full bg-amber-400 shrink-0';
        } else {
            islandPill.classList.add('bg-emerald-950/90', 'border-emerald-500/40', 'text-emerald-200');
            islandDot.className = 'w-2 h-2 rounded-full bg-emerald-400 shrink-0';
        }
        islandText.textContent = message;

        messageTimeout = setTimeout(() => {
            islandPill.className = 'dynamic-pill inline-flex items-center gap-2 max-w-full px-3.5 py-1.5 rounded-full bg-black/80 border border-white/15 text-[11px] font-semibold text-zinc-200 transition-all';
            islandDot.className = 'w-2 h-2 rounded-full bg-[#0A84FF] shrink-0';
            islandText.textContent = 'Más Que Burgers • Acceso Seguro';
        }, 4200);
        return;
    }

    // Soporte para Opción 1 y Opción 2 (Banner Inline)
    const msgDiv = document.getElementById('loginMessage');
    if (!msgDiv) return;

    msgDiv.classList.remove(
        'hidden',
        'bg-rose-500/12', 'border-rose-500/30', 'text-rose-300',
        'bg-amber-500/12', 'border-amber-500/30', 'text-amber-300',
        'bg-emerald-500/12', 'border-emerald-500/30', 'text-emerald-300'
    );

    if (type === 'error') {
        msgDiv.classList.add('bg-rose-500/12', 'border-rose-500/30', 'text-rose-300');
    } else if (type === 'warn') {
        msgDiv.classList.add('bg-amber-500/12', 'border-amber-500/30', 'text-amber-300');
    } else if (type === 'success') {
        msgDiv.classList.add('bg-emerald-500/12', 'border-emerald-500/30', 'text-emerald-300');
    }

    msgDiv.textContent = message;

    messageTimeout = setTimeout(() => {
        msgDiv.classList.add('hidden');
    }, 4200);
}

function clearInlineMessage() {
    const msgDiv = document.getElementById('loginMessage');
    if (msgDiv) msgDiv.classList.add('hidden');
}

// ── Feedback físico estilo macOS (Shake + Vibración en móvil) ──
function triggerErrorFeedback() {
    const card = document.getElementById('loginCard');
    if (card) {
        card.classList.remove('animate-shake');
        void card.offsetWidth;
        card.classList.add('animate-shake');
    }
    if (navigator.vibrate) {
        navigator.vibrate(50);
    }
}

// ── Estado de carga del botón y Visibilidad de Contraseña ──
function setBtnLoading(loading) {
    const btn = document.getElementById('btnLogin');
    const text = document.getElementById('btnLoginText');
    const spinner = document.getElementById('btnLoginSpinner');

    btn.disabled = loading;
    btn.classList.toggle('opacity-70', loading);
    btn.classList.toggle('cursor-not-allowed', loading);

    if (loading) {
        text.textContent = 'Verificando...';
        spinner.classList.remove('hidden');
    } else {
        text.textContent = 'Ingresar al sistema';
        spinner.classList.add('hidden');
    }
}

function togglePassword() {
    const input = document.getElementById('adminPass');
    const iconAbierto = document.getElementById('iconOjoAbierto');
    const iconCerrado = document.getElementById('iconOjoCerrado');

    if (input.type === 'password') {
        input.type = 'text';
        iconAbierto.classList.remove('hidden');
        iconCerrado.classList.add('hidden');
    } else {
        input.type = 'password';
        iconAbierto.classList.add('hidden');
        iconCerrado.classList.remove('hidden');
    }
}

// ── Inicio de Sesión con Firebase Auth ──
async function loginAdmin() {
    if (document.getElementById('btnLogin').disabled) return;

    const email = document.getElementById('adminEmail').value.trim();
    const pass = document.getElementById('adminPass').value.trim();

    if (!email || !pass) {
        triggerErrorFeedback();
        showInlineMessage('Por favor completá correo electrónico y contraseña.', 'warn');
        return;
    }

    setBtnLoading(true);
    ingresando = true;
    if (window.matchMedia('(pointer: coarse)').matches) {
        document.activeElement?.blur();
    }

    try {
        await firebase.auth().signInWithEmailAndPassword(email, pass);
        showInlineMessage('¡Acceso autorizado! Redirigiendo...', 'success');

        setTimeout(() => {
            window.location.href = 'admin.html';
        }, 800);
    } catch (error) {
        console.error('Error de login:', error);
        ingresando = false;
        setBtnLoading(false);
        triggerErrorFeedback();
        document.getElementById('adminPass').value = '';
        document.getElementById('adminPass').focus();

        if (
            error.code === 'auth/invalid-credential' ||
            error.code === 'auth/user-not-found' ||
            error.code === 'auth/wrong-password'
        ) {
            showInlineMessage('El usuario o la contraseña son incorrectos.', 'error');
        } else if (error.code === 'auth/invalid-email') {
            showInlineMessage('El formato del correo electrónico es inválido.', 'warn');
        } else if (error.code === 'auth/too-many-requests') {
            showInlineMessage('Demasiados intentos fallidos. Esperá unos minutos.', 'error');
        } else {
            showInlineMessage('Ocurrió un error al intentar iniciar sesión.', 'error');
        }
    }
}