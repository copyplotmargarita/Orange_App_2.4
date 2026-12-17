import { navigate, showNotification } from '../utils.js';
import { auth, db } from '../services/firebase.js';
import { signInWithEmailAndPassword, sendPasswordResetEmail, signOut } from "https://www.gstatic.com/firebasejs/10.10.0/firebase-auth.js";
import { doc, getDoc, getDocs, collectionGroup, query, where, setDoc, serverTimestamp } from "https://www.gstatic.com/firebasejs/10.10.0/firebase-firestore.js";

export function renderLogin() {
    const container = document.createElement('div');
    container.className = 'auth-container';
    container.style.cssText = 'min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 1.5rem; background: var(--background);';

    container.innerHTML = `
        <div class="card auth-card" style="width: 100%; max-width: 420px; padding: 2.25rem; border-radius: 1.25rem; box-shadow: var(--shadow-lg);">
            <div style="text-align: center; margin-bottom: 1.75rem;">
                <div style="width: 58px; height: 58px; margin: 0 auto 0.85rem; border-radius: 16px; background: linear-gradient(135deg, #f97316, #ea580c); display: flex; align-items: center; justify-content: center; font-size: 1.9rem; box-shadow: 0 8px 20px rgba(249, 115, 22, 0.25);">🍊</div>
                <h2 style="font-size: 1.6rem; font-weight: 800; color: var(--text-main); margin-bottom: 0.35rem;">Iniciar Sesión</h2>
                <p class="text-muted" style="font-size: 0.9rem;">Ingresa tu correo y contraseña para continuar</p>
            </div>

            <form id="loginForm">
                <div class="form-group" style="margin-bottom: 1.1rem;">
                    <label for="loginEmail" style="font-weight: 600; font-size: 0.85rem;">Correo Electrónico</label>
                    <input type="email" id="loginEmail" class="form-control" placeholder="ejemplo@correo.com" required autocomplete="email" style="height: 46px;">
                </div>

                <div class="form-group" style="margin-bottom: 0.65rem;">
                    <label for="loginPassword" style="font-weight: 600; font-size: 0.85rem;">Contraseña</label>
                    <div style="position: relative; display: flex; align-items: center;">
                        <input type="password" id="loginPassword" class="form-control" placeholder="••••••••" required autocomplete="current-password" style="height: 46px; padding-right: 2.75rem;">
                        <button type="button" id="togglePasswordBtn" title="Mostrar/Ocultar contraseña" style="position: absolute; right: 0.75rem; background: none; border: none; color: var(--text-muted); cursor: pointer; font-size: 1.1rem; padding: 0.25rem;">👁️</button>
                    </div>
                </div>

                <div style="text-align: right; margin-bottom: 1.5rem;">
                    <button type="button" id="forgotPasswordBtn" style="background: none; border: none; color: var(--primary); font-size: 0.85rem; font-weight: 600; cursor: pointer; padding: 0;">¿Olvidaste tu contraseña?</button>
                </div>

                <button type="submit" id="loginSubmitBtn" class="btn btn-primary" style="width: 100%; height: 48px; font-size: 1rem; font-weight: 700; border-radius: 12px;">
                    Ingresar
                </button>
            </form>

            <div style="text-align: center; margin-top: 1.5rem; padding-top: 1.25rem; border-top: 1px solid var(--border); font-size: 0.9rem;">
                <span class="text-muted">¿No tienes un negocio registrado?</span>
                <a href="#registro" style="color: var(--primary); font-weight: 700; text-decoration: none; margin-left: 0.25rem;">Regístrate aquí</a>
            </div>
        </div>
    `;

    const form = container.querySelector('#loginForm');
    const emailInput = container.querySelector('#loginEmail');
    const passwordInput = container.querySelector('#loginPassword');
    const togglePasswordBtn = container.querySelector('#togglePasswordBtn');
    const submitBtn = container.querySelector('#loginSubmitBtn');
    const forgotBtn = container.querySelector('#forgotPasswordBtn');

    togglePasswordBtn.addEventListener('click', () => {
        const isPass = passwordInput.type === 'password';
        passwordInput.type = isPass ? 'text' : 'password';
        togglePasswordBtn.textContent = isPass ? '🙈' : '👁️';
    });

    function clearLegacySessionKeys() {
        const keysToRemove = [
            'activeTurnId', 'shiftStartTime', 'fondoBs', 'fondoUSD',
            'storeId', 'storeName', 'userModules', 'userPermissions',
            'activeDeviceId', 'employeeId', 'employeeName'
        ];
        keysToRemove.forEach(k => localStorage.removeItem(k));
    }

    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const email = emailInput.value.trim().toLowerCase();
        const password = passwordInput.value;

        if (!email || !password) {
            showNotification("Completa correo y contraseña.", "error");
            return;
        }

        submitBtn.disabled = true;
        const originalText = submitBtn.textContent;
        submitBtn.textContent = "Verificando...";

        try {
            const cred = await signInWithEmailAndPassword(auth, email, password);
            const user = cred.user;
            const uid = user.uid;
            const normalizedEmail = (user.email || email).trim().toLowerCase();

            let businessId = null;
            let businessName = 'Mi Negocio';
            let isOwner = false;
            let employeeId = null;
            let employeeName = user.displayName || normalizedEmail;

            // 1. Verificar si es propietario directo (businesses/{uid})
            const ownerSnap = await getDoc(doc(db, "businesses", uid));
            if (ownerSnap.exists()) {
                const bData = ownerSnap.data();
                businessId = uid;
                businessName = bData.name || 'Mi Negocio';
                isOwner = true;
                employeeName = bData.ownerName || bData.name || 'Administrador';
            } else {
                // 2. Verificar mapeo directo user_accounts/{uid}
                const accountSnap = await getDoc(doc(db, "user_accounts", uid));
                if (accountSnap.exists()) {
                    const acc = accountSnap.data();
                    if (acc.status && acc.status !== 'ACTIVO') {
                        await signOut(auth);
                        throw new Error("Tu cuenta está inactiva o eliminada. Contacta al administrador.");
                    }
                    businessId = acc.businessId;
                    employeeId = acc.employeeId || null;
                    employeeName = acc.name || employeeName;

                    if (businessId && employeeId) {
                        const empSnap = await getDoc(doc(db, "businesses", businessId, "employees", employeeId));
                        if (empSnap.exists()) {
                            const empData = empSnap.data();
                            if (empData.status !== 'ACTIVO') {
                                await signOut(auth);
                                throw new Error("Tu usuario se encuentra INACTIVO. Contacta al administrador.");
                            }
                            employeeName = empData.name || employeeName;
                        }
                    }
                } else {
                    // 3. Respaldo por Custom Claims o búsqueda de empleado por email
                    const tokenResult = await user.getIdTokenResult();
                    if (tokenResult.claims?.businessId) {
                        businessId = tokenResult.claims.businessId;
                        employeeId = tokenResult.claims.employeeId || null;
                        if (employeeId) {
                            const empSnap = await getDoc(doc(db, "businesses", businessId, "employees", employeeId));
                            if (empSnap.exists()) {
                                const empData = empSnap.data();
                                if (empData.status !== 'ACTIVO') {
                                    await signOut(auth);
                                    throw new Error("Tu usuario se encuentra INACTIVO. Contacta al administrador.");
                                }
                                employeeName = empData.name || employeeName;
                            }
                        }
                        // Autorreparar user_accounts/{uid}
                        await setDoc(doc(db, "user_accounts", uid), {
                            businessId,
                            employeeId: employeeId || '',
                            email: normalizedEmail,
                            name: employeeName,
                            role: 'admin',
                            status: 'ACTIVO',
                            updatedAt: serverTimestamp()
                        }, { merge: true });
                    } else {
                        const empQuery = query(
                            collectionGroup(db, "employees"),
                            where("email", "==", normalizedEmail),
                            where("status", "==", "ACTIVO")
                        );
                        const empSnaps = await getDocs(empQuery);
                        if (!empSnaps.empty) {
                            const foundDoc = empSnaps.docs[0];
                            const empData = foundDoc.data();
                            businessId = foundDoc.ref.parent.parent.id;
                            employeeId = foundDoc.id;
                            employeeName = empData.name || employeeName;
                        }
                    }
                }

                if (businessId) {
                    const bSnap = await getDoc(doc(db, "businesses", businessId));
                    if (bSnap.exists()) {
                        businessName = bSnap.data().name || businessName;
                    }
                }
            }

            if (!businessId) {
                await signOut(auth);
                throw new Error("No se encontró un negocio activo vinculado a este correo.");
            }

            // Guardar sesión unificada con permisos completos de administrador y multi-dispositivo
            clearLegacySessionKeys();
            localStorage.setItem('businessId', businessId);
            localStorage.setItem('businessName', businessName);
            localStorage.setItem('userRole', 'admin');
            localStorage.setItem('isOwner', isOwner ? 'true' : 'false');
            localStorage.setItem('userEmail', normalizedEmail);
            localStorage.setItem('employeeName', employeeName);
            localStorage.setItem(`userName_${normalizedEmail}`, employeeName);
            if (employeeId) localStorage.setItem('employeeId', employeeId);
            localStorage.setItem('storeId', 'general');
            localStorage.setItem('storeName', 'Almacén General');

            showNotification(`¡Bienvenido, ${employeeName}!`, "success");
            navigate('#dashboard');
        } catch (error) {
            console.error("Error de login:", error);
            let msg = error.message || "Error al iniciar sesión.";
            if (error.code === 'auth/invalid-credential' || error.code === 'auth/wrong-password' || error.code === 'auth/user-not-found') {
                msg = "Correo o contraseña incorrectos.";
            } else if (error.code === 'auth/too-many-requests') {
                msg = "Demasiados intentos fallidos. Espera unos minutos o restablece tu contraseña.";
            } else if (error.code === 'auth/invalid-email') {
                msg = "El formato del correo electrónico no es válido.";
            }
            showNotification(msg, "error");
            submitBtn.disabled = false;
            submitBtn.textContent = originalText;
        }
    });

    // Modal de recuperación de contraseña
    forgotBtn.addEventListener('click', () => {
        const modal = document.createElement('div');
        modal.style.cssText = 'position: fixed; inset: 0; background: rgba(15, 23, 42, 0.8); backdrop-filter: blur(4px); z-index: 2000; display: flex; align-items: center; justify-content: center; padding: 1rem;';

        modal.innerHTML = `
            <div class="card" style="width: 100%; max-width: 400px; padding: 1.75rem; border-radius: 1rem;">
                <h3 style="margin-bottom: 0.5rem; font-size: 1.2rem; color: var(--text-main);">Recuperar Contraseña</h3>
                <p class="text-muted" style="font-size: 0.85rem; margin-bottom: 1.25rem; line-height: 1.4;">
                    Ingresa tu correo electrónico y te enviaremos un enlace para crear o cambiar tu contraseña.
                </p>
                <div class="form-group" style="margin-bottom: 1.25rem;">
                    <label for="resetEmailInput" style="font-size: 0.85rem; font-weight: 600;">Correo Electrónico</label>
                    <input type="email" id="resetEmailInput" class="form-control" placeholder="tu@correo.com" value="${emailInput.value.trim()}" required>
                </div>
                <div style="display: flex; gap: 0.75rem; justify-content: flex-end;">
                    <button type="button" id="cancelResetBtn" class="btn btn-outline" style="width: auto;">Cancelar</button>
                    <button type="button" id="sendResetBtn" class="btn btn-primary" style="width: auto;">Enviar Enlace</button>
                </div>
            </div>
        `;

        document.body.appendChild(modal);

        modal.querySelector('#cancelResetBtn').addEventListener('click', () => modal.remove());
        modal.querySelector('#sendResetBtn').addEventListener('click', async () => {
            const resetEmail = modal.querySelector('#resetEmailInput').value.trim().toLowerCase();
            if (!resetEmail || !resetEmail.includes('@')) {
                showNotification("Ingresa un correo electrónico válido.", "error");
                return;
            }
            const btn = modal.querySelector('#sendResetBtn');
            btn.disabled = true;
            btn.textContent = "Enviando...";
            try {
                await sendPasswordResetEmail(auth, resetEmail);
                showNotification("Correo enviado. Revisa tu bandeja de entrada o spam.", "success");
                modal.remove();
            } catch (err) {
                console.error("Error enviando recuperación:", err);
                let errMsg = "No se pudo enviar el correo de recuperación.";
                if (err.code === 'auth/user-not-found') {
                    errMsg = "No existe una cuenta registrada con ese correo.";
                } else if (err.code === 'auth/invalid-email') {
                    errMsg = "Correo electrónico inválido.";
                }
                showNotification(errMsg, "error");
                btn.disabled = false;
                btn.textContent = "Enviar Enlace";
            }
        });
    });

    return container;
}
