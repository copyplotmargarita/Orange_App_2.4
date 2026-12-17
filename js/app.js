import { auth } from './services/firebase.js';
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.10.0/firebase-auth.js";
import { renderLogin } from './views/login.js?v=241';
import { renderRegister } from './views/register.js?v=241';
import { renderConfig } from './views/config.js?v=241';
import { renderDashboard } from './views/dashboard.js?v=241';
import { renderPurchases } from './views/purchases.js?v=241';
import { renderProducts } from './views/products.js?v=241';
import { renderInventory } from './views/inventory.js?v=241';
import { renderClients } from './views/clients.js?v=241';
import { renderSuppliers } from './views/suppliers.js?v=241';
import { renderSales } from './views/sales.js?v=241';
import { renderResetPassword } from './views/reset_password.js?v=241';
import { renderPublicRegister } from './views/public_register.js?v=241';

const routes = {
    '': renderLogin,
    '#entrar': renderLogin,
    '#register': renderRegister,
    '#config': renderConfig,
    '#dashboard': renderDashboard,
    '#purchases': renderPurchases,
    '#products': renderProducts,
    '#inventory': renderInventory,
    '#clients': renderClients,
    '#suppliers': renderSuppliers,
    '#sales': renderSales,
    '#public_register': renderPublicRegister
};

// Esperar una vez a que Firebase Auth restaure la sesión inicial antes de enrutar
let authInitialized = false;
const authReady = new Promise((resolve) => {
    const unsub = onAuthStateChanged(auth, (user) => {
        authInitialized = true;
        unsub();
        resolve(user);
    });
});

function clearStaleSession() {
    const savedTheme = localStorage.getItem('theme');
    localStorage.clear();
    if (savedTheme) localStorage.setItem('theme', savedTheme);
}

async function router() {
    try {
        if (!authInitialized) {
            await authReady;
        }

        const app = document.getElementById('app');
        if (!app) return;

        // INTERCEPTOR PARA RECUPERACIÓN DE CONTRASEÑA FIREBASE
        const urlParams = new URLSearchParams(window.location.search);
        const mode = urlParams.get('mode');
        if (mode === 'resetPassword') {
            app.innerHTML = '';
            const view = renderResetPassword(app);
            if (view && view !== app) {
                app.appendChild(view);
            }
            return;
        }

        let hash = window.location.hash || '#entrar';

        // Protección de rutas (Route Guards) verificando businessId Y usuario autenticado en Firebase
        const businessId = localStorage.getItem('businessId');
        const hasValidSession = Boolean(businessId && auth.currentUser);

        if (businessId && !auth.currentUser) {
            clearStaleSession();
        }

        if (hasValidSession) {
            if (hash === '#entrar' || hash === '') {
                window.location.hash = '#dashboard';
                return;
            }
        } else {
            if (hash !== '#entrar' && hash !== '#register' && hash !== '#registro' && !hash.startsWith('#public_register')) {
                window.location.hash = '#entrar';
                return;
            }
        }

        const mainContent = document.getElementById('mainContentArea');

        if (mainContent && hash !== '#entrar' && hash !== '#register' && hash !== '#registro' && hash !== '#dashboard' && !hash.startsWith('#public_register')) {
            const routeKey = hash.split('?')[0];
            const renderFunc = routes[routeKey];
            if (renderFunc) {
                const view = renderFunc(mainContent);
                if (view && view !== mainContent) {
                    mainContent.innerHTML = '';
                    mainContent.appendChild(view);
                }
            }
        } else {
            app.innerHTML = '';
            const routeKey = hash.split('?')[0] === '#registro' ? '#register' : hash.split('?')[0];
            const renderFunc = routes[routeKey] || renderLogin;
            const view = renderFunc(app);
            if (view && view !== app) {
                app.appendChild(view);
            } else if (!view && app.innerHTML === '') {
                console.error("View returned undefined and didn't modify container for hash:", hash);
            }
        }
    } catch (err) {
        console.error("Router error:", err);
        alert("Router error: " + err.message);
    }
}

window.addEventListener('hashchange', router);

if (document.readyState === 'loading') {
    window.addEventListener('DOMContentLoaded', router);
} else {
    router();
}

window.addEventListener('error', (e) => {
    console.error("Global error caught:", e.message);
});
