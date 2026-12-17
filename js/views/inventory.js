import { auth, db } from '../services/firebase.js';
import { collection, addDoc, getDocs, updateDoc, doc, query, serverTimestamp } from "https://www.gstatic.com/firebasejs/10.10.0/firebase-firestore.js";

export function renderInventory(container) {
    let products = [];
    let movements = [];
    let batches = [];
    let storeTransfers = [];
    let activeTab = 'general';
    let currentAdjProduct = null;
    let currentSearchQuery = '';
    const businessId = localStorage.getItem('businessId');

    const fmt = (n) => parseFloat(n || 0).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

    async function loadData() {
        container.innerHTML = '<div style="padding:2rem;text-align:center;">Cargando inventario...</div>';
        if (!businessId) return;

        try {
            const [snapProd, snapMov, snapBatch, snapSt] = await Promise.all([
                getDocs(query(collection(db, "businesses", businessId, "products"))),
                getDocs(query(collection(db, "businesses", businessId, "inventoryMovements"))),
                getDocs(query(collection(db, "businesses", businessId, "productionBatches"))),
                getDocs(query(collection(db, "businesses", businessId, "storeTransfers")))
            ]);

            products = snapProd.docs.map(d => ({ id: d.id, ...d.data() }));
            products.sort((a, b) => (a.name || '').localeCompare(b.name || ''));

            movements = snapMov.docs.map(d => ({ id: d.id, ...d.data() }));
            movements.sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));

            batches = snapBatch.docs.map(d => ({ id: d.id, ...d.data() }));
            batches.sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));

            storeTransfers = snapSt.docs.map(d => ({ id: d.id, ...d.data() }));
            storeTransfers.sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));

            renderShell();
        } catch (err) {
            console.error("Error cargando inventario:", err);
            container.innerHTML = '<div class="text-danger" style="padding:2rem;">Error al cargar el inventario. Revisa la consola.</div>';
        }
    }

    function renderShell() {
        container.innerHTML = `
            <style>
                .sticky-th { top: 105px !important; }
                @media (max-width: 767px) {
                    .inventory-header-container {
                        flex-direction: column !important;
                        align-items: stretch !important;
                    }
                    .inventory-header-row1 {
                        display: flex !important;
                        align-items: center !important;
                        width: 100% !important;
                        margin-bottom: 10px !important;
                    }
                    .inventory-header-row2 {
                        display: flex !important;
                        width: 100% !important;
                        margin-left: 0 !important;
                    }
                    .inventory-header-row2 input {
                        flex: 1 !important;
                        width: 100% !important;
                    }
                    .inventory-tabs-row {
                        top: 120px !important;
                    }
                    .sticky-th { top: 185px !important; }
                }
            </style>
            <div style="display:flex;align-items:center;gap:1rem;margin-bottom:1.5rem;flex-wrap:wrap;position:sticky;top:-1rem;background:var(--background);z-index:50;margin-top:-1rem;padding-top:1rem;padding-bottom:1rem;border-bottom:1px solid var(--border);" class="inventory-header-container">
                <div class="inventory-header-row1" style="display:flex;align-items:center;gap:1rem;">
                    <button class="btn btn-outline" id="backToDashboardBtn" style="width:auto;padding:0.5rem 1rem;height:38px;font-size:0.85rem;border-radius:var(--radius-full);white-space:nowrap;flex-shrink:0;">← Volver</button>
                    <h2 style="color:var(--primary);font-size:1.5rem;font-weight:800;margin-bottom:0;white-space:nowrap;">📦 Inventarios</h2>
                </div>
                <div class="inventory-header-row2" style="margin-left:auto;display:flex;gap:1rem;align-items:center;">
                    <input type="text" id="searchInventoryInput" class="form-control" placeholder="🔍 Buscar producto o código..." style="width:260px;max-width:100%;border-radius:10px;height:42px;" value="${currentSearchQuery}">
                </div>
            </div>

            <div class="inventory-tabs-row" style="display:flex;gap:0.75rem;margin-bottom:1.5rem;flex-wrap:wrap;position:sticky;top:48px;background:var(--background);z-index:45;padding:0.5rem 0;border-bottom:1px solid var(--border);">
                <button class="tab-btn btn ${activeTab==='general'?'btn-primary':'btn-outline'}" data-tab="general" style="width:auto;">Almacén General</button>
                <button class="tab-btn btn ${activeTab==='historial'?'btn-primary':'btn-outline'}" data-tab="historial" style="width:auto;">Historial</button>
            </div>

            <div id="tabContent"></div>

            <!-- Modal de Ajuste Manual -->
            <div id="adjustmentModal" style="display:none;position:fixed;inset:0;background:rgba(0,0,0,0.8);backdrop-filter:blur(4px);z-index:2000;align-items:center;justify-content:center;padding:1rem;">
                <div class="card" style="width:100%;max-width:450px;border-top:4px solid #f59e0b;padding:1.5rem;">
                    <h3 style="margin-bottom:1rem;color:#f59e0b;">✏️ Ajuste Manual de Stock</h3>
                    <p id="adjProductName" style="font-weight:bold;margin-bottom:1rem;font-size:1.05rem;color:var(--text-main);"></p>

                    <div style="display:grid;grid-template-columns:1fr 1fr;gap:1rem;margin-bottom:1rem;">
                        <div class="form-group">
                            <label>STOCK ACTUAL</label>
                            <input type="text" id="adjCurrentStock" class="form-control" readonly style="background:var(--background);font-weight:bold;">
                        </div>
                        <div class="form-group">
                            <label>NUEVO STOCK</label>
                            <input type="number" id="adjNewStock" step="0.01" class="form-control" placeholder="Ej. 25" required>
                        </div>
                    </div>

                    <div class="form-group mb-4">
                        <label>MOTIVO DEL AJUSTE</label>
                        <select id="adjReason" class="form-control">
                            <option value="Inventario Físico">📝 Inventario Físico (Conteo)</option>
                            <option value="Merma / Dañado">🗑️ Merma / Producto Dañado</option>
                            <option value="Donación">🎁 Donación / Muestra</option>
                            <option value="Error de Carga">❌ Error de Carga Previo</option>
                            <option value="Otro">❓ Otro</option>
                        </select>
                    </div>

                    <div style="display:flex;gap:1rem;justify-content:flex-end;">
                        <button class="btn btn-outline" id="adjCancelBtn" style="width:auto;">Cancelar</button>
                        <button class="btn btn-primary" id="adjConfirmBtn" style="width:auto;background:#f59e0b;border-color:#f59e0b;">Guardar Ajuste</button>
                    </div>
                </div>
            </div>

            <!-- Modal Historial Detalle -->
            <div id="historyDetailModal" style="display:none;position:fixed;inset:0;background:rgba(0,0,0,0.8);backdrop-filter:blur(4px);z-index:2000;align-items:center;justify-content:center;padding:1rem;">
                <div class="card" style="width:100%;max-width:500px;border-top:4px solid var(--primary);padding:1.5rem;max-height:90vh;overflow-y:auto;">
                    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:1rem;">
                        <h3 style="margin:0;" id="historyDetailTitle">Detalle de Movimiento</h3>
                        <button class="btn btn-outline" id="historyDetailCloseBtn" style="padding:0.25rem 0.75rem;width:auto;height:auto;">✕</button>
                    </div>
                    <div id="historyDetailContent" style="font-size:0.9rem;color:var(--text-main);"></div>
                </div>
            </div>
        `;

        const backBtn = container.querySelector('#backToDashboardBtn');
        if (backBtn) {
            backBtn.addEventListener('click', () => {
                const navHome = document.getElementById('navHome');
                if (navHome) navHome.click();
                else window.location.hash = '#dashboard';
            });
        }

        container.querySelectorAll('.tab-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                activeTab = btn.dataset.tab;
                renderShell();
            });
        });

        const searchInput = container.querySelector('#searchInventoryInput');
        if (searchInput) {
            searchInput.addEventListener('input', (e) => {
                currentSearchQuery = e.target.value;
                const tabContent = container.querySelector('#tabContent');
                if (activeTab === 'general') renderGeneral(tabContent);
            });
        }

        container.querySelector('#adjCancelBtn').addEventListener('click', () => {
            container.querySelector('#adjustmentModal').style.display = 'none';
        });
        container.querySelector('#adjConfirmBtn').addEventListener('click', confirmAdjustment);

        container.querySelector('#historyDetailCloseBtn').addEventListener('click', () => {
            container.querySelector('#historyDetailModal').style.display = 'none';
        });

        const tabContent = container.querySelector('#tabContent');
        if (activeTab === 'general') renderGeneral(tabContent);
        else if (activeTab === 'historial') renderHistorial(tabContent);
    }

    // ─── TAB 1: ALMACÉN GENERAL ────────────────────────────────────────
    function renderGeneral(el) {
        const physicals = products.filter(p =>
            p.category !== 'SERVICIOS' &&
            ((p.name || '').toLowerCase().includes(currentSearchQuery.toLowerCase()) ||
             (p.barcode || '').includes(currentSearchQuery))
        );

        const rows = physicals.map(p => {
            const stock = p.stockGeneral ?? p.stock ?? 0;
            const minStock = p.minStock || 0;
            const unit = p.stockUnit || 'ud';
            const isNeg = stock < 0;
            const isLow = stock <= minStock && stock > 0;
            const rowBg = isLow ? 'rgba(245, 158, 11, 0.05)' : '';

            return `<tr style="background:${rowBg}; border-bottom: 1px solid var(--border);">
                <td style="padding:0.6rem;">${p.name} ${isLow ? '⚠️' : ''}</td>
                <td style="padding:0.6rem; text-align: center;"><span style="font-size:0.75rem;padding:0.2rem 0.5rem;border-radius:12px;background:var(--border);color:var(--text-muted);">${p.category || 'General'}</span></td>
                <td style="padding:0.6rem; text-align: center; font-weight:bold; color:${isNeg?'var(--danger)':isLow?'#f59e0b':stock===0?'var(--text-muted)':'var(--success)'};">${fmt(stock)}</td>
                <td style="padding:0.6rem; text-align: center; color:var(--text-muted); font-size:0.85rem;">${unit}</td>
                <td style="padding:0.6rem; text-align: right;">
                    <button class="btn btn-outline adjust-stock-btn" data-id="${p.id}" style="padding: 0.2rem 0.5rem; font-size: 0.8rem; width: auto;">✏️ Ajustar</button>
                </td>
            </tr>`;
        }).join('');

        el.innerHTML = `
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:1rem;">
                <p class="text-muted" style="margin:0;">${physicals.length} productos en Almacén General</p>
            </div>
            <div class="card" style="padding:0;overflow:visible;border-radius:12px;">
                <table style="width:100%;border-collapse:collapse;font-size:0.9rem;">
                    <thead><tr>
                        <th class="sticky-th" style="padding:0.75rem; position: sticky; background: var(--surface); z-index: 10; border-bottom: 2px solid var(--border); border-top-left-radius: 12px;">Producto</th>
                        <th class="sticky-th" style="padding:0.75rem; text-align: center; position: sticky; background: var(--surface); z-index: 10; border-bottom: 2px solid var(--border);">Categoría</th>
                        <th class="sticky-th" style="padding:0.75rem; text-align: center; position: sticky; background: var(--surface); z-index: 10; border-bottom: 2px solid var(--border);">Stock General</th>
                        <th class="sticky-th" style="padding:0.75rem; text-align: center; position: sticky; background: var(--surface); z-index: 10; border-bottom: 2px solid var(--border);">Unidad</th>
                        <th class="sticky-th" style="padding:0.75rem; text-align: right; position: sticky; background: var(--surface); z-index: 10; border-bottom: 2px solid var(--border); border-top-right-radius: 12px;">Acciones</th>
                    </tr></thead>
                    <tbody>${rows || '<tr><td colspan="5" style="padding:1rem;text-align:center;color:var(--text-muted);">Sin productos registrados</td></tr>'}</tbody>
                </table>
            </div>`;

        el.querySelectorAll('.adjust-stock-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                const prod = products.find(p => p.id === btn.dataset.id);
                if (prod) openAdjustmentModal(prod);
            });
        });
    }

    // ─── TAB 2: HISTORIAL DE MOVIMIENTOS ──────────────────────────────
    function renderHistorial(el) {
        const uniqueAll = [];
        const ids = new Set();
        [...movements, ...batches, ...storeTransfers].forEach(m => {
            if (!ids.has(m.id)) {
                let type = 'TRANSFER';
                if (m.type === 'PRODUCTION_LOAD') type = 'PRODUCTION';
                if (m.type === 'STORE_TRANSFER') type = 'STORE';
                if (m.type === 'MANUAL_ADJUSTMENT') type = 'ADJUST';
                uniqueAll.push({ ...m, _type: type });
                ids.add(m.id);
            }
        });
        uniqueAll.sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));

        if (uniqueAll.length === 0) {
            el.innerHTML = `<div class="card" style="padding:2rem;text-align:center;"><p class="text-muted">No hay movimientos registrados aún.</p></div>`;
            return;
        }

        const colorMap = { TRANSFER: 'var(--primary)', PRODUCTION: '#f97316', STORE: 'var(--success)', ADJUST: '#f59e0b' };
        const iconMap  = { TRANSFER: '→', PRODUCTION: '⚙️', STORE: '🚚', ADJUST: '✏️' };

        el.innerHTML = `<div style="display:flex;flex-direction:column;gap:0.75rem;">
            ${uniqueAll.map(m => {
                const color = colorMap[m._type];
                const icon  = iconMap[m._type];
                let title, detail;
                if (m._type === 'TRANSFER') {
                    title  = 'Transferencia → Producción';
                    detail = (m.items||[]).map(i => `${i.qty} ${i.stockUnit} de ${i.productName}`).join(', ');
                } else if (m._type === 'PRODUCTION') {
                    title  = `Producción: ${m.recipeName}`;
                    detail = `${m.qtyProduced} ud. producidas${m.hadStockWarning ? ' ⚠️' : ''}`;
                } else if (m._type === 'ADJUST') {
                    const loc = m.storeName ? ` (${m.storeName})` : '';
                    title  = `Ajuste Manual: ${m.productName}${loc}`;
                    detail = `Cambio: ${m.adjustment > 0 ? '+' : ''}${fmt(m.adjustment)} ${m.unit}. Motivo: ${m.reason}`;
                } else {
                    const st = m.status === 'RECIBIDO' ? '✅ RECIBIDO' : '⏳ PENDIENTE';
                    title  = `Envío → ${m.storeName} (${st})`;
                    detail = (m.items||[]).map(i => `${i.qty} ${i.stockUnit} de ${i.productName}`).join(', ');
                }
                return `<div class="card" style="padding:1rem;border-left:4px solid ${color};">
                    <div style="display:flex;justify-content:space-between;align-items:center;">
                        <span style="font-weight:bold;color:${color};">${icon} ${title}</span>
                        <div style="display:flex;align-items:center;gap:0.75rem;">
                            <span style="font-size:0.8rem;color:var(--text-muted);">${m.date||'—'}</span>
                            <button class="btn btn-outline view-history-detail-btn" data-id="${m.id}" style="padding: 0.15rem 0.5rem; font-size: 0.75rem; width: auto; height: auto;">👁️ Ver Detalle</button>
                        </div>
                    </div>
                    <p style="margin:0.25rem 0 0;font-size:0.85rem;color:var(--text-muted);">${detail}</p>
                </div>`;
            }).join('')}
        </div>`;

        el.querySelectorAll('.view-history-detail-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                const mov = uniqueAll.find(m => m.id === btn.dataset.id);
                if (mov) openHistoryDetailModal(mov, colorMap[mov._type], iconMap[mov._type]);
            });
        });
    }

    function openHistoryDetailModal(m, color, icon) {
        const modal = container.querySelector('#historyDetailModal');
        const titleEl = container.querySelector('#historyDetailTitle');
        const contentEl = container.querySelector('#historyDetailContent');

        let title = '';
        let html = '';

        if (m._type === 'ADJUST') {
            const loc = m.storeName ? ` (${m.storeName})` : '';
            title = `Ajuste Manual${loc}`;
            html = `
                <div style="margin-bottom:1rem;padding-bottom:1rem;border-bottom:1px solid var(--border);">
                    <p><strong>Fecha:</strong> ${m.date || '—'}</p>
                    <p><strong>Usuario:</strong> ${m.createdBy || '—'}</p>
                    <p><strong>Producto:</strong> ${m.productName}</p>
                    <p><strong>Ajuste:</strong> ${m.adjustment > 0 ? '+' : ''}${fmt(m.adjustment)} ${m.unit}</p>
                    <p><strong>Motivo:</strong> ${m.reason}</p>
                </div>
            `;
        } else if (m._type === 'PRODUCTION') {
            title = `Producción: ${m.recipeName}`;
            html = `
                <div style="margin-bottom:1rem;padding-bottom:1rem;border-bottom:1px solid var(--border);">
                    <p><strong>Fecha:</strong> ${m.date || '—'}</p>
                    <p><strong>Usuario:</strong> ${m.createdBy || '—'}</p>
                    <p><strong>Cantidad Producida:</strong> ${m.qtyProduced} ud.</p>
                </div>
            `;
        } else {
            title = m._type === 'TRANSFER' ? 'Transferencia → Producción' : `Envío a ${m.storeName || 'Tienda'}`;
            html = `
                <div style="margin-bottom:1rem;padding-bottom:1rem;border-bottom:1px solid var(--border);">
                    <p><strong>Fecha:</strong> ${m.date || '—'}</p>
                    <p><strong>Usuario:</strong> ${m.createdBy || '—'}</p>
                </div>
                <ul style="padding-left:1.2rem;">
                    ${(m.items || []).map(i => `<li>${i.qty} ${i.stockUnit} de ${i.productName}</li>`).join('')}
                </ul>
            `;
        }

        titleEl.innerHTML = `<span style="color:${color};">${icon}</span> ${title}`;
        contentEl.innerHTML = html;
        modal.style.display = 'flex';
    }

    function openAdjustmentModal(prod) {
        currentAdjProduct = prod;
        const modal = container.querySelector('#adjustmentModal');
        const unit = prod.stockUnit || 'Unidad';
        container.querySelector('#adjProductName').innerHTML = `${prod.name} <span style="font-size:0.8rem; font-weight:normal; color:var(--text-muted); margin-left:0.5rem;">(${unit})</span>`;

        const currentStock = prod.stockGeneral ?? prod.stock ?? 0;
        container.querySelector('#adjCurrentStock').value = fmt(currentStock);
        container.querySelector('#adjNewStock').value = '';
        container.querySelector('#adjReason').value = 'Inventario Físico';
        modal.style.display = 'flex';
    }

    async function confirmAdjustment() {
        if (!currentAdjProduct) return;
        const newStock = parseFloat(container.querySelector('#adjNewStock').value);
        const reason = container.querySelector('#adjReason').value;

        if (isNaN(newStock)) { showToast('Ingresa un stock válido.', 'error'); return; }

        const btn = container.querySelector('#adjConfirmBtn');
        btn.disabled = true; btn.textContent = 'Guardando...';

        try {
            const currentStock = currentAdjProduct.stockGeneral ?? currentAdjProduct.stock ?? 0;
            const adjustment = newStock - currentStock;
            const d = new Date();
            const today = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');

            const prodRef = doc(db, "businesses", businessId, "products", currentAdjProduct.id);
            await updateDoc(prodRef, {
                stockGeneral: newStock,
                stock: newStock
            });

            await addDoc(collection(db, "businesses", businessId, "inventoryMovements"), {
                type: 'MANUAL_ADJUSTMENT',
                date: today,
                productId: currentAdjProduct.id,
                productName: currentAdjProduct.name,
                adjustment,
                unit: currentAdjProduct.stockUnit || 'ud',
                reason,
                storeId: 'general',
                storeName: 'Almacén General',
                createdBy: auth.currentUser?.email || 'admin',
                businessId,
                createdAt: serverTimestamp()
            });

            showToast('Inventario ajustado correctamente.', 'success');
            container.querySelector('#adjustmentModal').style.display = 'none';
            await loadData();
        } catch (err) {
            console.error(err);
            showToast('Error al ajustar inventario.', 'error');
        } finally {
            btn.disabled = false; btn.textContent = 'Guardar Ajuste';
        }
    }

    function showToast(msg, type = 'success') {
        const existing = document.getElementById('inv-toast');
        if (existing) existing.remove();
        const t = document.createElement('div');
        t.id = 'inv-toast';
        t.style.cssText = `position:fixed;bottom:1.5rem;right:1.5rem;padding:0.9rem 1.4rem;border-radius:10px;background:${type==='error'?'var(--danger)':'var(--success)'};color:white;font-weight:700;z-index:9999;box-shadow:var(--shadow-lg);`;
        t.textContent = msg;
        document.body.appendChild(t);
        setTimeout(() => t.remove(), 3500);
    }

    loadData();
}
