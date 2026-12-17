const admin = require('firebase-admin');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');
const { getAuth } = require('firebase-admin/auth');
const crypto = require('crypto');
const https = require('https');
const fs = require('fs');
const path = require('path');

function syncClockWithGoogle() {
    return new Promise((resolve) => {
        const req = https.request('https://www.googleapis.com', { method: 'HEAD' }, (res) => {
            const dateHeader = res.headers && res.headers.date;
            if (dateHeader) {
                const serverMs = Date.parse(dateHeader);
                const localMs = Date.now();
                const offsetMs = serverMs - localMs;
                if (Math.abs(offsetMs) > 60000) {
                    const OrigDate = Date;
                    const origNow = OrigDate.now.bind(OrigDate);
                    // Compensar desfase de reloj local solo dentro de este script para JWT de Service Account
                    global.Date = class extends OrigDate {
                        constructor(...args) {
                            if (args.length === 0) super(origNow() + offsetMs);
                            else super(...args);
                        }
                        static now() {
                            return origNow() + offsetMs;
                        }
                    };
                    console.log(`⏱️ Reloj compensado para firma OAuth (${Math.round(offsetMs / 60000)} min).`);
                }
            }
            resolve();
        });
        req.on('error', () => resolve());
        req.end();
    });
}

const serviceAccountPath = path.join(__dirname, 'serviceAccountKey.json');

try {
    if (!fs.existsSync(serviceAccountPath)) {
        throw new Error(`El archivo NO existe en: ${serviceAccountPath}`);
    }
    const serviceAccount = JSON.parse(fs.readFileSync(serviceAccountPath, 'utf8'));
    console.log("✅ Service Account Key cargado. Project:", serviceAccount.project_id);
    admin.initializeApp({
        credential: admin.cert(serviceAccount)
    });
} catch (error) {
    console.error("❌ Error cargando Service Account Key:", error.message);
    process.exit(1);
}

const db = getFirestore();
const auth = getAuth();

async function runMigration() {
    await syncClockWithGoogle();
    console.log("Iniciando migración de empleados a Firebase Auth (correo real + contraseña)...");
    const report = [];
    report.push("BusinessId,BusinessName,EmployeeId,EmployeeName,Email,Status,UID,Action");

    let totalLinked = 0;
    let totalSkipped = 0;

    try {
        const businessesSnap = await db.collection('businesses').get();
        console.log(`Encontrados ${businessesSnap.size} negocios.`);

        for (const businessDoc of businessesSnap.docs) {
            const businessData = businessDoc.data();
            const businessId = businessDoc.id;
            const businessName = businessData.name || businessId;

            const employeesSnap = await db.collection(`businesses/${businessId}/employees`).get();

            for (const empDoc of employeesSnap.docs) {
                const empData = empDoc.data();
                const empId = empDoc.id;
                const realEmail = (empData.email || '').trim().toLowerCase();

                if (!realEmail || !realEmail.includes('@') || realEmail.endsWith('@orange-app.local')) {
                    console.warn(`⚠️ [${businessName}] Empleado "${empData.name}" (${empId}) sin correo válido ("${empData.email || ''}"). Saltando.`);
                    totalSkipped++;
                    report.push(`${businessId},"${businessName}",${empId},"${empData.name || ''}","${realEmail}",${empData.status || ''},"",SKIPPED_NO_EMAIL`);
                    continue;
                }

                if (empData.status === 'ELIMINADO') {
                    if (empData.authUid) {
                        await db.collection('user_accounts').doc(empData.authUid).set({
                            businessId,
                            employeeId: empId,
                            email: realEmail,
                            name: empData.name || '',
                            role: 'admin',
                            status: 'ELIMINADO',
                            updatedAt: FieldValue.serverTimestamp()
                        }, { merge: true });
                    }
                    totalSkipped++;
                    continue;
                }

                try {
                    let userRecord = null;
                    let action = '';

                    // 1. Buscar si ya existe usuario Auth con el correo real
                    try {
                        userRecord = await auth.getUserByEmail(realEmail);
                        action = 'EXISTING_REAL_EMAIL';
                    } catch (e) {
                        if (e.code !== 'auth/user-not-found') throw e;
                    }

                    // 2. Si no existe con correo real, ver si tiene un authUid previo con @orange-app.local y actualizarlo
                    if (!userRecord && empData.authUid) {
                        try {
                            const prevUser = await auth.getUser(empData.authUid);
                            if (prevUser && prevUser.email && prevUser.email.endsWith('@orange-app.local')) {
                                const tempPass = crypto.randomBytes(12).toString('hex');
                                userRecord = await auth.updateUser(prevUser.uid, {
                                    email: realEmail,
                                    password: tempPass,
                                    displayName: empData.name || 'Empleado',
                                    emailVerified: false
                                });
                                action = 'UPGRADED_FROM_LOCAL';
                            }
                        } catch (e) {
                            if (e.code !== 'auth/user-not-found') {
                                console.warn(`Aviso actualizando authUid previo (${empData.authUid}):`, e.message);
                            }
                        }
                    }

                    // 3. Si aún no existe, crear nuevo usuario en Firebase Auth con contraseña temporal aleatoria
                    if (!userRecord) {
                        const tempPass = crypto.randomBytes(12).toString('hex');
                        userRecord = await auth.createUser({
                            email: realEmail,
                            password: tempPass,
                            displayName: empData.name || 'Empleado'
                        });
                        action = 'CREATED';
                    }

                    const uid = userRecord.uid;

                    // Custom claims como respaldo
                    await auth.setCustomUserClaims(uid, {
                        businessId,
                        employeeId: empId,
                        role: 'Administrador',
                        businessCode: businessData.businessCode || '',
                        isEmployee: true
                    });

                    // Guardar mapeo en user_accounts/{uid} para reglas Firestore y login directo
                    await db.collection('user_accounts').doc(uid).set({
                        businessId,
                        employeeId: empId,
                        email: realEmail,
                        name: empData.name || '',
                        role: 'admin',
                        status: empData.status || 'ACTIVO',
                        updatedAt: FieldValue.serverTimestamp()
                    }, { merge: true });

                    // Sincronizar documento de empleado
                    await empDoc.ref.update({
                        authUid: uid,
                        email: realEmail,
                        authEmail: realEmail,
                        requirePinChange: false
                    });

                    console.log(`✅ [${businessName}] ${empData.name} <${realEmail}> -> ${uid} (${action})`);
                    report.push(`${businessId},"${businessName}",${empId},"${empData.name || ''}","${realEmail}",${empData.status || 'ACTIVO'},${uid},${action}`);
                    totalLinked++;
                } catch (err) {
                    console.error(`❌ Error migrando ${empData.name} (${realEmail}):`, err.message);
                    report.push(`${businessId},"${businessName}",${empId},"${empData.name || ''}","${realEmail}",${empData.status || ''},"",ERROR:${err.message}`);
                }
            }
        }

        const outputDir = path.join(__dirname, 'output');
        if (!fs.existsSync(outputDir)) fs.mkdirSync(outputDir, { recursive: true });
        const outputPath = path.join(outputDir, 'employees-migration.csv');
        fs.writeFileSync(outputPath, report.join('\n'));

        console.log(`\n🎉 Migración completada. Vinculados: ${totalLinked}, Omitidos: ${totalSkipped}`);
        console.log(`📄 Reporte guardado en: ${outputPath}`);
    } catch (error) {
        console.error("❌ Error durante la migración:", error);
        process.exit(1);
    }
}

runMigration();
