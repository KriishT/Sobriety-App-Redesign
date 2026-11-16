"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __asyncValues = (this && this.__asyncValues) || function (o) {
    if (!Symbol.asyncIterator) throw new TypeError("Symbol.asyncIterator is not defined.");
    var m = o[Symbol.asyncIterator], i;
    return m ? m.call(o) : (o = typeof __values === "function" ? __values(o) : o[Symbol.iterator](), i = {}, verb("next"), verb("throw"), verb("return"), i[Symbol.asyncIterator] = function () { return this; }, i);
    function verb(n) { i[n] = o[n] && function (v) { return new Promise(function (resolve, reject) { v = o[n](v), settle(resolve, reject, v.done, v.value); }); }; }
    function settle(resolve, reject, d, v) { Promise.resolve(v).then(function(v) { resolve({ value: v, done: d }); }, reject); }
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.getEmpaticaCsv = exports.ensureUserWithEmail = exports.fetchEmpaticaData = exports.refetchSession = void 0;
const client_s3_1 = require("@aws-sdk/client-s3");
const admin = __importStar(require("firebase-admin"));
const params_1 = require("firebase-functions/params");
const https_1 = require("firebase-functions/v2/https");
const scheduler_1 = require("firebase-functions/v2/scheduler");
const stream_1 = require("stream");
admin.initializeApp();
const db = admin.firestore();
const awsKeyId = (0, params_1.defineSecret)('AWS_ACCESS_KEY_ID');
const awsSecretKey = (0, params_1.defineSecret)('AWS_SECRET_ACCESS_KEY');
const BUCKET = 'empatica-us-east-1-prod-data';
const REGION = 'us-east-1';
// ─── Timing constants ─────────────────────────────────────────────────────────
const TEN_MIN_MS = 10 * 60 * 1000;
const BUFFER_MS = 2 * 60 * 1000; // wait 2 min after upload before fetching
const GIVE_UP_MS = 3 * 60 * 60 * 1000; // give up after 3 hours
// ─── Metrics per game ─────────────────────────────────────────────────────────
const METRICS_BY_GAME = {
    single_leg_stand: ['pulse-rate', 'accelerometers-std', 'activity-intensity', 'body-position'],
    walk_and_turn: ['pulse-rate', 'accelerometers-std', 'step-counts', 'activity-intensity'],
};
const METRIC_VALUE_KIND = {
    'pulse-rate': 'numeric',
    'accelerometers-std': 'numeric',
    'step-counts': 'numeric',
    'activity-intensity': 'categorical',
    'body-position': 'dual-categorical',
};
// ─── Timing helpers ───────────────────────────────────────────────────────────
/**
 * Given a game's start time, returns the two UTC timestamps at which we should
 * fetch S3 data:
 *   first  = the 10-min upload mark immediately after the game started + 2 min buffer
 *   second = the following 10-min upload mark + 2 min buffer
 *
 * Example: game starts 09:28
 *   nextUpload = 09:30
 *   first      = 09:32   ← fetch, store as 'partial'
 *   second     = 09:42   ← fetch again, overwrite as 'fetched' (more accurate)
 */
function getUploadBoundaries(gameStartIso) {
    const startMs = new Date(gameStartIso).getTime();
    const startMinMs = Math.floor(startMs / 60000) * 60000;
    // Next 10-minute boundary strictly after the game started
    const nextUpload = Math.ceil((startMinMs + 1) / TEN_MIN_MS) * TEN_MIN_MS;
    return {
        first: nextUpload + BUFFER_MS,
        second: nextUpload + TEN_MIN_MS + BUFFER_MS,
    };
}
// ─── S3 helpers ───────────────────────────────────────────────────────────────
async function streamToString(body) {
    var _a, e_1, _b, _c;
    if (body instanceof stream_1.Readable) {
        const chunks = [];
        try {
            for (var _d = true, body_1 = __asyncValues(body), body_1_1; body_1_1 = await body_1.next(), _a = body_1_1.done, !_a; _d = true) {
                _c = body_1_1.value;
                _d = false;
                const chunk = _c;
                chunks.push(Buffer.from(chunk));
            }
        }
        catch (e_1_1) { e_1 = { error: e_1_1 }; }
        finally {
            try {
                if (!_d && !_a && (_b = body_1.return)) await _b.call(body_1);
            }
            finally { if (e_1) throw e_1.error; }
        }
        return Buffer.concat(chunks).toString('utf-8');
    }
    if (typeof body.text === 'function')
        return body.text();
    throw new Error('Unexpected S3 body type');
}
// function parseCSV(text: string): MinuteRow[] {
//   const lines = text.trim().split('\n').slice(1);
//   const rows: MinuteRow[] = [];
//   for (const line of lines) {
//     const cols = line.split(',').map(v => v.trim());
//     if (cols.length < 4 || cols[3] === '') continue;
//     const ts  = Number(cols[0]);
//     const val = Number(cols[3]);
//     if (!isNaN(ts) && !isNaN(val)) rows.push({ timestamp: ts, datetime: cols[1], value: val });
//   }
//   return rows;
// }
function parseCSV(text, metric) {
    var _a;
    const lines = text.trim().split('\n').slice(1);
    const rows = [];
    const kind = (_a = METRIC_VALUE_KIND[metric]) !== null && _a !== void 0 ? _a : 'numeric';
    for (const line of lines) {
        const cols = line.split(',').map((v) => v.trim());
        if (cols.length < 4)
            continue;
        const ts = Number(cols[0]);
        if (isNaN(ts))
            continue;
        if (kind === 'dual-categorical') {
            const left = cols[3];
            const right = cols[4];
            if (!left && !right)
                continue;
            rows.push({ timestamp: ts, datetime: cols[1], valueLeft: left || null, valueRight: right || null });
        }
        else if (kind === 'categorical') {
            const raw = cols[3];
            if (!raw)
                continue;
            rows.push({ timestamp: ts, datetime: cols[1], value: raw });
        }
        else {
            const raw = cols[3];
            if (!raw)
                continue;
            const val = Number(raw);
            if (isNaN(val))
                continue;
            rows.push({ timestamp: ts, datetime: cols[1], value: val });
        }
    }
    return rows;
}
async function fetchMetric(s3, cfg, dateStr, metric, startMs, endMs) {
    const key = `v2/${cfg.orgId}/${cfg.siteId}/${cfg.participantId}/participant_data/` +
        `${dateStr}/${cfg.deviceId}/digital_biomarkers/aggregated_per_minute/` +
        `${cfg.subjectId}_${dateStr}_${metric}.csv`;
    try {
        const res = await s3.send(new client_s3_1.GetObjectCommand({ Bucket: BUCKET, Key: key }));
        const text = await streamToString(res.Body);
        return parseCSV(text, metric).filter(r => r.timestamp >= startMs && r.timestamp <= endMs);
    }
    catch (e) {
        if (e.name === 'NoSuchKey')
            return [];
        throw e;
    }
}
/**
 * Fetches all configured metrics for a game and returns them keyed by
 * snake_case metric name. Returns an empty object if no rows found at all.
 *
 * For session games we only have a start time, so endMs = startMinute + 2 min
 * to cover the game window (games are ≤ 30 s so they span at most 2 minutes).
 */
async function fetchGameMetrics(s3, cfg, gameType, startIso, endIso) {
    const startMs = new Date(startIso).getTime();
    const startMinMs = Math.floor(startMs / 60000) * 60000;
    const endMs = endIso
        ? new Date(endIso).getTime()
        : startMinMs + 60000; // 1-minute window — only the minute the game was played
    const dateStr = new Date(startIso).toISOString().slice(0, 10);
    const metrics = METRICS_BY_GAME[gameType];
    if (!metrics)
        return {}; // game type has no Empatica data
    const result = {};
    let hasData = false;
    for (const metric of metrics) {
        // Use startMinMs (floor to minute) so rows timestamped at the start of the
        // game's minute (e.g. 05:41:00 for a game starting at 05:41:54) are included.
        const rows = await fetchMetric(s3, cfg, dateStr, metric, startMinMs, endMs);
        result[metric.replace(/-/g, '_')] = rows;
        if (rows.length > 0)
            hasData = true;
    }
    return hasData ? result : {};
}
// ─── Individual game_results processing ──────────────────────────────────────
async function processIndividualGames(s3, now) {
    const snap = await db.collection('game_results')
        .where('empaticaStatus', 'in', ['pending', 'partial'])
        .get();
    console.log(`[Empatica/individual] ${snap.size} record(s) to check`);
    for (const doc of snap.docs) {
        const d = doc.data();
        const startIso = d.empaticaStartTime;
        const endIso = d.empaticaEndTime;
        const status = d.empaticaStatus;
        const gameType = d.gameType;
        const boundaries = getUploadBoundaries(startIso);
        const startMs = new Date(startIso).getTime();
        if (now - startMs > GIVE_UP_MS) {
            await doc.ref.update({ empaticaStatus: 'unavailable' });
            console.log(`[Empatica/individual] ${doc.id} — giving up (> 3 h old)`);
            continue;
        }
        const cfg = {
            orgId: d.empaticaOrgId,
            siteId: d.empaticaSiteId,
            participantId: d.empaticaParticipantId,
            deviceId: d.empaticaDeviceId,
            subjectId: d.empaticaSubjectId,
        };
        try {
            if (status === 'pending' && now >= boundaries.first) {
                const data = await fetchGameMetrics(s3, cfg, gameType, startIso, endIso);
                if (Object.keys(data).length > 0) {
                    await doc.ref.update({
                        empaticaStatus: 'partial',
                        empaticaData: data,
                        empaticaFirstFetchAt: admin.firestore.FieldValue.serverTimestamp(),
                    });
                    console.log(`[Empatica/individual] ${doc.id} (${gameType}) — first fetch done`);
                }
                else {
                    console.log(`[Empatica/individual] ${doc.id} (${gameType}) — no data yet, will retry`);
                }
            }
            else if (status === 'partial' && now >= boundaries.second) {
                const data = await fetchGameMetrics(s3, cfg, gameType, startIso, endIso);
                // Always mark fetched at second window — overwrite data if better, keep old if not
                await doc.ref.update(Object.assign(Object.assign({ empaticaStatus: 'fetched' }, (Object.keys(data).length > 0 ? { empaticaData: data } : {})), { empaticaFetchedAt: admin.firestore.FieldValue.serverTimestamp() }));
                console.log(`[Empatica/individual] ${doc.id} (${gameType}) — second fetch done (final)`);
            }
        }
        catch (e) {
            console.error(`[Empatica/individual] ${doc.id} error:`, e);
        }
    }
}
// ─── Full session processing ──────────────────────────────────────────────────
async function processSessionGames(s3, now) {
    var _a, _b, _c;
    const snap = await db.collection('sessions')
        .where('empaticaSessionStatus', 'in', ['pending', 'partial'])
        .get();
    console.log(`[Empatica/session] ${snap.size} session(s) to check`);
    for (const sessionDoc of snap.docs) {
        const d = sessionDoc.data();
        const gameTimes = ((_a = d.gameTimes) !== null && _a !== void 0 ? _a : {});
        const games = ((_b = d.games) !== null && _b !== void 0 ? _b : {});
        const cfg = {
            orgId: d.empaticaOrgId,
            siteId: d.empaticaSiteId,
            participantId: d.empaticaParticipantId,
            deviceId: d.empaticaDeviceId,
            subjectId: d.empaticaSubjectId,
        };
        // Firestore dot-notation updates so we only touch changed game fields
        const updates = {};
        for (const [gameType, startIso] of Object.entries(gameTimes)) {
            // Skip games that don't produce Empatica watch data
            if (!METRICS_BY_GAME[gameType])
                continue;
            const gameData = (_c = games[gameType]) !== null && _c !== void 0 ? _c : {};
            const status = gameData.empaticaStatus;
            if (!status || status === 'fetched' || status === 'unavailable')
                continue;
            const boundaries = getUploadBoundaries(startIso);
            const startMs = new Date(startIso).getTime();
            if (now - startMs > GIVE_UP_MS) {
                updates[`games.${gameType}.empaticaStatus`] = 'unavailable';
                console.log(`[Empatica/session] ${sessionDoc.id} / ${gameType} — giving up`);
                continue;
            }
            try {
                if (status === 'pending' && now >= boundaries.first) {
                    const data = await fetchGameMetrics(s3, cfg, gameType, startIso);
                    if (Object.keys(data).length > 0) {
                        updates[`games.${gameType}.empaticaStatus`] = 'partial';
                        updates[`games.${gameType}.empaticaData`] = data;
                        console.log(`[Empatica/session] ${sessionDoc.id} / ${gameType} — first fetch done`);
                    }
                    else {
                        console.log(`[Empatica/session] ${sessionDoc.id} / ${gameType} — no data yet`);
                    }
                }
                else if (status === 'partial' && now >= boundaries.second) {
                    const data = await fetchGameMetrics(s3, cfg, gameType, startIso);
                    updates[`games.${gameType}.empaticaStatus`] = 'fetched';
                    if (Object.keys(data).length > 0) {
                        updates[`games.${gameType}.empaticaData`] = data;
                    }
                    console.log(`[Empatica/session] ${sessionDoc.id} / ${gameType} — second fetch done (final)`);
                }
            }
            catch (e) {
                console.error(`[Empatica/session] ${sessionDoc.id} / ${gameType} error:`, e);
            }
        }
        if (Object.keys(updates).length === 0)
            continue;
        // Recalculate top-level status based only on empatica-relevant games
        const empaticaGameTypes = Object.keys(gameTimes).filter(gt => METRICS_BY_GAME[gt]);
        const mergedStatuses = empaticaGameTypes.map(gt => {
            var _a;
            const updatedStatus = updates[`games.${gt}.empaticaStatus`];
            return updatedStatus !== null && updatedStatus !== void 0 ? updatedStatus : (_a = games[gt]) === null || _a === void 0 ? void 0 : _a.empaticaStatus;
        });
        const allDone = mergedStatuses.length > 0 && mergedStatuses.every(s => s === 'fetched' || s === 'unavailable');
        const anyPartial = mergedStatuses.some(s => s === 'partial');
        updates['empaticaSessionStatus'] = allDone ? 'fetched' : anyPartial ? 'partial' : 'pending';
        await sessionDoc.ref.update(updates);
        console.log(`[Empatica/session] ${sessionDoc.id} — saved updates, session status: ${updates['empaticaSessionStatus']}`);
    }
}
// ─── Manual force-refetch (HTTP) ─────────────────────────────────────────────
// POST /refetchSession  { sessionId: "..." }
// Header: Authorization: Bearer <Firebase ID token>
// Ignores the 3-hour give-up timer so old sessions can be retried after a
// device-ID or config fix.
//
// Access: the caller must be signed in, and must either own the session
// (token uid === session.userUid) or carry the `admin: true` custom claim.
exports.refetchSession = (0, https_1.onRequest)({ secrets: [awsKeyId, awsSecretKey], region: 'us-central1' }, async (req, res) => {
    var _a, _b, _c;
    if (req.method !== 'POST') {
        res.status(405).send('POST only');
        return;
    }
    const authHeader = (_a = req.get('Authorization')) !== null && _a !== void 0 ? _a : '';
    const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!idToken) {
        res.status(401).send('missing bearer token');
        return;
    }
    let caller;
    try {
        caller = await admin.auth().verifyIdToken(idToken);
    }
    catch (_d) {
        res.status(401).send('invalid token');
        return;
    }
    const { sessionId } = ((_b = req.body) !== null && _b !== void 0 ? _b : {});
    if (typeof sessionId !== 'string' || !/^[A-Za-z0-9]{1,64}$/.test(sessionId)) {
        res.status(400).send('missing or invalid sessionId');
        return;
    }
    const sessionDoc = await db.collection('sessions').doc(sessionId).get();
    if (!sessionDoc.exists) {
        res.status(404).send('session not found');
        return;
    }
    const d = sessionDoc.data();
    if (d.userUid !== caller.uid && caller.admin !== true) {
        res.status(403).send('forbidden');
        return;
    }
    const s3 = new client_s3_1.S3Client({
        region: REGION,
        credentials: { accessKeyId: awsKeyId.value(), secretAccessKey: awsSecretKey.value() },
    });
    const gameTimes = ((_c = d.gameTimes) !== null && _c !== void 0 ? _c : {});
    const cfg = {
        orgId: d.empaticaOrgId,
        siteId: d.empaticaSiteId,
        participantId: d.empaticaParticipantId,
        deviceId: d.empaticaDeviceId,
        subjectId: d.empaticaSubjectId,
    };
    const updates = {};
    const results = {};
    for (const [gameType, startIso] of Object.entries(gameTimes)) {
        if (!METRICS_BY_GAME[gameType])
            continue;
        try {
            const data = await fetchGameMetrics(s3, cfg, gameType, startIso); // no endIso → uses game-minute + 1 min window
            const hasData = Object.keys(data).length > 0;
            updates[`games.${gameType}.empaticaStatus`] = hasData ? 'fetched' : 'unavailable';
            if (hasData)
                updates[`games.${gameType}.empaticaData`] = data;
            results[gameType] = hasData ? `fetched (${Object.keys(data).map(k => `${k}:${data[k].length}rows`).join(', ')})` : 'no data';
        }
        catch (e) {
            results[gameType] = `error: ${e}`;
        }
    }
    const allDone = Object.keys(gameTimes)
        .filter(gt => METRICS_BY_GAME[gt])
        .every(gt => {
        const s = updates[`games.${gt}.empaticaStatus`];
        return s === 'fetched' || s === 'unavailable';
    });
    updates['empaticaSessionStatus'] = allDone ? 'fetched' : 'partial';
    updates['empaticaFetchedAt'] = admin.firestore.FieldValue.serverTimestamp();
    await sessionDoc.ref.update(updates);
    res.json({ ok: true, sessionId, cfg, results });
});
// ─── Scheduled entry point ────────────────────────────────────────────────────
exports.fetchEmpaticaData = (0, scheduler_1.onSchedule)({
    schedule: 'every 5 minutes',
    secrets: [awsKeyId, awsSecretKey],
    timeoutSeconds: 120,
    region: 'us-central1',
}, async () => {
    const s3 = new client_s3_1.S3Client({
        region: REGION,
        credentials: {
            accessKeyId: awsKeyId.value(),
            secretAccessKey: awsSecretKey.value(),
        },
    });
    const now = Date.now();
    await processIndividualGames(s3, now);
    await processSessionGames(s3, now);
});
// ─── Email-only auth helper ───────────────────────────────────────────────────
// Ensures the account exists with the app's fixed password so the client can
// sign in with signInWithEmailAndPassword. Only called when direct sign-in
// fails (new user or account created with a different password).
// Uses updateUser/createUser — no Service Account Token Creator role needed.
const APP_PASSWORD = 'sobriety-app-participant';
exports.ensureUserWithEmail = (0, https_1.onCall)(async (request) => {
    var _a;
    const raw = (_a = request.data) === null || _a === void 0 ? void 0 : _a.email;
    const email = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    if (!email)
        throw new https_1.HttpsError('invalid-argument', 'Email is required.');
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        throw new https_1.HttpsError('invalid-argument', 'Invalid email address.');
    }
    try {
        const user = await admin.auth().getUserByEmail(email);
        // User exists but sign-in failed — reset password to app default
        await admin.auth().updateUser(user.uid, { password: APP_PASSWORD });
        console.log(`[Auth] Reset password for existing user: ${email}`);
    }
    catch (e) {
        if ((e === null || e === void 0 ? void 0 : e.code) === 'auth/user-not-found') {
            await admin.auth().createUser({ email, password: APP_PASSWORD });
            console.log(`[Auth] Created new user: ${email}`);
        }
        else {
            console.error(`[Auth] ensureUserWithEmail error for ${email}:`, e);
            throw e;
        }
    }
    return { success: true };
});
// ─── Authenticated Empatica CSV proxy ─────────────────────────────────────────
// Lets the app read the watch's per-minute CSVs WITHOUT shipping AWS keys inside
// the app bundle. The caller must be signed in; the S3 key is built server-side
// from validated parts, so only the five biomarker CSV types can be read.
const ALLOWED_METRICS = new Set(Object.keys(METRIC_VALUE_KIND));
const ID_PART = /^[A-Za-z0-9._-]{1,64}$/;
const DATE_PART = /^\d{4}-\d{2}-\d{2}$/;
exports.getEmpaticaCsv = (0, https_1.onCall)({ secrets: [awsKeyId, awsSecretKey], region: 'us-central1' }, async (request) => {
    var _a;
    if (!request.auth)
        throw new https_1.HttpsError('unauthenticated', 'Sign in required.');
    const { orgId, siteId, participantId, deviceId, subjectId, dateStr, metric } = ((_a = request.data) !== null && _a !== void 0 ? _a : {});
    const idParts = [orgId, siteId, participantId, deviceId, subjectId];
    if (!idParts.every(p => typeof p === 'string' && ID_PART.test(p))
        || typeof dateStr !== 'string' || !DATE_PART.test(dateStr)
        || typeof metric !== 'string' || !ALLOWED_METRICS.has(metric)) {
        throw new https_1.HttpsError('invalid-argument', 'Invalid Empatica request.');
    }
    const key = `v2/${orgId}/${siteId}/${participantId}/participant_data/` +
        `${dateStr}/${deviceId}/digital_biomarkers/aggregated_per_minute/` +
        `${subjectId}_${dateStr}_${metric}.csv`;
    const s3 = new client_s3_1.S3Client({
        region: REGION,
        credentials: { accessKeyId: awsKeyId.value(), secretAccessKey: awsSecretKey.value() },
    });
    try {
        const res = await s3.send(new client_s3_1.GetObjectCommand({ Bucket: BUCKET, Key: key }));
        return { csv: await streamToString(res.Body) };
    }
    catch (e) {
        const name = e.name;
        if (name === 'NoSuchKey' || name === 'AccessDenied')
            return { csv: null };
        console.error('[getEmpaticaCsv] S3 error:', e);
        throw new https_1.HttpsError('internal', 'Could not read Empatica data.');
    }
});
//# sourceMappingURL=index.js.map