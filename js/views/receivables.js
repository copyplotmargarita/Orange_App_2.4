import { db } from '../services/firebase.js';
import { formatDateToDDMMYYYY, showConfirmModal } from '../utils.js';
import { collection, query, where, getDocs, doc, getDoc, updateDoc, addDoc, deleteDoc } from "https://www.gstatic.com/firebasejs/10.10.0/firebase-firestore.js";
import { generateDocumentView } from './sales.js';
import { updateWalletBalance } from '../services/wallet.js';

export async function renderReceivables(container) {
    if (!container) return;

    const businessId = localStorage.getItem('businessId');
    const role = localStorage.getItem('userRole');
    const storeId = role === 'admin' ? null : localStorage.getItem('storeId');
    
    // Obtener la tasa BCV del día desde el localStorage
    const currentBcvRate = parseFloat(localStorage.getItem('bcvRate')) || 1;

    container.innerHTML = `
        <div id="receivablesTopSticky" style="position: sticky; top: -0.75rem; background: var(--background); z-index: 50; margin-top: -0.75rem; padding-top: 0.75rem; padding-bottom: 1rem; border-bottom: 1px solid var(--border);">
            <div style="display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 1rem;">
                <div style="display: flex; align-items: center; gap: 0.5rem;">
                    <button class="btn btn-outline" id="backToDashboardBtn" style="white-space: nowrap; display: inline-flex; align-items: center; gap: 4px; width: auto; padding: 0 12px; height: 34px; font-size: 0.85rem; flex-shrink: 0;">&larr; Volver</button>
                    <h2 style="color: var(--primary); font-size: 1.25rem; font-weight: 800; margin-bottom: 0; white-space: nowrap;">📋 Cuentas por Cobrar</h2>
                </div>
                
                <div style="position: relative; flex-grow: 1; min-width: 260px; max-width: 400px; margin-left: auto;">
                    <input type="text" id="searchClientInput" placeholder="🔍 Buscar cliente..." style="padding: 10px 12px; border-radius: 8px; border: 1px solid rgba(255,255,255,0.1); background: rgba(255,255,255,0.03); color: #ffffff; width: 100%; box-sizing: border-box; font-size: 14px;">
                </div>

                <div id="receivables-metrics" style="width: 100%;"></div>
            </div>
        </div>
        
        <div class="card" style="padding:0;overflow:visible;border-radius:12px;">
            <div id="receivables-content">
                <p style="padding: 1rem;">Cargando datos...</p>
            </div>
        </div>
        
        <style>
            .premium-table { width: 100%; border-collapse: collapse; margin-bottom: 30px; }
            .premium-table th { text-align: left; padding: 12px; background: rgba(255,255,255,0.05); color: #a0aec0; font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; }
            .premium-table td { padding: 12px; border-bottom: 1px solid rgba(255,255,255,0.05); font-size: 14px; color: #e2e8f0; }
            .premium-table tr.clickable-row { cursor: pointer; transition: background 0.2s; }
            .premium-table tr.clickable-row:hover { background: rgba(255,255,255,0.05); }
            .premium-table tr.sale-row { cursor: pointer; transition: background 0.2s; }
            .premium-table tr.sale-row:hover { background: rgba(255,255,255,0.05); }
            
            /* Responsive Grid */
            .clients-grid { display: grid; grid-template-columns: repeat(1, 1fr); gap: 16px; margin-bottom: 20px; }
            @media (min-width: 768px) { .clients-grid { grid-template-columns: repeat(2, 1fr); } }
            @media (min-width: 1024px) { .clients-grid { grid-template-columns: repeat(3, 1fr); } }
            @media (min-width: 1280px) { .clients-grid { grid-template-columns: repeat(4, 1fr); } }
            
            /* Responsive display classes */
            @media (min-width: 768px) { .mobile-only { display: none !important; } }
            @media (max-width: 767px) { 
                .desktop-only { display: none !important; } 
                .mobile-only { display: block !important; }
            }
            
            /* Obsidian Metric Cards */
            .data-card { background-color: #1E2230; border: 1px solid #2A2F3E; padding: 16px; border-radius: 12px; cursor: pointer; transition: transform 0.15s ease, background 0.2s; }
            .data-card:hover { background-color: #272a33; }
            .data-card:active { transform: scale(0.98); }
            .data-card-h3 { color: #e0e2ee; font-size: 16px; font-weight: 600; margin: 0; }
            .data-card-badge { background: #32343e; padding: 2px 8px; border-radius: 4px; font-size: 10px; font-weight: bold; color: #c1c7d3; }
            .data-card-amount { color: #ffb4ab; font-size: 13px; font-weight: bold; font-family: 'JetBrains Mono', monospace; text-align: right; }
            .data-card-amount.large { font-size: 16px; }
            .data-card-meta { font-size: 10px; color: #c1c7d3; text-transform: uppercase; margin-bottom: 2px; }
            .data-card-val { font-size: 14px; color: #e0e2ee; }
            .data-card-divider { border-top: 1px solid rgba(65, 71, 81, 0.3); margin-top: 12px; padding-top: 12px; }

            .invoice-card { background: #1c212d; border: 1px solid rgba(255,255,255,0.05); border-radius: 16px; padding: 20px; margin-bottom: 16px; transition: transform 0.15s; }
            .invoice-card:active { transform: scale(0.98); }
            
            /* Metrics Grid */
            .metrics-grid-2 { display: grid; grid-template-columns: repeat(2, 1fr); gap: 12px; padding-bottom: 8px; }
            .metrics-grid-2 .metric-box { background: #1E2230; border: 1px solid #2A2F3E; border-radius: 12px; padding: 16px; text-align: center; }
            .metrics-grid-2 .metric-box.danger-top { border-top: 2px solid #ef4444; }
            .metrics-grid-2 .title { font-size: 11px; color: #c1c7d3; text-transform: uppercase; font-weight: 700; margin-bottom: 4px; }
            .metrics-grid-2 .value { font-size: 24px; font-weight: 700; color: #e0e2ee; }
            
            .metrics-grid { display: grid; grid-template-columns: repeat(5, 1fr); gap: 15px; margin-bottom: 20px; }
            .metrics-grid .metric-box { background: rgba(255,255,255,0.03); padding: 15px; border-radius: 8px; border: 1px solid rgba(255,255,255,0.05); text-align: center; }
            .metrics-grid .title { font-size: 10px; color: #a0aec0; text-transform: uppercase; letter-spacing: 0.05em; margin-bottom: 5px; }
            .metrics-grid .value { font-size: 18px; font-weight: bold; color: #ffffff; }
            
            #searchClientInput:focus { border-color: #63b3ed; outline: none; background: rgba(255,255,255,0.05); }
            
            /* Clases ultra-compactas para el modal */
            .form-group { margin-bottom: 0.6rem !important; }
            .form-group label { display: block; color: #a0aec0; font-size: 0.8rem; margin-bottom: 0.2rem !important; }
            
            .form-control { width: 100%; padding: 5px 10px; border-radius: 6px; border: 1px solid rgba(255,255,255,0.1); background: rgba(255,255,255,0.05); color: #ffffff; box-sizing: border-box; font-size: 13px; }
            .form-control:focus { border-color: #63b3ed; outline: none; }
            
            /* Forzar fondo oscuro en las opciones del select */
            .form-control option { background: #1a202c; color: #ffffff; }

            /* --- ESTILOS DESKTOP ENCAPSULADOS (>= 768px) --- */
            @media (min-width: 768px) {
                #receivablesTopSticky {
                    min-height: 80px;
                    box-sizing: border-box;
                    width: 100%;
                    display: flex;
                    flex-wrap: nowrap;
                    align-items: center;
                    padding-bottom: 0.5rem !important; /* !important: neutraliza inline padding-bottom: 1rem de main */
                    border-bottom: none !important; /* !important: neutraliza inline border-bottom: 1px solid var(--border) de main en desktop */
                }

                #receivablesTopSticky > div:first-child {
                    display: flex;
                    flex: 1;
                    flex-wrap: nowrap !important; /* !important: neutraliza inline flex-wrap: wrap de main para mantener las 3 columnas en una sola fila */
                    align-items: center;
                    justify-content: space-between;
                    gap: 1rem;
                    width: 100%;
                }

                /* Hijo 1 (Izquierda): Botón Volver + Título */
                #receivablesTopSticky > div:first-child > div:nth-child(1) {
                    order: 1;
                    flex: 1;
                }

                #receivablesTopSticky > div:first-child > div:nth-child(1) h2 {
                    flex-shrink: 0;
                }

                /* Hijo 3 (Centro): Métricas en 750px */
                #receivablesTopSticky #receivables-metrics {
                    order: 2;
                    flex: 0 1 750px;
                    max-width: 750px;
                    width: 100%;
                }

                /* Hijo 2 (Derecha): Buscador */
                #receivablesTopSticky > div:first-child > div:nth-child(2) {
                    order: 3;
                    flex: 1 !important; /* !important: iguala flex-basis: 0% con la columna izquierda sobre el inline flex-grow: 1 de main */
                    min-width: 0 !important; /* !important: neutraliza inline min-width: 260px de main */
                    max-width: none !important; /* !important: neutraliza inline max-width: 400px de main para permitir alineación simétrica */
                    margin-left: 0 !important; /* !important: neutraliza inline margin-left: auto de main */
                    display: flex;
                    justify-content: flex-end;
                }

                #receivablesTopSticky #searchClientInput {
                    max-width: 250px;
                    padding: 8px 12px !important; /* !important: compacta el inline padding: 10px 12px de main dentro del cintillo */
                    font-size: 13px !important; /* !important: compacta el inline font-size: 14px de main dentro del cintillo */
                }

                /* Tarjetas de métricas compactas (75px) */
                #receivables-metrics .desktop-only {
                    width: 100%;
                }

                #receivables-metrics .metrics-grid {
                    display: flex !important; /* !important: reemplaza display: grid base de .metrics-grid por fila horizontal de 4 tarjetas */
                    justify-content: space-between;
                    gap: 10px;
                    width: 100%;
                    margin-bottom: 0;
                }

                #receivables-metrics .metric-box {
                    flex: 1;
                    height: 75px;
                    box-sizing: border-box;
                    padding: 10px 8px;
                    background: rgba(255,255,255,0.03);
                    border: 1px solid rgba(255,255,255,0.05);
                    border-radius: 8px;
                    display: flex;
                    flex-direction: column;
                    justify-content: center;
                    align-items: center;
                    overflow: hidden;
                }

                #receivables-metrics .metric-box .title {
                    font-size: 10px;
                    color: #a0aec0;
                    text-transform: uppercase;
                    letter-spacing: 0.05em;
                    margin-bottom: 4px;
                    white-space: nowrap;
                    text-overflow: ellipsis;
                    overflow: hidden;
                    max-width: 100%;
                }

                #receivables-metrics .metric-box .value {
                    font-size: 18px;
                    font-weight: bold;
                    color: #ffffff;
                }

                /* Neutralizar .card externa solo en la tarjeta que envuelve #receivables-content */
                .card:has(> #receivables-content),
                .card:has(> #receivables-content):hover {
                    background: transparent;
                    border: none;
                    box-shadow: none;
                    transform: none;
                }

                /* Contenedor y tabla centrada a 750px */
                #receivables-content .desktop-only {
                    display: flex;
                    justify-content: center;
                }

                .table-responsive-wrapper {
                    width: 100%;
                    max-width: 750px;
                    overflow-x: clip;
                    -webkit-overflow-scrolling: touch;
                    background-color: var(--surface);
                    border: 1px solid var(--border);
                    border-radius: 12px;
                    box-shadow: var(--shadow-md);
                    padding: 1rem;
                    box-sizing: border-box;
                }

                #clientsTable {
                    width: 100% !important; /* !important: garantiza ancho completo dentro de .table-responsive-wrapper */
                    max-width: 750px !important; /* !important: impone límite exacto de 750px sobre estilos base de tabla */
                    table-layout: fixed !important; /* !important: evita que textos largos desborden la tabla de 750px */
                }

                /* Anchos proporcionales para las 6 columnas */
                #clientsTable th:nth-child(1) { width: 26%; } /* Cliente */
                #clientsTable th:nth-child(2) { width: 13%; } /* Facturas */
                #clientsTable th:nth-child(3) { width: 14%; } /* Deuda ($) */
                #clientsTable th:nth-child(4) { width: 17%; } /* Deuda (Bs) */
                #clientsTable th:nth-child(5) { width: 15%; } /* F. Más Antigua */
                #clientsTable th:nth-child(6) { width: 15%; } /* Última Compra */

                #clientsTable th,
                #clientsTable td {
                    padding: 10px 4px !important; /* !important: sobreescribe padding: 12px base de .premium-table */
                    font-size: 0.75rem !important; /* !important: sobreescribe font-size: 14px base de .premium-table */
                    word-wrap: break-word;
                    overflow: hidden;
                    text-overflow: ellipsis;
                }

                #clientsTable th {
                    white-space: nowrap !important; /* !important: evita que títulos como "Facturas" se partan en dos líneas */
                    font-size: 0.7rem !important; /* !important: ajusta tamaño de cabecera por encima de la regla conjunta th, td */
                }

                #clientsTable td {
                    white-space: normal !important; /* !important: permite salto de línea en nombres largos de clientes */
                }

                #clientsTable th.sticky-th {
                    background-color: var(--surface) !important; /* !important: asegura fondo sólido sobre el background rgba de .premium-table th */
                    z-index: 10;
                }
            }
        </style>
    `;

    const metricsDiv = container.querySelector('#receivables-metrics');
    const contentDiv = container.querySelector('#receivables-content');

    const backBtn = container.querySelector('#backToDashboardBtn');
    if (backBtn) {
        backBtn.addEventListener('click', () => {
            if (window.lastViewBeforeReceivables === 'ventas') {
                window.lastViewBeforeReceivables = null;
                const navVentas = document.getElementById('navVentas');
                if (navVentas) {
                    navVentas.click();

                } else {
                    window.location.hash = '#dashboard';
                }
            } else {
                const navHome = document.getElementById('navHome');
                if (navHome) {
                    navHome.click();

                } else {
                    window.location.hash = '#dashboard';
                }
            }
        });
    }

    try {
        let q = query(collection(db, "businesses", businessId, "sales"), where("status", "in", ["credito", "abono"]));


        const snap = await getDocs(q);
        const sales = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));

        // Calcular métricas
        const todayStr = new Date().toLocaleDateString('sv-SE'); // YYYY-MM-DD
        const today = new Date();
        const dayOfWeek = today.getDay();
        const diff = today.getDate() - dayOfWeek + (dayOfWeek === 0 ? -6 : 1); // Lunes
        const startOfWeek = new Date(today.setDate(diff));
        startOfWeek.setHours(0,0,0,0);

        let totalDebtUSD = 0;
        let totalDebtBs = 0;
        let debtToday = 0;
        let debtWeek = 0;
        const debtorsSet = new Set();

        // Agrupar por cliente
        const clientsMap = {};
        sales.forEach(sale => {
            const debt = sale.remainingUSD || 0;
            if (debt > 0) {
                debtorsSet.add(sale.clientId);
                totalDebtUSD += debt;
                totalDebtBs += debt * currentBcvRate; // Usar tasa del día
                
                if (sale.date === todayStr) {
                    debtToday += debt;
                }
                
                const saleDate = new Date(sale.date);
                if (saleDate >= startOfWeek) {
                    debtWeek += debt;
                }

                const clientId = sale.clientId;
                if (!clientsMap[clientId]) {
                    clientsMap[clientId] = {
                        clientId: clientId,
                        clientName: sale.clientName,
                        invoiceCount: 0,
                        totalDebt: 0,
                        totalDebtBs: 0,
                        oldestDate: sale.date,
                        newestDate: sale.date,
                        sales: []
                    };
                }
                clientsMap[clientId].invoiceCount++;
                clientsMap[clientId].totalDebt += debt;
                clientsMap[clientId].totalDebtBs += debt * currentBcvRate; // Usar tasa del día
                
                if (sale.date < clientsMap[clientId].oldestDate) {
                    clientsMap[clientId].oldestDate = sale.date;
                }
                if (sale.date > clientsMap[clientId].newestDate) {
                    clientsMap[clientId].newestDate = sale.date;
                }
                
                clientsMap[clientId].sales.push(sale);
            }
        });

        const clientsArray = Object.values(clientsMap);
        
        // Ordenar alfabéticamente por nombre del cliente (A a la Z)
        clientsArray.sort((a, b) => a.clientName.localeCompare(b.clientName));

        // Función para renderizar métricas globales
        function renderGlobalMetrics() {
            const metricsDiv = container.querySelector('#receivables-metrics');
            if (!metricsDiv) return;
            metricsDiv.innerHTML = `
                <div class="desktop-only">
                    <div class="metrics-grid" style="grid-template-columns: repeat(4, 1fr);">
                        <div class="metric-box">
                            <div class="title">Total Deuda ($)</div>
                            <div class="value" style="color: #ffffff;">$ ${fmt(totalDebtUSD)}</div>
                        </div>
                        <div class="metric-box">
                            <div class="title">Total Deuda (Bs)</div>
                            <div class="value" style="color: #ffffff;">Bs. ${fmt(totalDebtBs)}</div>
                        </div>
                        <div class="metric-box">
                            <div class="title">Deuda Nueva (Hoy)</div>
                            <div class="value">$ ${fmt(debtToday)}</div>
                        </div>
                        <div class="metric-box">
                            <div class="title">Deuda Nueva (Esta Sem.)</div>
                            <div class="value">$ ${fmt(debtWeek)}</div>
                        </div>
                    </div>
                </div>
                <div class="mobile-only">
                    <div class="metrics-grid-2">
                        <div class="metric-box">
                            <div class="title">Clientes con Deuda</div>
                            <div class="value">${clientsArray.length}</div>
                        </div>
                        <div class="metric-box danger-top">
                            <div class="title">Total Deuda ($)</div>
                            <div class="value" style="color: #ffffff;">$ ${fmt(totalDebtUSD)}</div>
                        </div>
                    </div>
                </div>
            `;
        }

        renderGlobalMetrics();

        if (clientsArray.length === 0) {
            contentDiv.innerHTML = `
                <div style="text-align: center; padding: 40px; color: #718096;">
                    <div style="font-size: 40px; margin-bottom: 10px;">🎉</div>
                    <p>No hay cuentas por cobrar pendientes.</p>
                </div>
            `;
            return;
        }

        contentDiv.innerHTML = `
            <div class="desktop-only">
                <div class="table-responsive-wrapper">
                    <table class="premium-table" id="clientsTable" style="margin-bottom:0;">
                        <thead>
                            <tr>
                                <th class="sticky-th" style="position: sticky; background: var(--surface); z-index: 10; border-bottom: 2px solid var(--border); border-top-left-radius: 12px;">Cliente</th>
                                <th class="sticky-th" style="text-align: center; position: sticky; background: var(--surface); z-index: 10; border-bottom: 2px solid var(--border);">Facturas</th>
                                <th class="sticky-th" style="text-align: right; position: sticky; background: var(--surface); z-index: 10; border-bottom: 2px solid var(--border);">Deuda ($)</th>
                                <th class="sticky-th" style="text-align: right; position: sticky; background: var(--surface); z-index: 10; border-bottom: 2px solid var(--border);">Deuda (Bs)</th>
                                <th class="sticky-th" style="text-align: center; position: sticky; background: var(--surface); z-index: 10; border-bottom: 2px solid var(--border);">F. Más Antigua</th>
                                <th class="sticky-th" style="text-align: center; position: sticky; background: var(--surface); z-index: 10; border-bottom: 2px solid var(--border); border-top-right-radius: 12px;">Última Compra</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${clientsArray.map(client => `
                                <tr class="clickable-row desktop-row" data-client-id="${client.clientId}">
                                    <td style="font-weight: 500; color: #ffffff;">${client.clientName}</td>
                                    <td style="text-align: center; color: #ffffff;">${client.invoiceCount}</td>
                                    <td style="text-align: right; font-weight: bold; color: #ffffff;">$ ${fmt(client.totalDebt)}</td>
                                    <td style="text-align: right; font-weight: bold; color: #ffffff;">Bs. ${fmt(client.totalDebtBs)}</td>
                                    <td style="text-align: center; color: #ffffff;">${formatDateToDDMMYYYY(client.oldestDate)}</td>
                                    <td style="text-align: center; color: #ffffff;">${formatDateToDDMMYYYY(client.newestDate)}</td>
                                </tr>
                            `).join('')}
                        </tbody>
                    </table>
                </div>
            </div>
            
            <div class="mobile-only">
                <div style="display: flex; justify-content: space-between; align-items: center; padding: 0 4px 12px 4px;">
                    <span style="font-size: 11px; font-weight: 700; color: #8b919d; text-transform: uppercase; letter-spacing: 0.05em;">Lista de Clientes</span>
                    <span style="font-size: 11px; font-weight: 700; color: #a4c9ff;">Ver todos</span>
                </div>
                <div class="clients-grid">
                    ${clientsArray.map(client => `
                        <div class="data-card clickable-row mobile-row" data-client-id="${client.clientId}">
                            <div style="display: flex; justify-content: space-between; align-items: flex-start;">
                                <div>
                                    <h3 class="data-card-h3">${client.clientName}</h3>
                                    <div style="margin-top: 4px;">
                                        <span class="data-card-badge">${client.invoiceCount} FACTURA${client.invoiceCount > 1 ? 'S' : ''}</span>
                                    </div>
                                </div>
                                <div style="text-align: right;">
                                    <div class="data-card-amount large" style="color: #ffffff;">$ ${fmt(client.totalDebt)}</div>
                                    <div class="data-card-amount large" style="color: #ffffff; opacity: 0.8; margin-top: 4px;">Bs. ${fmt(client.totalDebtBs)}</div>
                                </div>
                            </div>
                            <div class="data-card-divider" style="display: grid; grid-template-columns: 1fr 1fr; gap: 16px;">
                                <div>
                                    <span class="data-card-meta block">F. Más Antigua</span>
                                    <span class="data-card-val font-mono-data">${formatDateToDDMMYYYY(client.oldestDate)}</span>
                                </div>
                                <div style="text-align: right;">
                                    <span class="data-card-meta block">Última Compra</span>
                                    <span class="data-card-val font-mono-data">${formatDateToDDMMYYYY(client.newestDate)}</span>
                                </div>
                            </div>
                        </div>
                    `).join('')}
                </div>
            </div>
        `;
        
        // Init ResizeObserver for sticky header
        const topSticky = container.querySelector('#receivablesTopSticky');
        if (topSticky) {
            const updateSticky = () => {
                const h = topSticky.offsetHeight - 12; // Ajuste para que no quede un hueco
                container.querySelectorAll('.sticky-th').forEach(th => {
                    th.style.top = h + 'px';
                    th.style.position = 'sticky';
                    th.style.zIndex = '20'; // Asegurar que esté por encima de las filas
                });
            };
            const ro = new ResizeObserver(updateSticky);
            ro.observe(topSticky);
            setTimeout(updateSticky, 50);
        }

        // Lógica del Buscador
        const searchInput = container.querySelector('#searchClientInput');
        searchInput.addEventListener('input', (e) => {
            const term = e.target.value.toLowerCase();
            const rows = contentDiv.querySelectorAll('.clickable-row');
            rows.forEach(row => {
                let clientName = "";
                if (row.classList.contains('desktop-row')) {
                    clientName = row.querySelector('td').textContent.toLowerCase();
                } else if (row.classList.contains('mobile-row')) {
                    clientName = row.querySelector('.data-card-h3').textContent.toLowerCase();
                }
                
                if (clientName.includes(term)) {
                    row.style.display = '';
                } else {
                    row.style.display = 'none';
                }
            });
        });

        // Add event listeners for rows
        contentDiv.querySelectorAll('.clickable-row').forEach(row => {
            row.addEventListener('click', () => {
                const clientId = row.dataset.clientId;
                renderClientReceivables(clientsMap[clientId], container, () => {
                    renderReceivables(container);
                });
            });
        });

    } catch (e) {
        console.error("Error loading receivables:", e);
        contentDiv.innerHTML = `<p style="color: #e53e3e; text-align: center; padding: 20px;">Error al cargar los datos.</p>`;
    }
}

function renderClientReceivables(clientData, container, backToMainCallback) {
    const currentBcvRate = parseFloat(localStorage.getItem('bcvRate')) || 1;

    // Ordenar de la fecha más antigua a la más reciente
    clientData.sales.sort((a, b) => new Date(a.date) - new Date(b.date));

    container.innerHTML = `
        <div id="receivablesTopSticky" style="position: sticky; top: -0.75rem; background: var(--background); z-index: 50; margin-top: -0.75rem; padding-top: 0.75rem; padding-bottom: 1rem; border-bottom: 1px solid var(--border);">
            <div style="display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 1rem;">
                <div style="display: flex; align-items: center; gap: 0.5rem;">
                    <button class="btn btn-outline" id="backToReceivablesBtn" style="white-space: nowrap; display: inline-flex; align-items: center; gap: 4px; width: auto; padding: 0 12px; height: 34px; font-size: 0.85rem; flex-shrink: 0;">&larr; Volver</button>
                    <h2 style="color: var(--primary); font-size: 1.25rem; font-weight: 800; margin-bottom: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 220px;">📋 ${clientData.clientName}</h2>
                </div>
                
                <div style="width: 100%; display: flex; justify-content: flex-end; flex-grow: 1; max-width: 400px;">
                    <button class="btn btn-primary" id="massPayBtn" style="width: 100%; padding: 0 16px; height: 42px; font-weight: 700; font-size: 0.9rem; white-space: nowrap; border-radius: 12px; display: inline-flex; align-items: center; justify-content: center;">💰 Cargar Pago Global</button>
                </div>

                <div id="receivables-metrics" style="width: 100%;">
                    <div class="metrics-grid" style="display: flex; gap: 10px; width: 100%;">
                        <div class="metric-box desktop-only" style="flex: 1;">
                            <div class="title">Facturas Pendientes</div>
                            <div class="value">${clientData.invoiceCount}</div>
                        </div>
                        <div class="metric-box" style="flex: 1;">
                            <div class="title">Total Pendiente ($)</div>
                            <div class="value" style="color: #ffffff;">$ ${fmt(clientData.totalDebt)}</div>
                        </div>
                        <div class="metric-box" style="flex: 1;">
                            <div class="title">Total Pendiente (Bs)</div>
                            <div class="value" style="color: #ffffff;">Bs. ${fmt(clientData.totalDebt * currentBcvRate)}</div>
                        </div>
                    </div>
                </div>
            </div>
        </div>

        <div class="desktop-only">
            <div class="table-responsive-wrapper">
                <div id="receivables-content">
                    <table class="premium-table" style="margin-bottom: 0; width: 100%;">
                        <thead>
                            <tr>
                                <th class="sticky-th" style="position: sticky; background: var(--surface); z-index: 10; border-bottom: 2px solid var(--border); border-top-left-radius: 12px; width: 17%;">Correlativo</th>
                                <th class="sticky-th" style="position: sticky; background: var(--surface); z-index: 10; border-bottom: 2px solid var(--border); width: 15%;">Fecha</th>
                                <th class="sticky-th" style="text-align: center; position: sticky; background: var(--surface); z-index: 10; border-bottom: 2px solid var(--border); width: 18%;">Monto ($)</th>
                                <th class="sticky-th" style="text-align: center; position: sticky; background: var(--surface); z-index: 10; border-bottom: 2px solid var(--border); width: 22%;">Monto (Bs)</th>
                                <th class="sticky-th" style="text-align: center; position: sticky; background: var(--surface); z-index: 10; border-bottom: 2px solid var(--border); width: 10%;">Estado</th>
                                <th class="sticky-th" style="text-align: center; position: sticky; background: var(--surface); z-index: 10; border-bottom: 2px solid var(--border); border-top-right-radius: 12px; width: 18%;">Acción</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${clientData.sales.map(sale => `
                                <tr class="sale-row desktop-sale-row" data-sale-id="${sale.id}">
                                    <td style="font-family: monospace; font-weight: bold; color: #63b3ed;">${sale.correlative || sale.id.slice(-6).toUpperCase()}</td>
                                    <td style="color: #e2e8f0;">${formatDateToDDMMYYYY(sale.date)}</td>
                                    <td style="text-align: center; font-weight: bold; color: #e2e8f0;">$ ${fmt(sale.remainingUSD || 0)}</td>
                                    <td style="text-align: center; color: #a0aec0;">Bs. ${fmt(sale.remainingUSD * currentBcvRate)}</td>
                                    <td style="text-align: center;">
                                        <span style="color: ${sale.status === 'credito' ? '#ef4444' : '#f59e0b'}; font-weight: bold; text-transform: uppercase; font-size: 0.85rem;">${sale.status}</span>
                                    </td>
                                    <td style="text-align: center;">
                                        <div style="display: flex; gap: 0.5rem; justify-content: center;">
                                            <button class="btn btn-outline print-invoice-btn" data-sale-id="${sale.id}" style="width: 55px; height: 30px; padding: 0; display: inline-flex; align-items: center; justify-content: center;" title="Ver Factura">📄</button>
                                            <button class="btn btn-outline pay-btn" data-sale-id="${sale.id}" style="width: 55px; height: 30px; padding: 0; display: inline-flex; align-items: center; justify-content: center; color: var(--text-main);" title="Cargar Pago">💲</button>
                                        </div>
                                    </td>
                                </tr>
                            `).join('')}
                        </tbody>
                    </table>
                </div>
            </div>
        </div>

        <div class="mobile-only" style="padding: 0 4px; overflow: visible; border-radius: 12px; margin-top: 1rem;">
            <div id="receivables-content-mobile">
                <div style="display: flex; align-items: center; justify-content: space-between; padding-bottom: 12px;">
                    <span style="font-size: 11px; font-weight: 700; color: #8b919d; text-transform: uppercase; letter-spacing: 0.05em;">Facturas Pendientes</span>
                    <span style="font-size: 11px; font-weight: 700; color: #4a90e2;">Ver todas</span>
                </div>
                
                <div class="clients-grid">
                    ${clientData.sales.map(sale => `
                        <article class="invoice-card sale-row mobile-sale-row" data-sale-id="${sale.id}">
                            <div style="display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 16px;">
                                <div>
                                    <h3 style="color: #4a90e2; font-weight: 700; font-size: 18px; margin: 0;">${sale.correlative || sale.id.slice(-6).toUpperCase()}</h3>
                                    <p style="font-size: 12px; color: #8b919d; font-weight: 500; margin: 4px 0 0 0;">Fecha: ${formatDateToDDMMYYYY(sale.date)}</p>
                                </div>
                                <div style="display: flex; gap: 8px; align-items: center;">
                                    <span style="background: ${sale.status === 'credito' ? 'rgba(248, 113, 113, 0.1)' : 'rgba(251, 191, 36, 0.1)'}; color: ${sale.status === 'credito' ? '#f87171' : '#fbbf24'}; font-size: 10px; font-weight: 900; padding: 4px 8px; border-radius: 4px; border: 1px solid ${sale.status === 'credito' ? 'rgba(248, 113, 113, 0.2)' : 'rgba(251, 191, 36, 0.2)'}; text-transform: uppercase;">
                                        ${sale.status}
                                    </span>
                                    <button class="print-invoice-btn" data-sale-id="${sale.id}" title="Ver Factura" style="background: none; border: none; cursor: pointer; padding: 0; color: #a4c9ff; display: flex; align-items: center;">
                                        <span class="material-symbols-outlined" style="font-size: 20px;">description</span>
                                    </button>
                                    <button class="pay-btn" data-sale-id="${sale.id}" title="Cargar Pago" style="background: none; border: none; cursor: pointer; padding: 0; display: flex; align-items: center; font-size: 18px; margin-left: 4px; transition: transform 0.1s;" onmousedown="this.style.transform='scale(0.9)'" onmouseup="this.style.transform='scale(1)'" onmouseleave="this.style.transform='scale(1)'">
                                        💲
                                    </button>
                                </div>
                            </div>
                            
                            <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 16px; padding: 12px 0 0 0; border-top: 1px solid rgba(255,255,255,0.05); margin-bottom: 4px;">
                                <div style="display: flex; flex-direction: column;">
                                    <span style="font-size: 10px; color: #8b919d; font-weight: 700; text-transform: uppercase; margin-bottom: 4px;">Monto ($)</span>
                                    <span style="color: #ffffff; font-weight: 800; font-size: 18px;">$ ${fmt(sale.remainingUSD || 0)}</span>
                                </div>
                                <div style="display: flex; flex-direction: column; align-items: flex-end;">
                                    <span style="font-size: 10px; color: #8b919d; font-weight: 700; text-transform: uppercase; margin-bottom: 4px;">Monto (BS)</span>
                                    <span style="color: #ffffff; opacity: 0.8; font-weight: 800; font-size: 18px;">Bs. ${fmt(sale.remainingUSD * currentBcvRate)}</span>
                                </div>
                            </div>
                        </article>
                    `).join('')}
                </div>
            </div>
        </div>
        
        <style>
            .premium-table { width: 100%; border-collapse: collapse; margin-bottom: 30px; }
            .premium-table th { text-align: left; padding: 12px; background: rgba(255,255,255,0.05); color: #a0aec0; font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; }
            .premium-table td { padding: 12px; border-bottom: 1px solid rgba(255,255,255,0.05); font-size: 14px; color: #e2e8f0; }
            .premium-table tr.clickable-row { cursor: pointer; transition: background 0.2s; }
            .premium-table tr.clickable-row:hover { background: rgba(255,255,255,0.05); }
            .premium-table tr.sale-row { cursor: pointer; transition: background 0.2s; }
            .premium-table tr.sale-row:hover { background: rgba(255,255,255,0.05); }
            .btn-sm { padding: 5px 10px; font-size: 12px; border-radius: 4px; }
            .badge { padding: 3px 6px; border-radius: 4px; font-size: 11px; font-weight: bold; text-transform: uppercase; }
            .badge-warning { background: #fef3c7; color: #d97706; }
            .badge-danger { background: #fee2e2; color: #ef4444; }
            
            /* Responsive display classes */
            @media (min-width: 768px) { .mobile-only { display: none !important; } }
            @media (max-width: 767px) { 
                .desktop-only { display: none !important; }
                .mobile-only { display: block !important; }
            }
            
            /* Responsive Grid */
            .clients-grid { display: grid; grid-template-columns: repeat(1, 1fr); gap: 16px; margin-bottom: 20px; }
            @media (min-width: 768px) { .clients-grid { grid-template-columns: repeat(2, 1fr); } }
            @media (min-width: 1024px) { .clients-grid { grid-template-columns: repeat(3, 1fr); } }
            @media (min-width: 1280px) { .clients-grid { grid-template-columns: repeat(4, 1fr); } }
            
            /* Obsidian Metric Cards */
            .data-card { background-color: #1E2230; border: 1px solid #2A2F3E; padding: 16px; border-radius: 12px; cursor: pointer; transition: transform 0.15s ease, background 0.2s; }
            .data-card:hover { background-color: #272a33; }
            .data-card:active { transform: scale(0.98); }
            .data-card-h3 { color: #e0e2ee; font-size: 16px; font-weight: 600; margin: 0; }
            .data-card-badge { background: #32343e; padding: 2px 8px; border-radius: 4px; font-size: 10px; font-weight: bold; color: #c1c7d3; }
            .data-card-amount { color: #ffb4ab; font-size: 13px; font-weight: bold; font-family: 'JetBrains Mono', monospace; text-align: right; }
            .data-card-amount.large { font-size: 16px; }
            .data-card-meta { font-size: 10px; color: #c1c7d3; text-transform: uppercase; margin-bottom: 2px; }
            .data-card-val { font-size: 14px; color: #e0e2ee; }
            .data-card-divider { border-top: 1px solid rgba(65, 71, 81, 0.3); margin-top: 12px; padding-top: 12px; }

            .invoice-card { background: #1c212d; border: 1px solid rgba(255,255,255,0.05); border-radius: 16px; padding: 20px; margin-bottom: 16px; transition: transform 0.15s; }
            .invoice-card:active { transform: scale(0.98); }
            
            .metrics-grid { display: grid; grid-template-columns: repeat(5, 1fr); gap: 15px; margin-bottom: 20px; }
            .metric-box { background: rgba(255,255,255,0.03); padding: 15px; border-radius: 8px; border: 1px solid rgba(255,255,255,0.05); text-align: center; }
            .metric-box .title { font-size: 10px; color: #a0aec0; text-transform: uppercase; letter-spacing: 0.05em; margin-bottom: 5px; }
            .metric-box .value { font-size: 18px; font-weight: bold; color: #ffffff; }
            
            #searchClientInput:focus, #searchInvoiceInput:focus { border-color: #63b3ed; outline: none; background: rgba(255,255,255,0.05); }
            
            /* Clases ultra-compactas para el modal */
            .form-group { margin-bottom: 0.6rem !important; }
            .form-group label { display: block; color: #a0aec0; font-size: 0.8rem; margin-bottom: 0.2rem !important; }
            
            .form-control { width: 100%; padding: 5px 10px; border-radius: 6px; border: 1px solid rgba(255,255,255,0.1); background: rgba(255,255,255,0.05); color: #ffffff; box-sizing: border-box; font-size: 13px; }
            .form-control:focus { border-color: #63b3ed; outline: none; }
            
            /* Forzar fondo oscuro en las opciones del select */
            .form-control option { background: #1a202c; color: #ffffff; }

            /* --- ESTILOS DESKTOP ENCAPSULADOS (>= 768px) --- */
            @media (min-width: 768px) {
                #receivablesTopSticky {
                    min-height: 80px;
                    box-sizing: border-box;
                    width: 100%;
                    display: flex;
                    flex-wrap: nowrap;
                    align-items: center;
                    padding-bottom: 0.5rem !important; /* !important: neutraliza inline padding-bottom: 1rem de main */
                    border-bottom: none !important; /* !important: neutraliza inline border-bottom: 1px solid var(--border) de main en desktop */
                }

                #receivablesTopSticky > div:first-child {
                    display: flex;
                    flex: 1;
                    flex-wrap: nowrap !important; /* !important: neutraliza inline flex-wrap: wrap de main para mantener las 3 columnas en una sola fila */
                    align-items: center;
                    justify-content: space-between;
                    gap: 1rem;
                    width: 100%;
                }

                /* Hijo 1 (Izquierda): Botón Volver + Nombre cliente */
                #receivablesTopSticky > div:first-child > div:nth-child(1) {
                    order: 1;
                    flex: 1;
                }

                #receivablesTopSticky > div:first-child > div:nth-child(1) h2 {
                    max-width: 250px !important; /* !important: amplía inline max-width: 220px de main en escritorio */
                }

                /* Hijo 3 (Centro): Métricas en 750px */
                #receivablesTopSticky #receivables-metrics {
                    order: 2;
                    flex: 0 1 750px;
                    max-width: 750px;
                    width: 100%;
                }

                #receivablesTopSticky #receivables-metrics .metrics-grid {
                    margin-bottom: 0;
                }

                #receivablesTopSticky #receivables-metrics .metric-box {
                    height: 75px;
                    box-sizing: border-box;
                    padding: 10px 8px;
                    display: flex;
                    flex-direction: column;
                    justify-content: center;
                    align-items: center;
                    overflow: hidden;
                }

                #receivablesTopSticky #receivables-metrics .metric-box .title {
                    margin-bottom: 4px;
                }

                /* Hijo 2 (Derecha): Botón Cargar Pago Global */
                #receivablesTopSticky > div:first-child > div:nth-child(2) {
                    order: 3;
                    flex: 1 !important; /* !important: iguala flex-basis: 0% con la columna izquierda sobre el inline flex-grow: 1 de main */
                    width: auto !important; /* !important: neutraliza inline width: 100% de main */
                    max-width: none !important; /* !important: neutraliza inline max-width: 400px de main para permitir alineación simétrica */
                    flex-shrink: 0;
                }

                #massPayBtn {
                    width: 220px !important; /* !important: fija ancho de 220px sobre inline width: 100% de main */
                    padding: 0 !important; /* !important: neutraliza inline padding: 0 16px de main */
                }

                /* Tabla de detalle limitada a 750px */
                .desktop-only:has(> .table-responsive-wrapper) {
                    display: flex;
                    justify-content: center;
                    margin-top: 1rem;
                }

                .table-responsive-wrapper {
                    width: 100%;
                    max-width: 750px;
                    overflow-x: clip;
                    background-color: var(--surface);
                    border: 1px solid var(--border);
                    border-radius: 12px;
                    box-shadow: var(--shadow-md);
                    padding: 1rem;
                    box-sizing: border-box;
                }

                .table-responsive-wrapper table {
                    width: 100% !important; /* !important: garantiza ancho completo dentro de .table-responsive-wrapper */
                    table-layout: fixed !important; /* !important: evita que el contenido expanda la tabla más allá de 750px */
                }

                .table-responsive-wrapper table th,
                .table-responsive-wrapper table td {
                    padding: 10px 4px !important; /* !important: sobreescribe padding: 12px base de .premium-table */
                    font-size: 0.75rem !important; /* !important: sobreescribe font-size: 14px base de .premium-table */
                    word-wrap: break-word;
                    overflow: hidden;
                    text-overflow: ellipsis;
                }

                .table-responsive-wrapper table th {
                    white-space: nowrap !important; /* !important: evita salto de línea en los encabezados */
                    font-size: 0.7rem !important; /* !important: ajusta tamaño de cabecera por encima de la regla conjunta th, td */
                }

                .table-responsive-wrapper table th.sticky-th {
                    background-color: var(--surface) !important; /* !important: asegura fondo sólido sobre el background rgba de .premium-table th */
                    z-index: 10;
                }
            }
        </style>
    `;

    // Event listeners
    container.querySelector('#backToReceivablesBtn').addEventListener('click', () => {
        backToMainCallback();
    });
    
    // (Removed searchInvoiceInput listener)

    // Update sticky headers for detail view
    setTimeout(() => {
        const topSticky = container.querySelector('#receivablesTopSticky');
        if (topSticky) {
            const h = topSticky.offsetHeight - 12;
            container.querySelectorAll('.sticky-th').forEach(th => {
                th.style.top = h + 'px';
                th.style.position = 'sticky';
                th.style.zIndex = '20';
            });
        }
    }, 50);

    // Add listeners for sale rows (click to view detail)
    container.querySelectorAll('.sale-row').forEach(row => {
        row.addEventListener('click', (e) => {
            if (e.target.closest('.pay-btn') || e.target.closest('.print-invoice-btn')) return; // Ignore if button clicked
            const saleId = row.dataset.saleId;
            const sale = clientData.sales.find(s => s.id === saleId);
            showSaleDetail(sale); // Call local function
        });
    });

    container.querySelectorAll('.pay-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const saleId = btn.dataset.saleId;
            const sale = clientData.sales.find(s => s.id === saleId);
            e.stopPropagation(); // Stop row click event
            
            showPaymentModal(sale, () => {
                // Callback para refrescar la vista después de pagar
                renderClientReceivables(clientData, container, backToMainCallback);
            });
        });
    });

    container.querySelector('#massPayBtn').addEventListener('click', () => {
        showCustomAlert("Información", "Cargar pago global para " + clientData.clientName, () => {
            showMassPaymentModal(clientData, () => {
                // Callback para refrescar la vista después de pagar
                renderClientReceivables(clientData, container, backToMainCallback);
            });
        });
    });

    container.querySelectorAll('.print-invoice-btn').forEach(btn => {
        btn.addEventListener('click', async (e) => {
            e.stopPropagation(); // Stop row click event
            const btnEl = e.target.closest('.print-invoice-btn');
            btnEl.disabled = true;
            btnEl.style.opacity = '0.5';
            
            const saleId = btnEl.dataset.saleId;
            const sale = clientData.sales.find(s => s.id === saleId);
            
            const businessId = localStorage.getItem('businessId');
            let salePayments = [];
            try {
                const q = query(collection(db, "businesses", businessId, "payments"), where("saleId", "==", sale.id));
                const paySnap = await getDocs(q);
                salePayments = paySnap.docs.map(doc => doc.data());
                
                await generateDocumentView(sale, salePayments);
            } catch (err) {
                console.error("Error al generar PDF de factura:", err);
            } finally {
                btnEl.disabled = false;
                btnEl.style.opacity = '1';
            }
        });
    });
}

export function showPaymentModal(sale, onComplete, paymentData = null) {
    const currentBcvRate = parseFloat(localStorage.getItem('bcvRate')) || 1;
    
    // Si estamos editando, el "monto pendiente real" incluye el monto del pago que estamos a punto de modificar
    let previousPaymentUSD = 0;
    let activeModalBcvRate = currentBcvRate;
    if (paymentData) {
        const isBs = paymentData.currency === 'BS' || paymentData.currency === 'Bs';
        activeModalBcvRate = paymentData.bcvRate || currentBcvRate;
        previousPaymentUSD = isBs ? paymentData.amount / activeModalBcvRate : paymentData.amount;
    }
    
    const trueRemainingUSD = (sale.remainingUSD || 0) + previousPaymentUSD;
    const remainingUSD = trueRemainingUSD;
    const remainingBs = remainingUSD * activeModalBcvRate;
    const todayStr = paymentData ? paymentData.date : new Date().toLocaleDateString('sv-SE'); // YYYY-MM-DD
    
    const businessId = localStorage.getItem('businessId');
    
    // Aplicar la misma lógica que el panel lateral (Dashboard)
    const userEmail = localStorage.getItem('userEmail');
    const cachedName = userEmail ? localStorage.getItem(`userName_${userEmail}`) : null;
    
    // Buscar en cascada: 1. Nombre en cache con email, 2. employeeName, 3. userName, 4. Por defecto
    const loggedInUser = cachedName || localStorage.getItem('employeeName') || localStorage.getItem('userName') || 'Usuario';
    const currentStore = localStorage.getItem('storeName') || 'Sede Principal';
    const storeId = localStorage.getItem('storeId') || 'general';

    const modal = document.createElement('div');
    modal.style = "position: fixed; inset: 0; background: rgba(0,0,0,0.7); backdrop-filter: blur(4px); z-index: 2000; display: flex; align-items: center; justify-content: center; padding: 1rem;";
    
    modal.innerHTML = `
        <div style="background: #1a202c; border-radius: 12px; width: 100%; max-width: 380px; padding: 1.5rem; position: relative; border: 1px solid rgba(255,255,255,0.1);">
            <button id="closePayModalBtn" style="position: absolute; top: 1rem; right: 1rem; background: none; border: none; font-size: 1.5rem; cursor: pointer; color: #a0aec0;">×</button>
            
            <!-- Encabezado con alineación baseline para uniformidad -->
            <div style="display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 0.75rem;">
                <div>
                    <h3 style="color: #ffffff; margin: 0; font-size: 1.3rem;">${paymentData ? 'Editar Pago' : 'Cargar Pago'}</h3>
                    <div style="color: #63b3ed; font-family: monospace; font-weight: bold; font-size: 1rem; margin-top: 0.1rem;">#${sale.correlative || sale.id.slice(-6).toUpperCase()}</div>
                </div>
                <div style="text-align: right; font-size: 0.75rem; color: #a0aec0;">
                    <div>Atendido por: <strong>${loggedInUser}</strong></div>
                    <div>Tienda: <strong>${currentStore}</strong></div>
                </div>
            </div>
            
            <!-- Monto Pendiente más compacto -->
            <div style="margin-bottom: 0.75rem; background: rgba(255,255,255,0.02); padding: 6px 10px; border-radius: 6px;">
                <label style="color: #a0aec0; font-size: 0.75rem; display: block; margin-bottom: 0.1rem;">Monto Pendiente</label>
                <div style="color: #ffffff; font-size: 1.1rem; font-weight: bold;">$ ${fmt(remainingUSD)} <span style="font-size: 0.85rem; color: #a0aec0;">/ Bs. ${fmt(remainingBs)}</span></div>
            </div>

            <div class="form-group">
                <label for="payDate">Fecha de Pago</label>
                <input type="date" id="payDate" class="form-control">
            </div>

            <div class="form-group">
                <label for="payMethod">Método de Pago</label>
                <select id="payMethod" class="form-control">
                    <option value="BS_EFECTIVO">Bs. Efectivo</option>
                    <option value="BS_PAGO_MOVIL">Pago Móvil</option>
                    <option value="BS_PUNTO">Punto de Venta</option>
                    <option value="BS_BIO_PAGO">BioPago</option>
                    <option value="BS_TRANSFERENCIA">Transferencia</option>
                    <option value="USD_EFECTIVO">Dólares en Efectivo</option>
                    <option value="USD_BINANCE">Binance</option>
                    <option value="USD_PAYPAL">Paypal</option>
                    <option value="USD_ZELLE">Zelle</option>
                    <option value="USD_BILLETERA">Billetera</option>
                </select>
            </div>

            <div id="amountsWrapper" style="display: flex; flex-direction: column;">
                <div id="payAmountContainerUSD" class="form-group">
                    <label for="payAmountUSD" id="labelAmountUSD">Monto a Pagar ($)</label>
                    <input type="text" id="payAmountUSD" class="form-control" style="background: rgba(255,255,255,0.05);">
                </div>

                <div id="payAmountContainerBS" class="form-group">
                    <label for="payAmountBS" id="labelAmountBS">Monto a Pagar (Bs)</label>
                    <input type="text" id="payAmountBS" class="form-control" style="background: rgba(255,255,255,0.05);">
                </div>

                <div id="overpaymentContainer" class="form-group" style="display: none; margin-top: 10px;">
                    <label for="payVuelto" style="color: #ef4444;"><i class="fas fa-exclamation-circle"></i> Vuelto (No Editable)</label>
                    <input type="text" id="payVuelto" class="form-control" disabled style="background: rgba(239, 68, 68, 0.1); color: #fff; font-weight: bold; border: 1px solid rgba(239, 68, 68, 0.3);">
                    <button id="saveWalletBtn" class="btn btn-primary" style="width: 100%; padding: 8px; font-weight: bold; font-size: 13px; margin-top: 8px; background: rgba(34, 197, 94, 0.2); color: #4ade80; border: 1px solid rgba(34, 197, 94, 0.3);">💰 Guardar en Billetera</button>
                </div>
            </div>

            <div class="form-group" style="margin-bottom: 1.2rem !important;">
                <label for="payReference" id="payReferenceLabel">Referencia / Notas</label>
                <input type="text" id="payReference" class="form-control" placeholder="Opcional">
            </div>

            ${!paymentData ? `<button id="applyDiscountBtn" class="btn btn-outline" style="width: 100%; padding: 8px; font-weight: bold; font-size: 13px; margin-bottom: 10px; color: #f59e0b; border-color: rgba(245, 158, 11, 0.5);">🎁 Aplicar Descuento Pronto Pago (15%)</button>` : ''}

            <button id="confirmPayBtn" class="btn btn-primary" style="width: 100%; padding: 10px; font-weight: bold; font-size: 14px;">${paymentData ? 'Guardar Cambios' : 'Confirmar Pago'}</button>
        </div>
    `;

    document.body.appendChild(modal);

    const payMethodSelect = modal.querySelector('#payMethod');
    const payAmountContainerUSD = modal.querySelector('#payAmountContainerUSD');
    const payAmountContainerBS = modal.querySelector('#payAmountContainerBS');
    const payAmountUSDInput = modal.querySelector('#payAmountUSD');
    const payAmountBSInput = modal.querySelector('#payAmountBS');
    const payDateInput = modal.querySelector('#payDate');

    let isDiscountApplied = false;
    let discountAmountUSD = 0;

    // Inicializar valores
    payDateInput.value = todayStr;
    if (window.flatpickr) {
        flatpickr(payDateInput, {
            dateFormat: "Y-m-d",
            altInput: true,
            altFormat: "d/m/Y",
            defaultDate: todayStr,
            onChange: async function(selectedDates, dateStr) {
                if (dateStr) {
                    try {
                        const safeDateStr = dateStr.replace(/\//g, '-');
                        const docSnap = await getDoc(doc(db, "global_bcv_history", safeDateStr));
                        if (docSnap.exists()) {
                            activeModalBcvRate = docSnap.data().rate;
                            payAmountUSDInput.value = remainingUSD.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
                            payAmountBSInput.value = (remainingUSD * activeModalBcvRate).toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
                        } else {
                            activeModalBcvRate = currentBcvRate;
                            payAmountUSDInput.value = remainingUSD.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
                            payAmountBSInput.value = "Tasa BCV no encontrada";
                        }
                    } catch(e) { console.error("Error al buscar tasa BCV:", e); }
                }
            }
        });
    }
    
    if (paymentData) {
        // Modo edición: pre-llenar valores
        const isBs = paymentData.currency === 'BS' || paymentData.currency === 'Bs';
        payMethodSelect.value = isBs ? `BS_${paymentData.method}` : `USD_${paymentData.method}`;
        
        if (isBs) {
            const valBs = paymentData.amount;
            const valUSD = valBs / currentBcvRate;
            payAmountBSInput.value = valBs.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
            payAmountUSDInput.value = valUSD.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        } else {
            const valUSD = paymentData.amount;
            const valBs = valUSD * currentBcvRate;
            payAmountUSDInput.value = valUSD.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
            payAmountBSInput.value = valBs.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        }
        modal.querySelector('#payReference').value = paymentData.reference || '';
    } else {
        // Modo nuevo pago
        payAmountUSDInput.value = remainingUSD.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        payAmountBSInput.value = remainingBs.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }

    // Función para formatear en tiempo real (ATM style)
    function formatCurrencyInput(input) {
        let value = input.value.replace(/\D/g, ''); // Remover todo lo que no sea dígito
        if (value === '') {
            input.value = '';
            return 0;
        }
        
        // Convertir a float (los últimos 2 dígitos son decimales)
        let floatValue = parseFloat(value) / 100;
        
        // Formatear con . para miles y , para decimales
        input.value = floatValue.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        return floatValue;
    }

    function checkOverpayment(amountUSD) {
        const container = modal.querySelector('#overpaymentContainer');
        const vueltoInput = modal.querySelector('#payVuelto');
        if (amountUSD > remainingUSD + 0.01) {
            const diff = amountUSD - remainingUSD;
            container.style.display = 'block';
            vueltoInput.value = `$${fmt(diff)} (Bs. ${fmt(diff * activeModalBcvRate)})`;
        } else {
            container.style.display = 'none';
        }
    }

    payAmountUSDInput.addEventListener('input', (e) => {
        const valUSD = formatCurrencyInput(e.target);
        if (valUSD !== 0 || e.target.value !== '') {
            const valBS = valUSD * activeModalBcvRate;
            payAmountBSInput.value = valBS.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        } else {
            payAmountBSInput.value = '';
        }
        checkOverpayment(valUSD);
    });

    payAmountBSInput.addEventListener('input', (e) => {
        const valBS = formatCurrencyInput(e.target);
        if (valBS !== 0 || e.target.value !== '') {
            const valUSD = valBS / activeModalBcvRate;
            payAmountUSDInput.value = valUSD.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
            checkOverpayment(valUSD);
        } else {
            payAmountUSDInput.value = '';
            checkOverpayment(0);
        }
    });

    // Lógica dinámica para mostrar campos y referencia
    payMethodSelect.addEventListener('change', async (e) => {
        const methodVal = e.target.value;
        const isBs = methodVal.startsWith('BS_');
        
        const containerUSD = modal.querySelector('#payAmountContainerUSD');
        const containerBS = modal.querySelector('#payAmountContainerBS');
        
        if (isBs) {
            modal.querySelector('#labelAmountBS').textContent = 'Monto a Pagar (Bs)';
            modal.querySelector('#labelAmountUSD').textContent = 'Equivalente en $';
            containerBS.style.order = "1";
            containerUSD.style.order = "2";
            payAmountBSInput.readOnly = false;
            payAmountUSDInput.readOnly = true;
            payAmountUSDInput.style.opacity = "0.7";
            payAmountBSInput.style.opacity = "1";
        } else {
            modal.querySelector('#labelAmountUSD').textContent = 'Monto a Pagar ($)';
            modal.querySelector('#labelAmountBS').textContent = 'Equivalente en Bs';
            containerUSD.style.order = "1";
            containerBS.style.order = "2";
            payAmountUSDInput.readOnly = false;
            payAmountBSInput.readOnly = true;
            payAmountBSInput.style.opacity = "0.7";
            payAmountUSDInput.style.opacity = "1";
        }
        
        const methodID = methodVal.replace('BS_', '').replace('USD_', '');
        // Métodos que exigen referencia obligatoria
        const refMethods = ['PAGO_MOVIL', 'TRANSFERENCIA', 'BINANCE', 'PAYPAL', 'ZELLE'];
        const requiresRef = refMethods.includes(methodID);
        
        const payReferenceLabel = modal.querySelector('#payReferenceLabel');
        const payReferenceInput = modal.querySelector('#payReference');
        
        if (requiresRef) {
            payReferenceLabel.innerHTML = 'Referencia <span style="color: #ef4444;">*</span>';
            payReferenceInput.placeholder = "Obligatorio";
        } else {
            payReferenceLabel.textContent = "Referencia / Notas";
            payReferenceInput.placeholder = "Opcional";
        }

        if (methodID === 'BILLETERA') {
            payMethodSelect.disabled = true;
            try {
                const clientRef = doc(db, "businesses", businessId, "clients", sale.clientId);
                const clientSnap = await getDoc(clientRef);
                let walletBalance = 0;
                if (clientSnap.exists()) {
                    walletBalance = clientSnap.data().walletBalance || 0;
                }
                
                if (walletBalance <= 0) {
                    showCustomAlert("Sin Saldo", "El cliente no tiene saldo disponible en la billetera.");
                    payMethodSelect.value = "BS_EFECTIVO";
                    payMethodSelect.dispatchEvent(new Event('change'));
                } else {
                    const effectiveRemainingUSD = trueRemainingUSD - discountAmountUSD;
                    let amountToUseUSD = Math.min(walletBalance, effectiveRemainingUSD);
                    amountToUseUSD = Math.round(amountToUseUSD * 100) / 100;
                    const amountToUseBS = amountToUseUSD * activeModalBcvRate;
                    
                    payAmountUSDInput.value = amountToUseUSD.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
                    payAmountBSInput.value = amountToUseBS.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
                    
                    checkOverpayment(amountToUseUSD);
                }
            } catch (err) {
                console.error("Error al obtener billetera", err);
                showCustomAlert("Error", "No se pudo obtener el saldo de la billetera.");
            } finally {
                payMethodSelect.disabled = false;
            }
        }
    });
    // Disparar evento para cargar el estado inicial
    payMethodSelect.dispatchEvent(new Event('change'));

    modal.querySelector('#closePayModalBtn').addEventListener('click', () => modal.remove());
    
    if (!paymentData) {
        modal.querySelector('#applyDiscountBtn').addEventListener('click', () => {
            if (isDiscountApplied) return;
            const discountUSD = remainingUSD * 0.15;
            const discountBS = discountUSD * activeModalBcvRate;
            showConfirmModal("Confirmar Descuento", `Se aplicará un descuento del 15% equivalente a $ ${fmt(discountUSD)} (Bs. ${fmt(discountBS)}). ¿Deseas continuar?`, () => {
                isDiscountApplied = true;
                discountAmountUSD = discountUSD;
                const newUSD = remainingUSD - discountAmountUSD;
                const newBS = newUSD * activeModalBcvRate;
                payAmountUSDInput.value = newUSD.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
                payAmountBSInput.value = newBS.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
                
                payAmountUSDInput.disabled = true;
                payAmountBSInput.disabled = true;
                
                modal.querySelector('#applyDiscountBtn').style.display = 'none';
                checkOverpayment(formatCurrencyInput(payAmountUSDInput));
            });
        });
    }

    async function executePayment(saveWalletExcess = false) {
        const methodVal = payMethodSelect.value;
        const isBs = methodVal.startsWith('BS_');
        const methodID = methodVal.replace('BS_', '').replace('USD_', '');
        
        let amountValue;
        if (isBs) {
            const rawBS = payAmountBSInput.value.replace(/\./g, '').replace(',', '.');
            amountValue = parseFloat(rawBS);
        } else {
            const rawUSD = payAmountUSDInput.value.replace(/\./g, '').replace(',', '.');
            amountValue = parseFloat(rawUSD);
        }
        
        const reference = modal.querySelector('#payReference').value;
        const payDate = modal.querySelector('#payDate').value;

        if (isNaN(amountValue) || amountValue <= 0) {
            showCustomAlert("Error", "Por favor ingresa un monto válido.");
            return;
        }

        // Validación de referencia obligatoria
        const refMethods = ['PAGO_MOVIL', 'TRANSFERENCIA', 'BINANCE', 'PAYPAL', 'ZELLE'];
        const requiresRef = refMethods.includes(methodID);
        
        if (requiresRef && !reference.trim()) {
            showCustomAlert("Validación", `Este método de pago requiere un número de referencia.`);
            return;
        }

        // Calcular el equivalente en dólares si el pago fue en Bs
        let amountUSD = amountValue;
        if (isBs) {
            amountUSD = amountValue / activeModalBcvRate;
        }

        const effectiveRemainingUSD = trueRemainingUSD - discountAmountUSD;

        // Validar que no pague más de lo que debe
        if (!saveWalletExcess && amountUSD > effectiveRemainingUSD + 0.01) {
            showCustomAlert("Validación", "El monto no puede ser mayor a la deuda pendiente.");
            return;
        }

        if (methodID === 'BILLETERA') {
            const clientRef = doc(db, "businesses", businessId, "clients", sale.clientId);
            const clientSnap = await getDoc(clientRef);
            if (!clientSnap.exists()) {
                showCustomAlert("Error", "Cliente no encontrado.");
                return;
            }
            const clientData = clientSnap.data();
            const walletBalance = clientData.walletBalance || 0;
            if (walletBalance + 0.05 < amountUSD) {
                showCustomAlert("Billetera Insuficiente", `El cliente solo tiene $${fmt(walletBalance)} en su Billetera.`);
                return;
            }
        }

        try {
            const payRef = collection(db, "businesses", businessId, "payments");
            const today = new Date();
            
            let amountApplied = amountValue;
            let excessUSD = 0;
            if (saveWalletExcess && amountUSD > effectiveRemainingUSD + 0.01) {
                excessUSD = amountUSD - effectiveRemainingUSD;
                amountApplied = isBs ? (effectiveRemainingUSD * activeModalBcvRate) : effectiveRemainingUSD;
                amountUSD = effectiveRemainingUSD; // Reducimos amountUSD al tope de la deuda
            }
            
            if (paymentData) {
                // 1. EDITAR pago existente
                const docRef = doc(db, "businesses", businessId, "payments", paymentData.id);
                await updateDoc(docRef, {
                    amount: amountApplied,
                    currency: isBs ? 'BS' : 'USD',
                    method: methodID,
                    reference: reference,
                    date: payDate,
                    bcvRate: activeModalBcvRate,
                });
            } else {
                // 1. CREAR nuevo pago
                await addDoc(payRef, {
                    saleId: sale.id,
                    clientId: sale.clientId,
                    amount: amountApplied, 
                    currency: isBs ? 'BS' : 'USD',
                    method: methodID,
                    reference: reference,
                    date: payDate,
                    bcvRate: activeModalBcvRate,
                    timestamp: today,
                    createdAt: today,
                    recordedBy: loggedInUser,
                    employeeEmail: userEmail || '',
                    storeName: currentStore,
                    storeId: storeId,
                    correlative: sale.correlative || sale.id.slice(-6).toUpperCase()
                });
            }

            // 2. Actualizar la factura
            const saleRef = doc(db, "businesses", businessId, "sales", sale.id);
            const newRemainingUSD = Math.max(0, trueRemainingUSD - amountUSD - discountAmountUSD);
            const isFullyUnpaid = Math.abs(newRemainingUSD - (sale.totalUSD || 0)) < 0.02;
            const newStatus = newRemainingUSD <= 0.01 ? 'facturado' : (isFullyUnpaid ? 'credito' : 'abono');
            const totalDiscountNow = (sale.discountProntoPagoUSD || 0) + (isDiscountApplied ? discountAmountUSD : 0);
            const newPaidUSD = Math.max(0, (sale.totalUSD || 0) - newRemainingUSD - totalDiscountNow);

            let updateObj = {
                remainingUSD: newRemainingUSD,
                paidUSD: newPaidUSD,
                status: newStatus
            };
            if (isDiscountApplied) {
                updateObj.discountProntoPagoUSD = totalDiscountNow;
            }

            await updateDoc(saleRef, updateObj);

            if (methodID === 'BILLETERA') {
                await updateWalletBalance(businessId, sale.clientId, amountUSD, 'consumo', `Pago de deuda (Venta #${sale.correlative || sale.id.slice(-6).toUpperCase()})`);
            }

            if (excessUSD > 0.01) {
                // Se generó un vuelto
                await updateWalletBalance(businessId, sale.clientId, excessUSD, 'abono', `Vuelto por sobrepago en deuda (Venta #${sale.correlative || sale.id.slice(-6).toUpperCase()})`);
            }

            showCustomAlert("Éxito", paymentData ? "✅ Pago actualizado con éxito." : "✅ Pago registrado con éxito.");
            modal.remove();
            
            // Refrescar los datos en memoria del cliente
            sale.remainingUSD = newRemainingUSD;
            sale.paidUSD = newPaidUSD;
            sale.status = newStatus;
            if (isDiscountApplied) sale.discountProntoPagoUSD = totalDiscountNow;
            
            onComplete(); // Llama al callback para refrescar la vista
        } catch (error) {
            console.error("Error al registrar el pago:", error);
            showCustomAlert("Error", `Error al registrar el pago: ${error.message}`);
        }
    }

    modal.querySelector('#confirmPayBtn').addEventListener('click', () => {
        showConfirmModal("Confirmar Pago", "¿Está seguro de registrar este pago?", async () => {
            await executePayment(false);
        });
    });

    modal.querySelector('#saveWalletBtn').addEventListener('click', () => {
        showConfirmModal("Guardar en Billetera", "¿Registrar el pago y guardar el vuelto en la Billetera?", async () => {
            await executePayment(true);
        });
    });
}

// Función para mostrar alertas personalizadas estilo modal
export function showCustomAlert(title, message, onAccept) {
    const modal = document.createElement('div');
    modal.style = "position: fixed; inset: 0; background: rgba(0,0,0,0.7); backdrop-filter: blur(4px); z-index: 3000; display: flex; align-items: center; justify-content: center; padding: 1rem;";
    
    modal.innerHTML = `
        <div style="background: #1a202c; border-radius: 12px; width: 100%; max-width: 300px; padding: 1.5rem; text-align: center; border: 1px solid rgba(255,255,255,0.1);">
            <div style="font-size: 1.5rem; margin-bottom: 0.5rem;">${title === 'Éxito' ? '🎉' : '⚠️'}</div>
            <h4 style="color: #ffffff; margin: 0 0 0.5rem 0;">${title}</h4>
            <p style="color: #a0aec0; margin-bottom: 1.5rem; font-size: 13px;">${message}</p>
            <button id="closeAlertBtn" class="btn btn-primary" style="width: 100%; padding: 8px; font-size: 14px; font-weight: bold;">Aceptar</button>
        </div>
    `;
    
    document.body.appendChild(modal);
    
    modal.querySelector('#closeAlertBtn').addEventListener('click', () => {
        modal.remove();
        if (onAccept) onAccept();
    });
}

export function showMassPaymentModal(clientData, onComplete) {
    const currentBcvRate = parseFloat(localStorage.getItem('bcvRate')) || 1;
    let activeModalBcvRate = currentBcvRate;
    const totalDebtUSD = clientData.totalDebt || 0;
    const totalDebtBs = totalDebtUSD * activeModalBcvRate;
    const todayStr = new Date().toLocaleDateString('sv-SE'); // YYYY-MM-DD
    
    const businessId = localStorage.getItem('businessId');
    const userEmail = localStorage.getItem('userEmail');
    const cachedName = userEmail ? localStorage.getItem(`userName_${userEmail}`) : null;
    const loggedInUser = cachedName || localStorage.getItem('employeeName') || localStorage.getItem('userName') || 'Usuario';
    const currentStore = localStorage.getItem('storeName') || 'Almacén General';
    const storeId = localStorage.getItem('storeId') || 'general';

    const modal = document.createElement('div');
    modal.style = "position: fixed; inset: 0; background: rgba(0,0,0,0.7); backdrop-filter: blur(4px); z-index: 2000; display: flex; align-items: center; justify-content: center; padding: 1rem;";
    
    modal.innerHTML = `
        <div style="background: #1a202c; border-radius: 12px; width: 100%; max-width: 380px; padding: 1.5rem; position: relative; border: 1px solid rgba(255,255,255,0.1);">
            <button id="closePayModalBtn" style="position: absolute; top: 1rem; right: 1rem; background: none; border: none; font-size: 1.5rem; cursor: pointer; color: #a0aec0;">×</button>
            
            <div style="display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 0.75rem;">
                <div>
                    <h3 style="color: #ffffff; margin: 0; font-size: 1.3rem;">Pago Global</h3>
                    <div style="color: #63b3ed; font-family: monospace; font-weight: bold; font-size: 1rem; margin-top: 0.1rem;">👤 ${clientData.clientName}</div>
                </div>
                <div style="text-align: right; font-size: 0.75rem; color: #a0aec0;">
                    <div>Atendido por: <strong>${loggedInUser}</strong></div>
                    <div>Tienda: <strong>${currentStore}</strong></div>
                </div>
            </div>
            
            <div style="margin-bottom: 0.75rem; background: rgba(255,255,255,0.02); padding: 6px 10px; border-radius: 6px;">
                <label style="color: #a0aec0; font-size: 0.75rem; display: block; margin-bottom: 0.1rem;">Total Deuda Pendiente</label>
                <div style="color: #ffffff; font-size: 1.1rem; font-weight: bold;">$ ${fmt(totalDebtUSD)} <span style="font-size: 0.85rem; color: #a0aec0;">/ Bs. ${fmt(totalDebtBs)}</span></div>
            </div>

            <div class="form-group">
                <label for="payDate">Fecha de Pago</label>
                <input type="date" id="payDate" class="form-control">
            </div>

            <div class="form-group">
                <label for="payMethod">Método de Pago</label>
                <select id="payMethod" class="form-control">
                    <option value="BS_EFECTIVO">Bs. Efectivo</option>
                    <option value="BS_PAGO_MOVIL">Pago Móvil</option>
                    <option value="BS_PUNTO">Punto de Venta</option>
                    <option value="BS_BIO_PAGO">BioPago</option>
                    <option value="BS_TRANSFERENCIA">Transferencia</option>
                    <option value="USD_EFECTIVO">Dólares en Efectivo</option>
                    <option value="USD_BINANCE">Binance</option>
                    <option value="USD_PAYPAL">Paypal</option>
                    <option value="USD_ZELLE">Zelle</option>
                    <option value="USD_BILLETERA">Billetera</option>
                </select>
            </div>

            <div id="amountsWrapper_mass" style="display: flex; flex-direction: column;">
                <div id="payAmountContainerUSD" class="form-group">
                    <label for="payAmountUSD" id="labelAmountUSD_mass">Monto a Pagar ($)</label>
                    <input type="text" id="payAmountUSD" class="form-control" style="background: rgba(255,255,255,0.05);">
                </div>

                <div id="payAmountContainerBS" class="form-group">
                    <label for="payAmountBS" id="labelAmountBS_mass">Monto a Pagar (Bs)</label>
                    <input type="text" id="payAmountBS" class="form-control" style="background: rgba(255,255,255,0.05);">
                </div>
            </div>

            <div class="form-group" style="margin-bottom: 1.2rem !important;">
                <label for="payReference" id="payReferenceLabel">Referencia / Notas</label>
                <input type="text" id="payReference" class="form-control" placeholder="Opcional">
            </div>

            <button id="applyDiscountBtn_mass" class="btn btn-outline" style="width: 100%; padding: 8px; font-weight: bold; font-size: 13px; margin-bottom: 10px; color: #f59e0b; border-color: rgba(245, 158, 11, 0.5);">🎁 Aplicar Descuento Pronto Pago (15%)</button>

            <div id="overpaymentContainer_mass" style="display: none; flex-direction: column; background: rgba(16, 185, 129, 0.1); padding: 10px; border-radius: 8px; border: 1px solid rgba(16, 185, 129, 0.3); margin-bottom: 1.2rem;">
                <div class="form-group" style="margin-bottom: 0;">
                    <label style="color: #10b981; font-weight: bold;">Vuelto (No Editable)</label>
                    <input type="text" id="overpaymentAmount_mass" class="form-control" style="background: rgba(0,0,0,0.2); color: #10b981; font-weight: bold;" readonly>
                </div>
                <button id="saveWalletBtn_mass" class="btn btn-success" style="margin-top: 10px; width: 100%; padding: 10px; font-weight: bold; font-size: 14px;">💰 Guardar en Billetera</button>
            </div>

            <button id="confirmPayBtn" class="btn btn-primary" style="width: 100%; padding: 10px; font-weight: bold; font-size: 14px;">Confirmar Pago</button>
        </div>
    `;

    document.body.appendChild(modal);

    const payMethodSelect = modal.querySelector('#payMethod');
    const payAmountContainerUSD = modal.querySelector('#payAmountContainerUSD');
    const payAmountContainerBS = modal.querySelector('#payAmountContainerBS');
    const payAmountUSDInput = modal.querySelector('#payAmountUSD');
    const payAmountBSInput = modal.querySelector('#payAmountBS');
    const payDateInput = modal.querySelector('#payDate');

    let isMassDiscountApplied = false;
    let massDiscountAmountUSD = 0;

    payDateInput.value = todayStr;
    if (window.flatpickr) {
        flatpickr(payDateInput, {
            dateFormat: "Y-m-d",
            altInput: true,
            altFormat: "d/m/Y",
            defaultDate: todayStr,
            onChange: async function(selectedDates, dateStr) {
                if (dateStr) {
                    try {
                        const safeDateStr = dateStr.replace(/\//g, '-');
                        const docSnap = await getDoc(doc(db, "global_bcv_history", safeDateStr));
                        if (docSnap.exists()) {
                            activeModalBcvRate = docSnap.data().rate;
                            payAmountUSDInput.value = totalDebtUSD.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
                            payAmountBSInput.value = (totalDebtUSD * activeModalBcvRate).toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
                        } else {
                            activeModalBcvRate = currentBcvRate;
                            payAmountUSDInput.value = totalDebtUSD.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
                            payAmountBSInput.value = "Tasa BCV no encontrada";
                        }
                    } catch(e) { console.error("Error al buscar tasa BCV:", e); }
                }
            }
        });
    }

    payAmountUSDInput.value = totalDebtUSD.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    payAmountBSInput.value = totalDebtBs.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

    const overpaymentContainer_mass = modal.querySelector('#overpaymentContainer_mass');
    const overpaymentAmount_mass = modal.querySelector('#overpaymentAmount_mass');
    const saveWalletBtn_mass = modal.querySelector('#saveWalletBtn_mass');
    
    function checkOverpayment_mass(amountUSD) {
        const diff = amountUSD - totalDebtUSD;
        if (diff > 0.01) {
            overpaymentContainer_mass.style.display = 'flex';
            overpaymentAmount_mass.value = `$${fmt(diff)} / Bs. ${fmt(diff * activeModalBcvRate)}`;
        } else {
            overpaymentContainer_mass.style.display = 'none';
        }
    }

    function formatCurrencyInput(input) {
        let value = input.value.replace(/\D/g, '');
        if (value === '') { input.value = ''; return 0; }
        let floatValue = parseFloat(value) / 100;
        input.value = floatValue.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        return floatValue;
    }

    payAmountUSDInput.addEventListener('input', (e) => {
        const valUSD = formatCurrencyInput(e.target);
        if (valUSD !== 0 || e.target.value !== '') {
            const valBS = valUSD * activeModalBcvRate;
            payAmountBSInput.value = valBS.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        } else {
            payAmountBSInput.value = '';
        }
        checkOverpayment_mass(valUSD);
    });

    payAmountBSInput.addEventListener('input', (e) => {
        const valBS = formatCurrencyInput(e.target);
        if (valBS !== 0 || e.target.value !== '') {
            const valUSD = valBS / activeModalBcvRate;
            payAmountUSDInput.value = valUSD.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
            checkOverpayment_mass(valUSD);
        } else {
            payAmountUSDInput.value = '';
            checkOverpayment_mass(0);
        }
    });

    payMethodSelect.addEventListener('change', async (e) => {
        const methodVal = e.target.value;
        const isBs = methodVal.startsWith('BS_');
        
        const containerUSD = modal.querySelector('#payAmountContainerUSD');
        const containerBS = modal.querySelector('#payAmountContainerBS');
        
        if (isBs) {
            modal.querySelector('#labelAmountBS_mass').textContent = 'Monto a Pagar (Bs)';
            modal.querySelector('#labelAmountUSD_mass').textContent = 'Equivalente en $';
            containerBS.style.order = "1";
            containerUSD.style.order = "2";
            payAmountBSInput.readOnly = false;
            payAmountUSDInput.readOnly = true;
            payAmountUSDInput.style.opacity = "0.7";
            payAmountBSInput.style.opacity = "1";
        } else {
            modal.querySelector('#labelAmountUSD_mass').textContent = 'Monto a Pagar ($)';
            modal.querySelector('#labelAmountBS_mass').textContent = 'Equivalente en Bs';
            containerUSD.style.order = "1";
            containerBS.style.order = "2";
            payAmountUSDInput.readOnly = false;
            payAmountBSInput.readOnly = true;
            payAmountBSInput.style.opacity = "0.7";
            payAmountUSDInput.style.opacity = "1";
        }
        
        const methodID = methodVal.replace('BS_', '').replace('USD_', '');
        const refMethods = ['PAGO_MOVIL', 'TRANSFERENCIA', 'BINANCE', 'PAYPAL', 'ZELLE'];
        const requiresRef = refMethods.includes(methodID);
        
        const payReferenceLabel = modal.querySelector('#payReferenceLabel');
        const payReferenceInput = modal.querySelector('#payReference');
        
        if (requiresRef) {
            payReferenceLabel.innerHTML = 'Referencia <span style="color: #ef4444;">*</span>';
            payReferenceInput.placeholder = "Obligatorio";
        } else {
            payReferenceLabel.textContent = "Referencia / Notas";
            payReferenceInput.placeholder = "Opcional";
        }

        if (methodID === 'BILLETERA') {
            payMethodSelect.disabled = true;
            try {
                const clientRef = doc(db, "businesses", businessId, "clients", clientData.clientId);
                const clientSnap = await getDoc(clientRef);
                let walletBalance = 0;
                if (clientSnap.exists()) {
                    walletBalance = clientSnap.data().walletBalance || 0;
                }
                
                if (walletBalance <= 0) {
                    showCustomAlert("Sin Saldo", "El cliente no tiene saldo disponible en la billetera.");
                    payMethodSelect.value = "BS_EFECTIVO";
                    payMethodSelect.dispatchEvent(new Event('change'));
                } else {
                    const effectiveTotalUSD = totalDebtUSD - massDiscountAmountUSD;
                    let amountToUseUSD = Math.min(walletBalance, effectiveTotalUSD);
                    amountToUseUSD = Math.round(amountToUseUSD * 100) / 100;
                    const amountToUseBS = amountToUseUSD * activeModalBcvRate;
                    
                    payAmountUSDInput.value = amountToUseUSD.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
                    payAmountBSInput.value = amountToUseBS.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
                    
                    if (typeof checkOverpayment_mass === 'function') {
                        checkOverpayment_mass(amountToUseUSD);
                    }
                }
            } catch (err) {
                console.error("Error al obtener billetera", err);
                showCustomAlert("Error", "No se pudo obtener el saldo de la billetera.");
            } finally {
                payMethodSelect.disabled = false;
            }
        }
    });
    payMethodSelect.dispatchEvent(new Event('change'));

    modal.querySelector('#closePayModalBtn').addEventListener('click', () => modal.remove());
    
    modal.querySelector('#applyDiscountBtn_mass').addEventListener('click', () => {
        if (isMassDiscountApplied) return;
        const discountUSD = totalDebtUSD * 0.15;
        const discountBS = discountUSD * activeModalBcvRate;
        showConfirmModal("Confirmar Descuento Global", `Se aplicará un descuento del 15% a todas las facturas pendientes, equivalente a un total de $ ${fmt(discountUSD)} (Bs. ${fmt(discountBS)}). ¿Deseas continuar?`, () => {
            isMassDiscountApplied = true;
            massDiscountAmountUSD = discountUSD;
            const newUSD = totalDebtUSD - massDiscountAmountUSD;
            const newBS = newUSD * activeModalBcvRate;
            payAmountUSDInput.value = newUSD.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
            payAmountBSInput.value = newBS.toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
            
            payAmountUSDInput.disabled = true;
            payAmountBSInput.disabled = true;
            
            modal.querySelector('#applyDiscountBtn_mass').style.display = 'none';
            checkOverpayment_mass(formatCurrencyInput(payAmountUSDInput));
        });
    });

    async function executeGlobalPayment(saveWalletExcess = false) {
        const methodVal = payMethodSelect.value;
        const isBs = methodVal.startsWith('BS_');
        const methodID = methodVal.replace('BS_', '').replace('USD_', '');
        
        let amountValue;
        if (isBs) {
            const rawBS = payAmountBSInput.value.replace(/\./g, '').replace(',', '.');
            amountValue = parseFloat(rawBS);
        } else {
            const rawUSD = payAmountUSDInput.value.replace(/\./g, '').replace(',', '.');
            amountValue = parseFloat(rawUSD);
        }
        
        const reference = modal.querySelector('#payReference').value;
        const payDate = modal.querySelector('#payDate').value;

        if (isNaN(amountValue) || amountValue <= 0) {
            showCustomAlert("Error", "Por favor ingresa un monto válido.");
            return;
        }

        const refMethods = ['PAGO_MOVIL', 'TRANSFERENCIA', 'BINANCE', 'PAYPAL', 'ZELLE'];
        const requiresRef = refMethods.includes(methodID);
        
        if (requiresRef && !reference.trim()) {
            showCustomAlert("Validación", `Este método de pago requiere un número de referencia.`);
            return;
        }

        let amountUSD = amountValue;
        if (isBs) { amountUSD = amountValue / activeModalBcvRate; }

        const effectiveTotalDebtUSD = totalDebtUSD - massDiscountAmountUSD;

        if (!saveWalletExcess && amountUSD > effectiveTotalDebtUSD + 0.01) {
            showCustomAlert("Validación", "El monto no puede ser mayor a la deuda total.");
            return;
        }

        if (methodID === 'BILLETERA') {
            const clientRef = doc(db, "businesses", businessId, "clients", clientData.clientId);
            const clientSnap = await getDoc(clientRef);
            if (!clientSnap.exists()) {
                showCustomAlert("Error", "Cliente no encontrado.");
                return;
            }
            const currentClientData = clientSnap.data();
            const walletBalance = currentClientData.walletBalance || 0;
            if (walletBalance + 0.05 < amountUSD) {
                showCustomAlert("Billetera Insuficiente", `El cliente solo tiene $${fmt(walletBalance)} en su Billetera.`);
                return;
            }
        }

        try {
            let amountApplied = amountValue;
            let excessUSD = 0;
            if (saveWalletExcess && amountUSD > effectiveTotalDebtUSD + 0.01) {
                excessUSD = amountUSD - effectiveTotalDebtUSD;
                amountApplied = isBs ? (effectiveTotalDebtUSD * activeModalBcvRate) : effectiveTotalDebtUSD;
                amountUSD = effectiveTotalDebtUSD; // Only apply up to the debt
            }

            // Lógica en Cascada
            let remainingPayUSD = amountUSD;
            const sortedSales = [...clientData.sales]
                .filter(s => s.remainingUSD > 0)
                .sort((a, b) => {
                    if (clientData.sortByDeliveryDateAsc) {
                        const dA = String(a.deliveryDate || '9999-12-31');
                        const dB = String(b.deliveryDate || '9999-12-31');
                        if (dA !== dB) return dA.localeCompare(dB);
                    }
                    return new Date(a.date || 0) - new Date(b.date || 0);
                }); // Más próxima / más vieja primero

            const payRef = collection(db, "businesses", businessId, "payments");
            const today = new Date();
            const batchId = 'batch_' + Date.now();

            for (const sale of sortedSales) {
                if (remainingPayUSD <= 0 && !isMassDiscountApplied) break;

                const saleDiscountUSD = isMassDiscountApplied ? (sale.remainingUSD * 0.15) : 0;
                const saleEffectiveDebtUSD = sale.remainingUSD - saleDiscountUSD;

                // Si por alguna razón el usuario puso un monto menor al total en el modal (o no usó el vuelto), aplicamos hasta donde alcance. 
                // Pero si hay descuento, el input se bloqueó y el remainingPayUSD = effectiveTotalDebtUSD, por lo que alcanzará exacto.
                const amountToApplyUSD = Math.min(remainingPayUSD, saleEffectiveDebtUSD);
                if (amountToApplyUSD <= 0 && saleEffectiveDebtUSD > 0) break; 
                
                const amountToApplyBs = amountToApplyUSD * activeModalBcvRate;

                // 1. Guardar el pago para esta factura
                if (amountToApplyUSD > 0) {
                    await addDoc(payRef, {
                        saleId: sale.id,
                        clientId: sale.clientId,
                        amount: isBs ? amountToApplyBs : amountToApplyUSD, // Monto aplicado en la moneda del pago
                        currency: isBs ? 'BS' : 'USD',
                        method: methodID,
                        reference: reference,
                        date: payDate,
                        bcvRate: activeModalBcvRate,
                        timestamp: today,
                        createdAt: today,
                        recordedBy: loggedInUser,
                        employeeEmail: userEmail || '',
                        storeName: currentStore,
                        storeId: storeId,
                        correlative: sale.correlative || sale.id.slice(-6).toUpperCase(),
                        isMassPayment: true,
                        batchId: batchId,
                        totalMassPaymentAmount: amountApplied // Monto total del pago masivo
                    });
                }

                // 2. Actualizar la factura / pedido
                const saleRef = doc(db, "businesses", businessId, "sales", sale.id);
                const newRemainingUSD = Math.max(0, sale.remainingUSD - amountToApplyUSD - saleDiscountUSD);
                const isFullyUnpaid = Math.abs(newRemainingUSD - (sale.totalUSD || 0)) < 0.02;
                const isOrderDoc = sale.status === 'pedido' || sale.isOrder === true || sale.settings?.type === 'pedido';
                const newStatus = isOrderDoc
                    ? 'pedido'
                    : (newRemainingUSD <= 0.01 ? 'facturado' : (isFullyUnpaid ? 'credito' : 'abono'));
                const totalDiscountNow = (sale.discountProntoPagoUSD || 0) + saleDiscountUSD;
                const newPaidUSD = Math.max(0, (sale.totalUSD || 0) - newRemainingUSD - totalDiscountNow);

                let updateObj = {
                    remainingUSD: newRemainingUSD,
                    paidUSD: newPaidUSD,
                    status: newStatus
                };
                if (isMassDiscountApplied) {
                    updateObj.discountProntoPagoUSD = totalDiscountNow;
                }

                await updateDoc(saleRef, updateObj);

                // Actualizar en memoria
                sale.remainingUSD = newRemainingUSD;
                sale.paidUSD = newPaidUSD;
                sale.status = newStatus;

                remainingPayUSD -= amountToApplyUSD;
            }

            if (methodID === 'BILLETERA') {
                await updateWalletBalance(businessId, clientData.clientId, amountUSD, 'consumo', `Pago de deuda global (Lote #${batchId})`);
            }
            
            if (excessUSD > 0.01) {
                // Generó vuelto en el pago global
                await updateWalletBalance(businessId, clientData.clientId, excessUSD, 'abono', `Vuelto por sobrepago en deuda global (Lote #${batchId})`);
            }

            showCustomAlert("Éxito", "✅ Pago global registrado con éxito.");
            modal.remove();
            onComplete();
        } catch (error) {
            console.error("Error al registrar el pago global:", error);
            showCustomAlert("Error", `Error al registrar el pago global: ${error.message}`);
        }
    }

    modal.querySelector('#confirmPayBtn').addEventListener('click', () => {
        showConfirmModal("Confirmar Pago Global", "¿Está seguro de registrar este pago global? Esta acción afectará a múltiples facturas.", async () => {
            await executeGlobalPayment(false);
        });
    });

    modal.querySelector('#saveWalletBtn_mass').addEventListener('click', () => {
        showConfirmModal("Guardar en Billetera", "¿Registrar el pago global y guardar el vuelto en la Billetera?", async () => {
            await executeGlobalPayment(true);
        });
    });
}

export async function showSaleDetail(sale) {
    const businessId = localStorage.getItem('businessId');
    const currentBcvRate = parseFloat(localStorage.getItem('bcvRate')) || 1;
    const docType = sale.settings?.type || (sale.status === 'presupuesto' ? 'presupuesto' : (sale.status === 'pedido' ? 'pedido' : 'venta'));
    const isBudget = docType === 'presupuesto';
    
    let salePayments = [];
    if (!isBudget) {
        const q = query(collection(db, "businesses", businessId, "payments"), where("saleId", "==", sale.id));
        const paySnap = await getDocs(q);
        salePayments = paySnap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
    }
    
    // Extraer y formatear referencias de los pagos
    let referencesHtml = '';
    let referencesMobileHtml = '';
    if (salePayments.length > 0) {
        const sortedPayments = [...salePayments].sort((a, b) => {
            const dateA = a.timestamp ? (typeof a.timestamp.toMillis === 'function' ? a.timestamp.toMillis() : new Date(a.timestamp).getTime()) : new Date(a.date).getTime();
            const dateB = b.timestamp ? (typeof b.timestamp.toMillis === 'function' ? b.timestamp.toMillis() : new Date(b.timestamp).getTime()) : new Date(b.date).getTime();
            return dateA - dateB;
        });

        const validReferences = sortedPayments
            .filter(p => p.reference && p.reference.trim() !== '')
            .map(p => p.reference.trim());

        if (validReferences.length > 0) {
            const refsList = validReferences.map(ref => `<div style="color: #c1c7d3; font-weight: 600; margin-top: 2px;">• ${ref}</div>`).join('');
            referencesHtml = `
                <div style="font-size: 0.9rem; color: #a0aec0; margin-top: 1rem;">
                    Referencia / Notas:
                    ${refsList}
                </div>
            `;
            
            const refsMobileList = validReferences.map(ref => `<span style="color: #c1c7d3; font-weight: 600; display: block; margin-top: 2px;">• ${ref}</span>`).join('');
            referencesMobileHtml = `
                <p style="font-size: 12px; color: #8b919d; margin: 0; padding-top: 0.5rem; margin-top: 0.5rem; border-top: 1px solid rgba(54, 57, 67, 0.5);">
                    Referencia / Notas:
                    ${refsMobileList}
                </p>
            `;
        }
    }

    // Crear modal dinámicamente
    const modal = document.createElement('div');
    modal.style = "position: fixed; inset: 0; background: rgba(0,0,0,0.7); backdrop-filter: blur(4px); z-index: 2000; display: flex; align-items: center; justify-content: center; padding: 1rem;";
    
    modal.innerHTML = `
        <style>
            .sale-modal-container { background: #1a202c; border-radius: 12px; width: 100%; max-width: 600px; max-height: 90vh; overflow-y: auto; padding: 2rem; position: relative; border: 1px solid rgba(255,255,255,0.1); }
            .obsidian-text-xs { font-size: 10px; font-weight: 700; color: #8b919d; text-transform: uppercase; letter-spacing: 0.05em; margin-bottom: 0.2rem; }
            .obsidian-pill { display: inline-block; padding: 2px 8px; border-radius: 4px; font-size: 10px; font-weight: bold; letter-spacing: 0.05em; }
            .obsidian-pill.credito { color: #f87171; background: rgba(248, 113, 113, 0.2); border: 1px solid rgba(248, 113, 113, 0.2); }
            .obsidian-pill.pagado { color: #4ae183; background: rgba(74, 225, 131, 0.2); border: 1px solid rgba(74, 225, 131, 0.2); }
            .obsidian-pill.presupuesto { color: #fbbf24; background: rgba(251, 191, 36, 0.2); border: 1px solid rgba(251, 191, 36, 0.2); }
            
            /* Mobile adaptations */
            @media (max-width: 767px) {
                .sale-modal-container { background: #10131c; padding: 1.5rem; max-width: 450px; border-color: #363943; border-radius: 4px; }
                .desktop-only-modal { display: none !important; }
            }
            @media (min-width: 768px) {
                .mobile-only-modal { display: none !important; }
            }
            
            /* Scrollbar for mobile payments table */
            .mobile-payments-table-container::-webkit-scrollbar { width: 4px; height: 4px; }
            .mobile-payments-table-container::-webkit-scrollbar-thumb { background: #363943; border-radius: 10px; }
        </style>
        <div class="sale-modal-container">
            <button id="closeModalBtn" style="position: absolute; top: 1rem; right: 1rem; background: none; border: none; font-size: 1.5rem; cursor: pointer; color: #a0aec0; transition: color 0.2s;">×</button>
            
            <div style="text-align: center; margin-bottom: 2rem; padding-bottom: 1.5rem; border-bottom: 1px solid rgba(255,255,255,0.05);">
                <div class="obsidian-text-xs">
                    ${isBudget ? 'Resumen de Presupuesto' : 'Resumen de Venta'}
                </div>
                <h2 style="margin: 0.25rem 0; color: #ffffff; font-size: 20px; font-weight: 700; letter-spacing: -0.025em;">
                    ${sale.correlative || sale.id.slice(-6).toUpperCase()}
                </h2>
                <div style="font-size: 14px; color: #a0aec0;">${formatDateToDDMMYYYY(sale.date)}</div>
            </div>

            <div style="display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 2rem;">
                <div>
                    <div class="obsidian-text-xs">Cliente</div>
                    <p style="font-size: 16px; font-weight: bold; margin: 0; color: #ffffff;">${sale.clientName}</p>
                    <p style="font-size: 14px; color: #a0aec0; margin: 0;">${sale.clientId}</p>
                </div>
                <div style="text-align: right;">
                    <div class="obsidian-text-xs">Estado</div>
                    <span class="obsidian-pill ${sale.status === 'credito' ? 'credito' : (sale.status === 'presupuesto' ? 'presupuesto' : 'pagado')}">${sale.status.toUpperCase()}</span>
                </div>
            </div>

            <!-- ====== DESKTOP VIEWS (Tables) ====== -->
            <div class="desktop-only-modal">
                <table class="premium-table" style="margin-bottom: 1.5rem; width: 100%; border-collapse: collapse;">
                    <thead>
                        <tr style="border-bottom: 1px solid rgba(255,255,255,0.1);">
                            <th style="text-align: left; padding: 0.5rem;">Producto</th>
                            <th style="text-align: center; padding: 0.5rem; width: 15%;">Cant.</th>
                            <th style="text-align: right; padding: 0.5rem; width: 20%;">Precio</th>
                            <th style="text-align: right; padding: 0.5rem; width: 20%;">Total</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${sale.items ? sale.items.map(item => `
                            <tr style="border-bottom: 1px solid rgba(255,255,255,0.05);">
                                <td style="color: #e2e8f0; padding: 0.5rem;">${item.name}</td>
                                <td style="text-align: center; color: #e2e8f0; padding: 0.5rem;">${item.qty}</td>
                                <td style="text-align: right; color: #e2e8f0; padding: 0.5rem;">$ ${fmt(item.price)}</td>
                                <td style="text-align: right; font-weight: bold; color: #ffffff; padding: 0.5rem;">$ ${fmt(item.price * item.qty)}</td>
                            </tr>
                        `).join('') : '<tr><td colspan="4" style="text-align: center; color: #a0aec0; padding: 1rem;">No hay items</td></tr>'}
                    </tbody>
                </table>

                <div style="border-top: 1px solid rgba(255,255,255,0.1); padding-top: 1rem; margin-top: 1rem; text-align: left;">
                    <h4 style="font-size: 0.8rem; text-transform: uppercase; color: #a0aec0; margin-bottom: 0.5rem;">Pagos Recibidos</h4>
                    ${salePayments.length > 0 ? `
                        <table class="premium-table" style="margin-bottom: 1rem; font-size: 11px; width: 100%; border-collapse: collapse;">
                            <thead>
                                <tr style="border-bottom: 1px solid rgba(255,255,255,0.1);">
                                    <th style="text-align: left; padding: 6px 8px;">Fecha</th>
                                    <th style="text-align: left; padding: 6px 8px;">Método</th>
                                    <th style="text-align: right; padding: 6px 8px; width: 15%;">Monto Bs.</th>
                                    <th style="text-align: right; padding: 6px 8px; width: 15%;">Monto $</th>
                                    <th style="text-align: right; padding: 6px 8px; width: 15%;">Eqv. $</th>
                                    <th style="text-align: center; padding: 6px 8px; width: 60px;">Acc.</th>
                                </tr>
                            </thead>
                            <tbody>
                                ${salePayments.map(p => {
                                    const isBs = p.currency === 'BS' || p.currency === 'Bs';
                                    const amount = p.amount || 0;
                                    const rate = p.bcvRate || currentBcvRate;
                                    
                                    let montoBs = '-';
                                    let montoUSD = '-';
                                    let equivalenteUSD = '-';
                                    
                                    if (isBs) {
                                        montoBs = `Bs. ${fmt(amount)}`;
                                        equivalenteUSD = `$ ${fmt(amount / rate)}`;
                                    } else {
                                        montoUSD = `$ ${fmt(amount)}`;
                                    }

                                    return `
                                        <tr style="border-bottom: 1px solid rgba(255,255,255,0.05);">
                                            <td style="color: #e2e8f0; padding: 6px 8px; white-space: nowrap;">${p.date ? formatDateToDDMMYYYY(p.date) : 'N/A'}</td>
                                            <td style="color: #e2e8f0; padding: 6px 8px; white-space: nowrap; text-transform: uppercase;">${p.method}</td>
                                            <td style="text-align: right; color: #e2e8f0; padding: 6px 8px; white-space: nowrap;">${montoBs}</td>
                                            <td style="text-align: right; color: #e2e8f0; padding: 6px 8px; white-space: nowrap;">${montoUSD}</td>
                                            <td style="text-align: right; font-weight: bold; color: #ffffff; padding: 6px 8px; white-space: nowrap;">${equivalenteUSD}</td>
                                            <td style="text-align: center; padding: 6px 8px; white-space: nowrap;">
                                                <span class="material-symbols-outlined edit-pay-btn" data-id="${p.id}" style="color: #63b3ed; cursor: pointer; font-size: 1rem; margin-right: 4px;" title="Editar Pago">edit</span>
                                                <span class="material-symbols-outlined delete-pay-btn" data-id="${p.id}" style="color: #f87171; cursor: pointer; font-size: 1rem; font-weight: bold;" title="Eliminar Pago">delete</span>
                                            </td>
                                        </tr>
                                    `;
                                }).join('')}
                            </tbody>
                        </table>
                    ` : '<p style="color: #a0aec0; font-size: 0.85rem; margin-bottom: 1rem;">No hay pagos registrados para esta factura.</p>'}
                </div>
                
                <div style="border-top: 1px solid rgba(255,255,255,0.1); padding-top: 1rem; text-align: right;">
                    <div style="font-size: 0.9rem; color: #a0aec0;">Subtotal: $ ${fmt(sale.subtotal || sale.totalUSD)}</div>
                    <div style="font-size: 1.2rem; font-weight: bold; color: #ffffff; margin-top: 0.5rem;">Total Factura: $ ${fmt(sale.totalUSD)}</div>
                    <div style="font-size: 1rem; font-weight: bold; color: #ef4444; margin-top: 0.25rem;">Resta por Pagar: $ ${fmt(sale.remainingUSD || 0)}</div>
                    <div style="font-size: 0.9rem; color: #a0aec0;">Total Bs (Al cambio de hoy): Bs. ${fmt((sale.remainingUSD || 0) * currentBcvRate)}</div>
                    ${referencesHtml}
                </div>
            </div>

            <!-- ====== MOBILE VIEWS (Ticket / Obsidian Metric) ====== -->
            <div class="mobile-only-modal">
                <!-- Mobile Products -->
                <div style="display: flex; align-items: center; justify-content: space-between; border-bottom: 1px solid #363943; padding-bottom: 0.5rem; margin-bottom: 1rem;">
                    <h2 class="obsidian-text-xs" style="margin: 0;">Productos</h2>
                    <div style="display: flex; gap: 1rem;" class="obsidian-text-xs">
                        <span style="width: 3rem; text-align: center; margin: 0;">Cant.</span>
                        <span style="width: 4rem; text-align: right; margin: 0;">Total</span>
                    </div>
                </div>
                
                <div style="display: flex; flex-direction: column; gap: 1rem; margin-bottom: 2rem;">
                    ${sale.items ? sale.items.map(item => `
                        <div style="display: flex; justify-content: space-between; align-items: center;">
                            <div style="flex: 1; padding-right: 1rem;">
                                <p style="font-size: 14px; font-weight: 500; color: #ffffff; margin: 0;">${item.name}</p>
                                <p style="font-size: 12px; color: #8b919d; margin: 2px 0 0 0;">P.U: $ ${fmt(item.price)}</p>
                            </div>
                            <div style="display: flex; align-items: center; gap: 1rem;">
                                <span style="width: 3rem; text-align: center; font-size: 14px; font-weight: 600; color: #c1c7d3;">${fmt(item.qty)}</span>
                                <span style="width: 4rem; text-align: right; font-size: 14px; font-weight: 700; color: #ffffff;">$ ${fmt(item.price * item.qty)}</span>
                            </div>
                        </div>
                    `).join('') : '<p style="color: #8b919d; text-align: center; font-size: 14px;">No hay items</p>'}
                </div>

                <!-- Mobile Payments -->
                <div style="margin-bottom: 2rem;">
                    <h2 class="obsidian-text-xs" style="margin-bottom: 0.75rem;">Pagos Recibidos</h2>
                    <div class="mobile-payments-table-container" style="overflow-x: auto;">
                        <table style="width: 100%; text-align: left; border-collapse: collapse; min-width: 400px;">
                            <thead style="border-bottom: 1px solid #363943;">
                                <tr class="obsidian-text-xs" style="font-size: 10px;">
                                    <th style="padding-bottom: 0.5rem; padding-right: 0.25rem; font-weight: 700;">Fecha</th>
                                    <th style="padding-bottom: 0.5rem; padding-right: 0.25rem; font-weight: 700;">Método</th>
                                    <th style="padding-bottom: 0.5rem; padding-right: 0.25rem; text-align: right; font-weight: 700;">Bs.</th>
                                    <th style="padding-bottom: 0.5rem; padding-right: 0.25rem; text-align: right; font-weight: 700;">$</th>
                                    <th style="padding-bottom: 0.5rem; text-align: right; font-weight: 700;">Eqv.$</th>
                                    <th style="padding-bottom: 0.5rem; text-align: center; font-weight: 700;">Acc.</th>
                                </tr>
                            </thead>
                            <tbody style="border-bottom: 1px solid rgba(54, 57, 67, 0.3);">
                                ${salePayments.length > 0 ? salePayments.map(p => {
                                    const isBs = p.currency === 'BS' || p.currency === 'Bs';
                                    const amount = p.amount || 0;
                                    const rate = p.bcvRate || currentBcvRate;
                                    
                                    let montoBs = '-';
                                    let montoUSD = '-';
                                    let equivalenteUSD = '-';
                                    
                                    if (isBs) {
                                        montoBs = `Bs. ${fmt(amount)}`;
                                        equivalenteUSD = `$ ${fmt(amount / rate)}`;
                                    } else {
                                        montoUSD = `$ ${fmt(amount)}`;
                                    }

                                    return `
                                        <tr style="font-size: 11px; color: #c1c7d3; border-bottom: 1px solid rgba(54, 57, 67, 0.3);">
                                            <td style="padding: 0.5rem 0.25rem 0.5rem 0; white-space: nowrap;">${p.date ? formatDateToDDMMYYYY(p.date) : 'N/A'}</td>
                                            <td style="padding: 0.5rem 0.25rem 0.5rem 0; text-transform: uppercase; white-space: nowrap; max-width: 60px; overflow: hidden; text-overflow: ellipsis;">${p.method.replace('PAGO_MOVIL', 'P.MOVIL')}</td>
                                            <td style="padding: 0.5rem 0.25rem 0.5rem 0; text-align: right; white-space: nowrap;">${montoBs}</td>
                                            <td style="padding: 0.5rem 0.25rem 0.5rem 0; text-align: right; white-space: nowrap;">${montoUSD}</td>
                                            <td style="padding: 0.5rem 0; text-align: right; font-weight: bold; color: #ffffff; white-space: nowrap;">${equivalenteUSD}</td>
                                            <td style="padding: 0.5rem 0; text-align: center; white-space: nowrap;">
                                                <span class="material-symbols-outlined edit-pay-btn" data-id="${p.id}" style="color: #63b3ed; cursor: pointer; font-size: 1rem; margin-right: 4px;">edit</span>
                                                <span class="material-symbols-outlined delete-pay-btn" data-id="${p.id}" style="color: #f87171; cursor: pointer; font-size: 1rem; font-weight: bold;">delete</span>
                                            </td>
                                        </tr>
                                    `;
                                }).join('') : '<tr><td colspan="6" style="padding: 1rem 0; text-align: center; font-size: 12px; color: #8b919d;">No hay pagos registrados para esta factura.</td></tr>'}
                            </tbody>
                        </table>
                    </div>
                </div>

                <!-- Mobile Footer -->
                <div style="background: #181b24; border-top: 1px solid #363943; padding: 1.5rem; margin: 0 -1.5rem -1.5rem -1.5rem; border-radius: 0 0 4px 4px; display: flex; flex-direction: column; gap: 0.75rem;">
                    <div style="display: flex; justify-content: space-between; align-items: center; color: #8b919d;">
                        <span style="font-size: 14px;">Subtotal:</span>
                        <span style="font-size: 14px; font-weight: 500;">$ ${fmt(sale.subtotal || sale.totalUSD)}</span>
                    </div>
                    <div style="display: flex; justify-content: space-between; align-items: center; color: #ffffff;">
                        <span style="font-size: 18px; font-weight: 700;">Total Factura:</span>
                        <span style="font-size: 24px; font-weight: 900;">$ ${fmt(sale.totalUSD)}</span>
                    </div>
                    <div style="display: flex; justify-content: space-between; align-items: center;">
                        <span style="font-size: 14px; font-weight: 700; color: #f87171;">Resta por Pagar:</span>
                        <span style="font-size: 18px; font-weight: 700; color: #f87171;">$ ${fmt(sale.remainingUSD || 0)}</span>
                    </div>
                    <div style="padding-top: 0.5rem; text-align: right; border-top: 1px solid rgba(54, 57, 67, 0.5);">
                        <p style="font-size: 12px; color: #8b919d; margin: 0;">
                            Total Bs (Al cambio de hoy): 
                            <span style="color: #c1c7d3; font-weight: 600; display: block; margin-top: 2px;">Bs. ${fmt((sale.remainingUSD || 0) * currentBcvRate)}</span>
                        </p>
                        ${referencesMobileHtml}
                    </div>
                </div>
            </div>
        </div>
    `;
    
    document.body.appendChild(modal);
    
    modal.querySelector('#closeModalBtn').addEventListener('click', () => {
        modal.remove();
    });
    
    modal.addEventListener('click', (e) => {
        if (e.target === modal) modal.remove();
    });
    
    // Attach event listeners for payment actions
    modal.querySelectorAll('.edit-pay-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const payId = btn.dataset.id;
            const paymentData = salePayments.find(p => p.id === payId);
            if (paymentData) {
                modal.remove(); // Close detail modal first
                showPaymentModal(sale, () => {
                    showSaleDetail(sale); // Re-open after edit
                }, paymentData);
            }
        });
    });

    modal.querySelectorAll('.delete-pay-btn').forEach(btn => {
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

                        // 1. Delete payment doc
                        await deleteDoc(doc(db, "businesses", businessId, "payments", payId));

                        // 2. Update sale remaining USD
                        const saleRef = doc(db, "businesses", businessId, "sales", sale.id);
                        const qRemaining = query(collection(db, "businesses", businessId, "payments"), where("saleId", "==", sale.id));
                        const remainingSnap = await getDocs(qRemaining);
                        
                        let newRemainingUSD, newStatus;
                        if (remainingSnap.empty) {
                            newRemainingUSD = sale.totalUSD || 0;
                            newStatus = 'credito';
                        } else {
                            newRemainingUSD = Math.min((sale.remainingUSD || 0) + paymentUSD, sale.totalUSD || 0);
                            const isFullyUnpaid = Math.abs(newRemainingUSD - (sale.totalUSD || 0)) < 0.02;
                            newStatus = newRemainingUSD <= 0.01 ? 'facturado' : (isFullyUnpaid ? 'credito' : 'abono');
                        }

                        await updateDoc(saleRef, {
                            remainingUSD: newRemainingUSD,
                            status: newStatus
                        });

                        // 3. Update local state and refresh modal
                        sale.remainingUSD = newRemainingUSD;
                        sale.status = newStatus;
                        showCustomAlert("Éxito", "Pago eliminado exitosamente.");
                        modal.remove();
                        showSaleDetail(sale); // Re-open to refresh data
                    } catch (error) {
                        console.error("Error al eliminar pago:", error);
                        showCustomAlert("Error", "Ocurrió un error al eliminar el pago.");
                    }
                });
            }
        });
    });
}

function fmt(val) {
    return parseFloat(val || 0).toLocaleString('es-VE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
