import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  initializeFirestore,
  getFirestore,
  doc,
  setDoc,
  getDoc,
  updateDoc,
  deleteDoc,
  onSnapshot,
  collection,
  addDoc,
  query,
  orderBy,
  limit,
  serverTimestamp,
  Firestore,
  getDocs,
  getDocsFromServer,
  runTransaction,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import { StreamSettings, MatchEvent, ChatMessage, LivePoll, Club, LiveEvent, StreamProvider, DonationQrInfo } from '../types/football';

// Initialize Firebase App
const app = getApps().length === 0 ? initializeApp(firebaseConfig) : getApp();

// Initialize Cloud Firestore with custom databaseId
let dbInstance: Firestore;
try {
  dbInstance = initializeFirestore(
    app,
    {
      experimentalAutoDetectLongPolling: true,
    },
    firebaseConfig.firestoreDatabaseId
  );
} catch {
  dbInstance = getFirestore(app, firebaseConfig.firestoreDatabaseId);
}

export const db = dbInstance;
export const firebaseApp = app;
export const FIREBASE_PROJECT_ID = firebaseConfig.projectId;
export const FIRESTORE_DATABASE_ID = firebaseConfig.firestoreDatabaseId;

// Writes wait for the backend's Firebase Auth sign-in so Firestore rules see an authenticated writer.
let writeGate: Promise<unknown> = Promise.resolve();
export async function waitForFirestoreWriter(): Promise<void> { await writeGate; }
export function setFirestoreWriteGate(gate: Promise<unknown>): void {
  writeGate = gate.catch(() => undefined);
}

/**
 * VALIDATION & BOUNDS LIMITS FOR FIRESTORE SYNCHRONIZATION
 */
export const CLUB_ID_REGEX = /^[a-z0-9_-]{2,32}$/;

export function sanitizeClubId(raw?: string): string {
  if (!raw) return '';
  return raw.toLowerCase().trim().replace(/[^a-z0-9_-]/g, '').slice(0, 32);
}

export function validateScore(score: any, defaultValue = 0): number {
  if (typeof score !== 'number' || isNaN(score)) {
    const parsed = parseInt(String(score), 10);
    if (isNaN(parsed)) return defaultValue;
    return Math.max(0, Math.min(50, parsed));
  }
  return Math.max(0, Math.min(50, Math.round(score)));
}

export function validateMinute(minute: any, defaultValue = 0): number {
  if (typeof minute !== 'number' || isNaN(minute)) {
    const parsed = parseInt(String(minute), 10);
    if (isNaN(parsed)) return defaultValue;
    return Math.max(0, Math.min(130, parsed));
  }
  return Math.max(0, Math.min(130, Math.round(minute)));
}

/**
 * 1. STREAM SETTINGS & M3U8 SIGNALS
 */
export async function saveStreamSettingsToFirebase(settings: Partial<StreamSettings>, operator?: string): Promise<void> {
  await writeGate;
  const ref = doc(db, 'config', 'stream_settings');
  let nextVersion = (settings.version || 0) + 1;
  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      nextVersion = (snap.data()?.version || 0) + 1;
    }
  } catch {}

  const now = Date.now();
  const payload: any = {
    ...settings,
    version: nextVersion,
    updatedAt: now,
    updatedAtIso: new Date(now).toISOString(),
    updatedBy: operator || 'admin',
  };
  if (settings.homeClubId) payload.homeClubId = sanitizeClubId(settings.homeClubId);
  if (settings.awayClubId) payload.awayClubId = sanitizeClubId(settings.awayClubId);
  if (settings.title) payload.title = settings.title.trim().slice(0, 120);
  if (settings.tournamentName) payload.tournamentName = settings.tournamentName.trim().slice(0, 80);
  if (settings.stadiumName) payload.stadiumName = settings.stadiumName.trim().slice(0, 80);
  if (settings.altitudeMeters !== undefined) {
    payload.altitudeMeters = Math.max(0, Math.min(6000, Number(settings.altitudeMeters) || 0));
  }
  if (settings.donationQr) {
    payload.donationQr = {
      imageUrl: settings.donationQr.imageUrl || '',
      instructions: settings.donationQr.instructions || '',
      updatedAt: settings.donationQr.updatedAt || now,
    };
  }
  try {
    await setDoc(ref, payload, { merge: true });
  } catch (err: any) {
    if (err?.code !== 'permission-denied') {
      console.warn('[Firebase] Advertencia al persistir configuración de señal en Firestore:', err);
    }
  }
}

export async function getStreamSettingsFromFirebase(): Promise<Partial<StreamSettings> | null> {
  try {
    const ref = doc(db, 'config', 'stream_settings');
    const snap = await getDoc(ref);
    if (snap.exists()) {
      return snap.data() as Partial<StreamSettings>;
    }
  } catch (err) {
    console.warn('[Firebase] Error al leer configuración de transmisión:', err);
  }
  return null;
}

export function subscribeStreamSettingsFirebase(
  callback: (settings: Partial<StreamSettings>) => void
): () => void {
  try {
    const ref = doc(db, 'config', 'stream_settings');
    return onSnapshot(
      ref,
      (snap) => {
        if (snap.exists()) {
          callback(snap.data() as Partial<StreamSettings>);
        }
      },
      (error) => {
        console.warn('[Firebase] Error en snapshot de transmisión:', error);
      }
    );
  } catch {
    return () => {};
  }
}

/**
 * 1.1 GESTIÓN Y PERSISTENCIA OFICIAL DEL CÓDIGO QR DE DONACIONES EN FIREBASE
 */
export async function saveDonationQrToFirebase(
  qr: DonationQrInfo,
  operator = 'admin'
): Promise<DonationQrInfo> {
  await writeGate;
  const now = Date.now();
  const cleanPayload: DonationQrInfo = {
    imageUrl: typeof qr.imageUrl === 'string' ? qr.imageUrl.trim() : '',
    instructions: typeof qr.instructions === 'string' ? qr.instructions.trim().slice(0, 500) : '',
    updatedAt: now,
  };

  // 1. Guardar en documento dedicado oficial /config/donation_qr
  const qrRef = doc(db, 'config', 'donation_qr');
  await setDoc(
    qrRef,
    {
      ...cleanPayload,
      updatedAtIso: new Date(now).toISOString(),
      updatedBy: operator,
    },
    { merge: true }
  );

  // 2. Sincronizar en /config/stream_settings para consistencia total en toda la app
  try {
    const streamRef = doc(db, 'config', 'stream_settings');
    await setDoc(
      streamRef,
      {
        donationQr: cleanPayload,
        updatedAt: now,
        updatedBy: operator,
      },
      { merge: true }
    );
  } catch (err) {
    console.warn('[Firebase] Advertencia sincronizando donationQr en stream_settings:', err);
  }

  return cleanPayload;
}

export async function getDonationQrFromFirebase(): Promise<DonationQrInfo | null> {
  try {
    const qrRef = doc(db, 'config', 'donation_qr');
    const qrSnap = await getDoc(qrRef);
    if (qrSnap.exists()) {
      const data = qrSnap.data();
      return {
        imageUrl: data.imageUrl || '',
        instructions: data.instructions || '',
        updatedAt: data.updatedAt || Date.now(),
      };
    }

    // Fallback: leer desde /config/stream_settings
    const streamRef = doc(db, 'config', 'stream_settings');
    const streamSnap = await getDoc(streamRef);
    if (streamSnap.exists() && streamSnap.data()?.donationQr) {
      return streamSnap.data().donationQr as DonationQrInfo;
    }
  } catch (err) {
    console.warn('[Firebase] Error al leer donationQr de Firestore:', err);
  }
  return null;
}

export function subscribeDonationQrFirebase(
  callback: (qr: DonationQrInfo) => void
): () => void {
  try {
    const qrRef = doc(db, 'config', 'donation_qr');
    return onSnapshot(
      qrRef,
      (snap) => {
        if (snap.exists()) {
          const data = snap.data();
          callback({
            imageUrl: data.imageUrl || '',
            instructions: data.instructions || '',
            updatedAt: data.updatedAt || Date.now(),
          });
        }
      },
      (error) => {
        console.warn('[Firebase] Error en snapshot de donationQr:', error);
      }
    );
  } catch {
    return () => {};
  }
}

/**
 * 2. SCOREBOARD & MATCH TIME
 */
export async function saveScoreboardToFirebase(data: {
  homeScore?: number;
  awayScore?: number;
  matchMinute?: number;
  period?: string;
}, operator?: string): Promise<void> {
  await writeGate;
  const ref = doc(db, 'match', 'scoreboard');
  let nextVersion = 1;
  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      nextVersion = (snap.data()?.version || 0) + 1;
    }
  } catch {}

  const now = Date.now();
  const sanitized: any = {
    version: nextVersion,
    updatedAt: now,
    updatedAtIso: new Date(now).toISOString(),
    updatedBy: operator || 'admin',
  };
  if (data.homeScore !== undefined) {
    sanitized.homeScore = validateScore(data.homeScore);
  }
  if (data.awayScore !== undefined) {
    sanitized.awayScore = validateScore(data.awayScore);
  }
  if (data.matchMinute !== undefined) {
    sanitized.matchMinute = validateMinute(data.matchMinute);
  }
  if (data.period && ['1T', 'Descanso', '2T', 'Tiempo Extra', 'Finalizado', 'Revisión VAR'].includes(data.period)) {
    sanitized.period = data.period;
  }
  await setDoc(ref, sanitized, { merge: true });
}

export function subscribeScoreboardFirebase(
  callback: (data: { homeScore: number; awayScore: number; matchMinute: number; period: string }) => void
): () => void {
  try {
    const ref = doc(db, 'match', 'scoreboard');
    return onSnapshot(
      ref,
      (snap) => {
        if (snap.exists()) {
          callback(snap.data() as any);
        }
      },
      (error) => {
        console.warn('[Firebase] Error en snapshot de marcador:', error);
      }
    );
  } catch {
    return () => {};
  }
}

/**
 * 3. MATCH EVENTS TIMELINE
 */
export async function addMatchEventToFirebase(event: Omit<MatchEvent, 'id'> & { id?: string }): Promise<string> {
  await writeGate;
  const colRef = collection(db, 'events');
  const eventId = event.id || `evt_${Date.now()}`;
  const ref = doc(db, 'events', eventId);
  await setDoc(ref, {
    ...event,
    id: eventId,
    createdAt: Date.now(),
  });
  return eventId;
}

export function subscribeMatchEventsFirebase(
  callback: (events: MatchEvent[]) => void
): () => void {
  try {
    const colRef = collection(db, 'events');
    const q = query(colRef, orderBy('createdAt', 'desc'), limit(50));
    return onSnapshot(
      q,
      (snap) => {
        const events: MatchEvent[] = [];
        snap.forEach((d) => events.push(d.data() as MatchEvent));
        callback(events);
      },
      (error) => {
        console.warn('[Firebase] Error en snapshot de eventos:', error);
      }
    );
  } catch {
    return () => {};
  }
}

export async function getMatchEventsFromFirebase(): Promise<MatchEvent[]> {
  try {
    const colRef = collection(db, 'events');
    const q = query(colRef, orderBy('createdAt', 'desc'), limit(50));
    const snap = await getDocs(q);
    const events: MatchEvent[] = [];
    snap.forEach((d) => events.push(d.data() as MatchEvent));
    return events;
  } catch (err) {
    console.warn('[Firebase] Error al obtener eventos:', err);
    return [];
  }
}

/**
 * 4. LIVE CHAT
 */
export async function sendChatMessageToFirebase(message: Omit<ChatMessage, 'id'>): Promise<string> {
  await writeGate;
  const colRef = collection(db, 'chat');
  const id = `msg_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
  const ref = doc(db, 'chat', id);
  await setDoc(ref, {
    ...message,
    id,
    createdAt: Date.now(),
  });
  return id;
}

export function subscribeChatMessagesFirebase(
  callback: (messages: ChatMessage[]) => void
): () => void {
  try {
    const colRef = collection(db, 'chat');
    const q = query(colRef, orderBy('createdAt', 'desc'), limit(60));
    return onSnapshot(
      q,
      (snap) => {
        const list: ChatMessage[] = [];
        snap.forEach((d) => list.push(d.data() as ChatMessage));
        // Sort chronologically for chat
        list.reverse();
        callback(list);
      },
      (error) => {
        console.warn('[Firebase] Error en snapshot de chat:', error);
      }
    );
  } catch {
    return () => {};
  }
}

export async function getChatMessagesFromFirebase(): Promise<ChatMessage[]> {
  try {
    const colRef = collection(db, 'chat');
    const q = query(colRef, orderBy('createdAt', 'desc'), limit(60));
    const snap = await getDocs(q);
    const messages: ChatMessage[] = [];
    snap.forEach((d) => messages.push(d.data() as ChatMessage));
    return messages.reverse();
  } catch (err) {
    console.warn('[Firebase] Error al obtener mensajes de chat:', err);
    return [];
  }
}

/**
 * 5. LIVE POLL
 */
export async function savePollToFirebase(poll: LivePoll): Promise<void> {
  await writeGate;
  const ref = doc(db, 'polls', 'current');
  await setDoc(ref, {
    ...poll,
    updatedAt: Date.now(),
  });
}

export function subscribePollFirebase(callback: (poll: LivePoll) => void): () => void {
  try {
    const ref = doc(db, 'polls', 'current');
    return onSnapshot(
      ref,
      (snap) => {
        if (snap.exists()) {
          callback(snap.data() as LivePoll);
        }
      },
      (error) => {
        console.warn('[Firebase] Error en snapshot de encuesta:', error);
      }
    );
  } catch {
    return () => {};
  }
}

/**
 * 6. CONFIRMATION LOGS & AUDIT ("para la confirmación y guardar los datos")
 */
export interface ConfirmationLog {
  id?: string;
  action: string;
  operator: string;
  role: string;
  details: string;
  payload?: any;
  timestamp: number;
}

export async function logConfirmationToFirebase(log: ConfirmationLog): Promise<string> {
  await writeGate;
  const id = `conf_${Date.now()}`;
  const ref = doc(db, 'confirmations', id);
  await setDoc(ref, {
    ...log,
    id,
    timestamp: log.timestamp || Date.now(),
  });
  return id;
}

export function subscribeConfirmationLogsFirebase(
  callback: (logs: ConfirmationLog[]) => void
): () => void {
  try {
    const colRef = collection(db, 'confirmations');
    const q = query(colRef, orderBy('timestamp', 'desc'), limit(20));
    return onSnapshot(
      q,
      (snap) => {
        const logs: ConfirmationLog[] = [];
        snap.forEach((d) => logs.push(d.data() as ConfirmationLog));
        callback(logs);
      },
      (error) => {
        console.warn('[Firebase] Error en snapshot de confirmaciones:', error);
      }
    );
  } catch {
    return () => {};
  }
}

/**
 * 7. UPDATE & DELETE OPERATIONS (CLOUDFIRESTORE CRUD)
 */
export async function updateMatchEventInFirebase(
  eventId: string,
  updates: Partial<MatchEvent>
): Promise<void> {
  await writeGate;
  const ref = doc(db, 'events', eventId);
  await setDoc(
    ref,
    {
      ...updates,
      updatedAt: Date.now(),
    },
    { merge: true }
  );
}

export async function deleteMatchEventFromFirebase(eventId: string): Promise<void> {
  await writeGate;
  const ref = doc(db, 'events', eventId);
  await deleteDoc(ref);
}

export async function deleteChatMessageFromFirebase(messageId: string): Promise<void> {
  await writeGate;
  const ref = doc(db, 'chat', messageId);
  await deleteDoc(ref);
}

export async function deleteConfirmationLogFromFirebase(confirmId: string): Promise<void> {
  await writeGate;
  const ref = doc(db, 'confirmations', confirmId);
  await deleteDoc(ref);
}

export async function deletePollFromFirebase(): Promise<void> {
  await writeGate;
  const ref = doc(db, 'polls', 'current');
  await deleteDoc(ref);
}

export async function resetStreamSettingsInFirebase(): Promise<void> {
  await writeGate;
  const ref = doc(db, 'config', 'stream_settings');
  await setDoc(ref, {
    customVideoUrl: '',
    backupVideoUrl: 'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8',
    activeStreamSource: 'obs',
    backupChannelName: 'GolBolivia 24/7 Señal HD',
    autoFailoverEnabled: true,
    isLive: true,
    broadcastMode: 'obs_custom',
    title: 'Bolívar vs The Strongest — Fecha 22 Torneo Clausura',
    updatedAt: Date.now(),
  });
}

/**
 * 8. CUSTOMIZABLE CLUBS & TEAMS MANAGEMENT (CLOUDFIRESTORE CRUD)
 */
export async function saveClubsToFirebase(clubs: Record<string, Club>): Promise<void> {
  await writeGate;
  const ref = doc(db, 'config', 'clubs');
  await setDoc(ref, {
    clubs,
    updatedAt: Date.now(),
  });
}

export async function getClubsFromFirebase(): Promise<Record<string, Club> | null> {
  try {
    const ref = doc(db, 'config', 'clubs');
    const snap = await getDoc(ref);
    if (snap.exists() && snap.data()?.clubs) {
      return snap.data()?.clubs as Record<string, Club>;
    }
  } catch (err) {
    console.warn('[Firebase] Error al cargar equipos desde Firestore:', err);
  }
  return null;
}

export function subscribeClubsFirebase(
  callback: (clubs: Record<string, Club>) => void
): () => void {
  try {
    const ref = doc(db, 'config', 'clubs');
    return onSnapshot(
      ref,
      (snap) => {
        if (snap.exists() && snap.data()?.clubs) {
          callback(snap.data()?.clubs as Record<string, Club>);
        }
      },
      (error) => {
        console.warn('[Firebase] Error en snapshot de clubes:', error);
      }
    );
  } catch {
    return () => {};
  }
}

export async function saveSingleClubToFirebase(club: Club): Promise<void> {
  await writeGate;
  const ref = doc(db, 'config', 'clubs');
  const snap = await getDoc(ref);
  const currentClubs = snap.exists() && snap.data()?.clubs ? snap.data().clubs : {};
  currentClubs[club.id] = club;
  await setDoc(ref, {
    clubs: currentClubs,
    updatedAt: Date.now(),
  });
}

export async function deleteClubFromFirebase(clubId: string): Promise<void> {
  await writeGate;
  const ref = doc(db, 'config', 'clubs');
  const snap = await getDoc(ref);
  if (snap.exists() && snap.data()?.clubs) {
    const currentClubs = { ...snap.data().clubs };
    delete currentClubs[clubId];
    await setDoc(ref, {
      clubs: currentClubs,
      updatedAt: Date.now(),
    });
  }
}

/**
 * 9. PURGE NON-REAL / TEST CONFIRMATIONS
 */
export async function purgeTestConfirmations(): Promise<void> {
  await writeGate;
  try {
    const colRef = collection(db, 'confirmations');
    const q = query(colRef);
    const snap = await getDoc(doc(db, 'confirmations', 'dummy_never_exists')).catch(() => null);
    // Delete documents that contain test actions
    // Use onSnapshot or query to find docs
    const querySnapshot = await import('firebase/firestore').then(m => m.getDocs(colRef));
    for (const d of querySnapshot.docs) {
      const data = d.data();
      if (
        data.action?.includes('TEST') ||
        data.details?.includes('Prueba') ||
        data.operator?.includes('Test')
      ) {
        await deleteDoc(d.ref);
      }
    }
  } catch (err) {
    console.warn('[Firebase] Error al purgar confirmaciones de prueba:', err);
  }
}

/**
 * 10. MULTI-PROVIDER LIVE EVENTS (Paso 9 & 10: Cloudflare, YouTube, Kick)
 */
export const DEFAULT_LIVE_EVENTS: LiveEvent[] = [
  {
    id: 'partido-001',
    title: 'Bolívar vs The Strongest',
    homeTeam: 'bolivar',
    awayTeam: 'strongest',
    isLive: true,
    primaryProvider: 'cloudflare',
    cloudflare: {
      liveInputId: 'fc815c43232145e69e7e59cba627d3fa',
      playbackUrl: 'https://renewable-wolf-chemical-includes.trycloudflare.com/live/partido/index.m3u8',
    },
    youtube: {
      videoId: 'jfKfPfyJRdk',
    },
    kick: {
      channel: 'golbolivia',
    },
    fallbackOrder: ['cloudflare', 'youtube', 'kick'],
    tournamentName: 'Liga Tigo División Profesional - Torneo Clausura',
    stadiumName: 'Estadio Olímpico Hernando Siles - La Paz',
    period: '2T',
    homeScore: 2,
    awayScore: 1,
    matchMinute: 78,
    customVideoUrl: 'https://renewable-wolf-chemical-includes.trycloudflare.com/live/partido/index.m3u8',
    backupVideoUrl: 'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8',
    backupChannelName: 'GolBolivia Señal 1 HD',
    activeStreamSource: 'obs',
    autoFailoverEnabled: true,
    isClockRunning: false,
  },
  {
    id: 'partido-002',
    title: 'Blooming vs Oriente Petrolero',
    homeTeam: 'blooming',
    awayTeam: 'oriente',
    isLive: true,
    primaryProvider: 'youtube',
    cloudflare: {
      liveInputId: 'cb471284920412841920',
      playbackUrl: 'https://stuffed-january-bulk-self.trycloudflare.com/live/partido/index.m3u8',
    },
    youtube: {
      videoId: '5qap5aO4i9A',
    },
    kick: {
      channel: 'golbolivia_senal2',
    },
    fallbackOrder: ['youtube', 'kick', 'cloudflare'],
    tournamentName: 'Clásico Cruceño - Fecha 22',
    stadiumName: 'Estadio Ramón Tahuichi Aguilera - Santa Cruz',
    period: '1T',
    homeScore: 1,
    awayScore: 1,
    matchMinute: 38,
    customVideoUrl: 'https://stuffed-january-bulk-self.trycloudflare.com/live/partido/index.m3u8',
    backupVideoUrl: 'https://cph-p2p-msl.akamaized.net/hls/live/2000341/test/master.m3u8',
    backupChannelName: 'GolBolivia Señal 2 HD',
    activeStreamSource: 'obs',
    autoFailoverEnabled: true,
    isClockRunning: false,
  },
];

export async function saveLiveEventToFirebase(event: LiveEvent, operator?: string): Promise<{ success: boolean; version: number; updatedAt: number }> {
  await writeGate;
  const safeId = sanitizeClubId(event.id);
  if (!safeId) {
    throw new Error('ID de partido inválido o no especificado.');
  }
  const cleanTitle = (event.title || '').trim().slice(0, 120);
  if (!cleanTitle) {
    throw new Error('El título del partido es obligatorio.');
  }

  const home = sanitizeClubId(event.homeTeam);
  const away = sanitizeClubId(event.awayTeam);
  if (!home || !away) {
    throw new Error('Los identificadores de equipo local y visitante son obligatorios.');
  }

  const ref = doc(db, 'liveEvents', safeId);
  const now = Date.now();

  return await runTransaction(db, async (transaction) => {
    const snap = await transaction.get(ref);
    let nextVersion = 1;
    if (snap.exists()) {
      const existing = snap.data();
      const existingVersion = typeof existing?.version === 'number' ? existing.version : 0;
      const existingUpdatedAt = typeof existing?.updatedAt === 'number' ? existing.updatedAt : 0;
      const isForce = Boolean((event as any)?.force);

      if (!isForce && typeof event.version === 'number' && event.version > 0 && event.version < existingVersion) {
        throw new Error(
          `Conflicto de versión en Firebase: El partido ya cuenta con versión v${existingVersion}, superior a la versión v${event.version} recibida. Actualización rechazada.`
        );
      }
      if (!isForce && typeof event.updatedAt === 'number' && event.updatedAt > 0 && event.updatedAt < existingUpdatedAt) {
        throw new Error(
          `Conflicto de marca temporal en Firebase: El registro en Firestore (${new Date(existingUpdatedAt).toISOString()}) es más reciente que el recibido (${new Date(event.updatedAt).toISOString()}). Guardado rechazado.`
        );
      }
      const baseVersion = typeof event.version === 'number' && event.version > 0 ? Math.max(existingVersion, event.version) : existingVersion;
      nextVersion = baseVersion + 1;
    } else {
      nextVersion = typeof event.version === 'number' && event.version > 0 ? event.version : 1;
    }

function cleanForFirestore<T extends Record<string, any>>(obj: T): T {
  const result: any = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value === undefined) continue;
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      const nested = cleanForFirestore(value);
      if (Object.keys(nested).length > 0) {
        result[key] = nested;
      }
    } else {
      result[key] = value;
    }
  }
  return result;
}

    const safePayload: LiveEvent = {
      id: safeId,
      sources: event.sources,
      scheduledAt: event.scheduledAt,
      defaultSourceId: event.defaultSourceId,
      sports: event.sports === undefined ? undefined : event.sports,
      espnLink: event.espnLink === undefined ? undefined : event.espnLink,
      title: cleanTitle,
      homeTeam: home,
      awayTeam: away === home ? `${away}_alt` : away,
      isLive: Boolean(event.isLive),
      primaryProvider: event.primaryProvider,
      iptvSource: event.iptvSource ? { ...event.iptvSource } : null,
      externalSource: event.externalSource ? { ...event.externalSource } : null,
      cloudflare: (event.cloudflare && (event.cloudflare.liveInputId || event.cloudflare.playbackUrl)) ? {
        liveInputId: event.cloudflare.liveInputId || '',
        playbackUrl: event.cloudflare.playbackUrl || '',
      } : undefined,
      youtube: (event.youtube && event.youtube.videoId) ? {
        videoId: event.youtube.videoId || '',
      } : undefined,
      kick: (event.kick && event.kick.channel) ? {
        channel: event.kick.channel || '',
      } : undefined,
      fallbackOrder: event.fallbackOrder,
      tournamentName: event.tournamentName ? event.tournamentName.trim().slice(0, 80) : undefined,
      stadiumName: event.stadiumName ? event.stadiumName.trim().slice(0, 80) : undefined,
      period: event.period,
      homeScore: event.homeScore !== undefined ? validateScore(event.homeScore) : undefined,
      awayScore: event.awayScore !== undefined ? validateScore(event.awayScore) : undefined,
      matchMinute: event.matchMinute !== undefined ? validateMinute(event.matchMinute) : undefined,
      customVideoUrl: event.customVideoUrl ? event.customVideoUrl.trim().slice(0, 500) : undefined,
      backupVideoUrl: event.backupVideoUrl ? event.backupVideoUrl.trim().slice(0, 500) : undefined,
      backupChannelName: event.backupChannelName ? event.backupChannelName.trim().slice(0, 100) : undefined,
      broadcastMode: event.broadcastMode || 'obs_custom',
      activeStreamSource: event.activeStreamSource || 'obs',
      autoFailoverEnabled: event.autoFailoverEnabled ?? true,
      isClockRunning: event.isClockRunning ?? false,
      clockUpdatedAt: event.clockUpdatedAt || now,
      version: nextVersion,
      updatedAt: now,
      updatedAtIso: new Date(now).toISOString(),
      updatedBy: operator || 'admin',
    };

    transaction.set(ref, cleanForFirestore(safePayload), { merge: true });
    return { success: true, version: nextVersion, updatedAt: now };
  });
}

export async function saveMatchScoreboardFirebase(
  eventId: string,
  data: {
    homeScore?: number;
    awayScore?: number;
    matchMinute?: number;
    period?: string;
    isClockRunning?: boolean;
    version?: number;
    force?: boolean;
  },
  operator?: string
): Promise<{ success: boolean; version: number; updatedAt: number }> {
  await writeGate;
  const safeId = sanitizeClubId(eventId);
  if (!safeId) {
    throw new Error('Identificador de partido inválido para marcador.');
  }
  const ref = doc(db, 'liveEvents', safeId);
  const now = Date.now();

  return await runTransaction(db, async (transaction) => {
    const snap = await transaction.get(ref);
    if (!snap.exists()) {
      throw new Error(`El partido "${safeId}" no existe en Firestore o fue eliminado.`);
    }
    const existing = snap.data();
    const existingVersion = typeof existing?.version === 'number' ? existing.version : 0;
    const isForce = Boolean(data.force);
    if (!isForce && typeof data.version === 'number' && data.version > 0 && data.version < existingVersion) {
      throw new Error(
        `Marcador desactualizado: La versión actual en Firestore (v${existingVersion}) es superior a la versión enviada (v${data.version}). Guardado rechazado.`
      );
    }
    const baseVersion = typeof data.version === 'number' && data.version > 0 ? Math.max(existingVersion, data.version) : existingVersion;
    const nextVersion = baseVersion + 1;

    const sanitized: any = {
      id: safeId,
      version: nextVersion,
      updatedAt: now,
      updatedAtIso: new Date(now).toISOString(),
      updatedBy: operator || 'admin',
    };
    if (data.homeScore !== undefined) sanitized.homeScore = validateScore(data.homeScore);
    if (data.awayScore !== undefined) sanitized.awayScore = validateScore(data.awayScore);
    if (data.matchMinute !== undefined) sanitized.matchMinute = validateMinute(data.matchMinute);
    if (data.period && ['1T', 'Descanso', '2T', 'Tiempo Extra', 'Finalizado', 'Revisión VAR'].includes(data.period)) {
      sanitized.period = data.period;
    }
    if (typeof data.isClockRunning === 'boolean') {
      sanitized.isClockRunning = data.isClockRunning;
      sanitized.clockUpdatedAt = now;
    }

    transaction.set(ref, sanitized, { merge: true });
    return { success: true, version: nextVersion, updatedAt: now };
  });
}

function hydrateLiveEventDoc(d: any): LiveEvent | null {
  const raw = d.data() as Partial<LiveEvent>;
  const docId = d.id;
  const safeId = raw.id || docId;
  // Regla crítica: Si el documento no tiene título ni equipos, es un documento huérfano/marcador y NO un partido
  if (!raw.title && !raw.homeTeam && !raw.awayTeam) {
    return null;
  }
  const home = raw.homeTeam || 'bolivar';
  const away = raw.awayTeam || 'strongest';
  const defaultTitle = `${home} vs ${away}`;
  const title = (raw.title && raw.title.trim()) || defaultTitle;

  return {
    id: safeId,
    sources: raw.sources,
    scheduledAt: raw.scheduledAt,
    defaultSourceId: raw.defaultSourceId,
    sports: raw.sports,
    espnLink: raw.espnLink,
    title,
    homeTeam: home,
    awayTeam: away,
    isLive: raw.isLive !== undefined ? Boolean(raw.isLive) : true,
    primaryProvider: raw.primaryProvider || 'cloudflare',
    iptvSource: raw.iptvSource,
    externalSource: raw.externalSource,
    broadcastMode: raw.broadcastMode || 'obs_custom',
    fallbackOrder: Array.isArray(raw.fallbackOrder) && raw.fallbackOrder.length > 0 ? raw.fallbackOrder : ['cloudflare', 'youtube', 'kick'],
    tournamentName: raw.tournamentName || 'Liga Tigo División Profesional - Torneo Clausura',
    stadiumName: raw.stadiumName || (docId === 'partido-002' ? 'Estadio Ramón Tahuichi Aguilera' : 'Estadio Hernando Siles - La Paz'),
    period: raw.period || '1T',
    homeScore: typeof raw.homeScore === 'number' ? raw.homeScore : 0,
    awayScore: typeof raw.awayScore === 'number' ? raw.awayScore : 0,
    matchMinute: typeof raw.matchMinute === 'number' ? raw.matchMinute : 0,
    isClockRunning: Boolean(raw.isClockRunning),
    customVideoUrl: raw.customVideoUrl || raw.cloudflare?.playbackUrl || '',
    backupVideoUrl: raw.backupVideoUrl || '',
    backupChannelName: raw.backupChannelName || '',
    activeStreamSource: raw.activeStreamSource || 'obs',
    autoFailoverEnabled: raw.autoFailoverEnabled ?? true,
    cloudflare: raw.cloudflare,
    youtube: raw.youtube,
    kick: raw.kick,
    version: typeof raw.version === 'number' ? raw.version : 1,
    updatedAt: raw.updatedAt || Date.now(),
    updatedAtIso: raw.updatedAtIso || new Date().toISOString(),
    updatedBy: raw.updatedBy || 'admin',
  };
}

export async function getLiveEventsFromFirebase(options: { strict?: boolean } = {}): Promise<LiveEvent[]> {
  try {
    const colRef = collection(db, 'liveEvents');
    const snap = await (options.strict ? getDocsFromServer(colRef) : getDocs(colRef));
    if (!snap.empty) {
      const list: LiveEvent[] = [];
      snap.forEach((d) => {
        const item = hydrateLiveEventDoc(d);
        if (item) list.push(item);
        else if (options.strict) throw new Error("Invalid live event document");
      });
      return list;
    }
  } catch (err) {
    console.warn('[Firebase] Error al leer liveEvents:', err);
    if (options.strict) throw err;
  }
  return [];
}

export function subscribeLiveEventsFirebase(
  callback: (events: LiveEvent[]) => void
): () => void {
  let closed = false;
  let revision = 0;
  let hasConfirmedSnapshot = false;
  let lastDisplayedCount = 0;
  const colRef = collection(db, 'liveEvents');
  const hydrate = (snap: Awaited<ReturnType<typeof getDocs>>) => {
    const list: LiveEvent[] = [];
    snap.forEach((d) => {
      const event = hydrateLiveEventDoc(d);
      if (event) list.push(event);
    });
    return list;
  };
  try {
    const unsubscribe = onSnapshot(
      colRef,
      (snap) => {
        const currentRevision = ++revision;
        if (snap.metadata.fromCache) {
          // La caché puede ser parcial o estar vacía al iniciar/reconectar.
          // No reemplazar una lista ya confirmada por datos potencialmente incompletos.
          if (!hasConfirmedSnapshot && !snap.empty) {
            const cached = hydrate(snap);
            if (cached.length) { lastDisplayedCount = cached.length; callback(cached); }
          }
          return;
        }
        const incoming = hydrate(snap);
        if (incoming.length > 0) {
          hasConfirmedSnapshot = true;
          lastDisplayedCount = incoming.length;
          callback(incoming);
          return;
        }
        // Una respuesta vacía aislada no debe apagar la portada si ya había
        // partidos. Confirmar contra el servidor antes de vaciar la UI.
        if (lastDisplayedCount === 0) {
          hasConfirmedSnapshot = true;
          lastDisplayedCount = 0;
          callback([]);
          return;
        }
        void getDocsFromServer(colRef).then((verifiedSnap) => {
          if (closed || currentRevision !== revision) return;
          const verified = hydrate(verifiedSnap);
          hasConfirmedSnapshot = true;
          lastDisplayedCount = verified.length;
          callback(verified);
        }).catch((err) => {
          // Conservar el último estado confirmado; el siguiente snapshot reintentará.
          console.warn('[Firebase] No se pudo confirmar lista vacía de partidos:', err);
        });
      },
      (err) => {
        console.warn('[Firebase] Error en snapshot de liveEvents:', err);
        // No notificar [] cuando hay error de conexión o permisos.
      }
    );
    return () => { closed = true; revision++; unsubscribe(); };
  } catch (err) {
    console.warn('[Firebase] No se pudo iniciar suscripción de partidos:', err);
    return () => { closed = true; };
  }
}

export async function deleteLiveEventFromFirebase(eventId: string): Promise<void> {
  await writeGate;
  try {
    const ref = doc(db, 'liveEvents', eventId);
    await deleteDoc(ref);
  } catch (err) {
    console.warn('[Firebase] Error al borrar liveEvent:', err);
    throw err;
  }
}


export async function clearMatchEventsInFirebase(): Promise<void> {
  await writeGate;
  const snap = await getDocs(collection(db, 'events'));
  await Promise.all(snap.docs.map((d) => deleteDoc(d.ref)));
}

export async function clearChatInFirebase(): Promise<void> {
  await writeGate;
  const snap = await getDocs(collection(db, 'chat'));
  await Promise.all(snap.docs.map((d) => deleteDoc(d.ref)));
}

// Persistencia compartida de canales IPTV administrados (no usar disco efímero de Vercel).
export async function getCustomIptvChannelsFromFirebase(): Promise<import('../types/iptv').IptvChannel[]> {
  try {
    const snapshot = await getDocs(collection(db, 'iptvCustomChannels'));
    return snapshot.docs.map((item) => ({ ...item.data(), id: item.id } as import('../types/iptv').IptvChannel));
  } catch (err) {
    console.warn('[Firebase] Error al leer iptvCustomChannels:', err);
    return [];
  }
}

export async function saveCustomIptvChannelToFirebase(channel: import('../types/iptv').IptvChannel): Promise<void> {
  await writeGate;
  await setDoc(doc(db, 'iptvCustomChannels', channel.id), channel);
}

export async function deleteCustomIptvChannelFromFirebase(id: string): Promise<void> {
  await writeGate;
  await deleteDoc(doc(db, 'iptvCustomChannels', id));
}
