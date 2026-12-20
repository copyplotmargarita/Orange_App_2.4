import { auth, db } from '../services/firebase.js';
import { toTitleCase, showNotification, formatDateToDDMMYYYY, showConfirmModal } from '../utils.js';
import { doc, setDoc, getDocs, getDoc, updateDoc, collection, query, orderBy, where, addDoc, serverTimestamp, runTransaction, deleteDoc, onSnapshot } from "https://www.gstatic.com/firebasejs/10.10.0/firebase-firestore.js";
import { renderClients } from './clients.js';
import { showPaymentModal as showReceivablePaymentModal, showMassPaymentModal as showReceivableMassPaymentModal, showCustomAlert } from './receivables.js';
import { updateWalletBalance } from '../services/wallet.js';

function shouldUseTodayBcvRate(sale) {
    if (!sale) return false;
    const docType = sale.settings?.type || (sale.status === 'presupuesto' ? 'presupuesto' : (sale.status === 'pedido' ? 'pedido' : 'venta'));
    const isBudget = docType === 'presupuesto';
    const isOrder = docType === 'pedido' || sale.isOrder === true;
    const isOpenReceivable = (sale.status === 'credito' || sale.status === 'abono') && parseFloat(sale.remainingUSD || 0) > 0.01;
    return (isOrder && sale.orderStatus !== 'Facturado') || isBudget || isOpenReceivable;
}

async function resolveDocumentBcvDisplay(sale) {
    const totalUSD = parseFloat(sale?.totalUSD || 0);
    const discountUSD = parseFloat(sale?.discountProntoPagoUSD || 0);
    const netUSD = Math.max(0, totalUSD - discountUSD);

    if (!shouldUseTodayBcvRate(sale)) {
        const historicalRate = parseFloat(sale?.bcvRate)
            || (totalUSD > 0 ? (parseFloat(sale?.totalBs || 0) / totalUSD) : 0)
            || parseFloat(localStorage.getItem('bcvRate'))
            || 1;
        return {
            rate: historicalRate,
            totalBs: parseFloat(sale?.totalBs || 0),
            netTotalBs: netUSD * historicalRate,
            missingTodayRate: false,
            todayStr: ''
        };
    }

    const todayStr = new Date().toLocaleDateString('sv-SE');
    let found = false;
    let resolvedRate = 0;

    try {
        const snap = await getDoc(doc(db, "global_bcv_history", todayStr));
        if (snap.exists()) {
            const parsedRate = parseFloat(snap.data()?.rate);
            if (!isNaN(parsedRate) && parsedRate > 0) {
                found = true;
                resolvedRate = parsedRate;
                localStorage.setItem('bcvRate', String(parsedRate));
                localStorage.setItem('bcvDate', todayStr);
            }
        }
    } catch (err) {
        console.warn("Error leyendo global_bcv_history:", err);
    }

    if (!found) {
        resolvedRate = parseFloat(localStorage.getItem('bcvRate'))
            || parseFloat(sale?.bcvRate)
            || (totalUSD > 0 ? (parseFloat(sale?.totalBs || 0) / totalUSD) : 0)
            || 1;
    }

    return {
        rate: resolvedRate,
        totalBs: totalUSD * resolvedRate,
        netTotalBs: netUSD * resolvedRate,
        missingTodayRate: !found,
        todayStr
    };
}

function showMissingTodayBcvModal(todayStr, fallbackRate, onOpenUpdate = null) {
    const existing = document.getElementById('missingTodayBcvModal');
    if (existing) existing.remove();

    const rateText = fallbackRate > 0
        ? ` Se mostrará usando la última tasa guardada (Bs. ${fallbackRate.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}).`
        : '';

    const modal = document.createElement('div');
    modal.id = 'missingTodayBcvModal';
    modal.style.cssText = 'position: fixed; inset: 0; background: rgba(0,0,0,0.78); backdrop-filter: blur(5px); z-index: 9999; display: flex; align-items: center; justify-content: center; padding: 1rem;';
    modal.innerHTML = `
        <div class="card" style="width: 100%; max-width: 420px; padding: 1.75rem; text-align: center; border-top: 4px solid #f59e0b; animation: modalIn 0.25s ease-out;">
            <div style="font-size: 2.75rem; margin-bottom: 0.75rem; line-height: 1;">⚠️</div>
            <h3 style="margin: 0 0 0.5rem 0; font-weight: 800; color: var(--text-main);">Tasa BCV de hoy sin registrar</h3>
            <p style="color: var(--text-muted); font-size: 0.9rem; line-height: 1.5; margin: 0 0 1.5rem 0;">
                No existe un registro de tasa BCV para hoy (${formatDateToDDMMYYYY(todayStr)}) en <b>Registros de Tasa BCV</b>.${rateText} Por favor actualiza la tasa del día.
            </p>
            <div style="display: flex; gap: 0.75rem;">
                <button type="button" id="continueFallbackBcvBtn" class="btn btn-outline" style="flex: 1;">Continuar</button>
                <button type="button" id="goUpdateTodayBcvBtn" class="btn btn-primary" style="flex: 1;">Actualizar Tasa</button>
            </div>
        </div>
    `;
    document.body.appendChild(modal);

    modal.querySelector('#continueFallbackBcvBtn').onclick = () => modal.remove();
    modal.querySelector('#goUpdateTodayBcvBtn').onclick = () => {
        modal.remove();
        if (onOpenUpdate) onOpenUpdate();
        const editBtn = document.getElementById('editBcvBtn');
        if (editBtn) editBtn.click();
    };
}

export function renderSales(container, preSelectedClient = null) {
    // State
    let products = [];
    let clients = [];
    let cart = [];
    let payments = [];
    const hash = window.location.hash;
    let currentView = 'cart';
    if (hash === '#sales/history') {
        currentView = 'history';
    }
    let currentMobileStep = 1;
    let activeMobileTab = 'products';
    let includeOldDebt = false;
    let currentPausedSaleId = null;
    let activePayCurrency = 'BS';
    let activePayMethod = '';
    let payAmountVal = '';
    let payRefVal = '';
    let lastActualRem = 0;

    // History and PopState Logic for Mobile Back Button
    if (window._salesPopStateListener) {
        window.removeEventListener('popstate', window._salesPopStateListener);
    }
    window._salesPopStateListener = (e) => {
        if (!document.getElementById('sales-container')) return;
        if (e.state && e.state.salesStep) {
            currentMobileStep = e.state.salesStep;
            render(); 
        } else {
            currentMobileStep = 1;
            render();
        }
    };
    window.addEventListener('popstate', window._salesPopStateListener);
    
    // Solo registrar el estado inicial si estamos montando de nuevo y no en un retroceso
    if (!history.state || !history.state.salesStep) {
        history.replaceState({ salesStep: currentMobileStep }, "", window.location.hash);
    }

    // Attempt to restore state if returning from client creation or history
    const savedState = sessionStorage.getItem('sales_temp_state');
    if (savedState) {
        const state = JSON.parse(savedState);
        cart = state.cart || [];
        payments = state.payments || [];
        
        // Only overwrite currentView if not forced by hash
        if (hash !== '#sales/history') {
            currentView = state.currentView || 'cart';
        }
        
        // Clear state once it's been restored
        sessionStorage.removeItem('sales_temp_state');
    }

    let bcvRate = parseFloat(localStorage.getItem('bcvRate')) || 1;
    const appConfig = JSON.parse(localStorage.getItem('appConfig') || '{}');
    const taxConfig = appConfig.tax || { enabled: false, name: 'Impuesto', rate: 0 };

    let settings = {
        type: 'venta',
        target: 'detal',
        priceType: 'precioDetal',
        status: 'contado'
    };

    const resetSettings = () => {
        settings = {
            type: 'venta',
            target: 'detal',
            priceType: 'precioDetal',
            status: 'contado'
        };
        // Update header dropdowns if they exist
        const typeSelect = container.querySelector('#saleType');
        const targetSelect = container.querySelector('#saleTarget');
        const priceSelect = container.querySelector('#priceType');
        const statusSelect = container.querySelector('#saleStatus');
        if (typeSelect) typeSelect.value = 'venta';
        if (targetSelect) targetSelect.value = 'detal';
        if (priceSelect) priceSelect.value = 'precioDetal';
        if (statusSelect) statusSelect.value = 'contado';
    };
    let convertingBudgetId = null;
    let historyFilter = 'todos'; // 'todos', 'ventas', 'presupuestos'
    const CLIENTE_GENERICO = {
        id: "GENERICO",
        fullName: "Cliente Genérico",
        docType: "V",
        docNumber: "00000000",
        phone: "",
        address: "S/N",
        isGeneric: true
    };
    let selectedClient = preSelectedClient || (settings.type === 'venta' ? CLIENTE_GENERICO : null);
    let clientDebt = 0;
    let searchProductTerm = '';
    let deliveryDate = '';
    
    let dailySales = [];
    let dailyPayments = [];
    let allPedidos = [];
    let hasPausedSales = false;
    let ordersSearchTerm = '';
    let toDeliverSearchTerm = '';
    let selectedOrderClientKey = null;
    const getPauseIconSvg = (size = 22) => `
        <svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="9.5" />
            <line x1="10" y1="8.2" x2="10" y2="15.8" stroke-width="2.2" />
            <line x1="14" y1="8.2" x2="14" y2="15.8" stroke-width="2.2" />
        </svg>
    `;
    const getRecoverIconSvg = (size = 22) => `
        <svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M3.8 12A8.2 8.2 0 1 1 6.2 17.8" />
            <polyline points="1.8 10 3.8 12.5 6.3 10.5" />
            <path d="M12 7.8v4.4l3 2" />
        </svg>
    `;
    const getToday = () => new Date().toLocaleDateString('sv-SE');
    let productionStartDate = getToday();
    let productionEndDate = getToday();

    const getPaymentUSD = (p) => {
        if (!p) return 0;
        if (p.currency === 'USD') return parseFloat(p.amount || 0);
        const rate = parseFloat(p.rate || p.bcvRate || bcvRate || 1);
        return parseFloat(p.amount || 0) / (rate || 1);
    };

    const escapeHtml = (str) => String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');

    const normalizeText = (str) => String(str || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .trim();

    const getProductionIconSvg = (size = 22) => `
        <svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="7.2" cy="5.2" r="2" />
            <path d="M3.5 13.5v-2.2a2.8 2.8 0 0 1 2.8-2.8h.8l2.6 2.8h1.5" />
            <rect x="11.5" y="7.5" width="4.2" height="4.2" rx="0.6" />
            <rect x="17.3" y="7.5" width="4.2" height="4.2" rx="0.6" />
            <rect x="2" y="14.5" width="20" height="5" rx="2.5" />
            <circle cx="5.2" cy="17" r="0.8" fill="currentColor" />
            <circle cx="9.7" cy="17" r="0.8" fill="currentColor" />
            <circle cx="14.3" cy="17" r="0.8" fill="currentColor" />
            <circle cx="18.8" cy="17" r="0.8" fill="currentColor" />
        </svg>
    `;

    const getToDeliverIconSvg = (size = 22) => `
        <svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M1.5 4.5h12.5v10.5H1.5z" />
            <path d="M14 8.5h4.2l3.8 3.2V15H14z" />
            <circle cx="5.5" cy="17.8" r="2.1" />
            <circle cx="17.8" cy="17.8" r="2.1" />
            <path d="M5 9.8l2 2 4-4" />
        </svg>
    `;

    const businessId = localStorage.getItem('businessId');
    const role = 'admin';
    const storeId = null;
    const userEmail = (localStorage.getItem('userEmail') || auth.currentUser?.email || '').trim().toLowerCase();
    const cachedName = userEmail ? localStorage.getItem(`userName_${userEmail}`) : null;
    const currentEmployeeName = localStorage.getItem('employeeName') || cachedName || 'Administrador';
    const storeName = 'Almacén General';

    const fmt = (n) => {
        const val = parseFloat(n || 0);
        return isNaN(val) ? '0,00' : val.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    };


    async function loadData() {
        container.innerHTML = '<div style="padding: 2rem; text-align: center;">Cargando catálogo y clientes...</div>';
        const businessId = localStorage.getItem('businessId');
        if (!businessId) {
            container.innerHTML = '<div class="text-danger">Error: No se encontró el ID del negocio. Por favor, reincie sesión.</div>';
            return;
        }
        
        try {
            const getStartOfDay = () => {
                const todayStart = new Date();
                todayStart.setHours(0, 0, 0, 0);
                return todayStart;
            };
            const shiftStart = getStartOfDay();

            // Arreglo de promesas para ejecutar en paralelo y ahorrar tiempo de carga
            const promises = [];

            // 0: Products
            promises.push(getDocs(collection(db, "businesses", businessId, "products")).then(snap => {
                const prods = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
                prods.sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
                return prods;
            }));

            // 1: Clients
            promises.push(getDocs(collection(db, "businesses", businessId, "clients")).then(snap => {
                const clis = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
                clis.sort((a, b) => String(a.fullName || '').localeCompare(String(b.fullName || '')));
                return clis;
            }));

            // 2: Daily Sales (filtradas por el día actual y usuario logueado)
            let qSales = query(collection(db, "businesses", businessId, "sales"), where("createdAt", ">=", shiftStart));
            promises.push(getDocs(qSales).then(snap => {
                let s = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
                return s.filter(sale => (sale.employeeEmail || '').trim().toLowerCase() === userEmail);
            }));

            // 3: Payments (filtrados por el día actual)
            let pq = query(collection(db, "businesses", businessId, "payments"), where("createdAt", ">=", shiftStart));
            promises.push(getDocs(pq).then(snap => snap.docs.map(doc => ({ id: doc.id, ...doc.data() }))));

            // 4: Pedidos (todos los pedidos con estado "Por Entregar", sin filtrar por fecha ni usuario)
            promises.push(loadPedidos());

            // Esperar que todas las peticiones terminen SIMULTANEAMENTE
            const [prodsRes, clisRes, allSales, allPayments, pedidosRes] = await Promise.all(promises);

            // Asignar variables globales
            products = prodsRes || [];
            clients = clisRes || [];
            allPedidos = pedidosRes || [];

            // Process Daily Sales (siempre filtradas por el usuario logueado)
            const fetchedSales = (allSales || []).filter(sale => {
                return (sale.employeeEmail || '').trim().toLowerCase() === userEmail;
            }).map(sale => {
                const salePayments = (allPayments || []).filter(p => p.saleId === sale.id);
                const methods = [...new Set(salePayments.map(p => {
                    let m = p.method || 'Efectivo';
                    if (m.includes('EFECTIVO')) return 'Efectivo';
                    if (m === 'PAGO_MOVIL') return 'Pago Móvil';
                    if (m === 'TRANSFERENCIA') return 'Transferencia';
                    if (m === 'PUNTO') return 'Punto';
                    return m.charAt(0).toUpperCase() + m.slice(1).toLowerCase();
                }))];
                let paymentMethodStr = methods.length === 0 ? '--' : (methods.length > 1 ? 'Múltiple' : methods[0]);
                if (sale.status === 'presupuesto') paymentMethodStr = '--';
                return { ...sale, paymentMethodStr };
            });

            // Preserve local unshifted sales not yet returned by getDocs
            const fetchedMap = new Map();
            fetchedSales.forEach(s => fetchedMap.set(s.id, s));
            dailySales.forEach(s => {
                if (!fetchedMap.has(s.id)) {
                    fetchedSales.push(s);
                }
            });

            dailyPayments = (allPayments || []).filter(p => (p.employeeEmail || '').trim().toLowerCase() === userEmail);
            dailySales = fetchedSales;
            dailySales.sort((a, b) => {
                const getTime = (s) => s.createdAt?.seconds || (s.createdAt?.getTime ? Math.floor(s.createdAt.getTime()/1000) : 0);
                return getTime(b) - getTime(a);
            });

            // Renderizar la vista principal
            if (window.openOrderRecovery) {
                delete window.openOrderRecovery;
                setTimeout(() => {
                    historyFilter = 'pedidos';
                    currentView = 'orders';
                    render();
                }, 100);
            } else {
                render();
            }

            // Listen for paused sales to toggle pulse animation
            const pausedQuery = query(collection(db, "businesses", businessId, "paused_sales"));
            onSnapshot(pausedQuery, (snap) => {
                hasPausedSales = !snap.empty;
                const btn = container.querySelector('#recoverSaleBtn');
                if (btn) {
                    if (hasPausedSales) {
                        btn.classList.add('pulse-recover-btn');
                    } else {
                        btn.classList.remove('pulse-recover-btn');
                    }
                }
            });

        } catch (error) {
            console.error("Error cargando datos:", error);
            container.innerHTML = `<div class="text-danger">Error al cargar los datos. Detalle: ${error.message}</div>`;
        }
    }

    // Cargar todos los pedidos activos (Por Entregar y Entregado, sin facturar) sin importar fecha ni usuario
    async function loadPedidos() {
        const currentBusinessId = localStorage.getItem('businessId');
        if (!currentBusinessId) return [];
        try {
            const qPed = query(
                collection(db, "businesses", currentBusinessId, "sales"),
                where("orderStatus", "in", ["Por Entregar", "Entregado"])
            );
            const snap = await getDocs(qPed);
            allPedidos = snap.docs
                .map(d => ({ id: d.id, ...d.data() }))
                .filter(p => p.orderStatus === 'Por Entregar' || p.orderStatus === 'Entregado');
            return allPedidos;
        } catch (e) {
            console.warn("Fallback al cargar pedidos:", e);
            try {
                const qFallback = query(
                    collection(db, "businesses", currentBusinessId, "sales"),
                    where("isOrder", "==", true)
                );
                const snap = await getDocs(qFallback);
                allPedidos = snap.docs
                    .map(d => ({ id: d.id, ...d.data() }))
                    .filter(p => p.orderStatus === 'Por Entregar' || p.orderStatus === 'Entregado' || (!p.orderStatus && p.status === 'pedido'));
                return allPedidos;
            } catch (err) {
                console.error("Error cargando pedidos:", err);
                return [];
            }
        }
    }

    async function fetchDailySales() {
        const businessId = localStorage.getItem('businessId');
        if (!businessId) return;
        const shiftStart = new Date();
        shiftStart.setHours(0, 0, 0, 0);
        try {
            const qSales = query(collection(db, "businesses", businessId, "sales"), where("createdAt", ">=", shiftStart));
            const pq = query(collection(db, "businesses", businessId, "payments"), where("createdAt", ">=", shiftStart));
            
            const [salesSnap, paymentsSnap] = await Promise.all([getDocs(qSales), getDocs(pq)]);
            
            const allSales = salesSnap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
            const allPayments = paymentsSnap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
            
            const freshSales = (allSales || []).filter(sale => {
                return (sale.employeeEmail || '').trim().toLowerCase() === userEmail;
            }).map(sale => {
                const salePayments = (allPayments || []).filter(p => p.saleId === sale.id);
                const methods = [...new Set(salePayments.map(p => {
                    let m = p.method || 'Efectivo';
                    if (m.includes('EFECTIVO')) return 'Efectivo';
                    if (m === 'PAGO_MOVIL') return 'Pago Móvil';
                    if (m === 'TRANSFERENCIA') return 'Transferencia';
                    if (m === 'PUNTO') return 'Punto';
                    return m.charAt(0).toUpperCase() + m.slice(1).toLowerCase();
                }))];
                let paymentMethodStr = methods.length === 0 ? '--' : (methods.length > 1 ? 'Múltiple' : methods[0]);
                if (sale.status === 'presupuesto') paymentMethodStr = '--';
                return { ...sale, paymentMethodStr };
            });

            const freshMap = new Map();
            freshSales.forEach(s => freshMap.set(s.id, s));
            dailySales.forEach(s => {
                if (!freshMap.has(s.id)) {
                    freshSales.push(s);
                }
            });

            dailyPayments = (allPayments || []).filter(p => (p.employeeEmail || '').trim().toLowerCase() === userEmail);
            dailySales = freshSales;
            dailySales.sort((a, b) => {
                const timeA = a.createdAt?.seconds || (a.createdAt?.getTime ? Math.floor(a.createdAt.getTime()/1000) : 0);
                const timeB = b.createdAt?.seconds || (b.createdAt?.getTime ? Math.floor(b.createdAt.getTime()/1000) : 0);
                return timeB - timeA;
            });
        } catch (e) {
            console.error("Error fetching daily sales:", e);
        }
    }

    async function loadHistorySummary(summaryContainer) {
        if (!summaryContainer) return;
        try {
            const businessId = localStorage.getItem('businessId');
            if (!businessId) return;

            const todayStr = new Date().toLocaleDateString('sv-SE');
            const todayStart = new Date();
            todayStart.setHours(0,0,0,0);
            
            // Use createdAt for the query since older payments may not have the 'date' field
            const q = query(collection(db, "businesses", businessId, "payments"), 
                           where("createdAt", ">=", todayStart));
            const snap = await getDocs(q);

            const totals = {
                'PUNTO': 0, 'PAGO_MOVIL': 0, 'TRANSFERENCIA': 0, 'EFECTIVO_BS': 0, 'BIO_PAGO': 0,
                'EFECTIVO_USD': 0, 'ZELLE': 0, 'PAYPAL': 0, 'BINANCE': 0
            };

            snap.forEach(doc => {
                const p = doc.data();

                if (role === 'admin' || p.employeeEmail === userEmail) {
                    const method = p.method || 'EFECTIVO';
                    const amount = p.amount || 0;
                    const currency = p.currency || 'USD';

                    if (currency === 'BS') {
                        if (method === 'PUNTO') totals.PUNTO += amount;
                        else if (method === 'PAGO_MOVIL') totals.PAGO_MOVIL += amount;
                        else if (method === 'TRANSFERENCIA') totals.TRANSFERENCIA += amount;
                        else if (method === 'EFECTIVO') totals.EFECTIVO_BS += amount;
                        else if (method === 'BIO_PAGO') totals.BIO_PAGO += amount;
                    } else {
                        if (method === 'EFECTIVO') totals.EFECTIVO_USD += amount;
                        else if (method === 'ZELLE') totals.ZELLE += amount;
                        else if (method === 'PAYPAL') totals.PAYPAL += amount;
                        else if (method === 'BINANCE') totals.BINANCE += amount;
                        // Fallback case if method is somehow a BS method but currency is USD
                        else if (totals[method] !== undefined) totals[method] += amount;
                    }
                }
            });

            summaryContainer.innerHTML = `
                <div class="card" style="background: var(--surface); border: 1px solid var(--border); padding: 0.6rem 1.25rem; flex: none; margin: 0;">
                    <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(125px, 1fr)); gap: 0.4rem;">
                        <div style="padding: 0.2rem 0.5rem; border-right: 1px solid var(--border);">
                            <p class="text-muted" style="font-size: 0.6rem; text-transform: uppercase; margin-bottom: 0.1rem;">Punto de Venta</p>
                            <p style="font-weight: 800; font-size: 0.9rem;">Bs. ${fmt(totals.PUNTO)}</p>
                        </div>
                        <div style="padding: 0.2rem 0.5rem; border-right: 1px solid var(--border);">
                            <p class="text-muted" style="font-size: 0.6rem; text-transform: uppercase; margin-bottom: 0.1rem;">Pago Móvil</p>
                            <p style="font-weight: 800; font-size: 0.9rem;">Bs. ${fmt(totals.PAGO_MOVIL)}</p>
                        </div>
                        <div style="padding: 0.2rem 0.5rem; border-right: 1px solid var(--border);">
                            <p class="text-muted" style="font-size: 0.6rem; text-transform: uppercase; margin-bottom: 0.1rem;">Transferencia</p>
                            <p style="font-weight: 800; font-size: 0.9rem;">Bs. ${fmt(totals.TRANSFERENCIA)}</p>
                        </div>
                        <div style="padding: 0.2rem 0.5rem; border-right: 1px solid var(--border);">
                            <p class="text-muted" style="font-size: 0.6rem; text-transform: uppercase; margin-bottom: 0.1rem;">Bio Pago</p>
                            <p style="font-weight: 800; font-size: 0.9rem;">Bs. ${fmt(totals.BIO_PAGO)}</p>
                        </div>
                        <div style="padding: 0.2rem 0.5rem; border-right: 1px solid var(--border);">
                            <p class="text-muted" style="font-size: 0.6rem; text-transform: uppercase; margin-bottom: 0.1rem;">Bs. Efectivo</p>
                            <p style="font-weight: 800; font-size: 0.9rem;">Bs. ${fmt(totals.EFECTIVO_BS)}</p>
                        </div>
                        <div style="padding: 0.2rem 0.5rem; border-right: 1px solid var(--border);">
                            <p class="text-muted" style="font-size: 0.6rem; text-transform: uppercase; margin-bottom: 0.1rem;">$ Efectivo</p>
                            <p style="font-weight: 800; font-size: 0.9rem; color: var(--success);">$ ${fmt(totals.EFECTIVO_USD)}</p>
                        </div>
                        <div style="padding: 0.2rem 0.5rem; border-right: 1px solid var(--border);">
                            <p class="text-muted" style="font-size: 0.6rem; text-transform: uppercase; margin-bottom: 0.1rem;">Zelle</p>
                            <p style="font-weight: 800; font-size: 0.9rem; color: var(--primary);">$ ${fmt(totals.ZELLE)}</p>
                        </div>
                        <div style="padding: 0.2rem 0.5rem; border-right: 1px solid var(--border);">
                            <p class="text-muted" style="font-size: 0.6rem; text-transform: uppercase; margin-bottom: 0.1rem;">PayPal</p>
                            <p style="font-weight: 800; font-size: 0.9rem; color: #003087;">$ ${fmt(totals.PAYPAL)}</p>
                        </div>
                        <div style="padding: 0.2rem 0.5rem;">
                            <p class="text-muted" style="font-size: 0.6rem; text-transform: uppercase; margin-bottom: 0.1rem;">Binance</p>
                            <p style="font-weight: 800; font-size: 0.9rem; color: #F3BA2F;">$ ${fmt(totals.BINANCE)}</p>
                        </div>
                    </div>
                </div>
            `;
        } catch (e) {
            console.error("Error loading summary:", e);
        }
    }

    // refactor_sales.js
    function render() {
        if (currentView === 'history') {
            renderHistoryView();
        } else if (currentView === 'orders') {
            renderOrdersView();
        } else if (currentView === 'order_client_detail') {
            renderOrderClientDetailView();
        } else if (currentView === 'to_deliver') {
            renderToDeliverView();
        } else if (currentView === 'production') {
            renderProductionView();
        } else {
            renderSingleView();
        }
    }

    function getPrice(product) {
        if (!product) return 0;
        let type = settings.priceType || 'precioDetal';
        if (type === 'precioDetal') type = 'priceDetal';
        if (type === 'precioMayor') type = 'priceMayor';
        if (type === 'precioSpecial') type = 'priceSpecial';
        return product[type] || product.priceDetal || 0;
    }

    function renderProductList() {
        const term = searchProductTerm.trim().toLowerCase();
        let filtered = products.filter(p => !(p.category === 'INSUMO' && p.isSaleable === false));
        
        if (term) {
            filtered = filtered.filter(p => (p.name && p.name.toLowerCase().includes(term)) || (p.barcode && p.barcode.includes(term)));
        }

        if (filtered.length === 0) {
            return `
            <div class="col-span-full py-12 flex flex-col items-center justify-center text-outline">
                <span class="material-symbols-outlined text-[48px] mb-sm opacity-50">inventory_2</span>
                <p class="text-body-lg">No se encontraron productos</p>
            </div>`;
        }

        return filtered.map(p => {
            const price = getPrice(p);
            const stock = p.stockGeneral ?? p.stock ?? 0;
            return `
            <div class="product-card group bg-surface-container-low border border-outline-variant rounded-xl overflow-hidden shadow-sm hover:shadow-xl hover:-translate-y-1 hover:border-primary/50 transition-all cursor-pointer relative focus:outline-none focus:ring-4 focus:ring-primary focus:border-primary" data-id="${p.id}" tabindex="0">
                <div class="h-28 bg-surface-variant/30 flex items-center justify-center p-sm border-b border-outline-variant relative overflow-hidden group-hover:bg-primary/5 transition-colors bg-white">
                    ${p.image ? `<img src="${p.image}" alt="${p.name}" loading="lazy" class="max-h-full max-w-full object-contain drop-shadow-sm group-hover:scale-110 transition-transform duration-300">` : `<span class="material-symbols-outlined text-[48px] text-outline-variant group-hover:text-primary/40 transition-colors" style="width:100%;height:100%;display:flex;align-items:center;justify-content:center;">inventory_2</span>`}
                </div>
                <div class="p-sm flex-1 flex flex-col justify-between bg-surface-container-lowest" style="height: 120px;">
                    <div>
                        <h4 class="text-body-sm font-semibold text-on-surface leading-tight group-hover:text-primary transition-colors" title="${p.name}" style="display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; min-height: 2.8em; font-size: 0.75rem; line-height: 1.4em;">${p.name}</h4>
                        ${p.barcode ? `<p class="text-label-sm text-outline mt-xs font-mono truncate" style="font-size: 0.65rem;">${p.barcode}</p>` : ''}
                    </div>
                    <div class="flex flex-col items-end mt-auto gap-1 pb-1">
                        <span class="text-body-sm font-bold ${stock > 10 ? 'text-green-500' : (stock > 0 ? 'text-yellow-500' : 'text-red-500')}">${fmt(stock)} ${p.stockUnit || 'ud'}</span>
                        <span class="text-body-md font-bold text-white leading-none">$ ${fmt(price)}</span>
                        <span class="text-body-md font-bold text-white leading-none">Bs. ${fmt(price * bcvRate)}</span>
                    </div>
                </div>
                <div class="absolute inset-0 bg-primary/0 group-hover:bg-primary/5 transition-colors pointer-events-none"></div>
            </div>`;
        }).join('');
    }

    function attachProductClickEvents() {
        const cards = Array.from(container.querySelectorAll('.product-card:not([data-events-bound="true"])'));
        cards.forEach((card, index) => {
            card.dataset.eventsBound = "true";
            card.addEventListener('click', () => {
                const id = card.dataset.id;
                const p = products.find(prod => prod.id === id);
                if (!p) return;
                const stock = p.stockGeneral ?? p.stock ?? 0;
                if (stock <= 0) {
                    showToast("Atención: Producto sin stock (Inventario Negativo)", true);
                }
                
                showProductSaleModal(p, (qty, unit, extras) => {
                    const price = getPrice(p);
                    const isBox = (unit === p.purchaseUnit && unit !== p.stockUnit);
                    const unitContent = isBox ? (parseFloat(p.purchaseToStockQty) || 1) : 1;
                    const realQty = qty * unitContent;

                    const extraTotal = (extras || []).reduce((sum, e) => sum + e.price, 0);
                    const totalUnitPrice = price + extraTotal;

                    const existing = cart.find(i => i.id === id && i.sellUnit === unit && JSON.stringify(i.extras || []) === JSON.stringify(extras || []));
                    if (existing) {
                        if ((existing.realQty || existing.qty) + realQty > stock) {
                            showToast("Atención: Stock insuficiente (Inventario Negativo)", true);
                        }
                        existing.qty += qty;
                        existing.realQty = (existing.realQty || existing.qty) + realQty;
                        existing.total = existing.realQty * totalUnitPrice;
                        searchProductTerm = "";
                        render();
                    } else {
                        if (realQty > stock) {
                            showToast("Atención: Stock insuficiente (Inventario Negativo)", true);
                        }
                        cart.push({ 
                            id: p.id, 
                            name: p.name, 
                            price: price, 
                            qty: qty, 
                            unitContent: unitContent,
                            realQty: realQty,
                            total: totalUnitPrice * realQty, 
                            sellUnit: unit,
                            baseUnit: p.stockUnit || 'Unidad',
                            baseCostUSD: p.costPerUnit || p.cost || 0,
                            extras: extras || []
                        });
                        searchProductTerm = "";
                        render();
                    }
                }, 1, p.stockUnit || 'Unidad');
            });
            
            // Keyboard navigation
            card.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    card.click();
                } else if (e.key === 'ArrowRight') {
                    e.preventDefault();
                    if (index < cards.length - 1) cards[index + 1].focus();
                } else if (e.key === 'ArrowLeft') {
                    e.preventDefault();
                    if (index > 0) cards[index - 1].focus();
                    else container.querySelector('#productSearch')?.focus();
                } else if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    const rect = card.getBoundingClientRect();
                    let target = null;
                    let minXDiff = Infinity;
                    for (let i = index + 1; i < cards.length; i++) {
                        const nextRect = cards[i].getBoundingClientRect();
                        if (nextRect.top > rect.bottom - 10) {
                            const xDiff = Math.abs(nextRect.left - rect.left);
                            if (xDiff < minXDiff) {
                                minXDiff = xDiff;
                                target = cards[i];
                            }
                        }
                    }
                    if (target) target.focus();
                } else if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    const rect = card.getBoundingClientRect();
                    let target = null;
                    let minXDiff = Infinity;
                    for (let i = index - 1; i >= 0; i--) {
                        const prevRect = cards[i].getBoundingClientRect();
                        if (prevRect.bottom < rect.top + 10) {
                            const xDiff = Math.abs(prevRect.left - rect.left);
                            if (xDiff < minXDiff) {
                                minXDiff = xDiff;
                                target = cards[i];
                            }
                        }
                    }
                    if (target) target.focus();
                    else container.querySelector('#productSearch')?.focus();
                }
            });
        });
    }

    let cachedProductListElement = null;
    let lastSearchState = "";

    function renderSingleView() {
        const currentSearchState = searchProductTerm + "|" + settings.priceType + "|" + products.length;

        const subtotalUSD = cart.reduce((sum, item) => sum + item.total, 0);
        const taxAmountUSD = taxConfig.enabled ? subtotalUSD * taxConfig.rate / 100 : 0;
        const baseWithTaxUSD = subtotalUSD + taxAmountUSD;
        const effectiveTotalUSD = includeOldDebt ? baseWithTaxUSD + clientDebt : baseWithTaxUSD;
        const totalBs = effectiveTotalUSD * bcvRate;
        const totalItems = cart.length;
        let netPaidUSD = 0;
        let grossPaidUSD = 0;
        let actualDeliveredUSD = 0;
        let actualDeliveredBS = 0;
        let actualVueltoUSD = 0;
        let actualVueltoBS = 0;
        
        payments.forEach(p => {
            const amountInUSD = getPaymentUSD(p);
            netPaidUSD += amountInUSD;
            if (amountInUSD > 0) {
                grossPaidUSD += amountInUSD;
            }
            if (p.amount > 0) {
                if (p.currency === 'USD') actualDeliveredUSD += p.amount;
                else actualDeliveredBS += p.amount;
            } else if (p.amount < 0) {
                if (p.currency === 'USD') actualVueltoUSD += Math.abs(p.amount);
                else actualVueltoBS += Math.abs(p.amount);
            }
        });

        const currentRemainingUSD = Math.max(0, effectiveTotalUSD - netPaidUSD);
        const currentChangeUSD = Math.max(0, netPaidUSD - effectiveTotalUSD);
        const isVueltoPending = currentChangeUSD > 0.009;
        const isRestaPending = currentRemainingUSD > 0.009;
        const isFullyPaid = !isVueltoPending && !isRestaPending;
        const isGenericClient = selectedClient && selectedClient.id === 'GENERICO';
        const rawSaleStatus = settings.status || (payments.length === 0 ? 'contado' : 'abono');
        const saleStatus = (isGenericClient && settings.type !== 'presupuesto') ? 'contado' : rawSaleStatus;
        const isMayorLocked = settings.priceType === 'precioMayor';
        if (isMayorLocked && settings.target !== 'mayor') settings.target = 'mayor';

        // Responsive classes logic
        const isMobileStep1 = currentMobileStep === 1 ? 'block' : 'hidden lg:block';
        const isMobileStep2 = currentMobileStep === 2 ? 'flex' : 'hidden lg:flex';
        const isMobileStep3 = currentMobileStep === 3 ? 'flex' : 'hidden lg:flex';
        const isMobileStep4 = currentMobileStep === 4 ? 'block' : 'hidden lg:hidden';
        const isClientBlockVisible = currentMobileStep === 4 ? 'block' : 'hidden lg:block';

        const mainIsVisible = currentMobileStep === 2 ? 'flex' : 'hidden lg:flex';
        const asideIsVisible = currentMobileStep !== 2 ? 'flex' : 'hidden lg:flex';

        container.innerHTML = `
        <div class="app-container h-full flex flex-col text-on-surface bg-background" style="font-family: 'Inter', sans-serif;">
            <div class="flex flex-1 overflow-hidden">
                <!-- Main Content Area -->
                <main class="flex-1 overflow-hidden bg-surface-dim ${mainIsVisible} flex-col">
                    <section class="flex-1 flex flex-col overflow-hidden">
                        <div class="flex px-container-margin pt-sm pb-sm mb-sm justify-between items-center gap-3 shrink-0" style="min-height: 60px;">
                            <div class="hidden lg:flex items-center shrink-0" style="gap: 0.45rem;">
                                <button id="backToDashboardBtn2" class="btn btn-outline flex-shrink-0" style="height: 38px; width: auto; font-size: 0.85rem; padding: 0 1rem; white-space: nowrap;">← Volver</button>
                                <h2 class="flex-shrink-0" style="font-size: 1.5rem; font-weight: 800; color: var(--primary); margin: 0; white-space: nowrap; display: flex; align-items: center; gap: 0.5rem; margin-right: 0.25rem;">🛒 Ventas</h2>
                                <button id="viewHistoryBtn" class="btn btn-outline flex-shrink-0" title="Ventas del Día" aria-label="Ventas del Día" style="width: 38px; height: 38px; min-width: 38px; padding: 0; border-radius: 10px; display: inline-flex; align-items: center; justify-content: center;">
                                    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                        <circle cx="6.2" cy="5.5" r="3.3" />
                                        <path d="M6.2 4.1v2.8M5.4 4.8l.8-.7" />
                                        <path d="M3 13l4-3.5 3 2 5-4.5 2.5 2L21 5" />
                                        <path d="M18 5h3v3" />
                                        <path d="M4 20v-2M8 20v-4M12 20v-5M16 20v-7M20 20v-9" />
                                    </svg>
                                </button>
                                <button id="viewReceivablesBtn" class="btn btn-outline flex-shrink-0" title="Cuentas por Cobrar" aria-label="Cuentas por Cobrar" style="width: 38px; height: 38px; min-width: 38px; padding: 0; border-radius: 10px; display: inline-flex; align-items: center; justify-content: center;">
                                    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                        <path d="M17.5 9.5A5 5 0 1 0 8.5 9.5" />
                                        <path d="M7.2 8.2l1.3 1.6 1.7-.9" />
                                        <path d="M13 5.2v5.6" />
                                        <path d="M14.3 6.4c0-.6-.6-1-1.3-1s-1.3.4-1.3 1 .6.9 1.3 1.1 1.3.5 1.3 1.1-.6 1-1.3 1-1.3-.4-1.3-1" />
                                        <path d="M3 16h3.5l2.3 1.3h4.2a1.3 1.3 0 0 1 0 2.6H9.2" />
                                        <path d="M6.5 19.9l4.8 1.1h6.5l3.2-2.2a1.2 1.2 0 0 0-1.4-1.9L16 18.8" />
                                    </svg>
                                </button>
                                <button id="viewBudgetsBtn" class="btn btn-outline flex-shrink-0" title="Presupuestos" aria-label="Presupuestos" style="width: 38px; height: 38px; min-width: 38px; padding: 0; border-radius: 10px; display: inline-flex; align-items: center; justify-content: center;">
                                    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                        <rect x="4" y="2.5" width="16" height="19" rx="2" />
                                        <circle cx="9.2" cy="8.2" r="2" />
                                        <path d="M9.2 5.2v1M9.2 10.2v1M6.2 8.2h1M11.2 8.2h1M7.1 6.1l.7.7M10.6 9.6l.7.7M11.3 6.1l-.7.7M7.8 9.6l-.7.7" />
                                        <path d="M15.8 5.5v5.5M17.1 6.6c0-.6-.6-1-1.3-1s-1.3.4-1.3 1 .6.8 1.3 1 1.3.4 1.3 1-.6 1-1.3 1-1.3-.4-1.3-1" />
                                        <path d="M7.5 14.5h9M7.5 17.5h9" />
                                    </svg>
                                </button>
                                <button id="viewOrdersBtn" class="btn btn-outline flex-shrink-0" title="Pedidos" aria-label="Pedidos" style="width: 38px; height: 38px; min-width: 38px; padding: 0; border-radius: 10px; display: inline-flex; align-items: center; justify-content: center;">
                                    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                        <path d="M12.5 20H5.5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v5.5" />
                                        <path d="M6.2 7.2l1 1 2-2M11 7.5h3M6.2 11.2l1 1 2-2M11 11.5h2.5M6.2 15.2l1 1 2-2" />
                                        <path d="M12.5 13h2l1.2 5h5l1-3.5h-6.4" />
                                        <circle cx="16.2" cy="20.2" r="1.1" />
                                        <circle cx="20.2" cy="20.2" r="1.1" />
                                    </svg>
                                </button>
                            </div>
                            <div class="flex items-center gap-2 w-full lg:w-auto lg:flex-1 lg:max-w-md lg:ml-auto">
                                <button id="btnBackFromStep2" class="lg:hidden btn btn-icon material-symbols-outlined text-white hover:bg-white/10 rounded-full w-10 h-10 flex-shrink-0 flex items-center justify-center bg-surface-container-highest border border-outline-variant">arrow_back</button>
                                <div class="relative flex items-center bg-surface-container-high rounded-xl px-md h-10 border border-outline-variant w-full min-w-0">
                                    <span class="material-symbols-outlined text-outline">search</span>
                                    <input id="productSearch" class="bg-transparent border-none focus:ring-0 text-body-md w-full ml-sm text-on-surface placeholder-outline" placeholder="Buscar producto..." type="search" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" data-lpignore="true" value="${searchProductTerm}">
                                </div>
                                <button id="pauseSaleBtn" class="hidden lg:inline-flex btn btn-outline flex-shrink-0" title="Pausar" aria-label="Pausar" style="width: 38px; height: 38px; min-width: 38px; padding: 0; border-radius: 10px; align-items: center; justify-content: center;">
                                    ${getPauseIconSvg(22)}
                                </button>
                                <button id="recoverSaleBtn" class="hidden lg:inline-flex btn btn-outline flex-shrink-0 ${hasPausedSales ? 'pulse-recover-btn' : ''}" title="Recuperar" aria-label="Recuperar" style="width: 38px; height: 38px; min-width: 38px; padding: 0; border-radius: 10px; align-items: center; justify-content: center;">
                                    ${getRecoverIconSvg(22)}
                                </button>
                            </div>
                        </div>
                        ${(cachedProductListElement && lastSearchState === currentSearchState) 
                            ? `<div id="productList-placeholder"></div>` 
                            : `<div id="productList" class="flex-1 overflow-y-auto px-container-margin pb-20 custom-scrollbar">
                                <div class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7 gap-md content-start">
                                    ${renderProductList()}
                                </div>
                               </div>`
                        }
                    </section>
                </main>

                <!-- Right Sidebar (Cart) -->
                <aside class="w-full lg:w-[400px] xl:w-[450px] bg-surface-container-low border-l border-outline-variant ${asideIsVisible} flex-col h-full overflow-y-auto custom-scrollbar shadow-2xl z-40">
                    
                    <!-- PASO 1: Configuración de Venta -->
                    <div class="p-md border-b border-outline-variant ${isMobileStep1} lg:border-b-0 lg:px-md lg:pt-sm lg:pb-1">
                        <div class="grid grid-cols-2 gap-x-sm gap-y-md mb-md lg:grid-cols-4 lg:gap-2 lg:mb-0">
                            <div class="form-group order-1 lg:order-1">
                                <label class="text-label-bold font-label-bold text-outline uppercase lg:text-[10px] lg:leading-tight block">Operación</label>
                                <select id="saleType" class="w-full bg-surface-container-high border border-outline-variant rounded-lg text-body-md mt-xs text-on-surface px-sm py-2 lg:text-xs lg:px-1.5 lg:py-1.5 focus:ring-1 focus:ring-primary focus:border-primary transition-all outline-none">
                                    <option value="venta" ${settings.type === 'venta' ? 'selected' : ''}>Venta</option>
                                    <option value="presupuesto" ${settings.type === 'presupuesto' ? 'selected' : ''}>Presupuesto</option>
                                    <option value="pedido" ${settings.type === 'pedido' ? 'selected' : ''}>Pedidos</option>
                                </select>
                            </div>
                            <div class="form-group order-2 lg:order-3">
                                <label class="text-label-bold font-label-bold text-outline uppercase lg:text-[10px] lg:leading-tight block"><span class="lg:hidden">Tipo Precio</span><span class="hidden lg:inline">Precio</span></label>
                                <select id="priceType" class="w-full bg-surface-container-high border border-outline-variant rounded-lg text-body-md mt-xs text-on-surface px-sm py-2 lg:text-xs lg:px-1.5 lg:py-1.5 focus:ring-1 focus:ring-primary focus:border-primary transition-all outline-none">
                                    <option value="precioDetal" ${settings.priceType === 'precioDetal' ? 'selected' : ''}>Detal</option>
                                    <option value="precioMayor" ${settings.priceType === 'precioMayor' ? 'selected' : ''}>Mayor</option>
                                    <option value="precioSpecial" ${settings.priceType === 'precioSpecial' ? 'selected' : ''}>Especial</option>
                                </select>
                            </div>
                            <div class="form-group order-3 lg:order-2">
                                <label class="text-label-bold font-label-bold text-outline uppercase lg:text-[10px] lg:leading-tight block"><span class="lg:hidden">Estado de Venta</span><span class="hidden lg:inline">Estado</span></label>
                                <select id="saleStatus" class="w-full bg-surface-container-high border border-outline-variant rounded-lg text-body-md mt-xs text-on-surface px-sm py-2 lg:text-xs lg:px-1.5 lg:py-1.5 focus:ring-1 focus:ring-primary focus:border-primary transition-all outline-none" ${settings.type === 'presupuesto' ? 'disabled' : ''}>
                                    ${settings.type === 'presupuesto' ? '<option value="presupuesto" selected>PRESUPUESTO</option>' : `
                                    <option value="contado" ${saleStatus === 'contado' ? 'selected' : ''}>Contado</option>
                                    <option value="abono" ${saleStatus === 'abono' ? 'selected' : ''}>Abono</option>
                                    <option value="credito" ${saleStatus === 'credito' ? 'selected' : ''}>Crédito</option>
                                    `}
                                </select>
                            </div>
                            <div class="form-group order-4 lg:order-4">
                                <label class="text-label-bold font-label-bold text-outline uppercase lg:text-[10px] lg:leading-tight block"><span class="lg:hidden">Tipo de Venta</span><span class="hidden lg:inline">Tipo</span></label>
                                <select id="saleTarget" class="w-full bg-surface-container-high border border-outline-variant rounded-lg text-body-md mt-xs text-on-surface px-sm py-2 lg:text-xs lg:px-1.5 lg:py-1.5 focus:ring-1 focus:ring-primary focus:border-primary transition-all outline-none" ${isMayorLocked ? 'disabled style="opacity: 0.65; cursor: not-allowed;"' : ''}>
                                    <option value="mayor" ${settings.target === 'mayor' ? 'selected' : ''}>Mayor</option>
                                    <option value="detal" ${settings.target === 'detal' ? 'selected' : ''}>Detal</option>
                                </select>
                            </div>
                        </div>

                        ${settings.type === 'pedido' ? `
                        <div class="mb-md relative lg:hidden">
                            <label class="text-label-bold font-label-bold text-outline uppercase">Fecha de Entrega</label>
                            <input type="text" id="deliveryDateInputMobile" class="w-full bg-surface-container-high border border-outline-variant rounded-lg text-body-md mt-xs text-on-surface px-sm py-2 font-bold focus:ring-1 focus:ring-primary focus:border-primary transition-all outline-none" placeholder="dd/mm/aaaa" value="${deliveryDate ? formatDateToDDMMYYYY(deliveryDate) : ''}" readonly>
                        </div>` : ''}
                    </div>

                    <!-- BLOQUE CLIENTE (Visible en Desktop Paso 1 y Móvil Paso 4) -->
                    <div class="p-md border-b border-outline-variant ${isClientBlockVisible} lg:border-b-0 lg:px-md lg:py-1">
                        <div class="mb-md relative lg:mb-0 ${settings.type === 'pedido' ? 'lg:flex lg:items-stretch lg:gap-2' : ''}">
                            ${settings.type === 'pedido' ? `
                            <div class="hidden lg:flex lg:flex-col w-[125px] shrink-0">
                                <label class="text-[10px] font-bold text-outline uppercase tracking-wider mb-1 block">F. ENTREGA</label>
                                <div class="bg-surface-container-high rounded-xl border border-outline-variant px-2.5 flex items-center flex-1 min-h-[42px] focus-within:border-[#8ab4f8] transition-colors">
                                    <input type="text" id="deliveryDateInput" class="bg-transparent border-none focus:ring-0 text-xs font-bold text-white w-full p-0 outline-none cursor-pointer" placeholder="dd/mm/aaaa" value="${deliveryDate ? formatDateToDDMMYYYY(deliveryDate) : ''}" readonly>
                                </div>
                            </div>` : ''}
                            <div class="flex-1 min-w-0 flex flex-col">
                                <label class="text-[10px] font-bold text-outline uppercase tracking-wider mb-1 block">CLIENTE</label>
                                <div class="flex items-center gap-2 lg:flex-1 lg:items-stretch">
                                    <button id="btnBackFromStep4" class="lg:hidden btn btn-icon material-symbols-outlined text-white hover:bg-white/10 rounded-full w-10 h-10 flex-shrink-0 flex items-center justify-center bg-surface-container-highest border border-outline-variant">arrow_back</button>
                                    <div class="flex-1 min-w-0 flex items-center gap-sm p-sm lg:px-2.5 lg:py-1.5 lg:min-h-[42px] bg-surface-container-high rounded-xl border border-outline-variant focus-within:border-[#8ab4f8] transition-colors group">
                                        <span class="material-symbols-outlined text-outline group-focus-within:text-[#8ab4f8]">person_search</span>
                                        <div class="flex-1 min-w-0 relative">
                                            <input id="clientSearch" class="bg-transparent border-none focus:ring-0 text-body-md font-semibold text-white w-full p-0 outline-none" placeholder="Buscar cliente por nombre o CI..." type="text" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" data-lpignore="true" value="${selectedClient ? selectedClient.fullName : ''}"/>
                                            ${selectedClient ? `
                                            <div class="flex flex-col mt-1">
                                                <p class="text-label-sm text-outline">${selectedClient.id}</p>
                                                ${selectedClient.walletBalance > 0 ? `<p class="text-[10px] font-bold text-green-400">Billetera: $${fmt(selectedClient.walletBalance)} (Bs ${fmt(selectedClient.walletBalance * bcvRate)})</p>` : ''}
                                            </div>` : ''}
                                            <div id="clientResults" class="absolute top-full left-0 right-0 bg-surface-container-highest border border-outline-variant z-50 max-h-48 overflow-y-auto rounded-xl shadow-xl mt-1 hidden"></div>
                                        </div>
                                        ${selectedClient ? `
                                        <button id="removeClientBtn" class="material-symbols-outlined text-error cursor-pointer hover:bg-error/10 rounded-full p-1 transition-colors" title="Remover cliente">close</button>
                                        ` : ''}
                                    </div>
                                    ${!selectedClient ? `
                                    <button id="createNewClientBtn" class="bg-surface-container-high border border-outline-variant text-white rounded-xl h-12 w-12 lg:h-10 lg:w-10 flex items-center justify-center shrink-0 hover:bg-white/5 transition-colors">
                                        <span class="material-symbols-outlined text-[24px]">person_add</span>
                                    </button>
                                    ` : ''}
                                </div>
                            </div>
                        </div>
                    </div>

                    <!-- PASO 3: Carrito -->
                    <div class="flex-1 flex flex-col overflow-hidden ${isMobileStep3}">
                        <!-- Mobile Header -->
                        <div class="lg:hidden flex items-center justify-between p-sm border-b border-outline-variant bg-[#13151b] shrink-0">
                            <div class="flex items-center gap-2">
                                <button id="btnBackFromStep3" class="btn btn-icon material-symbols-outlined text-white hover:bg-white/10 rounded-full w-10 h-10 flex items-center justify-center">arrow_back</button>
                                <h2 class="text-title-md font-bold text-white m-0">Resumen de Carrito</h2>
                            </div>
                            ${cart.length > 0 ? `<button id="cancelCartBtnMobile" class="btn btn-icon material-symbols-outlined text-primary hover:bg-primary/10 rounded-full w-10 h-10 flex items-center justify-center">delete_sweep</button>` : ''}
                        </div>

                        <div class="p-md flex-1 overflow-y-auto lg:pt-2 lg:px-md lg:pb-md">
                            <!-- Desktop Header -->
                            <div class="hidden lg:flex justify-between items-center mb-sm lg:mb-1.5">
                                <label class="text-label-bold font-label-bold text-outline uppercase">Carrito</label>
                                ${cart.length > 0 ? '<button id="cancelCartBtn" class="text-error text-label-sm font-bold uppercase hover:underline">Vaciar</button>' : ''}
                            </div>
                            
                            <!-- Mobile Label -->
                            <div class="lg:hidden mb-sm mt-xs">
                                <label class="text-label-bold font-label-bold text-outline uppercase">PRODUCTOS (${cart.length})</label>
                            </div>

                            <div class="flex flex-col gap-sm">
                                ${cart.length === 0 ? '<p class="text-outline text-center py-4 text-body-md">El carrito está vacío</p>' : ''}
                                ${cart.map((item, index) => {
                                    const prod = products.find(p => p.id === item.id);
                                    const bsPrice = (item.total * bcvRate);
                                    return `
                                    <div class="flex items-stretch overflow-hidden rounded-xl bg-[#1e293b] border border-outline-variant group">
                                        <div class="flex-1 min-w-0 flex flex-col justify-center px-3 py-2">
                                            <div class="flex justify-between items-center gap-2">
                                                <div class="flex-1 min-w-0 flex flex-col items-start">
                                                    <p class="text-body-md font-semibold text-white leading-tight mb-1 truncate w-full" title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</p>
                                                    <div class="bg-green-900/30 text-green-400 px-2 py-0.5 rounded-full text-[11px] font-bold border border-green-800/50 inline-block">
                                                        ${Number(Number(item.qty).toFixed(3))} ${item.sellUnit || 'ud'} x $ ${fmt(item.price)}
                                                    </div>
                                                </div>
                                                <div class="flex flex-col items-end justify-center whitespace-nowrap shrink-0 leading-tight">
                                                    <p class="text-title-md font-bold text-white leading-tight">$ ${fmt(item.total)}</p>
                                                    <p class="text-title-md font-bold text-white leading-tight mt-0.5">Bs. ${fmt(bsPrice)}</p>
                                                </div>
                                            </div>
                                            ${(item.extras && item.extras.length > 0) ? `
                                                <p class="text-label-sm text-primary mt-1.5 font-bold border-t border-outline-variant/30 pt-1">
                                                    + Extras: ${item.extras.map(e => `${e.name} ($${fmt(e.price)})`).join(', ')}
                                                </p>
                                            ` : ''}
                                        </div>
                                        <div class="flex flex-col justify-center items-center gap-1 px-1.5 py-1.5 bg-[#0f172a]/70 border-l border-outline-variant shrink-0">
                                            <button type="button" class="btn btn-outline edit-qty" data-index="${index}" title="Editar cantidad" aria-label="Editar cantidad" style="width: 28px; min-width: 28px; height: 28px; padding: 0; border-radius: 8px; display: inline-flex; align-items: center; justify-content: center; font-size: 0.8rem; line-height: 1;">✏️</button>
                                            <button type="button" class="btn btn-outline btn-remove" data-index="${index}" title="Eliminar producto" aria-label="Eliminar producto" style="width: 28px; min-width: 28px; height: 28px; padding: 0; border-radius: 8px; display: inline-flex; align-items: center; justify-content: center; font-size: 0.8rem; line-height: 1; color: #ef4444; border-color: rgba(239, 68, 68, 0.4);">🗑️</button>
                                        </div>
                                    </div>
                                    `;
                                }).join('')}
                                ${includeOldDebt ? `
                                <div class="flex justify-between items-center p-sm rounded-lg bg-error/10 border border-error/30">
                                    <div class="flex-1 min-w-0 pr-2">
                                        <p class="text-body-md font-bold text-error truncate">DEUDA PENDIENTE</p>
                                        <p class="text-label-sm text-error/80">Referencial (No facturable)</p>
                                    </div>
                                    <div class="flex items-center gap-sm">
                                        <p class="font-label-sm text-error font-bold">$ ${fmt(clientDebt)}</p>
                                        <button class="material-symbols-outlined text-error/80 hover:text-error transition-colors btn-remove-debt" style="font-size: 18px;">delete</button>
                                    </div>
                                </div>
                                ` : ''}
                            </div>
                        </div>
                    </div>

                    <!-- PASO 4: Finalizar (Pago, Referencias) -->
                    <div class="p-md border-t border-outline-variant bg-surface-container-low pb-6 ${isMobileStep4}">

                        <div class="hide-on-desktop lg:hidden">
                        ${(() => {
                            let methods = [];
                            
                            let walletUsedUSD = 0;
                            let walletUsed = false;
                            payments.forEach(px => {
                                if (px.method === 'BILLETERA' && px.amount > 0) {
                                    walletUsedUSD += getPaymentUSD(px);
                                    walletUsed = true;
                                }
                            });
                            const availWalletUSD = selectedClient && selectedClient.id !== '0' && selectedClient.walletBalance ? (selectedClient.walletBalance - walletUsedUSD) : 0;
                            
                            if (activePayCurrency === 'USD') {
                                methods = [
                                    {val: 'EFECTIVO', label: 'EFECTIVO', icon: 'payments'},
                                    {val: 'ZELLE', label: 'ZELLE', icon: 'account_balance'},
                                    {val: 'BINANCE', label: 'BINANCE', icon: 'currency_bitcoin'},
                                    {val: 'PAYPAL', label: 'PAYPAL', icon: 'credit_card'}
                                ];
                                if (availWalletUSD > 0.009 && !walletUsed) {
                                    methods.unshift({val: 'BILLETERA', label: `BILLETERA ($${fmt(availWalletUSD)})`, icon: 'account_balance_wallet'});
                                }
                            } else {
                                methods = [
                                    {val: 'PUNTO', label: 'PUNTO', icon: 'point_of_sale'},
                                    {val: 'PAGO_MOVIL', label: 'PAGO MÓVIL', icon: 'smartphone'},
                                    {val: 'BIO_PAGO', label: 'BIO PAGO', icon: 'fingerprint'},
                                    {val: 'EFECTIVO', label: 'EFECTIVO', icon: 'payments'},
                                    {val: 'TRANSFERENCIA', label: 'TRANSF.', icon: 'account_balance'}
                                ];
                                if (availWalletUSD > 0.009 && !walletUsed) {
                                    methods.unshift({val: 'BILLETERA', label: `BILLETERA (Bs ${fmt(availWalletUSD * bcvRate)})`, icon: 'account_balance_wallet'});
                                }
                            }
                            const isElectronic = ['PAGO_MOVIL', 'TRANSFERENCIA', 'ZELLE', 'PAYPAL', 'BINANCE'].includes(activePayMethod);
                            
                            let totalPaid = 0;
                            payments.forEach(px => totalPaid += getPaymentUSD(px));
                            const actualRem = effectiveTotalUSD - totalPaid;

                            if (Math.abs(actualRem - lastActualRem) > 0.001) {
                                payAmountVal = '';
                                lastActualRem = actualRem;
                            }

                            if (!payAmountVal && actualRem > 0) {
                                payAmountVal = fmt(activePayCurrency === 'BS' ? actualRem * bcvRate : actualRem);
                            }

                            return `
                                ${(actualRem > 0.009 && saleStatus !== 'credito' && settings.type !== 'presupuesto') ? `
                                <div class="mb-4">
                                    <label class="text-[10px] font-bold text-outline uppercase tracking-wider mb-2 block">MÉTODO DE PAGO</label>
                                    <div class="flex gap-2 mb-4 bg-surface-container-high p-1 rounded-xl border border-outline-variant">
                                        <button class="step4-curr-btn flex-1 py-2 text-center rounded-lg font-bold transition-colors text-sm ${activePayCurrency === 'BS' ? 'bg-[#8ab4f8] text-[#0f172a]' : 'text-outline hover:bg-white/5'}" data-curr="BS">Bolívares (Bs)</button>
                                        <button class="step4-curr-btn flex-1 py-2 text-center rounded-lg font-bold transition-colors text-sm ${activePayCurrency === 'USD' ? 'bg-[#8ab4f8] text-[#0f172a]' : 'text-outline hover:bg-white/5'}" data-curr="USD">Dólares ($)</button>
                                    </div>
                                    <div class="grid grid-cols-3 gap-2 mb-4">
                                        ${methods.map(m => `
                                            <button class="step4-method-btn flex flex-col items-center justify-center p-3 rounded-xl border transition-colors ${activePayMethod === m.val ? 'bg-[#8ab4f8] text-[#0f172a] border-[#8ab4f8]' : 'bg-surface-container-highest border-outline-variant text-outline hover:bg-white/5'}" data-method="${m.val}">
                                                <span class="material-symbols-outlined text-[24px] mb-1">${m.icon}</span>
                                                <span class="text-[10px] font-bold uppercase tracking-wider text-center leading-tight">${m.label}</span>
                                            </button>
                                        `).join('')}
                                    </div>
                                    <div class="flex gap-2 mb-4">
                                        <div class="flex-1">
                                            <label class="text-[10px] font-bold text-outline uppercase tracking-wider mb-1 block">MONTO</label>
                                            <input id="step4PayAmount" type="text" class="w-full bg-surface-container-high border border-outline-variant rounded-xl p-3 text-body-lg font-bold text-white outline-none focus:border-[#8ab4f8]" value="${payAmountVal}" placeholder="${activePayCurrency === 'BS' ? 'Bs ' : '$ '}0.00">
                                        </div>
                                        <div class="flex-1" style="display: ${isElectronic ? 'block' : 'none'}">
                                            <label class="text-[10px] font-bold text-outline uppercase tracking-wider mb-1 block">REFERENCIA</label>
                                            <input id="step4PayRef" type="text" class="w-full bg-surface-container-high border border-outline-variant rounded-xl p-3 text-body-lg text-white outline-none focus:border-[#8ab4f8]" value="${payRefVal}" placeholder="Últimos 4-6">
                                        </div>
                                    </div>
                                    <button id="step4AddPaymentBtn" class="w-full bg-[#8ab4f8] text-[#0f172a] hover:bg-[#8ab4f8]/90 py-3 rounded-xl font-bold flex items-center justify-center gap-2 transition-transform active:scale-95 text-body-lg shadow-lg">
                                        <span class="material-symbols-outlined">add_circle</span> AGREGAR PAGO
                                    </button>
                                </div>
                                ` : ''}

                                <div class="mb-6">
                                    <div class="flex justify-between items-center mb-2">
                                        <span class="text-[10px] font-bold text-outline uppercase tracking-wider">PAGOS REGISTRADOS</span>
                                        <span class="text-[10px] font-bold text-outline">(${payments.length})</span>
                                    </div>
                                    <div class="flex flex-col gap-2">
                                        ${payments.length === 0 ? '<p class="text-body-sm text-outline italic">No hay pagos registrados</p>' : ''}
                                        ${payments.map((p, i) => `
                                            <div class="flex justify-between items-center p-3 bg-surface-container border border-outline-variant rounded-xl">
                                                <div class="flex items-center gap-3">
                                                    <div class="w-10 h-10 rounded-full bg-surface-container-high border ${p.amount < 0 ? 'border-yellow-500/50' : 'border-green-500/50'} flex items-center justify-center">
                                                        <span class="material-symbols-outlined ${p.amount < 0 ? 'text-yellow-500' : 'text-green-500'}">${p.amount < 0 ? 'undo' : 'check_circle'}</span>
                                                    </div>
                                                    <div class="flex flex-col">
                                                        <span class="text-body-sm font-bold text-white">${p.amount < 0 ? 'Vuelto ' : ''}${toTitleCase(p.method.replace('_', ' '))} (${p.currency})</span>
                                                        ${p.ref ? `<span class="text-[10px] text-outline">Ref: ${p.ref}</span>` : ''}
                                                    </div>
                                                </div>
                                                <div class="flex flex-col items-end">
                                                    <span class="text-body-lg font-bold ${p.amount < 0 ? 'text-yellow-500' : 'text-green-500'}">${p.currency === 'BS' ? 'Bs.' : '$'} ${fmt(Math.abs(p.amount))}</span>
                                                    <button class="text-[10px] font-bold text-red-400 uppercase hover:underline step4-btn-rem-pay mt-1" data-index="${i}">ELIMINAR</button>
                                                </div>
                                            </div>
                                        `).join('')}
                                    </div>
                                </div>

                                ${actualRem < -0.009 ? `
                                <div class="bg-surface-container border border-outline-variant rounded-xl p-4 mb-6">
                                    <div class="flex justify-between items-start mb-4">
                                        <h3 class="text-[12px] font-bold text-[#facc15] uppercase tracking-wider text-left">REGISTRO DE<br>VUELTO</h3>
                                        <div class="text-right">
                                            <p class="text-[10px] text-outline uppercase tracking-wider">Por entregar</p>
                                            <p class="text-body-sm font-bold text-yellow-500 leading-tight">$ ${fmt(-actualRem)}</p>
                                            <p class="text-body-sm font-bold text-yellow-500 leading-tight">Bs. ${fmt(-actualRem * bcvRate)}</p>
                                        </div>
                                    </div>
                                    <div class="grid grid-cols-2 gap-2 mb-4">
                                        <select id="step4ChangeCurrency" class="w-full bg-surface-container-high border border-outline-variant rounded-xl p-3 text-white outline-none focus:border-[#facc15]">
                                            <option value="BS">Bolívares</option>
                                            <option value="USD">Dólares</option>
                                        </select>
                                        <input id="step4ChangeAmount" type="text" class="w-full bg-surface-container-high border border-outline-variant rounded-xl p-3 text-body-lg text-white outline-none focus:border-[#facc15]" placeholder="0.00" value="${fmt(-actualRem * bcvRate)}">
                                    </div>
                                    <button id="step4AddChangeBtn" class="w-full bg-transparent border border-[#facc15] text-[#facc15] py-3 rounded-xl font-bold flex items-center justify-center uppercase tracking-wider hover:bg-[#facc15]/10 transition-colors">
                                        REGISTRAR VUELTO
                                    </button>
                                    ${(selectedClient && selectedClient.id !== '0') ? `
                                        <button id="step4SaveWalletBtn" class="w-full mt-2 bg-transparent border border-green-500 text-green-500 py-3 rounded-xl font-bold flex items-center justify-center uppercase tracking-wider hover:bg-green-500/10 transition-colors">
                                            💰 GUARDAR EN BILLETERA
                                        </button>
                                    ` : ''}
                                </div>
                                ` : ''}
                            `;
                        })()}
                        </div>
                    </div>
                </aside>
            </div>

            <!-- Global Footer Section -->
            <footer class="z-50 shrink-0 lg:h-[116px] lg:bg-surface-container lg:border-t lg:border-outline-variant lg:p-md lg:rounded-none lg:shadow-none ${(currentMobileStep === 2 || currentMobileStep === 3) ? 'bg-surface-container-low rounded-t-3xl px-md pt-md pb-10 shadow-[0_-10px_20px_rgba(0,0,0,0.3)] border-t border-outline-variant' : (currentMobileStep === 4 ? 'bg-surface-container-low border-t border-outline-variant p-sm pb-6' : 'bg-surface-container border-t border-outline-variant px-md pt-3 pb-4')}">
                <!-- DESKTOP FOOTER -->
                <div class="hidden lg:flex gap-md h-full items-center">
                    <!-- 1. ITEMS -->
                    <div class="flex-1 h-full bg-surface-container-lowest border border-outline-variant rounded-xl px-md py-sm shadow-sm flex flex-col justify-center">
                        <p class="text-label-bold text-on-surface-variant uppercase tracking-wider text-[10px] mb-xs">ITEMS</p>
                        <p class="text-display-metrics text-white" style="font-size: 24px;">${totalItems}</p>
                    </div>

                    <!-- 2. RESTA / VUELTO -->
                    <div class="flex-1 h-full bg-surface-container-lowest border border-outline-variant rounded-xl px-md py-sm shadow-sm flex flex-col justify-center border-l-4 ${(isVueltoPending || isFullyPaid) ? 'border-l-green-400' : 'border-l-red-500'}">
                        <p class="text-label-bold text-on-surface-variant uppercase tracking-wider text-[10px] mb-xs">${isVueltoPending ? 'VUELTO' : 'RESTA'}</p>
                        <div class="flex flex-col">
                            <p class="text-body-lg font-bold ${(isVueltoPending || isFullyPaid) ? 'text-green-400' : 'text-red-500'} leading-tight">$ ${isVueltoPending ? fmt(currentChangeUSD) : fmt(currentRemainingUSD)}</p>
                            <p class="text-body-lg font-bold ${(isVueltoPending || isFullyPaid) ? 'text-green-400' : 'text-red-500'} leading-tight">Bs ${isVueltoPending ? fmt(currentChangeUSD * bcvRate) : fmt(currentRemainingUSD * bcvRate)}</p>
                        </div>
                    </div>

                    <!-- 3. VUELTOS (Delivered back) -->
                    <div class="flex-1 h-full bg-surface-container-lowest border border-outline-variant rounded-xl px-md py-sm shadow-sm flex flex-col justify-center">
                        <p class="text-label-bold text-on-surface-variant uppercase tracking-wider text-[10px] mb-xs">VUELTOS</p>
                        <div class="flex flex-col">
                            <p class="text-body-lg font-bold text-green-400 leading-tight">$ ${fmt(actualVueltoUSD)}</p>
                            <p class="text-body-lg font-bold text-green-400 leading-tight">Bs ${fmt(actualVueltoBS)}</p>
                        </div>
                    </div>
                
                    <!-- 4. ENTREGADO -->
                    <div class="flex-1 h-full bg-surface-container-lowest border border-outline-variant rounded-xl px-md py-sm shadow-sm flex flex-col justify-center">
                        <p class="text-label-bold text-on-surface-variant uppercase tracking-wider text-[10px] mb-xs">ENTREGADO</p>
                        <div class="flex flex-col">
                            <p class="text-body-lg font-bold text-white leading-tight">$ ${fmt(actualDeliveredUSD)}</p>
                            <p class="text-body-lg font-bold text-white leading-tight">Bs ${fmt(actualDeliveredBS)}</p>
                        </div>
                    </div>

                    <!-- 5. DEUDA CLIENTE -->
                    <div id="pullDebtBtn" class="flex-1 h-full bg-surface-container-lowest border border-outline-variant rounded-xl px-md py-sm shadow-sm border-l-4 ${clientDebt > 0 ? 'border-l-error cursor-pointer hover:bg-error/10' : 'border-l-outline'} flex flex-col justify-center transition-colors">
                        <p class="text-label-bold text-on-surface-variant uppercase tracking-wider text-[10px] mb-xs">DEUDA CLIENTE ${includeOldDebt ? '(CARGADA)' : ''}</p>
                        <p class="text-headline-md font-display-metrics ${clientDebt > 0 ? 'animate-pulse-text-red' : 'text-white'} whitespace-nowrap">$ ${fmt(clientDebt)}</p>
                    </div>

                    <!-- 6. TOTAL EN BS -->
                    <div class="flex-1 h-full bg-surface-container-lowest border border-outline-variant rounded-xl px-md py-sm shadow-sm flex flex-col justify-center">
                        <p class="text-label-bold text-on-surface-variant uppercase tracking-wider text-[10px] mb-xs">TOTAL EN BS</p>
                        <p class="text-headline-md font-display-metrics text-white whitespace-nowrap leading-tight text-[18px]">Bs ${fmt(totalBs)}</p>
                    </div>

                    <!-- 7. TOTAL EN $ -->
                    <div class="flex-1 h-full bg-surface-container-lowest border border-outline-variant rounded-xl px-md py-sm shadow-sm border-l-4 border-l-primary flex flex-col justify-center">
                        <p class="text-label-bold text-on-surface-variant uppercase tracking-wider text-[10px] mb-xs">TOTAL EN $</p>
                        <p class="text-headline-md font-display-metrics text-white whitespace-nowrap">$ ${fmt(effectiveTotalUSD)}</p>
                    </div>

                    <!-- BILLETERA -->
                    <div class="flex-1 h-full bg-surface-container-lowest border border-outline-variant rounded-xl px-md py-sm shadow-sm flex flex-col justify-center border-l-4 ${(selectedClient && selectedClient.walletBalance > 0) ? 'border-l-primary' : 'border-l-outline'}">
                        <p class="text-label-bold text-on-surface-variant uppercase tracking-wider text-[10px] mb-xs">BILLETERA</p>
                        <p class="text-headline-md font-display-metrics ${(selectedClient && selectedClient.walletBalance > 0) ? 'text-primary' : 'text-outline'} whitespace-nowrap">$ ${fmt(selectedClient ? (selectedClient.walletBalance || 0) : 0)}</p>
                    </div>
                
                    <!-- 8. CARGAR PAGO -->
                    <button id="openPaymentModalBtn" class="flex-2 h-full border-2 border-primary text-primary bg-transparent rounded-lg font-bold uppercase tracking-wider text-body-md hover:bg-primary/10 transition-all shadow-sm active:scale-[0.98] focus:bg-primary focus:text-white focus:outline-none" style="min-width: 140px;" ${(settings.type === 'presupuesto' || saleStatus === 'credito') ? 'disabled style="opacity:0.5; cursor:not-allowed;"' : ''}>CARGAR PAGO</button>
                    <!-- 9. FINALIZAR -->
                    <button id="finishBtn" class="flex-2 h-full border-2 border-primary text-primary bg-transparent rounded-lg font-bold uppercase tracking-wider text-body-md hover:bg-primary/10 transition-all shadow-sm active:scale-[0.98] focus:bg-primary focus:text-white focus:outline-none" style="min-width: 140px;">${settings.type === 'presupuesto' ? 'PRESUPUESTO' : 'FINALIZAR'}</button>
                </div>

                <!-- MOBILE FOOTER -->
                <div class="flex lg:hidden gap-sm h-full items-center justify-between">
                    ${currentMobileStep === 1 ? `
                        <div class="flex flex-col gap-3 w-full">
                            <div class="grid grid-cols-2 gap-2">
                                <button id="mobileViewHistoryBtn" class="flex flex-col items-center justify-center gap-1 rounded-xl border border-outline-variant bg-surface-container-high active:scale-95 transition-transform py-3 px-2">
                                    <span class="material-symbols-outlined text-primary" style="font-size:22px;">calendar_today</span>
                                    <span class="text-[10px] font-bold text-on-surface-variant uppercase tracking-wide leading-tight text-center">Ventas<br>del Día</span>
                                </button>
                                <button id="mobileViewReceivablesBtn" class="flex flex-col items-center justify-center gap-1 rounded-xl border border-outline-variant bg-surface-container-high active:scale-95 transition-transform py-3 px-2">
                                    <span class="material-symbols-outlined text-primary" style="font-size:22px;">account_balance_wallet</span>
                                    <span class="text-[10px] font-bold text-on-surface-variant uppercase tracking-wide leading-tight text-center">Ctas x<br>Cobrar</span>
                                </button>
                                <button id="mobileViewBudgetsBtn" class="flex flex-col items-center justify-center gap-1 rounded-xl border border-outline-variant bg-surface-container-high active:scale-95 transition-transform py-3 px-2">
                                    <span class="material-symbols-outlined text-primary" style="font-size:22px;">request_quote</span>
                                    <span class="text-[10px] font-bold text-on-surface-variant uppercase tracking-wide leading-tight text-center">Presu-<br>puestos</span>
                                </button>
                                <button id="mobileViewOrdersBtn" class="flex flex-col items-center justify-center gap-1 rounded-xl border border-outline-variant bg-surface-container-high active:scale-95 transition-transform py-3 px-2">
                                    <span class="material-symbols-outlined text-primary" style="font-size:22px;">package</span>
                                    <span class="text-[10px] font-bold text-on-surface-variant uppercase tracking-wide leading-tight text-center">Pedidos</span>
                                </button>
                            </div>
                            <button id="btnNextStep1" class="btn btn-primary w-full py-4 text-lg font-bold rounded-xl shadow-lg active:scale-95 transition-transform flex items-center justify-center gap-2">
                                SIGUIENTE <span class="material-symbols-outlined">arrow_forward</span>
                            </button>
                        </div>
                    ` : ''}
                    
                    ${currentMobileStep === 2 ? `
                        <div class="flex flex-col w-full gap-sm">
                            <div class="flex gap-sm w-full">
                                <div class="flex-1 bg-surface-container-highest rounded-xl p-sm border border-outline-variant flex flex-col items-center justify-center">
                                    <span class="text-[10px] font-bold text-outline tracking-wider mb-1 uppercase">Total USD</span>
                                    <span class="text-body-lg font-bold text-white">$ ${fmt(effectiveTotalUSD)}</span>
                                </div>
                                <div class="flex-1 bg-surface-container-highest rounded-xl p-sm border border-outline-variant flex flex-col items-center justify-center">
                                    <span class="text-[10px] font-bold text-outline tracking-wider mb-1 uppercase">Total BS</span>
                                    <span class="text-body-lg font-bold text-white">Bs. ${fmt(totalBs)}</span>
                                </div>
                            </div>
                            <button id="btnNextStep2" class="btn w-full py-4 text-md font-bold rounded-xl shadow-lg active:scale-95 transition-transform flex items-center justify-center gap-2" style="background-color: #8ab4f8; color: #0f172a;">
                                <span class="material-symbols-outlined">shopping_cart</span> IR A CARRITO (${totalItems} ITEMS)
                            </button>
                        </div>
                    ` : ''}

                    ${currentMobileStep === 3 ? `
                        <div class="flex flex-col w-full gap-sm">
                            <div class="flex gap-sm w-full">
                                <div class="flex-1 bg-surface-container-highest rounded-xl p-sm border border-outline-variant flex flex-col items-center justify-center">
                                    <span class="text-[10px] font-bold text-outline tracking-wider mb-1 uppercase">Total USD</span>
                                    <span class="text-body-lg font-bold text-white">$ ${fmt(effectiveTotalUSD)}</span>
                                </div>
                                <div class="flex-1 bg-surface-container-highest rounded-xl p-sm border border-outline-variant flex flex-col items-center justify-center">
                                    <span class="text-[10px] font-bold text-outline tracking-wider mb-1 uppercase">Total BS</span>
                                    <span class="text-body-lg font-bold text-white">Bs. ${fmt(totalBs)}</span>
                                </div>
                            </div>
                            <button id="btnNextStep3" class="btn w-full py-4 text-md font-bold rounded-xl shadow-lg active:scale-95 transition-transform flex items-center justify-center gap-2" style="background-color: #8ab4f8; color: #0f172a;">
                                <span class="material-symbols-outlined">shopping_cart</span> CONTINUAR AL PAGO (${totalItems})
                            </button>
                        </div>
                    ` : ''}

                    ${currentMobileStep === 4 ? `
                        <div class="flex flex-col w-full gap-3">
                            <div class="flex gap-2 w-full">
                                <div class="flex-1 bg-surface-container-highest rounded-xl p-3 border border-outline-variant flex flex-col items-center justify-center">
                                    <span class="text-[10px] font-bold text-outline tracking-wider mb-1 uppercase">TOTAL USD</span>
                                    <span class="text-body-lg font-bold text-white">$ ${fmt(effectiveTotalUSD)}</span>
                                </div>
                                <div class="flex-1 bg-surface-container-highest rounded-xl p-3 border border-outline-variant flex flex-col items-center justify-center">
                                    <span class="text-[10px] font-bold text-outline tracking-wider mb-1 uppercase">TOTAL BS</span>
                                    <span class="text-body-lg font-bold text-white">Bs. ${fmt(totalBs)}</span>
                                </div>
                            </div>
                            <button id="finishBtnMobile" class="btn w-full py-4 font-bold rounded-xl flex items-center justify-center gap-2 text-body-lg shadow-lg active:scale-95 transition-transform" style="background-color: #8ab4f8; color: #0f172a;">
                                <span class="material-symbols-outlined">shopping_cart_checkout</span> ${settings.type === 'presupuesto' ? 'GUARDAR PRESUPUESTO' : 'FINALIZAR TRANSACCIÓN'}
                            </button>
                        </div>
                    ` : ''}
                </div>
            </footer>


            <!-- Toast Notification -->
            <div id="toast" class="fixed bottom-container-margin left-1/2 -translate-x-1/2 bg-inverse-surface text-inverse-on-surface px-lg py-md rounded-xl shadow-2xl flex items-center gap-md transform translate-y-32 transition-transform duration-300 z-[100]">
                <span class="material-symbols-outlined text-secondary">check_circle</span>
                <span id="toastMsg" class="font-body-lg">Acción completada</span>
            </div>
        </div>
        `;

        // Restore DOM node
        if (cachedProductListElement && lastSearchState === currentSearchState) {
            const placeholder = container.querySelector('#productList-placeholder');
            if (placeholder) {
                placeholder.replaceWith(cachedProductListElement);
            }
        } else {
            cachedProductListElement = container.querySelector('#productList');
            lastSearchState = currentSearchState;
        }

        // Clock and Date
        const clockSpan = container.querySelector('#clockSpan');
        const dateSpan = container.querySelector('#dateSpan');
        if (clockSpan && dateSpan) {
            const now = new Date();
            clockSpan.textContent = now.toLocaleTimeString('es-VE', { hour: '2-digit', minute: '2-digit' });
            dateSpan.textContent = now.toLocaleDateString('es-VE');
        }

        // Bind events
        const navHomeLogic = () => {
            const navHome = document.getElementById('navHome');
            if (navHome) {
                navHome.click();

            } else {
                window.location.hash = '#dashboard';
            }
        };
        container.querySelector('#backToDashboardBtn')?.addEventListener('click', navHomeLogic);
        container.querySelector('#backToDashboardBtn2')?.addEventListener('click', navHomeLogic);

        container.querySelector('#viewHistoryBtn')?.addEventListener('click', async () => {
            historyFilter = 'ventas';
            currentView = 'history';
            await fetchDailySales();
            render();
        });

        container.querySelector('#viewReceivablesBtn')?.addEventListener('click', () => {
            window.lastViewBeforeReceivables = 'ventas';
            const navCobros = document.getElementById('navCobros');
            if (navCobros) navCobros.click();
        });

        container.querySelector('#viewBudgetsBtn')?.addEventListener('click', async () => {
            historyFilter = 'presupuestos';
            currentView = 'history';
            await fetchDailySales();
            render();
        });

        container.querySelector('#viewOrdersBtn')?.addEventListener('click', async () => {
            currentView = 'orders';
            await loadPedidos();
            render();
        });

        // Mobile Nav events
        container.querySelector('#mobileViewHistoryBtn')?.addEventListener('click', async () => {
            historyFilter = 'ventas';
            currentView = 'history';
            await fetchDailySales();
            render();
        });
        container.querySelector('#mobileViewReceivablesBtn')?.addEventListener('click', () => {
            window.lastViewBeforeReceivables = 'ventas';
            const navCobros = document.getElementById('navCobros');
            if (navCobros) navCobros.click();
        });
        container.querySelector('#mobileViewBudgetsBtn')?.addEventListener('click', async () => {
            historyFilter = 'presupuestos';
            currentView = 'history';
            await fetchDailySales();
            render();
        });
        container.querySelector('#mobileViewOrdersBtn')?.addEventListener('click', async () => {
            currentView = 'orders';
            await loadPedidos();
            render();
        });

        function goForwardStep(step) {
            history.pushState({ salesStep: step }, "", window.location.hash);
            currentMobileStep = step;
            render();
        }
        
        function goBackwardStep(fallbackStep) {
            history.pushState({ salesStep: fallbackStep }, "", window.location.hash);
            currentMobileStep = fallbackStep;
            render();
        }

        container.querySelector('#btnNextStep1')?.addEventListener('click', () => {
            if (settings.type === 'pedido' && !deliveryDate) {
                showCustomAlert("Fecha de Entrega Requerida", "Debe seleccionar una fecha de entrega para continuar con el pedido.");
                return;
            }
            goForwardStep(2);
        });
        container.querySelector('#btnNextStep2')?.addEventListener('click', () => goForwardStep(3));
        container.querySelector('#btnNextStep3')?.addEventListener('click', () => goForwardStep(4));
        
        container.querySelector('#btnBackFromStep2')?.addEventListener('click', () => goBackwardStep(1));
        container.querySelector('#btnPrevStep3')?.addEventListener('click', () => goBackwardStep(2));
        container.querySelector('#btnBackFromStep3')?.addEventListener('click', () => goBackwardStep(2));
        container.querySelector('#btnPrevStep4')?.addEventListener('click', () => goBackwardStep(3));
        container.querySelector('#btnBackFromStep4')?.addEventListener('click', () => goBackwardStep(3));

        let searchTimeout;
        const searchInput = container.querySelector('#productSearch');
        if (searchInput) {
            searchInput.addEventListener('input', (e) => {
                const rawVal = e.target.value.toLowerCase();
                
                // Atajo para Cliente
                if (rawVal === 'cc') {
                    e.target.value = '';
                    searchProductTerm = '';
                    const clientInput = container.querySelector('#clientSearch');
                    if (clientInput) {
                        clientInput.focus();
                        clientInput.select();
                    }
                    return; // Detenemos la búsqueda
                }
                
                // Atajo para Pagar
                if (rawVal === 'pp') {
                    e.target.value = '';
                    searchProductTerm = '';
                    const payBtn = container.querySelector('#openPaymentModalBtn');
                    if (payBtn) payBtn.focus();
                    return;
                }
                
                // Atajo para Finalizar
                if (rawVal === 'ff') {
                    e.target.value = '';
                    searchProductTerm = '';
                    const processBtn = container.querySelector('#finishBtn');
                    if (processBtn && !processBtn.disabled) processBtn.focus();
                    return;
                }

                clearTimeout(searchTimeout);
                searchTimeout = setTimeout(() => {
                    searchProductTerm = rawVal;
                    const productGrid = container.querySelector('#productList');
                    if (productGrid) {
                        const gridInner = productGrid.querySelector('.grid');
                        if (gridInner) {
                            gridInner.innerHTML = renderProductList();
                            attachProductClickEvents();
                            cachedProductListElement = productGrid;
                            lastSearchState = searchProductTerm.trim() !== '' ? 'searching' : 'idle';
                            return;
                        }
                    }
                    render();
                }, 300);
            });

            searchInput.addEventListener('keydown', (e) => {
                if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    const firstCard = container.querySelector('.product-card');
                    if (firstCard) firstCard.focus();
                } else if (e.key === 'Enter') {
                    e.preventDefault();
                    const firstCard = container.querySelector('.product-card');
                    if (firstCard) firstCard.click();
                }
            });
            
            // Auto-focus on render (only desktop)
            setTimeout(() => {
                if (document.activeElement !== searchInput && window.innerWidth >= 1024) {
                    searchInput.focus();
                    const val = searchInput.value;
                    searchInput.value = '';
                    searchInput.value = val;
                }
            }, 50);
        }

        container.querySelector('#pauseSaleBtn')?.addEventListener('click', pauseCurrentSale);
        container.querySelector('#recoverSaleBtn')?.addEventListener('click', showPausedSalesModal);

        container.querySelector('#saleType')?.addEventListener('change', (e) => { 
            const newType = e.target.value;
            if (newType !== settings.type && !convertingBudgetId) {
                deliveryDate = '';
            }
            settings.type = newType;
            if (settings.type !== 'venta' && selectedClient && selectedClient.id === 'GENERICO') {
                selectedClient = null;
            } else if (settings.type === 'venta' && !selectedClient) {
                selectedClient = CLIENTE_GENERICO;
            }
            render(); 
        });
        container.querySelector('#saleTarget')?.addEventListener('change', (e) => {
            if (settings.priceType === 'precioMayor') {
                settings.target = 'mayor';
            } else {
                settings.target = e.target.value;
            }
            render();
        });
        const initDeliveryPicker = (inputEl) => {
            if (typeof flatpickr === 'undefined' || !inputEl) return;
            const opts = {
                dateFormat: "d/m/Y",
                minDate: "today",
                locale: "es",
                allowInput: false,
                onChange: function(selectedDates) {
                    if (selectedDates.length > 0) {
                        const d = selectedDates[0];
                        const yy = d.getFullYear();
                        const mm = String(d.getMonth() + 1).padStart(2, '0');
                        const dd = String(d.getDate()).padStart(2, '0');
                        deliveryDate = `${yy}-${mm}-${dd}`;
                    } else {
                        deliveryDate = '';
                    }
                }
            };
            if (deliveryDate) {
                const parts = deliveryDate.split('-');
                if (parts.length === 3) {
                    opts.defaultDate = new Date(parts[0], parts[1] - 1, parts[2]);
                }
            }
            flatpickr(inputEl, opts);
        };
        initDeliveryPicker(container.querySelector('#deliveryDateInput'));
        initDeliveryPicker(container.querySelector('#deliveryDateInputMobile'));
        
        container.querySelector('#priceType')?.addEventListener('change', (e) => {
            settings.priceType = e.target.value;
            if (settings.priceType === 'precioMayor') {
                settings.target = 'mayor';
            } else if (settings.priceType === 'precioDetal') {
                settings.target = 'detal';
            }
            cart = cart.map(item => {
                const prod = products.find(p => p.id === item.id);
                const newPrice = getPrice(prod);
                return { ...item, price: newPrice, total: newPrice * item.qty };
            });
            render();
        });
        container.querySelector('#saleStatus')?.addEventListener('change', (e) => {
            const newStatus = e.target.value;
            settings.status = newStatus;

            if (newStatus === 'abono' || newStatus === 'credito') {
                // Si elige crédito/abono, quitamos al cliente genérico para obligar a buscar uno real
                if (selectedClient && selectedClient.id === 'GENERICO') {
                    selectedClient = null;
                    showToast("Seleccione un cliente para ventas a Crédito/Abono", true);
                }
            } else if (newStatus === 'contado') {
                // Si vuelve a contado y no hay cliente, ponemos al Genérico
                if (!selectedClient && settings.type === 'venta') {
                    selectedClient = CLIENTE_GENERICO;
                }
            }
            render();
        });

        container.querySelector('#pullDebtBtn')?.addEventListener('click', () => {
            if (clientDebt > 0 && !includeOldDebt) {
                showConfirmModal("Cargar Deuda Previa", `¿Desea agregar la deuda de $${fmt(clientDebt)} a esta cuenta?`, () => {
                    includeOldDebt = true;
                    render();
                }, "Sí, Cargar", "Cancelar");
            }
        });

        container.querySelector('#cancelCartBtn')?.addEventListener('click', () => {
            showConfirmModal("Cancelar Venta", "¿Está seguro que desea cancelar esta venta y vaciar el carrito?", () => {
                cart = []; payments = []; selectedClient = settings.type === 'venta' ? CLIENTE_GENERICO : null; clientDebt = 0; includeOldDebt = false; deliveryDate = ''; convertingBudgetId = null; settings.status = 'contado';
                sessionStorage.removeItem('sales_temp_state');
                render();
            }, "Sí, Cancelar", "No, Volver");
        });

        container.querySelector('#cancelCartBtnMobile')?.addEventListener('click', () => {
            const btn = container.querySelector('#cancelCartBtn');
            if (btn) btn.click();
        });

        // Client search logic
        const clientSearch = container.querySelector('#clientSearch');
        const clientResults = container.querySelector('#clientResults');
        if (clientSearch) {
            clientSearch.addEventListener('input', (e) => {
                const term = e.target.value.toLowerCase();
                if (term.length < 2) {
                    clientResults.style.display = 'none';
                    return;
                }
                const termClean = term.replace(/[-.]/g, '');
                const isNumeric = /^[a-z]?\d+$/.test(termClean);

                const filtered = clients.filter(c => {
                    if (isNumeric) {
                        const idClean = (c.id || '').toLowerCase().replace(/[-.]/g, '');
                        const idDigits = (c.id || '').replace(/\D/g, '');
                        const phoneClean = (c.phone || '').replace(/\D/g, '');
                        const termDigits = term.replace(/\D/g, '');
                        
                        return idClean.startsWith(termClean) || 
                               (termDigits && idDigits.startsWith(termDigits)) || 
                               (termDigits.length > 2 && phoneClean.includes(termDigits));
                    } else {
                        return c.fullName && c.fullName.toLowerCase().includes(term);
                    }
                });
            
                if (filtered.length > 0) {
                    clientResults.innerHTML = filtered.map(c => `
                        <div class="client-option p-sm hover:bg-surface-variant cursor-pointer border-b border-outline-variant last:border-0 focus:outline-none focus:bg-surface-variant focus:ring-2 focus:ring-primary" data-id="${c.id}" tabindex="0">
                            <p class="font-bold text-on-surface">${c.fullName}</p>
                            <p class="text-label-sm text-outline">${c.id} | ${c.phone || 'Sin tel.'}</p>
                        </div>
                    `).join('');
                } else {
                    clientResults.innerHTML = `
                        <div class="create-client-option p-sm hover:bg-surface-variant cursor-pointer border-b border-outline-variant text-primary flex items-center gap-2 focus:outline-none focus:bg-surface-variant focus:ring-2 focus:ring-primary" tabindex="0">
                            <span class="material-symbols-outlined">person_add</span>
                            <p class="font-bold">Crear nuevo cliente: "${e.target.value}"</p>
                        </div>
                    `;
                }
            
                clientResults.style.display = 'block';
            
                container.querySelectorAll('.client-option').forEach(opt => {
                    opt.addEventListener('click', async () => {
                        const selected = clients.find(c => c.id === opt.dataset.id);
                        selectedClient = selected;
                        clientSearch.value = selected.fullName;
                        clientResults.style.display = 'none';
                        clientDebt = await calculateClientDebt(selected.id);
                        render();
                    });
                });
                
                const createOpt = container.querySelector('.create-client-option');
                if (createOpt) {
                    createOpt.addEventListener('click', () => {
                        const currentSearch = clientSearch.value;
                        renderClients(container, (newClient) => {
                            if (newClient) {
                                if (!clients.some(c => c.id === newClient.id)) clients.push(newClient);
                                selectedClient = newClient;
                                clientDebt = 0;
                            }
                            render();
                        }, currentSearch);
                    });
                }
            });

            clientSearch.addEventListener('keydown', (e) => {
                if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    const firstResult = container.querySelector('.client-option, .create-client-option');
                    if (firstResult) firstResult.focus();
                } else if (e.key === 'Enter') {
                    e.preventDefault();
                    const firstResult = container.querySelector('.client-option, .create-client-option');
                    if (firstResult) firstResult.click();
                }
            });

            document.addEventListener('click', (e) => {
                if (clientSearch && !clientSearch.contains(e.target) && !clientResults.contains(e.target)) {
                    clientResults.style.display = 'none';
                }
            });
        }

        container.querySelector('#removeClientBtn')?.addEventListener('click', () => {
            selectedClient = null;
            clientDebt = 0;
            includeOldDebt = false;
            render();
            setTimeout(() => container.querySelector('#clientSearch')?.focus(), 0);
        });

        container.querySelector('#createNewClientBtn')?.addEventListener('click', () => {
            const currentSearch = container.querySelector('#clientSearch')?.value || '';
            renderClients(container, (newClient) => {
                if (newClient) {
                    if (!clients.some(c => c.id === newClient.id)) clients.push(newClient);
                    selectedClient = newClient;
                    clientDebt = 0;
                }
                render();
            }, currentSearch);
        });

        const handleEditQty = (index) => {
            const item = cart[index];
            const p = products.find(prod => prod.id === item.id);
            if (!p) return;
            showProductSaleModal(p, (qty, unit, extras) => {
                const price = getPrice(p);
                const isBox = (unit === p.purchaseUnit && unit !== p.stockUnit);
                const unitContent = isBox ? (parseFloat(p.purchaseToStockQty) || 1) : 1;
                const realQty = qty * unitContent;
                
                const extraTotal = (extras || []).reduce((sum, e) => sum + e.price, 0);
                const totalUnitPrice = price + extraTotal;

                item.qty = qty;
                item.sellUnit = unit;
                item.unitContent = unitContent;
                item.realQty = realQty;
                item.total = realQty * totalUnitPrice;
                item.extras = extras || [];
                render();
            }, item.qty, item.sellUnit, item.extras);
        };

        container.querySelectorAll('.edit-qty').forEach(btn => {
            btn.addEventListener('click', (e) => {
                if (e.target.closest('.btn-remove')) return;
                const index = parseInt(btn.dataset.index);
                handleEditQty(index);
            });
            btn.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    const index = parseInt(btn.dataset.index);
                    handleEditQty(index);
                }
            });
        });

        attachProductClickEvents();

        container.querySelectorAll('.btn-remove').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const index = parseInt(btn.dataset.index);
                cart.splice(index, 1);
                render();
            });
        });

        container.querySelector('.btn-remove-debt')?.addEventListener('click', (e) => {
            e.stopPropagation();
            includeOldDebt = false;
            render();
        });

        // Payment and Finish actions
        const handleOpenPayment = () => {
            if (settings.type === 'pedido' && !deliveryDate) {
                showCustomAlert("Fecha de Entrega Requerida", "Debe seleccionar una fecha de entrega antes de cargar un pago al pedido.");
                return;
            }
            if (!selectedClient && settings.type !== 'presupuesto') {
                showToast("Debe seleccionar un cliente primero", true);
                return;
            }
            showPaymentModal(effectiveTotalUSD);
        };

        const handleFinishSale = () => {
            if (!cart || cart.length === 0) {
                showCustomAlert("Error", "El carrito está vacío. No se puede procesar una venta sin productos.");
                return;
            }
            if (settings.type === 'pedido' && !deliveryDate) {
                showCustomAlert("Fecha de Entrega Requerida", "Debe seleccionar una fecha de entrega antes de finalizar el pedido.");
                return;
            }
            if (!selectedClient) {
                showToast("Debe seleccionar un cliente primero", true);
                return;
            }
            const statusSelect = container.querySelector('#saleStatus');
            const status = settings.status || statusSelect?.value || 'contado';
            // Validación de seguridad
            if (selectedClient && selectedClient.id === 'GENERICO' && (status === 'credito' || status === 'abono')) {
                showCustomAlert("Error", "El Cliente Genérico solo puede tener ventas de Contado. Seleccione un cliente real.");
                return;
            }
            if ((status === 'contado' || status === 'abono') && payments.length === 0 && settings.type !== 'presupuesto' && settings.type !== 'pedido') {
                showToast("Debe registrar al menos un pago", true);
                return;
            }
            processSale(currentRemainingUSD);
        };

        if (currentMobileStep === 4) {
            container.querySelectorAll('.step4-curr-btn').forEach(btn => {
                btn.addEventListener('click', () => {
                    activePayCurrency = btn.dataset.curr;
                    activePayMethod = '';
                    payAmountVal = ''; // Reset amount so it auto-fills with the new currency
                    render();
                });
            });

            container.querySelectorAll('.step4-method-btn').forEach(btn => {
                btn.addEventListener('click', () => {
                    activePayMethod = btn.dataset.method;
                    if (activePayMethod === 'BILLETERA') {
                        let totalPaid = 0;
                        payments.forEach(px => totalPaid += getPaymentUSD(px));
                        let currRem = Math.max(0, effectiveTotalUSD - totalPaid);
                        
                        let walletUsedUSD = 0;
                        payments.forEach(px => {
                            if (px.method === 'BILLETERA' && px.amount > 0) {
                                walletUsedUSD += getPaymentUSD(px);
                            }
                        });
                        const availWalletUSD = selectedClient && selectedClient.id !== '0' && selectedClient.walletBalance ? (selectedClient.walletBalance - walletUsedUSD) : 0;
                        
                        const walletMaxUSD = availWalletUSD;
                        const walletMax = activePayCurrency === 'USD' ? walletMaxUSD : walletMaxUSD * bcvRate;
                        const currRemLocal = activePayCurrency === 'USD' ? currRem : currRem * bcvRate;
                        let parsedAmount = Math.min(currRemLocal, walletMax);
                        payAmountVal = fmt(parsedAmount);
                    }
                    render();
                });
            });

            const amountInput = container.querySelector('#step4PayAmount');
            if (amountInput) {
                amountInput.addEventListener('input', (e) => {
                    let val = e.target.value.replace(/\D/g, '');
                    if (!val) val = '0';
                    const num = parseInt(val, 10) / 100;
                    payAmountVal = num.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
                    e.target.value = payAmountVal;
                });
                amountInput.addEventListener('change', (e) => { payAmountVal = e.target.value; });
            }

            const refInput = container.querySelector('#step4PayRef');
            if (refInput) {
                refInput.addEventListener('input', (e) => {
                    payRefVal = e.target.value;
                });
            }

            const parseNum = (str) => {
                if (!str) return 0;
                return parseFloat(str.replace(/\./g, '').replace(',', '.'));
            };

            container.querySelector('#step4AddPaymentBtn')?.addEventListener('click', () => {
                const amount = parseNum(payAmountVal);
                if (amount <= 0) {
                    showToast("Ingrese un monto válido", true);
                    return;
                }
                if (!activePayMethod) {
                    showToast("Seleccione un método de pago", true);
                    return;
                }
                const isElectronic = ['PAGO_MOVIL', 'TRANSFERENCIA', 'ZELLE', 'PAYPAL', 'BINANCE'].includes(activePayMethod);
                if (isElectronic && !payRefVal.trim()) {
                    showToast("Ingrese el número de referencia", true);
                    return;
                }

                payments.push({
                    currency: activePayCurrency,
                    method: activePayMethod,
                    amount: amount,
                    ref: isElectronic ? payRefVal.trim() : '',
                    rate: bcvRate
                });

                payAmountVal = '';
                payRefVal = '';
                activePayMethod = '';
                render();
            });

            container.querySelectorAll('.step4-btn-rem-pay').forEach(btn => {
                btn.addEventListener('click', () => {
                    const idx = parseInt(btn.dataset.index);
                    payments.splice(idx, 1);
                    render();
                });
            });

            container.querySelector('#step4AddChangeBtn')?.addEventListener('click', () => {
                const currency = container.querySelector('#step4ChangeCurrency')?.value || 'BS';
                const amount = parseNum(container.querySelector('#step4ChangeAmount')?.value || '0');

                if (amount > 0) {
                    payments.push({
                        currency: currency,
                        method: 'EFECTIVO',
                        amount: -amount,
                        ref: '',
                        rate: bcvRate
                    });
                    render();
                }
            });

            container.querySelector('#step4SaveWalletBtn')?.addEventListener('click', () => {
                let totalP = 0;
                payments.forEach(px => totalP += getPaymentUSD(px));
                const rem = effectiveTotalUSD - totalP;
                const amount = -rem;
                if (amount > 0) {
                    payments.push({
                        currency: 'USD',
                        method: 'BILLETERA',
                        amount: -amount,
                        ref: '',
                        rate: 1,
                        isChange: true,
                        isWallet: true
                    });
                    render();
                }
            });

            const step4CurrSelect = container.querySelector('#step4ChangeCurrency');
            const step4ChangeInput = container.querySelector('#step4ChangeAmount');
            if (step4CurrSelect && step4ChangeInput) {
                step4CurrSelect.addEventListener('change', (e) => {
                    let totalP = 0;
                    payments.forEach(px => totalP += getPaymentUSD(px));
                    const rem = effectiveTotalUSD - totalP;
                    if (e.target.value === 'BS') {
                        step4ChangeInput.value = fmt(-rem * bcvRate);
                    } else {
                        step4ChangeInput.value = fmt(-rem);
                    }
                });
                
                step4ChangeInput.addEventListener('input', (e) => {
                    let val = e.target.value.replace(/\D/g, '');
                    if (!val) val = '0';
                    const num = parseInt(val, 10) / 100;
                    e.target.value = num.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
                });
            }
        }

        container.querySelector('#openPaymentModalBtn')?.addEventListener('click', handleOpenPayment);
        container.querySelector('#openPaymentModalBtnMobile')?.addEventListener('click', handleOpenPayment);
        
        container.querySelector('#finishBtn')?.addEventListener('click', handleFinishSale);
        container.querySelector('#finishBtnMobile')?.addEventListener('click', handleFinishSale);
    }
    function showProductSaleModal(product, callback, initialQty = 1, initialUnit = null, initialExtras = []) {
        const modal = document.createElement('div');
        modal.className = "fixed inset-0 bg-black/80 backdrop-blur-sm z-[2000] flex items-start sm:items-center justify-center p-4 sm:p-md pt-12 sm:pt-0 animate-in fade-in overflow-y-auto";
        
        const sellU = product.stockUnit || 'Unidad';
        const purchU = product.purchaseUnit || 'Caja';
        const currentUnit = initialUnit || sellU;

        const isReceta = product.category === 'RECETA';
        let extrasAvailable = [];
        let extrasHtml = '';
        if (isReceta) {
            extrasAvailable = products.filter(p => p.category?.toUpperCase() === 'EXTRAS' || p.category?.toUpperCase() === 'EXTRA');
            if (extrasAvailable.length > 0) {
                extrasHtml = `
                <div class="form-group mt-sm">
                    <label class="text-label-bold font-label-bold text-outline uppercase">Extras (Opcional)</label>
                    <div class="flex flex-col gap-xs mt-xs max-h-32 overflow-y-auto custom-scrollbar">
                        ${extrasAvailable.map(ext => {
                            const isChecked = initialExtras.find(e => e.id === ext.id) ? 'checked' : '';
                            return `
                            <label class="flex items-center gap-sm p-xs bg-surface-container-high rounded border border-outline-variant cursor-pointer hover:border-primary transition-colors">
                                <input type="checkbox" class="extra-checkbox accent-primary" value="${ext.id}" ${isChecked}>
                                <span class="text-body-sm flex-1 truncate">${ext.name}</span>
                                <span class="text-label-bold text-primary">+$${fmt(getPrice(ext))}</span>
                            </label>
                            `;
                        }).join('')}
                    </div>
                </div>
                `;
            } else {
                extrasHtml = `<div class="form-group mt-sm text-label-sm text-outline italic">No hay extras disponibles (Cree productos con categoría 'EXTRAS')</div>`;
            }
        }

        modal.innerHTML = `
            <div class="bg-surface-container border border-outline-variant rounded-xl w-full max-w-sm p-4 sm:p-lg shadow-2xl flex flex-col gap-3 sm:gap-md">
                <h3 class="text-headline-md font-bold text-primary">${product.name}</h3>
                
                <div class="form-group">
                    <label class="text-label-bold font-label-bold text-outline uppercase">Tipo de Venta</label>
                    <select id="saleUnitType" class="w-full bg-surface-container-high border border-outline-variant rounded-lg text-body-md mt-xs text-on-surface px-sm py-2 focus:ring-1 focus:ring-primary focus:border-primary transition-all outline-none">
                        <option value="${sellU}" ${currentUnit === sellU ? 'selected' : ''}>🔄 ${sellU.toUpperCase()}</option>
                        ${sellU.toLowerCase() !== purchU.toLowerCase() ? `<option value="${purchU}" ${currentUnit === purchU ? 'selected' : ''}>📦 ${purchU.toUpperCase()}</option>` : ''}
                    </select>
                </div>
                
                ${extrasHtml}

                <div class="form-group">
                    <label class="text-label-bold font-label-bold text-outline uppercase">Cantidad</label>
                    <input type="text" autocomplete="one-time-code" autocorrect="off" autocapitalize="off" spellcheck="false" inputmode="numeric" id="saleQty" class="w-full bg-surface-container-high border border-outline-variant rounded-lg text-body-md mt-xs text-on-surface px-sm py-2 font-bold focus:ring-1 focus:ring-primary focus:border-primary transition-all outline-none" value="">
                </div>

                <div class="flex gap-md mt-sm pt-md border-t border-outline-variant">
                    <button id="cancelModalBtn" class="flex-1 bg-surface-variant text-primary border border-primary rounded-lg font-bold py-2 hover:bg-primary/10 transition-colors">CANCELAR</button>
                    <button id="confirmModalBtn" class="flex-1 bg-primary text-white rounded-lg font-bold py-2 hover:bg-primary/90 transition-colors">AÑADIR</button>
                </div>
            </div>
        `;
        
        document.body.appendChild(modal);

        // Autofocus and format for ATM styling
        const qtyInput = modal.querySelector('#saleQty');
        
        const initialVal = parseFloat(initialQty) || 1;
        qtyInput.value = initialVal.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        
        qtyInput.addEventListener('input', (e) => {
            let val = e.target.value.replace(/\D/g, '');
            if (!val) val = '0';
            const num = parseInt(val, 10) / 100;
            e.target.value = num.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        });

        qtyInput.addEventListener('click', () => {
            qtyInput.value = '';
        });

        setTimeout(() => { 
            qtyInput.focus(); 
            // Select text if we don't clear, but since we clear on click, we don't necessarily need select here. 
            // However, focus() triggers when modal opens, we might just clear it immediately or keep it highlighted?
            // If we clear it immediately, they can't just hit enter for 1. Let's keep the initial value but highlight it.
            // On click, clear it.
            qtyInput.select();
        }, 100);

        qtyInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') modal.querySelector('#confirmModalBtn').click();
        });

        modal.querySelector('#cancelModalBtn').onclick = () => { modal.remove(); };
        modal.querySelector('#confirmModalBtn').onclick = () => {
            const cleanStr = qtyInput.value.replace(/\./g, '').replace(',', '.');
            const qty = parseFloat(cleanStr) || 1;
            const unit = modal.querySelector('#saleUnitType').value;
            
            const selectedExtras = [];
            modal.querySelectorAll('.extra-checkbox:checked').forEach(cb => {
                const ext = extrasAvailable.find(e => e.id === cb.value);
                if (ext) {
                    selectedExtras.push({ id: ext.id, name: ext.name, price: getPrice(ext) });
                }
            });

            modal.remove();
            callback(qty, unit, selectedExtras);
        };
    }

    function showPaymentModal(remainingUSD) {
        const modal = document.createElement('div');
        modal.className = "fixed inset-0 bg-black/80 backdrop-blur-sm z-[2000] flex items-center justify-center p-md animate-in fade-in";
    
        // Default currency to empty so user has to select it
        activePayCurrency = '';
        const amountBS = remainingUSD * bcvRate;
    
        modal.innerHTML = `
            <div class="bg-surface-container border border-outline-variant rounded-xl w-full max-w-lg p-lg shadow-2xl flex flex-col gap-md">
                <div class="flex justify-between items-center border-b border-outline-variant pb-sm">
                    <h3 class="text-headline-md font-bold text-primary">Cargar Pago</h3>
                    <button id="closePayModal" class="material-symbols-outlined text-outline hover:text-error transition-colors">close</button>
                </div>
            
                <div class="grid grid-cols-2 gap-md">
                    <div class="col-span-2 form-group">
                        <label class="text-label-bold font-label-bold text-outline uppercase">Moneda</label>
                        <div class="flex gap-sm mt-xs" id="currencyGroup">
                            <button class="pay-currency-btn flex-1 py-2 rounded-lg font-bold border transition-all bg-surface-container-high border-outline-variant text-on-surface hover:bg-surface-variant focus:outline-none focus:border-primary focus:text-primary focus:bg-primary/5" data-value="BS">Bolívares (Bs)</button>
                            <button class="pay-currency-btn flex-1 py-2 rounded-lg font-bold border transition-all bg-surface-container-high border-outline-variant text-on-surface hover:bg-surface-variant focus:outline-none focus:border-primary focus:text-primary focus:bg-primary/5" data-value="USD">Dólares ($)</button>
                        </div>
                        <input type="hidden" id="payCurrency" value="${activePayCurrency}">
                    </div>
                    <div class="col-span-2 form-group">
                        <label class="text-label-bold font-label-bold text-outline uppercase">Método</label>
                        <div class="flex flex-wrap gap-sm mt-xs pb-1" id="methodGroup">
                        </div>
                        <input type="hidden" id="payMethod" value="">
                    </div>
                    <div class="col-span-2 sm:col-span-1 form-group">
                        <label class="text-label-bold font-label-bold text-outline uppercase">Monto</label>
                        <input type="text" id="payAmount" class="w-full bg-surface-container-high border border-outline-variant rounded-lg text-body-md mt-xs text-on-surface px-sm py-2 font-bold focus:ring-1 focus:ring-primary focus:border-primary transition-all outline-none" value="">
                    </div>
                    <div class="form-group" id="payRefGroup" style="display: none;">
                        <label class="text-label-bold font-label-bold text-outline uppercase">Referencia</label>
                        <input type="text" id="payRef" class="w-full bg-surface-container-high border border-outline-variant rounded-lg text-body-md mt-xs text-on-surface px-sm py-2 focus:ring-1 focus:ring-primary focus:border-primary transition-all outline-none" placeholder="Ej. 1234">
                    </div>
                </div>
            
                <div class="mt-sm">
                    <h4 class="text-label-sm uppercase text-outline mb-xs border-b border-outline-variant pb-xs">Pagos Actuales</h4>
                    <div id="paymentsList" class="flex flex-col gap-xs max-h-32 overflow-y-auto hide-scrollbar">
                        ${payments.length === 0 ? '<p class="text-body-md text-outline text-center py-2">Ninguno</p>' : ''}
                    </div>
                </div>

                <div id="changeSection" class="mt-sm" style="display: none;">
                    <div class="bg-surface-container-highest rounded-lg border border-outline-variant border-l-4 border-l-green-500 p-md flex flex-col mb-sm shadow-md">
                        <span class="text-label-md font-bold uppercase text-on-surface mb-xs">Vuelto a Entregar</span>
                        <div class="flex flex-col gap-0">
                            <span class="text-headline-sm font-bold text-green-400" id="vueltoUSD">$ 0,00</span>
                            <span class="text-headline-sm font-bold text-green-400" id="vueltoBS">Bs 0,00</span>
                        </div>
                    </div>
                    <div class="grid grid-cols-2 gap-sm">
                        <div class="form-group">
                            <label class="text-[10px] font-label-bold text-white uppercase">Entregado en Bs</label>
                            <input type="text" id="changeGivenBs" class="w-full bg-surface-container-high border border-outline-variant rounded-lg text-body-md mt-xs text-on-surface px-sm py-2 font-bold focus:ring-1 focus:ring-green-500 focus:border-green-500 outline-none" value="">
                        </div>
                        <div class="form-group">
                            <label class="text-[10px] font-label-bold text-white uppercase">Entregado en $</label>
                            <input type="text" id="changeGivenUSD" class="w-full bg-surface-container-high border border-outline-variant rounded-lg text-body-md mt-xs text-on-surface px-sm py-2 font-bold focus:ring-1 focus:ring-green-500 focus:border-green-500 outline-none" value="">
                        </div>
                    </div>
                    <button id="addChangeBtn" class="w-full mt-sm bg-surface-variant text-green-400 border border-green-500/30 rounded-lg font-bold py-2 hover:bg-green-500/10 transition-colors uppercase text-sm">Registrar Vuelto</button>
                    ${(selectedClient && selectedClient.id !== '0') ? `
                        <button id="saveWalletBtn" class="w-full mt-2 bg-green-500/10 text-green-400 border border-green-500/30 rounded-lg font-bold py-2 hover:bg-green-500/20 transition-colors uppercase text-sm">💰 Guardar en Billetera</button>
                    ` : ''}
                </div>

                <div class="flex gap-md mt-sm pt-md border-t border-outline-variant">
                    <button id="addPaymentBtn" class="flex-1 bg-surface-variant text-primary border border-primary rounded-lg font-bold py-2 hover:bg-primary/10 transition-colors">AÑADIR PAGO</button>
                    <button id="donePayBtn" class="flex-1 bg-primary text-white rounded-lg font-bold py-2 hover:bg-primary/90 transition-colors">LISTO</button>
                </div>
            </div>
        `;
    
        document.body.appendChild(modal);

        const payCurrency = modal.querySelector('#payCurrency');
        const payMethod = modal.querySelector('#payMethod');
        const payAmount = modal.querySelector('#payAmount');
        const payRefGroup = modal.querySelector('#payRefGroup');
        const payRef = modal.querySelector('#payRef');
        const paymentsList = modal.querySelector('#paymentsList');

        const renderPaymentsList = () => {
            if(payments.length === 0) {
                paymentsList.innerHTML = '<p class="text-body-md text-outline text-center py-2">Ninguno</p>';
                return;
            }
            paymentsList.innerHTML = payments.map((p, i) => {
                const isVuelto = p.amount < 0;
                const label = isVuelto ? `VUELTO (${p.method.replace('_', ' ')})` : `${p.method.replace('_', ' ')} ${p.ref ? '(#'+p.ref+')' : ''}`;
                const color = isVuelto ? 'text-green-400' : 'text-primary';
                return `
                <div class="flex justify-between items-center p-xs bg-surface-container-highest rounded border border-outline-variant ${isVuelto ? 'border-l-4 border-l-green-400' : ''}">
                    <span class="text-label-sm font-bold ${isVuelto ? 'text-green-400' : ''}">${label}</span>
                    <div class="flex items-center gap-sm">
                        <span class="text-label-sm ${color} font-bold">${p.currency} ${fmt(Math.abs(p.amount))}</span>
                        <button class="material-symbols-outlined text-error hover:text-error/80 text-[18px] btn-rem-pay" data-index="${i}">close</button>
                    </div>
                </div>
            `}).join('');
        
            modal.querySelectorAll('.btn-rem-pay').forEach(b => {
                b.onclick = () => {
                    payments.splice(parseInt(b.dataset.index), 1);
                    renderPaymentsList();
                    // update original remaining
                    let paid = 0;
                    payments.forEach(px => paid += getPaymentUSD(px));
                    const newRem = Math.max(0, (includeOldDebt ? remainingUSD : remainingUSD) - paid);
                    updatePayMethods(newRem);
                };
            });
        };

        const currencyGroupBtns = Array.from(modal.querySelectorAll('.pay-currency-btn'));
        currencyGroupBtns.forEach((btn, index) => {
            btn.onclick = () => {
                payCurrency.value = btn.dataset.value;
                activePayCurrency = payCurrency.value;
                currencyGroupBtns.forEach(b => {
                    if (b.dataset.value === payCurrency.value) {
                        b.className = "pay-currency-btn flex-1 py-2 rounded-lg font-bold border transition-all bg-primary text-white border-primary focus:outline-none focus:ring-2 focus:ring-primary focus:ring-offset-1";
                    } else {
                        b.className = "pay-currency-btn flex-1 py-2 rounded-lg font-bold border transition-all bg-surface-container-high border-outline-variant text-on-surface hover:bg-surface-variant focus:outline-none focus:border-primary focus:text-primary focus:bg-primary/5";
                    }
                });
                let paid = 0;
                payments.forEach(px => paid += getPaymentUSD(px));
                const rem = Math.max(0, remainingUSD - paid);
                updatePayMethods(rem, true);
                
                // Keyboard flow: Focus first method after selecting currency
                setTimeout(() => {
                    const firstMethod = modal.querySelector('.pay-method-btn');
                    if (firstMethod) firstMethod.focus();
                }, 50);
            };
            
            // Allow selecting currency with Enter and navigating with arrows
            btn.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    btn.click();
                } else if (e.key === 'ArrowRight') {
                    e.preventDefault();
                    if (index < currencyGroupBtns.length - 1) currencyGroupBtns[index + 1].focus();
                } else if (e.key === 'ArrowLeft') {
                    e.preventDefault();
                    if (index > 0) currencyGroupBtns[index - 1].focus();
                }
            });
        });

        const updatePayMethods = (currRem, resetAmount = true) => {
            const currency = payCurrency.value;
            let methods = [];

            let walletUsedUSD = 0;
            payments.forEach(px => {
                if (px.method === 'BILLETERA' && px.amount > 0) {
                    walletUsedUSD += getPaymentUSD(px);
                }
            });
            const availWalletUSD = selectedClient && selectedClient.id !== '0' && selectedClient.walletBalance ? (selectedClient.walletBalance - walletUsedUSD) : 0;

            if (currency === 'USD') {
                methods = [
                    {val: 'EFECTIVO', label: 'Efectivo'},
                    {val: 'ZELLE', label: 'Zelle'},
                    {val: 'BINANCE', label: 'Binance'},
                    {val: 'PAYPAL', label: 'PayPal'}
                ];
                if (availWalletUSD > 0.009) {
                    methods.push({val: 'BILLETERA', label: `Billetera ($${fmt(availWalletUSD)})`, wfull: true});
                }
            } else {
                methods = [
                    {val: 'PUNTO', label: 'Punto'},
                    {val: 'PAGO_MOVIL', label: 'Pago Móvil'},
                    {val: 'BIO_PAGO', label: 'Bio Pago'},
                    {val: 'EFECTIVO', label: 'Efectivo'},
                    {val: 'TRANSFERENCIA', label: 'Transf.'}
                ];
                if (availWalletUSD > 0.009) {
                    methods.push({val: 'BILLETERA', label: `Billetera (Bs ${fmt(availWalletUSD * bcvRate)})`, wfull: true});
                }
            }

            if (!methods.find(m => m.val === payMethod.value)) {
                payMethod.value = ''; // Start unselected
            }

            const methodGroup = modal.querySelector('#methodGroup');
            methodGroup.innerHTML = methods.map(m => `
                <button class="pay-method-btn flex-shrink-0 ${m.wfull ? 'w-full' : 'min-w-max'} py-2 px-3 rounded-lg font-bold border transition-all text-sm truncate focus:outline-none ${payMethod.value === m.val ? 'bg-primary text-white border-primary focus:ring-2 focus:ring-primary focus:ring-offset-1' : 'bg-surface-container-high border-outline-variant text-on-surface hover:bg-surface-variant focus:border-primary focus:text-primary focus:bg-primary/5'}" data-value="${m.val}">${m.label}</button>
            `).join('');

            const methodBtns = Array.from(modal.querySelectorAll('.pay-method-btn'));
            methodBtns.forEach((btn, index) => {
                btn.onclick = () => {
                    payMethod.value = btn.dataset.value;
                    let amountValStr = payAmount.value.replace(/\./g, '').replace(',', '.');
                    let parsedAmount = parseFloat(amountValStr) || currRem;

                    if (btn.dataset.value === 'BILLETERA') {
                        const walletMaxUSD = availWalletUSD;
                        const walletMax = currency === 'USD' ? walletMaxUSD : walletMaxUSD * bcvRate;
                        const currRemLocal = currency === 'USD' ? currRem : currRem * bcvRate;
                        parsedAmount = Math.min(currRemLocal, walletMax);
                        payAmount.value = fmt(parsedAmount);
                    }

                    updatePayMethods(parsedAmount, false);
                    
                    // Keyboard flow: Focus amount after selecting method
                    setTimeout(() => {
                        payAmount.focus();
                    }, 50);
                };

                btn.addEventListener('keydown', (e) => {
                    if (e.key === 'Enter') {
                        e.preventDefault();
                        btn.click();
                    } else if (e.key === 'ArrowRight') {
                        e.preventDefault();
                        if (index < methodBtns.length - 1) methodBtns[index + 1].focus();
                    } else if (e.key === 'ArrowLeft') {
                        e.preventDefault();
                        if (index > 0) methodBtns[index - 1].focus();
                        else {
                            const selectedCurr = modal.querySelector('.pay-currency-btn.bg-primary');
                            if (selectedCurr) selectedCurr.focus();
                        }
                    }
                });
            });
        
            const isElectronic = ['PAGO_MOVIL', 'TRANSFERENCIA', 'ZELLE', 'PAYPAL', 'BINANCE'].includes(payMethod.value);
            payRefGroup.style.display = isElectronic ? 'block' : 'none';
        
            if (resetAmount) {
                const amount = currency === 'BS' ? (currRem * bcvRate) : currRem;
                payAmount.value = (Math.max(0, amount)).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
            }

            let totalPaid = 0;
            payments.forEach(px => totalPaid += getPaymentUSD(px));
            const actualRem = remainingUSD - totalPaid;
            const changeSec = modal.querySelector('#changeSection');
            if (changeSec) {
                if (actualRem < -0.009) {
                    changeSec.style.display = 'block';
                    modal.querySelector('#vueltoUSD').textContent = `$ ${fmt(-actualRem)}`;
                    modal.querySelector('#vueltoBS').textContent = `Bs ${fmt(-actualRem * bcvRate)}`;
                    modal.querySelector('#changeGivenBs').dataset.suggested = (-actualRem * bcvRate).toString();
                    modal.querySelector('#changeGivenUSD').dataset.suggested = (-actualRem).toString();
                } else {
                    changeSec.style.display = 'none';
                }
            }
        };

        // input mask - ATM style and clear on click
        payAmount.addEventListener('input', (e) => {
            let val = e.target.value.replace(/\D/g, '');
            if (!val) val = '0';
            const num = parseInt(val, 10) / 100;
            e.target.value = num.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        });

        payAmount.addEventListener('click', (e) => {
            e.target.value = '';
        });

        payAmount.addEventListener('focus', (e) => {
            // Also select on focus for tab navigation
            e.target.select();
        });

        payAmount.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                const amount = parseNum(payAmount.value);
                
                let paid = 0;
                payments.forEach(px => paid += getPaymentUSD(px));
                const actualRem = remainingUSD - paid;
                
                // Si la deuda está saldada (ni debe, ni hay vuelto) y el monto actual es 0, completamos
                if (amount <= 0 && actualRem <= 0.009 && actualRem >= -0.009) {
                    modal.querySelector('#donePayBtn').click();
                    return;
                }

                const isElectronic = ['PAGO_MOVIL', 'TRANSFERENCIA', 'ZELLE', 'PAYPAL', 'BINANCE'].includes(payMethod.value);
                if (isElectronic && amount > 0) {
                    payRef.focus();
                } else {
                    modal.querySelector('#addPaymentBtn').click();
                }
            }
        });

        payRef.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                modal.querySelector('#addPaymentBtn').click();
            }
        });

        const parseNum = (val) => {
            let s = val.toString().trim().replace(/[^\d.,]/g, '');
            if (!s) return 0;
            const lastComma = s.lastIndexOf(',');
            const lastDot = s.lastIndexOf('.');
            const lastSep = Math.max(lastComma, lastDot);
            if (lastSep === -1) return parseFloat(s) || 0;
            const whole = s.substring(0, lastSep).replace(/[.,]/g, '');
            const frac = s.substring(lastSep + 1);
            return parseFloat(whole + '.' + frac) || 0;
        };

        modal.querySelector('#addPaymentBtn').onclick = () => {
            if (!payCurrency.value) {
                showToast("Debe seleccionar una Moneda primero", true);
                return;
            }
            if (!payMethod.value) {
                showToast("Debe seleccionar un Método de pago", true);
                return;
            }
            const amount = parseNum(payAmount.value);
            if (amount <= 0) return;
            const method = payMethod.value;
            const isElectronic = ['PAGO_MOVIL', 'TRANSFERENCIA', 'ZELLE', 'PAYPAL', 'BINANCE'].includes(method);
            if (isElectronic && !payRef.value) {
                showToast("Referencia es requerida", true);
                payRef.focus();
                return;
            }
        
            payments.push({
                method,
                currency: payCurrency.value,
                amount,
                ref: payRef.value || null,
                rate: payCurrency.value === 'BS' ? bcvRate : 1,
                timestamp: new Date().toISOString()
            });
        
            payRef.value = '';
            renderPaymentsList();
        
            let paid = 0;
            payments.forEach(px => paid += getPaymentUSD(px));
            const rem = Math.max(0, remainingUSD - paid);

            // Flow after adding payment
            if (rem > 0) {
                // Still money to pay, restart cycle: Moneda -> Método
                payCurrency.value = '';
                payMethod.value = '';
                
                modal.querySelectorAll('.pay-currency-btn').forEach(b => {
                    b.className = "pay-currency-btn flex-1 py-2 rounded-lg font-bold border transition-all bg-surface-container-high border-outline-variant text-on-surface hover:bg-surface-variant focus:outline-none focus:border-primary focus:text-primary focus:bg-primary/5";
                });
                
                updatePayMethods(rem);
                
                setTimeout(() => {
                    const firstCurr = modal.querySelector('.pay-currency-btn');
                    if (firstCurr) firstCurr.focus();
                }, 50);
            } else {
                updatePayMethods(rem);
                
                setTimeout(() => {
                    // Paid in full or change needed
                    const actualRem = remainingUSD - paid;
                    if (actualRem < -0.009) {
                        // Needs change
                        const bsInput = modal.querySelector('#changeGivenBs');
                        const usdInput = modal.querySelector('#changeGivenUSD');
                        if (bsInput && bsInput.dataset.suggested > 0) {
                            bsInput.focus();
                        } else if (usdInput) {
                            usdInput.focus();
                        }
                    } else {
                        // Done
                        modal.querySelector('#donePayBtn')?.focus();
                    }
                }, 50);
            }
        };

        modal.querySelector('#closePayModal').onclick = () => { modal.remove(); render(); };
        modal.querySelector('#donePayBtn').onclick = () => { modal.remove(); render(); };

        const addChangeBtn = modal.querySelector('#addChangeBtn');
        if (addChangeBtn) {
            addChangeBtn.onclick = () => {
                const bsVal = parseNum(modal.querySelector('#changeGivenBs').value);
                const usdVal = parseNum(modal.querySelector('#changeGivenUSD').value);
                
                if (bsVal > 0) {
                    payments.push({ method: 'EFECTIVO', currency: 'BS', amount: -bsVal, rate: bcvRate, isChange: true });
                }
                if (usdVal > 0) {
                    payments.push({ method: 'EFECTIVO', currency: 'USD', amount: -usdVal, rate: 1, isChange: true });
                }
                
                if (bsVal > 0 || usdVal > 0) {
                    modal.querySelector('#changeGivenBs').value = '';
                    modal.querySelector('#changeGivenUSD').value = '';
                    renderPaymentsList();
                    let totalPaid = 0;
                    payments.forEach(px => totalPaid += getPaymentUSD(px));
                    const actualRem = remainingUSD - totalPaid;
                    updatePayMethods(Math.max(0, actualRem), true);
                    
                    setTimeout(() => {
                        if (actualRem < -0.009) {
                            const bsInput = modal.querySelector('#changeGivenBs');
                            if (bsInput) bsInput.focus();
                        } else {
                            const doneBtn = modal.querySelector('#donePayBtn');
                            if (doneBtn) doneBtn.focus();
                        }
                    }, 50);
                }
            };
        }

        const saveWalletBtn = modal.querySelector('#saveWalletBtn');
        if (saveWalletBtn) {
            saveWalletBtn.onclick = () => {
                let totalPaid = 0;
                payments.forEach(px => totalPaid += getPaymentUSD(px));
                const actualRem = remainingUSD - totalPaid;
                const amount = -actualRem;
                if (amount > 0) {
                    payments.push({
                        currency: 'USD',
                        method: 'BILLETERA',
                        amount: -amount,
                        ref: '',
                        rate: 1,
                        isChange: true,
                        isWallet: true
                    });
                    renderPaymentsList();
                    updatePayMethods(0, true);
                    setTimeout(() => {
                        const doneBtn = modal.querySelector('#donePayBtn');
                        if (doneBtn) doneBtn.focus();
                    }, 50);
                }
            };
        }

        const setupChangeInput = (inp, nextElemSelector) => {
            if(!inp) return;
            inp.oninput = (e) => { 
                let val = e.target.value.replace(/\D/g, '');
                if (!val) val = '0';
                const num = parseInt(val, 10) / 100;
                e.target.value = num.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
            };
            inp.onfocus = (e) => { 
                if (inp.id === 'changeGivenBs') {
                    const usdInp = modal.querySelector('#changeGivenUSD');
                    if (usdInp) usdInp.value = '';
                } else if (inp.id === 'changeGivenUSD') {
                    const bsInp = modal.querySelector('#changeGivenBs');
                    if (bsInp) bsInp.value = '';
                }
                
                if (!e.target.value || e.target.value === '0,00') {
                    if (e.target.dataset.suggested) {
                        e.target.value = parseFloat(e.target.dataset.suggested).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
                    }
                }
                e.target.select();
            };
            inp.onblur = (e) => { 
                if (e.target.value) {
                    e.target.value = parseNum(e.target.value).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
                }
            };
            inp.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    if (nextElemSelector) {
                        modal.querySelector(nextElemSelector)?.focus();
                    }
                } else if (e.key === 'ArrowRight' && inp.id === 'changeGivenBs') {
                    e.preventDefault();
                    inp.value = '';
                    const usdInp = modal.querySelector('#changeGivenUSD');
                    if (usdInp) usdInp.focus();
                } else if (e.key === 'ArrowLeft' && inp.id === 'changeGivenUSD') {
                    e.preventDefault();
                    inp.value = '';
                    const bsInp = modal.querySelector('#changeGivenBs');
                    if (bsInp) bsInp.focus();
                }
            });
        };
        setupChangeInput(modal.querySelector('#changeGivenBs'), '#addChangeBtn');
        setupChangeInput(modal.querySelector('#changeGivenUSD'), '#addChangeBtn');
        
        if (addChangeBtn) {
            addChangeBtn.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    addChangeBtn.click();
                }
            });
        }

        renderPaymentsList();
        let initialPaid = 0;
        payments.forEach(px => initialPaid += getPaymentUSD(px));
        updatePayMethods(Math.max(0, remainingUSD - initialPaid));
        
        // Initial focus on open
        setTimeout(() => {
            const firstCurr = modal.querySelector('.pay-currency-btn');
            if (firstCurr) {
                firstCurr.focus();
            }
        }, 100);
    }

    function showToast(message, isError = false) {
        const toast = document.getElementById('toast');
        const toastMsg = document.getElementById('toastMsg');
        const icon = toast.querySelector('.material-symbols-outlined');
        if(toast && toastMsg) {
            toastMsg.textContent = message;
            if(isError) {
                toast.classList.replace('bg-inverse-surface', 'bg-error-container');
                toast.classList.replace('text-inverse-on-surface', 'text-on-error-container');
                icon.textContent = 'error';
                icon.classList.replace('text-secondary', 'text-error');
            } else {
                toast.classList.replace('bg-error-container', 'bg-inverse-surface');
                toast.classList.replace('text-on-error-container', 'text-inverse-on-surface');
                icon.textContent = 'check_circle';
                icon.classList.replace('text-error', 'text-secondary');
            }
        
            toast.classList.remove('translate-y-32');
            toast.classList.add('translate-y-0');
            setTimeout(() => {
                toast.classList.add('translate-y-32');
                toast.classList.remove('translate-y-0');
            }, 3000);
        } else {
            showNotification(message); // fallback
        }
    }
    function showNewClientModal(initialName, onCreated) {
        const modal = document.createElement('div');
        modal.style = 'position: fixed; inset: 0; background: rgba(0,0,0,0.8); backdrop-filter: blur(5px); z-index: 3000; display: flex; align-items: center; justify-content: center;';
        modal.innerHTML = `
            <div class="card" style="width: 90%; max-width: 450px; padding: 2rem; animation: modalIn 0.3s ease-out;">
                <h3 style="margin-bottom: 1.5rem; color: var(--primary);">Registrar Nuevo Cliente</h3>
                
                <div class="form-group mb-3">
                    <label style="font-size: 0.85rem;">Nombre Completo <span class="text-danger">*</span></label>
                    <input type="text" id="newClientName" class="form-control" value="${initialName}" placeholder="Nombre y Apellido" style="margin-top: 0.4rem;">
                </div>
                
                <div class="form-group mb-3">
                    <label style="font-size: 0.85rem;">Cédula / RIF <span class="text-danger">*</span></label>
                    <input type="text" id="newClientID" class="form-control" placeholder="V-12345678" style="margin-top: 0.4rem;">
                </div>

                <div class="form-group mb-4">
                    <label style="font-size: 0.85rem;">Teléfono</label>
                    <input type="text" id="newClientPhone" class="form-control" placeholder="0412-0000000" style="margin-top: 0.4rem;">
                </div>

                <div style="display: flex; gap: 1rem; margin-top: 2rem;">
                    <button id="cancelNewClient" class="btn btn-outline" style="flex: 1;">Cancelar</button>
                    <button id="saveNewClient" class="btn btn-primary" style="flex: 1;">Registrar y Seleccionar</button>
                </div>
            </div>
        `;
        document.body.appendChild(modal);

        const nameInp = modal.querySelector('#newClientName');
        const idInp = modal.querySelector('#newClientID');
        const phoneInp = modal.querySelector('#newClientPhone');
        
        idInp.focus();

        modal.querySelector('#cancelNewClient').onclick = () => modal.remove();
        modal.querySelector('#saveNewClient').onclick = async () => {
            const name = nameInp.value.trim();
            const id = idInp.value.trim();
            if (!name || !id) { showNotification("Nombre y Cédula son obligatorios"); return; }
            
            const newClient = { fullName: name, id: id, phone: phoneInp.value.trim(), address: '', createdAt: new Date().toISOString() };
            
            // Optimistically add to database
            try {
                await addDoc(collection(db, "businesses", businessId, "clients"), newClient);
                onCreated(newClient);
                modal.remove();
            } catch (err) {
                console.error(err);
                showNotification("Error al registrar cliente");
            }
        };
    }

    async function pauseCurrentSale() {
        if (cart.length === 0 && !selectedClient) {
            showNotification('El carrito está vacío.', 'error');
            return;
        }
        
        const note = selectedClient ? `Venta a ${selectedClient.fullName || selectedClient.name}` : `Venta en espera (${cart.length} items)`;
        
        const pauseBtn = container.querySelector('#pauseSaleBtn');
        if(pauseBtn) {
            pauseBtn.disabled = true;
            pauseBtn.innerHTML = '<span class="material-symbols-outlined spin" style="font-size: 18px;">autorenew</span>';
        }
        
        try {
            const businessId = localStorage.getItem('businessId');
            const dataToSave = {
                note,
                cart,
                selectedClient,
                payments,
                settings,
                deliveryDate,
                includeOldDebt,
                updatedAt: new Date()
            };

            if (currentPausedSaleId) {
                await updateDoc(doc(db, "businesses", businessId, "paused_sales", currentPausedSaleId), dataToSave);
                showNotification('Venta pausada actualizada.', 'success');
            } else {
                dataToSave.createdAt = new Date();
                await addDoc(collection(db, "businesses", businessId, "paused_sales"), dataToSave);
                showNotification('Venta pausada correctamente.', 'success');
            }
            
            cart = [];
            payments = [];
            selectedClient = settings.type === 'venta' ? CLIENTE_GENERICO : null;
            includeOldDebt = false;
            deliveryDate = '';
            settings.status = 'contado';
            currentPausedSaleId = null;
            render();
        } catch (err) {
            console.error("Error pausing sale:", err);
            showNotification("Error al pausar la venta.", "error");
        } finally {
            if(pauseBtn) {
                pauseBtn.disabled = false;
                pauseBtn.innerHTML = getPauseIconSvg(22);
            }
        }
    }

    async function showPausedSalesModal() {
        const businessId = localStorage.getItem('businessId');
        if (!businessId) return;

        const modal = document.createElement('div');
        modal.className = 'fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4';
        modal.style.zIndex = '5000';
        modal.innerHTML = `
            <div class="bg-surface rounded-2xl w-full max-w-2xl shadow-2xl flex flex-col overflow-hidden animate-in fade-in zoom-in duration-200" style="max-height: 90vh;">
                <div class="p-lg border-b border-outline-variant flex justify-between items-center relative">
                    <h2 class="font-headline-sm text-headline-sm text-on-surface flex items-center gap-2 m-0"><span class="material-symbols-outlined text-primary">folder_open</span> Ventas Pausadas</h2>
                    <button class="btn btn-icon absolute top-4 right-4 text-on-surface-variant hover:text-on-surface" id="closePausedSalesBtn" style="width: 32px; height: 32px; display: flex; align-items: center; justify-content: center; border-radius: 50%;"><span class="material-symbols-outlined" style="font-size: 20px;">close</span></button>
                </div>
                <div class="p-lg overflow-y-auto flex-1 bg-surface-container-lowest" id="pausedSalesContainer">
                    <div class="flex justify-center p-lg"><span class="material-symbols-outlined spin text-4xl text-primary">autorenew</span></div>
                </div>
            </div>
        `;
        document.body.appendChild(modal);
        modal.querySelector('#closePausedSalesBtn').addEventListener('click', () => modal.remove());

        try {
            const q = query(collection(db, "businesses", businessId, "paused_sales"), orderBy("createdAt", "desc"));
            const snap = await getDocs(q);
            const containerNode = modal.querySelector('#pausedSalesContainer');
            
            if (snap.empty) {
                containerNode.innerHTML = '<div class="text-center p-lg text-outline">No hay ventas pausadas.</div>';
                return;
            }
            
            let html = '<div class="flex flex-col gap-sm">';
            snap.forEach(docSnap => {
                const data = docSnap.data();
                const total = data.cart.reduce((sum, item) => sum + ((item.price||0) * (item.qty||1)), 0);
                const dateStr = data.createdAt ? data.createdAt.toDate().toLocaleString() : 'Fecha desconocida';
                
                html += `
                    <div class="bg-surface border border-outline-variant rounded-xl p-md flex items-center justify-between hover:border-primary transition-colors">
                        <div>
                            <div class="font-title-md text-title-md text-on-surface font-bold">${data.note || 'Venta'}</div>
                            <div class="text-body-sm text-outline mt-1">${(data.cart||[]).length} ítems • Total: $${total.toLocaleString('de-DE', {minimumFractionDigits:2, maximumFractionDigits:2})}</div>
                            <div class="text-label-sm text-outline mt-1">${dateStr}</div>
                        </div>
                        <div class="flex gap-2">
                            <button class="btn btn-outline text-danger border-danger hover:bg-danger hover:text-white flex items-center justify-center p-2 rounded-lg recover-delete-btn" data-id="${docSnap.id}" title="Eliminar">
                                <span class="material-symbols-outlined" style="font-size:18px;">delete</span>
                            </button>
                            <button class="btn btn-primary recover-sale-btn" data-id="${docSnap.id}">
                                Recuperar
                            </button>
                        </div>
                    </div>
                `;
            });
            html += '</div>';
            containerNode.innerHTML = html;

            containerNode.querySelectorAll('.recover-sale-btn').forEach(btn => {
                btn.addEventListener('click', () => {
                    const id = btn.getAttribute('data-id');
                    const docSnap = snap.docs.find(d => d.id === id);
                    if (docSnap) {
                        const data = docSnap.data();
                        cart = data.cart || [];
                        selectedClient = data.selectedClient || null;
                        payments = data.payments || [];
                        settings = { type: 'venta', target: 'detal', priceType: 'precioDetal', status: 'contado', ...(data.settings || {}) };
                        deliveryDate = data.deliveryDate || '';
                        includeOldDebt = data.includeOldDebt || false;
                        currentPausedSaleId = id;
                        render();
                        modal.remove();
                        showNotification('Venta recuperada.', 'success');
                    }
                });
            });

            containerNode.querySelectorAll('.recover-delete-btn').forEach(btn => {
                btn.addEventListener('click', async (e) => {
                    const id = btn.getAttribute('data-id');
                    const itemDiv = e.target.closest('.bg-surface');

                    const confirmModal = document.createElement('div');
                    confirmModal.className = 'fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4';
                    confirmModal.style.zIndex = '6000';
                    confirmModal.innerHTML = `
                        <div class="bg-surface rounded-2xl w-full max-w-sm shadow-2xl flex flex-col overflow-hidden animate-in fade-in zoom-in duration-200">
                            <div class="p-lg border-b border-outline-variant">
                                <h2 class="font-headline-sm text-headline-sm text-on-surface flex items-center gap-2 m-0"><span class="material-symbols-outlined text-danger">warning</span> Eliminar Venta</h2>
                            </div>
                            <div class="p-lg text-body-md text-on-surface">
                                ¿Estás seguro de eliminar esta venta pausada? Esta acción no se puede deshacer.
                            </div>
                            <div class="p-lg bg-surface-container-low flex justify-end gap-sm border-t border-outline-variant">
                                <button class="btn btn-outline" id="cancelDeleteBtn">Cancelar</button>
                                <button class="btn btn-primary" style="background-color: var(--danger); border-color: var(--danger);" id="confirmDeleteBtn">Eliminar</button>
                            </div>
                        </div>
                    `;
                    document.body.appendChild(confirmModal);

                    confirmModal.querySelector('#cancelDeleteBtn').addEventListener('click', () => confirmModal.remove());
                    confirmModal.querySelector('#confirmDeleteBtn').addEventListener('click', async () => {
                        confirmModal.remove();
                        try {
                            itemDiv.style.opacity = '0.5';
                            await deleteDoc(doc(db, "businesses", businessId, "paused_sales", id));
                            itemDiv.remove();
                            if (containerNode.children[0].children.length === 0) {
                                 containerNode.innerHTML = '<div class="text-center p-lg text-outline">No hay ventas pausadas.</div>';
                            }
                            showNotification("Venta pausada eliminada.", "success");
                        } catch (err) {
                            console.error(err);
                            showNotification("Error al eliminar.", "error");
                            itemDiv.style.opacity = '1';
                        }
                    });
                });
            });

        } catch (err) {
            console.error("Error loading paused sales:", err);
            modal.querySelector('#pausedSalesContainer').innerHTML = '<div class="text-center text-danger p-lg">Error al cargar ventas.</div>';
        }
    }

    async function calculateClientDebt(clientId) {
        try {
            const q = query(collection(db, "businesses", businessId, "sales"), 
                            where("clientId", "==", clientId), 
                            where("status", "in", ["abono", "credito"]));
            const snap = await getDocs(q);
            let debt = 0;
            snap.forEach(doc => {
                const data = doc.data();
                debt += (data.totalUSD - (data.paidUSD || 0));
            });
            return debt;
        } catch (e) {
            console.error("Error calculating debt:", e);
            return 0;
        }
    }

    async function processSale(remainingUSD) {
        if (!cart || cart.length === 0) {
            showCustomAlert("Error", "El carrito está vacío. No se puede procesar una venta sin productos.");
            return;
        }
        if (settings.type === 'pedido' && !deliveryDate) {
            showCustomAlert("Fecha de Entrega Requerida", "Debe seleccionar una fecha de entrega antes de procesar el pedido.");
            return;
        }
        if (!selectedClient) { showNotification("Debe seleccionar un cliente."); return; }
        const statusSelect = container.querySelector('#saleStatus');
        const status = settings.status || (statusSelect ? statusSelect.value : 'contado');

        const isPresupuesto = settings.type === 'presupuesto';
        const isPedido = settings.type === 'pedido';

        if (selectedClient.id === 'GENERICO') {
            if (isPresupuesto || isPedido) {
                showNotification("⚠️ No se puede usar el cliente Genérico para Presupuestos o Pedidos.", "error");
                return;
            }
            if (status === 'credito' || status === 'abono') {
                showCustomAlert("Error", "El Cliente Genérico solo puede tener ventas de Contado. No se puede guardar a Crédito.");
                return;
            }
        }

        if (status === 'contado' && remainingUSD > 0.01 && !isPresupuesto && !isPedido) {
            showNotification(`Para una venta de CONTADO debe cubrir el total de la factura. Faltan $${fmt(remainingUSD)}`);
            return;
        }


        let confirmMsg = '';
        let confirmTitle = "Confirmar Venta";

        if (isPresupuesto) {
            confirmTitle = "Confirmar Presupuesto";
            confirmMsg = "¿Está seguro que desea generar este presupuesto? (No afectará el inventario)";
        } else if (isPedido) {
            confirmTitle = "Confirmar Pedido";
            confirmMsg = "¿Está seguro que desea registrar este pedido? (No afectará el inventario hasta facturar)";
        } else {
            if (status === 'contado') {
                confirmMsg = "¿Está seguro de finalizar esta venta?";
            } else if (status === 'abono') {
                confirmMsg = "¿Está seguro que desea finalizar esta venta con abono?";
            } else {
                window.__aplicaProntoPagoTemp = false;
                confirmMsg = `¿Está seguro que desea finalizar esta venta a crédito?<br><br>
                <label style="display:flex; align-items:center; justify-content:center; gap:0.5rem; cursor:pointer; color:var(--text-main); font-size:0.95rem; margin-top:10px;">
                    <input type="checkbox" onchange="window.__aplicaProntoPagoTemp = this.checked" style="width:1.2rem;height:1.2rem;accent-color:var(--primary);">
                    <strong>Agregar nota de pronto pago en el PDF</strong>
                </label>`;
            }
        }

        showConfirmModal(confirmTitle, confirmMsg, async () => {
            const aplicaProntoPago = window.__aplicaProntoPagoTemp || false;
            window.__aplicaProntoPagoTemp = false;
            
            const finishBtn = container.querySelector('#finishBtn');
            finishBtn.disabled = true;
            finishBtn.textContent = isPresupuesto ? 'Generando...' : isPedido ? 'Guardando...' : 'Procesando...';

            try {
                // Validaciones críticas previas al guardado en Firebase
                if (selectedClient && selectedClient.id === 'GENERICO') {
                    if (status === 'credito' || status === 'abono') {
                        showCustomAlert("Error", "El Cliente Genérico solo puede tener ventas de Contado. No se puede guardar a Crédito.");
                        finishBtn.disabled = false;
                        finishBtn.textContent = isPresupuesto ? 'PRESUPUESTO' : 'FINALIZAR';
                        return;
                    }
                }

                if (!cart || cart.length === 0) {
                    showCustomAlert("Error", "El carrito está vacío. No se puede procesar una venta sin productos.");
                    finishBtn.disabled = false;
                    finishBtn.textContent = isPresupuesto ? 'PRESUPUESTO' : 'FINALIZAR';
                    return;
                }

                const saleItems = cart.map(item => ({
                    id: item.id,
                    name: item.name,
                    qty: item.qty,
                    price: item.price,
                    total: item.total,
                    unitContent: item.unitContent || 1,
                    realQty: item.realQty || item.qty,
                    sellUnit: item.sellUnit || item.baseUnit || 'Unidad',
                    baseUnit: item.baseUnit || 'Unidad',
                    baseCostUSD: item.baseCostUSD || 0,
                    extras: item.extras || []
                }));

                const subtotalUSD_original = cart.reduce((sum, item) => sum + item.total, 0);
                const totalCostUSD = cart.reduce((sum, item) => sum + ((item.baseCostUSD || 0) * (item.realQty || item.qty * (item.unitContent || 1))), 0);
                const profitUSD = subtotalUSD_original - totalCostUSD;
                const taxAmountUSD_original = taxConfig.enabled ? subtotalUSD_original * taxConfig.rate / 100 : 0;
                const totalUSD_original = subtotalUSD_original + taxAmountUSD_original;
                const paymentsTotalUSD = payments.reduce((sum, p) => sum + getPaymentUSD(p), 0);

                // Determinar cuánto se paga realmente
                // El total pagado se aplica primero a la venta actual
                const paidToCurrentSale = Math.min(totalUSD_original, paymentsTotalUSD);
                const currentRemaining = Math.max(0, totalUSD_original - paidToCurrentSale);
                
                // El excedente se distribuye a deudas anteriores
                let surplus = paymentsTotalUSD - totalUSD_original;
                
                // Buscar ventas antiguas con deuda antes de la transacción
                let pendingSales = [];
                if (surplus > 0.01) {
                    const qOld = query(
                        collection(db, "businesses", businessId, "sales"),
                        where("clientId", "==", selectedClient.id),
                        where("status", "in", ["abono", "credito"])
                    );
                    const snapOld = await getDocs(qOld);
                    // Filtrar y ordenar en memoria para evitar errores de índice compuesto
                    pendingSales = snapOld.docs
                        .map(d => ({id: d.id, ...d.data()}))
                        .filter(s => s.remainingUSD > 0)
                        .sort((a, b) => {
                            const timeA = a.createdAt?.seconds || 0;
                            const timeB = b.createdAt?.seconds || 0;
                            return timeA - timeB;
                        });
                }

                const txnResult = await runTransaction(db, async (transaction) => {
                    // Obtener o inicializar correlativo (LECTURA)
                    const counterRef = doc(db, "businesses", businessId, "config", "counters");
                    const counterSnap = await transaction.get(counterRef);

                    // 1. PRIMERO: Realizar todas las LECTURAS (Solo si NO es presupuesto)
                    const prodSnaps = [];

                    if (!isPresupuesto) {
                        for (const item of cart) {
                            const prodRef = doc(db, "businesses", businessId, "products", item.id);
                            prodSnaps.push({
                                item,
                                ref: prodRef,
                                snap: await transaction.get(prodRef)
                            });
                        }
                    }

                    // 2. SEGUNDO: Realizar todas las ESCRITURAS
                    
                    // Actualizar Inventario en Almacén General (Solo si NO es presupuesto y NO es pedido)
                    if (!isPresupuesto && !isPedido) {
                        for (const ps of prodSnaps) {
                            if (ps.snap.exists()) {
                                const pData = ps.snap.data();
                                const currentStock = pData.stockGeneral ?? pData.stock ?? 0;
                                const deductQty = ps.item.realQty || ps.item.qty;
                                transaction.update(ps.ref, { stockGeneral: currentStock - deductQty });
                            }
                        }
                    }

                    let isEditingPedido = isPedido && convertingBudgetId;
                    let correlative = '';

                    if (!isEditingPedido) {
                        // Calcular correlativo (Ya leímos el snap arriba)
                        let count = 1;
                        if (isPresupuesto) {
                            count = (counterSnap.exists() ? counterSnap.data().budgets || 0 : 0) + 1;
                            transaction.set(counterRef, { budgets: count }, { merge: true });
                        } else if (isPedido) {
                            count = (counterSnap.exists() ? counterSnap.data().orders || 0 : 0) + 1;
                            transaction.set(counterRef, { orders: count }, { merge: true });
                        } else {
                            count = (counterSnap.exists() ? counterSnap.data().sales || 0 : 0) + 1;
                            transaction.set(counterRef, { sales: count }, { merge: true });
                        }
                        
                        correlative = isPresupuesto ? `PRE-${String(count).padStart(8, '0')}` : 
                                            isPedido ? `PED-${String(count).padStart(8, '0')}` :
                                            `FAC-${String(count).padStart(8, '0')}`;
                    }

                    // Registrar Venta / Presupuesto Actual
                    let saleRef;
                    if (isEditingPedido) {
                        saleRef = doc(db, "businesses", businessId, "sales", convertingBudgetId);
                        transaction.set(saleRef, {
                            items: saleItems,
                            subtotalUSD: subtotalUSD_original,
                            totalCostUSD: totalCostUSD,
                            profitUSD: profitUSD,
                            taxName: taxConfig.enabled ? taxConfig.name : null,
                            taxRate: taxConfig.enabled ? taxConfig.rate : 0,
                            taxAmountUSD: taxAmountUSD_original,
                            totalUSD: totalUSD_original,
                            totalBs: totalUSD_original * bcvRate,
                            paidUSD: paidToCurrentSale,
                            remainingUSD: currentRemaining,
                            status: currentRemaining < 0.01 ? 'contado' : (paidToCurrentSale > 0.01 ? 'abono' : 'credito'),
                            deliveryDate: deliveryDate,
                            settings: settings,
                            clientId: selectedClient.id,
                            clientName: selectedClient.fullName,
                            applyProntoPago: aplicaProntoPago
                        }, { merge: true });
                    } else {
                        saleRef = doc(collection(db, "businesses", businessId, "sales"));
                        transaction.set(saleRef, {
                            correlative: correlative,
                            items: saleItems,
                            subtotalUSD: subtotalUSD_original,
                            totalCostUSD: totalCostUSD,
                            profitUSD: profitUSD,
                            taxName: taxConfig.enabled ? taxConfig.name : null,
                            taxRate: taxConfig.enabled ? taxConfig.rate : 0,
                            taxAmountUSD: taxAmountUSD_original,
                            totalUSD: totalUSD_original,
                            totalBs: totalUSD_original * bcvRate,
                            paidUSD: isPresupuesto ? 0 : paidToCurrentSale,
                            remainingUSD: isPresupuesto ? totalUSD_original : currentRemaining,
                            status: isPresupuesto ? 'presupuesto' : isPedido ? 'pedido' : (currentRemaining < 0.01 ? 'contado' : (paidToCurrentSale > 0.01 ? 'abono' : 'credito')),
                            orderStatus: isPedido ? 'Por Entregar' : null,
                            deliveryDate: isPedido ? deliveryDate : null,
                            isOrder: isPedido ? true : null,
                            clientId: selectedClient.id,
                            clientName: selectedClient.fullName,
                            employeeEmail: userEmail,
                            employeeName: currentEmployeeName,
                            storeId: storeId || 'general',
                            storeName: storeName,
                            bcvRate,
                            settings,
                            createdAt: new Date(),
                            date: new Date().toLocaleDateString('sv-SE'),
                            applyProntoPago: aplicaProntoPago
                        });
                    }

                    // Distribuir excedente a ventas antiguas (Solo si NO es presupuesto)
                    let remainingSurplus = surplus;
                    if (!isPresupuesto) {
                        for (const oldSale of pendingSales) {
                            if (remainingSurplus <= 0.01) break;
                            const amountToApply = Math.min(oldSale.remainingUSD, remainingSurplus);
                            const newRemainingUSD = oldSale.remainingUSD - amountToApply;
                            const newPaidUSD = (oldSale.paidUSD || 0) + amountToApply;
                            
                            const oldSaleRef = doc(db, "businesses", businessId, "sales", oldSale.id);
                            transaction.update(oldSaleRef, {
                                paidUSD: newPaidUSD,
                                remainingUSD: newRemainingUSD,
                                status: newRemainingUSD < 0.01 ? 'contado' : 'abono'
                            });
                            remainingSurplus -= amountToApply;
                        }
                    }

                    // Crear Registros de Pago (Solo si NO es presupuesto)
                    const todayStr = new Date().toLocaleDateString('sv-SE');
                    if (!isPresupuesto) {
                        for (const p of payments) {
                            if (p.isOld && p.id && convertingBudgetId && !isEditingPedido) {
                                // Transferir el pago antiguo a la nueva factura
                                const oldPayRef = doc(db, "businesses", businessId, "payments", p.id);
                                transaction.update(oldPayRef, { saleId: saleRef.id });
                                continue;
                            }
                            if (p.isOld) continue; // Do not duplicate old payments!
                            
                            const payRef = doc(collection(db, "businesses", businessId, "payments"));
                            transaction.set(payRef, {
                                ...p,
                                saleId: saleRef.id,
                                clientId: selectedClient.id,
                                clientName: selectedClient.fullName,
                                businessId,
                                storeId: storeId || 'general',
                                storeName: storeName,
                                employeeEmail: userEmail,
                                employeeName: currentEmployeeName,
                                date: todayStr,
                                createdAt: new Date(),
                                isCombinedPayment: surplus > 0.01,
                                surplusAppliedToDebt: surplus > 0.01 ? surplus : 0
                            });
                        }
                    }

                    return { saleId: saleRef ? saleRef.id : null, correlative };
                });

                // Inserción atómica en memoria de la nueva venta/presupuesto
                const methods = [...new Set(payments.map(p => {
                    let m = p.method || 'Efectivo';
                    if (m.includes('EFECTIVO')) return 'Efectivo';
                    if (m === 'PAGO_MOVIL') return 'Pago Móvil';
                    if (m === 'TRANSFERENCIA') return 'Transferencia';
                    if (m === 'PUNTO') return 'Punto';
                    return m.charAt(0).toUpperCase() + m.slice(1).toLowerCase();
                }))];
                let paymentMethodStr = methods.length === 0 ? '--' : (methods.length > 1 ? 'Múltiple' : methods[0]);
                if (isPresupuesto) paymentMethodStr = '--';

                const newCreatedDate = new Date();
                const newSaleObj = {
                    id: txnResult?.saleId || ('sale_' + Date.now()),
                    correlative: txnResult?.correlative || '',
                    items: saleItems,
                    subtotalUSD: subtotalUSD_original,
                    totalCostUSD: totalCostUSD,
                    profitUSD: profitUSD,
                    taxName: taxConfig.enabled ? taxConfig.name : null,
                    taxRate: taxConfig.enabled ? taxConfig.rate : 0,
                    taxAmountUSD: taxAmountUSD_original,
                    totalUSD: totalUSD_original,
                    totalBs: totalUSD_original * bcvRate,
                    paidUSD: isPresupuesto ? 0 : paidToCurrentSale,
                    remainingUSD: isPresupuesto ? totalUSD_original : currentRemaining,
                    status: isPresupuesto ? 'presupuesto' : isPedido ? 'pedido' : (currentRemaining < 0.01 ? 'contado' : (paidToCurrentSale > 0.01 ? 'abono' : 'credito')),
                    orderStatus: isPedido ? 'Por Entregar' : null,
                    deliveryDate: isPedido ? deliveryDate : null,
                    isOrder: isPedido ? true : null,
                    clientId: selectedClient.id,
                    clientName: selectedClient.fullName,
                    employeeEmail: userEmail,
                    employeeName: currentEmployeeName,
                    storeId: storeId || 'general',
                    storeName: storeName,
                    bcvRate,
                    settings,
                    createdAt: { toDate: () => newCreatedDate, seconds: Math.floor(newCreatedDate.getTime()/1000) },
                    date: newCreatedDate.toLocaleDateString('sv-SE'),
                    paymentMethodStr
                };
                dailySales.unshift(newSaleObj);

                // --- Wallet Update ---
                let netWalletChange = 0;
                payments.forEach(p => {
                    if (!p.isOld && (p.method === 'BILLETERA' || p.isWallet)) {
                        const amt = getPaymentUSD(p);
                        netWalletChange -= amt; // si es consumo amt es positivo, resta; si es abono (vuelto) amt es negativo, suma
                    }
                });
                
                // Redondeamos a 2 decimales para evitar problemas de precisión flotante
                netWalletChange = Math.round(netWalletChange * 100) / 100;

                if (Math.abs(netWalletChange) > 0.001 && selectedClient && selectedClient.id !== '0') {
                    try {
                        const type = netWalletChange > 0 ? 'abono' : 'consumo';
                        const reason = netWalletChange > 0 ? `Vuelto guardado en venta (${txnResult?.correlative || 'Nueva'})` : `Pago con Billetera en venta (${txnResult?.correlative || 'Nueva'})`;
                        
                        await updateWalletBalance(
                            localStorage.getItem('businessId'),
                            selectedClient.id,
                            Math.abs(netWalletChange),
                            type,
                            reason
                        );
                        
                        if (selectedClient.walletBalance !== undefined) {
                            selectedClient.walletBalance += netWalletChange;
                            selectedClient.walletBalance = Math.max(0, Math.round(selectedClient.walletBalance * 100) / 100);
                        }
                    } catch (err) {
                        console.error("Error updating wallet:", err);
                    }
                }
                // ---------------------

                showNotification(isPresupuesto ? "✅ Presupuesto generado correctamente." : "✅ Venta procesada y deuda actualizada.");
                includeOldDebt = false;
                cart = [];
                payments = [];
                selectedClient = settings.type === 'venta' ? CLIENTE_GENERICO : null;
                deliveryDate = '';
                settings.status = 'contado';
                currentView = 'cart';
                currentMobileStep = 1;
                activeMobileTab = 'products';
                activePayCurrency = 'BS';
                activePayMethod = '';
                payAmountVal = '';
                payRefVal = '';
                // Update original budget/order status if applicable (no cerrar si solo se está editando un pedido)
                if (convertingBudgetId && !isPresupuesto && !isPedido) {
                    const budgetRef = doc(db, "businesses", businessId, "sales", convertingBudgetId);
                    await updateDoc(budgetRef, { status: 'facturado', orderStatus: 'Facturado' });
                }

                if (currentPausedSaleId) {
                    try {
                        await deleteDoc(doc(db, "businesses", businessId, "paused_sales", currentPausedSaleId));
                    } catch (e) {
                        console.error("Error deleting paused sale after process:", e);
                    }
                }
                currentPausedSaleId = null;

                resetSettings();
                convertingBudgetId = null;
                loadData(); // Re-load everything to refresh stocks
                
            } catch (err) {
                console.error("Sale error:", err);
                showNotification("Error al procesar la venta: " + err.message);
                finishBtn.disabled = false;
                finishBtn.textContent = isPresupuesto ? '✅ GENERAR PRESUPUESTO' : '✅ FINALIZAR VENTA';
            }
        });
    }

    function showConfirmModal(title, msg, onConfirm, confirmText = "Confirmar", cancelText = "Volver") {
        const modal = document.createElement('div');
        modal.style = 'position: fixed; inset: 0; background: rgba(0,0,0,0.8); backdrop-filter: blur(5px); z-index: 4000; display: flex; align-items: center; justify-content: center;';
        modal.innerHTML = `
            <div class="card" style="width: 90%; max-width: 400px; padding: 2rem; text-align: center; animation: modalIn 0.3s ease-out;">
                <div style="font-size: 3rem; margin-bottom: 1rem;">🧾</div>
                <h3 style="margin-bottom: 0.5rem;">${title}</h3>
                <p style="color: var(--text-muted); margin-bottom: 2rem;">${msg}</p>
                <div style="display: flex; gap: 1rem;">
                    <button id="cancelFinalBtn" class="btn btn-outline" style="flex: 1;">${cancelText}</button>
                    <button id="confirmFinalBtn" class="btn btn-primary" style="flex: 1; background: var(--success); border-color: var(--success);">${confirmText}</button>
                </div>
            </div>
        `;
        document.body.appendChild(modal);
        modal.querySelector('#cancelFinalBtn').onclick = () => modal.remove();
        modal.querySelector('#confirmFinalBtn').onclick = () => {
            modal.remove();
            onConfirm();
        };
        setTimeout(() => {
            const confirmBtn = modal.querySelector('#confirmFinalBtn');
            if (confirmBtn) confirmBtn.focus();
        }, 50);
    }

    function renderHistoryView() {
        let title = "📅 Ventas del Día";
        if (historyFilter === 'presupuestos') title = "📝 Presupuestos";

        container.innerHTML = `
            <div style="position: absolute; top: 0.75rem; bottom: 0.75rem; left: 0.75rem; right: 0.75rem; display: flex; flex-direction: column; gap: 8px; overflow: hidden;">
                <div class="card" style="padding: 0.5rem 1.25rem; display: flex; align-items: center; gap: 1rem; justify-content: space-between; flex: none; margin: 0;">
                    <div style="display: flex; align-items: center; gap: 0.6rem;">
                        <button id="backToCartBtn" class="btn btn-outline" style="height: 38px; width: auto; font-size: 0.85rem; padding: 0.5rem 1rem; flex-shrink: 0;">← Volver</button>
                        <!-- Título: grande en escritorio, pequeño en móvil, siempre inline junto al botón -->
                        <h2 class="hidden md:block" style="font-size: 1.5rem; font-weight: 800; color: var(--primary); margin: 0;">${title}</h2>
                        <h2 class="block md:hidden" style="font-size: 0.95rem; font-weight: 700; color: var(--primary); margin: 0; white-space: nowrap;">${title}</h2>
                    </div>
                    
                    <div style="display: flex; gap: 0.5rem; align-items: center;">
                        <button id="refreshHistoryBtn" class="btn btn-outline" style="width: auto; padding: 0.35rem 0.7rem; font-size: 0.8rem;">🔄 Actualizar</button>
                    </div>
                </div>

                <div id="historySummary" class="hidden md:block" style="flex: none;"></div>

                <!-- ESCRITORIO: tabla (oculta en móvil) -->
                <div class="hidden md:block card" style="flex: 1; overflow-y: auto; padding: 0.75rem 1.25rem; margin: 0;">
                    ${dailySales.length === 0 
                        ? '<p class="text-muted" style="text-align: center; padding: 3rem;">No hay ventas registradas hoy.</p>'
                        : `
                        <table style="width: 100%; border-collapse: collapse;">
                            <thead>
                                <tr style="position: sticky; top: -0.76rem; background: var(--surface-container, #1e293b); z-index: 10; border-bottom: 2px solid var(--border); text-align: left; font-size: 0.8rem; color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.05em;">
                                    <th style="padding: 0.45rem 0.75rem;">Hora</th>
                                    <th style="padding: 0.45rem 0.75rem;">Cliente</th>
                                    <th style="padding: 0.45rem 0.75rem;">Tienda / Vendedor</th>
                                    <th style="padding: 0.45rem 0.75rem; text-align: right;">Total $</th>
                                    <th style="padding: 0.45rem 0.75rem; text-align: right;">Total Bs</th>
                                    <th style="padding: 0.45rem 0.75rem; text-align: right;">Ganancia $</th>
                                    <th style="padding: 0.45rem 0.75rem; text-align: center;">Método</th>
                                    <th style="padding: 0.45rem 0.75rem; text-align: center;">Estado</th>
                                    <th style="padding: 0.45rem 0.75rem;"></th>
                                </tr>
                            </thead>
                            <tbody>
                                ${dailySales
                                    .filter(sale => {
                                        const type = sale.settings?.type || (sale.status === 'presupuesto' ? 'presupuesto' : (sale.status === 'pedido' ? 'pedido' : 'venta'));
                                        if (historyFilter === 'ventas') return type === 'venta';
                                        if (historyFilter === 'presupuestos') return type === 'presupuesto' && sale.status !== 'facturado';
                                        return true;
                                    })
                                    .map((sale, i) => {
                                    const time = sale.createdAt?.toDate ? sale.createdAt.toDate().toLocaleTimeString([], {hour: '2-digit', minute:'2-digit'}) : '--:--';
                                    const statusColor = sale.status === 'contado' ? 'var(--success)' : sale.status === 'abono' ? 'var(--warning)' : 'var(--danger)';
                                    return `
                                    <tr style="border-bottom: 1px solid var(--border); font-size: 0.8rem;">
                                        <td style="padding: 0.45rem 0.75rem;">${time}</td>
                                        <td style="padding: 0.45rem 0.75rem;">
                                            <div style="font-weight: bold;">${sale.clientName}</div>
                                            <div style="font-size: 0.65rem; color: var(--text-muted);">${sale.clientId}</div>
                                        </td>
                                        <td style="padding: 0.45rem 0.75rem;">
                                            <div style="font-size: 0.7rem;">🏪 ${sale.storeName}</div>
                                            <div style="font-size: 0.7rem; color: var(--text-muted);">👤 ${sale.employeeName}</div>
                                        </td>
                                        <td style="padding: 0.45rem 0.75rem; text-align: right; font-weight: bold;">$ ${fmt(sale.totalUSD)}</td>
                                        <td style="padding: 0.45rem 0.75rem; text-align: right; font-weight: bold; color: white;">Bs ${fmt(sale.totalBs)}</td>
                                        <td style="padding: 0.45rem 0.75rem; text-align: right; font-weight: bold; color: white;">$ ${fmt(sale.profitUSD || 0)}</td>
                                        <td style="padding: 0.45rem 0.75rem; text-align: center;">
                                            <span style="font-size: 0.7rem; font-weight: 700; color: var(--text-main); background: var(--surface-variant); padding: 0.2rem 0.5rem; border-radius: 4px;">
                                                ${sale.paymentMethodStr || '--'}
                                            </span>
                                        </td>
                                        <td style="padding: 0.45rem 0.75rem; text-align: center;">
                                            <span style="font-size: 0.7rem; font-weight: 800; color: ${statusColor}; border: 1px solid ${statusColor}40; padding: 0.2rem 0.5rem; border-radius: 4px; text-transform: uppercase;">
                                                ${sale.status}
                                            </span>
                                        </td>
                                        <td style="padding: 0.45rem 0.75rem; text-align: right; white-space: nowrap;">
                                            <div style="display: flex; gap: 0.35rem; justify-content: flex-end;">
                                                ${(() => {
                                                    const docType = sale.settings?.type || (sale.status === 'presupuesto' ? 'presupuesto' : (sale.status === 'pedido' ? 'pedido' : 'venta'));
                                                    const isBudgetDoc = docType === 'presupuesto';
                                                    if (isBudgetDoc) {
                                                        return `
                                                            ${sale.status === 'presupuesto' ? `
                                                                <button class="btn btn-primary convert-to-sale" data-index="${i}" style="width: 110px; padding: 0.2rem 0; font-size: 0.65rem; font-weight: 600; background: var(--primary); border-color: var(--primary); display: flex; align-items: center; justify-content: center; gap: 4px;">🛒 Facturar</button>
                                                            ` : ''}
                                                            <button class="btn btn-outline print-presupuesto" data-index="${i}" style="width: 110px; padding: 0.2rem 0; font-size: 0.65rem; font-weight: 600; border-color: var(--primary); color: var(--primary); display: flex; align-items: center; justify-content: center; gap: 4px;">📄 Presupuesto</button>
                                                        `;
                                                    } else {
                                                        return `
                                                            <button class="btn btn-outline print-presupuesto" data-index="${i}" style="width: 110px; padding: 0.2rem 0; font-size: 0.65rem; font-weight: 600; border-color: var(--primary); color: var(--primary); display: flex; align-items: center; justify-content: center; gap: 4px;">📄 Ver Factura</button>
                                                        `;
                                                    }
                                                })()}
                                                <button class="btn btn-outline view-sale-detail" data-index="${i}" style="width: 110px; padding: 0.2rem 0; font-size: 0.65rem; font-weight: 600; display: flex; align-items: center; justify-content: center; gap: 4px;">Ver Detalle</button>
                                            </div>
                                        </td>
                                    </tr>
                                    `;
                                }).join('')}
                            </tbody>
                        </table>
                        `
                    }
                </div>

                <!-- MÓVIL: tarjetas Obsidian Metric (ocultas en escritorio) -->
                <div class="block md:hidden" style="flex: 1; overflow-y: auto; padding: 0.75rem 1rem;">
                    <!-- Resumen compacto: grid 2 columnas -->
                    <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-bottom: 16px;">
                        ${ (() => {
                            const totalBsMobile = (dailyPayments || [])
                                .filter(p => (p.currency || 'BS').toUpperCase() === 'BS')
                                .reduce((acc, p) => acc + (parseFloat(p.amount) || 0), 0);
                            const totalUSDMobile = (dailyPayments || [])
                                .filter(p => (p.currency || 'BS').toUpperCase() !== 'BS')
                                .reduce((acc, p) => acc + (parseFloat(p.amount) || 0), 0);
                            return `
                            <div style="background: #181b24; border: 1px solid #414751; border-radius: 8px; padding: 10px; display: flex; flex-direction: column; align-items: center; gap: 4px;">
                                <span style="font-size: 9px; font-weight: 700; letter-spacing: 0.06em; color: #8b919d; text-transform: uppercase;">Total Bolívares</span>
                                <span style="font-size: 15px; font-weight: 700; color: #a4c9ff; font-family: 'JetBrains Mono', monospace;">Bs. ${fmt(totalBsMobile)}</span>
                            </div>
                            <div style="background: #181b24; border: 1px solid #414751; border-radius: 8px; padding: 10px; display: flex; flex-direction: column; align-items: center; gap: 4px;">
                                <span style="font-size: 9px; font-weight: 700; letter-spacing: 0.06em; color: #8b919d; text-transform: uppercase;">Total Dólares</span>
                                <span style="font-size: 15px; font-weight: 700; color: #4ae183; font-family: 'JetBrains Mono', monospace;">$ ${fmt(totalUSDMobile)}</span>
                            </div>
                            `;
                        })() }
                    </div>

                    <!-- Encabezado de lista -->
                    <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px;">
                        <span style="font-size: 16px; font-weight: 700; color: #e0e2ee;">Transacciones</span>
                        <span style="font-size: 12px; font-weight: 500; color: #8b919d; font-family: 'JetBrains Mono', monospace;">${ dailySales.filter(sale => {
                            const type = sale.settings?.type || (sale.status === 'presupuesto' ? 'presupuesto' : (sale.status === 'pedido' ? 'pedido' : 'venta'));
                            if (historyFilter === 'ventas') return type === 'venta';
                            if (historyFilter === 'presupuestos') return type === 'presupuesto' && sale.status !== 'facturado';
                            return true;
                        }).length } items</span>
                    </div>

                    <!-- Tarjetas de transacción -->
                    ${ dailySales.length === 0
                        ? '<p style="text-align: center; color: #8b919d; padding: 3rem 1rem;">No hay ventas registradas hoy.</p>'
                        : dailySales
                            .filter(sale => {
                                const type = sale.settings?.type || (sale.status === 'presupuesto' ? 'presupuesto' : (sale.status === 'pedido' ? 'pedido' : 'venta'));
                                if (historyFilter === 'ventas') return type === 'venta';
                                if (historyFilter === 'presupuestos') return type === 'presupuesto' && sale.status !== 'facturado';
                                return true;
                            })
                            .map((sale, i) => {
                                const statusColor = sale.status === 'contado' ? '#4ae183' : sale.status === 'abono' ? '#f59e0b' : '#ffb4ab';
                                const statusBg = sale.status === 'contado' ? 'rgba(74,225,131,0.1)' : sale.status === 'abono' ? 'rgba(245,158,11,0.1)' : 'rgba(255,180,171,0.1)';
                                const statusBorder = sale.status === 'contado' ? 'rgba(74,225,131,0.3)' : sale.status === 'abono' ? 'rgba(245,158,11,0.3)' : 'rgba(255,180,171,0.3)';
                                const docType = sale.settings?.type || (sale.status === 'presupuesto' ? 'presupuesto' : (sale.status === 'pedido' ? 'pedido' : 'venta'));
                                const isBudgetCard = docType === 'presupuesto';
                                return `
                                <div style="background: #1c1f28; border: 1px solid #414751; border-radius: 12px; overflow: hidden; margin-bottom: 10px;">
                                    <div style="padding: 14px 14px 10px 14px;">
                                        <!-- Fila 1: cliente + total USD -->
                                        <div style="display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 2px;">
                                            <div style="display: flex; align-items: center; gap: 6px;">
                                                <span class="material-symbols-outlined" style="font-size: 18px; color: #a4c9ff;">person</span>
                                                <span style="font-size: 15px; font-weight: 600; color: #e0e2ee;">${sale.clientName}</span>
                                            </div>
                                            <span style="font-size: 15px; font-weight: 700; color: #e0e2ee; font-family: 'JetBrains Mono', monospace;">$ ${fmt(sale.totalUSD)}</span>
                                        </div>
                                        <!-- Fila 2: vendedor + total Bs -->
                                        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px;">
                                            <span style="font-size: 10px; font-weight: 700; letter-spacing: 0.05em; color: #8b919d; text-transform: uppercase;">Vendedor: ${sale.employeeName}</span>
                                            <span style="font-size: 12px; font-weight: 500; color: #c1c7d3; font-family: 'JetBrains Mono', monospace;">Bs. ${fmt(sale.totalBs)}</span>
                                        </div>
                                        <!-- Fila 3: badges + botones acción -->
                                        <div style="display: flex; align-items: center; justify-content: space-between; border-top: 1px solid #414751; padding-top: 10px;">
                                            <div style="display: flex; gap: 6px; flex-wrap: wrap;">
                                                <span style="background: ${statusBg}; color: ${statusColor}; border: 1px solid ${statusBorder}; font-size: 10px; font-weight: 700; padding: 2px 8px; border-radius: 4px; text-transform: uppercase; letter-spacing: 0.04em;">${sale.status}</span>
                                                <span style="background: #32343e; color: #c1c7d3; font-size: 10px; font-weight: 700; padding: 2px 8px; border-radius: 4px; text-transform: uppercase;">${sale.paymentMethodStr || '--'}</span>
                                            </div>
                                            <div style="display: flex; gap: 6px;">
                                                <button class="view-sale-detail" data-index="${i}" title="Ver Detalle" style="background: none; border: none; cursor: pointer; padding: 6px; color: #a4c9ff; border-radius: 6px; display: flex; align-items: center;">
                                                    <span class="material-symbols-outlined" style="font-size: 18px;">visibility</span>
                                                </button>
                                                <button class="print-presupuesto" data-index="${i}" title="${isBudgetCard ? 'Ver Presupuesto' : 'Ver Factura'}" style="background: none; border: none; cursor: pointer; padding: 6px; color: #a4c9ff; border-radius: 6px; display: flex; align-items: center;">
                                                    <span class="material-symbols-outlined" style="font-size: 18px;">receipt_long</span>
                                                </button>
                                                ${isBudgetCard && sale.status === 'presupuesto' ? `
                                                    <button class="convert-to-sale" data-index="${i}" title="Facturar" style="background: none; border: none; cursor: pointer; padding: 6px; color: #4ae183; border-radius: 6px; display: flex; align-items: center;">
                                                        <span class="material-symbols-outlined" style="font-size: 18px;">shopping_cart_checkout</span>
                                                    </button>
                                                ` : ''}
                                            </div>
                                        </div>
                                    </div>
                                </div>
                                `;
                            }).join('')
                    }
                </div>
            </div>

            <!-- Detail Modal -->
            <div id="saleDetailModal" style="display: none; position: fixed; inset: 0; background: rgba(0,0,0,0.7); backdrop-filter: blur(4px); z-index: 2000; align-items: center; justify-content: center; padding: 1rem;">
                <div class="card" style="width: 100%; max-width: 600px; max-height: 90vh; overflow-y: auto; padding: 2rem; position: relative;">
                    <button id="closeDetailBtn" style="position: absolute; top: 1rem; right: 1rem; background: none; border: none; font-size: 1.5rem; cursor: pointer;">✕</button>
                    <div id="modalContent"></div>
                </div>
            </div>
        `;

        container.querySelector('#backToCartBtn').addEventListener('click', () => {
            currentView = 'cart';
            render();
        });

        container.querySelector('#refreshHistoryBtn')?.addEventListener('click', async () => {
            const btn = container.querySelector('#refreshHistoryBtn');
            btn.disabled = true;
            btn.textContent = '⏳...';
            await fetchDailySales();
            render();
        });


        container.querySelectorAll('.view-sale-detail').forEach(btn => {
            btn.addEventListener('click', () => {
                const sale = dailySales[parseInt(btn.dataset.index)];
                showSaleDetail(sale);
            });
        });

        container.querySelectorAll('.print-presupuesto').forEach(btn => {
            btn.addEventListener('click', async () => {
                const sale = dailySales[parseInt(btn.dataset.index)];
                
                let salePayments = [];
                if (sale.status !== 'presupuesto') {
                    const q = query(collection(db, "businesses", businessId, "payments"), where("saleId", "==", sale.id));
                    const paySnap = await getDocs(q);
                    salePayments = paySnap.docs.map(doc => doc.data());
                }
                
                await generateDocumentView(sale, salePayments);
            });
        });

        container.querySelectorAll('.convert-to-sale').forEach(btn => {
            btn.addEventListener('click', () => {
                const sale = dailySales[parseInt(btn.dataset.index)];
                convertToSale(sale);
            });
        });

        const modal = container.querySelector('#saleDetailModal');
        container.querySelector('#closeDetailBtn').addEventListener('click', () => {
            modal.style.display = 'none';
        });

        loadHistorySummary(container.querySelector('#historySummary'));
    }

    const getOrderCreatedTimestamp = (p) => {
        if (p.createdAt?.seconds) return p.createdAt.seconds;
        if (p.createdAt?.toDate) return Math.floor(p.createdAt.toDate().getTime() / 1000);
        if (p.createdAt instanceof Date) return Math.floor(p.createdAt.getTime() / 1000);
        return 0;
    };

    // Agrupar pedidos activos (Por Entregar / Entregado, sin facturar) por cliente y ordenar A-Z / Fecha Entrega descendente
    function buildOrderClientGroups(applySearchFilter = true) {
        const term = applySearchFilter ? normalizeText(ordersSearchTerm) : '';
        const pendingPedidos = allPedidos.filter(p =>
            p.orderStatus === 'Por Entregar' || p.orderStatus === 'Entregado' || (!p.orderStatus && p.status === 'pedido')
        );

        const filtered = term
            ? pendingPedidos.filter(p =>
                normalizeText(p.clientName).includes(term) ||
                normalizeText(p.correlative || p.id.slice(-6)).includes(term)
            )
            : pendingPedidos;

        const groupsMap = new Map();
        filtered.forEach(pedido => {
            const displayClient = (pedido.clientName || 'Sin Cliente').trim();
            const groupKey = pedido.clientId
                ? `id:${pedido.clientId}`
                : `name:${normalizeText(displayClient)}`;

            if (!groupsMap.has(groupKey)) {
                groupsMap.set(groupKey, {
                    groupKey,
                    clientId: pedido.clientId || null,
                    clientName: displayClient,
                    pedidos: []
                });
            }
            groupsMap.get(groupKey).pedidos.push(pedido);
        });

        const groups = Array.from(groupsMap.values());
        // Ordenar clientes alfabéticamente de A a la Z ignorando mayúsculas y acentos
        groups.sort((a, b) => a.clientName.localeCompare(b.clientName, 'es', { sensitivity: 'base' }));

        // Ordenar pedidos de cada cliente por fecha de entrega desde la más reciente hasta la más antigua
        groups.forEach(group => {
            group.pedidos.sort((a, b) => {
                const dateA = String(a.deliveryDate || '');
                const dateB = String(b.deliveryDate || '');
                if (dateA !== dateB) return dateB.localeCompare(dateA);
                return getOrderCreatedTimestamp(b) - getOrderCreatedTimestamp(a);
            });
        });

        return groups;
    }

    function bindOrderActionEvents(rootEl, groups, onAfterMutation) {
        const findPedidoById = (id) => allPedidos.find(p => p.id === id);

        // Clic en Fecha de Entrega -> Modal resumen de pedido
        rootEl.querySelectorAll('.order-date-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                const pedido = findPedidoById(btn.dataset.id);
                if (pedido) showSaleDetail(pedido);
            });
        });

        const applyOrderStatusChange = async (pedido, newStatus) => {
            try {
                const pedidoRef = doc(db, "businesses", businessId, "sales", pedido.id);
                await updateDoc(pedidoRef, { orderStatus: newStatus });
                showNotification("✅ Estado actualizado.", "success");
                if (onAfterMutation) await onAfterMutation();
            } catch (err) {
                console.error("Error actualizando estado:", err);
                showNotification("Error al actualizar el estado del pedido.");
            }
        };

        // Cambio de estado del pedido
        rootEl.querySelectorAll('.order-status-select').forEach(sel => {
            sel.addEventListener('change', async (e) => {
                const newStatus = e.target.value;
                const pedido = findPedidoById(sel.dataset.id);
                if (!pedido) return;

                const previousStatus = pedido.orderStatus || 'Por Entregar';
                if (previousStatus === 'Entregado' && newStatus === 'Por Entregar') {
                    sel.value = previousStatus;
                    showConfirmModal(
                        "Revertir Estado",
                        "¿Está seguro que quiere revertir el estado a <b>Por Entregar</b>?",
                        () => applyOrderStatusChange(pedido, newStatus),
                        "Confirmar",
                        "Cancelar",
                        "⚠️"
                    );
                    return;
                }

                await applyOrderStatusChange(pedido, newStatus);
            });
        });

        // Botón Ver Detalle
        rootEl.querySelectorAll('.view-order-detail').forEach(btn => {
            btn.addEventListener('click', () => {
                const pedido = findPedidoById(btn.dataset.id);
                if (pedido) showSaleDetail(pedido);
            });
        });

        // Botón Imprimir
        rootEl.querySelectorAll('.print-order').forEach(btn => {
            btn.addEventListener('click', async () => {
                const pedido = findPedidoById(btn.dataset.id);
                if (!pedido) return;
                const q = query(collection(db, "businesses", businessId, "payments"), where("saleId", "==", pedido.id));
                const paySnap = await getDocs(q);
                const salePayments = paySnap.docs.map(d => d.data());
                await generateDocumentView(pedido, salePayments);
            });
        });

        // Botón Eliminar
        rootEl.querySelectorAll('.delete-order').forEach(btn => {
            btn.addEventListener('click', () => {
                const pedido = findPedidoById(btn.dataset.id);
                if (!pedido) return;

                const confirmModal = document.createElement('div');
                confirmModal.style.cssText = 'position: fixed; inset: 0; background: rgba(0,0,0,0.7); backdrop-filter: blur(4px); z-index: 3000; display: flex; align-items: center; justify-content: center; padding: 1rem;';

                confirmModal.innerHTML = `
                    <div class="card" style="width: 100%; max-width: 400px; padding: 2rem; text-align: center; position: relative;">
                        <div style="font-size: 3.5rem; margin-bottom: 1rem; line-height: 1;">🗑️</div>
                        <h3 style="margin-bottom: 0.5rem; font-weight: 700; font-size: 1.25rem;">Eliminar Pedido</h3>
                        <p style="margin-bottom: 1.5rem; color: var(--text-muted); font-size: 0.9rem; line-height: 1.5;">¿Estás seguro de que deseas eliminar este pedido? Esta acción borrará el pedido y sus pagos asociados, y <b>no se puede deshacer</b>.</p>
                        <div style="display: flex; gap: 1rem; justify-content: center; margin-top: 1.5rem;">
                            <button class="btn btn-outline" id="cancelConfirmBtn" style="flex: 1; padding: 0.75rem;">Cancelar</button>
                            <button class="btn btn-primary" id="acceptConfirmBtn" style="flex: 1; padding: 0.75rem; background: #ef4444; border-color: #ef4444; color: white;">Sí, Eliminar</button>
                        </div>
                    </div>
                `;
                document.body.appendChild(confirmModal);

                confirmModal.querySelector('#cancelConfirmBtn').addEventListener('click', () => {
                    document.body.removeChild(confirmModal);
                });

                confirmModal.querySelector('#acceptConfirmBtn').addEventListener('click', async () => {
                    document.body.removeChild(confirmModal);
                    btn.innerHTML = '⏳';
                    btn.disabled = true;
                    try {
                        const q = query(collection(db, "businesses", businessId, "payments"), where("saleId", "==", pedido.id));
                        const paySnap = await getDocs(q);
                        const deletePromises = paySnap.docs.map(payDoc => deleteDoc(doc(db, "businesses", businessId, "payments", payDoc.id)));
                        await Promise.all(deletePromises);
                        await deleteDoc(doc(db, "businesses", businessId, "sales", pedido.id));
                        showNotification("✅ Pedido eliminado", "success");
                        if (onAfterMutation) await onAfterMutation();
                    } catch (err) {
                        console.error("Error al eliminar:", err);
                        showNotification("Error al eliminar pedido");
                        btn.innerHTML = '🗑️';
                        btn.disabled = false;
                    }
                });
            });
        });

        // Botón Editar
        rootEl.querySelectorAll('.edit-order').forEach(btn => {
            btn.addEventListener('click', async () => {
                const pedido = findPedidoById(btn.dataset.id);
                if (!pedido) return;
                convertingBudgetId = pedido.id;
                cart = [...(pedido.items || [])];
                settings = { status: 'contado', ...pedido.settings, type: 'pedido' };
                deliveryDate = pedido.deliveryDate || '';
                const cli = clients.find(c => c.id === pedido.clientId);
                if (cli) selectedClient = cli;

                const q = query(collection(db, "businesses", businessId, "payments"), where("saleId", "==", pedido.id));
                const paySnap = await getDocs(q);
                payments = paySnap.docs.map(d => {
                    const data = d.data();
                    return {
                        ...data,
                        rate: data.rate || data.bcvRate || bcvRate || 1,
                        ref: data.ref || data.reference || '',
                        isOld: true,
                        id: d.id
                    };
                });

                currentView = 'cart';
                render();
            });
        });

        // Botón Agregar Pago
        rootEl.querySelectorAll('.add-order-payment').forEach(btn => {
            btn.addEventListener('click', () => {
                const pedido = findPedidoById(btn.dataset.id);
                if (!pedido) return;
                const total = parseFloat(pedido.totalUSD || 0);
                const paid = parseFloat(pedido.paidUSD || 0);
                const rem = (pedido.remainingUSD !== undefined && pedido.remainingUSD !== null)
                    ? parseFloat(pedido.remainingUSD)
                    : Math.max(0, total - paid);
                if (rem <= 0.01) return;

                showReceivablePaymentModal({ ...pedido, remainingUSD: rem }, async () => {
                    if (onAfterMutation) await onAfterMutation();
                });
            });
        });

        // Botón Pago Global (solo clientes con 2 o más pedidos)
        rootEl.querySelectorAll('.global-order-pay').forEach(btn => {
            btn.addEventListener('click', () => {
                const group = groups.find(g => g.groupKey === btn.dataset.groupKey);
                if (!group) return;

                const pendingPedidos = group.pedidos
                    .map(p => {
                        const total = parseFloat(p.totalUSD || 0);
                        const paid = parseFloat(p.paidUSD || 0);
                        const rem = (p.remainingUSD !== undefined && p.remainingUSD !== null)
                            ? parseFloat(p.remainingUSD)
                            : Math.max(0, total - paid);
                        return { ...p, remainingUSD: Math.max(0, rem) };
                    })
                    .filter(p => p.remainingUSD > 0.01);

                const totalDebt = pendingPedidos.reduce((acc, p) => acc + p.remainingUSD, 0);
                if (totalDebt <= 0.01 || pendingPedidos.length === 0) return;

                showReceivableMassPaymentModal({
                    clientId: group.clientId || '',
                    clientName: group.clientName,
                    totalDebt,
                    sortByDeliveryDateAsc: true,
                    sales: pendingPedidos
                }, async () => {
                    if (onAfterMutation) await onAfterMutation();
                });
            });
        });

        // Botón Facturar
        rootEl.querySelectorAll('.bill-order').forEach(btn => {
            btn.addEventListener('click', async () => {
                const pedido = findPedidoById(btn.dataset.id);
                if (!pedido) return;
                convertingBudgetId = pedido.id;
                cart = [...(pedido.items || [])];
                settings = { status: 'contado', ...pedido.settings, type: 'venta' };
                const cli = clients.find(c => c.id === pedido.clientId);
                if (cli) selectedClient = cli;

                const q = query(collection(db, "businesses", businessId, "payments"), where("saleId", "==", pedido.id));
                const paySnap = await getDocs(q);
                payments = paySnap.docs.map(d => {
                    const data = d.data();
                    return {
                        ...data,
                        rate: data.rate || data.bcvRate || bcvRate || 1,
                        ref: data.ref || data.reference || '',
                        isOld: true,
                        id: d.id
                    };
                });

                currentView = 'cart';
                render();
            });
        });
    }

    function renderOrdersView() {

        container.innerHTML = `
            <style>
                .orders-header-bar {
                    padding: 0.5rem 1.25rem;
                    display: flex;
                    flex-wrap: wrap;
                    align-items: center;
                    gap: 0.75rem;
                    justify-content: space-between;
                    flex: none;
                    margin: 0;
                }
                .orders-header-actions {
                    display: flex;
                    gap: 0.5rem;
                    align-items: center;
                    flex-wrap: nowrap;
                    flex: 1;
                    justify-content: flex-end;
                }
                .orders-search-input {
                    flex: 1;
                    width: 100%;
                    max-width: 320px;
                    min-width: 150px;
                    height: 38px;
                    padding: 0 0.85rem;
                    border-radius: 10px;
                    border: 1px solid var(--border);
                    background: var(--background);
                    color: var(--text-main);
                    font-size: 0.85rem;
                    font-family: inherit;
                    outline: none;
                    transition: border-color 0.2s, box-shadow 0.2s;
                }
                .orders-search-input:focus {
                    border-color: var(--primary);
                    box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.12);
                }
                .orders-cards-wrap {
                    display: flex;
                    flex-direction: column;
                    align-items: center;
                    gap: 0.85rem;
                }
                .orders-client-group {
                    width: 100%;
                    max-width: 850px;
                    background: var(--surface);
                    border: 1px solid var(--border);
                    border-left: 4px solid var(--primary);
                    border-radius: 12px;
                    margin: 0;
                    overflow: hidden;
                }
                .orders-client-header {
                    display: flex;
                    align-items: center;
                    justify-content: space-between;
                    gap: 0.75rem;
                    padding: 0.6rem 0.9rem;
                    background: var(--background);
                    border-bottom: 1px solid var(--border);
                }
                .orders-client-title {
                    margin: 0;
                    font-size: 0.95rem;
                    font-weight: 800;
                    color: var(--text-main);
                    white-space: nowrap;
                    overflow: hidden;
                    text-overflow: ellipsis;
                }
                .orders-client-link {
                    background: transparent;
                    border: none;
                    padding: 0.15rem 0.35rem;
                    margin-left: -0.35rem;
                    border-radius: 6px;
                    cursor: pointer;
                    display: inline-flex;
                    align-items: center;
                    gap: 0.35rem;
                    font-family: inherit;
                    text-align: left;
                    max-width: 100%;
                    transition: background-color 0.15s;
                }
                .orders-client-link:hover {
                    background: rgba(37, 99, 235, 0.12);
                    text-decoration: underline;
                }
                .orders-client-link-arrow {
                    font-size: 1rem;
                    opacity: 0.75;
                    flex-shrink: 0;
                    line-height: 1;
                }
                .orders-client-count {
                    font-size: 0.72rem;
                    font-weight: 700;
                    color: var(--text-muted);
                    background: var(--surface);
                    border: 1px solid var(--border);
                    padding: 0.12rem 0.55rem;
                    border-radius: 999px;
                    white-space: nowrap;
                }
                .orders-client-header-right {
                    display: inline-flex;
                    align-items: center;
                    gap: 0.45rem;
                    flex-shrink: 0;
                    flex-wrap: wrap;
                    justify-content: flex-end;
                }
                .orders-client-remaining {
                    font-size: 0.74rem;
                    font-weight: 700;
                    background: var(--surface);
                    border: 1px solid var(--border);
                    padding: 0.12rem 0.55rem;
                    border-radius: 999px;
                    white-space: nowrap;
                }
                .orders-table-wrap {
                    width: 100%;
                    overflow-x: auto;
                }
                .orders-table {
                    width: 100%;
                    border-collapse: collapse;
                }
                .orders-table th {
                    padding: 0.45rem 0.45rem;
                    text-align: center;
                    font-size: 0.68rem;
                    font-weight: 700;
                    color: var(--text-muted);
                    text-transform: uppercase;
                    letter-spacing: 0.04em;
                    border-bottom: 1px solid var(--border);
                    white-space: nowrap;
                }
                .orders-table th:first-child,
                .orders-table td:first-child {
                    padding-left: 0.75rem;
                }
                .orders-table th:last-child,
                .orders-table td:last-child {
                    padding-right: 0.75rem;
                }
                .orders-table td {
                    padding: 0.55rem 0.45rem;
                    border-bottom: 1px solid var(--border);
                    font-size: 0.82rem;
                    color: var(--text-main);
                    text-align: center;
                    vertical-align: middle;
                    white-space: nowrap;
                }
                .orders-table tbody tr:last-child td {
                    border-bottom: none;
                }
                .order-date-btn {
                    background: rgba(37, 99, 235, 0.1);
                    color: var(--primary);
                    border: 1px solid rgba(37, 99, 235, 0.25);
                    border-radius: 8px;
                    padding: 0.22rem 0.45rem;
                    font-size: 0.76rem;
                    font-weight: 700;
                    cursor: pointer;
                    display: inline-flex;
                    flex-direction: column;
                    align-items: center;
                    margin: 0 auto;
                    line-height: 1.15;
                    font-family: inherit;
                    transition: transform 0.12s, background-color 0.15s;
                }
                .order-date-btn:hover {
                    background: rgba(37, 99, 235, 0.18);
                }
                .order-date-btn.overdue {
                    background: rgba(239, 68, 68, 0.12);
                    color: var(--danger);
                    border-color: rgba(239, 68, 68, 0.35);
                }
                .order-date-btn.overdue:hover {
                    background: rgba(239, 68, 68, 0.2);
                }
                .order-overdue-badge {
                    font-size: 0.62rem;
                    font-weight: 800;
                    text-transform: uppercase;
                    letter-spacing: 0.03em;
                }
                .order-row-overdue {
                    background: rgba(239, 68, 68, 0.04);
                }
                .order-actions-group {
                    display: inline-flex;
                    gap: 0.25rem;
                    justify-content: center;
                    align-items: center;
                }
                .order-action-btn {
                    width: 30px !important;
                    height: 30px !important;
                    min-width: 30px;
                    padding: 0 !important;
                    border-radius: 8px !important;
                    display: inline-flex !important;
                    align-items: center;
                    justify-content: center;
                    font-size: 0.85rem !important;
                    line-height: 1;
                }
                @media (max-width: 767px) {
                    .orders-header-bar {
                        padding: 0.6rem 0.85rem;
                        gap: 0.55rem;
                    }
                    .orders-header-bar .flex-stack-mobile {
                        flex-direction: row !important;
                        align-items: center !important;
                        justify-content: flex-start !important;
                        width: 100%;
                        gap: 0.75rem !important;
                    }
                    .orders-header-bar h2 {
                        font-size: 1.25rem !important;
                    }
                    .orders-header-actions {
                        flex: 0 0 100%;
                        width: 100%;
                    }
                    .orders-search-input {
                        max-width: none;
                        min-width: 0;
                    }
                    #ordersListContainer {
                        padding: 0.65rem 0.5rem !important;
                    }
                    .orders-client-group {
                        max-width: 100%;
                    }
                    .orders-client-header {
                        flex-direction: column;
                        align-items: stretch;
                        gap: 0.45rem;
                        padding: 0.65rem 0.75rem;
                    }
                    .orders-client-title {
                        white-space: normal;
                        overflow: visible;
                        text-overflow: clip;
                        line-height: 1.25;
                    }
                    .orders-client-header-right {
                        width: 100%;
                        justify-content: flex-start;
                        gap: 0.45rem;
                    }
                    .orders-client-header-right .orders-client-count {
                        margin-left: auto;
                    }
                    .orders-table-wrap {
                        overflow-x: hidden;
                    }
                    .orders-table,
                    .orders-table thead,
                    .orders-table tbody {
                        display: block;
                        width: 100%;
                    }
                    .orders-table thead tr {
                        display: grid;
                        grid-template-columns: 1.12fr 1.12fr 0.76fr;
                        width: 100%;
                        align-items: center;
                    }
                    .orders-table tbody tr {
                        display: flex;
                        flex-wrap: wrap;
                        width: 100%;
                        align-items: center;
                        border-bottom: 1px solid var(--border);
                    }
                    .orders-table tbody tr:last-child {
                        border-bottom: none;
                    }
                    .orders-table th:nth-child(3),
                    .orders-table td:nth-child(3),
                    .orders-table th:nth-child(4),
                    .orders-table td:nth-child(4),
                    .orders-table th:nth-child(6),
                    .orders-table th:nth-child(7) {
                        display: none;
                    }
                    .orders-table th {
                        padding: 0.45rem 0.25rem;
                        font-size: 0.64rem;
                    }
                    .orders-table td {
                        border-bottom: none;
                        padding: 0.5rem 0.25rem 0.4rem;
                        font-size: 0.78rem;
                        min-width: 0;
                        overflow: hidden;
                        text-overflow: ellipsis;
                    }
                    .orders-table td:nth-child(1),
                    .orders-table td:nth-child(2) {
                        flex: 0 0 37.33%;
                        width: 37.33%;
                        display: flex;
                        align-items: center;
                        justify-content: center;
                    }
                    .orders-table td:nth-child(5) {
                        flex: 0 0 25.34%;
                        width: 25.34%;
                        display: flex;
                        align-items: center;
                        justify-content: center;
                    }
                    .orders-table th:first-child,
                    .orders-table td:first-child {
                        padding-left: 0.4rem;
                    }
                    .orders-table th:nth-child(5),
                    .orders-table td:nth-child(5) {
                        padding-right: 0.4rem;
                    }
                    .orders-table td:nth-child(6) {
                        flex: 0 0 33%;
                        width: 33%;
                        display: flex;
                        align-items: center;
                        justify-content: flex-end;
                        padding: 0.4rem 0.2rem 0.55rem 0.35rem !important;
                        border-top: 1px dashed var(--border);
                        background: rgba(148, 163, 184, 0.04);
                    }
                    .orders-table td:nth-child(6) .order-status-select {
                        font-size: 0.68rem !important;
                        padding: 0.15rem 0.45rem !important;
                        height: 28px;
                        line-height: 1.2;
                        max-width: 100%;
                    }
                    .orders-table td:nth-child(7) {
                        flex: 0 0 67%;
                        width: 67%;
                        display: flex;
                        align-items: center;
                        justify-content: flex-start;
                        padding: 0.4rem 0.35rem 0.55rem 0.2rem !important;
                        border-top: 1px dashed var(--border);
                        background: rgba(148, 163, 184, 0.04);
                    }
                    .orders-table td:nth-child(7) .order-actions-group {
                        display: inline-flex;
                        justify-content: flex-start;
                        flex-wrap: nowrap;
                        gap: 0.3rem;
                    }
                    .orders-table td:nth-child(7) .order-action-btn {
                        width: 28px !important;
                        height: 28px !important;
                        min-width: 28px !important;
                        font-size: 0.8rem !important;
                    }
                    .order-date-btn {
                        font-size: 0.72rem;
                        padding: 0.2rem 0.35rem;
                    }
                }
            </style>
            <div style="position: absolute; top: 0.75rem; bottom: 0.75rem; left: 0.75rem; right: 0.75rem; display: flex; flex-direction: column; gap: 8px; overflow: hidden;">
                <div class="card orders-header-bar">
                    <div class="flex items-center flex-stack-mobile" style="gap: 1rem;">
                        <button id="backToCartBtnOrders" class="btn btn-outline" style="height: 38px; width: auto; font-size: 0.85rem; padding: 0.5rem 1rem;">← Volver</button>
                        <h2 style="font-size: 1.5rem; font-weight: 800; color: var(--primary); margin: 0;">📦 Pedidos</h2>
                    </div>

                    <div class="orders-header-actions">
                        <button
                            id="openProductionBtn"
                            class="btn btn-outline flex-shrink-0"
                            title="Producción"
                            aria-label="Producción"
                            style="width: 38px; height: 38px; min-width: 38px; padding: 0; border-radius: 10px; display: inline-flex; align-items: center; justify-content: center;"
                        >
                            ${getProductionIconSvg(22)}
                        </button>
                        <button
                            id="openToDeliverBtn"
                            class="btn btn-outline flex-shrink-0"
                            title="Por Entregar"
                            aria-label="Por Entregar"
                            style="width: 38px; height: 38px; min-width: 38px; padding: 0; border-radius: 10px; display: inline-flex; align-items: center; justify-content: center;"
                        >
                            ${getToDeliverIconSvg(22)}
                        </button>
                        <input
                            type="search"
                            id="orderSearchInput"
                            class="orders-search-input"
                            placeholder="🔍 Buscar cliente o correlativo..."
                            value="${escapeHtml(ordersSearchTerm)}"
                            autocomplete="off"
                        >
                    </div>
                </div>

                <div id="ordersListContainer" class="card" style="flex: 1; overflow-y: auto; padding: 0.75rem 1.25rem; margin: 0;"></div>
            </div>

            <!-- Detail Modal -->
            <div id="saleDetailModal" style="display: none; position: fixed; inset: 0; background: rgba(0,0,0,0.7); backdrop-filter: blur(4px); z-index: 2000; align-items: center; justify-content: center; padding: 1rem;">
                <div class="card" style="width: 100%; max-width: 600px; max-height: 90vh; overflow-y: auto; padding: 2rem; position: relative;">
                    <button id="closeDetailBtn" style="position: absolute; top: 1rem; right: 1rem; background: none; border: none; font-size: 1.5rem; cursor: pointer; color: var(--text-main);">✕</button>
                    <div id="modalContent"></div>
                </div>
            </div>
        `;

        const findPedidoById = (id) => allPedidos.find(p => p.id === id);

        const renderOrdersList = () => {
            const listEl = container.querySelector('#ordersListContainer');
            if (!listEl) return;

            const groups = buildOrderClientGroups(true);
            const todayStr = getToday();

            if (groups.length === 0) {
                const emptyMsg = ordersSearchTerm.trim()
                    ? `No se encontraron pedidos por entregar para "${escapeHtml(ordersSearchTerm.trim())}".`
                    : 'No hay pedidos por entregar.';
                listEl.innerHTML = `<p class="text-muted" style="text-align: center; padding: 3rem;">${emptyMsg}</p>`;
                return;
            }

            listEl.innerHTML = `<div class="orders-cards-wrap">${groups.map(group => {
                const totalRemainingUSD = group.pedidos.reduce((acc, p) => {
                    const t = parseFloat(p.totalUSD || 0);
                    const paid = parseFloat(p.paidUSD || 0);
                    const rem = (p.remainingUSD !== undefined && p.remainingUSD !== null)
                        ? parseFloat(p.remainingUSD)
                        : Math.max(0, t - paid);
                    return acc + Math.max(0, rem);
                }, 0);
                const hasMultipleOrders = group.pedidos.length >= 2;
                const remColor = totalRemainingUSD > 0.01 ? 'var(--danger)' : 'var(--success)';

                return `
                <div class="orders-client-group">
                    <div class="orders-client-header">
                        <button type="button" class="orders-client-title orders-client-link" data-group-key="${escapeHtml(group.groupKey)}" title="Ver detalle de pedidos de ${escapeHtml(group.clientName)}">
                            <span>${escapeHtml(group.clientName)}</span>
                            <span class="orders-client-link-arrow" aria-hidden="true">›</span>
                        </button>
                        <div class="orders-client-header-right">
                            <span class="orders-client-remaining" style="color: ${remColor};">Restante: $${fmt(totalRemainingUSD)}</span>
                            ${hasMultipleOrders ? `<button type="button" class="btn btn-outline order-action-btn global-order-pay" data-group-key="${escapeHtml(group.groupKey)}" title="Cargar Pago Global" aria-label="Cargar Pago Global" ${totalRemainingUSD <= 0.01 ? 'disabled style="opacity: 0.4; cursor: not-allowed;"' : ''}>💲</button>` : ''}
                            <span class="orders-client-count">${group.pedidos.length} ${group.pedidos.length === 1 ? 'pedido' : 'pedidos'}</span>
                        </div>
                    </div>
                    <div class="orders-table-wrap">
                        <table class="orders-table">
                            <thead>
                                <tr>
                                    <th>Fecha Entrega</th>
                                    <th>Correlativo</th>
                                    <th>Total ($)</th>
                                    <th>Abonado ($)</th>
                                    <th>Restante ($)</th>
                                    <th>Estado</th>
                                    <th>Acciones</th>
                                </tr>
                            </thead>
                            <tbody>
                                ${group.pedidos.map(pedido => {
                                    const totalUSD = parseFloat(pedido.totalUSD || 0);
                                    const paidUSD = parseFloat(pedido.paidUSD || 0);
                                    const remainingUSD = pedido.remainingUSD !== undefined && pedido.remainingUSD !== null
                                        ? parseFloat(pedido.remainingUSD)
                                        : Math.max(0, totalUSD - paidUSD);
                                    const currentStatus = pedido.orderStatus || 'Por Entregar';
                                    const isOverdue = Boolean(currentStatus === 'Por Entregar' && pedido.deliveryDate && pedido.deliveryDate < todayStr);
                                    const formattedDate = pedido.deliveryDate
                                        ? formatDateToDDMMYYYY(pedido.deliveryDate)
                                        : 'Sin fecha';
                                    const correlativeStr = escapeHtml(pedido.correlative || pedido.id.slice(-6).toUpperCase());
                                    const estadoColor = currentStatus === 'Entregado' ? '#10b981' : '#f59e0b';

                                    return `
                                    <tr class="${isOverdue ? 'order-row-overdue' : ''}">
                                        <td>
                                            <button
                                                type="button"
                                                class="order-date-btn ${isOverdue ? 'overdue' : ''}"
                                                data-id="${escapeHtml(pedido.id)}"
                                                title="Ver resumen del pedido"
                                            >
                                                <span>📅 ${formattedDate}</span>
                                                ${isOverdue ? '<span class="order-overdue-badge">Atrasado</span>' : ''}
                                            </button>
                                        </td>
                                        <td style="font-weight: 600;">${correlativeStr}</td>
                                        <td style="font-weight: 800;">$${fmt(totalUSD)}</td>
                                        <td style="font-weight: 600; color: var(--success);">$${fmt(paidUSD)}</td>
                                        <td style="font-weight: 700; color: ${remainingUSD > 0.01 ? 'var(--danger)' : 'var(--success)'};">$${fmt(remainingUSD)}</td>
                                        <td>
                                            <select
                                                class="order-status-select"
                                                data-id="${escapeHtml(pedido.id)}"
                                                style="padding: 0.18rem 0.45rem; border-radius: 20px; font-size: 0.72rem; font-weight: 700; background-color: ${estadoColor}20; color: ${estadoColor}; border: 1px solid ${estadoColor}40; outline: none; cursor: pointer;"
                                            >
                                                <option value="Por Entregar" ${currentStatus === 'Por Entregar' ? 'selected' : ''}>Por Entregar</option>
                                                <option value="Entregado" ${currentStatus === 'Entregado' ? 'selected' : ''}>Entregado</option>
                                            </select>
                                        </td>
                                        <td>
                                            <div class="order-actions-group">
                                                <button class="btn btn-outline order-action-btn view-order-detail" data-id="${escapeHtml(pedido.id)}" title="Ver Detalle" aria-label="Ver Detalle">👁️</button>
                                                <button class="btn btn-outline order-action-btn print-order" data-id="${escapeHtml(pedido.id)}" title="Imprimir PDF" aria-label="Imprimir PDF">🖨️</button>
                                                <button class="btn btn-outline order-action-btn edit-order" data-id="${escapeHtml(pedido.id)}" title="Editar" aria-label="Editar">✏️</button>
                                                <button class="btn btn-outline order-action-btn delete-order" data-id="${escapeHtml(pedido.id)}" style="color: #ef4444; border-color: rgba(239, 68, 68, 0.4);" title="Eliminar" aria-label="Eliminar">🗑️</button>
                                                <button class="btn btn-outline order-action-btn add-order-payment" data-id="${escapeHtml(pedido.id)}" title="${remainingUSD <= 0.01 ? 'Pedido pagado en su totalidad' : 'Agregar Pago'}" aria-label="Agregar Pago" ${remainingUSD <= 0.01 ? 'disabled style="opacity: 0.4; cursor: not-allowed;"' : ''}>💲</button>
                                                <button class="btn btn-outline order-action-btn bill-order" data-id="${escapeHtml(pedido.id)}" title="Facturar" aria-label="Facturar">🛒</button>
                                            </div>
                                        </td>
                                    </tr>
                                    `;
                                }).join('')}
                            </tbody>
                        </table>
                    </div>
                </div>
            `; }).join('')}</div>`;

            // Clic en nombre del cliente -> Nueva vista de detalle de pedidos del cliente
            listEl.querySelectorAll('.orders-client-link').forEach(btn => {
                btn.addEventListener('click', () => {
                    selectedOrderClientKey = btn.dataset.groupKey;
                    currentView = 'order_client_detail';
                    render();
                });
            });

            bindOrderActionEvents(listEl, groups, async () => {
                await loadPedidos();
                renderOrdersList();
            });
        };

        container.querySelector('#backToCartBtnOrders').addEventListener('click', () => {
            selectedOrderClientKey = null;
            currentView = 'cart';
            render();
        });

        container.querySelector('#orderSearchInput').addEventListener('input', (e) => {
            ordersSearchTerm = e.target.value;
            renderOrdersList();
        });

        const modal = container.querySelector('#saleDetailModal');
        container.querySelector('#closeDetailBtn').addEventListener('click', () => {
            modal.style.display = 'none';
        });

        container.querySelector('#openProductionBtn').addEventListener('click', () => {
            productionStartDate = getToday();
            productionEndDate = getToday();
            currentView = 'production';
            render();
        });

        container.querySelector('#openToDeliverBtn').addEventListener('click', async () => {
            toDeliverSearchTerm = '';
            await loadPedidos();
            currentView = 'to_deliver';
            render();
        });

        renderOrdersList();
    }

    function renderOrderClientDetailView() {
        const groups = buildOrderClientGroups(false);
        const group = groups.find(g => g.groupKey === selectedOrderClientKey);
        if (!group || group.pedidos.length === 0) {
            selectedOrderClientKey = null;
            currentView = 'orders';
            renderOrdersView();
            return;
        }

        const todayStr = getToday();
        const totalRemainingUSD = group.pedidos.reduce((acc, p) => {
            const t = parseFloat(p.totalUSD || 0);
            const paid = parseFloat(p.paidUSD || 0);
            const rem = (p.remainingUSD !== undefined && p.remainingUSD !== null)
                ? parseFloat(p.remainingUSD)
                : Math.max(0, t - paid);
            return acc + Math.max(0, rem);
        }, 0);
        const hasMultipleOrders = group.pedidos.length >= 2;
        const remColor = totalRemainingUSD > 0.01 ? 'var(--danger)' : 'var(--success)';

        container.innerHTML = `
            <style>
                .order-client-detail-header {
                    padding: 0.65rem 1.25rem;
                    display: flex;
                    flex-wrap: wrap;
                    align-items: center;
                    justify-content: space-between;
                    gap: 0.75rem;
                    flex: none;
                    margin: 0;
                }
                .order-client-detail-left {
                    display: flex;
                    align-items: center;
                    gap: 0.85rem;
                    min-width: 0;
                }
                .order-client-detail-name {
                    font-size: 1.3rem;
                    font-weight: 800;
                    color: var(--primary);
                    margin: 0;
                    white-space: nowrap;
                    overflow: hidden;
                    text-overflow: ellipsis;
                }
                .order-client-detail-right {
                    display: inline-flex;
                    align-items: center;
                    gap: 0.5rem;
                    flex-wrap: wrap;
                    margin-left: auto;
                }
                .orders-client-remaining {
                    font-size: 0.76rem;
                    font-weight: 700;
                    background: var(--surface);
                    border: 1px solid var(--border);
                    padding: 0.16rem 0.6rem;
                    border-radius: 999px;
                    white-space: nowrap;
                }
                .orders-client-count {
                    font-size: 0.74rem;
                    font-weight: 700;
                    color: var(--text-muted);
                    background: var(--surface);
                    border: 1px solid var(--border);
                    padding: 0.16rem 0.6rem;
                    border-radius: 999px;
                    white-space: nowrap;
                }
                .order-detail-cards-wrap {
                    display: flex;
                    flex-direction: column;
                    align-items: center;
                    gap: 0.9rem;
                }
                .order-detail-card {
                    width: 100%;
                    max-width: 850px;
                    background: var(--surface);
                    border: 1px solid var(--border);
                    border-left: 4px solid var(--primary);
                    border-radius: 12px;
                    overflow: hidden;
                }
                .order-detail-card.overdue {
                    border-left-color: var(--danger);
                }
                .order-detail-card-head {
                    display: flex;
                    align-items: center;
                    justify-content: space-between;
                    gap: 0.65rem;
                    flex-wrap: wrap;
                    padding: 0.65rem 0.9rem;
                    background: var(--background);
                    border-bottom: 1px solid var(--border);
                }
                .order-detail-head-left {
                    display: flex;
                    align-items: center;
                    gap: 0.55rem;
                    flex-wrap: wrap;
                }
                .order-detail-correlative {
                    font-family: monospace;
                    font-size: 0.82rem;
                    font-weight: 700;
                    color: var(--text-main);
                    background: var(--surface);
                    border: 1px solid var(--border);
                    padding: 0.18rem 0.55rem;
                    border-radius: 8px;
                }
                .order-date-btn {
                    background: rgba(37, 99, 235, 0.1);
                    color: var(--primary);
                    border: 1px solid rgba(37, 99, 235, 0.25);
                    border-radius: 8px;
                    padding: 0.22rem 0.55rem;
                    font-size: 0.78rem;
                    font-weight: 700;
                    cursor: pointer;
                    display: inline-flex;
                    align-items: center;
                    gap: 0.35rem;
                    line-height: 1.2;
                    font-family: inherit;
                    transition: background-color 0.15s;
                }
                .order-date-btn:hover {
                    background: rgba(37, 99, 235, 0.18);
                }
                .order-date-btn.overdue {
                    background: rgba(239, 68, 68, 0.12);
                    color: var(--danger);
                    border-color: rgba(239, 68, 68, 0.35);
                }
                .order-date-btn.overdue:hover {
                    background: rgba(239, 68, 68, 0.2);
                }
                .order-overdue-badge {
                    font-size: 0.62rem;
                    font-weight: 800;
                    text-transform: uppercase;
                    letter-spacing: 0.03em;
                }
                .order-detail-products {
                    padding: 0.75rem 0.9rem;
                }
                .order-detail-products-title {
                    font-size: 0.68rem;
                    font-weight: 700;
                    text-transform: uppercase;
                    letter-spacing: 0.05em;
                    color: var(--text-muted);
                    margin-bottom: 0.5rem;
                }
                .order-detail-item-row {
                    display: flex;
                    justify-content: space-between;
                    align-items: flex-start;
                    gap: 0.75rem;
                    padding: 0.42rem 0;
                    border-bottom: 1px dashed var(--border);
                    font-size: 0.85rem;
                }
                .order-detail-item-row:last-child {
                    border-bottom: none;
                    padding-bottom: 0;
                }
                .order-detail-item-main {
                    display: flex;
                    align-items: flex-start;
                    gap: 0.45rem;
                    min-width: 0;
                    flex: 1;
                }
                .order-detail-qty-badge {
                    color: var(--text-main);
                    font-weight: 600;
                    font-size: inherit;
                    font-family: inherit;
                    line-height: 1.3;
                    flex-shrink: 0;
                }
                .order-detail-item-name {
                    font-weight: 600;
                    color: var(--text-main);
                    line-height: 1.3;
                    word-break: break-word;
                }
                .order-detail-item-sub {
                    font-size: 0.72rem;
                    color: var(--text-muted);
                    margin-top: 0.12rem;
                }
                .order-detail-item-price {
                    font-weight: 700;
                    color: var(--text-main);
                    white-space: nowrap;
                    flex-shrink: 0;
                }
                .order-detail-card-foot {
                    display: flex;
                    align-items: center;
                    justify-content: space-between;
                    gap: 0.75rem;
                    flex-wrap: wrap;
                    padding: 0.65rem 0.9rem;
                    background: rgba(148, 163, 184, 0.05);
                    border-top: 1px solid var(--border);
                }
                .order-detail-amounts {
                    display: grid;
                    grid-template-columns: repeat(3, minmax(85px, auto));
                    gap: 1rem;
                    align-items: center;
                }
                .order-detail-amt-label {
                    font-size: 0.65rem;
                    text-transform: uppercase;
                    color: var(--text-muted);
                    font-weight: 700;
                    letter-spacing: 0.04em;
                }
                .order-detail-amt-val {
                    font-size: 0.88rem;
                    font-weight: 800;
                }
                .order-actions-group {
                    display: inline-flex;
                    gap: 0.3rem;
                    justify-content: center;
                    align-items: center;
                    flex-wrap: wrap;
                }
                .order-action-btn {
                    width: 32px !important;
                    height: 32px !important;
                    min-width: 32px;
                    padding: 0 !important;
                    border-radius: 8px !important;
                    display: inline-flex !important;
                    align-items: center;
                    justify-content: center;
                    font-size: 0.88rem !important;
                    line-height: 1;
                }
                @media (max-width: 767px) {
                    .order-client-detail-header {
                        padding: 0.6rem 0.85rem;
                        gap: 0.55rem;
                    }
                    .order-client-detail-left {
                        width: 100%;
                    }
                    .order-client-detail-name {
                        font-size: 1.15rem;
                        white-space: normal;
                        overflow: visible;
                        text-overflow: clip;
                        line-height: 1.2;
                    }
                    .order-client-detail-right {
                        width: 100%;
                        margin-left: 0;
                        justify-content: flex-start;
                    }
                    .order-client-detail-right .orders-client-count {
                        margin-left: auto;
                    }
                    #orderClientDetailContainer {
                        padding: 0.65rem 0.5rem !important;
                    }
                    .order-detail-card-head {
                        padding: 0.6rem 0.75rem;
                    }
                    .order-detail-products {
                        padding: 0.65rem 0.75rem;
                    }
                    .order-detail-card-foot {
                        flex-direction: column;
                        align-items: stretch;
                        gap: 0.6rem;
                        padding: 0.6rem 0.75rem;
                    }
                    .order-detail-amounts {
                        grid-template-columns: repeat(3, 1fr);
                        gap: 0.4rem;
                        text-align: center;
                        padding-bottom: 0.5rem;
                        border-bottom: 1px dashed var(--border);
                    }
                    .order-detail-card-foot .order-actions-group {
                        width: 100%;
                        justify-content: center;
                        gap: 0.35rem;
                    }
                    .order-action-btn {
                        width: 30px !important;
                        height: 30px !important;
                        min-width: 30px !important;
                        font-size: 0.82rem !important;
                    }
                }
            </style>
            <div style="position: absolute; top: 0.75rem; bottom: 0.75rem; left: 0.75rem; right: 0.75rem; display: flex; flex-direction: column; gap: 8px; overflow: hidden;">
                <div class="card order-client-detail-header">
                    <div class="order-client-detail-left">
                        <button id="backToOrdersFromClientBtn" class="btn btn-outline" style="height: 38px; width: auto; font-size: 0.85rem; padding: 0.5rem 1rem; white-space: nowrap; flex-shrink: 0;">← Volver</button>
                        <h2 class="order-client-detail-name">👤 ${escapeHtml(group.clientName)}</h2>
                    </div>

                    <div class="order-client-detail-right">
                        <span class="orders-client-remaining" style="color: ${remColor};">Restante: $${fmt(totalRemainingUSD)}</span>
                        ${hasMultipleOrders ? `<button type="button" class="btn btn-outline order-action-btn global-order-pay" data-group-key="${escapeHtml(group.groupKey)}" title="Cargar Pago Global" aria-label="Cargar Pago Global" ${totalRemainingUSD <= 0.01 ? 'disabled style="opacity: 0.4; cursor: not-allowed;"' : ''}>💲</button>` : ''}
                        <span class="orders-client-count">${group.pedidos.length} ${group.pedidos.length === 1 ? 'pedido' : 'pedidos'}</span>
                    </div>
                </div>

                <div id="orderClientDetailContainer" class="card" style="flex: 1; overflow-y: auto; padding: 0.75rem 1.25rem; margin: 0;">
                    <div class="order-detail-cards-wrap">
                        ${group.pedidos.map(pedido => {
                            const totalUSD = parseFloat(pedido.totalUSD || 0);
                            const paidUSD = parseFloat(pedido.paidUSD || 0);
                            const remainingUSD = pedido.remainingUSD !== undefined && pedido.remainingUSD !== null
                                ? parseFloat(pedido.remainingUSD)
                                : Math.max(0, totalUSD - paidUSD);
                            const currentStatus = pedido.orderStatus || 'Por Entregar';
                            const isOverdue = Boolean(currentStatus === 'Por Entregar' && pedido.deliveryDate && pedido.deliveryDate < todayStr);
                            const formattedDate = pedido.deliveryDate
                                ? formatDateToDDMMYYYY(pedido.deliveryDate)
                                : 'Sin fecha';
                            const correlativeStr = escapeHtml(pedido.correlative || pedido.id.slice(-6).toUpperCase());
                            const estadoColor = currentStatus === 'Entregado' ? '#10b981' : '#f59e0b';
                            const items = Array.isArray(pedido.items) ? pedido.items : [];

                            return `
                            <article class="order-detail-card ${isOverdue ? 'overdue' : ''}">
                                <div class="order-detail-card-head">
                                    <div class="order-detail-head-left">
                                        <button
                                            type="button"
                                            class="order-date-btn ${isOverdue ? 'overdue' : ''}"
                                            data-id="${escapeHtml(pedido.id)}"
                                            title="Ver resumen del pedido"
                                        >
                                            <span>📅 ${formattedDate}</span>
                                            ${isOverdue ? '<span class="order-overdue-badge">Atrasado</span>' : ''}
                                        </button>
                                        <span class="order-detail-correlative">${correlativeStr}</span>
                                    </div>
                                    <select
                                        class="order-status-select"
                                        data-id="${escapeHtml(pedido.id)}"
                                        style="padding: 0.22rem 0.6rem; border-radius: 20px; font-size: 0.74rem; font-weight: 700; background-color: ${estadoColor}20; color: ${estadoColor}; border: 1px solid ${estadoColor}40; outline: none; cursor: pointer;"
                                    >
                                        <option value="Por Entregar" ${currentStatus === 'Por Entregar' ? 'selected' : ''}>Por Entregar</option>
                                        <option value="Entregado" ${currentStatus === 'Entregado' ? 'selected' : ''}>Entregado</option>
                                    </select>
                                </div>

                                <div class="order-detail-products">
                                    <div class="order-detail-products-title">Productos (${items.length})</div>
                                    ${items.length === 0
                                        ? '<p class="text-muted" style="font-size: 0.82rem; margin: 0;">Sin productos registrados.</p>'
                                        : items.map(item => `
                                            <div class="order-detail-item-row">
                                                <div class="order-detail-item-main">
                                                    <span class="order-detail-qty-badge">${item.qty || 1}x</span>
                                                    <div>
                                                        <div class="order-detail-item-name">${escapeHtml(item.name || item.productName || 'Producto')}</div>
                                                        ${(item.unitContent && item.unitContent > 1)
                                                            ? `<div class="order-detail-item-sub">${item.qty} ${escapeHtml(item.sellUnit || '')} × ${item.unitContent} ${escapeHtml(item.baseUnit || 'ud')}</div>`
                                                            : ''}
                                                        ${(Array.isArray(item.extras) && item.extras.length > 0)
                                                            ? `<div class="order-detail-item-sub">+ ${item.extras.map(ex => escapeHtml(ex.name || '')).filter(Boolean).join(', ')}</div>`
                                                            : ''}
                                                    </div>
                                                </div>
                                                <span class="order-detail-item-price">$${fmt(item.total || 0)}</span>
                                            </div>
                                        `).join('')
                                    }
                                </div>

                                <div class="order-detail-card-foot">
                                    <div class="order-detail-amounts">
                                        <div>
                                            <div class="order-detail-amt-label">Total</div>
                                            <div class="order-detail-amt-val" style="color: var(--text-main);">$${fmt(totalUSD)}</div>
                                        </div>
                                        <div>
                                            <div class="order-detail-amt-label">Abonado</div>
                                            <div class="order-detail-amt-val" style="color: var(--success);">$${fmt(paidUSD)}</div>
                                        </div>
                                        <div>
                                            <div class="order-detail-amt-label">Restante</div>
                                            <div class="order-detail-amt-val" style="color: ${remainingUSD > 0.01 ? 'var(--danger)' : 'var(--success)'};">$${fmt(remainingUSD)}</div>
                                        </div>
                                    </div>
                                    <div class="order-actions-group">
                                        <button class="btn btn-outline order-action-btn view-order-detail" data-id="${escapeHtml(pedido.id)}" title="Ver Detalle" aria-label="Ver Detalle">👁️</button>
                                        <button class="btn btn-outline order-action-btn print-order" data-id="${escapeHtml(pedido.id)}" title="Imprimir PDF" aria-label="Imprimir PDF">🖨️</button>
                                        <button class="btn btn-outline order-action-btn edit-order" data-id="${escapeHtml(pedido.id)}" title="Editar" aria-label="Editar">✏️</button>
                                        <button class="btn btn-outline order-action-btn delete-order" data-id="${escapeHtml(pedido.id)}" style="color: #ef4444; border-color: rgba(239, 68, 68, 0.4);" title="Eliminar" aria-label="Eliminar">🗑️</button>
                                        <button class="btn btn-outline order-action-btn add-order-payment" data-id="${escapeHtml(pedido.id)}" title="${remainingUSD <= 0.01 ? 'Pedido pagado en su totalidad' : 'Agregar Pago'}" aria-label="Agregar Pago" ${remainingUSD <= 0.01 ? 'disabled style="opacity: 0.4; cursor: not-allowed;"' : ''}>💲</button>
                                        <button class="btn btn-outline order-action-btn bill-order" data-id="${escapeHtml(pedido.id)}" title="Facturar" aria-label="Facturar">🛒</button>
                                    </div>
                                </div>
                            </article>
                            `;
                        }).join('')}
                    </div>
                </div>
            </div>

            <!-- Detail Modal -->
            <div id="saleDetailModal" style="display: none; position: fixed; inset: 0; background: rgba(0,0,0,0.7); backdrop-filter: blur(4px); z-index: 2000; align-items: center; justify-content: center; padding: 1rem;">
                <div class="card" style="width: 100%; max-width: 600px; max-height: 90vh; overflow-y: auto; padding: 2rem; position: relative;">
                    <button id="closeDetailBtn" style="position: absolute; top: 1rem; right: 1rem; background: none; border: none; font-size: 1.5rem; cursor: pointer; color: var(--text-main);">✕</button>
                    <div id="modalContent"></div>
                </div>
            </div>
        `;

        container.querySelector('#backToOrdersFromClientBtn').addEventListener('click', () => {
            selectedOrderClientKey = null;
            currentView = 'orders';
            render();
        });

        const modal = container.querySelector('#saleDetailModal');
        container.querySelector('#closeDetailBtn').addEventListener('click', () => {
            modal.style.display = 'none';
        });

        bindOrderActionEvents(container, [group], async () => {
            await loadPedidos();
            renderOrderClientDetailView();
        });
    }

    function renderProductionView() {
        const formatIsoToInput = (isoStr) => {
            if (!isoStr) return '';
            const parts = isoStr.split('-');
            if (parts.length !== 3) return isoStr;
            return `${parts[2]}/${parts[1]}/${parts[0]}`;
        };

        const parseInputToDate = (isoStr) => {
            const parts = (isoStr || getToday()).split('-');
            return new Date(parts[0], parts[1] - 1, parts[2]);
        };

        container.innerHTML = `
            <style>
                .prod-header-bar {
                    padding: 0.5rem 1.25rem;
                    display: flex;
                    flex-wrap: wrap;
                    align-items: center;
                    gap: 0.75rem;
                    justify-content: space-between;
                    flex: none;
                    margin: 0;
                }
                .prod-controls {
                    display: flex;
                    align-items: center;
                    gap: 0.65rem;
                    flex-wrap: wrap;
                    justify-content: flex-end;
                }
                .prod-date-field {
                    display: inline-flex;
                    align-items: center;
                    gap: 0.4rem;
                }
                .prod-date-label {
                    font-size: 0.72rem;
                    font-weight: 800;
                    text-transform: uppercase;
                    letter-spacing: 0.04em;
                    color: var(--text-muted);
                }
                .prod-date-input {
                    width: 122px;
                    height: 38px;
                    padding: 0 0.65rem;
                    border-radius: 10px;
                    border: 1px solid var(--border);
                    background: var(--background);
                    color: var(--text-main);
                    font-size: 0.85rem;
                    font-weight: 600;
                    font-family: inherit;
                    text-align: center;
                    outline: none;
                    cursor: pointer;
                }
                .prod-date-input:focus {
                    border-color: var(--primary);
                    box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.12);
                }
                .prod-cards-wrap {
                    display: flex;
                    flex-direction: column;
                    align-items: center;
                }
                .prod-summary-card {
                    width: 100%;
                    max-width: 800px;
                    background: var(--surface);
                    border: 1px solid var(--border);
                    border-left: 4px solid var(--primary);
                    border-radius: 12px;
                    overflow: hidden;
                }
                .prod-card-header {
                    display: flex;
                    align-items: center;
                    justify-content: space-between;
                    gap: 0.75rem;
                    padding: 0.65rem 1rem;
                    background: var(--background);
                    border-bottom: 1px solid var(--border);
                    flex-wrap: wrap;
                }
                .prod-card-title {
                    margin: 0;
                    font-size: 0.95rem;
                    font-weight: 800;
                    color: var(--primary);
                }
                .prod-orders-badge {
                    font-size: 0.75rem;
                    font-weight: 700;
                    color: var(--text-muted);
                    background: var(--surface);
                    border: 1px solid var(--border);
                    padding: 0.15rem 0.6rem;
                    border-radius: 999px;
                    white-space: nowrap;
                }
                .prod-table {
                    width: 100%;
                    border-collapse: collapse;
                }
                .prod-table th {
                    padding: 0.55rem 1rem;
                    text-align: left;
                    font-size: 0.72rem;
                    font-weight: 700;
                    color: var(--text-muted);
                    text-transform: uppercase;
                    letter-spacing: 0.05em;
                    border-bottom: 1px solid var(--border);
                }
                .prod-table td {
                    padding: 0.65rem 1rem;
                    border-bottom: 1px solid var(--border);
                    font-size: 0.88rem;
                    color: var(--text-main);
                }
                .prod-table tbody tr:last-child td {
                    border-bottom: none;
                }
                @media (max-width: 767px) {
                    .prod-header-bar {
                        padding: 0.6rem 0.85rem;
                        gap: 0.55rem;
                    }
                    .prod-header-bar .flex-stack-mobile {
                        flex-direction: row !important;
                        align-items: center !important;
                        justify-content: flex-start !important;
                        width: 100%;
                        gap: 0.75rem !important;
                    }
                    .prod-header-bar h2 {
                        font-size: 1.25rem !important;
                    }
                    .prod-controls {
                        width: 100%;
                        flex-wrap: nowrap;
                        align-items: flex-end;
                        justify-content: space-between;
                        gap: 0.45rem;
                    }
                    .prod-date-field {
                        flex: 1 1 0;
                        min-width: 0;
                        flex-direction: column;
                        align-items: flex-start;
                        gap: 0.2rem;
                    }
                    .prod-date-label {
                        font-size: 0.65rem;
                    }
                    .prod-date-input {
                        width: 100%;
                        padding: 0 0.4rem;
                        font-size: 0.8rem;
                    }
                }
            </style>
            <div style="position: absolute; top: 0.75rem; bottom: 0.75rem; left: 0.75rem; right: 0.75rem; display: flex; flex-direction: column; gap: 8px; overflow: hidden;">
                <div class="card prod-header-bar">
                    <div class="flex items-center flex-stack-mobile" style="gap: 1rem;">
                        <button id="backToOrdersFromProdBtn" class="btn btn-outline" style="height: 38px; width: auto; font-size: 0.85rem; padding: 0.5rem 1rem;">← Volver</button>
                        <h2 style="font-size: 1.5rem; font-weight: 800; color: var(--primary); margin: 0; display: inline-flex; align-items: center; gap: 0.5rem;">
                            ${getProductionIconSvg(24)}
                            <span>Producción</span>
                        </h2>
                    </div>

                    <div class="prod-controls">
                        <div class="prod-date-field">
                            <label for="prodStartDateInput" class="prod-date-label">Desde</label>
                            <input type="text" id="prodStartDateInput" class="prod-date-input" value="${formatIsoToInput(productionStartDate)}" readonly>
                        </div>
                        <div class="prod-date-field">
                            <label for="prodEndDateInput" class="prod-date-label">Hasta</label>
                            <input type="text" id="prodEndDateInput" class="prod-date-input" value="${formatIsoToInput(productionEndDate)}" readonly>
                        </div>
                        <button
                            id="processProductionBtn"
                            class="btn btn-outline flex-shrink-0"
                            title="Procesar"
                            aria-label="Procesar"
                            style="width: 38px; height: 38px; min-width: 38px; padding: 0; border-radius: 10px; display: inline-flex; align-items: center; justify-content: center;"
                        >
                            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                <circle cx="12" cy="12" r="2.6" />
                                <path d="M12 7v1.2M12 15.8V17M7 12h1.2M15.8 12H17M8.5 8.5l.85.85M14.65 14.65l.85.85M15.5 8.5l-.85.85M9.35 14.65l-.85.85" />
                                <path d="M4.5 8A8.5 8.5 0 0 1 11.5 3.5" />
                                <path d="M18 6A8.5 8.5 0 0 1 19.5 16" />
                                <path d="M14.5 20A8.5 8.5 0 0 1 4.5 15" />
                                <path d="M9.8 2.2l1.8 1.3-1.4 1.6" />
                                <path d="M21 14.6l-1.5 1.5-1.4-1.6" />
                                <path d="M2.9 16.6l1.5-1.6 1.5 1.3" />
                            </svg>
                        </button>
                    </div>
                </div>

                <div id="productionResultContainer" class="card" style="flex: 1; overflow-y: auto; padding: 0.75rem 1.25rem; margin: 0;"></div>
            </div>
        `;

        const formatQty = (val) => {
            const num = parseFloat(val || 0);
            return isNaN(num) ? '0' : num.toLocaleString('de-DE', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
        };

        const renderProductionTable = () => {
            const resultEl = container.querySelector('#productionResultContainer');
            if (!resultEl) return;

            const matchingPedidos = allPedidos.filter(p => {
                const isPending = p.orderStatus === 'Por Entregar' || (!p.orderStatus && p.status === 'pedido');
                if (!isPending || !p.deliveryDate) return false;
                return p.deliveryDate >= productionStartDate && p.deliveryDate <= productionEndDate;
            });

            // Agrupar productos principales por unidad base (sin extras)
            const productsMap = new Map();
            matchingPedidos.forEach(pedido => {
                (pedido.items || []).forEach(item => {
                    const name = (item.name || 'Producto sin nombre').trim();
                    const key = item.id ? String(item.id) : normalizeText(name);
                    const unit = item.baseUnit || item.sellUnit || 'unidades';
                    const qtyToAdd = parseFloat(item.realQty ?? item.qty ?? 0);

                    if (!productsMap.has(key)) {
                        productsMap.set(key, { name, qty: 0, unit });
                    }
                    productsMap.get(key).qty += isNaN(qtyToAdd) ? 0 : qtyToAdd;
                });
            });

            const summaryRows = Array.from(productsMap.values())
                .filter(row => row.qty > 0)
                .sort((a, b) => a.name.localeCompare(b.name, 'es', { sensitivity: 'base' }));

            const rangeLabel = productionStartDate === productionEndDate
                ? formatDateToDDMMYYYY(productionStartDate)
                : `${formatDateToDDMMYYYY(productionStartDate)} al ${formatDateToDDMMYYYY(productionEndDate)}`;

            if (summaryRows.length === 0) {
                resultEl.innerHTML = `
                    <div class="prod-cards-wrap">
                        <div class="prod-summary-card">
                            <div class="prod-card-header">
                                <h3 class="prod-card-title">📅 ${rangeLabel}</h3>
                                <span class="prod-orders-badge">0 pedidos por entregar</span>
                            </div>
                            <p class="text-muted" style="text-align: center; padding: 2.5rem 1rem; margin: 0;">No hay productos por entregar para este rango de fechas.</p>
                        </div>
                    </div>
                `;
                return;
            }

            resultEl.innerHTML = `
                <div class="prod-cards-wrap">
                    <div class="prod-summary-card">
                        <div class="prod-card-header">
                            <h3 class="prod-card-title">📅 ${rangeLabel}</h3>
                            <span class="prod-orders-badge">${matchingPedidos.length} ${matchingPedidos.length === 1 ? 'pedido por entregar' : 'pedidos por entregar'}</span>
                        </div>
                        <table class="prod-table">
                            <thead>
                                <tr>
                                    <th>Producto</th>
                                    <th style="text-align: right;">Cantidad</th>
                                </tr>
                            </thead>
                            <tbody>
                                ${summaryRows.map(row => `
                                    <tr>
                                        <td style="font-weight: 600;">${escapeHtml(row.name)}</td>
                                        <td style="text-align: right; font-weight: 800; color: var(--primary); white-space: nowrap;">${formatQty(row.qty)} ${escapeHtml(row.unit)}</td>
                                    </tr>
                                `).join('')}
                            </tbody>
                        </table>
                    </div>
                </div>
            `;
        };

        const runProductionProcess = async () => {
            if (productionStartDate > productionEndDate) {
                showNotification("⚠️ La fecha 'Desde' no puede ser mayor que la fecha 'Hasta'.");
                return;
            }
            const btn = container.querySelector('#processProductionBtn');
            const resultEl = container.querySelector('#productionResultContainer');
            if (btn) btn.disabled = true;
            if (resultEl) {
                resultEl.innerHTML = '<p class="text-muted" style="text-align: center; padding: 3rem;">Procesando producción...</p>';
            }
            await loadPedidos();
            if (btn) btn.disabled = false;
            renderProductionTable();
        };

        if (typeof flatpickr !== 'undefined') {
            flatpickr(container.querySelector('#prodStartDateInput'), {
                dateFormat: "d/m/Y",
                defaultDate: parseInputToDate(productionStartDate),
                locale: "es",
                onChange: (selectedDates) => {
                    if (selectedDates.length > 0) {
                        const d = selectedDates[0];
                        productionStartDate = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
                    }
                }
            });
            flatpickr(container.querySelector('#prodEndDateInput'), {
                dateFormat: "d/m/Y",
                defaultDate: parseInputToDate(productionEndDate),
                locale: "es",
                onChange: (selectedDates) => {
                    if (selectedDates.length > 0) {
                        const d = selectedDates[0];
                        productionEndDate = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
                    }
                }
            });
        } else {
            const startInput = container.querySelector('#prodStartDateInput');
            const endInput = container.querySelector('#prodEndDateInput');
            startInput.type = 'date';
            startInput.readOnly = false;
            startInput.value = productionStartDate;
            endInput.type = 'date';
            endInput.readOnly = false;
            endInput.value = productionEndDate;
            startInput.addEventListener('change', (e) => { if (e.target.value) productionStartDate = e.target.value; });
            endInput.addEventListener('change', (e) => { if (e.target.value) productionEndDate = e.target.value; });
        }

        container.querySelector('#backToOrdersFromProdBtn').addEventListener('click', () => {
            currentView = 'orders';
            render();
        });

        container.querySelector('#processProductionBtn').addEventListener('click', () => {
            runProductionProcess();
        });

        runProductionProcess();
    }

    function renderToDeliverView() {
        const todayStr = getToday();
        const formattedToday = formatDateToDDMMYYYY(todayStr);

        container.innerHTML = `
            <style>
                .todeliver-header-bar {
                    padding: 0.55rem 1.25rem;
                    display: flex;
                    flex-wrap: wrap;
                    align-items: center;
                    gap: 0.75rem;
                    justify-content: space-between;
                    flex: none;
                    margin: 0;
                    box-sizing: border-box;
                    max-width: 100%;
                }
                .todeliver-header-left {
                    display: flex;
                    align-items: center;
                    gap: 0.85rem;
                    min-width: 0;
                }
                .todeliver-title {
                    font-size: 1.45rem;
                    font-weight: 800;
                    color: var(--primary);
                    margin: 0;
                    display: inline-flex;
                    align-items: center;
                    gap: 0.45rem;
                    white-space: nowrap;
                }
                .todeliver-header-right {
                    display: flex;
                    align-items: center;
                    gap: 0.55rem;
                    flex: 1;
                    justify-content: flex-end;
                    min-width: 0;
                }
                .todeliver-meta-pill {
                    height: 38px;
                    padding: 0 0.85rem;
                    border-radius: 10px;
                    display: inline-flex;
                    align-items: center;
                    font-size: 0.85rem;
                    font-weight: 600;
                    color: var(--text-main);
                    background: var(--background);
                    border: 1px solid var(--border);
                    box-sizing: border-box;
                    white-space: nowrap;
                    flex-shrink: 0;
                }
                .todeliver-search-input {
                    flex: 1;
                    width: 100%;
                    max-width: 300px;
                    min-width: 140px;
                    height: 38px;
                    padding: 0 0.85rem;
                    border-radius: 10px;
                    border: 1px solid var(--border);
                    background: var(--background);
                    color: var(--text-main);
                    font-size: 0.85rem;
                    font-family: inherit;
                    outline: none;
                    box-sizing: border-box;
                    transition: border-color 0.2s, box-shadow 0.2s;
                }
                .todeliver-search-input:focus {
                    border-color: var(--primary);
                    box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.12);
                }
                .todeliver-cards-wrap {
                    display: flex;
                    flex-direction: column;
                    align-items: center;
                    gap: 0.85rem;
                    width: 100%;
                    box-sizing: border-box;
                }
                .todeliver-card {
                    width: 100%;
                    max-width: 800px;
                    background: var(--surface);
                    border: 1px solid var(--border);
                    border-left: 4px solid var(--primary);
                    border-radius: 12px;
                    overflow: hidden;
                    box-sizing: border-box;
                }
                .todeliver-card-head {
                    display: flex;
                    align-items: center;
                    justify-content: space-between;
                    gap: 0.65rem;
                    padding: 0.65rem 0.9rem;
                    background: var(--background);
                    border-bottom: 1px solid var(--border);
                    box-sizing: border-box;
                }
                .todeliver-client-name {
                    margin: 0;
                    font-size: 0.95rem;
                    font-weight: 800;
                    color: var(--text-main);
                    min-width: 0;
                    flex: 1;
                    word-break: break-word;
                    overflow-wrap: anywhere;
                    line-height: 1.25;
                }
                .todeliver-status-select {
                    padding: 0.2rem 0.55rem;
                    border-radius: 20px;
                    font-size: 0.74rem;
                    font-weight: 700;
                    outline: none;
                    cursor: pointer;
                    flex-shrink: 0;
                }
                .todeliver-products {
                    padding: 0.7rem 0.9rem;
                    box-sizing: border-box;
                }
                .todeliver-item-row {
                    display: flex;
                    align-items: flex-start;
                    gap: 0.55rem;
                    padding: 0.38rem 0;
                    border-bottom: 1px dashed var(--border);
                    font-size: 0.86rem;
                }
                .todeliver-item-row:last-child {
                    border-bottom: none;
                    padding-bottom: 0;
                }
                .todeliver-item-qty {
                    color: var(--text-main);
                    font-weight: 600;
                    font-size: inherit;
                    font-family: inherit;
                    line-height: 1.3;
                    flex-shrink: 0;
                }
                .todeliver-item-info {
                    min-width: 0;
                    flex: 1;
                }
                .todeliver-item-name {
                    font-weight: 600;
                    color: var(--text-main);
                    word-break: break-word;
                    overflow-wrap: anywhere;
                    line-height: 1.3;
                }
                .todeliver-item-sub {
                    font-size: 0.72rem;
                    color: var(--text-muted);
                    margin-top: 0.1rem;
                    word-break: break-word;
                }
                @media (max-width: 767px) {
                    .todeliver-header-bar {
                        padding: 0.6rem 0.85rem;
                        gap: 0.55rem;
                    }
                    .todeliver-header-left {
                        width: 100%;
                        gap: 0.75rem;
                    }
                    .todeliver-title {
                        font-size: 1.2rem;
                    }
                    .todeliver-header-right {
                        width: 100%;
                        flex: 0 0 100%;
                        flex-direction: row;
                        align-items: center;
                        gap: 0.5rem;
                    }
                    .todeliver-count-text {
                        display: none;
                    }
                    .todeliver-meta-pill {
                        padding: 0 0.65rem;
                        font-size: 0.82rem;
                    }
                    .todeliver-search-input {
                        max-width: none;
                        min-width: 0;
                        flex: 1;
                        width: auto;
                        height: 38px;
                    }
                    #toDeliverListContainer {
                        padding: 0.65rem 0.5rem !important;
                    }
                    .todeliver-card-head {
                        padding: 0.6rem 0.75rem;
                        gap: 0.5rem;
                    }
                    .todeliver-client-name {
                        font-size: 0.9rem;
                    }
                    .todeliver-status-select {
                        font-size: 0.7rem;
                        padding: 0.16rem 0.45rem;
                    }
                    .todeliver-products {
                        padding: 0.6rem 0.75rem;
                    }
                }
            </style>
            <div style="position: absolute; top: 0.75rem; bottom: 0.75rem; left: 0.75rem; right: 0.75rem; display: flex; flex-direction: column; gap: 8px; overflow: hidden;">
                <div class="card todeliver-header-bar">
                    <div class="todeliver-header-left">
                        <button id="backToOrdersFromDeliverBtn" class="btn btn-outline" style="height: 38px; width: auto; font-size: 0.85rem; padding: 0.5rem 1rem; white-space: nowrap; flex-shrink: 0;">← Volver</button>
                        <h2 class="todeliver-title">
                            ${getToDeliverIconSvg(22)}
                            <span>Por Entregar</span>
                        </h2>
                    </div>

                    <div class="todeliver-header-right">
                        <span id="toDeliverCountBadge" class="todeliver-meta-pill"><span>📅 ${formattedToday}</span><span class="todeliver-count-text">&nbsp;· 0</span></span>
                        <input
                            type="search"
                            id="toDeliverSearchInput"
                            class="todeliver-search-input"
                            placeholder="🔍 Buscar cliente..."
                            value="${escapeHtml(toDeliverSearchTerm)}"
                            autocomplete="off"
                        >
                    </div>
                </div>

                <div id="toDeliverListContainer" class="card" style="flex: 1; overflow-y: auto; overflow-x: hidden; padding: 0.75rem 1.25rem; margin: 0;"></div>
            </div>
        `;

        const renderToDeliverList = () => {
            const listEl = container.querySelector('#toDeliverListContainer');
            const badgeEl = container.querySelector('#toDeliverCountBadge');
            if (!listEl) return;

            const term = normalizeText(toDeliverSearchTerm);
            const todayPending = allPedidos
                .filter(p => {
                    const isPorEntregar = p.orderStatus === 'Por Entregar' || (!p.orderStatus && p.status === 'pedido');
                    return isPorEntregar && p.deliveryDate === todayStr;
                })
                .filter(p => !term || normalizeText(p.clientName).includes(term))
                .sort((a, b) => {
                    const nameCmp = (a.clientName || 'Sin Cliente').trim().localeCompare(
                        (b.clientName || 'Sin Cliente').trim(),
                        'es',
                        { sensitivity: 'base' }
                    );
                    if (nameCmp !== 0) return nameCmp;
                    return getOrderCreatedTimestamp(a) - getOrderCreatedTimestamp(b);
                });

            if (badgeEl) {
                badgeEl.innerHTML = `<span>📅 ${formattedToday}</span><span class="todeliver-count-text">&nbsp;· ${todayPending.length} ${todayPending.length === 1 ? 'pedido' : 'pedidos'}</span>`;
            }

            if (todayPending.length === 0) {
                const emptyMsg = term
                    ? `No se encontraron pedidos por entregar hoy para "${escapeHtml(toDeliverSearchTerm.trim())}".`
                    : `No hay pedidos por entregar para hoy (${formattedToday}).`;
                listEl.innerHTML = `<p class="text-muted" style="text-align: center; padding: 3rem;">${emptyMsg}</p>`;
                return;
            }

            listEl.innerHTML = `<div class="todeliver-cards-wrap">${todayPending.map(pedido => {
                const displayClient = (pedido.clientName || 'Sin Cliente').trim();
                const currentStatus = pedido.orderStatus || 'Por Entregar';
                const estadoColor = currentStatus === 'Entregado' ? '#10b981' : '#f59e0b';
                const items = Array.isArray(pedido.items) ? pedido.items : [];

                return `
                <article class="todeliver-card">
                    <div class="todeliver-card-head">
                        <h3 class="todeliver-client-name">${escapeHtml(displayClient)}</h3>
                        <select
                            class="todeliver-status-select"
                            data-id="${escapeHtml(pedido.id)}"
                            style="background-color: ${estadoColor}20; color: ${estadoColor}; border: 1px solid ${estadoColor}40;"
                        >
                            <option value="Por Entregar" ${currentStatus === 'Por Entregar' ? 'selected' : ''}>Por Entregar</option>
                            <option value="Entregado" ${currentStatus === 'Entregado' ? 'selected' : ''}>Entregado</option>
                        </select>
                    </div>
                    <div class="todeliver-products">
                        ${items.length === 0
                            ? '<p class="text-muted" style="font-size: 0.82rem; margin: 0;">Sin productos registrados.</p>'
                            : items.map(item => `
                                <div class="todeliver-item-row">
                                    <span class="todeliver-item-qty">${item.qty || 1}x</span>
                                    <div class="todeliver-item-info">
                                        <div class="todeliver-item-name">${escapeHtml(item.name || item.productName || 'Producto')}</div>
                                        ${(item.unitContent && item.unitContent > 1)
                                            ? `<div class="todeliver-item-sub">${item.qty} ${escapeHtml(item.sellUnit || '')} × ${item.unitContent} ${escapeHtml(item.baseUnit || 'ud')}</div>`
                                            : ''}
                                        ${(Array.isArray(item.extras) && item.extras.length > 0)
                                            ? `<div class="todeliver-item-sub">+ ${item.extras.map(ex => escapeHtml(ex.name || '')).filter(Boolean).join(', ')}</div>`
                                            : ''}
                                    </div>
                                </div>
                            `).join('')
                        }
                    </div>
                </article>
                `;
            }).join('')}</div>`;

            listEl.querySelectorAll('.todeliver-status-select').forEach(sel => {
                sel.addEventListener('change', async (e) => {
                    const newStatus = e.target.value;
                    const pedidoId = sel.dataset.id;
                    if (!pedidoId) return;
                    sel.disabled = true;
                    try {
                        const pedidoRef = doc(db, "businesses", businessId, "sales", pedidoId);
                        await updateDoc(pedidoRef, { orderStatus: newStatus });
                        showNotification("✅ Estado actualizado.", "success");
                        await loadPedidos();
                        renderToDeliverList();
                    } catch (err) {
                        console.error("Error actualizando estado en Por Entregar:", err);
                        showNotification("Error al actualizar el estado del pedido.");
                        sel.disabled = false;
                    }
                });
            });
        };

        container.querySelector('#backToOrdersFromDeliverBtn').addEventListener('click', () => {
            currentView = 'orders';
            render();
        });

        container.querySelector('#toDeliverSearchInput').addEventListener('input', (e) => {
            toDeliverSearchTerm = e.target.value;
            renderToDeliverList();
        });

        renderToDeliverList();
    }

    async function loadHistorySummary(summaryContainer) {
        if (!summaryContainer) return;
        const shiftStart = new Date();
        shiftStart.setHours(0, 0, 0, 0);
        
        let pq = query(collection(db, "businesses", businessId, "payments"), 
                       where("createdAt", ">=", shiftStart));

        const pSnap = await getDocs(pq);
        let payments = pSnap.docs.map(doc => doc.data());
        payments = payments.filter(p => (p.employeeEmail || '').trim().toLowerCase() === userEmail);
        const totals = {
            'PUNTO': 0, 'PAGO_MOVIL': 0, 'TRANSFERENCIA': 0, 'EFECTIVO_BS': 0, 'BIO_PAGO': 0,
            'EFECTIVO_USD': 0, 'ZELLE': 0, 'PAYPAL': 0, 'BINANCE': 0
        };

        pSnap.forEach(doc => {
            const p = doc.data();
            if ((p.employeeEmail || '').trim().toLowerCase() !== userEmail) return;

            const method = p.method;
            const currency = p.currency;
            
            if (currency === 'BS') {
                if (method === 'PUNTO') totals.PUNTO += p.amount;
                else if (method === 'PAGO_MOVIL') totals.PAGO_MOVIL += p.amount;
                else if (method === 'TRANSFERENCIA') totals.TRANSFERENCIA += p.amount;
                else if (method === 'EFECTIVO') totals.EFECTIVO_BS += p.amount;
                else if (method === 'BIO_PAGO') totals.BIO_PAGO += p.amount;
            } else {
                if (method === 'EFECTIVO') totals.EFECTIVO_USD += p.amount;
                else if (method === 'ZELLE') totals.ZELLE += p.amount;
                else if (method === 'PAYPAL') totals.PAYPAL += p.amount;
                else if (method === 'BINANCE') totals.BINANCE += p.amount;
            }
        });

        summaryContainer.innerHTML = `
            <div class="card" style="background: var(--surface); border: 1px solid var(--border); padding: 0.6rem 1.25rem; flex: none; margin: 0;">
                <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(125px, 1fr)); gap: 0.4rem;">
                    <div style="padding: 0.2rem 0.5rem; border-right: 1px solid var(--border);">
                        <p class="text-muted" style="font-size: 0.6rem; text-transform: uppercase; margin-bottom: 0.1rem;">Punto de Venta</p>
                        <p style="font-weight: 800; font-size: 0.9rem;">Bs. ${fmt(totals.PUNTO)}</p>
                    </div>
                    <div style="padding: 0.2rem 0.5rem; border-right: 1px solid var(--border);">
                        <p class="text-muted" style="font-size: 0.6rem; text-transform: uppercase; margin-bottom: 0.1rem;">Pago Móvil</p>
                        <p style="font-weight: 800; font-size: 0.9rem;">Bs. ${fmt(totals.PAGO_MOVIL)}</p>
                    </div>
                    <div style="padding: 0.2rem 0.5rem; border-right: 1px solid var(--border);">
                        <p class="text-muted" style="font-size: 0.6rem; text-transform: uppercase; margin-bottom: 0.1rem;">Transferencia</p>
                        <p style="font-weight: 800; font-size: 0.9rem;">Bs. ${fmt(totals.TRANSFERENCIA)}</p>
                    </div>
                    <div style="padding: 0.2rem 0.5rem; border-right: 1px solid var(--border);">
                        <p class="text-muted" style="font-size: 0.6rem; text-transform: uppercase; margin-bottom: 0.1rem;">Bio Pago</p>
                        <p style="font-weight: 800; font-size: 0.9rem;">Bs. ${fmt(totals.BIO_PAGO)}</p>
                    </div>
                    <div style="padding: 0.2rem 0.5rem; border-right: 1px solid var(--border);">
                        <p class="text-muted" style="font-size: 0.6rem; text-transform: uppercase; margin-bottom: 0.1rem;">Bs. Efectivo</p>
                        <p style="font-weight: 800; font-size: 0.9rem;">Bs. ${fmt(totals.EFECTIVO_BS)}</p>
                    </div>
                    <div style="padding: 0.2rem 0.5rem; border-right: 1px solid var(--border);">
                        <p class="text-muted" style="font-size: 0.6rem; text-transform: uppercase; margin-bottom: 0.1rem;">$ Efectivo</p>
                        <p style="font-weight: 800; font-size: 0.9rem; color: var(--success);">$ ${fmt(totals.EFECTIVO_USD)}</p>
                    </div>
                    <div style="padding: 0.2rem 0.5rem; border-right: 1px solid var(--border);">
                        <p class="text-muted" style="font-size: 0.6rem; text-transform: uppercase; margin-bottom: 0.1rem;">Zelle</p>
                        <p style="font-weight: 800; font-size: 0.9rem; color: var(--success);">$ ${fmt(totals.ZELLE)}</p>
                    </div>
                    <div style="padding: 0.2rem 0.5rem; border-right: 1px solid var(--border);">
                        <p class="text-muted" style="font-size: 0.6rem; text-transform: uppercase; margin-bottom: 0.1rem;">PayPal</p>
                        <p style="font-weight: 800; font-size: 0.9rem; color: var(--success);">$ ${fmt(totals.PAYPAL)}</p>
                    </div>
                    <div style="padding: 0.2rem 0.5rem;">
                        <p class="text-muted" style="font-size: 0.6rem; text-transform: uppercase; margin-bottom: 0.1rem;">Binance</p>
                        <p style="font-weight: 800; font-size: 0.9rem; color: var(--success);">$ ${fmt(totals.BINANCE)}</p>
                    </div>
                </div>
            </div>
        `;
    }

    async function showSaleDetail(sale) {
        const businessId = localStorage.getItem('businessId');
        const docType = sale.settings?.type || (sale.status === 'presupuesto' ? 'presupuesto' : (sale.status === 'pedido' ? 'pedido' : 'venta'));
        const isBudget = docType === 'presupuesto';
        const isOrder = docType === 'pedido';
        
        const modal = container.querySelector('#saleDetailModal');
        const content = container.querySelector('#modalContent');

        let salePayments = [];
        if (!isBudget) {
            const q = query(collection(db, "businesses", businessId, "payments"), where("saleId", "==", sale.id));
            const paySnap = await getDocs(q);
            salePayments = paySnap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
        }

        const bcvDisplayInfo = await resolveDocumentBcvDisplay(sale);
        if (!bcvDisplayInfo.missingTodayRate && shouldUseTodayBcvRate(sale) && bcvDisplayInfo.rate > 0) {
            bcvRate = bcvDisplayInfo.rate;
        }
        const displayTotalBs = bcvDisplayInfo.totalBs;

        let headerType = isBudget ? 'Presupuesto' : isOrder ? 'Pedido' : 'Venta';
        let headerLabel = isBudget ? 'Presupuesto:' : isOrder ? 'Pedido:' : 'Factura:';
        let correlativeStr = sale.correlative || sale.id.slice(-6).toUpperCase();
        let displayStatus = isOrder ? (sale.orderStatus || sale.status) : sale.status;
        
        let displayDate = '';
        if (isOrder && sale.deliveryDate) {
            const [y, m, d] = sale.deliveryDate.split('-');
            displayDate = `Entrega: ${d}/${m}/${y}`;
        } else {
            displayDate = sale.createdAt?.toDate ? sale.createdAt.toDate().toLocaleString('es-VE') : formatDateToDDMMYYYY(sale.date);
        }

        let statusColor = 'var(--primary)';
        let statusBg = 'var(--primary)1A';
        const lowerStatus = (displayStatus || '').toLowerCase();
        if (lowerStatus === 'facturado' || lowerStatus === 'contado' || lowerStatus === 'entregado') {
            statusColor = '#10b981';
            statusBg = 'rgba(16, 185, 129, 0.1)';
        } else if (lowerStatus === 'abono' || lowerStatus === 'por entregar') {
            statusColor = '#f59e0b';
            statusBg = 'rgba(245, 158, 11, 0.1)';
        }

        content.innerHTML = `
            <!-- ESCRITORIO: vista completa (oculta en móvil) -->
            <div class="hidden md:block">
                <div style="text-align: center; margin-bottom: 2rem;">
                    <div style="font-size: 0.7rem; color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.1em;">
                        Resumen de ${headerType}
                    </div>
                    <h2 style="margin: 0.5rem 0;">
                        ${headerLabel} ${correlativeStr}
                    </h2>
                    <div style="font-size: 0.85rem; color: var(--text-muted);">${displayDate}</div>
                </div>

                <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 1.5rem; margin-bottom: 2rem;">
                    <div>
                        <h4 style="font-size: 0.8rem; text-transform: uppercase; color: var(--text-muted); margin-bottom: 0.5rem;">Cliente</h4>
                        <p style="font-weight: bold; margin: 0;">${sale.clientName}</p>
                        <p style="font-size: 0.8rem; color: var(--text-muted); margin: 0;">ID: ${sale.clientId}</p>
                    </div>
                    <div style="text-align: right;">
                        <h4 style="font-size: 0.8rem; text-transform: uppercase; color: var(--text-muted); margin-bottom: 0.5rem;">Estado</h4>
                        <span style="padding: 0.2rem 0.6rem; border-radius: 4px; background: ${statusBg}; color: ${statusColor}; font-weight: bold; font-size: 0.8rem; text-transform: uppercase;">
                            ${displayStatus}
                        </span>
                    </div>
                </div>

                <h4 style="font-size: 0.8rem; text-transform: uppercase; color: var(--text-muted); border-bottom: 1px solid var(--border); padding-bottom: 0.5rem; margin-bottom: 0.75rem;">Productos</h4>
                <div style="margin-bottom: 2rem;">
                    ${sale.items.map(item => `
                        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 0.5rem; font-size: 0.9rem;">
                            <div>
                                <div>${item.qty} x ${item.name}</div>
                                ${(item.unitContent && item.unitContent > 1) ? `<div style="font-size:0.75rem; color:var(--text-muted);">${item.qty} ${item.sellUnit} x ${item.unitContent} ${item.baseUnit || 'ud'}</div>` : ''}
                            </div>
                            <span style="font-weight: bold;">$${fmt(item.total)}</span>
                        </div>
                    `).join('')}
                    <div style="display: flex; justify-content: space-between; border-top: 2px solid var(--border); padding-top: 0.75rem; margin-top: 0.75rem; font-weight: 800; font-size: 1.1rem;">
                        <span>TOTAL</span>
                        <span style="color: var(--primary);">$${fmt(sale.totalUSD)}</span>
                    </div>
                    <div style="text-align: right; color: var(--text-muted); font-size: 0.8rem; margin-top: 0.25rem;">Bs. ${fmt(displayTotalBs)}</div>
                </div>

                ${isBudget ? '' : `
                <h4 style="font-size: 0.8rem; text-transform: uppercase; color: var(--text-muted); border-bottom: 1px solid var(--border); padding-bottom: 0.5rem; margin-bottom: 0.75rem;">Pagos Recibidos</h4>
                <div style="margin-bottom: 1rem;">
                    ${salePayments.length === 0 ? '<p class="text-sm text-muted">No se registraron pagos.</p>' : 
                      salePayments.map(p => `
                        <div style="display: flex; justify-content: space-between; align-items: center; font-size: 0.85rem; margin-bottom: 0.4rem; padding: 4px 0; border-bottom: 1px solid rgba(255,255,255,0.05);">
                            <span>${p.method} ${p.ref ? `(Ref: ${p.ref})` : ''}</span>
                            <div style="display: flex; align-items: center; gap: 12px;">
                                <span style="font-weight: bold;">${p.currency} ${fmt(p.amount)}</span>
                                <div style="display: flex; gap: 8px;">
                                    <span class="material-symbols-outlined edit-pay-btn" data-id="${p.id}" style="color: #63b3ed; cursor: pointer; font-size: 1.1rem;" title="Editar Pago">edit</span>
                                    <span class="material-symbols-outlined delete-pay-btn" data-id="${p.id}" style="color: #f87171; cursor: pointer; font-size: 1.1rem; font-weight: bold;" title="Eliminar Pago">delete</span>
                                </div>
                            </div>
                        </div>
                      `).join('')
                    }
                </div>

                <div style="background: var(--background); padding: 1rem; border-radius: 8px; margin-top: 1.5rem; display: flex; justify-content: space-between; align-items: center;">
                    <div>
                        <div style="font-size: 0.7rem; color: var(--text-muted); text-transform: uppercase;">Pendiente de Cobro</div>
                        <div style="font-size: 1.1rem; font-weight: 800; color: var(--danger);">$${fmt(sale.remainingUSD || 0)}</div>
                    </div>
                    <div style="text-align: right; font-size: 0.75rem; color: var(--text-muted);">
                        Registrado por: ${sale.employeeName}<br>
                        Tienda: ${sale.storeName}
                    </div>
                </div>
                `}

                <div style="margin-top: 2rem;">
                    <button id="modalCloseBtnDesktop" class="btn btn-primary">Cerrar Detalle</button>
                </div>
            </div>

            <!-- MÓVIL: layout compacto Obsidian Metric (oculto en escritorio) -->
            <div class="block md:hidden" style="font-family: 'Inter', sans-serif; color: #e0e2ee;">
                <!-- Header móvil -->
                <div style="text-align: center; padding-bottom: 18px; border-bottom: 1px solid rgba(54,57,67,0.5); margin-bottom: 24px;">
                    <p style="font-size: 10px; text-transform: uppercase; letter-spacing: 0.15em; color: #8b919d; font-weight: 600; margin-bottom: 6px;">Resumen de ${headerType}</p>
                    <h2 style="font-size: 20px; font-weight: 700; color: #ffffff; margin: 0 0 4px 0;">${headerLabel} ${correlativeStr}</h2>
                    <p style="font-size: 13px; color: #8b919d; margin: 0;">${displayDate}</p>
                </div>

                <!-- Sección: Cliente + Estado -->
                <div style="display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 24px;">
                    <div>
                        <span style="font-size: 10px; text-transform: uppercase; font-weight: 700; color: #8b919d; display: block; margin-bottom: 4px;">Cliente</span>
                        <p style="font-size: 17px; font-weight: 700; color: #ffffff; margin: 0 0 2px 0; line-height: 1.2;">${sale.clientName}</p>
                        <p style="font-size: 13px; color: #8b919d; margin: 0;">ID: ${sale.clientId}</p>
                    </div>
                    <div style="text-align: right;">
                        <span style="font-size: 10px; text-transform: uppercase; font-weight: 700; color: #8b919d; display: block; margin-bottom: 4px;">Estado</span>
                        <span style="display: inline-block; padding: 4px 12px; background: ${statusBg}; color: ${statusColor}; font-size: 11px; font-weight: 700; border-radius: 4px; letter-spacing: 0.08em; text-transform: uppercase;">${displayStatus}</span>
                    </div>
                </div>

                <!-- Sección: Productos -->
                <div style="margin-bottom: 24px;">
                    <h3 style="font-size: 10px; text-transform: uppercase; font-weight: 700; color: #8b919d; border-bottom: 1px solid rgba(54,57,67,0.4); padding-bottom: 8px; margin-bottom: 10px; letter-spacing: 0.05em;">Productos</h3>
                    ${sale.items.map(item => `
                        <div style="display: flex; justify-content: space-between; align-items: center; padding: 6px 0;">
                            <p style="font-size: 14px; font-weight: 500; color: #e0e2ee; margin: 0;">${item.qty} x ${item.name}</p>
                            <p style="font-size: 14px; font-weight: 700; color: #e0e2ee; margin: 0;">$${fmt(item.total)}</p>
                        </div>
                    `).join('')}
                </div>

                <!-- Sección: Totales -->
                <div style="border-top: 1px solid rgba(54,57,67,0.5); padding-top: 14px; margin-bottom: 24px;">
                    <div style="display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 4px;">
                        <h3 style="font-size: 17px; font-weight: 700; color: #ffffff; margin: 0;">TOTAL</h3>
                        <p style="font-size: 20px; font-weight: 700; color: #a4c9ff; margin: 0; font-family: 'JetBrains Mono', monospace;">$${fmt(sale.totalUSD)}</p>
                    </div>
                    <div style="text-align: right;">
                        <p style="font-size: 13px; color: #8b919d; margin: 0;">Bs. ${fmt(displayTotalBs)}</p>
                    </div>
                </div>

                ${isBudget ? '' : `
                <!-- Sección: Pagos Recibidos -->
                <div style="margin-bottom: 24px;">
                    <h3 style="font-size: 10px; text-transform: uppercase; font-weight: 700; color: #8b919d; margin-bottom: 10px; letter-spacing: 0.05em;">Pagos Recibidos</h3>
                    ${salePayments.length === 0
                        ? '<p style="font-size: 13px; color: #8b919d;">No se registraron pagos.</p>'
                        : salePayments.map(p => `
                            <div style="display: flex; justify-content: space-between; align-items: center; padding: 8px 0; border-bottom: 1px solid rgba(54,57,67,0.3);">
                                <p style="font-size: 14px; font-weight: 500; color: #e0e2ee; margin: 0;">${p.method}${p.ref ? ` (Ref: ${p.ref})` : ''}</p>
                                <div style="display: flex; align-items: center; gap: 12px;">
                                    <p style="font-size: 14px; font-weight: 700; color: #e0e2ee; margin: 0;">${p.currency} ${fmt(p.amount)}</p>
                                    <div style="display: flex; gap: 8px;">
                                        <span class="material-symbols-outlined edit-pay-btn" data-id="${p.id}" style="color: #63b3ed; cursor: pointer; font-size: 1.2rem;">edit</span>
                                        <span class="material-symbols-outlined delete-pay-btn" data-id="${p.id}" style="color: #f87171; cursor: pointer; font-size: 1.2rem; font-weight: bold;">delete</span>
                                    </div>
                                </div>
                            </div>
                        `).join('')
                    }
                </div>

                <!-- Tarjeta de Resumen Final -->
                <div style="background: #181b24; padding: 16px; border-radius: 6px; margin-bottom: 24px;">
                    <div style="display: flex; justify-content: space-between; align-items: flex-start;">
                        <div>
                            <p style="font-size: 10px; text-transform: uppercase; font-weight: 700; color: #8b919d; margin: 0 0 4px 0;">Pendiente de Cobro</p>
                            <p style="font-size: 26px; font-weight: 700; color: #f87171; margin: 0;">$${fmt(sale.remainingUSD || 0)}</p>
                        </div>
                        <div style="text-align: right;">
                            <p style="font-size: 11px; color: #8b919d; margin: 0 0 2px 0;">Registrado por: <span style="color: #e0e2ee;">${sale.employeeName}</span></p>
                            <p style="font-size: 11px; color: #8b919d; margin: 0;">Tienda: <span style="color: #e0e2ee;">${sale.storeName}</span></p>
                        </div>
                    </div>
                </div>
                `}

                <!-- Botón de cierre móvil -->
                <button id="modalCloseBtnMobile" style="width: 100%; background: #1d4ed8; color: #ffffff; font-size: 15px; font-weight: 700; padding: 16px; border: none; border-radius: 6px; cursor: pointer; transition: opacity 0.15s; box-shadow: 0 4px 14px rgba(29,78,216,0.3);" onmouseenter="this.style.opacity='0.9'" onmouseleave="this.style.opacity='1'">
                    Cerrar Detalle
                </button>
            </div>
        `;

        const closeModal = () => { modal.style.display = 'none'; };
        const closeBtnDesktop = content.querySelector('#modalCloseBtnDesktop');
        const closeBtnMobile = content.querySelector('#modalCloseBtnMobile');
        if (closeBtnDesktop) closeBtnDesktop.onclick = closeModal;
        if (closeBtnMobile) closeBtnMobile.onclick = closeModal;

        // Cierre al hacer click afuera
        modal.onclick = (e) => {
            if (e.target === modal) closeModal();
        };

        // Event Listeners para Pagos
        content.querySelectorAll('.edit-pay-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                const payId = btn.dataset.id;
                const paymentData = salePayments.find(p => p.id === payId);
                if (paymentData) {
                    closeModal(); 
                    showReceivablePaymentModal(sale, async () => {
                        if (currentView === 'orders' || currentView === 'order_client_detail') {
                            await loadPedidos();
                            render();
                        }
                        const updated = (currentView === 'orders' || currentView === 'order_client_detail') ? allPedidos.find(p => p.id === sale.id) : sale;
                        showSaleDetail(updated || sale);
                    }, paymentData);
                }
            });
        });

        content.querySelectorAll('.delete-pay-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                const payId = btn.dataset.id;
                const paymentData = salePayments.find(p => p.id === payId);
                if (paymentData) {
                    showCustomAlert("Confirmación", "¿Estás seguro de que deseas eliminar este pago? El monto adeudado aumentará.", async () => {
                        try {
                            const currentBcvRate = parseFloat(localStorage.getItem('bcvRate')) || 1;
                            const isBs = paymentData.currency === 'BS' || paymentData.currency === 'Bs';
                            const rate = paymentData.bcvRate || currentBcvRate;
                            const paymentUSD = isBs ? paymentData.amount / rate : paymentData.amount;

                            await deleteDoc(doc(db, "businesses", businessId, "payments", payId));

                            const saleRef = doc(db, "businesses", businessId, "sales", sale.id);
                            const newRemainingUSD = Math.min((sale.remainingUSD || 0) + paymentUSD, sale.totalUSD || 0);
                            const newPaidUSD = Math.max(0, (sale.totalUSD || 0) - newRemainingUSD - (sale.discountProntoPagoUSD || 0));
                            const newStatus = newRemainingUSD <= 0.01 ? 'facturado' : (sale.status === 'credito' ? 'credito' : 'abono');

                            await updateDoc(saleRef, {
                                remainingUSD: newRemainingUSD,
                                paidUSD: newPaidUSD,
                                status: newStatus
                            });

                            sale.remainingUSD = newRemainingUSD;
                            sale.paidUSD = newPaidUSD;
                            sale.status = newStatus;
                            showCustomAlert("Éxito", "Pago eliminado exitosamente.");
                            if (currentView === 'orders' || currentView === 'order_client_detail') {
                                await loadPedidos();
                                render();
                            }
                            showSaleDetail(sale); 
                        } catch (error) {
                            console.error("Error al eliminar pago:", error);
                            showCustomAlert("Error", "Ocurrió un error al eliminar el pago.");
                        }
                    });
                }
            });
        });

        modal.style.display = 'flex';
        if (bcvDisplayInfo.missingTodayRate) {
            showMissingTodayBcvModal(bcvDisplayInfo.todayStr, bcvDisplayInfo.rate, () => {
                modal.style.display = 'none';
            });
        }
    }

    function convertToSale(budget) {
        showConfirmModal("Facturar Presupuesto", "¿Desea cargar los datos de este presupuesto al carrito para generar una venta?", () => {
            convertingBudgetId = budget.id;
            // 1. Cargar Carrito
            cart = budget.items.map(item => ({...item}));
            
            // 2. Seleccionar Cliente
            selectedClient = clients.find(c => c.id === budget.clientId) || {
                id: budget.clientId,
                fullName: budget.clientName
            };
            
            // 3. Resetear configuración a Venta
            settings.type = 'venta';
            settings.target = budget.target || 'detal';
            settings.priceType = budget.priceType || 'precioDetal';
            
            // 4. Navegar al Checkout
            currentView = 'payment';
            render();
            showNotification("🛒 Presupuesto cargado. Proceda a registrar los pagos.");
        }, "Sí, Facturar", "Cancelar");
    }

    loadData();
}

    export async function generateDocumentView(sale, salePayments = []) {
        const fmt = (val) => {
            if (val === null || val === undefined) return "0.00";
            const num = typeof val === 'string' ? parseFloat(val.replace(/,/g, '')) : val;
            return isNaN(num) ? "0.00" : num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        };
        const docType = sale.settings?.type || (sale.status === 'presupuesto' ? 'presupuesto' : (sale.status === 'pedido' ? 'pedido' : 'venta'));
        const isBudget = docType === 'presupuesto';
        const printWindow = window.open('', '_blank');
        const businessId = localStorage.getItem('businessId');
        const bcvDocInfo = await resolveDocumentBcvDisplay(sale);
        const docBcvRate = bcvDocInfo.rate;
        const docTotalBs = bcvDocInfo.netTotalBs;
        if (bcvDocInfo.missingTodayRate) {
            showMissingTodayBcvModal(bcvDocInfo.todayStr, bcvDocInfo.rate);
        }
        let businessData = {};
        try {
            const snap = await getDoc(doc(db, "businesses", businessId));
            if (snap.exists()) businessData = snap.data();
        } catch (e) {}
        
        const bName = businessData.name || localStorage.getItem('businessName') || 'ORANGE APP';
        const logoUrl = businessData.logoUrl || localStorage.getItem('businessLogo');
        const sName = sale.storeName || 'Sucursal';
        
        let contactHtml = '';
        if (businessData.address) {
            const loc = [businessData.address, businessData.municipality, businessData.state].filter(Boolean).join(', ');
            contactHtml += `<p style="margin: 2px 0; font-size: 11px; color: #718096; max-width: 250px;">📍 ${loc}</p>`;
        }
        if (businessData.ownerPhone) contactHtml += `<p style="margin: 2px 0; font-size: 11px; color: #718096;">📞 ${businessData.ownerPhone}</p>`;
        if (businessData.email || localStorage.getItem('userEmail')) {
            contactHtml += `<p style="margin: 2px 0; font-size: 11px; color: #718096;">✉️ ${businessData.email || localStorage.getItem('userEmail')}</p>`;
        }
        
        let formattedDate = sale.date;
        let isCredito = String(sale.status || '').toLowerCase() === 'credito';
        let prontoPagoDateStr = '';
        try {
            const [year, month, day] = sale.date.split('-').map(Number);
            const dateObj = new Date(year, month - 1, day);
            const days = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
            const dayName = days[dateObj.getDay()];
            formattedDate = `${dayName}, ${day}-${month}-${year}`;

            if (isCredito) {
                const ppDateObj = new Date(year, month - 1, day);
                ppDateObj.setDate(ppDateObj.getDate() + 3);
                const ppDays = ['DOMINGO', 'LUNES', 'MARTES', 'MIÉRCOLES', 'JUEVES', 'VIERNES', 'SÁBADO'];
                const ppDayName = ppDays[ppDateObj.getDay()];
                const pad = (n) => String(n).padStart(2, '0');
                const dd = pad(ppDateObj.getDate());
                const mm = pad(ppDateObj.getMonth() + 1);
                const yyyy = ppDateObj.getFullYear();
                prontoPagoDateStr = `${ppDayName} ${dd}/${mm}/${yyyy}`;
            }
        } catch (e) {}
        
        let bankAccounts = [];
        try {
            const q = query(collection(db, "businesses", businessId, "bank_accounts"));
            const snap = await getDocs(q);
            bankAccounts = snap.docs.map(doc => doc.data());
        } catch (e) {}

        // Formatear correlativo con los últimos 5 dígitos (ej: FAC-00000106 -> FAC00106)
        let corrRaw = (sale.correlative || sale.id.slice(-5)).toUpperCase();
        let corrFormatted = corrRaw;
        if (corrRaw.includes('-')) {
            const parts = corrRaw.split('-');
            const prefix = parts[0];
            const numPart = parts[1].slice(-5);
            corrFormatted = `${prefix}${numPart}`;
        } else {
            const prefixMatch = corrRaw.match(/^[A-Z]+/);
            const prefix = prefixMatch ? prefixMatch[0] : (isBudget ? 'PRE' : 'FAC');
            const numMatch = corrRaw.match(/\d+$/);
            const num = numMatch ? numMatch[0].slice(-5) : corrRaw.slice(-5);
            corrFormatted = `${prefix}${num}`;
        }

        const safeClientName = (sale.clientName || 'Cliente').replace(/[/\\?%*:|"<>]/g, '').trim();
        const customDocTitle = `${safeClientName}-${corrFormatted}`;
        const fileNameWithExt = `${customDocTitle}.pdf`;

        const html = `
            <!DOCTYPE html>
            <html>
            <head>
                <title>${customDocTitle}</title>
                <meta name="viewport" content="width=device-width, initial-scale=1.0">
                <style>
                    body { font-family: 'Arial', sans-serif; padding: 20px; color: #1a202c; line-height: 1.5; background: #f8fafc; margin: 0; }
                    .page-wrapper { overflow-x: auto; width: 100%; }
                    .page { background: white; width: 210mm; padding: 20mm; margin: 20px auto; box-shadow: 0 0 20px rgba(0,0,0,0.1); border-radius: 8px; position: relative; box-sizing: border-box; }
                    .no-print-toolbar { position: sticky; top: 0; background: #2d3748; padding: 10px; display: flex; justify-content: center; gap: 15px; z-index: 1000; box-shadow: 0 2px 10px rgba(0,0,0,0.3); border-radius: 6px; flex-wrap: wrap; }
                    .btn-tb { border: none; padding: 8px 20px; border-radius: 5px; cursor: pointer; font-weight: bold; display: flex; align-items: center; gap: 8px; font-size: 14px; color: white; }
                    .btn-tb:disabled { opacity: 0.6; cursor: not-allowed; }
                    .btn-print { background: #48bb78; }
                    .btn-pdf { background: #4299e1; }
                    .btn-share { background: #9f7aea; }
                    .header { display: flex; justify-content: space-between; margin-bottom: 30px; border-bottom: 2px solid #edf2f7; padding-bottom: 20px; }
                    .company h1 { margin: 0; color: #2b6cb0; font-size: 22px; text-transform: uppercase; }
                    .company p { margin: 2px 0; font-size: 12px; color: #718096; }
                    .budget-id { text-align: right; }
                    .budget-id h2 { margin: 0; color: #2d3748; font-size: 18px; }
                    .budget-id p { margin: 4px 0; font-weight: bold; color: #4a5568; font-size: 14px; }
                    .client-box { background: #f7fafc; padding: 15px; border-radius: 8px; border: 1px solid #e2e8f0; margin-bottom: 30px; }
                    .client-box h3 { margin: 0 0 8px 0; font-size: 11px; text-transform: uppercase; color: #718096; letter-spacing: 0.05em; }
                    table { width: 100%; border-collapse: collapse; margin-bottom: 30px; }
                    th { text-align: left; padding: 10px; background: #edf2f7; color: #4a5568; font-size: 12px; text-transform: uppercase; }
                    td { padding: 10px; border-bottom: 1px solid #edf2f7; font-size: 13px; }
                    .totals { margin-left: auto; width: 250px; }
                    .total-row { display: flex; justify-content: space-between; padding: 6px 0; font-size: 14px; }
                    .total-row.main { font-weight: bold; font-size: 18px; color: #2b6cb0; border-top: 2px solid #2b6cb0; margin-top: 10px; padding-top: 12px; }
                    .footer { margin-top: 50px; text-align: center; font-size: 11px; color: #a0aec0; border-top: 1px solid #edf2f7; padding-top: 20px; }
                    @media print { 
                        body { background: white; padding: 0; } 
                        .no-print-toolbar { display: none !important; } 
                        .page-wrapper { overflow: visible; }
                        .page { margin: 0; box-shadow: none; width: 100%; padding: 10mm; }
                    }
                </style>
                <script src="https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js"></script>
                <script src="https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js"></script>
            </head>
            <body>
                <div class="no-print-toolbar">
                    <button class="btn-tb btn-print" onclick="window.print()">🖨️ IMPRIMIR</button>
                    <button class="btn-tb btn-pdf" id="downloadPdfBtn">💾 GUARDAR PDF</button>
                    <button class="btn-tb btn-share" id="sharePdfBtn">📤 ENVIAR ARCHIVO</button>
                </div>
                
                <div class="page-wrapper">
                    <div class="page" id="documentPage">
                        <div class="header" style="align-items: flex-start;">
                            <div class="company" style="display: flex; align-items: flex-start; gap: 15px;">
                                ${logoUrl ? `<img src="${logoUrl}" style="height: 50px; width: 50px; object-fit: cover; border-radius: 50%;">` : ''}
                                <div>
                                    <h1 style="margin: 0; color: #2b6cb0; font-size: 22px; font-weight: bold; text-transform: uppercase;">${bName}</h1>
                                    ${contactHtml}
                                    <p style="margin: 2px 0; font-size: 11px; color: #718096; margin-top: 8px;">Vendedor: ${sale.employeeName}</p>
                                </div>
                            </div>
                            <div class="budget-id">
                                <h2 style="margin: 0; color: #2d3748; font-size: 18px; font-weight: bold; text-transform: uppercase;">${isBudget ? 'PRESUPUESTO' : 'FACTURA NO FISCAL'}</h2>
                                <p style="margin: 4px 0; font-weight: bold; color: #4a5568; font-size: 14px;">${isBudget ? 'N°:' : 'Factura N°:'} ${sale.correlative || sale.id.slice(-6).toUpperCase()}</p>
                                <div style="font-size: 12px; color: #000;">${formattedDate} - Tasa BCV: Bs. ${fmt(docBcvRate)}</div>
                                <div style="color: #2b6cb0; font-weight: bold; font-size: 12px; margin-top: 5px; text-transform: uppercase;">ESTADO: ${sale.status}</div>
                            </div>
                        </div>

                        <div class="client-box">
                            <h3>Cliente</h3>
                            <div style="font-weight: bold; font-size: 15px;">${sale.clientName}</div>
                            <div style="font-size: 13px; color: #4a5568;">${sale.clientId}</div>
                        </div>

                        <table>
                            <thead>
                                <tr>
                                    <th>Cant.</th>
                                    <th>Descripción</th>
                                    <th style="text-align: right;">P. Unit ($)</th>
                                    <th style="text-align: right;">Total ($)</th>
                                </tr>
                            </thead>
                            <tbody>
                                ${sale.items.map(item => `
                                    <tr>
                                        <td style="width: 50px;">${item.qty}</td>
                                        <td>
                                            ${item.name}
                                            ${(item.unitContent && item.unitContent > 1) ? `<br><small style="color:#718096">${item.qty} ${item.sellUnit} x ${item.unitContent} ${item.baseUnit || 'ud'}</small>` : ''}
                                        </td>
                                        <td style="text-align: right; width: 100px;">$ ${fmt(item.price)}</td>
                                        <td style="text-align: right; width: 100px;">$ ${fmt(item.total)}</td>
                                    </tr>
                                `).join('')}
                            </tbody>
                        </table>

                        <div class="totals">
                            <div class="total-row">
                                <span>SUBTOTAL USD:</span>
                                <span>$ ${fmt(sale.totalUSD)}</span>
                            </div>
                            ${sale.discountProntoPagoUSD > 0 ? `
                            <div class="total-row" style="color: #e53e3e;">
                                <span>PRONTO PAGO:</span>
                                <span>-$ ${fmt(sale.discountProntoPagoUSD)}</span>
                            </div>
                            ` : ''}
                            <div class="total-row main">
                                <span>TOTAL USD:</span>
                                <span>$ ${fmt((sale.totalUSD || 0) - (sale.discountProntoPagoUSD || 0))}</span>
                            </div>
                            <div style="text-align: right; margin-top: 8px; font-weight: bold; color: #4a5568; font-size: 15px;">
                                TOTAL BS: ${fmt(docTotalBs)}
                            </div>
                        </div>

                        ${!isBudget && salePayments.length > 0 ? `
                        <div style="margin-left: auto; width: 280px; margin-top: 25px; border-top: 1px solid #edf2f7; padding-top: 15px;">
                            <h3 style="font-size: 11px; text-transform: uppercase; color: #718096; margin-bottom: 10px; text-align: right;">Pagos Registrados</h3>
                            <div style="font-size: 12px;">
                                ${salePayments.filter(p => p.amount >= 0).map(p => `
                                    <div style="display: flex; justify-content: space-between; gap: 12px; margin-bottom: 5px;">
                                        <span style="color: #4a5568; text-align: right; flex: 1;">${p.method === 'EFECTIVO' ? 'Efectivo ' + (p.currency === 'USD' ? '$' : 'Bs.') : p.method} ${p.ref ? `(Ref: ${p.ref})` : ''}</span>
                                        <span style="font-weight: bold; text-align: right; min-width: 100px;">${p.currency} ${fmt(p.amount)}</span>
                                    </div>
                                `).join('')}
                                ${salePayments.filter(p => p.amount < 0).map(p => `
                                    <div style="display: flex; justify-content: space-between; gap: 12px; margin-bottom: 5px; color: #38a169;">
                                        <span style="text-align: right; flex: 1; font-weight: bold;">VUELTO EN ${p.currency === 'USD' ? '$' : 'BS'}:</span>
                                        <span style="font-weight: bold; text-align: right; min-width: 100px;">${p.currency} ${fmt(Math.abs(p.amount))}</span>
                                    </div>
                                `).join('')}
                                <div style="display: flex; justify-content: space-between; gap: 12px; margin-top: 10px; font-weight: bold; color: #e53e3e; border-top: 1px dashed #edf2f7; padding-top: 8px; font-size: 13px;">
                                    <span style="flex: 1; text-align: right; white-space: nowrap;">PENDIENTE POR COBRAR:</span>
                                    <span style="text-align: right; min-width: 100px;">$ ${fmt(sale.remainingUSD || 0)}</span>
                                </div>
                            </div>
                        </div>
                        ` : ''}

                        ${bankAccounts.length > 0 ? `
                        <div style="margin-top: 30px; border-top: 1px solid #edf2f7; padding-top: 20px;">
                            <h3 style="font-size: 11px; text-transform: uppercase; color: #718096; margin-bottom: 10px;">🏦 Datos de Pago</h3>
                            <div style="display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 15px; font-size: 11px;">
                                ${bankAccounts.map(acc => `
                                    <div style="background: #f7fafc; padding: 10px; border-radius: 6px; border: 1px solid #e2e8f0;">
                                        <div style="font-weight: bold; color: #2b6cb0;">${acc.bank}</div>
                                        <div style="color: #718096; font-size: 10px; text-transform: uppercase;">${acc.type} (${acc.currency})</div>
                                        ${acc.holderName ? `<div style="font-size: 11px; color: #4a5568; margin-top: 4px; text-transform: uppercase;">${acc.holderName}</div>` : ''}
                                        ${acc.holderDoc ? `<div style="font-size: 11px; color: #4a5568;">${acc.holderDoc}</div>` : ''}
                                        <div style="font-family: monospace; font-size: 11px; margin-top: 4px;">${acc.number}</div>
                                        ${acc.phone ? `<div style="font-size: 11px; margin-top: 2px;">📱 ${acc.phone}</div>` : ''}
                                    </div>
                                `).join('')}
                            </div>
                        </div>
                        ` : ''}

                        ${isCredito && sale.applyProntoPago && prontoPagoDateStr ? `
                        <div style="margin-top: 20px; padding: 12px; background: #fff5f5; border: 2px solid #e53e3e; border-radius: 6px; text-align: center; color: #e53e3e; font-weight: bold; font-size: 15px; text-transform: uppercase;">
                            DESCUENTO DEL 15% POR PRONTO PAGO HASTA EL ${prontoPagoDateStr}
                        </div>
                        ` : ''}

                        <div class="footer">
                            <p style="margin: 0;">Los precios expresados en Bolivares estan sujetos a la tasa BCV del dia.</p>
                        </div>
                    </div>
                </div>

                <script>
                    const fileName = "${fileNameWithExt}";
                    const docTitle = "${customDocTitle}";

                    async function buildPdf() {
                        const pageEl = document.getElementById('documentPage');
                        const canvas = await html2canvas(pageEl, { scale: 2, useCORS: true, backgroundColor: '#ffffff' });
                        const { jsPDF } = window.jspdf;
                        const pageWidth = 210; // ancho fijo en mm
                        const imgHeight = (canvas.height * pageWidth) / canvas.width;
                        const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: [pageWidth, imgHeight] });
                        pdf.setProperties({ title: docTitle, subject: docTitle, author: "${bName}", creator: 'Orange App' });
                        const imgData = canvas.toDataURL('image/jpeg', 0.95);
                        pdf.addImage(imgData, 'JPEG', 0, 0, pageWidth, imgHeight);
                        return pdf;
                    }

                    document.getElementById('downloadPdfBtn').onclick = async function() {
                        this.disabled = true;
                        this.textContent = '⏳ Guardando...';
                        try {
                            const pdf = await buildPdf();
                            pdf.save(fileName);
                        } catch (e) {
                            alert("Error al guardar PDF: " + e.message);
                        } finally {
                            this.disabled = false;
                            this.innerHTML = '💾 GUARDAR PDF';
                        }
                    };

                    document.getElementById('sharePdfBtn').onclick = async function() {
                        this.disabled = true;
                        this.textContent = '⏳ Generando...';
                        try {
                            const pdf = await buildPdf();
                            const pdfBlob = pdf.output('blob');
                            const pdfFile = new File([pdfBlob], fileName, { type: 'application/pdf' });

                            if (navigator.canShare && navigator.canShare({ files: [pdfFile] })) {
                                await navigator.share({ files: [pdfFile], title: docTitle });
                            } else if (navigator.share) {
                                await navigator.share({ title: docTitle, text: 'Documento: ' + docTitle });
                            } else {
                                pdf.save(fileName);
                            }
                        } catch (e) {
                            if (e.name !== 'AbortError') {
                                alert("Error al enviar: " + e.message);
                            }
                        } finally {
                            this.disabled = false;
                            this.innerHTML = '📤 ENVIAR ARCHIVO';
                        }
                    };
                </script>
            </body>
            </html>
        `;

        if (printWindow) {
            printWindow.document.open();
            printWindow.document.write(html);
            printWindow.document.close();
        }
    }

