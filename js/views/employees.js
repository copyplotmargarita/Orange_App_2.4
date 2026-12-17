import { auth as mainAuth, db, firebaseConfig } from '../services/firebase.js';
import { toTitleCase, showNotification, showConfirmModal } from '../utils.js';
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.10.0/firebase-app.js";
import { getAuth, createUserWithEmailAndPassword, updateProfile, signOut, sendPasswordResetEmail } from "https://www.gstatic.com/firebasejs/10.10.0/firebase-auth.js";
import { collection, addDoc, getDocs, updateDoc, setDoc, doc, query, orderBy, serverTimestamp } from "https://www.gstatic.com/firebasejs/10.10.0/firebase-firestore.js";

const countryCodes = {
    'VE': '+58', 'CO': '+57', 'MX': '+52', 'US': '+1',
    'ES': '+34', 'AR': '+54', 'CL': '+56', 'PE': '+51'
};

function getSecondaryAuth() {
    const existing = getApps().find(a => a.name === 'EmployeeCreatorApp');
    const secondaryApp = existing || initializeApp(firebaseConfig, 'EmployeeCreatorApp');
    return getAuth(secondaryApp);
}

export function renderEmployees(container) {
    let allEmployees = [];
    let employees = [];
    let currentSearchQuery = '';

    async function loadEmployees() {
        container.innerHTML = '<div style="padding: 2rem; text-align: center;">Cargando empleados...</div>';
        const businessId = localStorage.getItem('businessId');
        if (!businessId) return;

        try {
            const q = query(collection(db, "businesses", businessId, "employees"), orderBy("createdAt", "desc"));
            const snapshot = await getDocs(q);

            allEmployees = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));
            employees = allEmployees.filter(e => e.status !== 'ELIMINADO');

            renderList();
        } catch (error) {
            console.error("Error cargando empleados:", error);
            container.innerHTML = '<div class="text-danger">Error al cargar los empleados.</div>';
        }
    }

    function renderGrid() {
        const listGrid = container.querySelector('#employeeGrid');
        if (!listGrid) return;

        const filteredEmployees = employees.filter(e =>
            (e.name || '').toLowerCase().includes(currentSearchQuery.toLowerCase()) ||
            (e.role || '').toLowerCase().includes(currentSearchQuery.toLowerCase()) ||
            (e.email || '').toLowerCase().includes(currentSearchQuery.toLowerCase()) ||
            (e.documentId || '').toLowerCase().includes(currentSearchQuery.toLowerCase())
        );

        let html = '';
        if (filteredEmployees.length === 0) {
            html = `<p class="text-muted" style="grid-column: 1 / -1;">No hay empleados registrados activos o no coinciden con la búsqueda.</p>`;
        } else {
            filteredEmployees.forEach(emp => {
                const statusColor = emp.status === 'ACTIVO' ? 'var(--success)' : (emp.status === 'INACTIVO' ? 'var(--danger)' : 'var(--warning)');
                html += `
                    <div class="card employee-card" data-id="${emp.id}" style="cursor: pointer; padding: 1rem; border-radius: 12px; border: 1px solid var(--border); background: var(--surface); transition: transform 0.2s; border-left: 4px solid var(--primary); position: relative;">
                        <button class="delete-employee-btn material-symbols-outlined hover:text-error transition-colors" data-id="${emp.id}" style="position: absolute; top: 0.5rem; right: 0.5rem; font-size: 1.25rem; background: none; border: none; cursor: pointer; z-index: 10; color: var(--text-muted);">delete</button>
                        <h3 style="font-size: 1rem; margin-bottom: 0.35rem; color: var(--primary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; padding-right: 1.5rem;">${emp.name}</h3>
                        <p style="font-size: 0.85rem; color: var(--text-muted); margin-bottom: 0.25rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">💼 ${emp.role || 'Administrador'}</p>
                        <p style="font-size: 0.8rem; color: var(--text-muted); margin-bottom: 0.35rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">📧 ${emp.email || 'Sin correo'}</p>
                        <p style="font-size: 0.85rem; color: ${statusColor}; font-weight: bold;">🏷️ ${emp.status}</p>
                    </div>
                `;
            });
        }
        listGrid.innerHTML = html;

        listGrid.querySelectorAll('.employee-card').forEach(card => {
            card.addEventListener('click', (e) => {
                if (e.target.closest('.delete-employee-btn')) {
                    e.stopPropagation();
                    return;
                }
                const emp = employees.find(x => x.id === card.dataset.id);
                if (emp) renderDetail(emp);
            });
        });

        listGrid.querySelectorAll('.delete-employee-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const id = btn.dataset.id;
                const emp = employees.find(x => x.id === id);
                showConfirmModal(
                    "Eliminar Empleado",
                    "¿Estás seguro de que deseas eliminar este empleado? El registro se marcará como ELIMINADO, perderá acceso al sistema y se conservará su historial.",
                    async () => {
                        try {
                            const businessId = localStorage.getItem('businessId');
                            const empRef = doc(db, "businesses", businessId, "employees", id);
                            await updateDoc(empRef, { status: 'ELIMINADO' });
                            if (emp?.authUid) {
                                await setDoc(doc(db, "user_accounts", emp.authUid), {
                                    businessId,
                                    employeeId: id,
                                    status: 'ELIMINADO',
                                    updatedAt: serverTimestamp()
                                }, { merge: true });
                            }
                            showNotification("Empleado eliminado exitosamente.");
                            await loadEmployees();
                        } catch (error) {
                            console.error(error);
                            showNotification("Error al eliminar el empleado.", "error");
                        }
                    },
                    "Eliminar",
                    "Cancelar",
                    "🗑️"
                );
            });
        });
    }

    function renderList() {
        const html = `
            <style>
            @media (max-width: 767px) {
                .employees-header-container {
                    flex-direction: column !important;
                    align-items: stretch !important;
                }
                .employees-header-row1 {
                    display: flex !important;
                    align-items: center !important;
                    width: 100% !important;
                    margin-bottom: 10px !important;
                }
                .employees-header-row2 {
                    display: flex !important;
                    width: 100% !important;
                    margin-left: 0 !important;
                    gap: 0.5rem !important;
                }
                .employees-header-row2 input {
                    flex: 1 !important;
                    width: 100% !important;
                }
                #addEmployeeBtn {
                    width: 42px !important;
                    min-width: unset !important;
                    padding: 0 !important;
                    background: transparent !important;
                    color: var(--primary) !important;
                    border: 1px solid var(--border) !important;
                }
                #addEmployeeBtn .desktop-text {
                    display: none !important;
                }
                #addEmployeeBtn .mobile-icon {
                    display: inline-block !important;
                }
            }
            </style>
            <div style="display: flex; align-items: center; gap: 1rem; margin-bottom: 1.5rem; flex-wrap: wrap; position: sticky; top: -1rem; background: var(--background); z-index: 50; margin-top: -1rem; padding-top: 1rem; padding-bottom: 1rem; border-bottom: 1px solid var(--border);" class="employees-header-container">
                <div class="employees-header-row1" style="display: flex; align-items: center; gap: 1rem;">
                    <button class="btn btn-outline" id="backToDashboardBtn" style="width: auto; padding: 0.5rem 1rem; height: 38px; font-size: 0.85rem; border-radius: var(--radius-full); white-space: nowrap; flex-shrink: 0;">← Volver</button>
                    <h2 style="color: var(--primary); font-size: 1.5rem; font-weight: 800; margin-bottom: 0; white-space: nowrap;">👤 Empleados</h2>
                </div>
                <div class="employees-header-row2" style="margin-left: auto; display: flex; gap: 1rem; align-items: center;">
                    <input type="text" id="searchEmployeeInput" class="form-control" placeholder="🔍 Buscar empleado..." style="width: 250px; max-width: 100%; border-radius: 10px; height: 42px;" value="${currentSearchQuery}">
                    <button class="btn btn-primary" id="addEmployeeBtn" style="width: auto; min-width: 180px; padding: 0 1rem; white-space: nowrap; flex-shrink: 0; height: 42px; font-weight: 700; border-radius: 12px; display: inline-flex; align-items: center; justify-content: center;">
                        <span class="desktop-text">+ Crear Empleado</span>
                        <span style="font-size: 1.5rem; display: none;" class="mobile-icon">➕</span>
                    </button>
                </div>
            </div>
            <div id="employeeGrid" style="display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 1rem;">
            </div>
        `;
        container.innerHTML = html;

        renderGrid();

        const searchInput = container.querySelector('#searchEmployeeInput');
        searchInput.addEventListener('input', (e) => {
            currentSearchQuery = e.target.value;
            renderGrid();
        });

        container.querySelector('#addEmployeeBtn').addEventListener('click', renderForm);

        const backBtn = container.querySelector('#backToDashboardBtn');
        if (backBtn) {
            backBtn.addEventListener('click', () => {
                const navHome = document.getElementById('navHome');
                if (navHome) navHome.click();
                else window.location.hash = '#dashboard';
            });
        }
    }

    function renderForm() {
        const html = `
            <div style="display: flex; align-items: center; gap: 1rem; margin-bottom: 1.5rem; position: sticky; top: -1rem; background: var(--background); z-index: 50; margin-top: -1rem; padding-top: 1rem; padding-bottom: 1rem; border-bottom: 1px solid var(--border);">
                <button class="btn btn-outline" id="cancelFormBtn" style="width: auto; padding: 0.5rem 1rem; height: 38px; font-size: 0.85rem; border-radius: var(--radius-full);">← Volver</button>
                <h2 style="color: var(--primary); font-size: 1.4rem; font-weight: 800; margin: 0;">Nuevo Empleado</h2>
            </div>

            <div class="card" style="max-width: 650px; margin: 0 auto; padding: 2rem; border-radius: 16px;">
                <div style="background: rgba(59, 130, 246, 0.08); border: 1px solid rgba(59, 130, 246, 0.25); padding: 0.9rem 1rem; border-radius: 10px; margin-bottom: 1.5rem; font-size: 0.85rem; color: var(--text-main);">
                    ℹ️ Todos los empleados creados tendrán <strong>acceso completo de Administrador</strong> e iniciarán sesión con su correo y contraseña.
                </div>

                <form id="employeeForm">
                    <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 1rem;">
                        <div class="form-group">
                            <label>Nombre Completo *</label>
                            <input type="text" id="empName" class="form-control" placeholder="Ej. María Pérez" required>
                        </div>

                        <div class="form-group">
                            <label>Cédula / Documento *</label>
                            <input type="text" id="empCedula" class="form-control" placeholder="Ej. V-12345678" required>
                        </div>

                        <div class="form-group">
                            <label>Cargo / Puesto</label>
                            <input type="text" id="empRole" class="form-control" value="Administrador" placeholder="Ej. Administrador, Cajero, Encargado" required>
                        </div>

                        <div class="form-group">
                            <label>Teléfono *</label>
                            <div style="display: flex; gap: 0.5rem;">
                                <select id="empPhoneCountry" class="form-control" style="width: 95px; flex-shrink: 0;">
                                    ${Object.entries(countryCodes).map(([k, v]) => `<option value="${v}">${k} ${v}</option>`).join('')}
                                </select>
                                <input type="tel" id="empPhone" class="form-control" placeholder="4141234567" required>
                            </div>
                        </div>

                        <div class="form-group">
                            <label>Correo Electrónico (Usuario de Acceso) *</label>
                            <input type="email" id="empEmail" class="form-control" placeholder="empleado@correo.com" required>
                        </div>

                        <div class="form-group">
                            <label>Contraseña Inicial (mín. 6 caracteres) *</label>
                            <div style="position: relative; display: flex; align-items: center;">
                                <input type="password" id="empPassword" class="form-control" minlength="6" placeholder="Mínimo 6 caracteres" required style="padding-right: 2.5rem;">
                                <button type="button" id="toggleEmpPass" style="position: absolute; right: 0.6rem; background: none; border: none; cursor: pointer; font-size: 1rem;">👁️</button>
                            </div>
                        </div>
                    </div>

                    <div style="display: flex; gap: 1rem; margin-top: 1.5rem; justify-content: flex-end;">
                        <button type="button" class="btn btn-outline" id="cancelFormBtnBottom" style="width: auto;">Cancelar</button>
                        <button type="submit" class="btn btn-primary" id="saveEmployeeBtn" style="width: auto; min-width: 180px;">Crear Empleado</button>
                    </div>
                </form>
            </div>
        `;
        container.innerHTML = html;

        const goBack = () => renderList();
        container.querySelector('#cancelFormBtn').addEventListener('click', goBack);
        container.querySelector('#cancelFormBtnBottom').addEventListener('click', goBack);

        const passInput = container.querySelector('#empPassword');
        const toggleBtn = container.querySelector('#toggleEmpPass');
        toggleBtn.addEventListener('click', () => {
            const isPass = passInput.type === 'password';
            passInput.type = isPass ? 'text' : 'password';
            toggleBtn.textContent = isPass ? '🙈' : '👁️';
        });

        container.querySelector('#employeeForm').addEventListener('submit', async (e) => {
            e.preventDefault();
            const businessId = localStorage.getItem('businessId');
            if (!businessId) return;

            const name = toTitleCase(container.querySelector('#empName').value.trim());
            const documentId = container.querySelector('#empCedula').value.trim().toUpperCase();
            const role = toTitleCase(container.querySelector('#empRole').value.trim()) || 'Administrador';
            const country = container.querySelector('#empPhoneCountry').value;
            const phoneNum = container.querySelector('#empPhone').value.trim();
            const email = container.querySelector('#empEmail').value.trim().toLowerCase();
            const password = container.querySelector('#empPassword').value;

            if (!email || !email.includes('@')) {
                showNotification("Ingresa un correo electrónico válido.", "error");
                return;
            }
            if (!password || password.length < 6) {
                showNotification("La contraseña debe tener al menos 6 caracteres.", "error");
                return;
            }

            const btn = container.querySelector('#saveEmployeeBtn');
            btn.disabled = true;
            btn.textContent = "Creando acceso...";

            const secondaryAuth = getSecondaryAuth();
            try {
                // Crear usuario en Firebase Auth sin cerrar la sesión del usuario actual
                const userCred = await createUserWithEmailAndPassword(secondaryAuth, email, password);
                const newUid = userCred.user.uid;
                await updateProfile(userCred.user, { displayName: name });
                await signOut(secondaryAuth);

                // Guardar ficha de empleado
                const empRef = await addDoc(collection(db, "businesses", businessId, "employees"), {
                    name,
                    documentId,
                    phone: `${country} ${phoneNum}`,
                    email,
                    authEmail: email,
                    authUid: newUid,
                    role,
                    status: 'ACTIVO',
                    createdAt: serverTimestamp()
                });

                // Vincular cuenta para autenticación unificada y reglas multi-dispositivo
                await setDoc(doc(db, "user_accounts", newUid), {
                    businessId,
                    employeeId: empRef.id,
                    email,
                    name,
                    role: 'admin',
                    status: 'ACTIVO',
                    createdAt: serverTimestamp(),
                    updatedAt: serverTimestamp()
                });

                showNotification(`Empleado "${name}" creado con acceso de Administrador.`, "success");
                await loadEmployees();
            } catch (error) {
                console.error("Error creando empleado:", error);
                try { await signOut(secondaryAuth); } catch (_) {}
                let msg = "Error al crear el empleado: " + (error.message || '');
                if (error.code === 'auth/email-already-in-use') {
                    msg = "Ese correo electrónico ya está registrado en el sistema.";
                } else if (error.code === 'auth/weak-password') {
                    msg = "La contraseña es muy débil (mínimo 6 caracteres).";
                } else if (error.code === 'auth/invalid-email') {
                    msg = "El formato del correo no es válido.";
                }
                showNotification(msg, "error");
                btn.disabled = false;
                btn.textContent = "Crear Empleado";
            }
        });
    }

    function renderDetail(emp) {
        const isActive = emp.status === 'ACTIVO';
        const html = `
            <div style="display: flex; align-items: center; gap: 1rem; margin-bottom: 1.5rem; position: sticky; top: -1rem; background: var(--background); z-index: 50; margin-top: -1rem; padding-top: 1rem; padding-bottom: 1rem; border-bottom: 1px solid var(--border);">
                <button class="btn btn-outline" id="backToListBtn" style="width: auto; padding: 0.5rem 1rem; height: 38px; font-size: 0.85rem; border-radius: var(--radius-full);">← Volver</button>
                <h2 style="color: var(--primary); font-size: 1.4rem; font-weight: 800; margin: 0;">Detalle del Empleado</h2>
            </div>

            <div class="card" style="max-width: 650px; margin: 0 auto; padding: 2rem; border-radius: 16px;">
                <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 1rem; margin-bottom: 1.5rem; padding-bottom: 1rem; border-bottom: 1px solid var(--border);">
                    <div>
                        <h3 style="margin: 0; font-size: 1.35rem; color: var(--text-main);">${emp.name}</h3>
                        <p class="text-muted" style="margin: 0.25rem 0 0; font-size: 0.9rem;">🪪 ${emp.documentId || 'Sin documento'} &nbsp;|&nbsp; 📧 ${emp.email || 'Sin correo'}</p>
                    </div>
                    <span id="statusBadge" style="padding: 0.35rem 0.9rem; border-radius: 999px; font-weight: 700; font-size: 0.8rem; background: ${isActive ? 'rgba(34, 197, 94, 0.15)' : 'rgba(239, 68, 68, 0.15)'}; color: ${isActive ? 'var(--success)' : 'var(--danger)'};">
                        ${emp.status}
                    </span>
                </div>

                <div style="background: rgba(59, 130, 246, 0.08); border: 1px solid rgba(59, 130, 246, 0.2); padding: 0.85rem 1rem; border-radius: 10px; margin-bottom: 1.5rem; font-size: 0.85rem;">
                    🔐 Este usuario inicia sesión con <strong>correo y contraseña</strong> y posee permisos completos de <strong>Administrador</strong> mientras su estado sea <strong>ACTIVO</strong>.
                </div>

                <form id="editEmployeeForm">
                    <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 1rem; margin-bottom: 1.25rem;">
                        <div class="form-group">
                            <label>Nombre Completo</label>
                            <input type="text" id="editEmpName" class="form-control" value="${emp.name || ''}" required>
                        </div>
                        <div class="form-group">
                            <label>Cargo / Puesto</label>
                            <input type="text" id="editEmpRole" class="form-control" value="${emp.role || 'Administrador'}" required>
                        </div>
                        <div class="form-group">
                            <label>Teléfono</label>
                            <input type="text" id="editEmpPhone" class="form-control" value="${emp.phone || ''}">
                        </div>
                        <div class="form-group">
                            <label>Estado de Acceso</label>
                            <select id="editEmpStatus" class="form-control">
                                <option value="ACTIVO" ${emp.status === 'ACTIVO' ? 'selected' : ''}>🟢 ACTIVO</option>
                                <option value="INACTIVO" ${emp.status === 'INACTIVO' ? 'selected' : ''}>🔴 INACTIVO</option>
                            </select>
                        </div>
                    </div>

                    <div style="display: flex; flex-wrap: wrap; gap: 0.75rem; justify-content: space-between; align-items: center; padding-top: 1rem; border-top: 1px solid var(--border);">
                        <button type="button" id="sendResetPassBtn" class="btn btn-outline" style="width: auto;" ${!emp.email ? 'disabled' : ''}>
                            📧 Enviar Correo de Contraseña
                        </button>
                        <button type="submit" id="updateEmployeeBtn" class="btn btn-primary" style="width: auto; min-width: 160px;">
                            Guardar Cambios
                        </button>
                    </div>
                </form>
            </div>
        `;
        container.innerHTML = html;

        container.querySelector('#backToListBtn').addEventListener('click', renderList);

        container.querySelector('#sendResetPassBtn').addEventListener('click', async () => {
            if (!emp.email) return;
            const btn = container.querySelector('#sendResetPassBtn');
            btn.disabled = true;
            btn.textContent = "Enviando...";
            try {
                await sendPasswordResetEmail(mainAuth, emp.email.trim().toLowerCase());
                showNotification(`Correo de restablecimiento enviado a ${emp.email}`, "success");
            } catch (err) {
                console.error(err);
                showNotification("Error enviando correo: " + (err.message || ''), "error");
            } finally {
                btn.disabled = false;
                btn.textContent = "📧 Enviar Correo de Contraseña";
            }
        });

        container.querySelector('#editEmployeeForm').addEventListener('submit', async (e) => {
            e.preventDefault();
            const businessId = localStorage.getItem('businessId');
            if (!businessId) return;

            const newName = toTitleCase(container.querySelector('#editEmpName').value.trim());
            const newRole = toTitleCase(container.querySelector('#editEmpRole').value.trim()) || 'Administrador';
            const newPhone = container.querySelector('#editEmpPhone').value.trim();
            const newStatus = container.querySelector('#editEmpStatus').value;

            const btn = container.querySelector('#updateEmployeeBtn');
            btn.disabled = true;
            btn.textContent = "Guardando...";

            try {
                await updateDoc(doc(db, "businesses", businessId, "employees", emp.id), {
                    name: newName,
                    role: newRole,
                    phone: newPhone,
                    status: newStatus
                });

                if (emp.authUid) {
                    await setDoc(doc(db, "user_accounts", emp.authUid), {
                        businessId,
                        employeeId: emp.id,
                        email: (emp.email || '').trim().toLowerCase(),
                        name: newName,
                        role: 'admin',
                        status: newStatus,
                        updatedAt: serverTimestamp()
                    }, { merge: true });
                }

                showNotification("Empleado actualizado correctamente.", "success");
                await loadEmployees();
            } catch (err) {
                console.error("Error actualizando empleado:", err);
                showNotification("Error al guardar cambios.", "error");
                btn.disabled = false;
                btn.textContent = "Guardar Cambios";
            }
        });
    }

    loadEmployees();
}
